// Persistance de la base (mode autonome, localStorage) : chargement/migration, transactions, sauvegardes.
// Le stockage est injecté → testable sans navigateur.
//
// Instantané + journal (même principe que le serveur, server/sync-store.js) :
//   - KEYS.db  : instantané complet de la base ;
//   - KEYS.log : opérations faites depuis cet instantané, sous forme de deltas (recorder.js).
// Une opération n'écrit que son delta — quelques centaines d'octets, de façon synchrone : elle est durable avant
// que l'écran ne réponde, sans réécrire toute la base (plusieurs Mo) à chaque pièce scannée. L'instantané est
// refait quand le journal grossit, aux moments calmes ou quand l'application passe en arrière-plan (`compact`).
//
// Format du journal : une ligne d'en-tête « #révision:longueur:identifiant » qui désigne l'instantané prolongé,
// puis une ligne JSON { r: révision, p: delta } par opération. Un journal qui ne désigne pas exactement
// l'instantané présent (coupure entre deux écritures, base remplacée, ancienne version de l'application) n'est
// jamais rejoué : l'instantané seul fait foi.
import { KEYS, LIMITS, DB_VERSION } from './config.js';
import { emptyDb, normalizeDb, makeBackup, parseBackup } from './schema.js';
import { runRecorded, applyPatch } from './recorder.js';
import { uid } from '../lib/id.js';

/** Taille du journal : au-delà de `soft`, un instantané est souhaitable ; au-delà de `hard`, il est fait tout de suite. */
export const LOG_CHARS = { soft: 48 * 1024, hard: 256 * 1024 };

const headOf = (log) => { const i = log.indexOf('\n'); return i < 0 ? log : log.slice(0, i); };
/** Révision de la dernière ligne du journal (en-tête compris), ou -1. */
const lastRev = (log) => { const m = /^(?:#|\{"r":)(\d+)/.exec(log.slice(log.lastIndexOf('\n') + 1)); return m ? Number(m[1]) : -1; };

/**
 * @param {{storage: Storage, now?: () => Date}} deps
 */
export function createStore({ storage, now = () => new Date() }) {
  let db = null;
  let external = null; // mode serveur : la base vient du moteur de synchronisation (core/sync-engine.js)
  let version = 0; // incrémentée à chaque changement visible (mémoïsation des requêtes de l'interface)
  let head = null; // en-tête du dernier journal lu ou écrit par CET onglet
  let open = false; // ce journal prolonge bien l'instantané : on peut y ajouter des opérations
  let status = { recovered: false, migrated: false, notes: [], saveError: null, trimmed: false };
  const subs = new Set();
  const emit = (event, detail) => {
    if (event === 'changed' || event === 'reloaded' || event === 'replaced') version++;
    subs.forEach((fn) => { try { fn(event, detail); } catch (e) { console.error(e); } });
  };

  const read = (key) => { try { return storage.getItem(key); } catch { return null; } };
  const drop = (key) => { try { storage.removeItem(key); } catch { /* ignoré */ } };
  const quarantine = (key, text) => { try { if (text) storage.setItem(`${key}.corrupt`, text); } catch { /* quota : on garde au moins la mémoire */ } };

  /**
   * Rejoue sur `target` les opérations du journal postérieures à sa révision. S'arrête à la première ligne illisible
   * ou manquante : la suite ne serait pas fiable.
   */
  function replay(target, log) {
    for (const line of log.split('\n').slice(1)) {
      try {
        const { r, p } = JSON.parse(line);
        if (r <= target.meta.rev) continue; // déjà appliquée
        if (r !== target.meta.rev + 1) break;
        applyPatch(target, p, { keepLog: LIMITS });
        target.meta.rev = r;
      } catch { break; }
    }
  }

  function writeSnapshot() {
    const attempt = () => {
      const text = JSON.stringify(db);
      const next = `#${db.meta.rev}:${text.length}:${uid()}`;
      storage.setItem(KEYS.db, text);
      storage.setItem(KEYS.log, next); // après l'instantané : une coupure entre les deux ne perd rien
      head = next;
      open = true;
      status.saveError = null;
    };
    if (db.history.length > LIMITS.history) db.history.length = LIMITS.history;
    if (db.audit.length > LIMITS.audit) db.audit.length = LIMITS.audit;
    try {
      attempt();
      emit('saved');
      return true;
    } catch {
      // Quota dépassé : élague les plus anciens journaux et réessaie une fois
      try {
        db.history.length = Math.min(db.history.length, Math.max(200, Math.floor(db.history.length * 0.6)));
        db.audit.length = Math.min(db.audit.length, Math.max(200, Math.floor(db.audit.length * 0.6)));
        attempt();
        status.trimmed = true;
        emit('trimmed');
        return true;
      } catch (e) {
        status.saveError = e;
        emit('save-error', e);
        return false;
      }
    }
  }

  /** Enregistre l'état courant en entier (modification faite hors d'une opération). */
  function save() {
    if (external) return true; // la copie locale est gérée par le moteur de synchronisation
    db.meta.rev += 1;
    return writeSnapshot();
  }

  /** Enregistre une opération : son delta au journal ; un instantané si le journal est trop gros, refusé ou étranger. */
  function commit(patch) {
    db.meta.rev += 1;
    const log = open ? read(KEYS.log) : null;
    if (log && headOf(log) === head && lastRev(log) === db.meta.rev - 1) {
      const line = JSON.stringify({ r: db.meta.rev, p: patch });
      if (log.length + line.length < LOG_CHARS.hard) {
        try {
          storage.setItem(KEYS.log, `${log}\n${line}`);
          status.saveError = null;
          emit('saved');
          return;
        } catch { /* quota : l'instantané (qui élague si besoin) prend le relais */ }
      }
    }
    writeSnapshot();
  }

  /** Charge la base : instantané + journal, sinon migration v4, sinon rien. Les données illisibles sont mises en quarantaine, jamais écrasées. */
  function load() {
    status = { recovered: false, migrated: false, notes: [], saveError: null, trimmed: false };
    head = null; open = false;
    const current = read(KEYS.db);
    if (current) {
      const log = read(KEYS.log);
      try {
        const raw = JSON.parse(current);
        if (log) {
          head = headOf(log);
          const [, rev, length] = /^#(\d+):(\d+):/.exec(head) ?? [];
          if (Number(rev) === raw?.meta?.rev && Number(length) === current.length) {
            replay(raw, log); // avant l'assainissement : instantané et journal viennent de la même version
            open = raw.v === DB_VERSION; // après une mise à jour, le premier enregistrement refait l'instantané
          }
        }
        const { db: d, notes } = normalizeDb(raw, now());
        db = d; status.notes = notes;
        return db;
      } catch {
        quarantine(KEYS.db, current);
        quarantine(KEYS.log, log);
        status.recovered = true;
        open = false;
        db = null;
        return null;
      }
    }
    const legacy = read(KEYS.legacyDb);
    if (legacy) {
      try {
        const { db: d, notes } = normalizeDb(JSON.parse(legacy), now());
        db = d; status.migrated = true; status.notes = notes;
        if (save()) {
          // Vérifie la relecture avant de supprimer l'ancienne copie (qui contient des PIN en clair).
          try { if (JSON.parse(storage.getItem(KEYS.db)).v === d.v) storage.removeItem(KEYS.legacyDb); } catch { /* on garde l'ancienne copie */ }
        }
        return db;
      } catch { status.recovered = true; db = null; return null; }
    }
    db = null;
    return null;
  }

  /** Purge les anciennes clés obsolètes (versions 1-3). */
  function cleanObsolete() {
    for (const k of KEYS.legacyOld) drop(k);
  }

  function reload() {
    if (external) return external.db;
    const prev = db;
    load();
    if (!db) db = prev;
    emit('reloaded');
    return db;
  }

  /**
   * Reprend ce qu'un AUTRE onglet a écrit : ses opérations (même journal), ou toute la base s'il a refait l'instantané.
   * Appelé avant chaque opération et sur l'événement « storage » : deux onglets ne s'écrasent jamais.
   * Un enregistrement de cet onglet resté en échec (stockage plein) n'est jamais annulé : il attend le suivant.
   * @returns {boolean} true si la base a changé
   */
  function catchUp() {
    if (external || !db) return false;
    const log = read(KEYS.log);
    if (log === null) return false;
    if (headOf(log) !== head) { reload(); return true; }
    if (!open || lastRev(log) <= db.meta.rev) return false;
    const before = db.meta.rev;
    replay(db, log);
    if (db.meta.rev === before) return false;
    emit('reloaded');
    return true;
  }

  /** Refait l'instantané si le journal a grossi (`force` : dès qu'il contient une opération). @returns {boolean} true si fait */
  function compact({ force = false } = {}) {
    if (external || !db || !open) return false;
    const log = read(KEYS.log);
    if (!log || headOf(log) !== head || lastRev(log) !== db.meta.rev) return false;
    if (log.length === head.length || (!force && log.length < LOG_CHARS.soft)) return false;
    return writeSnapshot();
  }

  return {
    load,
    cleanObsolete,
    get db() { return external ? external.db : db; },
    /** Change dès que la base affichée change (toutes sources confondues) : clé de mémoïsation. */
    get version() { return version; },
    get status() { return status; },
    get isEmpty() { return external ? !external.db : db === null; },
    get external() { return Boolean(external); },

    /** Mode serveur : `source.db` devient la base de l'application ; le stockage local n'est plus utilisé. */
    attach(source) { external = source; version++; },
    /** Signale aux écouteurs une modification faite hors du store (moteur de synchronisation). */
    notify(event, detail) { emit(event, detail); },

    /** Remplace toute la base (première installation, restauration, réinitialisation). */
    replace(next) {
      compact({ force: true }); // si la nouvelle base ne peut pas être écrite, l'ancienne reste complète
      if (!external) { drop(KEYS.log); head = null; open = false; }
      db = next;
      const ok = save();
      emit('replaced');
      return ok;
    },

    save,
    reload,
    catchUp,
    compact,

    /**
     * Exécute une opération métier de façon transactionnelle : en cas d'erreur (validation ou imprévu), la base est
     * remise exactement dans l'état d'avant. Le résultat est une copie simple, indépendante de la base.
     * @template T
     * @param {(db:object)=>T} fn
     * @returns {T}
     */
    run(fn) {
      if (external) throw new Error('Mode serveur : les opérations passent par le moteur de synchronisation.');
      catchUp();
      let done;
      try { done = runRecorded(db, fn); } catch (e) {
        if (!e?.isOpError) emit('reloaded');
        throw e;
      }
      commit(done.patch);
      emit('changed');
      return done.result;
    },

    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },

    exportBackup() {
      db.meta.lastBackupAt = now().toISOString();
      db.meta.lastBackupRev = db.meta.rev + 1; // la sauvegarde ci-dessous incrémente rev
      const text = makeBackup(db, now());
      save();
      return text;
    },

    importBackup(text) {
      const { db: d, notes, exportedAt } = parseBackup(text, now());
      return { db: d, notes, exportedAt };
    },

    /** Octets utilisés par la base (approximation en caractères UTF-16 → octets). */
    sizeBytes() { return external ? 0 : ((read(KEYS.db)?.length ?? 0) + (read(KEYS.log)?.length ?? 0)) * 2; },

    /** Modifications depuis la dernière sauvegarde exportée. */
    changesSinceBackup() { return db && !external ? db.meta.rev - db.meta.lastBackupRev : 0; },

    freshDb: () => emptyDb(now()),
  };
}

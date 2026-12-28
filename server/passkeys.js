// Clés d'accès des appareils : Face ID, empreinte, Windows Hello (vérification dans js/core/passkey.js). Le serveur n'en garde
// que la partie PUBLIQUE (keys.json) : volée, elle ne permet pas de se connecter. Elle n'entre ni dans la base partagée avec
// les appareils, ni dans les sauvegardes.
//
// Une clé est liée au PIN qui l'a autorisée (`mark`) : PIN changé ou réinitialisé, compte supprimé, sauvegarde restaurée avec un
// autre PIN, elle ne vaut plus rien, sans qu'aucun de ces gestes ait à y penser.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { newChallenge, challengeOf, readNewKey, verifyProof } from '../js/core/passkey.js';
import { own } from '../js/core/ops-kit.js';

const MINUTE = 60_000, DAY = 86_400_000;
/** Durée de vie d'un défi : le temps de regarder son téléphone, ou de réessayer. */
export const CHALLENGE_MS = 5 * MINUTE;
/** Défis en attente au plus (mémoire) : au-delà, le plus ancien part. */
export const MAX_CHALLENGES = 5000;
/** Appareils par compte au plus : au-delà, celui qui n'a pas servi depuis le plus longtemps part. */
export const MAX_KEYS_PER_USER = 10;
/** Une clé qui ne sert plus (téléphone perdu, remplacé) s'éteint d'elle-même. */
export const UNUSED_MS = 90 * DAY;

export function createPasskeys({ store, dataDir, now = () => Date.now(), log = console }) {
  const file = join(dataDir, 'keys.json');
  const keys = new Map(); // identifiant → { userId, key, alg, mark, usedAt }
  const pending = new Map(); // défi → { userId, exp } ; userId '' : pour se connecter, sinon pour donner une clé à ce compte
  let unsaved = false;

  const markOf = (userId) => own(store.db.users, userId)?.pin?.salt ?? null;
  const alive = (k) => k.mark !== null && k.mark === markOf(k.userId) && now() - k.usedAt < UNUSED_MS;

  if (existsSync(file)) {
    try { for (const [id, k] of Object.entries(JSON.parse(readFileSync(file, 'utf8')))) keys.set(id, k); } catch { log.warn?.('keys.json illisible : chacun réactivera Face ID ou son empreinte'); }
  }
  /** Tout de suite, et non un peu plus tard comme les sessions : une clé retirée ne doit pas revenir après une panne. */
  function save() {
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(keys)));
      renameSync(`${file}.tmp`, file);
      unsaved = false;
    } catch (e) { unsaved = true; log.error?.('clés d\'accès : écriture impossible', e); }
  }

  /** Le défi auquel répond ce message : il ne sert qu'une fois, avant son échéance, et seulement à ce pour quoi il a été émis. */
  function take(clientData, userId) {
    const c = challengeOf(clientData), p = pending.get(c);
    if (p?.userId !== userId) return '';
    pending.delete(c);
    return p.exp > now() ? c : '';
  }

  return {
    /** `userId` : pour donner une clé à ce compte, dont le PIN vient d'être vérifié. Sans lui : pour se connecter. */
    challenge(userId = '') {
      for (const [c, p] of pending) { if (p.exp > now() && pending.size < MAX_CHALLENGES) break; pending.delete(c); }
      const c = newChallenge();
      pending.set(c, { userId, exp: now() + CHALLENGE_MS });
      return c;
    },
    /** Clé d'un nouvel appareil de ce compte. @returns {Promise<boolean>} */
    async add(userId, reply, host) {
      const { id, key } = reply, challenge = take(reply.clientData, userId);
      if (!challenge || !/^[\w-]{20,1400}$/.test(id) || !/^[\w-]{80,1400}$/.test(key) || (keys.has(id) && keys.get(id).userId !== userId)) return false;
      const k = await readNewKey(reply, { challenge, host });
      if (!k) return false;
      keys.set(id, { userId, key: k.key, alg: k.alg, mark: markOf(userId), usedAt: now() });
      const mine = [...keys].filter(([, x]) => x.userId === userId).sort((a, b) => a[1].usedAt - b[1].usedAt);
      for (const [old] of mine.slice(0, Math.max(0, mine.length - MAX_KEYS_PER_USER))) if (old !== id) keys.delete(old);
      save();
      return true;
    },
    /** À qui appartient la clé qui vient de répondre ? @returns {Promise<{user:object}|{error:'challenge'|'key'}>} */
    async owner(proof, host) {
      const k = typeof proof.id === 'string' ? keys.get(proof.id) : null;
      const challenge = take(proof.clientData, '');
      if (!challenge) return { error: 'challenge' };
      if (!k || !alive(k) || !(await verifyProof(k, proof, { challenge, host }))) return { error: 'key' };
      if (now() - k.usedAt > DAY) { k.usedAt = now(); save(); } // au jour près : pas une écriture par connexion
      return { user: own(store.db.users, k.userId) };
    },
    /** Le titulaire vient de changer son PIN depuis l'appareil qui détient cette clé : elle reste valable, les autres tombent. */
    renew(id, userId, before) {
      const k = typeof id === 'string' ? keys.get(id) : null;
      if (k?.userId !== userId || k.mark !== before) return;
      k.mark = markOf(userId);
      save();
    },
    remove(id, userId) {
      if (keys.get(id)?.userId !== userId) return false;
      keys.delete(id);
      save();
      return true;
    },
    /** Retire ce qui ne vaut plus rien. @returns nombre de clés retirées */
    purge() {
      let n = 0;
      for (const [id, k] of keys) if (!alive(k)) { keys.delete(id); n++; }
      if (n || unsaved) save();
      return n;
    },
  };
}

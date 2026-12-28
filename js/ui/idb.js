// Copie locale de l'état confirmé par le serveur (IndexedDB : plusieurs dizaines de Mo possibles, contre
// ~5 Mo pour localStorage). Elle permet de démarrer et de travailler hors ligne.
//
// Un seul magasin, trois sortes de clés :
//   'main'    l'instantané : { id, v, db, ops, savedAt }
//   'head'    son identifiant, relu avant chaque ajout sans avoir à relire toute la base
//   [id, v]   les événements reçus depuis
// Un événement ne prolonge que son instantané : un autre onglet, ou une version antérieure de l'application (qui n'écrit que
// 'main', sans identifiant), peut l'avoir remplacé.
const NAME = 'mode-stock';
const STORE = 'replica';
const MAIN = 'main', HEAD = 'head';

let handle = null; // connexion ouverte (permet une écriture synchrone, voir save)
let opening = null;

function open() {
  opening ??= new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) { reject(new Error('IndexedDB indisponible')); return; }
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => {
      handle = req.result;
      handle.onversionchange = () => { handle.close(); handle = null; opening = null; };
      resolve(handle);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('IndexedDB bloquée par un autre onglet'));
  }).catch((e) => { opening = null; throw e; });
  return opening;
}

/** `fn` demande ses écritures tout de suite ; elles réussissent ensemble ou pas du tout. @returns ce que rend `done()` */
function write(db, fn, done = () => {}) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, 'readwrite');
    fn(t.objectStore(STORE));
    t.commit?.(); // sans attendre les réponses : une page qui se ferme ne les recevra pas
    t.oncomplete = () => resolve(done());
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Écriture annulée'));
  });
}

/** Adaptateur attendu par le moteur de synchronisation. */
export const idbReplica = {
  /** L'instantané et, dans `events`, ce qui l'a suivi. */
  async load() {
    try {
      const db = await open();
      return await new Promise((resolve, reject) => {
        const store = db.transaction(STORE, 'readonly').objectStore(STORE);
        const main = store.get(MAIN);
        main.onerror = () => reject(main.error);
        main.onsuccess = () => {
          const id = main.result?.id;
          if (!id) { resolve(main.result ?? null); return; }
          const events = store.getAll(IDBKeyRange.bound([id, 0], [id, Infinity]));
          events.onerror = () => reject(events.error);
          events.onsuccess = () => resolve({ ...main.result, events: events.result });
        };
      });
    } catch { return null; }
  },
  /**
   * Nouvel instantané : les événements gardés jusque-là partent avec l'ancien.
   * La valeur est copiée PENDANT l'appel (put copie l'objet de façon synchrone) : le moteur peut la modifier
   * dès le retour. Sans connexion ouverte, une copie est faite avant l'ouverture.
   */
  save(state) {
    const put = (db, value) => write(db, (s) => {
      s.delete(IDBKeyRange.lowerBound([])); // toutes les clés [id, v] : dans IndexedDB, un tableau vient après tout texte
      s.put(value, MAIN);
      s.put(value.id, HEAD);
    });
    if (handle) return put(handle, state);
    const copy = structuredClone(state);
    return open().then((db) => put(db, copy));
  },
  /** Événements reçus depuis l'instantané `id`. @returns {Promise<boolean>} false s'il a été remplacé : ils ne serviront pas */
  append(id, events) {
    let mine = false;
    const put = (db) => write(db, (s) => {
      for (const ev of events) s.put(ev, [id, ev.v]);
      const head = s.get(HEAD);
      head.onsuccess = () => { mine = head.result === id; };
    }, () => mine);
    return handle ? put(handle) : open().then(put);
  },
  clear: () => open().then((db) => write(db, (s) => s.clear())).catch(() => {}),
};

// Moteur de synchronisation des appareils, testé contre le VRAI serveur : deux appareils, saisie hors ligne,
// redémarrage de l'application, conflit entre sites, réponse perdue, session expirée, contrôle d'intégrité.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createSyncEngine, KEPT_EVENTS } from '../../js/core/sync-engine.js';
import { KEYS } from '../../js/core/config.js';
import { stateHash } from '../../js/core/recorder.js';
import { startApp, depotByCode } from './helpers.js';
import { memoryStorage } from '../unit/helpers.js';

let srv;
before(async () => { srv = await startApp(); });
after(async () => { await srv?.stop(); });

/** Comme IndexedDB (js/ui/idb.js) : un instantané et les événements qui le suivent, refusés s'il a été remplacé. */
function memoryReplica() {
  let data = null, events = [];
  const calls = { save: 0, append: 0 };
  return {
    load: async () => (data ? structuredClone({ ...data, events }) : null),
    save: (s) => { calls.save++; data = structuredClone(s); events = []; },
    append: async (id, list) => { calls.append++; if (data?.id !== id) return false; events.push(...structuredClone(list)); return true; },
    calls,
    get data() { return data; },
    get events() { return events; },
  };
}

/** Un « appareil » : stockage local, copie locale, client HTTP avec cookie, réseau coupable. */
async function device(name, pin, { storage = memoryStorage(), replica = memoryReplica(), http } = {}) {
  const c = http ?? srv.client();
  const me = http ? null : await c.login(name, pin);
  const net = { offline: false, loseNextResponse: false };
  const api = {
    async get(p) { if (net.offline) throw new TypeError('Failed to fetch'); return c.get(p); },
    async post(p, b) {
      if (net.offline) throw new TypeError('Failed to fetch');
      const r = await c.post(p, b);
      if (net.loseNextResponse) { net.loseNextResponse = false; throw new TypeError('network error'); }
      return r;
    },
  };
  const engine = createSyncEngine({ api, storage, replica, log: { warn() {}, error() {} }, setTimer: () => null, clearTimer: () => {} });
  await engine.init();
  if (me) engine.setSession(me.user.id);
  const ctx = () => ({ user: me.user, depotId: me.depotId, now: new Date() });
  return { engine, net, me, c, storage, replica, ctx, run: (op, params) => engine.submit(op, params, ctx()) };
}

const stockOf = (db, depotId, ean) => db.stocks[depotId]?.[ean] ?? 0;
const confirmedHash = () => srv.app.store.hash();

test('deux appareils : une saisie sur l\'un apparaît sur l\'autre ; états identiques au serveur', async () => {
  const a = await device('Sophie Martin', '2345');
  const b = await device('Marc Dubois', '3456');
  await a.engine.resync();
  await b.engine.resync();
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId]).find((k) => a.engine.db.stocks[a.me.depotId][k] >= 5);
  const was = stockOf(a.engine.db, a.me.depotId, ean);
  a.run('moveStock', { type: 'out', ean, qty: 2 });
  assert.equal(stockOf(a.engine.db, a.me.depotId, ean), was - 2, 'effet immédiat sur l\'appareil');
  assert.equal(a.engine.status().mine, 1);
  await a.engine.flush();
  assert.equal(a.engine.status().pending, 0);
  assert.equal(stockOf(srv.app.store.db, a.me.depotId, ean), was - 2);
  await b.engine.resync();
  assert.equal(stockOf(b.engine.db, a.me.depotId, ean), was - 2, 'visible sur l\'autre appareil');
  assert.equal(await a.engine.verify(), true);
  assert.equal(await b.engine.verify(), true);
  assert.equal(stateHash(b.engine.db), confirmedHash());
});

test('hors ligne : saisies conservées après fermeture de l\'application, envoyées au retour du réseau, mêmes identifiants', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  a.engine.persist();
  a.net.offline = true;
  const lyon = depotByCode(a.engine.db, 'DEP-02').id;
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId]).find((k) => a.engine.db.stocks[a.me.depotId][k] >= 6);
  const was = stockOf(a.engine.db, a.me.depotId, ean);
  a.run('moveStock', { type: 'out', ean, qty: 1 });
  const t = a.run('createTransfer', { toDepotId: lyon, ean, qty: 2 });
  assert.ok(t.transferId, 'transfert créé hors ligne');
  await a.engine.flush(); // échec réseau : nouvelle tentative programmée
  assert.equal(a.engine.status().reachable, false);
  assert.equal(JSON.parse(a.storage.getItem(KEYS.syncQueue)).length, 2, 'file d\'attente persistée');
  // l'application est fermée puis rouverte (même stockage, même copie locale)
  const again = await device(null, null, { storage: a.storage, replica: a.replica, http: a.c });
  again.engine.setSession(a.me.user.id);
  assert.equal(stockOf(again.engine.db, a.me.depotId, ean), was - 3, 'saisies hors ligne toujours visibles');
  assert.ok(again.engine.db.transfers[t.transferId]);
  await again.engine.flush();
  assert.equal(again.engine.status().pending, 0);
  assert.ok(srv.app.store.db.transfers[t.transferId], 'le serveur a créé le transfert avec le même identifiant');
  assert.equal(stockOf(srv.app.store.db, a.me.depotId, ean), was - 3);
  assert.equal(await again.engine.verify(), true);
});

test('appareil resté sur l\'ancien modèle : utilisable hors ligne, saisie conservée, base relue en entier au premier contact', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  a.engine.persist();
  // Copie locale telle que la version 3 l'écrivait : ni réparations, ni fiches, ni comptages
  const old = structuredClone(a.replica.data);
  for (const k of ['jobs', 'kits', 'counts']) delete old.db[k];
  delete old.db.meta.jobSeq;
  old.db.v = 6;
  const replica = memoryReplica();
  replica.save(old);
  const again = await device(null, null, { storage: a.storage, replica, http: a.c });
  again.engine.setSession(a.me.user.id);
  again.net.offline = true;
  const ctx = { user: a.me.user, depotId: a.me.depotId, now: new Date() };
  const ean = Object.keys(again.engine.db.stocks[a.me.depotId]).find((k) => again.engine.db.stocks[a.me.depotId][k] >= 3);
  const { id } = again.engine.submit('saveJob', { ref: 'HORS-LIGNE', lines: [{ ean, qty: 1 }] }, ctx);
  assert.deepEqual(Object.keys(again.engine.db.jobs), [id]);
  again.net.offline = false;
  await again.engine.flush();
  assert.ok(Object.keys(again.engine.db.jobs).length > 1, 'les réparations du serveur sont arrivées');
  assert.equal(srv.app.store.db.jobs[id].ref, 'HORS-LIGNE');
  assert.equal(again.engine.db.jobs[id].no, srv.app.store.db.jobs[id].no, 'numéro attribué par le serveur');
  assert.equal(await again.engine.verify(), true);
});

test('conflit entre deux sites hors ligne : le second refusé, motif signalé, base corrigée', async () => {
  const admin = await device('Administrateur', '1234');
  await admin.engine.resync();
  const paris = depotByCode(admin.engine.db, 'DEP-01').id;
  const ean = Object.keys(admin.engine.db.articles)[0];
  // Stock ramené à 4 (la démonstration est simulée jusqu'à l'instant présent : il peut déjà valoir 4)
  if (stockOf(admin.engine.db, paris, ean) !== 4) admin.engine.submit('adjustStock', { ean, qty: 4, reason: 'Inventaire' }, { ...admin.ctx(), depotId: paris });
  await admin.engine.flush();
  const s1 = await device('Sophie Martin', '2345');
  const s2 = await device('Julie Laurent', '4567');
  await s1.engine.resync();
  await s2.engine.resync();
  s1.net.offline = true;
  s2.net.offline = true;
  s1.run('moveStock', { type: 'out', ean, qty: 3 });
  s2.run('moveStock', { type: 'out', ean, qty: 3 });
  assert.equal(stockOf(s2.engine.db, paris, ean), 1, 'chacun voit sa sortie appliquée');
  const rejected = [];
  s2.engine.subscribe((type, d) => { if (type === 'rejected') rejected.push(...d); });
  s1.net.offline = false;
  await s1.engine.flush();
  s2.net.offline = false;
  await s2.engine.flush();
  assert.equal(rejected.length, 1);
  assert.match(rejected[0].message, /Stock insuffisant/);
  assert.match(rejected[0].label, /^Sortie · 3 × /);
  assert.equal(stockOf(s2.engine.db, paris, ean), 1, 'la base affichée reflète la vérité du serveur');
  assert.equal(stockOf(srv.app.store.db, paris, ean), 1);
  assert.equal(s2.engine.status().rejected.length, 1);
  s2.engine.acknowledgeRejected();
  assert.equal(s2.engine.status().rejected.length, 0);
});

test('réponse perdue : renvoi reconnu comme doublon, aucune double application', async () => {
  const a = await device('Karim Benali', '2468');
  await a.engine.resync();
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId])[0];
  const was = stockOf(srv.app.store.db, a.me.depotId, ean);
  a.run('moveStock', { type: 'in', ean, qty: 5 });
  a.net.loseNextResponse = true;
  await a.engine.flush(); // le serveur a appliqué, l'appareil ne le sait pas
  assert.equal(a.engine.status().pending, 1);
  assert.equal(stockOf(a.engine.db, a.me.depotId, ean), was + 5);
  await a.engine.flush();
  assert.equal(a.engine.status().pending, 0);
  assert.equal(stockOf(srv.app.store.db, a.me.depotId, ean), was + 5, 'appliqué une seule fois');
  assert.equal(stockOf(a.engine.db, a.me.depotId, ean), was + 5);
});

test('réponse perdue puis instantané : l\'opération déjà intégrée n\'est pas rejouée en double', async () => {
  const a = await device('Karim Benali', '2468');
  await a.engine.resync();
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId])[1];
  const was = stockOf(srv.app.store.db, a.me.depotId, ean);
  a.run('moveStock', { type: 'in', ean, qty: 2 });
  a.net.loseNextResponse = true;
  await a.engine.flush();
  a.engine.loadSnapshot((await a.c.get('/api/snapshot')).json);
  assert.equal(a.engine.status().pending, 0, 'retirée de la file grâce à la liste des opérations intégrées');
  assert.equal(stockOf(a.engine.db, a.me.depotId, ean), was + 2);
});

// ── Copie locale : un instantané, puis les seuls événements reçus ──
const someStock = (d, min = 4) => Object.keys(d.engine.db.stocks[d.me.depotId]).find((k) => d.engine.db.stocks[d.me.depotId][k] >= min);

test('copie locale : seuls les événements reçus sont écrits ; rouverte hors ligne, elle est à jour, saisie en attente comprise', async () => {
  const a = await device('Sophie Martin', '2345'), b = await device('Marc Dubois', '3456');
  await a.engine.resync();
  await b.engine.resync();
  assert.deepEqual(a.replica.calls, { save: 1, append: 0 }, 'première connexion : un instantané');
  const ean = someStock(a), was = stockOf(a.engine.db, a.me.depotId, ean), lyon = stockOf(a.engine.db, b.me.depotId, ean);
  a.run('moveStock', { type: 'out', ean, qty: 1 });
  await a.engine.flush(); // confirmée par le serveur
  b.run('moveStock', { type: 'in', ean, qty: 7 });
  await b.engine.flush();
  a.net.offline = true;
  a.run('moveStock', { type: 'out', ean, qty: 2 }); // en attente
  a.net.offline = false;
  await a.engine.resync(); // le mouvement de Marc arrive, celui de Sophie n'est pas encore parti
  a.engine.persist();
  a.engine.persist();
  assert.deepEqual(a.replica.calls, { save: 1, append: 1 }, 'toute la base n\'est pas réécrite, et rien l\'est deux fois');
  assert.deepEqual(a.replica.events.map((ev) => ev.v), [a.engine.version - 1, a.engine.version]);
  // Rouverte sans réseau
  const again = await device(null, null, { storage: a.storage, replica: a.replica, http: a.c });
  again.net.offline = true;
  assert.equal(again.engine.version, a.engine.version);
  assert.equal(stockOf(again.engine.db, b.me.depotId, ean), lyon + 7, 'mouvement d\'un collègue');
  assert.equal(stockOf(again.engine.db, a.me.depotId, ean), was - 3, 'le sien, confirmé, et celui qui attend');
  // Le réseau revient : la suite se prolonge, sans nouvel instantané, et l'état est exactement celui du serveur
  again.net.offline = false;
  again.engine.setSession(a.me.user.id);
  await again.engine.flush();
  again.engine.persist();
  assert.deepEqual(a.replica.calls, { save: 1, append: 2 });
  assert.equal(await again.engine.verify(), true);
  const third = await device(null, null, { storage: a.storage, replica: a.replica, http: a.c });
  assert.equal(stateHash(third.engine.db), confirmedHash());
});

test('copie locale remplacée par un autre onglet : le premier refait la sienne, aucun événement n\'est rattaché à la mauvaise base', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  const b = await device(null, null, { storage: a.storage, replica: a.replica, http: a.c }); // second onglet du même appareil
  b.engine.loadSnapshot((await a.c.get('/api/snapshot')).json);
  const ean = someStock(a);
  a.run('moveStock', { type: 'out', ean, qty: 1 });
  await a.engine.flush();
  a.engine.persist();
  await new Promise((r) => setTimeout(r));
  assert.deepEqual(a.replica.events, [], 'refusés : ils ne prolongent pas cette copie');
  a.engine.persist();
  assert.equal(a.replica.calls.save, 3, 'nouvel instantané');
  const again = await device(null, null, { storage: a.storage, replica: a.replica, http: a.c });
  assert.equal(stateHash(again.engine.db), confirmedHash());
});

test('copie locale : nouvel instantané quand la suite est longue et que l\'écran est caché, ou quand il y manque un événement', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  const empty = (n) => Array.from({ length: n }, (_, i) => ({ v: a.engine.version + 1 + i, patch: {} }));
  a.engine.applyEvents(empty(KEPT_EVENTS.quiet));
  a.engine.persist();
  assert.deepEqual(a.replica.calls, { save: 1, append: 1 });
  a.engine.applyEvents(empty(1));
  a.engine.persist();
  assert.deepEqual([a.replica.calls.save, a.replica.events.length, a.replica.data.v], [2, 0, a.engine.version]);
  // Un événement manque (stockage abîmé) : la suite n'est pas appliquée, et n'est plus prolongée
  a.engine.applyEvents(empty(3));
  a.engine.persist();
  a.replica.events.splice(1, 1);
  const again = await device(null, null, { storage: a.storage, replica: a.replica, http: a.c });
  assert.equal(again.engine.version, a.engine.version - 2);
  again.engine.persist();
  assert.deepEqual([a.replica.calls.save, a.replica.data.v], [3, again.engine.version]);
});

test('file partagée entre comptes : seules les opérations du compte connecté partent', async () => {
  const storage = memoryStorage();
  const julie = await device('Julie Laurent', '4567', { storage });
  await julie.engine.resync();
  julie.net.offline = true;
  const ean = Object.keys(julie.engine.db.stocks[julie.me.depotId]).find((k) => julie.engine.db.stocks[julie.me.depotId][k] >= 3);
  julie.run('moveStock', { type: 'out', ean, qty: 1 });
  // Julie se déconnecte ; Sophie se connecte sur le même appareil
  const sophie = await device('Sophie Martin', '2345', { storage, replica: julie.replica });
  await sophie.engine.resync();
  sophie.run('moveStock', { type: 'in', ean, qty: 1 });
  await sophie.engine.flush();
  const st = sophie.engine.status();
  assert.equal(st.mine, 0);
  assert.equal(st.pending, 1);
  assert.deepEqual(st.others, ['Julie Laurent']);
});

test('session expirée : les opérations restent en attente, état « expired » signalé', async () => {
  const a = await device('Léa Moreau', '1357');
  await a.engine.resync();
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId])[0];
  a.run('moveStock', { type: 'in', ean, qty: 1 });
  srv.app.auth.revokeUser(a.me.user.id);
  const states = [];
  a.engine.subscribe((type, d) => { if (type === 'auth') states.push(d); });
  await a.engine.flush();
  assert.deepEqual(states, ['expired']);
  assert.equal(a.engine.status().pending, 1);
});

test('contrôle d\'intégrité : une divergence est détectée et corrigée par un rechargement complet', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId])[0];
  a.engine.db.stocks[a.me.depotId][ean] += 1000; // corruption locale simulée
  assert.equal(await a.engine.verify(), false);
  assert.equal(await a.engine.verify(), true);
  assert.equal(stockOf(a.engine.db, a.me.depotId, ean), stockOf(srv.app.store.db, a.me.depotId, ean));
});

test('flux temps réel : événement manquant → rattrapage automatique', async () => {
  const a = await device('Sophie Martin', '2345');
  const b = await device('Marc Dubois', '3456');
  await a.engine.resync();
  await b.engine.resync();
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId])[2];
  const events = [];
  const unsub = srv.app.store.subscribe((ev) => events.push(ev));
  a.run('moveStock', { type: 'in', ean, qty: 1 });
  a.run('moveStock', { type: 'in', ean, qty: 1 });
  await a.engine.flush();
  unsub();
  assert.equal(events.length, 2);
  b.engine.receive(events[1]); // le premier s'est perdu
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(b.engine.version, events[1].v);
  assert.equal(stockOf(b.engine.db, a.me.depotId, ean), stockOf(srv.app.store.db, a.me.depotId, ean));
});

test('photos prises hors ligne, trop lourdes pour une seule requête : envoyées en plusieurs fois, la file se vide', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  a.net.offline = true;
  const photo = `data:image/jpeg;base64,${'A'.repeat(390_000)}`;
  const eans = Object.keys(a.engine.db.articles).slice(0, 8);
  for (const ean of eans) a.run('upsertArticle', { ...a.engine.db.articles[ean], photo });
  a.net.offline = false;
  await a.engine.flush();
  assert.equal(a.engine.status().pending, 0, a.engine.status().lastError);
  assert.ok(eans.every((ean) => srv.app.store.db.articles[ean].photo === photo));
});

test('opération plus lourde qu\'une requête : refusée à la saisie ; déjà en file, elle ne bloque pas les suivantes', async () => {
  const a = await device('Sophie Martin', '2345');
  await a.engine.resync();
  const rows = Array.from({ length: 5000 }, (_, i) => ({ _line: i + 2, ean13: String(40000000 + i), name: 'x'.repeat(500) }));
  assert.throws(() => a.run('importCatalogue', { rows }), (e) => e.isOpError && /plusieurs fois/.test(e.message));
  assert.equal(a.engine.status().pending, 0);
  // File laissée par une version antérieure de l'application
  a.net.offline = true;
  const ean = Object.keys(a.engine.db.stocks[a.me.depotId])[0];
  a.run('moveStock', { type: 'in', ean, qty: 1 });
  const [move] = JSON.parse(a.storage.getItem(KEYS.syncQueue));
  a.storage.setItem(KEYS.syncQueue, JSON.stringify([{ ...move, opId: 'tropgros0001', name: 'importCatalogue', params: { rows } }, move]));
  const was = stockOf(srv.app.store.db, a.me.depotId, ean);
  a.net.offline = false;
  await a.engine.flush();
  const s = a.engine.status();
  assert.equal(s.pending, 0, s.lastError);
  assert.match(s.rejected[0].message, /volumineuse/);
  assert.equal(stockOf(srv.app.store.db, a.me.depotId, ean), was + 1);
});

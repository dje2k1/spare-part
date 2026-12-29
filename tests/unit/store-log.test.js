// Journal local du mode autonome (js/core/store.js) : une opération n'écrit que son delta, et rien de ce qui peut
// arriver à un téléphone (coupure entre deux écritures, stockage plein, deux onglets, mise à jour) ne perd ou ne
// mélange des données.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, LOG_CHARS } from '../../js/core/store.js';
import { KEYS, DB_VERSION } from '../../js/core/config.js';
import { normalizeDb } from '../../js/core/schema.js';
import { moveStock, adjustStock, createTransfer, receiveTransfer, undoMovement, upsertArticle, setArticleLocation } from '../../js/core/ops.js';
import { NOW, memoryStorage, smallDb, ctxFor, IDS, EAN, prng } from './helpers.js';

const open = (storage) => { const s = createStore({ storage, now: () => NOW }); s.load(); return s; };
const fresh = (opts) => { const storage = memoryStorage(opts); const s = createStore({ storage, now: () => NOW }); s.replace(smallDb()); return { storage, s }; };
const setZip = (s, n) => s.run((db) => { db.stocks[IDS.paris][EAN.zip] = n; });
const zip = (s) => s.db.stocks[IDS.paris][EAN.zip];
const lines = (storage) => storage.getItem(KEYS.log).split('\n').length - 1;
/** Une base est comparée sous sa forme assainie : c'est elle que l'application charge. */
const canon = (db) => JSON.stringify(normalizeDb(JSON.parse(JSON.stringify(db)), NOW).db);

test('une opération n\'écrit que son delta ; la base relue est identique', () => {
  const { storage, s } = fresh();
  const snapshot = storage.getItem(KEYS.db);
  s.run((db) => moveStock(db, ctxFor(db, 'opParis'), { type: 'out', ean: EAN.zip, qty: 3 }));
  assert.equal(storage.getItem(KEYS.db), snapshot, 'instantané intact');
  assert.equal(lines(storage), 1);
  assert.ok(storage.getItem(KEYS.log).length < 1500, `${storage.getItem(KEYS.log).length} caractères écrits`);
  assert.equal(canon(open(storage).db), canon(s.db));
  assert.equal(open(storage).db.meta.rev, s.db.meta.rev);
});

test('suite aléatoire d\'opérations réelles : relue à chaque étape, la base est la même', () => {
  const { storage, s } = fresh();
  const rnd = prng(42);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const eans = [EAN.zip, EAN.button, EAN.clasp];
  const done = [];
  const pending = [];
  const go = (key, op, p) => { try { return s.run((db) => op(db, ctxFor(db, key), p)); } catch (e) { if (!e.isOpError) throw e; return null; } };
  for (let i = 0; i < 300; i++) {
    const k = Math.floor(rnd() * 8);
    if (k <= 1) { const r = go('opParis', moveStock, { type: 'in', ean: pick(eans), qty: 1 + Math.floor(rnd() * 9), locCode: rnd() < 0.3 ? 'R9-A1-E1' : undefined }); if (r) done.push(r.historyId); }
    if (k === 2) { const r = go('opParis', moveStock, { type: 'out', ean: pick(eans), qty: 1 + Math.floor(rnd() * 5) }); if (r) done.push(r.historyId); }
    if (k === 3) go('mgrParis', adjustStock, { ean: pick(eans), qty: Math.floor(rnd() * 40), reason: 'Inventaire' });
    if (k === 4) { const r = go('opParis', createTransfer, { ean: pick(eans), qty: 1, toDepotId: IDS.lyon }); if (r) pending.push(r.transferId); }
    if (k === 5 && pending.length) go('opLyon', receiveTransfer, { id: pending.shift() });
    if (k === 6 && done.length) go('opParis', undoMovement, { historyId: done.pop() });
    if (k === 7) go('mgrParis', rnd() < 0.5 ? upsertArticle : setArticleLocation, rnd() < 0.5 ? { ean: pick(eans), name: `Pièce ${i}` } : { ean: pick(eans), code: `R${1 + (i % 4)}-A1-E1` });
    if (rnd() < 0.05) s.compact({ force: true });
    if (i % 10 === 0) assert.equal(canon(open(storage).db), canon(s.db), `étape ${i}`);
  }
  assert.ok(done.length + pending.length > 0);
  assert.equal(canon(open(storage).db), canon(s.db));
});

test('compaction : instantané à jour, journal vidé, même base ; sans effet s\'il n\'y a rien à faire', () => {
  const { storage, s } = fresh();
  assert.equal(s.compact({ force: true }), false, 'rien à compacter');
  setZip(s, 7);
  assert.equal(s.compact(), false, 'journal encore petit');
  assert.equal(s.compact({ force: true }), true);
  assert.equal(lines(storage), 0);
  assert.equal(JSON.parse(storage.getItem(KEYS.db)).stocks[IDS.paris][EAN.zip], 7);
  setZip(s, 8);
  assert.equal(zip(open(storage)), 8, 'le journal reprend après la compaction');
});

test('journal volumineux : instantané automatique, la taille reste bornée', () => {
  const { storage, s } = fresh();
  const big = 'x'.repeat(100);
  for (let i = 0; i < 900; i++) s.run((db) => moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: EAN.zip, qty: 1, note: big }));
  assert.ok(storage.getItem(KEYS.log).length < LOG_CHARS.hard);
  assert.equal(zip(open(storage)), 920);
});

test('coupure entre l\'instantané et l\'en-tête du journal : rien n\'est perdu ni rejoué deux fois', () => {
  const { storage, s } = fresh();
  s.run((db) => moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: EAN.zip, qty: 5 }));
  s.run((db) => moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: EAN.zip, qty: 5 }));
  const oldLog = storage.getItem(KEYS.log);
  s.compact({ force: true });
  storage.setItem(KEYS.log, oldLog); // comme si la seconde écriture n'avait pas eu lieu
  const s2 = open(storage);
  assert.equal(zip(s2), 30);
  assert.equal(s2.db.history.length, 2);
  setZip(s2, 31);
  assert.equal(zip(open(storage)), 31, 'le stockage se répare au premier enregistrement');
});

test('dernière ligne tronquée : seules les opérations illisibles manquent, pas de quarantaine', () => {
  const { storage, s } = fresh();
  setZip(s, 11);
  setZip(s, 12);
  storage.setItem(KEYS.log, storage.getItem(KEYS.log).slice(0, -20));
  const s2 = open(storage);
  assert.equal(s2.status.recovered, false);
  assert.equal(zip(s2), 11);
  setZip(s2, 13);
  assert.equal(zip(open(storage)), 13);
});

test('journal étranger ou illisible : ignoré, l\'instantané fait foi', () => {
  for (const log of ['', 'n\'importe quoi', '#1:2:zzz\n{"r":2,"p":{}}', '{"r":2}', '#']) {
    const { storage } = fresh();
    storage.setItem(KEYS.log, log);
    const s = open(storage);
    assert.equal(zip(s), 20, JSON.stringify(log));
    setZip(s, 21);
    assert.equal(zip(open(storage)), 21, JSON.stringify(log));
  }
});

test('instantané réécrit par une ancienne version : son journal n\'est pas rejoué dessus', () => {
  const { storage, s } = fresh();
  setZip(s, 50);
  const old = JSON.parse(storage.getItem(KEYS.db)); // une version 3.x ignore le journal et réécrit la base entière
  old.meta.rev += 1;
  old.stocks[IDS.paris][EAN.zip] = 4;
  storage.setItem(KEYS.db, JSON.stringify(old));
  assert.equal(zip(open(storage)), 4);
});

test('changement de version du schéma : journal rejoué, puis instantané refait au premier enregistrement', () => {
  const { storage, s } = fresh();
  setZip(s, 9);
  const text = storage.getItem(KEYS.db).replace(`"v":${DB_VERSION}`, `"v":${DB_VERSION - 1}`);
  storage.setItem(KEYS.db, text);
  const s2 = open(storage);
  assert.equal(zip(s2), 9, 'les opérations de l\'ancienne version sont reprises');
  setZip(s2, 10);
  assert.equal(JSON.parse(storage.getItem(KEYS.db)).v, DB_VERSION);
  assert.equal(JSON.parse(storage.getItem(KEYS.db)).stocks[IDS.paris][EAN.zip], 10);
});

test('stockage plein au journal : l\'instantané prend le relais, l\'opération est enregistrée', () => {
  const { storage, s } = fresh();
  const real = storage.setItem;
  storage.setItem = (k, v) => { if (k === KEYS.log && String(v).includes('\n')) throw new Error('QuotaExceededError'); real(k, v); };
  const events = [];
  s.subscribe((e) => events.push(e));
  setZip(s, 33);
  assert.equal(zip(open(storage)), 33);
  assert.ok(!events.includes('save-error'));
});

test('stockage bloqué puis rétabli : les opérations gardées en mémoire ne sont ni annulées ni perdues', () => {
  const { storage, s } = fresh();
  const real = storage.setItem;
  storage.setItem = () => { throw new Error('QuotaExceededError'); };
  const events = [];
  s.subscribe((e) => events.push(e));
  setZip(s, 41);
  s.run((db) => { db.stocks[IDS.paris][EAN.button] = 77; });
  assert.ok(events.includes('save-error'));
  assert.equal(zip(s), 41, 'l\'opération suivante n\'a pas rechargé l\'ancienne base');
  storage.setItem = real;
  s.run((db) => { db.stocks[IDS.paris][EAN.clasp] = 5; });
  const back = open(storage).db.stocks[IDS.paris];
  assert.deepEqual([back[EAN.zip], back[EAN.button], back[EAN.clasp]], [41, 77, 5]);
  assert.ok(events.lastIndexOf('saved') > events.lastIndexOf('save-error'));
});

test('deux onglets : chacun reprend les opérations de l\'autre avant d\'écrire', () => {
  const { storage, s: a } = fresh();
  const b = open(storage);
  setZip(a, 21);
  b.run((db) => { db.stocks[IDS.paris][EAN.button] = 99; });
  assert.equal(zip(b), 21, 'l\'opération de l\'onglet A est là');
  const seen = [];
  a.subscribe((e) => seen.push(e));
  assert.equal(a.catchUp(), true);
  assert.equal(a.catchUp(), false, 'rien de nouveau');
  assert.deepEqual(seen, ['reloaded']);
  assert.equal(a.db.stocks[IDS.paris][EAN.button], 99);
  b.compact({ force: true });
  setZip(a, 22);
  b.run((db) => { db.stocks[IDS.paris][EAN.zip] += 1; });
  assert.equal(zip(open(storage)), 23);
  assert.equal(canon(open(storage).db), canon(b.db));
});

test('deux onglets : base remplacée ailleurs avec le même numéro de révision → rechargée, jamais mélangée', () => {
  const { storage, s: a } = fresh();
  const b = open(storage);
  const other = smallDb();
  other.stocks[IDS.paris][EAN.zip] = 500;
  other.meta.rev = a.db.meta.rev - 1; // après enregistrement : exactement la révision connue de l'onglet A
  b.replace(other);
  assert.equal(b.db.meta.rev, a.db.meta.rev);
  a.run((db) => { db.stocks[IDS.paris][EAN.button] += 1; });
  const back = open(storage).db.stocks[IDS.paris];
  assert.equal(back[EAN.zip], 500);
  assert.equal(back[EAN.button], 4);
});

test('remplacement impossible (stockage plein) : l\'ancienne base reste complète sur l\'appareil', () => {
  const { storage, s } = fresh();
  setZip(s, 15);
  const real = storage.setItem;
  const next = smallDb();
  next.meta.createdAt = '2001-01-01T00:00:00.000Z';
  storage.setItem = (k, v) => { if (String(v).includes('2001-01-01')) throw new Error('QuotaExceededError'); real(k, v); };
  assert.equal(s.replace(next), false);
  assert.equal(zip(open(storage)), 15);
});

test('données illisibles : l\'instantané ET son journal sont mis de côté', () => {
  const { storage, s } = fresh();
  setZip(s, 3);
  const log = storage.getItem(KEYS.log);
  storage.setItem(KEYS.db, '{cassé');
  assert.equal(open(storage).status.recovered, true);
  assert.equal(storage.getItem(`${KEYS.db}.corrupt`), '{cassé');
  assert.equal(storage.getItem(`${KEYS.log}.corrupt`), log);
});

test('version : augmente à chaque changement visible (clé de mémoïsation)', () => {
  const { s } = fresh();
  const v = s.version;
  setZip(s, 1);
  assert.ok(s.version > v);
  const w = s.version;
  s.compact({ force: true });
  assert.equal(s.version, w, 'un simple enregistrement ne change rien à l\'écran');
});

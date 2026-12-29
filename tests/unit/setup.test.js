// Mise en service (étapes, sauvegarde à refaire) et emplacements : ce que l'administration et l'accueil affichent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setupSteps, backupState } from '../../js/core/setup.js';
import { briefing } from '../../js/core/planning.js';
import { depotPlaces, placeStats, planModel, locCode } from '../../js/core/queries.js';
import * as ops from '../../js/core/ops.js';
import { saveSupplier } from '../../js/core/ops-orders.js';
import { emptyDb } from '../../js/core/schema.js';
import { NOW, IDS, EAN, ORG, FAKE_PIN, smallDb, orgDb, ctxFor } from './helpers.js';

const DAY = 86_400_000;
const left = (db, depotId) => setupSteps(db, depotId).filter((s) => !s.done).map((s) => s.key);

test('mise en service : chaque étape se coche dès que la base le montre', () => {
  const db = emptyDb(NOW);
  db.depots[IDS.paris] = { id: IDS.paris, name: 'Atelier Paris', location: '', code: 'DEP-01', kind: 'atelier' };
  db.users[IDS.admin] = { id: IDS.admin, name: 'Administrateur', role: 'admin', depotId: IDS.paris, pin: { ...FAKE_PIN } };
  db.stocks[IDS.paris] = {};
  const admin = ctxFor(db, 'admin');
  assert.deepEqual(left(db, IDS.paris), ['places', 'suppliers', 'catalogue', 'stock', 'users']);
  saveSupplier(db, admin, { name: 'YKK France', leadDays: 12 });
  assert.deepEqual(left(db, IDS.paris), ['places', 'catalogue', 'stock', 'users']);
  ops.saveLocations(db, admin, { depotId: IDS.paris, codes: ['R1-A1-E1', 'R1-A1-E2'] });
  assert.deepEqual(left(db, IDS.paris), ['catalogue', 'stock', 'users']);
  ops.upsertArticle(db, admin, { ean: EAN.zip, name: 'Zip', price: 1, threshold: 5 });
  assert.deepEqual(left(db, IDS.paris), ['stock', 'users']);
  ops.moveStock(db, admin, { type: 'in', ean: EAN.zip, qty: 3 });
  ops.saveUser(db, admin, { name: 'Julie', role: 'operator', depotId: IDS.paris, pin: { ...FAKE_PIN } });
  assert.deepEqual(left(db, IDS.paris), []);
  assert.ok(setupSteps(db, IDS.paris).every((s) => s.title && s.text && s.icon && s.to));
});

test('mise en service d\'un entrepôt central : il commence par les ateliers', () => {
  const db = emptyDb(NOW);
  db.depots[ORG.central] = { id: ORG.central, name: 'Entrepôt', location: '', code: 'CEN', kind: 'central' };
  assert.equal(left(db, ORG.central)[0], 'depots');
  assert.ok(!left(orgDb(), ORG.central).includes('depots'));
  assert.ok(!setupSteps(orgDb(), IDS.paris).some((s) => s.key === 'depots' || s.key === 'suppliers'), 'un atelier livré par l\'entrepôt n\'a ni dépôt ni fournisseur à créer');
});

test('sauvegarde à refaire : une semaine ET trente modifications, jamais en démonstration', () => {
  const db = smallDb();
  const later = new Date(NOW.getTime() + 8 * DAY);
  Object.assign(db.meta, { rev: 40, lastBackupRev: 0, lastBackupAt: null });
  assert.deepEqual(backupState(db, later), { at: null, days: 8, changes: 40, due: true }, 'jamais sauvegardée : compte depuis la création');
  assert.equal(backupState(db, new Date(NOW.getTime() + 2 * DAY)).due, false, 'trop tôt');
  Object.assign(db.meta, { lastBackupAt: NOW.toISOString(), lastBackupRev: 20 });
  assert.equal(backupState(db, later).due, false, 'vingt modifications seulement');
  Object.assign(db.meta, { rev: 60, demo: true });
  assert.equal(backupState(db, later).due, false, 'données de démonstration');
});

test('« Votre journée » : la sauvegarde n\'est rappelée qu\'à l\'administrateur d\'un appareil autonome', () => {
  const db = smallDb();
  db.meta.rev = 50;
  const now = new Date(NOW.getTime() + 9 * DAY);
  const has = (role, local) => briefing(db, { depotId: IDS.paris, role, now, local }).some((i) => i.key === 'backup');
  assert.deepEqual([has('admin', true), has('manager', true), has('operator', true), has('admin', false)], [true, false, false, false]);
  assert.match(briefing(db, { depotId: IDS.paris, role: 'admin', now, local: true }).find((i) => i.key === 'backup').text, /50 modifications/);
});

test('emplacements : ordre de marche (R2 avant R10), pièces, unités et état de chacun', () => {
  const db = smallDb();
  ops.saveLocations(db, ctxFor(db, 'mgrParis'), { depotId: IDS.paris, codes: ['R10-A1', 'R2-A10', 'R2-A9'] });
  assert.deepEqual(depotPlaces(db, IDS.paris).map(locCode), ['R1-A1-E1-C1', 'R1-A2-E1-C1', 'R2-A9', 'R2-A10', 'R10-A1']);
  db.articles[EAN.button].locations = { [IDS.paris]: [IDS.locA], [IDS.lyon]: [IDS.locLyon] };
  db.articles[EAN.clasp].locations = { [IDS.paris]: [IDS.locB] };
  const stats = Object.fromEntries(placeStats(db, IDS.paris).map((s) => [s.code, [s.refs, s.units, s.alerts, s.state]]));
  assert.deepEqual(stats['R1-A1-E1-C1'], [2, 23, 1, 'alert'], 'zip (20) et bouton (3, sous son seuil de 5)');
  assert.deepEqual(stats['R1-A2-E1-C1'], [1, 0, 0, 'zero']);
  assert.deepEqual(stats['R2-A9'], [0, 0, 0, 'empty']);
  const plan = planModel(db, IDS.paris);
  assert.deepEqual([plan.total, plan.occupied, plan.alerts, plan.racks.map((r) => r.name)], [5, 1, 1, ['R1', 'R2', 'R10']], 'le plan compte les mêmes emplacements');
});

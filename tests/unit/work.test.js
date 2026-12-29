// Opérations et requêtes de l'atelier : mouvements groupés, fiches de montage, réparations, équivalences,
// comptage tournant, classes ABC, rappel de commande, passage du modèle v6 au modèle v7.
import test from 'node:test';
import assert from 'node:assert/strict';
import { OPS } from '../../js/core/registry.js';
import { emptyDb, normalizeDb, completeDb } from '../../js/core/schema.js';
import { DB_VERSION, LIMITS } from '../../js/core/config.js';
import { stockOf, reservedIndex, reorderList, flowOf } from '../../js/core/queries.js';
import { weekOf } from '../../js/core/ops-kit.js';
import {
  openJobs, jobDetail, pastJobs, jobsWaitingFor, kitState, kitMissing, kitList, kitsWith, alternatives,
  abcClasses, dormantStock, usefulElsewhere, countPlan, firstOf, gapsToSettle, stockReliability, journalDays, inventoryRows, inventoryScope, COUNT_DAYS, STALE_DAYS,
} from '../../js/core/work.js';
import { weeklyReport } from '../../js/core/planning.js';
import { NOW, IDS, EAN, ORG, orgDb, smallDb, ctxFor, expectOpError } from './helpers.js';

const DAY = 86_400_000;
const { zip, button, clasp } = EAN;
const at = (ms) => new Date(NOW.getTime() + ms);
const usageOf = (db, ean, depot = IDS.paris) => Object.values(db.usage[depot]?.[ean] ?? {}).reduce((a, b) => a + b, 0);
const last = (db) => db.history[0];

// ── Mouvements groupés ──
test('sortie groupée : tout passe, une seule trace d\'audit, un même batchId, consommation comptée', () => {
  const db = smallDb();
  const r = OPS.moveBatch(db, ctxFor(db, 'opParis'), { type: 'out', lines: [{ ean: zip, qty: 4 }, { ean: button, qty: 2 }, { ean: zip, qty: '1' }], reason: 'Production' });
  assert.deepEqual(r.lines.map((l) => [l.ean, l.qty, l.stock, l.alert]), [[zip, 5, 15, false], [button, 2, 1, true]], 'les doublons s\'additionnent');
  assert.equal(r.units, 7);
  assert.equal(db.audit.length, 1);
  assert.match(db.audit[0].action, /Sortie groupée : 2 références, 7 pièces/);
  assert.deepEqual([...new Set(db.history.map((h) => h.batchId))], [r.batchId]);
  assert.equal(db.history.find((h) => h.ean === zip).loc, 'R1-A1-E1-C1');
  assert.equal(usageOf(db, zip), 5);
});

test('sortie groupée : une pièce manque, RIEN ne sort — le message nomme la pièce', () => {
  const db = smallDb();
  const before = JSON.stringify(db);
  expectOpError(() => OPS.moveBatch(db, ctxFor(db, 'opParis'), { type: 'out', lines: [{ ean: zip, qty: 4 }, { ean: button, qty: 9 }] }), /Bouton doré \(3 en stock, 9 demandées\)/);
  assert.equal(JSON.stringify(db), before);
  for (const bad of [{}, { type: 'x', lines: [] }, { type: 'in', lines: [] }, { type: 'in', lines: 'abc' }, { type: 'in', lines: [{ ean: EAN.ghost, qty: 1 }] }, { type: 'in', lines: [{ ean: zip, qty: 0 }] },
    { type: 'in', lines: Array.from({ length: LIMITS.batchLines + 1 }, () => ({ ean: zip, qty: 1 })) }]) {
    expectOpError(() => OPS.moveBatch(db, ctxFor(db, 'opParis'), bad));
  }
  assert.equal(JSON.stringify(db), before);
});

test('annulation groupée : stock, consommation et historique rétablis ; une ligne déjà annulée est ignorée', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const r = OPS.moveBatch(db, ctx, { type: 'out', lines: [{ ean: zip, qty: 4 }, { ean: button, qty: 2 }] });
  OPS.undoMovement(db, ctx, { historyId: db.history.find((h) => h.ean === zip).id });
  assert.equal(stockOf(db, IDS.paris, zip), 20);
  const u = OPS.undoBatch(db, { ...ctx, now: at(60_000) }, { batchId: r.batchId });
  assert.deepEqual([u.lines, u.units], [1, 2]);
  assert.equal(stockOf(db, IDS.paris, zip), 20, 'pas annulé deux fois');
  assert.equal(stockOf(db, IDS.paris, button), 3);
  assert.equal(usageOf(db, zip) + usageOf(db, button), 0);
  expectOpError(() => OPS.undoBatch(db, ctx, { batchId: r.batchId }), /déjà annulé/);
  expectOpError(() => OPS.undoBatch(db, ctx, { batchId: 'inconnu00000' }), /introuvable/);
  expectOpError(() => OPS.undoBatch(db, ctx, {}), /introuvable/);
});

test('annulation groupée : ni par un collègue, ni après 15 minutes, ni si une pièce entrée est déjà repartie', () => {
  const db = smallDb();
  const mine = ctxFor(db, 'mgrParis');
  const r = OPS.moveBatch(db, mine, { type: 'in', lines: [{ ean: clasp, qty: 5 }, { ean: zip, qty: 1 }] });
  expectOpError(() => OPS.undoBatch(db, ctxFor(db, 'opParis'), { batchId: r.batchId }), /vos propres mouvements/);
  expectOpError(() => OPS.undoBatch(db, { ...mine, now: at(LIMITS.undoWindowMs + 1000) }, { batchId: r.batchId }), /Délai/);
  OPS.moveStock(db, ctxFor(db, 'opParis'), { type: 'out', ean: clasp, qty: 3 });
  const before = JSON.stringify(db);
  expectOpError(() => OPS.undoBatch(db, mine, { batchId: r.batchId }), /Fermoir clip a déjà été consommé/);
  assert.equal(JSON.stringify(db), before, 'aucune ligne annulée à moitié');
});

// ── Fiches de montage ──
test('fiche de montage : création, modification, nom unique, réservée aux responsables', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const { id } = OPS.saveKit(db, mgr, { name: '  Rabat  magnétique ', lines: [{ ean: zip, qty: 1 }, { ean: button, qty: 2 }], note: 'Coller avant de riveter' });
  assert.deepEqual(db.kits[id].lines, [{ ean: zip, qty: 1 }, { ean: button, qty: 2 }]);
  assert.equal(db.kits[id].name, 'Rabat magnétique');
  expectOpError(() => OPS.saveKit(db, ctxFor(db, 'opParis'), { name: 'X', lines: [{ ean: zip, qty: 1 }] }), /non autorisée/);
  expectOpError(() => OPS.saveKit(db, mgr, { name: 'RABAT MAGNÉTIQUE', lines: [{ ean: zip, qty: 1 }] }), /porte déjà ce nom/);
  expectOpError(() => OPS.saveKit(db, mgr, { name: 'Vide', lines: [] }), /au moins une pièce/);
  expectOpError(() => OPS.saveKit(db, mgr, { name: '', lines: [{ ean: zip, qty: 1 }] }), /nom/);
  OPS.saveKit(db, mgr, { id, name: 'Rabat magnétique', lines: [{ ean: zip, qty: 3 }] });
  assert.deepEqual(db.kits[id].lines, [{ ean: zip, qty: 3 }]);
  assert.equal(db.kits[id].createdBy, 'Sophie Martin');
  expectOpError(() => OPS.deleteArticle(db, { ...mgr }, { ean: zip }), /en stock/);
  db.stocks[IDS.paris][zip] = 0; db.stocks[IDS.lyon][zip] = 0;
  expectOpError(() => OPS.deleteArticle(db, mgr, { ean: zip }), /fiche de montage « Rabat magnétique »/);
  OPS.deleteKit(db, mgr, { id });
  assert.deepEqual(db.kits, {});
  OPS.deleteArticle(db, mgr, { ean: zip });
  expectOpError(() => OPS.deleteKit(db, mgr, { id }), /introuvable/);
});

test('combien de montages : la pièce la plus rare décide, les réservations comptent', () => {
  const db = smallDb();
  const { id } = OPS.saveKit(db, ctxFor(db, 'mgrParis'), { name: 'Sac', lines: [{ ean: zip, qty: 2 }, { ean: button, qty: 1 }] });
  let s = kitState(db, IDS.paris, db.kits[id]);
  assert.equal(s.builds, 3);
  assert.deepEqual(s.limiting.map((l) => l.ean), [button]);
  assert.equal(s.cost, 2 * 1.6 + 1.2);
  assert.deepEqual(kitMissing(s, 5), [{ ean: button, name: 'Bouton doré', qty: 2 }]);
  assert.deepEqual(kitMissing(s, 3), []);
  OPS.saveJob(db, ctxFor(db, 'opParis'), { ref: 'A', lines: [{ ean: button, qty: 2 }] });
  s = kitState(db, IDS.paris, db.kits[id]);
  assert.equal(s.builds, 1, '3 boutons, dont 2 réservés');
  assert.equal(kitList(db, IDS.lyon)[0].builds, 0);
  assert.deepEqual(kitsWith(db, button).map((k) => k.name), ['Sac']);
  assert.deepEqual(kitsWith(db, clasp), []);
});

// ── Réparations ──
test('réparation : elle réserve sans toucher au stock, puis prélève ; les compteurs suivent', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const { id, no } = OPS.saveJob(db, ctx, { ref: 'SAV-204', title: 'Zip à changer', due: '2026-10-12', lines: [{ ean: zip, qty: 2 }, { ean: button, qty: 2 }] });
  assert.equal(no, 1);
  assert.equal(stockOf(db, IDS.paris, zip), 20);
  assert.deepEqual([...reservedIndex(db, IDS.paris)], [[zip, 2], [button, 2]]);
  assert.equal(reservedIndex(db, IDS.lyon).size, 0);
  const r = OPS.takeForJob(db, ctx, { id, lines: [{ ean: zip, qty: 2 }, { ean: button, qty: 1 }] });
  assert.equal(r.closed, false);
  assert.equal(stockOf(db, IDS.paris, zip), 18);
  assert.deepEqual(db.jobs[id].lines.map((l) => [l.ean, l.qty, l.used]), [[zip, 2, 2], [button, 2, 1]]);
  assert.deepEqual([...reservedIndex(db, IDS.paris)], [[button, 1]]);
  assert.ok(db.history.every((h) => h.jobId === id && h.batchId === r.batchId && h.reason === 'Réparation'));
  assert.equal(usageOf(db, zip), 2);
  const v = openJobs(db, IDS.paris, NOW)[0];
  assert.deepEqual([v.state, v.left, v.used, v.planned, v.late, v.today], ['ready', 1, 3, 4, false, false]);
  OPS.closeJob(db, ctx, { id });
  assert.equal(reservedIndex(db, IDS.paris).size, 0, 'close : ce qui restait réservé est libéré');
  assert.equal(openJobs(db, IDS.paris, NOW).length, 0);
  assert.equal(pastJobs(db, IDS.paris)[0].closedBy, 'Julie Laurent');
  expectOpError(() => OPS.takeForJob(db, ctx, { id, lines: [{ ean: zip, qty: 1 }] }), /close : rouvrez-la/);
  OPS.reopenJob(db, ctx, { id });
  assert.equal(db.jobs[id].status, 'open');
  assert.equal(db.jobs[id].closedAt, undefined);
  assert.equal(reservedIndex(db, IDS.paris).get(button), 1);
});

test('réparation : pièce non prévue ajoutée, pièce équivalente à la place de la pièce prévue', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const { id } = OPS.saveJob(db, ctx, { ref: 'B', lines: [{ ean: button, qty: 5 }] });
  OPS.takeForJob(db, ctx, { id, lines: [{ ean: button, qty: 3 }] });
  OPS.moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: clasp, qty: 4 });
  OPS.takeForJob(db, ctx, { id, lines: [{ ean: clasp, qty: 2, instead: button }, { ean: zip, qty: 1 }] });
  assert.deepEqual(db.jobs[id].lines.map((l) => [l.ean, l.qty, l.used]), [[button, 3, 3], [clasp, 2, 2], [zip, 0, 1]]);
  assert.equal(reservedIndex(db, IDS.paris).size, 0, 'la réservation a suivi l\'équivalente');
  assert.deepEqual(jobDetail(db, id, NOW).lines.map((l) => l.extra), [0, 0, 1]);
});

test('réparation : le même dossier modifié à deux, un champ absent reste inchangé', () => {
  const db = smallDb();
  const a = ctxFor(db, 'opParis'), b = ctxFor(db, 'mgrParis');
  const { id } = OPS.saveJob(db, a, { ref: 'C', title: 'Fermoir', note: 'Client pressé', due: '2026-11-02', lines: [{ ean: zip, qty: 1 }] });
  OPS.saveJob(db, b, { id, lines: [{ ean: button, qty: 2 }] });
  assert.deepEqual(db.jobs[id].lines.map((l) => [l.ean, l.qty]), [[zip, 1], [button, 2]]);
  assert.deepEqual([db.jobs[id].title, db.jobs[id].note, db.jobs[id].due], ['Fermoir', 'Client pressé', '2026-11-02']);
  OPS.takeForJob(db, a, { id, lines: [{ ean: zip, qty: 1 }] });
  OPS.saveJob(db, b, { id, due: '', lines: [{ ean: zip, qty: 0 }, { ean: button, qty: 0 }] });
  assert.equal(db.jobs[id].due, undefined);
  assert.deepEqual(db.jobs[id].lines.map((l) => [l.ean, l.qty, l.used]), [[zip, 0, 1]], 'une pièce déjà prélevée ne disparaît pas du dossier');
  OPS.saveJob(db, b, { id, replace: true, lines: [{ ean: clasp, qty: 3 }] });
  assert.deepEqual(db.jobs[id].lines.map((l) => [l.ean, l.qty, l.used]), [[zip, 0, 1], [clasp, 3, 0]]);
  for (const bad of [{}, { ref: ' ' }, { ref: 'x', due: '12/10/2026' }, { ref: 'x', due: '2026-13-40' }, { ref: 'x', lines: [{ ean: EAN.ghost, qty: 1 }] }, { ref: 'x', kitId: '__proto__' }, { id: 'inconnu00000', ref: 'x' }]) {
    expectOpError(() => OPS.saveJob(db, a, bad));
  }
  expectOpError(() => OPS.saveJob(db, ctxFor(db, 'opLyon'), { id, title: 'x' }), /Accès refusé/);
});

test('réparation : rendre des pièces, annuler avec ou sans retour en stock ; la consommation est corrigée à sa date', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const { id } = OPS.saveJob(db, ctx, { ref: 'D', lines: [{ ean: zip, qty: 6 }] });
  OPS.takeForJob(db, ctx, { id, lines: [{ ean: zip, qty: 6 }] });
  const week = weekOf(NOW);
  const later = { ...ctx, now: at(9 * DAY) };
  expectOpError(() => OPS.returnFromJob(db, later, { id, lines: [{ ean: zip, qty: 7 }] }), /6 prélevées/);
  OPS.returnFromJob(db, later, { id, lines: [{ ean: zip, qty: 2 }] });
  assert.equal(stockOf(db, IDS.paris, zip), 16);
  assert.equal(db.usage[IDS.paris][zip][week], 4, 'retiré de la semaine du prélèvement, pas de celle du retour');
  assert.equal(last(db).reason, 'Retour de réparation');
  assert.equal(weeklyReport(db, IDS.paris, at(9 * DAY), { days: 30 }).top[0].units, 4);
  expectOpError(() => OPS.undoMovement(db, later, { historyId: last(db).id }), /reviennent d'une réparation/);
  expectOpError(() => OPS.cancelJob(db, later, { id }), /reviennent en stock/);
  OPS.cancelJob(db, later, { id, restock: true });
  assert.equal(stockOf(db, IDS.paris, zip), 20);
  assert.equal(usageOf(db, zip), 0);
  assert.equal(db.jobs[id].status, 'cancelled');

  const { id: id2 } = OPS.saveJob(db, ctx, { ref: 'E', lines: [{ ean: zip, qty: 1 }] });
  OPS.takeForJob(db, ctx, { id: id2, lines: [{ ean: zip, qty: 1 }] });
  OPS.cancelJob(db, ctx, { id: id2, restock: false });
  assert.equal(stockOf(db, IDS.paris, zip), 19, 'pièces perdues : elles restent sorties');
});

test('« prélever et terminer » s\'annule d\'un seul appui : pièces rendues ET dossier rouvert', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const { id } = OPS.saveJob(db, ctx, { ref: 'F', lines: [{ ean: zip, qty: 1 }, { ean: button, qty: 1 }] });
  const r = OPS.takeForJob(db, ctx, { id, lines: [{ ean: zip, qty: 1 }, { ean: button, qty: 1 }], close: true });
  assert.equal(r.closed, true);
  const u = OPS.undoBatch(db, ctx, { batchId: r.batchId });
  assert.equal(u.jobId, id);
  assert.equal(db.jobs[id].status, 'open');
  assert.deepEqual(db.jobs[id].lines.map((l) => [l.qty, l.used]), [[1, 0], [1, 0]]);
  // Une ligne annulée seule rend aussi la pièce au dossier
  OPS.takeForJob(db, ctx, { id, lines: [{ ean: zip, qty: 1 }] });
  OPS.undoMovement(db, ctx, { historyId: last(db).id });
  assert.equal(db.jobs[id].lines[0].used, 0);
});

test('réparations en concurrence : le stock va au dossier le plus urgent, le suivant attend', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const save = (ref, due, qty, now = NOW) => OPS.saveJob(db, { ...ctx, now }, { ref, due, lines: [{ ean: button, qty }] }).id;
  save('tard', '2026-12-01', 2);
  save('sans date', '', 1);
  save('hier', '2026-10-09', 2);
  const views = openJobs(db, IDS.paris, NOW);
  assert.deepEqual(views.map((v) => [v.job.ref, v.state, v.missing, v.late]), [['hier', 'ready', 0, true], ['tard', 'waiting', 1, false], ['sans date', 'waiting', 1, false]]);
  assert.deepEqual(jobsWaitingFor(db, IDS.paris, button).map((x) => [x.job.ref, x.left]), [['hier', 2], ['tard', 2], ['sans date', 1]]);
  const { id } = OPS.saveJob(db, ctx, { ref: 'vide' });
  assert.equal(openJobs(db, IDS.paris, NOW).find((v) => v.job.id === id).state, 'empty');
  assert.equal(jobDetail(db, 'inconnu', NOW), null);
  assert.equal(jobDetail(db, '__proto__', NOW), null);
});

test('réassort : une pièce promise est commandée à temps, même sans seuil', () => {
  const db = smallDb();
  const names = () => reorderList(db, IDS.paris).map((r) => [r.article.name, r.suggested, r.reserved]);
  assert.deepEqual(names(), [['Bouton doré', 7, 0]]);
  OPS.saveJob(db, ctxFor(db, 'opParis'), { ref: 'G', lines: [{ ean: zip, qty: 12 }, { ean: clasp, qty: 2 }, { ean: button, qty: 3 }] });
  assert.deepEqual(names(), [['Fermoir clip', 2, 2], ['Bouton doré', 10, 3], ['Zip YKK 20cm', 12, 12]], 'zip : 20 en stock mais 12 promis, donc sous le seuil de 10');
});

test('suppressions bloquées tant qu\'une réparation en cours est concernée', () => {
  const db = smallDb();
  const { id } = OPS.saveJob(db, ctxFor(db, 'opParis'), { ref: 'H', lines: [{ ean: clasp, qty: 1 }] });
  db.stocks[IDS.lyon][clasp] = 0;
  expectOpError(() => OPS.deleteArticle(db, ctxFor(db, 'mgrParis'), { ean: clasp }), /réparation en cours/);
  for (const u of Object.values(db.users)) if (u.depotId === IDS.paris) u.depotId = IDS.lyon;
  db.stocks[IDS.paris] = {};
  const admin = { ...ctxFor(db, 'admin'), depotId: IDS.lyon };
  expectOpError(() => OPS.deleteDepot(db, admin, { id: IDS.paris }), /réparations en cours/);
  OPS.closeJob(db, { ...admin, depotId: IDS.paris }, { id });
  OPS.deleteDepot(db, admin, { id: IDS.paris });
  assert.ok(!db.depots[IDS.paris]);
});

// ── Équivalences ──
test('équivalences : réciproques, retirées des deux côtés, oubliées si la pièce disparaît', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  OPS.linkEquivalent(db, mgr, { ean: button, other: clasp });
  assert.deepEqual([db.articles[button].alts, db.articles[clasp].alts], [[clasp], [button]]);
  expectOpError(() => OPS.linkEquivalent(db, mgr, { ean: clasp, other: button }), /déjà équivalentes/);
  expectOpError(() => OPS.linkEquivalent(db, mgr, { ean: clasp, other: clasp }), /sa propre/);
  expectOpError(() => OPS.linkEquivalent(db, ctxFor(db, 'opParis'), { ean: zip, other: clasp }), /non autorisée/);
  assert.deepEqual(alternatives(db, IDS.lyon, button).map((x) => [x.article.name, x.qty, x.free]), [['Fermoir clip', 10, 10]]);
  OPS.saveJob(db, ctxFor(db, 'opLyon'), { ref: 'I', lines: [{ ean: button, qty: 2 }, { ean: clasp, qty: 4 }] });
  const job = Object.values(db.jobs)[0];
  assert.deepEqual(jobDetail(db, job.id, NOW).lines.map((l) => [l.missing, l.alts.map((x) => x.free)]), [[2, [6]], [0, []]]);
  OPS.linkEquivalent(db, mgr, { ean: button, other: zip });
  OPS.unlinkEquivalent(db, mgr, { ean: clasp, other: button });
  assert.deepEqual([db.articles[button].alts, db.articles[clasp].alts], [[zip], undefined]);
  // Modifier la fiche d'une pièce ne perd ni ses équivalences ni sa consigne
  OPS.upsertArticle(db, mgr, { ean: button, name: 'Bouton doré', note: 'Fragile' });
  OPS.upsertArticle(db, mgr, { ean: button, name: 'Bouton doré mat', price: '2' });
  assert.deepEqual([db.articles[button].alts, db.articles[button].note], [[zip], 'Fragile']);
  db.jobs = {};
  db.stocks[IDS.paris][button] = 0;
  OPS.deleteArticle(db, mgr, { ean: button });
  assert.equal(db.articles[zip].alts, undefined);
});

// ── Comptage tournant ──
test('comptage : juste → confirmé ; faux → corrigé par un responsable, signalé par un opérateur', () => {
  const db = smallDb();
  const op = ctxFor(db, 'opParis'), mgr = ctxFor(db, 'mgrParis');
  let r = OPS.countStock(db, op, { ean: zip, real: 20, sys: 20 });
  assert.deepEqual([r.gap, r.settled, db.history.length, db.audit.length], [0, true, 0, 0], 'un comptage juste ne remplit pas les journaux');
  assert.deepEqual(db.counts[IDS.paris][zip], { at: NOW.toISOString(), by: 'Julie Laurent', ok: true });
  r = OPS.countStock(db, op, { ean: button, real: '1', sys: 3 });
  assert.deepEqual([r.gap, r.settled, stockOf(db, IDS.paris, button)], [-2, false, 3], 'le stock ne bouge pas sans responsable');
  assert.equal(gapsToSettle(db, IDS.paris)[0].diff, -2);
  r = OPS.countStock(db, mgr, { ean: zip, real: 18, sys: 20 });
  assert.deepEqual([r.settled, stockOf(db, IDS.paris, zip), last(db).type, last(db).delta], [true, 18, 'inv', -2]);
  assert.equal(db.counts[IDS.paris][zip].ok, false);
  for (const bad of [{ ean: zip }, { ean: zip, real: -1 }, { ean: zip, real: 'x' }, { ean: EAN.ghost, real: 1 }, { ean: zip, real: 1, sys: 'x' }]) expectOpError(() => OPS.countStock(db, op, bad));
});

test('comptage : l\'écart s\'applique au stock du moment — une sortie faite entre-temps n\'est pas effacée', () => {
  const db = smallDb();
  const op = ctxFor(db, 'opParis'), mgr = ctxFor(db, 'mgrParis');
  OPS.countStock(db, op, { ean: zip, real: 17, sys: 20 }); // il en manque 3
  OPS.moveStock(db, op, { type: 'out', ean: zip, qty: 5 }); // 20 → 15
  expectOpError(() => OPS.settleCount(db, op, { ean: zip, accept: true }), /non autorisée/);
  assert.equal(OPS.settleCount(db, mgr, { ean: zip, accept: true }).stock, 12);
  assert.equal(last(db).note, 'Compté par Julie Laurent');
  assert.equal(gapsToSettle(db, IDS.paris).length, 0);
  expectOpError(() => OPS.settleCount(db, mgr, { ean: zip, accept: true }), /Aucun écart/);
  // Écarté : la pièce redevient « à compter »
  OPS.countStock(db, op, { ean: button, real: 9, sys: 3 });
  OPS.settleCount(db, mgr, { ean: button, accept: false });
  assert.equal(stockOf(db, IDS.paris, button), 3);
  assert.equal(db.counts[IDS.paris][button], undefined);
  // Le stock ne devient jamais négatif
  OPS.countStock(db, op, { ean: button, real: 0, sys: 3 });
  OPS.moveStock(db, op, { type: 'out', ean: button, qty: 2 });
  assert.equal(OPS.settleCount(db, mgr, { ean: button, accept: true }).stock, 0);
});

test('inventaire : pièces du dépôt dans l\'ordre des rayons, et ses périmètres', () => {
  const db = smallDb();
  const names = (scope, racks) => inventoryScope(inventoryRows(db, IDS.paris, NOW), scope, racks).map((r) => r.ean);
  // Le fermoir n'est ni stocké, ni rangé, ni suivi à Paris : rien à compter
  assert.deepEqual(names('all'), [zip, button]);
  db.articles[clasp].locations[IDS.paris] = [IDS.locA];
  db.locations.r2 = { id: 'r2', depotId: IDS.paris, rack: 'R2', allee: 'A1', etagere: 'E1', case: 'C1', desc: '' };
  db.articles[button].locations[IDS.paris] = [IDS.locB, 'r2'];
  assert.deepEqual(names('all'), [clasp, zip, button], 'même emplacement : par nom ; puis l\'allée suivante');
  assert.deepEqual(names('low'), [clasp, button], 'épuisée, ou sous son seuil');
  assert.deepEqual(names('rack', ['R1']), [clasp, zip, button]);
  assert.deepEqual(names('rack', ['R2']), [button]);
  assert.equal(inventoryScope(inventoryRows(db, IDS.paris, NOW), 'rack', ['R2'])[0].loc.id, 'r2', 'comptée là où l\'on est');
  assert.deepEqual(names('rack', []), []);
  // Vérifiée récemment : hors du périmètre « pas vérifiées depuis trois mois », puis de nouveau dedans
  OPS.countStock(db, ctxFor(db, 'opParis'), { ean: zip, real: 20 });
  assert.deepEqual(names('old'), [clasp, button]);
  assert.deepEqual(inventoryScope(inventoryRows(db, IDS.paris, at((STALE_DAYS + 1) * DAY)), 'old').map((r) => r.ean), [clasp, zip, button]);
});

test('correction de stock et inventaire comptent aussi comme des vérifications', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  OPS.adjustStock(db, mgr, { ean: zip, qty: 19 });
  OPS.commitInventory(db, mgr, { depotId: IDS.paris, validator: { name: 'Sophie Martin' }, lines: [{ ean: button, real: 3, sys: 3 }, { ean: clasp, real: 1, sys: 0 }] });
  assert.deepEqual(Object.values(db.counts[IDS.paris]).map((c) => c.ok), [false, true, false]);
  assert.deepEqual(stockReliability(db, IDS.paris, NOW), { counted: 3, right: 1, rate: 33 });
  assert.equal(stockReliability(db, IDS.paris, at(91 * DAY)).rate, null);
});

test('plan du jour : jamais comptées et importantes d\'abord, présentées dans l\'ordre des rayons, quota par jour', () => {
  const db = smallDb();
  db.meta.settings.countPerDay = 2;
  const w = weekOf(NOW);
  db.usage[IDS.paris] = { [zip]: { [w]: 100 }, [button]: { [w]: 5 }, [clasp]: { [w]: 1 } };
  assert.deepEqual(abcClasses(db, IDS.paris).map((r) => [r.article.ean, r.class]), [[zip, 'A'], [button, 'B'], [clasp, 'C']]);
  let p = countPlan(db, IDS.paris, NOW);
  assert.deepEqual([p.rows.map((r) => r.article.ean), p.due, p.done, p.target], [[zip, button], 3, 0, 2]);
  const op = ctxFor(db, 'opParis');
  OPS.countStock(db, op, { ean: zip, real: 20 });
  OPS.countStock(db, op, { ean: button, real: 2, sys: 3 });
  p = countPlan(db, IDS.paris, NOW);
  assert.deepEqual([p.rows.length, p.done, p.due], [0, 2, 1], 'quota atteint ; une pièce signalée n\'est pas à recompter');
  assert.deepEqual(countPlan(db, IDS.paris, NOW, { more: 5 }).rows.map((r) => r.article.ean), [clasp]);
  assert.equal(countPlan(db, IDS.paris, at((COUNT_DAYS.A - 1) * DAY)).rows.some((r) => r.article.ean === zip), false);
  assert.equal(countPlan(db, IDS.paris, at((COUNT_DAYS.A + 1) * DAY)).rows.some((r) => r.article.ean === zip), true);
  db.meta.settings.countPerDay = 0;
  assert.equal(countPlan(db, IDS.paris, NOW).rows.length, 0, 'comptage désactivé');
});

test('les premiers d\'une liste : le même résultat, égalités comprises, que trier puis couper', () => {
  let seed = 7;
  const random = (n) => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed % n; };
  for (let k = 0; k < 200; k++) {
    const list = Array.from({ length: random(60) }, (_, id) => ({ id, rank: random(6) })), n = random(12) - 2;
    const compare = (a, b) => a.rank - b.rank;
    assert.deepEqual(firstOf(list, n, compare), [...list].sort(compare).slice(0, Math.max(0, n)), `${list.length} éléments, ${n} demandés`);
  }
});

test('plan du jour : les pièces les plus urgentes, puis par emplacement et par nom, même à grande échelle', () => {
  const db = smallDb();
  db.meta.settings.countPerDay = 5;
  const base = db.articles[zip];
  for (let k = 0; k < 40; k++) {
    const ean = `29${String(k).padStart(11, '0')}`;
    db.articles[ean] = { ...base, ean, name: `Pièce ${(k * 7) % 40}`, price: 0 };
    db.stocks[IDS.paris][ean] = 5 + (k % 3);
    if (k % 4 === 0) db.counts[IDS.paris] = { ...db.counts[IDS.paris], [ean]: { at: at(-(k + 1) * 9 * DAY).toISOString(), by: 'x', ok: true } };
  }
  const every = countPlan(db, IDS.paris, NOW, { more: 1000 });
  assert.equal(every.rows.length, every.due, 'sans limite : toutes les pièces à vérifier');
  const five = countPlan(db, IDS.paris, NOW), floor = Math.min(...five.rows.map((r) => r.score));
  assert.equal(five.rows.length, 5);
  assert.equal(five.due, every.due);
  const chosen = new Set(five.rows.map((r) => r.article.ean));
  assert.ok(every.rows.every((r) => chosen.has(r.article.ean) || r.score <= floor), 'aucune pièce plus urgente n\'est laissée de côté');
  assert.deepEqual(five.rows.map((r) => r.article.ean), every.rows.filter((r) => chosen.has(r.article.ean)).map((r) => r.article.ean), 'la tournée garde l\'ordre des rayons');
});

// ── Dormant, partage entre dépôts ──
test('stock dormant : ni consommé ni reçu depuis six mois, valorisé', () => {
  const db = smallDb();
  db.usage[IDS.paris] = { [zip]: { [weekOf(NOW)]: 1 } };
  assert.deepEqual(dormantStock(db, IDS.paris, NOW).map((r) => [r.article.ean, r.value]), [[button, 3 * 1.2]]);
  OPS.moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: button, qty: 1 });
  assert.equal(dormantStock(db, IDS.paris, NOW).length, 0, 'une pièce qui vient d\'arriver ne dort pas');
});

test('en trop ici, manquante ailleurs : quantité à envoyer bornée par le surplus et par le besoin', () => {
  const db = orgDb();
  db.levels = { [IDS.paris]: { [zip]: { min: 2, max: 6 } }, [IDS.lyon]: { [zip]: { min: 8, max: 12 } } };
  const rows = usefulElsewhere(db, IDS.paris);
  assert.deepEqual(rows.map((r) => [r.article.ean, r.spare, r.depot.id, r.need, r.send]), [[zip, 14, IDS.lyon, 7, 7]]);
  OPS.saveJob(db, ctxFor(db, 'opParis'), { ref: 'J', lines: [{ ean: zip, qty: 12 }] });
  assert.equal(usefulElsewhere(db, IDS.paris)[0].send, 2, 'une pièce promise n\'est pas en trop');
});

// ── Rappel de commande ──
test('commande rappelée : redevient le panier avec son numéro, le panier en cours s\'y ajoute', () => {
  const db = orgDb();
  const ctx = ctxFor(db, 'opParis');
  const first = OPS.setDraftLines(db, ctx, { lines: [{ ean: zip, qty: 5 }] }).orderId;
  assert.equal(OPS.submitOrder(db, ctx, { id: first }).no, 1);
  const cart = OPS.setDraftLines(db, ctx, { lines: [{ ean: zip, qty: 2 }, { ean: button, qty: 4 }] }).orderId;
  OPS.recallOrder(db, ctx, { id: first });
  assert.equal(db.orders[cart], undefined);
  assert.deepEqual([db.orders[first].status, db.orders[first].no, db.orders[first].submittedAt], ['draft', 1, undefined]);
  assert.deepEqual(db.orders[first].lines.map((l) => [l.ean, l.qty]), [[zip, 7], [button, 4]]);
  assert.equal(OPS.submitOrder(db, ctx, { id: first }).no, 1, 'même numéro');
  assert.equal(OPS.setDraftLines(db, ctx, { lines: [{ ean: zip, qty: 1 }] }).lines, 1);
  const second = Object.values(db.orders).find((o) => o.status === 'draft').id;
  assert.equal(OPS.submitOrder(db, ctx, { id: second }).no, 2, 'la numérotation continue');
  const karim = { user: { ...db.users[ORG.karim] }, depotId: ORG.central, now: NOW };
  OPS.claimOrder(db, karim, { id: first });
  expectOpError(() => OPS.recallOrder(db, ctx, { id: first }), /préparation a commencé/);
  expectOpError(() => OPS.recallOrder(db, ctxFor(db, 'opLyon'), { id: second }), /Accès refusé/);
  OPS.recallOrder(db, ctx, { id: second });
  OPS.setDraftLines(db, ctx, { lines: [{ ean: zip, qty: 0 }] });
  assert.equal(db.orders[second].status, 'cancelled', 'rappelée puis vidée : elle reste dans l\'historique, annulée');
});

// ── Journal ──
test('journal par jour : jours séparés, mouvement groupé en une entrée, annulations exclues des totaux', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  OPS.moveStock(db, { ...ctx, now: at(-DAY) }, { type: 'in', ean: zip, qty: 5 });
  OPS.moveBatch(db, ctx, { type: 'out', lines: [{ ean: zip, qty: 2 }, { ean: button, qty: 1 }] });
  OPS.moveStock(db, ctx, { type: 'in', ean: clasp, qty: 3 });
  OPS.undoMovement(db, ctx, { historyId: last(db).id });
  const days = journalDays(db, db.history, flowOf);
  assert.deepEqual(days.map((d) => [d.day, d.ins, d.outs, d.entries.map((e) => e.rows.length)]), [['2026-10-10', 0, 3, [1, 1, 2]], ['2026-10-09', 5, 0, [1]]]);
});

// ── Passage v6 → v7 et assainissement ──
test('base v6 : tables ajoutées, rien de perdu ; copie locale complétée sur place', () => {
  const old = smallDb();
  for (const k of ['kits', 'jobs', 'counts']) delete old[k];
  delete old.meta.jobSeq; delete old.meta.settings.countPerDay;
  old.v = 6;
  const { db } = normalizeDb(structuredClone(old), NOW);
  assert.equal(db.v, DB_VERSION);
  assert.deepEqual([db.kits, db.jobs, db.counts, db.meta.jobSeq, db.meta.settings.countPerDay], [{}, {}, {}, 0, 8]);
  assert.deepEqual(db.stocks, old.stocks);
  const copy = structuredClone(old);
  assert.equal(completeDb(copy), true, 'copie ancienne : à relire en entier');
  assert.equal(completeDb(copy), false);
  OPS.saveJob(copy, ctxFor(copy, 'opParis'), { ref: 'K', lines: [{ ean: zip, qty: 1 }] });
  assert.equal(Object.values(copy.jobs)[0].no, 1);
  for (const k of Object.keys(emptyDb())) assert.ok(copy[k] !== undefined, k);
});

test('assainissement : fiches, réparations, comptages et équivalences hostiles ou abîmés', () => {
  const db = smallDb();
  const raw = JSON.parse(JSON.stringify(db));
  const id = 'kitabcdef0123';
  raw.kits = { [id]: { id, name: '<img src=x>', lines: [{ ean: zip, qty: -4 }, { ean: zip, qty: 2 }, { ean: 'x', qty: 1 }, { ean: EAN.ghost, qty: 1 }], extra: 1 }, bad1: { id: '../x', name: 'a', lines: [] }, bad2: null };
  raw.jobs = {
    jobabcdef0123: { id: 'jobabcdef0123', no: '7', depotId: IDS.paris, status: 'open', ref: 'R', due: '2026-99-99', lines: [{ ean: EAN.ghost, name: 'Pièce retirée', qty: 2, used: 'x' }], evil: '<script>' },
    jobabcdef0124: { id: 'jobabcdef0124', depotId: 'nulle', status: 'open' },
    jobabcdef0125: { id: 'jobabcdef0125', depotId: IDS.paris, status: 'constructor' },
  };
  raw.counts = { [IDS.paris]: { [zip]: { at: 'n\'importe', by: 'x'.repeat(500), ok: 'oui', gap: { real: -3, sys: 1e12, by: 'y' } }, [EAN.ghost]: { at: NOW.toISOString() }, [button]: {} }, ailleurs: { [zip]: { at: NOW.toISOString() } } };
  raw.articles[zip].alts = [button, zip, '__proto__', EAN.ghost, 42];
  raw.history = [{ id: 'histabcdef01', ean: zip, name: 'z', type: 'out', qty: 1, depotId: IDS.paris, date: NOW.toISOString(), batchId: '<b>', jobId: 'jobabcdef0123' }];
  const { db: out } = normalizeDb(raw, NOW);
  assert.deepEqual(Object.values(out.kits), [{ id, name: '<img src=x>', note: '', lines: [{ ean: zip, qty: 1 }], createdAt: NOW.toISOString(), createdBy: '' }]);
  assert.deepEqual(Object.keys(out.jobs), ['jobabcdef0123']);
  assert.deepEqual(out.jobs.jobabcdef0123, { id: 'jobabcdef0123', no: 7, depotId: IDS.paris, status: 'open', ref: 'R', title: '', note: '', lines: [{ ean: EAN.ghost, name: 'Pièce retirée', qty: 2, used: 0 }], createdAt: NOW.toISOString(), createdBy: '' });
  assert.deepEqual(Object.keys(out.counts), [IDS.paris]);
  assert.deepEqual(Object.keys(out.counts[IDS.paris]), [zip]);
  assert.equal(out.counts[IDS.paris][zip].ok, false);
  assert.deepEqual([out.counts[IDS.paris][zip].gap.real, out.counts[IDS.paris][zip].gap.sys], [0, LIMITS.maxStock]);
  assert.deepEqual([out.articles[zip].alts, out.articles[button].alts, out.articles[clasp].alts], [[button], [zip], undefined]);
  assert.deepEqual([out.history[0].batchId, out.history[0].jobId], [undefined, 'jobabcdef0123']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import * as ops from '../../js/core/ops.js';
import { stockOf, locCode, totalStock, parcels } from '../../js/core/queries.js';
import { LIMITS } from '../../js/core/config.js';
import { countFrom, series } from '../../js/lib/series.js';
import { isImageDataUrl } from '../../js/lib/image.js';
import { NOW, IDS, EAN, FAKE_PIN, smallDb, ctxFor, expectOpError, prng } from './helpers.js';

const at = (ms) => new Date(NOW.getTime() + ms);

// ── moveStock ──
test('entrée : stock, historique (delta), audit, emplacement existant', () => {
  const db = smallDb();
  const r = ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: EAN.zip, qty: '5', reason: 'Réception fournisseur' });
  assert.equal(r.stock, 25);
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 25);
  const h = db.history[0];
  assert.deepEqual([h.type, h.qty, h.delta, h.depotId, h.operator, h.operatorId, h.reason, h.loc], ['in', 5, 5, IDS.paris, 'Julie Laurent', IDS.opParis, 'Réception fournisseur', 'R1-A1-E1-C1']);
  assert.match(h.id, /^[0-9a-z]{20}$/);
  assert.equal(db.audit[0].type, 'in');
  assert.match(db.audit[0].action, /Entrée \+5 × Zip YKK 20cm/);
});

test('sortie : refuse si stock insuffisant, sans rien modifier', () => {
  const db = smallDb();
  const before = JSON.stringify(db);
  expectOpError(() => ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'out', ean: EAN.zip, qty: 21 }), /Stock insuffisant : 20 disponible/);
  assert.equal(JSON.stringify(db), before);
  const r = ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'out', ean: EAN.zip, qty: 20 });
  assert.equal(r.stock, 0);
  assert.equal(r.alert, true, 'sous le seuil d\'alerte');
});

test('quantités : seuls les entiers 1..1 000 000 sont acceptés', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  for (const bad of [0, -3, '1.5', '1e3', '', 'abc', null, undefined, NaN, LIMITS.maxQty + 1, '12abc']) {
    expectOpError(() => ops.moveStock(db, ctx, { type: 'in', ean: EAN.zip, qty: bad }), /Quantité invalide/);
  }
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 20);
  assert.equal(ops.moveStock(db, ctx, { type: 'in', ean: EAN.zip, qty: LIMITS.maxQty }).stock, 20 + LIMITS.maxQty, 'borne haute acceptée');
  db.stocks[IDS.paris][EAN.zip] = LIMITS.maxStock - 5;
  expectOpError(() => ops.moveStock(db, ctx, { type: 'in', ean: EAN.zip, qty: 6 }), /Stock maximal/);
  assert.equal(ops.moveStock(db, ctx, { type: 'in', ean: EAN.zip, qty: 5 }).stock, LIMITS.maxStock);
});

test('codes invalides et types invalides refusés', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  for (const bad of ['', 'abc', '1234567', "1234');alert(1);//", '<img>', null]) expectOpError(() => ops.moveStock(db, ctx, { type: 'in', ean: bad, qty: 1 }), /Code invalide/);
  expectOpError(() => ops.moveStock(db, ctx, { type: 'transfer', ean: EAN.zip, qty: 1 }), /Type de mouvement/);
});

test('article inconnu : créé à l\'entrée (nom par défaut), refusé à la sortie', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  expectOpError(() => ops.moveStock(db, ctx, { type: 'out', ean: EAN.ghost, qty: 1 }), /Stock insuffisant/);
  assert.ok(!db.articles[EAN.ghost], 'aucune création sur une sortie refusée');
  const r = ops.moveStock(db, ctx, { type: 'in', ean: EAN.ghost, qty: 4 });
  assert.equal(r.created, true);
  assert.equal(db.articles[EAN.ghost].name, `Pièce ${EAN.ghost}`);
  assert.equal(stockOf(db, IDS.paris, EAN.ghost), 4);
  assert.equal(stockOf(db, IDS.lyon, EAN.ghost), 0, 'présent à 0 dans les autres dépôts');
  const r2 = ops.moveStock(db, ctx, { type: 'in', ean: '20000009', qty: 1, article: { name: 'Rivet <b>cuivre</b>', family: 'Rivets', price: '0,35', threshold: '10' } });
  assert.deepEqual([db.articles['20000009'].name, db.articles['20000009'].price, db.articles['20000009'].threshold], ['Rivet <b>cuivre</b>', 0.35, 10], 'stocké tel quel (échappé à l\'affichage)');
  assert.ok(r2.created);
});

test('emplacement saisi : créé, rattaché ; par défaut seulement si l\'article n\'en avait pas', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  ops.moveStock(db, ctx, { type: 'in', ean: EAN.button, qty: 2, locCode: ' r2-a3 e1 ' });
  const loc = Object.values(db.locations).find((l) => locCode(l) === 'R2-A3-E1');
  assert.ok(loc && loc.depotId === IDS.paris);
  assert.deepEqual(db.articles[EAN.button].locations[IDS.paris], [loc.id]);
  ops.moveStock(db, ctx, { type: 'in', ean: EAN.button, qty: 1, locCode: 'R1-A2-E1-C1' });
  assert.equal(db.articles[EAN.button].locations[IDS.paris].length, 2);
  assert.equal(db.articles[EAN.button].locations[IDS.paris][0], loc.id, 'le défaut ne change pas');
  ops.moveStock(db, ctx, { type: 'in', ean: EAN.button, qty: 1, locCode: 'R1-A2-E1-C1', setDefaultLoc: true });
  assert.equal(db.articles[EAN.button].locations[IDS.paris][0], IDS.locB);
  const n = Object.keys(db.locations).length;
  ops.moveStock(db, ctx, { type: 'in', ean: EAN.button, qty: 1, locCode: 'R1-A2-E1-C1' });
  assert.equal(Object.keys(db.locations).length, n, 'pas de doublon d\'emplacement');
  for (const bad of ['R1-A1-E1-C1-X9', 'R 1;DROP', '<x>', 'R1--A1', '   ', 'ÉTAGÈRE-1']) expectOpError(() => ops.moveStock(db, ctx, { type: 'in', ean: EAN.button, qty: 1, locCode: bad }), /Emplacement invalide/);
});

test('rôles : un opérateur ne modifie pas la fiche d\'un article existant ; un responsable si', () => {
  const db = smallDb();
  ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: EAN.zip, qty: 1, article: { name: 'PIRATÉ', price: '0', threshold: '0' } });
  assert.equal(db.articles[EAN.zip].name, 'Zip YKK 20cm');
  ops.moveStock(db, ctxFor(db, 'mgrParis'), { type: 'in', ean: EAN.zip, qty: 1, article: { name: 'Zip renommé', family: 'Zips', price: '2', threshold: '8' } });
  assert.equal(db.articles[EAN.zip].name, 'Zip renommé');
  assert.equal(db.articles[EAN.zip].threshold, 8);
});

test('cloisonnement des dépôts : un opérateur ne travaille que dans le sien ; l\'admin partout', () => {
  const db = smallDb();
  expectOpError(() => ops.moveStock(db, ctxFor(db, 'opParis', { depotId: IDS.lyon }), { type: 'in', ean: EAN.zip, qty: 1 }), /Accès refusé/);
  expectOpError(() => ops.moveStock(db, ctxFor(db, 'mgrParis', { depotId: IDS.lyon }), { type: 'in', ean: EAN.zip, qty: 1 }), /Accès refusé/);
  ops.moveStock(db, ctxFor(db, 'admin', { depotId: IDS.lyon }), { type: 'in', ean: EAN.zip, qty: 1 });
  assert.equal(stockOf(db, IDS.lyon, EAN.zip), 6);
  expectOpError(() => ops.moveStock(db, ctxFor(db, 'admin', { depotId: 'depotinconnu' }), { type: 'in', ean: EAN.zip, qty: 1 }), /introuvable/);
});

test('sans utilisateur ou rôle inconnu : refusé', () => {
  const db = smallDb();
  expectOpError(() => ops.moveStock(db, { user: null, depotId: IDS.paris, now: NOW }, { type: 'in', ean: EAN.zip, qty: 1 }), /non autorisée/);
  expectOpError(() => ops.moveStock(db, { user: { id: 'x', name: 'x', role: 'root', depotId: IDS.paris }, depotId: IDS.paris, now: NOW }, { type: 'in', ean: EAN.zip, qty: 1 }), /non autorisée/);
});

// ── Annulation ──
test('annulation : contre-mouvement tracé, original marqué, double annulation refusée', () => {
  const db = smallDb();
  const ctx = ctxFor(db, 'opParis');
  const { historyId } = ops.moveStock(db, ctx, { type: 'in', ean: EAN.zip, qty: 5 });
  const r = ops.undoMovement(db, ctx, historyId);
  assert.equal(r.stock, 20);
  assert.equal(db.history.find((h) => h.id === historyId).undone, true);
  const counter = db.history[0];
  assert.deepEqual([counter.type, counter.delta, counter.note, counter.undoOf], ['out', -5, 'Annulation', historyId]);
  expectOpError(() => ops.undoMovement(db, ctx, historyId), /déjà annulé/);
  expectOpError(() => ops.undoMovement(db, ctx, counter.id), /déjà annulé|annulation/);
  expectOpError(() => ops.undoMovement(db, ctx, 'inconnu00000'), /introuvable/);
});

test('annulation d\'une sortie, délai dépassé, stock consommé, propriété', () => {
  const db = smallDb();
  const op = ctxFor(db, 'opParis');
  const out = ops.moveStock(db, op, { type: 'out', ean: EAN.zip, qty: 4 });
  assert.equal(ops.undoMovement(db, op, out.historyId).stock, 20);

  const inn = ops.moveStock(db, op, { type: 'in', ean: EAN.button, qty: 2 }); // 3 → 5
  ops.moveStock(db, op, { type: 'out', ean: EAN.button, qty: 4 }); // 5 → 1
  expectOpError(() => ops.undoMovement(db, op, inn.historyId), /déjà été consommé/);

  const late = ops.moveStock(db, op, { type: 'in', ean: EAN.zip, qty: 1 });
  expectOpError(() => ops.undoMovement(db, { ...op, now: at(LIMITS.undoWindowMs + 1) }, late.historyId), /Délai/);

  expectOpError(() => ops.undoMovement(db, ctxFor(db, 'opParis', { now: NOW }), 'x'.repeat(20)), /introuvable/);
  const mine = ops.moveStock(db, ctxFor(db, 'mgrParis'), { type: 'in', ean: EAN.zip, qty: 1 });
  expectOpError(() => ops.undoMovement(db, op, mine.historyId), /vos propres mouvements/);
  assert.doesNotThrow(() => ops.undoMovement(db, ctxFor(db, 'mgrParis'), mine.historyId));
  const byOp = ops.moveStock(db, op, { type: 'in', ean: EAN.zip, qty: 1 });
  assert.doesNotThrow(() => ops.undoMovement(db, ctxFor(db, 'mgrParis'), byOp.historyId), 'un responsable peut annuler celui d\'un opérateur');
});

// ── Correction de stock ──
test('correction : responsable seulement, valeur absolue, tracée en « inv »', () => {
  const db = smallDb();
  expectOpError(() => ops.adjustStock(db, ctxFor(db, 'opParis'), { ean: EAN.zip, qty: 7 }), /non autorisée/);
  const r = ops.adjustStock(db, ctxFor(db, 'mgrParis'), { ean: EAN.zip, qty: '7', reason: 'Casse' });
  assert.deepEqual([r.stock, r.diff], [7, -13]);
  assert.deepEqual([db.history[0].type, db.history[0].delta, db.history[0].qty, db.history[0].reason], ['inv', -13, 7, 'Casse']);
  expectOpError(() => ops.adjustStock(db, ctxFor(db, 'mgrParis'), { ean: EAN.zip, qty: 7 }), /identique/);
  expectOpError(() => ops.adjustStock(db, ctxFor(db, 'mgrParis'), { ean: EAN.zip, qty: -1 }), /invalide/);
  expectOpError(() => ops.adjustStock(db, ctxFor(db, 'mgrParis'), { ean: EAN.zip, qty: 2.5 }), /invalide/);
  expectOpError(() => ops.adjustStock(db, ctxFor(db, 'mgrParis'), { ean: EAN.ghost, qty: 1 }), /introuvable/);
  assert.equal(ops.adjustStock(db, ctxFor(db, 'mgrParis'), { ean: EAN.zip, qty: 0 }).stock, 0, 'zéro autorisé');
});

// ── Transferts ──
test('transfert : débit immédiat, réception crédite, historique des deux côtés', () => {
  const db = smallDb();
  const { transferId } = ops.createTransfer(db, ctxFor(db, 'opParis'), { ean: EAN.zip, qty: 8, toDepotId: IDS.lyon });
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 12);
  assert.equal(stockOf(db, IDS.lyon, EAN.zip), 5, 'pas encore reçu');
  assert.equal(Object.values(db.transfers)[0].status, 'pending');
  expectOpError(() => ops.receiveTransfer(db, ctxFor(db, 'opParis'), transferId), /Accès refusé/);
  const rec = ops.receiveTransfer(db, ctxFor(db, 'opLyon'), transferId);
  assert.equal(rec.stock, 13);
  const tr = Object.values(db.transfers)[0];
  assert.deepEqual([tr.status, tr.receivedBy], ['done', 'Pierre Blanc']);
  assert.deepEqual(db.history.slice(0, 2).map((h) => [h.type, h.delta, h.depotId]), [['transfer_in', 8, IDS.lyon], ['transfer', -8, IDS.paris]]);
  expectOpError(() => ops.receiveTransfer(db, ctxFor(db, 'opLyon'), transferId), /déjà traité/);
});

test('transfert : validations (stock, destination, article, quantité)', () => {
  const db = smallDb();
  const op = ctxFor(db, 'opParis');
  expectOpError(() => ops.createTransfer(db, op, { ean: EAN.zip, qty: 21, toDepotId: IDS.lyon }), /Stock insuffisant/);
  expectOpError(() => ops.createTransfer(db, op, { ean: EAN.zip, qty: 1, toDepotId: IDS.paris }), /différent/);
  expectOpError(() => ops.createTransfer(db, op, { ean: EAN.zip, qty: 1, toDepotId: 'inconnu' }), /destinataire/);
  expectOpError(() => ops.createTransfer(db, op, { ean: EAN.ghost, qty: 1, toDepotId: IDS.lyon }), /inconnu/);
  expectOpError(() => ops.createTransfer(db, op, { ean: EAN.zip, qty: 0, toDepotId: IDS.lyon }), /Quantité/);
  assert.equal(Object.keys(db.transfers).length, 0);
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 20);
});

test('transfert : annulation par l\'expéditeur / refus par le destinataire restituent le stock à la source', () => {
  const db = smallDb();
  const a = ops.createTransfer(db, ctxFor(db, 'opParis'), { ean: EAN.zip, qty: 8, toDepotId: IDS.lyon }).transferId;
  const b = ops.createTransfer(db, ctxFor(db, 'opParis'), { ean: EAN.zip, qty: 2, toDepotId: IDS.lyon }).transferId;
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 10);
  ops.cancelTransfer(db, ctxFor(db, 'opParis'), a); // son auteur
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 18);
  assert.equal(db.transfers[a].status, 'cancelled');
  expectOpError(() => ops.cancelTransfer(db, ctxFor(db, 'opParis'), a), /déjà traité/);
  expectOpError(() => ops.cancelTransfer(db, ctxFor(db, 'opLyon'), b), /Accès refusé/);
  ops.refuseTransfer(db, ctxFor(db, 'opLyon'), b);
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 20);
  assert.equal(stockOf(db, IDS.lyon, EAN.zip), 5, 'le destinataire n\'a jamais été crédité');
  const t = db.transfers[b];
  assert.deepEqual([t.status, t.cancelledBy], ['refused', 'Pierre Blanc']);
  assert.equal(db.history[0].type, 'transfer_cancel');
  assert.equal(db.history[0].depotId, IDS.paris);
});

test('transfert : seul son auteur ou un responsable peut annuler', () => {
  const db = smallDb();
  const t = ops.createTransfer(db, ctxFor(db, 'mgrParis'), { ean: EAN.zip, qty: 1, toDepotId: IDS.lyon }).transferId;
  expectOpError(() => ops.cancelTransfer(db, ctxFor(db, 'opParis'), t), /non autorisée/);
  assert.doesNotThrow(() => ops.cancelTransfer(db, ctxFor(db, 'mgrParis'), t));
});

// ── Colis (plusieurs pièces vers un même dépôt) ──
test('colis : tout part ou rien ne part, puis tout arrive d\'un geste ; le groupe reste lisible dans le journal', () => {
  const db = smallDb();
  const julie = ctxFor(db, 'opParis');
  const before = JSON.stringify(db);
  expectOpError(() => ops.createParcel(db, julie, { toDepotId: IDS.lyon, lines: [{ ean: EAN.zip, qty: 4 }, { ean: EAN.button, qty: 9 }] }), /Bouton doré \(3 en stock, 9 demandées\)/);
  for (const bad of [{ lines: [{ ean: EAN.zip, qty: 1 }] }, { toDepotId: IDS.paris, lines: [{ ean: EAN.zip, qty: 1 }] }, { toDepotId: IDS.lyon, lines: [] }, { toDepotId: IDS.lyon }, { toDepotId: IDS.lyon, lines: [{ ean: EAN.ghost, qty: 1 }] }, null]) expectOpError(() => ops.createParcel(db, julie, bad));
  assert.equal(JSON.stringify(db), before, 'un refus ne laisse aucune trace');

  const r = ops.createParcel(db, julie, { toDepotId: IDS.lyon, lines: [{ ean: EAN.zip, qty: 4 }, { ean: EAN.button, qty: 2 }, { ean: EAN.zip, qty: 1 }] });
  assert.deepEqual([r.lines, r.units, r.to], [2, 7, 'Atelier Lyon']);
  assert.deepEqual([stockOf(db, IDS.paris, EAN.zip), stockOf(db, IDS.paris, EAN.button)], [15, 1]);
  assert.equal(stockOf(db, IDS.lyon, EAN.zip), 5, 'rien n\'arrive avant la réception');
  assert.equal(parcels(Object.values(db.transfers)).length, 1);
  expectOpError(() => ops.settleParcel(db, julie, { batchId: r.batchId, verdict: 'receive' }), /Accès refusé/); // pas son dépôt
  expectOpError(() => ops.settleParcel(db, ctxFor(db, 'opLyon'), { batchId: r.batchId, verdict: 'constructor' }), /Décision invalide/);

  ops.receiveTransfer(db, ctxFor(db, 'opLyon'), { id: r.transferIds[0] }); // une pièce à part, puis le reste
  const rest = ops.settleParcel(db, ctxFor(db, 'opLyon'), { batchId: r.batchId, verdict: 'receive' });
  assert.deepEqual(rest, { lines: 1, units: 2 });
  assert.deepEqual([stockOf(db, IDS.lyon, EAN.zip), stockOf(db, IDS.lyon, EAN.button)], [10, 2]);
  assert.ok(db.history.every((h) => h.batchId === r.batchId));
  expectOpError(() => ops.settleParcel(db, ctxFor(db, 'opLyon'), { batchId: r.batchId, verdict: 'receive' }), /déjà traité/);
});

test('colis annulé par son auteur ou refusé par le destinataire : le stock revient en entier', () => {
  for (const [who, verdict, status] of [['opParis', 'cancel', 'cancelled'], ['opLyon', 'refuse', 'refused']]) {
    const db = smallDb();
    const r = ops.createParcel(db, ctxFor(db, 'opParis'), { toDepotId: IDS.lyon, lines: [{ ean: EAN.zip, qty: 4 }, { ean: EAN.button, qty: 2 }] });
    ops.settleParcel(db, ctxFor(db, who), { batchId: r.batchId, verdict });
    assert.deepEqual([stockOf(db, IDS.paris, EAN.zip), stockOf(db, IDS.paris, EAN.button), stockOf(db, IDS.lyon, EAN.zip)], [20, 3, 5]);
    assert.ok(Object.values(db.transfers).every((t) => t.status === status));
  }
  const db = smallDb();
  const r = ops.createParcel(db, ctxFor(db, 'mgrParis'), { toDepotId: IDS.lyon, lines: [{ ean: EAN.zip, qty: 1 }] });
  expectOpError(() => ops.settleParcel(db, ctxFor(db, 'opParis'), { batchId: r.batchId, verdict: 'cancel' }), /non autorisée/); // ni l'auteur, ni un responsable
});

// ── Inventaire ──
test('inventaire validé : corrections tracées, conflits signalés, signature contrôlée', () => {
  const db = smallDb();
  expectOpError(() => ops.commitInventory(db, ctxFor(db, 'opParis'), { depotId: IDS.paris, lines: [{ ean: EAN.zip, real: 1, sys: 20 }], validator: { name: 'x' } }), /non autorisée/);
  db.stocks[IDS.paris][EAN.button] = 4; // quelqu'un a bougé le stock pendant le comptage
  const sig = 'data:image/png;base64,iVBORw0KGgo=';
  const r = ops.commitInventory(db, ctxFor(db, 'mgrParis'), {
    depotId: IDS.paris, validator: { name: 'Sophie Martin' }, signature: sig,
    lines: [{ ean: EAN.zip, real: 18, sys: 20 }, { ean: EAN.button, real: 3, sys: 3 }, { ean: EAN.clasp, real: 0, sys: 0 }, { ean: EAN.ghost, real: 5, sys: 0 }],
  });
  assert.deepEqual(r, { corrections: 2, total: 3, conflicts: 1 });
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 18);
  assert.equal(stockOf(db, IDS.paris, EAN.button), 3, 'la valeur physique comptée prévaut');
  const invs = db.history.filter((h) => h.type === 'inv');
  assert.deepEqual(invs.map((h) => h.delta).sort((a, b) => a - b), [-2, -1]);
  assert.ok(invs.every((h) => h.validatedBy === 'Sophie Martin'));
  assert.equal(db.audit[0].meta.sig, sig);
  ops.commitInventory(db, ctxFor(db, 'mgrParis'), { depotId: IDS.paris, validator: { name: 'x' }, signature: 'javascript:alert(1)', lines: [{ ean: EAN.zip, real: 17 }] });
  assert.equal(db.audit[0].meta.sig, undefined, 'signature non image : ignorée');
  expectOpError(() => ops.commitInventory(db, ctxFor(db, 'mgrParis'), { depotId: IDS.lyon, validator: { name: 'x' }, lines: [{ ean: EAN.zip, real: 1 }] }), /Accès refusé/);
  expectOpError(() => ops.commitInventory(db, ctxFor(db, 'mgrParis'), { depotId: IDS.paris, validator: { name: 'x' }, lines: [{ ean: EAN.zip, real: -4 }] }), /invalide/);
  expectOpError(() => ops.commitInventory(db, ctxFor(db, 'mgrParis'), { depotId: IDS.paris, validator: { name: 'x' }, lines: [] }), /Aucune ligne/);
});

test('inventaire : ce qui a bougé depuis le comptage n\'est pas effacé, l\'écart s\'applique au stock du moment', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  // Compté 18 pour 20 enregistrés ; 4 sorties enregistrées avant la validation : il en reste 14 en rayon
  ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'out', ean: EAN.zip, qty: 4 });
  // Compté juste (3 pour 3), puis une entrée de 5 : le stock reste celui du moment
  ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'in', ean: EAN.button, qty: 5 });
  const r = ops.commitInventory(db, mgr, { depotId: IDS.paris, validator: { name: 'Sophie Martin' }, lines: [{ ean: EAN.zip, real: 18, was: 20 }, { ean: EAN.button, real: 3, was: 3 }, { ean: EAN.clasp, real: 2, was: 0 }] });
  assert.deepEqual(r, { corrections: 2, total: 3, conflicts: 2 });
  assert.deepEqual([EAN.zip, EAN.button, EAN.clasp].map((ean) => stockOf(db, IDS.paris, ean)), [14, 8, 2]);
  assert.deepEqual([EAN.zip, EAN.button, EAN.clasp].map((ean) => db.counts[IDS.paris][ean].ok), [false, true, false]);
  assert.deepEqual(db.history.filter((h) => h.type === 'inv').map((h) => [h.ean, h.delta, h.qty]).sort(), [[EAN.clasp, 2, 2], [EAN.zip, -2, 14]].sort());
  // Jamais négatif, même si tout est parti depuis
  ops.moveStock(db, ctxFor(db, 'opParis'), { type: 'out', ean: EAN.clasp, qty: 2 });
  ops.commitInventory(db, mgr, { depotId: IDS.paris, validator: { name: 'Sophie Martin' }, lines: [{ ean: EAN.clasp, real: 1, was: 2 }] });
  assert.equal(stockOf(db, IDS.paris, EAN.clasp), 0);
});

// ── Articles ──
test('article : création/édition validées, photo contrôlée, droits', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const r = ops.upsertArticle(db, mgr, { ean: '20000017', name: '  Rivet   cuivre ', family: 'Rivets', ref: 'RIV-1', price: '0,35', threshold: '12', photo: 'data:image/jpeg;base64,/9j/4AAQ' });
  assert.equal(r.created, true);
  const a = db.articles['20000017'];
  assert.deepEqual([a.name, a.price, a.threshold], ['Rivet cuivre', 0.35, 12]);
  assert.equal(stockOf(db, IDS.lyon, '20000017'), 0);
  for (const bad of [{ name: '' }, { name: 'x', price: 'abc' }, { name: 'x', price: '-1' }, { name: 'x', threshold: '1.5' }, { name: 'x', threshold: '-2' }, { name: 'x', photo: 'http://evil/x.png' }, { name: 'x', photo: 'data:text/html;base64,PHNjcmlwdD4=' }, { name: 'x', ean: 'abc' }]) {
    expectOpError(() => ops.upsertArticle(db, mgr, { ean: '20000018', ...bad }), /obligatoire|invalide/);
  }
  assert.ok(!db.articles['20000018']);
  const kept = ops.upsertArticle(db, mgr, { ean: '20000017', name: 'Rivet cuivre 2' }); // photo non fournie : conservée
  assert.equal(kept.created, false);
  assert.ok(isImageDataUrl(db.articles['20000017'].photo));
  ops.upsertArticle(db, mgr, { ean: '20000017', name: 'Rivet cuivre 2', photo: '' });
  assert.equal(db.articles['20000017'].photo, '', 'photo supprimée explicitement');
  expectOpError(() => ops.upsertArticle(db, ctxFor(db, 'opParis'), { ean: '20000017', name: 'Modif opérateur' }), /non autorisée/);
  expectOpError(() => ops.upsertArticle(db, mgr, { ean: '20000017', name: 'Écrasement', createOnly: true }), /existe déjà/);
  assert.equal(db.articles['20000017'].name, 'Rivet cuivre 2', 'la pièce existante n\'est pas écrasée');
  assert.doesNotThrow(() => ops.upsertArticle(db, ctxFor(db, 'opParis'), { ean: '20000019', name: 'Création opérateur' }));
});

test('suppression d\'article : refusée tant qu\'il reste du stock ou un transfert en cours', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  expectOpError(() => ops.deleteArticle(db, mgr, EAN.zip), /\d+ unités? en stock/);
  db.stocks[IDS.paris][EAN.clasp] = 0; db.stocks[IDS.lyon][EAN.clasp] = 0;
  db.transfers.transferxx01 = { id: 'transferxx01', ean: EAN.clasp, status: 'pending' };
  expectOpError(() => ops.deleteArticle(db, mgr, EAN.clasp), /transfert en cours/);
  db.transfers = {};
  ops.deleteArticle(db, mgr, EAN.clasp);
  assert.ok(!db.articles[EAN.clasp] && !(EAN.clasp in db.stocks[IDS.paris]) && !(EAN.clasp in db.stocks[IDS.lyon]));
  expectOpError(() => ops.deleteArticle(db, ctxFor(db, 'opParis'), EAN.button), /non autorisée/);
});

test('emplacements : création, doublon, suppression qui nettoie les articles', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const loc = ops.saveLocation(db, mgr, { depotId: IDS.paris, rack: 'r2', allee: 'a1', etagere: '', case: '', desc: 'Réserve' });
  assert.equal(locCode(loc), 'R2-A1');
  expectOpError(() => ops.saveLocation(db, mgr, { depotId: IDS.paris, rack: 'R2', allee: 'A1' }), /existe déjà/);
  expectOpError(() => ops.saveLocation(db, mgr, { depotId: IDS.paris, rack: '', allee: '' }), /invalide/);
  expectOpError(() => ops.saveLocation(db, mgr, { depotId: IDS.lyon, rack: 'R9' }), /Accès refusé/);
  ops.setArticleLocation(db, mgr, { ean: EAN.zip, code: 'R2-A1' });
  assert.equal(db.articles[EAN.zip].locations[IDS.paris].length, 2);
  ops.deleteLocation(db, mgr, IDS.locA);
  assert.deepEqual(db.articles[EAN.zip].locations[IDS.paris], [loc.id]);
  ops.deleteLocation(db, mgr, loc.id);
  assert.equal(db.articles[EAN.zip].locations[IDS.paris], undefined, 'plus aucun emplacement → clé retirée');
  ops.setArticleLocation(db, mgr, { ean: EAN.zip, code: 'R1-A2-E1-C1', makeDefault: true });
  ops.removeArticleLocation(db, mgr, { ean: EAN.zip, locId: IDS.locB });
  assert.equal(db.articles[EAN.zip].locations[IDS.paris], undefined);
});

// ── Dépôts / utilisateurs ──
test('dépôts : garde-fous de suppression', () => {
  const db = smallDb();
  const admin = ctxFor(db, 'admin');
  expectOpError(() => ops.deleteDepot(db, ctxFor(db, 'mgrParis'), IDS.lyon), /non autorisée/);
  expectOpError(() => ops.deleteDepot(db, admin, IDS.paris), /dépôt actif/);
  expectOpError(() => ops.deleteDepot(db, admin, IDS.lyon), /comptes? (?:est|sont) rattachés?/);
  delete db.users[IDS.mgrLyon]; delete db.users[IDS.opLyon];
  expectOpError(() => ops.deleteDepot(db, admin, IDS.lyon), /contient \d+ unités?/);
  db.stocks[IDS.lyon] = {};
  db.transfers.transferxx02 = { id: 'transferxx02', status: 'pending', fromDepotId: IDS.paris, toDepotId: IDS.lyon };
  expectOpError(() => ops.deleteDepot(db, admin, IDS.lyon), /transferts en cours/);
  db.transfers = {};
  ops.deleteDepot(db, admin, IDS.lyon);
  assert.ok(!db.depots[IDS.lyon] && !db.stocks[IDS.lyon] && !db.locations[IDS.locLyon]);
  expectOpError(() => ops.deleteDepot(db, { ...admin, depotId: 'autre' }, IDS.paris), /dernier dépôt/);
});

test('dépôts : unicité du nom et du code', () => {
  const db = smallDb();
  const admin = ctxFor(db, 'admin');
  expectOpError(() => ops.saveDepot(db, admin, { name: 'atelier paris' }), /déjà ce nom/);
  expectOpError(() => ops.saveDepot(db, admin, { name: 'Nice', code: 'dep-01' }), /déjà utilisé/);
  expectOpError(() => ops.saveDepot(db, admin, { name: '  ' }), /obligatoire/);
  const d = ops.saveDepot(db, admin, { name: 'Atelier Nice', code: 'dep-03', location: 'Nice' });
  assert.equal(d.code, 'DEP-03');
  assert.deepEqual(db.stocks[d.id], {});
  expectOpError(() => ops.saveDepot(db, ctxFor(db, 'mgrParis'), { name: 'X' }), /non autorisée/);
});

test('utilisateurs : unicité, dernier administrateur, auto-suppression, PIN obligatoire', () => {
  const db = smallDb();
  const admin = ctxFor(db, 'admin');
  const base = { name: 'Nouveau', role: 'operator', depotId: IDS.paris };
  expectOpError(() => ops.saveUser(db, admin, base), /PIN est obligatoire/);
  expectOpError(() => ops.saveUser(db, admin, { ...base, name: 'sophie martin', pin: FAKE_PIN }), /déjà ce nom/);
  expectOpError(() => ops.saveUser(db, admin, { ...base, role: 'root', pin: FAKE_PIN }), /Rôle invalide/);
  expectOpError(() => ops.saveUser(db, admin, { ...base, depotId: 'inconnu', pin: FAKE_PIN }), /Dépôt invalide/);
  expectOpError(() => ops.saveUser(db, ctxFor(db, 'mgrParis'), { ...base, pin: FAKE_PIN }), /non autorisée/);
  const u = ops.saveUser(db, admin, { ...base, pin: FAKE_PIN });
  assert.equal(db.users[u.id].role, 'operator');
  ops.saveUser(db, admin, { id: u.id, name: 'Nouveau', role: 'manager', depotId: IDS.paris, pin: null });
  assert.deepEqual([db.users[u.id].role, db.users[u.id].pin.alg], ['manager', 'PBKDF2-SHA256'], 'PIN conservé');
  expectOpError(() => ops.saveUser(db, admin, { id: IDS.admin, name: 'Administrateur', role: 'manager', depotId: IDS.paris }), /au moins un administrateur/);
  expectOpError(() => ops.deleteUser(db, admin, IDS.admin), /propre compte/);
  const other = ops.saveUser(db, admin, { name: 'Admin 2', role: 'admin', depotId: IDS.paris, pin: { ...FAKE_PIN, len: 6 } });
  assert.doesNotThrow(() => ops.deleteUser(db, ctxFor(db, 'admin'), other.id));
  delete db.users[IDS.admin];
  db.users[other.id] = other;
  expectOpError(() => ops.deleteUser(db, { ...admin, user: { ...admin.user, id: 'zz' } }, other.id), /au moins un administrateur/);
});

test('PIN : empreinte au coût courant exigée, 6 chiffres pour un administrateur (création, promotion, changement)', () => {
  const db = smallDb();
  const admin = ctxFor(db, 'admin');
  const base = { name: 'Nouveau', role: 'operator', depotId: IDS.paris };
  // Empreinte affaiblie (moins d'itérations) ou longueur incohérente : refusée, même envoyée par un administrateur
  for (const pin of [{ ...FAKE_PIN, iter: 10_000 }, { ...FAKE_PIN, iter: 149_999 }, { ...FAKE_PIN, len: 3 }, { ...FAKE_PIN, len: 9 }, { ...FAKE_PIN, len: undefined }]) {
    expectOpError(() => ops.saveUser(db, admin, { ...base, pin }), /PIN invalide/);
    expectOpError(() => ops.changeOwnPin(db, ctxFor(db, 'opParis'), { pin }), /PIN invalide/);
  }
  // Administrateur : 6 chiffres au moins
  expectOpError(() => ops.saveUser(db, admin, { ...base, role: 'admin', pin: FAKE_PIN }), /6 chiffres ou plus/);
  const a2 = ops.saveUser(db, admin, { ...base, role: 'admin', pin: { ...FAKE_PIN, len: 6 } });
  assert.equal(db.users[a2.id].role, 'admin');
  // Promotion d'un compte au PIN court : nouveau PIN exigé ; avec un PIN de 6 chiffres déjà en place, acceptée
  expectOpError(() => ops.saveUser(db, admin, { id: IDS.opParis, name: 'Julie Laurent', role: 'admin', depotId: IDS.paris, pin: null }), /saisissez un nouveau PIN de 6 chiffres/);
  assert.equal(db.users[IDS.opParis].role, 'operator', 'refus : base intacte');
  ops.saveUser(db, admin, { id: IDS.opParis, name: 'Julie Laurent', role: 'admin', depotId: IDS.paris, pin: { ...FAKE_PIN, len: 7 } });
  assert.equal(db.users[IDS.opParis].role, 'admin');
  // Un administrateur existant au PIN court (données antérieures) reste modifiable sans changer de PIN…
  assert.doesNotThrow(() => ops.saveUser(db, admin, { id: IDS.admin, name: 'Administrateur', role: 'admin', depotId: IDS.lyon, pin: null }));
  // …mais ne peut pas se choisir un nouveau PIN court
  expectOpError(() => ops.changeOwnPin(db, admin, { pin: FAKE_PIN }), /6 chiffres ou plus/);
  assert.doesNotThrow(() => ops.changeOwnPin(db, admin, { pin: { ...FAKE_PIN, len: 6 } }));
  assert.doesNotThrow(() => ops.changeOwnPin(db, ctxFor(db, 'mgrParis'), { pin: FAKE_PIN }), '4 chiffres : suffisant hors administrateur');
});

test('trace de verrouillage : nombre d\'échecs borné, aucun texte libre', () => {
  const db = smallDb();
  ops.recordAuth(db, ctxFor(db, 'opParis'), { kind: 'lockout', failures: 5 });
  assert.equal(db.audit[0].action, 'Compte verrouillé après 5 PIN erronés : Julie Laurent');
  assert.equal(db.audit[0].type, 'login');
  assert.equal(db.audit[0].meta.failures, 5);
  ops.recordAuth(db, ctxFor(db, 'opParis'), { kind: 'lockout', failures: '<img src=x onerror=alert(1)>' });
  assert.equal(db.audit[0].action, 'Compte verrouillé après 0 PIN erronés : Julie Laurent');
  ops.recordAuth(db, ctxFor(db, 'opParis'), { kind: 'lockout', failures: 10 ** 9 });
  assert.match(db.audit[0].action, /après 1000 PIN/);
  ops.recordAuth(db, ctxFor(db, 'opParis'), { kind: 'autre chose' });
  assert.equal(db.audit[0].action, 'Connexion de Julie Laurent', 'type inconnu : connexion');
  for (const [kind, re] of [['key-login', /^Connexion de Julie Laurent par Face ID ou empreinte$/], ['key-on', /activé sur un appareil par Julie Laurent$/], ['key-off', /désactivé sur un appareil par Julie Laurent$/], ['constructor', /^Connexion de Julie Laurent$/]]) {
    ops.recordAuth(db, ctxFor(db, 'opParis'), { kind });
    assert.match(db.audit[0].action, re);
  }
});

test('changer son PIN retire l\'aide de démo correspondante', () => {
  const db = smallDb();
  db.meta.demo = true;
  db.meta.demoPins = [{ name: 'Julie Laurent', pin: '4567' }, { name: 'Sophie Martin', pin: '2345' }];
  ops.changeOwnPin(db, ctxFor(db, 'opParis'), { ...FAKE_PIN, salt: 'BBBBBBBBBBBBBBBBBBBBBB==' });
  assert.deepEqual(db.meta.demoPins.map((p) => p.name), ['Sophie Martin']);
  assert.equal(db.users[IDS.opParis].pin.salt, 'BBBBBBBBBBBBBBBBBBBBBB==');
});

test('réglage du verrouillage automatique', () => {
  const db = smallDb();
  ops.updateSettings(db, ctxFor(db, 'admin'), { sessionMinutes: '30' });
  assert.equal(db.meta.settings.sessionMinutes, 30);
  ops.updateSettings(db, ctxFor(db, 'admin'), { sessionMinutes: 0 });
  assert.equal(db.meta.settings.sessionMinutes, 0);
  expectOpError(() => ops.updateSettings(db, ctxFor(db, 'admin'), { sessionMinutes: 999 }), /Durée de verrouillage invalide/);
  expectOpError(() => ops.updateSettings(db, ctxFor(db, 'mgrParis'), { sessionMinutes: 5 }), /non autorisée/);
});

test('réglages : le journal d\'audit dit en clair ce qui a changé', () => {
  const db = smallDb();
  const admin = ctxFor(db, 'admin');
  ops.updateSettings(db, admin, { countPerDay: 12, briefing: false, serviceLevel: db.meta.settings.serviceLevel });
  assert.equal(db.audit[0].action, 'Réglages modifiés : « Votre journée » masquée, nombre de pièces à compter par jour 8 → 12');
  ops.updateSettings(db, admin, { countPerDay: 12 });
  assert.equal(db.audit[0].action, 'Réglages modifiés : aucun changement');
  expectOpError(() => ops.updateSettings(db, admin, { countPerDay: 101 }), /compter par jour invalide \(0 à 100\)/);
});

// ── Séries d'emplacements ──
test('série de codes : nombres (zéros conservés), lettres, niveaux absents sautés, bornes', () => {
  assert.deepEqual(countFrom('A08', 3), ['A08', 'A09', 'A10']);
  assert.deepEqual(countFrom('r9', 2), ['R9', 'R10']);
  assert.deepEqual(countFrom('B', 3), ['B', 'C', 'D']);
  assert.equal(countFrom('Y', 3), null, 'après Z, rien');
  assert.deepEqual(countFrom('', 4), ['']);
  assert.deepEqual(countFrom('ZONE', 1), ['ZONE']);
  assert.deepEqual(series([{ first: 'R1', count: 2 }, { first: 'A1', count: 2 }, { first: '', count: 1 }, { first: 'C', count: 1 }]), ['R1-A1-C', 'R1-A2-C', 'R2-A1-C', 'R2-A2-C']);
  assert.deepEqual(series([{ first: '', count: 5 }]), []);
  assert.equal(series([{ first: 'R1', count: 200 }, { first: 'A1', count: 200 }]), null, 'trop grande pour être proposée');
});

test('série d\'emplacements : créés d\'un coup, existants laissés ; retirée d\'un coup, sauf là où une pièce est rangée', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const codes = ['R1-A1-E1-C1', 'R5-A1', 'r5 a2', 'R5-A2', 'R5-A3'];
  const { ids } = ops.saveLocations(db, mgr, { depotId: IDS.paris, codes });
  assert.deepEqual(ids.map((id) => locCode(db.locations[id])), ['R5-A1', 'R5-A2', 'R5-A3']);
  assert.equal(db.audit[0].action, '3 emplacements créés : R5-A1 à R5-A3');
  expectOpError(() => ops.saveLocations(db, mgr, { depotId: IDS.paris, codes }), /existent déjà/);
  const before = JSON.stringify(db);
  expectOpError(() => ops.saveLocations(db, mgr, { depotId: IDS.paris, codes: ['R6-A1', 'pas un code !'] }), /invalide/);
  expectOpError(() => ops.saveLocations(db, mgr, { depotId: IDS.lyon, codes: ['R6-A1'] }), /refusé/);
  expectOpError(() => ops.saveLocations(db, ctxFor(db, 'opParis'), { depotId: IDS.paris, codes: ['R6-A1'] }), /non autorisée/);
  expectOpError(() => ops.saveLocations(db, mgr, { depotId: IDS.paris, codes: Array(LIMITS.places + 1).fill('R6') }), /maximum/);
  for (const bad of [undefined, null, {}, { codes: 'x' }, { depotId: IDS.paris, codes: {} }]) expectOpError(() => ops.saveLocations(db, mgr, bad));
  assert.equal(JSON.stringify(db), before, 'rien n\'est écrit avant que tout soit validé');
  ops.setArticleLocation(db, mgr, { ean: EAN.button, code: 'R5-A2' });
  expectOpError(() => ops.dropLocations(db, ctxFor(db, 'mgrLyon'), { ids }), /refusé/);
  assert.deepEqual(ops.dropLocations(db, mgr, { ids: [...ids, 'inconnu', '__proto__', 7] }), { removed: 2 });
  assert.deepEqual(ids.map((id) => Boolean(db.locations[id])), [false, true, false]);
  expectOpError(() => ops.dropLocations(db, mgr, { ids }), /Aucun emplacement vide/);
});

// ── Propriété : invariants sur de longues séquences aléatoires ──
test('invariants : stock = initial + Σ deltas, jamais négatif, conservation des unités (800 opérations)', () => {
  const rnd = prng(2026);
  const db = smallDb();
  const init = JSON.parse(JSON.stringify(db.stocks));
  const eans = [EAN.zip, EAN.button, EAN.clasp];
  const users = ['admin', 'mgrParis', 'opParis', 'mgrLyon', 'opLyon'];
  let external = 0; // entrées - sorties (seules variations de la quantité totale hors transferts/inventaire)
  let applied = 0, refused = 0;
  const inTransit = () => Object.values(db.transfers).filter((t) => t.status === 'pending').reduce((s, t) => s + t.qty, 0);
  const total = () => Object.keys(db.depots).reduce((s, d) => s + Object.values(db.stocks[d]).reduce((a, b) => a + b, 0), 0);
  const startTotal = total();
  let adjustDelta = 0;
  for (let i = 0; i < 800; i++) {
    const key = users[Math.floor(rnd() * users.length)];
    const depotId = key === 'admin' ? [IDS.paris, IDS.lyon][Math.floor(rnd() * 2)] : undefined;
    const ctx = { ...ctxFor(db, key, { depotId }), now: at(i * 60_000) };
    const ean = eans[Math.floor(rnd() * eans.length)];
    const qty = 1 + Math.floor(rnd() * 12);
    const roll = rnd();
    try {
      if (roll < 0.3) { const r = ops.moveStock(db, ctx, { type: 'in', ean, qty }); external += qty; applied++; }
      else if (roll < 0.55) { ops.moveStock(db, ctx, { type: 'out', ean, qty }); external -= qty; applied++; }
      else if (roll < 0.7) { ops.createTransfer(db, ctx, { ean, qty, toDepotId: ctx.depotId === IDS.paris ? IDS.lyon : IDS.paris }); applied++; }
      else if (roll < 0.82) { const t = Object.values(db.transfers).filter((x) => x.status === 'pending'); if (t.length) { ops.receiveTransfer(db, { ...ctxFor(db, 'admin'), now: ctx.now }, t[Math.floor(rnd() * t.length)].id); applied++; } }
      else if (roll < 0.88) { const t = Object.values(db.transfers).filter((x) => x.status === 'pending'); if (t.length) { ops.cancelTransfer(db, { ...ctxFor(db, 'admin'), now: ctx.now }, t[Math.floor(rnd() * t.length)].id); applied++; } }
      else if (roll < 0.92) { const t = Object.values(db.transfers).filter((x) => x.status === 'pending'); if (t.length) { ops.refuseTransfer(db, { ...ctxFor(db, 'admin'), now: ctx.now }, t[Math.floor(rnd() * t.length)].id); applied++; } }
      else if (roll < 0.96) { const cur = stockOf(db, ctx.depotId, ean); const r = ops.adjustStock(db, { ...ctxFor(db, 'admin', { depotId: ctx.depotId }), now: ctx.now }, { ean, qty: Math.max(0, cur + Math.floor(rnd() * 11) - 5) }); adjustDelta += r.diff; applied++; }
      else { const h = db.history.find((x) => (x.type === 'in' || x.type === 'out') && !x.undone && !x.undoOf); if (h) { const cur = db.history.length; ops.undoMovement(db, { ...ctxFor(db, 'admin', { depotId: h.depotId }), now: ctx.now }, h.id); external -= h.delta; applied++; } }
    } catch (e) {
      if (!e.isOpError) throw e;
      refused++;
    }
    // Invariants à chaque pas
    for (const d of Object.keys(db.depots)) for (const e of eans) assert.ok(db.stocks[d][e] >= 0, `stock négatif (${d}, ${e}) à l'étape ${i}`);
  }
  assert.ok(applied > 300 && refused > 20, `séquence trop pauvre : ${applied} appliquées, ${refused} refusées`);
  // 1) stock = initial + somme des deltas de l'historique (rien n'est modifié sans trace)
  for (const d of Object.keys(db.depots)) for (const e of eans) {
    const sum = db.history.filter((h) => h.depotId === d && h.ean === e).reduce((s, h) => s + h.delta, 0);
    assert.equal(db.stocks[d][e], init[d][e] + sum, `historique incohérent (${d}, ${e})`);
  }
  // 2) conservation : total + en transit = départ + entrées − sorties + corrections
  assert.equal(total() + inTransit(), startTotal + external + adjustDelta, 'conservation des unités');
  // 3) chaque transfert terminé est cohérent
  for (const t of Object.values(db.transfers)) assert.ok(['pending', 'done', 'cancelled', 'refused'].includes(t.status));
  assert.ok(db.history.length <= LIMITS.history && db.audit.length <= LIMITS.audit);
  assert.ok(totalStock(db, EAN.zip) >= 0);
});

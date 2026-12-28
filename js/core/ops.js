// Opérations métier : SEUL endroit où le stock et les données de référence sont modifiés.
// (Commandes, fournisseurs et seuils : ops-orders.js ; mouvements groupés, fiches, réparations, comptage : ops-work.js ;
// import du catalogue : ops-import.js.)
//
// Contrat de chaque opération `op(db, ctx, params)` :
//   1. vérifie permission, accès au dépôt et paramètres, et lève `OpError` AVANT toute mutation ;
//   2. mute ensuite `db` (jamais d'erreur attendue à ce stade) ;
//   3. journalise (historique de stock + audit) et retourne un résumé.
// `ctx = { user:{id,name,role,depotId}, depotId, now:Date, uid?, limits? }`.
// Les paramètres sont traités comme NON FIABLES (ils peuvent venir d'un appareil distant) : tout est validé.
import { LIMITS, ROLES, DEPOT_KINDS } from './config.js';
import { can, isStrongPinRecord, ADMIN_PIN_MIN } from './auth.js';
import { locCode, stockOf, totalStock, levelOf, isLow, centralDepot } from './queries.js';
import { isImageDataUrl } from '../lib/image.js';
import { toInt, intIn, toMoney, plural, clamp } from '../lib/text.js';
import {
  fail, own, obj, list, need, depotFor, clean, qtyOf, eanOf, newId, audit, logMove, setStock, addUsage, setCount, checkUndo, reverseMove, readParts, needStock,
  parseLocCode, findLoc, ensureLoc, linkLoc, initStocks,
} from './ops-kit.js';

const AUTH = {
  login: (n) => `Connexion de ${n}`, logout: (n) => `Déconnexion de ${n}`, 'key-login': (n) => `Connexion de ${n} par Face ID ou empreinte`,
  'key-on': (n) => `Face ID ou empreinte activé sur un appareil par ${n}`, 'key-off': (n) => `Face ID ou empreinte désactivé sur un appareil par ${n}`,
};
/**
 * Trace de connexion, de déconnexion, d'activation de Face ID ou de verrouillage d'un compte (PIN erronés). `kind` borné : aucun
 * texte libre n'entre dans le journal par ce biais. Avec un serveur, seul le serveur l'émet (jamais un appareil).
 */
export function recordAuth(db, ctx, p) {
  const f = obj(p);
  if (f.kind === 'lockout') {
    const n = Math.min(1000, Math.max(0, toInt(f.failures) || 0));
    audit(db, ctx, 'login', `Compte verrouillé après ${n} PIN erronés : ${ctx.user.name}`, { role: ctx.user.role, failures: n });
    return;
  }
  audit(db, ctx, 'login', (Object.hasOwn(AUTH, f.kind) ? AUTH[f.kind] : AUTH.login)(ctx.user.name), { role: ctx.user.role });
}

// ── Articles ──
function articleFields(db, f, { keep = {} } = {}) {
  const name = clean(f.name, LIMITS.name);
  if (!name) fail('La désignation est obligatoire.');
  const price = f.price === '' || f.price == null ? 0 : toMoney(f.price);
  if (Number.isNaN(price) || price > 1_000_000) fail('Prix invalide (nombre positif).');
  const threshold = f.threshold === '' || f.threshold == null ? 0 : intIn(f.threshold, 0, 100000);
  if (Number.isNaN(threshold)) fail('Seuil d\'alerte invalide (entier ≥ 0).');
  let photo = keep.photo ?? '';
  if (f.photo !== undefined) {
    if (f.photo && !isImageDataUrl(f.photo)) fail('Photo invalide.');
    photo = f.photo || '';
  }
  const supplierId = f.supplierId === undefined ? (keep.supplierId ?? '') : String(f.supplierId ?? '');
  if (supplierId && !own(db.suppliers, supplierId)) fail('Fournisseur inconnu.');
  const pack = f.pack === undefined || f.pack === '' || f.pack === null ? (keep.pack ?? 1) : intIn(f.pack, 1, 10000);
  if (Number.isNaN(pack)) fail('Conditionnement invalide (entier de 1 à 10 000).');
  return {
    name, family: clean(f.family, LIMITS.short), ref: clean(f.ref, LIMITS.ref), price, threshold, photo,
    supplierId, supplierRef: f.supplierRef === undefined ? (keep.supplierRef ?? '') : clean(f.supplierRef, LIMITS.ref), pack,
    note: f.note === undefined ? (keep.note ?? '') : clean(f.note, LIMITS.note),
  };
}

/** `createOnly` : le formulaire « Nouvelle pièce » ne doit jamais écraser une pièce existante portant le même code. */
export function upsertArticle(db, ctx, p) {
  const f = obj(p);
  const ean = eanOf(f.ean);
  const existing = own(db.articles, ean);
  if (f.createOnly && existing) fail(`Ce code existe déjà : « ${existing.name} ». Ouvrez la fiche de cette pièce pour la modifier.`);
  need(ctx, existing ? 'article.edit' : 'article.create');
  const fields = articleFields(db, f, { keep: existing ?? {} });
  db.articles[ean] = { ...(existing ?? { locations: {} }), ean, ...fields };
  initStocks(db, ean);
  audit(db, ctx, 'admin', `Article ${existing ? 'modifié' : 'créé'} : ${fields.name}`, { ean });
  return { ean, created: !existing };
}

const CLOSED = ['received', 'cancelled', 'closed'];
const openOrderWith = (db, ean) => Object.values(db.orders).some((o) => !CLOSED.includes(o.status) && o.lines.some((l) => l.ean === ean));

export function deleteArticle(db, ctx, p) {
  need(ctx, 'article.edit');
  const ean = eanOf(typeof p === 'object' && p ? p.ean : p);
  const a = own(db.articles, ean);
  if (!a) fail('Article introuvable.', 'notfound');
  const units = totalStock(db, ean);
  if (units > 0) fail(`Suppression impossible : ${plural(units, 'unité')} en stock. Ramenez le stock à 0 d'abord.`);
  if (Object.values(db.transfers).some((t) => t.status === 'pending' && t.ean === ean)) fail('Suppression impossible : un transfert en cours concerne cet article.');
  if (openOrderWith(db, ean)) fail('Suppression impossible : une commande en cours contient cet article.');
  const kit = Object.values(db.kits).find((k) => k.lines.some((l) => l.ean === ean));
  if (kit) fail(`Suppression impossible : la fiche de montage « ${kit.name} » utilise cette pièce.`);
  if (Object.values(db.jobs).some((j) => j.status === 'open' && j.lines.some((l) => l.ean === ean))) fail('Suppression impossible : une réparation en cours utilise cette pièce.');
  for (const other of a.alts ?? []) {
    const b = own(db.articles, other);
    if (!b?.alts) continue;
    const next = b.alts.filter((x) => x !== ean);
    if (next.length) b.alts = next; else delete b.alts;
  }
  delete db.articles[ean];
  for (const m of Object.values(db.stocks)) delete m[ean];
  for (const m of Object.values(db.levels)) delete m[ean];
  for (const id of Object.keys(db.counts)) setCount(db, id, ean, null);
  audit(db, ctx, 'admin', `Article supprimé : ${a.name}`, { ean });
}

/** Rattache un emplacement (par code) à un article, éventuellement comme emplacement par défaut. */
export function setArticleLocation(db, ctx, p) {
  const { depotId = ctx.depotId, code, makeDefault = false } = obj(p);
  need(ctx, 'location.edit');
  depotFor(db, ctx, depotId);
  const ean = eanOf(obj(p).ean);
  if (!own(db.articles, ean)) fail('Article introuvable.', 'notfound');
  const loc = ensureLoc(db, ctx, depotId, code);
  linkLoc(db, ean, depotId, loc.id, makeDefault === true);
  audit(db, ctx, 'admin', `Emplacement ${locCode(loc)} associé à ${db.articles[ean].name}`, { ean }, depotId);
  return loc;
}

export function removeArticleLocation(db, ctx, p) {
  const { depotId = ctx.depotId, locId } = obj(p);
  need(ctx, 'location.edit');
  depotFor(db, ctx, depotId);
  const a = own(db.articles, eanOf(obj(p).ean));
  if (!a) fail('Article introuvable.', 'notfound');
  const next = (own(a.locations, depotId) ?? []).filter((id) => id !== locId);
  if (next.length) a.locations[depotId] = next; else delete a.locations[depotId];
}

// ── Mouvements ──
/**
 * Entrée ou sortie de stock. Crée l'article s'il est inconnu (nom facultatif → « Pièce <EAN> »).
 * @param {{type:'in'|'out', ean:string, qty:number|string, reason?:string, locCode?:string, article?:object}} p
 */
export function moveStock(db, ctx, p) {
  p = obj(p);
  need(ctx, 'move');
  if (p.type !== 'in' && p.type !== 'out') fail('Type de mouvement invalide.');
  const ean = eanOf(p.ean);
  const qty = qtyOf(p.qty);
  const depot = depotFor(db, ctx, ctx.depotId);
  const cur = stockOf(db, depot.id, ean);
  const next = p.type === 'in' ? cur + qty : cur - qty;
  if (next < 0) fail(`Stock insuffisant : ${plural(cur, 'disponible')}, ${plural(qty, 'demandé')}.`);
  if (next > LIMITS.maxStock) fail('Stock maximal dépassé.');
  const loc = p.locCode ? parseLocCode(p.locCode) : null; // valide avant toute mutation
  const draft = obj(p.article);

  let created = false;
  let article = own(db.articles, ean);
  let edits = null;
  if (!article) {
    need(ctx, 'article.create');
    const f = articleFields(db, { ...draft, supplierId: undefined, name: clean(draft.name, LIMITS.name) || `Pièce ${ean}` });
    article = db.articles[ean] = { ean, ...f, locations: {} };
    initStocks(db, ean);
    audit(db, ctx, 'admin', `Article créé : ${article.name}`, { ean }, depot.id);
    created = true;
  } else if (p.article && can(ctx.user.role, 'article.edit')) {
    edits = articleFields(db, { ...article, ...draft, photo: undefined, supplierId: undefined }, { keep: article });
  }
  if (edits) Object.assign(article, edits);

  let locLabel = '';
  if (loc) {
    const l = ensureLoc(db, ctx, depot.id, loc.code);
    linkLoc(db, ean, depot.id, l.id, (own(article.locations, depot.id) ?? [])[0] === undefined || p.setDefaultLoc === true);
    locLabel = locCode(l);
  } else {
    const first = (own(article.locations, depot.id) ?? [])[0];
    if (first && own(db.locations, first)) locLabel = locCode(db.locations[first]);
  }

  setStock(db, depot.id, ean, next);
  if (p.type === 'out') addUsage(db, ctx, depot.id, ean, qty);
  const h = logMove(db, ctx, {
    ean, name: article.name, type: p.type, qty, delta: next - cur, depotId: depot.id, depotName: depot.name,
    ...(locLabel && { loc: locLabel }), ...(p.reason && { reason: clean(p.reason, 60) }),
  });
  audit(db, ctx, p.type, `${p.type === 'in' ? 'Entrée +' : 'Sortie −'}${qty} × ${article.name}`, { ean, qty, depotName: depot.name }, depot.id);
  return { historyId: h.id, ean, name: article.name, type: p.type, qty, stock: next, created, alert: isLow(levelOf(db, depot.id, article).min, next) };
}

/** Annule une entrée/sortie récente (contre-mouvement tracé ; l'historique n'est jamais réécrit). */
export function undoMovement(db, ctx, p) {
  need(ctx, 'move');
  const historyId = typeof p === 'object' && p ? p.historyId : p;
  const h = typeof historyId === 'string' ? db.history.find((x) => x.id === historyId) : undefined;
  if (!h) fail('Mouvement introuvable.', 'notfound');
  const depot = checkUndo(db, ctx, h);
  const next = reverseMove(db, ctx, depot, h);
  audit(db, ctx, h.type === 'in' ? 'out' : 'in', `Annulation de ${h.type === 'in' ? 'l\'entrée' : 'la sortie'} ${h.qty} × ${h.name}`, { ean: h.ean, qty: h.qty }, depot.id);
  return { ean: h.ean, stock: next };
}

/** Correction de stock (valeur absolue constatée). */
export function adjustStock(db, ctx, p) {
  const { qty, reason = '' } = obj(p);
  need(ctx, 'stock.adjust');
  const ean = eanOf(obj(p).ean);
  const a = own(db.articles, ean);
  if (!a) fail('Article introuvable.', 'notfound');
  const depot = depotFor(db, ctx, ctx.depotId);
  const next = intIn(qty, 0, LIMITS.maxStock);
  if (Number.isNaN(next)) fail('Quantité invalide : entier ≥ 0.');
  const cur = stockOf(db, depot.id, ean);
  if (next === cur) fail('Aucune modification : la quantité est identique.');
  setStock(db, depot.id, ean, next);
  logMove(db, ctx, { ean, name: a.name, type: 'inv', qty: next, delta: next - cur, depotId: depot.id, depotName: depot.name, ...(reason && { reason: clean(reason, 60) }) });
  setCount(db, depot.id, ean, { at: ctx.now.toISOString(), by: ctx.user.name, ok: false });
  audit(db, ctx, 'inv', `Correction de stock : ${a.name} ${cur}→${next}`, { ean, old: cur, new: next }, depot.id);
  return { ean, stock: next, diff: next - cur };
}

/**
 * Valide un inventaire compté. `lines` : [{ ean, real, was }], `was` étant le stock enregistré au moment où la pièce a été
 * comptée : c'est l'écart qui est appliqué, au stock d'aujourd'hui. Une sortie faite entre le comptage et la validation
 * n'est donc pas effacée. (`sys`, envoyé par les versions précédentes : stock au début de l'inventaire ; la quantité
 * comptée remplace alors le stock.) `validator` : responsable ayant saisi son PIN, vérifié par l'appelant.
 * @returns {{corrections:number, total:number, conflicts:number}} `conflicts` : pièces dont le stock a bougé depuis
 */
export function commitInventory(db, ctx, p) {
  const { depotId, lines, validator, signature = '' } = obj(p);
  need(ctx, 'inventory');
  const depot = depotFor(db, ctx, depotId);
  list(lines, 20000);
  if (!lines.length) fail('Aucune ligne à valider.');
  const validatorName = clean(obj(validator).name, LIMITS.short);
  if (!validatorName) fail('Responsable validant manquant.');
  const todo = [];
  for (const raw of lines) {
    const l = obj(raw);
    const ean = eanOf(l.ean);
    if (!own(db.articles, ean)) continue;
    const real = intIn(l.real, 0, LIMITS.maxStock);
    if (Number.isNaN(real)) fail(`Quantité comptée invalide pour ${db.articles[ean].name}.`);
    todo.push({ ean, real, was: intIn(l.was, 0, LIMITS.maxStock), sys: toInt(l.sys) });
  }
  let corrections = 0, conflicts = 0;
  for (const l of todo) {
    const cur = stockOf(db, depot.id, l.ean), dated = !Number.isNaN(l.was), then = dated ? l.was : l.sys;
    if (!Number.isNaN(then) && then !== cur) conflicts++;
    const next = dated ? clamp(cur + l.real - l.was, 0, LIMITS.maxStock) : l.real;
    setCount(db, depot.id, l.ean, { at: ctx.now.toISOString(), by: ctx.user.name, ok: l.real === (dated ? l.was : cur) });
    if (next === cur) continue;
    setStock(db, depot.id, l.ean, next);
    logMove(db, ctx, { ean: l.ean, name: db.articles[l.ean].name, type: 'inv', qty: next, delta: next - cur, depotId: depot.id, depotName: depot.name, validatedBy: validatorName });
    corrections++;
  }
  audit(db, ctx, 'inv', `Inventaire validé par ${validatorName} — ${plural(corrections, 'correction')}`, {
    corrections, total: todo.length, conflicts, validator: validatorName, depotName: depot.name,
    ...(isImageDataUrl(signature) && { sig: signature }),
  }, depot.id);
  return { corrections, total: todo.length, conflicts };
}

// ── Transferts ──
// Un transfert = une pièce. Un colis = plusieurs transferts partis ensemble (même `batchId`) : ils se réceptionnent, se
// refusent ou s'annulent d'un seul geste, ou pièce par pièce.
function route(db, ctx, toDepotId) {
  need(ctx, 'transfer.create');
  const from = depotFor(db, ctx, ctx.depotId);
  const to = own(db.depots, toDepotId);
  if (!to) fail('Choisissez un dépôt destinataire.');
  if (to.id === from.id) fail('Le dépôt destinataire doit être différent du dépôt source.');
  return { from, to };
}

/** Départ d'une pièce : le stock est retiré tout de suite, et rendu si le transfert est annulé ou refusé. */
function send(db, ctx, { from, to }, a, n, batchId = '') {
  const left = stockOf(db, from.id, a.ean) - n;
  setStock(db, from.id, a.ean, left);
  addUsage(db, ctx, from.id, a.ean, n);
  const tr = {
    id: newId(ctx), ean: a.ean, name: a.name, qty: n, fromDepotId: from.id, fromDepotName: from.name, toDepotId: to.id, toDepotName: to.name,
    operator: ctx.user.name, operatorId: ctx.user.id, date: ctx.now.toISOString(), status: 'pending', ...(batchId && { batchId }),
  };
  db.transfers[tr.id] = tr;
  logMove(db, ctx, { ean: a.ean, name: a.name, type: 'transfer', qty: n, delta: -n, depotId: from.id, depotName: from.name, note: `→ ${to.name}`, transferId: tr.id, ...(batchId && { batchId }) });
  return { transferId: tr.id, stock: left };
}

export function createTransfer(db, ctx, p) {
  const { qty, toDepotId } = obj(p);
  need(ctx, 'transfer.create');
  const ean = eanOf(obj(p).ean);
  const n = qtyOf(qty);
  const way = route(db, ctx, toDepotId);
  const a = own(db.articles, ean);
  if (!a) fail('Article inconnu : créez-le avant de le transférer.', 'notfound');
  const cur = stockOf(db, way.from.id, ean);
  if (cur < n) fail(`Stock insuffisant pour le transfert : ${plural(cur, 'disponible')}, ${plural(n, 'demandé')}.`);
  const done = send(db, ctx, way, a, n);
  audit(db, ctx, 'transfer', `Transfert ${n} × ${a.name} → ${way.to.name}`, { ean, qty: n, fromDepot: way.from.name, toDepot: way.to.name }, way.from.id);
  return done;
}

/** Colis : plusieurs pièces vers un même dépôt, tout part ou rien ne part. `{ toDepotId, lines: [{ean, qty}] }` */
export function createParcel(db, ctx, p) {
  const { toDepotId, lines } = obj(p);
  const way = route(db, ctx, toDepotId);
  const parts = readParts(db, lines, LIMITS.batchLines);
  if (!parts.length) fail('Ajoutez au moins une pièce.');
  needStock(db, way.from.id, parts);
  const batchId = newId(ctx);
  const transferIds = parts.map((l) => send(db, ctx, way, db.articles[l.ean], l.qty, batchId).transferId);
  const units = parts.reduce((n, l) => n + l.qty, 0);
  audit(db, ctx, 'transfer', `Colis de ${plural(parts.length, 'référence')}, ${plural(units, 'pièce')} → ${way.to.name}`, { batchId, lines: parts.length, qty: units, fromDepot: way.from.name, toDepot: way.to.name }, way.from.id);
  return { batchId, transferIds, lines: parts.length, units, to: way.to.name };
}

const VERDICTS = { receive: ['Colis réceptionné', receiveOne], refuse: ['Colis refusé', giveBack], cancel: ['Colis annulé', giveBack] };
/** Décision sur tout un colis (ce qui a déjà été traité pièce par pièce est ignoré). `{ batchId, verdict: 'receive'|'refuse'|'cancel' }` */
export function settleParcel(db, ctx, p) {
  const { batchId, verdict } = obj(p);
  const [label, act] = own(VERDICTS, verdict) ?? fail('Décision invalide.');
  const todo = typeof batchId === 'string' && batchId ? Object.values(db.transfers).filter((t) => t.batchId === batchId && t.status === 'pending') : [];
  if (!todo.length) fail('Ce colis est déjà traité.');
  for (const tr of todo) allowed(db, ctx, tr, verdict); // toutes les lignes, avant la première écriture
  for (const tr of todo) act(db, ctx, tr, verdict);
  const units = todo.reduce((n, t) => n + t.qty, 0);
  audit(db, ctx, 'transfer', `${label} : ${plural(todo.length, 'référence')}, ${plural(units, 'pièce')} depuis ${todo[0].fromDepotName}`, { batchId, lines: todo.length, qty: units }, verdict === 'cancel' ? todo[0].fromDepotId : todo[0].toDepotId);
  return { lines: todo.length, units };
}

function pendingTransfer(db, p) {
  const id = typeof p === 'object' && p ? p.id : p;
  const tr = own(db.transfers, id);
  if (!tr) fail('Transfert introuvable.', 'notfound');
  if (tr.status !== 'pending') fail('Ce transfert est déjà traité.');
  return tr;
}

/**
 * Cette personne peut-elle décider du transfert, et la décision est-elle possible ? Rien n'est écrit ici.
 *   receive, refuse : le dépôt destinataire ; cancel : l'expéditeur (son auteur, ou un responsable du dépôt source).
 */
function allowed(db, ctx, tr, verdict) {
  if (verdict === 'cancel') {
    depotFor(db, ctx, tr.fromDepotId);
    if (tr.operatorId !== ctx.user.id) need(ctx, 'transfer.cancel');
  } else {
    need(ctx, 'transfer.receive');
    depotFor(db, ctx, tr.toDepotId);
  }
  if (verdict === 'receive') {
    if (stockOf(db, tr.toDepotId, tr.ean) + tr.qty > LIMITS.maxStock) fail('Stock maximal dépassé.');
    if (!own(db.articles, tr.ean)) fail('Article supprimé du catalogue : réception impossible.');
  } else if (!own(db.depots, tr.fromDepotId)) fail('Dépôt d\'origine supprimé : opération impossible.');
}

/** Arrivée au dépôt destinataire. @returns {number} stock après réception */
function receiveOne(db, ctx, tr) {
  const to = db.depots[tr.toDepotId];
  const next = stockOf(db, to.id, tr.ean) + tr.qty;
  setStock(db, to.id, tr.ean, next);
  tr.status = 'done'; tr.receivedBy = ctx.user.name; tr.receivedDate = ctx.now.toISOString();
  logMove(db, ctx, { ean: tr.ean, name: tr.name, type: 'transfer_in', qty: tr.qty, delta: tr.qty, depotId: to.id, depotName: to.name, note: `← ${tr.fromDepotName}`, transferId: tr.id, ...(tr.batchId && { batchId: tr.batchId }) });
  return next;
}

/** Transfert annulé ou refusé : le stock revient à la source. */
function giveBack(db, ctx, tr, verdict) {
  const from = db.depots[tr.fromDepotId];
  setStock(db, from.id, tr.ean, Math.min(LIMITS.maxStock, stockOf(db, from.id, tr.ean) + tr.qty));
  addUsage(db, ctx, from.id, tr.ean, -tr.qty, tr.date);
  tr.status = verdict === 'cancel' ? 'cancelled' : 'refused'; tr.cancelledBy = ctx.user.name; tr.cancelledDate = ctx.now.toISOString();
  logMove(db, ctx, { ean: tr.ean, name: tr.name, type: 'transfer_cancel', qty: tr.qty, delta: tr.qty, depotId: from.id, depotName: from.name, note: returnNote(ctx, verdict), transferId: tr.id, ...(tr.batchId && { batchId: tr.batchId }) });
}
const returnNote = (ctx, verdict) => (verdict === 'cancel' ? 'Transfert annulé' : `Transfert refusé par ${ctx.user.name}`);

export function receiveTransfer(db, ctx, p) {
  need(ctx, 'transfer.receive');
  const tr = pendingTransfer(db, p);
  allowed(db, ctx, tr, 'receive');
  const stock = receiveOne(db, ctx, tr);
  audit(db, ctx, 'transfer', `Réception ${tr.qty} × ${tr.name} depuis ${tr.fromDepotName}`, { ean: tr.ean, qty: tr.qty }, tr.toDepotId);
  return { stock };
}

function endTransfer(db, ctx, p, verdict) {
  const tr = pendingTransfer(db, p);
  allowed(db, ctx, tr, verdict);
  giveBack(db, ctx, tr, verdict);
  audit(db, ctx, 'transfer', `${returnNote(ctx, verdict)} : ${tr.qty} × ${tr.name}`, { ean: tr.ean, qty: tr.qty }, tr.fromDepotId);
}

/** Annulation par l'expéditeur (son auteur, ou un responsable du dépôt source). Le stock revient à la source. */
export const cancelTransfer = (db, ctx, p) => endTransfer(db, ctx, p, 'cancel');

/** Refus par le destinataire (colis non reçu, erreur…). Le stock revient à la source. */
export function refuseTransfer(db, ctx, p) {
  need(ctx, 'transfer.receive');
  endTransfer(db, ctx, p, 'refuse');
}

// ── Emplacements (administration) ──
export function saveLocation(db, ctx, p) {
  const { id, depotId, rack, allee, etagere, case: cas, desc } = obj(p);
  need(ctx, 'location.edit');
  const depot = depotFor(db, ctx, depotId);
  const parsed = parseLocCode([rack, allee, etagere, cas].map((s) => String(s ?? '').trim()).filter(Boolean).join('-'));
  const dup = findLoc(db, depot.id, parsed.code);
  if (dup && dup.id !== id) fail(`L'emplacement ${parsed.code} existe déjà dans ce dépôt.`);
  const existing = id ? own(db.locations, id) : null;
  if (id && !existing) fail('Emplacement introuvable.', 'notfound');
  if (existing && existing.depotId !== depot.id) fail('Un emplacement ne peut pas changer de dépôt.');
  const loc = { id: existing?.id ?? newId(ctx), depotId: depot.id, rack: parsed.rack, allee: parsed.allee, etagere: parsed.etagere, case: parsed.case, desc: clean(desc, LIMITS.short) };
  db.locations[loc.id] = loc;
  audit(db, ctx, 'admin', `Emplacement ${existing ? 'modifié' : 'créé'} : ${parsed.code}`, { locId: loc.id }, depot.id);
  return loc;
}

export function deleteLocation(db, ctx, p) {
  need(ctx, 'location.edit');
  const id = typeof p === 'object' && p ? p.id : p;
  const loc = own(db.locations, id);
  if (!loc) fail('Emplacement introuvable.', 'notfound');
  depotFor(db, ctx, loc.depotId);
  delete db.locations[id];
  for (const a of Object.values(db.articles)) {
    const arr = own(a.locations, loc.depotId);
    if (!arr) continue;
    const next = arr.filter((x) => x !== id);
    if (next.length) a.locations[loc.depotId] = next; else delete a.locations[loc.depotId];
  }
  audit(db, ctx, 'admin', `Emplacement supprimé : ${locCode(loc)}`, { locId: id }, loc.depotId);
}

/** Série d'emplacements créée d'un coup (`codes`) ; ceux qui existent déjà sont laissés tels quels. */
export function saveLocations(db, ctx, p) {
  const { depotId, codes } = obj(p);
  need(ctx, 'location.edit');
  const depot = depotFor(db, ctx, depotId);
  list(codes, LIMITS.places, 'emplacements');
  const known = new Set(Object.values(db.locations).filter((l) => l.depotId === depot.id).map(locCode));
  const fresh = [...new Map(codes.map((c) => parseLocCode(c)).map((x) => [x.code, x])).values()].filter((x) => !known.has(x.code));
  if (!fresh.length) fail('Tous ces emplacements existent déjà.');
  const ids = fresh.map(({ rack, allee, etagere, case: cas }) => {
    const id = newId(ctx);
    db.locations[id] = { id, depotId: depot.id, rack, allee, etagere, case: cas, desc: '' };
    return id;
  });
  audit(db, ctx, 'admin', `${plural(ids.length, 'emplacement créé', 'emplacements créés')} : ${fresh[0].code}${ids.length > 1 ? ` à ${fresh.at(-1).code}` : ''}`, { count: ids.length }, depot.id);
  return { ids };
}

/** Retire d'un coup des emplacements encore vides (annulation d'une série) ; ceux où une pièce est rangée restent. */
export function dropLocations(db, ctx, p) {
  const { ids } = obj(p);
  need(ctx, 'location.edit');
  const locs = [...new Set(list(ids, LIMITS.places, 'emplacements'))].map((id) => own(db.locations, id)).filter(Boolean);
  for (const l of locs) depotFor(db, ctx, l.depotId);
  const used = new Set(Object.values(db.articles).flatMap((a) => Object.values(a.locations).flat()));
  const empty = locs.filter((l) => !used.has(l.id));
  if (!empty.length) fail('Aucun emplacement vide à retirer.');
  for (const l of empty) delete db.locations[l.id];
  audit(db, ctx, 'admin', `${plural(empty.length, 'emplacement vide retiré', 'emplacements vides retirés')} : ${locCode(empty[0])}${empty.length > 1 ? ` à ${locCode(empty.at(-1))}` : ''}`, { count: empty.length }, empty[0].depotId);
  return { removed: empty.length };
}

// ── Dépôts ──
export function saveDepot(db, ctx, p) {
  const { id, name, location, code, kind = 'atelier' } = obj(p);
  need(ctx, 'depot.manage');
  const n = clean(name, LIMITS.short);
  if (!n) fail('Le nom du dépôt est obligatoire.');
  if (typeof kind !== 'string' || !Object.hasOwn(DEPOT_KINDS, kind)) fail('Type de dépôt invalide.');
  const c = clean(code, 10).toUpperCase();
  const existing = id ? own(db.depots, id) : null;
  if (id && !existing) fail('Dépôt introuvable.', 'notfound');
  if (Object.values(db.depots).some((d) => d.id !== id && d.name.toLowerCase() === n.toLowerCase())) fail('Un dépôt porte déjà ce nom.');
  if (c && Object.values(db.depots).some((d) => d.id !== id && d.code === c)) fail('Ce code de dépôt est déjà utilisé.');
  const central = centralDepot(db);
  if (kind === 'central' && central && central.id !== id) fail(`« ${central.name} » est déjà l'entrepôt central : un seul entrepôt central est possible.`);
  if (existing?.kind === 'central' && kind !== 'central' && Object.values(db.orders).some((o) => o.kind === 'internal' && o.sourceId === id && !CLOSED.includes(o.status) && o.status !== 'draft')) {
    fail('Des commandes des ateliers sont en cours auprès de cet entrepôt.');
  }
  const depotId = existing?.id ?? newId(ctx);
  db.depots[depotId] = { id: depotId, name: n, location: clean(location, LIMITS.short), code: c, kind };
  db.stocks[depotId] ??= {};
  audit(db, ctx, 'admin', `Dépôt ${existing ? 'modifié' : 'créé'} : ${n}`, { depotId }, depotId);
  return db.depots[depotId];
}

export function deleteDepot(db, ctx, p) {
  need(ctx, 'depot.manage');
  const id = typeof p === 'object' && p ? p.id : p;
  const d = own(db.depots, id);
  if (!d) fail('Dépôt introuvable.', 'notfound');
  if (Object.keys(db.depots).length <= 1) fail('Impossible de supprimer le dernier dépôt.');
  if (ctx.depotId === id) fail('Impossible de supprimer votre dépôt actif : changez de dépôt avant.');
  const users = Object.values(db.users).filter((u) => u.depotId === id);
  if (users.length) fail(`${plural(users.length, 'compte est rattaché', 'comptes sont rattachés')} à ce dépôt : changez d'abord leur dépôt.`);
  const units = Object.values(db.stocks[id] ?? {}).reduce((s, v) => s + v, 0);
  if (units > 0) fail(`Ce dépôt contient ${plural(units, 'unité')} : transférez ou corrigez le stock avant suppression.`);
  if (Object.values(db.transfers).some((t) => t.status === 'pending' && (t.fromDepotId === id || t.toDepotId === id))) fail('Des transferts en cours concernent ce dépôt.');
  if (Object.values(db.orders).some((o) => (o.depotId === id || o.sourceId === id) && !CLOSED.includes(o.status))) fail('Des commandes en cours concernent ce dépôt.');
  if (Object.values(db.jobs).some((j) => j.depotId === id && j.status === 'open')) fail('Des réparations en cours concernent ce dépôt.');
  delete db.depots[id]; delete db.stocks[id]; delete db.levels[id]; delete db.usage[id]; delete db.counts[id];
  for (const l of Object.values(db.locations)) if (l.depotId === id) delete db.locations[l.id];
  for (const a of Object.values(db.articles)) if (own(a.locations, id)) delete a.locations[id];
  audit(db, ctx, 'admin', `Dépôt supprimé : ${d.name}`, {}, ctx.depotId);
}

// ── Utilisateurs ──
const adminCount = (db) => Object.values(db.users).filter((u) => u.role === 'admin').length;

/** `pin` : enregistrement déjà haché (voir auth.hashPin) ; null = conserver l'existant. */
export function saveUser(db, ctx, p) {
  const { id, name, role, depotId, pin } = obj(p);
  need(ctx, 'user.manage');
  const n = clean(name, LIMITS.short);
  if (!n) fail('Le nom est obligatoire.');
  if (typeof role !== 'string' || !Object.hasOwn(ROLES, role)) fail('Rôle invalide.');
  if (!own(db.depots, depotId)) fail('Dépôt invalide.');
  if (pin != null && !isStrongPinRecord(pin)) fail('PIN invalide.');
  const existing = id ? own(db.users, id) : null;
  if (id && !existing) fail('Utilisateur introuvable.', 'notfound');
  if (Object.values(db.users).some((u) => u.id !== id && u.name.toLowerCase() === n.toLowerCase())) fail('Un utilisateur porte déjà ce nom.');
  if (!existing && !pin) fail('Un PIN est obligatoire pour un nouvel utilisateur.');
  if (existing && existing.role === 'admin' && role !== 'admin' && adminCount(db) <= 1) fail('Il doit rester au moins un administrateur.');
  // Un administrateur a accès à tout : PIN plus long (les PIN existants plus courts restent valables jusqu'au prochain changement)
  if (role === 'admin' && pin && pin.len < ADMIN_PIN_MIN) fail(`Un administrateur doit avoir un PIN de ${ADMIN_PIN_MIN} chiffres ou plus.`);
  if (role === 'admin' && !pin && existing && existing.role !== 'admin' && !(existing.pin?.len >= ADMIN_PIN_MIN)) fail(`Pour nommer ${n} administrateur, saisissez un nouveau PIN de ${ADMIN_PIN_MIN} chiffres ou plus.`);
  const uidv = existing?.id ?? newId(ctx);
  db.users[uidv] = { id: uidv, name: n, role, depotId, pin: pin ?? existing.pin };
  if (pin && db.meta.demoPins) db.meta.demoPins = db.meta.demoPins.filter((x) => x.name.toLowerCase() !== n.toLowerCase());
  audit(db, ctx, 'admin', `Utilisateur ${existing ? 'modifié' : 'créé'} : ${n} (${ROLES[role].label})`, { userId: uidv });
  return { id: uidv, name: n, role, depotId };
}

export function deleteUser(db, ctx, p) {
  need(ctx, 'user.manage');
  const id = typeof p === 'object' && p ? p.id : p;
  const u = own(db.users, id);
  if (!u) fail('Utilisateur introuvable.', 'notfound');
  if (u.id === ctx.user.id) fail('Vous ne pouvez pas supprimer votre propre compte.');
  if (u.role === 'admin' && adminCount(db) <= 1) fail('Il doit rester au moins un administrateur.');
  delete db.users[id];
  audit(db, ctx, 'admin', `Utilisateur supprimé : ${u.name}`, {});
}

/** Changement de son propre PIN (l'ancien PIN a été vérifié par l'appelant). `p` : { pin } ou l'empreinte. */
export function changeOwnPin(db, ctx, p) {
  const pin = p && typeof p === 'object' && 'pin' in p ? p.pin : p;
  if (!isStrongPinRecord(pin)) fail('PIN invalide.');
  const u = own(db.users, ctx.user.id);
  if (!u) fail('Utilisateur introuvable.', 'notfound');
  if (u.role === 'admin' && pin.len < ADMIN_PIN_MIN) fail(`Un administrateur doit avoir un PIN de ${ADMIN_PIN_MIN} chiffres ou plus.`);
  u.pin = pin;
  if (db.meta.demoPins) db.meta.demoPins = db.meta.demoPins.filter((x) => x.name.toLowerCase() !== u.name.toLowerCase());
  audit(db, ctx, 'admin', `PIN modifié : ${u.name}`, {});
}

/** Réglages numériques : [minimum, maximum, libellé, unité]. */
const SETTINGS = {
  sessionMinutes: [0, 240, 'Durée de verrouillage', ' min'],
  leadDaysInternal: [0, 60, 'Délai de livraison de l\'entrepôt', ' j'],
  leadDaysSupplier: [0, 180, 'Délai fournisseur par défaut', ' j'],
  coverDaysAtelier: [1, 120, 'Couverture des ateliers', ' j'],
  coverDaysCentral: [1, 180, 'Couverture de l\'entrepôt', ' j'],
  serviceLevel: [50, 99, 'Niveau de service', ' %'],
  countPerDay: [0, 100, 'Nombre de pièces à compter par jour', ''],
};

/** Réglages de l'organisation (verrouillage, comptage du jour, délais et niveau de service des seuils, briefing). */
export function updateSettings(db, ctx, p) {
  const f = obj(p);
  need(ctx, 'data.manage');
  const s = db.meta.settings;
  const next = { ...s };
  for (const [key, [min, max, label]] of Object.entries(SETTINGS)) {
    if (f[key] === undefined) continue;
    const v = intIn(f[key], min, max);
    if (Number.isNaN(v)) fail(`${label} invalide (${min} à ${max}).`);
    next[key] = v;
  }
  if (f.briefing !== undefined) next.briefing = f.briefing === true;
  db.meta.settings = next;
  const changed = Object.keys(next).filter((k) => next[k] !== s[k])
    .map((k) => (SETTINGS[k] ? `${SETTINGS[k][2].toLowerCase()} ${s[k]} → ${next[k]}${SETTINGS[k][3]}` : `« Votre journée » ${next[k] ? 'affichée' : 'masquée'}`));
  audit(db, ctx, 'admin', `Réglages modifiés : ${changed.join(', ') || 'aucun changement'}`, { minutes: next.sessionMinutes });
  return next;
}

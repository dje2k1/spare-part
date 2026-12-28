// Outils communs aux opérations métier (ops.js, ops-orders.js, ops-work.js). Aucune opération n'est exportée ici.
//
// Robustesse : les paramètres peuvent venir d'un appareil distant (synchronisation) — ils ne sont jamais
// supposés bien formés. Toute recherche par clé passe par `own()` : « __proto__ », « constructor »…
// ne résolvent jamais vers un objet du prototype.
import { LIMITS } from './config.js';
import { can } from './auth.js';
import { stockOf, locCode } from './queries.js';
import { isCode } from '../lib/ean.js';
import { uid } from '../lib/id.js';
import { toInt, plural } from '../lib/text.js';

const DAY = 86_400_000;

export class OpError extends Error {
  constructor(message, code = 'invalid') { super(message); this.name = 'OpError'; this.code = code; this.isOpError = true; }
}
export const fail = (message, code) => { throw new OpError(message, code); };

/** Valeur propre d'une table (jamais héritée du prototype). */
export const own = (map, key) => (map && typeof key === 'string' && Object.hasOwn(map, key) ? map[key] : undefined);

/** Paramètres d'opération : toujours un objet (un appareil distant peut envoyer n'importe quoi). */
export const obj = (p) => (p && typeof p === 'object' && !Array.isArray(p) ? p : {});
export const list = (v, max, label = 'lignes') => {
  if (!Array.isArray(v)) fail(`Liste de ${label} invalide.`);
  if (v.length > max) fail(`Trop de ${label} (${max} au maximum).`);
  return v;
};

// ── Gardes ──
export function need(ctx, permission) {
  if (!ctx?.user || !can(ctx.user.role, permission)) fail('Action non autorisée pour votre rôle.', 'forbidden');
}
export function depotFor(db, ctx, depotId) {
  const d = own(db.depots, depotId);
  if (!d) fail('Dépôt introuvable.', 'notfound');
  if (!can(ctx.user.role, 'depot.any') && ctx.user.depotId !== depotId) fail('Accès refusé à ce dépôt.', 'forbidden');
  return d;
}
export const centralDepot = (db) => Object.values(db.depots).find((d) => d.kind === 'central') ?? null;

export const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

export function qtyOf(v, label = 'Quantité') {
  const n = toInt(v);
  if (Number.isNaN(n) || n < 1 || n > LIMITS.maxQty) fail(`${label} invalide : entier entre 1 et ${LIMITS.maxQty.toLocaleString('fr-FR')}.`);
  return n;
}
/** Quantité ≥ 0 (une ligne à 0 = supprimée / rien de reçu). */
export function qty0(v, label = 'Quantité') {
  const n = toInt(v);
  if (Number.isNaN(n) || n < 0 || n > LIMITS.maxQty) fail(`${label} invalide : entier entre 0 et ${LIMITS.maxQty.toLocaleString('fr-FR')}.`);
  return n;
}
export function eanOf(v) {
  const s = String(v ?? '').trim();
  if (!isCode(s)) fail('Code invalide : 8 à 14 chiffres attendus.');
  return s;
}

// ── Emplacements d'une pièce ──
export function parseLocCode(input) {
  // Espaces, « _ », « / » et « . » valent séparateur : « r2 a3 e1 » → R2-A3-E1
  const code = String(input ?? '').trim().toUpperCase().replace(/[\s_/.]+/g, '-');
  if (!/^[A-Z0-9]{1,8}(-[A-Z0-9]{1,8}){0,3}$/.test(code)) fail('Emplacement invalide (exemple : R1-A2-E3-C1).');
  const [rack = '', allee = '', etagere = '', cas = ''] = code.split('-');
  return { code, rack, allee, etagere, case: cas };
}
export const findLoc = (db, depotId, code) => Object.values(db.locations).find((l) => l.depotId === depotId && locCode(l) === code);
/** L'emplacement portant ce code dans ce dépôt, créé s'il n'existe pas. */
export function ensureLoc(db, ctx, depotId, input) {
  const p = parseLocCode(input);
  let loc = findLoc(db, depotId, p.code);
  if (!loc) {
    loc = { id: newId(ctx), depotId, rack: p.rack, allee: p.allee, etagere: p.etagere, case: p.case, desc: '' };
    db.locations[loc.id] = loc;
    audit(db, ctx, 'admin', `Emplacement créé : ${p.code}`, { locId: loc.id }, depotId);
  }
  return loc;
}
export function linkLoc(db, ean, depotId, locId, asDefault) {
  const a = db.articles[ean];
  const cur = (own(a.locations, depotId) ?? []).filter((id) => id !== locId);
  a.locations[depotId] = asDefault ? [locId, ...cur] : [...cur, locId];
}
/** Une pièce connue a un stock (0 au départ) dans chaque dépôt. */
export const initStocks = (db, ean) => { for (const id of Object.keys(db.depots)) (db.stocks[id] ??= {})[ean] ??= 0; };

/** Pièces {ean, qty} validées : connues du catalogue, quantités d'un même code additionnées. */
export function readParts(db, raw, max, { allowZero = false } = {}) {
  list(raw, max, 'pièces');
  const out = new Map();
  for (const r of raw) {
    const l = obj(r);
    const ean = eanOf(l.ean);
    const a = own(db.articles, ean);
    if (!a) fail(`Pièce ${ean} inconnue du catalogue.`, 'notfound');
    const qty = allowZero ? qty0(l.qty) : qtyOf(l.qty);
    const known = out.get(ean);
    if (known) known.qty = allowZero ? qty : qtyOf(known.qty + qty);
    else out.set(ean, { ean, name: a.name, qty, instead: typeof l.instead === 'string' ? l.instead : '' });
  }
  return [...out.values()];
}
/** Le dépôt a-t-il de quoi sortir toutes ces pièces ? Sinon, un seul message dit lesquelles manquent. */
export function needStock(db, depotId, parts) {
  const short = parts.map((l) => ({ ...l, cur: stockOf(db, depotId, l.ean) })).filter((l) => l.cur < l.qty);
  if (!short.length) return;
  const more = short.length - 3;
  fail(`Stock insuffisant : ${short.slice(0, 3).map((l) => `${l.name} (${l.cur} en stock, ${l.qty} demandée${l.qty > 1 ? 's' : ''})`).join(' ; ')}${more > 0 ? ` et ${plural(more, 'autre pièce', 'autres pièces')}` : ''}.`, 'short');
}

/**
 * Identifiant d'un nouvel objet. Avec synchronisation, `ctx.uid` est dérivé de l'identifiant de
 * l'opération : l'appareil (exécution anticipée) et le serveur (exécution qui fait foi) produisent
 * les MÊMES identifiants — une annulation saisie hors ligne retrouve donc son mouvement.
 */
export const newId = (ctx) => (typeof ctx.uid === 'function' ? ctx.uid() : uid(ctx.now.getTime()));

/** Générateur d'identifiants déterministe pour une opération (voir newId). */
export function seededIds(opId) {
  let n = 0;
  return () => `${opId}${(n++).toString(36)}`.slice(0, 40);
}

// ── Journalisation ──
const limitOf = (ctx, key) => ctx.limits?.[key] ?? LIMITS[key];

function cleanMeta(meta) {
  const out = {};
  for (const [k, v] of Object.entries(meta || {})) {
    if (typeof v === 'string') out[k] = k === 'sig' ? v : v.slice(0, 200);
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}
export function audit(db, ctx, type, action, meta = {}, depotId = ctx.depotId) {
  db.audit.unshift({ id: newId(ctx), type, action: clean(action, 200), operator: ctx.user.name, operatorId: ctx.user.id, depotId: depotId ?? '', date: ctx.now.toISOString(), meta: cleanMeta(meta) });
  if (db.audit.length > limitOf(ctx, 'audit')) db.audit.length = limitOf(ctx, 'audit');
}
export function logMove(db, ctx, entry) {
  const h = { id: newId(ctx), operator: ctx.user.name, operatorId: ctx.user.id, date: ctx.now.toISOString(), ...entry };
  db.history.unshift(h);
  if (db.history.length > limitOf(ctx, 'history')) db.history.length = limitOf(ctx, 'history');
  return h;
}
export function setStock(db, depotId, ean, qty) {
  if (qty < 0 || qty > LIMITS.maxStock) fail(`Stock hors limites (0 à ${LIMITS.maxStock.toLocaleString('fr-FR')}).`);
  (db.stocks[depotId] ??= {})[ean] = qty;
}

/** Dernier comptage d'une pièce dans un dépôt ; `null` efface. */
export function setCount(db, depotId, ean, value) {
  if (value) { (db.counts[depotId] ??= {})[ean] = value; return; }
  if (!db.counts[depotId]) return;
  delete db.counts[depotId][ean];
  if (!Object.keys(db.counts[depotId]).length) delete db.counts[depotId];
}

// ── Consommation (base des seuils intelligents) ──
// usage[dépôt][ean][semaine] = unités sorties (consommées ou expédiées). Indépendant de la durée de
// conservation de l'historique : 27 semaines glissantes, quelques octets par article.
export const USAGE_WEEKS = 27;
/** Numéro de semaine (lundi → dimanche, UTC) depuis 1970. */
export const weekOf = (date) => Math.floor((Math.floor(new Date(date).getTime() / DAY) + 3) / 7);

export function addUsage(db, ctx, depotId, ean, qty, date = ctx.now) {
  if (!qty) return;
  const w = weekOf(date);
  const nowW = weekOf(ctx.now);
  if (w <= nowW - USAGE_WEEKS || w > nowW) return; // trop ancien (déjà sorti de la fenêtre) ou futur
  const byDepot = (db.usage[depotId] ??= {});
  const weeks = (byDepot[ean] ??= {});
  const next = Math.max(0, (weeks[w] ?? 0) + qty);
  if (next) weeks[w] = next; else delete weeks[w];
  for (const k of Object.keys(weeks)) if (Number(k) <= nowW - USAGE_WEEKS) delete weeks[k];
  if (!Object.keys(weeks).length) delete byDepot[ean];
  if (!Object.keys(byDepot).length) delete db.usage[depotId];
}

// ── Annulation d'une entrée ou d'une sortie ──
/** Vérifie qu'un mouvement peut être annulé par cet utilisateur, maintenant. @returns le dépôt concerné */
export function checkUndo(db, ctx, h) {
  if (h.type !== 'in' && h.type !== 'out') fail('Seules les entrées et sorties peuvent être annulées.');
  // Une réception de commande fait partie d'un document (quantités reçues, écarts) : l'annuler ici
  // désynchroniserait la commande et le stock.
  if (h.orderId || h.transferId) fail('Ce mouvement fait partie d\'une commande ou d\'un transfert : corrigez le stock depuis la fiche de la pièce.');
  if (h.jobId && h.type === 'in') fail('Ces pièces reviennent d\'une réparation : prélevez-les de nouveau depuis le dossier.');
  if (h.undone || h.undoOf) fail('Ce mouvement est déjà annulé ou est une annulation.');
  const depot = depotFor(db, ctx, h.depotId);
  if (h.operatorId !== ctx.user.id && !can(ctx.user.role, 'stock.adjust')) fail('Vous ne pouvez annuler que vos propres mouvements.', 'forbidden');
  if (ctx.now.getTime() - new Date(h.date).getTime() > LIMITS.undoWindowMs) fail('Délai d\'annulation dépassé : utilisez une correction de stock.');
  const next = stockOf(db, depot.id, h.ean) - h.delta;
  if (next < 0) fail(`Annulation impossible : ${h.name} a déjà été consommé.`);
  if (next > LIMITS.maxStock) fail('Stock maximal dépassé.');
  return depot;
}

/** Contre-mouvement tracé (l'historique n'est jamais réécrit). Le dossier de réparation concerné rend ses pièces. */
export function reverseMove(db, ctx, depot, h, batchId = '') {
  const next = stockOf(db, depot.id, h.ean) - h.delta;
  setStock(db, depot.id, h.ean, next);
  if (h.type === 'out') addUsage(db, ctx, depot.id, h.ean, -h.qty, h.date);
  const line = h.jobId ? own(db.jobs, h.jobId)?.lines.find((l) => l.ean === h.ean) : null;
  if (line) line.used = Math.max(0, line.used - h.qty);
  h.undone = true;
  logMove(db, ctx, {
    ean: h.ean, name: h.name, type: h.type === 'in' ? 'out' : 'in', qty: h.qty, delta: -h.delta, depotId: depot.id, depotName: depot.name,
    note: 'Annulation', undoOf: h.id, ...(batchId && { batchId }), ...(h.jobId && { jobId: h.jobId }),
  });
  return next;
}

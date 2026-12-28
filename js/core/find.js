// Recherche dans la base (lecture seule) : les pièces — écran Articles, recherche, scan, panier, étiquettes — et le
// reste : emplacements, réparations, fiches de montage, commandes, fournisseurs. Moteur : search.js.
import { buildIndex, searchIndex } from './search.js';
import { natCompare as nat } from '../lib/text.js';
import { stockOf, levelOf, stockStatus, isLow, articleLocations, locCode } from './queries.js';
import { orderLabel } from './planning.js';
import { jobName } from './work.js';

// ── Pièces ──
// L'index ne contient que des textes (désignation, codes, emplacements) : il est gardé tant qu'aucun n'a changé. Une
// sortie de stock ne le refait pas ; le vérifier prend une à deux millisecondes pour 3 000 pièces.
const indexes = new WeakMap(); // db.articles → Map(dépôt → { texts, index })
const TEXTS = 7;

function pieceTexts(db, depotId) {
  const out = [];
  for (const a of Object.values(db.articles)) out.push(a.ean, a.name, a.family, a.ref, a.supplierRef, a.note, articleLocations(db, a.ean, depotId).map(locCode).join('\n'));
  return out;
}

function pieceIndex(db, depotId) {
  if (!indexes.has(db.articles)) indexes.set(db.articles, new Map());
  const byDepot = indexes.get(db.articles);
  const texts = pieceTexts(db, depotId);
  const hit = byDepot.get(depotId);
  if (hit && hit.texts.length === texts.length && hit.texts.every((t, i) => t === texts[i])) return hit.index;
  const docs = [];
  for (let i = 0; i < texts.length; i += TEXTS) {
    const [ean, name, family, ref, supplierRef, note, locs] = texts.slice(i, i + TEXTS);
    docs.push({ id: ean, title: name, fields: [[name, 1], [family, 0.5], [note, 0.3]], codes: [[ref, 1], [ean, 1], [supplierRef, 0.8], ...locs.split('\n').map((c) => [c, 0.7])] });
  }
  const index = buildIndex(docs);
  byDepot.set(depotId, { texts, index });
  return index;
}

/** Habitude du dépôt : 0 (jamais consommée) à 1 (un millier d'unités en 27 semaines). */
const habit = (usage) => {
  let units = 0;
  for (const q of Object.values(usage ?? {})) units += q;
  return Math.min(1, Math.log1p(units) / 7);
};

/** Une pièce telle qu'affichée dans une liste : stock, état, seuils et emplacements dans le dépôt. */
export function pieceRow(db, depotId, article) {
  const qty = stockOf(db, depotId, article.ean);
  const { min, max } = levelOf(db, depotId, article);
  return { article, qty, status: stockStatus(min, qty), locs: articleLocations(db, article.ean, depotId), min, max };
}

/**
 * Pièces d'un dépôt, avec stock, état et emplacements.
 * @param {{q?:string, filter?:'all'|'alert'|'zero', family?:string, sort?:''|'loc'|'name'|'qty-asc'|'qty-desc', limit?:number}} opt
 *   `sort` vide : les meilleures réponses d'abord ; sans recherche, l'ordre des emplacements
 * @returns {{article:object, qty:number, status:string, locs:object[], min:number, max:number, score:number, partial:boolean}[]}
 */
export function searchArticles(db, depotId, { q = '', filter = 'all', family = '', sort = '', limit = Infinity } = {}) {
  const usage = db.usage?.[depotId] ?? {};
  const found = q.trim() ? searchIndex(pieceIndex(db, depotId), q, { boost: (d) => habit(usage[d.id]) }).map((r) => ({ article: db.articles[r.doc.id], score: r.score, partial: r.partial }))
    : Object.values(db.articles).map((article) => ({ article, score: 0, partial: false }));
  const rows = [];
  for (const { article, score, partial } of found) {
    if (family && article.family !== family) continue;
    const row = pieceRow(db, depotId, article);
    if ((filter === 'alert' && !isLow(row.min, row.qty)) || (filter === 'zero' && row.qty !== 0)) continue;
    rows.push({ ...row, score, partial });
  }
  const order = sort || (q.trim() ? '' : 'loc');
  if (order) {
    const place = new Map(order === 'loc' ? rows.map((r) => [r, r.locs[0] ? locCode(r.locs[0]) : '￿']) : []);
    const byName = (a, b) => nat(a.article.name, b.article.name);
    rows.sort({
      loc: (a, b) => nat(place.get(a), place.get(b)) || byName(a, b),
      name: byName,
      'qty-asc': (a, b) => a.qty - b.qty || byName(a, b),
      'qty-desc': (a, b) => b.qty - a.qty || byName(a, b),
    }[order] ?? (() => 0));
  }
  return rows.length > limit ? rows.slice(0, limit) : rows;
}

// ── Le reste ──
const RECENT = 300; // commandes et réparations terminées : les plus récentes suffisent
const latest = (list, open, at) => {
  const old = list.filter((x) => !open(x)).sort((a, b) => String(b[at]).localeCompare(String(a[at])));
  return [...list.filter(open), ...old.slice(0, RECENT)];
};

/**
 * Index de tout ce qui n'est pas une pièce, vu d'un dépôt. `purchases` : achats et fournisseurs compris (selon le rôle).
 * Document : { id, kind: 'lieu'|'job'|'kit'|'order'|'supplier', title, item }
 */
export function restIndex(db, depotId, { purchases = false } = {}) {
  const docs = [];
  for (const l of Object.values(db.locations)) {
    if (l.depotId === depotId) docs.push({ id: l.id, kind: 'lieu', title: locCode(l), item: l, fields: [[l.desc, 0.6]], codes: [[locCode(l), 1]] });
  }
  for (const j of latest(Object.values(db.jobs).filter((x) => x.depotId === depotId), (x) => x.status === 'open', 'closedAt')) {
    docs.push({ id: j.id, kind: 'job', title: jobName(j), item: j, fields: [[j.title, 1], [`réparation n° ${j.no}`, 0.6], [j.note, 0.3]], codes: [[j.ref, 1]] });
  }
  for (const k of Object.values(db.kits)) docs.push({ id: k.id, kind: 'kit', title: k.name, item: k, fields: [[k.name, 1], ['fiche de montage', 0.4], [k.note, 0.3]] });
  const mine = (o) => (o.kind === 'supplier' ? purchases && o.depotId === depotId : o.depotId === depotId || o.sourceId === depotId) && o.no;
  for (const o of latest(Object.values(db.orders).filter(mine), (x) => !['received', 'cancelled', 'closed'].includes(x.status), 'createdAt')) {
    const other = o.kind === 'supplier' ? db.suppliers[o.supplierId]?.name : db.depots[o.depotId === depotId ? o.sourceId : o.depotId]?.name;
    docs.push({ id: o.id, kind: 'order', title: orderLabel(o), item: o, fields: [[orderLabel(o), 1], ['commande', 0.5], [other, 0.6], [o.note, 0.3]] });
  }
  if (purchases) for (const s of Object.values(db.suppliers)) docs.push({ id: s.id, kind: 'supplier', title: s.name, item: s, fields: [[s.name, 1], [s.note, 0.3], ['fournisseur', 0.4]], codes: [[s.phone, 0.8], [s.email, 0.6]] });
  return buildIndex(docs);
}

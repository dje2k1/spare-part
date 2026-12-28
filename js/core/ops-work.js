// Opérations de l'atelier : mouvements groupés, fiches de montage, réparations, équivalences, comptage tournant.
// Même contrat que ops.js : tout est vérifié AVANT la première écriture, et les paramètres ne sont jamais crus.
//
// Mouvement groupé   plusieurs pièces d'un seul geste : tout passe ou rien ne passe. Ses lignes d'historique partagent
//                    un `batchId`, ce qui permet d'annuler l'ensemble d'un appui.
// Fiche de montage   la liste des pièces d'un montage ou d'une réparation type, commune à tous les dépôts.
// Réparation         un dossier ouvert RÉSERVE ses pièces (prévu − déjà prélevé) sans toucher au stock ; chaque
//                    prélèvement est un mouvement groupé rattaché au dossier (`jobId`).
// Équivalence        lien réciproque entre deux pièces qui se remplacent.
// Comptage tournant  quelques pièces vérifiées chaque jour. Un responsable corrige directement ; un opérateur signale
//                    l'écart, qu'un responsable valide. L'écart est appliqué au stock du moment (et non la valeur
//                    comptée) : une sortie faite entre le comptage et la validation n'est donc pas effacée.
import { LIMITS } from './config.js';
import { can } from './auth.js';
import { stockOf, levelOf, isLow, locCode } from './queries.js';
import { intIn, plural } from '../lib/text.js';
import {
  fail, own, obj, list, need, depotFor, clean, qtyOf, qty0, eanOf, newId, audit, logMove, setStock, addUsage, setCount, checkUndo, reverseMove,
} from './ops-kit.js';

/** Pièces {ean, qty} validées : connues du catalogue, quantités d'un même code additionnées. */
function readParts(db, raw, max, { allowZero = false } = {}) {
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

// ── Mouvements groupés ──
/** Fait entrer ou sortir plusieurs pièces d'un coup. @returns {{batchId, lines, units}} */
function moveParts(db, ctx, depot, { type, parts, reason = '', jobId = '' }) {
  if (!parts.length) fail('Ajoutez au moins une pièce.');
  const short = [];
  for (const l of parts) {
    const cur = stockOf(db, depot.id, l.ean);
    if (type === 'out' && cur < l.qty) short.push(`${l.name} (${cur} en stock, ${l.qty} demandée${l.qty > 1 ? 's' : ''})`);
    if (type === 'in' && cur + l.qty > LIMITS.maxStock) fail('Stock maximal dépassé.');
  }
  if (short.length) fail(`Stock insuffisant : ${short.slice(0, 3).join(' ; ')}${short.length > 3 ? ` et ${plural(short.length - 3, 'autre pièce', 'autres pièces')}` : ''}.`, 'short');
  const batchId = newId(ctx);
  const lines = parts.map((l) => {
    const a = db.articles[l.ean];
    const next = stockOf(db, depot.id, l.ean) + (type === 'in' ? l.qty : -l.qty);
    setStock(db, depot.id, l.ean, next);
    if (type === 'out') addUsage(db, ctx, depot.id, l.ean, l.qty);
    const loc = own(db.locations, (own(a.locations, depot.id) ?? [])[0]);
    logMove(db, ctx, {
      ean: l.ean, name: a.name, type, qty: l.qty, delta: type === 'in' ? l.qty : -l.qty, depotId: depot.id, depotName: depot.name, batchId,
      ...(jobId && { jobId }), ...(loc && { loc: locCode(loc) }), ...(reason && { reason }),
    });
    return { ean: l.ean, name: a.name, qty: l.qty, stock: next, alert: isLow(levelOf(db, depot.id, a).min, next) };
  });
  return { batchId, lines, units: lines.reduce((n, l) => n + l.qty, 0) };
}

/** Entrée ou sortie de plusieurs pièces du catalogue. `{ type, lines: [{ean, qty}], reason? }` */
export function moveBatch(db, ctx, p) {
  const { type, lines, reason = '' } = obj(p);
  need(ctx, 'move');
  if (type !== 'in' && type !== 'out') fail('Type de mouvement invalide.');
  const depot = depotFor(db, ctx, ctx.depotId);
  const done = moveParts(db, ctx, depot, { type, parts: readParts(db, lines, LIMITS.batchLines), reason: clean(reason, LIMITS.short) });
  audit(db, ctx, type, `${type === 'in' ? 'Entrée' : 'Sortie'} groupée : ${plural(done.lines.length, 'référence')}, ${plural(done.units, 'pièce')}`, { batchId: done.batchId, lines: done.lines.length, qty: done.units, depotName: depot.name }, depot.id);
  return { type, ...done };
}

/** Annule un mouvement groupé en entier (ce qui a déjà été annulé ligne à ligne est ignoré). `{ batchId }` */
export function undoBatch(db, ctx, p) {
  const { batchId } = obj(p);
  need(ctx, 'move');
  const rows = typeof batchId === 'string' && batchId ? db.history.filter((h) => h.batchId === batchId && !h.undoOf) : [];
  if (!rows.length) fail('Mouvement introuvable.', 'notfound');
  const todo = rows.filter((h) => !h.undone);
  if (!todo.length) fail('Ce mouvement est déjà annulé.');
  let depot = null;
  for (const h of todo) depot = checkUndo(db, ctx, h); // toutes les lignes, avant la première écriture
  const back = newId(ctx);
  for (const h of todo) reverseMove(db, ctx, depot, h, back);
  const job = own(db.jobs, todo[0].jobId);
  if (job && job.closedBatch === batchId && job.status === 'done') open(job); // « prélever et terminer » annulé d'un seul appui
  const units = todo.reduce((n, h) => n + h.qty, 0);
  audit(db, ctx, todo[0].type === 'in' ? 'out' : 'in', `Annulation d'une ${todo[0].type === 'in' ? 'entrée' : 'sortie'} groupée : ${plural(todo.length, 'référence')}, ${plural(units, 'pièce')}`, { batchId, lines: todo.length, qty: units }, depot.id);
  return { lines: todo.length, units, jobId: job?.id ?? '' };
}

// ── Fiches de montage ──
/** `{ id?, name, note?, lines: [{ean, qty}] }` */
export function saveKit(db, ctx, p) {
  const { id, name, note = '', lines } = obj(p);
  need(ctx, 'kit.manage');
  const n = clean(name, LIMITS.name);
  if (!n) fail('Donnez un nom à la fiche.');
  const existing = id ? own(db.kits, id) : null;
  if (id && !existing) fail('Fiche introuvable.', 'notfound');
  if (Object.values(db.kits).some((k) => k.id !== id && k.name.toLowerCase() === n.toLowerCase())) fail('Une fiche porte déjà ce nom.');
  if (!existing && Object.keys(db.kits).length >= LIMITS.kits) fail(`${LIMITS.kits} fiches au maximum.`);
  const parts = readParts(db, lines, LIMITS.kitLines);
  if (!parts.length) fail('Ajoutez au moins une pièce à la fiche.');
  const kit = {
    id: existing?.id ?? newId(ctx), name: n, note: clean(note, LIMITS.note), lines: parts.map((l) => ({ ean: l.ean, qty: l.qty })),
    createdAt: existing?.createdAt ?? ctx.now.toISOString(), createdBy: existing?.createdBy ?? ctx.user.name,
  };
  db.kits[kit.id] = kit;
  audit(db, ctx, 'admin', `Fiche de montage ${existing ? 'modifiée' : 'créée'} : ${n}`, { kitId: kit.id, lines: parts.length });
  return { id: kit.id, created: !existing };
}

export function deleteKit(db, ctx, p) {
  need(ctx, 'kit.manage');
  const kit = own(db.kits, obj(p).id);
  if (!kit) fail('Fiche introuvable.', 'notfound');
  delete db.kits[kit.id];
  audit(db, ctx, 'admin', `Fiche de montage supprimée : ${kit.name}`, {});
}

// ── Réparations ──
const jobName = (j) => (j.ref ? `Réparation ${j.ref}` : `Réparation n° ${j.no}`);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Dossier accessible à l'utilisateur. `status` : état attendu. */
function jobFor(db, ctx, p, status) {
  need(ctx, 'job');
  const job = own(db.jobs, obj(p).id);
  if (!job) fail('Réparation introuvable.', 'notfound');
  const depot = depotFor(db, ctx, job.depotId);
  if (status === 'open' && job.status !== 'open') fail('Cette réparation est close : rouvrez-la pour la modifier.');
  if (status === 'closed' && job.status === 'open') fail('Cette réparation est déjà en cours.');
  return { job, depot };
}

function open(job) {
  job.status = 'open';
  delete job.closedAt; delete job.closedBy; delete job.closedBatch;
}
function close(job, ctx, status, batchId = '') {
  job.status = status;
  job.closedAt = ctx.now.toISOString();
  job.closedBy = ctx.user.name;
  if (batchId) job.closedBatch = batchId; else delete job.closedBatch;
}

/**
 * Ouvre un dossier ou le modifie. `lines` : quantités PRÉVUES, absolues (0 = plus prévue) — deux personnes qui
 * complètent le même dossier ne s'écrasent pas ; `replace` : la liste donnée remplace tout ce qui était prévu.
 * Un champ absent reste inchangé. `{ id?, ref?, title?, note?, due?: 'AAAA-MM-JJ'|'', kitId?, lines?, replace? }`
 */
export function saveJob(db, ctx, p) {
  const f = obj(p);
  need(ctx, 'job');
  const existing = f.id ? jobFor(db, ctx, f, 'open').job : null;
  const depot = depotFor(db, ctx, existing?.depotId ?? ctx.depotId);
  const text = (key, max) => (f[key] === undefined ? (existing?.[key] ?? '') : clean(f[key], max));
  const ref = text('ref', LIMITS.ref), title = text('title', LIMITS.name), note = text('note', LIMITS.note);
  if (!ref && !title) fail('Indiquez un numéro de dossier ou un objet.');
  const due = f.due === undefined ? (existing?.due ?? '') : String(f.due ?? '').trim();
  if (due && (!DAY_RE.test(due) || Number.isNaN(Date.parse(due)))) fail('Date invalide.');
  if (f.kitId && !own(db.kits, f.kitId)) fail('Fiche de montage introuvable.', 'notfound');
  const plan = new Map((existing?.lines ?? []).map((l) => [l.ean, { ean: l.ean, name: l.name, qty: f.replace === true ? 0 : l.qty, used: l.used }]));
  for (const l of f.lines === undefined ? [] : readParts(db, f.lines, LIMITS.jobLines, { allowZero: true })) {
    const cur = plan.get(l.ean);
    if (cur) cur.qty = l.qty; else plan.set(l.ean, { ean: l.ean, name: l.name, qty: l.qty, used: 0 });
  }
  const lines = [...plan.values()].filter((l) => l.qty > 0 || l.used > 0);
  if (lines.length > LIMITS.jobLines) fail(`Une réparation compte au plus ${LIMITS.jobLines} références.`);

  let job = existing;
  if (!job) {
    db.meta.jobSeq = (db.meta.jobSeq ?? 0) + 1;
    job = { id: newId(ctx), no: db.meta.jobSeq, depotId: depot.id, status: 'open', ref, title, note, lines, createdAt: ctx.now.toISOString(), createdBy: ctx.user.name };
    if (due) job.due = due;
    if (f.kitId) job.kitId = f.kitId;
    db.jobs[job.id] = job;
    audit(db, ctx, 'job', `${jobName(job)} ouverte${title ? ` : ${title}` : ''}`, { jobId: job.id, lines: lines.length }, depot.id);
    return { id: job.id, no: job.no, created: true };
  }
  Object.assign(job, { ref, title, note, lines });
  if (due) job.due = due; else delete job.due;
  if (f.kitId) job.kitId = f.kitId;
  return { id: job.id, no: job.no, created: false };
}

/**
 * Prélève des pièces pour un dossier. Une pièce non prévue est ajoutée ; `instead` : code de la pièce prévue qu'une
 * équivalente remplace (la réservation suit). `close` : termine le dossier dans la foulée.
 * `{ id, lines: [{ean, qty, instead?}], close? }`
 */
export function takeForJob(db, ctx, p) {
  need(ctx, 'move');
  const { job, depot } = jobFor(db, ctx, p, 'open');
  const parts = readParts(db, obj(p).lines, LIMITS.jobLines);
  if (new Set([...job.lines, ...parts].map((l) => l.ean)).size > LIMITS.jobLines) fail(`Une réparation compte au plus ${LIMITS.jobLines} références.`);
  const done = moveParts(db, ctx, depot, { type: 'out', parts, reason: 'Réparation', jobId: job.id });
  for (const l of parts) {
    let line = job.lines.find((x) => x.ean === l.ean);
    if (!line) { job.lines.push({ ean: l.ean, name: l.name, qty: 0, used: 0 }); line = job.lines.find((x) => x.ean === l.ean); }
    line.used += l.qty;
    const planned = l.instead && l.instead !== l.ean ? job.lines.find((x) => x.ean === l.instead) : null;
    if (planned) {
      const moved = Math.min(l.qty, Math.max(0, planned.qty - planned.used));
      planned.qty -= moved;
      line.qty += moved;
    }
  }
  job.lines = job.lines.filter((l) => l.qty > 0 || l.used > 0);
  if (obj(p).close === true) close(job, ctx, 'done', done.batchId);
  audit(db, ctx, 'job', `${jobName(job)} : ${plural(done.units, 'pièce prélevée', 'pièces prélevées')}${job.status === 'done' ? ', terminée' : ''}`, { jobId: job.id, batchId: done.batchId, qty: done.units }, depot.id);
  return { ...done, id: job.id, closed: job.status === 'done' };
}

/** Rend au stock les pièces d'un dossier : entrée tracée, consommation corrigée à la date des prélèvements. */
function giveBack(db, ctx, depot, job, parts) {
  const done = moveParts(db, ctx, depot, { type: 'in', parts, reason: 'Retour de réparation', jobId: job.id });
  const left = new Map(parts.map((l) => [l.ean, l.qty]));
  for (const h of db.history) {
    if (h.jobId !== job.id || h.type !== 'out' || h.undone || h.undoOf || !left.get(h.ean)) continue;
    const n = Math.min(left.get(h.ean), h.qty);
    addUsage(db, ctx, depot.id, h.ean, -n, h.date);
    left.set(h.ean, left.get(h.ean) - n);
  }
  for (const l of parts) job.lines.find((x) => x.ean === l.ean).used -= l.qty;
  job.lines = job.lines.filter((l) => l.qty > 0 || l.used > 0);
  return done;
}

/** Rend des pièces prélevées en trop. `{ id, lines: [{ean, qty}] }` */
export function returnFromJob(db, ctx, p) {
  need(ctx, 'move');
  const { job, depot } = jobFor(db, ctx, p, 'open');
  const parts = readParts(db, obj(p).lines, LIMITS.jobLines);
  for (const l of parts) {
    const used = job.lines.find((x) => x.ean === l.ean)?.used ?? 0;
    if (l.qty > used) fail(`${l.name} : ${used} prélevée${used > 1 ? 's' : ''} pour cette réparation, ${l.qty} à rendre.`);
  }
  const done = giveBack(db, ctx, depot, job, parts);
  audit(db, ctx, 'job', `${jobName(job)} : ${plural(done.units, 'pièce rendue', 'pièces rendues')} au stock`, { jobId: job.id, qty: done.units }, depot.id);
  return { ...done, id: job.id };
}

/** Termine un dossier : ce qui restait réservé redevient disponible. */
export function closeJob(db, ctx, p) {
  const { job, depot } = jobFor(db, ctx, p, 'open');
  close(job, ctx, 'done');
  audit(db, ctx, 'job', `${jobName(job)} terminée`, { jobId: job.id }, depot.id);
  return { id: job.id };
}

/** Annule un dossier. `restock` : les pièces déjà prélevées reviennent en stock (à préciser s'il y en a). */
export function cancelJob(db, ctx, p) {
  const { restock } = obj(p);
  const { job, depot } = jobFor(db, ctx, p, 'open');
  const used = job.lines.filter((l) => l.used > 0).map((l) => ({ ean: l.ean, name: l.name, qty: l.used }));
  if (used.length && typeof restock !== 'boolean') fail('Indiquez si les pièces prélevées reviennent en stock.');
  if (used.length && restock) {
    const gone = used.find((l) => !own(db.articles, l.ean));
    if (gone) fail(`${gone.name} n'est plus au catalogue : retour en stock impossible.`);
    giveBack(db, ctx, depot, job, used);
  }
  close(job, ctx, 'cancelled');
  audit(db, ctx, 'job', `${jobName(job)} annulée${used.length ? (restock ? ', pièces remises en stock' : ', pièces consommées') : ''}`, { jobId: job.id }, depot.id);
  return { id: job.id, restocked: used.length > 0 && restock === true };
}

export function reopenJob(db, ctx, p) {
  const { job, depot } = jobFor(db, ctx, p, 'closed');
  open(job);
  audit(db, ctx, 'job', `${jobName(job)} rouverte`, { jobId: job.id }, depot.id);
  return { id: job.id };
}

// ── Équivalences ──
function pair(db, ctx, p) {
  need(ctx, 'article.edit');
  const a = own(db.articles, eanOf(obj(p).ean)), b = own(db.articles, eanOf(obj(p).other));
  if (!a || !b) fail('Pièce introuvable.', 'notfound');
  if (a.ean === b.ean) fail('Une pièce ne peut pas être sa propre équivalente.');
  return [a, b];
}

/** Déclare que deux pièces se remplacent l'une l'autre. `{ ean, other }` */
export function linkEquivalent(db, ctx, p) {
  const [a, b] = pair(db, ctx, p);
  if (a.alts?.includes(b.ean)) fail('Ces deux pièces sont déjà équivalentes.');
  for (const x of [a, b]) if ((x.alts?.length ?? 0) >= LIMITS.alts) fail(`${x.name} a déjà ${LIMITS.alts} équivalences.`);
  a.alts = [...(a.alts ?? []), b.ean];
  b.alts = [...(b.alts ?? []), a.ean];
  audit(db, ctx, 'admin', `Équivalence : ${a.name} et ${b.name}`, { ean: a.ean });
}

export function unlinkEquivalent(db, ctx, p) {
  const [a, b] = pair(db, ctx, p);
  if (!a.alts?.includes(b.ean)) fail('Ces deux pièces ne sont pas liées.');
  for (const [x, y] of [[a, b], [b, a]]) {
    const next = (x.alts ?? []).filter((ean) => ean !== y.ean);
    if (next.length) x.alts = next; else delete x.alts;
  }
  audit(db, ctx, 'admin', `Équivalence retirée : ${a.name} et ${b.name}`, { ean: a.ean });
}

// ── Comptage tournant ──
/** Applique un écart de comptage au stock du moment. @returns {number} le nouveau stock */
function applyGap(db, ctx, depot, a, gap, note) {
  const cur = stockOf(db, depot.id, a.ean);
  const next = Math.min(LIMITS.maxStock, Math.max(0, cur + gap));
  if (next === cur) return cur;
  setStock(db, depot.id, a.ean, next);
  logMove(db, ctx, { ean: a.ean, name: a.name, type: 'inv', qty: next, delta: next - cur, depotId: depot.id, depotName: depot.name, reason: 'Comptage tournant', ...(note && { note }) });
  audit(db, ctx, 'inv', `Comptage : ${a.name} ${cur}→${next}`, { ean: a.ean, old: cur, new: next }, depot.id);
  return next;
}

/** Comptage d'une pièce. `sys` : stock affiché au moment du comptage. `{ ean, real, sys? }` */
export function countStock(db, ctx, p) {
  const { real, sys } = obj(p);
  need(ctx, 'count');
  const a = own(db.articles, eanOf(obj(p).ean));
  if (!a) fail('Pièce introuvable.', 'notfound');
  const depot = depotFor(db, ctx, ctx.depotId);
  const counted = intIn(real, 0, LIMITS.maxStock);
  const shown = sys === undefined || sys === null ? stockOf(db, depot.id, a.ean) : intIn(sys, 0, LIMITS.maxStock);
  if (Number.isNaN(counted) || Number.isNaN(shown)) fail('Quantité invalide : entier ≥ 0.');
  const gap = counted - shown;
  const seal = { at: ctx.now.toISOString(), by: ctx.user.name, ok: gap === 0 };
  if (gap === 0 || can(ctx.user.role, 'stock.adjust')) {
    const stock = gap === 0 ? stockOf(db, depot.id, a.ean) : applyGap(db, ctx, depot, a, gap, '');
    setCount(db, depot.id, a.ean, seal);
    return { ean: a.ean, stock, gap, settled: true };
  }
  const { gap: _, ...last } = own(own(db.counts, depot.id), a.ean) ?? {};
  setCount(db, depot.id, a.ean, { ...last, gap: { real: counted, sys: shown, at: seal.at, by: seal.by } });
  audit(db, ctx, 'inv', `Écart signalé : ${a.name}, ${counted} compté${counted > 1 ? 's' : ''} pour ${shown} en stock`, { ean: a.ean, old: shown, new: counted }, depot.id);
  return { ean: a.ean, stock: stockOf(db, depot.id, a.ean), gap, settled: false };
}

/** Un responsable tranche un écart signalé. `accept` : le stock est corrigé ; sinon la pièce reste à recompter. */
export function settleCount(db, ctx, p) {
  const { depotId = ctx.depotId, accept } = obj(p);
  need(ctx, 'stock.adjust');
  const depot = depotFor(db, ctx, depotId);
  const a = own(db.articles, eanOf(obj(p).ean));
  const count = a ? own(own(db.counts, depot.id), a.ean) : null;
  if (!count?.gap) fail('Aucun écart à valider pour cette pièce.', 'notfound');
  const { gap, ...last } = count;
  if (accept === true) {
    const stock = applyGap(db, ctx, depot, a, gap.real - gap.sys, `Compté par ${gap.by}`);
    setCount(db, depot.id, a.ean, { at: gap.at, by: gap.by, ok: false });
    return { ean: a.ean, stock };
  }
  setCount(db, depot.id, a.ean, last.at ? last : null);
  audit(db, ctx, 'inv', `Écart écarté : ${a.name}, à recompter`, { ean: a.ean }, depot.id);
  return { ean: a.ean, stock: stockOf(db, depot.id, a.ean) };
}

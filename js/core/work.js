// Requêtes de l'atelier (lecture seule) : réparations, fiches de montage, équivalences, comptage tournant,
// classes ABC, stock dormant, journal par jour. Fonctions pures : (db, paramètres, now) → données.
import { stockOf, levelOf, isLow, locCode, articleLocations, reservedIndex, reorderList } from './queries.js';
import { localDay, natCompare as nat } from '../lib/text.js';

const DAY = 86_400_000;
const LAST = '\uffff'; // sans emplacement : en fin de tournée

/** Les `n` premiers dans l'ordre de `compare` : le même résultat que trier puis couper, sans classer tout le catalogue. */
export function firstOf(list, n, compare) {
  const top = [];
  if (n < 1) return top;
  for (const x of list) {
    if (top.length >= n && compare(x, top.at(-1)) >= 0) continue;
    let lo = 0, hi = top.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (compare(x, top[mid]) < 0) hi = mid; else lo = mid + 1; }
    top.splice(lo, 0, x);
    if (top.length > n) top.pop();
  }
  return top;
}

// ── Équivalences ──
/** Pièces qui peuvent remplacer `ean`, la mieux fournie d'abord. `free` : stock non promis à une réparation. */
export function alternatives(db, depotId, ean, held = reservedIndex(db, depotId)) {
  return (db.articles[ean]?.alts ?? []).flatMap((other) => {
    const article = Object.hasOwn(db.articles, other) ? db.articles[other] : null;
    if (!article) return [];
    const qty = stockOf(db, depotId, other);
    return [{ article, qty, free: Math.max(0, qty - (held.get(other) ?? 0)) }];
  }).sort((a, b) => b.free - a.free || nat(a.article.name, b.article.name));
}

// ── Réparations ──
export const jobName = (j) => j.ref || `n° ${j.no}`;
const NO_DATE = '9999';
const byUrgency = (a, b) => (a.due ?? NO_DATE).localeCompare(b.due ?? NO_DATE) || a.createdAt.localeCompare(b.createdAt) || a.no - b.no;

/** Une ligne de dossier : `left` reste à prélever, `got` ce que le stock couvre, `extra` prélevé au-delà du prévu. */
const lineOf = (l, got) => { const left = Math.max(0, l.qty - l.used); return { ...l, left, got, missing: left - got, extra: Math.max(0, l.used - l.qty) }; };
const total = (lines, key) => lines.reduce((n, l) => n + l[key], 0);

function jobView(job, lines, today) {
  const left = total(lines, 'left'), missing = total(lines, 'missing'), used = total(lines, 'used');
  return {
    job, lines, left, missing, used, planned: left + used,
    // empty : rien de prévu · taken : tout est prélevé · ready : le stock couvre le reste · waiting : il manque des pièces
    state: job.status !== 'open' ? job.status : !lines.length ? 'empty' : !left ? 'taken' : missing ? 'waiting' : 'ready',
    late: job.status === 'open' && Boolean(job.due) && job.due < today, today: job.status === 'open' && job.due === today,
  };
}

/**
 * Réparations en cours d'un dépôt, la plus urgente d'abord. Le stock est attribué dans cet ordre : une pièce promise
 * au premier dossier n'est pas comptée une deuxième fois pour le suivant.
 */
export function openJobs(db, depotId, now = new Date()) {
  const free = new Map();
  const today = localDay(now);
  return Object.values(db.jobs).filter((j) => j.depotId === depotId && j.status === 'open').sort(byUrgency).map((job) => jobView(job, job.lines.map((l) => {
    const stock = free.get(l.ean) ?? stockOf(db, depotId, l.ean);
    const got = Math.min(stock, Math.max(0, l.qty - l.used));
    free.set(l.ean, stock - got);
    return lineOf(l, got);
  }), today));
}

/** Un dossier et ses lignes prêtes à afficher : fiche, stock, emplacement, équivalentes en stock pour ce qui manque. */
export function jobDetail(db, jobId, now = new Date()) {
  const job = Object.hasOwn(db.jobs, jobId) ? db.jobs[jobId] : null;
  if (!job) return null;
  const view = job.status === 'open' ? openJobs(db, job.depotId, now).find((v) => v.job.id === jobId) : jobView(job, job.lines.map((l) => lineOf(l, 0)), localDay(now));
  const held = reservedIndex(db, job.depotId);
  const lines = view.lines.map((l) => ({
    ...l, article: db.articles[l.ean] ?? null, stock: stockOf(db, job.depotId, l.ean), loc: articleLocations(db, l.ean, job.depotId)[0] ?? null,
    alts: l.missing ? alternatives(db, job.depotId, l.ean, held).filter((x) => x.free > 0) : [],
  }));
  return { ...view, lines };
}

/** Réparations closes, la plus récente d'abord. */
export const pastJobs = (db, depotId) => Object.values(db.jobs).filter((j) => j.depotId === depotId && j.status !== 'open').sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt)));

/** Réparations en cours qui attendent une pièce donnée : [{ job, left }]. */
export const jobsWaitingFor = (db, depotId, ean) => Object.values(db.jobs).filter((j) => j.depotId === depotId && j.status === 'open').sort(byUrgency)
  .map((job) => ({ job, left: job.lines.reduce((n, l) => n + (l.ean === ean ? Math.max(0, l.qty - l.used) : 0), 0) })).filter((x) => x.left > 0);

// ── Fiches de montage ──
/** État d'une fiche dans un dépôt : combien de montages le stock libre permet, et ce qui bloque. */
export function kitState(db, depotId, kit, held = reservedIndex(db, depotId)) {
  const lines = kit.lines.map((l) => {
    const article = db.articles[l.ean] ?? null;
    const stock = stockOf(db, depotId, l.ean);
    const free = Math.max(0, stock - (held.get(l.ean) ?? 0));
    return { ...l, article, name: article?.name ?? l.ean, stock, free, builds: Math.floor(free / l.qty), loc: articleLocations(db, l.ean, depotId)[0] ?? null };
  });
  const builds = lines.length ? Math.min(...lines.map((l) => l.builds)) : 0;
  return { kit, lines, builds, limiting: lines.filter((l) => l.builds === builds), cost: lines.reduce((s, l) => s + l.qty * (l.article?.price || 0), 0) };
}

/** Ce qui manque pour `units` montages. */
export const kitMissing = (state, units) => state.lines.map((l) => ({ ean: l.ean, name: l.name, qty: l.qty * units - l.free })).filter((l) => l.qty > 0);

export function kitList(db, depotId) {
  const held = reservedIndex(db, depotId);
  return Object.values(db.kits).map((k) => kitState(db, depotId, k, held)).sort((a, b) => nat(a.kit.name, b.kit.name));
}
export const kitsWith = (db, ean) => Object.values(db.kits).filter((k) => k.lines.some((l) => l.ean === ean)).sort((a, b) => nat(a.name, b.name));

// ── Classes ABC et stock dormant ──
/**
 * Classe de chaque pièce selon la valeur consommée dans le dépôt (27 semaines) : A = 80 % de la valeur, B = 15 %
 * suivants, C = le reste, D = aucune consommation. Sans prix au catalogue, les quantités servent de mesure.
 */
export function abcClasses(db, depotId) {
  const usage = db.usage[depotId] ?? {};
  const rows = [], idle = []; // jamais sorties d'ici : classe D, à la suite, sans les trier
  for (const article of Object.values(db.articles)) {
    let units = 0;
    for (const q of Object.values(usage[article.ean] ?? {})) units += q;
    (units > 0 ? rows : idle).push({ article, units, value: units * (article.price || 0), qty: stockOf(db, depotId, article.ean), class: 'D', share: 0 });
  }
  const by = rows.some((r) => r.value > 0) ? 'value' : 'units';
  rows.sort((a, b) => b[by] - a[by] || b.units - a.units || nat(a.article.name, b.article.name));
  const all = rows.reduce((s, r) => s + r[by], 0);
  let before = 0;
  for (const r of rows) {
    r.class = before < 0.8 * all ? 'A' : before < 0.95 * all ? 'B' : 'C';
    r.share = r[by] / all;
    before += r[by];
  }
  return rows.concat(idle);
}

/** Pièces en stock que le dépôt n'a ni consommées ni reçues depuis six mois, la plus coûteuse d'abord. */
export function dormantStock(db, depotId, now = new Date()) {
  const usage = db.usage[depotId] ?? {};
  const since = new Date(now).getTime() - 182 * DAY;
  const received = new Set();
  for (const h of db.history) {
    if (h.depotId === depotId && (h.type === 'in' || h.type === 'transfer_in') && Date.parse(h.date) >= since) received.add(h.ean);
  }
  return Object.values(db.articles).flatMap((article) => {
    const qty = stockOf(db, depotId, article.ean);
    if (!qty || usage[article.ean] || received.has(article.ean)) return [];
    return [{ article, qty, value: qty * (article.price || 0) }];
  }).sort((a, b) => b.value - a.value || b.qty - a.qty || nat(a.article.name, b.article.name));
}

/**
 * Pièces en trop ici et qui manquent ailleurs : [{ article, qty, spare, depot, need }]. « En trop » : au-delà du maximum
 * du dépôt, réservations déduites. Un autre dépôt n'est servi qu'une fois par pièce (le plus démuni).
 */
export function usefulElsewhere(db, depotId) {
  const held = reservedIndex(db, depotId);
  const best = new Map();
  for (const depot of Object.values(db.depots)) {
    if (depot.id === depotId || depot.kind === 'central') continue;
    for (const r of reorderList(db, depot.id, { withDraft: true })) {
      const qty = stockOf(db, depotId, r.article.ean);
      const spare = qty - (held.get(r.article.ean) ?? 0) - levelOf(db, depotId, r.article).max;
      if (spare <= 0) continue;
      const cur = best.get(r.article.ean);
      const need = Math.max(1, r.max - r.qty - r.incoming + r.reserved);
      if (!cur || need > cur.need) best.set(r.article.ean, { article: r.article, qty, spare, depot, need, send: Math.min(spare, need) });
    }
  }
  return [...best.values()].sort((a, b) => b.send * (b.article.price || 0) - a.send * (a.article.price || 0) || nat(a.article.name, b.article.name));
}

// ── Comptage tournant ──
/** Jours entre deux vérifications d'une pièce, selon sa classe. */
export const COUNT_DAYS = { A: 30, B: 60, C: 120, D: 240 };
const FIRST = { A: 3, B: 2.5, C: 2, D: 1.5 }; // jamais comptée : d'autant plus pressé qu'elle compte

/**
 * Pièces à vérifier aujourd'hui : les plus en retard d'abord, présentées dans l'ordre des emplacements. Une pièce sous
 * son seuil passe devant (on vérifie avant de commander). `more` : au-delà du nombre prévu pour la journée.
 */
export function countPlan(db, depotId, now = new Date(), { more = 0 } = {}) {
  const perDay = db.meta.settings.countPerDay ?? 0;
  const counts = db.counts[depotId] ?? {};
  const time = new Date(now).getTime(), from = new Date(now).setHours(0, 0, 0, 0), to = new Date(now).setHours(24, 0, 0, 0);
  const done = Object.values(counts).filter((c) => { const t = Date.parse(c.gap?.at ?? c.at); return t >= from && t < to; }).length;
  const due = [];
  for (const { article, class: cls, units, qty } of abcClasses(db, depotId)) {
    const c = Object.hasOwn(counts, article.ean) ? counts[article.ean] : null;
    if (c?.gap || (!c && !qty && !units)) continue; // déjà signalée, ou jamais passée par ce dépôt
    const score = c?.at ? (time - Date.parse(c.at)) / DAY / COUNT_DAYS[cls] : FIRST[cls];
    if (score < 1) continue;
    const low = isLow(levelOf(db, depotId, article).min, qty);
    due.push({ article, qty, class: cls, last: c?.at ?? null, by: c?.by ?? '', score: Math.round(score * 4) / 4 + (low ? 0.25 : 0), loc: articleLocations(db, article.ean, depotId)[0] ?? null });
  }
  const place = (r) => (r.loc ? locCode(r.loc) : LAST);
  const walk = (a, b) => nat(place(a), place(b)) || nat(a.article.name, b.article.name);
  const target = perDay ? perDay + more : more;
  return { rows: firstOf(due, target - done, (a, b) => b.score - a.score || walk(a, b)).sort(walk), due: due.length, done, target, perDay };
}

// ── Inventaire guidé ──
/** Une pièce comptée il y a plus longtemps est « pas vérifiée récemment ». */
export const STALE_DAYS = 90;

/**
 * Pièces d'un dépôt à compter lors d'un inventaire : [{ ean, name, qty, locs, low, old }]. Une pièce qui n'a jamais concerné
 * ce dépôt (ni stock, ni emplacement, ni seuil, ni comptage) n'en fait pas partie.
 */
export function inventoryRows(db, depotId, now = new Date()) {
  const counts = db.counts[depotId] ?? {}, since = new Date(now).getTime() - STALE_DAYS * DAY;
  const rows = [];
  for (const a of Object.values(db.articles)) {
    const qty = stockOf(db, depotId, a.ean), locs = articleLocations(db, a.ean, depotId), { min } = levelOf(db, depotId, a);
    const seen = Object.hasOwn(counts, a.ean) ? counts[a.ean] : null;
    if (!qty && !locs.length && !min && !seen) continue;
    rows.push({ ean: a.ean, name: a.name, qty, locs, low: qty === 0 || isLow(min, qty), old: !seen?.at || Date.parse(seen.at) < since });
  }
  return rows;
}

/**
 * Pièces d'un périmètre, dans l'ordre où l'on passe devant : 'all', 'low' (sous le seuil), 'old' (pas vérifiées récemment) ou
 * 'rack' (`racks`). `loc` : là où la compter — dans le rack choisi si la pièce en a plusieurs.
 */
export function inventoryScope(rows, scope, racks = []) {
  const zone = new Set(racks);
  const at = (r) => (scope === 'rack' ? r.locs.find((l) => zone.has(l.rack)) : r.locs[0]) ?? null;
  const code = (r) => (r.loc ? locCode(r.loc) : LAST);
  return rows.filter((r) => (scope === 'all' ? true : scope === 'rack' ? at(r) : r[scope]))
    .map((r) => ({ ...r, loc: at(r) })).sort((a, b) => nat(code(a), code(b)) || nat(a.name, b.name));
}

/** Écarts signalés, en attente d'un responsable : le plus ancien d'abord. */
export function gapsToSettle(db, depotId) {
  return Object.entries(db.counts[depotId] ?? {}).flatMap(([ean, c]) => (c.gap && db.articles[ean]
    ? [{ article: db.articles[ean], ...c.gap, diff: c.gap.real - c.gap.sys, stock: stockOf(db, depotId, ean), loc: articleLocations(db, ean, depotId)[0] ?? null }] : []))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** Part des pièces dont le dernier comptage (90 jours) confirmait le stock. `rate` null : rien n'a été compté. */
export function stockReliability(db, depotId, now = new Date(), { days = 90 } = {}) {
  const since = new Date(now).getTime() - days * DAY;
  const recent = Object.values(db.counts[depotId] ?? {}).filter((c) => c.at && Date.parse(c.at) >= since);
  const right = recent.filter((c) => c.ok).length;
  return { counted: recent.length, right, rate: recent.length ? Math.round((right / recent.length) * 100) : null };
}

// ── Journal par jour ──
/**
 * Mouvements (du plus récent au plus ancien) regroupés par jour ; un mouvement groupé forme une seule entrée.
 * → [{ day: 'AAAA-MM-JJ', ins, outs, entries: [{ id, rows, batchId, jobId }] }]
 */
export function journalDays(db, rows, flowOf) {
  const days = [];
  for (const h of rows) {
    const day = localDay(h.date);
    let d = days.at(-1);
    if (d?.day !== day) days.push(d = { day, ins: 0, outs: 0, entries: [] });
    const dir = flowOf(db, h);
    if (dir === 'in') d.ins += h.qty; else if (dir === 'out') d.outs += h.qty;
    const last = d.entries.at(-1);
    if (h.batchId && last?.batchId === h.batchId) last.rows.push(h);
    else d.entries.push({ id: h.id, rows: [h], batchId: h.batchId ?? '', jobId: h.jobId ?? '' });
  }
  return days;
}

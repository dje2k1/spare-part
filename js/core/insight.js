// Tableau de bord (lecture seule) : période comparée à la précédente, réparations, classes de consommation, heures
// d'activité. Fonctions pures : (db, dépôt, { days, now }) → données.
import { flowOf, heatmap } from './queries.js';
import { abcClasses, openJobs } from './work.js';
import { localDay } from '../lib/text.js';

const DAY = 86_400_000;

/**
 * Entrées, sorties et mouvements d'une période, et les mêmes chiffres sur la période juste avant. `before` vaut null quand
 * l'historique conservé ne la couvre pas en entier : ne rien comparer vaut mieux que comparer à une période tronquée.
 */
export function periodFlow(db, depotId, { days = 30, now = new Date() } = {}) {
  const middle = now.getTime() - days * DAY, start = middle - days * DAY;
  const cur = { ins: 0, outs: 0, moves: 0 }, before = { ins: 0, outs: 0, moves: 0 };
  for (const h of db.history) {
    if (h.depotId !== depotId) continue;
    const t = Date.parse(h.date);
    if (t < start) continue;
    const side = t >= middle ? cur : before;
    side.moves++;
    const dir = flowOf(db, h);
    if (dir === 'in') side.ins += h.qty; else if (dir === 'out') side.outs += h.qty;
  }
  const oldest = db.history.length ? Date.parse(db.history.at(-1).date) : Infinity;
  return { ...cur, before: oldest <= start ? before : null };
}

/**
 * Réparations : terminées sur la période (durée moyenne en jours, part terminée à la date promise), et situation du moment.
 * `leadDays` et `onTime` valent null quand rien ne permet de les mesurer.
 */
export function jobStats(db, depotId, { days = 30, now = new Date() } = {}) {
  const since = now.getTime() - days * DAY;
  const done = Object.values(db.jobs).filter((j) => j.depotId === depotId && j.status === 'done' && Date.parse(j.closedAt) >= since);
  const dated = done.filter((j) => j.due);
  const spent = done.reduce((n, j) => n + Math.max(0, Date.parse(j.closedAt) - Date.parse(j.createdAt)), 0) / DAY;
  const open = openJobs(db, depotId, now);
  return {
    done: done.length,
    leadDays: done.length ? Math.round((spent / done.length) * 10) / 10 : null,
    onTime: dated.length ? Math.round((dated.filter((j) => localDay(j.closedAt) <= j.due).length / dated.length) * 100) : null,
    open: open.length, late: open.filter((v) => v.late).length, waiting: open.filter((v) => v.state === 'waiting').length,
  };
}

/** Les quatre classes de consommation : pièces, part de la consommation (0 à 1), valeur du stock. */
export function abcSummary(db, depotId) {
  const rows = abcClasses(db, depotId);
  return ['A', 'B', 'C', 'D'].map((name) => {
    const list = rows.filter((r) => r.class === name);
    return { name, rows: list, refs: list.length, share: list.reduce((n, r) => n + r.share, 0), stock: list.reduce((n, r) => n + r.qty * (r.article.price || 0), 0) };
  });
}

/**
 * Activité par jour de la semaine et par heure, réduite aux heures où il se passe quelque chose (8 colonnes au moins).
 * `days[0]` : lundi. null sans aucun mouvement.
 */
export function busyHours(db, depotId, { days = 30, now = new Date() } = {}) {
  const { grid, max } = heatmap(db, depotId, { days, now });
  if (!max) return null;
  let from = 23, to = 0, peak = null;
  grid.forEach((row, day) => row.forEach((value, hour) => {
    if (!value) return;
    from = Math.min(from, hour); to = Math.max(to, hour);
    if (!peak || value > peak.value) peak = { day, hour, value };
  }));
  while (to - from < 7) { if (from > 0) from--; if (to < 23 && to - from < 7) to++; }
  return { from, to, max, peak, days: grid.map((row) => row.slice(from, to + 1)) };
}

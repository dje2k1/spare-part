// Tableau de bord : période comparée, réparations, classes de consommation, heures d'activité.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { periodFlow, jobStats, abcSummary, busyHours } from '../../js/core/insight.js';
import { topArticles, kpis } from '../../js/core/queries.js';
import { localDay } from '../../js/lib/text.js';
import { NOW, IDS, EAN, smallDb } from './helpers.js';

const DAY = 86_400_000;
const { zip, button, clasp } = EAN;
const ago = (days, hours = 0) => new Date(NOW.getTime() - days * DAY - hours * 3_600_000).toISOString();
let seq = 0;
const move = (type, ean, qty, date, more = {}) => ({ id: `h${++seq}`, type, ean, name: ean, qty, delta: type === 'out' ? -qty : qty, date, depotId: IDS.paris, operator: 'X', operatorId: IDS.admin, ...more });
const withHistory = (rows) => { const db = smallDb(); db.history = rows.sort((a, b) => b.date.localeCompare(a.date)); return db; };

test('période comparée à la précédente, seulement si l\'historique la couvre', () => {
  const rows = [move('out', zip, 4, ago(1)), move('in', zip, 10, ago(3)), move('out', zip, 2, ago(8)), move('out', button, 3, ago(12)), move('out', zip, 50, ago(1), { undone: true }), move('out', zip, 7, ago(2), { depotId: IDS.lyon })];
  const db = withHistory([...rows, move('in', zip, 1, ago(20))]);
  assert.deepEqual(periodFlow(db, IDS.paris, { days: 7, now: NOW }), { ins: 10, outs: 4, moves: 3, before: { ins: 0, outs: 5, moves: 2 } });
  assert.equal(periodFlow(withHistory(rows), IDS.paris, { days: 7, now: NOW }).before, null, 'historique trop court : rien à comparer');
  assert.equal(periodFlow(withHistory([]), IDS.paris, { days: 7, now: NOW }).before, null);
});

test('pièces les plus sorties : les entrées ne comptent pas', () => {
  const db = withHistory([move('in', zip, 100, ago(1)), move('out', zip, 2, ago(1)), move('out', button, 5, ago(2))]);
  assert.deepEqual(topArticles(db, IDS.paris, { days: 7, now: NOW, dir: 'out' }).map((t) => [t.ean, t.units]), [[button, 5], [zip, 2]]);
  assert.equal(topArticles(db, IDS.paris, { days: 7, now: NOW })[0].ean, zip);
});

test('réparations : durée moyenne, part à la date promise, situation du moment', () => {
  const db = smallDb();
  const job = (id, f) => { db.jobs[id] = { id, no: 1, depotId: IDS.paris, ref: id, title: '', note: '', lines: [], createdBy: 'X', createdAt: ago(10), status: 'open', ...f }; };
  const closed = (id, from, to, due) => job(id, { status: 'done', createdAt: ago(from), closedAt: ago(to), ...(due === undefined ? {} : { due: localDay(ago(due)) }) });
  closed('a', 10, 8, 8); closed('b', 10, 5, 7); closed('c', 6, 5);
  closed('vieux', 60, 50, 50);
  job('annule', { status: 'cancelled', closedAt: ago(1) });
  job('retard', { due: localDay(ago(2)) });
  job('attend', { lines: [{ ean: clasp, name: 'x', qty: 9999, used: 0 }] });
  assert.deepEqual(jobStats(db, IDS.paris, { days: 30, now: NOW }), { done: 3, leadDays: 2.7, onTime: 50, open: 2, late: 1, waiting: 1 });
  assert.deepEqual(jobStats(smallDb(), IDS.paris, { now: NOW }), { done: 0, leadDays: null, onTime: null, open: 0, late: 0, waiting: 0 });
});

test('classes : quatre groupes, parts dont la somme fait 1, toutes les pièces classées', () => {
  const db = smallDb();
  db.usage[IDS.paris] = { [zip]: { 1: 80 }, [button]: { 1: 1 } };
  const s = abcSummary(db, IDS.paris);
  assert.deepEqual(s.map((c) => c.name), ['A', 'B', 'C', 'D']);
  assert.equal(s.reduce((n, c) => n + c.refs, 0), Object.keys(db.articles).length);
  assert.ok(Math.abs(s.reduce((n, c) => n + c.share, 0) - 1) < 1e-9);
  assert.equal(s[0].rows[0].article.ean, zip);
  assert.equal(abcSummary({ ...db, usage: {} }, IDS.paris)[3].refs, Object.keys(db.articles).length, 'sans consommation : tout en D');
});

test('heures d\'activité : réduites aux heures utiles, huit colonnes au moins', () => {
  assert.equal(busyHours(withHistory([]), IDS.paris, { now: NOW }), null);
  const at = (h) => { const d = new Date(NOW.getTime() - 2 * DAY); d.setHours(h, 10, 0, 0); return d.toISOString(); };
  const one = busyHours(withHistory([move('out', zip, 1, at(9))]), IDS.paris, { now: NOW });
  assert.equal(one.to - one.from, 7);
  assert.ok(one.from <= 9 && one.to >= 9);
  assert.deepEqual([one.peak.hour, one.peak.value, one.days.length, one.days[0].length], [9, 1, 7, 8]);
  const edges = busyHours(withHistory([move('out', zip, 1, at(0)), move('out', zip, 1, at(23)), move('in', zip, 1, at(23))]), IDS.paris, { now: NOW });
  assert.deepEqual([edges.from, edges.to, edges.peak.hour, edges.peak.value], [0, 23, 23, 2]);
  assert.equal(busyHours(withHistory([move('out', zip, 1, at(23))]), IDS.paris, { now: NOW }).to, 23);
});

test('indicateurs : pièces suivies et au-dessus du seuil', () => {
  const k = kpis(smallDb(), IDS.paris, { now: NOW });
  assert.ok(k.healthy <= k.tracked && k.tracked <= k.refs);
  assert.equal(k.serviceRate, k.tracked ? Math.round((100 * k.healthy) / k.tracked) : 100);
});

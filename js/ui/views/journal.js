// Journal : mouvements de stock et (responsables) journal d'audit, jour par jour. Une sortie de six pièces validée d'un
// geste est une seule ligne, qui se déplie ; une erreur récente s'annule ici, sans chercher l'écran où elle a été faite.
import { html, fmtInt, fmtTime, fmtDay, localDay, plural } from '../../lib/text.js';
import { stringify } from '../../lib/csv.js';
import { isImageDataUrl } from '../../lib/image.js';
import { icon, actions, download } from '../dom.js';
import { db, depot, can, run, state, cached } from '../state.js';
import { movements, auditEntries, flowOf } from '../../core/queries.js';
import { journalDays, jobName } from '../../core/work.js';
import { checkUndo } from '../../core/ops-kit.js';
import { undoMovement } from '../../core/ops.js';
import { undoBatch } from '../../core/ops-work.js';
import { MOVES, AUDIT_TYPES, LIMITS } from '../../core/config.js';
import { pageHead, segmented, chips, movementRow, moveOf, emptyState } from '../components.js';
import { moreButton } from '../more.js';
import { feedback } from '../feedback.js';
import { refresh } from '../router.js';
import { toast } from '../toast.js';

const DAY = 86_400_000;
const STEP = 80;
const J = { tab: 'moves', q: '', type: 'all', days: 30, all: false, aType: 'all', limit: STEP };
let timer = null;

const TYPES = { all: ['Tout'], in: ['Entrées', ['in']], out: ['Sorties', ['out']], job: ['Réparations'], transfer: ['Transferts', ['transfer', 'transfer_in', 'transfer_cancel']], inv: ['Inventaires', ['inv']] };
const PERIODS = [[7, '7 jours'], [30, '30 jours'], [90, '90 jours'], [0, 'Tout']];
const AUDIT_ICON = { in: 'in', out: 'out', inv: 'clipboard', transfer: 'swap', order: 'truck', job: 'wrench', login: 'lock', admin: 'settings' };

const everywhere = () => J.all && can('depot.any');
const moves = (limit) => movements(db(), {
  depotId: everywhere() ? null : depot().id, types: TYPES[J.type][1] ?? null, jobs: J.type === 'job', q: J.q, since: J.days ? Date.now() - J.days * DAY : 0, limit,
});
const audits = (limit) => auditEntries(db(), { depotId: everywhere() ? null : depot().id, type: J.aType, q: J.q, limit });

/** Annulable par la personne connectée : récent, à elle (ou responsable), et le stock le permet encore. */
function undoable(rows) {
  const now = new Date();
  if (now - new Date(rows[0].date) > LIMITS.undoWindowMs) return false;
  try { for (const h of rows) checkUndo(db(), { user: state.session.user, depotId: depot().id, now }, h); return true; } catch { return false; }
}

const jobOf = (h) => (h.jobId && db().jobs[h.jobId] ? jobName(db().jobs[h.jobId]) : '');
const undoButton = (e) => (undoable(e.rows) ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="journal.undo" data-id="${e.id}">Annuler</button>` : '');

/** Mouvement groupé : une ligne, qui se déplie sur ses pièces. */
function groupRow(e, many) {
  const [h] = e.rows;
  const m = moveOf(h.type);
  const bits = [fmtTime(h.date), h.operator, many ? h.depotName : '', jobOf(h) || h.reason].filter(Boolean);
  const gone = e.rows.every((x) => x.undone);
  return html`<details class="fold fold--line" data-key="${e.id}"><summary class="row ${gone ? 'is-undone' : ''}">
      <span class="row__bar row__bar--${m.tone}" aria-hidden="true"></span>
      <span class="row__body"><span class="row__title">${plural(e.rows.length, 'référence')}</span><span class="row__meta">${bits.join(' · ')}</span></span>
      <span class="row__trail"><span class="row__qty row__qty--${m.tone}">${m.sign}${fmtInt(e.rows.reduce((n, x) => n + x.qty, 0))}</span><span class="row__sub">${m.label}${gone ? ' · annulé' : ''}</span></span></summary>
    <div class="fold__body"><ul class="sublines">${e.rows.map((x) => html`<li data-key="${x.id}"><span class="sublines__qty num">${fmtInt(x.qty)}</span><button type="button" class="grow sublines__open" data-action="article.open" data-ean="${x.ean}"><span class="sublines__name">${x.name}</span>${x.loc ? html`<span class="row__sub num">${x.loc}</span>` : ''}</button></li>`)}</ul>${undoButton(e)}</div></details>`;
}
const moveEntry = (e, many) => (e.rows.length > 1 ? groupRow(e, many) : movementRow(e.rows[0], { depot: many, when: fmtTime(e.rows[0].date), open: Boolean(db().articles[e.rows[0].ean]), job: jobOf(e.rows[0]), extra: undoButton(e) }));

const auditEntry = (e) => html`<div class="row" data-key="${e.id}"><span class="row__lead audit-ico audit-ico--${e.type}">${icon(AUDIT_ICON[e.type] ?? 'info')}</span>
  <span class="row__body"><span class="row__title">${e.action}</span><span class="row__meta">${[fmtTime(e.date), e.operator, e.meta?.depotName].filter(Boolean).join(' · ')}</span></span>
  ${isImageDataUrl(e.meta?.sig) ? html`<span class="row__trail"><img class="sig-thumb" src="${e.meta.sig}" alt="Signature du responsable"></span>` : ''}</div>`;

/** Entrées réunies par jour, jusqu'à la limite affichée ; les totaux d'un jour portent toujours sur la journée entière. */
function byDay(days, draw) {
  const out = [];
  let left = J.limit;
  for (const d of days) {
    if (left <= 0) break;
    out.push(html`<section class="day" data-key="${d.day}">
      <h3 class="day__head"><span class="day__name">${fmtDay(d.day)}</span>${d.ins ? html`<span class="num text-green"><span class="sr-only">entrées </span>+${fmtInt(d.ins)}</span>` : ''}${d.outs ? html`<span class="num text-red"><span class="sr-only">sorties </span>−${fmtInt(d.outs)}</span>` : ''}</h3>
      <div class="list list--long">${d.entries.slice(0, left).map(draw)}</div></section>`);
    left -= d.entries.length;
  }
  const total = days.reduce((n, d) => n + d.entries.length, 0);
  return html`${out}${moreButton('journal.more', Math.min(total, J.limit), total)}`;
}

function list() {
  const key = `${everywhere()}|${J.q}`;
  if (J.tab === 'moves') {
    const days = cached(`journal:${J.type}:${J.days}:${key}`, () => journalDays(db(), moves(Infinity), flowOf));
    return days.length ? byDay(days, (e) => moveEntry(e, everywhere())) : emptyState({ icon: 'clock', title: 'Aucun mouvement', text: J.q || J.type !== 'all' ? 'Aucun résultat pour ces filtres.' : 'Les opérations apparaîtront ici.' });
  }
  const days = cached(`audit:${J.aType}:${key}`, () => {
    const by = [];
    for (const e of audits(Infinity)) { const day = localDay(e.date); if (by.at(-1)?.day !== day) by.push({ day, entries: [] }); by.at(-1).entries.push(e); }
    return by;
  });
  return days.length ? byDay(days, auditEntry) : emptyState({ icon: 'shield', title: 'Aucune entrée' });
}

function render(r) {
  if (r.via === 'new') J.limit = STEP;
  if (!can('audit.view')) J.tab = 'moves';
  const isMoves = J.tab === 'moves';
  return html`<section>
    ${pageHead({ title: 'Journal', sub: everywhere() ? 'Tous les dépôts' : depot().name,
      actions: can('export') ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="journal.csv">${icon('download', 'i--sm')}CSV</button>` : '' })}
    ${can('audit.view') ? html`<div class="pad pad--tight">${segmented({ action: 'journal.tab', value: J.tab, items: [{ value: 'moves', label: 'Mouvements' }, { value: 'audit', label: 'Audit' }], label: 'Journal' })}</div>` : ''}
    <div class="searchbar">${icon('search')}<input class="input" type="search" placeholder="${isMoves ? 'Pièce, personne, réparation, motif' : 'Action, personne, code'}" value="${J.q}" autocomplete="off" aria-label="Rechercher dans le journal" data-input="journal.search">
      ${isMoves ? html`<select class="select" data-change="journal.days" aria-label="Période">${PERIODS.map(([v, l]) => html`<option value="${v}" ${v === J.days ? 'selected' : ''}>${l}</option>`)}</select>` : ''}</div>
    ${isMoves
      ? chips({ action: 'journal.type', value: J.type, label: 'Type', items: Object.entries(TYPES).map(([value, [label]]) => ({ value, label })) })
      : chips({ action: 'journal.atype', value: J.aType, label: 'Type', items: [{ value: 'all', label: 'Tout' }, ...Object.entries(AUDIT_TYPES).map(([value, label]) => ({ value, label }))] })}
    ${can('depot.any') && Object.keys(db().depots).length > 1 ? html`<div class="toolbar"><label class="check check--inline"><input type="checkbox" data-change="journal.all" ${J.all ? 'checked' : ''}><span>Tous les dépôts</span></label></div>` : ''}
    <div id="journal-list">${list()}</div>
  </section>`;
}

export const journalRoute = { title: 'Journal', back: true, render };

/** Change un filtre : la liste repart du début. */
const set = (patch) => { Object.assign(J, patch, { limit: STEP }); refresh(); };

export function initJournal() {
  actions({
    'journal.tab': (el) => set({ tab: el.dataset.value, q: '' }),
    'journal.search': (el) => { clearTimeout(timer); timer = setTimeout(() => set({ q: el.value }), 120); },
    'journal.type': (el) => set({ type: el.dataset.value }),
    'journal.atype': (el) => set({ aType: el.dataset.value }),
    'journal.days': (el) => set({ days: Number(el.value) }),
    'journal.all': (el) => set({ all: el.checked }),
    'journal.more': () => { J.limit += STEP; refresh(); },
    'journal.undo'(el) {
      const h = db().history.find((x) => x.id === el.dataset.id);
      if (h.batchId) run(undoBatch, { batchId: h.batchId }); else run(undoMovement, { historyId: h.id });
      feedback('ok');
      toast('Opération annulée : le stock est rétabli.', { tone: 'ok' });
    },
    'journal.csv'() {
      const stamp = localDay();
      if (J.tab === 'moves') {
        download(`mouvements-${stamp}.csv`, stringify(moves(5000), [
          { label: 'Date', get: (h) => h.date }, { label: 'Dépôt', get: (h) => h.depotName }, { label: 'Type', get: (h) => MOVES[h.type]?.label ?? h.type },
          { label: 'EAN', get: (h) => h.ean }, { label: 'Désignation', get: (h) => h.name }, { label: 'Quantité', get: (h) => h.qty }, { label: 'Variation', get: (h) => h.delta },
          { label: 'Opérateur', get: (h) => h.operator }, { label: 'Emplacement', get: (h) => h.loc }, { label: 'Motif', get: (h) => h.reason }, { label: 'Réparation', get: jobOf }, { label: 'Note', get: (h) => h.note },
        ]), 'text/csv');
      } else {
        download(`audit-${stamp}.csv`, stringify(audits(5000), [
          { label: 'Date', get: (e) => e.date }, { label: 'Type', get: (e) => AUDIT_TYPES[e.type] ?? e.type }, { label: 'Action', get: (e) => e.action }, { label: 'Opérateur', get: (e) => e.operator },
        ]), 'text/csv');
      }
    },
  });
}

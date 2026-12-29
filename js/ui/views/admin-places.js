// Administration → Emplacements : la liste du dépôt rack par rack, la création d'une série entière d'un coup (un rack de
// 4 allées et 5 étagères se décrit en une fois), les étiquettes à coller.
import { html, fmtInt, fold, plural, clamp } from '../../lib/text.js';
import { series, countFrom } from '../../lib/series.js';
import { icon, actions, val } from '../dom.js';
import { db, depot, can, run, cached, screenState } from '../state.js';
import { saveLocation, saveLocations, dropLocations, deleteLocation } from '../../core/ops.js';
import { placeStats, locCode } from '../../core/queries.js';
import { LIMITS } from '../../core/config.js';
import { chips, emptyState } from '../components.js';
import { PAGE, moreButton } from '../more.js';
import { asksSite, siteSelect } from '../site.js';
import { openSheet, closeSheet, refreshSheet, confirmDialog } from '../dialogs.js';
import { printLabels } from '../print.js';
import { doneWithUndo } from '../quick.js';
import { refresh } from '../router.js';
import { toast } from '../toast.js';
import { openPlace } from './plan.js';

/** Niveaux d'un emplacement : [clé, libellé, exemple]. */
const LEVELS = [['rack', 'Rack', 'R1'], ['allee', 'Allée', 'A1'], ['etagere', 'Étagère', 'E1'], ['case', 'Case', 'C1']];
const P = screenState(() => ({ q: '', filter: 'all', limit: PAGE, depotId: null }));
let S = null; // série en préparation : [{ first, count }] par niveau

const places = () => cached('places', () => placeStats(db(), depot().id));
const bare = (s) => fold(s).replace(/[^a-z0-9]/g, '');
function shown() {
  const q = bare(P.q);
  return places().filter((p) => (P.filter !== 'empty' || !p.refs) && (!q || bare(p.code).includes(q) || bare(p.loc.desc).includes(q)));
}

const row = ({ loc, code, refs }) => html`<li data-key="${loc.id}"><button type="button" class="row row--compact" data-action="adm.loc" data-id="${loc.id}">
  <span class="pick-loc num">${code}</span><span class="row__body"><span class="row__title">${loc.desc}</span></span>
  <span class="row__trail"><span class="row__sub">${refs ? plural(refs, 'pièce') : 'Vide'}</span></span></button></li>`;

/** Bouton d'en-tête : les étiquettes de ce qui est affiché. */
export const placesActions = () => (can('labels') && shown().length ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="adm.loc.labels">${icon('printer', 'i--sm')}${shown().length > 1 ? `Imprimer ${plural(shown().length, 'étiquette')}` : 'Imprimer l\'étiquette'}</button>` : '');

export function placesSection() {
  const d = depot();
  if (P.depotId !== d.id) Object.assign(P, { depotId: d.id, q: '', filter: 'all', limit: PAGE });
  const all = places(), rows = shown(), empty = all.filter((p) => !p.refs).length;
  const racks = new Map();
  for (const p of rows.slice(0, P.limit)) racks.set(p.loc.rack, [...(racks.get(p.loc.rack) ?? []), p]);
  return html`
    <div class="pad stack stack--sm">${asksSite() ? siteSelect() : ''}
      <div class="flex tools"><button type="button" class="btn btn--primary btn--sm" data-action="adm.loc.series">${icon('layers', 'i--sm')}Créer une série</button>
        <button type="button" class="btn btn--secondary btn--sm" data-action="adm.loc" data-id="">${icon('plus', 'i--sm')}Un emplacement</button></div></div>
    ${all.length > 8 ? html`<div class="searchbar">${icon('search')}<input class="input" type="search" placeholder="Code ou description" aria-label="Rechercher un emplacement" value="${P.q}" data-input="adm.loc.search"></div>` : ''}
    ${empty && empty < all.length ? chips({ action: 'adm.loc.filter', value: P.filter, label: 'Filtre', items: [{ value: 'all', label: 'Tous', count: all.length }, { value: 'empty', label: 'Vides', count: empty }] }) : ''}
    ${rows.length ? html`${[...racks].map(([rack, list]) => html`<section data-key="rack-${rack}"><header class="section-head"><h3 class="eyebrow">${rack ? `Rack ${rack}` : 'Sans rack'}</h3></header><ul class="list">${list.map(row)}</ul></section>`)}${moreButton('adm.loc.more', P.limit, rows.length)}`
      : all.length ? emptyState({ icon: 'search', title: 'Aucun emplacement trouvé', text: 'Essayez un autre code.' })
        : emptyState({ icon: 'pin', title: 'Aucun emplacement', text: 'Décrivez votre premier rack : ses allées et ses étagères sont créées en une fois.' })}`;
}

// ── Un emplacement ──
function placeSheet(id) {
  const l = id ? db().locations[id] : null;
  const refs = l ? places().find((p) => p.loc.id === id)?.refs ?? 0 : 0;
  openSheet({
    title: l ? locCode(l) : 'Nouvel emplacement',
    body: html`<form class="stack" data-submit="adm.loc.save" data-id="${id ?? ''}" novalidate>
      <div class="grid2">${LEVELS.map(([k, label, ph]) => html`<label class="field"><span class="field__label">${label}</span><input class="input input--mono" name="${k}" maxlength="8" value="${l?.[k] ?? ''}" placeholder="${ph}" autocapitalize="characters" autocomplete="off"></label>`)}</div>
      <label class="field"><span class="field__label">Description (facultatif)</span><input class="input" name="desc" maxlength="60" value="${l?.desc ?? ''}" placeholder="Zone bandoulières"></label>
      <p class="field__error" data-err role="alert"></p>
      <button type="submit" class="btn btn--primary btn--block">Enregistrer</button>
      ${refs ? html`<button type="button" class="btn btn--secondary btn--block" data-action="adm.loc.open" data-id="${id}">${icon('box')}Voir ${refs > 1 ? `les ${fmtInt(refs)} pièces rangées ici` : 'la pièce rangée ici'}</button>` : ''}
      ${l && can('labels') ? html`<button type="button" class="btn btn--secondary btn--block" data-action="plan.label" data-id="${id}">${icon('qr')}Imprimer l'étiquette QR</button>` : ''}
      ${l ? html`<button type="button" class="btn btn--danger btn--block" data-action="adm.loc.delete" data-id="${id}">${icon('trash')}Supprimer</button>` : ''}</form>`,
  });
}

// ── Une série ──
/** Série proposée : le rack qui suit le dernier, sur le même modèle ; à défaut un rack type. */
function nextSeries() {
  const last = places().at(-1)?.loc;
  if (!last) return [{ first: 'R1', count: 1 }, { first: 'A1', count: 4 }, { first: 'E1', count: 5 }, { first: '', count: 1 }];
  const same = places().map((p) => p.loc).filter((l) => l.rack === last.rack);
  return LEVELS.map(([k]) => (k === 'rack' ? { first: countFrom(last.rack, 2)?.[1] ?? '', count: 1 }
    : { first: same[0][k], count: Math.min(100, new Set(same.map((l) => l[k])).size) }));
}
/** Ce que la série va créer : { codes, known } ou { error }. */
function plannedSeries() {
  const total = S.reduce((n, l) => n * (l.first.trim() ? l.count : 1), 1);
  if (!S.some((l) => l.first.trim())) return { error: 'Indiquez au moins le premier rack.' };
  if (total > LIMITS.places) return { error: `${fmtInt(total)} emplacements : ${fmtInt(LIMITS.places)} au plus en une fois.` };
  const codes = series(S);
  if (!codes) return { error: 'Cette suite ne peut pas continuer : terminez la première valeur par un nombre (A1) ou une lettre (B).' };
  const have = new Set(places().map((p) => p.code));
  const fresh = codes.filter((c) => !have.has(c));
  return fresh.length ? { codes: fresh, known: codes.length - fresh.length } : { error: 'Tous ces emplacements existent déjà.' };
}
function seriesView() {
  const plan = plannedSeries();
  const n = plan.codes?.length ?? 0;
  return {
    title: 'Créer une série',
    body: html`<p class="muted">Le premier de chaque niveau, puis combien il y en a. Un niveau laissé vide n'est pas utilisé.</p>
      <div class="series">${LEVELS.map(([k, label, ph], i) => html`<div class="series__level" data-key="${k}">
        <label class="field"><span class="field__label">${label}</span><input class="input input--mono" id="serie-${k}" data-id="${k}" data-level="${i}" data-input="adm.serie.first" maxlength="8" value="${S[i].first}" placeholder="${ph}" autocapitalize="characters" autocomplete="off"></label>
        <span class="mini-qty"><button type="button" class="mini-qty__btn" data-action="adm.serie.step" data-level="${i}" data-delta="-1" aria-label="${label} : un de moins">${icon('minus', 'i--sm')}</button>
          <input class="mini-qty__input num" type="number" inputmode="numeric" min="1" max="100" value="${S[i].count}" data-id="${k}-n" data-level="${i}" data-change="adm.serie.count" aria-label="Nombre (${label})">
          <button type="button" class="mini-qty__btn" data-action="adm.serie.step" data-level="${i}" data-delta="1" aria-label="${label} : un de plus">${icon('plus', 'i--sm')}</button></span></div>`)}</div>
      <div class="series__plan" role="status" data-testid="serie-plan">${plan.error ? html`<p class="field__error">${plan.error}</p>`
        : html`<p class="series__codes">${plan.codes.slice(0, n > 4 ? 3 : 4).map((c) => html`<span class="pick-loc num" data-key="${c}">${c}</span>`)}${n > 4 ? html`<span class="muted">jusqu'à</span><span class="pick-loc num" data-key="last">${plan.codes.at(-1)}</span>` : ''}</p>
          ${plan.known ? html`<p class="muted">${plan.known > 1 ? `${fmtInt(plan.known)} existent déjà et restent tels quels.` : 'Un emplacement existe déjà et reste tel quel.'}</p>` : ''}`}</div>`,
    foot: html`<button type="button" class="btn btn--primary btn--block" data-action="adm.serie.create" ${n ? '' : 'disabled'}>${n ? `Créer ${plural(n, 'emplacement')}` : 'Créer'}</button>`,
  };
}
const setLevel = (el, change) => { S = S.map((l, i) => (i === Number(el.dataset.level) ? { ...l, ...change(l) } : l)); refreshSheet(); };

export function initPlaces() {
  actions({
    'adm.loc.search': (el) => { P.q = el.value; P.limit = PAGE; refresh(); },
    'adm.loc.filter': (el) => { P.filter = el.dataset.value; P.limit = PAGE; refresh(); },
    'adm.loc.more': () => { P.limit += PAGE; refresh(); },
    'adm.loc': (el) => placeSheet(el.dataset.id || null),
    async 'adm.loc.save'(form) {
      try {
        run(saveLocation, { id: form.dataset.id || undefined, depotId: depot().id, ...Object.fromEntries(LEVELS.map(([k]) => [k, val(form, k)])), desc: val(form, 'desc') });
        await closeSheet();
        toast('Emplacement enregistré.', { tone: 'ok' });
      } catch (e) { if (!e.isOpError) throw e; form.querySelector('[data-err]').textContent = e.message; }
    },
    async 'adm.loc.open'(el) { await closeSheet(); openPlace(el.dataset.id); },
    /** Vide : supprimé tout de suite, « Annuler » le recrée. Occupé : ses pièces perdraient leur rangement, on demande. */
    async 'adm.loc.delete'(el) {
      const { loc, refs } = places().find((p) => p.loc.id === el.dataset.id);
      if (refs && !(await confirmDialog({ title: `Supprimer ${locCode(loc)} ?`, message: `${plural(refs, 'pièce rangée ici perd', 'pièces rangées ici perdent')} cet emplacement.`, confirmLabel: 'Supprimer', danger: true }))) return;
      run(deleteLocation, { id: loc.id });
      await closeSheet({ drop: true });
      if (refs) toast('Emplacement supprimé.');
      else doneWithUndo(`Emplacement ${locCode(loc)} supprimé.`, () => run(saveLocation, { ...loc, id: undefined }), { after: 'Emplacement rétabli.' });
    },
    'adm.loc.labels': () => { const d = depot(); printLabels(shown().map(({ loc }) => ({ kind: 'location', loc, depot: d }))); },
    // Série
    'adm.loc.series': () => openSheet({ view: seriesView, enter: () => { S = nextSeries(); }, onClose: () => { S = null; } }),
    'adm.serie.first': (el) => setLevel(el, () => ({ first: el.value.toUpperCase() })),
    'adm.serie.count': (el) => setLevel(el, () => ({ count: clamp(Math.floor(Number(el.value)) || 1, 1, 100) })),
    'adm.serie.step': (el) => setLevel(el, (l) => ({ count: clamp(l.count + Number(el.dataset.delta), 1, 100) })),
    async 'adm.serie.create'() {
      const { codes } = plannedSeries();
      await closeSheet();
      const { ids } = run(saveLocations, { depotId: depot().id, codes });
      doneWithUndo(`${plural(ids.length, 'emplacement créé', 'emplacements créés')}.`, () => run(dropLocations, { ids }), { after: 'Série retirée.' });
    },
  });
}

// Fiche d'une pièce : stock du moment et gestes en tête, puis Stock · Fiche · Rangement · Historique. S'ouvre depuis tous
// les écrans, par-dessus celui où l'on est, et suit les données pendant qu'elle est ouverte.
import { html, fmtInt, fmtEur, fmtDate, plural } from '../../lib/text.js';
import { columnChart } from '../../lib/charts.js';
import { nextInternalEan } from '../../lib/ean.js';
import { shrink, isImageDataUrl } from '../../lib/image.js';
import { icon, actions, val, unsent } from '../dom.js';
import { state, db, depot, can, run, cached } from '../state.js';
import { setLevels } from '../../core/ops-orders.js';
import { linkEquivalent, unlinkEquivalent } from '../../core/ops-work.js';
import { alternatives, jobsWaitingFor, jobName, kitsWith } from '../../core/work.js';
import { LIMITS } from '../../core/config.js';
import { proposeLevel, daysLeft, usageStats } from '../../core/planning.js';
import { upsertArticle, deleteArticle, adjustStock, setArticleLocation, removeArticleLocation } from '../../core/ops.js';
import { stockOf, articleLocations, locCode, families, depotLocationCodes, statusIn, levelOf, incomingQty, movements } from '../../core/queries.js';
import { thumb, statusPill, movementRow, locBadge, segmented, emptyState, filePick } from '../components.js';
import { openSheet, closeSheet, refreshSheet, isBeside, confirmDialog } from '../dialogs.js';
import { navigate, refresh } from '../router.js';
import { hasRoom } from '../wide.js';
import { typing } from '../keys.js';
import { printLabels } from '../print.js';
import { toast } from '../toast.js';
import { feedback } from '../feedback.js';
import { remember, isFavorite, toggleFavorite } from '../habits.js';
import { askCount, doneWithUndo } from '../quick.js';
import { addToCart, canOrder } from '../buying.js';
import { picker, resetPicker } from '../picker.js';
import { readouts } from '../readout.js';

const SH = { ean: null, tab: 'stock', photo: undefined, isNew: false, draft: {}, linking: false, typing: false }; // `draft` : valeurs proposées pour une nouvelle pièce ; `typing` : fiche modifiée, quittée pour un autre onglet

const TABS = [{ value: 'stock', label: 'Stock' }, { value: 'form', label: 'Fiche' }, { value: 'locs', label: 'Rangement' }, { value: 'history', label: 'Historique' }];

/** Réparations en cours qui attendent cette pièce. */
const promised = (a) => cached(`promised:${a.ean}`, () => jobsWaitingFor(db(), depot().id, a.ean));

function header(a) {
  const q = stockOf(db(), depot().id, a.ean);
  const held = promised(a).reduce((n, x) => n + x.left, 0);
  const coming = incomingQty(db(), depot().id, a.ean);
  const fav = isFavorite(a.ean);
  return html`
    <div class="sheet-art">
      ${thumb(a, 'thumb--lg')}
      <div class="grow">
        <p class="sheet-art__qty"><strong class="num" data-flap>${fmtInt(q)}</strong> <span class="muted">en stock</span> ${statusPill(statusIn(db(), depot().id, a))}</p>
        ${held || coming ? html`<p class="sheet-art__more">${held ? html`<span>${icon('wrench', 'i--sm')} ${plural(held, 'réservée')}</span>` : ''}${coming ? html`<span>${icon('truck', 'i--sm')} ${fmtInt(coming)} en route</span>` : ''}</p>` : ''}
        <p class="muted num">${a.ean}${a.ref ? ` · ${a.ref}` : ''}</p></div>
      <button type="button" class="icon-btn star" data-action="art.fav" aria-pressed="${String(fav)}" aria-label="${fav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">${icon('star')}</button>
    </div>
    ${a.note ? html`<p class="card card--gold consigne">${icon('info', 'i--sm')}<span><strong>Consigne :</strong> ${a.note}</span></p>` : ''}
    <div class="tool-row">
      <button type="button" class="btn btn--out btn--sm" data-action="art.scan" data-mode="out">${icon('out', 'i--sm')}Sortie</button>
      <button type="button" class="btn btn--in btn--sm" data-action="art.scan" data-mode="in">${icon('in', 'i--sm')}Entrée</button>
      ${canOrder() ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="art.cart">${icon('cart', 'i--sm')}Commander</button>`
        : Object.keys(db().depots).length > 1 ? html`<button type="button" class="btn btn--transfer btn--sm" data-action="art.scan" data-mode="transfer">${icon('swap', 'i--sm')}Transfert</button>` : ''}
      ${can('count') ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="art.count">${icon('eye', 'i--sm')}Compter</button>` : ''}
    </div>`;
}

/** Ce qui touche cette pièce ailleurs : réparations qui l'attendent, équivalentes, fiches de montage. */
function linksBlock(a) {
  const jobs = promised(a), alts = alternatives(db(), depot().id, a.ean), kits = kitsWith(db(), a.ean);
  const edit = can('article.edit') && (a.alts?.length ?? 0) < LIMITS.alts;
  return html`
    ${jobs.length ? html`<section data-key="jobs"><h3 class="eyebrow sheet-sec">Réservée pour</h3><ul class="plain-list">${jobs.map(({ job, left }) => html`<li data-key="${job.id}"><a class="linklike" href="#/job/${job.id}">${jobName(job)}${job.title ? html` <span class="muted">${job.title}</span>` : ''}</a><strong class="num">${fmtInt(left)}</strong></li>`)}</ul></section>` : ''}
    ${alts.length || edit ? html`<section data-key="alts"><h3 class="eyebrow sheet-sec">Peut être remplacée par</h3>
      ${alts.length ? html`<ul class="plain-list">${alts.map(({ article: x, free }) => html`<li data-key="${x.ean}"><button type="button" class="linklike" data-action="article.open" data-ean="${x.ean}">${x.name}</button><span class="flex nowrap"><span class="${free ? '' : 'text-red'}">${free ? `${fmtInt(free)} libre${free > 1 ? 's' : ''}` : 'Épuisée'}</span>
        ${can('article.edit') ? html`<button type="button" class="icon-btn" data-action="art.alt.remove" data-ean="${x.ean}" aria-label="Retirer l'équivalence avec ${x.name}">${icon('x', 'i--sm')}</button>` : ''}</span></li>`)}</ul>` : ''}
      ${!edit ? '' : SH.linking ? picker('alt', { placeholder: 'Pièce équivalente', camera: false, limit: 4, skip: [a.ean, ...(a.alts ?? [])], onPick: linkAlt })
        : html`<button type="button" class="btn btn--text" data-action="art.alt.add">${icon('plus', 'i--sm')}Ajouter une pièce équivalente</button>`}</section>` : ''}
    ${kits.length ? html`<section data-key="kits"><h3 class="eyebrow sheet-sec">Utilisée dans</h3><ul class="plain-list">${kits.map((k) => html`<li data-key="${k.id}"><a class="linklike" href="#/kit/${k.id}">${k.name}</a><strong class="num">× ${fmtInt(k.lines.find((l) => l.ean === a.ean).qty)}</strong></li>`)}</ul></section>` : ''}`;
}

function linkAlt(ean) {
  const { ean: from } = SH;
  SH.linking = false;
  run(linkEquivalent, { ean: from, other: ean });
  doneWithUndo(`${db().articles[ean].name} peut la remplacer.`, () => run(unlinkEquivalent, { ean: from, other: ean }));
}

/** Sorties semaine par semaine ; le repère est la moyenne. */
function usageChart(a, st) {
  const mean = st.avgDaily * 7;
  return html`<div class="usage" data-key="usage-${a.ean}"><p class="usage__head"><strong>Sorties par semaine</strong>${mean >= 1 ? html`<span><i class="legend__mean"></i>moyenne ${fmtInt(Math.round(mean))}</span>` : ''}</p>${columnChart(st.series.map((up, i) => ({ label: weekLabel(i, st.series.length), up })), {
    title: 'Sorties par semaine', summary: `environ ${fmtInt(Math.round(mean))} par semaine sur ${st.series.length} semaines`, name: 'art.usage', mean: mean >= 1 ? mean : null })}</div>`;
}
/** Lundi d'une semaine de la série (la dernière est la semaine passée). */
const monday = (i, n, now = new Date()) => new Date(now.getTime() - (((now.getUTCDay() + 6) % 7) + 7 * (n - i)) * 86_400_000);
const weekLabel = (i, n) => { const d = monday(i, n); return `${d.getDate()}/${d.getMonth() + 1}`; };

function levelsBlock(a) {
  const d = depot();
  const lv = levelOf(db(), d.id, a);
  const pr = proposeLevel(db(), d, a, new Date());
  const q = stockOf(db(), d.id, a.ean);
  const left = pr ? daysLeft(q, pr.avgDaily) : Infinity;
  if (!pr && !can('levels.manage')) return '';
  return html`<div class="card card--soft level-card">
    ${pr ? html`${usageChart(a, pr.stats)}<p>${icon('chart', 'i--sm')} Consommation ≈ <span class="nowrap"><strong class="num">${pr.avgDaily.toLocaleString('fr-FR', { maximumFractionDigits: 1 })}</strong>/jour</span>${Number.isFinite(left) ? html` · rupture estimée <span class="nowrap">vers le <strong>${fmtDate(new Date(Date.now() + left * 86_400_000))}</strong></span>` : ''}</p>` : html`<p class="muted">Pas encore de consommation observée dans ce dépôt.</p>`}
    ${pr && can('levels.manage') && (pr.min !== lv.min || pr.max !== lv.max) ? html`<div class="level-card__prop"><p>Seuils conseillés <strong class="num nowrap">${fmtInt(pr.min)} – ${fmtInt(pr.max)}</strong> <span class="muted nowrap">au lieu de ${fmtInt(lv.min)} – ${fmtInt(lv.max)}</span></p>
      <button type="button" class="btn btn--text" data-action="art.level.apply" data-min="${pr.min}" data-max="${pr.max}">Appliquer</button></div>` : ''}
    ${can('levels.manage') ? html`<form class="level-form" data-submit="art.level" novalidate>
      <label class="field"><span class="field__label">Seuil (${d.code || d.name})</span><input class="input input--mono" name="min" type="number" inputmode="numeric" min="0" value="${lv.min}"></label>
      <label class="field"><span class="field__label">Maximum</span><input class="input input--mono" name="max" type="number" inputmode="numeric" min="0" value="${lv.max}"></label>
      <button type="submit" class="btn btn--secondary">OK</button></form>
      ${lv.source === 'depot' ? html`<button type="button" class="btn btn--text" data-action="art.level.reset">Revenir au seuil de la fiche (${fmtInt(a.threshold)})</button>` : ''}` : ''}
  </div>`;
}

function stockTab(a) {
  const d = depot();
  const q = stockOf(db(), d.id, a.ean);
  const lv = levelOf(db(), d.id, a);
  const others = Object.values(db().depots).filter((x) => x.id !== d.id).map((x) => ({ x, qty: stockOf(db(), x.id, a.ean) }));
  return html`
    <div class="kpis kpis--inline">
      <div class="kpi"><span class="kpi__value num">${fmtInt(q)}</span><span class="kpi__label">${d.code || d.name}</span></div>
      <div class="kpi"><span class="kpi__value num">${lv.min ? `${fmtInt(lv.min)}–${fmtInt(lv.max)}` : '—'}</span><span class="kpi__label">Seuil – max</span></div>
      <div class="kpi"><span class="kpi__value num">${a.price ? fmtEur(q * a.price) : '—'}</span><span class="kpi__label">Valeur</span></div>
    </div>
    ${levelsBlock(a)}
    ${linksBlock(a)}
    ${others.length ? html`<h3 class="eyebrow sheet-sec">Autres dépôts</h3><ul class="plain-list">${others.map(({ x, qty }) => html`<li><span>${x.name}</span><strong class="num">${fmtInt(qty)}</strong></li>`)}</ul>` : ''}
    ${can('stock.adjust') ? html`
      <h3 class="eyebrow sheet-sec">Corriger le stock constaté</h3>
      <form class="adjust" data-submit="art.adjust" novalidate>
        <label class="field"><span class="field__label">Quantité réelle</span><input class="input input--mono" name="qty" type="number" inputmode="numeric" min="0" step="1" value="${q}" required></label>
        <label class="field"><span class="field__label">Motif</span><select class="select" name="reason"><option value="">—</option><option>Inventaire</option><option>Casse / rebut</option><option>Erreur de saisie</option><option>Perte</option><option>Autre</option></select></label>
        <button type="submit" class="btn btn--secondary">Appliquer</button>
      </form>` : ''}`;
}

function formTab(a) {
  const editable = a ? can('article.edit') : can('article.create');
  const photo = SH.photo !== undefined ? SH.photo : a?.photo;
  const ro = editable ? '' : 'readonly';
  return html`
    <form class="stack" data-submit="art.save" novalidate>
      <label class="field"><span class="field__label">Code (EAN / interne)</span>
        <span class="input-group"><input class="input input--mono" name="ean" inputmode="numeric" maxlength="14" value="${a ? a.ean : SH.draft.ean ?? ''}" ${a ? 'readonly' : ''} required placeholder="3700089690011">
        ${!a && editable ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="art.gencode">Code interne</button>` : ''}</span></label>
      <label class="field"><span class="field__label">Désignation</span><input class="input" name="name" maxlength="120" value="${a?.name ?? SH.draft.name ?? ''}" ${ro} required></label>
      ${editable || a?.note ? html`<label class="field"><span class="field__label">Consigne, rappelée au moment de sortir la pièce</span><input class="input" name="note" maxlength="${LIMITS.note}" value="${a?.note ?? ''}" ${ro} placeholder="Coller à froid, 24 h de séchage"></label>` : ''}
      <div class="grid2">
        <label class="field"><span class="field__label">Famille</span><input class="input" name="family" list="art-fams" maxlength="60" value="${a?.family ?? SH.draft.family ?? ''}" ${ro}><datalist id="art-fams">${families(db()).map((f) => html`<option value="${f}"></option>`)}</datalist></label>
        <label class="field"><span class="field__label">Référence</span><input class="input" name="ref" maxlength="40" value="${a?.ref ?? ''}" ${ro}></label>
        <label class="field"><span class="field__label">Prix unitaire (€)</span><input class="input input--mono" name="price" inputmode="decimal" value="${a?.price ? String(a.price).replace('.', ',') : ''}" ${ro} placeholder="0,00"></label>
        <label class="field"><span class="field__label">Seuil par défaut</span><input class="input input--mono" name="threshold" type="number" inputmode="numeric" min="0" step="1" value="${a?.threshold ?? ''}" ${ro} placeholder="0"></label>
        <label class="field"><span class="field__label">Conditionnement</span><input class="input input--mono" name="pack" type="number" inputmode="numeric" min="1" step="1" value="${a?.pack ?? 1}" ${ro}></label>
        <label class="field"><span class="field__label">Réf. fournisseur</span><input class="input" name="supplierRef" maxlength="40" value="${a?.supplierRef ?? ''}" ${ro}></label>
      </div>
      ${Object.keys(db().suppliers).length ? html`<label class="field"><span class="field__label">Fournisseur</span><select class="select" name="supplierId" ${editable ? '' : 'disabled'}><option value="">—</option>${Object.values(db().suppliers).sort((x, y) => x.name.localeCompare(y.name, 'fr')).map((sp) => html`<option value="${sp.id}" ${a?.supplierId === sp.id ? 'selected' : ''}>${sp.name}</option>`)}</select></label>` : ''}
      <div class="field"><span class="field__label">Photo</span>
        <div class="photo-pick">${isImageDataUrl(photo) ? html`<img class="photo-pick__img" src="${photo}" alt="Photo de la pièce">` : html`<span class="thumb thumb--lg">${icon('image')}</span>`}
          ${editable ? html`<div class="photo-pick__btns">${filePick({ id: 'art-photo', change: 'art.photo', accept: 'image/*', cls: 'btn btn--secondary btn--sm', label: html`${icon('camera', 'i--sm')}${isImageDataUrl(photo) ? 'Remplacer' : 'Ajouter'}` })}
            ${isImageDataUrl(photo) ? html`<button type="button" class="btn btn--ghost btn--sm" data-action="art.photo.remove">Retirer</button>` : ''}</div>` : ''}</div></div>
      <p class="field__error" data-err role="alert"></p>
      ${editable ? html`<button type="submit" class="btn btn--primary btn--block">${a ? 'Enregistrer' : 'Créer la pièce'}</button>` : html`<p class="muted">Lecture seule pour votre rôle.</p>`}
      ${a && can('labels') ? html`<button type="button" class="btn btn--secondary btn--block" data-action="art.label">${icon('printer')}Imprimer l'étiquette</button>` : ''}
      ${a && can('article.edit') ? html`<button type="button" class="btn btn--danger btn--block" data-action="art.delete">${icon('trash')}Supprimer la pièce</button>` : ''}
    </form>`;
}

function locsTab(a) {
  const d = depot();
  const locs = articleLocations(db(), a.ean, d.id);
  const edit = can('location.edit');
  return html`
    ${locs.length ? html`<ul class="list">${locs.map((l, i) => html`<li class="row"><span class="row__body"><span class="row__title">${locBadge(locCode(l))}</span><span class="row__meta">${i === 0 ? 'Par défaut · ' : ''}${l.desc || 'Sans description'}</span></span>
      ${edit ? html`<span class="row__trail flex">${i > 0 ? html`<button type="button" class="btn btn--text" data-action="art.loc.default" data-code="${locCode(l)}">Défaut</button>` : ''}<button type="button" class="icon-btn" data-action="art.loc.remove" data-id="${l.id}" aria-label="Retirer l'emplacement ${locCode(l)}">${icon('trash')}</button></span>` : ''}</li>`)}</ul>`
      : emptyState({ icon: 'pin', title: 'Aucun emplacement', text: `Cette pièce n'est pas encore rangée dans ${d.name}.` })}
    ${edit ? html`<form class="input-group sheet-sec" data-submit="art.loc.add" novalidate>
      <input class="input input--mono" name="code" list="art-locs" autocomplete="off" autocapitalize="characters" placeholder="R1-A2-E1-C1" aria-label="Nouvel emplacement">
      <datalist id="art-locs">${depotLocationCodes(db(), d.id).map((c) => html`<option value="${c}"></option>`)}</datalist>
      <button type="submit" class="btn btn--primary btn--sm">Ajouter</button></form><p class="field__error" data-err role="alert"></p>` : ''}`;
}

function historyTab(a) {
  const rows = movements(db(), { ean: a.ean, limit: 40 });
  return rows.length ? html`<div class="list">${rows.map((h) => movementRow(h, { depot: Object.keys(db().depots).length > 1 }))}</div>`
    : emptyState({ icon: 'clock', title: 'Aucun mouvement', text: 'Les entrées, sorties et transferts de cette pièce apparaîtront ici.' });
}

function body() {
  if (SH.isNew) return html`${formTab(null)}`;
  const a = db().articles[SH.ean];
  if (!a) return emptyState({ icon: 'box', title: 'Pièce introuvable' });
  const panel = { stock: stockTab, form: formTab, locs: locsTab, history: historyTab }, tabs = SH.typing && SH.tab !== 'form' ? [SH.tab, 'form'] : [SH.tab];
  return html`${header(a)}<div class="tabs">${segmented({ action: 'art.tab', value: SH.tab, items: TABS, label: 'Sections de la fiche' })}</div>
    ${tabs.map((t) => html`<div class="sheet-panel" data-key="${t}" ${t === SH.tab ? '' : 'hidden'}>${panel[t](a)}</div>`)}`;
}

/** Hors des champs : la photo choisie, le code d'une nouvelle pièce, l'onglet. Une pièce supprimée ne se reprend pas. */
function keep() {
  const was = { ...SH }, a = db().articles[was.ean];
  if (!was.isNew && !a) return null;
  const changed = was.photo !== undefined && was.photo !== (was.isNew ? was.draft.photo : a.photo ?? '');
  return { changed, back: () => Object.assign(SH, was, { tab: changed || was.typing ? 'form' : was.tab, typing: false }) };
}

const view = () => ({ title: SH.isNew ? 'Nouvelle pièce' : db().articles[SH.ean]?.name ?? 'Pièce', body: body() });

/**
 * Ouvre la fiche d'une pièce, ou le formulaire de création si `ean` est null.
 * @param {string|null} ean @param {'stock'|'form'|'locs'|'history'} [tab] @param {{ean?:string, name?:string}} [draft] valeurs proposées à la création
 */
/** `draft` : fiche d'une nouvelle pièce déjà remplie (ean, name, family, photo) ; `draft.created(ean)` : appelée une fois la pièce créée. */
export function openArticle(ean, tab = isBeside() && SH.ean && ean ? SH.tab : 'stock', draft = {}) { // d'une pièce à l'autre, l'onglet reste
  if (ean) remember(ean);
  openSheet({
    view, keep,
    enter() { Object.assign(SH, { isNew: !ean, ean, tab, photo: draft.photo, draft, linking: false, typing: false }); state.shown = hasRoom() ? ean : null; },
    onClose() { resetPicker('alt'); Object.assign(SH, { ean: null, photo: undefined, isNew: false, linking: false }); state.shown = null; if (hasRoom()) refresh(); },
  });
  if (hasRoom()) refresh(); // la ligne ouverte est repérée dans la liste
}

/** Fiche ouverte à côté d'une liste : les flèches passent à la pièce précédente ou suivante. */
function onArrow(e) {
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (!step || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !SH.ean || !isBeside() || typing(e.target)) return;
  const rows = [...document.querySelectorAll('#view [data-action="article.open"][data-ean]')];
  const at = rows.indexOf(document.activeElement);
  const next = rows[(at < 0 ? rows.findIndex((el) => el.dataset.ean === SH.ean) : at) + step];
  if (!next) return;
  e.preventDefault();
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest' });
  openArticle(next.dataset.ean);
}

const reopen = () => refreshSheet();

export function initArticleSheet() {
  document.addEventListener('keydown', onArrow);
  readouts({ 'art.usage'(i) {
    const { series } = usageStats(db(), depot().id, SH.ean);
    return i < series.length ? { title: `Semaine du ${fmtDate(monday(i, series.length))}`, rows: [[fmtInt(series[i]), series[i] > 1 ? 'sorties' : 'sortie']] } : null;
  } });
  actions({
    'article.open': (el) => openArticle(el.dataset.ean),
    'art.tab'(el) { if (SH.tab === 'form') SH.typing = unsent(document.getElementById('sheet')).length > 0; SH.tab = el.dataset.value; reopen(); },
    'art.fav': () => { const on = toggleFavorite(SH.ean); feedback('ok'); toast(on ? 'Ajoutée à vos favoris : en tête de la recherche.' : 'Retirée de vos favoris.'); reopen(); },
    'art.count': () => askCount(SH.ean),
    'art.alt.add': () => { SH.linking = true; reopen(); setTimeout(() => document.getElementById('alt-q')?.focus(), 30); },
    'art.alt.remove'(el) {
      const from = SH.ean, other = el.dataset.ean;
      run(unlinkEquivalent, { ean: from, other });
      doneWithUndo('Équivalence retirée.', () => run(linkEquivalent, { ean: from, other }));
    },
    async 'art.scan'(el) { const ean = SH.ean; await closeSheet(); navigate(`scan/${el.dataset.mode}`, { params: { ean } }); },
    'art.gencode': (el) => {
      const form = el.closest('form');
      SH.draft.ean = nextInternalEan(Object.keys(db().articles));
      form.elements.ean.value = SH.draft.ean;
      form.elements.name.focus();
    },
    async 'art.photo'(input) {
      const f = input.files?.[0];
      if (!f) return;
      try { SH.photo = (await shrink(f, { max: 400, quality: 0.7 })).dataUrl; } catch { toast('Image illisible.', { tone: 'error' }); return; }
      reopen();
    },
    'art.photo.remove': () => { SH.photo = ''; reopen(); },
    'art.save'(form) {
      const err = form.querySelector('[data-err]');
      const fields = { ean: val(form, 'ean'), name: val(form, 'name'), family: val(form, 'family'), ref: val(form, 'ref'), price: val(form, 'price'), threshold: val(form, 'threshold'), pack: val(form, 'pack'), supplierRef: val(form, 'supplierRef'), note: val(form, 'note') };
      if (form.querySelector('[name=supplierId]')) fields.supplierId = val(form, 'supplierId');
      if (SH.photo !== undefined) fields.photo = SH.photo;
      if (SH.isNew) fields.createOnly = true;
      try {
        const r = run(upsertArticle, fields);
        if (r.created) SH.draft.created?.(r.ean);
        toast(r.created ? 'Pièce créée.' : 'Pièce enregistrée.', { tone: 'ok' });
        Object.assign(SH, { isNew: false, ean: r.ean, tab: r.created ? 'stock' : 'form', photo: undefined, draft: {}, typing: false });
        remember(r.ean);
        reopen();
      } catch (e) { if (e.isOpError) { err.textContent = e.message; } else throw e; }
    },
    async 'art.delete'() {
      const a = db().articles[SH.ean];
      if (!(await confirmDialog({ title: 'Supprimer cette pièce ?', message: `« ${a.name} » sera retirée du catalogue. Son historique est conservé.`, confirmLabel: 'Supprimer', danger: true }))) return;
      run(deleteArticle, { ean: a.ean });
      await closeSheet({ drop: true });
      toast('Pièce supprimée.', { tone: 'ok' });
    },
    'art.label': () => {
      const a = db().articles[SH.ean];
      const l = articleLocations(db(), a.ean, depot().id)[0];
      printLabels([{ kind: 'article', article: a, loc: l ? locCode(l) : '' }], { copies: 3 });
    },
    'art.adjust'(form) {
      const r = run(adjustStock, { ean: SH.ean, qty: val(form, 'qty'), reason: val(form, 'reason') });
      toast(`Stock corrigé : ${fmtInt(r.stock)} (${r.diff > 0 ? '+' : ''}${fmtInt(r.diff)}).`, { tone: 'ok' });
      reopen();
    },
    'art.loc.add'(form) {
      const err = form.parentElement.querySelector('[data-err]');
      try { run(setArticleLocation, { ean: SH.ean, code: val(form, 'code') }); reopen(); } catch (e) { if (e.isOpError) err.textContent = e.message; else throw e; }
    },
    'art.cart'() { const a = db().articles[SH.ean]; addToCart([{ ean: a.ean, qty: a.pack || 1 }]); },
    'art.level'(form) {
      run(setLevels, { depotId: depot().id, items: [{ ean: SH.ean, min: val(form, 'min'), max: val(form, 'max') }] });
      toast('Seuils enregistrés pour ce dépôt.', { tone: 'ok' });
      reopen();
    },
    'art.level.apply'(el) {
      run(setLevels, { depotId: depot().id, items: [{ ean: SH.ean, min: Number(el.dataset.min), max: Number(el.dataset.max) }] });
      toast('Seuils conseillés appliqués.', { tone: 'ok' });
      reopen();
    },
    'art.level.reset'() { run(setLevels, { depotId: depot().id, items: [{ ean: SH.ean, reset: true }] }); reopen(); },
    'art.loc.default': (el) => { run(setArticleLocation, { ean: SH.ean, code: el.dataset.code, makeDefault: true }); reopen(); },
    'art.loc.remove': (el) => { run(removeArticleLocation, { ean: SH.ean, locId: el.dataset.id }); reopen(); },
  });
}

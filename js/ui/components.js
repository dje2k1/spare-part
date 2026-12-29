// Fragments d'interface partagés entre les vues. Tout passe par html`` (auto-échappement).
import { html, fmtInt, fmtRelative, initials } from '../lib/text.js';
import { isImageDataUrl } from '../lib/image.js';
import { icon, cssVars } from './dom.js';
import { state } from './state.js';
import { hueClass, sectionIcon } from './look.js';
import { MOVES } from '../core/config.js';
import { locCode } from '../core/queries.js';
import { marks } from '../core/search.js';

/** Vignette : photo (data-URL validée) ou monogramme sur la teinte de sa famille d'articles. */
export function thumb(article, cls = '') {
  const photo = isImageDataUrl(article.photo);
  const inner = photo
    ? html`<img src="${article.photo}" alt="" loading="lazy" decoding="async">`
    : html`<span aria-hidden="true">${(article.name || '?').trim().charAt(0).toUpperCase()}</span>`;
  return html`<span class="thumb ${photo ? '' : hueClass(article.family || article.name)} ${cls}">${inner}</span>`;
}

/** Pastille d'initiales d'une personne (teinte stable par nom). */
export const avatar = (name, cls = '') => html`<span class="avatar ${hueClass(name)} ${cls}">${initials(name)}</span>`;

/** « Atelier Paris – Maroquinerie » → ['Atelier Paris', 'Maroquinerie'] : une plaque porte le lieu, puis le métier. */
export function splitName(name) {
  const m = /^(.+?)\s+[–—-]\s+(.+)$/.exec(name);
  return m ? [m[1], m[2]] : [name, ''];
}

const STATUS = { zero: ['pill--zero', 'Épuisé'], low: ['pill--low', 'Alerte'] };
export const statusPill = (status) => (STATUS[status] ? html`<span class="pill ${STATUS[status][0]}">${STATUS[status][1]}</span>` : '');

export const locBadge = (code) => (code ? html`<span class="loc">${icon('pin')}${code}</span>` : '');

/**
 * Fait choisir un fichier. Le champ est DANS l'étiquette : elle montre le focus du clavier et le fichier glissé au-dessus
 * (drop.js). `camera` : sur un téléphone, l'appareil photo s'ouvre directement.
 */
export const filePick = ({ id, change, accept, label, cls = 'btn btn--secondary btn--block', camera = false }) => html`<label class="${cls}" data-key="${id}">${label}<input
  type="file" id="${id}" class="sr-only" accept="${accept}" ${camera ? html`capture="environment"` : ''} data-change="${change}"></label>`;

/** La même chose en grand, sur l'écran dont c'est le premier geste. `drop` : ce que la souris permet de plus. */
export const fileZone = ({ icon: ic, title, hint, drop, ...pick }) => filePick({ ...pick, cls: 'photo-drop',
  label: html`${icon(ic, 'i--xl')}<span class="photo-drop__title">${title}</span><span class="muted">${hint}</span><span class="muted only-mouse">${drop}</span>` });

/** Texte dont les passages recherchés sont mis en évidence. */
export function hit(text, q) {
  const cuts = q ? marks(text, q) : [];
  let at = 0;
  const out = cuts.flatMap(([from, to]) => { const part = [text.slice(at, from), html`<mark>${text.slice(from, to)}</mark>`]; at = to; return part; });
  return cuts.length ? html`${out}${text.slice(at)}` : text;
}

/** Ligne d'article cliquable (liste des articles, résultats de recherche). `q` : mots à mettre en évidence. */
export function articleRow({ article, qty, status, locs, min = article.threshold }, { action = 'article.open', extra = '', q = '' } = {}) {
  const qtyCls = status === 'zero' ? 'row__qty--zero' : status === 'low' ? 'row__qty--low' : '';
  return html`
    <button type="button" class="row" data-key="${article.ean}" data-action="${action}" data-ean="${article.ean}" ${article.ean === state.shown ? html`aria-current="true"` : ''}>
      <span class="row__lead">${thumb(article)}</span>
      <span class="row__body">
        <span class="row__title">${hit(article.name, q)} ${statusPill(status)}</span>
        <span class="row__meta">${locs.length ? html`${locBadge(locCode(locs[0]))}${locs.length > 1 ? html`<span class="muted">+${locs.length - 1}</span>` : ''}` : html`<span class="muted">Sans emplacement</span>`}${article.family ? html`<span>${article.family}</span>` : ''}${extra}</span>
      </span>
      <span class="row__trail">
        <span class="row__qty ${qtyCls}">${fmtInt(qty)}</span>
        ${min > 0 ? html`<span class="row__sub">min ${fmtInt(min)}</span>` : ''}
      </span>
    </button>`;
}

/** Ligne de mouvement (historique). */
export const moveOf = (type) => MOVES[type] ?? { label: type, sign: '', tone: 'inv' };

/**
 * Mouvement de stock. `when` : date affichée ; `open` : toucher la ligne ouvre la fiche de la pièce ; `job` : dossier de
 * réparation ; `extra` : ajout sous la ligne (annulation…).
 */
export function movementRow(h, { depot = false, when = fmtRelative(h.date), open = false, job = '', extra = '' } = {}) {
  const m = moveOf(h.type);
  const qty = h.type === 'inv' ? html`→ ${fmtInt(h.qty)}` : html`${m.sign}${fmtInt(h.qty)}`;
  const bits = [when, h.operator, depot ? h.depotName : '', h.loc, job || h.reason, h.note].filter(Boolean);
  const body = html`<span class="row__title">${h.name}</span><span class="row__meta">${bits.join(' · ')}</span>`;
  return html`
    <div class="row ${h.undone ? 'is-undone' : ''}" data-key="${h.id}">
      <span class="row__bar row__bar--${m.tone}" aria-hidden="true"></span>
      ${open ? html`<button type="button" class="row__body" data-action="article.open" data-ean="${h.ean}">${body}</button>` : html`<span class="row__body">${body}</span>`}${extra}
      <span class="row__trail">
        <span class="row__qty row__qty--${m.tone}">${qty}</span>
        <span class="row__sub">${m.label}${h.undone ? ' · annulé' : ''}${h.type === 'inv' && h.delta ? ` (${h.delta > 0 ? '+' : ''}${fmtInt(h.delta)})` : ''}</span>
      </span>
    </div>`;
}

/**
 * En-tête de page : la plaque émaillée de la section (aplat, liseré intérieur), avec la cocarde de la section
 * (ou `icon`). Pas de sur-titre au-dessus du titre : `eyebrow` (catégorie) est accepté pour compatibilité,
 * mais le titre parle seul.
 */
export function pageHead({ title, sub = '', actions = '', icon: ic = sectionIcon() }) {
  return html`
    <div class="page-head ${String(title).length > 22 ? 'page-head--long' : ''}">
      <span class="page-head__icon" aria-hidden="true">${icon(ic)}</span>
      <div class="grow">
        <h2 class="page-head__title">${title}</h2>
        ${sub ? html`<p class="page-head__sub">${sub}</p>` : ''}
      </div>
      ${actions}
    </div>`;
}

export function emptyState({ icon: ic = 'box', title, text = '', action = '' }) {
  return html`<div class="empty"><span class="empty__art" aria-hidden="true">${icon(ic)}</span><p class="empty__title">${title}</p>${text ? html`<p>${text}</p>` : ''}${action}</div>`;
}

/**
 * Ligne de progression : une station par étape, remplie quand l'étape est faite ; le rail se colore jusqu'à la dernière.
 * Au-delà de 14 étapes, seuls le départ et le terminus restent dessinés.
 */
export function voie(done, total, label) {
  const n = Math.max(1, total), all = n <= 14;
  const p = !all ? done / n : n === 1 ? Number(done > 0) : Math.max(0, done - 1) / (n - 1);
  return html`<span class="voie" role="img" aria-label="${label}"><span class="voie__rail"><i style="${cssVars({ p })}"></i></span>
    ${Array.from({ length: all ? n : 2 }, (_, i) => html`<i class="voie__stop ${(all ? i < done : i ? done >= n : done > 0) ? 'is-done' : ''}"></i>`)}</span>`;
}

/**
 * La ligne : un rail, ses stations, et chaque commande là où elle en est vraiment.
 * `trains` : [{ x (0 à 1 le long du rail), label, more, status }] ; `mid` : deux stations intermédiaires ; `to` : adresse.
 */
export function ligne({ title, tone = '', sum = '', stops, trains, mid = true, to = '', hue = '', none = '', testid = '' }) {
  const inside = html`<span class="ligne__head"><span class="ligne__title ${tone}">${title}</span>${sum ? html`<span class="ligne__sum">${sum}</span>` : ''}</span>
    <span class="ligne__track" aria-hidden="true"><span class="ligne__rail"></span>
      <span class="ligne__stop ligne__stop--0"></span>${mid ? html`<span class="ligne__stop ligne__stop--1"></span><span class="ligne__stop ligne__stop--2"></span>` : ''}<span class="ligne__stop ligne__stop--end"></span>
      ${trains.map((t, i) => html`<span class="ligne__lane" style="--x:${(t.x * 100).toFixed(2)}%;--d:${60 + i * 80}ms"><span class="ligne__train" data-status="${t.status ?? ''}">${t.label}${t.more ? html`<b>+${t.more}</b>` : ''}</span></span>`)}</span>
    <span class="ligne__stops">${stops.map((x) => html`<span>${x}</span>`)}</span>
    ${none ? html`<span class="ligne__empty">${none}</span>` : ''}`;
  return to ? html`<a class="ligne ${hue}" href="#/${to}" data-testid="${testid}">${inside}</a>` : html`<div class="ligne ${hue}" data-testid="${testid}">${inside}</div>`;
}

/** Fin d'un travail : la rame quitte `from` vers `to` (`at` : où elle en est, de 0 à 1), puis ce qu'on peut faire ensuite. */
export function terminus({ title, text, from, to, at = 1, actions = '' }) {
  return html`<div class="page-head terminus" role="status" data-testid="terminus">
    <h2 class="page-head__title">${title}</h2>
    <div class="trip" aria-hidden="true"><i class="trip__rail"></i><i class="trip__stop"></i><i class="trip__stop trip__stop--end"></i><i class="trip__lane" style="${cssVars({ x: at * 100 }, '%')}"><i class="trip__train"></i></i></div>
    <p class="trip__names"><span>${from}</span><span>${to}</span></p>
    <p class="page-head__sub">${text}</p></div>
    <div class="pad stack">${actions}</div>`;
}

/** Quantité d'une ligne de travail : moins, champ, plus. `step` et `change` reçoivent data-ean (et data-delta). */
export const miniQty = ({ step, change, ean, value, max = null, name }) => html`<span class="mini-qty">
  <button type="button" class="mini-qty__btn" data-action="${step}" data-ean="${ean}" data-delta="-1" aria-label="Diminuer ${name}">${icon('minus', 'i--sm')}</button>
  <input class="mini-qty__input num" type="number" inputmode="numeric" min="0" ${max === null ? '' : html`max="${max}"`} value="${value}" aria-label="Quantité de ${name}" data-change="${change}" data-ean="${ean}">
  <button type="button" class="mini-qty__btn" data-action="${step}" data-ean="${ean}" data-delta="1" aria-label="Augmenter ${name}">${icon('plus', 'i--sm')}</button></span>`;

/** Tuile d'indicateur ; cliquable si `action` est fourni (data-action). */
export function kpi({ label, value, tone = '', sub = '', action = '', data = '' }) {
  const inner = html`<span class="kpi__value kpi__value--${tone} num">${value}</span><span class="kpi__label">${label}</span>${sub ? html`<span class="kpi__sub">${sub}</span>` : ''}`;
  return action ? html`<button type="button" class="kpi" data-action="${action}" data-value="${data}">${inner}</button>` : html`<div class="kpi">${inner}</div>`;
}

/**
 * Barres horizontales : un libellé, une longueur, une valeur. `rows` : [{ id, label, value, text, action? }] ; toucher une
 * ligne qui porte une `action` ouvre ce qu'elle désigne (data-ean = id). `max` : longueur entière.
 */
export function bars(rows, max = Math.max(1, ...rows.map((r) => r.value))) {
  return html`<div class="bars">${rows.map((r) => {
    const inner = html`<span class="bar-row__label"><span>${r.label}</span></span><span class="bar"><i style="${cssVars({ w: r.value > 0 ? Math.max(2, (100 * r.value) / max) : 0 }, '%')}"></i></span><span class="bar-row__value num">${r.text}</span>`;
    return r.action ? html`<button type="button" class="bar-row" data-key="${r.id}" data-action="${r.action}" data-ean="${r.id}">${inner}</button>` : html`<div class="bar-row" data-key="${r.id}">${inner}</div>`;
  })}</div>`;
}

/** Contrôle segmenté (boutons à état pressé). `items` : [{value,label,tone?,badge?}] */
export function segmented({ action, value, items, label }) {
  return html`<div class="seg" role="group" aria-label="${label}">${items.map((it) => html`
    <button type="button" data-key="${it.value}" class="seg__btn ${it.tone ? `seg__btn--${it.tone}` : ''}" data-action="${action}" data-value="${it.value}" aria-pressed="${String(it.value === value)}">${it.icon ? icon(it.icon, 'i--sm') : ''}${it.label}${it.badge ? html`<span class="seg__badge">${it.badge}</span>` : ''}</button>`)}</div>`;
}

export function chips({ action, value, items, label }) {
  return html`<div class="chips" role="group" aria-label="${label}">${items.map((it) => html`
    <button type="button" data-key="${it.value}" class="chip" data-action="${action}" data-value="${it.value}" aria-pressed="${String(it.value === value)}">${it.label}${it.count !== undefined ? html`<span class="chip__count">${it.count}</span>` : ''}</button>`)}</div>`;
}


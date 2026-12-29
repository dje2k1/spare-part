// Contrôler une liste pièce par pièce (préparation, réception) : la pièce du moment en grand, les autres à la suite.
// Scanner une pièce la pointe ; toucher une ligne y revient. L'avancement reste sur l'appareil : un téléphone verrouillé,
// une application fermée par le système ou une autre fiche ouverte entre-temps ne le perdent pas.
import { html, fmtInt, plural, toInt } from '../lib/text.js';
import { isCode } from '../lib/ean.js';
import { icon, actions, val } from './dom.js';
import { db, prefs } from './state.js';
import { locCode, resolveEan } from '../core/queries.js';
import { thumb, voie } from './components.js';
import { codeBar, openCamera } from './codebar.js';
import { refresh } from './router.js';
import { toast } from './toast.js';
import { feedback } from './feedback.js';

const KEEP_MS = 7 * 86_400_000;
const DOUBLE_MS = 350; // un double appui sur « Pris » ne valide pas la pièce suivante sans qu'on l'ait vue
const saved = () => Object.fromEntries(Object.entries(prefs.get('checks', {})).filter(([, c]) => Date.now() - c.at < KEEP_MS));

let C = null; // contrôle affiché

/**
 * Ouvre un contrôle, ou le reprend où il en était.
 * @param {string} id commande contrôlée
 * @param {object} conf
 *   `lines()` : [{ ean, name, loc, want, propose, max, note, gap(qty) }] dans l'ordre du travail ;
 *   `stay` : la pièce scannée reste affichée (réception) au lieu de laisser place à la suivante (préparation) ;
 *   `words` : { ask, ok, all, next, past, scan }
 */
export function openCheck(id, conf) {
  if (C?.id === id) return;
  const was = saved()[id];
  C = { id, conf, qty: new Map(Object.entries(was?.qty ?? {})), done: new Set(was?.done ?? []), at: null, last: 0 };
}
export function closeCheck() { C = null; }

/** Contrôle terminé : rien à reprendre. */
export function forgetCheck(id) {
  const all = saved();
  delete all[id];
  prefs.set('checks', all);
  if (C?.id === id) C = null;
}

function save() {
  prefs.set('checks', { ...saved(), [C.id]: { at: Date.now(), qty: Object.fromEntries(C.qty), done: [...C.done] } });
  refresh();
}

/** Où en est le contrôle : lignes avec leur quantité, pièces au total, lignes pointées. */
export function checkStatus() {
  const rows = C.conf.lines().map((l) => ({ ...l, qty: Math.min(l.max, C.qty.get(l.ean) ?? l.propose), done: C.done.has(l.ean) }));
  return { rows, units: rows.reduce((n, l) => n + l.qty, 0), done: rows.filter((l) => l.done).length, left: rows.filter((l) => !l.done).length };
}

const now = (rows) => rows.find((l) => l.ean === C.at) ?? rows.find((l) => !l.done) ?? null;
const gapOf = (l) => l.gap(l.qty);

function card(l, left) {
  const a = db().articles[l.ean], gap = gapOf(l), { words } = C.conf;
  return html`<article class="card count-card station" data-testid="check-now" data-ean="${l.ean}">
    <p class="station__top">${l.loc ? html`<span class="plaque num" data-flap>${locCode(l.loc)}</span>` : html`<span class="muted">Sans emplacement</span>`}${l.done ? html`<span class="station__ok">${icon('check', 'i--sm')}${words.ok}</span>` : ''}</p>
    <div class="count-card__what">${a ? thumb(a, 'thumb--lg') : ''}<div class="grow"><h3>${l.name}</h3><p class="muted">${l.note}</p></div></div>
    <div class="station__go">
      <div class="qty"><button type="button" class="qty__btn" data-action="check.step" data-ean="${l.ean}" data-delta="-1" aria-label="Un de moins">${icon('minus')}</button>
        <input class="qty__input" type="number" inputmode="numeric" min="0" ${Number.isFinite(l.max) ? html`max="${l.max}"` : ''} value="${l.qty}" aria-label="${words.ask} : ${l.name}" data-change="check.qty" data-ean="${l.ean}">
        <button type="button" class="qty__btn" data-action="check.step" data-ean="${l.ean}" data-delta="1" aria-label="Un de plus">${icon('plus')}</button></div>
      ${l.done ? html`<button type="button" class="btn btn--secondary" data-action="check.next">${left ? 'Suivante' : 'Fermer'}</button>`
        : html`<button type="button" class="btn btn--primary" data-action="check.ok" data-ean="${l.ean}" data-testid="check-ok">${icon('check')}${l.qty ? words.ok : words.none}</button>`}</div>
    <p class="station__gap ${gap ? 'text-amber' : ''}" role="status">${gap}</p>
  </article>`;
}

function row(l) {
  const gap = gapOf(l);
  return html`<li data-key="${l.ean}"><button type="button" class="row row--compact check-row ${l.done ? 'is-done' : ''}" data-action="check.goto" data-ean="${l.ean}">
    <span class="pick-loc num">${l.loc ? locCode(l.loc) : '—'}</span>
    <span class="row__body"><span class="row__title">${l.name}</span>${gap ? html`<span class="row__meta text-amber">${gap}</span>` : ''}</span>
    <span class="row__qty num">${fmtInt(l.qty)}</span>${l.done ? html`<span class="job-line__ok" role="img" aria-label="${C.conf.words.ok}">${icon('check', 'i--sm')}</span>` : ''}</button></li>`;
}

/** Ligne de progression, saisie, pièce du moment, puis les autres. */
export function checkView({ rows, done, left, units }) {
  const { words } = C.conf;
  const cur = now(rows);
  const next = rows.filter((l) => !l.done && l !== cur), past = rows.filter((l) => l.done && l !== cur);
  return html`<div class="job__progress">${voie(done, rows.length, `${done} lignes sur ${rows.length}`)}<p><strong class="num"><span data-flap>${fmtInt(done)}</span> / ${fmtInt(rows.length)}</strong> ${rows.length > 1 ? 'lignes' : 'ligne'}</p></div>
    <div class="pad stack station__now">${codeBar({ id: 'check-q', placeholder: words.scan, submit: 'check.find', camera: 'check.camera' })}
      ${cur ? card(cur, left) : html`<p class="today__clear" data-testid="check-all">${icon('check')}<span>${words.all} · ${plural(units, 'pièce')}</span></p>`}</div>
    ${next.length || past.length ? html`<div class="tour__lists">
    ${next.length ? html`<section data-key="next"><header class="section-head"><h3 class="eyebrow">${words.next}</h3>${C.conf.stay && left > 1 ? html`<button type="button" class="btn btn--text" data-action="check.all">Tout est conforme</button>` : ''}</header>
      <ul class="list list--long" data-flip>${next.map(row)}</ul></section>` : ''}
    ${past.length ? html`<section data-key="past"><header class="section-head"><h3 class="eyebrow">${words.past}</h3></header><ul class="list list--long" data-flip>${past.map(row)}</ul></section>` : ''}</div>` : ''}`;
}

const lineOf = (ean) => checkStatus().rows.find((l) => l.ean === ean);

/** Pièce lue : pointée si elle fait partie de la liste. Reste vrai : la caméra continue. */
export function checkCode(code) {
  if (!C) return false;
  if (!isCode(code)) { feedback('error'); toast('Code non reconnu.', { tone: 'error' }); return true; }
  const ean = resolveEan(db(), code) ?? code;
  const l = lineOf(ean);
  if (!l) { feedback('error'); toast(db().articles[ean] ? `${db().articles[ean].name} n'est pas dans cette liste.` : `Code ${code} inconnu.`, { tone: 'error' }); return true; }
  feedback('scan');
  if (l.done) { C.at = ean; toast(`${l.name} : déjà fait. Ajustez la quantité si besoin.`); refresh(); return true; }
  C.done.add(ean);
  C.at = C.conf.stay ? ean : null;
  save();
  return true;
}

function setQty(ean, n) {
  const l = lineOf(ean);
  if (!Number.isFinite(n) || n < 0 || n > l.max) { feedback('error'); toast(Number.isFinite(l.max) ? `Quantité entre 0 et ${fmtInt(l.max)}.` : 'Quantité invalide.', { tone: 'error' }); refresh(); return; }
  C.qty.set(ean, n);
  C.at = ean; // la pièce ajustée reste sous les yeux
  save();
}

export function initChecklist() {
  actions({
    'check.find'(form) { const q = val(form, 'q').trim(); form.reset(); if (q) checkCode(q); },
    'check.camera': () => openCamera({ title: C.conf.words.scan, hint: 'Scannez les pièces l\'une après l\'autre', onCode: checkCode }),
    'check.step'(el) { const l = lineOf(el.dataset.ean); setQty(l.ean, Math.max(0, Math.min(l.max, l.qty + Number(el.dataset.delta)))); },
    'check.qty': (el) => setQty(el.dataset.ean, toInt(el.value)),
    'check.ok'(el) {
      if (performance.now() - C.last < DOUBLE_MS) return;
      C.last = performance.now();
      feedback('scan');
      C.done.add(el.dataset.ean);
      C.at = null;
      save();
    },
    'check.next': () => { C.at = null; refresh(); },
    'check.goto'(el) { C.at = el.dataset.ean; refresh(); window.scrollTo({ top: 0, behavior: 'smooth' }); },
    'check.all'() { for (const l of checkStatus().rows) C.done.add(l.ean); C.at = null; feedback('ok'); save(); },
  });
}

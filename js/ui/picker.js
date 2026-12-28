// « Scanner ou rechercher une pièce » : champ, suggestions, caméra et douchette réunis, pour ajouter une pièce à une
// réparation, une fiche de montage ou une liste d'équivalences. Chaque usage donne un nom et une fonction `onPick`.
import { html, fmtInt } from '../lib/text.js';
import { isCode } from '../lib/ean.js';
import { icon, actions, $, val } from './dom.js';
import { patchHtml } from './patch.js';
import { db, depot } from './state.js';
import { resolveEan, locCode } from '../core/queries.js';
import { searchArticles } from '../core/find.js';
import { codeBar, openCamera } from './codebar.js';
import { thumb, locBadge, hit } from './components.js';
import { toast } from './toast.js';
import { feedback } from './feedback.js';

const pickers = new Map(); // nom → { q, onPick, skip }

/**
 * @param {string} name
 * @param {{placeholder?: string, camera?: boolean, skip?: Iterable<string>, limit?: number, onPick: (ean: string, how: {scanned: boolean}) => void}} opt
 *   `skip` : pièces à ne pas proposer. `scanned` : le code a été lu ou saisi en entier (sinon : choisie dans les résultats)
 */
export function picker(name, { placeholder = 'Scanner ou rechercher une pièce', camera = true, skip = [], limit = 6, onPick }) {
  const p = pickers.get(name) ?? { q: '' };
  Object.assign(p, { onPick, limit, placeholder, skip: new Set(skip) });
  pickers.set(name, p);
  return html`<div class="picker" data-picker="${name}">
    ${codeBar({ id: `${name}-q`, placeholder, submit: 'picker.find', input: 'picker.search', camera: camera ? 'picker.camera' : '', value: p.q })}
    <div class="picker__results" id="${name}-results" aria-live="polite">${results(p)}</div></div>`;
}

const rowsOf = (p) => (p.q ? searchArticles(db(), depot().id, { q: p.q, limit: p.limit + p.skip.size }).filter((r) => !p.skip.has(r.article.ean)).slice(0, p.limit) : []);

function results(p) {
  if (!p.q) return '';
  const rows = rowsOf(p);
  if (!rows.length) return isCode(p.q) ? '' : html`<p class="muted pad">Aucune autre pièce ne correspond.</p>`;
  return html`<ul class="list">${rows.map((r) => html`<li data-key="${r.article.ean}"><button type="button" class="row row--compact" data-action="picker.choose" data-ean="${r.article.ean}">
    <span class="row__lead">${thumb(r.article)}</span><span class="row__body"><span class="row__title">${hit(r.article.name, p.q)}</span>
    <span class="row__meta">${r.locs[0] ? locBadge(locCode(r.locs[0])) : ''}<span>Stock ${fmtInt(r.qty)}</span></span></span>${icon('plus', 'i--sm')}</button></li>`)}</ul>`;
}

const nameOf = (el) => el.closest('[data-picker]').dataset.picker;
function paint(name) {
  const host = $(`#${name}-results`);
  if (host) patchHtml(host, html`${results(pickers.get(name))}`);
}

/** Vide la recherche (écran quitté, pièce choisie). */
export function resetPicker(name) {
  const p = pickers.get(name);
  if (!p?.q) return;
  p.q = '';
  const input = $(`#${name}-q`);
  if (input) input.value = '';
  paint(name);
}

/** Code lu (douchette, caméra, saisie) : la pièce est choisie si elle est connue. @returns {boolean} */
export function pickCode(name, code, { scanned = true } = {}) {
  const ean = resolveEan(db(), code);
  if (!ean) { feedback('error'); toast(`Code ${code} inconnu du catalogue.`, { tone: 'error' }); return false; }
  feedback('scan');
  resetPicker(name);
  pickers.get(name).onPick(ean, { scanned });
  return true;
}

export function initPicker() {
  actions({
    'picker.search'(el) { const name = nameOf(el); pickers.get(name).q = el.value.trim(); paint(name); },
    'picker.find'(form) {
      const name = nameOf(form), p = pickers.get(name), q = val(form, 'q');
      if (!q) return;
      if (isCode(q)) { pickCode(name, q); return; }
      p.q = q;
      const rows = rowsOf(p);
      if (rows.length === 1) pickCode(name, rows[0].article.ean, { scanned: false }); else paint(name);
    },
    'picker.choose': (el) => pickCode(nameOf(el), el.dataset.ean, { scanned: false }),
    'picker.camera'(el) { const name = nameOf(el); openCamera({ title: pickers.get(name).placeholder, onCode: (code) => { pickCode(name, code); return true; } }); },
  });
}

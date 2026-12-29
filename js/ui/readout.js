// Lire un graphique : au doigt, à la souris ou au clavier, la valeur visée s'affiche sur une plaque qui suit le tracé.
// La vue donne le texte de chaque position ; ce module place le repère. Rien n'est réservé au geste : la phrase de tête et
// le tableau des chiffres disent la même chose.
import { html, clamp } from '../lib/text.js';
import { $, cssVars } from './dom.js';
import { patchHtml } from './patch.js';
import { haptic } from './feedback.js';

const sources = Object.create(null);
/** Textes d'un graphique : readouts({ 'dash.stock': (i) => ({ title, rows: [[valeur, libellé, couleur?]] }) }). */
export const readouts = (map) => { Object.assign(sources, map); };

const LINGER = 2600; // après avoir levé le doigt, la plaque reste le temps d'être lue
let live = null; // { plot, i }
let held = false;
let timer = 0;

/** Position visée : point le plus proche (courbe), colonne ou case sous le doigt. */
function aim(plot, e) {
  const box = $('.plot__area', plot).getBoundingClientRect();
  const { kind, n, cols } = plot.dataset;
  const x = clamp((e.clientX - box.left) / box.width, 0, 0.9999), y = clamp((e.clientY - box.top) / box.height, 0, 0.9999);
  if (kind === 'line') return Math.round(x * (n - 1));
  if (kind === 'cells') return Math.floor(y * (n / cols)) * cols + Math.floor(x * cols);
  return Math.floor(x * n);
}

/** Emplacement du repère, en % du tracé. */
function place({ kind, n, cols, ys }, i) {
  if (kind === 'cells') { const rows = n / cols; return { x: (100 * (i % cols)) / cols, y: (100 * Math.floor(i / cols)) / rows, w: 100 / cols, h: 100 / rows }; }
  if (kind === 'line') return { x: n > 1 ? (100 * i) / (n - 1) : 50, y: Number(ys.split(' ')[i]), w: 0, h: 100 };
  return { x: (100 * i) / n, y: 0, w: 100 / n, h: 100 };
}

function show(plot, i, { touch = false } = {}) {
  clearTimeout(timer);
  if (live?.plot === plot && live.i === i) return;
  const at = sources[plot.dataset.readout]?.(i);
  if (!at) { hide(); return; }
  if (live && live.plot !== plot) hide();
  if (touch && live) haptic('tick');
  live = { plot, i };
  const host = $('.plot__read', plot);
  const p = place(plot.dataset, i);
  patchHtml(host, html`<i class="read__mark read__mark--${plot.dataset.kind}" style="${cssVars(p, '%')}"></i>${plot.dataset.kind === 'line' ? html`<i class="read__dot" style="${cssVars(p, '%')}"></i>` : ''}
    <div class="read__tip"><span class="read__title">${at.title}</span>${at.rows.map(([value, label, tone = '']) => html`<span class="read__row">${tone ? html`<i class="read__key read__key--${tone}"></i>` : ''}<strong>${value}</strong> ${label}</span>`)}</div>`);
  const tip = $('.read__tip', host);
  const middle = ((p.x + p.w / 2) / 100) * host.clientWidth;
  tip.style.transform = `translateX(${Math.round(clamp(middle - tip.offsetWidth / 2, Math.min(0, host.clientWidth - tip.offsetWidth), host.clientWidth - tip.offsetWidth))}px)`;
  if (plot.dataset.kind === 'cells') tip.style.bottom = `calc(${100 - p.y}% + 0.375rem)`;
  plot.setAttribute('aria-valuenow', String(i + 1));
  plot.setAttribute('aria-valuetext', `${at.title} : ${at.rows.map(([value, label]) => `${value} ${label}`).join(', ')}`);
}

function hide() {
  clearTimeout(timer);
  if (!live) return;
  const host = $('.plot__read', live.plot);
  live = null;
  if (host) patchHtml(host, html``);
}

const plotOf = (e) => (e.target instanceof Element ? e.target.closest('[data-readout]') : null);

function keydown(e) {
  const plot = plotOf(e);
  if (!plot) return;
  const n = Number(plot.dataset.n), i = live?.plot === plot ? live.i : n - 1, row = Number(plot.dataset.cols) || 1;
  const to = { ArrowLeft: i - 1, ArrowRight: i + 1, ArrowUp: i - row, ArrowDown: i + row, Home: 0, End: n - 1 }[e.key];
  if (e.key === 'Escape' && live) { hide(); e.stopPropagation(); return; }
  if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
  e.preventDefault();
  show(plot, clamp(to, 0, n - 1));
}

export function initReadout() {
  document.addEventListener('pointerdown', (e) => {
    const plot = plotOf(e);
    if (!plot) { hide(); return; }
    held = true;
    show(plot, aim(plot, e));
  }, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') { const plot = plotOf(e); if (plot) show(plot, aim(plot, e)); else if (live && !live.plot.contains(document.activeElement)) hide(); }
    else if (held && live) show(live.plot, aim(live.plot, e), { touch: true });
  }, { passive: true });
  document.addEventListener('pointerup', (e) => { held = false; if (live && e.pointerType !== 'mouse') { clearTimeout(timer); timer = setTimeout(hide, LINGER); } }, { passive: true });
  document.addEventListener('pointercancel', () => { held = false; hide(); }, { passive: true }); // la page défile : le geste n'était pas pour le graphique
  document.addEventListener('focusin', (e) => { const plot = plotOf(e); if (plot?.matches(':focus-visible') && live?.plot !== plot) show(plot, Number(plot.dataset.n) - 1); });
  document.addEventListener('focusout', (e) => { if (plotOf(e) && live?.plot === plotOf(e)) hide(); });
  document.addEventListener('keydown', keydown);
}

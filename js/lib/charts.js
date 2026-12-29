// Graphiques : tracé SVG étiré à la largeur disponible (traits d'épaisseur constante) et repères HTML placés en
// pourcentage. Net à toutes les tailles, texte jamais déformé, couleurs et thème par le CSS (section « Graphiques »).
// Un graphique nommé se lit au doigt, à la souris ou au clavier : voir js/ui/readout.js.
import { html, fmtInt } from './text.js';

/** Graduations « jolies » (1-2-5) couvrant [min,max]. Gère min===max. */
export function niceTicks(min, max, count = 4) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 0, max: 1, step: 1, ticks: [0, 1] };
  if (min === max) { min = Math.max(0, min - 1); max = max + 1; }
  const rough = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(rough));
  const norm = rough / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const lo = Math.floor(min / step) * step, hi = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v * 1e6) / 1e6);
  return { min: lo, max: hi, step, ticks };
}

const r2 = (v) => Math.round(v * 100) / 100;
const pc = (v) => `${r2(v)}%`;

/** Repères de l'axe horizontal : cinq au plus (ou tous, jusqu'à sept), jamais collés au dernier. */
function marks(labels, at) {
  const n = labels.length, every = n <= 7 ? 1 : Math.ceil(n / 5);
  return labels.flatMap((text, i) => (i === n - 1 || (i % every === 0 && n - 1 - i >= every * 0.75) ? [html`<span style="--x:${pc(at(i))}">${text}</span>`] : []));
}

/**
 * Cadre commun : graduations, tracé, repères, et la couche où s'affiche la valeur lue. `ys` : hauteur de chaque point (en
 * %), pour y poser le repère de lecture. `last` : ce que dit la dernière position (lecteurs d'écran).
 */
function frame({ kind, name, n, title, summary, last, ys, ticks, y, base = null, labels, at, inner }) {
  const read = name ? html`data-readout="${name}" data-kind="${kind}" data-n="${n}" data-ys="${ys.map(r2).join(' ')}" role="slider" tabindex="0" aria-valuemin="1" aria-valuemax="${n}" aria-valuenow="${n}" aria-valuetext="${last}"` : html`role="img"`;
  return html`<div class="plot plot--${kind}" ${read} aria-label="${title} : ${summary}">
    <div class="plot__y" aria-hidden="true">${ticks.map((t) => html`<span style="--y:${pc(y(t))}">${fmtInt(Math.abs(t))}</span>`)}</div>
    <div class="plot__area">${ticks.map((t) => html`<i class="plot__grid ${t === base ? 'is-base' : ''}" style="--y:${pc(y(t))}"></i>`)}${inner}<div class="plot__read" data-keep></div></div>
    <div class="plot__x" aria-hidden="true">${marks(labels, at)}</div></div>`;
}

/**
 * Courbe d'une série. `points` : [{ label, value }] ordonnés. `name` : la rend lisible au doigt. L'axe part de zéro (et la
 * surface sous la courbe est teintée) sauf si la courbe se joue loin de zéro.
 */
export function lineChart(points, { title = 'Évolution', unit = '', name = '' } = {}) {
  if (!points.length) return html`<div class="plot" role="img" aria-label="${title} : aucune donnée"></div>`;
  const values = points.map((p) => p.value), n = points.length;
  const low = Math.min(...values), high = Math.max(...values);
  const { min, max, ticks } = niceTicks(low < high * 0.6 ? Math.min(0, low) : low, high);
  const x = (i) => (n === 1 ? 50 : (100 * i) / (n - 1)), y = (v) => 100 - (100 * (v - min)) / (max - min || 1);
  const line = values.map((v, i) => `${i ? 'L' : 'M'}${r2(x(i))} ${r2(y(v))}`).join('');
  return frame({
    kind: 'line', name, n, title, ticks, y, base: min, labels: points.map((p) => p.label), at: x, ys: values.map(y),
    summary: `de ${fmtInt(values[0])} à ${fmtInt(values.at(-1))}${unit} sur ${n} points`, last: `${points.at(-1).label} : ${fmtInt(values.at(-1))}${unit}`,
    inner: html`<svg class="plot__svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      ${min === 0 ? html`<path class="plot__fill" d="${line}L${r2(x(n - 1))} 100L${r2(x(0))} 100Z"/>` : ''}<path class="plot__line" d="${line}"/></svg>
      <i class="plot__dot" style="--x:${pc(x(n - 1))};--y:${pc(y(values.at(-1)))}"></i>`,
  });
}

/**
 * Colonnes de part et d'autre d'une ligne de base : `up` au-dessus, `down` au-dessous. Le sens se lit à la position, pas
 * seulement à la couleur. Sans `down`, de simples colonnes ; `mean` ajoute un repère horizontal (à nommer dans la légende).
 * @param {{label:string, up:number, down?:number}[]} cols
 */
export function columnChart(cols, { title, summary = '', name = '', mean = null } = {}) {
  if (!cols.length) return html`<div class="plot" role="img" aria-label="${title} : aucune donnée"></div>`;
  const n = cols.length;
  const top = Math.max(...cols.map((c) => c.up)), bottom = Math.max(...cols.map((c) => c.down ?? 0));
  const { step } = niceTicks(0, Math.max(top, bottom, 1), 3);
  const hi = top || (bottom ? 0 : step), lo = bottom; // l'échelle s'arrête à la plus haute colonne : toute la hauteur sert
  const ticks = [];
  for (let k = -Math.floor(lo / step); k <= Math.floor(hi / step); k++) ticks.push(Math.round(k * step * 1e6) / 1e6);
  const y = (v) => (100 * (hi - v)) / (hi + lo);
  const bar = (dir, i, from, to) => html`<i class="plot__bar plot__bar--${dir}" style="--x:${pc((100 * i) / n)};--w:${pc(100 / n)};--y:${pc(y(from))};--h:${pc(y(to) - y(from))}"></i>`;
  return frame({
    kind: 'cols', name, n, title, summary, ticks, y, base: 0, labels: cols.map((c) => c.label), at: (i) => (100 * (i + 0.5)) / n, ys: cols.map((c) => y(c.up)),
    last: `${cols.at(-1).label} : ${fmtInt(cols.at(-1).up)}${bottom ? ` et ${fmtInt(cols.at(-1).down)}` : ''}`,
    inner: html`${cols.map((c, i) => html`${c.up ? bar(bottom ? 'in' : 'one', i, c.up, 0) : ''}${c.down ? bar('out', i, 0, -c.down) : ''}`)}
      ${mean === null ? '' : html`<i class="plot__mean" style="--y:${pc(y(mean))}"></i>`}`,
  });
}

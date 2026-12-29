// Listes longues : une page de lignes d'abord, la suite arrive avant que le doigt n'atteigne le bas. Le bouton reste
// un vrai bouton (clavier, lecteurs d'écran, navigateur sans IntersectionObserver).
import { html, fmtInt } from '../lib/text.js';
import { $$ } from './dom.js';
import { still } from './motion.js';

export const PAGE = 60;

const io = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => { for (const e of entries) if (e.isIntersecting && e.target.isConnected) e.target.click(); }, { rootMargin: '900px 0px' })
  : null;

/** Bouton « Afficher la suite » sous une liste tronquée ; l'action augmente la limite de la vue puis la repeint. */
export const moreButton = (action, shown, total) => (total > shown
  ? html`<div class="pad center" data-key="more"><button type="button" class="btn btn--secondary" data-action="${action}" data-more>Afficher la suite (${fmtInt(total - shown)})</button></div>`
  : '');

/** À appeler après chaque affichage : (ré)observe les boutons, y compris un bouton resté dans la zone. */
export function watchMore(root) {
  if (!io) return;
  for (const b of $$('[data-more]', root)) { io.unobserve(b); io.observe(b); }
}

const PEEK = 40;
const shown = new WeakMap(); // rangée de filtres → option déjà amenée à l'écran
/** À appeler après chaque affichage : dans une rangée plus large que l'écran, l'option choisie est visible en entier. */
export function showPressed(root) {
  for (const row of $$('.chips', root)) {
    const on = row.querySelector('[aria-pressed="true"]');
    if (!on || shown.get(row) === on.dataset.value) continue;
    const from = on.getBoundingClientRect().left - row.getBoundingClientRect().left, over = from + on.offsetWidth - row.clientWidth;
    const by = from < PEEK ? from - PEEK : over > -PEEK ? over + PEEK : 0; // le moins possible, en laissant dépasser la voisine
    if (by && row.scrollWidth > row.clientWidth) row.scrollBy({ left: by, behavior: shown.has(row) && !still() ? 'smooth' : 'instant' });
    shown.set(row, on.dataset.value);
  }
}

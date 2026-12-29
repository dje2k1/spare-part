// Dépôt actif : un seul pour toute l'application. L'administrateur en change depuis l'accueil, le plan ou l'administration,
// ou en tête du rail sur grand écran ; tout ce qu'il consulte, importe ou imprime ensuite concerne ce dépôt.
import { html } from '../lib/text.js';
import { actions } from './dom.js';
import { db, depot, can } from './state.js';
import { switchDepot } from './session.js';
import { refresh } from './router.js';
import { isWide } from './wide.js';

export const manySites = () => can('depot.any') && Object.keys(db().depots).length > 1;
/** L'écran propose-t-il lui-même le choix ? Pas quand le rail le montre en permanence. */
export const asksSite = () => manySites() && !isWide();

/** Liste déroulante du dépôt actif. */
export const siteSelect = (cls = '') => html`<select class="select ${cls}" data-change="site.use" aria-label="Dépôt actif">${Object.values(db().depots).map((d) => html`<option value="${d.id}" ${d.id === depot().id ? 'selected' : ''}>${d.name}</option>`)}</select>`;

export function initSite() {
  actions({
    'site.use': (el) => { switchDepot(el.value); refresh(); },
  });
}

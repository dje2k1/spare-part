// Habitudes d'une personne sur cet appareil : pièces ouvertes récemment et favoris (rien n'est partagé ni envoyé).
import { prefs, state } from './state.js';

const MAX = { recents: 12, favorites: 40 };
const read = (key) => prefs.get(key, {})[state.session?.user.id] ?? [];
function write(key, list) {
  if (state.session) prefs.set(key, { ...prefs.get(key, {}), [state.session.user.id]: list.slice(0, MAX[key]) });
}

export const recents = () => read('recents');
export const favorites = () => read('favorites');
export const isFavorite = (ean) => favorites().includes(ean);

/** Pièce ouverte : elle passe en tête des récentes. */
export function remember(ean) { write('recents', [ean, ...recents().filter((x) => x !== ean)]); }

/** @returns {boolean} true si la pièce est désormais dans les favoris */
export function toggleFavorite(ean) {
  const on = !isFavorite(ean);
  write('favorites', on ? [ean, ...favorites()] : favorites().filter((x) => x !== ean));
  return on;
}

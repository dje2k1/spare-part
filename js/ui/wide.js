// Grands écrans. À partir de 64rem (ordinateur, tablette couchée), un rail à gauche remplace la barre du bas et les fiches
// arrivent par la droite. À partir de 80rem, la fiche s'ouvre à côté de l'écran, qui reste utilisable : on parcourt une
// liste sans rien refermer. Mêmes seuils que css/wide.css.
const media = (q) => (typeof matchMedia === 'function' ? matchMedia(q) : null);
const rail = media('(min-width: 64rem)');
const beside = media('(min-width: 80rem)');

export const isWide = () => Boolean(rail?.matches);
export const hasRoom = () => Boolean(beside?.matches);

/** Prévenu quand la fenêtre franchit un de ces seuils (fenêtre redimensionnée, tablette tournée). */
export function onWidth(fn) {
  for (const m of [rail, beside]) m?.addEventListener?.('change', () => fn());
}

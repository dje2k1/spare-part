// Mise à jour sur place d'une zone de l'écran : seules les différences sont appliquées (morph.js), la saisie en cours
// est respectée (dom.js) et ce qui bouge le montre (motion.js : lignes déplacées, chiffres qui changent).
import { parse, isEditing } from './dom.js';
import { morph, syncFields } from './morph.js';
import { watch, clearGhosts } from './motion.js';
import { watchMore, showPressed } from './more.js';

/** Même usage que setHtml, pour un contenu déjà affiché : focus, défilement et texte en cours sont conservés. */
export function patchHtml(el, safe) {
  const next = parse(safe);
  clearGhosts(el);
  const play = watch(el);
  morph(el, next);
  syncFields(el, isEditing);
  watchMore(el);
  showPressed(el);
  play();
  return el;
}

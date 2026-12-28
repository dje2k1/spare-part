// Raccourcis clavier (poste fixe) : « / » ou Ctrl + K ouvre la recherche, d'où que l'on soit.
import { state } from './state.js';
import { navigate, route } from './router.js';
import { $ } from './dom.js';

/** Une touche tapée ici est de la saisie, pas un raccourci. */
export const typing = (el) => Boolean(el) && (/^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) || el.isContentEditable);

export function initKeys() {
  document.addEventListener('keydown', (e) => {
    const palette = (e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k';
    if (!palette && !(e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(document.activeElement))) return;
    if (!state.session || document.querySelector('dialog:modal')) return;
    e.preventDefault();
    if (route().name === 'search') $('#find-q')?.select(); else navigate('search');
  });
}

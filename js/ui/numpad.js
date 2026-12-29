// Pavé de comptage : de grosses touches toujours au même endroit, sans le clavier du téléphone qui cache la moitié de l'écran.
// « + » additionne ce qu'on compte en plusieurs fois (50 + 50 + 12). Le champ reste un vrai champ : clavier et douchette y
// écrivent aussi. Sur un ordinateur, le pavé s'efface devant le vrai clavier (css/work.css).
import { html, fmtInt, sumOf } from '../lib/text.js';
import { icon } from './dom.js';

/** Vrai clavier : le champ peut prendre le focus tout seul. (Au doigt, le pavé suffit.) */
export const hasKeyboard = () => matchMedia('(hover: hover) and (pointer: fine)').matches;

/** `action` : action appelée à chaque touche, avec data-digit ('0' à '9', '+' ou 'back'). */
export const numpad = (action) => html`<div class="numpad" role="group" aria-label="Pavé numérique">
  ${['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((d) => html`<button type="button" class="numpad__key" data-action="${action}" data-digit="${d}">${d}</button>`)}
  <button type="button" class="numpad__key numpad__key--fn" data-action="${action}" data-digit="+" aria-label="Ajouter un autre lot">${icon('plus')}</button>
  <button type="button" class="numpad__key" data-action="${action}" data-digit="0">0</button>
  <button type="button" class="numpad__key numpad__key--fn" data-action="${action}" data-digit="back" aria-label="Effacer le dernier chiffre">${icon('back')}</button></div>`;

/**
 * Quantité comptée : ce qui est écrit, son total s'il y a plusieurs lots, sinon l'écart avec `sys` (null : ne rien en dire),
 * et un paquet de plus d'un appui. `submit`, `type`, `add` : actions du formulaire, du champ, du paquet.
 */
export function countField({ id, article: a, text, sys = null, submit, type, add }) {
  const sum = sumOf(text), gap = sys === null || Number.isNaN(sum) ? 0 : sum - sys;
  return html`<form class="qty" data-submit="${submit}" novalidate><input class="qty__input ${text.length > 5 ? 'qty__input--long' : ''}" id="${id}" type="text" inputmode="none" autocomplete="off" value="${text}" placeholder="?" aria-label="Quantité comptée : ${a.name}" data-input="${type}" data-ean="${a.ean}">
    <output class="qty__sum num">${text.includes('+') && !Number.isNaN(sum) ? `= ${fmtInt(sum)}` : gap ? html`<span class="${gap < 0 ? 'text-red' : 'text-amber'}">${gap < 0 ? '−' : '+'}${fmtInt(Math.abs(gap))}<span class="sr-only"> par rapport au stock enregistré</span></span>` : ''}</output>
    ${a.pack > 1 ? html`<button type="button" class="qty__btn qty__btn--pack" data-action="${add}" aria-label="Ajouter un paquet de ${a.pack}"><strong class="num">+${fmtInt(a.pack)}</strong><span>paquet</span></button>` : ''}</form>`;
}

/** Un paquet de plus. */
export const addPack = (text, a) => String((sumOf(text) || 0) + a.pack);

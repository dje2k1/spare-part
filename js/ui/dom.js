// Aides DOM : sélection, injection HTML sûre, icônes, délégation d'événements.
// Aucun gestionnaire en ligne (onclick=…) : tout passe par `data-action` / `data-input` / `data-change`
// / `data-submit` / `data-enter`, ce qui permet une CSP sans 'unsafe-inline' pour les scripts.
import { SafeHtml, raw, html } from '../lib/text.js';
import { toast } from './toast.js';
import { isChanged } from './morph.js';

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const checked = (safe) => {
  if (!(safe instanceof SafeHtml)) throw new TypeError('Un SafeHtml est requis (utilisez html``)');
  return safe.value;
};

/**
 * Injecte du HTML — uniquement un `SafeHtml` (résultat de html``/raw()), jamais une chaîne brute.
 * Le champ actif est d'abord quitté (blur) : son éventuel « change » part AVANT la suppression du nœud,
 * jamais pendant (ce qui provoquerait un rendu imbriqué et une erreur DOM).
 * Pour mettre à jour un contenu déjà affiché : `patchHtml` (patch.js), qui ne touche que les différences.
 */
export function setHtml(el, safe) {
  const value = checked(safe);
  const active = document.activeElement;
  if (active && active !== el && el.contains(active) && typeof active.blur === 'function') active.blur();
  el.innerHTML = value;
  return el;
}

/** `SafeHtml` → nœuds inertes, pas encore dans la page (patch.js les compare à ce qui est affiché). */
export function parse(safe) {
  const t = document.createElement('template');
  t.innerHTML = checked(safe);
  return t.content;
}

// ── Saisies en cours ──
// Une mise à jour de l'écran ne remplace jamais ce que la personne est en train d'écrire : le champ actif, et tout
// champ de formulaire modifié mais pas encore envoyé. Un champ relié au modèle (data-input, data-change) ou dont le
// formulaire vient de partir suit, lui, la valeur du modèle.
const typed = new WeakSet();
const settled = new WeakSet();
const sent = new WeakSet(); // formulaires envoyés, sans retouche depuis
const bound = (el) => el.hasAttribute('data-input') || el.hasAttribute('data-change');
export const isEditing = (el) => typed.has(el) || (el === document.activeElement && !settled.has(el));
function trackTyping(root) {
  root.addEventListener('input', ({ target: el }) => { settled.delete(el); if (el.form) sent.delete(el.form); if (el instanceof Element && !bound(el)) typed.add(el); }, true);
  root.addEventListener('change', ({ target: el }) => { if (el instanceof Element && bound(el)) settled.add(el); }, true);
  root.addEventListener('submit', ({ target: form }) => { sent.add(form); for (const el of form.elements ?? []) { typed.delete(el); settled.add(el); } }, true);
}

/** Champs dont on garde la saisie : jamais un PIN ni une clé. */
const keepable = (form) => [...form.elements].filter((el) => el.name && el.matches('input, select, textarea') && !/^(password|file|hidden)$/.test(el.type) && el.autocomplete !== 'new-password');

/**
 * Formulaires remplis mais pas enregistrés dans `root`, avec leurs valeurs. Une recherche n'est pas une saisie à garder ; un
 * envoi refusé (message d'erreur affiché) n'a rien enregistré.
 */
export function unsent(root) {
  return $$('form[data-submit]:not([role="search"])', root).filter((form) => (!sent.has(form) || form.querySelector('[data-err]')?.textContent) && keepable(form).some(isChanged))
    .map((form) => ({ name: form.dataset.submit, values: keepable(form).filter((el) => el.type !== 'radio' || el.checked).map((el) => [el.name, el.type === 'checkbox' ? el.checked : el.value]) }));
}

/** Remet ces valeurs dans les mêmes formulaires, le premier champ rempli sous les yeux : la saisie reprend où elle en était. */
export function refill(root, forms) {
  let first = null;
  for (const { name, values } of forms) {
    const form = $(`form[data-submit="${name}"]`, root);
    for (const [key, value] of form ? values : []) {
      const el = form.elements[key]; // plusieurs boutons radio du même nom : la valeur choisit le bon
      if (el) el[value === true || value === false ? 'checked' : 'value'] = value;
    }
    for (const el of form ? keepable(form).filter(isChanged) : []) {
      if (!bound(el)) typed.add(el);
      first ??= el;
    }
  }
  first?.scrollIntoView({ block: 'center' });
}

// ── Jamais de nouveau rendu sous le doigt ──
// Modifier une quantité puis toucher aussitôt « Valider » : le « change » du champ arrive entre l'appui et
// le relâchement ; redessiner à ce moment ferait disparaître le bouton visé et perdre le geste.
let pressed = false;
const queued = new Set();
function release() {
  pressed = false;
  setTimeout(() => { const fns = [...queued]; queued.clear(); fns.forEach((fn) => fn()); }, 0);
}
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => { pressed = true; }, { capture: true, passive: true });
  for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => { if (pressed) setTimeout(release, 0); }, { capture: true, passive: true });
}
/** Exécute `fn` maintenant, ou juste après le geste en cours (une seule fois par fonction). */
export function whenReleased(fn) {
  if (pressed) queued.add(fn); else fn();
}

/** Icône du sprite : icon('scan'), icon('x', 'i--sm'). */
export const icon = (name, cls = '') => raw(`<svg class="i${cls ? ` ${cls}` : ''}" aria-hidden="true" focusable="false"><use href="#i-${name}"/></svg>`);

// ── Délégation ──
const handlers = Object.create(null);

/** Enregistre des actions : actions({ 'scan.submit': (el, event) => … }). */
export function actions(map) {
  for (const [name, fn] of Object.entries(map)) {
    if (handlers[name]) throw new Error(`Action déjà définie : ${name}`);
    handlers[name] = fn;
  }
}

/** Point de passage unique des erreurs d'actions : validation → message ; imprévu → message générique. */
export function reportError(err) {
  if (err?.isOpError) { toast(err.message, { tone: 'error' }); return; }
  console.error(err);
  (window.__errors ??= []).push(String(err?.stack || err));
  toast('Une erreur inattendue est survenue. L\'opération a été annulée.', { tone: 'error' });
}

async function dispatch(name, el, event) {
  const fn = handlers[name];
  if (!fn) { console.warn(`Action inconnue : ${name}`); return; }
  try { await fn(el, event); } catch (err) { reportError(err); }
}

export function initDelegation(root = document) {
  trackTyping(root);
  root.addEventListener('click', (e) => {
    const el = e.target instanceof Element ? e.target.closest('[data-action]') : null;
    if (!el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    if (document.activeElement && bound(document.activeElement)) settled.add(document.activeElement); // recherche terminée : une pièce est choisie
    dispatch(el.dataset.action, el, e);
  });
  root.addEventListener('input', (e) => {
    const el = e.target instanceof Element ? e.target.closest('[data-input]') : null;
    if (el) dispatch(el.dataset.input, el, e);
  });
  root.addEventListener('change', (e) => {
    const el = e.target instanceof Element ? e.target.closest('[data-change]') : null;
    if (el) dispatch(el.dataset.change, el, e);
  });
  root.addEventListener('submit', (e) => {
    const form = e.target instanceof Element ? e.target.closest('form[data-submit]') : null;
    if (form) { e.preventDefault(); dispatch(form.dataset.submit, form, e); }
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.isComposing) return;
    const el = e.target instanceof Element ? e.target.closest('[data-enter]') : null;
    if (el) { e.preventDefault(); dispatch(el.dataset.enter, el, e); }
  });
}

/**
 * Variables CSS pour un attribut style (positions d'étiquettes, barres de graphique). Seules des
 * variables `--nom` à valeur NUMÉRIQUE sont produites : aucune mise en forme arbitraire en ligne.
 */
export function cssVars(vars, unit = '') {
  return Object.entries(vars).filter(([k, v]) => /^[a-z]{1,12}$/.test(k) && Number.isFinite(v)).map(([k, v]) => `--${k}:${Math.round(v * 1000) / 1000}${unit}`).join(';');
}

/** Valeur d'un champ du formulaire `root` par son attribut name. */
export const field = (root, name) => root.querySelector(`[name="${name}"]`);
export const val = (root, name) => (field(root, name)?.value ?? '').trim();

/** Télécharge un fichier : un texte (JSON, ZPL) ou un contenu déjà prêt (classeur). */
export function download(filename, content, type = 'text/plain') {
  const url = URL.createObjectURL(content instanceof Blob ? content : new Blob([content], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export { html, raw };

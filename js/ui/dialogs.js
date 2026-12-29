// Fenêtres : feuille (fiches), modale (confirmation, PIN, saisie) et tiroir (menu), toutes basées sur
// <dialog> natif (piège de focus, Échap, arrière-plan inerte gérés par le navigateur).
//
// Historique : l'ouverture d'une feuille ajoute une entrée d'historique ; le bouton « Retour » du
// téléphone la ferme au lieu de quitter l'écran en cours.
//
// Grands écrans : la feuille arrive par la droite. S'il y a la place (wide.js), elle s'ouvre à côté de l'écran, sans le
// bloquer ni toucher à l'historique : la ligne suivante de la liste s'y affiche d'un clic.
import { html } from '../lib/text.js';
import { $, setHtml, icon, actions, whenReleased, unsent, refill } from './dom.js';
import { patchHtml } from './patch.js';
import { animate, ghostOut } from './motion.js';
import { toast, dockToasts } from './toast.js';
import { watchMore } from './more.js';
import { keypadHtml, dotsHtml, bindKeypad } from './keypad.js';
import { isWide, hasRoom, onWidth } from './wide.js';

const sheet = () => $('#sheet');
const modal = () => $('#modal');
const drawer = () => $('#drawer');

let sheetPushed = false;
let sheetOnClose = null;
let sheetClosing = [];
let sheetGen = 0; // incrémenté à chaque ouverture : un délai de fermeture ne vise que SA feuille
let sheetView = null; // feuille « vivante » : la fonction qui décrit son contenu
let sheetSpec = null; // de quoi la rouvrir telle quelle
let turning = false; // la feuille passe de « à côté » à « par-dessus » (ou l'inverse) sans se fermer pour l'application

// ── Feuille ──
/** Remplace le contenu d'une fenêtre ; un message qui s'y trouvait survit au changement. */
function fill(dlg, content) {
  dockToasts({ out: true });
  setHtml(dlg, content);
}

const sheetHtml = ({ title, body, foot }) => html`
    <div class="sheet__grab" aria-hidden="true"></div>
    <div class="sheet__head">
      <h2 class="sheet__title" id="sheet-title">${title}</h2>
      <button type="button" class="icon-btn" data-action="sheet.close" aria-label="Fermer">${icon('x')}</button>
    </div>
    <div class="sheet__body">${body}</div>
    ${foot ? html`<div class="sheet__foot">${foot}</div>` : ''}`;

/**
 * Le contenu est donné une fois (`title`, `body`, `foot`), ou par une fonction `view` qui le décrit : la feuille suit
 * alors les données pendant qu'elle est ouverte (refreshSheet), sans perdre ni défilement ni saisie.
 * @param {{title?:string, body?:import('../lib/text.js').SafeHtml, foot?:import('../lib/text.js').SafeHtml,
 *          view?:() => {title:string, body:import('../lib/text.js').SafeHtml, foot?:import('../lib/text.js').SafeHtml},
 *          enter?:()=>void, mount?:(dlg:HTMLDialogElement)=>void, onClose?:()=>void, keep?:()=>({changed?:boolean, back:()=>void}|null)}} opt
 *   `enter` prépare l'état de la feuille, une fois la précédente rangée (elle peut être remplacée sans être refermée).
 *   `keep` : ce qui a été saisi hors des champs d'un formulaire, et comment le retrouver ; null s'il n'y a plus rien à reprendre.
 */
export function openSheet(spec) {
  const { view = null, enter, mount, onClose, ...content } = spec, dlg = sheet();
  let resume = null;
  if (dlg.open) { resume = leftover(); const left = sheetOnClose; sheetOnClose = null; left?.(); }
  enter?.();
  fill(dlg, sheetHtml(view ? view() : content));
  sheetView = view;
  sheetSpec = spec;
  sheetOnClose = onClose ?? null;
  sheetGen++;
  dlg.style.removeProperty('--drag');
  if (!dlg.open) {
    dlg.classList.remove('is-full');
    show(dlg);
  } else if (isBeside()) $('#route-announcer').textContent = dlg.querySelector('.sheet__title').textContent; // le contenu change, le focus reste dans la liste
  dlg.querySelector('.sheet__body')?.scrollTo?.(0, 0);
  dockToasts();
  mount?.(dlg);
  watchMore(dlg);
  offerBack(resume);
}

/** Saisie pas encore enregistrée de la feuille qu'on quitte. @returns {(() => void)|null} de quoi la rouvrir telle quelle */
function leftover() {
  if (!sheetSpec) return null;
  const spec = sheetSpec, forms = unsent(sheet()), own = spec.keep?.();
  if (own === null || !(forms.length || own?.changed)) return null;
  return () => {
    openSheet({ ...spec, enter() { spec.enter?.(); own?.back(); } });
    refill(sheet(), forms);
  };
}
/** La même, reprise à la feuille : sa fermeture n'en proposera rien (fin de session). */
export function takeEntry() {
  const resume = leftover();
  sheetSpec = null;
  return resume;
}
/** Fermer une feuille ne pose pas de question : ce qui n'était pas enregistré se reprend d'un appui. */
export const offerBack = (resume) => { if (resume) toast('Saisie non enregistrée.', { ms: 10_000, key: 'draft', action: { label: 'Reprendre', run: resume } }); };

/** La fiche est ouverte à côté de l'écran, qui reste utilisable. */
export const isBeside = () => sheet().open && !sheet().matches(':modal');

function show(dlg) {
  const view = $('#view'), was = view.getBoundingClientRect();
  const beside = hasRoom();
  if (beside) dlg.show(); else dlg.showModal();
  document.body.classList.toggle('has-panel', beside);
  if (beside) follow(view, was);
  else if (!sheetPushed) {
    history.pushState({ sheet: true, i: history.state?.i ?? 0 }, ''); // même profondeur que l'écran qui la porte
    sheetPushed = true;
  }
}

/** L'écran fait place au panneau (ou reprend la sienne) : il glisse au lieu de sauter. */
function follow(view, was) {
  const dx = was.left - view.getBoundingClientRect().left;
  if (Math.abs(dx) > 1) animate(view, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { ms: 220 });
}

/** Fenêtre redimensionnée, tablette tournée : la fiche ouverte change de place, son contenu et la saisie en cours restent. */
function turn() {
  const dlg = sheet();
  if (!dlg.open || isBeside() === hasRoom()) return;
  turning = true;
  dlg.close();
  show(dlg);
  dockToasts();
}

/** Met à jour la feuille ouverte si elle sait se décrire (`view`). */
export function refreshSheet() {
  if (sheetView && sheet().open) whenReleased(repaintSheet);
}
const repaintSheet = () => {
  if (!sheetView || !sheet().open) return;
  const toasts = sheet().querySelector('#toasts') ? html`<div id="toasts" class="toasts" role="status" aria-live="polite" data-keep></div>` : ''; // tenu par toast.js
  patchHtml(sheet(), html`${sheetHtml(sheetView())}${toasts}`);
};

/** Ferme la feuille ; la promesse se résout une fois réellement fermée (avant de naviguer ailleurs). `drop` : sans rien proposer de reprendre. */
export function closeSheet({ drop = false } = {}) {
  const dlg = sheet();
  if (!dlg.open) return Promise.resolve();
  if (drop) sheetSpec = null;
  const gen = sheetGen;
  return new Promise((resolve) => {
    sheetClosing.push(resolve);
    if (sheetPushed && history.state?.sheet) history.back(); else shut(dlg);
    // Filet de sécurité si l'événement « popstate » n'arrive pas — sans jamais fermer une feuille rouverte entre-temps
    setTimeout(() => { if (dlg.open && gen === sheetGen) shut(dlg); }, 400);
  });
}
export const isSheetOpen = () => sheet().open;

function afterSheetClosed() {
  if (turning) { turning = false; return; }
  sheet().style.removeProperty('--drag');
  sheet().style.removeProperty('height');
  if (sheetPushed) { sheetPushed = false; if (history.state?.sheet) history.back(); }
  const resume = leftover(), cb = sheetOnClose; sheetOnClose = null; sheetView = null; sheetSpec = null;
  cb?.();
  offerBack(resume);
  const waiting = sheetClosing; sheetClosing = [];
  waiting.forEach((r) => r());
}

/** Ferme une fenêtre : elle l'est tout de suite pour l'application ; à l'écran, son image finit de sortir. */
const DOWN = { transform: 'translateY(100%)', opacity: 1 }, RIGHT = { transform: 'translateX(100%)', opacity: 1 }, FADE = { transform: 'scale(0.97)', opacity: 0 };
const exit = (id) => (id === 'modal' ? FADE : id === 'sheet' ? (isWide() ? RIGHT : DOWN) : isWide() ? FADE : RIGHT); // le menu d'un grand écran est une plaque posée sur le rail
function shut(dlg, value) {
  if (!dlg.open) return;
  dockToasts({ out: true });
  const beside = dlg.id === 'sheet' && isBeside(), to = exit(dlg.id);
  ghostOut(dlg, to, { ms: to === FADE ? 140 : 200, veil: !beside });
  const view = $('#view'), was = view.getBoundingClientRect();
  dlg.close(value);
  if (beside) { document.body.classList.remove('has-panel'); follow(view, was); }
  dockToasts();
}

/**
 * Geste sur la feuille, par la poignée ou l'en-tête (hors boutons) — le corps, lui, reste libre de défiler.
 *   vers le haut : la feuille grandit sous le doigt, jusqu'à tout l'écran ;
 *   vers le bas  : elle suit le doigt ; relâchée assez bas ou d'un geste vif, une feuille agrandie reprend sa taille,
 *                  une feuille à sa taille se ferme ;
 *   simple appui sur la poignée : agrandit ou réduit.
 */
function bindSheetDrag(dlg) {
  let g = null;
  const zone = (t) => t instanceof Element && t.closest('.sheet__grab, .sheet__head') && !t.closest('button, a, input, select, textarea, label');
  /** Pleine hauteur ou hauteur du contenu, depuis la hauteur laissée par le doigt. */
  const snap = (full) => {
    const from = dlg.offsetHeight;
    dlg.style.removeProperty('height');
    dlg.classList.toggle('is-full', full);
    const to = dlg.offsetHeight;
    if (from !== to) animate(dlg, [{ height: `${from}px` }, { height: `${to}px` }], { ms: 240 });
  };
  dlg.addEventListener('pointerdown', (e) => {
    if (!dlg.open || isWide() || e.button > 0 || !zone(e.target)) return;
    const el = e.target.closest('.sheet__grab, .sheet__head');
    g = { id: e.pointerId, y: e.clientY, t: e.timeStamp, dy: 0, h: dlg.offsetHeight, max: window.innerHeight - 8, full: dlg.classList.contains('is-full'), grab: el.classList.contains('sheet__grab') };
    el.setPointerCapture?.(e.pointerId); // capture sur la zone, pas sur la feuille : un simple appui n'est pas un clic d'arrière-plan
    dlg.classList.add('is-dragging');
  });
  dlg.addEventListener('pointermove', (e) => {
    if (!g || e.pointerId !== g.id) return;
    g.dy = e.clientY - g.y;
    if (g.dy < 0 && !g.full) { dlg.style.height = `${Math.min(g.max, g.h - g.dy)}px`; dlg.style.removeProperty('--drag'); } // grandit
    else { dlg.style.removeProperty('height'); dlg.style.setProperty('--drag', `${Math.max(0, g.dy)}px`); }
  });
  const end = (e) => {
    if (!g || e.pointerId !== g.id) return;
    const { dy, h, t, full, grab } = g;
    g = null;
    dlg.classList.remove('is-dragging');
    const speed = Math.abs(dy) / Math.max(1, e.timeStamp - t); // px/ms
    const done = e.type === 'pointerup';
    if (dy < 0 && !full) { snap(done && (dy < -48 || (dy < -16 && speed > 0.4))); return; }
    if (done && Math.abs(dy) < 4 && grab) { dlg.style.removeProperty('--drag'); snap(!full); return; }
    if (done && (dy > Math.min(160, h * 0.3) || (dy > 40 && speed > 0.6))) {
      if (full) { dlg.style.removeProperty('--drag'); snap(false); } else closeSheet();
    } else dlg.style.removeProperty('--drag');
  };
  dlg.addEventListener('pointerup', end);
  dlg.addEventListener('pointercancel', end);
}

// ── Tiroir ──
export function openDrawer(body) {
  const dlg = drawer();
  fill(dlg, body);
  if (!dlg.open) dlg.showModal();
  dockToasts();
}
export const closeDrawer = () => shut(drawer());

/** Ferme tout ce qui est transitoire (changement de route, déconnexion). */
export function closeTransient() {
  closeDrawer();
  shut(modal(), 'cancel');
  if (sheet().open) { sheetPushed = false; shut(sheet()); }
}

// ── Modale générique ──
function showModal(content) {
  const dlg = modal();
  fill(dlg, content);
  dlg.returnValue = '';
  dlg.showModal();
  dockToasts();
  return dlg;
}

/** Fenêtre vivante : `view()` décrit son contenu, `paint()` le met à jour, `close(valeur)` répond. `done` : la réponse, ou null. */
export function liveDialog(view) {
  const dlg = showModal(html`<div>${view()}</div>`), box = dlg.firstElementChild; // la zone des messages s'installe à côté
  let result = null;
  return {
    paint() { if (dlg.open) patchHtml(box, view()); },
    close(value) { result = value; shut(dlg); },
    done: new Promise((resolve) => { dlg.addEventListener('close', () => resolve(result), { once: true }); }),
  };
}

/** Confirmation. Résout true/false. */
export function confirmDialog({ title, message = '', confirmLabel = 'Confirmer', cancelLabel = 'Annuler', danger = false }) {
  return new Promise((resolve) => {
    const dlg = showModal(html`
      <h2 class="modal__title" id="modal-title">${title}</h2>
      ${message ? html`<p class="modal__text">${message}</p>` : ''}
      <div class="modal__actions">
        <button type="button" class="btn btn--secondary" data-r="no">${cancelLabel}</button>
        <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-r="yes">${confirmLabel}</button>
      </div>`);
    let result = false;
    dlg.querySelector('[data-r="yes"]').addEventListener('click', () => { result = true; shut(dlg); });
    dlg.querySelector('[data-r="no"]').addEventListener('click', () => shut(dlg));
    dlg.addEventListener('close', () => resolve(result), { once: true });
    dlg.querySelector(danger ? '[data-r="no"]' : '[data-r="yes"]').focus();
  });
}

/** Question à plusieurs réponses, l'une sous l'autre. `choices` : [{ value, label, tone? }]. Résout la valeur choisie, ou null. */
export function choiceDialog({ title, message = '', choices, cancelLabel = 'Retour' }) {
  return new Promise((resolve) => {
    const dlg = showModal(html`
      <h2 class="modal__title" id="modal-title">${title}</h2>
      ${message ? html`<p class="modal__text">${message}</p>` : ''}
      <div class="modal__choices">${choices.map((c) => html`<button type="button" class="btn btn--${c.tone ?? 'secondary'} btn--block" data-r="${c.value}">${c.label}</button>`)}
        <button type="button" class="btn btn--ghost btn--block" data-r="">${cancelLabel}</button></div>`);
    let result = null;
    for (const b of dlg.querySelectorAll('[data-r]')) b.addEventListener('click', () => { result = b.dataset.r || null; shut(dlg); });
    dlg.addEventListener('close', () => resolve(result), { once: true });
    dlg.querySelector('[data-r]').focus();
  });
}

/**
 * Saisie de PIN. `verify(pin)` renvoie une valeur truthy (succès, retournée par la promesse),
 * `{error:'…'}` ou falsy (échec). Résout null si annulé.
 */
export function pinDialog({ title, message = '', verify, expected = 0 }) {
  return new Promise((resolve) => {
    const dlg = showModal(html`
      <h2 class="modal__title" id="modal-title">${title}</h2>
      ${message ? html`<p class="modal__text modal__text--flush">${message}</p>` : ''}
      <div data-pin>${dotsHtml(expected || 4)}<p class="field__error pin-error center" data-err role="alert" aria-live="assertive"></p>${keypadHtml(expected)}</div>
      <div class="modal__actions"><button type="button" class="btn btn--secondary" data-r="no">Annuler</button></div>`);
    let result = null;
    const root = dlg.querySelector('[data-pin]');
    const err = root.querySelector('[data-err]');
    const pad = bindKeypad(root, {
      expected,
      async onSubmit(pin) {
        const r = await verify(pin);
        if (r && !r.error) { result = r; shut(dlg); return; }
        err.textContent = r?.error || 'PIN incorrect.';
        pad.fail();
      },
    });
    dlg.querySelector('[data-r="no"]').addEventListener('click', () => shut(dlg));
    dlg.addEventListener('close', () => { pad.destroy(); resolve(result); }, { once: true });
  });
}

/** Saisie d'une valeur texte. Résout la chaîne saisie, ou null. */
export function promptDialog({ title, label, value = '', type = 'text', hint = '', confirmLabel = 'Enregistrer', validate }) {
  return new Promise((resolve) => {
    const dlg = showModal(html`
      <h2 class="modal__title" id="modal-title">${title}</h2>
      <form data-form novalidate>
        <label class="field"><span class="field__label">${label}</span>
          <input class="input" name="v" type="${type}" value="${value}" autocomplete="off" autocapitalize="off" spellcheck="false"></label>
        ${hint ? html`<p class="field__hint">${hint}</p>` : ''}
        <p class="field__error" data-err role="alert"></p>
        <div class="modal__actions">
          <button type="button" class="btn btn--secondary" data-r="no">Annuler</button>
          <button type="submit" class="btn btn--primary">${confirmLabel}</button>
        </div>
      </form>`);
    let result = null;
    const form = dlg.querySelector('[data-form]');
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const v = form.elements.v.value.trim();
      const problem = validate?.(v);
      if (problem) { dlg.querySelector('[data-err]').textContent = problem; return; }
      result = v; shut(dlg);
    });
    dlg.querySelector('[data-r="no"]').addEventListener('click', () => shut(dlg));
    dlg.addEventListener('close', () => resolve(result), { once: true });
    form.elements.v.focus();
  });
}

// ── Branchements globaux (une seule fois) ──
export function initDialogs() {
  sheet().addEventListener('close', afterSheetClosed);
  bindSheetDrag(sheet());
  // Clic sur l'arrière-plan = fermeture
  for (const dlg of [sheet(), drawer()]) {
    dlg.addEventListener('click', (e) => { if (e.target === dlg && !isBeside()) (dlg === sheet() ? closeSheet() : closeDrawer()); });
  }
  // Fiche à côté de l'écran : le navigateur ne la ferme pas lui-même avec Échap
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.defaultPrevented || !isBeside() || document.querySelector('dialog:modal')) return;
    e.preventDefault(); // la recherche en cours reste écrite
    closeSheet();
  });
  onWidth(turn);
  modal().addEventListener('click', (e) => { if (e.target === modal()) shut(modal()); });
  for (const dlg of [sheet(), modal(), drawer()]) dlg.addEventListener('close', () => dockToasts()); // fermée par Échap
  // Retour système : ferme la feuille ouverte
  window.addEventListener('popstate', () => {
    if (sheet().open && !history.state?.sheet) { sheetPushed = false; shut(sheet()); }
  });
  actions({
    'sheet.close': () => closeSheet(),
    'drawer.close': () => closeDrawer(),
  });
}

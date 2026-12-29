// Routeur à base de hash (#/articles?f=alert) : le bouton « Retour » du navigateur/téléphone fonctionne,
// les écrans sont partageables (liens profonds) et l'état est restauré au rechargement.
import { $, $$, setHtml, whenReleased } from './dom.js';
import { patchHtml } from './patch.js';
import { watchMore, showPressed } from './more.js';
import { leaving, slideFrom, still } from './motion.js';
import { state, can } from './state.js';
import { closeTransient } from './dialogs.js';
import { toast } from './toast.js';
import { enterSection } from './look.js';
import { keepAwake } from './awake.js';

/**
 * Un écran. `redirect` : autre adresse à ouvrir à la place ('' : aucune). `again` : son onglet, touché alors qu'il est déjà
 * ouvert. `awake` : l'écran du téléphone reste allumé. `mount` est aussi appelé à chaque mise à jour (r.via === 'update').
 * @type {Record<string, {title:string|((r:object)=>string), nav?:string, back?:boolean|(()=>boolean), perm?:string, awake?:boolean, redirect?:(r:object)=>string, again?:()=>void, render:(r:object)=>import('../lib/text.js').SafeHtml, mount?:(root:HTMLElement,r:object)=>void, unmount?:()=>void, refresh?:'render'|'none'}>}
 */
const routes = Object.create(null);
let current = null;
let currentDef = null;

export const defineRoutes = (map) => Object.assign(routes, map);

const decode = (part) => { try { return decodeURIComponent(part); } catch { return part; } }; // lien abîmé : pris tel quel
export function parseHash(hash = location.hash) {
  const m = /^#\/([a-z-]*)(?:\/([^?]*))?(?:\?(.*))?$/.exec(hash);
  return { name: m?.[1] || 'home', rest: (m?.[2] || '').split('/').filter(Boolean).map(decode), params: new URLSearchParams(m?.[3] || '') };
}
/** Adresse d'un écran que cette personne peut ouvrir. */
export function canOpen(hash) {
  const def = hash.startsWith('#/') && routes[parseHash(hash).name];
  return Boolean(def) && (!def.perm || can(def.perm));
}

export const route = () => current ?? parseHash();

let shownTo = () => {};
/** Prévenu à chaque changement d'écran ou d'adresse (le rail des grands écrans y déplace son repère). */
export const onScreen = (fn) => { shownTo = fn; };

let lastHash = null;
const depth = () => (Number.isInteger(history.state?.i) ? history.state.i : 0);
/** Défilement de chaque écran quitté, par profondeur : « Retour » ramène là où l'on était. */
const scrolls = new Map();
let shown = 0; // profondeur de l'écran affiché

/** navigate('articles', { params: { f: 'alert' } }) ou navigate('scan/out'). */
export function navigate(path, { params, replace = false } = {}) {
  const search = params ? new URLSearchParams(params).toString() : '';
  go(`#/${path}${search ? `?${search}` : ''}`, { replace });
}

function go(hash, { replace = false } = {}) {
  if (location.hash === hash) { render({ keepScroll: true }); return; }
  if (replace) history.replaceState({ i: depth() }, '', hash);
  else if (history.state?.sheet) history.replaceState({ i: depth() + 1 }, '', hash); // depuis une fiche : l'écran prend sa place dans l'historique
  else history.pushState({ i: depth() + 1 }, '', hash); // profondeur d'écran : permet un « Retour » fiable
  render();
}

/** Navigation principale : barre du bas, ou rail des grands écrans. */
const TABS = '.tabbar, .rail';

/** Lien touché : sa plaque voyage jusqu'à l'en-tête de l'écran suivant ; un onglet ne donne pas de direction. */
let origin = null;
function onLink(e) {
  if (e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || !state.session) return;
  const a = e.target instanceof Element ? e.target.closest('a[href^="#/"]') : null;
  if (!a) return;
  e.preventDefault();
  const hash = a.getAttribute('href');
  if (a.closest(TABS) && (hash === location.hash || (currentDef?.again && routes[parseHash(hash).name] === currentDef))) {
    window.scrollTo({ top: 0, behavior: still() ? 'auto' : 'smooth' });
    currentDef?.again?.();
    return;
  }
  origin = a;
  try { go(hash); } finally { origin = null; }
}

/** Annonce l'écran affiché aux lecteurs d'écran (la page ne se recharge pas : rien ne le signalerait sinon). */
function announce(text) {
  const el = $('#route-announcer');
  if (!el) return;
  el.textContent = '';
  requestAnimationFrame(() => { el.textContent = text; });
}

function paintChrome(def, r) {
  const title = typeof def.title === 'function' ? def.title(r) : def.title;
  const top = $('#topbar-title');
  if (def.brand) { top.textContent = 'MODE'; top.className = 'topbar__title topbar__brand'; }
  else { top.textContent = title; top.className = `topbar__title${title.length > 17 ? ' topbar__title--long' : ''}`; }
  document.title = def.brand ? 'MODE — Gestion de Stock' : `${title} · MODE Stock`;
  $('#btn-back').hidden = !(typeof def.back === 'function' ? def.back() : def.back);
  const was = $('.tabbar__btn[aria-current]');
  $$('[data-nav]').forEach((a) => (a.dataset.nav === (def.nav ?? r.name) ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  const now = $('.tabbar__btn[aria-current]');
  if (was && now && was !== now) slideFrom(now, was.getBoundingClientRect(), { pseudo: '::before', scale: false });
}

let rendering = false;
let again = false;
// Plusieurs demandes dans le même geste (opération, fermeture d'une fiche, message) : un seul rendu.
let asked = false;
const refreshLater = () => {
  if (asked) return;
  asked = true;
  queueMicrotask(() => { asked = false; render({ keepScroll: true }); });
};

/** Rend la route courante. `keepScroll` : mise à jour sur place (données modifiées). `resume` : l'écran reprend là où il en était. */
export function render({ keepScroll = false, resume = false } = {}) {
  if (!state.session) return;
  // Un rendu déclenché PENDANT un rendu (changement de champ au moment du remplacement) est rejoué après
  if (rendering) { again = true; return; }
  try {
    rendering = true;
    renderNow({ keepScroll, resume });
  } finally {
    rendering = false;
  }
  if (again) { again = false; whenReleased(refreshLater); }
}

function renderNow({ keepScroll, resume }) {
  let r = parseHash();
  let def = routes[r.name];
  const elsewhere = def?.redirect?.(r);
  if (elsewhere) {
    history.replaceState(history.state, '', `#/${elsewhere}${r.params.size ? `?${r.params}` : ''}`);
    r = parseHash();
    def = routes[r.name];
  }
  lastHash = location.hash;
  if (!def) { navigate('home', { replace: true }); return; }
  if (def.perm && !can(def.perm)) { toast('Accès réservé à un rôle supérieur.', { tone: 'error' }); navigate('home', { replace: true }); return; }
  const sameRoute = current && current.name === r.name && currentDef === def;
  if (sameRoute && keepScroll && def.refresh === 'none') { current = r; return; }
  const root = $('#view');
  const update = Boolean(sameRoute && keepScroll);
  const from = current;
  const dir = update ? 0 : resume ? -1 : Math.sign(depth() - shown);
  const land = update ? null : leaving(root, origin, { back: dir < 0, hash: from ? hashOf(from) : '' });
  if (!update) {
    if (from) scrolls.set(shown, window.scrollY);
    currentDef?.unmount?.();
    if (!sameRoute) closeTransient();
  }
  r.via = update ? 'update' : dir < 0 ? 'back' : 'new'; // une vue peut repartir de zéro, ou reprendre où l'on en était
  current = r; currentDef = def;
  if (!update) shown = depth();
  enterSection(r.name, r.rest, r.params);
  document.body.dataset.route = r.name;
  paintChrome(def, r);
  if (update) patchHtml(root, def.render(r));
  else {
    announce(def.brand ? 'Accueil' : (typeof def.title === 'function' ? def.title(r) : def.title));
    setHtml(root, def.render(r));
  }
  def.mount?.(root, r);
  keepAwake(Boolean(def.awake));
  document.body.classList.toggle('no-tabbar', def.nav === null);
  $('.topbar')?.classList.toggle('has-hero', Boolean(root.querySelector('.page-head, .hero')));
  if (!update) {
    window.scrollTo(0, dir < 0 ? scrolls.get(shown) ?? 0 : 0);
    ((dir < 0 ? null : root.querySelector('[data-autofocus]')) ?? root).focus({ preventScroll: true });
    const tab = origin?.closest(TABS) || !from;
    markEntering(root, land(root) ? 'fly' : tab ? 'tab' : dir < 0 ? 'back' : dir > 0 ? 'forward' : 'tab');
    watchMore(root);
    showPressed(root);
    shownTo();
  }
  syncTopbar();
}

/** Adresse d'un écran telle qu'écrite dans les liens (pour retrouver la plaque dont on vient). */
const hashOf = (r) => `#/${[r.name, ...r.rest.map(encodeURIComponent)].join('/')}${r.params.size ? `?${r.params}` : ''}`;

// Animations d'arrivée : uniquement en entrant sur un écran (pas lors d'une mise à jour des données).
let enterTimer = null;
function markEntering(root, how) {
  clearTimeout(enterTimer);
  root.classList.remove('is-entering');
  root.dataset.arrive = how;
  void root.offsetWidth; // relance l'animation même si la classe était déjà là
  root.classList.add('is-entering');
  enterTimer = setTimeout(() => root.classList.remove('is-entering'), 950);
}

// Barre du haut : ombre au défilement ; titre affiché une fois l'en-tête coloré de la page dépassé.
let ticking = false;
function syncTopbar() {
  ticking = false;
  const bar = $('.topbar');
  if (!bar) return;
  const hero = $('#view')?.querySelector('.page-head, .hero');
  const limit = bar.getBoundingClientRect().bottom + 4;
  bar.classList.toggle('is-scrolled', hero ? hero.getBoundingClientRect().bottom < limit + 24 : window.scrollY > 4);
  bar.classList.toggle('is-over', window.scrollY > 4); // grand écran : barre neutre, un filet dès que la page passe dessous
}
if (typeof window !== 'undefined') {
  window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(syncTopbar); } }, { passive: true });
}

/** Mise à jour sur place après une modification des données (différée si un geste est en cours). */
export const refresh = () => whenReleased(refreshLater);

/** Met à jour l'URL sans re-rendre l'écran (ex. changement de mode dans le scan). */
export function replaceHash(path) {
  history.replaceState(history.state, '', `#/${path}`);
  lastHash = location.hash;
  if (current) current = parseHash();
  shownTo();
}

/** Retour d'un écran ; à défaut d'historique interne, retour à l'accueil. */
export function back() {
  if (depth() > 0) history.back(); else navigate('home', { replace: true });
}

let left = 0; // défilement de l'écran affiché quand la session s'est arrêtée
/** `resume` : même personne, session seulement verrouillée ; l'écran se retrouve comme par « Retour ». */
export function startRouter({ resume = false } = {}) {
  const sync = () => {
    if (!state.session || location.hash === lastHash) return; // écran de connexion : l'adresse demandée attend (session.js)
    if (!history.state) history.replaceState({ i: shown + 1 }, ''); // adresse changée à la main : un écran de plus, dont on revient
    render();
  };
  shown = depth();
  scrolls.clear();
  if (resume) scrolls.set(shown, left);
  if (!startRouter.bound) {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
    document.addEventListener('click', onLink);
    window.addEventListener('hashchange', sync);
    window.addEventListener('popstate', sync);
    startRouter.bound = true;
  }
  render({ resume });
}

/** Chaque écran range d'abord ce qu'il a en cours. */
export function stopRouter() {
  left = window.scrollY;
  currentDef?.unmount?.();
  keepAwake(false);
  current = null; currentDef = null;
}


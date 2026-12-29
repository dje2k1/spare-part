// Session utilisateur : connexion, déconnexion, verrouillage après inactivité, bandeaux d'état, pastilles.
import { state, store, run, depot, db, prefs, resetScreens } from './state.js';
import { recordAuth } from '../core/ops.js';
import { isIdle } from '../core/auth.js';
import { incomingParcels } from '../core/queries.js';
import { atelierOrders, centralQueue, purchaseOverview } from '../core/planning.js';
import { plural } from '../lib/text.js';
import { $, html, icon } from './dom.js';
import { patchHtml } from './patch.js';
import { openDoors } from './motion.js';
import { startRouter, stopRouter, canOpen } from './router.js';
import { closeTransient, takeEntry, offerBack } from './dialogs.js';
import { alone } from './buying.js';
import { maybeShowBriefing } from './briefing.js';
import { toast, clearToasts, dismissToast } from './toast.js';
import { serverLogout, paint as paintSync } from './sync-ui.js';
import { paintRail } from './rail.js';
import { onReturn } from './presence.js';

let lastActivity = Date.now();
let idleTimer = null;
let warned = false;
let onLogout = () => {};
export const setLogoutHandler = (fn) => { onLogout = fn; };

/** Marque une activité (touche, toucher, scan) pour repousser le verrouillage. Trop tard, au réveil de l'appareil : il se verrouille d'abord. */
export function touch() {
  if (idleTimer && checkIdle()) return;
  lastActivity = Date.now();
  warned = false;
}

const PEOPLE = 6;
/** Personnes déjà connectées sur cet appareil, la dernière d'abord (identifiants). */
export const knownPeople = () => { const list = prefs.get('people', []); return Array.isArray(list) ? list : []; };

const limitMs = () => (db()?.meta.settings.sessionMinutes ?? 0) * 60_000;

function armIdle() {
  disarmIdle();
  touch();
  idleTimer = setInterval(() => checkIdle(), 5000);
}
function disarmIdle() { if (idleTimer) clearInterval(idleTimer); idleTimer = null; }

/** Verrouille après l'inactivité permise, prévient juste avant. `ask` : la personne revient à l'instant, elle est devant l'écran. */
function checkIdle({ ask = false } = {}) {
  const limit = limitMs(), idle = Date.now() - lastActivity;
  if (!limit) return false;
  if (isIdle(lastActivity, Date.now(), limit)) { endSession('Session verrouillée après une période d\'inactivité.', { userId: state.session.user.id, ask }); return true; }
  if (!warned && limit - idle <= 30_000) {
    warned = true;
    toast('Verrouillage dans 30 s', { ms: 12_000, action: { label: 'Rester connecté', run: touch } });
  }
  return false;
}
onReturn(() => { if (idleTimer) checkIdle({ ask: true }); });

for (const ev of ['pointerdown', 'keydown', 'touchstart']) document.addEventListener(ev, touch, { passive: true, capture: true });

// ── Là où l'on en était ──
// La même personne revient à l'écran qu'elle a laissé : session verrouillée, application refermée par le téléphone, page
// rechargée. Un raccourci de l'icône ou un lien, lui, ouvre son écran dès la connexion.
const AWAY_MS = 2 * 3600_000; // au-delà, c'est une nouvelle visite : elle commence à l'accueil
let locked = null; // session verrouillée sur cette page : { user, depot, back } ; `back` rouvre la fiche qu'elle remplissait

/** Retient l'écran affiché, à chaque changement d'écran. */
export function rememberPlace() {
  if (state.session) prefs.set('place', { user: state.session.user.id, depot: state.session.depotId, hash: location.hash, at: Date.now() });
}

/** Écran où commencer. `again` : celui que cette personne a laissé. */
function startAt(user, depotId) {
  const asked = history.state ? '' : location.hash, last = prefs.get('place', {}); // une adresse sans état ne vient pas de l'application
  if (canOpen(asked)) return { hash: asked };
  const mine = last.user === user.id && last.depot === depotId && Date.now() - last.at < AWAY_MS;
  return mine && canOpen(String(last.hash)) ? { hash: last.hash, again: true } : { hash: '#/home' };
}

/** `key` : reconnue par l'appareil (Face ID, empreinte), sans taper son PIN. */
export function startSession(user, depotId, { key = false } = {}) {
  state.session = { user: { id: user.id, name: user.name, role: user.role, depotId: user.depotId }, depotId, loginAt: Date.now() };
  if (!state.serverMode) run(recordAuth, { kind: key ? 'key-login' : 'login' }); // en mode serveur, la connexion est journalisée par le serveur
  if (!key) prefs.set('pins', prefs.get('pins', 0) + 1); // PIN tapés ici : voir unlock.js, `unlockOffer`
  prefs.set('lastDepot', depotId);
  prefs.set('people', [user.id, ...knownPeople().filter((id) => id !== user.id)].slice(0, PEOPLE));
  $('#login').hidden = true;
  $('#app').hidden = false;
  const held = locked?.user === user.id && locked.depot === depotId ? locked : null, { hash, again = false } = startAt(user, depotId);
  locked = null;
  if (!held) resetScreens(); // ni les filtres, ni les brouillons de la personne d'avant
  history.replaceState({ i: 0 }, '', hash);
  updateChrome();
  startRouter({ resume: Boolean(held) && again });
  armIdle();
  openDoors().then(() => {
    if (!state.session) return;
    if (held?.back && again) held.back();
    else if (held?.back) offerBack(held.back);
    else if (hash === '#/home') maybeShowBriefing();
  });
  try { navigator.storage?.persist?.(); } catch { /* non supporté */ }
}

/**
 * Ferme la session. `replaceDb` : base à installer (restauration, passage en production) — elle l'est
 * APRÈS avoir détaché la session, sinon l'écouteur du store reverrait une session dont le compte a disparu.
 * `userId` : compte proposé directement à la reconnexion (inactivité, session du serveur expirée) ; elle retrouvera son écran.
 * `forget` : déconnexion volontaire (mode serveur : le vérificateur de PIN hors ligne de ce compte est effacé).
 * `ask` : la personne est devant l'écran, Face ID ou l'empreinte peut lui être demandé tout de suite.
 */
export function endSession(message = '', { replaceDb = null, userId = null, forget = false, ask = false } = {}) {
  if (!state.session) return;
  const { user, depotId } = state.session, back = takeEntry();
  locked = userId === user.id ? { user: user.id, depot: depotId, back } : null;
  if (locked) rememberPlace(); else prefs.set('place', null);
  stopRouter(); // tant que la session est là : l'écran enregistre ce qu'il a en cours
  if (state.serverMode) serverLogout({ forget, userId: state.session.user.id }); // saisies envoyées, puis session serveur fermée (et journalisée)
  else if (!replaceDb) try { run(recordAuth, { kind: 'logout' }); } catch { /* base indisponible : on déconnecte quand même */ }
  state.session = null; // avant tout remplacement : les écouteurs du store (revalidation) ne doivent plus voir de session
  if (replaceDb) store.replace(replaceDb);
  closeTransient();
  clearToasts();
  disarmIdle();
  badge(0);
  $('#app').hidden = true;
  history.replaceState(null, '', location.pathname + location.search);
  onLogout(message, { userId, ask });
}

/** Dépôt actif (administrateur : changement de dépôt sans se reconnecter). */
export function switchDepot(depotId) {
  if (!db().depots[depotId]) return;
  state.session.depotId = depotId;
  prefs.set('lastDepot', depotId);
  rememberPlace();
  dismissToast('draft'); // une saisie s'enregistre dans le dépôt où elle a commencé
  updateChrome();
}

// ── Pastilles et bandeaux ──
export function updateChrome() {
  if (!state.session || !db()) return;
  const d = depot();
  const chip = $('#depot-chip');
  chip.hidden = Object.keys(db().depots).length < 2;
  chip.textContent = d.code || d.name;
  chip.title = d.name;
  // Pastille « Commandes » : ce qui attend une action dans ce dépôt
  const central = d.kind === 'central', solo = alone();
  const n = central ? centralQueue(db(), d.id).toPrepare.length : (solo ? purchaseOverview(db(), d.id).late : atelierOrders(db(), d.id).toReceive).length + incomingParcels(db(), d.id);
  const count = $('#orders-count');
  count.hidden = n === 0;
  count.textContent = String(n);
  badge(n);
  count.setAttribute('aria-label', central ? `${plural(n, 'commande')} à préparer` : solo ? `${plural(n, 'livraison')} en retard ou à réceptionner` : `${plural(n, 'livraison')} à réceptionner`);
  $('#net-dot').hidden = state.online || state.serverMode; // mode serveur : le bouton de synchronisation indique l'état
  if (state.serverMode) paintSync();
  paintRail();
  updateBanners();
}

let badged = null;
/** Même nombre sur l'icône de l'application installée (ordinateur ; iPhone et iPad si les notifications sont permises). */
function badge(n) {
  if (n === badged || !navigator.setAppBadge) return;
  badged = n;
  (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => { /* application non installée, ou refus */ });
}

const banners = new Map();
/** Affiche un bandeau persistant. `action` : { label, run } */
export function setBanner(id, { tone = 'warn', text, action }) { banners.set(id, { tone, text, action }); updateBanners(); }
export function clearBanner(id) { if (banners.delete(id)) updateBanners(); }

const bannerActions = new Map();
function updateBanners() {
  const host = $('#banners');
  if (!host) return;
  bannerActions.clear();
  const cls = { warn: '', info: 'banner--info', error: 'banner--error', ok: 'banner--ok' };
  patchHtml(host, html`${[...banners.entries()].map(([id, b]) => {
    if (b.action) bannerActions.set(id, b.action.run);
    return html`<div class="banner ${cls[b.tone] ?? ''}" data-key="${id}" role="${b.tone === 'error' ? 'alert' : 'status'}">${icon(b.tone === 'info' ? 'info' : 'alert', 'i--sm')}<span class="banner__text">${b.text}</span>${b.action ? html`<button type="button" class="btn" data-action="banner.run" data-id="${id}">${b.action.label}</button>` : ''}</div>`;
  })}`);
}
export const runBanner = (id) => bannerActions.get(id)?.();

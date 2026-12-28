// Accueil de l'application : première installation (démo / vide / restauration) puis connexion en 3 temps — dépôt, profil,
// PIN. L'appareil retient qui s'en sert : une seule personne, elle n'a que son PIN à taper ; plusieurs, un appui sur son nom.
import { html, fold } from '../../lib/text.js';
import { $, icon, actions, val } from '../dom.js';
import { patchHtml } from '../patch.js';
import { animate, still } from '../motion.js';
import { store, lockout, prefs, db, state } from '../state.js';
import { verifyPin, pinPolicy, upgradeLegacyPins } from '../../core/auth.js';
import { buildDemoDb, buildFreshDb } from '../../core/seed.js';
import { ROLES } from '../../core/config.js';
import { keypadHtml, dotsHtml, bindKeypad } from '../keypad.js';
import { hasKeyboard } from '../numpad.js';
import { startSession, knownPeople } from '../session.js';
import { keyOf, prepare, unlock, unlockWith, unlockIcon } from '../unlock.js';
import { onReturn } from '../presence.js';
import { toast } from '../toast.js';
import { feedback } from '../feedback.js';
import { directory, fetchDirectory, orgCode, serverLogin } from '../sync-ui.js';
import { avatar } from '../components.js';
import { setAccent, depotHue } from '../look.js';

// `ask` : la personne attendue vient d'arriver devant l'écran, Face ID ou l'empreinte lui est demandé sans qu'elle ait à toucher
const L = { step: 'depot', depotId: null, userId: null, message: '', filter: '', shown: null, ask: false };
const DEPTH = { setup: 1, user: 1, pin: 2 }; // profondeur de l'étape : on avance vers la gauche, on revient vers la droite

/** Dépôts et comptes proposés à la connexion : base locale (autonome) ou annuaire du serveur. */
function source() {
  if (state.serverMode) {
    const d = directory();
    return d ? { depots: d.depots, users: d.users, demoPins: d.demoPins } : null;
  }
  const x = db();
  return x ? { depots: Object.values(x.depots), users: Object.values(x.users), demoPins: x.meta.demo ? x.meta.demoPins : null } : null;
}
const depotOf = (id) => source()?.depots.find((d) => d.id === id);
const userOf = (id) => source()?.users.find((u) => u.id === id);
const pinLen = (u) => u?.pin?.len || u?.pinLen || 0;
const SHEET = 'cubic-bezier(0.32, 0.72, 0, 1)';
let pad = null;
let countdown = null;
let asking = null; // demande de reconnaissance en cours (AbortController)

/** Personnes qui se sont déjà connectées sur cet appareil, la dernière d'abord. */
const known = () => knownPeople().map(userOf).filter(Boolean);

const stopTimers = () => { asking?.abort(); asking = null; pad?.destroy(); pad = null; if (countdown) clearInterval(countdown); countdown = null; };

const logo = html`<header class="login__brand"><div class="login__sign"><h1 class="login__logo">MODE</h1></div><p>Atelier — Gestion de stock</p></header>`;

/**
 * Point d'entrée : choisit l'écran selon l'état de la base (ou de l'annuaire en mode serveur).
 * `userId` : compte à reconnecter directement (inactivité, session du serveur expirée). `ask` : voir `L`.
 */
export function showLogin(message = '', { userId = null, ask = false } = {}) {
  stopTimers();
  const from = $('#boot .boot__logo')?.getBoundingClientRect(); // au démarrage, la plaque glisse du centre à sa place
  $('#boot')?.remove();
  $('#app').hidden = true;
  const root = $('#login');
  root.hidden = false;
  document.body.classList.add('no-tabbar');
  setAccent('brand');
  Object.assign(L, { message, filter: '', shown: null, ask });
  if (state.serverMode) showServerLogin(userId);
  else if (store.isEmpty) { L.step = 'welcome'; paint(); } else chooseStart(userId);
  arrive(from);
}

/** Première apparition : la plaque vient du centre de l'écran de démarrage, le panneau monte du bas. */
function arrive(from) {
  const plate = $('.login__logo'), to = plate?.getBoundingClientRect();
  if (from?.width && to?.width) animate(plate, [{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px)` }, { transform: 'none' }], { ms: 320 });
  if (from) for (const [pseudo, frames] of [['::before', [{ transform: 'scaleX(0)' }, { transform: 'none' }]], ['::after', [{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }]]]) animate($('.login__sign'), frames, { ms: 320, delay: 160, pseudo });
  animate($('.login__panel'), [{ transform: 'translateY(100%)' }, { transform: 'none' }], { ms: 320, easing: SHEET });
}

/** Étape de départ : le PIN de la personne attendue, le choix du profil sur un appareil déjà utilisé, sinon le dépôt. */
function chooseStart(userId = null) {
  const { depots, users } = source(), last = prefs.get('lastDepot'), only = [known(), users].find((list) => list.length === 1);
  L.depotId = depotOf(last) ? last : depots[0].id;
  const u = userOf(userId) ?? only?.[0];
  if (u) pick(u); else Object.assign(L, { userId: null, step: depots.length > 1 && !depotOf(last) ? 'depot' : 'user' });
  paint();
}
/** Une personne se connecte à son dépôt ; un administrateur, à celui qui est choisi. */
const pick = (u) => Object.assign(L, { userId: u.id, depotId: u.role === 'admin' && depotOf(L.depotId) ? L.depotId : u.depotId, step: 'pin' });

// ── Mode serveur : code d'accès (une fois par appareil), annuaire, connexion vérifiée par le serveur ──
async function showServerLogin(userId) {
  if (!orgCode()) { L.step = 'org'; return paint(); }
  const cached = source();
  if (cached?.depots.length) chooseStart(userId);
  else { L.step = 'loading'; paint(); }
  try {
    const r = await fetchDirectory();
    if (!r.ok) {
      if (r.status === 403) { L.step = 'org'; L.message = 'Le code d\'accès a changé : saisissez le nouveau code.'; paint(); }
      else if (!cached) { L.step = 'unreachable'; L.message = r.error; paint(); }
      return;
    }
    if (!r.directory.depots.length) { L.step = 'unreachable'; L.message = 'Aucun dépôt sur le serveur.'; return paint(); }
    if (!cached?.depots.length) chooseStart(userId);
    else if (!$('#login:not([hidden])')) return;
    else if (L.step === 'pin' ? !userOf(L.userId) : !depotOf(L.depotId)) chooseStart(); // compte ou dépôt supprimé entre-temps
    else if (L.step === 'depot' || L.step === 'user') paint();
  } catch {
    if (!cached?.depots.length) { L.step = 'unreachable'; L.message = ''; paint(); }
  }
}

function orgStep() {
  return html`
    <form class="stack" data-submit="login.org" novalidate>
      <h2 class="login__h" tabindex="-1">Code d'accès</h2>
      <p class="muted">Saisissez le code d'accès de votre entreprise, fourni par votre responsable. Il n'est demandé qu'une fois sur cet appareil.</p>
      <label class="field"><span class="field__label">Code d'accès</span><input class="input input--mono" name="org" required maxlength="64" autocomplete="off" autocapitalize="characters" spellcheck="false" data-autofocus></label>
      <p class="field__error" data-err role="alert"></p>
      <button type="submit" class="btn btn--primary btn--block">Continuer</button>
    </form>`;
}

const loadingStep = () => html`<div class="stack center"><span class="spinner" role="status" aria-label="Connexion au serveur"></span><p class="muted">Connexion au serveur…</p></div>`;

function unreachableStep() {
  return html`
    <div class="stack">
      <div class="banner banner--error" role="alert">${icon('cloud-off', 'i--sm')}<span class="banner__text">${L.message || 'Serveur injoignable.'}</span></div>
      <p class="muted">La première connexion de cet appareil nécessite le réseau. Vérifiez le Wi-Fi ou les données mobiles, puis réessayez.</p>
      <button type="button" class="btn btn--primary btn--block" data-action="login.retry">Réessayer</button>
    </div>`;
}

const serverFoot = () => (state.serverMode ? html`<p class="login__note"><button type="button" class="btn btn--text" data-action="sync.forget">Oublier cet appareil</button></p>` : '');

const STEPS = { welcome, setup, depot: depotStep, user: userStep, pin: pinStep, org: orgStep, loading: loadingStep, unreachable: unreachableStep };

/** Affiche l'étape. Le panneau reste en place et prend sa nouvelle hauteur ; son contenu arrive du côté où l'on va. */
function paint() {
  stopTimers();
  const root = $('#login'), was = root.querySelector('.login__panel')?.offsetHeight, from = L.shown, key = `${L.step}-${L.step === 'pin' ? L.userId : ''}`;
  patchHtml(root, html`<div class="login__in">${logo}<div class="login__panel">
    ${L.message && L.step !== 'unreachable' ? html`<p class="banner banner--info" role="status" data-key="message">${L.message}</p>` : ''}
    <div class="login__step" data-key="${key}">${STEPS[L.step]()}</div></div></div>`);
  L.shown = { key, depth: DEPTH[L.step] ?? 0 };
  if (L.step === 'pin') mountPin(root);
  if (L.ask && L.step === 'pin') recognise({ auto: true });
  L.ask = false;
  if (from?.key === key) return;
  root.scrollTop = 0;
  const panel = root.querySelector('.login__panel'), step = root.querySelector('.login__step');
  (step.querySelector('[data-autofocus]') ?? step.querySelector('.login__h'))?.focus({ preventScroll: true });
  if (!from || still()) return;
  if (was && getComputedStyle(panel).borderBottomLeftRadius === '0px') animate(panel, [{ transform: `translateY(${panel.offsetHeight - was}px)` }, { transform: 'none' }], { ms: 260, easing: SHEET }); // panneau posé au bas de l'écran
  animate(step, [{ opacity: 0, transform: `translateX(${L.shown.depth < from.depth ? -28 : 28}px)` }, { opacity: 1, transform: 'none' }], { ms: 220 });
}

// ── Première installation ──
function welcome() {
  return html`
    <div class="stack">
      ${store.status.recovered ? html`<div class="card card--gold"><strong>Données illisibles.</strong> Une copie de sauvegarde a été conservée sur cet appareil. Vous pouvez restaurer un fichier de sauvegarde ou démarrer à neuf.</div>` : ''}
      <h2 class="login__h" tabindex="-1">Bienvenue</h2>
      <p class="muted">Le stock de votre atelier dans la poche : chaque pièce, sa place, et ce qu'il faut racheter.</p>
      <button type="button" class="btn btn--primary btn--block" data-action="login.setup">${icon('plus')}Démarrer mon atelier</button>
      <button type="button" class="btn btn--secondary btn--block" data-action="login.demo">Essayer la démonstration</button>
      <label class="btn btn--ghost btn--block" for="restore-file">${icon('upload')}Restaurer une sauvegarde</label>
      <input type="file" id="restore-file" class="sr-only" accept="application/json,.json" data-change="login.restore">
      <p class="login__note">Les données restent sur cet appareil. Pensez à exporter régulièrement une sauvegarde.</p>
    </div>`;
}

function setup() {
  return html`
    <form class="stack" data-submit="login.create" novalidate>
      <h2 class="login__h" tabindex="-1">Votre atelier</h2>
      <label class="field"><span class="field__label">Nom du dépôt</span><input class="input" name="depot" required maxlength="60" placeholder="Atelier Paris" autocomplete="off" data-autofocus></label>
      <label class="field"><span class="field__label">Code (facultatif)</span><input class="input" name="code" maxlength="10" placeholder="DEP-01" autocomplete="off" autocapitalize="characters"></label>
      <label class="field"><span class="field__label">Administrateur</span><input class="input" name="admin" required maxlength="60" placeholder="Prénom Nom" autocomplete="off"></label>
      <label class="field"><span class="field__label">PIN de l'administrateur (6 à 8 chiffres)</span><input class="input input--mono" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="new-password" required></label>
      <label class="field"><span class="field__label">Confirmer le PIN</span><input class="input input--mono" name="pin2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="new-password" required></label>
      <p class="field__error" data-err role="alert"></p>
      <button type="submit" class="btn btn--primary btn--block">Créer et continuer</button>
      <button type="button" class="btn btn--ghost btn--block" data-action="login.back">Retour</button>
    </form>`;
}

// ── Connexion ──
function depotStep() {
  return html`
    <div class="stack">
      <h2 class="login__h" tabindex="-1">Où travaillez-vous ?</h2>
      <ul class="login__list login__list--line">${source().depots.map((d) => html`<li><button type="button" class="login__choice" data-action="login.depot" data-id="${d.id}">
        <span class="login__ico ${depotHue(d)}" aria-hidden="true">${icon(d.kind === 'central' ? 'store' : 'pin')}</span>
        <span class="login__choice-main"><strong>${d.name}</strong><span class="muted">${d.location || d.code}</span></span>${icon('chevron')}</button></li>`)}</ul>
      ${serverFoot()}
    </div>`;
}

const RANK = ['admin', 'manager', 'operator'];
/** Qui peut se connecter ici : d'abord les personnes connues de l'appareil (même d'un autre dépôt), puis celles du dépôt. */
function people() {
  const here = known(), ids = new Set(here.map((u) => u.id));
  return [...here, ...source().users.filter((u) => !ids.has(u.id) && (u.depotId === L.depotId || u.role === 'admin'))
    .sort((a, b) => RANK.indexOf(a.role) - RANK.indexOf(b.role) || a.name.localeCompare(b.name, 'fr'))];
}

const FILTER_FROM = 9; // au-delà de 8 profils, un champ filtre la liste (sites de plusieurs dizaines de personnes)

function userStep() {
  const all = people(), filter = all.length >= FILTER_FROM, words = filter ? fold(L.filter).split(/\s+/).filter(Boolean) : [];
  const list = all.filter((u) => words.every((w) => fold(u.name).includes(w)));
  return html`
    <div class="stack">
      <header><h2 class="login__h" tabindex="-1">Qui êtes-vous ?</h2>
        <p class="login__where"><span class="muted">${depotOf(L.depotId).name}</span>${source().depots.length > 1 ? html`<button type="button" class="btn btn--text" data-action="login.back">Changer de dépôt</button>` : ''}</p></header>
      ${filter ? html`<label class="searchbar searchbar--flat">${icon('search')}<input class="input" type="search" placeholder="Votre nom" aria-label="Rechercher votre nom" autocomplete="off" autocapitalize="words" spellcheck="false" value="${L.filter}" data-input="login.filter" ${hasKeyboard() ? 'data-autofocus' : ''}></label>` : ''}
      ${list.length ? '' : html`<p class="muted center">Aucun profil ne correspond.</p>`}
      <ul class="login__list">${list.map((u) => html`<li data-key="${u.id}"><button type="button" class="login__choice" data-action="login.user" data-id="${u.id}">
        ${avatar(u.name)}
        <span class="login__choice-main"><strong>${u.name}</strong><span class="muted">${ROLES[u.role].label}${u.role !== 'admin' && u.depotId !== L.depotId ? ` · ${depotOf(u.depotId)?.name ?? ''}` : ''}</span></span>${icon('chevron')}</button></li>`)}</ul>
      ${serverFoot()}
    </div>`;
}

function pinStep() {
  const u = userOf(L.userId), demo = source().demoPins?.find((p) => p.name === u.name), key = keyOf(u.id), len = pinLen(u);
  return html`
    <div class="login__pin">
      <div class="login__who">${avatar(u.name)}<div><h2 tabindex="-1" class="login__h">${u.name}</h2><p class="muted">${depotOf(L.depotId)?.name ?? ''}</p></div></div>
      <div data-pin>
        ${dotsHtml(len || 4)}
        <p class="field__error pin-error center" data-err role="alert" aria-live="assertive"></p>
        ${keypadHtml(len, key ? html`<button type="button" class="keypad__key keypad__key--go" data-key="unlock" data-action="login.unlock" aria-label="Ouvrir avec ${unlockWith}">${icon(unlockIcon)}</button>` : undefined)}
      </div>
      ${key && !len ? html`<button type="button" class="btn btn--secondary btn--block login__back" data-action="login.unlock">${icon(unlockIcon)}Ouvrir avec ${unlockWith}</button>` : ''}
      ${demo ? html`<p class="login__demo">Démonstration : son PIN est <strong class="num">${demo.pin}</strong></p>` : ''}
      ${source().users.length > 1 ? html`<button type="button" class="btn btn--ghost btn--block login__back" data-action="login.back">Ce n'est pas moi</button>` : ''}
    </div>`;
}

function lockText(ms) {
  const s = Math.ceil(ms / 1000);
  return `Trop d'essais. Réessayez dans ${s >= 60 ? `${Math.ceil(s / 60)} min` : `${s} s`}.`;
}

/** Personne reconnue : sa session s'ouvre. */
function enter({ user, depotId, online }, opts) {
  stopTimers();
  feedback('ok');
  startSession(user, depotId, opts);
  if (!online) toast('Hors ligne : vous travaillez sur la copie de l\'appareil. Vos saisies partiront au retour du réseau.', { ms: 6000 });
}

/** Face ID ou empreinte. `auto` : la personne n'a rien touché, donc rien à lui dire si elle préfère taper son PIN. */
async function recognise({ auto = false } = {}) {
  if (asking || !keyOf(L.userId)) return;
  const ctrl = asking = new AbortController(), box = $('#login [data-pin]'), say = (text) => { box.querySelector('[data-err]').textContent = text; };
  say('');
  const r = await unlock(L.userId, L.depotId, { signal: ctrl.signal, seen: () => { say('Connexion…'); box.querySelector('.pin-dots').classList.add('is-busy'); } });
  if (ctrl.signal.aborted) return; // PIN tapé ou autre personne choisie entre-temps
  asking = null;
  if (r.ok) { enter(r, { key: true }); return; }
  if (r.code === 'org') { L.step = 'org'; L.message = r.error; paint(); return; }
  if (r.code === 'key') { L.message = r.error; paint(); return; } // sa touche quitte le clavier
  box.querySelector('.pin-dots').classList.remove('is-busy');
  if (auto && !r.error) return;
  feedback('error');
  say(r.error || 'Non reconnu. Réessayez ou tapez votre PIN.');
}

function mountPin(root) {
  const u = userOf(L.userId);
  const box = root.querySelector('[data-pin]');
  const err = box.querySelector('[data-err]');
  const paintLock = () => {
    const st = lockout.status(u.id);
    err.textContent = st.locked ? lockText(st.remainingMs) : (err.dataset.msg || '');
    if (!st.locked && countdown) { clearInterval(countdown); countdown = null; err.textContent = ''; }
    return st.locked;
  };
  if (keyOf(u.id)) prepare();
  pad = bindKeypad(box, {
    expected: pinLen(u),
    async onSubmit(pin) {
      if (state.serverMode) return serverPin(pin);
      if (paintLock()) { pad.fail(); return; }
      if (await verifyPin(u.pin, pin)) {
        lockout.success(u.id);
        enter({ user: u, depotId: L.depotId, online: true });
        return;
      }
      const r = lockout.fail(u.id);
      feedback('error');
      err.dataset.msg = 'PIN incorrect.';
      err.textContent = r.remainingMs ? lockText(r.remainingMs) : 'PIN incorrect.';
      pad.fail();
      if (r.remainingMs && !countdown) countdown = setInterval(paintLock, 1000);
    },
  });
  if (paintLock() && !countdown) countdown = setInterval(paintLock, 1000);

  /** Mode serveur : PIN vérifié par le serveur (verrouillage géré par lui), ou hors ligne sur cet appareil. */
  async function serverPin(pin) {
    err.dataset.msg = '';
    err.textContent = 'Vérification…';
    const r = await serverLogin(u, pin, L.depotId);
    if (r.ok) { enter(r); return; }
    feedback('error');
    if (r.code === 'org') { L.step = 'org'; L.message = r.error; paint(); return; }
    err.textContent = r.retryMs ? lockText(r.retryMs) : r.error;
    pad.fail();
  }
}

async function finishInstall(newDb) {
  await upgradeLegacyPins(newDb);
  store.replace(newDb);
  showLogin();
}

export function initLogin() {
  onReturn(() => { if (L.step === 'pin' && !$('#login').hidden) recognise({ auto: true }); });
  actions({
    'login.unlock': () => { recognise(); },
    'login.depot': (el) => { Object.assign(L, { depotId: el.dataset.id, step: 'user', message: '', filter: '' }); paint(); },
    'login.user': (el) => { pick(userOf(el.dataset.id)); L.message = ''; L.ask = true; paint(); },
    'login.filter': (el) => { L.filter = el.value; paint(); },
    async 'login.org'(form) {
      const err = form.querySelector('[data-err]');
      const code = val(form, 'org');
      if (code.length < 4) { err.textContent = 'Code d\'accès incomplet.'; return; }
      const btn = form.querySelector('[type=submit]');
      err.textContent = '';
      btn.disabled = true;
      btn.textContent = 'Vérification…';
      try {
        const r = await fetchDirectory(code);
        if (!r.ok) { err.textContent = r.status === 403 ? 'Code d\'accès incorrect.' : r.error; return; }
        L.message = '';
        chooseStart();
      } catch { err.textContent = 'Serveur injoignable : vérifiez la connexion réseau.'; } finally { btn.disabled = false; btn.textContent = 'Continuer'; }
    },
    'login.retry': () => showServerLogin(null),
    'login.back': () => {
      L.message = '';
      if (L.step === 'pin') L.step = 'user';
      else if (L.step === 'user' && source().depots.length > 1) L.step = 'depot';
      else if (L.step === 'setup') L.step = 'welcome';
      paint();
    },
    'login.setup': () => { L.step = 'setup'; paint(); },
    async 'login.demo'(el) {
      el.disabled = true;
      await finishInstall(await buildDemoDb(new Date()));
      toast('Données de démonstration chargées.', { tone: 'ok' });
    },
    async 'login.create'(form) {
      const err = form.querySelector('[data-err]');
      const fail = (m) => { err.textContent = m; };
      const depotName = val(form, 'depot'), adminName = val(form, 'admin'), pin = val(form, 'pin');
      if (!depotName || !adminName) return fail('Renseignez le nom du dépôt et de l\'administrateur.');
      const policy = pinPolicy(pin, { role: 'admin' });
      if (!policy.ok) return fail(policy.reason);
      if (pin !== val(form, 'pin2')) return fail('Les deux PIN ne correspondent pas.');
      form.querySelector('[type=submit]').disabled = true;
      store.replace(await buildFreshDb(new Date(), { adminName, pin, depotName, depotCode: val(form, 'code') }));
      const [admin] = Object.values(db().users); // le PIN vient d'être choisi et confirmé : inutile de le redemander
      startSession(admin, admin.depotId);
      toast('Votre atelier est prêt.', { tone: 'ok' });
    },
    async 'login.restore'(input) {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const { db: restored } = store.importBackup(await file.text());
        await finishInstall(restored);
        toast('Sauvegarde restaurée.', { tone: 'ok' });
      } catch (e) { toast(e.message, { tone: 'error' }); }
      input.value = '';
    },
  });
}


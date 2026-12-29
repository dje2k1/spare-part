// Messages. Construits avec textContent (jamais innerHTML) : sûrs par construction.
// Un message est un ticket : il arrive par le bas, pousse les précédents, et s'écarte d'un glissement du doigt. Réussi, il est
// poinçonné ; « Annuler » est sa souche, qui se détache.
import { typo } from '../lib/text.js';
import { animate } from './motion.js';

const MAX = 3;

/**
 * Une fenêtre modale recouvre la page et la rend inerte : tant qu'elle est ouverte, les messages s'affichent en elle
 * (« Annuler » reste à portée). Appelé à chaque message, et à l'ouverture comme à la fermeture d'une fenêtre.
 */
export function dockToasts({ out = false } = {}) {
  const host = document.getElementById('toasts');
  const home = (out ? null : ['modal', 'drawer', 'sheet'].map((id) => document.getElementById(id)).find((d) => d?.matches(':modal'))) ?? document.body;
  if (!host || host.parentElement === home) return;
  const foot = home.querySelector(':scope > .drawer__foot'); // menu : au-dessus de « Se déconnecter », jamais dessus
  if (foot) foot.before(host); else home.append(host);
}

/** Applique un changement à la pile ; les notifications restantes glissent jusqu'à leur nouvelle place. */
function reflow(host, change) {
  const before = [...host.children].map((el) => [el, el.getBoundingClientRect().top]);
  change();
  for (const [el, top] of before) {
    const dy = el.isConnected ? top - el.getBoundingClientRect().top : 0;
    if (Math.abs(dy) > 1) animate(el, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { ms: 200 });
  }
}

const keyed = new Map(); // clé → fermeture du message affiché
const shown = new Set(); // fermetures de tous les messages affichés

/** Fin de session : les messages d'une personne, et leur « Annuler », ne restent pas pour la suivante. */
export const clearToasts = () => { for (const close of [...shown]) close(); };

/** Referme le message affiché sous cette clé. */
export const dismissToast = (key) => keyed.get(key)?.();

/**
 * @param {string} message
 * @param {{tone?:'info'|'ok'|'error', ms?:number, key?:string, action?:{label:string, run:()=>void}}} [opt]
 *   `key` : ce message prend la place du précédent de même clé (gestes enchaînés : un seul « Annuler », le dernier)
 * @returns {() => void} fonction de fermeture
 */
export function toast(message, { tone = 'info', ms, key = '', action } = {}) {
  const host = document.getElementById('toasts');
  if (!host) return () => {};
  dockToasts();
  const el = document.createElement('div');
  el.className = `toast${tone === 'error' ? ' toast--error' : tone === 'ok' ? ' toast--ok' : ''}`;
  if (tone === 'error') el.setAttribute('role', 'alert');
  const body = document.createElement('span'), text = document.createElement('span');
  body.className = 'toast__body';
  text.className = 'toast__text';
  text.textContent = typo(message);
  body.append(text);
  el.append(body);

  let timer;
  let gone = false;
  const close = (dx = 0, stub = null) => {
    clearTimeout(timer);
    if (gone) return;
    gone = true;
    shown.delete(close);
    if (keyed.get(key) === close) keyed.delete(key);
    const remove = () => reflow(host, () => el.remove());
    const from = el.style.transform || 'none';
    if (stub) animate(stub, [{ transform: 'none' }, { transform: 'translate(10px, 16px) rotate(9deg)' }], { ms: 200, fill: 'forwards' });
    const out = stub ? animate(el, [{ opacity: 1 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }], { ms: 200, fill: 'forwards' }) : animate(el, [{ transform: from, opacity: 1 }, { transform: dx ? `translateX(${Math.sign(dx) * 120}%)` : `translateY(${host.getBoundingClientRect().top < innerHeight / 2 ? -10 : 10}px)`, opacity: 0 }], { ms: dx ? 180 : 140, fill: 'forwards' });
    if (out) out.finished.then(remove, remove); else remove();
  };
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'toast__action'; b.textContent = action.label;
    b.addEventListener('click', () => { close(0, b); action.run(); });
    el.append(b);
  }
  shown.add(close);
  const last = keyed.get(key);
  if (key) keyed.set(key, close);
  last?.();
  reflow(host, () => {
    host.append(el);
    while (host.children.length > MAX) host.firstElementChild.remove();
  });
  const duration = ms ?? (action ? 8000 : tone === 'error' ? 5500 : 2800);
  // Onglet ou application en arrière-plan : le délai repart au retour, le message n'est pas manqué
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => { if (document.hidden) document.addEventListener('visibilitychange', arm, { once: true }); else close(); }, duration); };
  el.addEventListener('pointerenter', () => clearTimeout(timer));
  el.addEventListener('pointerleave', () => { if (!drag) arm(); });
  let drag = null;
  el.addEventListener('pointerdown', (e) => { if (e.isPrimary && !(e.target instanceof HTMLButtonElement)) { drag = { x: e.clientX, t: e.timeStamp, dx: 0 }; el.setPointerCapture?.(e.pointerId); } });
  el.addEventListener('pointermove', (e) => { if (drag) { drag.dx = e.clientX - drag.x; el.style.transform = `translateX(${drag.dx}px)`; } });
  const drop = (e) => {
    if (!drag) return;
    const { dx, t } = drag;
    drag = null;
    if (e.type === 'pointerup' && (Math.abs(dx) > 90 || (Math.abs(dx) > 24 && Math.abs(dx) / Math.max(1, e.timeStamp - t) > 0.4))) { close(dx); return; }
    el.style.removeProperty('transform');
    if (Math.abs(dx) > 1) animate(el, [{ transform: `translateX(${dx}px)` }, { transform: 'none' }], { ms: 180 });
    arm();
  };
  el.addEventListener('pointerup', drop);
  el.addEventListener('pointercancel', drop);
  arm();
  return () => close();
}

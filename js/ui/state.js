// État partagé de l'interface : stockage, session, préférences. (L'état métier vit dans le store.)
import { createStore } from '../core/store.js';
import { createLockout, can as canRole } from '../core/auth.js';
import { KEYS } from '../core/config.js';
import { OPS, opName } from '../core/registry.js';
import { reorderList } from '../core/queries.js';
import { countPlan } from '../core/work.js';

/** localStorage si disponible, sinon mémoire (navigation privée stricte) — l'application reste utilisable. */
function pickStorage() {
  try {
    const k = '__mode_probe__';
    localStorage.setItem(k, '1'); localStorage.removeItem(k);
    return localStorage;
  } catch {
    const m = new Map();
    return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, volatile: true };
  }
}

export const storage = pickStorage();
export const store = createStore({ storage });
export const lockout = createLockout({ storage, key: KEYS.lock });

/**
 * @type {{session: null|{user:{id:string,name:string,role:string,depotId:string}, depotId:string, loginAt:number},
 *         online:boolean, serverMode:boolean}}
 * `serverMode` : l'application est servie par le serveur de synchronisation (sinon : autonome, données locales).
 */
/** `shown` : pièce dont la fiche est ouverte à côté de l'écran (repérée dans les listes). */
export const state = { session: null, shown: null, online: typeof navigator === 'undefined' ? true : navigator.onLine, serverMode: false };

export const db = () => store.db;
export const depot = () => store.db.depots[state.session.depotId];
export const can = (permission) => Boolean(state.session) && canRole(state.session.user.role, permission);

/** Contexte passé aux opérations métier. */
export const ctx = () => ({ user: { ...state.session.user }, depotId: state.session.depotId, now: new Date() });

// Mode serveur : un moteur de synchronisation prend en charge l'exécution (anticipée sur l'appareil,
// puis confirmée par le serveur). Sans serveur : exécution locale transactionnelle.
let engine = null;
export const setEngine = (e) => { engine = e; };
export const syncEngine = () => engine;

/**
 * Exécute une opération métier (fonction du registre, voir core/registry.js) pour l'utilisateur courant.
 * Le résultat est disponible immédiatement, y compris hors ligne en mode serveur.
 */
export function run(op, params) {
  const name = opName(op);
  if (engine) return engine.submit(name, params, ctx());
  return store.run((d) => OPS[name](d, ctx(), params));
}

/** Simulation sans rien enregistrer (aperçu d'un import, contrôle avant validation). */
export function preview(op, params) {
  return OPS[opName(op)](structuredClone(store.db), ctx(), params);
}

// ── Requêtes mémorisées ──
const memo = new Map();
let memoKey = '';
/**
 * Résultat d'une requête coûteuse, gardé tant que la base, le dépôt et la minute ne changent pas : un écran affiché
 * plusieurs fois de suite (recherche, filtre, retour) ne recalcule rien. L'appelant ne modifie pas ce qu'il reçoit.
 * @template T @param {string} name nom ET paramètres @param {() => T} fn @returns {T}
 */
export function cached(name, fn) {
  const key = `${store.version}|${state.session?.user.id ?? ''}|${state.session?.depotId ?? ''}|${Math.floor(Date.now() / 60_000)}`;
  if (key !== memoKey) { memo.clear(); memoKey = key; }
  if (!memo.has(name)) memo.set(name, fn());
  return memo.get(name);
}

/** Ce que l'accueil, le menu et les écrans concernés demandent chacun : pièces à commander, pièces à vérifier aujourd'hui. */
export const toOrder = () => cached('to-order', () => reorderList(db(), depot().id, { withDraft: true }));
export const countToday = () => cached('count:0', () => countPlan(db(), depot().id));

// ── Écrans : ce que chacun y a choisi ──
const screens = [];
/**
 * État d'un écran : filtres, onglet, sélection, brouillon. Il reste d'une visite à l'autre, mais pas d'une personne à l'autre.
 * @template T @param {() => T} blank @returns {T}
 */
export function screenState(blank) {
  const s = blank();
  screens.push(() => Object.assign(s, blank()));
  return s;
}
export const resetScreens = () => { for (const reset of screens) reset(); };

// ── Préférences d'appareil (thème, son, dernier dépôt…) ──
const readPrefs = () => { try { return JSON.parse(storage.getItem(KEYS.prefs)) || {}; } catch { return {}; } };
const DEVICE_PREFS = ['theme', 'sound', 'printer', 'scanMode', 'scanLot', 'export']; // réglages de l'appareil, pas des personnes
export const prefs = {
  get: (key, fallback) => readPrefs()[key] ?? fallback,
  set(key, value) {
    const p = readPrefs();
    p[key] = value;
    try { storage.setItem(KEYS.prefs, JSON.stringify(p)); } catch { /* quota : préférence non conservée */ }
  },
  /** Oublie qui s'est servi de l'appareil et ce qu'il y a fait (dernier dépôt, pièces récentes, vérifications en cours…). */
  forgetPeople() {
    const p = readPrefs();
    try { storage.setItem(KEYS.prefs, JSON.stringify(Object.fromEntries(DEVICE_PREFS.filter((k) => k in p).map((k) => [k, p[k]])))); } catch { /* ignoré */ }
  },
};

/** Thème clair / sombre / automatique. (La couleur de la barre d'état suit la section : voir look.js.) */
export function applyTheme(theme = prefs.get('theme', 'auto')) {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') root.dataset.theme = theme; else delete root.dataset.theme;
}

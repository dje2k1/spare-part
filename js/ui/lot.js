// Scan « en lot » : les pièces lues l'une après l'autre, validées d'un seul geste. La liste est gardée sur l'appareil, par
// personne, dépôt et type d'opération : un téléphone verrouillé ou une page rechargée ne la perd pas.
import { prefs, state } from './state.js';
import { LIMITS } from '../core/config.js';

const KEEP_MS = 7 * 86_400_000; // une liste oubliée ne resurgit pas des semaines plus tard
const EMPTY = Object.freeze({ lines: [], reason: '', toDepotId: '' });
const keyOf = (type) => `${state.session.user.id}|${state.session.depotId}|${type}`;
const fresh = () => Object.fromEntries(Object.entries(prefs.get('lots', {})).filter(([, l]) => Date.now() - l.at < KEEP_MS));

/** @returns {{lines: {ean: string, qty: number}[], reason: string, toDepotId: string}} la dernière pièce lue en tête */
export const lotOf = (type) => ({ ...EMPTY, ...fresh()[keyOf(type)] });

/** Remplace la liste ; sans ligne, elle est oubliée. */
export function saveLot(type, lot) {
  const all = fresh();
  if (lot.lines.length) all[keyOf(type)] = { ...lot, at: Date.now() }; else delete all[keyOf(type)];
  prefs.set('lots', all);
}

/** Ajoute `qty` d'une pièce, qui passe en tête. @returns {number} quantité au total (0 : liste pleine) */
export function addToLot(type, ean, qty = 1) {
  const lot = lotOf(type);
  const was = lot.lines.find((l) => l.ean === ean);
  if (!was && lot.lines.length >= LIMITS.batchLines) return 0;
  const total = Math.min(LIMITS.maxQty, (was?.qty ?? 0) + qty);
  saveLot(type, { ...lot, lines: [{ ean, qty: total }, ...lot.lines.filter((l) => l.ean !== ean)] });
  return total;
}

/** Change la quantité d'une ligne sans la déplacer ; 0 la retire. */
export function setLotQty(type, ean, qty) {
  const lot = lotOf(type);
  saveLot(type, { ...lot, lines: lot.lines.map((l) => (l.ean === ean ? { ean, qty: Math.min(LIMITS.maxQty, Math.max(0, qty)) } : l)).filter((l) => l.qty) });
}

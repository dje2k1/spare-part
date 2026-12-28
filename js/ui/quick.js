// Gestes rapides communs à plusieurs écrans : mouvement immédiat, panier, comptage d'une pièce. Rien à confirmer avant ;
// un message avec « Annuler » après.
import { fmtInt, toInt } from '../lib/text.js';
import { db, depot, run } from './state.js';
import { reportError } from './dom.js';
import { moveStock, undoMovement } from '../core/ops.js';
import { undoBatch, countStock } from '../core/ops-work.js';
import { setDraftLines } from '../core/ops-orders.js';
import { draftFor } from '../core/planning.js';
import { stockOf, articleLocations, locCode } from '../core/queries.js';
import { promptDialog } from './dialogs.js';
import { navigate } from './router.js';
import { feedback } from './feedback.js';
import { toast } from './toast.js';

const signed = (n) => `${n > 0 ? '+' : '−'}${fmtInt(Math.abs(n))}`;

/** Message de réussite avec « Annuler ». `undo` : opération inverse ; `key` : remplace le message précédent du même sujet. */
export function doneWithUndo(message, undo, { after = 'Opération annulée.', key = '' } = {}) {
  feedback('ok');
  toast(message, { tone: 'ok', key, action: { label: 'Annuler', run() {
    try { undo(); feedback('ok'); toast(after); } catch (e) { reportError(e); }
  } } });
}

/** Annulation d'un mouvement groupé (sortie, prélèvement d'une réparation…). */
export const undoGroup = (batchId) => () => run(undoBatch, { batchId });

/** Entrée ou sortie immédiate d'une pièce. */
export function quickMove({ type, ean, qty, reason = '' }) {
  const r = run(moveStock, { type, ean, qty, reason });
  doneWithUndo(`${signed(type === 'in' ? qty : -qty)} × ${db().articles[ean].name} · stock ${fmtInt(r.stock)}`, () => run(undoMovement, { historyId: r.historyId }));
  return r;
}

/** Quantité d'une pièce déjà au panier de l'atelier. */
export const inCart = (ean) => draftFor(db(), depot().id)?.lines.find((l) => l.ean === ean)?.qty ?? 0;

/** Ajoute des pièces au panier de l'atelier (quantités en plus de ce qui s'y trouve). `lines` : [{ ean, qty }] */
export function addToCart(lines) {
  const before = lines.map((l) => ({ ean: l.ean, qty: inCart(l.ean) }));
  run(setDraftLines, { lines: lines.map((l, i) => ({ ean: l.ean, qty: before[i].qty + l.qty })) });
  feedback('ok');
  const what = lines.length === 1 ? `${db().articles[lines[0].ean].name} : ${fmtInt(before[0].qty + lines[0].qty)}` : `${lines.length} pièces`;
  toast(`${what} au panier.`, { tone: 'ok', key: 'cart', action: { label: 'Voir', run: () => navigate('order') } });
}

/** « Combien en reste-t-il ? » : vérifie le stock d'une pièce. @returns {Promise<object|null>} résultat du comptage */
export async function askCount(ean) {
  const a = db().articles[ean];
  const sys = stockOf(db(), depot().id, ean);
  const loc = articleLocations(db(), ean, depot().id)[0];
  const typed = await promptDialog({
    title: 'Combien en reste-t-il ?', label: a.name, value: String(sys), type: 'number', confirmLabel: 'Valider',
    hint: `${loc ? `${locCode(loc)} · l` : 'L'}e stock indique ${fmtInt(sys)}. Corrigez si ce n'est pas ce que vous comptez.`,
    validate: (v) => (toInt(v) >= 0 ? '' : 'Saisissez un nombre entier.'),
  });
  return typed === null ? null : recordCount(ean, toInt(typed), sys);
}

/** Enregistre un comptage et dit ce qu'il a changé. `quiet` : pas de message quand le stock était juste. */
export function recordCount(ean, real, sys, { quiet = false } = {}) {
  const r = run(countStock, { ean, real, sys });
  feedback('ok');
  if (r.gap || !quiet) toast(!r.gap ? `Stock confirmé : ${fmtInt(r.stock)}.` : r.settled ? `Stock corrigé : ${fmtInt(r.stock)} (${signed(r.gap)}).`
    : `Écart signalé au responsable : ${fmtInt(real)} comptés, ${fmtInt(sys)} attendus.`, { tone: 'ok' });
  return r;
}

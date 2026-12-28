// Registre des opérations : nom stable ↔ fonction. Le NOM est ce qui circule entre un appareil et le serveur
// (file d'attente hors ligne, journal du serveur) : ne jamais renommer une entrée existante.
// Toute opération a la forme `(db, ctx, params)` où `params` est un objet sérialisable en JSON.
import * as stock from './ops.js';
import * as orders from './ops-orders.js';
import * as work from './ops-work.js';
import { importCatalogue, importSuggestedParts } from './ops-import.js';

/** Import du catalogue : `{ rows, dryRun?, applyStock?, applyPlaces?, makeCodes?, makeSuppliers? }`. */
export const importCatalogueOp = (db, ctx, p) => importCatalogue(db, ctx, p?.rows, { dryRun: p?.dryRun === true, applyStock: p?.applyStock === true, applyPlaces: p?.applyPlaces === true, makeCodes: p?.makeCodes === true, makeSuppliers: p?.makeSuppliers === true });
/** Pièces suggérées par l'analyse photo : `{ parts }`. */
export const importSuggestedPartsOp = (db, ctx, p) => importSuggestedParts(db, ctx, p?.parts);

export const OPS = Object.freeze({
  recordAuth: stock.recordAuth,
  moveStock: stock.moveStock,
  undoMovement: stock.undoMovement,
  adjustStock: stock.adjustStock,
  commitInventory: stock.commitInventory,
  createTransfer: stock.createTransfer,
  receiveTransfer: stock.receiveTransfer,
  cancelTransfer: stock.cancelTransfer,
  refuseTransfer: stock.refuseTransfer,
  upsertArticle: stock.upsertArticle,
  deleteArticle: stock.deleteArticle,
  setArticleLocation: stock.setArticleLocation,
  removeArticleLocation: stock.removeArticleLocation,
  saveLocation: stock.saveLocation,
  deleteLocation: stock.deleteLocation,
  saveDepot: stock.saveDepot,
  deleteDepot: stock.deleteDepot,
  saveUser: stock.saveUser,
  deleteUser: stock.deleteUser,
  changeOwnPin: stock.changeOwnPin,
  updateSettings: stock.updateSettings,
  importCatalogue: importCatalogueOp,
  importSuggestedParts: importSuggestedPartsOp,
  saveSupplier: orders.saveSupplier,
  deleteSupplier: orders.deleteSupplier,
  setLevels: orders.setLevels,
  setDraftLines: orders.setDraftLines,
  submitOrder: orders.submitOrder,
  discardDraft: orders.discardDraft,
  cancelOrder: orders.cancelOrder,
  claimOrder: orders.claimOrder,
  releaseOrder: orders.releaseOrder,
  shipOrder: orders.shipOrder,
  receiveOrder: orders.receiveOrder,
  savePurchaseDraft: orders.savePurchaseDraft,
  deletePurchaseDraft: orders.deletePurchaseDraft,
  sendPurchase: orders.sendPurchase,
  receivePurchase: orders.receivePurchase,
  closePurchase: orders.closePurchase,
  recallOrder: orders.recallOrder,
  setPurchaseLines: orders.setPurchaseLines,
  recallPurchase: orders.recallPurchase,
  assignSupplier: orders.assignSupplier,
  moveBatch: work.moveBatch,
  undoBatch: work.undoBatch,
  saveKit: work.saveKit,
  deleteKit: work.deleteKit,
  saveJob: work.saveJob,
  takeForJob: work.takeForJob,
  returnFromJob: work.returnFromJob,
  closeJob: work.closeJob,
  cancelJob: work.cancelJob,
  reopenJob: work.reopenJob,
  linkEquivalent: work.linkEquivalent,
  unlinkEquivalent: work.unlinkEquivalent,
  createParcel: stock.createParcel,
  settleParcel: stock.settleParcel,
  countStock: work.countStock,
  settleCount: work.settleCount,
  saveLocations: stock.saveLocations,
  dropLocations: stock.dropLocations,
});

const NAMES = new Map(Object.entries(OPS).map(([name, fn]) => [fn, name]));

/** Nom d'une opération à partir de sa fonction (erreur de programmation si elle n'est pas enregistrée). */
export function opName(fn) {
  const name = NAMES.get(fn);
  if (!name) throw new Error(`Opération non enregistrée dans registry.js : ${fn?.name || fn}`);
  return name;
}

export const isOpName = (name) => typeof name === 'string' && Object.hasOwn(OPS, name);

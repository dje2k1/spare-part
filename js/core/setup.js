// Mise en service d'une base neuve, puis sa sauvegarde : ce qu'il reste à faire, pour l'administrateur.
import { stockOf, daysSince, buysDirect } from './queries.js';

/**
 * Étapes de la mise en service, dans l'ordre : { key, done, icon, title, text, to }. Une étape est faite dès que la base le
 * montre (une pièce existe, un emplacement est créé…) : rien à cocher à la main.
 */
export function setupSteps(db, depotId) {
  const count = (o) => Object.keys(o).length;
  const depot = db.depots[depotId], central = depot?.kind === 'central';
  return [
    ...(central ? [{ key: 'depots', done: count(db.depots) > 1, icon: 'store', title: 'Ajouter les ateliers', text: 'Chacun commande ensuite ses pièces à l\'entrepôt.', to: 'admin?s=depots' }] : []),
    { key: 'places', done: count(db.locations) > 0, icon: 'pin', title: 'Créer les emplacements', text: 'Un rack entier en une fois : allées et étagères comprises.', to: 'admin?s=locations' },
    ...(depot && buysDirect(db, depot) ? [{ key: 'suppliers', done: count(db.suppliers) > 0, icon: 'truck', title: 'Enregistrer les fournisseurs', text: 'Leur délai de livraison sert à calculer les seuils.', to: 'suppliers' }] : []),
    { key: 'catalogue', done: count(db.articles) > 0, icon: 'upload', title: 'Importer le catalogue', text: 'Depuis Excel, avec les quantités et les emplacements.', to: 'admin?s=import' },
    { key: 'stock', done: Object.keys(db.articles).some((ean) => stockOf(db, depotId, ean) > 0), icon: 'clipboard', title: 'Compter le stock de départ', text: 'Inventaire guidé, ou quantités reprises du fichier.', to: 'inventory' },
    { key: 'users', done: count(db.users) > 1, icon: 'users', title: 'Créer les comptes de l\'équipe', text: 'Chacun son PIN : l\'historique dit qui a fait quoi.', to: 'admin?s=users' },
  ];
}

const BACKUP_DAYS = 7, BACKUP_CHANGES = 30;
/** Sauvegarde d'une base tenue par un seul appareil : âge de la dernière, modifications depuis, et s'il est temps d'en refaire une. */
export function backupState(db, now = new Date()) {
  const { lastBackupAt: at, lastBackupRev, rev, createdAt, demo } = db.meta;
  const changes = rev - lastBackupRev;
  const days = daysSince(at ?? createdAt, now);
  return { at, days, changes, due: !demo && changes >= BACKUP_CHANGES && days >= BACKUP_DAYS };
}

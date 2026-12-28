// Destinations de l'application, filtrées selon le rôle et le type de dépôt : une seule liste pour le menu « Plus », la
// recherche et le rail des grands écrans.
import { db, depot, can, cached } from './state.js';
import { incomingParcels } from '../core/queries.js';
import { direct } from './buying.js';
import { aiReady } from './ai.js';
import { openJobs, countPlan, gapsToSettle } from '../core/work.js';
import { buildIndex } from '../core/search.js';

const central = () => depot().kind === 'central';
const always = () => true;

/** [groupe, adresse, pictogramme, libellé, visible, mots de recherche, pastille] */
const ALL = [
  ['Atelier', 'jobs', 'wrench', 'Réparations', () => can('job'), 'dossier client monter prélever', () => openJobs(db(), depot().id).filter((v) => v.late || v.today).length],
  ['Atelier', 'kits', 'layers', 'Fiches de montage', always, 'kit nomenclature assembler composants'],
  ['Atelier', 'count', 'eye', 'Comptage du jour', () => can('count'), 'compter vérifier tournant stock', () => (db().meta.settings.countPerDay ? countPlan(db(), depot().id).rows.length : 0) + (can('stock.adjust') ? gapsToSettle(db(), depot().id).length : 0)],
  ['Stock', 'articles', 'box', 'Articles et stock', always, 'catalogue pièce liste'],
  ['Stock', 'scan/in', 'in', 'Entrée de stock', () => can('move'), 'ranger recevoir ajouter'],
  ['Stock', 'scan/out', 'out', 'Sortie de stock', () => can('move'), 'prélever consommer casse'],
  ['Stock', 'transfers', 'swap', 'Transferts', always, 'envoyer recevoir entre dépôts atelier colis', () => incomingParcels(db(), depot().id)],
  ['Stock', 'plan', 'map', 'Plan des emplacements', always, 'rack rayonnage étagère case'],
  ['Stock', 'inventory', 'clipboard', 'Inventaire guidé', () => can('inventory'), 'comptage complet signature'],
  ['Stock', 'labels', 'tag', 'Étiquettes', () => can('labels'), 'imprimer code-barres imprimante'],
  ['Stock', 'photo', 'camera', 'Reconnaître par photo', () => can('article.edit') || (can('move') && aiReady()), 'image identifier sans étiquette inconnue analyser produit'],
  ['Approvisionnement', 'orders', 'truck', () => (central() ? 'Commandes des ateliers' : 'Mes commandes'), () => central() || !direct(), 'livraison réception préparer expédier'],
  ['Approvisionnement', 'order', 'cart', 'Panier de commande', () => !direct() && can('order.request'), 'commander entrepôt réapprovisionner réassort alerte rupture manque'],
  ['Approvisionnement', 'purchases', 'cart', 'Commandes fournisseurs', () => direct() && can('order.receive'), 'achat acheter livraison réapprovisionner réassort alerte rupture manque'],
  ['Approvisionnement', 'suppliers', 'store', 'Fournisseurs', () => direct() && can('supplier.manage'), 'contact délai téléphone'],
  ['Approvisionnement', 'levels', 'sliders', 'Seuils intelligents', () => can('levels.manage'), 'minimum maximum consommation'],
  ['Pilotage', 'dashboard', 'chart', 'Tableau de bord', always, 'statistiques indicateurs valeur graphique'],
  ['Pilotage', 'reports', 'file', 'Rapport hebdomadaire', () => can('reports'), 'semaine imprimer bilan'],
  ['Pilotage', 'journal', 'clock', () => (can('audit.view') ? 'Journal et audit' : 'Historique'), always, 'mouvements passé qui quand'],
  ['Gestion', 'admin', 'settings', 'Administration', () => can('import'), 'paramètres comptes sauvegarde import export dépôts'],
];

/** Destinations ouvertes à la personne : [{ group, to, icon, label, words, badge }] */
export const destinations = () => cached('nav', () => ALL.filter(([, , , , visible]) => visible())
  .map(([group, to, icon, label, , words, badge]) => ({ group, to, icon, label: typeof label === 'function' ? label() : label, words, badge: badge?.() ?? 0 })));

/** Les mêmes, par groupe : [[groupe, [destination…]]…] (menu « Plus », rail). */
export const destinationGroups = () => cached('nav-groups', () => {
  const groups = new Map();
  for (const x of destinations()) groups.set(x.group, [...(groups.get(x.group) ?? []), x]);
  return [...groups];
});

/** Index des écrans pour la recherche. */
export const screenIndex = () => cached('nav-index', () => buildIndex(destinations().map((d) => ({ id: d.to, kind: 'screen', title: d.label, item: d, fields: [[d.label, 0.9], [d.words, 0.55]] }))));

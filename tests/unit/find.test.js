// Recherche dans la base : pièces d'un dépôt (classement, filtres, index gardé) et tout le reste (lieux, réparations, commandes…).
import test from 'node:test';
import assert from 'node:assert/strict';
import { searchArticles, restIndex } from '../../js/core/find.js';
import { searchIndex } from '../../js/core/search.js';
import { OPS } from '../../js/core/registry.js';
import { movements } from '../../js/core/queries.js';
import { NOW, IDS, EAN, ORG, orgDb, ctxFor } from './helpers.js';

const { zip, button, clasp } = EAN;
const DAY = 86_400_000;
const eans = (rows) => rows.map((r) => r.article.ean);
const found = (db, depot, q, opt) => eans(searchArticles(db, depot, { q, ...opt }).filter((r) => !r.partial));
/** Réponses hors pièces : « genre titre ». */
const rest = (db, depot, q, opt) => searchIndex(restIndex(db, depot, opt), q).filter((r) => !r.partial).map((r) => `${r.doc.kind} ${r.doc.title}`);

test('à réponse égale, la pièce que ce dépôt consomme passe devant ; ailleurs, l\'ordre ne change pas', () => {
  const db = orgDb();
  db.articles[clasp].name = 'Bouton clip';
  assert.deepEqual(found(db, IDS.paris, 'bouton'), [clasp, button], 'sans habitude : ordre alphabétique');
  db.usage[IDS.paris] = { [button]: { 100: 40, 101: 25 } };
  assert.deepEqual(found(db, IDS.paris, 'bouton'), [button, clasp]);
  assert.deepEqual(found(db, IDS.lyon, 'bouton'), [clasp, button]);
  assert.deepEqual(found(db, IDS.paris, 'bouton clip'), [clasp], 'l\'habitude ne passe jamais devant ce qui est demandé');
});

test('chaque réponse dit vrai après un mouvement, un changement de nom ou de place', () => {
  const db = orgDb(), sophie = ctxFor(db, 'mgrParis');
  assert.equal(searchArticles(db, IDS.paris, { q: 'zip' })[0].qty, 20);
  OPS.moveStock(db, sophie, { type: 'out', ean: zip, qty: 15 });
  const [row] = searchArticles(db, IDS.paris, { q: 'zip' });
  assert.deepEqual([row.qty, row.status], [5, 'low'], 'stock du moment, pas celui de la première recherche');
  assert.deepEqual(found(db, IDS.paris, 'r1a1'), [zip]);
  db.articles[zip].name = 'Fermeture 20cm';
  assert.deepEqual([found(db, IDS.paris, 'fermeture'), found(db, IDS.paris, 'ykk')], [[zip], []]);
  db.articles[zip].locations[IDS.paris] = [IDS.locB];
  assert.deepEqual([found(db, IDS.paris, 'r1-a2'), found(db, IDS.paris, 'r1-a1')], [[zip], []]);
  assert.deepEqual(found(db, IDS.lyon, 'r1-a2'), [], 'l\'emplacement d\'un autre dépôt ne répond pas ici');
});

test('filtres, famille, tri et plafond s\'appliquent aux réponses de la recherche', () => {
  const db = orgDb();
  assert.deepEqual(found(db, IDS.paris, '', { filter: 'zero' }), [clasp]);
  assert.deepEqual(found(db, IDS.paris, '', { filter: 'alert' }), [button], 'sans seuil, une pièce à zéro n\'est pas en alerte');
  assert.deepEqual(found(db, IDS.paris, 'zip', { filter: 'alert' }), []);
  assert.deepEqual(found(db, IDS.paris, '', { family: 'Zips' }), [zip]);
  assert.deepEqual(found(db, IDS.paris, '', { sort: 'qty-desc' }), [zip, button, clasp]);
  assert.deepEqual(found(db, IDS.paris, '', { sort: 'name', limit: 2 }), [button, clasp]);
  assert.deepEqual(found(db, IDS.paris, '')[0], zip, 'rien de tapé : ordre des emplacements, puis les pièces sans place');
  const near = searchArticles(db, IDS.paris, { q: 'zip turquoise' });
  assert.deepEqual([eans(near), near[0].partial], [[zip], true], 'approchante, et signalée comme telle');
});

test('le reste : lieux, réparations, fiches, commandes et fournisseurs, vus de ce dépôt et selon le rôle', () => {
  const db = orgDb(), sophie = ctxFor(db, 'mgrParis'), marc = ctxFor(db, 'mgrLyon'), karim = ctxFor(db, 'karim');
  const { id: job } = OPS.saveJob(db, sophie, { ref: 'SAV-77', title: 'Sac zip cassé', lines: [{ ean: zip, qty: 1 }] });
  OPS.saveKit(db, sophie, { name: 'Pose de fermoir', lines: [{ ean: clasp, qty: 1 }] });
  const { orderId } = OPS.setDraftLines(db, marc, { lines: [{ ean: zip, qty: 5 }] });
  assert.deepEqual(rest(db, IDS.lyon, 'commande'), [], 'un panier pas encore envoyé n\'a pas de numéro : il ne se cherche pas');
  OPS.submitOrder(db, marc, { id: orderId });
  const { orderId: buy } = OPS.setPurchaseLines(db, karim, { supplierId: ORG.ykk, lines: [{ ean: zip, qty: 10 }] });
  OPS.sendPurchase(db, karim, { id: buy });

  assert.deepEqual(rest(db, IDS.paris, 'r1a1'), ['lieu R1-A1-E1-C1'], 'ses emplacements, pas ceux de Lyon');
  assert.deepEqual(rest(db, IDS.paris, 'sav 77'), ['job SAV-77']);
  assert.deepEqual(rest(db, IDS.paris, 'zip casse'), ['job SAV-77'], 'par ce qu\'il y a à faire');
  assert.deepEqual(rest(db, IDS.lyon, 'sav 77'), []);
  assert.deepEqual([rest(db, IDS.paris, 'fermoir'), rest(db, IDS.lyon, 'fermoir')], [['kit Pose de fermoir'], ['kit Pose de fermoir']], 'une fiche sert à tous les dépôts');
  assert.deepEqual(rest(db, IDS.lyon, 'commande'), ['order CMD 1']);
  assert.deepEqual(rest(db, ORG.central, 'lyon'), ['order CMD 1'], 'l\'entrepôt la trouve au nom de l\'atelier');
  assert.deepEqual(rest(db, IDS.paris, 'commande'), [], 'pas les commandes des autres');
  assert.deepEqual(rest(db, ORG.central, 'ykk'), [], 'sans le droit d\'acheter : ni commandes fournisseurs, ni fournisseurs');
  assert.deepEqual(rest(db, ORG.central, 'ykk', { purchases: true }).sort(), ['order ACH 1', 'supplier YKK France']);
  assert.deepEqual(rest(db, IDS.lyon, 'ach', { purchases: true }), []);

  OPS.takeForJob(db, sophie, { id: job, lines: [{ ean: zip, qty: 1 }], close: true });
  assert.deepEqual(rest(db, IDS.paris, 'sav 77'), ['job SAV-77'], 'terminée, elle se retrouve encore');
});

test('réparations terminées : les 300 dernières se cherchent, celles en cours toujours', () => {
  const db = orgDb();
  const job = (n, more) => { const id = `job${String(n).padStart(9, '0')}`; db.jobs[id] = { id, no: n, depotId: IDS.paris, ref: `SAV-${1000 + n}`, title: '', note: '', due: '', lines: [], createdAt: NOW.toISOString(), ...more }; };
  for (let n = 1; n <= 310; n++) job(n, { status: 'done', closedAt: new Date(NOW.getTime() - n * DAY).toISOString() });
  job(500, { status: 'open' });
  const one = (ref) => rest(db, IDS.paris, ref).length;
  assert.deepEqual(['SAV-1001', 'SAV-1300', 'SAV-1301', 'SAV-1310', 'SAV-1500'].map(one), [1, 1, 0, 0, 1]);
});

test('journal : les mouvements des réparations, tous ou d\'un seul dossier, et par référence', () => {
  const db = orgDb(), julie = ctxFor(db, 'opParis');
  const { id } = OPS.saveJob(db, julie, { ref: 'SAV-77', lines: [{ ean: zip, qty: 2 }] });
  const { id: other } = OPS.saveJob(db, julie, { ref: 'VIT-3', lines: [{ ean: button, qty: 1 }] });
  OPS.moveStock(db, julie, { type: 'out', ean: zip, qty: 1 });
  OPS.takeForJob(db, julie, { id, lines: [{ ean: zip, qty: 2 }] });
  OPS.takeForJob(db, julie, { id: other, lines: [{ ean: button, qty: 1 }] });
  const qtys = (opt) => movements(db, { depotId: IDS.paris, ...opt }).map((h) => `${h.ean}:${h.qty}`);
  assert.equal(qtys({}).length, 3);
  assert.deepEqual(qtys({ jobs: true }).sort(), [`${button}:1`, `${zip}:2`].sort());
  assert.deepEqual(qtys({ jobId: id }), [`${zip}:2`]);
  assert.deepEqual(qtys({ q: 'vit-3' }), [`${button}:1`], 'retrouvé par la référence du dossier');
});

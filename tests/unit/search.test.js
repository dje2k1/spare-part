// Recherche universelle : pertinence, fautes de frappe, codes, mise en évidence, commandes rapides, vitesse.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, searchIndex, typoDistance, words, marks, parseCommand, asCode } from '../../js/core/search.js';

const P = [
  ['Bandoulière cuir naturel 120cm', 'Bandoulières', 'BND-CN-120', '3700089690011', 'R1-A1-E1-C1'],
  ['Bandoulière chaîne dorée 110cm', 'Bandoulières', 'BND-CD-110', '3700089690028', 'R1-A1-E2-C1'],
  ['Bouton nacre Ø12mm', 'Boutons', 'BTN-NC-12', '4006381333917', 'R1-A2-E2-C1'],
  ['Bouton métal doré Ø18mm', 'Boutons', 'BTN-MD-18', '4006381333900', 'R1-A2-E1-C1'],
  ['Zip YKK 20cm – Noir', 'Zips', 'ZIP-YKK-20N', '5706998051004', 'R1-A3-E1-C1'],
  ['Zip YKK 30cm – Camel', 'Zips', 'ZIP-YKK-30C', '5706998051011', 'R1-A3-E2-C1'],
  ['Fermoir magnétique plat 20mm', 'Fermoirs', 'FRM-MP-20', '8712100450020', 'R2-A1-E1-C1'],
  ['Anneau D métal doré 20mm', 'Accessoires', 'ANN-DM-20', '3760170192803', 'R2-A2-E1-C1'],
  ['Œillet pression Ø10mm – Or', 'Accessoires', 'OEL-PR-10', '3760170192810', 'R2-A2-E2-C1'],
];
const docs = P.map(([title, family, ref, ean, loc]) => ({ id: ean, kind: 'piece', title, fields: [[title, 1], [family, 0.5]], codes: [[ref, 1], [ean, 1], [loc, 0.7]] }));
const index = buildIndex(docs);
const find = (q, opt) => searchIndex(index, q, opt).map((r) => r.doc.title);

test('mots : sans accent, sans pluriel, diamètre et ponctuation ignorés', () => {
  assert.deepEqual(words('Boutons nacre Ø12mm – Œillets'), ['bouton', 'nacre', '12mm', 'oeillet']);
  assert.deepEqual(words('Anneaux, zips'), ['anneau', 'zip']);
  assert.deepEqual(words('bas'), ['bas'], 'un mot court garde son « s »');
});

test('la bonne pièce en premier : début de mot, plusieurs mots dans n\'importe quel ordre, pluriel, accents', () => {
  assert.equal(find('band')[0], 'Bandoulière chaîne dorée 110cm');
  assert.deepEqual(find('noir zip'), ['Zip YKK 20cm – Noir']);
  assert.deepEqual(find('BOUTONS NACRES'), ['Bouton nacre Ø12mm']);
  assert.deepEqual(find('oeillet'), ['Œillet pression Ø10mm – Or']);
  assert.deepEqual(find('dore 18'), ['Bouton métal doré Ø18mm']);
  assert.equal(find('zip').length, 2);
  assert.deepEqual(find('   '), []);
});

test('codes : référence avec ou sans tirets, derniers chiffres du code-barres, emplacement', () => {
  assert.deepEqual(find('bnd-cn'), ['Bandoulière cuir naturel 120cm']);
  assert.deepEqual(find('bndcn120'), ['Bandoulière cuir naturel 120cm']);
  assert.deepEqual(find('5706998051011'), ['Zip YKK 30cm – Camel']);
  assert.deepEqual(find('1011'), ['Zip YKK 30cm – Camel']);
  assert.deepEqual(find('r1-a3').sort(), ['Zip YKK 20cm – Noir', 'Zip YKK 30cm – Camel']);
  assert.deepEqual(find('r2a1e1'), ['Fermoir magnétique plat 20mm']);
});

test('fautes de frappe : lettre oubliée, doublée, changée, inversée — jamais sur un code ou un mot court', () => {
  for (const q of ['bandoulire cuir', 'bandouliere ciur', 'bnadouliere cuir', 'bandoulliere cuir', 'mandouliere cuir']) assert.equal(find(q)[0], 'Bandoulière cuir naturel 120cm', q);
  assert.equal(find('magnetqiue')[0], 'Fermoir magnétique plat 20mm');
  assert.equal(find('ferm mganetique')[0], 'Fermoir magnétique plat 20mm');
  assert.deepEqual(find('5706998051012'), [], 'un code faux ne ressemble à rien');
  assert.deepEqual(find('zup'), [], 'trop court pour deviner');
  assert.deepEqual(find('chaussure'), []);
  // Un numéro ou une dimension ne se devine pas ; les lettres qui l'accompagnent, si
  assert.deepEqual([find('r1a4'), find('bnd-cn-130'), find('zipykk40')], [[], [], []], 'un voisin n\'est pas une réponse');
  assert.deepEqual(find('bdn-cn-120'), ['Bandoulière cuir naturel 120cm']);
  assert.deepEqual(searchIndex(index, 'bouton nacre 18mm').map((r) => r.partial), [true, true], 'pas de 18 mm en nacre : approchant, et dit comme tel');
  assert.equal(typoDistance('fermior', 'fermoir', 2), 1);
  assert.equal(typoDistance('ferm', 'fermoir', 1), 0, 'comparé au début du mot');
  assert.equal(typoDistance('abcdef', 'zzzzzz', 2), 3);
});

test('un mot introuvable : les pièces qui répondent au reste, signalées comme approchantes', () => {
  const r = searchIndex(index, 'zip noir turquoise');
  assert.deepEqual(r.map((x) => [x.doc.title, x.partial]), [['Zip YKK 20cm – Noir', true]]);
  assert.deepEqual(searchIndex(index, 'zip turquoise fuchsia parme'), [], 'un mot sur quatre ne suffit pas');
});

test('habitude : départage des réponses égales, sans doubler une meilleure réponse', () => {
  const two = buildIndex([
    { id: 'a', title: 'Zip noir A', fields: [['Zip noir', 1]] }, { id: 'b', title: 'Zip noir B', fields: [['Zip noir', 1]] },
    { id: 'c', title: 'Boîte à zips', fields: [['Boîte', 1], ['zips', 0.5]] },
  ]);
  const boost = (d) => ({ a: 0, b: 0.2, c: 1 }[d.id]);
  assert.deepEqual(searchIndex(two, 'zip', { boost }).map((r) => r.doc.id), ['b', 'a', 'c']);
  assert.deepEqual(searchIndex(two, 'zip', { boost, limit: 1 }).map((r) => r.doc.id), ['b']);
});

test('mise en évidence : positions dans le texte affiché, accents et ligatures compris', () => {
  const cut = (text, q) => marks(text, q).map(([a, b]) => text.slice(a, b));
  assert.deepEqual(cut('Bandoulière cuir naturel', 'cuir band'), ['Band', 'cuir']);
  assert.deepEqual(cut('Œillet pression', 'oeil'), ['Œil']);
  assert.deepEqual(cut('Fermoir magnétique', 'magnetique'), ['magnétique']);
  assert.deepEqual(cut('Zip YKK 20cm', 'xyz'), []);
  assert.deepEqual(cut('Bouton', 'bou bout'), ['Bout'], 'passages qui se chevauchent réunis');
  assert.deepEqual(cut('', 'a'), []);
});

test('commandes rapides', () => {
  const c = (s) => { const r = parseCommand(s); return r && [r.verb, r.qty, r.rest]; };
  assert.deepEqual(c('sortir 5 zip noir'), ['out', 5, 'zip noir']);
  assert.deepEqual(c('Sortir zip noir x5'), ['out', 5, 'zip noir']);
  assert.deepEqual(c('entrer 10x bouton'), ['in', 10, 'bouton']);
  assert.deepEqual(c('Entrée bouton nacre'), ['in', null, 'bouton nacre']);
  assert.deepEqual(c('-3 zip'), ['out', 3, 'zip']);
  assert.deepEqual(c('+ 12 anneau d'), ['in', 12, 'anneau d']);
  assert.deepEqual(c('prélever 2 fermoir'), ['out', 2, 'fermoir']);
  assert.deepEqual(c('commander 20 zip noir'), ['order', 20, 'zip noir']);
  assert.deepEqual(c('compter zip noir'), ['count', null, 'zip noir']);
  assert.deepEqual(c('sortir 20cm zip'), ['out', null, '20cm zip'], '« 20cm » n\'est pas une quantité');
  assert.deepEqual(c('sortir 5706998051011'), ['out', null, '5706998051011'], 'un code-barres n\'est pas une quantité');
  assert.deepEqual(c('sortir'), ['out', null, '']);
  assert.deepEqual(c('sortir 0 zip'), ['out', null, 'zip']);
  assert.equal(c('zip noir'), null);
  assert.equal(c('commande 12'), null, 'chercher une commande n\'est pas commander');
  assert.equal(c(''), null);
  assert.equal(asCode(' 5706 998051011 '), '5706998051011');
  assert.equal(asCode('zip'), null);
});

test('vitesse : 3 000 pièces indexées et cherchées à chaque frappe', () => {
  const big = Array.from({ length: 3000 }, (_, i) => ({ id: String(i), kind: 'piece', title: `Pièce ${P[i % 9][0]} ${i}`, fields: [[`Pièce ${P[i % 9][0]} ${i}`, 1], [P[i % 9][1], 0.5]], codes: [[`REF-${i}`, 1], [String(3000000000000 + i * 7), 1], [`R${i % 10}-A${i % 7}-E${i % 5}`, 0.7]] }));
  let t = performance.now();
  const idx = buildIndex(big);
  const build = performance.now() - t;
  t = performance.now();
  for (const q of ['b', 'ba', 'ban', 'band', 'bandouliere cuir', 'bandoulire curi', 'ref-2999', '20993', 'r1-a3']) searchIndex(idx, q);
  const search = (performance.now() - t) / 9;
  assert.ok(build < 400, `index : ${Math.round(build)} ms`);
  assert.ok(search < 80, `recherche : ${Math.round(search)} ms`);
});

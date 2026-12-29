// Import du catalogue de bout en bout : fichier (Excel, CSV, collage) → tableau → rôle des colonnes → aperçu → écriture.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { decodeText, parseTable, readTable, toTable } from '../../js/lib/tabular.js';
import { openXlsx, writeXlsx } from '../../js/lib/xlsx.js';
import { stringify } from '../../js/lib/csv.js';
import { guessColumns, rowsFor, importCatalogue, importSuggestedParts, knownParts, catalogueColumns } from '../../js/core/ops-import.js';
import { saveLocation } from '../../js/core/ops.js';
import { stockOf, locCode, articleLocations } from '../../js/core/queries.js';
import { LIMITS } from '../../js/core/config.js';
import { IDS, EAN, ORG, smallDb, orgDb, ctxFor, expectOpError } from './helpers.js';

const fixture = async (name) => new Blob([await readFile(new URL(`../fixtures/${name}`, import.meta.url))]);
const roleTitles = (t, opts) => Object.fromEntries(Object.entries(guessColumns(t, opts)).filter(([, i]) => i >= 0).map(([role, i]) => [role, t.columns[i].label]));
const read = (text) => { const t = parseTable(text); return rowsFor(t, guessColumns(t)); };

// ── Fichiers ──
test('classeur Excel (openpyxl) : onglet masqué ignoré, ligne de présentation sautée, texte enrichi recollé, numéros de ligne d\'Excel', async () => {
  const t = await readTable(await fixture('stock-openpyxl.xlsx'));
  assert.deepEqual([t.sheets, t.sheet], [['Stock Paris', 'Vide'], 0]);
  assert.deepEqual(t.columns.map((c) => c.label), ['Code EAN', 'Désignation', 'Réf.', 'Famille', 'Prix HT', 'Qté', 'Emplacement']);
  assert.deepEqual(t.rows[0], { line: 4, cells: ['3700089690011', 'Zip YKK 20 cm – doré', 'ZIP-20', 'Zips', '1.1', '20', 'R1-A1-E1-C1'] });
  assert.equal(t.rows[1].cells[1], 'Bouton « perle » & œillet <8 mm>');
  assert.equal(t.columns[0].sample, '3700089690011');
});

test('classeur Excel (LibreOffice) : chaînes partagées, page de garde sautée, cellule en erreur vide, onglet au choix', async () => {
  const file = await fixture('stock-libreoffice.xlsx');
  const t = await readTable(file);
  assert.deepEqual([t.sheets, t.sheet], [['Lisez-moi', 'Catalogue'], 1]);
  assert.deepEqual(t.rows[0].cells, ['3700089690011', 'Zip YKK 20 cm – doré', 'ZIP-20', 'Zips', '1.1', '20', 'R1-A1-E1-C1', '']);
  assert.equal(t.rows[2].cells[5], '7', 'résultat de la formule');
  assert.deepEqual((await readTable(file, 0)).columns.map((c) => c.label), ['Fichier de stock']);
});

test('classeur illisible : message clair, jamais une erreur technique', async () => {
  const say = async (bytes) => { try { await readTable(new Blob([bytes])); return ''; } catch (e) { assert.equal(e.isOpError, true, e.stack); return e.message; } };
  const good = new Uint8Array(await (await fixture('stock-openpyxl.xlsx')).arrayBuffer());
  assert.match(await say(good.slice(0, 3000)), /endommagé/, 'fichier tronqué');
  assert.match(await say(good.slice().fill(0xff, 40, good.length - 1200)), /endommagé/, 'contenu abîmé');
  assert.match(await say(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])), /mot de passe.*\.xls/);
  assert.match(await say(new Uint8Array([0x50, 0x4b, 5, 6, ...new Array(18).fill(0)])), /n'est pas un classeur Excel/, 'archive vide');
});

test('archive piégée : la décompression s\'arrête à la limite', async () => {
  const bomb = await writeXlsx(Array.from({ length: 1200 }, () => 'a'.repeat(60_000)), [{ label: 'x', get: (r) => r }]);
  assert.ok(bomb.size < 1_000_000);
  await assert.rejects(async () => (await openXlsx(await bomb.arrayBuffer()))[0].read(), /trop volumineux/);
});

test('export Excel relu à l\'identique : codes en texte, nombres calculables, formule inerte, caractères interdits retirés', async () => {
  const rows = [{ e: '012345678905', n: 'Zip « doré » & <b>\u0007', q: 20, p: 1.1 }, { e: EAN.zip, n: '=1+1', q: 0, p: null }];
  const blob = await writeXlsx(rows, [{ label: 'EAN', get: (r) => r.e }, { label: 'Nom', get: (r) => r.n }, { label: 'Stock', get: (r) => r.q }, { label: 'Prix', get: (r) => r.p }], { sheet: 'Paris [1/2]' });
  const [sheet] = await openXlsx(await blob.arrayBuffer());
  assert.equal(sheet.name, 'Paris  1 2');
  assert.deepEqual((await sheet.read()).map((l) => l.fields), [['EAN', 'Nom', 'Stock', 'Prix'], ['012345678905', 'Zip « doré » & <b>', '20', '1.1'], [EAN.zip, '=1+1', '0']]);
});

test('CSV d\'Excel en français (Windows-1252), « Texte Unicode » (UTF-16) et UTF-8 : accents intacts', () => {
  const text = 'ean;désignation\n40000011;œillet doré à 2 €';
  const cp1252 = Uint8Array.from([...text].map((c) => ({ œ: 0x9c, '€': 0x80 })[c] ?? c.charCodeAt(0)));
  const utf16 = Uint8Array.from([0xff, 0xfe, ...[...text].flatMap((c) => [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8])]);
  for (const bytes of [cp1252, utf16, new TextEncoder().encode(text)]) assert.equal(decodeText(bytes).replace('\uFEFF', ''), text);
});

test('tableau : titres reconnus même sous une présentation ; sans titres, colonnes nommées par leur lettre', () => {
  const t = parseTable('Inventaire au 12/10\n\nEAN;Nom;Qté\n40000011;Zip;3');
  assert.deepEqual([t.columns.map((c) => c.label), t.rows], [['EAN', 'Nom', 'Qté'], [{ line: 4, cells: ['40000011', 'Zip', '3'] }]]);
  assert.deepEqual(parseTable('40000011\tZip\t3\n40000012\tBouton\t4').columns.map((c) => c.label), ['Colonne A', 'Colonne B', 'Colonne C'], 'collage sans titres');
  assert.equal(parseTable('Zip 20;Zips;12\nZip 30;Zips;9').rows.length, 2, 'un nombre dans la première ligne : ce ne sont pas des titres');
  assert.deepEqual(toTable([]), { columns: [], rows: [] });
});

// ── Colonnes ──
test('colonnes reconnues à leur titre, même approchant', () => {
  assert.deepEqual(roleTitles(parseTable('N° EAN;Désignation produit;Réf.;Sous-famille;Prix unitaire HT;Stock minimum;Quantité disponible;Nom du fournisseur;Colisage;Stock maxi\n3700089690011;Zip;Z1;Zips;1;2;3;YKK;10;9')),
    { ean: 'N° EAN', name: 'Désignation produit', ref: 'Réf.', family: 'Sous-famille', price: 'Prix unitaire HT', threshold: 'Stock minimum', stock: 'Quantité disponible', supplier: 'Nom du fournisseur', pack: 'Colisage' });
});

test('colonnes : une colonne « Code » de références maison cède la place à la vraie colonne de codes-barres', () => {
  assert.deepEqual(roleTitles(parseTable('Code;GTIN;Nom\nZIP-1;3700089690011;Zip\nZIP-2;4006381333931;Bouton')), { ean: 'GTIN', ref: 'Code', name: 'Nom' });
  assert.deepEqual(roleTitles(parseTable('Code;Nom\nZIP-1;Zip')), { ean: 'Code', name: 'Nom' });
  assert.deepEqual(roleTitles(parseTable('Zip 20 cm;3700089690011;12\nBouton;4006381333931;4')), { ean: 'Colonne B', name: 'Colonne A' }, 'sans titres : reconnues à leur contenu');
});

test('colonnes : les quantités d\'un autre dépôt ne sont jamais proposées, celles du dépôt courant oui', () => {
  const db = orgDb();
  const depots = Object.values(db.depots);
  const t = parseTable('ean13;name;stock DEP-01;stock DEP-02;Valeur stock\n40000011;Zip;5;7;12');
  assert.equal(roleTitles(t, { depot: db.depots[IDS.lyon], depots }).stock, 'stock DEP-02');
  assert.equal(roleTitles(t, { depot: db.depots[ORG.central], depots }).stock, undefined);
  assert.equal(roleTitles(parseTable('ean;nom;Qté Lyon\n40000011;Zip;5'), { depot: db.depots[IDS.paris], depots }).stock, undefined);
  assert.equal(roleTitles(parseTable('ean;nom;Qté Lyon\n40000011;Zip;5'), { depot: db.depots[IDS.lyon], depots }).stock, 'Qté Lyon');
});

test('colonnes : un dépôt « DEP-1 » ne reçoit jamais les quantités ni les emplacements de « DEP-12 »', () => {
  const one = { id: 'a', code: 'DEP-1', name: 'Nord', location: '' }, twelve = { id: 'b', code: 'DEP-12', name: 'Sud', location: '' };
  const t = parseTable('ean;nom;Quantité DEP-12;Emplacement DEP-12\n40000011;Zip;5;R1-A1');
  const got = (depot) => { const r = roleTitles(t, { depot, depots: [one, twelve] }); return [r.stock, r.place]; };
  assert.deepEqual(got(one), [undefined, undefined]);
  assert.deepEqual(got(twelve), ['Quantité DEP-12', 'Emplacement DEP-12']);
});

// ── Aperçu et écriture ──
const ROWS = [
  { _line: 2, ean13: '40000011', name: 'Zip nouveau', famille: 'Zips', prix: '2,50 €', seuil: '8', stock: '30' },
  { _line: 3, ean13: EAN.zip, name: 'Zip YKK 20cm', prix: '1,6', seuil: '10', stock: '20' },
  { _line: 4, ean13: EAN.button, name: 'Bouton doré v2', prix: '1.2', seuil: '5', stock: '9' },
  { _line: 5, ean13: 'BADEAN', name: 'Sans EAN valide' },
  { _line: 6, ean13: '40000012', name: '' },
  { _line: 7, ean13: '40000011', name: 'Doublon' },
  { _line: 8, ean13: '40000013', name: 'Prix absurde', prix: 'douze' },
  { _line: 9, ean13: '40000014', name: 'Seuil absurde', seuil: '1.5' },
  { _line: 10, ean13: '', name: '' },
];

test('aperçu : ne modifie rien et annonce le bilan exact', () => {
  const db = smallDb();
  const before = JSON.stringify(db);
  const r = importCatalogue(db, ctxFor(db, 'mgrParis'), ROWS, { dryRun: true, applyStock: true });
  assert.equal(JSON.stringify(db), before);
  assert.deepEqual([r.created, r.updated, r.unchanged, r.stockSet], [1, 1, 1, 2]);
  assert.deepEqual(r.skipped.map((s) => s.line), [5, 6, 7, 8, 9]);
  assert.match(r.skipped[2].reason, /doublon.*ligne 2/);
});

test('import : quantités reprises seulement si demandé, et tracées', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const r = importCatalogue(db, mgr, ROWS, { applyStock: false });
  assert.deepEqual([r.created, r.updated, r.stockSet], [1, 1, 0]);
  assert.equal(db.articles['40000011'].price, 2.5);
  assert.equal(stockOf(db, IDS.paris, '40000011'), 0, 'quantités ignorées sans applyStock');
  assert.equal(db.articles[EAN.button].name, 'Bouton doré v2');
  assert.equal(db.articles[EAN.zip].family, 'Zips', 'famille conservée si absente du fichier');
  const r2 = importCatalogue(db, mgr, ROWS, { applyStock: true });
  assert.equal(r2.stockSet, 2);
  assert.equal(stockOf(db, IDS.paris, '40000011'), 30);
  assert.equal(stockOf(db, IDS.paris, EAN.button), 9);
  assert.deepEqual(db.history.slice(0, 2).map((h) => [h.type, h.note]), [['inv', 'Import du catalogue'], ['inv', 'Import du catalogue']]);
  assert.equal(db.audit[0].action, 'Import du catalogue : 0 pièce créée, 0 modifiée, 2 quantités reprises');
  expectOpError(() => importCatalogue(db, ctxFor(db, 'opParis'), ROWS), /non autorisée/);
  expectOpError(() => importCatalogue(db, mgr, new Array(LIMITS.rows + 1).fill({ _line: 1 })), /volumineux/);
  expectOpError(() => importCatalogue(db, mgr, 'x'), /illisible/);
});

test('import : l\'export « catalogue complet » se réimporte (conditionnement, fournisseur, réf. fournisseur)', () => {
  const db = orgDb();
  const karim = ctxFor(db, 'karim');
  const table = parseTable([
    'ean13;name;family;ref;price;threshold;pack;supplier;supplierRef;stock DEP-01;stock DEP-02',
    `${EAN.clasp};Fermoir clip;Fermoirs;FRM;4,2;6;25;ykk france;YK-778;99;1`,
    '40000011;\'-Nouvelle pièce;Zips;;1;2;5;;;0;0',
    '40000012;Fournisseur inconnu;Zips;;1;2;5;Inconnu SARL;;0;0',
  ].join('\n'));
  const rows = rowsFor(table, guessColumns(table, { depot: db.depots[ORG.central], depots: Object.values(db.depots) }));
  const r = importCatalogue(db, karim, rows, { applyStock: true });
  assert.deepEqual([r.created, r.updated, r.stockSet], [1, 1, 0]);
  assert.deepEqual([r.skipped.map((s) => s.reason), r.newSuppliers], [['fournisseur « Inconnu SARL » inconnu'], ['Inconnu SARL']]);
  const clasp = db.articles[EAN.clasp];
  assert.deepEqual([clasp.pack, clasp.supplierId, clasp.supplierRef, clasp.threshold], [25, ORG.ykk, 'YK-778', 6], 'fournisseur retrouvé par son nom (sans tenir compte de la casse)');
  assert.deepEqual([db.articles['40000011'].pack, db.articles['40000011'].name], [5, '-Nouvelle pièce'], 'apostrophe de protection du CSV retirée');
  // Colonnes absentes : fournisseur et référence conservés
  importCatalogue(db, karim, read(`ean13;name\n${EAN.clasp};Fermoir clip renommé`));
  assert.deepEqual([db.articles[EAN.clasp].name, db.articles[EAN.clasp].supplierId, db.articles[EAN.clasp].supplierRef], ['Fermoir clip renommé', ORG.ykk, 'YK-778']);
});

test('import : les fournisseurs cités et absents sont créés sur demande, une seule fois chacun', () => {
  const db = smallDb(), sophie = ctxFor(db, 'mgrParis');
  const rows = read(`ean;name;fournisseur\n${EAN.zip};Zip YKK 20cm;Maison Laiton\n40000011;Rivet;maison laiton\n40000012;Œillet;Cuirs du Nord`);
  const seen = importCatalogue(db, sophie, rows, { dryRun: true, makeSuppliers: true });
  assert.deepEqual([seen.newSuppliers, seen.created, seen.updated, seen.skipped, Object.keys(db.suppliers)], [['Maison Laiton', 'Cuirs du Nord'], 2, 1, [], []], 'aperçu : rien n\'est écrit');
  importCatalogue(db, sophie, rows, { makeSuppliers: true });
  const nameOf = (ean) => db.suppliers[db.articles[ean].supplierId]?.name;
  assert.deepEqual([Object.keys(db.suppliers).length, nameOf(EAN.zip), nameOf('40000011'), nameOf('40000012')], [2, 'Maison Laiton', 'Maison Laiton', 'Cuirs du Nord']);
  assert.match(db.audit[0].message ?? db.audit[0].text ?? JSON.stringify(db.audit[0]), /2 fournisseurs créés/);
  const again = importCatalogue(db, sophie, rows, { dryRun: true, makeSuppliers: true });
  assert.deepEqual([again.newSuppliers, again.unchanged], [[], 3], 'réimporté : plus rien à créer');
});

test('import : code et quantité suffisent pour une pièce déjà connue', () => {
  const db = smallDb();
  const r = importCatalogue(db, ctxFor(db, 'mgrParis'), read(`ean;qté\n${EAN.zip};12\n40000011;3`), { applyStock: true });
  assert.deepEqual([r.created, r.unchanged, r.stockSet, r.skipped.map((s) => s.reason)], [0, 1, 1, ['désignation manquante']]);
  assert.equal(stockOf(db, IDS.paris, EAN.zip), 12);
  assert.equal(db.articles[EAN.zip].name, 'Zip YKK 20cm');
});

test('import : codes malmenés par un tableur — zéros de tête rendus, espaces retirés, code arrondi refusé', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  importCatalogue(db, mgr, [{ ean: '0012345678905', name: 'Boucle US' }]);
  const r = importCatalogue(db, mgr, read(`ean;nom\n12345678905;Boucle US v2\n${EAN.zip.slice(0, 1)} ${EAN.zip.slice(1, 7)} ${EAN.zip.slice(7)};Zip v2\n4000001;Petit code\n3,70009E+12;Zip arrondi\n36000291452;Boîte US\n123456789;Code maison`));
  assert.equal(db.articles['0012345678905'].name, 'Boucle US v2', 'même pièce, quelle que soit l\'écriture du code');
  assert.equal(db.articles[EAN.zip].name, 'Zip v2');
  assert.ok(db.articles['036000291452'], 'UPC-A rétabli sur 12 chiffres');
  assert.ok(db.articles['123456789'], 'un code maison dont la clé ne correspond pas reste tel quel');
  assert.deepEqual(r.skipped.map((s) => [s.line, s.reason.split(' : ')[0]]), [[4, 'code « 4000001 » invalide (8 à 14 chiffres)'], [5, 'code « 3,70009E+12 » arrondi par le tableur']]);
});

test('import : pièces sans code-barres — code interne sur demande, puis reconnues à leur référence ou à leur désignation', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const text = 'Référence;Désignation;Prix\nBCL-1;Boucle laiton;4\n;Rivet double;0,1\nBCL-1;Boucle bis;5\nXYZ-9;;3\nTotal;;4,1\n;TOTAL;4,1';
  const seen = importCatalogue(db, mgr, read(text), { dryRun: true });
  assert.deepEqual([seen.created, seen.codeless, seen.coded.length], [0, 3, 0]);
  const r = importCatalogue(db, mgr, read(text), { makeCodes: true });
  assert.deepEqual([r.created, r.coded.length], [2, 2]);
  assert.deepEqual(r.skipped.map((s) => s.reason), ['doublon de « BCL-1 » (déjà ligne 2)', 'désignation manquante']);
  assert.ok(r.coded.every((e) => /^200\d{10}$/.test(e)) && new Set(r.coded).size === 2);
  assert.equal(db.articles[r.coded[0]].ref, 'BCL-1');
  const again = importCatalogue(db, mgr, read(text.replace('0,1', '0,2')), { makeCodes: true });
  assert.deepEqual([again.created, again.updated, again.unchanged], [0, 1, 1], 'le même fichier ne crée pas de doublon');
  assert.equal(importCatalogue(db, mgr, read('réf;qté\nBCL-1;7'), { applyStock: true }).stockSet, 1, 'référence et quantité suffisent');
  assert.equal(stockOf(db, IDS.paris, r.coded[0]), 7);
  // Reconnue à sa référence sans rien demander ; une référence portée par deux pièces ne désigne personne
  db.articles[EAN.button].ref = 'BTN'; db.articles[EAN.clasp].ref = 'btn'; db.articles[EAN.zip].ref = 'ZIP-20';
  const byRef = importCatalogue(db, mgr, read('réf;nom;prix\nzip-20;Zip YKK 20cm;9\nBTN;Bouton;1'));
  assert.equal(db.articles[EAN.zip].price, 9);
  assert.deepEqual(byRef.skipped.map((s) => s.reason), ['référence « BTN » portée par plusieurs pièces du catalogue']);
});

test('import : emplacements du dépôt courant créés au besoin, le premier devient l\'emplacement par défaut', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const rows = read(`ean;nom;emplacement\n${EAN.zip};Zip YKK 20cm;r9 a1, R1-A2-E1-C1\n${EAN.button};Bouton doré;R9-A1\n${EAN.clasp};Fermoir clip;au fond à gauche ; près du mur`.replace(' ; ', ' - '));
  const seen = importCatalogue(db, mgr, rows, { dryRun: true, applyPlaces: true });
  const count = Object.keys(db.locations).length;
  const r = importCatalogue(db, mgr, rows, { applyPlaces: true });
  assert.deepEqual([seen.placed, seen.newPlaces, seen.skipped.length], [2, 1, 1]);
  assert.deepEqual([r.placed, r.newPlaces], [2, 1], 'l\'aperçu annonçait le bon compte');
  assert.match(r.skipped[0].reason, /emplacement .*invalide/);
  assert.equal(Object.keys(db.locations).length, count + 1);
  assert.deepEqual(articleLocations(db, EAN.zip, IDS.paris).map(locCode), ['R9-A1', 'R1-A2-E1-C1', 'R1-A1-E1-C1'], 'l\'emplacement connu est gardé, à la suite');
  assert.deepEqual(articleLocations(db, EAN.zip, IDS.lyon), []);
  assert.deepEqual([importCatalogue(db, mgr, rows, { applyPlaces: true }).placed, importCatalogue(db, mgr, rows).placed], [0, 0]);
});

test('import : export CSV et export Excel donnent le même tableau', async () => {
  const rows = [{ e: EAN.zip, n: 'Zip ; doré', p: 1.6 }, { e: '012345678905', n: 'Bouton', p: 0.35 }];
  const cols = [{ label: 'ean13', get: (r) => r.e }, { label: 'name', get: (r) => r.n }, { label: 'price', get: (r) => r.p }];
  const csv = parseTable(stringify(rows, cols)), xlsx = await readTable(await writeXlsx(rows, cols));
  const a = smallDb(), b = smallDb();
  importCatalogue(a, ctxFor(a, 'mgrParis'), rowsFor(csv, guessColumns(csv)));
  importCatalogue(b, ctxFor(b, 'mgrParis'), rowsFor(xlsx, guessColumns(xlsx)));
  assert.deepEqual(a.articles, b.articles);
  assert.equal(a.articles['012345678905'].price, 0.35);
});

test('catalogue exporté puis réimporté tel quel, dans chaque dépôt et dans les deux formats : rien à changer', async () => {
  const db = orgDb();
  const admin = ctxFor(db, 'admin');
  const { id } = saveLocation(db, ctxFor(db, 'mgrLyon'), { depotId: IDS.lyon, rack: 'R9', allee: 'A1', etagere: 'E1', case: 'C1' });
  Object.assign(db.articles[EAN.clasp], { pack: 25, supplierId: ORG.ykk, supplierRef: '=YK;778', ref: 'FRM "1"', locations: { [IDS.lyon]: [IDS.locLyon, id] } });
  const list = Object.values(db.articles), cols = catalogueColumns(db);
  for (const table of [parseTable(stringify(list, cols)), await readTable(await writeXlsx(list, cols))]) {
    for (const depot of Object.values(db.depots)) {
      const titles = roleTitles(table, { depot, depots: Object.values(db.depots) });
      assert.deepEqual([titles.stock, titles.place], [`Quantité ${depot.code}`, `Emplacement ${depot.code}`]);
      const r = importCatalogue(db, { ...admin, depotId: depot.id }, rowsFor(table, guessColumns(table, { depot, depots: Object.values(db.depots) })), { dryRun: true, applyStock: true, applyPlaces: true });
      assert.deepEqual({ ...r, coded: r.coded.length }, { total: list.length, created: 0, updated: 0, unchanged: list.length, stockSet: 0, placed: 0, newPlaces: 0, codeless: 0, coded: 0, newSuppliers: [], skipped: [] }, depot.name);
    }
  }
});

test('dates exportées : une vraie date dans Excel, une date lisible dans un CSV', async () => {
  const at = new Date(2026, 11, 28, 9, 5), cols = [{ label: 'Date', get: (r) => r }];
  assert.equal(stringify([at], cols).split('\r\n')[1], '28/12/2026 09:05');
  const [sheet] = await openXlsx(await (await writeXlsx([at], cols)).arrayBuffer());
  const serial = Number((await sheet.read())[1].fields[0]);
  assert.equal(Math.floor(serial), 46384, 'numéro de jour d\'Excel : 28 décembre 2026');
  assert.ok(Math.abs((serial % 1) * 24 * 60 - (9 * 60 + 5)) < 0.01, 'heure de l\'atelier, sans décalage horaire');
});

test('import de pièces suggérées par l\'IA : codes internes, EAN du modèle ignorés', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const { eans, kitId } = importSuggestedParts(db, mgr, { parts: [
    { name: 'Fermoir', family: 'Fermoirs', typical_ean: '3700089690011', typical_threshold: 7 },
    { name: '<b>Anse</b>', family: 'Anses', typical_threshold: 'x' },
    { name: '' },
  ] });
  assert.equal(kitId, '');
  assert.equal(eans.length, 2);
  assert.ok(eans.every((e) => /^200\d{10}$/.test(e)));
  assert.equal(db.articles[EAN.zip].name, 'Zip YKK 20cm', 'l\'article existant n\'est pas écrasé par un EAN halluciné');
  assert.equal(db.articles[eans[0]].threshold, 7);
  assert.equal(db.articles[eans[1]].threshold, 5);
  expectOpError(() => importSuggestedParts(db, ctxFor(db, 'opParis'), { parts: [{ name: 'x' }] }), /non autorisée/);
});

test('pièces suggérées : celles du catalogue sont reconnues, et le produit peut devenir une fiche de montage', () => {
  const db = smallDb();
  const mgr = ctxFor(db, 'mgrParis');
  const parts = [{ id: 'p0', name: 'ZIP ykk 20CM ' }, { id: 'p1', name: 'Anse longue', family: 'Anses' }];
  const known = knownParts(db, parts);
  assert.deepEqual([...known], [['p0', EAN.zip]], 'même nom, sans tenir compte des majuscules');

  const { eans, kitId } = importSuggestedParts(db, mgr, { parts: [parts[1]], kit: { name: 'Sac cabas', known: [...known.values()] } });
  assert.deepEqual(db.kits[kitId].lines, [{ ean: EAN.zip, qty: 1 }, { ean: eans[0], qty: 1 }]);
  assert.equal(db.kits[kitId].name, 'Sac cabas');

  // Une fiche refusée n'ajoute aucune pièce : tout est vérifié avant la première écriture
  const before = JSON.stringify(db);
  const refuse = (kit, re, more = [{ name: 'Boucle' }]) => expectOpError(() => importSuggestedParts(db, mgr, { parts: more, kit }), re);
  refuse({ name: 'sac CABAS' }, /porte déjà ce nom/);
  refuse({ name: '  ' }, /Donnez un nom/);
  refuse({ name: 'Autre', known: ['0000000000000'] }, /inconnue du catalogue/);
  refuse({ name: 'Autre' }, /au moins une pièce/, []);
  assert.equal(JSON.stringify(db), before);
});

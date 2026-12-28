import test from 'node:test';
import assert from 'node:assert/strict';
import { detectSeparator, readLines, stringify, safeCell, normHeader } from '../../js/lib/csv.js';

const fields = (text, sep) => readLines(text, sep).map((l) => l.fields);

test('séparateur : celui de la plupart des premières lignes, hors guillemets', () => {
  assert.equal(detectSeparator('a;b;c\n1;2;3'), ';');
  assert.equal(detectSeparator('a,b,c\n1,2,3'), ',');
  assert.equal(detectSeparator('a\tb\tc'), '\t');
  assert.equal(detectSeparator('"a;b",c,d'), ',');
  assert.equal(detectSeparator('seul'), ';');
  assert.equal(detectSeparator(''), ';');
  assert.equal(detectSeparator('\uFEFFa;b'), ';');
  assert.equal(detectSeparator('Inventaire au 12 octobre, Paris\nean;prix\n40000011;1,50\n40000012;2,10'), ';', 'ligne de présentation et prix à virgule');
  assert.equal(detectSeparator('sep=,\na,b\n1,2'), ',');
});

test('guillemets, guillemets échappés, retour ligne dans un champ', () => {
  assert.deepEqual(fields('a;b\n"x;y";"dit ""oui"""\n"ligne1\nligne2";z', ';'), [['a', 'b'], ['x;y', 'dit "oui"'], ['ligne1\nligne2', 'z']]);
});

test('CRLF, CR seul, BOM, lignes vides, dernière ligne sans saut ; numéros de ligne du fichier', () => {
  assert.deepEqual(readLines('\uFEFFa;b\r\n1;2\r\n\r\n3;4'), [{ fields: ['a', 'b'], line: 1 }, { fields: ['1', '2'], line: 2 }, { fields: ['3', '4'], line: 4 }]);
  assert.deepEqual(fields('a;b\r1;2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(readLines(''), []);
  assert.deepEqual(readLines('\n\n'), []);
  assert.deepEqual(fields(' a ; ;c'), [['a', '', 'c']], 'champ vide gardé, espaces rognés');
});

test('titre de colonne normalisé : accents, casse, ponctuation', () => {
  assert.equal(normHeader('Référence '), 'reference');
  assert.equal(normHeader('Prix (€)'), 'prix');
});

test('safeCell neutralise l\'injection de formules mais pas les nombres négatifs', () => {
  assert.equal(safeCell('=SUM(A1:A9)'), "'=SUM(A1:A9)");
  assert.equal(safeCell('+33 1 23'), "'+33 1 23");
  assert.equal(safeCell('@cmd'), "'@cmd");
  assert.equal(safeCell('-1'), '-1');
  assert.equal(safeCell('-2,5'), '-2,5');
  assert.equal(safeCell('Zip YKK'), 'Zip YKK');
  assert.equal(safeCell(null), '');
});

test('stringify : séparateur, quotage, BOM, CRLF, aller-retour avec la lecture', () => {
  const cols = [{ key: 'ean', label: 'EAN' }, { key: 'name', label: 'Désignation' }, { key: 'qty', label: 'Qté', get: (r) => r.q }];
  const rows = [{ ean: '123', name: 'Zip; "or"', q: 4 }, { ean: '456', name: '=HYPERLINK("x")', q: -2 }];
  const out = stringify(rows, cols);
  assert.ok(out.startsWith('\uFEFF'));
  assert.ok(out.endsWith('\r\n'));
  assert.deepEqual(fields(out), [['EAN', 'Désignation', 'Qté'], ['123', 'Zip; "or"', '4'], ['456', '\'=HYPERLINK("x")', '-2']]);
  assert.equal(stringify([], cols, { bom: false }), 'EAN;Désignation;Qté\r\n');
});

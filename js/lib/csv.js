// CSV : lecture robuste (RFC 4180 : guillemets, guillemets échappés, retours ligne dans un champ, \r\n, BOM, séparateur
// ; , ou tabulation détecté) et écriture compatible Excel FR. Tableau et titres de colonnes : voir tabular.js.

/**
 * Séparateur d'un texte : celui que portent la plupart de ses premières lignes, hors guillemets. Une ligne de présentation
 * peut n'en avoir aucun, et un prix « 1,50 » contient une virgule : tabulation et point-virgule passent donc d'abord.
 */
export function detectSeparator(text) {
  const lines = String(text).replace(/^\uFEFF/, '').split(/\r\n?|\n/, 20).filter((l) => l.trim()).map((l) => l.replace(/"[^"]*"/g, ''));
  return ['\t', ';', ','].find((sep) => lines.filter((l) => l.includes(sep)).length * 2 >= Math.max(1, lines.length)) ?? ';';
}

/** Lignes non vides d'un texte séparé : `{ fields, line }` (`line` : n° de ligne source, 1 = première). Même forme que `openXlsx`. */
export function readLines(text, sep = detectSeparator(text)) {
  const src = String(text ?? '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'); // fins de ligne normalisées
  const records = [];
  let rec = [], field = '', inQuotes = false, i = 0, touched = false, line = 1, recLine = 1;
  const endField = () => { rec.push(field); field = ''; };
  const endRecord = () => {
    endField();
    if (rec.some((f) => f.trim() !== '') || touched) records.push({ fields: rec.map((f) => f.trim()), line: recLine });
    rec = []; touched = false;
  };
  while (i < src.length) {
    const c = src[i];
    if (c === '\n') line++;
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQuotes = true; touched = true; i++; continue; }
    if (c === sep) { endField(); touched = true; i++; continue; }
    if (c === '\n') { endRecord(); recLine = line; i++; continue; }
    field += c; touched = true; i++;
  }
  if (field !== '' || rec.length || touched) endRecord();
  return records.filter((r) => r.fields.some((f) => f !== ''));
}

/** En-tête normalisé : minuscules, sans accents ni ponctuation (« Désignation » → « designation »). */
export const normHeader = (h) =>
  String(h ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]/g, '');

const two = (n) => String(n).padStart(2, '0');
/** Écriture française, reconnue par Excel : virgule décimale, « 28/12/2026 09:05 ». */
const french = (v) => {
  if (typeof v === 'number') return String(v).replace('.', ',');
  if (!(v instanceof Date)) return String(v ?? '');
  return Number.isNaN(v.getTime()) ? '' : `${two(v.getDate())}/${two(v.getMonth() + 1)}/${v.getFullYear()} ${two(v.getHours())}:${two(v.getMinutes())}`;
};

/** Neutralise l'injection de formules (=, +, -, @, tab, CR) à l'ouverture dans un tableur. */
export const safeCell = (v) => {
  const s = french(v);
  return /^[=+\-@\t\r]/.test(s) && !/^[+-]?\d+([.,]\d+)?$/.test(s) ? `'${s}` : s;
};

const quote = (s, sep) => (/["\r\n]/.test(s) || s.includes(sep) ? `"${s.replace(/"/g, '""')}"` : s);

/**
 * Objets → texte CSV. `columns` : [{key,label,get?}] ; séparateur « ; » et BOM par défaut
 * (ouverture directe dans Excel en français).
 */
export function stringify(rows, columns, { sep = ';', bom = true } = {}) {
  const lines = [columns.map((c) => quote(String(c.label), sep)).join(sep)];
  for (const r of rows) {
    lines.push(columns.map((c) => quote(safeCell(c.get ? c.get(r) : r[c.key]), sep)).join(sep));
  }
  return (bom ? '\uFEFF' : '') + lines.join('\r\n') + '\r\n';
}

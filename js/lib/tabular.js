// Fichier de catalogue (Excel, CSV, cellules copiées depuis un tableur) → tableau : des colonnes titrées et leurs lignes.
import { readLines, normHeader } from './csv.js';
import { openXlsx } from './xlsx.js';

/**
 * Octets d'un fichier texte → chaîne. Un CSV enregistré par Excel en français est en Windows-1252 (« é » illisible en
 * UTF-8), son « Texte Unicode » en UTF-16.
 */
export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

const letter = (i) => (i < 26 ? '' : String.fromCharCode(64 + Math.floor(i / 26))) + String.fromCharCode(65 + (i % 26));
const filled = (l) => l.fields.filter(Boolean).length;
const NUMBER = /^[\d\s.,€%+-]+$/;

/**
 * Lignes lues → tableau. Les lignes de présentation du haut (« Inventaire au 12 octobre ») sont sautées ; les titres sont
 * la première ligne pleine, si elle ne contient aucun nombre. Sans titres, une colonne porte sa lettre.
 * @param {{fields:string[], line:number}[]} lines
 * @returns {{columns:{key:string, label:string, sample:string}[], rows:{line:number, cells:string[]}[]}}
 */
export function toTable(lines) {
  const usual = Math.max(0, ...lines.slice(0, 20).map(filled));
  const top = Math.max(0, lines.findIndex((l) => filled(l) > usual / 2));
  const head = lines[top];
  if (!head) return { columns: [], rows: [] };
  const titled = !head.fields.some((f) => f && NUMBER.test(f));
  const rows = lines.slice(titled ? top + 1 : top).map(({ fields, line }) => ({ line, cells: fields }));
  const width = lines.slice(top).reduce((n, l) => Math.max(n, l.fields.length), 0);
  const columns = Array.from({ length: width }, (_, i) => {
    const title = titled ? head.fields[i] ?? '' : '';
    return { key: normHeader(title), label: title || `Colonne ${letter(i)}`, sample: rows.find((r) => r.cells[i])?.cells[i] ?? '' };
  });
  return { columns, rows };
}

/** Cellules copiées depuis un tableur, ou contenu d'un CSV. */
export const parseTable = (text) => toTable(readLines(text));

/**
 * Fichier choisi par la personne, reconnu à son contenu et non à son extension.
 * @param {Blob} file
 * @param {number} [sheet] onglet voulu ; sinon le premier qui contient plus qu'un titre
 * @returns {Promise<{columns:object[], rows:object[], sheets:string[], sheet:number}>}
 */
export async function readTable(file, sheet) {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xd0 && bytes[1] === 0xcf) throw Object.assign(new Error('Classeur protégé par un mot de passe ou ancien format (.xls) : enregistrez-le en .xlsx sans mot de passe, ou copiez ses cellules et collez-les ici.'), { isOpError: true });
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) return { ...parseTable(decodeText(bytes)), sheets: [], sheet: 0 }; // « PK » : archive ZIP
  const sheets = await openXlsx(buffer);
  let at = sheets[sheet] ? sheet : 0;
  let lines = await sheets[at]?.read() ?? [];
  for (let i = 1; sheet === undefined && lines.length < 2 && i < sheets.length; i++) {
    const other = await sheets[i].read();
    if (other.length > 1) { at = i; lines = other; }
  }
  return { ...toTable(lines), sheets: sheets.map((s) => s.name), sheet: at };
}

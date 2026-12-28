// Classeurs Excel (.xlsx), lecture et écriture. Un .xlsx est une archive ZIP de fichiers XML : le navigateur sait la
// (dé)compresser, aucune bibliothèque n'est nécessaire. Écriture en Excel plutôt qu'en CSV : un code-barres y reste du
// texte, alors qu'Excel affiche celui d'un CSV en « 3,70009E+12 » et en perd les derniers chiffres à l'enregistrement.
// Fonctions sans DOM → testées en Node.

const MAX_BYTES = 64 * 1024 * 1024; // texte décompressé au plus : une archive piégée ne remplit pas la mémoire
const MAX_ROWS = 20_000, MAX_COLS = 200;
const bad = (message) => Object.assign(new Error(message), { isOpError: true });
const DAMAGED = 'Classeur Excel incomplet ou endommagé.';
const utf8 = new TextDecoder();

// ── Lecture ──
/** Fichiers de l'archive, d'après son répertoire central. */
function readZip(buffer) {
  const view = new DataView(buffer), bytes = new Uint8Array(buffer);
  let end = buffer.byteLength - 22;
  const stop = Math.max(0, end - 65_535);
  while (end >= stop && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < stop) throw bad(DAMAGED);
  const files = new Map();
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (at + 46 > buffer.byteLength || view.getUint32(at, true) !== 0x02014b50) throw bad(DAMAGED);
    const name = view.getUint16(at + 28, true);
    files.set(utf8.decode(bytes.subarray(at + 46, at + 46 + name)), { method: view.getUint16(at + 10, true), size: view.getUint32(at + 20, true), at: view.getUint32(at + 42, true) });
    at += 46 + name + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  let budget = MAX_BYTES;
  /** Texte d'un fichier de l'archive ('' s'il n'y est pas). */
  return async (path) => {
    const f = files.get(path);
    if (!f) return '';
    if (f.at + 30 > buffer.byteLength) throw bad(DAMAGED);
    const from = f.at + 30 + view.getUint16(f.at + 26, true) + view.getUint16(f.at + 28, true);
    const packed = bytes.subarray(from, from + f.size);
    if (f.method === 0) return utf8.decode(packed);
    if (f.method !== 8) throw bad('Classeur Excel d\'un format inconnu : enregistrez-le de nouveau, ou en CSV.');
    if (typeof DecompressionStream === 'undefined') throw bad('Ce navigateur est trop ancien pour lire un classeur Excel : enregistrez le fichier en CSV, ou copiez ses cellules et collez-les ici.');
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const text = new TextDecoder();
    let out = '';
    for (;;) {
      const { done, value } = await reader.read().catch(() => { throw bad(DAMAGED); });
      if (done) return out + text.decode();
      budget -= value.length;
      if (budget < 0) { reader.cancel().catch(() => {}); throw bad('Classeur trop volumineux.'); }
      out += text.decode(value, { stream: true });
    }
  };
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' };
const decodeXml = (s) => s
  .replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]+));/gi, (all, hex, dec, name) => {
    if (name) return ENTITIES[name] ?? all;
    const n = hex ? parseInt(hex, 16) : Number(dec);
    return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
  })
  .replace(/_x000[dD]_/g, '');
const attr = (tag, name) => { const m = new RegExp(`(?:^|\\s)(?:\\w+:)?${name}=(?:"([^"]*)"|'([^']*)')`).exec(tag); return decodeXml(m?.[1] ?? m?.[2] ?? ''); };
/** Balises `name` (préfixe d'espace de noms accepté) : [attributs, contenu]. */
const tags = (xml, name) => [...xml.matchAll(new RegExp(`<(?:\\w+:)?${name}(\\s[^>]*?)?(?:/>|>([\\s\\S]*?)</(?:\\w+:)?${name}>)`, 'g'))].map((m) => [m[1] ?? '', m[2] ?? '']);
/** Texte d'une cellule ou d'une chaîne partagée (morceaux mis bout à bout, lecture phonétique exclue). */
const textOf = (xml) => decodeXml(tags(xml.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, ''), 't').map(([, t]) => t).join(''));

/** « C5 » → 2 */
function columnOf(ref) {
  const name = /^[A-Z]{1,3}/.exec(ref)?.[0];
  return name ? [...name].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : -1;
}

function valueOf([meta, body], shared) {
  const type = attr(meta, 't');
  if (type === 'inlineStr') return textOf(body);
  const v = decodeXml(tags(body, 'v')[0]?.[1] ?? '');
  if (type === 's') return shared[Number(v)] ?? '';
  if (type === 'e') return '';
  if ((type && type !== 'n') || v === '') return v;
  const n = Number(v); // 3.700089690011E12 et 1.1000000000000001 : écritures d'Excel pour 3700089690011 et 1,1
  return Number.isFinite(n) ? String(n) : v;
}

/** Lignes non vides d'une feuille ; `line` : numéro de ligne affiché par Excel. */
function linesOf(sheet, shared) {
  const out = [];
  let line = 0;
  for (const [meta, body] of tags(sheet, 'row')) {
    line = Number(attr(meta, 'r')) || line + 1;
    const fields = [];
    for (const cell of tags(body, 'c')) {
      const at = columnOf(attr(cell[0], 'r'));
      const i = at < 0 ? fields.length : at;
      if (i >= MAX_COLS) continue;
      while (fields.length < i) fields.push('');
      fields[i] = valueOf(cell, shared).trim();
    }
    if (fields.some(Boolean)) out.push({ fields, line });
    if (out.length >= MAX_ROWS) break;
  }
  return out;
}

/**
 * Feuilles visibles d'un classeur, dans l'ordre des onglets.
 * @param {ArrayBuffer} buffer
 * @returns {Promise<{name:string, read:() => Promise<{fields:string[], line:number}[]>}[]>}
 */
export async function openXlsx(buffer) {
  const file = readZip(buffer);
  const book = await file('xl/workbook.xml');
  if (!book) throw bad('Ce fichier n\'est pas un classeur Excel (.xlsx).');
  const rels = tags(await file('xl/_rels/workbook.xml.rels'), 'Relationship').map(([a]) => ({ id: attr(a, 'Id'), type: attr(a, 'Type'), target: attr(a, 'Target') }));
  const path = (rel, fallback) => (rel ? (rel.target.startsWith('/') ? rel.target.slice(1) : `xl/${rel.target}`) : fallback);
  let shared = null;
  const strings = () => (shared ??= file(path(rels.find((r) => r.type.endsWith('/sharedStrings')), 'xl/sharedStrings.xml')).then((xml) => tags(xml, 'si').map(([, si]) => textOf(si))));
  const sheets = tags(book, 'sheet').map(([a], i) => ({
    name: attr(a, 'name'), hidden: /hidden/i.test(attr(a, 'state')),
    read: async () => linesOf(await file(path(rels.find((r) => r.id === attr(a, 'id')), `xl/worksheets/sheet${i + 1}.xml`)), await strings()),
  }));
  const visible = sheets.filter((s) => !s.hidden);
  return (visible.length ? visible : sheets).map(({ name, read }) => ({ name, read }));
}

// ── Écriture ──
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(bytes) {
  let c = -1;
  for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

/** Fichiers `[chemin, texte]` → archive ZIP. */
async function writeZip(entries) {
  const deflate = typeof CompressionStream !== 'undefined'; // à défaut, archive non compressée : plus lourde, tout aussi lisible
  const parts = [], central = [];
  let at = 0;
  for (const [path, text] of entries) {
    const name = new TextEncoder().encode(path), plain = new TextEncoder().encode(text);
    const data = deflate ? new Uint8Array(await new Response(new Blob([plain]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : plain;
    /** En-tête local (30 octets) ou entrée du répertoire central (46) : les mêmes champs, décalés de `shift`. */
    const head = (size, signature, shift) => {
      const v = new DataView(new ArrayBuffer(size));
      v.setUint32(0, signature, true);
      if (shift) v.setUint16(4, 20, true);
      v.setUint16(4 + shift, 20, true);
      v.setUint16(8 + shift, deflate ? 8 : 0, true);
      v.setUint16(12 + shift, 0x21, true); // 1er janvier 1980 : une date fixe rend le fichier reproductible
      v.setUint32(14 + shift, crc32(plain), true);
      v.setUint32(18 + shift, data.length, true);
      v.setUint32(22 + shift, plain.length, true);
      v.setUint16(26 + shift, name.length, true);
      if (shift) v.setUint32(42, at, true);
      return new Uint8Array(v.buffer);
    };
    central.push(head(46, 0x02014b50, 2), name);
    parts.push(head(30, 0x04034b50, 0), name, data);
    at += 30 + name.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, central.reduce((n, p) => n + p.length, 0), true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const NS = 'http://schemas.openxmlformats.org';
const encodeXml = (v) => String(v ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const letters = (i) => (i < 26 ? '' : letters(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

/** Date → numéro de jour d'Excel (25 569 : le 1er janvier 1970), à l'heure de l'appareil. */
const serial = (d) => (d.getTime() - d.getTimezoneOffset() * 60_000) / 86_400_000 + 25_569;

/**
 * Tableau → classeur d'une feuille : titres en gras et figés, filtres, largeurs ajustées. Un nombre reste un nombre et une
 * date une date (calculables, triables), tout le reste est du texte : un code-barres garde tous ses chiffres et aucune
 * formule n'est exécutée.
 * @param {{label:string, get:(row:any) => string|number|Date}[]} columns
 * @returns {Promise<Blob>}
 */
export async function writeXlsx(rows, columns, { sheet = 'Feuille 1' } = {}) {
  const width = columns.map((c) => c.label.length + 3); // place de la flèche du filtre
  const line = (values, r, style) => `<row r="${r}">${values.map((v, i) => {
    const at = `r="${letters(i)}${r}"`;
    if (typeof v === 'number' && Number.isFinite(v)) return `<c ${at}><v>${v}</v></c>`;
    if (v instanceof Date) {
      width[i] = Math.max(width[i], 17);
      return Number.isNaN(v.getTime()) ? '' : `<c ${at} s="3"><v>${serial(v)}</v></c>`;
    }
    const text = encodeXml(v);
    width[i] = Math.max(width[i], Math.min(60, text.length + 1));
    return text && `<c ${at} s="${style}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`;
  }).join('')}</row>`;
  const body = line(columns.map((c) => c.label), 1, 1) + rows.map((row, i) => line(columns.map((c) => c.get(row)), i + 2, 2)).join('');
  const name = encodeXml(sheet.replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31)) || 'Feuille 1';
  const rel = (id, type, target) => `<Relationship Id="${id}" Type="${NS}/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const part = (path, type) => `<Override PartName="/xl/${path}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${type}+xml"/>`;
  return writeZip([
    ['[Content_Types].xml', `${XML}<Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part('workbook', 'sheet.main')}${part('worksheets/sheet1', 'worksheet')}${part('styles', 'styles')}</Types>`],
    ['_rels/.rels', `${XML}<Relationships xmlns="${NS}/package/2006/relationships">${rel('rId1', 'officeDocument', 'xl/workbook.xml')}</Relationships>`],
    ['xl/workbook.xml', `${XML}<workbook xmlns="${NS}/spreadsheetml/2006/main" xmlns:r="${NS}/officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `${XML}<Relationships xmlns="${NS}/package/2006/relationships">${rel('rId1', 'worksheet', 'worksheets/sheet1.xml')}${rel('rId2', 'styles', 'styles.xml')}</Relationships>`],
    // Styles des cellules : 0 nombre, 1 titre (gras), 2 texte (« @ » : une correction faite dans Excel reste du texte), 3 date et heure
    ['xl/styles.xml', `${XML}<styleSheet xmlns="${NS}/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="22" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${XML}<worksheet xmlns="${NS}/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${width.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${body}</sheetData><autoFilter ref="A1:${letters(columns.length - 1)}${rows.length + 1}"/></worksheet>`],
  ]);
}

// Texte, échappement HTML, formats et conversions numériques. Aucune dépendance au DOM.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

/** Échappe une valeur pour l'insérer dans du HTML (contenu ou attribut entre guillemets). */
export const esc = (v) => String(v ?? '').replace(/[&<>"'`]/g, (c) => ESC[c]);

/** Fragment HTML déjà sûr : seul type accepté par `setHtml()`. */
export class SafeHtml {
  constructor(value) { this.value = value; }
  toString() { return this.value; }
}

/** Marque une chaîne comme sûre. À réserver à du contenu construit par le code (jamais saisi). */
export const raw = (s) => new SafeHtml(String(s));

const NB = '\u00a0', UNIT = '(?:j|h|min|s|cm|mm|kg)(?![\\p{L}\\d])';
const BEFORE = / (?=[:;!?»%€–])/g, AFTER = /([«≈×]|n°) |(\d) (?=\p{L})/gu, LEADING = new RegExp(`^ (?=${UNIT})`, 'u');
/** Espaces insécables du français : ni « ? », ni « € », ni « cm » seuls en début de ligne, ni « « » ou « 12 » (pièces) seul à la fin. */
export const typo = (s) => s.replace(BEFORE, NB).replace(AFTER, `$1$2${NB}`);

const render = (v, text) => {
  if (v == null || v === false || v === true) return '';
  if (v instanceof SafeHtml) return v.value;
  if (Array.isArray(v)) return v.map((x) => render(x, text)).join('');
  return esc(text && typeof v === 'string' ? typo(v) : v);
};

/**
 * Lecture d'un gabarit, une fois pour toutes : ses textes fixes avec leurs espaces insécables et, pour chaque valeur,
 * si elle est affichée. Ce qui est dans une balise (attribut, valeur d'un champ) ou dans un <textarea> n'est jamais touché.
 */
const read = new WeakMap();
function readTemplate(strings) {
  let tag = false, quote = '', area = false;
  const text = [];
  const fixed = strings.map((s, n) => {
    let out = '', from = 0;
    const flush = (to, shown) => { const part = s.slice(from, to); out += shown ? typo(n && !from ? part.replace(LEADING, NB) : part) : part; from = to; };
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (quote) { if (c === quote) quote = ''; }
      else if (tag) { if (c === '"') quote = c; else if (c === '>') { flush(i + 1, false); tag = false; } }
      else if (c === '<') { flush(i, !area); tag = true; area = s.startsWith('<textarea', i); }
      else if (c === '"' && s[i - 1] === '=') { flush(i, !area); quote = c; } // fragment d'attribut : html`max="${n}"`
    }
    const shown = !tag && !quote && !area;
    flush(s.length, shown);
    text.push(shown);
    return out;
  });
  const t = { fixed, text };
  read.set(strings, t);
  return t;
}

/**
 * Gabarit HTML auto-échappant : toute valeur interpolée est échappée, sauf `SafeHtml`
 * (autre `html\`\``, `raw()`), tableaux (concaténés) et false/null/undefined (ignorés).
 * Règle d'équipe : attributs TOUJOURS entre guillemets (`class="${x}"`).
 */
export function html(strings, ...values) {
  const { fixed, text } = read.get(strings) ?? readTemplate(strings);
  let out = fixed[0];
  for (let i = 0; i < values.length; i++) out += render(values[i], text[i]) + fixed[i + 1];
  return new SafeHtml(out);
}

/** Texte saisi ou reçu, remis au propre : une ligne, sans caractère de contrôle, `max` caractères au plus. */
export const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

/** Normalise pour la recherche : minuscules, sans accents, œ→oe, æ→ae. */
export const fold = (s) =>
  String(s ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/æ/g, 'ae')
    .trim();

// Texte replié mis en cache : une recherche parcourt des milliers de fiches à chaque frappe, et
// `normalize` coûte cher. Les mêmes textes (désignations, codes) reviennent d'une frappe à l'autre.
const folded = new Map();
function foldCached(s) {
  let f = folded.get(s);
  if (f === undefined) {
    if (folded.size > 50_000) folded.clear();
    f = fold(s);
    folded.set(s, f);
  }
  return f;
}

/** Tous les mots de la requête doivent apparaître (insensible casse/accents). */
export function matches(query, ...fields) {
  const tokens = fold(query).split(/\s+/).filter(Boolean);
  if (!tokens.length) return true;
  const hay = foldCached(fields.join(' '));
  return tokens.every((t) => hay.includes(t));
}

/** Tri « naturel » français (R2 avant R10, sans tenir compte des accents ni de la casse). */
const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });
export const natCompare = (a, b) => collator.compare(String(a ?? ''), String(b ?? ''));

/** Entier strict : `"3"`, `3`, `" 12 "` → nombre ; `"3.5"`, `"1e3"`, `""`, `NaN` → NaN. */
export function toInt(v) {
  if (typeof v === 'number') return Number.isInteger(v) ? v : NaN;
  const s = String(v ?? '').trim();
  return /^[+-]?\d+$/.test(s) ? Number(s) : NaN;
}

/** Entier borné, avec valeur de repli si invalide. */
export function intIn(v, min, max, fallback = NaN) {
  const n = toInt(v);
  return Number.isNaN(n) || n < min || n > max ? fallback : n;
}

/** Total d'une saisie de comptage : « 50+50+12 » → 112 (des paquets, puis le vrac). NaN si elle est vide ou illisible. */
export function sumOf(v) {
  const parts = String(v ?? '').replace(/\s/g, '').split('+').filter(Boolean);
  return parts.length && parts.every((p) => /^\d+$/.test(p)) ? parts.reduce((n, p) => n + Number(p), 0) : NaN;
}

const LONGEST = 30;
/** Contenu du champ après une touche du pavé. `fresh` : la quantité affichée n'a pas été tapée, le premier chiffre la remplace. */
export function typeDigit(text, digit, fresh = false) {
  if (digit === 'back') return text.slice(0, -1);
  if (digit === '+') return !text || text.endsWith('+') ? text : `${text}+`;
  const next = (fresh ? digit : text + digit).replace(/(^|\+)0+(?=\d)/g, '$1');
  return next.length > LONGEST ? text : next;
}
/** Ce qu'un clavier ou une douchette a écrit dans ce champ : chiffres et « + » seulement. */
export const typedDigits = (value) => value.replace(/[^\d+]/g, '').slice(0, LONGEST);

/** Décimal tolérant la virgule française (`"2,5"`) ; NaN si invalide ou négatif. */
export function toMoney(v) {
  const s = String(v ?? '').trim().replace(/\s/g, '').replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return NaN;
  return Math.round(Number(s) * 100) / 100;
}

export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));

// ── Formats (locale fr-FR) ──
const nf = new Intl.NumberFormat('fr-FR');
const eur0 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const eur2 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2 });
// Espace fine insécable (U+202F) → insécable ordinaire : absente de nombreuses polices, elle disparaît visuellement (« 1056 »).
const readable = (s) => s.replace(/\u202f/g, '\u00a0');
export const fmtInt = (n) => readable(nf.format(Number(n) || 0));
export const fmtEur = (n, decimals = false) => readable((decimals ? eur2 : eur0).format(Number(n) || 0));

const dFmt = new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
const tFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' });
const longFmt = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
const dayFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long' });
const first = (s) => s.replace(/(^| )1 (?=\D)/, '$11er '); // « 1er janvier », et non « 1 janvier »
const longDate = (d) => first(longFmt.format(d));

const asDate = (v) => (v instanceof Date ? v : new Date(v));
export const fmtDate = (v) => (Number.isNaN(asDate(v).getTime()) ? '—' : dFmt.format(asDate(v)));
export const fmtDateTime = (v) => (Number.isNaN(asDate(v).getTime()) ? '—' : `${dFmt.format(asDate(v))} ${tFmt.format(asDate(v))}`);
export const fmtLongDate = (v) => longDate(asDate(v));
/** « 4 janvier » : jour proche, sans l'année. */
export const fmtDayMonth = (v) => (Number.isNaN(asDate(v).getTime()) ? '—' : first(dayFmt.format(asDate(v))));
/** « du 21 au 28 décembre », « du 28 décembre au 4 janvier ». */
export function fmtSpan(from, to) {
  const [a, b] = [fmtDayMonth(from), fmtDayMonth(to)], [day, month] = a.split(' ');
  return `du ${b.endsWith(` ${month}`) ? day : a} au ${b}`;
}
export const fmtTime = (v) => (Number.isNaN(asDate(v).getTime()) ? '—' : tFmt.format(asDate(v)));
/** Jour AAAA-MM-JJ en clair : « Aujourd'hui », « Hier », « lundi 21 décembre » (avec l'année si ce n'est pas celle-ci). */
export function fmtDay(day, now = new Date()) {
  if (day === localDay(now)) return 'Aujourd\'hui';
  const d = new Date(`${day}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '—';
  if (day === localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12))) return 'Hier';
  return `${longDate(d)}${d.getFullYear() === now.getFullYear() ? '' : ` ${d.getFullYear()}`}`;
}

/** « à l'instant », « il y a 5 min », « il y a 3 h », « il y a 2 j », « le 21 décembre », puis avec l'année au-delà de dix mois. */
export function fmtRelative(v, now = new Date()) {
  const d = asDate(v);
  if (Number.isNaN(d.getTime())) return '—';
  const s = (asDate(now) - d) / 1000;
  if (s < 45) return "à l'instant";
  if (s < 3600) return `il y a ${Math.max(1, Math.round(s / 60))} min`;
  if (s < 86400) return `il y a ${Math.floor(s / 3600)} h`;
  if (s < 86400 * 7) return `il y a ${Math.floor(s / 86400)} j`;
  return `le ${s < 86400 * 300 ? fmtDayMonth(d) : dFmt.format(d)}`;
}

/**
 * Jour LOCAL au format AAAA-MM-JJ (noms de fichiers, « une fois par jour »). `toISOString()` donnerait le
 * jour UTC : entre minuit et 2 h en France, ce serait encore la veille.
 */
export function localDay(v = new Date()) {
  const d = asDate(v);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Initiales pour un avatar : « Sophie Martin » → « SM ». */
export const initials = (name) =>
  String(name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';

/** Pluriel simple français : plural(2,'article') → « 2 articles ». */
export const plural = (n, one, many = `${one}s`) => `${fmtInt(n)} ${Math.abs(n) > 1 ? many : one}`;

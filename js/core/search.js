// Recherche universelle : index de mots, tolérance aux fautes de frappe, classement, commandes rapides.
// Fonctions pures (aucun accès au DOM) → testées en Node.
//
// Un document : { id, kind, title, fields: [[texte, poids]…], codes: [[code, poids]…] }
//   fields  texte libre (désignation, famille, consigne…) : découpé en mots repliés (sans accent, sans pluriel)
//   codes   référence, code-barres, emplacement : cherché par morceaux ET d'un bloc (« bnd-cn », « r1a2 »)
// `boost(document)` → 0 à 1 : habitude de la personne ou du dépôt ; elle départage, sans faire passer devant une
// réponse nettement moins bonne.
// Chaque mot tapé doit se retrouver dans le document. À défaut, les documents qui en contiennent le plus.
import { fold, natCompare } from '../lib/text.js';
import { isCode } from '../lib/ean.js';

const cache = new Map();
const memo = (key, fn) => {
  let v = cache.get(key);
  if (v === undefined) {
    if (cache.size > 60_000) cache.clear();
    v = fn();
    cache.set(key, v);
  }
  return v;
};

/** Pluriel simple retiré : « boutons » → « bouton », « anneaux » → « anneau ». */
const singular = (w) => (w.length > 3 && /[a-z][sx]$/.test(w) && !/ss$/.test(w) ? w.slice(0, -1) : w);
/** Mots d'un texte : repliés, coupés sur tout ce qui n'est ni lettre ni chiffre (« Ø18mm » → « 18mm »). */
export const words = (text) => memo(`t${text}`, () => fold(text).replace(/ø/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(singular));
/** Un code d'un bloc, sans ponctuation : « BND-CN-120 » → « bndcn120 ». */
const compact = (code) => memo(`c${code}`, () => fold(code).replace(/[^\p{L}\p{N}]+/gu, ''));

export function buildIndex(docs) {
  const postings = new Map(); // mot → [document, poids, document, poids…]
  const add = (word, doc, weight) => {
    const list = postings.get(word);
    if (list) list.push(doc, weight); else postings.set(word, [doc, weight]);
  };
  docs.forEach((d, i) => {
    for (const [text, weight] of d.fields ?? []) for (const w of text ? words(text) : []) add(w, i, weight);
    for (const [code, weight] of d.codes ?? []) {
      if (!code) continue;
      const whole = compact(code), parts = words(code);
      add(whole, i, weight);
      if (parts.length > 1) for (const p of parts) add(p, i, weight * 0.8);
    }
  });
  return { docs, postings, list: [...postings.keys()] };
}

/** Distance d'édition (lettre oubliée, en trop, changée ou inversée) entre `t` et le DÉBUT de `w`, bornée à `max`. */
export function typoDistance(t, w, max) {
  const n = t.length, m = Math.min(w.length, n + max);
  let before = null, prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= m; j++) {
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (t[i - 1] === w[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && t[i - 1] === w[j - 2] && t[i - 2] === w[j - 1]) v = Math.min(v, before[j - 2] + 1);
      row.push(v);
      if (v < least) least = v;
    }
    if (least > max) return max + 1;
    before = prev; prev = row;
  }
  return Math.min(max + 1, ...prev);
}

const DIGITS = /^\d+$/;
/** Qualité de la correspondance d'un mot tapé avec un mot de l'index (0 = aucune). */
function quality(t, w) {
  if (w === t) return 1;
  if (w.startsWith(t)) return 0.75 + 0.2 * (t.length / w.length);
  if (t.length >= 3 && DIGITS.test(t) && w.length >= 8 && w.endsWith(t) && DIGITS.test(w)) return 0.85; // derniers chiffres d'un code-barres
  return t.length >= 2 && w.includes(t) ? 0.45 : 0;
}

const digitsOf = (w) => w.replace(/\D+/g, '');
/**
 * Mots de l'index proches d'un mot tapé : correspondances franches, sinon fautes de frappe. → Map mot → qualité
 * Une faute se devine sur des lettres, jamais sur des chiffres : 12 mm n'est pas 18 mm, SAV-1301 n'est pas SAV-1001.
 */
function near(index, t) {
  const found = new Map();
  for (const w of index.list) { const q = quality(t, w); if (q) found.set(w, q); }
  if (found.size || t.length < 4 || DIGITS.test(t)) return found;
  const max = t.length >= 8 ? 2 : 1, number = digitsOf(t);
  for (const w of index.list) {
    if (w.length < t.length - max || (w[0] !== t[0] && w[1] !== t[0] && w[0] !== t[1])) continue;
    if (number && !digitsOf(w).startsWith(number)) continue;
    const d = typoDistance(t, w, max);
    if (d <= max) found.set(w, 0.5 - 0.12 * d);
  }
  return found;
}

/** Mots d'une recherche. Un mot ponctué (« bnd-cn », « r1.a2 ») reste d'un bloc. */
const tokens = (query) => fold(query).split(/\s+/).map((t) => singular(t.replace(/ø/g, '').replace(/[^\p{L}\p{N}]+/gu, ''))).filter(Boolean).slice(0, 8);

/**
 * @param {{boost?: (doc: object) => number, limit?: number}} [opt]
 * @returns {{doc: object, score: number, partial: boolean}[]} du plus pertinent au moins pertinent ;
 *   `partial` : aucun document ne contient tous les mots, ceux-ci en contiennent le plus
 */
export function searchIndex(index, query, { boost = () => 0, limit = Infinity } = {}) {
  const wanted = tokens(query);
  if (!wanted.length) return [];
  const total = new Map(); // document → [mots trouvés, somme]
  for (const t of wanted) {
    const best = new Map();
    for (const [w, q] of near(index, t)) {
      const list = index.postings.get(w);
      for (let i = 0; i < list.length; i += 2) {
        const s = q * list[i + 1];
        if (s > (best.get(list[i]) ?? 0)) best.set(list[i], s);
      }
    }
    for (const [doc, s] of best) { const e = total.get(doc); if (e) { e[0]++; e[1] += s; } else total.set(doc, [1, s]); }
  }
  let most = 0;
  const rows = [];
  for (const [i, [n, sum]] of total) {
    most = Math.max(most, n);
    rows.push({ doc: index.docs[i], n, score: sum / wanted.length });
  }
  const partial = most < wanted.length;
  if (partial && most < Math.ceil(wanted.length / 2)) return [];
  return rows.filter((r) => r.n === most).map(({ doc, score }) => ({ doc, score: score * (1 + 0.25 * Math.min(1, boost(doc))), partial }))
    .sort((a, b) => b.score - a.score || natCompare(a.doc.title, b.doc.title)).slice(0, limit);
}

/** Passages d'un texte qui répondent à la recherche : [[début, fin]…], pour les mettre en évidence. */
export function marks(text, query) {
  const s = String(text ?? '');
  // Repli lettre à lettre : les positions restent celles du texte affiché (« œ » compte pour deux lettres au même endroit)
  let flat = '';
  const at = [];
  [...s].reduce((pos, ch) => { for (const c of fold(ch) || ' ') { flat += c; at.push([pos, pos + ch.length]); } return pos + ch.length; }, 0);
  const out = [];
  for (const t of tokens(query)) {
    let i = flat.search(new RegExp(`(?<![\\p{L}\\p{N}])${t}`, 'u'));
    if (i < 0) i = flat.indexOf(t);
    if (i >= 0) out.push([at[i][0], at[i + t.length - 1][1]]);
  }
  return out.sort((a, b) => a[0] - b[0]).reduce((acc, r) => {
    const last = acc.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else acc.push([...r]);
    return acc;
  }, []);
}

// ── Commandes rapides ──
const VERBS = {
  out: ['sortir', 'sortie', 'sors', 'sort', 'prendre', 'prelever'],
  in: ['entrer', 'entree', 'rentrer', 'ranger', 'ajouter'],
  order: ['commander'],
  count: ['compter', 'comptage', 'verifier'],
  label: ['etiqueter', 'etiquette', 'etiquettes'],
};
const VERB = new Map(Object.entries(VERBS).flatMap(([verb, list]) => list.map((w) => [w, verb])));

/**
 * Commande tapée : « sortir 5 zip noir », « entrer zip noir x10 », « -5 zip noir », « +3 bouton nacre ».
 * @returns {{verb: 'out'|'in'|'order'|'count'|'label', qty: number|null, rest: string} | null}
 */
export function parseCommand(text) {
  const s = String(text ?? '').trim().replace(/\s+/g, ' ');
  const signed = /^([+\-−–])\s?(\d{1,6}) (.+)$/.exec(s);
  if (signed) return { verb: signed[1] === '+' ? 'in' : 'out', qty: Number(signed[2]), rest: signed[3] };
  const [first, ...others] = s.split(' ');
  const verb = VERB.get(fold(first));
  if (!verb) return null;
  let rest = others.join(' '), qty = null;
  const lead = /^(\d{1,6})(?: ?[x×*])?(?: (.+))?$/i.exec(rest);
  const tail = /^(.+?) ?[x×*] ?(\d{1,6})$/i.exec(rest);
  if (lead) { qty = Number(lead[1]); rest = lead[2] ?? ''; } else if (tail) { rest = tail[1]; qty = Number(tail[2]); }
  return { verb, qty: qty && qty > 0 ? qty : null, rest: rest.trim() };
}

/** La saisie est-elle un code-barres complet ? (lecteur, collage) */
export const asCode = (text) => { const s = String(text ?? '').replace(/\s+/g, ''); return isCode(s) ? s : null; };

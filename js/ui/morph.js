// Mise à jour d'un écran sans le reconstruire : compare le DOM affiché au DOM voulu et ne touche que les différences.
// Un nœud inchangé reste le même nœud : il garde son focus, sa sélection, son défilement, et rien ne clignote.
// Fonctions pures du DOM : transformer un texte en nœuds reste réservé à dom.js (patchHtml).
//
// Appariement des éléments d'un même parent :
//   - `data-key` (ou `id`) : retrouvé où qu'il soit — à poser sur les lignes d'une liste ;
//   - sinon dans l'ordre, entre éléments de même nature (balise, première classe, nom de champ, pièce concernée).
// `data-keep` : contenu tenu par la vue elle-même (messages, vidéo) — ni ses enfants ni son style ne sont touchés.

const keyOf = (el) => el.getAttribute('data-key') || el.id || '';

/**
 * Deux éléments de même nature : l'un peut devenir l'autre sans changer d'identité à l'écran. Un champ qui parle d'une autre
 * pièce (`data-ean`, `data-id`) est un autre champ : ce qu'on y tapait pour la première ne reste jamais affiché pour la suivante.
 */
const alike = (a, b) => a.nodeName === b.nodeName && a.classList[0] === b.classList[0]
  && a.getAttribute('name') === b.getAttribute('name') && a.getAttribute('type') === b.getAttribute('type')
  && (!/^(INPUT|SELECT|TEXTAREA)$/.test(a.nodeName) || (a.dataset.ean === b.dataset.ean && a.dataset.id === b.dataset.id));

/** Rend `from` identique à `to` (dont les nœuds nouveaux sont repris tels quels). */
export function morph(from, to) {
  const active = document.activeElement;
  const range = active && from.contains(active) ? selectionOf(active) : null;
  morphChildren(from, to);
  // Un élément déplacé perd le focus : il lui est rendu, curseur compris
  if (range && active !== document.activeElement && active.isConnected && from.contains(active)) {
    active.focus({ preventScroll: true });
    if (range.length) try { active.setSelectionRange(...range); } catch { /* champ sans sélection de texte */ }
  }
}
const selectionOf = (el) => { try { return el.selectionStart == null ? [] : [el.selectionStart, el.selectionEnd]; } catch { return []; } };

function morphNode(a, b) {
  const keep = a.hasAttribute('data-keep') && b.hasAttribute('data-keep');
  if (!keep && a.isEqualNode(b)) return;
  const user = a.nodeName === 'DETAILS' ? 'open' : null; // un volet reste comme la personne l'a laissé
  for (const { name, value } of b.attributes) if (name !== user && a.getAttribute(name) !== value) a.setAttribute(name, value);
  for (const { name } of [...a.attributes]) if (name !== user && !b.hasAttribute(name) && !(keep && name === 'style')) a.removeAttribute(name);
  if (!keep) morphChildren(a, b);
}

/** Associe chaque élément voulu à l'élément affiché qui le deviendra. @returns {Map<Element, Element>} voulu → affiché */
function pair(from, to) {
  const pairs = new Map();
  const keyed = new Map();
  const rest = [];
  for (const el of from.children) { const k = keyOf(el); if (!k) rest.push(el); else if (!keyed.has(k)) keyed.set(k, el); }
  const wanted = [...to.children];
  let i = 0;
  wanted.forEach((n, j) => {
    const k = keyOf(n);
    if (k) {
      const hit = keyed.get(k);
      if (hit && alike(hit, n)) { pairs.set(n, hit); keyed.delete(k); }
      return;
    }
    // Avance jusqu'au prochain élément de même nature, sans sauter un élément encore attendu plus loin
    for (let p = i; p < rest.length; p++) {
      if (alike(rest[p], n)) { pairs.set(n, rest[p]); i = p + 1; return; }
      if (wanted.some((later, l) => l > j && !keyOf(later) && alike(rest[p], later))) return;
    }
  });
  return pairs;
}

/** Retire un élément ; le champ actif qu'il contiendrait est d'abord quitté : son « change » part avant, pas pendant. */
function leave(el) {
  const active = document.activeElement;
  if (active && active !== document.body && el.contains(active)) active.blur();
  el.remove();
}

function morphChildren(from, to) {
  const pairs = pair(from, to);
  const kept = new Set(pairs.values());
  for (const el of [...from.children]) if (!kept.has(el)) leave(el);
  let cur = from.firstChild;
  const drop = () => { const dead = cur; cur = cur.nextSibling; dead.remove(); };
  for (let n = to.firstChild; n;) {
    const next = n.nextSibling;
    const hit = pairs.get(n);
    if (hit) {
      while (cur && cur !== hit && cur.nodeType !== 1) drop(); // un simple espace entre deux ne justifie pas un déplacement
      if (cur === hit) cur = cur.nextSibling; else from.insertBefore(hit, cur);
      morphNode(hit, n);
    } else if (n.nodeType !== 1 && cur?.nodeType === n.nodeType) {
      if (cur.nodeValue !== n.nodeValue) cur.nodeValue = n.nodeValue;
      cur = cur.nextSibling;
    } else from.insertBefore(n, cur);
    n = next;
  }
  while (cur) drop();
}

// Ce que le modèle donne à un champ (ses attributs), face à ce qu'il contient
const ticks = (f) => f.type === 'checkbox' || f.type === 'radio';
const firstChoice = (f) => Math.max(0, [...f.options].findIndex((o) => o.defaultSelected));
/** Champ dont le contenu n'est plus celui du modèle. */
export const isChanged = (f) => (f.nodeName === 'SELECT' ? f.selectedIndex !== firstChoice(f) : ticks(f) ? f.checked !== f.defaultChecked : f.type !== 'file' && f.value !== f.defaultValue);

/**
 * Champs : la valeur affichée redevient celle du modèle, sauf saisie en cours.
 * @param {(field: Element) => boolean} editing champ que la personne est en train de remplir
 */
export function syncFields(root, editing) {
  for (const f of root.querySelectorAll('input, select, textarea')) {
    if (editing(f) || !isChanged(f)) continue;
    if (f.nodeName === 'SELECT') f.selectedIndex = firstChoice(f);
    else if (ticks(f)) f.checked = f.defaultChecked;
    else f.value = f.defaultValue;
  }
}

// Mouvement au service de l'état : lignes qui changent de place (FLIP), chiffres à palettes, entrées et sorties.
// Uniquement `transform` et `opacity`, moins de 300 ms, interruptible, et rien si la personne a demandé moins
// d'animations (prefers-reduced-motion). Vocabulaire et durées : DESIGN.md.

const $$ = (sel, root) => [...root.querySelectorAll(sel)]; // (pas d'import de dom.js : il dépend des notifications, qui dépendent d'ici)
export const EASE = 'cubic-bezier(0.16, 1, 0.3, 1)';
const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: true };
export const still = () => reduced.matches;

/** Animation ponctuelle ; ne fait rien si le mouvement est réduit ou indisponible. */
export function animate(el, frames, { ms = 200, delay = 0, easing = EASE, fill = 'backwards', pseudo } = {}) {
  if (still() || !el?.animate) return null;
  return el.animate(frames, { duration: ms, delay, easing, fill, ...(pseudo && { pseudoElement: pseudo }) });
}

/** Chaque ligne d'une liste `data-flip` proche de l'écran : 40 au plus, le reste ne se voit pas. */
function visibleRows(list) {
  const rows = [];
  for (const row of list.children) {
    const { top, bottom, height } = row.getBoundingClientRect();
    if (bottom < 0 || !height) continue;
    if (top > innerHeight || rows.length === 40) break;
    rows.push([row, top]);
  }
  return rows;
}

/**
 * À appeler juste avant une mise à jour de `root` ; la fonction renvoyée, appelée juste après, joue ce qui a changé :
 *   - `data-flip` (liste) : les lignes déplacées glissent à leur nouvelle place, les nouvelles apparaissent, les
 *     retirées s'effacent ;
 *   - `data-flap` (nombre) : les chiffres qui changent basculent, comme sur un tableau de gare ;
 *   - contrôle segmenté : la plaque du choix actif glisse jusqu'au nouveau choix.
 */
export function watch(root) {
  if (still()) return () => {};
  const lists = $$('[data-flip]', root);
  if (root.matches('[data-flip]')) lists.push(root);
  const before = new Map(lists.map((list) => [list, visibleRows(list)]));
  const texts = $$('[data-flap]', root).map((el) => [el, el.textContent]);
  const segs = $$('.seg', root).map((seg) => { const on = pressedIn(seg); return [seg, on, on?.getBoundingClientRect()]; });
  return () => {
    for (const [seg, was, rect] of segs) {
      const on = seg.isConnected ? pressedIn(seg) : null;
      if (on && was && on !== was) slideFrom(on, rect, { pseudo: '::before' });
    }
    for (const [list, old] of before) if (list.isConnected) flip(list, new Map(old));
    for (const [el, was] of texts) if (el.isConnected && el.textContent !== was) flap(el, was);
  };
}

const pressedIn = (seg) => seg.querySelector('[aria-pressed="true"]');

function flip(list, old) {
  const now = visibleRows(list);
  const fresh = now.filter(([row]) => !old.has(row) && !row.dataset.ghost);
  for (const [row, top] of now) {
    const dy = old.has(row) ? old.get(row) - top : 0;
    if (Math.abs(dy) > 1) animate(row, [{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { ms: 240 });
  }
  if (fresh.length <= 8) for (const [row] of fresh) animate(row, [{ opacity: 0, transform: 'scale(0.98)' }, { opacity: 1, transform: 'none' }], { ms: 200 });
  const gone = [...old].filter(([row]) => !row.isConnected);
  if (gone.length <= 8) for (const [row, top] of gone) vanish(list, row, top);
}

/** Ligne retirée : son fantôme s'efface sur place (hors du flux, invisible aux lecteurs d'écran). */
function vanish(list, row, top) {
  row.dataset.ghost = '1';
  row.removeAttribute('id');
  row.removeAttribute('data-key');
  row.setAttribute('aria-hidden', 'true');
  row.inert = true;
  row.style.top = `${top - list.getBoundingClientRect().top}px`;
  list.append(row);
  const anim = animate(row, [{ opacity: 1 }, { opacity: 0, transform: 'translateX(-24px)' }], { ms: 160, fill: 'forwards' });
  if (!anim) { row.remove(); return; }
  anim.finished.finally(() => row.remove());
}

/** Retire les fantômes encore en scène (avant une nouvelle mise à jour). */
export const clearGhosts = (root) => { for (const g of $$('[data-ghost]', root)) g.remove(); };

/**
 * Tableau à palettes : chaque caractère changé bascule de l'ancien au nouveau, de droite à gauche.
 * Le texte de l'élément est exact dès la première image (lecteurs d'écran, copie) : l'ancien caractère n'est porté
 * que par un attribut, affiché en CSS (voir .flap dans css/components.css).
 */
export function flap(el, was) {
  const text = el.textContent;
  if (still() || !text || text.length > 12) return;
  const old = String(was).padStart(text.length, ' ').slice(-text.length);
  const cells = [...text].map((ch, i) => {
    if (ch === old[i]) return ch;
    const cell = document.createElement('span');
    cell.className = 'flap';
    cell.dataset.was = old[i].trim() || '\u00a0';
    cell.style.setProperty('--d', `${(text.length - 1 - i) * 40}ms`);
    const leaf = document.createElement('span');
    leaf.textContent = ch;
    cell.append(leaf);
    return cell;
  });
  el.replaceChildren(...cells);
  setTimeout(() => { if (el.querySelector('.flap') && el.textContent === text) el.textContent = text; }, 320 + text.length * 40);
}

// ── D'un écran à l'autre ──

/** Connexion réussie : les portes s'ouvrent sur l'atelier, déjà utilisable derrière elles. @returns {Promise<void>} ouvertes */
export async function openDoors() {
  if (still()) return;
  const doors = document.createElement('div');
  doors.className = 'doors';
  doors.setAttribute('aria-hidden', 'true');
  const leaves = [-1, 1].map((side) => { const leaf = document.createElement('span'); doors.append(leaf); return [leaf, side]; });
  document.body.append(doors);
  const runs = leaves.map(([leaf, side]) => animate(leaf, [{ transform: 'none' }, { transform: `translateX(${side * 101}%)` }], { ms: 420, easing: 'cubic-bezier(0.7, 0, 0.2, 1)', fill: 'both' }));
  await Promise.allSettled(runs.map((r) => r?.finished));
  doors.remove();
}

const PLATE = '.page-head, .hero__plaque';

/**
 * La plaque touchée devient l'en-tête de l'écran suivant, et y retourne avec « Retour » : on voit d'où l'on vient.
 * À appeler avant de remplacer l'écran ; la fonction renvoyée, appelée après, lance le trajet et dit s'il a lieu.
 * @param {Element} root @param {Element|null} origin lien touché @param {{back:boolean, hash:string}} opt écran quitté
 */
export function leaving(root, origin, { back, hash }) {
  if (still()) return () => false;
  const plate = back ? root.querySelector(PLATE) : origin?.closest('.tile');
  const from = plate?.getBoundingClientRect();
  if (!from?.width || from.bottom < 0) return () => false;
  return (now) => {
    const target = back ? [...now.querySelectorAll('.tile')].find((t) => t.getAttribute('href') === hash) : now.querySelector(PLATE);
    return Boolean(target) && fly(from, target);
  };
}

/** Aplat d'émail qui voyage d'un rectangle à un élément, puis s'efface dessus. */
function fly(from, target) {
  const to = target.getBoundingClientRect();
  if (!to.width || to.bottom < 0 || to.top > innerHeight) return false;
  const el = document.createElement('div');
  el.className = 'flight';
  el.setAttribute('aria-hidden', 'true');
  el.style.backgroundColor = getComputedStyle(target).backgroundColor;
  const clip = (r) => `inset(${r.top}px ${document.documentElement.clientWidth - r.right}px ${innerHeight - r.bottom}px ${r.left}px round 16px)`;
  document.body.append(el);
  const anim = animate(el, [
    { clipPath: clip(from), opacity: 1 }, { clipPath: clip(to), opacity: 1, offset: 0.7 }, { clipPath: clip(to), opacity: 0 },
  ], { ms: 300 });
  if (!anim) { el.remove(); return false; }
  anim.finished.catch(() => {}).finally(() => el.remove());
  return true;
}

/**
 * Repère actif d'une barre (onglet, segment, station du rail) : il glisse depuis l'ancien élément.
 * @param {Element} el élément désormais actif @param {DOMRect} was rectangle de l'ancien
 * @param {{pseudo?:string, scale?:boolean, down?:boolean}} opt `down` : barre verticale
 */
export function slideFrom(el, was, { pseudo, scale = true, down = false } = {}) {
  if (still() || !el.animate) return;
  const r = el.getBoundingClientRect();
  if (!r.width || !was.width || (!down && Math.abs(r.top - was.top) > 4)) return;
  const by = down ? was.top - r.top : scale ? was.left - r.left : was.left + was.width / 2 - r.left - r.width / 2;
  if (Math.abs(by) < 1) return;
  try {
    el.animate([{ transform: `translate${down ? 'Y' : 'X'}(${by}px)${scale ? ` scaleX(${was.width / r.width})` : ''}` }, { transform: 'none' }],
      { duration: 220, easing: EASE, pseudoElement: pseudo });
  } catch { /* pseudo-élément non animable : le repère change de place sans glisser */ }
}

/**
 * Image d'une fenêtre qu'on vient de fermer : elle finit son geste pendant que l'application est déjà passée à la suite.
 * `veil` : le fond assombri s'éclaircit en même temps (fenêtre qui recouvrait l'écran).
 */
export function ghostOut(dlg, to, { ms = 200, veil = true } = {}) {
  if (still() || !dlg.open || !dlg.animate) return;
  const r = dlg.getBoundingClientRect();
  if (!r.width) return;
  const layer = document.createElement('div');
  layer.className = 'ghost-layer';
  layer.setAttribute('aria-hidden', 'true');
  layer.inert = true;
  const el = document.createElement('div');
  el.className = `${dlg.className} is-ghost`;
  for (const [k, v] of Object.entries({ left: r.left, top: r.top, width: r.width, height: r.height })) el.style[k] = `${v}px`;
  el.append(...[...dlg.childNodes].map((n) => n.cloneNode(true)));
  layer.append(el);
  document.body.append(layer);
  const scroller = dlg.querySelector('.sheet__body, .drawer__body');
  if (scroller) el.querySelector('.sheet__body, .drawer__body').scrollTop = scroller.scrollTop;
  if (veil) animate(layer, [{ backgroundColor: getComputedStyle(document.documentElement).getPropertyValue('--overlay').trim() || 'rgba(0,0,0,.5)' }, { backgroundColor: 'transparent' }], { ms, fill: 'both' });
  animate(el, [{ transform: 'none', opacity: 1 }, to], { ms, fill: 'both' })?.finished.catch(() => {}).finally(() => layer.remove());
}

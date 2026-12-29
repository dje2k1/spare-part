// Recherche universelle : une pièce, un emplacement, une réparation, une commande, un écran — ou un geste écrit
// (« sortir 5 zip noir »), validé d'un appui. Les mots peuvent être incomplets, dans le désordre ou mal tapés.
// Une fiche s'ouvre par-dessus les résultats ; « Retour » depuis un autre écran les ramène tels quels.
import { html, fmtInt, plural } from '../../lib/text.js';
import { icon, actions, $, $$, val } from '../dom.js';
import { patchHtml } from '../patch.js';
import { PAGE, moreButton } from '../more.js';
import { db, depot, can, cached, screenState } from '../state.js';
import { searchIndex, parseCommand, asCode } from '../../core/search.js';
import { searchArticles, restIndex, pieceRow } from '../../core/find.js';
import { resolveEan, articlesAt, articleLocations, locCode } from '../../core/queries.js';
import { openJobs, kitState } from '../../core/work.js';
import { articleRow, thumb, locBadge, hit, emptyState } from '../components.js';
import { screenIndex } from '../nav.js';
import { familyOf } from '../look.js';
import { recents, favorites } from '../habits.js';
import { quickMove, askCount } from '../quick.js';
import { addToCart, inCart, canOrder, cartName } from '../buying.js';
import { navigate, back, route } from '../router.js';
import { closeSheet } from '../dialogs.js';
import { listenWedge, openCamera } from '../codebar.js';
import { printLabels } from '../print.js';
import { feedback } from '../feedback.js';
import { toast } from '../toast.js';
import { openArticle } from './article-sheet.js';
import { openPlace } from './plan.js';
import { statusPill as orderPill } from './orders.js';
import { jobPill } from './jobs.js';
import { aiReady, photoRow } from '../ai.js';

const F = screenState(() => ({ q: '', scope: 'all', limit: PAGE, done: new Set() }));
let timer = null;
let stopWedge = null;

const KINDS = { piece: 'Pièces', lieu: 'Emplacements', job: 'Réparations', kit: 'Fiches de montage', order: 'Commandes', supplier: 'Fournisseurs', screen: 'Aller à' };

// ── Réponses ──
/** Un geste écrit : permis à cette personne, et dont la pièce est trouvée. */
const VERBS = {
  out: { ok: () => can('move'), label: (n) => (n ? `Sortir ${fmtInt(n)}` : 'Sortir…'), tone: 'red' },
  in: { ok: () => can('move'), label: (n) => (n ? `Entrer ${fmtInt(n)}` : 'Entrer…'), tone: 'green' },
  order: { ok: () => canOrder(), label: (n) => `Commander ${fmtInt(n)}`, tone: 'amber' },
  count: { ok: () => can('count'), label: () => 'Compter', tone: 'amber' },
  label: { ok: () => can('labels'), label: (n) => (n > 1 ? `Imprimer ${fmtInt(n)}` : 'Imprimer'), tone: 'teal' },
};

function answers(q) {
  const cmd = parseCommand(q);
  if (cmd?.rest && VERBS[cmd.verb].ok()) {
    const rows = searchArticles(db(), depot().id, { q: cmd.rest, limit: 8 });
    if (rows.length && !rows[0].partial) return { cmd, rows };
  }
  const rest = [...searchIndex(cached('find-rest', () => restIndex(db(), depot().id, { purchases: can('purchase.manage') })), q), ...searchIndex(screenIndex(), q)].filter((r) => !r.partial);
  let pieces = searchArticles(db(), depot().id, { q });
  const near = Boolean(pieces[0]?.partial);
  if (near) pieces = rest.length ? [] : pieces.slice(0, 5); // aucune pièce ne contient tous les mots : les plus proches, faute de mieux
  const groups = Object.keys(KINDS).map((kind) => {
    const rows = kind === 'piece' ? pieces : rest.filter((r) => r.doc.kind === kind);
    return { kind, rows, top: rows[0]?.score ?? 0 };
  }).filter((g) => g.rows.length).sort((a, b) => b.top - a.top);
  return { groups, near };
}

// ── Lignes ──
const disc = (ic, fam) => html`<span class="row__lead disc fam-${fam}">${icon(ic)}</span>`;
const go = () => icon('chevron', 'i--sm');

const ROWS = {
  piece: (r) => articleRow(r, { q: F.q }),
  lieu({ doc }) {
    const here = articlesAt(db(), depot().id, doc.id);
    return html`<button type="button" class="row row--compact" data-key="${doc.id}" data-action="find.place" data-id="${doc.id}">${disc('pin', 'brand')}
      <span class="row__body"><span class="row__title">${locBadge(doc.title)}</span><span class="row__meta">${here.length ? `${plural(here.length, 'référence')} · ${plural(here.reduce((n, x) => n + x.qty, 0), 'unité')}` : 'Case vide'}${doc.item.desc ? ` · ${doc.item.desc}` : ''}</span></span>${go()}</button>`;
  },
  job({ doc }) {
    const view = cached('open-jobs', () => openJobs(db(), depot().id)).find((v) => v.job.id === doc.id) ?? { job: doc.item, state: doc.item.status };
    return html`<a class="row row--compact" data-key="${doc.id}" href="#/job/${doc.id}">${disc('wrench', 'rose')}
      <span class="row__body"><span class="row__title">${hit(doc.title, F.q)} ${jobPill(view)}</span><span class="row__meta">${doc.item.title ? html`<span>${hit(doc.item.title, F.q)}</span>` : plural(doc.item.lines.length, 'pièce prévue', 'pièces prévues')}</span></span>${go()}</a>`;
  },
  kit({ doc }) {
    const s = kitState(db(), depot().id, doc.item);
    return html`<a class="row row--compact" data-key="${doc.id}" href="#/kit/${doc.id}">${disc('layers', 'violet')}
      <span class="row__body"><span class="row__title">${hit(doc.title, F.q)}</span><span class="row__meta">${s.builds ? `${plural(s.builds, 'montage possible', 'montages possibles')}` : `Bloquée par ${s.limiting[0]?.name ?? '—'}`}</span></span>${go()}</a>`;
  },
  order({ doc }) {
    const o = doc.item, supplier = o.kind === 'supplier';
    const other = supplier ? db().suppliers[o.supplierId]?.name : db().depots[o.depotId === depot().id ? o.sourceId : o.depotId]?.name;
    const inner = html`${disc(supplier ? 'cart' : 'truck', supplier ? 'amber' : 'blue')}<span class="row__body"><span class="row__title">${hit(doc.title, F.q)} ${orderPill(o)}</span><span class="row__meta">${other ?? '—'} · ${plural(o.lines.length, 'ligne')}</span></span>${go()}`;
    return supplier ? html`<a class="row row--compact" data-key="${o.id}" href="#/purchase/${o.id}">${inner}</a>` : html`<button type="button" class="row row--compact" data-key="${o.id}" data-action="orders.open" data-id="${o.id}">${inner}</button>`;
  },
  supplier: ({ doc }) => html`<button type="button" class="row row--compact" data-key="${doc.id}" data-action="pu.supplier" data-id="${doc.id}">${disc('store', 'amber')}
    <span class="row__body"><span class="row__title">${hit(doc.title, F.q)}</span><span class="row__meta">${[doc.item.phone, doc.item.email].filter(Boolean).join(' · ') || 'Aucun contact'}</span></span>${go()}</button>`,
  screen: ({ doc }) => html`<a class="row row--compact" data-key="${doc.id}" href="#/${doc.id}">${disc(doc.item.icon, familyOf(doc.id))}
    <span class="row__body"><span class="row__title">${hit(doc.title, F.q)}</span></span>${go()}</a>`,
};

/** Un geste écrit, prêt à valider : ce que devient le stock est affiché avant l'appui. */
function commandRow({ article: a, qty, status, locs }, cmd) {
  const n = cmd.qty ?? (cmd.verb === 'order' ? a.pack || 1 : cmd.verb === 'label' ? 1 : null);
  const key = `${cmd.verb}:${a.ean}:${n}`;
  const done = F.done.has(key);
  const short = cmd.verb === 'out' && n > qty && !done;
  const effect = done ? `Fait · stock ${fmtInt(qty)}` : short ? `${plural(qty, 'disponible')} seulement`
    : n && (cmd.verb === 'out' || cmd.verb === 'in') ? `Stock ${fmtInt(qty)} → ${fmtInt(cmd.verb === 'in' ? qty + n : qty - n)}`
      : cmd.verb === 'order' && inCart(a.ean) ? `Stock ${fmtInt(qty)} · ${fmtInt(inCart(a.ean))} ${cartName()}` : `Stock ${fmtInt(qty)}`;
  return html`<button type="button" class="row ask ${done ? 'is-done' : ''}" data-key="${a.ean}" data-action="find.run" data-ean="${a.ean}" data-verb="${cmd.verb}" data-qty="${n ?? ''}" data-id="${key}" ${done || short ? 'disabled' : ''}>
    <span class="row__lead">${thumb(a)}</span>
    <span class="row__body"><span class="row__title">${hit(a.name, cmd.rest)}</span><span class="row__meta">${locs[0] ? locBadge(locCode(locs[0])) : ''}<span class="${short || status === 'zero' ? 'text-red' : ''}">${effect}</span></span></span>
    <span class="ask__go fam-${VERBS[cmd.verb].tone}">${done ? icon('check', 'i--sm') : VERBS[cmd.verb].label(n)}</span></button>`;
}

const heading = (title, extra = '') => html`<header class="find__head"><h3>${title}</h3>${extra}</header>`;

function results() {
  const q = F.q.trim();
  if (!q) return idle();
  const { cmd, rows, groups, near } = answers(q);
  if (cmd) return html`${heading({ out: 'Sortir du stock', in: 'Entrer en stock', order: 'Commander à l\'entrepôt', count: 'Compter', label: 'Imprimer l\'étiquette' }[cmd.verb])}<div class="list">${rows.map((r) => commandRow(r, cmd))}</div>`;
  if (!groups.length) return nothing(q);
  const scope = groups.some((g) => g.kind === F.scope) ? F.scope : 'all';
  const shown = scope === 'all' ? groups : groups.filter((g) => g.kind === scope);
  const cap = (g) => (scope !== 'all' ? F.limit : groups.length === 1 ? F.limit : g.kind === 'piece' ? 6 : 3);
  return html`
    ${groups.length > 1 ? html`<div class="chips" role="group" aria-label="Type de résultat">${[['all', 'Tout', 0], ...groups.map((g) => [g.kind, KINDS[g.kind], g.rows.length])].map(([v, label, n]) => html`<button type="button" class="chip" data-key="${v}" data-action="find.scope" data-value="${v}" aria-pressed="${String(v === scope)}">${label}${n ? html`<span class="chip__count">${fmtInt(n)}</span>` : ''}</button>`)}</div>` : ''}
    ${near ? html`<p class="find__note">Aucune pièce ne contient tous ces mots. Les plus proches :</p>` : ''}
    ${shown.map((g) => html`<section class="find__group" data-key="${g.kind}">
      ${heading(KINDS[g.kind], g.rows.length > cap(g) && scope === 'all' && groups.length > 1 ? html`<button type="button" class="btn btn--text" data-action="find.scope" data-value="${g.kind}">Tout voir (${fmtInt(g.rows.length)})</button>` : '')}
      <div class="list ${g.kind === 'piece' ? 'list--long' : ''}">${g.rows.slice(0, cap(g)).map(ROWS[g.kind])}</div>
      ${scope !== 'all' || groups.length === 1 ? moreButton('find.more', Math.min(g.rows.length, F.limit), g.rows.length) : ''}</section>`)}`;
}

function nothing(q) {
  const code = asCode(q);
  const create = can('article.create');
  return emptyState({
    icon: code ? 'barcode' : 'search', title: code ? 'Code inconnu du catalogue' : 'Aucun résultat',
    text: code ? `Le code ${code} n'est rattaché à aucune pièce.` : 'Essayez un autre mot, une référence, un emplacement ou les derniers chiffres du code-barres.',
    action: html`<div class="flex flex--wrap find__next">${aiReady() ? html`<a class="btn btn--secondary btn--sm" href="#/photo">${icon('camera', 'i--sm')}Chercher par photo</a>` : ''}
      ${create ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="find.create">${icon('plus', 'i--sm')}Créer cette pièce</button>` : ''}</div>`,
  });
}

/** Rien de tapé : ce que la personne ouvre souvent, et ce que la recherche sait faire. */
function idle() {
  const rowsOf = (list) => list.map((ean) => db().articles[ean]).filter(Boolean).map((a) => pieceRow(db(), depot().id, a));
  const favs = rowsOf(favorites()), last = rowsOf(recents().filter((x) => !favorites().includes(x))).slice(0, 5);
  const sample = (last[0] ?? favs[0])?.article ?? Object.values(db().articles)[0];
  const place = sample ? articleLocations(db(), sample.ean, depot().id)[0] : null;
  const short = sample?.name.split(/\s+/).slice(0, 2).join(' ').toLowerCase();
  const tries = sample ? [
    can('move') && [`sortir 2 ${short}`, 'sort deux pièces du stock'],
    canOrder() && [`commander 10 ${short}`, cartName() === 'au panier' ? 'les ajoute au panier' : 'les met en commande'],
    can('count') && [`compter ${short}`, 'vérifie la quantité réelle'],
    place && [locCode(place).toLowerCase(), 'montre ce qui est rangé là'],
  ].filter(Boolean) : [];
  return html`
    ${aiReady() ? html`<div class="list find__group" data-key="photo">${photoRow('Reconnaître une pièce par photo', 'Sans étiquette ni code')}</div>` : ''}
    ${favs.length ? html`<section class="find__group" data-key="favs">${heading('Favoris')}<div class="list">${favs.map((r) => articleRow(r))}</div></section>` : ''}
    ${last.length ? html`<section class="find__group" data-key="recents">${heading('Ouvertes récemment')}<div class="list">${last.map((r) => articleRow(r))}</div></section>` : ''}
    ${tries.length ? html`<section class="find__group" data-key="tries">${heading('Écrivez ce que vous voulez faire')}<ul class="tries">${tries.map(([text, what]) => html`<li data-key="${text}"><button type="button" class="try" data-action="find.try" data-value="${text}"><strong>${text}</strong><span>${what}</span></button></li>`)}</ul></section>` : ''}`;
}

// ── Écran ──
function render(r) {
  if (r.via === 'new') { F.q = r.params.get('q') ?? ''; F.scope = 'all'; F.limit = PAGE; F.done.clear(); }
  return html`<section class="find">
    <form class="finder" data-submit="find.submit" role="search">
      <div class="finder__bar">${icon('search')}
        <input class="finder__input" id="find-q" name="q" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="120" placeholder="Pièce, emplacement, réparation…" aria-label="Rechercher" value="${F.q}" data-input="find.search" data-scan-target data-autofocus>
        <button type="button" class="finder__btn" data-action="find.clear" aria-label="Effacer" ${F.q ? '' : 'hidden'}>${icon('x')}</button>
        <button type="button" class="finder__btn finder__btn--scan" data-action="find.camera" aria-label="Scanner avec la caméra">${icon('scan')}</button></div>
    </form>
    <div id="find-results" data-keep aria-live="polite">${results()}</div></section>`;
}

function paint() {
  const host = $('#find-results');
  if (!host) return;
  const clear = $('.finder__btn[data-action="find.clear"]');
  if (clear) clear.hidden = !F.q;
  patchHtml(host, results());
}

function search(q) {
  clearTimeout(timer);
  F.q = q; F.scope = 'all'; F.limit = PAGE; F.done.clear();
  paint();
}
function fill(q) {
  const input = $('#find-q');
  if (input) { input.value = q; input.focus({ preventScroll: true }); }
  search(q);
}

/** Code lu ou saisi en entier : la fiche s'ouvre ; inconnu, la recherche le dit et propose de le créer. */
function openCode(code) {
  const ean = resolveEan(db(), code);
  if (ean) { feedback('scan'); openArticle(ean); } else { feedback('error'); fill(code); }
  return Boolean(ean);
}

/** Flèches : d'un résultat à l'autre ; Échap : efface, puis quitte. */
function onKey(e) {
  if (e.isComposing || e.defaultPrevented || document.querySelector('dialog:modal')) return;
  if (e.key === 'Escape') { e.preventDefault(); if (F.q) fill(''); else back(); return; }
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  const stops = [$('#find-q'), ...$$('#find-results .row:not([disabled]), #find-results .try')].filter(Boolean);
  const next = stops[stops.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
  if (!next) return;
  e.preventDefault();
  next.focus();
}

export const searchRoute = {
  title: 'Rechercher', back: true, nav: 'search', render,
  mount() {
    paint();
    stopWedge?.();
    stopWedge = listenWedge(openCode);
    document.removeEventListener('keydown', onKey);
    document.addEventListener('keydown', onKey);
  },
  unmount() { stopWedge?.(); stopWedge = null; clearTimeout(timer); document.removeEventListener('keydown', onKey); },
};

export function initFind() {
  actions({
    'find.search': (el) => { clearTimeout(timer); timer = setTimeout(() => search(el.value), 60); },
    'find.submit'(form) {
      const q = val(form, 'q');
      if (q !== F.q.trim()) search(q);
      if (!q) return;
      if (asCode(q)) { openCode(asCode(q)); return; }
      // Un geste n'est jamais lancé par « Entrée » : la première réponse est désignée, l'appui suivant la valide
      const hits = $$('#find-results .row:not([disabled])');
      if (hits.length === 1 && !hits[0].dataset.verb) hits[0].click(); else (hits[0] ?? $('#find-q'))?.focus();
    },
    'find.clear': () => fill(''),
    'find.try': (el) => fill(el.dataset.value),
    'find.scope': (el) => { F.scope = el.dataset.value; F.limit = PAGE; paint(); window.scrollTo(0, 0); },
    'find.more': () => { F.limit += PAGE; paint(); },
    'find.place': (el) => openPlace(el.dataset.id),
    'find.create': () => { const code = asCode(F.q); openArticle(null, 'stock', code ? { ean: code } : { name: F.q.trim() }); },
    'find.camera': () => openCamera({ title: 'Scanner une pièce', more: photoRow('Pas de code sur la pièce ?', 'La reconnaître par photo'), async onCode(code) {
      const ean = resolveEan(db(), code);
      if (!ean) { feedback('error'); toast(`Code ${code} inconnu du catalogue.`, { tone: 'error' }); return true; }
      feedback('scan');
      await closeSheet();
      openArticle(ean);
      return false;
    } }),
    async 'find.run'(el) {
      const { verb, ean, id } = el.dataset;
      const qty = Number(el.dataset.qty) || null;
      if ((verb === 'out' || verb === 'in') && !qty) { navigate(`scan/${verb}`, { params: { ean } }); return; }
      F.done.add(id); // même geste, deux appuis : un seul mouvement
      try {
        if (verb === 'out' || verb === 'in') quickMove({ type: verb, ean, qty });
        else if (verb === 'order') { if (!(await addToCart([{ ean, qty }]))) F.done.delete(id); }
        else if (verb === 'count') { if (!(await askCount(ean))) F.done.delete(id); } else {
          const loc = articleLocations(db(), ean, depot().id)[0];
          printLabels([{ kind: 'article', article: db().articles[ean], loc: loc ? locCode(loc) : '' }], { copies: qty ?? 1 });
          F.done.delete(id);
        }
      } catch (e) { F.done.delete(id); throw e; } finally { if (route().name === 'search') paint(); }
    },
  });
}

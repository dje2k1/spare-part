// Articles : une seule liste (catalogue + stock) → une seule fiche. Réassort : pièces sous leur seuil.
import { html, fmtInt, fmtEur, plural, localDay } from '../../lib/text.js';
import { stringify } from '../../lib/csv.js';
import { icon, actions, $, download } from '../dom.js';
import { patchHtml } from '../patch.js';
import { PAGE, moreButton } from '../more.js';
import { db, depot, can, cached } from '../state.js';
import { families, reorderList, locCode, isLow } from '../../core/queries.js';
import { searchArticles } from '../../core/find.js';
import { pageHead, articleRow, chips, emptyState, thumb, locBadge } from '../components.js';
import { openArticle } from './article-sheet.js';

const A = { q: '', filter: 'all', family: '', sort: 'loc', qsort: '', limit: PAGE }; // `qsort` : tri pendant une recherche (vide : pertinence)
const SORTS = [['loc', 'Par emplacement'], ['name', 'Par nom'], ['qty-asc', 'Stock croissant'], ['qty-desc', 'Stock décroissant']];
const sorts = () => (A.q.trim() ? [['', 'Pertinence'], ...SORTS] : SORTS);
const sort = () => (A.q.trim() ? A.qsort : A.sort);
let timer = null;

/** Toutes les pièces du dépôt avec stock, statut et emplacements (une seule lecture par état de la base). */
const allRows = () => cached('articles', () => searchArticles(db(), depot().id, {}));

function counts() {
  const rows = allRows();
  // Mêmes définitions que les filtres (et que l'accueil) : alerte = sous un seuil suivi ; épuisé = stock nul
  return { all: rows.length, alert: rows.filter((r) => isLow(r.min, r.qty)).length, zero: rows.filter((r) => r.qty === 0).length };
}

function render(r) {
  const f = r.params.get('f');
  if (['all', 'alert', 'zero'].includes(f)) { A.filter = f; A.limit = PAGE; }
  const c = counts();
  const fams = families(db());
  return html`
    <section>
      ${pageHead({ eyebrow: 'Catalogue & stock', title: 'Articles', sub: `${plural(c.all, 'référence')} · ${depot().name}`,
        actions: can('article.create') ? html`<button type="button" class="btn btn--primary btn--sm" data-action="articles.new">${icon('plus', 'i--sm')}Pièce</button>` : '' })}
      <div class="sticky-tools">
        <div class="searchbar">${icon('search')}<input class="input" type="search" id="articles-q" placeholder="Nom, code, famille, emplacement…" value="${A.q}" autocomplete="off" aria-label="Rechercher une pièce" data-input="articles.search"></div>
        ${chips({ action: 'articles.filter', value: A.filter, label: 'Filtrer', items: [{ value: 'all', label: 'Tous', count: c.all }, { value: 'alert', label: 'Alertes', count: c.alert }, { value: 'zero', label: 'Épuisés', count: c.zero }] })}
        <div class="toolbar">
          <select class="select select--plain" data-change="articles.family" aria-label="Famille"><option value="">Toutes les familles</option>${fams.map((x) => html`<option ${x === A.family ? 'selected' : ''}>${x}</option>`)}</select>
          <select class="select select--plain" id="articles-sort" data-change="articles.sort" aria-label="Tri">${sortOptions()}</select>
        </div>
      </div>
      <div id="articles-list" data-keep></div>
    </section>`;
}

const sortOptions = () => html`${sorts().map(([v, l]) => html`<option value="${v}" ${v === sort() ? 'selected' : ''}>${l}</option>`)}`;

function paintList() {
  const host = $('#articles-list');
  if (!host) return;
  const rows = searchArticles(db(), depot().id, { q: A.q, filter: A.filter, family: A.family, sort: sort() });
  if (!rows.length) {
    patchHtml(host, emptyState({ icon: 'search', title: A.q || A.family || A.filter !== 'all' ? 'Aucune pièce trouvée' : 'Catalogue vide',
      text: A.q || A.filter !== 'all' ? 'Modifiez la recherche ou les filtres.' : 'Ajoutez votre première pièce ou importez un fichier CSV (Administration).' }));
    return;
  }
  const shown = rows.slice(0, A.limit);
  patchHtml(host, html`${rows[0].partial ? html`<p class="find__note" data-key="note">Aucune pièce ne contient tous ces mots. Les plus proches :</p>` : ''}
    <div class="list list--long" data-flip data-key="rows">${shown.map((r) => articleRow(r, { q: A.q }))}</div>${moreButton('articles.more', shown.length, rows.length)}`);
}

export const articlesRoute = { title: 'Articles', nav: 'articles', render, mount: paintList };

// ── Réassort ──
function renderReorder() {
  const rows = cached('reorder', () => reorderList(db(), depot().id));
  const total = rows.reduce((s, r) => s + r.cost, 0);
  return html`
    <section>
      ${pageHead({ eyebrow: 'Réassort', title: 'À réapprovisionner', sub: rows.length ? `${plural(rows.length, 'référence')} sous le seuil · coût estimé ${fmtEur(total)}` : 'Tout est au-dessus des seuils.',
        actions: rows.length ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="reorder.csv">${icon('download', 'i--sm')}CSV</button>` : '' })}
      ${rows.length ? html`<p class="pad muted">Quantité suggérée : jusqu'au stock maximum du dépôt (seuils du dépôt, sinon 2 × le seuil de la fiche), déduction faite de ce qui est déjà en route. Touchez une ligne pour ouvrir la fiche.</p><div class="list">${rows.map((r) => html`
        <button type="button" class="row" data-key="${r.article.ean}" data-action="article.open" data-ean="${r.article.ean}">
          <span class="row__lead">${thumb(r.article)}</span>
          <span class="row__body"><span class="row__title">${r.article.name}</span>
            <span class="row__meta">${r.locs[0] ? locBadge(locCode(r.locs[0])) : ''}<span>En stock ${fmtInt(r.qty)} / seuil ${fmtInt(r.threshold)}${r.incoming ? ` · ${fmtInt(r.incoming)} en route` : ''}${r.article.family ? ` · ${r.article.family}` : ''}</span></span></span>
          <span class="row__trail"><span class="row__qty">+${fmtInt(r.suggested)}</span><span class="row__sub">${r.cost ? fmtEur(r.cost) : 'à commander'}</span></span>
        </button>`)}</div>`
        : emptyState({ icon: 'check', title: 'Aucune alerte', text: 'Aucune pièce n\'est sous son seuil dans ce dépôt.' })}
    </section>`;
}

export const reorderRoute = { title: 'Réassort', back: true, perm: 'stock.adjust', render: renderReorder };

export function initArticles() {
  actions({
    'articles.new': () => openArticle(null),
    'articles.search': (el) => { clearTimeout(timer); timer = setTimeout(() => {
      if (Boolean(A.q.trim()) !== Boolean(el.value.trim())) A.qsort = '';
      A.q = el.value; A.limit = PAGE;
      patchHtml($('#articles-sort'), sortOptions());
      paintList();
    }, 80); },
    'articles.filter': (el) => {
      A.filter = el.dataset.value; A.limit = PAGE;
      el.parentElement.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c === el)));
      paintList();
    },
    'articles.family': (el) => { A.family = el.value; A.limit = PAGE; paintList(); },
    'articles.sort': (el) => { if (A.q.trim()) A.qsort = el.value; else A.sort = el.value; paintList(); },
    'articles.more': () => { A.limit += PAGE; paintList(); },
    'reorder.csv': () => {
      const rows = reorderList(db(), depot().id);
      download(`reassort-${depot().code || 'depot'}-${localDay()}.csv`, stringify(rows, [
        { label: 'EAN', get: (r) => r.article.ean }, { label: 'Désignation', get: (r) => r.article.name }, { label: 'Famille', get: (r) => r.article.family },
        { label: 'Référence', get: (r) => r.article.ref }, { label: 'Stock', get: (r) => r.qty }, { label: 'Seuil', get: (r) => r.threshold },
        { label: 'Objectif', get: (r) => r.target }, { label: 'À commander', get: (r) => r.suggested }, { label: 'Prix unitaire', get: (r) => String(r.article.price).replace('.', ',') },
        { label: 'Coût estimé', get: (r) => String(Math.round(r.cost * 100) / 100).replace('.', ',') },
      ]), 'text/csv');
    },
  });
}

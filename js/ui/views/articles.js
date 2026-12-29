// Articles : une seule liste (catalogue + stock) → une seule fiche.
import { html, plural } from '../../lib/text.js';
import { icon, actions, $ } from '../dom.js';
import { patchHtml } from '../patch.js';
import { PAGE, moreButton } from '../more.js';
import { db, depot, can, cached, screenState } from '../state.js';
import { families, isLow } from '../../core/queries.js';
import { searchArticles } from '../../core/find.js';
import { pageHead, articleRow, chips, emptyState } from '../components.js';
import { openArticle } from './article-sheet.js';

const A = screenState(() => ({ q: '', filter: 'all', family: '', sort: 'loc', qsort: '', limit: PAGE })); // `qsort` : tri pendant une recherche (vide : pertinence)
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
      ${pageHead({ title: 'Articles', sub: `${plural(c.all, 'référence')} · ${depot().name}`,
        actions: can('article.create') ? html`<button type="button" class="btn btn--primary btn--sm" data-action="articles.new">${icon('plus', 'i--sm')}Pièce</button>` : '' })}
      <div class="sticky-tools">
        <div class="searchbar">${icon('search')}<input class="input" type="search" id="articles-q" placeholder="Nom, code, emplacement…" value="${A.q}" autocomplete="off" aria-label="Rechercher une pièce" data-input="articles.search"></div>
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
  const plain = !A.q.trim() && A.filter === 'all' && !A.family && sort() === 'loc';
  const rows = plain ? allRows() : searchArticles(db(), depot().id, { q: A.q, filter: A.filter, family: A.family, sort: sort() });
  if (!rows.length) {
    patchHtml(host, emptyState({ icon: 'search', title: A.q || A.family || A.filter !== 'all' ? 'Aucune pièce trouvée' : 'Catalogue vide',
      text: A.q || A.family || A.filter !== 'all' ? 'Modifiez la recherche ou les filtres.' : 'Ajoutez votre première pièce, ou importez votre catalogue depuis Excel.',
      action: A.q || A.family || A.filter !== 'all' || !can('import') ? '' : html`<a class="btn btn--primary btn--sm" href="#/admin?s=import">${icon('upload', 'i--sm')}Importer</a>` }));
    return;
  }
  const shown = rows.slice(0, A.limit);
  patchHtml(host, html`${rows[0].partial ? html`<p class="find__note" data-key="note">Aucune pièce ne contient tous ces mots. Les plus proches :</p>` : ''}
    <div class="list list--long" data-flip data-key="rows">${shown.map((r) => articleRow(r, { q: A.q }))}</div>${moreButton('articles.more', shown.length, rows.length)}`);
}

export const articlesRoute = { title: 'Articles', nav: 'articles', render, mount: paintList };

/** Ancienne adresse de la liste à réapprovisionner : elle se commande là où elle s'affiche. */
export const reorderRoute = { title: 'À commander', render: () => html``, redirect: () => 'order' };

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
  });
}

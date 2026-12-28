// Administration → Importer : un fichier Excel ou CSV, ou des cellules collées depuis un tableur. Les colonnes sont
// reconnues toutes seules et se corrigent d'un choix ; le résultat s'affiche avant toute écriture.
// Administration → Exporter : stock du dépôt, catalogue complet, état de stock à imprimer.
import { html, fmtInt, plural } from '../../lib/text.js';
import { readTable, parseTable } from '../../lib/tabular.js';
import { icon, actions, $, reportError } from '../dom.js';
import { db, depot, can, run, preview, prefs, store, state } from '../state.js';
import { importCatalogueOp } from '../../core/registry.js';
import { COLUMNS, guessColumns, rowsFor, catalogueColumns } from '../../core/ops-import.js';
import { locCode } from '../../core/queries.js';
import { searchArticles } from '../../core/find.js';
import { segmented, terminus } from '../components.js';
import { manySites, asksSite, siteSelect } from '../site.js';
import { exportTable, exportFormat, depotTag } from '../export.js';
import { printStockReport } from '../print.js';
import { presetLabels } from './labels.js';
import { route, refresh } from '../router.js';
import { feedback } from '../feedback.js';
import { toast } from '../toast.js';

const MAX_BYTES = 5 * 1024 * 1024;
const EMPTY = { name: '', file: null, table: null, roles: null, depotId: '', stock: true, places: true, codes: false, suppliers: true, pasting: false, done: null };
const I = { ...EMPTY };
const LABEL = Object.fromEntries(COLUMNS.map(([role, label]) => [role, label]));

// ── Importer ──
const options = () => ({ applyStock: I.stock && I.roles.stock >= 0, applyPlaces: I.places && I.roles.place >= 0, makeCodes: I.codes, makeSuppliers: I.suppliers && can('supplier.manage') });
/** Aperçu de l'import tel qu'il serait fait maintenant ; recalculé si les choix, le dépôt ou les données changent. */
let last = { key: '', table: null, report: null };
function report() {
  const key = [store.version, depot().id, I.stock, I.places, I.codes, I.suppliers, ...Object.values(I.roles)].join('|');
  if (last.key !== key || last.table !== I.table) last = { key, table: I.table, report: preview(importCatalogueOp, { rows: rowsFor(I.table, I.roles), dryRun: true, ...options() }) };
  return last.report;
}
const guess = () => guessColumns(I.table, { depot: depot(), depots: Object.values(db().depots) });
/** Le dépôt actif a changé : ses quantités et ses emplacements ont leurs propres colonnes (« Quantité DEP-02 »). */
function followDepot() {
  if (I.depotId === depot().id) return;
  I.depotId = depot().id;
  const { stock, place } = guess();
  const taken = Object.entries(I.roles).filter(([role]) => role !== 'stock' && role !== 'place').map(([, i]) => i);
  I.roles = { ...I.roles, stock: taken.includes(stock) ? -1 : stock, place: taken.includes(place) ? -1 : place };
}

/** Un tableau est lu : ses colonnes sont reconnues, l'écran passe à la vérification. */
function take(table, name, file = null) {
  if (!table.rows.length) { toast('Aucune ligne trouvée : la première ligne doit porter les titres des colonnes.', { tone: 'error' }); return; }
  Object.assign(I, EMPTY, { table, name, file, depotId: depot().id });
  I.roles = guess();
  const r = report();
  I.codes = r.codeless * 2 >= r.total; // presque aucun code-barres : ces pièces n'en ont pas ; quelques-uns manquants : à vérifier d'abord
  feedback('scan');
  refresh();
  window.scrollTo(0, 0);
}
async function openFile(file, sheet) {
  if (file.size > MAX_BYTES) { toast('Fichier trop volumineux (5 Mo maximum).', { tone: 'error' }); return; }
  take(await readTable(file, sheet), file.name, file);
}

function chooser() {
  return html`<div class="pad stack">
    <label class="photo-drop" for="imp-file">${icon('upload', 'i--xl')}<span class="photo-drop__title">Choisir un fichier</span><span>Excel (.xlsx) ou CSV</span></label>
    <input type="file" id="imp-file" class="sr-only" accept=".xlsx,.xlsm,.csv,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" data-change="adm.import.file">
    ${I.pasting ? html`<label class="field"><span class="field__label">Collez ici les cellules copiées dans votre tableur, titres compris</span><textarea class="textarea" id="imp-paste" rows="5" data-input="adm.import.paste" autocapitalize="off" spellcheck="false"></textarea></label>`
      : html`<button type="button" class="btn btn--secondary btn--block" data-action="adm.import.pasting">${icon('clipboard')}Coller depuis un tableur</button>`}
    <p class="muted">Les colonnes sont reconnues à leur titre, dans n'importe quel ordre : code-barres, désignation, référence, prix, seuil, quantité, emplacement… Rien n'est enregistré avant votre accord.</p>
    <button type="button" class="btn btn--text" data-action="adm.import.template">${icon('download', 'i--sm')}Télécharger un modèle à remplir</button></div>`;
}

const columnSelect = (role) => html`<select class="select" data-change="adm.import.role" data-id="${role}" aria-label="Colonne « ${LABEL[role]} »">
  <option value="-1">Aucune colonne</option>${I.table.columns.map((c, i) => html`<option value="${i}" ${I.roles[role] === i ? 'selected' : ''}>${c.label}</option>`)}</select>`;
const columnRow = (role) => html`<li class="column" data-key="${role}"><span class="column__what"><strong>${LABEL[role]}</strong>${I.roles[role] >= 0 ? html`<span class="muted column__sample">${I.table.columns[I.roles[role]].sample || 'vide'}</span>` : ''}</span>${columnSelect(role)}</li>`;

const option = (key, title, hint) => html`<label class="check check--long" data-key="opt-${key}"><input type="checkbox" data-change="adm.import.option" data-id="${key}" ${I[key] ? 'checked' : ''}><span><strong>${title}</strong><span class="muted block">${hint}</span></span></label>`;

function workbench() {
  followDepot();
  const r = report();
  const found = COLUMNS.map(([role]) => role).filter((role) => I.roles[role] >= 0), missing = COLUMNS.map(([role]) => role).filter((role) => I.roles[role] < 0);
  const extra = I.table.columns.filter((c, i) => !Object.values(I.roles).includes(i)).length;
  const ready = r.created + r.updated + r.stockSet + r.placed > 0;
  const inside = depot().name;
  return html`<div class="pad stack">
    <section class="card filecard"><span class="disc">${icon('file')}</span><span class="grow"><strong>${I.name}</strong><span class="muted block">${plural(I.table.rows.length, 'ligne')}</span></span>
      <button type="button" class="btn btn--secondary btn--sm" data-action="adm.import.reset">Changer</button>
      ${I.table.sheets?.length > 1 ? html`<label class="field filecard__sheet"><span class="field__label">Feuille du classeur</span><select class="select" data-change="adm.import.sheet">${I.table.sheets.map((s, i) => html`<option value="${i}" ${i === I.table.sheet ? 'selected' : ''}>${s}</option>`)}</select></label>` : ''}</section>
    ${manySites() && (I.roles.stock >= 0 || I.roles.place >= 0) ? html`<label class="field"><span class="field__label">Dépôt concerné par les quantités et les emplacements</span>${siteSelect()}</label>` : ''}
    <section class="card"><h3 class="card__title">${icon('check', 'i--sm')}Résultat</h3>
      <div class="kpis kpis--inline">
        <div class="kpi"><span class="kpi__value num kpi__value--${r.created ? 'green' : ''}" data-flap>${fmtInt(r.created)}</span><span class="kpi__label">À créer</span></div>
        <div class="kpi"><span class="kpi__value num" data-flap>${fmtInt(r.updated)}</span><span class="kpi__label">À modifier</span></div>
        <div class="kpi"><span class="kpi__value num kpi__value--${r.skipped.length ? 'red' : ''}" data-flap>${fmtInt(r.skipped.length)}</span><span class="kpi__label">Laissées de côté</span></div></div>
      <p class="muted import__also">${[r.unchanged && `${plural(r.unchanged, 'pièce')} déjà à jour`, r.stockSet && plural(r.stockSet, 'quantité'), r.placed && plural(r.placed, 'rangement'), r.newPlaces && plural(r.newPlaces, 'nouvel emplacement', 'nouveaux emplacements')].filter(Boolean).join(' · ')}</p>
      ${r.skipped.length ? html`<details class="explain"><summary>${icon('alert', 'i--sm')}Pourquoi ${r.skipped.length > 1 ? 'ces lignes sont laissées' : 'cette ligne est laissée'} de côté</summary>
        <ul class="plain-list plain-list--tight">${r.skipped.slice(0, 50).map((s) => html`<li data-key="${s.line}"><span class="num">Ligne ${s.line}</span><span class="muted">${s.reason}</span></li>`)}${r.skipped.length > 50 ? html`<li class="muted" data-key="more">… et ${fmtInt(r.skipped.length - 50)} autres</li>` : ''}</ul></details>` : ''}</section>
    ${I.roles.stock >= 0 || I.roles.place >= 0 || r.codeless || r.coded.length || r.newSuppliers.length ? html`<section class="card">
      ${I.roles.stock >= 0 ? option('stock', 'Reprendre les quantités', `${inside} ; chaque écart est tracé comme un inventaire.`) : ''}
      ${I.roles.place >= 0 ? option('places', 'Ranger les pièces', `${inside} ; un emplacement qui n'existe pas encore est créé.`) : ''}
      ${r.codeless || r.coded.length ? option('codes', 'Créer un code interne', `Pour ${plural(r.codeless || r.coded.length, 'nouvelle pièce', 'nouvelles pièces')} sans code-barres valide ; étiquettes à imprimer ensuite.`) : ''}
      ${r.newSuppliers.length && can('supplier.manage') ? option('suppliers', `Créer ${plural(r.newSuppliers.length, 'fournisseur')}`, `${r.newSuppliers.slice(0, 3).join(', ')}${r.newSuppliers.length > 3 ? '…' : ''} : ${r.newSuppliers.length > 1 ? 'cités par le fichier et encore inconnus' : 'cité par le fichier et encore inconnu'}.`) : ''}</section>` : ''}
    <section class="card"><h3 class="card__title">${icon('list', 'i--sm')}Colonnes reconnues</h3>
      <ul class="columns">${found.map(columnRow)}</ul>
      ${missing.length ? html`<details class="explain"><summary>${icon('plus', 'i--sm')}${plural(missing.length, 'information absente', 'informations absentes')} du fichier</summary><ul class="columns">${missing.map(columnRow)}</ul></details>` : ''}
      ${extra ? html`<p class="field__hint">${plural(extra, 'autre colonne n\'est', 'autres colonnes ne sont')} pas reprise${extra > 1 ? 's' : ''}.</p>` : ''}</section>
    </div>
    <div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="adm.import.apply" ${ready ? '' : 'disabled'}>${ready ? html`${icon('check')}Importer ${plural(r.created + r.updated + r.unchanged, 'pièce')}` : r.unchanged ? 'Tout est déjà à jour' : 'Rien à importer'}</button></div>`;
}

function finished() {
  const r = I.done;
  const fresh = r.coded.length;
  return terminus({
    title: 'Catalogue importé', from: 'Fichier', to: 'Catalogue',
    text: `${[r.created && plural(r.created, 'pièce créée', 'pièces créées'), r.updated && plural(r.updated, 'pièce modifiée', 'pièces modifiées'), r.stockSet && plural(r.stockSet, 'quantité reprise', 'quantités reprises'), r.newPlaces && plural(r.newPlaces, 'emplacement créé', 'emplacements créés')].filter(Boolean).join(', ')}.`,
    actions: html`${fresh && can('labels') ? html`<button type="button" class="btn btn--primary btn--block" data-action="adm.import.labels">${icon('printer')}Imprimer ${plural(fresh, 'étiquette')}</button><p class="muted">Ces pièces ont reçu un code interne : collez l'étiquette, elles se scannent comme les autres.</p>` : ''}
      <a class="btn ${fresh ? 'btn--secondary' : 'btn--primary'} btn--block" href="#/articles">${icon('box')}Voir le catalogue</a>
      <button type="button" class="btn btn--text" data-action="adm.import.reset">Importer un autre fichier</button>`,
  });
}

export const importSection = () => (I.done ? finished() : I.table ? workbench() : chooser());
export const importDone = () => Boolean(I.done);
/** Quitter l'écran après un import : le prochain repart d'un choix de fichier. */
export const leaveImport = () => { if (I.done) Object.assign(I, EMPTY); };

const onImport = () => Boolean(state.session) && can('import') && route().name === 'admin' && route().params.get('s') === 'import' && !I.done;

// ── Exporter ──
const EXPORTS = {
  stock: () => exportTable(`stock-${depotTag()}`, [
    { label: 'Emplacement', get: (r) => (r.locs[0] ? locCode(r.locs[0]) : '') }, { label: 'EAN', get: (r) => r.article.ean }, { label: 'Désignation', get: (r) => r.article.name },
    { label: 'Famille', get: (r) => r.article.family }, { label: 'Référence', get: (r) => r.article.ref }, { label: 'Stock', get: (r) => r.qty }, { label: 'Seuil', get: (r) => r.min }, { label: 'Maximum', get: (r) => r.max },
    { label: 'Prix unitaire', get: (r) => r.article.price }, { label: 'Valeur', get: (r) => Math.round(r.qty * r.article.price * 100) / 100 },
  ], searchArticles(db(), depot().id, { sort: 'loc' }), 'Stock'),
  catalogue: () => exportTable('catalogue', catalogueColumns(db()), Object.values(db().articles), 'Catalogue'),
};

const exportRow = (what, title, text) => html`<li><button type="button" class="row" data-action="adm.export" data-value="${what}"><span class="row__body"><span class="row__title">${title}</span><span class="row__meta">${text}</span></span>${icon('download')}</button></li>`;

export function exportSection() {
  const d = depot();
  return html`${asksSite() ? html`<div class="pad pad--tight">${siteSelect()}</div>` : ''}
    <section><header class="section-head"><h3 class="eyebrow">Fichiers</h3></header>
      <div class="pad pad--tight">${segmented({ action: 'adm.export.format', value: exportFormat(), label: 'Format des exports', items: [{ value: 'xlsx', label: 'Excel' }, { value: 'csv', label: 'CSV' }] })}</div>
      <ul class="list">${exportRow('stock', 'Stock du dépôt', `${d.name} : emplacements, quantités, seuils et valeur`)}
        ${exportRow('catalogue', 'Catalogue complet', 'Toutes les pièces, quantités de chaque dépôt ; se réimporte après modification')}
        <li><a class="row" href="#/journal"><span class="row__body"><span class="row__title">Mouvements</span><span class="row__meta">Depuis l'historique, sur la période affichée</span></span>${icon('chevron', 'i--sm')}</a></li></ul></section>
    <section><header class="section-head"><h3 class="eyebrow">État de stock à imprimer</h3></header>
      <ul class="list">${[['all', 'Toutes les pièces'], ['nonzero', 'Pièces en stock'], ['alert', 'Pièces en alerte']].map(([value, label]) => html`<li><button type="button" class="row" data-action="adm.export.print" data-value="${value}"><span class="row__body"><span class="row__title">${label}</span></span>${icon('printer')}</button></li>`)}</ul></section>`;
}

/** Exemple à remplir : les titres reconnus à l'import, et deux lignes à remplacer. */
const TEMPLATE = [
  { ean: '3700089690011', name: 'Bandoulière cuir 120 cm', ref: 'BND-CN-120', family: 'Bandoulières', price: 18.5, threshold: 15, stock: 40, place: 'R1-A1-E1', pack: 1, supplier: '', supplierRef: '' },
  { ean: '', name: 'Rivet laiton 6 mm', ref: 'RIV-6', family: 'Rivets', price: 0.12, threshold: 200, stock: 850, place: 'R1-A1-E2', pack: 100, supplier: '', supplierRef: '' },
];

export function initCatalogue() {
  actions({
    async 'adm.import.file'(input) {
      const f = input.files?.[0];
      input.value = '';
      if (f) await openFile(f);
    },
    'adm.import.pasting'() { I.pasting = true; refresh(); setTimeout(() => $('#imp-paste')?.focus(), 50); },
    'adm.import.paste'(el) { const t = parseTable(el.value); if (t.rows.length) take(t, 'Cellules collées'); },
    'adm.import.sheet': (el) => openFile(I.file, Number(el.value)),
    /** Une colonne ne porte qu'une information : la choisir ici la retire de là où elle était. */
    'adm.import.role'(el) {
      const i = Number(el.value);
      I.roles = Object.fromEntries(Object.entries(I.roles).map(([role, at]) => [role, role === el.dataset.id ? i : at === i ? -1 : at]));
      refresh();
    },
    'adm.import.option': (el) => { I[el.dataset.id] = el.checked; refresh(); },
    'adm.import.reset': () => { Object.assign(I, EMPTY); refresh(); window.scrollTo(0, 0); },
    'adm.import.apply'() {
      const r = run(importCatalogueOp, { rows: rowsFor(I.table, I.roles), ...options() });
      Object.assign(I, EMPTY, { done: r });
      feedback('ok');
      refresh();
      window.scrollTo(0, 0);
    },
    'adm.import.labels': () => presetLabels(I.done.coded.map((ean) => ({ ean, copies: 1 }))),
    'adm.import.template': () => exportTable('modele-catalogue', COLUMNS.map(([role, label]) => ({ label, get: (r) => r[role] })), TEMPLATE, 'Catalogue'),
    'adm.export': (el) => EXPORTS[el.dataset.value](),
    'adm.export.format': (el) => { prefs.set('export', el.dataset.value); refresh(); },
    'adm.export.print'(el) {
      const f = el.dataset.value;
      const rows = searchArticles(db(), depot().id, { sort: 'loc', filter: f === 'alert' ? 'alert' : 'all' }).filter((r) => f !== 'nonzero' || r.qty > 0);
      if (!rows.length) { toast('Aucune pièce à imprimer.', { tone: 'error' }); return; }
      printStockReport({ title: 'Atelier — État de stock', subtitle: depot().name, rows: rows.map((r) => ({ loc: r.locs[0] ? locCode(r.locs[0]) : '', family: r.article.family, name: r.article.name, ean: r.article.ean, threshold: r.min, qty: r.qty, alert: r.status !== 'ok' })) });
    },
  });
  // Ordinateur : déposer le fichier n'importe où sur l'écran, ou coller directement les cellules copiées
  const over = (on) => $('.photo-drop')?.classList.toggle('is-over', on);
  document.addEventListener('dragover', (e) => { if (onImport()) { e.preventDefault(); over(true); } });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) over(false); });
  document.addEventListener('drop', (e) => {
    if (!onImport()) return;
    e.preventDefault();
    over(false);
    const f = e.dataTransfer?.files?.[0];
    if (f) openFile(f).catch(reportError);
  });
  document.addEventListener('paste', (e) => {
    if (!onImport() || (e.target instanceof Element && e.target.closest('input, textarea, select'))) return;
    const t = parseTable(e.clipboardData?.getData('text/plain') ?? '');
    if (t.rows.length) { e.preventDefault(); take(t, 'Cellules collées'); }
  });
}

// Panier de commande de l'atelier (brouillon partagé par tous les appareils de l'atelier) : ce qui passe sous le seuil,
// ajout par scan ou recherche, quantités au conditionnement, puis « Envoyer » à l'entrepôt central. Un dépôt qui achète en
// direct commande depuis purchases.js.
import { html, fmtInt, fmtEur, plural } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { db, depot, can, run, cached } from '../state.js';
import { reorderList, centralDepot } from '../../core/queries.js';
import { draftFor, orderLabel } from '../../core/planning.js';
import { setDraftLines, submitOrder, recallOrder, discardDraft } from '../../core/ops-orders.js';
import { pageHead, emptyState, miniQty } from '../components.js';
import { doneWithUndo } from '../quick.js';
import { direct, against, stockNote } from '../buying.js';
import { picker, pickCode, resetPicker } from '../picker.js';
import { exportTable, exportLabel, depotTag } from '../export.js';
import { navigate, refresh } from '../router.js';
import { toast } from '../toast.js';
import { listenWedge } from '../codebar.js';
import { showPending } from './orders.js';

const FEW = 5;
const C = { all: false };
let stopWedge = null;

const draft = () => draftFor(db(), depot().id);
const packOf = (ean) => db().articles[ean]?.pack || 1;
const suggestions = () => cached('to-order', () => reorderList(db(), depot().id, { withDraft: true }));

function lineRow(l) {
  const a = db().articles[l.ean];
  if (!a) return '';
  return html`<li class="row cart-line" data-key="${a.ean}">
    <button type="button" class="row__body" data-action="article.open" data-ean="${a.ean}"><span class="row__title">${a.name}</span>
      <span class="row__meta">${stockNote(a)}</span></button>
    ${miniQty({ step: 'cart.step', change: 'cart.qty', ean: a.ean, value: l.qty, name: a.name })}</li>`;
}

function suggested(rows) {
  if (!rows.length) return '';
  const all = C.all || rows.length <= FEW + 1;
  return html`<section class="card card--gold supplier-card"><header><h3 class="card__title">${plural(rows.length, 'pièce')} à commander</h3>
    <p class="suggest__text">Sous leur seuil, rien en route. Quantité proposée : de quoi remonter au maximum.</p></header>
    <ul class="suggest__list" data-flip>${(all ? rows : rows.slice(0, FEW)).map((r) => html`<li data-key="${r.article.ean}"><button type="button" class="linklike grow" data-action="article.open" data-ean="${r.article.ean}">${r.article.name}</button>${against(r)}<button type="button" class="btn btn--text" data-action="cart.addone" data-ean="${r.article.ean}" data-qty="${r.suggested}" aria-label="Ajouter ${fmtInt(r.suggested)} ${r.article.name}">+${fmtInt(r.suggested)}</button></li>`)}</ul>
    ${all ? '' : html`<button type="button" class="btn btn--text" data-action="cart.unfold">Voir les ${rows.length - FEW} autres</button>`}
    <button type="button" class="btn btn--primary btn--block" data-action="cart.addall">${icon('plus')}${rows.length > 1 ? 'Tout ajouter au panier' : 'Ajouter au panier'}</button></section>`;
}

function render() {
  const o = draft(), lines = o?.lines ?? [], sugg = suggestions(), units = lines.reduce((n, l) => n + l.qty, 0);
  const cost = lines.reduce((n, l) => n + l.qty * (db().articles[l.ean]?.price ?? 0), 0);
  return html`<section class="cart">
    ${pageHead({ title: 'Panier', sub: `${depot().name} → ${centralDepot(db()).name}` })}
    <div class="pad stack">${suggested(sugg)}${picker('cart', { placeholder: 'Scanner ou chercher une pièce', onPick: (ean) => add(ean) })}</div>
    ${lines.length ? html`<h3 class="eyebrow section-title">${plural(lines.length, 'ligne')} · ${plural(units, 'pièce')}${cost ? ` · ${fmtEur(cost)}` : ''}</h3>
      <ul class="list" data-flip>${lines.map(lineRow)}</ul>
      <div class="pad stack"><label class="field"><span class="field__label">Note pour l'entrepôt (facultatif)</span><input class="input" maxlength="200" value="${o.note ?? ''}" placeholder="Urgent pour mardi…" data-change="cart.note"></label>
        <button type="button" class="btn btn--ghost btn--sm" data-action="cart.discard">${icon('trash', 'i--sm')}Vider le panier</button></div>
      <div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="cart.submit" data-testid="cart-submit">${icon('send')}<span>Envoyer · <span class="num" data-flap>${fmtInt(units)}</span> ${units > 1 ? 'pièces' : 'pièce'}</span></button></div>`
      : emptyState({ icon: 'cart', title: 'Panier vide', text: sugg.length ? 'Ajoutez les pièces suggérées ou scannez celles dont vous avez besoin.' : 'Aucune pièce sous son seuil. Scannez ou recherchez une pièce pour l\'ajouter.' })}
    ${sugg.length && can('stock.adjust') ? html`<div class="pad"><button type="button" class="btn btn--ghost btn--sm" data-action="cart.export">${icon('download', 'i--sm')}Liste à commander (${exportLabel()})</button></div>` : ''}
  </section>`;
}

function setLine(ean, qty) {
  const was = draft()?.lines.find((l) => l.ean === ean)?.qty ?? 0;
  run(setDraftLines, { lines: [{ ean, qty: Math.max(0, qty) }] });
  if (was && qty <= 0) doneWithUndo(`${db().articles[ean].name} : retirée du panier.`, () => run(setDraftLines, { lines: [{ ean, qty: was }] }), { after: 'De retour au panier.', key: 'cart' });
}
function add(ean, qty = packOf(ean)) {
  const next = (draft()?.lines.find((l) => l.ean === ean)?.qty ?? 0) + qty;
  setLine(ean, next);
  toast(`${db().articles[ean].name} : ${fmtInt(next)} au panier`, { key: 'cart' });
}

export const cartRoute = {
  title: 'Panier', back: true, nav: 'orders', perm: 'order.request', render,
  redirect: () => (direct() ? 'purchases?tab=buy' : ''),
  mount() { stopWedge?.(); stopWedge = listenWedge((code) => pickCode('cart', code)); },
  unmount() { stopWedge?.(); stopWedge = null; C.all = false; resetPicker('cart'); },
};

export function initCart() {
  actions({
    'cart.unfold'() { C.all = true; refresh(); },
    'cart.addone': (el) => add(el.dataset.ean, Number(el.dataset.qty)),
    'cart.addall'() {
      const have = new Set((draft()?.lines ?? []).map((l) => l.ean));
      const lines = suggestions().filter((r) => !have.has(r.article.ean)).map((r) => ({ ean: r.article.ean, qty: r.suggested }));
      if (!lines.length) return;
      run(setDraftLines, { lines });
      doneWithUndo(`${plural(lines.length, 'pièce ajoutée', 'pièces ajoutées')} au panier.`, () => run(setDraftLines, { lines: lines.map((l) => ({ ean: l.ean, qty: 0 })) }), { after: 'Pièces retirées du panier.', key: 'cart' });
    },
    'cart.step'(el) {
      const { ean } = el.dataset, cur = draft()?.lines.find((l) => l.ean === ean)?.qty ?? 0, pack = packOf(ean);
      setLine(ean, Number(el.dataset.delta) > 0 ? Math.floor(cur / pack) * pack + pack : Math.ceil(cur / pack) * pack - pack);
    },
    'cart.qty'(el) {
      const n = Math.floor(Number(el.value));
      if (!Number.isFinite(n) || n < 0) { toast('Quantité invalide.', { tone: 'error' }); refresh(); return; }
      setLine(el.dataset.ean, n);
    },
    'cart.note'(el) { if (draft()) run(setDraftLines, { lines: [], note: el.value }); },
    'cart.discard'() {
      const o = draft();
      if (!o) return;
      const lines = o.lines.map(({ ean, qty }) => ({ ean, qty })), { note } = o;
      run(discardDraft, { id: o.id });
      doneWithUndo('Panier vidé.', () => run(setDraftLines, { lines, note }), { after: 'Panier rétabli.', key: 'cart' });
    },
    'cart.submit'() {
      const o = draft();
      if (!o) return;
      const units = o.lines.reduce((n, l) => n + l.qty, 0);
      const r = run(submitOrder, { id: o.id });
      showPending();
      navigate('orders');
      doneWithUndo(`Commande ${orderLabel({ kind: 'internal', no: r.no })} envoyée · ${plural(units, 'pièce')}`, () => { run(recallOrder, { id: r.orderId }); navigate('order'); }, { after: 'Commande reprise : elle est de nouveau au panier.', key: 'cart' });
    },
    'cart.export': () => exportTable(`a-commander-${depotTag()}`, [
      { label: 'EAN', get: (r) => r.article.ean }, { label: 'Désignation', get: (r) => r.article.name }, { label: 'Famille', get: (r) => r.article.family }, { label: 'Référence', get: (r) => r.article.ref },
      { label: 'Stock', get: (r) => r.qty }, { label: 'Seuil', get: (r) => r.min }, { label: 'Maximum', get: (r) => r.max }, { label: 'À commander', get: (r) => r.suggested },
      { label: 'Prix unitaire', get: (r) => r.article.price }, { label: 'Coût estimé', get: (r) => Math.round(r.cost * 100) / 100 },
    ], suggestions(), 'À commander'),
  });
}

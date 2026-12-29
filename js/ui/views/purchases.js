// Commandes fournisseurs (de l'entrepôt central, ou de chaque dépôt tant qu'il n'y en a pas) : ce qu'il faut racheter, par
// fournisseur ; brouillon complété au scan ; envoi (e-mail, impression, tableur) ; livraisons attendues, jour par jour.
// Fournisseurs : contact, délai annoncé et délai constaté.
import { html, fmtInt, fmtEur, fmtDateTime, fmtDayMonth, fmtLongDate, fmtRelative, localDay, plural, toMoney, clamp } from '../../lib/text.js';
import { icon, actions, val, reportError } from '../dom.js';
import { db, depot, can, run, cached, screenState } from '../state.js';
import { purchaseOverview, purchaseSuggestions, purchaseDraft, dueDate, elapsed, supplierLeadDays, orderLabel, orderUnits } from '../../core/planning.js';
import { setPurchaseLines, savePurchaseDraft, deletePurchaseDraft, sendPurchase, recallPurchase, closePurchase, assignSupplier, saveSupplier, deleteSupplier } from '../../core/ops-orders.js';
import { pageHead, chips, emptyState, avatar, thumb, miniQty, voie, ligne } from '../components.js';
import { PAGE, moreButton } from '../more.js';
import { doneWithUndo } from '../quick.js';
import { direct, alone, askSupplier, against, stockNote } from '../buying.js';
import { openSheet, refreshSheet, closeSheet, confirmDialog, choiceDialog } from '../dialogs.js';
import { picker, pickCode, resetPicker } from '../picker.js';
import { printDocument } from '../print.js';
import { exportTable, exportLabel, depotTag } from '../export.js';
import { navigate, refresh } from '../router.js';
import { feedback } from '../feedback.js';
import { toast } from '../toast.js';
import { listenWedge } from '../codebar.js';
import { hueClass } from '../look.js';
import { statusPill } from './orders.js';

const FEW = 5; // lignes montrées avant « Voir les N autres »
const PU = screenState(() => ({ tab: null, depotId: null, limit: PAGE, open: new Set(), off: new Set() })); // `open` : listes dépliées ; `off` : pièces décochées
let stopWedge = null;
const DAY = 86_400_000;

const isLate = (o) => isOpen(o) && localDay(dueDate(db(), o)) < localDay();
const nameOf = (o) => db().suppliers[o.supplierId]?.name ?? o.supplierName ?? '—';
const total = (o) => o.lines.reduce((s, l) => s + l.qty * (l.price ?? 0), 0);
const isOpen = (o) => o.status === 'sent' || o.status === 'partial';
const buys = () => can('purchase.manage') && direct();
const suggestions = () => cached('to-buy', () => purchaseSuggestions(db(), depot().id));

/** Jour d'arrivée d'une commande en cours : [ton, texte]. */
function arrival(o) {
  const at = dueDate(db(), o), late = Math.round((new Date(localDay()) - new Date(localDay(at))) / DAY);
  if (late > 0) return ['red', `En retard de ${plural(late, 'jour')}`];
  if (late === 0) return ['amber', 'Attendue aujourd\'hui'];
  return ['', `Attendue ${late === -1 ? 'demain' : fmtLongDate(at)}`];
}
const arrivalNote = (o) => { const [tone, text] = arrival(o); return html`<span class="row__note ${tone ? `text-${tone}` : 'muted'}">${icon(tone === 'red' ? 'alert' : 'clock', 'i--sm')}<span>${text}</span></span>`; };

// ── Liste ──
/** Pièces sous leur seuil : nom, stock sur seuil, quantité proposée. Les premières, puis toutes à la demande. */
function shortage(rows, key) {
  const all = rows.length <= FEW + 1 || PU.open.has(key);
  return html`<ul class="suggest__list" data-flip>${(all ? rows : rows.slice(0, FEW)).map((r) => html`<li data-key="${r.article.ean}"><button type="button" class="linklike grow" data-action="article.open" data-ean="${r.article.ean}">${r.article.name}</button>${against(r)}<strong class="num">+${fmtInt(r.suggested)}</strong></li>`)}</ul>
    ${all ? '' : html`<button type="button" class="btn btn--text" data-action="pu.unfold" data-id="${key}">Voir les ${rows.length - FEW} autres</button>`}`;
}

function supplierCard(g) {
  if (!g.supplier) return html`<section class="card card--gold supplier-card" data-key="none"><header><h3 class="card__title">Sans fournisseur</h3>
    <p>${plural(g.rows.length, 'pièce')} à racheter, sans savoir à qui.</p></header>${shortage(g.rows, 'none')}
    <button type="button" class="btn btn--primary btn--block" data-action="pu.orphans">${icon('store')}Choisir leur fournisseur</button></section>`;
  const s = g.supplier, draft = purchaseDraft(db(), depot().id, s.id);
  return html`<section class="card supplier-card" data-key="${s.id}">
    <header class="supplier-card__head">${avatar(s.name)}<div class="grow"><h3 class="card__title">${s.name}</h3>
      <p class="muted">${plural(g.rows.reduce((n, r) => n + r.suggested, 0), 'pièce')} · ${fmtEur(g.cost)} · livre en ${plural(s.leadDays ?? db().meta.settings.leadDaysSupplier, 'jour')}</p></div></header>
    ${shortage(g.rows, s.id)}
    <button type="button" class="btn btn--primary btn--block" data-action="pu.create" data-id="${s.id}">${icon('cart')}${draft ? 'Ajouter au brouillon en cours' : 'Préparer la commande'}</button></section>`;
}

function orderRow(o) {
  const got = o.lines.filter((l) => (l.received ?? 0) >= l.qty).length;
  return html`<li data-key="${o.id}"><a class="row order-row" href="#/purchase/${o.id}">
    ${o.no ? html`<span class="row__lead order-row__no num">${o.no}</span>` : html`<span class="row__lead">${avatar(nameOf(o))}</span>`}
    <span class="row__body"><span class="row__title">${nameOf(o)}</span>
      <span class="row__meta">${plural(o.lines.length, 'ligne')} · ${fmtEur(total(o))}${isOpen(o) ? '' : ` · ${o.status === 'draft' ? 'préparée ' : ''}${fmtRelative(o.receivedAt ?? o.cancelledAt ?? o.sentAt ?? o.createdAt)}`}</span>
      ${isOpen(o) ? arrivalNote(o) : ''}
      ${o.status === 'partial' ? voie(got, o.lines.length, `${got} lignes complètes sur ${o.lines.length}`) : ''}</span>
    ${isOpen(o) || o.status === 'draft' ? icon('chevron', 'i--sm') : html`<span class="row__trail">${statusPill(o)}</span>`}</a></li>`;
}

function renderList(r) {
  const d = depot(), buy = buys();
  if (PU.depotId !== d.id) Object.assign(PU, { depotId: d.id, tab: null, limit: PAGE });
  if (r.via !== 'update' && r.params.get('tab')) PU.tab = r.params.get('tab');
  const ov = purchaseOverview(db(), d.id), sugg = buy ? suggestions() : [];
  const n = sugg.reduce((s, g) => s + g.rows.length, 0);
  const items = [
    ...(buy ? [{ value: 'buy', label: 'À commander', count: n }, ...(ov.drafts.length ? [{ value: 'drafts', label: 'Brouillons', count: ov.drafts.length }] : [])] : []),
    { value: 'open', label: 'Attendues', count: ov.open.length },
    { value: 'past', label: 'Historique' },
  ];
  if (!items.some((i) => i.value === PU.tab)) PU.tab = ov.late.length || !n ? 'open' : items[0].value;
  const list = { drafts: ov.drafts, open: ov.open, past: ov.past }[PU.tab]?.slice(0, PU.limit) ?? [];
  const empty = {
    buy: { icon: 'check', title: 'Rien à racheter', text: 'Chaque pièce est au-dessus de son seuil, en comptant ce qui est déjà commandé.' },
    open: { icon: 'truck', title: 'Aucune livraison attendue', text: 'Les commandes envoyées s\'affichent ici, les prochaines arrivées d\'abord.', action: can('move') ? html`<a class="btn btn--secondary btn--sm" href="#/scan/in">${icon('in', 'i--sm')}Entrée hors commande</a>` : '' },
    past: { icon: 'clock', title: 'Aucun historique', text: 'Les commandes livrées ou annulées seront rangées ici.' },
  }[PU.tab];
  return html`<section>
    ${pageHead({ title: 'Commandes fournisseurs', sub: d.name, actions: can('supplier.manage') ? html`<a class="btn btn--secondary btn--sm" href="#/suppliers">${icon('store', 'i--sm')}Fournisseurs</a>` : '' })}
    ${chips({ action: 'pu.tab', value: PU.tab, items, label: 'Commandes fournisseurs' })}
    ${PU.tab === 'buy' && n ? html`<div class="pad stack buys" data-flip>${sugg.map(supplierCard)}
        <button type="button" class="btn btn--ghost btn--sm" data-key="export" data-action="pu.shortlist">${icon('download', 'i--sm')}Toute la liste (${exportLabel()})</button></div>`
      : list.length ? html`<ul class="list ${PU.tab === 'past' ? 'list--long' : ''}" data-key="${PU.tab}">${list.map(orderRow)}</ul>${PU.tab === 'past' ? moreButton('pu.more', list.length, ov.past.length) : ''}`
        : emptyState(empty)}</section>`;
}

/** Livraisons encore attendues d'un fournisseur, même si l'entrepôt central a pris le relais depuis. */
export const awaited = () => purchaseOverview(db(), depot().id).open;

export const purchasesRoute = {
  title: 'Commandes fournisseurs', nav: 'orders', perm: 'order.receive', render: renderList,
  back: () => !alone(), // sans entrepôt central, c'est l'écran de l'onglet « Commandes »
  redirect: () => (direct() || awaited().length ? '' : 'orders'),
};

/** Pièces à racheter sans fournisseur : on coche celles qui viennent du même, puis on le choisit. */
function orphansSheet() {
  const rows = () => suggestions().find((g) => !g.supplier)?.rows ?? [];
  PU.off.clear();
  openSheet({ view() {
    const list = rows(), n = list.filter((r) => !PU.off.has(r.article.ean)).length;
    return { title: 'Même fournisseur pour…', body: list.length ? html`<ul class="list">${list.map(({ article: a }) => html`<li data-key="${a.ean}"><label class="row row--check"><input type="checkbox" data-change="pu.pick" data-ean="${a.ean}" ${PU.off.has(a.ean) ? '' : 'checked'}>
        <span class="row__lead">${thumb(a)}</span><span class="row__body"><span class="row__title">${a.name}</span><span class="row__meta">${a.family || a.ref || a.ean}</span></span></label></li>`)}</ul>`
      : emptyState({ icon: 'check', title: 'Toutes ont un fournisseur' }),
    foot: html`<button type="button" class="btn btn--primary btn--block" data-action="pu.assign" ${n ? '' : 'disabled'}>${icon('store')}${n ? `Choisir le fournisseur · ${plural(n, 'pièce')}` : 'Cochez des pièces'}</button>` };
  } });
}

// ── Une commande ──
const current = () => db().orders[location.hash.split('/')[2]?.split('?')[0]];
const drafting = () => { const o = current(); return o?.status === 'draft' && can('purchase.manage') ? o : null; };

function draftLine(o, l) {
  const a = db().articles[l.ean];
  return html`<li class="row po-line" data-key="${l.ean}">
    <button type="button" class="row__body" data-action="article.open" data-ean="${l.ean}"><span class="row__title">${l.name}</span>
      <span class="row__meta">${a ? stockNote(a, o.depotId) : ''}</span></button>
    <span class="po-line__edit"><label class="po-price"><input class="input input--mono" inputmode="decimal" value="${(l.price ?? 0).toFixed(2).replace('.', ',')}" data-change="pu.price" data-ean="${l.ean}" aria-label="Prix unitaire de ${l.name}"><span aria-hidden="true">€</span></label>
      ${miniQty({ step: 'pu.step', change: 'pu.qty', ean: l.ean, value: l.qty, name: l.name })}</span></li>`;
}

/** Autres pièces du même fournisseur sous leur seuil. */
function alsoShort(o) {
  const g = suggestions().find((x) => x.supplier?.id === o.supplierId);
  return !g ? '' : html`<section class="card card--gold supplier-card"><header><h3 class="card__title">${plural(g.rows.length, 'autre pièce', 'autres pièces')} à racheter ici</h3><p class="suggest__text">Sous leur seuil, chez le même fournisseur : autant les recevoir ensemble.</p></header>${shortage(g.rows, o.id)}
    <button type="button" class="btn btn--primary btn--block" data-action="pu.create" data-id="${o.supplierId}">${icon('plus')}${g.rows.length > 1 ? 'Tout ajouter' : 'Ajouter'}</button></section>`;
}

function renderDraft(o) {
  return html`<section>
    ${pageHead({ title: nameOf(o), sub: `${o.no ? `${orderLabel(o)}, reprise` : 'Brouillon'} · ${plural(o.lines.length, 'ligne')}` })}
    <div class="pad stack">${picker('po', { placeholder: 'Ajouter une pièce (scan ou nom)', onPick: addLine })}${alsoShort(o)}</div>
    <ul class="list" data-flip>${o.lines.map((l) => draftLine(o, l))}</ul>
    <div class="pad stack"><label class="field"><span class="field__label">Note pour le fournisseur (facultatif)</span><input class="input" maxlength="200" value="${o.note ?? ''}" data-change="pu.note"></label>
      <button type="button" class="btn btn--ghost btn--sm" data-action="pu.delete">${icon('trash', 'i--sm')}${o.no ? 'Annuler cette commande' : 'Supprimer le brouillon'}</button></div>
    <div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="pu.send">${icon('send')}<span>Envoyer · <span class="num" data-flap>${fmtEur(total(o))}</span></span></button></div></section>`;
}

/** Où en est la livraison : la rame avance avec les jours, de l'envoi au jour d'arrivée attendu. */
function voyage(o) {
  const [tone, title] = arrival(o), got = o.lines.filter((l) => (l.received ?? 0) >= l.qty).length;
  return ligne({ title, tone: tone ? `text-${tone}` : '', sum: o.status === 'partial' ? `${got} ${got > 1 ? 'lignes complètes' : 'ligne complète'} sur ${o.lines.length}` : o.sentBy ? `Envoyée par ${o.sentBy}` : '',
    stops: [fmtDayMonth(o.sentAt), '', '', fmtDayMonth(dueDate(db(), o))], mid: false, hue: hueClass(nameOf(o)),
    trains: [{ x: clamp(elapsed(db(), o), 0.14, 0.84), label: orderLabel(o), status: tone === 'red' ? 'late' : '' }] });
}

function renderSent(o) {
  const s = db().suppliers[o.supplierId], open = isOpen(o), manage = can('purchase.manage'), any = o.lines.some((l) => l.received);
  const tool = (action, ic, label) => html`<button type="button" class="btn btn--secondary btn--sm" data-action="${action}" data-id="${o.id}">${icon(ic, 'i--sm')}${label}</button>`;
  return html`<section>
    ${pageHead({ title: nameOf(o), sub: `${orderLabel(o)} · ${plural(o.lines.length, 'ligne')} · ${fmtEur(total(o))}` })}
    <div class="pad stack">${open ? voyage(o) : html`<p>${statusPill(o)}</p><ol class="timeline">${[['sentAt', 'sentBy', 'Envoyée'], ['receivedAt', 'receivedBy', o.status === 'closed' ? 'Soldée' : 'Reçue'], ['cancelledAt', 'cancelledBy', 'Annulée']].filter(([at]) => o[at]).map(([at, by, label]) => html`<li><strong>${label}</strong> <span class="muted">${fmtDateTime(o[at])}${o[by] ? ` · ${o[by]}` : ''}</span></li>`)}</ol>`}
      ${o.note ? html`<p class="muted order-note">${icon('info', 'i--sm')} ${o.note}</p>` : ''}</div>
    <table class="lines lines--pad"><thead><tr><th>Pièce</th><th class="num">Commandé</th>${any ? html`<th class="num">Reçu</th>` : ''}<th class="num">PU</th></tr></thead>
      <tbody>${o.lines.map((l) => html`<tr class="${any && open && (l.received ?? 0) < l.qty ? 'lines__wait' : ''}"><td>${l.name}<span class="muted lines__ean num">${db().articles[l.ean]?.supplierRef || l.ean}</span></td><td class="num">${fmtInt(l.qty)}</td>${any ? html`<td class="num">${fmtInt(l.received ?? 0)}</td>` : ''}<td class="num">${fmtEur(l.price ?? 0, true)}</td></tr>`)}</tbody></table>
    <div class="pad stack"><div class="tool-row">${o.status === 'sent' && manage ? tool('pu.recall', 'edit', 'Modifier') : ''}${tool('pu.print', 'printer', 'Imprimer')}${tool('pu.export', 'download', exportLabel())}${s?.email ? tool('pu.mail', 'send', isLate(o) ? 'Relancer' : 'E-mail') : ''}</div>
      ${open && manage ? html`<button type="button" class="btn btn--ghost btn--sm" data-action="pu.close" data-id="${o.id}">${icon(any ? 'check' : 'x', 'i--sm')}${any ? 'Ne plus attendre le reste' : 'Annuler la commande'}</button>` : ''}</div>
    ${open && can('order.receive') ? html`<div class="sticky-action"><a class="btn btn--in btn--block" href="#/preceive/${o.id}">${icon('inbox')}Réceptionner</a></div>` : ''}</section>`;
}

function renderOne(r) {
  const o = db().orders[r.rest[0]];
  if (o?.kind !== 'supplier') return html`<section>${pageHead({ title: 'Commande introuvable' })}${emptyState({ icon: 'file', title: 'Cette commande n\'existe plus', text: 'Son brouillon a peut-être été supprimé sur un autre appareil.', action: html`<a class="btn btn--secondary btn--sm" href="#/purchases">Toutes les commandes</a>` })}</section>`;
  return o.status === 'draft' && can('purchase.manage') ? renderDraft(o) : renderSent(o);
}

export const purchaseRoute = {
  title: 'Commande fournisseur', back: true, nav: 'orders', perm: 'order.receive', render: renderOne,
  mount() { stopWedge?.(); stopWedge = listenWedge((code) => { if (drafting()) pickCode('po', code); }); },
  unmount() { stopWedge?.(); stopWedge = null; resetPicker('po'); },
};

/** Change quelques lignes du brouillon ouvert. La dernière retirée emporte le brouillon : « Annuler » le rétablit. */
function setLines(lines) {
  const o = current(), was = o.lines.map(({ ean, qty, price }) => ({ ean, qty, price })), { id, supplierId, note } = o;
  const gone = lines.find((l) => l.qty === 0 && was.some((x) => x.ean === l.ean));
  const r = run(setPurchaseLines, { id, lines });
  if (!gone) return;
  if (r.orderId) doneWithUndo(`${db().articles[gone.ean]?.name ?? 'Pièce'} : retirée.`, () => run(setPurchaseLines, { id, lines: [was.find((x) => x.ean === gone.ean)] }), { key: 'po', after: 'Pièce rétablie.' });
  else leaveDraft('Dernière pièce retirée : brouillon supprimé.', { supplierId, lines: was, note });
}
function leaveDraft(message, before) {
  navigate('purchases', { replace: true });
  doneWithUndo(message, () => navigate(`purchase/${run(savePurchaseDraft, before).orderId}`), { key: 'po', after: 'Brouillon rétabli.' });
}
/** Pièce scannée ou choisie : une unité de conditionnement de plus. Sans fournisseur connu, elle prend celui de la commande. */
function addLine(ean) {
  const o = drafting();
  if (!o) return;
  const a = db().articles[ean], qty = (o.lines.find((l) => l.ean === ean)?.qty ?? 0) + (a.pack || 1);
  if (!db().suppliers[a.supplierId]) run(assignSupplier, { supplierId: o.supplierId, eans: [ean] });
  run(setPurchaseLines, { id: o.id, lines: [{ ean, qty }] });
  toast(`${a.name} : ${fmtInt(qty)}`, { key: 'po' });
}

// ── Envoi ──
const exportPo = (o) => exportTable(`commande-${orderLabel(o).replace(' ', '-')}`, [
  { label: 'Référence fournisseur', get: (l) => db().articles[l.ean]?.supplierRef || '' }, { label: 'EAN', get: (l) => l.ean }, { label: 'Désignation', get: (l) => l.name },
  { label: 'Quantité', get: (l) => l.qty }, { label: 'Prix unitaire', get: (l) => l.price ?? 0 },
], o.lines, orderLabel(o));
function printPo(o) {
  printDocument({
    title: `Bon de commande ${orderLabel(o)}`, subtitle: `${depot().name} → ${nameOf(o)}`,
    meta: [db().suppliers[o.supplierId]?.email, o.sentAt && `envoyée le ${fmtDateTime(o.sentAt)}`].filter(Boolean).join(' · '),
    columns: [{ label: 'Réf. fournisseur' }, { label: 'EAN' }, { label: 'Désignation' }, { label: 'Qté', num: true }, { label: 'PU', num: true }, { label: 'Total', num: true }],
    rows: o.lines.map((l) => [db().articles[l.ean]?.supplierRef || '—', l.ean, l.name, l.qty, fmtEur(l.price ?? 0, true), fmtEur(l.qty * (l.price ?? 0), true)]),
    notes: `Total : ${fmtEur(total(o), true)} HT${o.note ? ` — ${o.note}` : ''}`,
  });
}
/** Message prêt à partir : la commande ; en retard, une relance avec ce qui manque encore. */
function mailPo(o) {
  const s = db().suppliers[o.supplierId], d = depot(), late = isLate(o), left = (l) => l.qty - (late ? l.received ?? 0 : 0);
  const body = ['Bonjour,', '', late ? `Notre commande ${orderLabel(o)} du ${fmtDayMonth(o.sentAt)} était attendue le ${fmtDayMonth(dueDate(db(), o))}. Il nous manque encore :` : `Veuillez trouver notre commande ${orderLabel(o)} :`, '',
    ...o.lines.filter((l) => left(l) > 0).map((l) => `- ${left(l)} × ${l.name}${db().articles[l.ean]?.supplierRef ? ` (réf. ${db().articles[l.ean].supplierRef})` : ''}`), '',
    o.note && !late ? `${o.note}\n` : '', `Livraison : ${d.name}${d.location ? `, ${d.location}` : ''}`, '', late ? 'Quand pouvez-vous nous livrer ?' : 'Merci de nous confirmer le délai.'].join('\n');
  const a = document.createElement('a');
  a.href = `mailto:${encodeURIComponent(s.email)}?subject=${encodeURIComponent(`${late ? 'Relance : commande' : 'Commande'} ${orderLabel(o)} — ${d.name}`)}&body=${encodeURIComponent(body)}`;
  a.rel = 'noopener';
  document.body.append(a); a.click(); a.remove();
}

// ── Fournisseurs ──
function renderSuppliers() {
  const { parts, open } = cached('suppliers', () => {
    const parts = new Map(), open = new Map();
    for (const a of Object.values(db().articles)) if (a.supplierId) parts.set(a.supplierId, (parts.get(a.supplierId) ?? 0) + 1);
    for (const o of Object.values(db().orders)) if (o.kind === 'supplier' && isOpen(o)) open.set(o.supplierId, (open.get(o.supplierId) ?? 0) + 1);
    return { parts, open };
  });
  const list = Object.values(db().suppliers).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  return html`<section>
    ${pageHead({ title: 'Fournisseurs', actions: html`<button type="button" class="btn btn--primary btn--sm" data-action="pu.supplier" data-id="">${icon('plus', 'i--sm')}Fournisseur</button>` })}
    ${list.length ? html`<ul class="list">${list.map((s) => { const real = supplierLeadDays(db(), s.id), said = s.leadDays ?? db().meta.settings.leadDaysSupplier; return html`<li data-key="${s.id}"><button type="button" class="row" data-action="pu.supplier" data-id="${s.id}">
      <span class="row__lead">${avatar(s.name)}</span><span class="row__body"><span class="row__title">${s.name}</span>
      <span class="row__meta">${plural(parts.get(s.id) ?? 0, 'pièce')} · livre en ${plural(said, 'jour')}</span>
      ${open.get(s.id) ? html`<span class="row__note muted">${icon('truck', 'i--sm')}<span>${plural(open.get(s.id), 'livraison attendue', 'livraisons attendues')}</span></span>` : ''}
      ${real !== null && real > said + 1 ? html`<span class="row__note text-amber">${icon('clock', 'i--sm')}<span>Constaté : ${fmtInt(Math.round(real))} jours</span></span>` : ''}</span>${icon('chevron', 'i--sm')}</button></li>`; })}</ul>`
      : emptyState({ icon: 'store', title: 'Aucun fournisseur', text: 'Ajoutez-les ici, ou importez un catalogue qui les cite.' })}</section>`;
}

export const suppliersRoute = { title: 'Fournisseurs', back: true, nav: 'orders', perm: 'supplier.manage', render: renderSuppliers };

function supplierSheet(id) {
  const s = id ? db().suppliers[id] : null, real = s ? supplierLeadDays(db(), id) : null, days = db().meta.settings.leadDaysSupplier;
  openSheet({
    title: s ? s.name : 'Nouveau fournisseur',
    body: html`${s?.phone || s?.email ? html`<div class="tool-row">${s.phone ? html`<a class="btn btn--secondary btn--sm" href="tel:${s.phone.replace(/[^\d+]/g, '')}">${icon('phone', 'i--sm')}Appeler</a>` : ''}${s.email ? html`<a class="btn btn--secondary btn--sm" href="mailto:${s.email}">${icon('send', 'i--sm')}Écrire</a>` : ''}</div>` : ''}
      <form class="stack" data-submit="pu.supplier.save" data-id="${id ?? ''}" novalidate>
      <label class="field"><span class="field__label">Nom</span><input class="input" name="name" maxlength="60" value="${s?.name ?? ''}" required></label>
      <label class="field"><span class="field__label">E-mail de commande</span><input class="input" name="email" type="email" maxlength="120" value="${s?.email ?? ''}" autocomplete="off"></label>
      <div class="grid2"><label class="field"><span class="field__label">Téléphone</span><input class="input" name="phone" type="tel" maxlength="30" value="${s?.phone ?? ''}"></label>
        <label class="field"><span class="field__label">Délai (jours)</span><input class="input input--mono" name="leadDays" type="number" inputmode="numeric" min="0" max="365" value="${s?.leadDays ?? ''}" placeholder="${days}"></label></div>
      ${real !== null && Math.round(real) !== (s.leadDays ?? days) ? html`<p class="card card--gold consigne">${icon('clock', 'i--sm')}<span class="grow">Ses livraisons ont pris <strong>${plural(Math.round(real), 'jour')}</strong> en moyenne.</span><button type="button" class="btn btn--text" data-action="pu.supplier.real" data-value="${Math.round(real)}">Utiliser</button></p>` : ''}
      <label class="field"><span class="field__label">Note</span><input class="input" name="note" maxlength="200" value="${s?.note ?? ''}"></label>
      <p class="field__error" data-err role="alert"></p>
      <button type="submit" class="btn btn--primary btn--block">Enregistrer</button>
      ${s ? html`<button type="button" class="btn btn--danger btn--block" data-action="pu.supplier.delete" data-id="${s.id}">${icon('trash')}Supprimer</button>` : ''}</form>`,
  });
}

export function initPurchases() {
  // Le brouillon peut partir pendant la saisie (envoyé ou vidé sur un autre appareil) : le geste est alors sans objet
  const onDraft = (fn) => (el) => { if (drafting()) fn(el); };
  actions({
    'pu.tab'(el) { PU.tab = el.dataset.value; PU.limit = PAGE; refresh(); },
    'pu.more'() { PU.limit += PAGE; refresh(); },
    'pu.unfold'(el) { PU.open.add(el.dataset.id); refresh(); },
    'pu.shortlist': () => exportTable(`a-commander-${depotTag()}`, [
      { label: 'Fournisseur', get: (r) => r.supplier }, { label: 'Réf. fournisseur', get: (r) => r.article.supplierRef }, { label: 'EAN', get: (r) => r.article.ean }, { label: 'Désignation', get: (r) => r.article.name },
      { label: 'Stock', get: (r) => r.qty }, { label: 'Seuil', get: (r) => r.min }, { label: 'Maximum', get: (r) => r.max }, { label: 'À commander', get: (r) => r.suggested }, { label: 'Prix unitaire', get: (r) => r.article.price }, { label: 'Coût estimé', get: (r) => Math.round(r.cost * 100) / 100 },
    ], suggestions().flatMap((g) => g.rows.map((r) => ({ ...r, supplier: g.supplier?.name ?? '' }))), 'À commander'),
    // Tout ce qu'il faut racheter chez ce fournisseur rejoint son brouillon (créé au besoin)
    'pu.create'(el) {
      const g = suggestions().find((x) => x.supplier?.id === el.dataset.id);
      if (!g) return;
      const { orderId } = run(setPurchaseLines, { supplierId: g.supplier.id, lines: g.rows.map((x) => ({ ean: x.article.ean, qty: x.suggested })) });
      feedback('ok');
      if (current()?.id !== orderId) navigate(`purchase/${orderId}`);
    },
    'pu.orphans': () => orphansSheet(),
    'pu.pick'(el) { if (el.checked) PU.off.delete(el.dataset.ean); else PU.off.add(el.dataset.ean); refreshSheet(); },
    async 'pu.assign'() {
      const rows = suggestions().find((g) => !g.supplier)?.rows ?? [], eans = rows.map((r) => r.article.ean).filter((ean) => !PU.off.has(ean));
      const id = await askSupplier(eans);
      if (!id) return;
      if (eans.length === rows.length) await closeSheet();
      PU.off.clear(); // celles qui restent sont cochées à leur tour : même geste pour le fournisseur suivant
      doneWithUndo(`${plural(eans.length, 'pièce')} chez ${db().suppliers[id].name}.`, () => run(assignSupplier, { supplierId: '', eans }), { after: 'Fournisseur retiré.' });
    },
    'pu.step': onDraft((el) => {
      const l = current().lines.find((x) => x.ean === el.dataset.ean), pack = db().articles[l.ean]?.pack || 1;
      setLines([{ ean: l.ean, qty: Number(el.dataset.delta) > 0 ? Math.floor(l.qty / pack) * pack + pack : Math.max(0, Math.ceil(l.qty / pack) * pack - pack) }]);
    }),
    'pu.qty': onDraft((el) => {
      const n = Math.floor(Number(el.value));
      if (!Number.isFinite(n) || n < 0) { toast('Quantité invalide.', { tone: 'error' }); refresh(); return; }
      setLines([{ ean: el.dataset.ean, qty: n }]);
    }),
    'pu.price': onDraft((el) => {
      const p = toMoney(el.value), l = current().lines.find((x) => x.ean === el.dataset.ean);
      if (!Number.isFinite(p) || p < 0) { toast('Prix invalide.', { tone: 'error' }); refresh(); return; }
      run(setPurchaseLines, { id: current().id, lines: [{ ean: l.ean, qty: l.qty, price: p }] });
    }),
    'pu.note': onDraft((el) => { run(setPurchaseLines, { id: current().id, lines: [], note: el.value }); }),
    'pu.delete'() {
      const { id, no, supplierId, note } = current(), lines = current().lines.map(({ ean, qty, price: p }) => ({ ean, qty, price: p }));
      run(deletePurchaseDraft, { id });
      leaveDraft(no ? 'Commande annulée.' : 'Brouillon supprimé.', { supplierId, lines, note });
    },
    // Une seule question : par quel moyen la commande part-elle ?
    async 'pu.send'() {
      const { id } = current(), s = db().suppliers[current().supplierId];
      const how = await choiceDialog({
        title: `Envoyer à ${s.name} ?`, message: `${plural(current().lines.length, 'ligne')}, ${plural(orderUnits(current()), 'pièce')}, ${fmtEur(total(current()))}.`,
        choices: [...(s.email ? [{ value: 'mail', label: 'Par e-mail', tone: 'primary' }] : []), { value: 'print', label: 'Imprimer le bon de commande', ...(s.email ? {} : { tone: 'primary' }) }, { value: 'done', label: 'Déjà passée (téléphone, site)' }],
      });
      if (!how) return;
      const r = run(sendPurchase, { id });
      doneWithUndo(`Commande ${orderLabel({ kind: 'supplier', no: r.no })} envoyée à ${s.name}.`, () => { run(recallPurchase, { id }); }, { key: 'po', after: 'Commande reprise : elle est de nouveau en brouillon.' });
      if (how === 'mail') mailPo(db().orders[id]);
      if (how === 'print') printPo(db().orders[id]);
      window.scrollTo({ top: 0 });
    },
    'pu.recall'(el) { run(recallPurchase, { id: el.dataset.id }); feedback('ok'); toast('Commande reprise en brouillon : prévenez le fournisseur, puis renvoyez-la.', { key: 'po' }); window.scrollTo({ top: 0 }); },
    'pu.print': (el) => printPo(db().orders[el.dataset.id]),
    'pu.export': (el) => exportPo(db().orders[el.dataset.id]),
    'pu.mail': (el) => mailPo(db().orders[el.dataset.id]),
    async 'pu.close'(el) {
      const any = db().orders[el.dataset.id].lines.some((l) => l.received);
      if (!(await confirmDialog({ title: any ? 'Solder la commande ?' : 'Annuler la commande ?', message: any ? 'Le reste ne sera plus attendu ; il redeviendra « à commander » si besoin.' : 'Rien n\'a été reçu : la commande sera annulée. Prévenez le fournisseur.', confirmLabel: any ? 'Solder' : 'Annuler la commande', cancelLabel: 'Garder', danger: !any }))) return;
      run(closePurchase, { id: el.dataset.id });
    },
    'pu.supplier': (el) => supplierSheet(el.dataset.id || null),
    'pu.supplier.real'(el) { const f = el.closest('form').elements.leadDays; f.value = el.dataset.value; f.focus(); },
    async 'pu.supplier.save'(form) {
      try {
        run(saveSupplier, { id: form.dataset.id || undefined, name: val(form, 'name'), email: val(form, 'email'), phone: val(form, 'phone'), leadDays: val(form, 'leadDays'), note: val(form, 'note') });
      } catch (e) { if (!e.isOpError) throw e; form.querySelector('[data-err]').textContent = e.message; return; }
      await closeSheet();
      toast('Fournisseur enregistré.', { tone: 'ok' });
    },
    async 'pu.supplier.delete'(el) {
      const n = Object.values(db().articles).filter((a) => a.supplierId === el.dataset.id).length;
      if (!(await confirmDialog({ title: `Supprimer ${db().suppliers[el.dataset.id].name} ?`, message: n ? `${plural(n, 'pièce')} n'${n > 1 ? 'auront' : 'aura'} plus de fournisseur.` : 'Ses anciennes commandes restent dans l\'historique.', confirmLabel: 'Supprimer', danger: true }))) return;
      try { run(deleteSupplier, { id: el.dataset.id }); } catch (e) { reportError(e); return; }
      await closeSheet({ drop: true });
    },
  });
}

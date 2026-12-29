// Transferts entre dépôts, colis par colis : à recevoir (d'un geste, ou pièce par pièce en rangeant), en route, historique.
// Pour un responsable, « Utile ailleurs » : ce qui dort ici et manque dans un autre atelier, colis prêt à scanner.
import { html, fmtInt, fmtDateTime, fmtRelative, plural } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { db, depot, can, state, run, cached, prefs, screenState } from '../state.js';
import { transferOverview, parcels, articleLocations, locCode } from '../../core/queries.js';
import { usefulElsewhere } from '../../core/work.js';
import { createParcel, settleParcel, receiveTransfer, refuseTransfer, cancelTransfer } from '../../core/ops.js';
import { TRANSFER_STATUS, LIMITS } from '../../core/config.js';
import { pageHead, segmented, emptyState } from '../components.js';
import { confirmDialog } from '../dialogs.js';
import { feedback } from '../feedback.js';
import { lotOf, saveLot } from '../lot.js';
import { PAGE, moreButton } from '../more.js';
import { refresh, navigate } from '../router.js';
import { toast } from '../toast.js';

const T = screenState(() => ({ tab: '', limit: PAGE }));

const mine = (depotId) => can('depot.any') || state.session.user.depotId === depotId;
const overview = () => cached('transfers', () => {
  const o = transferOverview(db(), depot().id);
  return { ...o, incoming: parcels(o.incoming), outgoing: parcels(o.outgoing), past: parcels(o.past) };
});
const elsewhere = () => (can('levels.manage') && depot().kind !== 'central' ? cached('elsewhere', () => {
  const by = new Map();
  for (const r of usefulElsewhere(db(), depot().id)) by.set(r.depot, [...(by.get(r.depot) ?? []), r]);
  return [...by].map(([to, rows]) => ({ to, rows, units: rows.reduce((n, r) => n + r.send, 0) }));
}) : []);

const nameOf = (p) => (p.rows.length === 1 ? p.rows[0].name : `Colis de ${plural(p.rows.length, 'référence')}`);
const trip = (t) => html`<p class="tr-card__route"><span class="tr-card__rail" aria-hidden="true"></span><span>${t.fromDepotName}</span><span><span class="sr-only">vers </span>${t.toDepotName}</span></p>`;

/** Contenu d'un colis : la pièce, sa quantité et, à l'arrivée, le casier où la ranger. */
const contents = (p, { check = false } = {}) => html`<ul class="sublines">${p.rows.map((t) => {
  const loc = check ? articleLocations(db(), t.ean, t.toDepotId)[0] : null;
  return html`<li data-key="${t.id}"><span class="sublines__qty num">${fmtInt(t.qty)}</span><span class="grow">${loc ? html`<span class="pick-loc num">${locCode(loc)}</span>` : ''}<span class="sublines__name">${t.name}</span></span>
    ${check && p.rows.length > 1 ? html`<button type="button" class="icon-btn" data-action="tr.line" data-id="${t.id}" aria-label="Réceptionner seulement ${t.name}">${icon('check')}</button>` : ''}</li>`;
})}</ul>`;

function card(p, way) {
  const [t] = p.rows;
  const many = p.rows.length > 1;
  const receives = way === 'in' && can('transfer.receive') && mine(t.toDepotId);
  const cancels = way === 'out' && mine(t.fromDepotId) && (can('transfer.cancel') || p.rows.every((x) => x.operatorId === state.session.user.id));
  const place = !many && way === 'in' ? articleLocations(db(), t.ean, t.toDepotId)[0] : null;
  return html`<li class="tr-card" data-key="${p.id}">
    <div class="tr-card__top"><strong class="tr-card__name">${nameOf(p)}</strong><span class="tr-card__qty num">${fmtInt(p.units)}</span></div>
    ${trip(t)}
    ${many ? contents(p, { check: receives }) : ''}
    <p class="muted tr-card__meta">${fmtRelative(t.date)} · ${t.operator}${place ? html` · ranger en <span class="pick-loc num">${locCode(place)}</span>` : ''}</p>
    ${receives ? html`<div class="tr-card__actions"><button type="button" class="btn btn--primary btn--sm grow" data-action="tr.receive" data-id="${p.id}">${icon('check', 'i--sm')}${many ? 'Tout réceptionner' : 'Réceptionner'}</button>
      <button type="button" class="btn btn--ghost btn--sm" data-action="tr.refuse" data-id="${p.id}">Refuser</button></div>` : ''}
    ${cancels ? html`<div class="tr-card__actions"><button type="button" class="btn btn--secondary btn--sm" data-action="tr.cancel" data-id="${p.id}">Annuler ${many ? 'le colis' : 'le transfert'}</button></div>` : ''}
  </li>`;
}

const TONES = { done: 'pill--ok', refused: 'pill--zero' };
function pastRow(p) {
  const [t] = p.rows;
  const mixed = p.rows.some((x) => x.status !== t.status);
  const who = t.receivedBy ? ` · reçu par ${t.receivedBy}` : t.cancelledBy ? ` · ${t.cancelledBy}` : '';
  const row = html`<span class="row__body"><span class="row__title">${nameOf(p)}</span>
      <span class="row__meta">${t.fromDepotName} → ${t.toDepotName} · ${fmtDateTime(t.receivedDate || t.cancelledDate || t.date)}${mixed ? '' : who}</span></span>
    <span class="row__trail"><span class="row__qty num">${fmtInt(p.units)}</span><span class="pill ${mixed ? 'pill--low' : TONES[t.status] ?? ''}">${mixed ? 'Reçu en partie' : TRANSFER_STATUS[t.status]}</span></span>`;
  return p.rows.length === 1 ? html`<li class="row" data-key="${p.id}">${row}</li>`
    : html`<li data-key="${p.id}"><details class="fold"><summary class="row">${row}</summary><div class="fold__body">${contents(p)}</div></details></li>`;
}

/** Pièces en trop ici, attendues ailleurs : un colis proposé par atelier. */
function surplus() {
  const list = elsewhere();
  if (!list.length) return '';
  return html`<section class="stack" data-key="elsewhere"><header class="section-head"><h3 class="eyebrow">Utile ailleurs</h3></header>
    <p class="pad--x muted">Ces pièces dépassent votre maximum et manquent dans un autre atelier.</p>
    <ul class="tr-list">${list.map(({ to, rows, units }) => html`<li class="tr-card" data-key="to-${to.id}">
      <div class="tr-card__top"><strong class="tr-card__name">${to.name}</strong><span class="tr-card__qty num">${fmtInt(units)}</span></div>
      <ul class="sublines">${rows.slice(0, 8).map((r) => html`<li data-key="${r.article.ean}"><span class="sublines__qty num">${fmtInt(r.send)}</span><span class="grow">${r.article.name}</span><span class="muted num">${fmtInt(r.qty)} ici</span></li>`)}
        ${rows.length > 8 ? html`<li class="muted">et ${plural(rows.length - 8, 'autre référence', 'autres références')}</li>` : ''}</ul>
      <div class="tr-card__actions"><button type="button" class="btn btn--primary btn--sm" data-action="tr.prepare" data-id="${to.id}">${icon('swap', 'i--sm')}Préparer ce colis</button></div></li>`)}</ul></section>`;
}

function render(r) {
  const o = overview();
  if (r.via !== 'update') Object.assign(T, { tab: '', limit: PAGE });
  T.tab ||= o.incoming.length ? 'in' : o.outgoing.length || elsewhere().length ? 'out' : 'past';
  const items = [
    { value: 'in', label: 'À recevoir', badge: o.incoming.length || '' },
    { value: 'out', label: 'En transit' },
    { value: 'past', label: 'Historique' },
  ];
  const cards = (list, way) => html`<ul class="tr-list" data-flip>${list.map((p) => card(p, way))}</ul>`;
  const content = {
    in: () => (o.incoming.length ? cards(o.incoming, 'in') : emptyState({ icon: 'swap', title: 'Rien à recevoir', text: 'Les colis envoyés vers ce dépôt apparaîtront ici.' })),
    out: () => html`${o.outgoing.length ? cards(o.outgoing, 'out') : elsewhere().length ? '' : emptyState({ icon: 'swap', title: 'Aucun transfert en transit', text: 'Scannez les pièces à envoyer : elles partent en un seul colis.' })}${surplus()}`,
    past: () => (o.past.length ? html`<p class="pad muted">${plural(o.received30d, 'transfert reçu', 'transferts reçus')} ces 30 jours${o.avgDelayHours !== null ? ` · délai moyen ${o.avgDelayHours >= 1 ? `${o.avgDelayHours} h` : 'de moins d\'une heure'}` : ''}</p><ul class="list list--long">${o.past.slice(0, T.limit).map(pastRow)}</ul>${moreButton('tr.more', Math.min(o.past.length, T.limit), o.past.length)}` : emptyState({ icon: 'clock', title: 'Aucun historique' })),
  }[T.tab]();
  return html`<section>${pageHead({ title: 'Transferts', sub: depot().name, actions: Object.keys(db().depots).length > 1 ? html`<a class="btn btn--primary btn--sm" href="#/scan/transfer">${icon('plus', 'i--sm')}Envoyer</a>` : '' })}
    <div class="pad">${segmented({ action: 'tr.tab', value: T.tab, items, label: 'Type de transferts' })}</div>${content}</section>`;
}

export const transfersRoute = { title: 'Transferts', back: true, render };

// ── Gestes ──
const find = (id) => [...overview().incoming, ...overview().outgoing].find((p) => p.id === id);
const OPS = { receive: receiveTransfer, refuse: refuseTransfer, cancel: cancelTransfer };
/** Un colis entier ou un transfert isolé : même décision, même résultat. */
const settle = (p, verdict) => (p.batchId ? run(settleParcel, { batchId: p.batchId, verdict }) : run(OPS[verdict], { id: p.id }));

export function initTransfers() {
  actions({
    'tr.tab': (el) => { Object.assign(T, { tab: el.dataset.value, limit: PAGE }); refresh(); },
    'tr.more': () => { T.limit += PAGE; refresh(); },
    'tr.receive'(el) {
      const p = find(el.dataset.id);
      const r = settle(p, 'receive');
      feedback('ok');
      toast(p.rows.length > 1 ? `Colis réceptionné : ${plural(r.units, 'pièce')} en stock.` : `Réceptionné · stock ${fmtInt(db().stocks[depot().id][p.rows[0].ean])}`, { tone: 'ok' });
    },
    'tr.line'(el) {
      const r = run(receiveTransfer, { id: el.dataset.id });
      feedback('ok');
      toast(`${db().transfers[el.dataset.id].name} reçu · stock ${fmtInt(r.stock)}`, { tone: 'ok', key: 'tr' });
    },
    async 'tr.refuse'(el) {
      const p = find(el.dataset.id);
      if (!(await confirmDialog({ title: `Refuser ${p.rows.length > 1 ? 'ce colis' : 'ce transfert'} ?`, message: `${plural(p.units, 'pièce retourne', 'pièces retournent')} au stock de ${p.rows[0].fromDepotName}.`, confirmLabel: 'Refuser', danger: true }))) return;
      settle(p, 'refuse');
      toast('Transfert refusé : stock restitué à l\'expéditeur.');
    },
    'tr.cancel'(el) {
      const p = find(el.dataset.id);
      settle(p, 'cancel');
      feedback('ok');
      toast(`Annulé : ${plural(p.units, 'pièce revient', 'pièces reviennent')} en stock.`, { tone: 'ok', action: { label: 'Renvoyer', run() {
        run(createParcel, { toDepotId: p.rows[0].toDepotId, lines: p.rows.map((t) => ({ ean: t.ean, qty: t.qty })) });
        toast(`En route vers ${p.rows[0].toDepotName}.`, { tone: 'ok' });
      } } });
    },
    'tr.prepare'(el) {
      const { to, rows } = elsewhere().find((x) => x.to.id === el.dataset.id);
      const was = lotOf('transfer');
      saveLot('transfer', { lines: rows.slice(0, LIMITS.batchLines).map((r) => ({ ean: r.article.ean, qty: r.send })), reason: '', toDepotId: to.id });
      prefs.set('scanLot', true);
      navigate('scan/transfer');
      if (was.lines.length) toast('Votre liste précédente a été remplacée.', { action: { label: 'Rétablir', run: () => { saveLot('transfer', was); refresh(); } } });
    },
  });
}

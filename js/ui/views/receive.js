// Réception guidée par le scan, commune aux livraisons de l'entrepôt (atelier) et aux livraisons fournisseurs (entrepôt
// central) : la pièce scannée s'affiche en grand avec la quantité annoncée et sa place ; les écarts sont signalés avant de
// valider ; à la fin, où ranger chaque pièce.
import { html, fmtInt, fmtRelative, plural } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { db, depot, can, run, screenState } from '../state.js';
import { articleLocations, locCode } from '../../core/queries.js';
import { orderLabel, atelierOrders } from '../../core/planning.js';
import { receiveOrder, receivePurchase } from '../../core/ops-orders.js';
import { pageHead, emptyState, terminus } from '../components.js';
import { confirmDialog } from '../dialogs.js';
import { navigate, refresh } from '../router.js';
import { toast } from '../toast.js';
import { feedback } from '../feedback.js';
import { listenWedge } from '../codebar.js';
import { openCheck, closeCheck, forgetCheck, checkStatus, checkView, checkCode } from '../checklist.js';
import { presetLabels } from './labels.js';

const R = screenState(() => ({ id: null, done: null })); // `done` : livraison qui vient d'être rangée au stock { units, gaps, rest, lines }
let stopWedge = null;
const walk = new Intl.Collator('fr', { numeric: true });

const order = () => db().orders[R.id];
const expected = (o, l) => (o.kind === 'supplier' ? Math.max(0, l.qty - (l.received ?? 0)) : l.shipped ?? 0);
const waiting = (o) => Boolean(o) && ((o.kind === 'internal' && o.status === 'shipped') || (o.kind === 'supplier' && (o.status === 'sent' || o.status === 'partial')));
const placeOf = (ean) => articleLocations(db(), ean, depot().id)[0] ?? null;
const fromOf = (o) => (o.kind === 'supplier' ? db().suppliers[o.supplierId]?.name ?? o.supplierName : db().depots[o.sourceId]?.name) ?? '—';

const CONF = {
  stay: true,
  lines() {
    const o = order();
    return o.lines.filter((l) => o.kind !== 'supplier' || expected(o, l) > 0).map((l) => {
      const want = expected(o, l);
      return { ean: l.ean, name: l.name, loc: placeOf(l.ean), want, propose: want, max: Infinity, note: `${fmtInt(want)} ${o.kind === 'supplier' ? 'à recevoir' : want > 1 ? 'annoncées' : 'annoncée'}`,
        gap: (q) => (q === want ? '' : q < want ? `Manque ${fmtInt(want - q)}` : `${fmtInt(q - want)} de plus qu'annoncé`) };
    });
  },
  words: { ask: 'Quantité reçue', ok: 'Conforme', none: 'Rien reçu', all: 'Tout est contrôlé', next: 'À contrôler', past: 'Contrôlé', scan: 'Scanner la pièce reçue' },
};

/** Livraison au stock : ce qu'il reste à faire de ces pièces. */
function arrived(o) {
  const { units, gaps, rest, lines } = R.done;
  const next = o.kind === 'internal' ? atelierOrders(db(), depot().id).toReceive[0] : null;
  const store = lines.map((l) => { const at = placeOf(l.ean); return { ...l, code: at ? locCode(at) : '' }; }).sort((a, b) => Number(!a.code) - Number(!b.code) || walk.compare(a.code, b.code) || walk.compare(a.name, b.name));
  return html`<section>${terminus({
    title: 'Livraison reçue', from: fromOf(o), to: depot().name,
    text: `${plural(units, 'pièce ajoutée au stock', 'pièces ajoutées au stock')}.${gaps ? ` ${plural(gaps, 'écart signalé', 'écarts signalés')} à l'entrepôt.` : ''}${rest ? ' Le reste reste attendu.' : ''}`,
    actions: html`${next ? html`<button type="button" class="btn btn--primary btn--block" data-action="recv.following" data-id="${next.id}">${icon('inbox')}Livraison suivante · ${orderLabel(next)}</button>` : ''}
      ${can('labels') && units ? html`<button type="button" class="btn btn--secondary btn--block" data-action="recv.labels">${icon('tag')}Étiqueter ces pièces (${fmtInt(units)})</button>` : ''}
      <a class="btn btn--ghost btn--block" href="#/${o.kind === 'supplier' ? 'purchases' : 'orders'}">Toutes les commandes</a>` })}
    ${units ? html`<header class="section-head"><h3 class="eyebrow">À ranger</h3></header><ul class="list list--long">${store.filter((l) => l.qty).map((l) => html`<li data-key="${l.ean}"><button type="button" class="row row--compact" data-action="article.open" data-ean="${l.ean}">
      <span class="pick-loc num">${l.code || '—'}</span><span class="row__body"><span class="row__title">${l.name}</span>${l.code ? '' : html`<span class="row__meta">Aucun emplacement : touchez pour en donner un</span>`}</span><span class="row__qty num">${fmtInt(l.qty)}</span></button></li>`)}</ul>` : ''}</section>`;
}

function render(r) {
  const id = r.rest[0];
  if (R.id !== id) Object.assign(R, { id, done: null });
  const o = order();
  if (R.done && o) return arrived(o);
  if (!waiting(o)) return html`<section>${pageHead({ title: 'Livraison introuvable' })}${emptyState({ icon: 'inbox', title: o ? 'Cette commande n\'attend pas de réception' : 'Commande introuvable', text: 'Elle a peut-être déjà été réceptionnée sur un autre appareil.', action: html`<a class="btn btn--secondary btn--sm" href="#/${r.name === 'preceive' ? 'purchases' : 'orders'}">Voir les commandes</a>` })}</section>`;
  const when = o.kind === 'supplier' ? `commandée ${fmtRelative(o.sentAt)}` : `expédiée ${fmtRelative(o.shippedAt)}${o.shippedBy ? ` par ${o.shippedBy}` : ''}`;
  openCheck(o.id, CONF);
  const s = checkStatus();
  return html`<section class="tour">${pageHead({ title: orderLabel(o), sub: `${fromOf(o)} · ${when}` })}${checkView(s)}
    <div class="sticky-action"><button type="button" class="btn ${s.left ? 'btn--secondary' : 'btn--primary'} btn--block" data-action="recv.validate" data-testid="recv-validate">${icon('inbox')}Valider la réception · ${plural(s.units, 'pièce')}</button></div></section>`;
}

export const receiveRoute = {
  title: 'Réception', back: true, nav: null, awake: true, render,
  mount() { stopWedge?.(); stopWedge = listenWedge((code) => { if (waiting(order())) checkCode(code); }); },
  unmount() { stopWedge?.(); stopWedge = null; R.id = null; closeCheck(); },
};

export function initReceive() {
  actions({
    async 'recv.validate'() {
      const o = order(), s = checkStatus();
      const gaps = s.rows.filter((l) => l.qty !== l.want);
      if (o.kind === 'supplier' && !s.units) { toast('Saisissez au moins une quantité reçue.', { tone: 'error' }); return; }
      if (s.left || gaps.length) {
        const message = [
          s.left ? `${plural(s.left, 'ligne non contrôlée', 'lignes non contrôlées')} : ${s.left > 1 ? 'elles seront reçues telles qu\'annoncées' : 'elle sera reçue telle qu\'annoncée'}.` : '',
          gaps.length ? `${plural(gaps.length, 'écart')} : ${gaps.slice(0, 3).map((l) => `${l.name} ${fmtInt(l.qty)}/${fmtInt(l.want)}`).join(', ')}${gaps.length > 3 ? '…' : ''}.` : '',
          o.kind === 'supplier' && gaps.some((l) => l.qty < l.want) ? 'Le reste restera attendu.' : '',
        ].filter(Boolean).join(' ');
        if (!(await confirmDialog({ title: `Valider ${plural(s.units, 'pièce')} ?`, message, confirmLabel: 'Valider la réception' }))) return;
      }
      const lines = s.rows.map((l) => ({ ean: l.ean, qty: l.qty }));
      const r = run(o.kind === 'supplier' ? receivePurchase : receiveOrder, { id: o.id, lines });
      R.done = { units: r.units, gaps: o.kind === 'supplier' ? 0 : r.gaps, rest: o.kind === 'supplier' && !r.complete, lines: s.rows.map((l) => ({ ean: l.ean, name: l.name, qty: l.qty })) };
      forgetCheck(o.id);
      feedback('ok');
      refresh();
      window.scrollTo({ top: 0 });
    },
    'recv.labels': () => presetLabels(R.done.lines.map((l) => ({ ean: l.ean, copies: l.qty }))),
    'recv.following': (el) => navigate(`receive/${el.dataset.id}`, { replace: true }),
  });
}

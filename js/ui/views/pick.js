// Préparation d'une commande d'atelier à l'entrepôt central : prise en charge (personne d'autre ne la prépare en même
// temps), pièces dans l'ordre des emplacements, la suivante en grand ; quantités limitées au stock disponible, expédition
// avec reliquat automatique, puis la commande suivante.
import { html, fmtInt, fmtRelative, plural } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { state, db, can, run, screenState } from '../state.js';
import { locCode } from '../../core/queries.js';
import { pickList, orderLabel, centralQueue } from '../../core/planning.js';
import { claimOrder, releaseOrder, shipOrder, cancelOrder } from '../../core/ops-orders.js';
import { pageHead, emptyState, terminus } from '../components.js';
import { confirmDialog, promptDialog } from '../dialogs.js';
import { navigate, refresh } from '../router.js';
import { toast } from '../toast.js';
import { feedback } from '../feedback.js';
import { listenWedge } from '../codebar.js';
import { openCheck, closeCheck, forgetCheck, checkStatus, checkView, checkCode } from '../checklist.js';

const P = screenState(() => ({ id: null, backorder: true, gone: null })); // `gone` : commande qui vient de partir
let stopWedge = null;

const order = () => db().orders[P.id];
const mine = (o) => o?.status === 'picking' && o.pickedBy === state.session.user.name;

const CONF = {
  lines: () => pickList(db(), order()).map((l) => {
    const max = Math.min(l.qty, l.avail);
    return { ean: l.ean, name: l.name, loc: l.loc, want: l.qty, propose: max, max, note: `${fmtInt(l.qty)} ${l.qty > 1 ? 'demandées' : 'demandée'} · ${fmtInt(l.avail)} en stock`,
      gap: (q) => (q >= l.qty ? '' : `${l.short && q === l.avail ? `${l.avail ? 'Rupture partielle' : 'Rupture'} : ` : ''}${fmtInt(l.qty - q)} en moins`) };
  }),
  words: { ask: 'Quantité prise', ok: 'Pris', none: 'Passer', all: 'Tout est pris', next: 'Ensuite', past: 'Déjà pris', scan: 'Scanner la pièce prise' },
};

/** La commande est partie : bon de livraison, puis la suivante. */
function departed(o) {
  const next = centralQueue(db(), o.sourceId).toPrepare[0];
  const back = db().orders[P.gone.backorderId];
  return html`<section>${terminus({
    title: `${orderLabel(o)} est partie`, from: db().depots[o.sourceId]?.name, to: db().depots[o.depotId]?.name ?? '—', at: 0.55,
    text: `${plural(P.gone.units, 'pièce')} en route.${back ? ` Le reste est noté en reliquat (${orderLabel(back)}).` : ''}`,
    actions: html`${next ? html`<button type="button" class="btn btn--primary btn--block" data-action="pick.following" data-id="${next.id}">${icon('box')}Préparer la suivante · ${orderLabel(next)}</button>` : ''}
      <button type="button" class="btn btn--secondary btn--block" data-action="orders.slip" data-id="${o.id}">${icon('printer')}Imprimer le bon de livraison</button>
      <a class="btn btn--ghost btn--block" href="#/orders">Toutes les commandes</a>` })}</section>`;
}

function render(r) {
  const id = r.rest[0];
  if (P.id !== id) Object.assign(P, { id, backorder: true, gone: null });
  const o = order();
  if (P.gone && o) return departed(o);
  if (!o || o.kind !== 'internal' || !(o.status === 'submitted' || o.status === 'picking')) {
    return html`<section>${pageHead({ title: 'Commande indisponible' })}${emptyState({ icon: 'box', title: o ? 'Cette commande n\'est plus à préparer' : 'Commande introuvable', text: 'Elle a peut-être été expédiée ou annulée depuis un autre appareil.', action: html`<a class="btn btn--secondary btn--sm" href="#/orders">Voir les commandes</a>` })}</section>`;
  }
  const head = pageHead({ title: `${orderLabel(o)} · ${db().depots[o.depotId]?.name ?? '—'}`, sub: `Envoyée ${fmtRelative(o.submittedAt)}${o.submittedBy ? ` par ${o.submittedBy}` : ''}` });
  const note = o.note ? html`<p class="banner banner--info">${icon('info', 'i--sm')}<span class="banner__text">${o.note}</span></p>` : '';
  if (!mine(o)) {
    return html`<section>${head}${note}
      <div class="banner banner--info">${icon('info', 'i--sm')}<span class="banner__text">${o.pickedBy ? `En préparation par ${o.pickedBy}.` : 'Cette commande attend d\'être préparée.'}</span></div>
      ${can('order.manage') || !o.pickedBy ? html`<div class="pad"><button type="button" class="btn btn--secondary btn--block" data-action="pick.takeover">${o.pickedBy ? 'Reprendre la préparation' : 'Préparer'}</button></div>` : ''}
      <ul class="list">${pickList(db(), o).map((l) => html`<li class="row row--compact"><span class="pick-loc num">${l.loc ? locCode(l.loc) : '—'}</span><span class="row__body"><span class="row__title">${l.name}</span></span><span class="row__qty num">${fmtInt(l.qty)}</span></li>`)}</ul></section>`;
  }
  openCheck(o.id, CONF);
  const s = checkStatus();
  const missing = s.rows.some((l) => l.qty < l.want), empty = CONF.lines().every((l) => !l.max);
  return html`<section class="tour">${head}${note}${checkView(s)}
    <div class="pad stack">
      ${!s.units ? html`<p class="banner banner--info" role="status">${icon('info', 'i--sm')}<span class="banner__text">${empty ? `Aucune pièce de cette commande n'est en stock : libérez-la pour plus tard${can('order.manage') ? ', ou refusez-la avec un motif' : ' et prévenez un responsable'}.` : 'Saisissez ou scannez les quantités prises pour pouvoir expédier.'}</span></p>` : ''}
      ${missing ? html`<label class="check"><input type="checkbox" data-change="pick.backorder" ${P.backorder ? 'checked' : ''}><span>Garder ce qui manque en reliquat <span class="muted">(une commande de plus, rien à ressaisir)</span></span></label>` : ''}
      <div class="flex flex--wrap">
        <button type="button" class="btn btn--ghost btn--sm" data-action="pick.release">Libérer la commande</button>
        ${can('order.manage') ? html`<button type="button" class="btn btn--ghost btn--sm text-red" data-action="pick.refuse">Refuser…</button>` : ''}</div>
    </div>
    <div class="sticky-action"><button type="button" class="btn ${s.left ? 'btn--secondary' : 'btn--primary'} btn--block" data-action="pick.ship" data-testid="pick-ship" ${s.units ? '' : 'disabled'}>${icon('truck')}Expédier · ${plural(s.units, 'pièce')}</button></div></section>`;
}

export const pickRoute = {
  title: 'Préparation', back: true, nav: null, perm: 'order.fulfil', awake: true, render,
  mount(root, r) {
    stopWedge?.();
    stopWedge = listenWedge((code) => { if (mine(order())) checkCode(code); });
    if (r.via === 'update' || order()?.status !== 'submitted') return;
    try { run(claimOrder, { id: P.id }); } catch (e) { if (!e.isOpError) throw e; toast(e.message, { tone: 'error' }); }
  },
  unmount() { stopWedge?.(); stopWedge = null; P.id = null; closeCheck(); },
};

export function initPick() {
  actions({
    'pick.backorder': (el) => { P.backorder = el.checked; },
    'pick.takeover'() {
      if (order().status === 'picking') run(releaseOrder, { id: P.id });
      run(claimOrder, { id: P.id });
    },
    'pick.release'() {
      run(releaseOrder, { id: P.id });
      forgetCheck(P.id);
      toast('Commande remise dans la file « À préparer ».');
      navigate('orders');
    },
    async 'pick.refuse'() {
      const reason = await promptDialog({ title: 'Refuser la commande', label: 'Motif (affiché à l\'atelier)', confirmLabel: 'Refuser', validate: (v) => (v.trim() ? '' : 'Le motif est obligatoire.') });
      if (!reason) return;
      run(cancelOrder, { id: P.id, reason });
      forgetCheck(P.id);
      toast('Commande refusée : l\'atelier est informé.');
      navigate('orders');
    },
    // Tout est pointé et complet : on expédie. Sinon, une seule question, qui dit ce qui cloche.
    async 'pick.ship'() {
      const o = order(), s = checkStatus();
      const short = s.rows.filter((l) => l.qty < l.want).length;
      const unseen = s.rows.filter((l) => l.qty > 0 && !l.done).length;
      if (short || unseen) {
        const message = [
          short ? `${plural(short, 'ligne incomplète', 'lignes incomplètes')} : ${P.backorder ? 'un reliquat sera créé.' : 'le reste ne sera pas livré.'}` : '',
          unseen ? `${plural(unseen, 'ligne non pointée', 'lignes non pointées')}.` : '',
        ].filter(Boolean).join(' ');
        if (!(await confirmDialog({ title: `Expédier ${plural(s.units, 'pièce')} à ${db().depots[o.depotId]?.name} ?`, message, confirmLabel: 'Expédier' }))) return;
      }
      P.gone = run(shipOrder, { id: o.id, lines: s.rows.map((l) => ({ ean: l.ean, qty: l.qty })), backorder: P.backorder });
      forgetCheck(o.id);
      feedback('ok');
      refresh();
      window.scrollTo({ top: 0 });
    },
    'pick.following': (el) => navigate(`pick/${el.dataset.id}`, { replace: true }),
  });
}

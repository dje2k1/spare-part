// Rapport périodique (hebdomadaire par défaut) : consommation, valeur, commandes (taux de service, délai,
// écarts), ruptures ; détail par atelier pour l'entrepôt central. Imprimable et exportable.
import { html, fmtInt, fmtEur, fmtSpan, plural } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { db, depot, screenState } from '../state.js';
import { weeklyReport } from '../../core/planning.js';
import { pageHead, segmented, kpi, bars } from '../components.js';
import { printDocument } from '../print.js';
import { exportTable, exportLabel, depotTag } from '../export.js';
import { refresh } from '../router.js';
import { alone } from '../buying.js';
import { isWide } from '../wide.js';

const RP = screenState(() => ({ days: 7 }));
const pct = (v) => (v === null ? '—' : `${v} %`);

function render() {
  const r = weeklyReport(db(), depot().id, new Date(), { days: RP.days });
  const period = segmented({ action: 'rp.days', value: String(RP.days), label: 'Période', items: [{ value: '7', label: '7 jours' }, { value: '30', label: '30 jours' }] });
  return html`<section>
    ${pageHead({ title: RP.days === 7 ? 'Rapport hebdomadaire' : `Rapport ${RP.days} jours`, sub: html`${depot().name}, <span class="nowrap">${fmtSpan(r.from, r.to)}</span>`,
      actions: html`${isWide() ? period : ''}<button type="button" class="btn btn--secondary btn--sm" data-action="rp.print">${icon('printer', 'i--sm')}Imprimer</button>` })}
    ${isWide() ? '' : html`<div class="pad pad--tight">${period}</div>`}
    <div class="kpis">
      ${kpi({ label: 'Pièces sorties', value: fmtInt(r.outUnits), sub: fmtEur(r.outValue) })}
      ${kpi({ label: 'Pièces entrées', value: fmtInt(r.inUnits) })}
      ${alone() ? '' : html`${kpi({ label: 'Taux de service', value: pct(r.orders.serviceRate), tone: r.orders.serviceRate === null ? '' : r.orders.serviceRate >= 95 ? 'green' : r.orders.serviceRate >= 85 ? 'amber' : 'red', sub: 'quantités expédiées / demandées' })}
      ${kpi({ label: 'Délai moyen', value: r.orders.avgLeadDays === null ? '—' : `${String(r.orders.avgLeadDays).replace('.', ',')} j`, sub: 'envoi → réception' })}
      ${kpi({ label: 'Réceptions avec écart', value: fmtInt(r.orders.gaps), tone: r.orders.gaps ? 'amber' : 'green' })}`}
      ${r.purchases ? html`${kpi({ label: 'Achats reçus', value: fmtEur(r.purchases.value), sub: `${plural(r.purchases.units, 'pièce')} · ${plural(r.purchases.orders, 'commande')}` })}
      ${kpi({ label: 'Délai des fournisseurs', value: r.purchases.avgLeadDays === null ? '—' : `${String(r.purchases.avgLeadDays).replace('.', ',')} j`, sub: r.purchases.late ? `${plural(r.purchases.late, 'livraison')} en retard` : 'aucun retard' })}` : ''}
      ${kpi({ label: 'Valeur du stock', value: fmtEur(r.stock.value), sub: `${plural(r.stock.alerts, 'alerte')} · ${plural(r.stock.zeros, 'rupture')}`, tone: 'blue' })}
    </div>
    <section class="card dash-card"><h3 class="card__title">${alone() ? 'Corrections' : 'Commandes'}</h3>
      <p class="muted">${alone() ? '' : `${plural(r.orders.shipped, 'expédiée')} · ${plural(r.orders.received, 'reçue')} · `}${plural(r.corrections, 'correction')} de stock</p></section>
    ${r.perAtelier.length ? html`<section class="card dash-card"><h3 class="card__title">Par atelier</h3>
      <ul class="plain-list">${r.perAtelier.map((x) => html`<li><span>${x.depot.name}</span><strong class="num">${fmtInt(x.orders)} cmd · ${fmtInt(x.units)} pièces</strong></li>`)}</ul></section>` : ''}
    <section class="card dash-card"><header class="flex flex--between"><h3 class="card__title">Plus fortes consommations</h3><button type="button" class="btn btn--text" data-action="rp.export">${exportLabel()}</button></header>
      ${r.top.length ? bars(r.top.map((t) => ({ id: t.ean, action: db().articles[t.ean] ? 'article.open' : '', label: t.name, value: t.units, text: fmtInt(t.units) }))) : html`<p class="muted">Aucune sortie sur la période.</p>`}</section>
  </section>`;
}

export const reportsRoute = { title: 'Rapport', back: true, perm: 'reports', render };

export function initReports() {
  actions({
    'rp.days': (el) => { RP.days = Number(el.dataset.value); refresh(); },
    'rp.print'() {
      const r = weeklyReport(db(), depot().id, new Date(), { days: RP.days });
      printDocument({
        title: `Rapport ${RP.days} jours`, subtitle: depot().name,
        meta: `sorties ${fmtInt(r.outUnits)} (${fmtEur(r.outValue)}) · taux de service ${pct(r.orders.serviceRate)} · délai moyen ${r.orders.avgLeadDays ?? '—'} j · écarts ${r.orders.gaps}`,
        columns: [{ label: 'EAN' }, { label: 'Pièce' }, { label: 'Unités sorties', num: true }, { label: 'Valeur', num: true }],
        rows: r.top.map((t) => [t.ean, t.name, t.units, fmtEur(t.value, true)]),
        notes: `Valeur du stock ${fmtEur(r.stock.value)} · ${plural(r.stock.alerts, 'alerte')} · ${plural(r.stock.zeros, 'rupture')}.${r.perAtelier.length ? ` Par atelier : ${r.perAtelier.map((x) => `${x.depot.name} ${x.orders} cmd / ${x.units} pièces`).join(' ; ')}.` : ''}`,
      });
    },
    'rp.export': () => exportTable(`rapport-${RP.days}j-${depotTag()}`, [
      { label: 'EAN', get: (t) => t.ean }, { label: 'Pièce', get: (t) => t.name }, { label: 'Unités sorties', get: (t) => t.units }, { label: 'Valeur', get: (t) => Math.round(t.value * 100) / 100 },
    ], weeklyReport(db(), depot().id, new Date(), { days: RP.days }).top, `${RP.days} jours`),
  });
}

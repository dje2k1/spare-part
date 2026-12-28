// Plan des emplacements : racks → allées × étagères, avec l'état de chaque case (vide, rempli, alerte, épuisé).
import { html, fmtInt, plural } from '../../lib/text.js';
import { icon, actions, cssVars } from '../dom.js';
import { db, depot, can } from '../state.js';
import { planModel, articlesAt, locCode, levelOf, stockStatus, depotPlaces } from '../../core/queries.js';
import { pageHead, kpi, emptyState, articleRow } from '../components.js';
import { openSheet } from '../dialogs.js';
import { printLabels } from '../print.js';
import { asksSite, siteSelect } from '../site.js';

const HALF = 5; // au-delà de cinq cases de large, un rack prend toute la largeur d'un grand écran
const STATE_LABEL = { ok: 'Rempli', alert: 'Alerte', zero: 'Épuisé', empty: 'Vide' };

function render() {
  const d = depot();
  const m = planModel(db(), d.id);
  const rate = m.total ? Math.round((m.occupied / m.total) * 100) : 0;
  return html`
    <section>
      ${pageHead({ title: 'Emplacements', sub: d.name,
        actions: m.total && can('labels') ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="plan.labels">${icon('printer', 'i--sm')}Étiquettes</button>` : '' })}
      ${asksSite() ? html`<div class="pad">${siteSelect()}</div>` : ''}
      ${m.total ? html`
        <div class="kpis kpis--3">${kpi({ label: 'Emplacements', value: fmtInt(m.total) })}${kpi({ label: 'Occupés', value: `${fmtInt(m.occupied)}`, sub: `${rate} %` })}${kpi({ label: 'Avec alerte', value: fmtInt(m.alerts), tone: m.alerts ? 'amber' : 'green' })}</div>
        <ul class="legend pad" aria-label="Légende">${['ok', 'alert', 'zero', 'empty'].map((s) => html`<li><i class="legend__dot legend__dot--${s}"></i>${STATE_LABEL[s]}</li>`)}</ul>
        <div class="racks">${m.racks.map((rack) => html`
          <section class="rack ${rack.columns.length > HALF ? 'rack--long' : ''}" style="${cssVars({ rows: rack.rows.length })}" aria-label="Rack ${rack.name}">
            <header class="rack__head"><h3>Rack ${rack.name}</h3><span class="muted">${plural(rack.occupied, 'case')} occupée${rack.occupied > 1 ? 's' : ''} sur ${rack.total}</span></header>
            <div class="rack__scroll"><div class="rack__grid" role="table">
              <div class="rack__row rack__row--head" role="row"><span class="rack__aisle"></span>${rack.columns.map((c) => html`<span class="rack__colhead" role="columnheader">${c}</span>`)}</div>
              ${rack.rows.map((row) => html`<div class="rack__row" role="row"><span class="rack__aisle" role="rowheader">${row.aisle}</span>
                ${row.cells.map((c) => (c ? html`<button type="button" role="cell" class="cell cell--${c.state}" data-action="plan.cell" data-id="${c.loc.id}" aria-label="${locCode(c.loc)} : ${STATE_LABEL[c.state]}, ${c.units} unités">
                  <span class="cell__units num">${fmtInt(c.units)}</span><span class="cell__refs">${c.refs ? plural(c.refs, 'réf.', 'réf.') : '—'}${c.alerts ? html` ${icon('alert', 'i--sm')}` : ''}</span></button>` : html`<span class="cell cell--none" role="cell" aria-hidden="true"></span>`))}</div>`)}
            </div></div>
          </section>`)}</div>`
        : emptyState({ icon: 'map', title: 'Aucun emplacement', text: 'Un rack entier se crée en une fois. Un emplacement saisi en recevant une pièce est ajouté tout seul.',
          action: can('location.edit') ? html`<a class="btn btn--secondary btn--sm" href="#/admin?s=locations">Créer des emplacements</a>` : '' })}
    </section>`;
}

export const planRoute = { title: 'Plan', back: true, render };

/** Contenu d'un emplacement, dans une feuille (plan, recherche). */
export function openPlace(id) {
  const loc = db().locations[id];
  if (!loc) return;
  const list = articlesAt(db(), loc.depotId, id);
  const code = locCode(loc);
  openSheet({
    title: code,
    body: html`
      <p class="muted">${loc.desc || 'Pas de description'} · ${db().depots[loc.depotId].name}</p>
      ${list.length ? html`<div class="list sheet-sec">${list.map(({ article, qty }) => { const { min } = levelOf(db(), loc.depotId, article); return articleRow({ article, qty, min, status: stockStatus(min, qty), locs: [loc] }); })}</div>`
        : emptyState({ icon: 'box', title: 'Case vide', text: 'Aucune pièce n\'est rangée ici.' })}
      ${can('labels') ? html`<button type="button" class="btn btn--secondary btn--block sheet-sec" data-action="plan.label" data-id="${id}">${icon('qr')}Imprimer l'étiquette QR</button>` : ''}`,
  });
}

export function initPlan() {
  actions({
    'plan.cell': (el) => openPlace(el.dataset.id),
    'plan.label': (el) => { const l = db().locations[el.dataset.id]; printLabels([{ kind: 'location', loc: l, depot: db().depots[l.depotId] }]); },
    'plan.labels': () => {
      const d = depot();
      printLabels(depotPlaces(db(), d.id).map((loc) => ({ kind: 'location', loc, depot: d })));
    },
  });
}

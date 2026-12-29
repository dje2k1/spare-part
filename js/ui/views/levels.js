// Seuils intelligents (responsables) : pour chaque pièce consommée dans le dépôt, le seuil et le maximum
// actuels face à ceux calculés sur la consommation réelle, le délai de réapprovisionnement et le niveau
// de service. Ce qui mérite d'être changé est déjà coché : un appui l'applique, un autre l'annule.
// Calcul détaillé dans core/planning.js (proposeLevel).
import { html, fmtInt, plural } from '../../lib/text.js';
import { $, icon, actions } from '../dom.js';
import { PAGE, moreButton } from '../more.js';
import { db, depot, run, cached, screenState } from '../state.js';
import { levelProposals, measuredLeadDays } from '../../core/planning.js';
import { setLevels } from '../../core/ops-orders.js';
import { pageHead, segmented, emptyState } from '../components.js';
import { doneWithUndo } from '../quick.js';
import { direct } from '../buying.js';
import { refresh } from '../router.js';

const V = screenState(() => ({ filter: 'changed', q: '', picks: new Map(), depotId: null, limit: PAGE })); // `picks` : cases touchées (sinon : cochée si le seuil change)
const CONF = { high: ['pill--ok', 'Fiable'], medium: ['pill--info', 'Correct'], low: ['pill--low', 'Peu de données'] };
const fmtRate = (r) => (r >= 10 ? fmtInt(Math.round(r)) : r.toLocaleString('fr-FR', { maximumFractionDigits: 1 }));
const fmtDays = (d) => (Number.isFinite(d) ? `${fmtInt(Math.floor(d))} j` : '—');

const proposals = (opt) => cached(`levels|${JSON.stringify(opt)}`, () => levelProposals(db(), depot().id, new Date(), opt));
const rows = () => proposals({ changedOnly: V.filter === 'changed', q: V.q });
const picked = (r) => V.picks.get(r.article.ean) ?? (r.significant && r.proposed.confidence !== 'low');
const chosen = () => proposals({}).filter((r) => picked(r) && !same(r));
const same = (r) => r.current.min === r.proposed.min && r.current.max === r.proposed.max;

function list() {
  const r = rows();
  if (!r.length && V.q) return emptyState({ icon: 'search', title: 'Aucune pièce trouvée', text: V.filter === 'changed' ? 'Aucun seuil à revoir à ce nom. Cherchez aussi dans « Toutes les pièces ».' : 'Seules les pièces déjà sorties du stock ont une proposition.' });
  if (!r.length) return emptyState({ icon: 'check', title: V.filter === 'changed' ? 'Aucun seuil à revoir' : 'Aucune consommation observée', text: V.filter === 'changed' ? 'Les seuils actuels correspondent à la consommation réelle.' : 'Les propositions apparaissent dès que des pièces sortent du stock.' });
  return html`<ul class="list levels list--long" data-flip>${r.slice(0, V.limit).map((x) => {
    const sel = picked(x);
    const [cls, label] = CONF[x.proposed.confidence] ?? ['', ''];
    return html`<li class="row levels__row ${sel ? 'is-selected' : ''}" data-key="${x.article.ean}">
      <label class="levels__pick"><input type="checkbox" data-change="lv.toggle" data-ean="${x.article.ean}" ${sel ? 'checked' : ''} aria-label="Sélectionner ${x.article.name}"></label>
      <span class="row__body">
        <button type="button" class="linklike row__title" data-action="article.open" data-ean="${x.article.ean}">${x.article.name}</button>
        <span class="row__meta">Conso ≈ ${fmtRate(x.proposed.avgDaily)}/j · stock ${fmtInt(x.qty)} (≈ ${fmtDays(x.daysLeft)}) · délai ${fmtRate(x.proposed.lead)} j ${label ? html`<span class="pill ${cls}">${label}</span>` : ''}</span>
        <span class="levels__vals num"><span class="muted">${fmtInt(x.current.min)}–${fmtInt(x.current.max)}</span> ${icon('chevron', 'i--sm')} <strong class="${x.trend === 'up' ? 'text-amber' : x.trend === 'down' ? 'text-green' : ''}">${fmtInt(x.proposed.min)}–${fmtInt(x.proposed.max)}</strong>
          ${x.current.source === 'article' ? html`<span class="muted levels__src">(seuil de la fiche)</span>` : ''}</span>
      </span></li>`;
  })}</ul>${moreButton('lv.more', V.limit, r.length)}`;
}

function render() {
  const d = depot();
  if (V.depotId !== d.id) { V.depotId = d.id; V.picks = new Map(); }
  const s = db().meta.settings;
  const lead = direct() ? `délai fournisseur (fiche fournisseur, sinon ${s.leadDaysSupplier} j)` : `délai de livraison de l'entrepôt (${measuredLeadDays(db(), d.id) ?? s.leadDaysInternal} j${measuredLeadDays(db(), d.id) ? ', mesuré' : ', réglage'})`;
  const changed = proposals({ changedOnly: true, q: '' }).length, n = chosen().length;
  const shown = rows();
  return html`<section>
    ${pageHead({ title: 'Seuils intelligents', sub: d.name })}
    <div class="pad stack">
      <details class="explain"><summary>${icon('info', 'i--sm')} Comment sont calculés les seuils ?</summary>
        <p><strong>Seuil</strong> = consommation pendant le ${lead} + stock de sécurité (niveau de service ${s.serviceLevel} % sur la variabilité de la consommation).</p>
        <p><strong>Maximum</strong> = seuil + ${d.kind === 'central' ? s.coverDaysCentral : s.coverDaysAtelier} jours de consommation, arrondi au conditionnement. Consommation observée sur les 13 dernières semaines.</p>
        <p class="muted">Réglages modifiables par un administrateur (Administration → Réglages).</p></details>
      ${segmented({ action: 'lv.filter', value: V.filter, label: 'Filtre', items: [{ value: 'changed', label: 'À revoir', badge: changed || '' }, { value: 'all', label: 'Toutes les pièces' }] })}
      <div class="searchbar searchbar--flat">${icon('search')}<input class="input" type="search" placeholder="Rechercher une pièce" value="${V.q}" aria-label="Rechercher une pièce" data-input="lv.search"></div>
    </div>
    ${shown.length > 1 ? html`<label class="levels__all"><span class="levels__pick"><input type="checkbox" id="levels-all" data-change="lv.all" ${shown.every(picked) ? 'checked' : ''}></span><span>Tout cocher</span><span class="muted num">${plural(shown.length, 'pièce')}</span></label>` : ''}
    ${list()}
    ${n ? html`<div class="sticky-action"><button type="button" class="btn btn--primary btn--block" id="levels-apply" data-action="lv.apply">${icon('check')}<span>Appliquer ${plural(n, 'seuil')}</span></button></div>` : ''}
  </section>`;
}

/** La case du haut a trois états : tout, rien, ou une partie (un trait), que seul le script peut poser. */
const mount = () => { const all = $('#levels-all'); if (all) all.indeterminate = !all.checked && rows().some(picked); };

export const levelsRoute = { title: 'Seuils intelligents', back: true, perm: 'levels.manage', render, mount };

export function initLevels() {
  let timer = null;
  actions({
    'lv.filter': (el) => { V.filter = el.dataset.value; V.limit = PAGE; refresh(); },
    'lv.more': () => { V.limit += PAGE; refresh(); },
    'lv.search': (el) => { clearTimeout(timer); timer = setTimeout(() => { V.q = el.value.trim(); V.limit = PAGE; refresh(); }, 150); },
    'lv.toggle': (el) => { V.picks.set(el.dataset.ean, el.checked); refresh(); },
    'lv.all': (el) => { for (const r of rows()) V.picks.set(r.article.ean, el.checked); refresh(); },
    'lv.apply'() {
      const list = chosen(), depotId = depot().id;
      if (!list.length) return;
      // Pour revenir en arrière : le seuil propre au dépôt s'il existait, sinon celui de la fiche
      const before = list.map((r) => (r.current.source === 'article' ? { ean: r.article.ean, reset: true } : { ean: r.article.ean, min: r.current.min, max: r.current.max }));
      run(setLevels, { depotId, items: list.map((r) => ({ ean: r.article.ean, min: r.proposed.min, max: r.proposed.max })) });
      V.picks.clear();
      doneWithUndo(`${plural(list.length, 'seuil mis à jour', 'seuils mis à jour')}.`, () => run(setLevels, { depotId, items: before }), { after: 'Seuils précédents rétablis.' });
    },
  });
}

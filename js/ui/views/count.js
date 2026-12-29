// Comptage du jour : quelques pièces à vérifier, une par une, dans l'ordre des emplacements. Un appui si le stock est
// juste ; sinon la quantité comptée. Un responsable corrige aussitôt, un opérateur signale l'écart, qu'un responsable
// tranche ici même. Le stock reste fiable sans jamais fermer l'atelier pour un inventaire.
import { html, fmtInt, fmtRelative, plural } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { db, depot, can, run, cached, countToday, screenState } from '../state.js';
import { countPlan, gapsToSettle, stockReliability, COUNT_DAYS } from '../../core/work.js';
import { settleCount } from '../../core/ops-work.js';
import { locCode } from '../../core/queries.js';
import { pageHead, emptyState, thumb, voie, locBadge } from '../components.js';
import { picker, pickCode, resetPicker } from '../picker.js';
import { listenWedge } from '../codebar.js';
import { askCount, recordCount } from '../quick.js';
import { refresh } from '../router.js';
import { feedback } from '../feedback.js';
import { toast } from '../toast.js';

const N = screenState(() => ({ more: 0, later: [], depotId: null }));
let stopWedge = null;

const plan = () => (N.more ? cached(`count:${N.more}`, () => countPlan(db(), depot().id, new Date(), { more: N.more })) : countToday());
/** Cette pièce fait-elle partie de celles à vérifier aujourd'hui ? */
export const dueForCount = (ean) => countToday().rows.some((r) => r.article.ean === ean);
/** Pièces du jour ; celles qu'on a passées attendent la fin de la tournée. */
function queue() {
  const { rows } = plan();
  const later = (r) => N.later.indexOf(r.article.ean);
  return [...rows].sort((a, b) => later(a) - later(b)); // tri stable : -1 (pas passée) reste dans l'ordre des emplacements
}

function ask(r) {
  const { article: a, qty } = r;
  return html`<article class="card count-card" data-key="${a.ean}">
    <p class="count-card__loc">${r.loc ? html`<span class="plaque num" data-flap>${locCode(r.loc)}</span>` : html`<span class="muted">Sans emplacement</span>`}</p>
    <div class="count-card__what">${thumb(a, 'thumb--lg')}<div class="grow"><h3>${a.name}</h3><p class="muted num">${a.ref || a.ean}</p></div></div>
    <p class="count-card__ask">Il devrait y en avoir <strong class="num">${fmtInt(qty)}</strong></p>
    <div class="count-card__go"><button type="button" class="btn btn--secondary" data-action="count.other">Autre quantité</button><button type="button" class="btn btn--primary" data-action="count.ok">${icon('check')}C'est juste</button></div>
    <p class="count-card__foot"><span class="muted">${r.last ? `Vérifiée ${fmtRelative(r.last)}${r.by ? ` par ${r.by}` : ''}` : 'Jamais vérifiée'}</span><button type="button" class="btn btn--text" data-action="count.later">Plus tard</button></p>
  </article>`;
}

function gapsBlock() {
  if (!can('stock.adjust')) return '';
  const gaps = gapsToSettle(db(), depot().id);
  if (!gaps.length) return '';
  return html`<section data-key="gaps"><header class="section-head"><h3 class="eyebrow">Écarts à trancher</h3></header>
    <ul class="list" data-flip>${gaps.map((g) => html`<li class="row row--compact gap" data-key="${g.article.ean}">
      <span class="row__body"><span class="row__title">${g.article.name}</span>
        <span class="row__meta">${g.loc ? locBadge(locCode(g.loc)) : ''}<span>${fmtInt(g.real)} comptés par ${g.by}, ${fmtInt(g.sys)} attendus · ${fmtRelative(g.at)}</span></span></span>
      <span class="gap__go"><button type="button" class="btn btn--primary btn--sm" data-action="count.accept" data-ean="${g.article.ean}">Corriger (${g.diff > 0 ? '+' : '−'}${fmtInt(Math.abs(g.diff))})</button>
        <button type="button" class="btn btn--ghost btn--sm" data-action="count.reject" data-ean="${g.article.ean}">À recompter</button></span></li>`)}</ul></section>`;
}

function render() {
  if (N.depotId !== depot().id) Object.assign(N, { depotId: depot().id, more: 0, later: [] });
  const p = plan();
  const rows = queue();
  const [cur, ...next] = rows;
  const total = p.done + rows.length;
  const trust = stockReliability(db(), depot().id);
  return html`<section class="count">
    ${pageHead({ title: 'Comptage du jour', sub: cur ? `${plural(rows.length, 'pièce')} à vérifier` : p.done ? 'Terminé pour aujourd\'hui' : 'Rien à vérifier' })}
    ${total > 1 ? html`<div class="job__progress">${voie(p.done, total, `${p.done} pièces vérifiées sur ${total}`)}</div>` : ''}
    <div class="pad count__now">${cur ? ask(cur) : html`<div class="card">${emptyState({ icon: p.done ? 'check' : 'eye', title: p.done ? `${plural(p.done, 'pièce vérifiée', 'pièces vérifiées')} aujourd'hui` : p.perDay ? 'Tout est à jour' : 'Comptage tournant désactivé',
      text: p.due ? 'D\'autres pièces attendent leur tour les prochains jours.' : p.perDay ? 'Aucune pièce n\'a besoin d\'être recomptée.' : 'Le nombre de pièces à vérifier chaque jour se règle dans Administration → Réglages.',
      action: p.due ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="count.more">En vérifier 5 de plus</button>` : '' })}</div>`}</div>
    ${next.length ? html`<section data-key="next"><header class="section-head"><h3 class="eyebrow">Ensuite</h3></header><ul class="list" data-flip>${next.slice(0, 4).map((r) => html`<li class="row row--compact" data-key="${r.article.ean}"><span class="pick-loc num">${r.loc ? locCode(r.loc) : '—'}</span><span class="row__body"><span class="row__title">${r.article.name}</span></span></li>`)}</ul></section>` : ''}
    ${gapsBlock()}
    <div class="pad stack">${picker('count', { placeholder: 'Compter une autre pièce', onPick: (ean) => askCount(ean) })}
      <details class="explain"><summary>${icon('info', 'i--sm')}Comment ces pièces sont-elles choisies ?</summary>
        <p>Les pièces qui comptent le plus dans vos sorties sont vérifiées tous les ${COUNT_DAYS.A} jours, les suivantes tous les ${COUNT_DAYS.B} à ${COUNT_DAYS.D} jours. Une pièce sous son seuil passe devant : on vérifie avant de commander.</p>
        ${trust.rate === null ? '' : html`<p>Sur ${plural(trust.counted, 'pièce comptée', 'pièces comptées')} depuis 90 jours, le stock était juste ${trust.rate} fois sur 100.</p>`}</details></div>
  </section>`;
}

export const countRoute = {
  title: 'Comptage du jour', back: true, perm: 'count', awake: true, render,
  mount() { stopWedge?.(); stopWedge = listenWedge(onCode); },
  unmount() { stopWedge?.(); stopWedge = null; resetPicker('count'); },
};

/** Pièce scannée : celle qui est à l'écran, ou une autre : on la compte. */
function onCode(code) {
  if (code === queue()[0]?.article.ean) { feedback('scan'); other(); } else pickCode('count', code);
}

/** Comptée : elle ne revient plus dans la tournée, la suivante prend sa place. */
const forget = (ean) => { N.later = N.later.filter((x) => x !== ean); };
async function other() {
  const { ean } = queue()[0].article;
  if (await askCount(ean, { quiet: true })) forget(ean);
}

export function initCount() {
  actions({
    'count.ok'() { const r = queue()[0]; recordCount(r.article.ean, r.qty, r.qty, { quiet: true }); forget(r.article.ean); },
    'count.other': other,
    'count.later': () => { const { ean } = queue()[0].article; forget(ean); N.later.push(ean); refresh(); },
    'count.more': () => { N.more += 5; refresh(); },
    'count.accept'(el) { const r = run(settleCount, { ean: el.dataset.ean, accept: true }); feedback('ok'); toast(`Stock corrigé : ${fmtInt(r.stock)}.`, { tone: 'ok' }); },
    'count.reject'(el) { run(settleCount, { ean: el.dataset.ean, accept: false }); toast('Écart écarté : la pièce sera recomptée.'); },
  });
}

// Tableau de bord : chaque carte répond d'abord par une phrase, puis montre. Courbes et colonnes se lisent au doigt ; les
// chiffres exacts sont à un appui. Une seule période, choisie en haut, vaut pour tout l'écran.
import { html, fmtInt, fmtEur, fmtDate, fmtDay, localDay, natCompare, plural } from '../../lib/text.js';
import { lineChart, columnChart } from '../../lib/charts.js';
import { icon, actions, cssVars } from '../dom.js';
import { db, depot, can, cached, screenState } from '../state.js';
import { kpis, evolution, flow, topArticles, operatorStats, depotComparison, levelOf } from '../../core/queries.js';
import { periodFlow, jobStats, abcSummary, busyHours } from '../../core/insight.js';
import { dormantStock, stockReliability } from '../../core/work.js';
import { stockoutForecast } from '../../core/planning.js';
import { pieceRow } from '../../core/find.js';
import { pageHead, segmented, kpi, avatar, voie, bars, articleRow } from '../components.js';
import { openSheet, refreshSheet } from '../dialogs.js';
import { PAGE, moreButton } from '../more.js';
import { readouts } from '../readout.js';
import { addToCart, inCart, canOrder, cartName } from '../buying.js';
import { switchDepot, updateChrome } from '../session.js';
import { isWide } from '../wide.js';
import { refresh, navigate } from '../router.js';

const D = screenState(() => ({ days: 30, figures: new Set(), limit: PAGE })); // `figures` : cartes affichées en tableau ; `limit` : lignes de la classe ouverte
const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const SOON = 14; // ruptures annoncées à deux semaines
const CLASSES = { A: 'Les plus consommées', B: 'Courantes', C: 'Occasionnelles', D: 'Sans sortie depuis six mois' };

const signed = (n) => `${n < 0 ? '−' : '+'}${fmtInt(Math.abs(n))}`;
const share = (v) => `${fmtInt(Math.round(v * 100))} %`;

/** Tous les chiffres de l'écran, calculés une fois par période. */
const data = () => cached(`dash:${D.days}`, () => {
  const now = new Date(), id = depot().id, span = { days: D.days, now };
  return {
    now, kpis: kpis(db(), id, span), period: periodFlow(db(), id, span), stock: evolution(db(), id, span), flow: flow(db(), id, span),
    soon: stockoutForecast(db(), id, now, { horizon: SOON }), abc: abcSummary(db(), id), asleep: dormantStock(db(), id, now), jobs: jobStats(db(), id, span),
    trust: stockReliability(db(), id, now), top: topArticles(db(), id, { ...span, dir: 'out' }), people: operatorStats(db(), id, span), hours: busyHours(db(), id, span),
  };
});

// ── Cartes ──
/** Carte : titre, phrase qui répond, graphique ; `figures` ajoute le bouton qui le remplace par un tableau. */
function card({ id, title, lead = '', chart = '', figures = null, foot = '' }) {
  const on = Boolean(figures) && D.figures.has(id);
  return html`<section class="card dash-card" data-key="${id}" data-testid="dash-${id}">
    <header class="dash-card__head"><h3 class="card__title">${title}</h3>
      ${figures ? html`<button type="button" class="icon-btn" data-action="dash.figures" data-id="${id}" aria-pressed="${String(on)}" aria-label="${title} : tableau des chiffres">${icon(on ? 'chart' : 'list')}</button>` : ''}</header>
    ${lead ? html`<p class="dash-card__lead">${lead}</p>` : ''}
    ${on ? figures() : chart}${foot}</section>`;
}

const table = (heads, rows) => html`<div class="figures"><table class="lines"><thead><tr>${heads.map((h, i) => html`<th scope="col" class="${i ? 'num' : ''}">${h}</th>`)}</tr></thead>
  <tbody>${rows.map((r) => html`<tr>${r.map((v, i) => (i ? html`<td class="num">${v}</td>` : html`<th scope="row">${v}</th>`))}</tr>`)}</tbody></table></div>`;

/** « +12 % sur les 30 jours d'avant », ou à défaut un ordre de grandeur. */
function versus(value, before) {
  if (!before) return `environ ${fmtInt(Math.round(value / D.days))} par jour`;
  const change = Math.round((100 * (value - before)) / before);
  return change ? `${signed(change)} % sur les ${D.days} jours d'avant` : `comme les ${D.days} jours d'avant`;
}

const dayOf = (iso) => fmtDay(localDay(iso));
/** Colonne du graphique des entrées et sorties : un jour, ou une semaine au-delà d'un mois. */
const spanOf = (b) => (D.days <= 31 ? dayOf(b.endMs) : `Semaine du ${fmtDate(b.endMs - 6 * 86_400_000)}`);

function health(k) {
  const tone = k.serviceRate < 80 ? 'red' : k.serviceRate < 95 ? 'amber' : 'green';
  return html`<section class="card dash-card dash-health fam-${tone}" data-key="health" data-testid="dash-health">
    <p class="dash-health__value"><strong class="num" data-flap>${k.serviceRate} %</strong><span>des pièces suivies sont au-dessus de leur seuil</span></p>
    ${voie(k.healthy, k.tracked, `${k.healthy} pièces sur ${k.tracked} au-dessus du seuil`)}
    <p class="dash-health__links">${k.alerts ? html`<a class="btn btn--secondary btn--sm" href="#/articles?f=alert">${fmtInt(k.alerts)} sous le seuil</a>` : ''}${k.zeros ? html`<a class="btn btn--secondary btn--sm" href="#/articles?f=zero">${plural(k.zeros, 'épuisée')}</a>` : ''}${k.alerts || k.zeros ? '' : 'Rien à commander en urgence.'}</p></section>`;
}

function stockCard(s) {
  const pts = s.stock.points, now = pts.at(-1).value, diff = now - pts[0].value;
  return card({
    id: 'stock', title: 'Évolution du stock',
    lead: html`<strong class="num">${plural(now, 'pièce')}</strong> aujourd'hui${diff ? html`, soit ${fmtInt(Math.abs(diff))} de ${diff > 0 ? 'plus' : 'moins'} qu'il y a ${D.days} jours` : ''}.${s.stock.truncated ? ' Le début de la courbe est approximatif : l\'historique conservé est limité.' : ''}`,
    chart: lineChart(pts, { title: 'Évolution du stock', unit: ' pièces', name: 'dash.stock' }),
    figures: () => table(['Jour', 'Stock', 'Écart'], pts.map((p, i) => [dayOf(p.date), fmtInt(p.value), i ? signed(p.value - pts[i - 1].value) : '—']).reverse()),
  });
}

function flowCard(s) {
  const p = s.period;
  return card({
    id: 'flow', title: 'Entrées et sorties',
    lead: html`<span class="legend"><span><i class="legend__sw legend__sw--in"></i><strong class="num">${fmtInt(p.ins)}</strong> ${p.ins > 1 ? 'entrées' : 'entrée'}</span><span><i class="legend__sw legend__sw--out"></i><strong class="num">${fmtInt(p.outs)}</strong> ${p.outs > 1 ? 'sorties' : 'sortie'}</span></span>`,
    chart: columnChart(s.flow.map((b) => ({ label: b.label, up: b.ins, down: b.outs })), { title: 'Entrées et sorties', summary: `${fmtInt(p.ins)} entrées et ${fmtInt(p.outs)} sorties sur ${D.days} jours`, name: 'dash.flow' }),
    figures: () => table([D.days <= 31 ? 'Jour' : 'Semaine', 'Entrées', 'Sorties'], s.flow.map((b) => [spanOf(b), fmtInt(b.ins), fmtInt(b.outs)]).reverse()),
  });
}

/** Ruptures annoncées par la consommation : la pièce, l'échéance, et de quoi la commander sans quitter l'écran. */
function soonCard(s) {
  const order = canOrder();
  const gone = s.soon.filter((r) => r.qty <= 0).length;
  const when = (r) => (r.qty <= 0 ? 'épuisée' : r.daysLeft < 1 ? 'aujourd\'hui' : `dans ${plural(Math.round(r.daysLeft), 'jour')}`);
  return card({
    id: 'soon', title: 'Ruptures à venir',
    lead: s.soon.length ? html`Au rythme actuel, <strong class="num">${plural(s.soon.length, 'pièce')}</strong> ${s.soon.length > 1 ? 'manqueront' : 'manquera'} d'ici deux semaines${gone ? ` (${plural(gone, 'déjà épuisée', 'déjà épuisées')})` : ''}.` : 'Aucune rupture prévue d\'ici deux semaines au rythme actuel.',
    chart: s.soon.length ? html`<ul class="plain-list">${s.soon.slice(0, 5).map((r) => html`<li data-key="${r.article.ean}"><button type="button" class="grow sublines__open" data-action="article.open" data-ean="${r.article.ean}"><span class="sublines__name">${r.article.name}</span><span class="row__sub">${when(r)} · ${fmtInt(r.qty)} en stock${r.incoming ? `, ${fmtInt(r.incoming)} en route` : ''}</span></button>
      ${!order ? '' : inCart(r.article.ean) ? html`<span class="pill pill--ok">${cartName()}</span>` : html`<button type="button" class="icon-btn icon-btn--soft" data-action="dash.order" data-ean="${r.article.ean}" aria-label="Commander ${r.article.name}">${icon('cart')}</button>`}</li>`)}</ul>` : '',
    foot: s.soon.length > 5 && can('levels.manage') ? html`<a class="btn btn--text" href="#/levels">Voir les ${fmtInt(s.soon.length)} pièces</a>` : '',
  });
}

function classCard(s) {
  const [a] = s.abc, all = s.abc.reduce((n, c) => n + c.refs, 0);
  if (!a.refs) return '';
  return card({
    id: 'abc', title: 'Où part la consommation',
    lead: html`<strong class="num">${plural(a.refs, 'pièce')}</strong> sur ${fmtInt(all)} ${a.refs > 1 ? 'font' : 'fait'} <strong class="num">${share(a.share)}</strong> de la consommation : ce sont elles qu'il faut compter et commander d'abord.`,
    chart: html`<div class="bars">${s.abc.filter((c) => c.refs).map((c) => html`<button type="button" class="bar-row bar-row--class" data-key="${c.name}" data-action="dash.class" data-value="${c.name}">
      <span class="bar-row__label"><i class="grade grade--${c.name.toLowerCase()}">${c.name}</i><span>${CLASSES[c.name]}<small>${plural(c.refs, 'pièce')}${c.stock ? ` · ${fmtEur(c.stock)} en stock` : ''}</small></span></span>
      <span class="bar"><i style="${cssVars({ w: 100 * c.share }, '%')}"></i></span><span class="bar-row__value num">${share(c.share)}</span></button>`)}</div>`,
  });
}

function asleepCard(s) {
  if (!s.asleep.length) return '';
  const value = s.asleep.reduce((n, r) => n + r.value, 0);
  return card({
    id: 'asleep', title: 'Stock qui dort',
    lead: html`${value ? html`<strong class="num">${fmtEur(value)}</strong> dans ` : ''}<strong class="num">${plural(s.asleep.length, 'pièce')}</strong> sans aucun mouvement depuis six mois.`,
    chart: html`<ul class="plain-list">${s.asleep.slice(0, 5).map((r) => html`<li data-key="${r.article.ean}"><button type="button" class="grow sublines__open" data-action="article.open" data-ean="${r.article.ean}"><span class="sublines__name">${r.article.name}</span><span class="row__sub">${fmtInt(r.qty)} en stock, maximum ${fmtInt(levelOf(db(), depot().id, r.article).max)}</span></button>${r.value ? html`<strong class="num">${fmtEur(r.value)}</strong>` : ''}</li>`)}</ul>`,
  });
}

function jobsCard({ jobs: j }) {
  if (!j.done && !j.open) return '';
  const now = [j.late ? `${fmtInt(j.late)} en retard` : '', j.waiting ? `${fmtInt(j.waiting)} en attente de pièces` : ''].filter(Boolean);
  return card({
    id: 'jobs', title: 'Réparations',
    lead: html`<strong class="num">${fmtInt(j.open)}</strong> en cours${now.length ? `, dont ${now.join(' et ')}` : ''}.`,
    chart: html`<div class="kpis kpis--inline">
      ${kpi({ label: 'Terminées', value: fmtInt(j.done) })}${kpi({ label: 'Durée moyenne', value: j.leadDays === null ? '—' : `${j.leadDays.toLocaleString('fr-FR')} j` })}${kpi({ label: 'À la date promise', value: j.onTime === null ? '—' : `${j.onTime} %` })}</div>`,
    foot: html`<a class="btn btn--text" href="#/jobs">Voir les réparations</a>`,
  });
}

function hoursCard({ hours: h }) {
  if (!h) return '';
  const cols = h.to - h.from + 1, figures = D.figures.has('hours');
  const level = (v) => (v ? Math.min(4, Math.ceil((4 * v) / h.max)) : 0);
  const cells = html`<div class="heat" style="--n:${cols}">
    <div class="heat__hours" aria-hidden="true">${h.days[0].map((_, i) => html`<span>${i % 2 ? '' : `${h.from + i} h`}</span>`)}</div>
    <div class="heat__days" aria-hidden="true">${DAYS.map((d) => html`<span>${d.slice(0, 3)}</span>`)}</div>
    <div class="plot plot--cells" data-readout="dash.hours" data-kind="cells" data-n="${cols * 7}" data-cols="${cols}" role="slider" tabindex="0" aria-label="Heures d'activité" aria-valuemin="1" aria-valuemax="${cols * 7}" aria-valuenow="${cols * 7}" aria-valuetext="${DAYS[h.peak.day]} à ${h.peak.hour} h : ${plural(h.peak.value, 'mouvement')}">
      <div class="plot__area heat__cells">${h.days.flat().map((v) => html`<i class="heat__c heat__c--l${level(v)}">${figures && v ? fmtInt(v) : ''}</i>`)}<div class="plot__read" data-keep></div></div></div></div>`;
  return card({ id: 'hours', title: 'Heures d\'activité', lead: html`Le moment le plus chargé : <strong>${DAYS[h.peak.day].toLowerCase()} vers ${h.peak.hour} h</strong>.`, chart: cells, figures: () => cells });
}

function depotsCard(now) {
  const rows = cached('dash:depots', () => depotComparison(db(), now).map((x) => ({ ...x, health: kpis(db(), x.depot.id, { days: 1, now }).serviceRate })));
  return card({
    id: 'depots', title: 'Dépôts', lead: 'Part des pièces au-dessus de leur seuil. Toucher un dépôt affiche son tableau de bord.',
    chart: bars(rows.map((x) => ({ id: x.depot.id, action: 'dash.depot', label: x.depot.name, value: x.health, text: `${x.health} %` })), 100),
  });
}

function render() {
  const s = data(), k = s.kpis;
  const multi = can('depot.any') && Object.keys(db().depots).length > 1;
  const period = segmented({ action: 'dash.days', value: String(D.days), label: 'Période', items: [7, 30, 90].map((n) => ({ value: String(n), label: `${n} jours` })) });
  return html`<section class="dash">
    ${pageHead({ title: 'Tableau de bord', sub: depot().name, actions: isWide() ? period : '' })}
    ${isWide() ? '' : html`<div class="pad pad--tight dash__period">${period}</div>`}
    <div class="dash__grid">
      <div class="dash__top">${health(k)}
      <div class="kpis" data-key="kpis">
        ${kpi({ label: `Sorties ${D.days} j`, value: fmtInt(s.period.outs), sub: versus(s.period.outs, s.period.before?.outs) })}
        ${kpi({ label: `Entrées ${D.days} j`, value: fmtInt(s.period.ins), sub: versus(s.period.ins, s.period.before?.ins) })}
        ${kpi({ label: 'Valeur du stock', value: k.value ? fmtEur(k.value) : '—', sub: plural(k.refs, 'référence') })}
        ${kpi({ label: 'Comptages justes', value: s.trust.rate === null ? '—' : `${s.trust.rate} %`, sub: s.trust.counted ? `${plural(s.trust.counted, 'pièce comptée', 'pièces comptées')} en 90 j` : 'rien compté en 90 j', action: can('count') ? 'dash.count' : '' })}
      </div></div>
      ${stockCard(s)}
      ${flowCard(s)}
      ${soonCard(s)}
      ${classCard(s)}
      ${asleepCard(s)}
      ${jobsCard(s)}
      ${card({ id: 'top', title: 'Pièces les plus sorties', lead: s.top.length ? '' : 'Aucune sortie sur la période.', chart: s.top.length ? bars(s.top.map((t) => ({ id: t.ean, action: 'article.open', label: t.name, value: t.units, text: fmtInt(t.units) }))) : '' })}
      ${hoursCard(s)}
      ${s.people.length ? card({ id: 'people', title: 'Activité par personne', chart: html`<ul class="plain-list">${s.people.map((o) => html`<li data-key="${o.name}"><span class="flex">${avatar(o.name, 'avatar--sm')}<span><span class="sublines__name">${o.name}</span><span class="row__sub">${plural(o.ins, 'entrée')} · ${plural(o.outs, 'sortie')}</span></span></span><span class="dash-card__count"><strong class="num">${fmtInt(o.moves)}</strong><span class="row__sub">${o.moves > 1 ? 'mouvements' : 'mouvement'}</span></span></li>`)}</ul>` }) : ''}
      ${multi ? depotsCard(s.now) : ''}
    </div>
  </section>`;
}

export const dashboardRoute = { title: 'Tableau de bord', back: true, render };

/** Pièces d'une classe, la plus consommée d'abord ; celles qui ne sortent plus sont rangées par nom. */
const classRows = (name) => cached(`class:${name}`, () => {
  const { rows } = data().abc.find((c) => c.name === name);
  return name === 'D' ? [...rows].sort((a, b) => natCompare(a.article.name, b.article.name)) : rows;
});
function classSheet(name) {
  const rows = classRows(name), shown = rows.slice(0, D.limit);
  return {
    title: `${name} · ${CLASSES[name]}`,
    body: html`<div class="list list--long" data-key="rows">${shown.map((r) => articleRow(pieceRow(db(), depot().id, r.article)))}</div>${moreButton('dash.more', shown.length, rows.length)}`,
  };
}

export function initDashboard() {
  readouts({
    'dash.stock': (i) => { const pts = data().stock.points, p = pts[i]; return p && { title: dayOf(p.date), rows: [[fmtInt(p.value), p.value > 1 ? 'pièces' : 'pièce'], ...(i ? [[signed(p.value - pts[i - 1].value), 'sur la veille']] : [])] }; },
    'dash.flow': (i) => { const b = data().flow[i]; return b && { title: spanOf(b), rows: [[fmtInt(b.ins), b.ins > 1 ? 'entrées' : 'entrée', 'in'], [fmtInt(b.outs), b.outs > 1 ? 'sorties' : 'sortie', 'out']] }; },
    'dash.hours': (i) => { const { hours: h } = data(); if (!h) return null; const cols = h.to - h.from + 1, d = Math.floor(i / cols), n = i % cols, v = h.days[d][n]; return { title: `${DAYS[d]}, ${h.from + n} h à ${h.from + n + 1} h`, rows: [[fmtInt(v), v > 1 ? 'mouvements' : 'mouvement']] }; },
  });
  actions({
    'dash.days': (el) => { D.days = Number(el.dataset.value); refresh(); },
    'dash.figures': (el) => { if (!D.figures.delete(el.dataset.id)) D.figures.add(el.dataset.id); refresh(); },
    'dash.count': () => navigate('count'),
    'dash.class'(el) { const name = el.dataset.value; D.limit = PAGE; openSheet({ view: () => classSheet(name) }); },
    'dash.more': () => { D.limit += PAGE; refreshSheet(); },
    'dash.depot': (el) => { switchDepot(el.dataset.ean); updateChrome(); refresh(); window.scrollTo({ top: 0 }); },
    'dash.order'(el) {
      const a = db().articles[el.dataset.ean], r = data().soon.find((x) => x.article === a), { max } = levelOf(db(), depot().id, a), pack = a.pack || 1;
      addToCart([{ ean: a.ean, qty: Math.ceil(Math.max(1, max - (r?.qty ?? 0) - (r?.incoming ?? 0)) / pack) * pack }]);
    },
  });
}

// Accueil magasinier : la plaque du dépôt (« vous êtes ici », salutation, trois chiffres), la barre « Scanner ou
// rechercher », la ligne des commandes en cours (chaque commande sur le tronçon de son état réel), les 4 gestes du
// quotidien adaptés au dépôt avec leur compteur, des raccourcis, 3 tâches « Aujourd'hui » au plus et l'activité de la
// semaine. Le reste est dans le menu « Plus ».
import { html, fmtInt, fmtDay, fmtLongDate, localDay, plural } from '../../lib/text.js';
import { columnChart } from '../../lib/charts.js';
import { isCode } from '../../lib/ean.js';
import { icon, actions } from '../dom.js';
import { state, db, depot, can, cached, prefs } from '../state.js';
import { incomingParcels, reorderList, kpis, flow, resolveEan } from '../../core/queries.js';
import { atelierOrders, centralQueue, purchaseOverview, elapsed, orderLabel } from '../../core/planning.js';
import { setupSteps } from '../../core/setup.js';
import { APP_LABEL, DEPOT_KINDS } from '../../core/config.js';
import { navigate, refresh } from '../router.js';
import { manySites, siteSelect } from '../site.js';
import { direct, alone } from '../buying.js';
import { ligne } from '../components.js';
import { listenWedge } from '../codebar.js';
import { openArticle } from './article-sheet.js';
import { openBriefing, todo } from '../briefing.js';
import { toast } from '../toast.js';
import { feedback } from '../feedback.js';
import { depotHue, familyOf } from '../look.js';
import { destinations } from '../nav.js';
import { readouts } from '../readout.js';
import { currentJobs } from './jobs.js';

let stopWedge = null;
const DAYS = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];

/** Tuiles du dépôt actif : [{to, icon, fam, title, sub, count}]. Un dépôt qui achète en direct reçoit de ses fournisseurs. */
function tiles() {
  const d = depot(), central = d.kind === 'central', bought = direct() ? purchaseOverview(db(), d.id).open : [];
  const parcels = incomingParcels(db(), d.id), low = (opt) => reorderList(db(), d.id, opt).length;
  const out = { to: 'scan/out', icon: 'out', fam: 'red', title: 'Sortir', sub: 'Consommation, casse', count: 0, testid: 'tile-out' };
  const entry = { to: 'scan/in', icon: 'in', fam: 'teal', title: 'Entrée', sub: 'Hors commande', count: 0, testid: 'tile-in' };
  const receive = (list, one, all, sub) => ({ to: list.length === 1 && !parcels ? `${one}/${list[0].id}` : all, icon: 'inbox', fam: 'green', title: 'Réceptionner', sub, count: list.length + parcels, testid: 'tile-receive' });
  const order = (to, sub) => ({ to, icon: 'cart', fam: 'amber', title: 'Commander', sub, count: low({ withDraft: true }), testid: 'tile-order' });
  const supply = direct() ? receive(bought, 'preceive', 'purchases?tab=open', 'Livraisons fournisseurs') : receive(atelierOrders(db(), d.id).toReceive, 'receive', 'orders', 'Livraisons de l\'entrepôt');
  const last = direct() ? (can('purchase.manage') ? order('purchases?tab=buy', 'Aux fournisseurs') : entry) : can('order.request') ? order('order', 'À l\'entrepôt central') : entry;
  if (central) {
    const q = centralQueue(db(), d.id);
    return [{ to: q.toPrepare.length === 1 && !q.picking.length ? `pick/${q.toPrepare[0].id}` : 'orders', icon: 'box', fam: 'blue', title: 'Préparer', sub: 'Commandes des ateliers', count: q.toPrepare.length + q.picking.length, testid: 'tile-prepare' }, supply, out, last];
  }
  const jobs = currentJobs(), ready = jobs.filter((v) => v.state === 'ready').length;
  return [out, { to: 'jobs', icon: 'wrench', fam: 'rose', title: 'Réparations', sub: ready ? plural(ready, 'prête à monter', 'prêtes à monter') : 'Pièces réservées', count: jobs.length, testid: 'tile-jobs' }, supply, last];
}

/** Raccourcis : ce qui sert souvent sans être quotidien, le plus utile d'abord. */
const SHORT = { count: 'Compter', 'scan/in': 'Entrée', kits: 'Fiches', jobs: 'Réparations', inventory: 'Inventaire', transfers: 'Transferts', plan: 'Plan', labels: 'Étiquettes', articles: 'Articles' };
function shortcuts(tileRoutes) {
  const open = new Map(destinations().map((x) => [x.to, x]));
  return html`<nav class="shortcuts" aria-label="Raccourcis">${Object.entries(SHORT).filter(([to]) => open.has(to) && !tileRoutes.has(to)).map(([to, label]) => {
    const { icon: ic, badge } = open.get(to);
    return html`<a class="shortcut fam-${familyOf(to)}" href="#/${to}" data-key="${to}"><span class="disc">${icon(ic)}</span>${badge ? html`<span class="shortcut__count num">${fmtInt(badge)}<span class="sr-only"> à traiter</span></span>` : ''}<span>${label}</span></a>`;
  })}</nav>`;
}

/** Trois chiffres sous la plaque : santé du stock, alertes, flux du jour (réception ou préparation). */
function heroStats(d, now) {
  const k = kpis(db(), d.id, { days: 7, now });
  const third = d.kind === 'central'
    ? { to: 'orders', value: centralQueue(db(), d.id).toPrepare.length, label: 'À préparer' }
    : { to: 'orders', value: (direct() ? purchaseOverview(db(), d.id).open : atelierOrders(db(), d.id).toReceive).length + incomingParcels(db(), d.id), label: 'À recevoir' };
  // Même calcul que le tableau de bord : pièces suivies au-dessus de leur seuil (aucune pièce suivie : rien à dire)
  return html`<div class="hstats">
    <a class="hstat" href="#/dashboard"><strong class="hstat__value num">${k.tracked ? html`${k.serviceRate}<small>%</small>` : '—'}</strong><span class="hstat__label">Stock sain</span></a>
    <a class="hstat ${k.alerts ? 'is-alert' : ''}" href="#/articles?f=alert"><strong class="hstat__value num">${fmtInt(k.alerts)}</strong><span class="hstat__label">${k.alerts > 1 ? 'Alertes' : 'Alerte'}</span></a>
    <a class="hstat" href="#/${third.to}"><strong class="hstat__value num">${fmtInt(third.value)}</strong><span class="hstat__label">${third.label}</span></a>
  </div>`;
}

/** « Atelier Paris – Maroquinerie » → ['Atelier Paris', 'Maroquinerie'] : la plaque porte le lieu, puis le métier. */
function splitName(name) {
  const m = /^(.+?)\s+[–—-]\s+(.+)$/.exec(name);
  return m ? [m[1], m[2]] : [name, ''];
}

/**
 * La ligne des commandes en cours. De l'entrepôt central vers l'atelier (ou vers les ateliers, vue de l'entrepôt), chaque
 * commande est sur le tronçon de son état. Chez les fournisseurs on ne connaît que l'envoi et le jour d'arrivée attendu :
 * la commande avance avec les jours. Une rame par tronçon : la plus proche de l'arrivée, plus le nombre des suivantes.
 */
const STAGES = [['submitted', 1 / 6], ['picking', 3 / 6], ['shipped', 5 / 6]];
function orderLine(d, now) {
  const central = d.kind === 'central', place = splitName(d.name)[0];
  const onLine = (orders, of) => STAGES.map(([status, x]) => ({ status, x, list: orders.filter((o) => of(o) === status) })).filter((t) => t.list.length);
  const train = ({ x, status, list }) => ({ x, status, label: orderLabel(list[0]), more: list.length - 1 });
  const some = (n, text) => (n ? [`${n} ${text}`] : []);
  if (alone()) {
    const { open, late } = purchaseOverview(db(), d.id, now), overdue = new Set(late);
    if (!open.length) return ''; // rien en route : la tuile « Commander » suffit
    const legs = onLine(open, (o) => { const p = elapsed(db(), o, now); return p > 2 / 3 ? 'shipped' : p > 1 / 3 ? 'picking' : 'submitted'; });
    const soon = (legs.find((t) => t.status === 'shipped')?.list ?? []).filter((o) => !overdue.has(o)).length;
    return ligne({ title: 'Livraisons attendues', hue: depotHue(d), to: 'purchases?tab=open', testid: 'ligne', mid: false, stops: ['Envoyée', '', '', place],
      sum: [...some(late.length, 'en retard'), ...some(soon, 'bientôt là'), ...some(open.length - late.length - soon, 'en chemin')].join(' · '),
      trains: legs.map((t) => ({ ...train(t), status: overdue.has(t.list[0]) ? 'late' : t.status })) });
  }
  const q = central ? centralQueue(db(), d.id) : atelierOrders(db(), d.id);
  const legs = onLine(central ? [...q.toPrepare, ...q.picking, ...q.shipped] : [...q.pending, ...q.toReceive], (o) => o.status);
  const words = { submitted: central ? 'à préparer' : 'en attente', picking: 'en préparation', shipped: 'en route' };
  return ligne({ title: central ? 'Commandes des ateliers' : 'Commandes en cours', hue: depotHue(d), to: 'orders', testid: 'ligne', stops: ['Commande', 'Préparation', 'Expédition', central ? 'Ateliers' : place],
    sum: legs.map((t) => `${t.list.length} ${words[t.status]}`).join(' · '), trains: legs.map(train),
    none: legs.length ? '' : central ? 'Aucune commande à préparer.' : 'Aucune commande en cours.' });
}

/** Entrées et sorties des 7 derniers jours : se lisent au doigt, jour par jour. */
const week = (now) => cached('week', () => flow(db(), depot().id, { days: 7, now }));
function activity(now) {
  const days = week(now), ins = days.reduce((n, b) => n + b.ins, 0), outs = days.reduce((n, b) => n + b.outs, 0);
  return html`<section class="card dash-card activity" aria-labelledby="activity-title">
    <header class="dash-card__head"><h3 class="card__title" id="activity-title">Cette semaine</h3></header>
    <p class="legend"><span><i class="legend__sw legend__sw--in"></i><strong class="num">${fmtInt(ins)}</strong> ${ins > 1 ? 'entrées' : 'entrée'}</span><span><i class="legend__sw legend__sw--out"></i><strong class="num">${fmtInt(outs)}</strong> ${outs > 1 ? 'sorties' : 'sortie'}</span></p>
    ${columnChart(days.map((b) => ({ label: DAYS[new Date(b.endMs).getDay()], up: b.ins, down: b.outs })), { title: 'Cette semaine', summary: `${plural(ins, 'pièce entrée', 'pièces entrées')} et ${plural(outs, 'pièce sortie', 'pièces sorties')} en 7 jours`, name: 'home.week' })}
  </section>`;
}

/** Base neuve : ce qu'il reste à faire avant de travailler. Chaque étape se coche d'elle-même, la liste part avec la dernière. */
function setup(d) {
  if (!can('data.manage') || db().meta.demo || prefs.get('setupHidden')) return '';
  const steps = cached('setup', () => setupSteps(db(), d.id));
  const done = steps.filter((s) => s.done).length;
  if (done === steps.length) return '';
  return html`<section class="today setup" aria-labelledby="setup-title">
    <header class="today__head"><h3 id="setup-title">Mise en service <span class="muted num">${done} sur ${steps.length}</span></h3><button type="button" class="btn btn--text" data-action="home.setup.hide">Masquer</button></header>
    <ol class="today__list">${steps.map((s) => html`<li data-key="${s.key}"><a class="today__item ${s.done ? 'is-done' : ''}" href="#/${s.to}">${icon(s.done ? 'check' : s.icon, 'i--sm')}<span class="grow"><strong>${s.title}${s.done ? html`<span class="sr-only"> : fait</span>` : ''}</strong>${s.done ? '' : html`<span class="today__text">${s.text}</span>`}</span>${icon('chevron', 'i--sm')}</a></li>`)}</ol></section>`;
}

function render() {
  const d = depot();
  const u = state.session.user;
  const now = new Date();
  const jobs = todo();
  const plates = cached('tiles', tiles);
  const multi = manySites();
  const hello = now.getHours() >= 18 ? 'Bonsoir' : 'Bonjour';
  const [place, trade] = splitName(d.name);
  const kind = DEPOT_KINDS[d.kind]?.label ?? 'Atelier';
  const showKind = !d.name.toLowerCase().includes(kind.toLowerCase());
  return html`
    <section class="home">
      <header class="hero">
        <div class="hero__plaque">
          <h2 class="hero__place">${place}${trade ? html`<small>${trade}</small>` : ''}</h2>
          <p class="hero__hello">${hello} ${u.name.split(' ')[0]} — ${fmtLongDate(now)}</p>
          ${multi || showKind ? html`<div class="hero__where">
            ${multi ? html`<label class="home__depot">${icon(d.kind === 'central' ? 'store' : 'pin', 'i--sm')}<span class="sr-only">Dépôt actif</span>
              ${siteSelect('select--plain')}</label>` : ''}
            ${showKind ? html`<span class="hero__kind">${kind}</span>` : ''}
          </div>` : ''}
        </div>
        ${cached('hero', () => heroStats(d, now))}
      </header>

      <a class="lookup" href="#/search" data-testid="lookup">
        ${icon('search')}<span class="lookup__text">Pièce, emplacement, réparation…</span><span class="lookup__scan">${icon('scan')}</span>
      </a>

      ${setup(d)}

      ${orderLine(d, now)}

      <nav class="tiles" aria-label="Tâches principales">
        ${plates.map((t) => html`<a class="tile fam-${t.fam}" href="#/${t.to}" data-testid="${t.testid}">
          <span class="tile__icon">${icon(t.icon)}</span>
          ${t.count ? html`<span class="tile__count num">${fmtInt(t.count)}<span class="sr-only"> à traiter</span></span>` : ''}
          <span><span class="tile__title">${t.title}</span><span class="tile__sub">${t.sub}</span></span></a>`)}
      </nav>

      ${shortcuts(new Set(plates.map((t) => t.to)))}

      <section class="today" aria-labelledby="today-title">
        <header class="today__head"><h3 id="today-title">Aujourd'hui</h3>
          ${jobs.length > 3 ? html`<button type="button" class="btn btn--text" data-action="home.briefing">Tout voir (${jobs.length})</button>` : ''}</header>
        ${jobs.length ? html`<ul class="today__list">${jobs.slice(0, 3).map((t) => html`<li><a class="today__item today__item--${t.tone}" href="#/${t.to}">
            ${icon(t.icon, 'i--sm')}<span class="grow"><strong>${t.title}</strong>${t.text ? html`<span class="today__text">${t.text}</span>` : ''}</span>${icon('chevron', 'i--sm')}</a></li>`)}</ul>`
          : html`<p class="today__clear">${icon('check', 'i--sm')} Rien d'urgent : tout est à jour.</p>`}
      </section>

      ${cached('activity', () => activity(now))}

      <p class="home__foot"><span class="pill pill--gold" data-testid="version-pill"><span class="pill__dot" aria-hidden="true"></span>${APP_LABEL}</span></p>
    </section>`;
}

export const homeRoute = {
  title: 'Accueil', brand: true, nav: 'home', render,
  mount() {
    // Douchette depuis l'accueil : la fiche de la pièce s'ouvre directement
    stopWedge?.(); // mount est rappelé à chaque rafraîchissement : un seul écouteur à la fois
    stopWedge = listenWedge((code) => {
      if (!isCode(code)) { feedback('error'); toast('Code non reconnu.', { tone: 'error' }); return; }
      feedback('scan');
      const known = resolveEan(db(), code);
      if (known) openArticle(known);
      else toast(`Code ${code} inconnu du catalogue.`, { tone: 'error', action: can('article.create') ? { label: 'Créer', run: () => navigate('scan/in', { params: { ean: code } }) } : undefined });
    });
  },
  unmount() { stopWedge?.(); stopWedge = null; },
};

export function initHome() {
  readouts({ 'home.week': (i) => { const b = week(new Date())[i]; return b && { title: fmtDay(localDay(b.endMs)), rows: [[fmtInt(b.ins), b.ins > 1 ? 'entrées' : 'entrée', 'in'], [fmtInt(b.outs), b.outs > 1 ? 'sorties' : 'sortie', 'out']] }; } });
  actions({
    'home.briefing': () => openBriefing(),
    'home.setup.hide'() {
      const show = (hidden) => { prefs.set('setupHidden', hidden); refresh(); };
      show(true);
      toast('Mise en service masquée.', { action: { label: 'Annuler', run: () => show(false) } });
    },
  });
}

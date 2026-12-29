// Réparations : les dossiers en cours d'un atelier, du plus pressé au moins pressé, et le plan de travail d'un dossier.
// Un dossier réserve ses pièces sans toucher au stock. Les prélever est un seul geste — tout, une ligne, un scan — et
// s'annule d'un appui. Scanner prélève ; chercher ajoute à la liste.
import { html, fmtInt, fmtEur, fmtDate, fmtDateTime, localDay, plural, toInt } from '../../lib/text.js';
import { icon, actions, val } from '../dom.js';
import { PAGE, moreButton } from '../more.js';
import { state, db, depot, can, run, cached, screenState } from '../state.js';
import { openJobs, jobDetail, pastJobs, jobName } from '../../core/work.js';
import { saveJob, takeForJob, returnFromJob, closeJob, cancelJob, reopenJob } from '../../core/ops-work.js';
import { stockOf, incomingQty, locCode } from '../../core/queries.js';
import { LIMITS } from '../../core/config.js';
import { pageHead, segmented, emptyState, voie } from '../components.js';
import { openSheet, closeSheet, choiceDialog } from '../dialogs.js';
import { picker, pickCode, resetPicker } from '../picker.js';
import { listenWedge } from '../codebar.js';
import { doneWithUndo, undoGroup } from '../quick.js';
import { addToCart, canOrder } from '../buying.js';
import { printDocument } from '../print.js';
import { navigate, refresh, route } from '../router.js';
import { feedback } from '../feedback.js';
import { toast } from '../toast.js';

const R = screenState(() => ({ tab: 'open', limit: PAGE }));
let stopWedge = null;

/** Réparations en cours du dépôt, la plus pressée d'abord (une seule lecture par état de la base). */
export const currentJobs = () => cached('open-jobs', () => openJobs(db(), depot().id));

const PILL = {
  empty: ['', 'À compléter'], ready: ['pill--info', 'Prête'], waiting: ['pill--low', 'Pièces manquantes'], taken: ['pill--ok', 'Pièces prises'],
  done: ['pill--ok', 'Terminée'], cancelled: ['', 'Annulée'],
};
export const jobPill = (v) => html`<span class="pill ${PILL[v.state][0]}">${PILL[v.state][1]}</span>`;

// ── Échéance ──
const DAY = 86_400_000;
const month = new Intl.DateTimeFormat('fr-FR', { month: 'short', timeZone: 'UTC' });
const weekday = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'UTC' });

/** L'échéance en mots et sur sa plaque : { text, tone, day, month }, ou null. */
export function dueOf(job, now = new Date()) {
  if (!job.due) return null;
  const at = Date.parse(job.due); // jour seul : minuit UTC, comme localDay ci-dessous
  const n = Math.round((at - Date.parse(localDay(now))) / DAY);
  const text = job.status !== 'open' ? fmtDate(job.due) : n < 0 ? `En retard de ${plural(-n, 'jour')}` : n === 0 ? 'Pour aujourd\'hui' : n === 1 ? 'Pour demain'
    : n < 7 ? `Pour ${weekday.format(at)}` : `Pour le ${new Date(at).getUTCDate()} ${month.format(at)}`;
  return { text, tone: job.status !== 'open' ? '' : n < 0 ? 'late' : n === 0 ? 'today' : '', day: new Date(at).getUTCDate(), month: month.format(at) };
}

const duePlate = (due) => (due ? html`<span class="due ${due.tone ? `due--${due.tone}` : ''}" aria-hidden="true"><b>${due.day}</b><small>${due.month}</small></span>`
  : html`<span class="due due--none" aria-hidden="true">${icon('wrench')}</span>`);

// ── Liste ──
function jobRow(v) {
  const { job } = v;
  const due = dueOf(job);
  const parts = v.planned ? `${fmtInt(v.used)} / ${plural(v.planned, 'pièce')}` : 'Aucune pièce prévue';
  return html`<li data-key="${job.id}"><a class="row" href="#/job/${job.id}">
    ${duePlate(due)}
    <span class="row__body"><span class="row__title">${jobName(job)} ${jobPill(v)}</span>
      ${job.title ? html`<span class="row__meta row__meta--ink">${job.title}</span>` : ''}
      <span class="row__meta">${due ? html`<span class="${v.late ? 'text-red' : ''}">${due.text}</span>` : ''}<span>${parts}</span>${v.missing ? html`<span class="text-amber">${plural(v.missing, 'manque', 'manquent')}</span>` : ''}</span></span>
    ${icon('chevron', 'i--sm')}</a></li>`;
}

function pastRow(job) {
  const units = job.lines.reduce((n, l) => n + l.used, 0);
  return html`<li data-key="${job.id}"><a class="row" href="#/job/${job.id}"><span class="row__body"><span class="row__title">${jobName(job)} ${job.status === 'cancelled' ? jobPill({ state: 'cancelled' }) : ''}</span>
    <span class="row__meta">${job.title ? html`<span>${job.title}</span>` : ''}<span>${fmtDate(job.closedAt)} · ${job.closedBy}</span></span></span>
    <span class="row__trail"><span class="row__qty">${fmtInt(units)}</span><span class="row__sub">${units > 1 ? 'pièces' : 'pièce'}</span></span></a></li>`;
}

function renderList() {
  const views = currentJobs();
  const past = R.tab === 'past' ? pastJobs(db(), depot().id) : [];
  const ready = views.filter((v) => v.state === 'ready').length, late = views.filter((v) => v.late).length;
  const sub = views.length ? [plural(views.length, 'en cours', 'en cours'), ready && plural(ready, 'prête'), late && `${fmtInt(late)} en retard`].filter(Boolean).join(' · ') : 'Rien en cours';
  return html`<section>
    ${pageHead({ title: 'Réparations', sub, actions: html`<button type="button" class="btn btn--primary btn--sm" data-action="job.new" data-testid="job-new">${icon('plus', 'i--sm')}Nouvelle</button>` })}
    <div class="pad pad--tight">${segmented({ action: 'job.tab', value: R.tab, label: 'Réparations', items: [{ value: 'open', label: 'En cours', badge: late || '' }, { value: 'past', label: 'Terminées' }] })}</div>
    ${R.tab === 'open'
      ? views.length ? html`<ul class="list" data-flip>${views.map(jobRow)}</ul>` : emptyState({ icon: 'wrench', title: 'Aucune réparation en cours', text: 'Ouvrez un dossier pour réserver ses pièces, puis les prélever d\'un seul geste.' })
      : past.length ? html`<ul class="list list--long">${past.slice(0, R.limit).map(pastRow)}</ul>${moreButton('job.more', Math.min(past.length, R.limit), past.length)}` : emptyState({ icon: 'clock', title: 'Aucune réparation terminée' })}
  </section>`;
}

export const jobsRoute = { title: 'Réparations', back: true, perm: 'job', render: renderList };

// ── Un dossier ──
const readable = (job) => Boolean(job) && (job.depotId === depot().id || can('depot.any'));
const current = () => { const id = route().rest[0]; return cached(`job:${id}`, () => jobDetail(db(), id)); };
const place = (l) => (l.loc ? locCode(l.loc) : '￿');
const walk = new Intl.Collator('fr', { numeric: true });
const lineKey = (l) => (l.article ? l.ean : `${l.ean} (retirée du catalogue)`);

/** Ce qui suit le nombre prélevé. Une pièce scannée sans avoir été prévue n'est pas « 1 sur 0 ». */
const count = (l) => (!l.qty ? `${l.used > 1 ? ' prélevées' : ' prélevée'} · non prévue` : ` sur ${fmtInt(l.qty)}${l.extra ? ` · ${fmtInt(l.extra)} en plus` : ''}`);

/** Une pièce du dossier : où la prendre, combien, et que faire si elle manque. */
function lineRow(v, l) {
  const open = v.job.status === 'open';
  const done = !l.left;
  const promised = l.missing && l.stock > l.got; // du stock existe, mais une réparation plus pressée l'attend
  const coming = l.missing ? incomingQty(db(), v.job.depotId, l.ean) : 0;
  return html`<li class="row row--compact job-line ${done && open ? 'is-taken' : ''}" data-key="${l.ean}">
    <button type="button" class="row__body job-line__open" data-action="job.line" data-ean="${l.ean}" ${open ? '' : 'disabled'}>
      <span class="job-line__where">${l.loc ? html`<span class="pick-loc num">${locCode(l.loc)}</span>` : ''}<span class="num">${open ? html`<span data-flap>${fmtInt(l.used)}</span>${count(l)} · stock ${fmtInt(l.stock)}` : plural(l.used, 'prélevée')}${coming ? ` · ${fmtInt(coming)} en route` : ''}</span></span>
      <span class="row__title">${l.name}</span></button>
    ${open ? done ? html`<span class="job-line__ok" role="img" aria-label="Prélevée">${icon('check', 'i--sm')}</span>`
      : l.got ? html`<button type="button" class="btn btn--primary btn--sm" data-action="job.take" data-ean="${l.ean}" data-qty="${l.got}" aria-label="Prélever ${fmtInt(l.got)} × ${l.name}">Prendre ${fmtInt(l.got)}</button>` : '' : ''}
    ${l.missing ? html`<div class="job-line__more"><p class="text-amber">${icon('alert', 'i--sm')} ${promised ? `Il en manque ${fmtInt(l.missing)} : le reste est promis à une réparation plus pressée` : `Il en manque ${fmtInt(l.missing)}`}</p>
      ${promised ? html`<button type="button" class="btn btn--text" data-action="job.take" data-ean="${l.ean}" data-qty="${Math.min(l.left, l.stock)}">Prendre quand même</button>` : ''}
      ${l.alts.slice(0, 2).map((x) => html`<button type="button" class="swap" data-action="job.swap" data-ean="${x.article.ean}" data-instead="${l.ean}" data-qty="${Math.min(l.missing, x.free)}">${icon('swap', 'i--sm')}<span>Remplacer par <strong>${x.article.name}</strong> <span class="muted">(${fmtInt(x.free)} en stock)</span></span></button>`)}</div>` : ''}</li>`;
}

function renderJob(r) {
  const v = current();
  if (!readable(v?.job)) return html`<section>${pageHead({ title: 'Réparation introuvable' })}${emptyState({ icon: 'wrench', title: 'Cette réparation n\'est pas accessible', text: 'Elle appartient à un autre dépôt, ou n\'existe plus.', action: html`<a class="btn btn--secondary btn--sm" href="#/jobs">Voir les réparations</a>` })}</section>`;
  const { job } = v;
  const due = dueOf(job);
  const open = job.status === 'open';
  const lines = [...v.lines].sort((a, b) => Number(!a.left) - Number(!b.left) || walk.compare(place(a), place(b)) || walk.compare(a.name, b.name));
  const got = v.left - v.missing;
  const cost = v.lines.reduce((s, l) => s + l.used * (l.article?.price || 0), 0);
  const taken = v.lines.filter((l) => !l.left).length;
  const elsewhere = job.depotId !== depot().id;
  return html`<section class="job">
    ${pageHead({ title: jobName(job), sub: [job.title, due?.text].filter(Boolean).join(' · '),
      actions: open ? html`<button type="button" class="btn btn--sm" data-action="job.edit">${icon('edit', 'i--sm')}Modifier</button>` : '' })}
    ${job.note ? html`<p class="banner banner--info">${icon('info', 'i--sm')}<span class="banner__text">${job.note}</span></p>` : ''}
    ${elsewhere ? html`<p class="banner banner--info">${icon('store', 'i--sm')}<span class="banner__text">Dossier de ${db().depots[job.depotId]?.name ?? 'un autre dépôt'} : les pièces sortent de son stock.</span></p>` : ''}
    ${open && v.lines.length ? html`<div class="job__progress">${voie(taken, v.lines.length, `${taken} lignes prélevées sur ${v.lines.length}`)}
      <p><strong class="num"><span data-flap>${fmtInt(v.used)}</span> / ${fmtInt(v.planned)}</strong> ${v.planned > 1 ? 'pièces prélevées' : 'pièce prélevée'}</p></div>` : ''}
    ${!open ? html`<div class="pad stack"><p>${jobPill(v)} <span class="muted">le ${fmtDateTime(job.closedAt)} par ${job.closedBy}</span></p>
      <div class="kpis kpis--inline"><div class="kpi"><span class="kpi__value num">${fmtInt(v.used)}</span><span class="kpi__label">${v.used > 1 ? 'Pièces utilisées' : 'Pièce utilisée'}</span></div><div class="kpi"><span class="kpi__value num">${cost ? fmtEur(cost) : '—'}</span><span class="kpi__label">Coût des pièces</span></div></div></div>` : ''}
    ${open && !elsewhere ? html`<div class="pad job__add">${picker('job', { placeholder: 'Scanner ou ajouter une pièce', onPick })}
      <p class="muted job__hint">Scanner prélève la pièce. La chercher par son nom l'ajoute à la liste.</p></div>` : ''}
    ${lines.length ? html`<ul class="list" data-flip>${lines.map((l) => lineRow(v, l))}</ul>`
      : open ? emptyState({ icon: 'box', title: 'Aucune pièce pour l\'instant', text: 'Scannez les pièces au fur et à mesure, ou ajoutez-les à la liste pour les réserver.' }) : ''}
    ${open && v.missing ? html`<div class="pad"><div class="card card--gold job__short"><p><strong>${plural(v.missing, 'pièce manquante', 'pièces manquantes')}</strong><br><span class="muted">La réparation repassera « prête » dès qu'elles seront en stock.</span></p>
      ${canOrder() && !elsewhere ? html`<button type="button" class="btn btn--primary btn--sm" data-action="job.order">${icon('cart', 'i--sm')}Commander</button>` : ''}</div></div>` : ''}
    <div class="pad flex flex--wrap job__tools">
      ${v.lines.length ? html`<button type="button" class="btn btn--ghost btn--sm" data-action="job.print">${icon('printer', 'i--sm')}Bon à imprimer</button>` : ''}
      ${open ? html`<button type="button" class="btn btn--ghost btn--sm text-red" data-action="job.cancel">Annuler la réparation</button>` : html`<button type="button" class="btn btn--secondary btn--sm" data-action="job.reopen">${icon('undo', 'i--sm')}Rouvrir</button>`}</div>
    ${open ? html`<div class="sticky-action job__go">${got ? html`
        <button type="button" class="btn btn--primary" data-action="job.all" data-testid="job-all">${v.missing ? `Prélever les ${plural(got, 'disponible')}` : `Tout prélever (${fmtInt(got)})`}</button>
        ${v.missing ? '' : html`<button type="button" class="btn btn--secondary" data-action="job.all" data-close="1" data-testid="job-all-close">Et terminer</button>`}`
      : html`<button type="button" class="btn ${v.left ? 'btn--secondary' : 'btn--primary'}" data-action="job.close" data-testid="job-close">${icon('check')}Terminer la réparation</button>`}</div>` : ''}
  </section>`;
}

export const jobRoute = {
  title: 'Réparation', back: true, perm: 'job', awake: true, render: renderJob,
  mount() { stopWedge?.(); stopWedge = listenWedge((code) => { if (current()?.job.status === 'open') pickCode('job', code); }); },
  unmount() { stopWedge?.(); stopWedge = null; resetPicker('job'); },
};

// ── Gestes ──
/** Prélève des pièces pour le dossier affiché, avec « Annuler ». */
function take(lines, { close = false } = {}) {
  const { job } = current();
  const r = run(takeForJob, { id: job.id, lines, close });
  const what = r.lines.length === 1 ? `${fmtInt(r.units)} × ${r.lines[0].name}` : plural(r.units, 'pièce');
  doneWithUndo(close ? `${jobName(job)} terminée · ${what} prélevée${r.units > 1 ? 's' : ''}` : `${what} · ${r.lines.length === 1 ? `stock ${fmtInt(r.lines[0].stock)}` : `prélevées pour ${jobName(job)}`}`, undoGroup(r.batchId));
  if (close) navigate('jobs', { replace: true });
}

/** Pièce scannée : ce qui reste à en prendre sort du stock. Pièce choisie dans la recherche : elle rejoint la liste. */
function onPick(ean, { scanned }) {
  const v = current();
  const l = v.lines.find((x) => x.ean === ean);
  const stock = stockOf(db(), v.job.depotId, ean);
  if (!scanned) { run(saveJob, { id: v.job.id, lines: [{ ean, qty: (l?.qty ?? 0) + 1 }] }); return; }
  if (!stock) { feedback('error'); toast(`${db().articles[ean].name} : plus de stock.`, { tone: 'error' }); return; }
  take([{ ean, qty: Math.min(stock, Math.max(1, l?.left ?? 1)) }]);
}

/** Dossier à ouvrir ou à modifier. `kit` : fiche de montage dont on reprend les pièces, `times` fois. */
export function jobForm({ job = null, kit = null, times = 1 } = {}) {
  const kits = Object.values(db().kits).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  openSheet({
    title: job ? `Modifier ${jobName(job)}` : 'Nouvelle réparation',
    body: html`<form class="stack" id="job-form" data-submit="job.save" data-id="${job?.id ?? ''}" novalidate>
      <label class="field"><span class="field__label">N° de dossier</span><input class="input" name="ref" maxlength="${LIMITS.ref}" value="${job?.ref ?? ''}" autocomplete="off" autocapitalize="characters" placeholder="SAV-2041"></label>
      <label class="field"><span class="field__label">Objet</span><input class="input" name="title" maxlength="${LIMITS.name}" value="${job?.title ?? ''}" autocomplete="off" placeholder="Sac Mousson : anse à reprendre"></label>
      <div class="grid2"><label class="field"><span class="field__label">Pour le</span><input class="input" name="due" type="date" value="${job?.due ?? ''}"></label>
        ${job || !kits.length ? '' : html`<label class="field"><span class="field__label">Pièces d'une fiche</span><select class="select" name="kit"><option value="">Aucune</option>${kits.map((k) => html`<option value="${k.id}" ${k.id === kit?.id ? 'selected' : ''}>${k.name}</option>`)}</select></label>`}</div>
      <input type="hidden" name="times" value="${times}">
      ${kit && times > 1 ? html`<p class="field__hint">Pièces prévues pour ${plural(times, 'montage')}.</p>` : ''}
      <label class="field"><span class="field__label">Note</span><input class="input" name="note" maxlength="${LIMITS.note}" value="${job?.note ?? ''}" autocomplete="off"></label>
      <p class="field__error" data-err role="alert"></p></form>`,
    foot: html`<button type="submit" form="job-form" class="btn btn--primary btn--block" data-testid="job-save">${job ? 'Enregistrer' : 'Ouvrir la réparation'}</button>`,
  });
}

function lineSheet(ean) {
  const v = current();
  const l = v.lines.find((x) => x.ean === ean);
  if (!l) return;
  openSheet({
    title: l.name,
    body: html`<div class="stack">
      <form data-submit="job.plan" data-ean="${ean}" novalidate><label class="field"><span class="field__label">Quantité prévue pour ${jobName(v.job)}</span>
        <span class="input-group"><input class="input input--mono" name="qty" type="number" inputmode="numeric" min="0" value="${l.qty}"><button type="submit" class="btn btn--primary">Enregistrer</button></span></label>
        <p class="field__hint">${l.used ? `${plural(l.used, 'déjà prélevée', 'déjà prélevées')}.` : '0 la retire de la liste.'}</p></form>
      ${l.used ? html`<form data-submit="job.return" data-ean="${ean}" novalidate><label class="field"><span class="field__label">Rendre au stock</span>
        <span class="input-group"><input class="input input--mono" name="qty" type="number" inputmode="numeric" min="1" max="${l.used}" value="${l.used}"><button type="submit" class="btn btn--secondary">Rendre</button></span></label></form>` : ''}
      ${l.article ? html`<button type="button" class="btn btn--ghost btn--block" data-action="article.open" data-ean="${ean}">${icon('box', 'i--sm')}Ouvrir la fiche de la pièce</button>` : html`<p class="muted">${lineKey(l)}</p>`}</div>`,
  });
}

function printJob() {
  const { job, lines } = current();
  const rows = [...lines].sort((a, b) => walk.compare(place(a), place(b)));
  printDocument({
    title: 'Bon de réparation', subtitle: [jobName(job), job.title].filter(Boolean).join(' · '),
    meta: [db().depots[job.depotId]?.name, dueOf(job)?.text, `édité le ${fmtDateTime(new Date())} par ${state.session.user.name}`].filter(Boolean).join(' · '),
    columns: [{ label: 'Emplacement' }, { label: 'Code' }, { label: 'Désignation' }, { label: 'Prévu', num: true }, { label: 'Prélevé', num: true }],
    rows: rows.map((l) => [l.loc ? locCode(l.loc) : '—', l.ean, l.name, l.qty, l.used]),
    alert: new Set(rows.flatMap((l, i) => (l.missing ? [i] : []))), notes: job.note, signatures: false,
  });
}

export function initJobs() {
  actions({
    'job.tab': (el) => { R.tab = el.dataset.value; R.limit = PAGE; refresh(); },
    'job.more': () => { R.limit += PAGE; refresh(); },
    'job.new': () => jobForm(),
    'job.edit': () => jobForm({ job: current().job }),
    async 'job.save'(form) {
      const kit = db().kits[val(form, 'kit')];
      const times = toInt(val(form, 'times')) || 1;
      let r;
      try {
        r = run(saveJob, {
          id: form.dataset.id || undefined, ref: val(form, 'ref'), title: val(form, 'title'), due: val(form, 'due'), note: val(form, 'note'),
          ...(kit && { kitId: kit.id, lines: kit.lines.filter((l) => db().articles[l.ean]).map((l) => ({ ean: l.ean, qty: l.qty * times })) }),
        });
      } catch (e) { if (!e.isOpError) throw e; form.querySelector('[data-err]').textContent = e.message; return; }
      await closeSheet();
      if (r.created) navigate(`job/${r.id}`);
    },
    'job.take': (el) => take([{ ean: el.dataset.ean, qty: Number(el.dataset.qty) }]),
    'job.swap': (el) => take([{ ean: el.dataset.ean, qty: Number(el.dataset.qty), instead: el.dataset.instead }]),
    'job.all'(el) {
      const lines = current().lines.filter((l) => l.got).map((l) => ({ ean: l.ean, qty: l.got }));
      take(lines, { close: el.dataset.close === '1' });
    },
    'job.line': (el) => lineSheet(el.dataset.ean),
    async 'job.plan'(form) {
      const qty = toInt(val(form, 'qty'));
      if (Number.isNaN(qty) || qty < 0) { toast('Quantité invalide.', { tone: 'error' }); return; }
      run(saveJob, { id: current().job.id, lines: [{ ean: form.dataset.ean, qty }] });
      await closeSheet();
    },
    async 'job.return'(form) {
      const { job } = current();
      const r = run(returnFromJob, { id: job.id, lines: [{ ean: form.dataset.ean, qty: val(form, 'qty') }] });
      await closeSheet();
      doneWithUndo(`${fmtInt(r.units)} × ${r.lines[0].name} de retour · stock ${fmtInt(r.lines[0].stock)}`, () => run(takeForJob, { id: job.id, lines: r.lines.map(({ ean, qty }) => ({ ean, qty })) }));
    },
    'job.order': () => addToCart(current().lines.filter((l) => l.missing && l.article).map((l) => ({ ean: l.ean, qty: l.missing }))),
    'job.close'() {
      const { job, left } = current();
      run(closeJob, { id: job.id });
      doneWithUndo(`${jobName(job)} terminée${left ? ` · ${plural(left, 'pièce réservée libérée', 'pièces réservées libérées')}` : ''}`, () => run(reopenJob, { id: job.id }), { after: `${jobName(job)} rouverte.` });
      navigate('jobs', { replace: true });
    },
    async 'job.cancel'() {
      const { job, used } = current();
      const answer = await choiceDialog(used ? {
        title: 'Annuler cette réparation ?', message: `${plural(used, 'pièce a déjà été prélevée', 'pièces ont déjà été prélevées')}. Que deviennent-elles ?`,
        choices: [{ value: 'back', label: 'Elles retournent en stock', tone: 'primary' }, { value: 'gone', label: 'Elles ont été utilisées' }],
      } : { title: 'Annuler cette réparation ?', message: 'Les pièces réservées redeviennent disponibles.', choices: [{ value: 'gone', label: 'Annuler la réparation', tone: 'danger' }] });
      if (!answer) return;
      run(cancelJob, { id: job.id, restock: answer === 'back' });
      toast(`${jobName(job)} annulée.`, { tone: 'ok' });
      navigate('jobs', { replace: true });
    },
    'job.reopen': () => { const { job } = current(); run(reopenJob, { id: job.id }); toast(`${jobName(job)} rouverte.`, { tone: 'ok' }); },
    'job.print': () => printJob(),
  });
}

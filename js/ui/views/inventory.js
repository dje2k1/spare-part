// Inventaire guidé : on choisit quoi compter, puis les pièces se présentent une par une dans l'ordre des emplacements, avec un
// pavé de chiffres toujours au même endroit. À la fin : les écarts, une signature et le PIN d'un responsable. Le comptage
// reste sur l'appareil : une application fermée, un téléphone verrouillé ou un autre écran ouvert ne le perdent pas.
import { html, fmtInt, fmtEur, fmtRelative, plural, sumOf, typeDigit, typedDigits, natCompare } from '../../lib/text.js';
import { uid } from '../../lib/id.js';
import { icon, actions, $ } from '../dom.js';
import { patchHtml } from '../patch.js';
import { state, db, depot, can, run, storage, lockout, cached, screenState } from '../state.js';
import { stockOf, articleLocations, locCode, resolveEan } from '../../core/queries.js';
import { inventoryRows, inventoryScope } from '../../core/work.js';
import { commitInventory } from '../../core/ops.js';
import { verifyPin, can as roleCan } from '../../core/auth.js';
import { KEYS, LIMITS, ROLES } from '../../core/config.js';
import { pageHead, emptyState, thumb, voie, kpi, terminus } from '../components.js';
import { pinDialog, confirmDialog } from '../dialogs.js';
import { asksSite, siteSelect } from '../site.js';
import { navigate, refresh } from '../router.js';
import { feedback, haptic } from '../feedback.js';
import { toast } from '../toast.js';
import { listenWedge, openCamera } from '../codebar.js';
import { numpad, countField, addPack, hasKeyboard } from '../numpad.js';
import { signatureBox, watchSignature, isSigned, clearSignature, signatureImage } from '../signature.js';
import { checkOwnPin, serverInventory } from '../sync-ui.js';
import { exportTable, exportLabel } from '../export.js';
import { printDocument } from '../print.js';
import { moreButton, PAGE } from '../more.js';

const FEW = 5;
// `items` : [{ ean, was (stock enregistré quand la pièce a été comptée), real (null : pas encore comptée) }]
// `typed` : ce qui est écrit dans le champ, null tant qu'on n'y a pas touché ; `fresh` : le prochain chiffre remplace la quantité
const I = screenState(() => ({ phase: 'setup', depotId: null, scope: 'all', racks: new Set(), blind: true, items: [], at: 0, typed: null, fresh: true, focus: -1, ahead: FEW, behind: FEW, review: false, opId: '', since: '', by: null, done: null }));
let stopWedge = null;

// ── Brouillons sur l'appareil ── un par personne : sur une tablette partagée, l'un n'efface pas l'autre
const DRAFT_MS = 60 * 86_400_000;
function drafts() {
  try {
    const d = JSON.parse(storage.getItem(KEYS.session)) ?? {}; // jusqu'à la version 3 : un seul brouillon, au même endroit
    return Object.fromEntries(Object.entries(d.userId ? { [d.userId]: d } : d).filter(([, x]) => !x.since || Date.now() - Date.parse(x.since) < DRAFT_MS));
  } catch { return {}; }
}
function putDraft(draft) {
  if (!state.session) return;
  const { [state.session.user.id]: _, ...others } = drafts(), all = draft ? { ...others, [state.session.user.id]: draft } : others;
  try { if (Object.keys(all).length) storage.setItem(KEYS.session, JSON.stringify(all)); else storage.removeItem(KEYS.session); } catch { /* quota : le comptage continue en mémoire */ }
}
const saveDraft = () => putDraft({ depotId: I.depotId, scope: I.scope, racks: [...I.racks], blind: I.blind, at: I.at, opId: I.opId, since: I.since, items: I.items.map((i) => [i.ean, i.was, i.real]) });
const clearDraft = () => putDraft(null);
const whole = (n) => (Number.isInteger(n) && n >= 0 ? n : null);

/** Comptage commencé par la personne connectée sur cet appareil. (Une version précédente n'enregistrait pas le stock du moment.) */
function readDraft() {
  try {
    const d = drafts()[state.session.user.id];
    if (!d || !Object.hasOwn(db().depots, d.depotId)) return null;
    const items = d.items.map((i) => (Array.isArray(i) ? { ean: i[0], was: whole(i[1]), real: whole(i[2]) } : { ean: i.ean, was: stockOf(db(), d.depotId, i.ean), real: whole(i.real) }))
      .filter((i) => Object.hasOwn(db().articles, i.ean));
    return items.length ? { ...d, items, racks: Array.isArray(d.racks) ? d.racks : [], at: Math.min(whole(d.at ?? d.idx) ?? 0, items.length - 1) } : null;
  } catch { return null; }
}

/** Pour l'accueil : inventaire commencé et pas encore validé. @returns {{done:number, total:number}|null} */
export function openInventory() {
  const d = can('inventory') ? readDraft() : null;
  return d && { done: d.items.filter((i) => i.real !== null).length, total: d.items.length };
}

// ── Quoi compter ──
const rows = () => cached('inventory', () => inventoryRows(db(), depot().id));
const chosen = () => inventoryScope(rows(), I.scope, [...I.racks]);
const zone = (scope, racks) => ({ all: 'Tout le dépôt', rack: [...racks].sort(natCompare).map((r) => `Rack ${r}`).join(', '), old: 'Pas vérifiées depuis trois mois', low: 'Sous leur seuil' })[scope] ?? '';

function setupView() {
  const draft = readDraft();
  if (draft) return draftView(draft);
  const all = rows(), n = chosen().length;
  const racks = [...new Set(all.flatMap((r) => r.locs.map((l) => l.rack)).filter(Boolean))].sort(natCompare);
  const scopes = [
    ['all', 'Tout le dépôt', 'Chaque pièce, dans l\'ordre des emplacements', all.length],
    ['old', 'Pas vérifiées depuis trois mois', 'Les comptages du jour sont déjà pris en compte', all.filter((r) => r.old).length],
    ['low', 'Sous leur seuil', 'Épuisées ou presque : à vérifier avant de commander', all.filter((r) => r.low).length],
    ...(racks.length > 1 ? [['rack', 'Quelques racks', 'Pour avancer un peu chaque jour, ou se partager le dépôt', I.scope === 'rack' ? n : null]] : []),
  ];
  return html`<section>${pageHead({ title: 'Inventaire guidé', sub: depot().name })}
    <div class="pad stack">
      ${asksSite() ? html`<label class="field"><span class="field__label">Dépôt à compter</span>${siteSelect()}</label>` : ''}
      ${all.length ? html`<div class="field"><span class="field__label">Que comptez-vous ?</span>
        <div class="list choices" role="radiogroup" aria-label="Que comptez-vous ?">${scopes.map(([v, title, hint, count]) => html`<label class="row row--check" data-key="${v}"><input type="radio" name="scope" value="${v}" data-change="inv.scope" ${v === I.scope ? 'checked' : ''}><span class="row__body"><span class="row__title">${title}</span><span class="row__meta">${hint}</span></span><span class="row__qty num">${count === null ? '' : fmtInt(count)}</span></label>`)}</div>
        ${I.scope === 'rack' ? html`<div class="chips chips--wrap" role="group" aria-label="Racks à compter">${racks.map((r) => html`<button type="button" class="chip" data-key="${r}" data-action="inv.rack" data-value="${r}" aria-pressed="${String(I.racks.has(r))}">${r}<span class="chip__count">${fmtInt(all.filter((x) => x.locs.some((l) => l.rack === r)).length)}</span></button>`)}</div>` : ''}</div>
      <label class="check check--long"><input type="checkbox" data-change="inv.blind" ${I.blind ? 'checked' : ''}><span><strong>Comptage à l'aveugle</strong><span class="muted block">Le stock enregistré reste caché jusqu'à la fin : on compte vraiment, sans se laisser influencer.</span></span></label>`
        : emptyState({ icon: 'clipboard', title: 'Rien à compter ici', text: 'Ce dépôt n\'a encore ni stock, ni emplacement, ni seuil.' })}</div>
    ${all.length ? html`<div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="inv.start" ${n ? '' : 'disabled'}>${n ? html`<span>Compter <span class="num" data-flap>${fmtInt(n)}</span> ${n > 1 ? 'pièces' : 'pièce'}</span>` : I.scope === 'rack' && !I.racks.size ? 'Choisissez un rack' : 'Rien à compter'}</button></div>` : ''}</section>`;
}

/** Un inventaire commencé se termine, ou s'abandonne : jamais deux à la fois. */
function draftView(d) {
  const seen = d.items.filter((i) => i.real !== null).length, total = d.items.length;
  return html`<section>${pageHead({ title: 'Inventaire guidé', sub: db().depots[d.depotId].name })}
    <div class="pad"><section class="card supplier-card" data-testid="inv-draft"><header><h3 class="card__title">Inventaire en cours</h3>
        <p class="suggest__text">${[zone(d.scope, d.racks), d.since && `commencé ${fmtRelative(d.since)}`].filter(Boolean).join(' · ')}</p></header>
      <p class="job__progress inv__draft"><span><strong class="num">${fmtInt(seen)} / ${fmtInt(total)}</strong> ${total > 1 ? 'comptées' : 'comptée'}</span>${voie(seen, total, `${seen} pièces comptées sur ${total}`)}</p>
      <button type="button" class="btn btn--text" data-action="inv.discard">Abandonner cet inventaire</button></section></div>
    <div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="inv.resume">${seen < total ? 'Reprendre' : 'Voir le résultat'}</button></div></section>`;
}

// ── Compter ──
const cur = () => I.items[I.at];
const saved = () => (cur().real === null ? '' : String(cur().real));
const shown = () => I.typed ?? saved();
const stock = (ean) => stockOf(db(), I.depotId, ean);
const nextAt = () => I.items.findIndex((i, n) => n > I.at && i.real === null);
/** Emplacements de la pièce, celui devant lequel on se trouve d'abord. */
const places = (ean) => { const locs = articleLocations(db(), ean, I.depotId); return I.scope === 'rack' ? [...locs].sort((a, b) => Number(I.racks.has(b.rack)) - Number(I.racks.has(a.rack))) : locs; };
const plate = (ean, cls) => { const l = places(ean)[0]; return l ? html`<span class="${cls} num">${locCode(l)}</span>` : html`<span class="${cls} ${cls}--none num">—</span>`; };

function card() {
  const it = cur(), a = db().articles[it.ean], [loc, ...others] = places(it.ean);
  return html`<article class="card count-card station" data-testid="inv-now" data-ean="${it.ean}">
    <div class="station__top">${loc ? html`<span class="plaque num" data-flap>${locCode(loc)}</span>` : html`<span class="muted">Sans emplacement</span>`}
      <button type="button" class="icon-btn icon-btn--soft" data-action="inv.camera" aria-label="Compter au scan">${icon('camera')}</button></div>
    <div class="count-card__what">${thumb(a, 'thumb--lg')}<div class="grow"><h3 data-testid="inv-name">${a.name}</h3><p class="muted">${others.length ? `Aussi en ${others.map(locCode).join(', ')} : comptez le tout` : I.blind ? a.ref || a.family : `${fmtInt(stock(it.ean))} en stock d'après l'application`}</p></div></div>
    ${countField({ id: 'inv-qty', article: a, text: shown(), sys: I.blind ? null : stock(it.ean), submit: 'inv.next', type: 'inv.type', add: 'inv.pack' })}
    ${numpad('inv.key')}</article>`;
}

/** Action principale : la pièce suivante ; stock visible et rien de saisi, un appui suffit à dire que c'est juste. */
const goLabel = () => (!I.blind && shown() === '' ? html`${icon('check')}${fmtInt(stock(cur().ean))}, c'est juste` : I.review || nextAt() < 0 ? 'Terminer' : 'Suivante');

const line = (i) => html`<li data-key="${i.ean}"><button type="button" class="row row--compact check-row ${i.real === null ? '' : 'is-done'}" data-action="inv.goto" data-ean="${i.ean}">${plate(i.ean, 'pick-loc')}<span class="row__body"><span class="row__title">${db().articles[i.ean].name}</span></span>${i.real === null ? '' : html`<span class="row__qty num">${fmtInt(i.real)}</span>`}</button></li>`;
function lines(key, title, list, limit) {
  if (!list.length) return '';
  if (list.length === limit + 1) limit++; // une ligne de plus prend moins de place que le bouton
  const more = list.length - limit;
  return html`<section data-key="${key}"><header class="section-head"><h3 class="eyebrow">${title}</h3></header><ul class="list list--long" data-flip>${list.slice(0, limit).map(line)}</ul>
    ${limit > FEW ? moreButton('inv.more', limit, list.length) : more > 0 ? html`<div class="pad center"><button type="button" class="btn btn--text" data-action="inv.more" data-value="${key}">Voir les ${fmtInt(more)} autres</button></div>` : ''}</section>`;
}

function countView() {
  const done = I.items.filter((i) => i.real !== null).length, total = I.items.length;
  const todo = I.items.filter((i) => i.real === null && i !== cur()), past = I.items.filter((i) => i.real !== null && i !== cur()).reverse();
  return html`<section class="inv"><h2 class="sr-only">Inventaire guidé</h2>
    <div class="job__progress inv__progress">${voie(done, total, `${done} pièces comptées sur ${total}`)}
      <div class="flex inv__line"><p class="grow"><strong class="num" data-testid="inv-progress"><span data-flap>${fmtInt(done)}</span> / ${fmtInt(total)}</strong> ${total > 1 ? 'comptées' : 'comptée'}${I.scope === 'rack' ? html`<span class="inv__zone"> · ${zone('rack', I.racks)}</span>` : ''}</p>
        <button type="button" class="btn btn--text" data-action="inv.prev" ${I.at ? '' : 'disabled'}>${icon('back', 'i--sm')}Précédente</button></div></div>
    <div class="pad station__now" id="inv-card">${card()}</div>
    <div class="inv__lists">${lines('ahead', 'Ensuite', todo, I.ahead)}${lines('behind', 'Comptées', past, I.behind)}
      ${done && todo.length && !I.review ? html`<div class="pad center" data-key="stop"><button type="button" class="btn btn--secondary" data-action="inv.stop">M'arrêter là et voir le résultat</button></div>` : ''}</div>
    <div class="sticky-action job__go"><button type="button" class="btn btn--secondary" data-action="inv.skip">Passer</button><button type="button" class="btn btn--primary" data-action="inv.next" id="inv-go">${goLabel()}</button></div></section>`;
}

/** Pendant la saisie, seules la carte et l'action principale changent : la touche répond dans l'instant. */
function paintCard() {
  const host = $('#inv-card');
  if (!host) return;
  patchHtml(host, html`${card()}`);
  patchHtml($('#inv-go'), html`${goLabel()}`);
}

// ── Écarts, signature, PIN ──
const counted = () => I.items.filter((i) => i.real !== null);
const worth = (i) => (i.real - i.was) * (db().articles[i.ean].price || 0);
/** Écarts, le plus coûteux d'abord. */
const gaps = () => counted().filter((i) => i.real !== i.was).sort((a, b) => Math.abs(worth(b)) - Math.abs(worth(a)) || Math.abs(b.real - b.was) - Math.abs(a.real - a.was));
const signed = (n, fmt = fmtInt) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${fmt(Math.abs(n))}`;
const euros = (n) => fmtEur(n, true);

/** Responsables qui peuvent valider pour ce dépôt, la personne connectée d'abord. */
function validators() {
  const me = state.session.user.id;
  return Object.values(db().users).filter((u) => ROLES[u.role] && roleCan(u.role, 'inventory') && (roleCan(u.role, 'depot.any') || u.depotId === I.depotId))
    .sort((a, b) => Number(b.id === me) - Number(a.id === me) || a.name.localeCompare(b.name, 'fr'));
}

function summaryView() {
  const list = gaps(), left = I.items.filter((i) => i.real === null), seen = counted(), right = seen.filter((i) => i.real === i.was), value = list.reduce((n, i) => n + worth(i), 0);
  const people = validators(), me = state.session.user.id;
  return html`<section>${pageHead({ title: 'Résultat', sub: `${plural(seen.length, 'pièce comptée', 'pièces comptées')} · ${db().depots[I.depotId].name}` })}
    <div class="kpis kpis--3">${kpi({ label: 'Stock juste', value: fmtInt(right.length), tone: 'green' })}${kpi({ label: list.length > 1 ? 'Écarts' : 'Écart', value: fmtInt(list.length), tone: list.length ? 'red' : '' })}${kpi({ label: left.length > 1 ? 'Pas comptées' : 'Pas comptée', value: fmtInt(left.length) })}</div>
    ${list.length ? html`<section data-key="gaps" data-testid="inv-gaps"><header class="section-head"><h3 class="eyebrow">Écarts constatés</h3>${value ? html`<strong class="num ${value < 0 ? 'text-red' : ''}">${signed(value, euros)}</strong>` : ''}</header>
      <ul class="list list--long">${list.map((i) => html`<li data-key="${i.ean}"><button type="button" class="row row--compact" data-action="inv.goto" data-ean="${i.ean}">${plate(i.ean, 'pick-loc')}<span class="row__body"><span class="row__title">${db().articles[i.ean].name}</span><span class="row__meta">${plural(i.was, 'attendue')}, ${plural(i.real, 'comptée')}</span></span><span class="row__qty num ${i.real < i.was ? 'row__qty--out' : 'row__qty--in'}">${signed(i.real - i.was)}</span></button></li>`)}</ul>
      <p class="muted pad inv__hint">Un doute ? Touchez la pièce pour la recompter.</p></section>`
      : html`<div class="pad"><p class="today__clear">${icon('check')}<span>Aucun écart : le stock enregistré est confirmé.</span></p></div>`}
    ${left.length ? html`<section data-key="left"><header class="section-head"><h3 class="eyebrow">Pas comptées</h3><button type="button" class="btn btn--text" data-action="inv.rest">${left.length > 1 ? `Compter les ${fmtInt(left.length)} restantes` : 'La compter'}</button></header>
      <ul class="list">${left.slice(0, FEW).map(line)}</ul><p class="muted pad inv__hint">${left.length > FEW ? `… et ${plural(left.length - FEW, 'autre')}. ` : ''}Leur stock ne changera pas.</p></section>` : ''}
    ${right.length ? html`<div class="list inv__right" data-key="right"><details class="fold"><summary class="row row--compact"><span class="row__body"><span class="row__title">${right.length > 1 ? 'Pièces au stock juste' : 'Pièce au stock juste'}</span></span><span class="row__qty num">${fmtInt(right.length)}</span></summary><ul class="list list--long">${right.map(line)}</ul></details></div>` : ''}
    ${seen.length ? html`<section class="pad stack" data-key="sign"><header class="flex flex--between"><h3 class="card__title">Signature</h3><button type="button" class="btn btn--text" data-action="inv.sig.clear">Effacer</button></header>
      ${signatureBox()}
      ${people.length > 1 ? html`<label class="field"><span class="field__label">Responsable qui valide</span><select class="select" data-change="inv.by">${people.map((u) => html`<option value="${u.id}" ${u.id === I.by ? 'selected' : ''}>${u.name}${u.id === me ? ' (vous)' : ''}</option>`)}</select></label>` : ''}</section>` : ''}
    ${seen.length ? html`<div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="inv.validate">${icon('shield')}Valider l'inventaire</button></div>` : ''}</section>`;
}

function doneView() {
  const d = I.done, n = d.list.length;
  return html`<section>${terminus({ title: 'Inventaire validé', from: 'Comptage', to: d.depot,
    text: `${plural(d.lines.length, 'pièce comptée', 'pièces comptées')}, ${n ? plural(n, 'correction enregistrée', 'corrections enregistrées') : 'aucune correction'}. Validé par ${d.by}.${d.moved ? ` ${d.moved > 1 ? `${fmtInt(d.moved)} pièces ont` : 'Une pièce a'} bougé depuis le comptage : l'écart est appliqué au stock du moment.` : ''}`,
    actions: html`<button type="button" class="btn btn--primary btn--block" data-action="inv.home">Retour à l'accueil</button>
      <div class="grid2"><button type="button" class="btn btn--secondary" data-action="inv.print">${icon('printer')}Imprimer</button><button type="button" class="btn btn--secondary" data-action="inv.export">${icon('download')}${exportLabel()}</button></div>` })}</section>`;
}

const VIEWS = { setup: setupView, count: countView, summary: summaryView, done: doneView };

/** Une pièce supprimée du catalogue pendant l'inventaire le quitte aussi. */
function prune() {
  if (I.phase !== 'count' && I.phase !== 'summary') return;
  const here = cur()?.ean;
  I.items = I.items.filter((i) => Object.hasOwn(db().articles, i.ean));
  I.at = Math.max(0, I.items.findIndex((i) => i.ean === here));
  if (!I.items.length) { clearDraft(); I.phase = 'setup'; }
}

export const inventoryRoute = {
  title: 'Inventaire', back: true, nav: null, perm: 'inventory', awake: true,
  render(r) {
    if (r.via === 'new') Object.assign(I, { phase: 'setup', done: null });
    prune();
    return VIEWS[I.phase]();
  },
  mount() {
    stopWedge?.();
    stopWedge = listenWedge(countByScan);
    if (I.phase === 'summary') watchSignature();
    // Vrai clavier : le champ est prêt pour chaque nouvelle pièce. (Au doigt, le pavé suffit.)
    if (I.phase === 'count' && I.focus !== I.at && hasKeyboard()) { I.focus = I.at; const f = $('#inv-qty'); f.focus({ preventScroll: true }); f.select(); }
  },
  unmount() {
    stopWedge?.(); stopWedge = null;
    if (I.phase === 'count' && state.session) { keep(); saveDraft(); }
    I.focus = -1;
  },
};

function show(phase) {
  Object.assign(I, { phase, typed: null, fresh: true, focus: -1 });
  refresh();
  window.scrollTo(0, 0);
}
function open(at) {
  Object.assign(I, { at, typed: null, fresh: true });
  saveDraft();
  refresh();
}

/** Retient la quantité écrite pour la pièce affichée. @returns {boolean} false si elle est illisible */
function keep() {
  if (I.typed === null) return true;
  const n = sumOf(I.typed), it = cur();
  if (I.typed === '') { it.real = null; return true; }
  if (Number.isNaN(n) || n > LIMITS.maxStock) return false;
  Object.assign(it, { real: n, was: stock(it.ean) });
  return true;
}
const refuse = (message) => { feedback('error'); toast(message, { tone: 'error', key: 'inv' }); };

/** Pièce suivante encore à compter, ou résultat quand on arrive au bout (ou qu'on était venu recompter un écart). */
function advance() {
  const next = I.review ? -1 : nextAt();
  I.review = false;
  if (next < 0) { saveDraft(); show('summary'); } else open(next);
}

function write(text, fresh = false) {
  Object.assign(I, { typed: text, fresh });
  paintCard();
}

/**
 * Comptage au scan : la pièce affichée → +1 ; une autre pièce de l'inventaire → elle s'affiche et compte 1.
 * @returns {boolean} true pour continuer la lecture (caméra)
 */
function countByScan(code) {
  if (I.phase !== 'count') return true;
  if (I.typed === saved()) I.typed = null; // la douchette avait commencé à écrire dans le champ : ce n'est pas une saisie
  const ean = resolveEan(db(), code);
  const at = ean ? I.items.findIndex((i) => i.ean === ean) : -1;
  if (at < 0) {
    const home = ean ? articleLocations(db(), ean, I.depotId)[0] : null;
    refuse(!ean ? `Code ${code} inconnu du catalogue.` : `${db().articles[ean].name} n'est pas dans cet inventaire${home ? ` : sa place est en ${locCode(home)}` : ''}.`);
    return true;
  }
  if (at !== I.at) { keep(); open(at); }
  feedback('scan');
  write(String((sumOf(shown()) || 0) + 1), true);
  return true;
}

function begin() {
  const list = chosen();
  Object.assign(I, { depotId: depot().id, at: 0, ahead: FEW, behind: FEW, review: false, by: null, opId: uid(), since: new Date().toISOString(), items: list.map((r) => ({ ean: r.ean, was: r.qty, real: null })) });
  saveDraft();
  show('count');
}

/** Vérifie le PIN du responsable et enregistre. @returns {Promise<{ok?:boolean, moved?:number, error?:string}|false>} */
async function approve(u, pin, params) {
  const wait = (ms) => ({ error: `Trop d'essais. Réessayez dans ${Math.ceil(ms / 1000)} s.` });
  const me = u.id === state.session.user.id;
  if (state.serverMode) {
    const own = me ? await checkOwnPin(pin) : null;
    if (own && !own.ok) return own.retryMs ? wait(own.retryMs) : { error: own.error };
    if (!own) {
      const r = await serverInventory({ userId: u.id, pin, opId: I.opId, params });
      return r.ok ? r : r.retryMs ? wait(r.retryMs) : { error: r.error };
    }
  } else {
    const st = lockout.status(u.id);
    if (st.locked) return wait(st.remainingMs);
    if (!(await verifyPin(u.pin, pin))) { const f = lockout.fail(u.id); return f.remainingMs ? wait(f.remainingMs) : false; }
    lockout.success(u.id);
  }
  try { return { ok: true, moved: run(commitInventory, { ...params, validator: { name: u.name } }).conflicts }; } catch (e) { if (!e.isOpError) throw e; return { error: e.message }; }
}

async function validate() {
  if (!isSigned()) {
    refuse('Signez dans le cadre pour valider.');
    $('.sig').scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  const people = validators(), u = people.find((x) => x.id === I.by) ?? people[0];
  const signature = signatureImage(), lines = counted().map((i) => ({ ean: i.ean, real: i.real, was: i.was }));
  // Ce qui change le stock est relevé avant l'enregistrement : le procès-verbal dit ce qui a été constaté
  const report = { at: new Date(), by: u.name, depot: db().depots[I.depotId].name, signature, list: gaps().map(reportRow), lines: counted().map(reportRow) };
  const r = await pinDialog({
    title: u.id === state.session.user.id ? 'Votre PIN' : `PIN de ${u.name}`, message: 'Il confirme les quantités comptées et corrige le stock.',
    expected: u.pin?.len || u.pinLen || 0, verify: (pin) => approve(u, pin, { depotId: I.depotId, lines, signature }),
  });
  if (!r) return;
  I.done = { ...report, moved: r.moved };
  clearDraft();
  feedback('ok');
  show('done');
}
const reportRow = (i) => { const l = places(i.ean)[0], a = db().articles[i.ean]; return { loc: l ? locCode(l) : '', name: a.name, ean: i.ean, was: i.was, real: i.real, gap: i.real - i.was, value: worth(i) }; };

function printReport() {
  const d = I.done, value = d.list.reduce((n, l) => n + l.value, 0);
  printDocument({
    title: 'Procès-verbal d\'inventaire', subtitle: d.depot, now: d.at, meta: plural(d.lines.length, 'pièce comptée', 'pièces comptées'),
    columns: [{ label: 'Emplacement' }, { label: 'Désignation' }, { label: 'EAN' }, { label: 'Attendu', num: true }, { label: 'Compté', num: true }, { label: 'Écart', num: true }, { label: 'Valeur', num: true }],
    rows: d.list.map((l) => [l.loc || '—', l.name, l.ean, l.was, l.real, signed(l.gap), l.value ? signed(l.value, euros) : '—']),
    notes: d.list.length ? `${plural(d.list.length, 'écart')}${value ? ` pour ${signed(value, euros)}` : ''}. Les autres pièces comptées correspondaient au stock enregistré.` : 'Aucun écart : toutes les pièces comptées correspondaient au stock enregistré.',
    signed: { image: d.signature, by: d.by },
  });
}

export function initInventory() {
  actions({
    'inv.scope': (el) => { I.scope = el.value; refresh(); },
    'inv.rack': (el) => { const r = el.dataset.value; if (!I.racks.delete(r)) I.racks.add(r); refresh(); },
    'inv.blind': (el) => { I.blind = el.checked; },
    'inv.start': begin,
    'inv.resume'() {
      const d = readDraft();
      Object.assign(I, { depotId: d.depotId, scope: d.scope === 'alert' ? 'low' : d.scope, racks: new Set(d.racks), blind: d.blind !== false, items: d.items, at: d.at, opId: d.opId || uid(), since: d.since || '', ahead: FEW, behind: FEW, review: false, by: null });
      show(I.items.some((i) => i.real === null) ? 'count' : 'summary');
    },
    async 'inv.discard'() {
      if (!(await confirmDialog({ title: 'Abandonner l\'inventaire en cours ?', message: 'Les quantités déjà comptées seront perdues.', confirmLabel: 'Abandonner', danger: true }))) return;
      clearDraft();
      refresh();
    },
    'inv.camera': () => openCamera({ title: 'Compter au scan', hint: 'Chaque lecture ajoute 1 à la pièce scannée', onCode: countByScan }),
    'inv.key'(el) { haptic('tick'); write(typeDigit(shown(), el.dataset.digit, I.fresh)); },
    'inv.type': (el) => write(typedDigits(el.value)),
    'inv.pack': () => write(addPack(shown(), db().articles[cur().ean]), true),
    'inv.next'() {
      if (!I.blind && shown() === '') I.typed = String(stock(cur().ean));
      if (!keep()) { refuse('Quantité illisible.'); return; }
      if (cur().real === null) { refuse('Combien y en a-t-il ? Tapez 0 si la case est vide, ou « Passer ».'); return; }
      haptic('ok');
      advance();
    },
    'inv.stop'() { keep(); saveDraft(); show('summary'); },
    'inv.skip'() { Object.assign(I, { typed: null }); cur().real = null; advance(); },
    'inv.prev'() { keep(); open(I.at - 1); },
    'inv.goto'(el) {
      const at = I.items.findIndex((i) => i.ean === el.dataset.ean);
      if (I.phase === 'count') { keep(); open(at); window.scrollTo({ top: 0, behavior: 'smooth' }); } else { Object.assign(I, { at, review: true }); show('count'); }
    },
    'inv.rest'() { Object.assign(I, { at: I.items.findIndex((i) => i.real === null), review: false }); show('count'); },
    'inv.more'(el) { if (el.dataset.value) I[el.dataset.value] = PAGE; else { I.ahead += PAGE; I.behind += PAGE; } refresh(); },
    'inv.by': (el) => { I.by = el.value; },
    'inv.sig.clear': () => clearSignature(),
    'inv.validate': validate,
    'inv.print': printReport,
    'inv.export': () => exportTable('inventaire', [
      { label: 'Emplacement', get: (l) => l.loc }, { label: 'Désignation', get: (l) => l.name }, { label: 'EAN', get: (l) => l.ean },
      { label: 'Attendu', get: (l) => l.was }, { label: 'Compté', get: (l) => l.real }, { label: 'Écart', get: (l) => l.gap }, { label: 'Valeur de l\'écart (€)', get: (l) => Math.round(l.value * 100) / 100 },
    ], I.done.lines, 'Inventaire'),
    'inv.home': () => navigate('home'),
  });
}

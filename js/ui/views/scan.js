// Scan continu : entrée, sortie ou transfert sans quitter l'écran.
//   Une par une : caméra (ou saisie, ou douchette) → fiche de la pièce → quantité → Valider → l'écran se réarme.
//   En lot      : chaque code lu s'ajoute à la liste et la caméra ne s'arrête pas ; une seule validation pour tout.
// Rien à confirmer avant, « Annuler » après. Tout l'écran est décrit par render() ; seule la vidéo est tenue à part
// (data-keep) : une mise à jour, même venue d'un autre appareil, ne l'interrompt jamais.
import { html, fmtInt, toInt, fmtRelative, plural } from '../../lib/text.js';
import { isCode, hasValidCheck, nextInternalEan } from '../../lib/ean.js';
import { parseLocationPayload } from '../../lib/qr.js';
import { icon, actions, $, val } from '../dom.js';
import { db, depot, can, run, prefs, screenState } from '../state.js';
import { moveStock, createTransfer, undoMovement, cancelTransfer, createParcel, settleParcel } from '../../core/ops.js';
import { moveBatch, takeForJob } from '../../core/ops-work.js';
import { stockOf, articleLocations, locCode, families, depotLocationCodes, levelOf, stockStatus, resolveEan } from '../../core/queries.js';
import { jobsWaitingFor, jobName } from '../../core/work.js';
import { searchArticles, pieceRow } from '../../core/find.js';
import { REASONS, LIMITS } from '../../core/config.js';
import { thumb, statusPill, segmented, articleRow, miniQty, filePick } from '../components.js';
import { createScanner, scannerAvailable, cameraErrorMessage, decodePhoto } from '../scanner.js';
import { openSheet } from '../dialogs.js';
import { feedback } from '../feedback.js';
import { toast, dismissToast } from '../toast.js';
import { touch } from '../session.js';
import { refresh, replaceHash, navigate } from '../router.js';
import { listenWedge } from '../codebar.js';
import { recents, remember } from '../habits.js';
import { lotOf, saveLot, addToLot, setLotQty } from '../lot.js';
import { askCount, recordCount, undoGroup } from '../quick.js';
import { still } from '../motion.js';
import { dueForCount } from './count.js';
import { aiReady, photoRow } from '../ai.js';
import { recognise } from './photo.js';

const MODES = { in: 'Entrée de stock', out: 'Sortie de stock', transfer: 'Transfert' };
const VERBS = { in: 'Valider l\'entrée', out: 'Valider la sortie', transfer: 'Créer le transfert' };
const PRESETS = [5, 10, 25];
/** Après une sortie, « il devrait en rester 6, c'est juste ? » n'est demandé que si cela se voit d'un coup d'œil. */
const GLANCE = 20;

const blank = () => ({ ean: null, qty: 1, reason: '', jobId: '', loc: '', draft: { name: '', family: '', threshold: '' } });
// `done` : opérations de la session (récapitulatif, annulation après la disparition du message)
const S = screenState(() => ({ mode: 'out', ...blank(), toDepotId: '', done: [], q: '', cam: 'idle', camError: '', torch: false, check: null, last: '', focus: '' }));
let scanner = null;
let stopWedge = null;
let searchTimer = null;
let seq = 0;
let validatedAt = 0;

const otherDepots = () => Object.values(db().depots).filter((d) => d.id !== depot().id);
const open = (mode) => Object.hasOwn(MODES, mode ?? '') && (mode !== 'transfer' || otherDepots().length > 0);
const usual = () => { const m = prefs.get('scanMode', 'out'); return open(m) ? m : 'out'; };
const inLot = () => prefs.get('scanLot', false);
const takes = () => S.mode !== 'in'; // l'opération retire du stock d'ici
const target = (lot) => { const id = lot?.toDepotId || S.toDepotId; return otherDepots().find((d) => d.id === id) ?? otherDepots()[0]; };
/** Un ordinateur garde le curseur dans le champ ; un téléphone n'ouvre pas son clavier tout seul. */
const hasKeyboard = () => matchMedia('(hover: hover) and (pointer: fine)').matches;
const signed = (n) => `${S.mode === 'in' ? '+' : '−'}${fmtInt(n)}`;

// ── Écran ──
function render(r) {
  S.mode = r.rest[0];
  if (r.via !== 'update') {
    const pre = r.params.get('ean');
    if (pre && isCode(pre)) choose(pre);
  }
  const lot = inLot() && !S.ean ? lotOf(S.mode) : null;
  const a = S.ean ? db().articles[S.ean] : null;
  return html`<section class="scan ${S.ean ? 'is-picked' : ''} ${lot?.lines.length ? 'is-lot' : ''} ${S.check && !S.ean ? 'is-asked' : ''}" data-mode="${S.mode}">
    <div class="scan__mode">${segmented({ action: 'scan.mode', value: S.mode, label: 'Type d\'opération', items: [
      { value: 'in', label: 'Entrée', tone: 'in', icon: 'in' }, { value: 'out', label: 'Sortie', tone: 'out', icon: 'out' },
      ...(otherDepots().length ? [{ value: 'transfer', label: 'Transfert', tone: 'transfer', icon: 'swap' }] : [])] })}</div>
    <div class="scan__aim">${camera(lot)}${S.ean ? '' : finder()}</div>
    <div class="scan__work">${S.ean ? (a ? knownCard(a) : unknownCard()) : html`${S.check ? checkCard() : ''}${lot?.lines.length ? lotList(lot) : S.check || S.q ? '' : hints(lot)}`}</div>
    ${foot(a, lot)}
  </section>`;
}

/** Viseur : une grande plaque au repos, la vidéo ensuite ; réduit à une bande pendant qu'une fiche est ouverte. */
function camera(lot) {
  const on = S.cam === 'live' || S.cam === 'paused';
  const waiting = inLot() ? lotOf(S.mode).lines.length : 0;
  const plate = {
    idle: () => html`${icon('scan', 'i--xl')}<span class="scanner__title">Appuyer pour scanner</span><span class="scanner__hint">${lot ? 'Chaque code lu s\'ajoute à la liste' : 'Code-barres, ou QR d\'emplacement'}</span>`,
    starting: () => html`<span class="spinner" role="status"></span><span class="scanner__hint">Démarrage de la caméra…</span>`,
    error: () => html`${icon('camera', 'i--xl')}<span class="scanner__title">Caméra indisponible</span><span class="scanner__hint">${S.camError}</span><span class="scanner__retry">Réessayer</span>`,
  }[S.cam];
  return html`<div class="scanner" id="scanner" data-state="${S.cam}">
    <div id="scanner-video" class="scanner__video" data-keep></div>
    <div class="reticle" aria-hidden="true"><i class="reticle__c reticle__c--tl"></i><i class="reticle__c reticle__c--tr"></i><i class="reticle__c reticle__c--bl"></i><i class="reticle__c reticle__c--br"></i><i class="reticle__line"></i></div>
    ${plate ? html`<button type="button" class="scanner__start" data-action="scan.camera">${plate()}</button>` : ''}
    <div class="scanner__bar">
      <button type="button" class="scanner__lot" data-action="scan.lot" aria-pressed="${String(inLot())}">${icon('list', 'i--sm')}En lot${waiting ? html`<span class="scanner__count num">${waiting}</span>` : ''}</button>
      ${on ? html`${S.cam === 'live' && scanner?.hasTorch() ? html`<button type="button" class="scanner__btn" data-key="torch" data-action="scan.torch" aria-label="Lampe torche" aria-pressed="${String(S.torch)}">${icon('flash')}</button>` : ''}
        <button type="button" class="scanner__btn" data-key="stop" data-action="scan.camera.stop" aria-label="Arrêter la caméra">${icon('x')}</button>`
        : filePick({ id: 'scan-photo', change: 'scan.photo', accept: 'image/*', camera: true, cls: 'scanner__btn', label: html`<span class="sr-only">Lire un code sur une photo</span>${icon('camera')}` })}
    </div>
  </div>`;
}

const finder = () => html`<div class="scan__find">
  <form class="codebar" data-submit="scan.find" role="search">
    <span class="codebar__icon" aria-hidden="true">${icon('search')}</span>
    <input class="input codebar__input" name="q" id="scan-q" type="text" inputmode="search" enterkeyhint="search" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Nom de la pièce ou code" aria-label="Nom de la pièce ou code" value="${S.q}" data-scan-target data-input="scan.search">
  </form>
  <div id="scan-suggest" aria-live="polite">${S.q ? suggestions(S.q) : ''}</div></div>`;

function suggestions(q) {
  const rows = searchArticles(db(), depot().id, { q, limit: 6 });
  const digits = /^\d+$/.test(q);
  const creates = can('article.create') && S.mode === 'in' && !digits && q.length >= 2;
  return html`<div class="list scan__suggest">
    ${digits && isCode(q) && !resolveEan(db(), q) ? html`<button type="button" class="row" data-action="scan.pick" data-ean="${q}"><span class="row__lead thumb">${icon('barcode')}</span><span class="row__body"><span class="row__title">Utiliser le code ${q}</span><span class="row__meta">Code inconnu${S.mode === 'in' ? ' — vous pourrez créer la pièce' : ''}</span></span></button>` : ''}
    ${rows.map((x) => articleRow(x, { action: 'scan.pick', q }))}
    ${creates ? html`<button type="button" class="row" data-action="scan.newcode"><span class="row__lead thumb">${icon('plus')}</span><span class="row__body"><span class="row__title">Créer « ${q} » sans code-barres</span><span class="row__meta">Un code interne EAN-13 sera généré (étiquette imprimable)</span></span></button>` : ''}
    ${!rows.length && !digits && !creates ? html`<p class="muted pad">Aucune pièce ne correspond.</p>` : ''}
    ${!rows.length && !digits ? photoRow('Chercher par photo', 'Avec la pièce sous les yeux') : ''}</div>`;
}

const noCode = () => (aiReady() ? html`<div class="list scan__suggest" data-key="photo">${photoRow('Pas de code sur la pièce ?', 'La reconnaître par photo')}</div>` : '');

/** Rien en cours : les dernières pièces de la personne, à portée du pouce. */
function hints(lot) {
  const rows = recents().map((ean) => db().articles[ean]).filter(Boolean).slice(0, 4);
  if (!rows.length) return html`<div class="scan__tips" data-key="tips"><p>${icon('scan', 'i--sm')} ${lot ? 'Scannez les pièces l\'une après l\'autre : elles s\'ajoutent à la liste, que vous validez en une fois.' : 'Scannez une pièce : sa fiche s\'ouvre, il ne reste que la quantité.'}</p></div>${noCode()}`;
  return html`<section data-key="recents"><h3 class="scan__title">Vos dernières pièces</h3><div class="list scan__suggest">${rows.map((x) => articleRow(pieceRow(db(), depot().id, x), { action: 'scan.pick' }))}</div>${noCode()}</section>`;
}

/** L'action principale reste sous le pouce, quelle que soit la longueur de la fiche ou de la liste. */
function foot(a, lot) {
  if (S.ean) {
    if (!a && (S.mode !== 'in' || !can('article.create'))) return '';
    const max = a && takes() ? stockOf(db(), depot().id, a.ean) : Infinity;
    return html`<div class="sticky-action scan__go"><button type="button" class="btn btn--${S.mode} btn--block scan-card__go" data-action="scan.confirm" ${S.qty < 1 || S.qty > max ? 'disabled' : ''}>${a ? (S.jobId ? 'Prélever' : VERBS[S.mode]) : 'Créer et recevoir'} (${signed(S.qty)})</button></div>`;
  }
  if (lot?.lines.length) {
    const units = lot.lines.reduce((n, l) => n + l.qty, 0), to = target(lot);
    const over = lot.lines.filter(tooMany).length;
    if (over) return html`<div class="sticky-action scan__go"><button type="button" class="btn btn--secondary btn--block" data-action="scan.lot.fix" data-testid="lot-fix">${icon('alert', 'i--sm')}${plural(over, 'quantité dépasse', 'quantités dépassent')} le stock</button></div>`;
    return html`<div class="sticky-action scan__go"><button type="button" class="btn btn--${S.mode} btn--block" data-action="scan.lot.go" data-testid="lot-go">${{ in: 'Entrer', out: 'Sortir', transfer: 'Envoyer' }[S.mode]} ${plural(units, 'pièce')}${S.mode === 'transfer' ? ` à ${to.code || to.name}` : ''}</button></div>`;
  }
  const live = S.done.filter((e) => !e.undone);
  if (!live.length) return '';
  const sum = (sign) => live.filter((e) => e.sign === sign).reduce((n, e) => n + e.units, 0);
  const [came, left] = [sum(1), sum(-1)];
  return html`<div class="recap"><button type="button" class="recap__sum" data-action="scan.history" aria-label="Voir les opérations de la session">${icon('check', 'i--sm')} <strong>${live.length}</strong> opération${live.length > 1 ? 's' : ''}${came ? html` <span class="recap__in">+${fmtInt(came)}</span>` : ''}${left ? html` <span class="recap__out">−${fmtInt(left)}</span>` : ''}</button>
    <button type="button" class="btn btn--text" data-action="scan.history">Voir</button>
    <button type="button" class="btn btn--text" data-action="scan.done">Terminer</button></div>`;
}

// ── Fiche de la pièce lue ──
/** `max` : stock disponible quand l'opération en retire ; sinon null. */
function qtyBlock(max = null) {
  const over = max !== null && S.qty > max;
  return html`<div class="field"><span class="field__label">Quantité</span>
    <div class="qty"><button type="button" class="qty__btn" data-action="scan.qty" data-delta="-1" aria-label="Moins un">${icon('minus')}</button>
      <input class="qty__input" name="qty" type="number" inputmode="numeric" min="1" ${max !== null ? html`max="${Math.max(1, max)}" aria-describedby="scan-over"` : ''} step="1" value="${S.qty || ''}" aria-label="Quantité" data-ean="${S.ean}" data-input="scan.qty.input" data-change="scan.qty.end">
      <button type="button" class="qty__btn" data-action="scan.qty" data-delta="1" aria-label="Plus un">${icon('plus')}</button></div>
    <div class="presets">${PRESETS.map((n) => html`<button type="button" class="chip" data-action="scan.qty" data-delta="${n}">+${n}</button>`)}${max > 1 ? html`<button type="button" class="chip" data-action="scan.qty.set" data-value="${max}">Tout (${fmtInt(max)})</button>` : ''}</div>
    ${max !== null ? html`<p class="field__error" id="scan-over" role="status" ${over ? '' : 'hidden'}>Stock insuffisant : ${fmtInt(max)} disponible${max > 1 ? 's' : ''} ici.</p>` : ''}</div>`;
}

/** Pour quoi ? Les réparations qui attendent cette pièce d'abord, puis les motifs habituels. */
function purpose(jobs = [], reason = S.reason, action = 'scan.reason') {
  const list = REASONS[S.mode];
  if (!list) return '';
  return html`<div class="field"><span class="field__label">${jobs.length ? 'Pour' : 'Motif (facultatif)'}</span><div class="chips chips--edge" role="group" aria-label="${jobs.length ? 'Pour quelle réparation ou quel motif' : 'Motif'}">
    ${jobs.slice(0, 5).map(({ job, left }) => html`<button type="button" class="chip fam-rose" data-key="${job.id}" data-action="scan.job" data-id="${job.id}" aria-pressed="${String(S.jobId === job.id)}">${icon('wrench', 'i--sm')}${jobName(job)}<span class="chip__count num">${fmtInt(left)}</span></button>`)}
    ${list.filter((r) => !jobs.length || r !== 'Réparation').map((r) => html`<button type="button" class="chip" data-key="${r}" data-action="${action}" data-value="${r}" aria-pressed="${String(reason === r)}">${r}</button>`)}</div></div>`;
}

const locField = (def, locs = []) => html`<div class="field"><label class="field__label" for="scan-loc">Rangement${def ? ` (par défaut ${def})` : ''}</label>
  <input class="input input--mono" id="scan-loc" name="loc" list="scan-locs" autocomplete="off" autocapitalize="characters" placeholder="R1-A2-E1" value="${S.loc || def}" data-ean="${S.ean}" data-input="scan.loc">
  <datalist id="scan-locs">${depotLocationCodes(db(), depot().id).map((c) => html`<option value="${c}"></option>`)}</datalist>
  ${locs.length > 1 ? html`<div class="chips chips--wrap">${locs.map((l) => html`<button type="button" class="chip" data-action="scan.useloc" data-value="${locCode(l)}">${locCode(l)}</button>`)}</div>` : ''}</div>`;

const toField = (lot = null) => html`<label class="field"><span class="field__label">Dépôt destinataire</span>
  <select class="select" name="to" data-change="scan.to">${otherDepots().map((x) => html`<option value="${x.id}" ${x.id === target(lot).id ? 'selected' : ''}>${x.name}</option>`)}</select></label>`;

function knownCard(a) {
  const d = depot();
  const stock = stockOf(db(), d.id, a.ean);
  const status = stockStatus(levelOf(db(), d.id, a).min, stock);
  const locs = articleLocations(db(), a.ean, d.id);
  const others = otherDepots().map((x) => ({ name: x.code || x.name, qty: stockOf(db(), x.id, a.ean) })).filter((x) => x.qty > 0);
  const jobs = takes() && can('job') ? jobsWaitingFor(db(), d.id, a.ean) : [];
  const held = jobs.reduce((n, j) => n + j.left, 0);
  const after = S.mode === 'in' ? stock + S.qty : stock - S.qty;
  const promised = held > 0 && !S.jobId && after >= 0 && after < held;
  return html`<article class="card scan-card" data-key="card">
    <header class="scan-card__head">
      ${thumb(a)}
      <div class="grow"><h3 class="scan-card__name">${a.name}</h3>
        <p class="scan-card__meta">${takes() && locs[0] ? html`<span class="pick-loc num">${locCode(locs[0])}</span>` : ''}<span class="num">${a.ean}</span>${a.ref ? html`<span>${a.ref}</span>` : ''}${takes() && locs[1] ? html`<span>aussi en ${locs.slice(1).map(locCode).join(', ')}</span>` : ''}</p></div>
      <button type="button" class="icon-btn" data-action="scan.clear" aria-label="Changer de pièce">${icon('x')}</button>
    </header>
    ${a.ean.length === 13 && hasValidCheck(a.ean) === false ? html`<p class="banner banner--info scan-card__warn">${icon('alert', 'i--sm')}<span class="banner__text">Clé de contrôle EAN inhabituelle — vérifiez le code.</span></p>` : ''}
    <div class="scan-card__stock"><span>En stock ici</span><strong class="num" data-flap>${fmtInt(stock)}</strong>${statusPill(status)}
      ${after >= 0 ? html`<span class="scan-card__after">Après&nbsp;: <b class="num" data-flap>${fmtInt(after)}</b></span>` : ''}
      ${others.length ? html`<span class="scan-card__others">${others.map((o) => `${o.name} : ${fmtInt(o.qty)}`).join(' · ')}</span>` : ''}</div>
    ${a.note ? html`<p class="consigne banner banner--info">${icon('info', 'i--sm')}<span>${a.note}</span></p>` : ''}
    ${takes() ? '' : locField(locs[0] ? locCode(locs[0]) : '', locs)}
    ${qtyBlock(takes() ? stock : null)}
    ${S.mode === 'transfer' ? toField() : purpose(jobs)}
    ${promised ? html`<p class="scan-card__held" role="status">${icon('alert', 'i--sm')}<span>${jobs.length === 1 ? `${jobName(jobs[0].job)} en attend ${fmtInt(held)}` : `${jobs.length} réparations en attendent ${fmtInt(held)}`} : il n'en restera que ${fmtInt(after)}.</span></p>` : ''}
  </article>`;
}

function unknownCard() {
  const creates = can('article.create');
  return html`<article class="card scan-card" data-key="new">
    <header class="scan-card__head">
      <span class="thumb thumb--lg">${icon('plus')}</span>
      <div class="grow"><h3 class="scan-card__name num">${S.ean}</h3><p><span class="pill pill--low eyebrow">Code inconnu</span></p></div>
      <button type="button" class="icon-btn" data-action="scan.clear" aria-label="Changer de code">${icon('x')}</button>
    </header>
    ${S.mode !== 'in' ? html`<p class="muted">Cette pièce n'est pas encore au catalogue : il n'y a rien à ${S.mode === 'out' ? 'sortir' : 'transférer'}.</p>
      ${creates ? html`<button type="button" class="btn btn--in btn--block" data-action="scan.mode" data-value="in">Créer la pièce (entrée)</button>` : ''}`
      : creates ? html`<p class="muted">Nouvelle pièce : complétez la fiche, elle sera créée avec l'entrée.</p>
        <label class="field"><span class="field__label">Désignation</span><input class="input" name="name" maxlength="120" autocomplete="off" placeholder="Pièce ${S.ean}" value="${S.draft.name}" data-input="scan.draft"></label>
        <div class="grid2"><label class="field"><span class="field__label">Famille</span><input class="input" name="family" list="scan-fams" maxlength="60" autocomplete="off" value="${S.draft.family}" data-input="scan.draft"><datalist id="scan-fams">${families(db()).map((f) => html`<option value="${f}"></option>`)}</datalist></label>
          <label class="field"><span class="field__label">Seuil d'alerte</span><input class="input" name="threshold" type="number" inputmode="numeric" min="0" placeholder="0" value="${S.draft.threshold}" data-input="scan.draft"></label></div>
        ${locField('')}${qtyBlock()}${purpose()}`
      : html`<p class="muted">Votre rôle ne permet pas de créer une pièce. Demandez à un responsable.</p>`}
  </article>`;
}

/** Juste après une sortie, devant le casier : le meilleur moment pour vérifier une pièce qui devait l'être. */
function checkCard() {
  const { ean, left } = S.check;
  const loc = articleLocations(db(), ean, depot().id)[0];
  return html`<aside class="card verify" data-key="check" data-testid="check">
    <p class="verify__ask">${left ? html`Il devrait en rester <strong class="num">${fmtInt(left)}</strong>` : 'Il ne devrait plus en rester'}. C'est juste ?</p>
    <p class="verify__what muted">${loc ? html`<span class="pick-loc num">${locCode(loc)}</span>` : ''}<span>${db().articles[ean]?.name ?? ean}</span></p>
    <div class="verify__go"><button type="button" class="btn btn--secondary" data-action="scan.check" data-value="no">Non</button><button type="button" class="btn btn--primary fam-green" data-action="scan.check" data-value="yes">${icon('check')}C'est juste</button></div></aside>`;
}

// ── Liste « en lot » ──
const tooMany = (l) => takes() && l.qty > stockOf(db(), depot().id, l.ean);

function lotList(lot) {
  return html`<section class="lot" data-key="lot">
    <header class="lot__head"><h3>${plural(lot.lines.length, 'référence')}</h3><button type="button" class="btn btn--text" data-action="scan.lot.clear">Tout retirer</button></header>
    ${S.mode === 'transfer' ? toField(lot) : ''}
    <ul class="list" data-flip>${lot.lines.map((l) => {
      const a = db().articles[l.ean], name = a?.name ?? l.ean;
      const loc = articleLocations(db(), l.ean, depot().id)[0];
      const stock = stockOf(db(), depot().id, l.ean);
      return html`<li class="row row--compact lot-line ${S.last === l.ean ? 'is-last' : ''}" data-key="${l.ean}">
        <button type="button" class="row__body job-line__open" data-action="article.open" data-ean="${l.ean}" ${a ? '' : 'disabled'}>
          <span class="job-line__where">${loc ? html`<span class="pick-loc num">${locCode(loc)}</span>` : ''}<span class="num">stock ${fmtInt(stock)}</span></span>
          <span class="row__title">${name}</span></button>
        ${miniQty({ step: 'scan.lot.step', change: 'scan.lot.qty', ean: l.ean, value: l.qty, name })}
        ${tooMany(l) ? html`<p class="lot-line__more">${icon('alert', 'i--sm')}<span>Le stock n'en indique que ${fmtInt(stock)}.</span>${can('count') ? html`<button type="button" class="btn btn--text" data-action="art.count" data-ean="${l.ean}">Recompter</button>` : ''}</p>` : ''}</li>`;
    })}</ul>
    ${purpose([], lot.reason, 'scan.lot.reason')}</section>`;
}

// ── Déroulement ──
/** La pièce affichée devient celle-ci (sans rien redessiner). */
function choose(code) {
  Object.assign(S, blank(), { ean: resolveEan(db(), code) ?? code, q: '', check: null }); // écriture équivalente d'une pièce connue (UPC-A lu, EAN-13 enregistré…)
}

/** Code lu ou pièce choisie : sa fiche s'ouvre, ou elle rejoint la liste. */
function pick(raw) {
  const code = String(raw ?? '').trim();
  if (!isCode(code)) { toast('Code non reconnu.', { tone: 'error' }); feedback('error'); return; }
  const known = resolveEan(db(), code);
  dismissToast('scan');
  if (known && S.ean === known) { setQty(S.qty + 1); return; } // la même, encore une fois : une de plus
  if (known && db().articles[S.ean]) { // une autre, sans avoir validé la première : les deux passent en liste, aucune n'est perdue
    addToLot(S.mode, S.ean, Math.max(1, S.qty));
    prefs.set('scanLot', true);
    Object.assign(S, blank());
    toast('Plusieurs pièces à la suite : elles s\'ajoutent à la liste.', { key: 'scan' });
  }
  if (inLot() && known) {
    Object.assign(S, { q: '', check: null, last: known });
    if (!addToLot(S.mode, known)) toast(`${LIMITS.batchLines} références au plus par liste.`, { tone: 'error', key: 'scan' });
    refresh();
    return;
  }
  choose(code);
  if (!known && S.mode === 'in') S.focus = '[name=name]';
  if (scanner?.running) { scanner.pause(); S.cam = 'paused'; }
  window.scrollTo({ top: 0 });
  refresh();
}

/** Prêt pour la pièce suivante. */
function rearm() {
  Object.assign(S, blank());
  if (scanner?.running) { scanner.resume(); S.cam = 'live'; } else if (hasKeyboard()) S.focus = '#scan-q';
  refresh();
}

function onCode(text) {
  touch();
  const loc = parseLocationPayload(text);
  if (loc) {
    feedback('scan');
    if (S.ean && S.mode === 'in') { S.loc = loc.code; refresh(); }
    toast(`${S.ean && S.mode === 'in' ? 'Rangement' : 'Emplacement'} ${loc.code}`);
    return;
  }
  if (!isCode(text)) { feedback('error'); toast('Code illisible ou non pris en charge.', { tone: 'error' }); return; }
  feedback('scan');
  pick(text);
}

async function startCamera() {
  if (!scannerAvailable()) { S.cam = 'error'; S.camError = 'Le module de scan n\'a pas pu être chargé. Saisissez le code à la main.'; refresh(); return; }
  const mine = scanner ??= createScanner({ containerId: 'scanner-video', onCode });
  S.cam = 'starting';
  refresh();
  try {
    await mine.start();
    if (scanner !== mine) { mine.stop(); return; } // écran quitté pendant le démarrage
    S.cam = S.ean ? 'paused' : 'live';
    if (S.ean) mine.pause();
  } catch (e) {
    await mine.stop();
    S.cam = 'error'; S.camError = cameraErrorMessage(e);
  }
  refresh();
}
async function stopCamera() {
  const s = scanner;
  scanner = null; S.cam = 'idle'; S.torch = false;
  await s?.stop();
}

/** En arrière-plan, la caméra est rendue au téléphone ; elle reprend au retour. */
let resume = false;
function onVisibility() {
  if (document.hidden) { resume = Boolean(scanner?.running); if (resume) stopCamera().then(refresh); } else if (resume) { resume = false; startCamera(); }
}

// ── Validation ──
/** Inscrit l'opération à la session. `undo` : opération inverse ; `undoable` : elle est encore possible. */
function done({ label, units, undo, undoable = null, check = null }) {
  feedback('ok');
  validatedAt = Date.now();
  const at = Date.now();
  const entry = { id: `op${++seq}`, label, units, sign: S.mode === 'in' ? 1 : -1, tone: S.mode, undo, undoable: undoable ?? (() => Date.now() - at < LIMITS.undoWindowMs), at, undone: false };
  S.done.push(entry);
  if (S.done.length > 100) S.done.shift();
  S.check = check;
  toast(label, { tone: 'ok', key: 'scan', action: { label: 'Annuler', run: () => undoEntry(entry) } });
  rearm();
}
/** Le doigt qui valide deux fois ne doit pas toucher ce qui vient de prendre la place du bouton. */
const justValidated = () => Date.now() - validatedAt < 400;

function undoEntry(e) {
  if (e.undone) return;
  try {
    e.undo();
    e.undone = true;
    S.check = null;
    feedback('ok');
    toast('Opération annulée.', { key: 'scan' });
  } catch (err) {
    if (!err?.isOpError) throw err;
    toast(err.message, { tone: 'error' });
  }
  refresh();
}

const session = () => ({
  title: 'Opérations de la session',
  body: html`<p class="muted">Annulation possible pendant ${LIMITS.undoWindowMs / 60_000} minutes (un transfert : tant qu'il n'est pas reçu). Au-delà, un responsable corrige le stock depuis la fiche de la pièce.</p>
    <ul class="list" id="scan-history">${[...S.done].reverse().map((e) => html`<li class="row row--compact ${e.undone ? 'is-undone' : ''}" data-key="${e.id}">
      <span class="row__bar row__bar--${e.tone}" aria-hidden="true"></span>
      <span class="row__body"><span class="row__title">${e.label}</span><span class="row__meta">${fmtRelative(e.at)}${e.undone ? ' · annulée' : ''}</span></span>
      ${!e.undone && e.undoable() ? html`<span class="row__trail"><button type="button" class="btn btn--secondary btn--sm" data-action="scan.undo" data-id="${e.id}">Annuler</button></span>` : ''}</li>`)}</ul>`,
});

const onItsWay = (id) => db().transfers[id]?.status === 'pending';
const toCheck = (ean, left) => (left <= GLANCE && can('count') && dueForCount(ean) ? { ean, left } : null);

function confirmOne() {
  const { ean, qty, mode } = S;
  const known = db().articles[ean];
  if (mode === 'transfer') {
    const to = target();
    const r = run(createTransfer, { ean, qty, toDepotId: to.id });
    done({ label: `${fmtInt(qty)} × ${known.name} → ${to.name}`, units: qty, undo: () => run(cancelTransfer, { id: r.transferId }), undoable: () => onItsWay(r.transferId) });
  } else if (S.jobId) {
    const r = run(takeForJob, { id: S.jobId, lines: [{ ean, qty }] });
    done({ label: `−${fmtInt(qty)} × ${known.name} · ${jobName(db().jobs[r.id])}`, units: qty, undo: undoGroup(r.batchId), check: toCheck(ean, r.lines[0].stock) });
  } else {
    const r = run(moveStock, { type: mode, ean, qty, reason: S.reason, locCode: (mode === 'in' && S.loc.trim()) || undefined, article: known ? undefined : S.draft });
    done({
      label: `${signed(qty)} × ${db().articles[ean].name} · stock ${fmtInt(r.stock)}${r.alert ? ' ⚠' : ''}`, units: qty,
      undo: () => run(undoMovement, { historyId: r.historyId }), check: mode === 'out' ? toCheck(ean, r.stock) : null,
    });
  }
  remember(ean);
}

function confirmLot() {
  const { mode } = S;
  const lot = lotOf(mode);
  const units = lot.lines.reduce((n, l) => n + l.qty, 0);
  const what = `${plural(units, 'pièce')}, ${plural(lot.lines.length, 'référence')}`;
  let label, undo, undoable;
  if (mode === 'transfer') {
    const to = target(lot);
    const r = run(createParcel, { toDepotId: to.id, lines: lot.lines });
    label = `Colis pour ${to.name} : ${what}`;
    undo = () => run(settleParcel, { batchId: r.batchId, verdict: 'cancel' });
    undoable = () => r.transferIds.every(onItsWay);
  } else {
    const r = run(moveBatch, { type: mode, lines: lot.lines, reason: lot.reason });
    const low = r.lines.filter((l) => l.alert).length;
    label = `${mode === 'in' ? 'Entrée' : 'Sortie'} : ${what}${low ? ` · ${low} sous le seuil` : ''}`;
    undo = undoGroup(r.batchId);
  }
  saveLot(mode, { ...lot, lines: [] });
  done({ label, units, undoable, undo: () => { undo(); saveLot(mode, lot); } }); // annulée, la liste revient : on la corrige et on revalide
  for (const l of [...lot.lines].reverse()) remember(l.ean);
}

/** Une erreur métier (stock consommé entre-temps…) laisse la fiche ou la liste ouverte pour corriger. */
function attempt(fn) {
  try { fn(); } catch (e) { feedback('error'); throw e; }
}
const setQty = (n) => { S.qty = Math.min(LIMITS.maxQty, Math.max(1, n)); refresh(); };

export const scanRoute = {
  title: (r) => MODES[r.rest[0]] ?? 'Scanner',
  nav: 'scan',
  awake: true,
  /** Adresse sans type d'opération : le dernier utilisé. L'ancienne consultation est devenue la recherche. */
  redirect: ({ rest: [mode] }) => (mode === 'find' ? 'search' : open(mode) ? '' : `scan/${usual()}`),
  render,
  /** Bouton central touché alors qu'on est déjà ici : au plus court, la caméra. */
  again: () => { if (S.ean) rearm(); else if (S.cam === 'idle' || S.cam === 'error') startCamera(); },
  mount(root, r) {
    if (S.focus) { const sel = S.focus; S.focus = ''; $(sel, root)?.focus({ preventScroll: true }); }
    if (r.via === 'update') return;
    if (r.params.has('ean')) replaceHash(`scan/${S.mode}`); // ouverte une fois : un rechargement ne la rouvre pas
    // Douchette (clavier) : une rafale terminée par Entrée = un code lu, y compris si le champ quantité a le focus
    stopWedge?.();
    stopWedge = listenWedge(onCode);
    document.addEventListener('visibilitychange', onVisibility);
    // Caméra : démarrage automatique seulement si l'autorisation a déjà été accordée (pas de demande surprise)
    navigator.permissions?.query?.({ name: 'camera' }).then((p) => { if (p.state === 'granted' && S.cam === 'idle' && $('#scanner')) startCamera(); }).catch(() => {});
  },
  unmount() {
    stopWedge?.();
    stopWedge = null;
    resume = false;
    document.removeEventListener('visibilitychange', onVisibility);
    clearTimeout(searchTimer);
    stopCamera();
    Object.assign(S, blank(), { q: '', check: null, last: '' });
  },
};

export function initScan() {
  actions({
    'scan.mode'(el) {
      const mode = el.dataset.value;
      if (!open(mode)) return;
      Object.assign(S, { mode, reason: '', jobId: '', check: null, last: '' });
      prefs.set('scanMode', mode);
      replaceHash(`scan/${mode}`);
      refresh();
    },
    'scan.lot'() { prefs.set('scanLot', !inLot()); S.last = ''; refresh(); },
    'scan.camera': () => startCamera(),
    async 'scan.camera.stop'() { await stopCamera(); refresh(); },
    async 'scan.torch'() { const on = await scanner?.toggleTorch(); if (on === null) toast('Lampe torche indisponible.'); S.torch = Boolean(on); refresh(); },
    'scan.search'(el) { clearTimeout(searchTimer); searchTimer = setTimeout(() => { S.q = el.value.trim(); refresh(); }, 90); },
    'scan.find'(form) {
      const q = val(form, 'q');
      clearTimeout(searchTimer);
      if (!q) { toast('Saisissez un code ou un nom.'); return; }
      if (isCode(q)) { feedback('scan'); pick(q); return; }
      const found = searchArticles(db(), depot().id, { q, limit: 2 });
      if (found.length === 1) { pick(found[0].article.ean); return; }
      S.q = q;
      refresh();
      if (!found.length) toast('Aucune pièce trouvée.', { tone: 'error' });
    },
    'scan.pick': (el) => pick(el.dataset.ean),
    'scan.newcode'() { const name = S.q; choose(nextInternalEan(Object.keys(db().articles))); S.draft.name = name; refresh(); },
    async 'scan.photo'(input) {
      const file = input.files?.[0];
      if (!file) return;
      const code = await decodePhoto(file);
      input.value = '';
      if (!code) {
        feedback('error');
        toast('Aucun code lisible sur la photo. Rapprochez-vous et réessayez.', { tone: 'error', ...(aiReady() && { action: { label: 'Reconnaître', run: () => recognise(file) } }) });
        return;
      }
      onCode(code);
    },
    'scan.clear': () => rearm(),
    'scan.qty': (el) => setQty(S.qty + Number(el.dataset.delta)),
    'scan.qty.set': (el) => setQty(toInt(el.dataset.value) || 1),
    'scan.qty.input'(el) { const n = toInt(el.value); S.qty = n >= 1 ? Math.min(LIMITS.maxQty, n) : 0; refresh(); }, // 0 : champ vide, rien à valider
    'scan.qty.end'() { if (!S.qty) setQty(1); },
    'scan.reason'(el) { S.reason = S.reason === el.dataset.value ? '' : el.dataset.value; S.jobId = ''; refresh(); },
    'scan.job'(el) {
      const { id } = el.dataset;
      S.jobId = S.jobId === id ? '' : id;
      S.reason = '';
      const want = jobsWaitingFor(db(), depot().id, S.ean).find((x) => x.job.id === id)?.left ?? 1;
      if (S.jobId && S.qty === 1) S.qty = Math.max(1, Math.min(want, stockOf(db(), depot().id, S.ean))); // ce que la réparation attend, sauf quantité déjà choisie
      refresh();
    },
    'scan.loc': (el) => { S.loc = el.value; },
    'scan.useloc'(el) { S.loc = el.dataset.value; refresh(); },
    'scan.draft': (el) => { S.draft[el.name] = el.value; },
    'scan.to'(el) { S.toDepotId = el.value; if (!S.ean) saveLot(S.mode, { ...lotOf(S.mode), toDepotId: el.value }); refresh(); },
    'scan.confirm'() {
      if (S.qty < 1) { toast('Quantité invalide : entier ≥ 1.', { tone: 'error' }); return; }
      attempt(confirmOne);
    },
    'scan.lot.step'(el) {
      const l = lotOf(S.mode).lines.find((x) => x.ean === el.dataset.ean);
      if (l) { setLotQty(S.mode, l.ean, l.qty + Number(el.dataset.delta)); refresh(); }
    },
    'scan.lot.qty'(el) { const n = toInt(el.value); if (n >= 0) setLotQty(S.mode, el.dataset.ean, n); refresh(); },
    'scan.lot.reason'(el) { const lot = lotOf(S.mode); saveLot(S.mode, { ...lot, reason: lot.reason === el.dataset.value ? '' : el.dataset.value }); refresh(); },
    'scan.lot.clear'() {
      const { mode } = S, lot = lotOf(mode);
      saveLot(mode, { ...lot, lines: [] });
      refresh();
      toast('Liste vidée.', { key: 'scan', action: { label: 'Annuler', run: () => { saveLot(mode, lot); refresh(); } } });
    },
    'scan.lot.fix'() {
      const l = lotOf(S.mode).lines.find(tooMany);
      const row = l && $(`.lot-line[data-key="${l.ean}"]`);
      row?.scrollIntoView({ block: 'center', behavior: still() ? 'auto' : 'smooth' });
      row?.querySelector('input')?.focus({ preventScroll: true });
    },
    'scan.lot.go'() { if (!justValidated()) attempt(confirmLot); },
    async 'scan.check'(el) {
      const { ean, left } = S.check;
      if (el.dataset.value === 'yes') recordCount(ean, left, left); else if (!(await askCount(ean))) return;
      S.check = null;
      refresh();
    },
    'scan.history'() { if (!justValidated()) openSheet({ view: session }); },
    'scan.undo'(el) { const e = S.done.find((x) => x.id === el.dataset.id); if (e) undoEntry(e); },
    'scan.done'() { if (justValidated()) return; S.done = []; navigate('home'); },
  });
}

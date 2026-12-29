// Fiches de montage : la liste des pièces d'un montage ou d'une réparation type. L'écran répond à deux questions —
// combien puis-je en assembler, et qu'est-ce qui bloque ? — puis sort les pièces, ou ouvre une réparation, d'un appui.
import { html, fmtInt, fmtEur, plural, toInt } from '../../lib/text.js';
import { icon, actions } from '../dom.js';
import { db, depot, can, run, cached, screenState } from '../state.js';
import { kitList, kitState, kitMissing } from '../../core/work.js';
import { saveKit, deleteKit, moveBatch } from '../../core/ops-work.js';
import { locCode } from '../../core/queries.js';
import { LIMITS } from '../../core/config.js';
import { pageHead, emptyState, thumb, miniQty } from '../components.js';
import { confirmDialog } from '../dialogs.js';
import { picker, pickCode, resetPicker } from '../picker.js';
import { listenWedge } from '../codebar.js';
import { doneWithUndo, undoGroup } from '../quick.js';
import { addToCart, canOrder } from '../buying.js';
import { navigate, back, refresh, route } from '../router.js';
import { toast } from '../toast.js';
import { jobForm } from './jobs.js';

const K = screenState(() => ({ times: 1, draft: null }));
let stopWedge = null;
const walk = new Intl.Collator('fr', { numeric: true });
const place = (l) => (l.loc ? locCode(l.loc) : '￿');

// ── Liste ──
function renderList() {
  const list = cached('kits', () => kitList(db(), depot().id));
  const ready = list.filter((s) => s.builds > 0).length;
  return html`<section>
    ${pageHead({ title: 'Fiches de montage', sub: list.length ? `${plural(list.length, 'fiche')} · ${plural(ready, 'réalisable')} avec le stock` : 'Les pièces d\'un montage, une fois pour toutes',
      actions: can('kit.manage') ? html`<a class="btn btn--primary btn--sm" href="#/kit/new" data-testid="kit-new">${icon('plus', 'i--sm')}Fiche</a>` : '' })}
    ${list.length ? html`<ul class="list">${list.map((s) => html`<li data-key="${s.kit.id}"><a class="row" href="#/kit/${s.kit.id}">
        <span class="row__lead builds ${s.builds ? '' : 'builds--none'}"><b class="num">${s.builds > 999 ? '999+' : fmtInt(s.builds)}</b></span>
        <span class="row__body"><span class="row__title">${s.kit.name}</span><span class="row__meta">${s.builds ? `${s.builds > 1 ? 'montages possibles' : 'montage possible'} · ${plural(s.lines.length, 'pièce')}` : html`<span class="text-red">Bloquée par ${s.limiting[0]?.name ?? '—'}</span>`}</span></span>
        ${icon('chevron', 'i--sm')}</a></li>`)}</ul>`
      : emptyState({ icon: 'layers', title: 'Aucune fiche', text: can('kit.manage') ? 'Créez-en une pour les réparations et montages qui reviennent : leurs pièces sortiront d\'un seul geste.' : 'Un responsable peut en créer pour les montages qui reviennent.' })}
  </section>`;
}
export const kitsRoute = { title: 'Fiches de montage', back: true, render: renderList };

// ── Une fiche ──
const kitOf = () => { const id = route().rest[0]; return Object.hasOwn(db().kits, id) ? db().kits[id] : null; };
const current = () => { const kit = kitOf(); return kit && cached(`kit:${kit.id}`, () => kitState(db(), depot().id, kit)); };

function renderKit(s) {
  const n = K.times;
  const units = s.kit.lines.reduce((t, l) => t + l.qty, 0) * n;
  const missing = kitMissing(s, n);
  const lines = [...s.lines].sort((a, b) => walk.compare(place(a), place(b)) || walk.compare(a.name, b.name));
  return html`<section class="kit">
    ${pageHead({ title: s.kit.name, sub: `${plural(s.lines.length, 'pièce')} par montage${s.cost ? ` · ${fmtEur(s.cost, true)}` : ''}`,
      actions: can('kit.manage') ? html`<a class="btn btn--sm" href="#/kit/${s.kit.id}/edit">${icon('edit', 'i--sm')}Modifier</a>` : '' })}
    ${s.kit.note ? html`<p class="banner banner--info">${icon('info', 'i--sm')}<span class="banner__text">${s.kit.note}</span></p>` : ''}
    <div class="pad kit__ask">
      <div class="field"><label class="field__label" for="kit-times">Combien de montages ?</label>
        <div class="qty"><button type="button" class="qty__btn" data-action="kit.times" data-delta="-1" aria-label="Un montage de moins">${icon('minus')}</button>
          <input class="qty__input" id="kit-times" type="number" inputmode="numeric" min="1" max="999" value="${n}" data-change="kit.count">
          <button type="button" class="qty__btn" data-action="kit.times" data-delta="1" aria-label="Un montage de plus">${icon('plus')}</button></div></div>
      <p class="kit__can ${s.builds < n ? 'text-red' : ''}">${s.builds ? html`Le stock libre permet <button type="button" class="linklike" data-action="kit.max" data-value="${s.builds}"><strong>${plural(s.builds, 'montage')}</strong></button>.` : 'Aucun montage possible avec le stock libre.'}</p></div>
    <ul class="list">${lines.map((l) => { const want = l.qty * n, short = want > l.free; return html`<li class="row row--compact" data-key="${l.ean}">
      <button type="button" class="row__body job-line__open" data-action="article.open" data-ean="${l.ean}" ${l.article ? '' : 'disabled'}>
        <span class="job-line__where">${l.loc ? html`<span class="pick-loc num">${locCode(l.loc)}</span>` : ''}<span>${plural(l.free, 'libre')}${l.stock > l.free ? `, ${plural(l.stock - l.free, 'réservée')}` : ''}</span></span>
        <span class="row__title">${l.name}</span>${l.qty > 1 ? html`<span class="row__meta">${fmtInt(l.qty)} par montage</span>` : ''}</button>
      <span class="row__trail"><span class="row__qty ${short ? 'row__qty--zero' : ''}" data-flap>${fmtInt(want)}</span>${short ? html`<span class="row__sub text-red">manque ${fmtInt(want - l.free)}</span>` : ''}</span></li>`; })}</ul>
    <div class="pad flex flex--wrap job__tools">
      ${can('job') ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="kit.job">${icon('wrench', 'i--sm')}Ouvrir une réparation</button>` : ''}
      ${missing.length && canOrder() ? html`<button type="button" class="btn btn--secondary btn--sm" data-action="kit.order">${icon('cart', 'i--sm')}Commander ce qui manque</button>` : ''}</div>
    ${can('move') ? html`<div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="kit.take" data-testid="kit-take" ${missing.length ? 'disabled' : ''}>${icon('out')}Sortir ${plural(units, 'pièce')}</button></div>` : ''}
  </section>`;
}

// ── Création et modification ──
// Le brouillon survit à un retour accidentel : il ne disparaît qu'une fois enregistré ou abandonné.
function draftOf(id) {
  if (K.draft?.id !== id) {
    const kit = id === 'new' ? null : kitOf();
    K.draft = { id, name: kit?.name ?? '', note: kit?.note ?? '', lines: new Map((kit?.lines ?? []).map((l) => [l.ean, l.qty])) };
  }
  return K.draft;
}
/** Quelque chose à perdre ? Sinon la flèche de retour suffit. */
function touched(d) {
  const kit = d.id === 'new' ? null : kitOf();
  const lines = (list) => JSON.stringify([...list].sort(([a], [b]) => (a < b ? -1 : 1)));
  return d.name.trim() !== (kit?.name ?? '') || d.note.trim() !== (kit?.note ?? '') || lines(d.lines) !== lines((kit?.lines ?? []).map((l) => [l.ean, l.qty]));
}

function renderEdit(id) {
  if (!can('kit.manage')) return html`<section>${pageHead({ title: 'Fiche de montage' })}${emptyState({ icon: 'lock', title: 'Réservé aux responsables', text: 'Les fiches sont communes à tous les dépôts.' })}</section>`;
  const d = draftOf(id);
  const lines = [...d.lines];
  return html`<section class="kit">
    ${pageHead({ title: id === 'new' ? 'Nouvelle fiche' : 'Modifier la fiche', sub: 'Commune à tous les dépôts' })}
    <div class="pad stack">
      <label class="field"><span class="field__label">Nom du montage</span><input class="input" maxlength="${LIMITS.name}" value="${d.name}" placeholder="Anse complète – sac Mousson" autocomplete="off" data-input="kit.name" data-testid="kit-name"></label>
      <label class="field"><span class="field__label">Note (facultatif)</span><input class="input" maxlength="${LIMITS.note}" value="${d.note}" autocomplete="off" data-input="kit.note"></label>
      ${picker('kit', { placeholder: 'Ajouter : scanner ou rechercher', skip: d.lines.keys(), onPick: (ean) => { d.lines.set(ean, (d.lines.get(ean) ?? 0) + 1); refresh(); } })}</div>
    ${lines.length ? html`<h3 class="eyebrow section-title">Pour un montage</h3><ul class="list" data-flip>${lines.map(([ean, qty]) => { const a = db().articles[ean]; return html`<li class="row row--compact cart-line" data-key="${ean}">
        <span class="row__lead">${a ? thumb(a) : ''}</span><span class="row__body"><span class="row__title">${a?.name ?? ean}</span><span class="row__meta">${a?.family ?? 'Retirée du catalogue'}</span></span>
        ${miniQty({ step: 'kit.step', change: 'kit.qty', ean, value: qty, name: a?.name ?? ean })}</li>`; })}</ul>`
      : emptyState({ icon: 'layers', title: 'Aucune pièce', text: 'Ajoutez les pièces d\'un montage, avec leur quantité.' })}
    ${id === 'new' && !touched(d) ? '' : html`<div class="pad flex flex--wrap job__tools">
      ${touched(d) ? html`<button type="button" class="btn btn--ghost btn--sm" data-action="kit.drop">Abandonner</button>` : ''}
      ${id === 'new' ? '' : html`<button type="button" class="btn btn--ghost btn--sm text-red" data-action="kit.delete">${icon('trash', 'i--sm')}Supprimer la fiche</button>`}</div>`}
    <div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="kit.save" data-testid="kit-save" ${lines.length ? '' : 'disabled'}>Enregistrer la fiche</button></div>
  </section>`;
}

function render(r) {
  const [id, what] = r.rest;
  if (r.via === 'new') K.times = 1;
  if (id === 'new' || what === 'edit') return renderEdit(id);
  const s = current();
  return s ? renderKit(s) : html`<section>${pageHead({ title: 'Fiche introuvable' })}${emptyState({ icon: 'layers', title: 'Cette fiche n\'existe plus', action: html`<a class="btn btn--secondary btn--sm" href="#/kits">Voir les fiches</a>` })}</section>`;
}

const editing = () => { const { rest } = route(); return rest[0] === 'new' || rest[1] === 'edit'; };
export const kitRoute = {
  title: 'Fiche de montage', back: true, render,
  mount() { stopWedge?.(); stopWedge = listenWedge((code) => { if (editing() && can('kit.manage')) pickCode('kit', code); }); },
  unmount() { stopWedge?.(); stopWedge = null; resetPicker('kit'); },
};

const setTimes = (n) => { K.times = Math.min(999, Math.max(1, n || 1)); refresh(); };
function setLine(ean, qty) {
  if (qty > 0) K.draft.lines.set(ean, qty); else K.draft.lines.delete(ean);
  refresh();
}

export function initKits() {
  actions({
    'kit.times': (el) => setTimes(K.times + Number(el.dataset.delta)),
    'kit.count': (el) => setTimes(toInt(el.value)),
    'kit.max': (el) => setTimes(Number(el.dataset.value)),
    'kit.take'() {
      const { kit } = current();
      const r = run(moveBatch, { type: 'out', reason: 'Production', lines: kit.lines.map((l) => ({ ean: l.ean, qty: l.qty * K.times })) });
      doneWithUndo(`${plural(r.units, 'pièce sortie', 'pièces sorties')} pour ${plural(K.times, 'montage')}`, undoGroup(r.batchId));
      setTimes(1);
    },
    'kit.job': () => jobForm({ kit: kitOf(), times: K.times }),
    'kit.order': () => addToCart(kitMissing(current(), K.times).filter((l) => db().articles[l.ean]).map(({ ean, qty }) => ({ ean, qty }))),
    'kit.name': (el) => { K.draft.name = el.value; refresh(); },
    'kit.note': (el) => { K.draft.note = el.value; refresh(); },
    'kit.step': (el) => setLine(el.dataset.ean, (K.draft.lines.get(el.dataset.ean) ?? 0) + Number(el.dataset.delta)),
    'kit.qty'(el) {
      const n = toInt(el.value);
      if (Number.isNaN(n) || n < 0) { toast('Quantité invalide.', { tone: 'error' }); refresh(); return; }
      setLine(el.dataset.ean, n);
    },
    'kit.save'() {
      const d = K.draft;
      const r = run(saveKit, { id: d.id === 'new' ? undefined : d.id, name: d.name, note: d.note, lines: [...d.lines].map(([ean, qty]) => ({ ean, qty })) });
      K.draft = null;
      toast(r.created ? 'Fiche créée.' : 'Fiche enregistrée.', { tone: 'ok' });
      if (r.created) navigate(`kit/${r.id}`, { replace: true }); else back();
    },
    'kit.drop': () => { K.draft = null; back(); },
    async 'kit.delete'() {
      const kit = kitOf();
      if (!(await confirmDialog({ title: 'Supprimer cette fiche ?', message: `« ${kit.name} » disparaît pour tous les dépôts. Les réparations déjà ouvertes gardent leurs pièces.`, confirmLabel: 'Supprimer', danger: true }))) return;
      run(deleteKit, { id: kit.id });
      K.draft = null;
      toast('Fiche supprimée.');
      navigate('kits', { replace: true });
    },
  });
}

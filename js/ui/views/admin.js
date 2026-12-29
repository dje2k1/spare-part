// Administration : sommaire (l'état de chaque rubrique se lit sans l'ouvrir), comptes et dépôts. Les autres rubriques ont
// leur fichier : admin-places.js, admin-catalogue.js, admin-data.js.
import { html, fmtInt, fmtRelative, fold, plural } from '../../lib/text.js';
import { icon, actions, val } from '../dom.js';
import { db, depot, can, run, state, cached, screenState } from '../state.js';
import { saveUser, deleteUser, saveDepot, deleteDepot } from '../../core/ops.js';
import { hashPin, pinPolicy, ADMIN_PIN_MIN } from '../../core/auth.js';
import { depotPlaces } from '../../core/queries.js';
import { backupState } from '../../core/setup.js';
import { ROLES, DEPOT_KINDS } from '../../core/config.js';
import { pageHead, avatar, emptyState } from '../components.js';
import { openSheet, closeSheet, confirmDialog } from '../dialogs.js';
import { depotHue, familyOf } from '../look.js';
import { refresh } from '../router.js';
import { toast } from '../toast.js';
import { placesSection, placesActions, initPlaces } from './admin-places.js';
import { importSection, importDone, leaveImport, exportSection, initCatalogue } from './admin-catalogue.js';
import { settingsSection, dataSection, loadData, initData } from './admin-data.js';

const size = (o) => Object.keys(o).length;

// ── Sommaire ──
/** Rubriques : `now` dit où l'on en est, `warn` ce qui demande une action ; `alone` : l'écran a son propre en-tête. */
const SECTIONS = [
  { key: 'users', group: 'Équipe et lieux', perm: 'user.manage', icon: 'users', title: 'Comptes', body: () => usersSection(), actions: () => create('adm.user', 'Compte', 'Nouveau compte'),
    now: () => `${plural(size(db().users), 'personne')}, ${plural(Object.values(db().users).filter((u) => u.role === 'admin').length, 'administrateur')}` },
  { key: 'depots', group: 'Équipe et lieux', perm: 'depot.manage', icon: 'store', title: 'Dépôts', body: () => depotsSection(), actions: () => create('adm.depot', 'Dépôt', 'Nouveau dépôt'),
    now: () => Object.values(db().depots).map((d) => d.code || d.name).join(', ') },
  { key: 'locations', group: 'Équipe et lieux', perm: 'location.edit', icon: 'pin', title: 'Emplacements', body: placesSection, actions: placesActions,
    now: () => `${depot().name} : ${depotPlaces(db(), depot().id).length || 'aucun'}` },
  { key: 'import', group: 'Catalogue', perm: 'import', icon: 'upload', title: 'Importer', body: importSection, alone: importDone, now: () => 'Excel, CSV ou copier-coller' },
  { key: 'export', group: 'Catalogue', perm: 'export', icon: 'download', title: 'Exporter et imprimer', body: exportSection, now: () => 'Stock, catalogue, état à imprimer' },
  { key: 'settings', group: 'Fonctionnement', perm: 'data.manage', icon: 'sliders', title: 'Réglages', body: settingsSection,
    now: () => { const s = db().meta.settings; return `${s.sessionMinutes ? `Verrouillage après ${s.sessionMinutes} min` : 'Pas de verrouillage'}, ${s.countPerDay ? `${plural(s.countPerDay, 'pièce')} à compter par jour` : 'comptage du jour désactivé'}`; } },
  { key: 'data', group: 'Fonctionnement', perm: 'data.manage', icon: 'database', title: 'Données et sauvegardes', body: dataSection,
    now: () => (state.serverMode ? 'Enregistrées sur le serveur' : db().meta.lastBackupAt ? `Sauvegarde ${fmtRelative(db().meta.lastBackupAt)}` : 'Aucune sauvegarde exportée'),
    warn: () => (db().meta.demo ? 'Données de démonstration' : !state.serverMode && backupState(db()).due ? 'Sauvegarde à refaire' : '') },
];
const create = (action, label, title) => html`<button type="button" class="btn btn--primary btn--sm" data-action="${action}" data-id="" aria-label="${title}">${icon('plus', 'i--sm')}${label}</button>`;
const allowed = () => SECTIONS.filter((s) => can(s.perm));
const current = (r) => allowed().find((s) => s.key === r.params.get('s'));

function index() {
  const groups = new Map();
  for (const s of allowed()) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  return html`<section>${pageHead({ title: 'Administration', sub: state.serverMode ? 'Pour tous les dépôts' : 'Sur cet appareil' })}
    ${[...groups].map(([title, list]) => html`<section><header class="section-head"><h3 class="eyebrow">${title}</h3></header><ul class="list">${list.map((s) => {
      const warn = s.warn?.();
      return html`<li><a class="row fam-${familyOf(`admin?s=${s.key}`)}" href="#/admin?s=${s.key}"><span class="disc">${icon(s.icon)}</span><span class="row__body"><span class="row__title">${s.title}</span><span class="row__meta">${s.now()}</span>${warn ? html`<span class="row__note text-amber">${icon('alert', 'i--sm')}${warn}</span>` : ''}</span>${icon('chevron', 'i--sm')}</a></li>`;
    })}</ul></section>`)}</section>`;
}

export const adminRoute = {
  title: (r) => current(r)?.title ?? 'Administration',
  back: true, perm: 'import',
  render(r) {
    const s = current(r);
    if (!s) return index();
    return s.alone?.() ? s.body() : html`<section>${pageHead({ title: s.title, sub: s.key === 'locations' || s.key === 'export' ? depot().name : '', actions: s.actions?.() ?? '' })}${s.body()}</section>`;
  },
  mount(root, r) { if (r.via !== 'update' && current(r)?.key === 'data') loadData(); },
  unmount: leaveImport,
};

// ── Comptes ──
const FILTER_FROM = 9; // au-delà, une barre de recherche
const U = screenState(() => ({ q: '' }));
/** Dernière trace de chacun dans l'historique : un compte qui ne sert plus se repère d'un coup d'œil. */
const lastSeen = () => cached('last-seen', () => {
  const m = new Map();
  for (const e of [...db().audit, ...db().history]) if (!(m.get(e.operator) >= e.date)) m.set(e.operator, e.date);
  return m;
});

function usersSection() {
  const all = Object.values(db().users).sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const q = fold(U.q);
  const list = all.filter((u) => !q || fold(`${u.name} ${ROLES[u.role].label}`).includes(q));
  const seen = lastSeen();
  const me = state.session.user.id;
  return html`${all.length >= FILTER_FROM ? html`<div class="searchbar">${icon('search')}<input class="input" type="search" placeholder="Nom ou rôle" aria-label="Rechercher un compte" value="${U.q}" data-input="adm.user.search"></div>` : ''}
    ${list.length ? Object.values(db().depots).map((d) => {
      const here = list.filter((u) => u.depotId === d.id);
      return here.length ? html`<section data-key="${d.id}"><header class="section-head"><h3 class="eyebrow">${d.name}</h3></header><ul class="list">${here.map((u) => html`<li data-key="${u.id}"><button type="button" class="row" data-action="adm.user" data-id="${u.id}">${avatar(u.name)}
        <span class="row__body"><span class="row__title">${u.name}${u.id === me ? html` <span class="pill pill--gold">Vous</span>` : ''}</span><span class="row__meta"><span>${ROLES[u.role].label}</span><span>${seen.has(u.name) ? `Actif ${fmtRelative(seen.get(u.name))}` : 'Jamais connecté'}</span></span></span>${icon('chevron', 'i--sm')}</button></li>`)}</ul></section>` : '';
    }) : emptyState({ icon: 'users', title: 'Personne à ce nom' })}`;
}

/** Choix unique dont chaque option s'explique : le rôle, le type de dépôt. */
const choiceList = (name, value, items) => html`<div class="list choices" role="radiogroup" aria-label="${name}">${items.map(([v, title, hint]) => html`<label class="row row--check" data-key="${v}"><input type="radio" name="${name}" value="${v}" ${v === value ? 'checked' : ''}><span class="row__body"><span class="row__title">${title}</span><span class="row__meta">${hint}</span></span></label>`)}</div>`;
const picked = (form, name) => form.querySelector(`[name="${name}"]:checked`)?.value ?? '';

function userSheet(id) {
  const u = id ? db().users[id] : null;
  openSheet({
    title: u ? u.name : 'Nouveau compte',
    body: html`<form class="stack" data-submit="adm.user.save" data-id="${id ?? ''}" novalidate>
      <label class="field"><span class="field__label">Nom complet</span><input class="input" name="name" maxlength="60" value="${u?.name ?? ''}" required autocomplete="off"></label>
      <div class="field"><span class="field__label">Rôle</span>${choiceList('role', u?.role ?? 'operator', Object.entries(ROLES).reverse().map(([k, r]) => [k, r.label, r.hint]))}</div>
      <label class="field"><span class="field__label">Dépôt</span><select class="select" name="depot">${Object.values(db().depots).map((d) => html`<option value="${d.id}" ${(u?.depotId ?? depot().id) === d.id ? 'selected' : ''}>${d.name}</option>`)}</select></label>
      <div class="field"><label class="field__label" for="user-pin">${u ? 'Nouveau PIN (vide : inchangé)' : 'PIN'}</label>
        <div class="input-group"><input class="input input--mono" id="user-pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="new-password" ${u ? '' : 'required'}><button type="button" class="btn btn--secondary" data-action="adm.user.pin">${icon('key', 'i--sm')}Proposer</button></div>
        <p class="field__hint">4 à 8 chiffres, au moins ${ADMIN_PIN_MIN} pour un administrateur. À communiquer à la personne, qui le changera depuis le menu.</p></div>
      <p class="field__error" data-err role="alert"></p>
      <button type="submit" class="btn btn--primary btn--block">Enregistrer</button>
      ${u && u.id !== state.session.user.id ? html`<button type="button" class="btn btn--danger btn--block" data-action="adm.user.delete" data-id="${u.id}">${icon('trash')}Supprimer le compte</button>` : ''}</form>`,
  });
}
/** PIN tiré au hasard, sans suite ni répétition évidente. */
function randomPin(length) {
  for (;;) {
    const pin = Array.from(crypto.getRandomValues(new Uint32Array(length)), (n) => n % 10).join('');
    if (new Set(pin).size > 2 && pinPolicy(pin, { role: length >= ADMIN_PIN_MIN ? 'admin' : 'operator' }).ok) return pin;
  }
}

// ── Dépôts ──
function depotsSection() {
  const people = new Map();
  for (const u of Object.values(db().users)) people.set(u.depotId, (people.get(u.depotId) ?? 0) + 1);
  return html`<ul class="list">${Object.values(db().depots).map((d) => html`<li data-key="${d.id}"><button type="button" class="row" data-action="adm.depot" data-id="${d.id}"><span class="avatar ${depotHue(d)}">${icon(d.kind === 'central' ? 'store' : 'wrench')}</span>
      <span class="row__body"><span class="row__title">${d.name}</span><span class="row__meta">${[d.location, d.code, plural(people.get(d.id) ?? 0, 'personne')].filter(Boolean).map((x) => html`<span class="nowrap">${x}</span>`)}</span></span>
      <span class="row__trail"><span class="row__qty num">${fmtInt(Object.values(db().stocks[d.id] ?? {}).reduce((s, v) => s + v, 0))}</span><span class="row__sub">unités</span></span></button></li>`)}</ul>`;
}

function depotSheet(id) {
  const d = id ? db().depots[id] : null;
  openSheet({
    title: d ? d.name : 'Nouveau dépôt',
    body: html`<form class="stack" data-submit="adm.depot.save" data-id="${id ?? ''}" novalidate>
      <label class="field"><span class="field__label">Nom</span><input class="input" name="name" maxlength="60" value="${d?.name ?? ''}" required autocomplete="off"></label>
      <div class="field"><span class="field__label">Type</span>${choiceList('kind', d?.kind ?? 'atelier', Object.entries(DEPOT_KINDS).map(([k, v]) => [k, v.label, v.hint]))}</div>
      <div class="grid2"><label class="field"><span class="field__label">Localisation</span><input class="input" name="location" maxlength="60" value="${d?.location ?? ''}"></label>
        <label class="field"><span class="field__label">Code</span><input class="input" name="code" maxlength="10" value="${d?.code ?? ''}" autocapitalize="characters" placeholder="DEP-01"></label></div>
      <p class="field__error" data-err role="alert"></p>
      <button type="submit" class="btn btn--primary btn--block">Enregistrer</button>
      ${d ? html`<button type="button" class="btn btn--danger btn--block" data-action="adm.depot.delete" data-id="${d.id}">${icon('trash')}Supprimer le dépôt</button>` : ''}</form>`,
  });
}

/** Enregistre depuis une feuille : fermée si tout va bien, sinon l'erreur s'affiche dans le formulaire. */
async function save(form, message, fn) {
  try { fn(); } catch (e) { if (!e.isOpError) throw e; form.querySelector('[data-err]').textContent = e.message; return; }
  await closeSheet();
  toast(message, { tone: 'ok' });
}

export function initAdmin() {
  actions({
    'adm.user': (el) => userSheet(el.dataset.id || null),
    'adm.user.search': (el) => { U.q = el.value; refresh(); },
    'adm.user.pin'(el) {
      const field = el.closest('form').querySelector('[name="pin"]');
      field.type = 'text'; // à lire et à communiquer
      field.value = randomPin(picked(el.closest('form'), 'role') === 'admin' ? ADMIN_PIN_MIN : 4);
    },
    async 'adm.user.save'(form) {
      const id = form.dataset.id || undefined;
      const role = picked(form, 'role'), typed = val(form, 'pin');
      let pin = null;
      if (typed || !id) {
        const policy = pinPolicy(typed, { role });
        if (!policy.ok) { form.querySelector('[data-err]').textContent = policy.reason; return; }
        pin = await hashPin(typed);
      }
      await save(form, 'Compte enregistré.', () => run(saveUser, { id, name: val(form, 'name'), role, depotId: val(form, 'depot'), pin }));
    },
    async 'adm.user.delete'(el) {
      if (!(await confirmDialog({ title: 'Supprimer ce compte ?', message: `${db().users[el.dataset.id].name} ne pourra plus se connecter. Son historique reste.`, confirmLabel: 'Supprimer', danger: true }))) return;
      run(deleteUser, { id: el.dataset.id });
      await closeSheet({ drop: true });
      toast('Compte supprimé.');
    },
    'adm.depot': (el) => depotSheet(el.dataset.id || null),
    'adm.depot.save': (form) => save(form, 'Dépôt enregistré.', () => run(saveDepot, { id: form.dataset.id || undefined, name: val(form, 'name'), location: val(form, 'location'), code: val(form, 'code'), kind: picked(form, 'kind') })),
    async 'adm.depot.delete'(el) {
      if (!(await confirmDialog({ title: 'Supprimer ce dépôt ?', message: 'Ses emplacements seront supprimés. L\'opération est refusée s\'il reste du stock.', confirmLabel: 'Supprimer', danger: true }))) return;
      run(deleteDepot, { id: el.dataset.id });
      await closeSheet({ drop: true });
      toast('Dépôt supprimé.');
    },
  });
  initPlaces();
  initCatalogue();
  initData();
}

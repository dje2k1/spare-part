// Administration → Réglages (verrouillage, comptage du jour, « Votre journée », calcul des seuils) : chaque choix est
// enregistré aussitôt, « Annuler » le reprend. Administration → Données : sauvegarde, stockage, passage en production.
import { html, fmtInt, fmtDate, fmtDateTime, plural, localDay } from '../../lib/text.js';
import { icon, actions, val, download } from '../dom.js';
import { db, run, store, state, storage, prefs } from '../state.js';
import { updateSettings } from '../../core/ops.js';
import { pinPolicy, upgradeLegacyPins } from '../../core/auth.js';
import { buildFreshDb } from '../../core/seed.js';
import { makeBackup } from '../../core/schema.js';
import { backupState } from '../../core/setup.js';
import { centralDepot } from '../../core/queries.js';
import { KEYS } from '../../core/config.js';
import { openSheet, closeSheet, confirmDialog, promptDialog } from '../dialogs.js';
import { doneWithUndo } from '../quick.js';
import { endSession } from '../session.js';
import { refresh } from '../router.js';
import { toast } from '../toast.js';
import { downloadServerBackup, restoreOnServer, serverConfig, listServerBackups, serverBackupUrl } from '../sync-ui.js';

// ── Réglages ──
const LOCKS = [[5, '5 min'], [10, '10 min'], [15, '15 min'], [30, '30 min'], [60, '1 h'], [0, 'Jamais']];
const COUNTS = [[0, 'Aucune'], [5, '5'], [8, '8'], [12, '12'], [20, '20']];
const RULES = [
  ['serviceLevel', 'Niveau de service', '%', 50, 99, 'Chance de ne pas manquer d\'une pièce en attendant la livraison. Plus haut : plus de stock.'],
  ['leadDaysInternal', 'Délai de l\'entrepôt vers les ateliers', 'jours', 0, 60, 'Remplacé par le délai constaté dès les premières livraisons.'],
  ['leadDaysSupplier', 'Délai des fournisseurs', 'jours', 0, 180, 'Quand la fiche du fournisseur n\'en indique pas.'],
  ['coverDaysAtelier', 'Réserve d\'un atelier', 'jours', 1, 120, 'Consommation couverte au-dessus du seuil.'],
  ['coverDaysCentral', 'Réserve de l\'entrepôt', 'jours', 1, 180, 'Consommation couverte au-dessus du seuil.'],
];
/** Réglages sans objet tant qu'aucun entrepôt central ne livre les ateliers. */
const ORG_ONLY = new Set(['leadDaysInternal', 'coverDaysCentral']);
/** Choix parmi quelques valeurs ; une valeur hors liste (réglée autrefois) reste proposée. */
const choices = (key, list, unit) => {
  const now = db().meta.settings[key];
  const all = list.some(([v]) => v === now) ? list : [...list, [now, `${fmtInt(now)}${unit}`]];
  return html`<div class="chips chips--wrap" role="group">${all.map(([v, label]) => html`<button type="button" class="chip" data-key="${v}" data-action="adm.set" data-id="${key}" data-value="${v}" aria-pressed="${String(v === now)}">${label}</button>`)}</div>`;
};
export function settingsSection() {
  const s = db().meta.settings;
  return html`<div class="pad stack">
    <section class="card"><h3 class="card__title">${icon('lock', 'i--sm')}Verrouillage</h3>
      <p class="muted">Sans activité, l'application redemande le PIN après :</p>${choices('sessionMinutes', LOCKS, ' min')}</section>
    <section class="card"><h3 class="card__title">${icon('eye', 'i--sm')}Comptage du jour</h3>
      <p class="muted">Nombre de pièces à vérifier chaque jour, dans chaque dépôt :</p>${choices('countPerDay', COUNTS, '')}</section>
    <section class="card"><h3 class="card__title">${icon('sparkles', 'i--sm')}Votre journée</h3>
      <label class="check check--long"><input type="checkbox" data-change="adm.briefing" ${s.briefing ? 'checked' : ''}><span><strong>Récapitulatif à la première connexion du jour</strong><span class="muted block">Livraisons à réceptionner, ruptures prévues, réparations à finir.</span></span></label></section>
    <section class="card"><h3 class="card__title">${icon('sliders', 'i--sm')}Calcul des seuils</h3>
      <p class="muted">Ces valeurs servent à proposer le seuil et le maximum de chaque pièce (<a href="#/levels">Seuils intelligents</a>).</p>
      <ul class="rules">${RULES.filter(([key]) => centralDepot(db()) || !ORG_ONLY.has(key)).map(([key, label, unit, min, max, hint]) => html`<li class="rule" data-key="${key}"><label class="rule__what" for="rule-${key}"><strong>${label}</strong><span class="muted block">${hint}</span></label>
        <span class="rule__val"><input class="input input--mono" id="rule-${key}" type="number" inputmode="numeric" min="${min}" max="${max}" value="${s[key]}" data-change="adm.rule" data-id="${key}"><span class="muted">${unit}</span></span></li>`)}</ul></section></div>`;
}
/** Enregistre un réglage ; « Annuler » remet l'ancienne valeur. */
function setTo(key, value) {
  const before = db().meta.settings[key];
  run(updateSettings, { [key]: value });
  if (db().meta.settings[key] !== before) doneWithUndo('Réglage enregistré.', () => run(updateSettings, { [key]: before }), { key: 'setting', after: 'Réglage rétabli.' });
}

// ── Données ──
const D = { backups: null, disk: null }; // lus de façon asynchrone à l'ouverture de l'écran
const mb = (n) => `${(n / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo`;

/** À l'ouverture de « Données » : place disponible et, en mode serveur, sauvegardes quotidiennes conservées. */
export async function loadData() {
  try {
    const est = await navigator.storage?.estimate?.();
    D.disk = { quota: est?.quota ?? 0, usage: est?.usage ?? 0, safe: await navigator.storage?.persisted?.() };
  } catch { D.disk = null; }
  if (state.serverMode) { try { D.backups = await listServerBackups(); } catch (e) { D.backups = { error: e.message }; } }
  refresh();
}

function serverBackups() {
  const b = D.backups;
  if (!b) return html`<p class="muted">Chargement…</p>`;
  if (b.error) return html`<p class="muted">${b.error}</p>`;
  if (!b.keep) return html`<p class="muted">Désactivées sur ce serveur (BACKUP_KEEP=0).</p>`;
  if (!b.items.length) return html`<p class="muted">Aucune sauvegarde automatique pour l'instant.</p>`;
  return html`<p class="muted">Les ${b.keep} derniers jours sont conservés sur le serveur. Pour revenir en arrière : téléchargez le jour voulu, puis « Restaurer une sauvegarde ».</p>
    <ul class="plain-list">${b.items.map((x) => html`<li data-key="${x.name}"><span>${fmtDate(new Date(`${x.day}T12:00:00`))} <span class="muted">· ${mb(x.size)}</span></span><a class="btn btn--text" href="${serverBackupUrl(x.name)}" download="${x.name}">${icon('download', 'i--sm')}Télécharger</a></li>`)}</ul>`;
}

function backupCard() {
  const restore = (label) => html`<label class="btn btn--secondary btn--block" for="restore-file">${icon('upload')}${label}</label><input type="file" id="restore-file" class="sr-only" accept="application/json,.json" data-change="adm.restore">`;
  if (state.serverMode) {
    return html`<section class="card stack"><h3 class="card__title">${icon('cloud', 'i--sm')}Sauvegarde du serveur</h3>
      <p class="muted">Les données de tous les dépôts sont enregistrées sur le serveur de l'entreprise. Téléchargez de temps en temps une sauvegarde complète et gardez-la ailleurs que sur ce serveur.</p>
      <button type="button" class="btn btn--primary btn--block" data-action="adm.backup">${icon('download')}Télécharger la sauvegarde du serveur</button>
      ${restore('Restaurer une sauvegarde sur le serveur…')}
      <h4 class="eyebrow">Sauvegardes automatiques (une par jour)</h4>${serverBackups()}</section>`;
  }
  const b = backupState(db());
  return html`<section class="card stack"><h3 class="card__title">${icon('download', 'i--sm')}Sauvegarde</h3>
    <div class="kpis kpis--inline kpis--2"><div class="kpi"><span class="kpi__value num kpi__value--${b.due ? 'red' : b.at ? 'green' : ''}">${!b.at ? 'Jamais' : b.days < 1 ? 'Ce jour' : `${fmtInt(b.days)} j`}</span><span class="kpi__label">${b.at ? `Dernière : ${fmtDateTime(b.at)}` : 'Aucune sauvegarde exportée'}</span></div>
      <div class="kpi"><span class="kpi__value num">${fmtInt(b.changes)}</span><span class="kpi__label">${b.changes > 1 ? 'Modifications non sauvegardées' : 'Modification non sauvegardée'}</span></div></div>
    <p class="muted">Toutes les données vivent sur cet appareil : gardez une copie ailleurs, elle contient le stock, l'historique et les comptes.</p>
    <button type="button" class="btn btn--primary btn--block" data-action="adm.backup">${icon('download')}Exporter une sauvegarde</button>
    ${restore('Restaurer une sauvegarde…')}</section>`;
}

function storageCard() {
  const { disk } = D;
  const lines = [
    ['Données', state.serverMode ? 'Copie locale, utilisable hors ligne' : `${fmtInt(Math.ceil(store.sizeBytes() / 1024))} Ko`],
    disk?.quota ? ['Place disponible', mb(disk.quota - disk.usage)] : null,
    disk?.safe === undefined ? null : ['Protection', disk.safe ? 'Jamais effacées par le navigateur' : 'Le navigateur peut les effacer s\'il manque de place'],
    state.serverMode ? ['Analyse photo', serverConfig()?.ai ? 'Assurée par le serveur' : 'Non configurée sur le serveur'] : null,
  ].filter(Boolean);
  return html`<section class="card"><h3 class="card__title">${icon('database', 'i--sm')}Sur cet appareil</h3>
    <ul class="plain-list">${lines.map(([k, v]) => html`<li data-key="${k}"><span class="muted">${k}</span><span>${v}</span></li>`)}</ul>
    ${storage.volatile ? html`<p class="field__error">Navigation privée : les données seront perdues à la fermeture.</p>` : ''}</section>`;
}

export function dataSection() {
  const m = db().meta;
  return html`<div class="pad stack">
    ${m.demo ? html`<section class="card card--gold stack"><h3 class="card__title">${icon('sparkles', 'i--sm')}Mode démonstration</h3>
      <p class="muted">Ces données sont fictives. Passez en production pour partir d'une base vide avec votre propre administrateur.</p>
      <button type="button" class="btn btn--primary btn--block" data-action="adm.production">Passer en production…</button></section>` : ''}
    ${backupCard()}
    ${storageCard()}
    <section class="card stack"><h3 class="card__title text-red">Zone sensible</h3>
      ${state.serverMode
        ? html`<p class="muted">Les données du serveur ne sont jamais effacées depuis un appareil. Vous pouvez retirer de cet appareil le code d'accès, les comptes connus et la copie locale.</p>
          <button type="button" class="btn btn--danger btn--block" data-action="sync.forget">${icon('trash')}Oublier cet appareil</button>`
        : html`<button type="button" class="btn btn--danger btn--block" data-action="adm.wipe">${icon('trash')}Effacer toutes les données de cet appareil</button>`}</section></div>`;
}

const productionSheet = () => openSheet({
  title: 'Passer en production',
  body: html`<form class="stack" data-submit="adm.production.go" novalidate>
    <p class="muted">Toutes les données de démonstration seront effacées${state.serverMode ? ' du serveur, pour tous les appareils. Vous repartez d\'un entrepôt central vide (ajoutez ensuite vos ateliers et vos comptes)' : '. Vous repartez d\'un atelier vide'}.</p>
    <label class="field"><span class="field__label">Nom du dépôt</span><input class="input" name="depot" maxlength="60" required></label>
    <label class="field"><span class="field__label">Code (facultatif)</span><input class="input" name="code" maxlength="10"></label>
    <label class="field"><span class="field__label">Administrateur</span><input class="input" name="admin" maxlength="60" value="${state.session.user.name === 'Administrateur' ? '' : state.session.user.name}" required></label>
    <label class="field"><span class="field__label">PIN de l'administrateur (6 à 8 chiffres)</span><input class="input input--mono" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="new-password" required></label>
    <label class="field"><span class="field__label">Confirmer le PIN</span><input class="input input--mono" name="pin2" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="new-password" required></label>
    <p class="field__error" data-err role="alert"></p>
    <button type="submit" class="btn btn--danger btn--block">Effacer la démo et démarrer</button></form>`,
});

export function initData() {
  actions({
    // Réglages
    'adm.set': (el) => setTo(el.dataset.id, Number(el.dataset.value)),
    'adm.briefing': (el) => setTo('briefing', el.checked),
    'adm.rule'(el) {
      try { setTo(el.dataset.id, el.value); } catch (e) { refresh(); throw e; } // valeur refusée : le champ reprend la valeur en vigueur
    },
    // Données
    'adm.backup': () => {
      if (state.serverMode) { downloadServerBackup(); toast('Téléchargement de la sauvegarde du serveur… Conservez ce fichier en lieu sûr : il contient les empreintes de PIN.', { tone: 'ok', ms: 6000 }); return; }
      download(`mode-stock-sauvegarde-${localDay()}.json`, store.exportBackup(), 'application/json');
      toast('Sauvegarde exportée. Conservez ce fichier en lieu sûr : il contient les empreintes de PIN.', { tone: 'ok', ms: 6000 });
      refresh();
    },
    async 'adm.restore'(input) {
      const f = input.files?.[0];
      if (!f) return;
      try {
        const { db: restored, exportedAt } = store.importBackup(await f.text());
        const ok = await confirmDialog({ title: 'Remplacer toutes les données ?', message: `La sauvegarde du ${fmtDateTime(exportedAt)} (${plural(Object.keys(restored.articles).length, 'article')}, ${plural(Object.keys(restored.users).length, 'utilisateur')}) remplacera les données actuelles${state.serverMode ? ' DU SERVEUR, pour tous les dépôts et tous les appareils' : ''}. Vous serez déconnecté.`, confirmLabel: 'Restaurer', danger: true });
        if (!ok) return;
        await upgradeLegacyPins(restored);
        if (state.serverMode) {
          const r = await restoreOnServer(makeBackup(restored));
          if (r.keptSession) toast('Sauvegarde restaurée sur le serveur : tous les appareils se mettent à jour.', { tone: 'ok', ms: 6000 });
          else endSession('Sauvegarde restaurée sur le serveur : reconnectez-vous.');
          return;
        }
        endSession('Sauvegarde restaurée : reconnectez-vous.', { replaceDb: restored });
      } catch (e) { toast(e.message, { tone: 'error' }); } finally { input.value = ''; }
    },
    'adm.production': productionSheet,
    async 'adm.production.go'(form) {
      const err = form.querySelector('[data-err]');
      const pin = val(form, 'pin');
      if (!val(form, 'depot') || !val(form, 'admin')) { err.textContent = 'Renseignez le dépôt et l\'administrateur.'; return; }
      const pol = pinPolicy(pin, { role: 'admin' });
      if (!pol.ok) { err.textContent = pol.reason; return; }
      if (pin !== val(form, 'pin2')) { err.textContent = 'Les deux PIN ne correspondent pas.'; return; }
      if (!(await confirmDialog({ title: 'Effacer les données de démonstration ?', message: 'Cette action est définitive.', confirmLabel: 'Effacer', danger: true }))) return;
      const fresh = await buildFreshDb(new Date(), { adminName: val(form, 'admin'), pin, depotName: val(form, 'depot'), depotCode: val(form, 'code'), depotKind: state.serverMode ? 'central' : 'atelier' });
      await closeSheet();
      if (state.serverMode) {
        try { await restoreOnServer(makeBackup(fresh)); } catch (e) { toast(e.message, { tone: 'error' }); return; }
        endSession('Données de démonstration effacées sur le serveur : connectez-vous avec votre compte administrateur.');
        return;
      }
      endSession('Atelier créé : connectez-vous avec votre compte administrateur.', { replaceDb: fresh });
    },
    async 'adm.wipe'() {
      const word = await promptDialog({ title: 'Effacer toutes les données ?', label: 'Tapez EFFACER pour confirmer', hint: 'Les données de cet appareil seront supprimées définitivement. Exportez une sauvegarde avant.', confirmLabel: 'Effacer', validate: (v) => (v === 'EFFACER' ? '' : 'Tapez exactement EFFACER.') });
      if (word !== 'EFFACER') return;
      prefs.forgetPeople();
      try { for (const k of [KEYS.db, KEYS.log, KEYS.session]) storage.removeItem(k); } catch { /* ignoré */ }
      location.assign(location.pathname);
    },
  });
}

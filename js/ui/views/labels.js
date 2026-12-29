// Étiquettes (fonction avancée) : choisir des pièces ou des emplacements, le nombre d'exemplaires, puis
// imprimer sur l'imprimante de CET appareil (bureau : planches A4 ; thermique : rouleau, impression
// système ou fichier ZPL). Le profil d'imprimante est une préférence d'appareil.
import { html, fmtInt, plural, localDay } from '../../lib/text.js';
import { LABEL_FORMATS, PRINTER_TYPES, normalizePrinter, toZpl } from '../../lib/labels.js';
import { icon, actions, val, download } from '../dom.js';
import { db, depot, can, prefs, screenState } from '../state.js';
import { articleLocations, depotPlaces, locCode, reorderList, resolveEan } from '../../core/queries.js';
import { pageHead, segmented, emptyState, miniQty } from '../components.js';
import { picker, resetPicker } from '../picker.js';
import { openSheet, closeSheet } from '../dialogs.js';
import { printLabelJob, printerProfile, articleItem, locationItem } from '../print.js';
import { navigate, refresh } from '../router.js';
import { toast } from '../toast.js';
import { feedback } from '../feedback.js';
import { listenWedge } from '../codebar.js';

const L = screenState(() => ({ tab: 'articles', picks: new Map(), rack: '', skip: 0 }));
let stopWedge = null;

export const printerLabel = () => {
  const p = printerProfile();
  return `${p.type === 'thermal' ? 'thermique' : 'bureau'} · ${LABEL_FORMATS[p.format].name.split(' · ').pop()}`;
};

/** Pré-remplit l'écran (ex. après une réception : une étiquette par pièce reçue). `picks` : [{ean, copies}] */
export function presetLabels(picks) {
  L.tab = 'articles';
  L.picks = new Map(picks.filter((p) => p.copies > 0).map((p) => [p.ean, p.copies]));
  navigate('labels');
}

// ── Profil d'imprimante (préférence d'appareil) ──
export function printerSheet() {
  const p = printerProfile();
  openSheet({
    title: 'Imprimante d\'étiquettes',
    body: html`<form class="stack" data-submit="labels.printer.save" novalidate>
      <p class="muted">Réglage propre à cet appareil. Une imprimante thermique (Intermec, Honeywell…) s'utilise via son pilote (impression système) ou en fichier ZPL si son émulation ZPL est activée.</p>
      <div class="field"><span class="field__label">Type</span>
        ${segmented({ action: 'labels.printer.type', value: p.type, label: 'Type d\'imprimante', items: Object.entries(PRINTER_TYPES).map(([value, t]) => ({ value, label: value === 'office' ? 'Bureau (A4)' : 'Thermique' })) })}</div>
      <label class="field"><span class="field__label">Format</span><select class="select" name="format">${PRINTER_TYPES[p.type].formats.map((f) => html`<option value="${f}" ${f === p.format ? 'selected' : ''}>${LABEL_FORMATS[f].name}</option>`)}</select></label>
      ${p.type === 'thermal' ? html`
        <label class="field"><span class="field__label">Résolution</span><select class="select" name="dpi">${[203, 300, 406].map((d) => html`<option value="${d}" ${d === p.dpi ? 'selected' : ''}>${d} dpi</option>`)}</select></label>
        <label class="field"><span class="field__label">Envoi</span><select class="select" name="output">
          <option value="print" ${p.output === 'print' ? 'selected' : ''}>Impression système (pilote installé)</option>
          <option value="zpl" ${p.output === 'zpl' ? 'selected' : ''}>Fichier ZPL à transmettre à l'imprimante</option></select></label>` : ''}
      <div class="grid2">
        <label class="field"><span class="field__label">Décalage horizontal (mm)</span><input class="input input--mono" name="offsetX" type="number" step="0.5" min="-10" max="10" value="${p.offsetX}"></label>
        <label class="field"><span class="field__label">Décalage vertical (mm)</span><input class="input input--mono" name="offsetY" type="number" step="0.5" min="-10" max="10" value="${p.offsetY}"></label></div>
      <p class="field__hint">Le décalage corrige une impression légèrement à côté des étiquettes (calibrage).</p>
      <button type="submit" class="btn btn--primary btn--block">Enregistrer</button>
      <button type="button" class="btn btn--secondary btn--block" data-action="labels.test">${icon('printer')}Imprimer une étiquette de test</button></form>`,
  });
}

function readPrinterForm(form) {
  return normalizePrinter({ ...printerProfile(), format: val(form, 'format'), dpi: val(form, 'dpi') || printerProfile().dpi, output: val(form, 'output') || 'print', offsetX: val(form, 'offsetX'), offsetY: val(form, 'offsetY') });
}

// ── Écran ──
const picked = () => [...L.picks.entries()].map(([ean, copies]) => ({ a: db().articles[ean], copies })).filter((x) => x.a);

function articlesTab() {
  const list = picked();
  return html`
    ${picker('labels', { onPick: add })}
    <div class="chips chips--wrap labels__quick">
      <button type="button" class="chip" data-action="labels.alerts">${icon('alert', 'i--sm')}Pièces sous le seuil</button>
      ${list.length ? html`<button type="button" class="chip" data-action="labels.clear">${icon('x', 'i--sm')}Vider la liste</button>` : ''}</div>
    ${list.length ? html`<h3 class="eyebrow section-title">${plural(list.length, 'pièce')} · ${plural(list.reduce((n, x) => n + x.copies, 0), 'étiquette')}</h3>
      <ul class="list" data-flip>${list.map(({ a, copies }) => html`<li class="row row--compact" data-key="${a.ean}"><span class="row__body"><span class="row__title">${a.name}</span><span class="row__meta num">${a.ean}</span></span>
        ${miniQty({ step: 'labels.copies', change: 'labels.set', ean: a.ean, value: copies, max: 500, name: a.name })}</li>`)}</ul>`
      : emptyState({ icon: 'tag', title: 'Aucune pièce choisie', text: 'Scannez ou recherchez les pièces à étiqueter.' })}`;
}

function locationsTab() {
  const d = depot();
  const locs = depotPlaces(db(), d.id);
  const racks = [...new Set(locs.map((l) => l.rack).filter(Boolean))];
  const shown = L.rack ? locs.filter((l) => l.rack === L.rack) : locs;
  return html`${racks.length > 1 ? html`<div class="chips chips--wrap">${['', ...racks].map((r) => html`<button type="button" class="chip" data-action="labels.rack" data-value="${r}" aria-pressed="${String(L.rack === r)}">${r || 'Tous les racks'}</button>`)}</div>` : ''}
    ${shown.length ? html`<p class="muted pad">${plural(shown.length, 'emplacement')} · une étiquette QR chacun.</p>` : emptyState({ icon: 'pin', title: 'Aucun emplacement', text: 'Il n\'y a rien à étiqueter dans ce dépôt.', action: can('location.edit') ? html`<a class="btn btn--secondary btn--sm" href="#/admin?s=locations">Créer des emplacements</a>` : '' })}`;
}

function jobList() {
  if (L.tab === 'locations') {
    const d = depot();
    return depotPlaces(db(), d.id).filter((l) => !L.rack || l.rack === L.rack).map((l) => ({ item: locationItem(l, d), copies: 1 }));
  }
  return picked().map(({ a, copies }) => ({ item: articleItem(a, locCode(articleLocations(db(), a.ean, depot().id)[0])), copies }));
}

function render() {
  const p = printerProfile(), f = LABEL_FORMATS[p.format];
  const total = jobList().reduce((n, x) => n + x.copies, 0);
  return html`<section>${pageHead({ title: 'Étiquettes', sub: depot().name })}
    <div class="pad stack">
      <div class="card printer-card"><span class="printer-card__icon">${icon('printer')}</span><span class="grow"><strong>${p.type === 'thermal' ? 'Imprimante thermique' : 'Imprimante de bureau'}</strong><span class="muted printer-card__fmt">${f.name}${p.type === 'thermal' ? ` · ${p.dpi} dpi · ${p.output === 'zpl' ? 'fichier ZPL' : 'impression système'}` : ''}</span></span>
        <button type="button" class="btn btn--text" data-action="labels.printer">Modifier</button></div>
      ${segmented({ action: 'labels.tab', value: L.tab, label: 'Type d\'étiquettes', items: [{ value: 'articles', label: 'Pièces', icon: 'tag' }, { value: 'locations', label: 'Emplacements', icon: 'qr' }] })}
      <div class="labels__panel" data-key="${L.tab}">${L.tab === 'articles' ? articlesTab() : locationsTab()}</div>
      ${total && f.kind === 'sheet' ? html`<label class="field"><span class="field__label">Planche entamée : cases déjà utilisées</span><input class="input input--mono" type="number" inputmode="numeric" min="0" max="${f.cols * f.rows - 1}" value="${L.skip}" data-change="labels.skip"></label>` : ''}</div>
    ${total ? html`<div class="sticky-action"><button type="button" class="btn btn--primary btn--block" data-action="labels.print">${icon(p.output === 'zpl' ? 'download' : 'printer')}<span>${p.output === 'zpl' ? 'Télécharger' : 'Imprimer'} <span class="num" data-flap>${fmtInt(total)}</span> ${total > 1 ? 'étiquettes' : 'étiquette'}</span></button></div>` : ''}</section>`;
}

function add(ean) {
  L.tab = 'articles';
  L.picks.set(ean, Math.min(500, (L.picks.get(ean) ?? 0) + 1));
  refresh();
}
/** Douchette : utilisable aussi depuis l'onglet « Emplacements ». */
function onWedge(code) {
  const ean = resolveEan(db(), code);
  if (!ean) { feedback('error'); toast(`Code ${code} inconnu du catalogue.`, { tone: 'error' }); return; }
  feedback('scan');
  add(ean);
}

export const labelsRoute = {
  title: 'Étiquettes', back: true, perm: 'labels', render,
  mount() { stopWedge?.(); stopWedge = listenWedge(onWedge); },
  unmount() { stopWedge?.(); stopWedge = null; resetPicker('labels'); },
};

export function initLabels() {
  const copies = (ean, n) => { if (n <= 0) L.picks.delete(ean); else L.picks.set(ean, Math.min(500, n)); refresh(); };
  actions({
    'labels.tab': (el) => { L.tab = el.dataset.value; refresh(); },
    'labels.copies': (el) => copies(el.dataset.ean, (L.picks.get(el.dataset.ean) ?? 0) + Number(el.dataset.delta)),
    'labels.set': (el) => copies(el.dataset.ean, Math.floor(Number(el.value)) || 0),
    'labels.alerts': () => { for (const r of reorderList(db(), depot().id)) if (!L.picks.has(r.article.ean)) L.picks.set(r.article.ean, 1); refresh(); },
    'labels.clear': () => { L.picks.clear(); refresh(); },
    'labels.rack': (el) => { L.rack = el.dataset.value; refresh(); },
    'labels.skip': (el) => { L.skip = Math.max(0, Math.floor(Number(el.value)) || 0); refresh(); },
    'labels.print'() {
      const job = jobList();
      const p = printerProfile();
      if (p.output === 'zpl') {
        download(`etiquettes-${localDay()}.zpl`, toZpl(job, { format: p.format, dpi: p.dpi }), 'text/plain');
        toast('Fichier ZPL téléchargé : envoyez-le à l\'imprimante (outil du fabricant, partage réseau ou USB).', { tone: 'ok', ms: 7000 });
        return;
      }
      const n = printLabelJob(job, { profile: p, skip: L.skip }), f = LABEL_FORMATS[p.format];
      if (f.kind === 'sheet') { L.skip = (L.skip + n) % (f.cols * f.rows); refresh(); } // la prochaine impression reprend où la planche s'arrête
      toast(`${plural(n, 'étiquette envoyée', 'étiquettes envoyées')} à l'impression.`, { tone: 'ok' });
    },
    'labels.printer': () => printerSheet(),
    'labels.printer.type'(el) {
      prefs.set('printer', normalizePrinter({ ...printerProfile(), type: el.dataset.value, format: '' }));
      printerSheet();
    },
    async 'labels.printer.save'(form) {
      prefs.set('printer', readPrinterForm(form));
      await closeSheet();
      toast('Imprimante enregistrée pour cet appareil.', { tone: 'ok' });
      refresh();
    },
    'labels.test'(el) {
      const p = readPrinterForm(el.closest('form'));
      const sample = { item: { kind: 'article', ean: '3700089690011', name: 'Étiquette de test — MODE', ref: 'TEST', loc: 'R1-A1-E1' }, copies: 1 };
      if (p.output === 'zpl') download('etiquette-test.zpl', toZpl([sample], { format: p.format, dpi: p.dpi }), 'text/plain');
      else printLabelJob([sample], { profile: p });
    },
  });
}

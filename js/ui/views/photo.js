// Deux questions posées à une photo. « Quelle est cette pièce ? » — la plus ressemblante du catalogue, avec sa place et son
// stock, pour toute l'équipe. « Quelles pièces dans ce produit ? » — ses pièces détachées, à ajouter au catalogue avec leur
// fiche de montage, pour les responsables.
import { html, plural } from '../../lib/text.js';
import { shrink } from '../../lib/image.js';
import { nextInternalEan } from '../../lib/ean.js';
import { icon, actions, val } from '../dom.js';
import { can, run, storage, state, db, depot, screenState } from '../state.js';
import { importSuggestedParts, knownParts } from '../../core/ops-import.js';
import { upsertArticle } from '../../core/ops.js';
import { pieceRow } from '../../core/find.js';
import { analyzePhoto, analyzeViaServer, readApiKey, saveApiKey, clearApiKey, AiError, AI } from '../../core/ai.js';
import { identifyPhoto, identifyViaServer, partsToCompare } from '../../core/identify.js';
import { serverConfig } from '../sync-ui.js';
import { apiUrl } from '../net.js';
import { viaServer, aiReady } from '../ai.js';
import { pageHead, emptyState, segmented, articleRow, filePick, fileZone } from '../components.js';
import { navigate, refresh } from '../router.js';
import { confirmDialog } from '../dialogs.js';
import { doneWithUndo } from '../quick.js';
import { feedback } from '../feedback.js';
import { toast } from '../toast.js';
import { openArticle } from './article-sheet.js';

const EMPTY = { phase: 'idle', file: null, photo: null, result: null, made: '', known: new Map(), selected: new Set(), kit: false, error: '', abort: null };
const P = screenState(() => ({ mode: 'part', next: null, ...EMPTY, known: new Map(), selected: new Set() })); // `next` : photo prise sur un autre écran, à traiter en arrivant
const reset = () => Object.assign(P, EMPTY, { known: new Map(), selected: new Set() });
const isPart = () => P.mode === 'part';
/** Suggestions regroupées par ce qu'on remplace le plus souvent (`priority` du modèle). */
const GROUPS = [['high', 'S\'usent ou se remplacent souvent'], ['medium', 'Courantes'], ['low', 'Plus rares']];
const SURE = { high: ['pill--ok', 'Très probable'], medium: ['pill--info', 'Possible'], low: ['', 'Peu probable'] };

/** Ce que chaque question dit à l'écran. */
const WORDS = {
  part: { title: 'Quelle est cette pièce ?', sub: 'Sans étiquette ni code : photographiez-la, elle est cherchée dans le catalogue.', drop: 'Photographier la pièce', hint: 'Sur un fond uni, avec une pièce de monnaie à côté pour la taille',
    wait: 'Comparaison en cours…', detail: () => `Avec ${plural(Object.keys(db().articles).length, 'pièce')} du catalogue.` },
  product: { title: 'Analyser un produit', sub: 'Une photo suffit pour obtenir la liste de ses pièces détachées.', drop: 'Prendre ou choisir une photo', hint: 'Le produit entier, bien éclairé',
    wait: 'Analyse en cours…', detail: () => 'Le produit d\'abord, puis ses pièces.' },
};
const words = () => WORDS[P.mode];

// La pièce est dans la main : l'appareil photo s'ouvre directement. Un produit peut venir d'une photo existante.
const pick = () => ({ id: 'photo-file', change: 'photo.file', accept: 'image/*', camera: isPart() });
const shoot = (tone, text) => filePick({ ...pick(), cls: `btn ${tone} btn--block`, label: html`${icon('camera')}${text}` });
const problem = () => (P.error ? html`<div class="banner banner--error" role="alert" data-key="error">${icon('alert', 'i--sm')}<span class="banner__text">${P.error}</span></div>` : '');
const picture = (alt) => html`<img class="photo-big" src="${P.photo.dataUrl}" alt="${alt}" data-key="photo">`;

/** Chaque étape : ce qu'on voit, et l'action principale, toujours sous le pouce. */
const STEPS = {
  key: () => (can('article.edit') ? { body: html`${problem()}
    <form class="card card--gold stack" id="photo-key" data-submit="photo.key.save" novalidate>
      <h3 class="card__title">${icon('key', 'i--sm')} Clé API Anthropic requise</h3>
      <p class="muted">L'analyse utilise l'API Claude avec <strong>votre propre clé</strong>. Elle est enregistrée uniquement sur cet appareil et envoyée uniquement à api.anthropic.com.
        Créez une clé dédiée (console.anthropic.com), idéalement avec une limite de dépense, et supprimez-la d'ici si l'appareil est partagé.</p>
      <label class="field"><span class="field__label">Clé API</span><input class="input input--mono" name="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk-ant-…" required></label>
      <p class="field__error" data-err role="alert"></p></form>`,
  action: html`<button type="submit" form="photo-key" class="btn btn--primary btn--block">Enregistrer la clé</button>` }
    : { body: emptyState({ icon: 'key', title: 'Pas encore activé ici', text: 'Un responsable peut activer la reconnaissance par photo sur cet appareil.' }) }),

  idle: () => ({ body: html`${problem()}${fileZone({ ...pick(), icon: 'camera', title: words().drop, hint: words().hint, drop: 'Vous pouvez aussi glisser une photo ici, ou la coller.' })}` }),

  preview: () => ({ body: html`${problem()}${picture('Photo à analyser')}
      ${shoot('btn--ghost', 'Prendre une autre photo')}`,
  action: html`<button type="button" class="btn btn--primary btn--block" data-action="photo.analyze">${icon('sparkles')}${P.error ? 'Réessayer' : isPart() ? 'Chercher cette pièce' : 'Analyser le produit'}</button>` }),

  loading: () => ({ body: html`<div class="photo-look">${picture('Photo en cours d\'analyse')}
        <div class="reticle" aria-hidden="true"><i class="reticle__c reticle__c--tl"></i><i class="reticle__c reticle__c--tr"></i><i class="reticle__c reticle__c--bl"></i><i class="reticle__c reticle__c--br"></i><i class="reticle__line"></i></div></div>
      <p class="photo-wait" role="status"><strong>${words().wait}</strong><span class="muted block">${words().detail()}</span></p>
      <button type="button" class="btn btn--ghost btn--block" data-action="photo.cancel">Annuler</button>` }), // jamais à la place du bouton « Analyser » : un double appui annulerait tout

  result: () => (isPart() ? foundStep() : partsStep()),
};

// ── « Quelle est cette pièce ? » ──
function foundStep() {
  const { seen, matches } = P.result;
  const rows = matches.flatMap((m) => { const a = db().articles[m.ean]; return a ? [{ ...m, article: a }] : []; }); // supprimée entre-temps : passée
  const [best] = rows;
  const creates = can('article.create');
  const create = (tone, label) => html`<button type="button" class="btn ${tone} btn--block" data-action="photo.create">${icon('plus')}${label}</button>`;
  const again = (tone) => shoot(tone, 'Photographier une autre pièce');
  const made = db().articles[P.made];
  if (made) return {
    title: 'Pièce créée', sub: 'Collez-lui une étiquette : elle se scannera la prochaine fois.',
    body: html`<div class="photo-found">${picture('Pièce photographiée')}<p>${seen}</p></div>
      <div data-key="made"><ul class="list"><li>${articleRow(pieceRow(db(), depot().id, made))}</li></ul></div>`,
    action: again('btn--secondary'),
  };
  return {
    title: !best ? 'Pas au catalogue' : best.confidence === 'high' ? 'Sans doute celle-ci' : 'Elle ressemble à…',
    sub: best ? 'Touchez une pièce pour ouvrir sa fiche.' : 'Aucune pièce du catalogue ne lui ressemble.',
    body: html`
      <div class="photo-found">${picture('Pièce photographiée')}<p role="status">${seen || 'Photo comparée au catalogue.'}</p></div>
      ${rows.length ? html`<div data-key="matches"><ul class="list">${rows.map(({ article, confidence, why }) => html`<li data-key="${article.ean}">${articleRow(pieceRow(db(), depot().id, article), {
          extra: html`<span class="match"><span class="pill ${SURE[confidence][0]}">${SURE[confidence][1]}</span> ${why}</span>` })}</li>`)}</ul></div>` : ''}
      ${best?.confidence === 'high' && !best.article.photo && can('article.edit') ? html`<div class="card photo-keep"><p>Sa fiche n'a pas encore de photo.</p><button type="button" class="btn btn--secondary btn--sm" data-action="photo.keep" data-ean="${best.article.ean}">Y mettre celle-ci</button></div>` : ''}
      ${best && creates ? create('btn--ghost', 'Créer une nouvelle pièce') : !best && creates ? again('btn--ghost') : ''}`,
    action: best || !creates ? again('btn--secondary') : create('btn--primary', 'Créer la pièce'),
  };
}

/** La photo prise, au format des fiches. */
const cardPhoto = async () => { try { return (await shrink(P.file, { max: 400, quality: 0.7 })).dataUrl; } catch { return undefined; } };

// ── « Quelles pièces dans ce produit ? » ──
const suggestion = (p) => {
  const ean = P.known.get(p.id), about = [p.family, p.description].filter(Boolean).join(' · ');
  return html`<li data-key="${p.id}">${ean
    ? html`<button type="button" class="row" data-action="article.open" data-ean="${ean}"><span class="photo-known">${icon('check', 'i--sm')}</span>
        <span class="row__body"><span class="row__title">${p.name}</span><span class="row__meta">Déjà au catalogue</span></span>${icon('chevron', 'i--sm')}</button>`
    : html`<label class="row row--check"><input type="checkbox" data-change="photo.toggle" data-id="${p.id}" ${P.selected.has(p.id) ? 'checked' : ''}>
        <span class="row__body"><span class="row__title">${p.name}</span><span class="row__meta">${about}</span></span>
        <span class="row__trail"><span class="row__qty">${p.typical_threshold}</span><span class="row__sub">seuil</span></span></label>`}</li>`;
};

function partsStep() {
  const { product, parts } = P.result, n = P.selected.size, lines = n + P.known.size;
  const withKit = P.kit && lines > 0;
  return {
    title: product.name, sub: product.category || 'Produit analysé',
    body: html`
      <div class="photo-found">${picture('Produit analysé')}<div><p>${product.description}</p>${product.confidence === 'low' ? html`<p class="text-amber">${icon('alert', 'i--sm')}Identification incertaine : vérifiez la liste.</p>` : ''}</div></div>
      ${parts.length ? GROUPS.map(([key, title]) => { const list = parts.filter((p) => p.priority === key); return list.length ? html`<div data-key="${key}"><h3 class="eyebrow photo-group">${title}</h3><ul class="list">${list.map(suggestion)}</ul></div>` : ''; })
        : emptyState({ icon: 'search', title: 'Aucune pièce reconnue', text: 'Essayez une photo plus nette, le produit entier sur un fond uni.' })}
      ${lines && can('kit.manage') ? html`<label class="check check--long card"><input type="checkbox" data-change="photo.kit" ${P.kit ? 'checked' : ''}><span><strong>Créer aussi la fiche de montage</strong><span class="muted block">« ${product.name} » : ${plural(lines, 'pièce')}, une de chaque. Quantités à ajuster ensuite.</span></span></label>` : ''}
      ${parts.length ? html`<p class="muted">Chaque pièce ajoutée reçoit un code interne (aucun code-barres n'est inventé) et un stock à 0.</p>` : ''}
      ${shoot('btn--ghost', 'Photographier un autre produit')}`,
    action: parts.length ? html`<button type="button" class="btn btn--primary btn--block" data-action="photo.import" ${n || withKit ? '' : 'disabled'}>${icon('plus')}${n ? `Ajouter ${plural(n, 'pièce')}${withKit ? ' et la fiche' : ' au catalogue'}` : 'Créer la fiche'}</button>` : '',
  };
}

// ── Écran ──
/** Avant l'envoi : ce qui part, par où, et quel modèle répond. */
const footer = () => html`<p class="muted center photo-model">${isPart() ? 'La photo et la liste de vos pièces (nom, famille, référence) sont envoyées à l\'API Claude, sans stock ni prix. ' : ''}${viaServer()
  ? html`Analyse assurée par le serveur de l'entreprise · ${AI.model}${serverConfig().aiDailyLimit ? ` · ${serverConfig().aiDailyLimit} analyses par jour et par compte` : ''}`
  : html`Modèle : ${AI.model}${can('article.edit') ? html`<button type="button" class="btn btn--text" data-action="photo.key.remove">Supprimer ma clé API de cet appareil</button>` : ''}`}</p>`;

function render(r) {
  if (r.via === 'new') reset();
  P.mode = r.params.get('m') === 'product' && can('article.edit') ? 'product' : 'part';
  const step = aiReady() || P.phase === 'loading' ? P.phase : 'key';
  const { title = words().title, sub = words().sub, body, action } = STEPS[step]();
  return html`<section>
    ${pageHead({ title, sub })}
    ${can('article.edit') && step !== 'loading' && step !== 'result' ? html`<div class="pad pad--tight">${segmented({ action: 'photo.mode', value: P.mode, label: 'Que cherchez-vous ?', items: [{ value: 'part', label: 'Une pièce' }, { value: 'product', label: 'Un produit' }] })}</div>` : ''}
    <div id="photo-body" class="pad stack">${body}${step === 'idle' || step === 'preview' ? footer() : ''}</div>
    ${action ? html`<div class="sticky-action">${action}</div>` : ''}</section>`;
}

export const photoRoute = {
  title: (r) => (r.params.get('m') === 'product' ? 'Analyser un produit' : 'Reconnaître une pièce'), back: true, perm: 'move', render,
  mount() { const file = P.next; P.next = null; if (file) take(file); },
  unmount() { P.abort?.abort(); if (P.phase === 'loading') reset(); }, // le résultat, lui, attend un « Retour »
};

/** Une photo prise ailleurs (viseur, sans code lisible) : même recherche, sans la refaire. */
export function recognise(file) {
  P.next = file;
  navigate('photo');
}

/** Photo choisie : une pièce est cherchée tout de suite, un produit se vérifie d'abord à l'écran. */
async function take(file) {
  try { P.photo = await shrink(file, { max: 1024, quality: 0.8 }); } catch { P.error = 'Image illisible : choisissez une autre photo.'; refresh(); return; }
  Object.assign(P, { file, phase: 'preview', error: '', made: '' });
  if (isPart() && aiReady()) await ask(); else refresh();
}

/** Les deux questions, avec la clé de l'appareil ou par le serveur. */
function findPart(how) {
  const depotId = depot().id;
  return viaServer() ? identifyViaServer({ url: apiUrl('ai/identify'), depotId, articles: db().articles, ...how }) : identifyPhoto({ apiKey: readApiKey(storage), parts: partsToCompare(db(), depotId), ...how });
}
const listParts = (how) => (viaServer() ? analyzeViaServer({ url: apiUrl('ai/analyze'), ...how }) : analyzePhoto({ apiKey: readApiKey(storage), ...how }));

async function ask() {
  if (isPart() && !Object.keys(db().articles).length) { P.error = 'Le catalogue est vide : il n\'y a rien à comparer.'; refresh(); return; }
  const abort = new AbortController();
  const how = { base64: P.photo.base64, mime: 'image/jpeg', signal: abort.signal };
  Object.assign(P, { phase: 'loading', error: '', abort });
  refresh();
  try {
    const result = await (isPart() ? findPart(how) : listParts(how));
    if (P.abort !== abort) return; // écran quitté entre-temps : plus rien à montrer
    P.result = result;
    if (isPart()) feedback(result.matches[0]?.confidence === 'high' ? 'ok' : 'scan');
    else {
      P.known = knownParts(db(), result.parts);
      P.selected = new Set(result.parts.filter((p) => p.priority === 'high' && !P.known.has(p.id)).map((p) => p.id));
    }
    P.phase = 'result';
  } catch (e) {
    if (P.abort !== abort) return;
    if (!(e instanceof AiError)) throw e;
    if (e.clearKey) clearApiKey(storage);
    P.phase = 'preview';
    if (e.code !== 'abort') P.error = state.online ? e.message : 'Vous êtes hors ligne : l\'analyse nécessite une connexion.';
  }
  refresh();
}

export function initPhoto() {
  actions({
    'photo.mode'(el) {
      const { photo, file } = P; // la photo déjà prise sert aussi à l'autre question
      if (el.dataset.value === P.mode) return;
      navigate('photo', { params: el.dataset.value === 'product' ? { m: 'product' } : undefined, replace: true });
      if (photo) { Object.assign(P, { photo, file, phase: 'preview' }); refresh(); }
    },
    'photo.key.save'(form) {
      try { saveApiKey(storage, val(form, 'key')); } catch (e) { if (!(e instanceof AiError)) throw e; form.querySelector('[data-err]').textContent = e.message; return; }
      P.error = '';
      toast('Clé enregistrée.', { tone: 'ok' });
      refresh();
    },
    async 'photo.key.remove'() {
      if (!(await confirmDialog({ title: 'Supprimer la clé API ?', message: 'Vous devrez la saisir à nouveau pour analyser une photo.', confirmLabel: 'Supprimer', danger: true }))) return;
      clearApiKey(storage); reset(); refresh();
      toast('Clé supprimée de cet appareil.');
    },
    async 'photo.file'(input) {
      const f = input.files?.[0];
      if (!f) return;
      input.value = '';
      await take(f);
    },
    'photo.analyze': () => ask(),
    'photo.cancel': () => P.abort?.abort(),
    async 'photo.create'() {
      const { name, family } = P.result;
      openArticle(null, 'form', { ean: nextInternalEan(Object.keys(db().articles)), name, family, photo: await cardPhoto(), created: (ean) => { P.made = ean; } });
    },
    async 'photo.keep'(el) {
      const a = db().articles[el.dataset.ean], photo = await cardPhoto();
      if (!a || !photo) return;
      run(upsertArticle, { ...a, photo });
      doneWithUndo(`Photo ajoutée à la fiche de ${a.name}`, () => run(upsertArticle, { ...db().articles[a.ean], photo: '' }), { after: 'Photo retirée.' });
    },
    'photo.toggle'(el) { if (el.checked) P.selected.add(el.dataset.id); else P.selected.delete(el.dataset.id); refresh(); },
    'photo.kit'(el) { P.kit = el.checked; refresh(); },
    'photo.import'() {
      const { eans, kitId } = run(importSuggestedParts, {
        parts: P.result.parts.filter((p) => P.selected.has(p.id)),
        ...(P.kit && { kit: { name: P.result.product.name, known: [...new Set(P.known.values())] } }),
      });
      toast([eans.length ? `${plural(eans.length, 'pièce ajoutée', 'pièces ajoutées')} au catalogue` : '', kitId ? 'fiche de montage créée' : ''].filter(Boolean).join(', ').replace(/^f/, 'F') + '.', { tone: 'ok' });
      navigate(kitId ? `kit/${kitId}` : 'articles');
    },
  });
}

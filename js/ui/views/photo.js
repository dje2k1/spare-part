// Analyse d'un produit par photo : l'IA en propose les pièces détachées. Celles qui manquent s'ajoutent au catalogue, et
// l'ensemble peut devenir la fiche de montage du produit, prête pour la prochaine réparation.
import { html, plural } from '../../lib/text.js';
import { shrink } from '../../lib/image.js';
import { icon, actions, val } from '../dom.js';
import { can, run, storage, state, db } from '../state.js';
import { importSuggestedParts, knownParts } from '../../core/ops-import.js';
import { analyzePhoto, analyzeViaServer, readApiKey, saveApiKey, clearApiKey, AiError, AI } from '../../core/ai.js';
import { serverConfig } from '../sync-ui.js';
import { apiUrl } from '../net.js';
import { pageHead, emptyState } from '../components.js';
import { navigate, refresh } from '../router.js';
import { confirmDialog } from '../dialogs.js';
import { toast } from '../toast.js';

const EMPTY = { phase: 'idle', photo: null, result: null, known: new Map(), selected: new Set(), kit: false, error: '', abort: null };
const P = { ...EMPTY };
const reset = () => Object.assign(P, EMPTY, { known: new Map(), selected: new Set() });
/** Suggestions regroupées par ce qu'on remplace le plus souvent (`priority` du modèle). */
const GROUPS = [['high', 'S\'usent ou se remplacent souvent'], ['medium', 'Courantes'], ['low', 'Plus rares']];
/** Mode serveur avec clé configurée : l'analyse passe par le serveur, aucune clé sur l'appareil. */
const viaServer = () => state.serverMode && Boolean(serverConfig()?.ai);
const ready = () => viaServer() || Boolean(readApiKey(storage));

const fileInput = () => html`<input type="file" id="photo-file" class="sr-only" accept="image/*" data-change="photo.file">`;
const problem = () => (P.error ? html`<div class="banner banner--error" role="alert" data-key="error">${icon('alert', 'i--sm')}<span class="banner__text">${P.error}</span></div>` : '');
const picture = (alt) => html`<img class="photo-big" src="${P.photo.dataUrl}" alt="${alt}" data-key="photo">`;

/** Chaque étape : ce qu'on voit, et l'action principale, toujours sous le pouce. */
const STEPS = {
  key: () => ({ body: html`${problem()}
    <form class="card card--gold stack" id="photo-key" data-submit="photo.key.save" novalidate>
      <h3 class="card__title">${icon('key', 'i--sm')} Clé API Anthropic requise</h3>
      <p class="muted">L'analyse utilise l'API Claude avec <strong>votre propre clé</strong>. Elle est enregistrée uniquement sur cet appareil et envoyée uniquement à api.anthropic.com.
        Créez une clé dédiée (console.anthropic.com), idéalement avec une limite de dépense, et supprimez-la d'ici si l'appareil est partagé.</p>
      <label class="field"><span class="field__label">Clé API</span><input class="input input--mono" name="key" type="password" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="sk-ant-…" required></label>
      <p class="field__error" data-err role="alert"></p></form>`,
  action: html`<button type="submit" form="photo-key" class="btn btn--primary btn--block">Enregistrer la clé</button>` }),

  idle: () => ({ body: html`${problem()}<label class="photo-drop" for="photo-file">${icon('camera', 'i--xl')}<span class="photo-drop__title">Prendre ou choisir une photo</span><span class="muted">Le produit entier, bien éclairé</span></label>${fileInput()}` }),

  preview: () => ({ body: html`${problem()}${picture('Photo à analyser')}
      <label class="btn btn--ghost btn--block" for="photo-file">${icon('camera')}Prendre une autre photo</label>${fileInput()}`,
  action: html`<button type="button" class="btn btn--primary btn--block" data-action="photo.analyze">${icon('sparkles')}${P.error ? 'Réessayer' : 'Analyser le produit'}</button>` }),

  loading: () => ({ body: html`${picture('Photo en cours d\'analyse')}
      <div class="photo-wait"><span class="spinner" aria-hidden="true"></span><p role="status"><strong>Analyse en cours…</strong><span class="muted block">Le produit d'abord, puis ses pièces.</span></p></div>
      <button type="button" class="btn btn--ghost btn--block" data-action="photo.cancel">Annuler</button>` }), // jamais à la place du bouton « Analyser » : un double appui annulerait tout

  result: resultStep,
};

const suggestion = (p) => {
  const ean = P.known.get(p.id), about = [p.family, p.description].filter(Boolean).join(' · ');
  return html`<li data-key="${p.id}">${ean
    ? html`<button type="button" class="row" data-action="article.open" data-ean="${ean}"><span class="photo-known">${icon('check', 'i--sm')}</span>
        <span class="row__body"><span class="row__title">${p.name}</span><span class="row__meta">Déjà au catalogue</span></span>${icon('chevron', 'i--sm')}</button>`
    : html`<label class="row row--check"><input type="checkbox" data-change="photo.toggle" data-id="${p.id}" ${P.selected.has(p.id) ? 'checked' : ''}>
        <span class="row__body"><span class="row__title">${p.name}</span><span class="row__meta">${about}</span></span>
        <span class="row__trail"><span class="row__qty">${p.typical_threshold}</span><span class="row__sub">seuil</span></span></label>`}</li>`;
};

function resultStep() {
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
      <button type="button" class="btn btn--ghost btn--block" data-action="photo.reset">Analyser un autre produit</button>`,
    action: parts.length ? html`<button type="button" class="btn btn--primary btn--block" data-action="photo.import" ${n || withKit ? '' : 'disabled'}>${icon('plus')}${n ? `Ajouter ${plural(n, 'pièce')}${withKit ? ' et la fiche' : ' au catalogue'}` : 'Créer la fiche'}</button>` : '',
  };
}

const footer = () => (viaServer()
  ? html`<p class="muted center photo-model">Analyse assurée par le serveur de l'entreprise · ${AI.model}${serverConfig().aiDailyLimit ? ` · ${serverConfig().aiDailyLimit} analyses par jour et par compte` : ''}</p>`
  : html`<p class="muted center photo-model">Modèle : ${AI.model}<button type="button" class="btn btn--text" data-action="photo.key.remove">Supprimer ma clé API de cet appareil</button></p>`);

function render() {
  const { title = 'Analyser un produit', sub = 'Une photo suffit pour obtenir la liste de ses pièces détachées.', body, action } = STEPS[ready() || P.phase === 'loading' ? P.phase : 'key']();
  return html`<section>
    ${pageHead({ title, sub })}
    <div id="photo-body" class="pad stack">${body}${ready() && P.phase !== 'loading' ? footer() : ''}</div>
    ${action ? html`<div class="sticky-action">${action}</div>` : ''}</section>`;
}

export const photoRoute = { title: 'Analyser un produit', back: true, perm: 'article.edit', render, unmount: () => { P.abort?.abort(); reset(); } };

export function initPhoto() {
  actions({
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
      try { P.photo = await shrink(f, { max: 1024, quality: 0.8 }); P.phase = 'preview'; P.error = ''; } catch { P.error = 'Image illisible : choisissez une autre photo.'; }
      input.value = '';
      refresh();
    },
    async 'photo.analyze'() {
      const abort = new AbortController(), { base64 } = P.photo;
      Object.assign(P, { phase: 'loading', error: '', abort });
      refresh();
      try {
        const ask = { base64, mime: 'image/jpeg', signal: abort.signal };
        const result = viaServer() ? await analyzeViaServer({ url: apiUrl('ai/analyze'), ...ask }) : await analyzePhoto({ apiKey: readApiKey(storage), ...ask });
        const known = knownParts(db(), result.parts);
        Object.assign(P, { phase: 'result', result, known, selected: new Set(result.parts.filter((p) => p.priority === 'high' && !known.has(p.id)).map((p) => p.id)) });
      } catch (e) {
        if (P.abort !== abort) return; // écran quitté entre-temps : plus rien à montrer
        if (!(e instanceof AiError)) throw e;
        if (e.clearKey) clearApiKey(storage);
        P.phase = 'preview';
        if (e.code !== 'abort') P.error = state.online ? e.message : 'Vous êtes hors ligne : l\'analyse nécessite une connexion.';
      }
      refresh();
    },
    'photo.cancel': () => P.abort?.abort(),
    'photo.toggle'(el) { if (el.checked) P.selected.add(el.dataset.id); else P.selected.delete(el.dataset.id); refresh(); },
    'photo.kit'(el) { P.kit = el.checked; refresh(); },
    'photo.reset': () => { reset(); refresh(); },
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

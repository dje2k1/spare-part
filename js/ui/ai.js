// L'analyse par photo est-elle possible ici ? Par le serveur quand l'entreprise y a mis sa clé, sinon avec celle de l'appareil.
import { html } from '../lib/text.js';
import { icon } from './dom.js';
import { state, storage } from './state.js';
import { serverConfig } from './sync-ui.js';
import { readApiKey } from '../core/ai.js';

/** L'appel passe par le serveur : aucune clé sur l'appareil. */
export const viaServer = () => state.serverMode && Boolean(serverConfig()?.ai);
export const aiReady = () => viaServer() || Boolean(readApiKey(storage));

/** Accès à la reconnaissance, là où l'on cherche une pièce qui n'a pas de code ; rien tant qu'elle n'est pas activée ici. */
export const photoRow = (title, text) => (aiReady() ? html`<a class="row row--compact" data-key="photo" href="#/photo"><span class="row__lead disc fam-rose">${icon('camera')}</span>
  <span class="row__body"><span class="row__title">${title}</span><span class="row__meta">${text}</span></span>${icon('chevron', 'i--sm')}</a>` : '');

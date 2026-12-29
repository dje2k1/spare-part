// Relais d'analyse photo (B3) : la clé API Anthropic reste sur le serveur (variable d'environnement),
// les appareils n'en voient jamais. Quota quotidien par utilisateur, image et requête contrôlées.
// La requête est construite par le MÊME code que sur l'appareil (js/core/ai.js, js/core/identify.js : modèle, consigne,
// format). Les pièces d'un produit sont assainies par l'appareil ; une pièce à reconnaître est comparée ici, au
// catalogue du serveur, et seuls des codes existants repartent.
import Anthropic from '@anthropic-ai/sdk';
import { buildRequest, AI, AiError } from '../js/core/ai.js';
import { buildIdentify, parseMatches } from '../js/core/identify.js';

const MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const MAX_B64 = 7_000_000; // ≈ 5 Mo d'image : limite de l'API

export function createAiProxy({ apiKey, baseURL, dailyLimit = 40, now = () => new Date(), log = console }) {
  if (!apiKey) return null;
  const client = new Anthropic({ apiKey, baseURL: baseURL || undefined, maxRetries: 2, timeout: 90_000 });
  const usage = new Map(); // « utilisateur:jour » → nombre d'analyses

  /** Contrôle l'image et le quota, puis relaie. `request` : construit la requête à partir de l'image contrôlée. */
  async function relay(body, user, signal, request) {
    const base64 = typeof body?.base64 === 'string' ? body.base64 : '';
    const mime = MIMES.has(body?.mime) ? body.mime : null;
    if (!mime) return { status: 400, error: 'Format d\'image non pris en charge (JPEG, PNG, WebP).' };
    if (!base64 || base64.length > MAX_B64 || !/^[A-Za-z0-9+/]+=*$/.test(base64)) return { status: 413, error: 'Image absente, illisible ou trop volumineuse.' };
    const key = `${user.id}:${now().toISOString().slice(0, 10)}`;
    const n = usage.get(key) ?? 0;
    if (n >= dailyLimit) return { status: 429, error: `Limite de ${dailyLimit} analyses par jour atteinte pour votre compte.` };
    usage.set(key, n + 1);
    if (usage.size > 5000) usage.delete(usage.keys().next().value);
    try {
      const msg = await client.messages.create(request({ base64, mime }), { signal });
      return { status: 200, message: { content: msg.content, stop_reason: msg.stop_reason, model: msg.model } };
    } catch (e) {
      usage.set(key, Math.max(0, (usage.get(key) ?? 1) - 1)); // un échec ne consomme pas le quota, ni n'efface une analyse menée en même temps
      if (e instanceof Anthropic.APIUserAbortError) return { status: 499, error: 'Analyse annulée.' };
      if (e instanceof Anthropic.AuthenticationError) { log.error?.('IA : clé API du serveur refusée'); return { status: 502, error: 'La clé API du serveur est refusée : prévenez l\'administrateur.' }; }
      if (e instanceof Anthropic.RateLimitError) return { status: 429, error: 'Service d\'analyse saturé : réessayez dans une minute.' };
      if (e instanceof Anthropic.BadRequestError) return { status: 400, error: `Requête refusée par le service d'analyse : ${e.message}` };
      if (e instanceof Anthropic.APIConnectionError) return { status: 503, error: 'Service d\'analyse injoignable depuis le serveur.' };
      if (e instanceof Anthropic.APIError) return { status: 502, error: `Erreur du service d'analyse (${e.status ?? 'inconnue'}).` };
      throw e;
    }
  }

  return {
    model: AI.model,
    dailyLimit,
    /** Les pièces d'un produit. @returns {Promise<{status:number, message?:object, error?:string}>} */
    analyze: (body, user, signal) => relay(body, user, signal, buildRequest),
    /** Quelle pièce du catalogue ? `parts` : liste du serveur. @returns {Promise<{status:number, found?:object, error?:string}>} */
    async identify(body, user, signal, parts) {
      if (!parts.length) return { status: 400, error: 'Le catalogue est vide : rien à comparer.' };
      const r = await relay(body, user, signal, (image) => buildIdentify({ ...image, parts }));
      if (r.status !== 200) return r;
      try { return { status: 200, found: parseMatches(r.message, parts) }; } catch (e) {
        if (!(e instanceof AiError)) throw e;
        return { status: 502, error: e.message };
      }
    },
  };
}

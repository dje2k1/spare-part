// Clé d'accès d'un appareil (WebAuthn) : Face ID, empreinte, Windows Hello. L'appareil reconnaît la personne et signe un défi ;
// la clé PUBLIQUE, confiée à l'activation, prouve que la réponse vient de lui. Le visage et l'empreinte n'en sortent jamais.
// La même vérification sert sur l'appareil (mode autonome, hors ligne) et sur le serveur.
import { bytesToB64, b64ToBytes } from '../lib/id.js';

const PRESENT = 0x01, RECOGNISED = 0x04, HAS_KEY = 0x40; // drapeaux de la réponse : quelqu'un est là, il est reconnu, une clé est jointe

/** Algorithmes acceptés (numéros COSE) : ES256 pour les téléphones et les Mac, RS256 pour Windows Hello. */
const ALGS = new Map([
  [-7, { key: { name: 'ECDSA', namedCurve: 'P-256' }, sign: { name: 'ECDSA', hash: 'SHA-256' } }],
  [-257, { key: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, sign: { name: 'RSASSA-PKCS1-v1_5' } }],
]);
export const PASSKEY_ALGS = [...ALGS.keys()];

// Tout circule en base64url, l'écriture de WebAuthn
export const toB64u = (buffer) => bytesToB64(new Uint8Array(buffer)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
export const fromB64u = (s) => b64ToBytes(s.replaceAll('-', '+').replaceAll('_', '/'));
export const newChallenge = () => toB64u(crypto.getRandomValues(new Uint8Array(32)));

const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const readClient = (clientData) => JSON.parse(new TextDecoder().decode(fromB64u(clientData)));
const importKey = (key, alg) => crypto.subtle.importKey('spki', fromB64u(key), ALGS.get(alg).key, true, ['verify']);

/** Défi auquel répond ce message ('' s'il est illisible). Il reste à vérifier : ici, on le lit seulement. */
export function challengeOf(clientData) {
  try { return String(readClient(clientData).challenge ?? ''); } catch { return ''; }
}

/** Réponse à CE défi, donnée sur CE site, par une personne que l'appareil a reconnue (et pas seulement touchée du doigt). */
async function sameContext(type, clientData, data, { challenge, host }) {
  const c = readClient(clientData), origin = new URL(c.origin), site = await sha256(new TextEncoder().encode(origin.hostname));
  return c.type === type && Boolean(challenge) && c.challenge === challenge && origin.host === host && c.crossOrigin !== true
    && data.length >= 37 && site.every((b, i) => b === data[i]) && (data[32] & PRESENT) !== 0 && (data[32] & RECOGNISED) !== 0;
}

/** Signature ECDSA : WebAuthn l'écrit en DER (deux entiers), WebCrypto la lit sur deux fois 32 octets. */
function rawSignature(der) {
  const raw = new Uint8Array(64);
  let at = 2;
  for (const end of [32, 64]) {
    const from = at + 2, to = from + der[at + 1], int = der.subarray(from, to), zeros = int.findIndex((b) => b !== 0);
    raw.set(int.subarray(zeros), end - (int.length - zeros));
    at = to;
  }
  return raw;
}

/**
 * Clé que l'appareil vient de créer. `context` : { challenge, host } attendus.
 * @returns {Promise<{id:string, key:string, alg:number}|null>} ce qu'il faut garder, ou null si quelque chose cloche
 */
export async function readNewKey({ id, key, alg, clientData, authData }, context) {
  try {
    const data = fromB64u(authData);
    if (!(await sameContext('webauthn.create', clientData, data, context)) || !(data[32] & HAS_KEY)) return null;
    // Après l'en-tête (37 octets) et le modèle d'appareil (16) : la longueur de l'identifiant (2), puis l'identifiant
    if (toB64u(data.subarray(55, 55 + (data[53] << 8 | data[54]))) !== id) return null;
    const { algorithm } = await importKey(key, alg);
    return algorithm.modulusLength < 2048 ? null : { id, key, alg };
  } catch { return null; }
}

/** La personne à qui appartient cette clé vient-elle de répondre à ce défi ? @returns {Promise<boolean>} */
export async function verifyProof({ key, alg }, { clientData, authData, signature }, context) {
  try {
    const data = fromB64u(authData), sig = fromB64u(signature);
    if (!(await sameContext('webauthn.get', clientData, data, context))) return false;
    const signed = new Uint8Array([...data, ...(await sha256(fromB64u(clientData)))]);
    return await crypto.subtle.verify(ALGS.get(alg).sign, await importKey(key, alg), alg === -7 ? rawSignature(sig) : sig, signed);
  } catch { return false; }
}

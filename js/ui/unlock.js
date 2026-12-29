// Ouvrir sans PIN : Face ID, empreinte ou Windows Hello. L'appareil crée une clé, la garde, et signe un défi quand il reconnaît
// quelqu'un (vérification : core/passkey.js, sur l'appareil ou par le serveur).
//
// Il reconnaît une personne enregistrée dans SES réglages, sans dire laquelle : un seul compte par appareil, un avertissement à
// l'activation, le PIN pour activer, et le PIN toujours demandé pour valider un inventaire.
import { html } from '../lib/text.js';
import { state, db, prefs, run, lockout } from './state.js';
import { PASSKEY_ALGS, toB64u, fromB64u, newChallenge, readNewKey, verifyProof } from '../core/passkey.js';
import { verifyPin } from '../core/auth.js';
import { recordAuth } from '../core/ops.js';
import { icon, actions } from './dom.js';
import { pinDialog, confirmDialog, closeDrawer } from './dialogs.js';
import { refresh } from './router.js';
import { knownPeople } from './session.js';
import { whileAsking } from './presence.js';
import { directory, newKeyChallenge, saveKey, dropKey, loginChallenge, loginWithKey, openOffline } from './sync-ui.js';
import { toast } from './toast.js';
import { feedback } from './feedback.js';

/** Le nom que l'appareil donne à la reconnaissance (« Ouvrir avec … ») et son dessin. */
function device() {
  const ua = navigator.userAgent, long = Math.max(screen.width, screen.height) / Math.min(screen.width, screen.height) > 2;
  if (/iPhone|iPod/.test(ua)) return long ? ['Face ID', 'face'] : ['Touch ID', 'finger']; // écran court : iPhone à bouton
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return ['Face ID ou Touch ID', 'face'];
  if (/Macintosh/.test(ua)) return ['Touch ID', 'finger'];
  return /Windows/.test(ua) ? ['Windows Hello', 'face'] : ['votre empreinte', 'finger'];
}
export const [unlockWith, unlockIcon] = device();

let able = false;
/** Cet appareil sait-il reconnaître quelqu'un, à cette adresse ? Non sans HTTPS, sans visage ni empreinte enregistrés, ou si l'adresse est un nombre (192.168.…). */
export const canUnlock = () => able;
async function detect() {
  const named = !/^[\d.]+$|:/.test(location.hostname);
  try { able = named && 'getPublicKey' in AuthenticatorAttestationResponse.prototype && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); } catch { able = false; }
}


// ── Clé de l'appareil ── { userId, id, key, alg, mark } dans les préférences, effacée avec les personnes qu'il connaît
const mine = (userId) => (state.serverMode ? '' : db()?.users[userId]?.pin?.salt);
/** Clé de cette personne sur cet appareil ; null si elle n'en a pas ou si son PIN a changé depuis (avec un serveur : c'est lui qui juge). */
export function keyOf(userId) {
  const k = prefs.get('unlock', null);
  return k && k.userId === userId && k.mark === mine(userId) ? k : null;
}
const forget = () => prefs.set('unlock', null);
/** PIN changé par son titulaire depuis cet appareil : la clé suit. `k` : celle qui valait avec l'ancien PIN. */
export const renewKey = (k) => { if (k) prefs.set('unlock', { ...k, mark: mine(k.userId) }); };

const NOT_SEEN = 'L\'appareil ne vous a pas reconnu, ou la demande a été fermée.';

/** PIN vérifié, puis défi à signer. @returns {Promise<{challenge:string}|{error:string}>} */
async function allow(user, pin) {
  if (state.serverMode) return newKeyChallenge(pin);
  const st = lockout.status(user.id);
  if (st.locked) return { error: 'Trop d\'essais : patientez avant de réessayer.' };
  if (!(await verifyPin(db().users[user.id].pin, pin))) { lockout.fail(user.id); return { error: 'PIN incorrect.' }; }
  lockout.success(user.id);
  return { challenge: newChallenge() };
}

/** Demande à l'appareil de créer la clé ; on peut réessayer tant qu'on veut sans retaper son PIN. @returns la réponse, ou null */
async function create(user, challenge) {
  for (;;) {
    try {
      const { id, response: r } = await whileAsking(navigator.credentials.create({ publicKey: {
        challenge: fromB64u(challenge), rp: { name: 'MODE Stock' }, user: { id: new TextEncoder().encode(user.id), name: user.name, displayName: user.name },
        pubKeyCredParams: PASSKEY_ALGS.map((alg) => ({ type: 'public-key', alg })), attestation: 'none', timeout: 60_000,
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      } }));
      return { id, alg: r.getPublicKeyAlgorithm(), key: toB64u(r.getPublicKey()), clientData: toB64u(r.clientDataJSON), authData: toB64u(r.getAuthenticatorData()) };
    } catch { if (!(await confirmDialog({ title: 'Pas reconnu', message: NOT_SEEN, confirmLabel: 'Réessayer' }))) return null; }
  }
}

const shared = () => (knownPeople().length > 1
  ? `${knownPeople().length} personnes se servent de cet appareil : toutes celles qui peuvent le déverrouiller pourront se connecter à votre place.`
  : 'Pour un appareil à vous seulement : qui peut le déverrouiller pourra se connecter à votre place.');

async function enable() {
  const user = state.session.user, before = prefs.get('unlock', null), other = before && before.userId !== user.id && db().users[before.userId]?.name;
  const ok = await pinDialog({
    title: `Ouvrir avec ${unlockWith}`,
    message: `${shared()} Ni votre visage ni votre empreinte n'en sortent.${other ? ` ${other} devra de nouveau taper son PIN ici.` : ''} Tapez votre PIN pour activer.`,
    expected: (state.serverMode ? directory()?.users.find((u) => u.id === user.id)?.pinLen : db().users[user.id].pin.len) || 0,
    verify: (pin) => allow(user, pin),
  });
  if (!ok) return;
  const reply = await create(user, ok.challenge);
  if (!reply) return;
  const key = await readNewKey(reply, { challenge: ok.challenge, host: location.host });
  const no = !key ? 'Cet appareil n\'a pas confirmé vous avoir reconnu : gardez votre PIN.' : state.serverMode ? await saveKey(reply) : '';
  if (no) { toast(no, { tone: 'error' }); return; }
  prefs.set('unlock', { ...key, userId: user.id, mark: mine(user.id) });
  if (!state.serverMode) run(recordAuth, { kind: 'key-on' });
  feedback('ok');
  toast('Activé : la prochaine fois, plus de PIN à taper.', { tone: 'ok' });
  refresh();
}

let next = null; // { at, asked } : défi demandé d'avance, pour que l'appui sur la touche ouvre la reconnaissance sans attendre le réseau
/** L'écran propose Face ID ou l'empreinte : avec un serveur, son défi est demandé tout de suite. */
export function prepare() { if (state.serverMode) next = { at: Date.now(), asked: loginChallenge() }; }
/** @returns {Promise<{challenge:string}|{error:string}|null>} null : autonome, ou serveur injoignable */
async function serverChallenge() {
  if (!state.serverMode) return null;
  const kept = next, asked = await kept?.asked, age = Date.now() - (kept?.at ?? 0);
  next = null;
  return age < (asked?.challenge ? 4 * 60_000 : 10_000) ? asked : loginChallenge(); // un défi vaut cinq minutes ; un serveur injoignable l'est encore quelques secondes après
}

/**
 * L'appareil reconnaît la personne, puis la session s'ouvre. `seen` : appelée dès qu'elle est reconnue.
 * @returns {Promise<{ok:true, user:object, depotId:string, online:boolean} | {ok:false, error:string, code?:string}>} `error` vide : demande fermée
 */
export async function unlock(userId, depotId, { signal, seen }) {
  const k = keyOf(userId), asked = await serverChallenge();
  if (asked?.error) return { ok: false, ...asked };
  const challenge = asked?.challenge ?? newChallenge();
  let proof;
  try {
    const { id, response: r } = await whileAsking(navigator.credentials.get({ signal, publicKey: {
      challenge: fromB64u(challenge), userVerification: 'required', timeout: 60_000, allowCredentials: [{ type: 'public-key', id: fromB64u(k.id), transports: ['internal'] }],
    } }));
    proof = { id, clientData: toB64u(r.clientDataJSON), authData: toB64u(r.authenticatorData), signature: toB64u(r.signature) };
  } catch { prepare(); return { ok: false, error: '' }; }
  seen();
  if (asked) {
    const r = await loginWithKey(proof, depotId);
    if (r?.code === 'key') forget();
    if (r) return r; // sinon : le réseau vient de tomber, la réponse est vérifiée ici
  }
  if (!(await verifyProof(k, proof, { challenge, host: location.host }))) return { ok: false, error: 'Réponse refusée : tapez votre PIN.' };
  return state.serverMode ? openOffline(userId, depotId) : { ok: true, user: db().users[userId], depotId, online: true };
}

// ── Proposition sur l'accueil ── à la deuxième connexion par PIN, sur un appareil qui ne connaît qu'une personne
export function unlockOffer() {
  if (!able || prefs.get('unlock', null) || prefs.get('unlockNo') || prefs.get('pins', 0) < 2 || knownPeople().length !== 1) return '';
  return html`<section class="card offer fam-brand" data-testid="unlock-offer">
    <span class="disc">${icon(unlockIcon)}</span>
    <p class="grow"><strong>Ouvrir avec ${unlockWith} ?</strong><span class="muted">Plus de PIN à taper sur cet appareil.</span></p>
    <div class="offer__go"><button type="button" class="btn btn--text" data-key="no" data-action="unlock.no">Non merci</button><button type="button" class="btn btn--primary" data-key="yes" data-action="unlock.on">Activer</button></div>
  </section>`;
}

export function initUnlock() {
  detect();
  actions({
    async 'unlock.on'() { closeDrawer(); await enable(); },
    async 'unlock.off'() {
      closeDrawer();
      if (!(await confirmDialog({ title: `Ne plus ouvrir avec ${unlockWith} ?`, message: 'Il faudra taper votre PIN à chaque connexion.', confirmLabel: 'Désactiver' }))) return;
      const k = keyOf(state.session.user.id);
      forget();
      prefs.set('unlockNo', true); // l'accueil ne le propose plus
      if (state.serverMode) dropKey(k.id); else run(recordAuth, { kind: 'key-off' });
      toast('Désactivé : la prochaine connexion demandera votre PIN.');
    },
    'unlock.no'() { prefs.set('unlockNo', true); refresh(); },
  });
}

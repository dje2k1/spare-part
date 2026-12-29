// Téléphone simulé (WebAuthn) : fabrique une vraie clé et signe comme le ferait Face ID ou un lecteur d'empreinte. `lie` change
// un détail de la réponse : autre site, autre défi, personne non reconnue… pour vérifier que l'application la refuse.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

const sha = (x) => createHash('sha256').update(x).digest();

export function simulatedPhone({ origin, alg = -7, bits = 2048 }) {
  const { publicKey, privateKey } = alg === -7 ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) : generateKeyPairSync('rsa', { modulusLength: bits });
  const rawId = randomBytes(20), id = rawId.toString('base64url');
  const client = (type, challenge, lie) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false, ...lie.client })).toString('base64url');
  const header = (flags, lie) => Buffer.concat([sha(lie.site ?? new URL(origin).hostname), Buffer.from([lie.flags ?? flags, 0, 0, 0, 0])]);
  return {
    id,
    /** Réponse à la création : clé publique et identifiant. */
    create(challenge, lie = {}) {
      const size = Buffer.alloc(2);
      size.writeUInt16BE(rawId.length);
      return { id, alg, key: publicKey.export({ format: 'der', type: 'spki' }).toString('base64url'), clientData: client('webauthn.create', challenge, lie),
        authData: Buffer.concat([header(0x45, lie), Buffer.alloc(16), size, rawId]).toString('base64url') };
    },
    /** Réponse à un défi : la preuve signée. */
    answer(challenge, lie = {}) {
      const authData = header(0x05, lie), clientData = client('webauthn.get', challenge, lie);
      const signature = sign('sha256', Buffer.concat([authData, sha(Buffer.from(clientData, 'base64url'))]), privateKey);
      return { id, clientData, authData: authData.toString('base64url'), signature: signature.toString('base64url') };
    },
  };
}

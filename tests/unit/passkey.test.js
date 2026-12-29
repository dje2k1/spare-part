// Ouverture par Face ID ou empreinte : une réponse n'est acceptée que pour ce défi, ce site, cette clé et une personne reconnue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newChallenge, challengeOf, readNewKey, verifyProof, toB64u, fromB64u } from '../../js/core/passkey.js';
import { simulatedPhone } from '../authenticator.js';

const ORIGIN = 'https://stock.example.test', host = 'stock.example.test';

for (const [name, alg] of [['ES256 (téléphones, Mac)', -7], ['RS256 (Windows Hello)', -257]]) {
  test(`${name} : la clé créée est gardée, la réponse signée est acceptée`, async () => {
    const phone = simulatedPhone({ origin: ORIGIN, alg }), c1 = newChallenge();
    const key = await readNewKey(phone.create(c1), { challenge: c1, host });
    assert.deepEqual(Object.keys(key).sort(), ['alg', 'id', 'key']);
    assert.equal(key.id, phone.id);
    // Une signature ECDSA sur cent environ contient un entier plus court : on en attend une, elle doit passer aussi
    for (let i = 0, short = alg !== -7; i < 10 || !short; i++) {
      const c = newChallenge(), answer = phone.answer(c), der = fromB64u(answer.signature);
      if (!short && der[3] < 32) short = true; else if (i >= 10 && !short) continue;
      assert.equal(await verifyProof(key, answer, { challenge: c, host }), true);
    }
  });
}

test('réponse refusée : autre défi, autre site, page étrangère, personne non reconnue, autre clé, message ou signature modifiés', async () => {
  const phone = simulatedPhone({ origin: ORIGIN }), other = simulatedPhone({ origin: ORIGIN }), c = newChallenge(), context = { challenge: c, host };
  const key = await readNewKey(phone.create(c), context), good = phone.answer(c);
  assert.equal(await verifyProof(key, good, context), true);
  const refused = {
    'défi déjà utilisé ou inventé': phone.answer(newChallenge()),
    'autre site': phone.answer(c, { client: { origin: 'https://stock.example.test.evil.test' } }),
    'même nom, autre port': phone.answer(c, { client: { origin: 'https://stock.example.test:8443' } }),
    'signé pour un autre domaine': phone.answer(c, { site: 'example.test' }),
    'demandé depuis une page étrangère': phone.answer(c, { client: { crossOrigin: true } }),
    'création rejouée comme une réponse': phone.answer(c, { client: { type: 'webauthn.create' } }),
    'personne présente mais non reconnue': phone.answer(c, { flags: 0x01 }),
    'reconnue sans présence': phone.answer(c, { flags: 0x04 }),
    'autre appareil': other.answer(c),
    'défi d\'un message, signature d\'un autre': { ...phone.answer(newChallenge()), clientData: good.clientData },
    'signature vide': { ...good, signature: '' },
    'signature tronquée': { ...good, signature: good.signature.slice(0, 40) },
    'signature trop longue': { ...good, signature: toB64u(new Uint8Array([48, 90, 2, 60, ...new Uint8Array(60).fill(7), 2, 40, ...new Uint8Array(40).fill(7)])) },
    'réponse illisible': { clientData: '%%%', authData: 'x', signature: 'y' },
    'champs absents': {},
  };
  for (const [why, proof] of Object.entries(refused)) assert.equal(await verifyProof(key, proof, context), false, why);
  for (const none of ['', undefined]) assert.equal(await verifyProof(key, phone.answer(none), { challenge: none, host }), false, 'aucun défi attendu : aucune réponse ne convient');
  assert.equal(await verifyProof({ ...key, alg: -8 }, good, context), false, 'algorithme inconnu');
});

test('clé refusée à l\'activation : autre défi, autre site, personne non reconnue, identifiant ou clé qui ne correspondent pas, clé trop faible', async () => {
  const phone = simulatedPhone({ origin: ORIGIN }), c = newChallenge(), context = { challenge: c, host }, good = phone.create(c);
  assert.ok(await readNewKey(good, context));
  const refused = {
    'autre défi': phone.create(newChallenge()),
    'autre site': phone.create(c, { client: { origin: 'https://evil.test' } }),
    'autre domaine': phone.create(c, { site: 'evil.test' }),
    'personne non reconnue': phone.create(c, { flags: 0x41 }),
    'aucune clé jointe': phone.create(c, { flags: 0x05 }),
    'réponse à un défi, pas une création': phone.create(c, { client: { type: 'webauthn.get' } }),
    'identifiant d\'un autre appareil': { ...good, id: simulatedPhone({ origin: ORIGIN }).id },
    'clé illisible': { ...good, key: 'AAAA' },
    'clé d\'un autre type que celui annoncé': { ...good, alg: -257 },
    'RSA de 1024 bits': simulatedPhone({ origin: ORIGIN, alg: -257, bits: 1024 }).create(c),
    'algorithme non demandé': { ...good, alg: 7 },
    'champs absents': {},
  };
  for (const [why, reply] of Object.entries(refused)) assert.equal(await readNewKey(reply, context), null, why);
});

test('défi : aléatoire, relu tel quel dans la réponse, jamais d\'erreur sur un message illisible', () => {
  const seen = new Set(Array.from({ length: 200 }, newChallenge));
  assert.equal(seen.size, 200);
  for (const c of seen) { assert.match(c, /^[\w-]{43}$/); assert.equal(fromB64u(c).length, 32); }
  const phone = simulatedPhone({ origin: ORIGIN }), [c] = seen;
  assert.equal(challengeOf(phone.answer(c).clientData), c);
  for (const bad of [undefined, null, 12, '', '%%%', toB64u(new TextEncoder().encode('null')), toB64u(new TextEncoder().encode('{}'))]) assert.equal(challengeOf(bad), '');
});

// Connexion par Face ID ou empreinte : activation avec le PIN, défis à usage unique, clés liées au PIN qui les a autorisées.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startApp, client, ORG, byName, opId, demoDb, tempDir } from './helpers.js';
import { CHALLENGE_MS, MAX_CHALLENGES, MAX_KEYS_PER_USER, UNUSED_MS } from '../../server/passkeys.js';
import { hashPin } from '../../js/core/auth.js';
import { simulatedPhone } from '../authenticator.js';

let srv;
before(async () => { srv = await startApp(); });
after(async () => { await srv?.stop(); });

const store = (s = srv) => s.app.store;
const onDisk = (s = srv) => JSON.parse(readFileSync(join(s.dir, 'keys.json'), 'utf8'));
const lastAudit = (s = srv) => store(s).db.audit[0]?.action ?? '';

/** Compte connecté avec son PIN, qui active Face ID sur un téléphone simulé. */
async function phoneOf(name, pin, s = srv) {
  const c = s.client(), me = await c.login(name, pin), phone = simulatedPhone({ origin: s.base });
  const { status, json } = await c.post('/api/key/new', { pin });
  assert.equal(status, 200);
  assert.equal((await c.post('/api/key', phone.create(json.challenge))).status, 200);
  return { c, me, phone };
}
/** Nouvelle connexion, sans cookie, avec ce seul téléphone. */
async function unlock(phone, { s = srv, lie, depotId } = {}) {
  const c = s.client(), { json } = await c.post('/api/key/challenge', { orgCode: ORG });
  return { c, ...(await c.post('/api/key/login', { orgCode: ORG, depotId, ...phone.answer(json.challenge, lie) })) };
}

test('activer avec son PIN, puis se connecter sans : session complète, journal d\'audit', async () => {
  const { me, phone } = await phoneOf('Sophie Martin', '2345');
  assert.match(lastAudit(), /Face ID ou empreinte activé sur un appareil par Sophie Martin/);
  const r = await unlock(phone);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.user, me.user);
  assert.equal(r.json.depotId, me.depotId);
  assert.match(lastAudit(), /Connexion de Sophie Martin par Face ID ou empreinte/);
  assert.equal((await r.c.get('/api/session')).json.user.name, 'Sophie Martin', 'la session est ouverte');
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await unlock(phone)).status, 200, 'et encore la fois suivante');
});

test('activer : une session ne suffit pas, il faut le PIN ; ses erreurs verrouillent comme à la connexion', async () => {
  const s = await startApp();
  try {
    assert.equal((await s.client().post('/api/key/new', { pin: '4567' })).status, 401, 'pas de session');
    const c = s.client();
    await c.login('Julie Laurent', '4567');
    const four = async () => { for (const pin of ['0000', '1111', '2222', undefined]) assert.equal((await c.post('/api/key/new', { pin })).json.code, 'pin'); };
    await four();
    assert.equal((await c.post('/api/key/new', { pin: '4567' })).status, 200, 'le bon PIN remet le compteur à zéro');
    await four();
    const phone = simulatedPhone({ origin: s.base });
    assert.equal((await c.post('/api/key', phone.create('x'.repeat(43)))).status, 400, 'défi inventé');
    assert.equal((await c.post('/api/key/new', { pin: '9999' })).status, 401);
    assert.equal((await c.post('/api/key/new', { pin: '4567' })).status, 423, 'cinq erreurs : compte verrouillé, même avec le bon PIN');
    assert.ok(store(s).db.audit.some((a) => /verrouillé après 5 PIN erronés : Julie Laurent/.test(a.action)));
  } finally { await s.stop(); }
});

test('un défi ne sert qu\'une fois, avant son échéance, et seulement à ce pour quoi il a été émis', async () => {
  let t = Date.now();
  const s = await startApp({ now: () => new Date(t) });
  try {
    const { c, phone } = await phoneOf('Julie Laurent', '4567', s), guest = s.client();
    const ask = async () => (await guest.post('/api/key/challenge', { orgCode: ORG })).json.challenge;
    const answer = (proof) => s.client().post('/api/key/login', { orgCode: ORG, ...proof });
    const first = phone.answer(await ask());
    assert.equal((await answer(first)).status, 200);
    const again = await answer(first);
    assert.equal(again.status, 409, 'réponse rejouée');
    assert.equal(again.json.code, 'challenge');
    const late = phone.answer(await ask());
    t += CHALLENGE_MS + 1;
    assert.equal((await answer(late)).status, 409, 'réponse tardive');
    // Le défi d'une activation ne connecte pas, celui d'une connexion n'enregistre pas une clé
    const forKey = (await c.post('/api/key/new', { pin: '4567' })).json.challenge;
    assert.equal((await answer(phone.answer(forKey))).status, 409);
    const other = simulatedPhone({ origin: s.base });
    assert.equal((await c.post('/api/key', other.create(await ask()))).status, 400);
    assert.equal((await answer(other.answer(await ask()))).json.code, 'key', 'cette clé n\'a pas été enregistrée');
    // … ni celle d'un autre compte
    const marc = s.client();
    await marc.login('Marc Dubois', '3456');
    assert.equal((await marc.post('/api/key', other.create(forKey))).status, 400);
    assert.equal((await c.post('/api/key', other.create(forKey))).status, 200, 'le bon compte peut toujours s\'en servir');
    assert.equal((await c.post('/api/key', simulatedPhone({ origin: s.base }).create(forKey))).status, 400, 'une seule fois');
  } finally { await s.stop(); }
});

test('réponse refusée : autre site, personne non reconnue, clé inconnue, signature d\'un autre ; code d\'accès exigé', async () => {
  const { phone } = await phoneOf('Karim Benali', '2468');
  for (const lie of [{ client: { origin: 'https://evil.test' } }, { site: 'evil.test' }, { flags: 0x01 }]) {
    const r = await unlock(phone, { lie });
    assert.equal(r.status, 401);
    assert.equal(r.json.code, 'key');
    assert.equal(r.headers.get('set-cookie'), null);
  }
  const stranger = simulatedPhone({ origin: srv.base });
  assert.equal((await unlock(stranger)).json.code, 'key');
  assert.equal((await unlock({ answer: (c) => ({ ...stranger.answer(c), id: phone.id }) })).json.code, 'key', 'signature d\'un autre téléphone');
  const c = client(srv.base);
  assert.equal((await c.post('/api/key/challenge', { orgCode: 'FAUX' })).status, 403);
  const { json } = await c.post('/api/key/challenge', { orgCode: ORG });
  assert.equal((await c.post('/api/key/login', { orgCode: 'FAUX', ...phone.answer(json.challenge) })).status, 403);
  for (const body of [null, {}, { orgCode: ORG }, { orgCode: ORG, id: 12, clientData: [] }]) assert.ok([403, 409].includes((await c.post('/api/key/login', body)).status));
  assert.equal((await unlock(phone)).status, 200, 'la vraie réponse passe toujours');
  // À l'activation aussi : ni clé d'un autre site, ni téléphone qui n'a reconnu personne
  const karim = client(srv.base);
  await karim.login('Karim Benali', '2468');
  for (const lie of [{ client: { origin: 'https://evil.test' } }, { flags: 0x41 }]) {
    const { json: fresh } = await karim.post('/api/key/new', { pin: '2468' });
    assert.equal((await karim.post('/api/key', simulatedPhone({ origin: srv.base }).create(fresh.challenge, lie))).status, 400);
  }
});

test('les échecs répétés d\'une adresse sont freinés, comme ceux du PIN', async () => {
  const s = await startApp();
  try {
    const { phone } = await phoneOf('Sophie Martin', '2345', s);
    for (let i = 0; i < 30; i++) assert.equal((await unlock(phone, { s, lie: { flags: 0x01 } })).status, 401);
    const c = s.client();
    assert.equal((await c.post('/api/key/challenge', { orgCode: ORG })).status, 429);
    assert.equal((await c.post('/api/key/login', { orgCode: ORG, ...phone.answer('x') })).status, 429);
  } finally { await s.stop(); }
});

test('PIN changé, réinitialisé ou compte supprimé : les clés ne valent plus rien ; celle de l\'appareil qui change le PIN reste', async () => {
  const s = await startApp();
  try {
    const a = await phoneOf('Sophie Martin', '2345', s), b = await phoneOf('Sophie Martin', '2345', s), other = await phoneOf('Marc Dubois', '3456', s);
    // Sophie change son PIN depuis le téléphone A
    assert.equal((await a.c.post('/api/pin', { current: '2345', next: '86420', key: a.phone.id })).status, 200);
    assert.equal((await unlock(a.phone, { s })).status, 200, 'téléphone qui a changé le PIN');
    assert.equal((await unlock(b.phone, { s })).json.code, 'key', 'les autres');
    assert.equal((await unlock(other.phone, { s })).status, 200, 'les autres comptes ne sont pas concernés');
    assert.equal(onDisk(s)[a.phone.id].mark, byName(store(s).db, 'Sophie Martin').pin.salt, 'écrit tout de suite : un redémarrage n\'y change rien');
    // Un administrateur réinitialise le PIN de Sophie, puis supprime Marc
    const admin = s.client(), me = await admin.login('Administrateur', '1234');
    const op = (name, params) => admin.post('/api/ops', { userId: me.user.id, ops: [{ opId: opId(), name, params, depotId: me.depotId, at: new Date().toISOString() }] });
    const sophie = byName(store(s).db, 'Sophie Martin'), marc = byName(store(s).db, 'Marc Dubois');
    const r1 = await op('saveUser', { id: sophie.id, name: sophie.name, role: sophie.role, depotId: sophie.depotId, pin: await hashPin('97531') });
    assert.equal(r1.json.results[0].status, 'ok');
    assert.equal((await unlock(a.phone, { s })).json.code, 'key');
    // Une clé tombée ne se relève pas : ni par un nouveau changement de PIN, ni par un retour à l'ancien
    const c = s.client();
    await c.login('Sophie Martin', '97531');
    assert.equal((await c.post('/api/pin', { current: '97531', next: '86420', key: a.phone.id })).status, 200);
    assert.equal((await unlock(a.phone, { s })).json.code, 'key');
    assert.equal((await op('deleteUser', { id: marc.id })).json.results[0].status, 'ok');
    assert.equal((await unlock(other.phone, { s })).json.code, 'key');
    assert.equal(s.app.auth.keys.purge(), 3, 'clés mortes retirées du fichier');
    assert.deepEqual(onDisk(s), {});
  } finally { await s.stop(); }
});

test('compte verrouillé par des PIN erronés : son titulaire entre par son téléphone, sans lever le verrou', async () => {
  const s = await startApp();
  try {
    const { phone } = await phoneOf('Pierre Blanc', '5678', s), id = byName(store(s).db, 'Pierre Blanc').id;
    const c = s.client(), guess = () => c.post('/api/login', { orgCode: ORG, userId: id, pin: '0001' });
    for (let i = 0; i < 5; i++) await guess();
    assert.equal((await guess()).status, 423);
    assert.equal((await unlock(phone, { s })).status, 200);
    assert.equal((await guess()).status, 423, 'les essais de PIN restent bloqués');
  } finally { await s.stop(); }
});

test('désactiver : seulement ses propres clés ; un autre compte ne peut ni les retirer ni les remplacer', async () => {
  const { c, phone } = await phoneOf('Léa Moreau', '1357');
  const karim = client(srv.base);
  await karim.login('Karim Benali', '2468');
  await karim.post('/api/key/remove', { id: phone.id });
  assert.equal((await unlock(phone)).status, 200);
  const { json } = await karim.post('/api/key/new', { pin: '2468' });
  assert.equal((await karim.post('/api/key', phone.create(json.challenge))).status, 400, 'même identifiant de clé');
  assert.equal((await unlock(phone)).json.user.name, 'Léa Moreau');
  assert.equal((await client(srv.base).post('/api/key/remove', { id: phone.id })).status, 401, 'sans session');
  assert.equal((await c.post('/api/key/remove', { id: phone.id })).status, 200);
  assert.match(lastAudit(), /désactivé sur un appareil par Léa Moreau/);
  assert.equal((await unlock(phone)).json.code, 'key');
  assert.equal(onDisk()[phone.id], undefined, 'retirée du fichier tout de suite : elle ne revient pas après une panne');
  const v = store().version;
  assert.equal((await c.post('/api/key/remove', { id: phone.id })).status, 200, 'déjà fait : sans effet ni trace');
  assert.equal(store().version, v);
});

test('dépôt choisi : un administrateur va où il veut, les autres dans leur dépôt', async () => {
  const lyon = Object.values(store().db.depots).find((d) => d.code === 'DEP-02').id;
  const { phone: admin } = await phoneOf('Administrateur', '1234'), { phone: julie, me } = await phoneOf('Julie Laurent', '4567');
  assert.equal((await unlock(admin, { depotId: lyon })).json.depotId, lyon);
  assert.equal((await unlock(julie, { depotId: lyon })).json.depotId, me.depotId);
});

test('clés : conservées au redémarrage, bornées par compte, éteintes après 90 jours sans servir ; rien de secret, rien dans la base ni les sauvegardes', async () => {
  let t = Date.now();
  const dir = tempDir(), db = await demoDb(), now = () => new Date(t);
  let s = await startApp({ dir, db, now });
  const { c, phone } = await phoneOf('Sophie Martin', '2345', s);
  const file = join(dir, 'keys.json');
  assert.doesNotMatch(readFileSync(file, 'utf8'), /PBKDF2|"hash"|PRIVATE/);
  assert.doesNotMatch(JSON.stringify((await c.get('/api/snapshot')).json), new RegExp(phone.id));
  const admin = s.client();
  await admin.login('Administrateur', '1234');
  assert.doesNotMatch((await admin.get('/api/admin/backup')).text, new RegExp(phone.id));
  assert.doesNotMatch(JSON.stringify((await admin.post('/api/directory', { orgCode: ORG })).json), new RegExp(phone.id));
  await s.stop({ keep: true });

  s = await startApp({ dir, db, now });
  const base = { origin: s.base }, moved = { answer: (ch) => phone.answer(ch, { client: { origin: s.base } }) }; // le port change entre deux démarrages du test
  assert.equal((await unlock(moved, { s })).status, 200, 'après un redémarrage');
  // Au-delà de dix appareils, le moins utilisé part : le premier vient de servir, il reste
  const c2 = s.client(), phones = [];
  for (let i = 0; i < MAX_KEYS_PER_USER; i++) {
    t += 86_400_000 + 1;
    assert.equal((await unlock(moved, { s })).status, 200);
    phones.push(simulatedPhone(base));
    await c2.login('Sophie Martin', '2345'); // un jour a passé : la session est finie
    assert.equal((await c2.post('/api/key', phones[i].create((await c2.post('/api/key/new', { pin: '2345' })).json.challenge))).status, 200);
  }
  assert.equal(Object.keys(JSON.parse(readFileSync(file, 'utf8'))).length, MAX_KEYS_PER_USER);
  assert.equal((await unlock(phones[0], { s })).json.code, 'key', 'le plus ancien');
  assert.equal((await unlock(phones[1], { s })).status, 200);
  assert.equal((await unlock(moved, { s })).status, 200);
  t += UNUSED_MS - 1000;
  assert.equal((await unlock(phones[1], { s })).status, 200, 'à la veille des 90 jours');
  t += 2000;
  assert.equal((await unlock(phones[2], { s })).json.code, 'key', 'téléphone oublié dans un tiroir');
  assert.equal((await unlock(phones[1], { s })).status, 200, 'celui qui sert reste');
  await s.stop({ keep: true });

  writeFileSync(file, '{"abîmé');
  s = await startApp({ dir, db, now });
  try {
    assert.equal((await unlock(phones[1], { s, lie: { client: { origin: s.base } } })).json.code, 'key', 'fichier abîmé : le serveur démarre, chacun réactive');
  } finally { await s.stop(); }
  assert.equal(existsSync(dir), false);
});

test('défis en attente bornés : une rafale n\'épuise pas la mémoire', async () => {
  const { keys } = srv.app.auth, first = keys.challenge();
  for (let i = 0; i < MAX_CHALLENGES; i++) keys.challenge();
  const { phone } = await phoneOf('Sophie Martin', '2345');
  assert.deepEqual(await keys.owner(phone.answer(first), new URL(srv.base).host), { error: 'challenge' }, 'le plus ancien est parti');
  assert.equal((await unlock(phone)).status, 200);
});

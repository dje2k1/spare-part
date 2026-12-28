// Inventaire en mode serveur : qui valide, avec quel PIN, et quel nom reste dans le journal.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startApp, opId, byName, depotByCode } from './helpers.js';

let srv;
before(async () => { srv = await startApp(); });
after(async () => { await srv?.stop(); });

const base = () => srv.app.store.db;
const paris = () => depotByCode(base(), 'DEP-01').id;
const stock = (ean, depot = paris()) => base().stocks[depot][ean] ?? 0;
/** Une pièce comptée 2 de plus que le stock enregistré. */
const counted = (i = 0) => { const ean = Object.keys(base().stocks[paris()])[i]; return { ean, was: stock(ean), real: stock(ean) + 2 }; };
const id = (name) => byName(base(), name).id;
const moves = (ean) => base().history.filter((h) => h.type === 'inv' && h.ean === ean);

test('un autre responsable valide avec son PIN : vérifié par le serveur, appliqué une seule fois, à son nom', async () => {
  const c = srv.client();
  await c.login('Sophie Martin', '2345');
  const line = counted(), before = moves(line.ean).length;
  const body = { userId: id('Administrateur'), pin: '1234', opId: opId(1), params: { depotId: paris(), lines: [line], validator: { name: 'Quelqu\'un d\'autre' }, signature: 'data:image/png;base64,iVBORw0KGgo=' } };
  const r = await c.post('/api/inventory', body);
  assert.equal(r.status, 200);
  assert.equal(r.json.v, srv.app.store.version);
  assert.equal(r.json.moved, 0);
  assert.equal(stock(line.ean), line.real);
  assert.equal(moves(line.ean)[0].validatedBy, 'Administrateur', 'le nom vient du compte dont le PIN a été vérifié');
  assert.equal(moves(line.ean)[0].operator, 'Sophie Martin');
  // Réponse perdue, l'appareil renvoie : reconnu, rien n'est appliqué deux fois
  const again = await c.post('/api/inventory', body);
  assert.equal(again.status, 200);
  assert.equal(stock(line.ean), line.real);
  assert.equal(moves(line.ean).length, before + 1);
});

test('le stock a bougé depuis le comptage : l\'écart s\'ajoute au stock du moment, et l\'appareil le sait', async () => {
  const c = srv.client();
  const me = await c.login('Sophie Martin', '2345');
  const line = counted(3);
  const out = await c.post('/api/ops', { userId: me.user.id, ops: [{ opId: opId(20), name: 'moveStock', params: { type: 'in', ean: line.ean, qty: 4 }, depotId: me.depotId, at: new Date().toISOString() }] });
  assert.equal(out.json.results[0].status, 'ok', JSON.stringify(out.json));
  assert.equal(stock(line.ean), line.was + 4);
  const r = await c.post('/api/inventory', { userId: id('Administrateur'), pin: '1234', opId: opId(21), params: { depotId: paris(), lines: [line, counted(4)] } });
  assert.deepEqual([r.status, r.json.moved], [200, 1]);
  assert.equal(stock(line.ean), line.was + 4 + 2);
});

test('PIN erroné : rien n\'est enregistré ; cinq erreurs verrouillent le compte et laissent une trace', async () => {
  const s = await startApp();
  try {
    const c = s.client();
    await c.login('Sophie Martin', '2345');
    const db = () => s.app.store.db, here = depotByCode(db(), 'DEP-01').id, ean = Object.keys(db().stocks[here])[0], was = db().stocks[here][ean];
    const send = (pin) => c.post('/api/inventory', { userId: byName(db(), 'Administrateur').id, pin, opId: opId(2), params: { depotId: here, lines: [{ ean, was, real: was + 9 }] } });
    for (let i = 0; i < 5; i++) assert.equal((await send('0000')).status, 401);
    const locked = await send('1234');
    assert.equal(locked.status, 423, 'même le bon PIN est refusé pendant le verrouillage');
    assert.ok(locked.json.retryMs > 0);
    assert.equal(db().stocks[here][ean], was);
    assert.ok(db().audit.some((a) => a.action === 'Compte verrouillé après 5 PIN erronés : Administrateur'), 'verrouillage journalisé');
  } finally { await s.stop(); }
});

test('seul un responsable de ce dépôt peut valider, et seul un compte autorisé peut le demander', async () => {
  const line = counted(1), was = stock(line.ean), params = { depotId: paris(), lines: [line] };
  assert.equal((await srv.client().post('/api/inventory', { userId: id('Administrateur'), pin: '1234', opId: opId(3), params })).status, 401, 'session obligatoire');
  const julie = srv.client();
  await julie.login('Julie Laurent', '4567');
  assert.equal((await julie.post('/api/inventory', { userId: id('Sophie Martin'), pin: '2345', opId: opId(4), params })).status, 403, 'un opérateur ne lance pas d\'inventaire');
  const sophie = srv.client();
  await sophie.login('Sophie Martin', '2345');
  // Leur PIN est le bon : c'est leur rôle, ou leur dépôt, qui ne convient pas
  for (const [name, pin] of [['Julie Laurent', '4567'], ['Karim Benali', '2468'], ['Marc Dubois', '3456']]) {
    const r = await sophie.post('/api/inventory', { userId: id(name), pin, opId: opId(5), params });
    assert.deepEqual([name, r.status], [name, 403]);
  }
  for (const userId of ['inconnu', '__proto__', null, 12, {}]) assert.equal((await sophie.post('/api/inventory', { userId, pin: '1234', opId: opId(6), params })).status, 403);
  // Le dépôt d'un autre : le PIN de l'administrateur ne donne pas de droits à la personne connectée
  const lyon = depotByCode(base(), 'DEP-02').id;
  assert.equal((await sophie.post('/api/inventory', { userId: id('Administrateur'), pin: '1234', opId: opId(7), params: { depotId: lyon, lines: [line] } })).status, 400);
  for (const bad of [undefined, null, 'x', [], { depotId: paris() }]) assert.ok([400, 403].includes((await sophie.post('/api/inventory', { userId: id('Administrateur'), pin: '1234', opId: opId(8), params: bad })).status), JSON.stringify(bad));
  assert.equal(stock(line.ean), was);
});

test('opération ordinaire : le nom du validateur envoyé par l\'appareil n\'est pas cru', async () => {
  const c = srv.client();
  const me = await c.login('Sophie Martin', '2345');
  const line = counted(2);
  const send = (params, n) => c.post('/api/ops', { userId: me.user.id, ops: [{ opId: opId(n), name: 'commitInventory', params, depotId: me.depotId, at: new Date().toISOString() }] });
  const r = await send({ depotId: paris(), lines: [line], validator: { name: 'Administrateur' } }, 9);
  assert.equal(r.json.results[0].status, 'ok');
  assert.equal(stock(line.ean), line.real);
  assert.equal(moves(line.ean)[0].validatedBy, 'Sophie Martin');
  for (const bad of [null, 'x', 3]) assert.equal((await send(bad, 10)).json.results[0].status, 'rejected');
});

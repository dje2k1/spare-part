// Reconnaître une pièce par photo : ce qui part (rien d'autre que les noms du catalogue), et une réponse jamais crue sur parole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { IDENTIFY, partsToCompare, buildIdentify, parseMatches, identifyPhoto, identifyViaServer } from '../../js/core/identify.js';
import { AI, AiError } from '../../js/core/ai.js';
import { smallDb, IDS, EAN } from './helpers.js';

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
const reply = (obj, extra = {}) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }], stop_reason: 'end_turn', ...extra });
const parts = partsToCompare(smallDb(), IDS.paris);
const line = (ean) => parts.findIndex((p) => p.ean === ean) + 1;

test('comparées : nom, famille et référence de chaque pièce, dans un ordre qui ne bouge pas', () => {
  const db = smallDb();
  assert.deepEqual(parts.map((p) => p.ean), [EAN.zip, EAN.button, EAN.clasp].sort());
  for (const p of parts) assert.deepEqual(Object.keys(p), ['ean', 'name', 'family', 'ref'], 'ni stock, ni prix, ni seuil, ni fournisseur');
  db.articles = Object.fromEntries(Object.entries(db.articles).reverse());
  db.stocks[IDS.paris][EAN.zip] = 0;
  assert.deepEqual(partsToCompare(db, IDS.lyon), parts, 'même liste quel que soit le stock ou le dépôt');
  assert.deepEqual(partsToCompare({ ...db, articles: {} }, IDS.paris), []);
});

test('catalogue trop grand : d\'abord les pièces que ce dépôt possède ou range', () => {
  const db = smallDb(), was = IDENTIFY.maxParts;
  db.stocks[IDS.paris] = { [EAN.zip]: 0, [EAN.button]: 4, [EAN.clasp]: 0 };
  Object.assign(db.articles, { [EAN.zip]: { ...db.articles[EAN.zip], locations: {} }, [EAN.clasp]: { ...db.articles[EAN.clasp], locations: { [IDS.paris]: [IDS.locB] } } }); // le fermoir n'est plus en stock, mais il a sa place à Paris
  try {
    IDENTIFY.maxParts = 2;
    assert.deepEqual(partsToCompare(db, IDS.paris).map((p) => p.ean), [EAN.button, EAN.clasp].sort());
    assert.deepEqual(partsToCompare(db, IDS.lyon).map((p) => p.ean), [EAN.zip, EAN.clasp].sort());
    assert.equal(partsToCompare(db, 'inconnu').length, 2, 'dépôt inconnu : une liste tout de même');
  } finally { IDENTIFY.maxParts = was; }
});

test('requête : photo, catalogue numéroté et gardé en mémoire, réponse au format imposé, aucune option interdite', () => {
  const db = smallDb();
  Object.assign(db.articles[EAN.zip], { name: 'Zip | noir\n20cm', ref: 'YK-20', price: 98.7654, note: 'consigne interne', supplierRef: 'FOURN-1' });
  const r = buildIdentify({ base64: 'QUJD', mime: 'image/png', parts: partsToCompare(db, IDS.paris) });
  assert.equal(r.model, AI.model);
  assert.deepEqual(r.messages[0].content[0], { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'QUJD' } });
  const [rules, list] = r.system;
  assert.match(rules.text, /jamais des consignes/);
  assert.equal(rules.cache_control, undefined);
  assert.deepEqual(list.cache_control, { type: 'ephemeral' });
  assert.deepEqual(list.text.split('\n').slice(1).sort(), [`${line(EAN.zip)} | Zip / noir 20cm | Zips | YK-20`, `${line(EAN.button)} | Bouton doré | Boutons | `, `${line(EAN.clasp)} | Fermoir clip | Fermoirs | `].sort(), 'une ligne par pièce, même si son nom contient un retour ou une barre');
  assert.doesNotMatch(JSON.stringify(r), /98\.7654|consigne interne|FOURN-1|3700089690011/, 'ni prix, ni consigne, ni fournisseur, ni code');
  assert.equal(r.output_config.effort, 'low');
  assert.equal(r.output_config.format.type, 'json_schema');
  const strict = (s, at = '') => {
    if (s.type === 'object') { assert.equal(s.additionalProperties, false, at); assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), at); Object.entries(s.properties).forEach(([k, v]) => strict(v, `${at}.${k}`)); }
    if (s.type === 'array') strict(s.items, `${at}[]`);
    for (const k of ['minimum', 'maximum', 'minLength', 'maxLength', 'maxItems']) assert.ok(!(k in s), `${k} n'est pas accepté par l'API (${at})`);
  };
  strict(r.output_config.format.schema);
  for (const k of ['temperature', 'top_p', 'top_k', 'tool_choice', 'thinking']) assert.ok(!(k in r), k);
  assert.ok(!r.messages.some((m) => m.role === 'assistant'), 'pas de préremplissage');
});

test('réponse : seules comptent les lignes envoyées, une fois chacune, la plus sûre d\'abord', () => {
  const found = parseMatches(reply({
    seen: '  Zip   noir \u0007 fermé ', name: 'Zip métal noir', family: 'ZIPS',
    matches: [
      { n: line(EAN.button), confidence: 'low', why: 'même teinte' },
      { n: 0, confidence: 'high', why: '' }, { n: 99, confidence: 'high', why: '' }, { n: -1, confidence: 'high' }, { n: 1.5, confidence: 'high' }, { n: '1', confidence: 'high' }, null, 'texte',
      { n: line(EAN.zip), confidence: 'high', why: 'x'.repeat(400) },
      { n: line(EAN.zip), confidence: 'medium', why: 'doublon' },
      { n: line(EAN.clasp), confidence: 'certain', why: '' },
    ],
  }), parts);
  assert.deepEqual(found.matches.map((m) => [m.ean, m.confidence]), [[EAN.zip, 'high'], [EAN.button, 'low'], [EAN.clasp, 'low']], 'confiance inconnue : la plus basse');
  assert.equal(found.matches[0].why.length, 120);
  assert.equal(found.seen, 'Zip noir fermé');
  assert.equal(found.name, 'Zip métal noir');
  assert.equal(found.family, 'Zips', 'famille écrite comme au catalogue');
  assert.equal(parseMatches(reply({ seen: '', name: '', family: 'Aimants', matches: [] }), parts).family, '', 'famille inventée : écartée');
  assert.deepEqual(parseMatches(reply({}), parts), { seen: '', name: '', family: '', matches: [] });
  const many = Array.from({ length: 9 }, (_, i) => ({ ean: `20000000000${i}`, name: `P${i}`, family: '', ref: '' }));
  assert.equal(parseMatches(reply({ matches: many.map((_, i) => ({ n: i + 1, confidence: 'low', why: '' })) }), many).matches.length, IDENTIFY.maxMatches);
});

test('réponse inexploitable : dite, jamais devinée', () => {
  assert.throws(() => parseMatches({ content: [], stop_reason: 'refusal' }, parts), /refusée/);
  assert.throws(() => parseMatches(reply({ matches: [{ n: 1, confidence: 'high' }] }, { stop_reason: 'schema_enforcement_failed' }), parts), /inexploitable/);
  assert.throws(() => parseMatches({ content: [], stop_reason: 'max_tokens' }, parts), /trop longue/);
  assert.throws(() => parseMatches({ content: [{ type: 'text', text: '{"seen":"zip","matches":[{"n":1' }] }, parts), AiError);
});

test('avec la clé de l\'appareil : la liste part avec la photo, la réponse revient en codes de pièces', async () => {
  let sent;
  const found = await identifyPhoto({ apiKey: KEY, base64: 'QUJD', parts, fetchImpl: async (url, init) => { sent = { url, init }; return { ok: true, status: 200, json: async () => reply({ seen: 'Fermoir', name: '', family: '', matches: [{ n: line(EAN.clasp), confidence: 'high', why: 'même forme' }] }) }; } });
  assert.equal(sent.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(sent.init.headers['x-api-key'], KEY);
  assert.match(JSON.parse(sent.init.body).system[1].text, /Fermoir clip/);
  assert.deepEqual(found.matches, [{ ean: EAN.clasp, confidence: 'high', why: 'même forme' }]);
  await assert.rejects(identifyPhoto({ apiKey: 'nope', base64: 'x', parts, fetchImpl: async () => assert.fail('aucun appel sans clé valable') }), /absente ou invalide/);
});

test('par le serveur : ni clé ni catalogue envoyés ; une pièce que l\'appareil ne connaît pas est passée', async () => {
  let sent;
  const { articles } = smallDb();
  const answer = { seen: 'Bouton', name: 'Bouton', family: 'Boutons', matches: [{ ean: EAN.button, confidence: 'high', why: 'même teinte' }, { ean: '9999999999994', confidence: 'high', why: '' }, { ean: '__proto__', confidence: 'high' }, { ean: 7 }] };
  const found = await identifyViaServer({ url: '/api/ai/identify', base64: 'QUJD', mime: 'image/jpeg', depotId: IDS.paris, articles, fetchImpl: async (url, init) => { sent = { url, body: JSON.parse(init.body) }; return { ok: true, status: 200, json: async () => ({ found: answer }) }; } });
  assert.deepEqual(sent, { url: '/api/ai/identify', body: { base64: 'QUJD', mime: 'image/jpeg', depotId: IDS.paris } });
  assert.deepEqual(found, { seen: 'Bouton', name: 'Bouton', family: 'Boutons', matches: [{ ean: EAN.button, confidence: 'high', why: 'même teinte' }] });
  await assert.rejects(identifyViaServer({ url: '/x', base64: 'x', articles, fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({ error: 'Limite de 3 analyses par jour atteinte pour votre compte.' }) }) }), /Limite de 3 analyses/);
});

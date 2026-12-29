// Analyse par photo : API Anthropic simulée (aucune clé réelle, aucun appel réseau sortant).
import { test, expect, loginDemo, db, go, toastText } from './helpers.js';

const KEY = 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789';
// PNG 1×1 valide
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };

const reply = (obj) => ({ id: 'msg_test', type: 'message', role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }], usage: { input_tokens: 1, output_tokens: 1 } });

async function mockApi(page, handler) {
  const calls = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    calls.push({ headers: req.headers(), body: JSON.parse(req.postData() ?? '{}') });
    const { status = 200, json } = handler(calls.length);
    return route.fulfill({ status, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(json) });
  });
  return calls;
}

test.use({ expectedHttpErrors: [/api\.anthropic\.com/] }); // statuts d'erreur simulés volontairement

test.describe('analyser un produit', () => {
  test.beforeEach(async ({ page }) => { await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' }); });

  test('sans clé : explication de la confidentialité, clé invalide refusée, clé valide enregistrée', async ({ page }) => {
    await go(page, '#/photo?m=product');
    await expect(page.locator('#photo-body')).toContainText('uniquement sur cet appareil');
    await page.locator('[name=key]').fill('pas-une-cle');
    await page.getByRole('button', { name: 'Enregistrer la clé' }).click();
    await expect(page.locator('#photo-body [data-err]')).not.toBeEmpty();
    await page.locator('[name=key]').fill(KEY);
    await page.getByRole('button', { name: 'Enregistrer la clé' }).click();
    await expect(page.locator('.photo-drop')).toBeVisible();
    expect(await page.evaluate(() => localStorage.getItem('mode_anthropic_api_key'))).toBe(KEY);
  });

  test('analyse réussie : suggestions, sélection, import avec codes internes (EAN du modèle ignorés)', async ({ page }) => {
    const calls = await mockApi(page, () => ({ json: reply({
      product_name: 'Sac cabas cuir', product_description: 'Grand sac', product_category: 'Maroquinerie', confidence: 'high',
      spare_parts: [
        { id: 'a', name: 'Anse cuir 60cm', family: 'Anses', description: 'Anse de rechange', typical_ean: '3700000000017', typical_threshold: 8, priority: 'high' },
        { id: 'b', name: 'Fermoir magnétique', family: 'Fermoirs', description: 'Fermoir', typical_threshold: 5, priority: 'medium' },
        { id: 'c', name: '<img src=x onerror=window.__xss=1>', family: 'Test', description: '', priority: 'low' },
      ] }) }));
    await page.evaluate((k) => localStorage.setItem('mode_anthropic_api_key', k), KEY);
    await go(page, '#/photo?m=product');
    await page.locator('#photo-file').setInputFiles({ name: 'sac.png', mimeType: 'image/png', buffer: PNG });
    await page.getByRole('button', { name: 'Analyser le produit' }).click();
    await expect(page.locator('#view h2').first()).toContainText('Sac cabas cuir');
    expect(calls).toHaveLength(1);
    expect(calls[0].headers['x-api-key']).toBe(KEY);
    expect(calls[0].headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect(calls[0].body.model).toBe('claude-sonnet-5-5');
    expect(calls[0].body.messages[0].content[0].source.media_type).toBe('image/jpeg'); // recompressée localement
    // les pièces « essentielles » sont présélectionnées ; on ajoute le fermoir
    await expect(page.locator('input[data-change="photo.toggle"]:checked')).toHaveCount(1);
    await page.locator('input[data-change="photo.toggle"]').nth(1).check();
    await page.getByRole('button', { name: 'Ajouter 2 pièces au catalogue' }).click();
    await expect(page).toHaveURL(/#\/articles/);
    const articles = Object.values((await db(page)).articles);
    const anse = articles.find((a) => a.name === 'Anse cuir 60cm');
    expect(anse.ean).toMatch(/^200\d{10}$/); // le EAN « 3700000000017 » proposé par le modèle n'est pas repris
    expect(articles.some((a) => a.name === 'Fermoir magnétique')).toBe(true);
    expect(await page.evaluate(() => window.__xss)).toBeUndefined();
  });

  test('une pièce déjà au catalogue n\'est pas doublonnée ; le produit devient une fiche de montage', async ({ page }) => {
    const known = Object.values((await db(page)).articles)[0];
    await mockApi(page, () => ({ json: reply({
      product_name: 'Sac Mousson', product_description: 'Sac porté épaule', product_category: 'Maroquinerie', confidence: 'low',
      spare_parts: [{ name: known.name.toUpperCase(), family: known.family, priority: 'high' }, { name: 'Anse tressée', family: 'Anses', description: 'Anse de rechange', priority: 'high' }],
    }) }));
    await page.evaluate((k) => localStorage.setItem('mode_anthropic_api_key', k), KEY);
    await go(page, '#/photo?m=product');
    await page.locator('#photo-file').setInputFiles({ name: 'sac.png', mimeType: 'image/png', buffer: PNG });
    await page.getByRole('button', { name: 'Analyser le produit' }).click();
    await expect(page.locator('#photo-body')).toContainText('Identification incertaine');
    await expect(page.locator('#photo-body [data-action="article.open"]')).toContainText('Déjà au catalogue');
    await expect(page.locator('input[data-change="photo.toggle"]')).toHaveCount(1);
    await page.locator('input[data-change="photo.kit"]').check();
    await page.getByRole('button', { name: 'Ajouter 1 pièce et la fiche' }).click();

    await expect(page).toHaveURL(/#\/kit\//);
    const after = await db(page);
    const kit = Object.values(after.kits).find((k) => k.name === 'Sac Mousson');
    expect(kit.lines.map((l) => after.articles[l.ean].name)).toEqual([known.name, 'Anse tressée']);
    expect(Object.values(after.articles).filter((a) => a.name.toLowerCase() === known.name.toLowerCase())).toHaveLength(1);
  });

  test('quitter pendant l\'analyse, puis revenir : l\'écran repart de zéro', async ({ page }) => {
    let release;
    await page.route('https://api.anthropic.com/**', async (route) => { await new Promise((ok) => { release = ok; }); await route.abort().catch(() => {}); });
    await page.evaluate((k) => localStorage.setItem('mode_anthropic_api_key', k), KEY);
    await go(page, '#/photo?m=product');
    await page.locator('#photo-file').setInputFiles({ name: 'sac.png', mimeType: 'image/png', buffer: PNG });
    await page.getByRole('button', { name: 'Analyser le produit' }).click();
    await expect(page.locator('#photo-body')).toContainText('Analyse en cours');
    await go(page, '#/home');
    await go(page, '#/photo?m=product');
    await expect(page.locator('.photo-drop')).toBeVisible();
    await expect(page.locator('#photo-body [role=alert]')).toHaveCount(0);
    release?.();
  });

  test('clé révoquée (401) : effacée ; panne réseau : conservée', async ({ page }) => {
    let mode = 401;
    await mockApi(page, () => (mode === 401 ? { status: 401, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } } : { status: 529, json: { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } } }));
    await page.evaluate((k) => localStorage.setItem('mode_anthropic_api_key', k), KEY);
    await go(page, '#/photo?m=product');
    await page.locator('#photo-file').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG });
    await page.getByRole('button', { name: 'Analyser le produit' }).click();
    await expect(page.locator('#photo-body')).toContainText('invalide ou révoquée');
    expect(await page.evaluate(() => localStorage.getItem('mode_anthropic_api_key'))).toBeNull();

    mode = 529;
    await page.evaluate((k) => localStorage.setItem('mode_anthropic_api_key', k), KEY);
    await go(page, '#/home');
    await go(page, '#/photo?m=product');
    await page.locator('#photo-file').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG });
    await page.getByRole('button', { name: 'Analyser le produit' }).click();
    await expect(page.locator('#photo-body')).toContainText('surchargé');
    expect(await page.evaluate(() => localStorage.getItem('mode_anthropic_api_key'))).toBe(KEY);
  });
});

test.describe('reconnaître une pièce', () => {
  const PHOTO = { name: 'piece.png', mimeType: 'image/png', buffer: PNG };
  const shoot = (page) => page.locator('#photo-file').setInputFiles(PHOTO);
  const key = (page) => page.evaluate((k) => localStorage.setItem('mode_anthropic_api_key', k), KEY);
  const title = (page) => page.locator('#view h2').first();
  /** Numéro d'une pièce dans la liste envoyée au modèle, lu dans la requête elle-même. */
  const lineOf = (body, name) => Number(body.system[1].text.split('\n').find((l) => l.includes(name)).split(' | ')[0]);
  /** API simulée : `answer(body, n)` rend la réponse du modèle, ou un statut d'erreur. */
  async function mockFind(page, answer) {
    const bodies = [];
    await page.route('https://api.anthropic.com/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      const body = JSON.parse(route.request().postData());
      bodies.push(body);
      const r = answer(body, bodies.length);
      return route.fulfill({ status: typeof r === 'number' ? r : 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(typeof r === 'number' ? {} : reply(r)) });
    });
    return bodies;
  }
  const JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
  const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };

  test('de la recherche à la fiche : la photo part aussitôt, avec les noms du catalogue et rien d\'autre', async ({ page }) => {
    await loginDemo(page, JULIE);
    const ring = Object.values((await db(page)).articles).find((a) => a.name.startsWith('Anneau D'));
    const bodies = await mockFind(page, (body) => ({ seen: 'Anneau en D doré', name: '', family: '', matches: [{ n: lineOf(body, 'Boucle réglable'), confidence: 'low', why: 'même laiton' }, { n: lineOf(body, 'Anneau D'), confidence: 'high', why: 'même forme' }] }));
    await key(page);
    await go(page, '#/search');
    await page.getByRole('link', { name: /Reconnaître une pièce par photo/ }).click();
    await expect(title(page)).toHaveText(/Quelle est cette pièce/);
    await expect(page.getByRole('group', { name: 'Que cherchez-vous ?' })).toHaveCount(0); // l'analyse d'un produit reste aux responsables
    await shoot(page);
    await expect(title(page)).toHaveText('Sans doute celle-ci');
    const rows = page.locator('#photo-body .row');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText(/Anneau D[\s\S]*Très probable\s+même forme/);
    await expect(rows.nth(1)).toContainText('Peu probable');
    expect(bodies).toHaveLength(1);
    expect(bodies[0].messages[0].content[0].source.media_type).toBe('image/jpeg');
    expect(JSON.stringify(bodies[0])).not.toContain(ring.ean);
    await expect(page.locator('#photo-body')).not.toContainText('Y mettre celle-ci'); // fiches modifiées par un responsable

    await rows.first().click();
    await expect(page.locator('#sheet .sheet__title')).toContainText(ring.name);
    await page.locator('#sheet [data-action="sheet.close"]').first().click();
    // Ailleurs puis « Retour » : le résultat est toujours là ; une nouvelle visite repart d'une photo
    await go(page, '#/home');
    await page.goBack();
    await expect(title(page)).toHaveText('Sans doute celle-ci');
    await go(page, '#/home');
    await go(page, '#/photo');
    await expect(page.locator('.photo-drop')).toBeVisible();
  });

  test('pas au catalogue : la fiche est déjà remplie, photo comprise, et ne se crée qu\'une fois', async ({ page }) => {
    await loginDemo(page, JULIE);
    const before = Object.keys((await db(page)).articles).length;
    await mockFind(page, () => ({ seen: 'Mousqueton pivotant noir', name: 'Mousqueton pivotant noir 40mm', family: 'fermoirs', matches: [] }));
    await key(page);
    await go(page, '#/photo');
    await shoot(page);
    await expect(title(page)).toHaveText('Pas au catalogue');
    await page.getByRole('button', { name: 'Créer la pièce' }).click();
    const form = page.locator('#sheet form').first();
    await expect(form.locator('[name=name]')).toHaveValue('Mousqueton pivotant noir 40mm');
    await expect(form.locator('[name=family]')).toHaveValue('Fermoirs');
    await expect(form.locator('[name=ean]')).toHaveValue(/^200\d{10}$/);
    await page.locator('#sheet').getByRole('button', { name: /Créer/ }).click();
    await expect(toastText(page)).toContainText('Pièce créée');
    await page.locator('#sheet [data-action="sheet.close"]').first().click();
    await expect(title(page)).toHaveText('Pièce créée');
    await expect(page.getByRole('button', { name: /Créer/ })).toHaveCount(0);
    await expect(page.locator('#photo-body .row')).toContainText('Mousqueton pivotant noir 40mm');
    const { articles } = await db(page);
    expect(Object.keys(articles)).toHaveLength(before + 1);
    const made = Object.values(articles).find((a) => a.name.startsWith('Mousqueton'));
    expect(made).toMatchObject({ family: 'Fermoirs' });
    expect(made.photo).toMatch(/^data:image\/jpeg;base64,/);
  });

  test('un responsable donne cette photo à la fiche qui n\'en a pas, et peut revenir dessus', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await mockFind(page, (body) => ({ seen: 'Anneau', name: '', family: '', matches: [{ n: lineOf(body, 'Anneau D'), confidence: 'high', why: 'même forme' }] }));
    await key(page);
    await go(page, '#/photo');
    await shoot(page);
    const before = Object.values((await db(page)).articles).find((a) => a.name.startsWith('Anneau D'));
    await page.getByRole('button', { name: 'Y mettre celle-ci' }).click();
    await expect(toastText(page)).toContainText('Photo ajoutée');
    await expect(page.getByRole('button', { name: 'Y mettre celle-ci' })).toHaveCount(0);
    const after = (await db(page)).articles[before.ean];
    expect(after.photo).toMatch(/^data:image\/jpeg;base64,/);
    expect({ ...after, photo: '' }).toEqual(before); // rien d'autre n'a bougé
    await page.locator('.toast__action').last().click();
    await expect(page.getByRole('button', { name: 'Y mettre celle-ci' })).toBeVisible();
    expect((await db(page)).articles[before.ean]).toEqual(before);
  });

  test('service en panne : la photo reste, « Réessayer » la renvoie ; elle sert aussi à l\'autre question', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    let down = true;
    const bodies = await mockFind(page, () => (down ? 529 : { seen: 'Pièce noire', name: '', family: '', matches: [] }));
    await key(page);
    await go(page, '#/photo');
    await shoot(page);
    await expect(page.locator('#photo-body [role=alert]')).toContainText('surchargé');
    await expect(page.getByRole('button', { name: 'Réessayer' })).toBeVisible();
    await page.getByRole('button', { name: 'Un produit' }).click();
    await expect(title(page)).toHaveText('Analyser un produit');
    await expect(page.locator('.photo-big')).toBeVisible();
    await expect(page.locator('#photo-body [role=alert]')).toHaveCount(0);
    expect(bodies).toHaveLength(1); // changer de question n'envoie rien
    await page.getByRole('button', { name: 'Une pièce' }).click();
    down = false;
    await page.getByRole('button', { name: 'Chercher cette pièce' }).click();
    await expect(title(page)).toHaveText('Pas au catalogue');
    expect(bodies).toHaveLength(2);
    expect(bodies[1].messages[0].content[0].source.data).toBe(bodies[0].messages[0].content[0].source.data);
  });

  test('annuler pendant la recherche : la photo reste, sans message d\'erreur', async ({ page }) => {
    await loginDemo(page, JULIE);
    await page.route('https://api.anthropic.com/**', () => {}); // ne répond jamais
    await key(page);
    await go(page, '#/photo');
    await shoot(page);
    await expect(page.locator('#photo-body')).toContainText(/Avec \d+\s+pièces du catalogue/);
    await page.getByRole('button', { name: 'Annuler' }).click();
    await expect(page.getByRole('button', { name: 'Chercher cette pièce' })).toBeVisible();
    await expect(page.locator('#photo-body [role=alert]')).toHaveCount(0);
  });

  test('réponse arrivée après avoir quitté l\'écran : ignorée', async ({ page }) => {
    await loginDemo(page, JULIE);
    let free;
    const held = new Promise((ok) => { free = ok; });
    await page.route('https://api.anthropic.com/**', async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
      await held;
      return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(reply({ seen: 'Zip', name: '', family: '', matches: [] })) });
    });
    await page.evaluate(() => { const real = window.fetch; window.fetch = (url, init) => real(url, { ...init, signal: undefined }); }); // un appel que rien n'interrompt
    await key(page);
    await go(page, '#/photo');
    await shoot(page);
    await expect(page.locator('.photo-look')).toBeVisible();
    await go(page, '#/home');
    const late = page.waitForResponse((r) => r.url().includes('anthropic') && r.request().method() === 'POST');
    free();
    await (await late).finished();
    await page.goBack();
    await expect(page.locator('.photo-drop')).toBeVisible();
  });

  test('photo sans code lisible à l\'écran de scan : la même sert à reconnaître la pièce', async ({ page }) => {
    await loginDemo(page, JULIE);
    const bodies = await mockFind(page, (body) => ({ seen: 'Anneau', name: '', family: '', matches: [{ n: lineOf(body, 'Anneau D'), confidence: 'medium', why: 'taille à vérifier' }] }));
    await key(page);
    await go(page, '#/scan');
    await expect(page.getByRole('link', { name: /Pas de code sur la pièce/ })).toBeVisible();
    await page.locator('#scan-q').fill('mousqueton');
    await expect(page.locator('#scan-suggest').getByRole('link', { name: /Chercher par photo/ })).toBeVisible();
    await page.locator('#scan-q').fill('');
    await page.locator('#scan-photo').setInputFiles(PHOTO);
    await page.getByRole('button', { name: 'Reconnaître' }).click();
    await expect(title(page)).toHaveText(/Elle ressemble à/);
    await expect(page.locator('#photo-body .row')).toContainText('Possible');
    expect(bodies).toHaveLength(1);
  });

  test('pas encore activée sur l\'appareil : aucun accès proposé, et l\'adresse directe l\'explique', async ({ page }) => {
    await loginDemo(page, JULIE);
    await go(page, '#/search');
    await expect(page.locator('#find-results')).toContainText('Écrivez ce que vous voulez faire');
    await expect(page.locator('a[href="#/photo"]')).toHaveCount(0);
    await go(page, '#/scan');
    await page.locator('#scan-q').fill('mousqueton');
    await expect(page.locator('#scan-suggest')).toContainText('Aucune pièce ne correspond');
    await expect(page.locator('a[href="#/photo"]')).toHaveCount(0);
    await go(page, '#/photo');
    await expect(page.locator('#photo-body')).toContainText('Pas encore activé ici');
    await expect(page.locator('#photo-body')).toContainText('Un responsable peut');
    await expect(page.locator('#photo-file, [name=key]')).toHaveCount(0);
    await go(page, '#/photo?m=product'); // réservé : la question reste celle d'une pièce
    await expect(title(page)).toHaveText(/Quelle est cette pièce/);
  });
});

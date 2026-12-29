// Connexion : l'appareil retient qui s'en sert. Une seule personne n'a que son PIN à taper ; à plusieurs, un appui sur son nom.
import { test, expect, seedDemo, demoJson, go, login, loginDemo, db, toastText, typePin } from './helpers.js';
import { DB_VERSION } from '../../js/core/config.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const who = (page) => page.locator('.login__who');
const names = (page) => page.locator('[data-action="login.user"] strong').allTextContents();

test('une seule personne sur l\'appareil : son PIN, rien d\'autre', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await page.reload();
  await expect(who(page)).toContainText('Sophie Martin');
  await expect(who(page)).toContainText('Atelier Paris');
  await typePin(page, SOPHIE.pin);
  await expect(page.locator('#app')).toBeVisible();
});

test('« Ce n\'est pas moi » : les autres du dépôt, puis un autre dépôt ; à deux, l\'appareil propose les deux', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await page.reload();
  await page.getByRole('button', { name: 'Ce n\'est pas moi' }).click();
  await expect(page.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
  await expect(page.locator('.login__where')).toContainText('Atelier Paris');
  expect(await names(page)).toEqual(['Sophie Martin', 'Administrateur', 'Julie Laurent']); // la personne connue d'abord
  await page.getByRole('button', { name: 'Changer de dépôt' }).click();
  await page.locator('[data-action="login.depot"]', { hasText: 'Entrepôt' }).click();
  await page.locator('[data-action="login.user"]', { hasText: 'Karim Benali' }).click();
  await typePin(page, '2468');
  await expect(page.locator('#app')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
  expect((await names(page)).slice(0, 2)).toEqual(['Karim Benali', 'Sophie Martin']); // la dernière connectée en tête
  const sophie = page.locator('[data-action="login.user"]', { hasText: 'Sophie Martin' });
  await expect(sophie).toContainText('Atelier Paris'); // elle ne travaille pas à l'entrepôt : on le dit
  await sophie.click();
  await expect(who(page)).toContainText('Atelier Paris');
  await typePin(page, SOPHIE.pin);
  await expect(page.locator('#depot-chip')).toContainText('DEP-01');
});

test('un administrateur retrouve le dépôt où il travaillait', async ({ page }) => {
  await loginDemo(page, { depot: 'Lyon' });
  await page.reload();
  await expect(who(page)).toContainText('Administrateur');
  await expect(who(page)).toContainText('Atelier Lyon');
});

test('verrouillage après inactivité : la même personne, son PIN tout de suite', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-10T09:00:00Z') });
  await loginDemo(page, { name: 'Karim Benali', pin: '2468', depot: 'Entrepôt' });
  await page.reload();
  await login(page, SOPHIE); // deux personnes connues : sans la session verrouillée, l'appareil demanderait laquelle
  await page.clock.fastForward('16:00');
  await page.clock.runFor(6000);
  await expect(page.locator('#login')).toContainText('inactivité');
  await expect(who(page)).toContainText('Sophie Martin');
});

test('compte supprimé depuis : l\'appareil propose les autres personnes du dépôt', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('mode_prefs')); p.people = ['parti', 'autre']; localStorage.setItem('mode_prefs', JSON.stringify(p)); });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Qui êtes-vous ?' })).toBeVisible();
  await expect(page.locator('.login__where')).toContainText('Atelier Paris');
});

test('nouvel atelier : une fois créé, on y entre directement ; au retour, le PIN suffit', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Démarrer mon atelier' }).click();
  const field = (name) => page.locator(`[data-submit="login.create"] [name=${name}]`);
  await expect(field('depot')).toBeFocused();
  await field('depot').fill('Atelier Rivoli');
  await field('admin').fill('Camille Roy');
  await field('pin').fill('860214');
  await field('pin2').fill('860215');
  await page.getByRole('button', { name: 'Créer et continuer' }).click();
  await expect(page.locator('[data-submit="login.create"] [data-err]')).toContainText('ne correspondent pas');
  await field('pin2').fill('860214');
  await page.getByRole('button', { name: 'Créer et continuer' }).click();
  await expect(page.locator('#app')).toBeVisible();
  expect(Object.values((await db(page)).users).map((u) => u.name)).toEqual(['Camille Roy']);

  await page.reload();
  await expect(who(page)).toContainText('Camille Roy');
  await expect(page.locator('.pin-dot')).toHaveCount(6);
  await expect(page.getByRole('button', { name: 'Ce n\'est pas moi' })).toHaveCount(0); // personne d'autre à proposer
  await expect(page.locator('.login__demo')).toHaveCount(0);
  await typePin(page, '860214');
  await expect(page.locator('#app')).toBeVisible();
});

test('premier lancement : sauvegarde refusée ou restaurée, on le voit ; le message ne couvre jamais le pavé du PIN', async ({ page }) => {
  await page.goto('./');
  const give = (content) => page.locator('#restore-file').setInputFiles({ name: 'sauvegarde.json', mimeType: 'application/json', buffer: Buffer.from(content) });
  await give('{"pas":"une sauvegarde"}');
  await expect(toastText(page)).toContainText('pas une sauvegarde');
  await page.waitForTimeout(450); // le contrôle commun (helpers.js) vérifie que le message n'est pas recouvert
  await give(JSON.stringify({ app: 'mode-stock', schema: DB_VERSION, data: JSON.parse(await demoJson()) }));
  await page.locator('[data-action="login.depot"]', { hasText: 'Paris' }).click();
  await page.locator('[data-action="login.user"]', { hasText: 'Sophie Martin' }).click();
  const done = page.locator('.toast', { hasText: 'Sauvegarde restaurée' });
  await expect(done).toBeVisible();
  const box = await done.boundingBox(), pad = await page.locator('.keypad').boundingBox();
  expect(box.y + box.height).toBeLessThan(pad.y);
});

test('à la déconnexion, le dernier message et son « Annuler » disparaissent avec la personne', async ({ page }) => {
  await loginDemo(page);
  await go(page, '#/admin?s=settings');
  await page.locator('[data-action="adm.set"][data-id="sessionMinutes"][data-value="5"]').click();
  await expect(page.locator('.toast__action')).toHaveText('Annuler');
  await page.locator('.tabbar [data-action="menu.open"]').click();
  await page.locator('#drawer').getByRole('button', { name: 'Se déconnecter' }).click();
  await page.locator('#modal [data-r="yes"]').click();
  await expect(page.locator('#login')).toBeVisible();
  await page.waitForTimeout(200);
  expect(await page.locator('.toast').count()).toBe(0); // tout de suite : sans attendre qu'il s'efface seul
});

// ── Reprendre là où l'on en était ──
const JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
const hash = (page) => page.evaluate(() => location.hash);
const reopen = async (page, address = './') => { await page.goto('about:blank'); await page.goto(address); }; // l'application a été refermée

test('raccourci de l\'icône ou lien : son écran s\'ouvre dès la connexion, sans le bilan du jour ; interdit ou inconnu, il est ignoré', async ({ page }) => {
  await seedDemo(page);
  await reopen(page, './#/scan/out');
  await login(page, { ...JULIE, stay: true, keepBriefing: true });
  expect(await hash(page)).toBe('#/scan/out');
  await expect(page.locator('.scan')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await page.locator('#sheet[open]').count()).toBe(0);
  for (const address of ['./#/admin', './#/nulle-part', './#/job/%E0%A4%A']) {
    await reopen(page, address);
    await login(page, { ...JULIE, stay: true });
    await expect(page.locator('#topbar-title')).toHaveText(address.includes('job') ? /Réparation/ : 'Sortie de stock'); // ignoré : l'écran qu'elle a laissé
    expect(await page.locator('.toast--error').count()).toBe(0); // la personne n'a rien demandé d'interdit
  }
});

/** Seize minutes sans rien toucher. (`page.clock.install` doit précéder la connexion.) */
const lock = async (page) => { await page.clock.fastForward('16:00'); await page.clock.runFor(6000); await expect(page.locator('#login')).toContainText('inactivité'); };
const logout = async (page) => {
  await page.locator('.tabbar [data-action="menu.open"]').click();
  await page.locator('#drawer').getByRole('button', { name: 'Se déconnecter' }).click();
  await page.locator('#modal [data-r="yes"]').click();
  await expect(page.locator('#login')).toBeVisible();
};

test('application refermée, page rechargée, session verrouillée : la même personne retrouve son écran ; plus tard ou déconnectée, l\'accueil', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-10T09:00:00Z') });
  await loginDemo(page, SOPHIE);
  await go(page, '#/journal', 'Journal');
  const back = async (name = SOPHIE) => { await login(page, { ...name, stay: true }); return hash(page); };
  await reopen(page);
  expect(await back()).toBe('#/journal');
  await page.reload();
  expect(await back()).toBe('#/journal');
  await page.evaluate(() => window.scrollTo(0, 500));
  await lock(page);
  expect(await back()).toBe('#/journal');
  await expect.poll(() => page.evaluate(() => window.scrollY), 'au même endroit de la liste').toBe(500);
  await page.locator('#btn-back').click(); // arrivée directe : « Retour » mène à l'accueil
  await expect.poll(() => hash(page)).toBe('#/home');
  await go(page, '#/journal', 'Journal');
  await lock(page);
  await page.clock.fastForward('02:01:00');
  expect(await back(), 'plus de deux heures après').toBe('#/home');
  await go(page, '#/journal', 'Journal');
  await lock(page);
  expect(await back(JULIE), 'une autre personne').toBe('#/home');
  await go(page, '#/articles', 'Articles');
  await page.reload();
  expect(await back(), 'une autre personne, page rechargée').toBe('#/home');
  await go(page, '#/articles', 'Articles');
  await logout(page);
  expect(await back(JULIE), 'après « Se déconnecter »').toBe('#/home');
});

test('appareil partagé : après un verrouillage on retrouve ses filtres ; la personne suivante, un écran neuf', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-10T09:00:00Z') });
  await loginDemo(page, SOPHIE);
  await go(page, '#/articles', 'Articles');
  const all = page.locator('#view .chip', { hasText: 'Tous' }), low = page.locator('#view .chip', { hasText: 'Alertes' });
  await low.click();
  await expect(low).toHaveAttribute('aria-pressed', 'true');
  await lock(page);
  await login(page, { ...SOPHIE, stay: true });
  await expect(low).toHaveAttribute('aria-pressed', 'true');
  await lock(page);
  await login(page, { ...JULIE, stay: true });
  await go(page, '#/articles', 'Articles');
  await expect(all).toHaveAttribute('aria-pressed', 'true');
});

test('fiche en cours au moment du verrouillage : rouverte telle quelle après le PIN, pour la même personne seulement', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-10T09:00:00Z') });
  await loginDemo(page, SOPHIE);
  const name = page.locator('#sheet [data-submit="art.save"] [name=name]');
  const type = async () => {
    await go(page, '#/articles', 'Articles');
    await page.locator('#view .list .row').first().click();
    await page.locator('#sheet [data-action="art.tab"]', { hasText: 'Fiche' }).click();
    await name.fill('Fermoir à moitié décrit');
    await lock(page);
    await expect(page.locator('#sheet[open]')).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await page.locator('.toast').count(), 'rien ne s\'affiche sur l\'écran de connexion').toBe(0);
  };
  await type();
  await login(page, { ...SOPHIE, stay: true });
  expect(await hash(page)).toBe('#/articles');
  await expect(name).toHaveValue('Fermoir à moitié décrit');
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
  // Un raccourci touché pendant que l'application attend le PIN : son écran d'abord, la fiche se reprend d'un appui
  await type();
  await page.evaluate(() => { location.hash = '#/scan/in'; });
  await login(page, { ...SOPHIE, stay: true });
  expect(await hash(page)).toBe('#/scan/in');
  await page.locator('.toast__action', { hasText: 'Reprendre' }).click();
  await expect(name).toHaveValue('Fermoir à moitié décrit');
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
  await type();
  await login(page, { ...JULIE, stay: true });
  await page.waitForTimeout(300);
  expect(await page.locator('#sheet[open]').count()).toBe(0);
  await logout(page);
  await login(page, { ...SOPHIE, stay: true });
  await page.waitForTimeout(300);
  expect(await page.locator('#sheet[open]').count(), 'une autre personne s\'est connectée entre-temps').toBe(0);
});

test('démonstration : le PIN de la personne choisie est rappelé', async ({ page }) => {
  await seedDemo(page);
  await page.goto('./');
  await page.locator('[data-action="login.depot"]', { hasText: 'Paris' }).click();
  await page.locator('[data-action="login.user"]', { hasText: 'Julie Laurent' }).click();
  await expect(page.locator('.login__demo')).toContainText('4567');
});

test.describe('avec les animations', () => {
  test.use({ reducedMotion: 'no-preference' });
  test('les portes s\'ouvrent puis disparaissent, sans gêner le premier appui', async ({ page }) => {
    await loginDemo(page, { ...SOPHIE, keepBriefing: true });
    await expect(page.locator('.doors')).toHaveCount(0);
    await expect(page.locator('#sheet .sheet__title')).toHaveText('Votre journée'); // une fois les portes ouvertes
  });
});

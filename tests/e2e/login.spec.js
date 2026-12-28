// Connexion : l'appareil retient qui s'en sert. Une seule personne n'a que son PIN à taper ; à plusieurs, un appui sur son nom.
import { test, expect, seedDemo, login, loginDemo, db, typePin } from './helpers.js';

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

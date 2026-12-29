// Feuilles (fiches en bas d'écran) : hauteur du contenu, posées sur le bas, et geste de la poignée.
import { test, expect, loginDemo, go, db } from './helpers.js';

test('fiche en feuille : hauteur du contenu ; un petit glissement la laisse ouverte, un grand la ferme', async ({ page }) => {
  await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
  await go(page, '#/articles');
  await page.locator('#view .row').first().click();
  const sheet = page.locator('#sheet[open]');
  await expect(sheet).toBeVisible();
  const vh = page.viewportSize().height;
  const box = await sheet.boundingBox();
  expect(box.height).toBeGreaterThan(vh * 0.6); // fiche longue : presque tout l'écran, jamais un simple en-tête
  expect(Math.abs(box.y + box.height - vh)).toBeLessThan(2); // posée sur le bas de l'écran
  const grab = await page.locator('#sheet .sheet__grab').boundingBox();
  const x = grab.x + grab.width / 2, y = grab.y + grab.height / 2;
  // Petit glissement : la feuille revient en place
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 30, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await expect(sheet).toBeVisible();
  expect(Math.abs((await sheet.boundingBox()).y - box.y)).toBeLessThan(2);
  // Grand glissement depuis l'en-tête : elle se ferme
  const head = await page.locator('#sheet .sheet__title').boundingBox();
  await page.mouse.move(head.x + 20, head.y + head.height / 2);
  await page.mouse.down();
  await page.mouse.move(head.x + 20, head.y + 320, { steps: 12 });
  await page.mouse.up();
  await expect(page.locator('#sheet[open]')).toHaveCount(0);
  await expect(page.locator('#topbar-title')).toHaveText('Articles'); // on reste sur l'écran d'origine
});

test('fiche en feuille : un appui sur l\'en-tête ne la ferme pas, le bouton Fermer si', async ({ page }) => {
  await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
  await go(page, '#/articles');
  await page.locator('#view .row').first().click();
  await page.locator('#sheet .sheet__title').click();
  await page.waitForTimeout(300);
  await expect(page.locator('#sheet[open]')).toHaveCount(1);
  await page.locator('#sheet [data-action="sheet.close"]').click();
  await expect(page.locator('#sheet[open]')).toHaveCount(0);
});

// ── Une saisie abandonnée se reprend d'un appui ──
const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const field = (page, name) => page.locator(`#sheet [data-submit="art.save"] [name=${name}]`);
const tab = (page, name) => page.locator('#sheet [data-action="art.tab"]', { hasText: name }).click();
const leave = (page) => page.locator('#sheet [data-action="sheet.close"]').first().click();
const resume = (page) => page.locator('.toast', { hasText: 'Saisie non enregistrée' }).getByRole('button', { name: 'Reprendre' });
async function openForm(page, name = '') {
  await go(page, '#/articles');
  const row = page.locator('#view .list .row', { hasText: name }).first(), ean = await row.getAttribute('data-ean');
  await row.click();
  await tab(page, 'Fiche');
  return ean;
}

test('fiche refermée sans enregistrer : le prix, la photo et l\'onglet reviennent avec « Reprendre » ; enregistrée, plus rien à reprendre', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const ean = await openForm(page);
  await field(page, 'price').fill('77,5');
  await page.locator('#art-photo').setInputFiles({ name: 'p.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.locator('.photo-pick__img')).toBeVisible();
  await tab(page, 'Stock'); // d'un onglet à l'autre, la saisie reste
  await expect(field(page, 'price')).toBeHidden();
  await leave(page);
  await expect(page.locator('#sheet[open]')).toHaveCount(0);
  await resume(page).click();
  await expect(field(page, 'price')).toHaveValue('77,5');
  await expect(page.locator('.photo-pick__img')).toBeVisible();
  await expect(page.locator('#sheet [data-action="art.tab"][data-value="form"]')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#sheet').getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.locator('.toast', { hasText: 'Pièce enregistrée' })).toBeVisible();
  const saved = (await db(page)).articles[ean];
  expect(saved.price).toBe(77.5);
  expect(saved.photo).toMatch(/^data:image/);
  await leave(page);
  await page.waitForTimeout(300);
  expect(await resume(page).count()).toBe(0);
});

test('le bouton « Retour » du téléphone aussi ; rien à reprendre si rien n\'a changé, si la pièce est supprimée ou la session fermée', async ({ page }) => {
  await loginDemo(page, { mutate(d) { d.articles['2000000000015'] = { ...Object.values(d.articles)[0], ean: '2000000000015', name: 'Boucle à essayer', locations: {} }; } }); // jamais entrée en stock : elle peut être supprimée
  await openForm(page);
  await leave(page);
  await page.waitForTimeout(300);
  expect(await resume(page).count(), 'rien n\'a changé').toBe(0);

  await openForm(page, 'Boucle à essayer');
  await field(page, 'name').fill('Nom à moitié écr');
  await page.goBack();
  await expect(page.locator('#sheet[open]')).toHaveCount(0);
  await resume(page).click();
  await expect(field(page, 'name')).toHaveValue('Nom à moitié écr');
  await page.locator('#sheet').getByRole('button', { name: 'Supprimer la pièce' }).click();
  await page.locator('#modal [data-r="yes"]').click();
  await expect(page.locator('.toast', { hasText: 'Pièce supprimée' })).toBeVisible();
  expect(await resume(page).count(), 'pièce supprimée').toBe(0);

  await openForm(page);
  await field(page, 'name').fill('Encore un nom');
  await leave(page);
  await expect(resume(page)).toBeVisible();
  await page.locator('.tabbar [data-action="menu.open"]').click();
  await page.locator('#drawer').getByRole('button', { name: 'Se déconnecter' }).click();
  await page.locator('#modal [data-r="yes"]').click();
  await expect(page.locator('#login')).toBeVisible();
  await page.waitForTimeout(300);
  expect(await resume(page).count(), 'session fermée').toBe(0);
});

test('compte refermé sans enregistrer : le nom, le rôle et le dépôt reviennent, jamais le PIN', async ({ page }) => {
  await loginDemo(page);
  await go(page, '#/admin?s=users');
  await page.locator('[data-action="adm.user"][data-id=""]').click();
  const form = page.locator('#sheet [data-submit="adm.user.save"]');
  await form.locator('[name=name]').fill('Nora Petit');
  await form.locator('[name=role][value=manager]').check();
  await form.locator('[name=depot]').selectOption({ label: 'Atelier Lyon – Sellerie' });
  await form.locator('[data-action="adm.user.pin"]').click(); // tiré au hasard, donc affiché en clair
  await expect(form.locator('[name=pin]')).toHaveValue(/^\d{4,}$/);
  await leave(page);
  await resume(page).click();
  await expect(form.locator('[name=name]')).toHaveValue('Nora Petit');
  await expect(form.locator('[name=role][value=manager]')).toBeChecked();
  await expect(form.locator('[name=depot] option:checked')).toHaveText('Atelier Lyon – Sellerie');
  await expect(form.locator('[name=pin]')).toHaveValue('');
  // Refusé (PIN manquant), puis refermé : toujours pas enregistré, donc toujours à reprendre
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(form.locator('[data-err]')).not.toBeEmpty();
  await leave(page);
  await resume(page).click();
  await form.locator('[name=pin]').fill('8642');
  await form.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.locator('.toast', { hasText: 'Compte enregistré' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(await resume(page).count()).toBe(0);
  const nora = Object.values((await db(page)).users).find((u) => u.name === 'Nora Petit');
  expect(nora.role).toBe('manager');
  // Modifié, puis supprimé : rien à reprendre
  await page.locator(`[data-action="adm.user"][data-id="${nora.id}"]`).click();
  await form.locator('[name=name]').fill('Nora');
  await form.getByRole('button', { name: 'Supprimer le compte' }).click();
  await page.locator('#modal [data-r="yes"]').click();
  await expect(page.locator('.toast', { hasText: 'Compte supprimé' })).toBeVisible();
  expect(await resume(page).count()).toBe(0);
});

test('grand écran : passer à la pièce suivante garde la saisie de la première à portée', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await loginDemo(page, SOPHIE);
  const first = await openForm(page);
  await field(page, 'name').fill('Nom provisoire');
  await page.locator('#view .list .row').nth(2).click();
  await expect(field(page, 'ean')).not.toHaveValue(first);
  await resume(page).click();
  await expect(field(page, 'ean')).toHaveValue(first);
  await expect(field(page, 'name')).toHaveValue('Nom provisoire');
});

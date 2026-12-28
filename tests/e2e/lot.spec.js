// Scan « en lot » et colis : plusieurs pièces à la suite, une seule validation, une seule annulation.
import { test, expect, loginDemo, db, go, toastText, wedge } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
const at = (d, code) => Object.values(d.depots).find((x) => x.code === code).id;
const stockAt = (d, ean, code = 'DEP-01') => d.stocks[at(d, code)][ean] ?? 0;
/** Les `n` pièces les mieux pourvues de Paris. */
const plenty = (d, n) => Object.keys(d.articles).sort((a, b) => stockAt(d, b) - stockAt(d, a)).slice(0, n);
const lineOf = (page, ean) => page.locator(`.lot-line[data-key="${ean}"]`);

test('deux pièces scannées à la suite passent en liste ; une validation, une annulation qui rend la liste', async ({ page }) => {
  await loginDemo(page, JULIE);
  const d = await db(page);
  const [a, b] = plenty(d, 2);
  await go(page, '#/scan/out');
  await wedge(page, a);
  await expect(page.locator('.scan-card__name')).toHaveText(d.articles[a].name);
  await wedge(page, a); // la même encore une fois : une de plus
  await expect(page.locator('[name=qty]')).toHaveValue('2');
  await wedge(page, b); // une autre sans avoir validé : rien n'est perdu
  await expect(page.locator('.lot-line')).toHaveCount(2);
  await expect(lineOf(page, a).locator('input')).toHaveValue('2');
  await wedge(page, b);
  await expect(lineOf(page, b).locator('input')).toHaveValue('2');
  await expect(page.locator('.lot-line').first()).toHaveAttribute('data-key', b); // la dernière lue en tête
  await page.locator('[data-value="Production"]').click();
  await go(page, '#/articles');
  await go(page, '#/scan'); // la liste attend sur l'appareil
  await expect(page.locator('.lot-line')).toHaveCount(2);

  await page.getByTestId('lot-go').click();
  await expect(toastText(page).last()).toContainText('Sortie : 4 pièces, 2 références');
  await expect(page.locator('.lot-line')).toHaveCount(0);
  await expect(page.locator('.recap')).toContainText('1 opération');
  let now = await db(page);
  expect([stockAt(now, a), stockAt(now, b)]).toEqual([stockAt(d, a) - 2, stockAt(d, b) - 2]);
  const rows = now.history.filter((h) => h.batchId === now.history[0].batchId);
  expect(rows.map((h) => h.reason)).toEqual(['Production', 'Production']);

  await page.locator('.toast__action').click();
  await expect(page.locator('.lot-line')).toHaveCount(2);
  now = await db(page);
  expect([stockAt(now, a), stockAt(now, b)]).toEqual([stockAt(d, a), stockAt(d, b)]);
});

test('liste au-delà du stock : le bouton mène à la ligne à corriger, rien ne part', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const [a, b] = plenty(d, 2);
  await go(page, '#/scan/out');
  await page.locator('[data-action="scan.lot"]').click();
  await wedge(page, a);
  await wedge(page, b);
  await lineOf(page, a).locator('input').fill('99999');
  await lineOf(page, a).locator('input').press('Tab');
  await expect(lineOf(page, a)).toContainText(`Le stock n'en indique que`);
  await page.getByTestId('lot-fix').click();
  await expect(lineOf(page, a).locator('input')).toBeFocused();
  expect(stockAt(await db(page), a)).toBe(stockAt(d, a));
  await lineOf(page, a).locator('input').fill('0'); // zéro : la ligne s'en va
  await lineOf(page, a).locator('input').press('Tab');
  await expect(page.locator('.lot-line')).toHaveCount(1);
  await expect(page.getByTestId('lot-go')).toContainText('Sortir 1 pièce');
  await page.getByRole('button', { name: 'Tout retirer' }).click();
  await expect(page.locator('.lot-line')).toHaveCount(0);
  await toastText(page).last().locator('..').getByRole('button', { name: 'Annuler' }).click();
  await expect(page.locator('.lot-line')).toHaveCount(1);
});

test('« Utile ailleurs » : le colis proposé part en une fois, puis s\'annule', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  await go(page, '#/transfers');
  await page.getByRole('button', { name: 'En transit' }).click();
  const offer = page.locator('[data-key="elsewhere"] .tr-card').first();
  await expect(offer).toBeVisible();
  const toId = (await offer.getAttribute('data-key')).slice(3);
  await offer.getByRole('button', { name: 'Préparer ce colis' }).click();
  await expect(page.locator('#topbar-title')).toHaveText('Transfert');
  await expect(page.locator('[name=to]')).toHaveValue(toId);
  const lines = await page.locator('.lot-line').count();
  await page.getByTestId('lot-go').click();
  await expect(toastText(page).last()).toContainText(`Colis pour ${d.depots[toId].name}`);
  let now = await db(page);
  const sent = Object.values(now.transfers).filter((t) => t.toDepotId === toId && t.status === 'pending' && t.batchId === now.history[0].batchId);
  expect(sent.length).toBe(lines);
  await go(page, '#/transfers');
  await page.getByRole('button', { name: 'En transit' }).click();
  await page.locator('.tr-card', { hasText: 'Annuler' }).first().getByRole('button', { name: /^Annuler/ }).click();
  await expect(toastText(page).last()).toContainText('en stock');
  now = await db(page);
  for (const t of sent) {
    expect(now.transfers[t.id].status).toBe('cancelled');
    expect(stockAt(now, t.ean)).toBe(stockAt(d, t.ean));
  }
});

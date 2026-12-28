// Comptage du jour : un appui si le stock est juste, le pavé sinon ; un responsable corrige, un opérateur signale.
// La même question se pose depuis la fiche d'une pièce et depuis la recherche.
import { test, expect, loginDemo, login, db, go, toastText, wedge, paris } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
/** Rien n'a encore été compté, chaque pièce de Paris est à 20 : le programme du jour ne dépend pas de la date. */
const fresh = (d) => { const here = paris(d); d.counts = {}; for (const ean of Object.keys(d.stocks[here])) d.stocks[here][ean] = 20; };
const now = (page) => page.locator('.count-card');
const press = async (page, text) => { for (const c of text) await page.locator(`#modal .numpad [data-digit="${c}"]`).click(); };
const ok = (page) => page.locator('#modal [data-action="counter.ok"]');
const at20 = (d, ean) => d.stocks[paris(d)][ean];

test('responsable : c\'est juste d\'un appui, sinon la quantité tapée corrige le stock ; la tournée avance', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate: fresh });
  await go(page, '#/count');
  const left = async () => Number((await page.locator('.page-head__sub').innerText()).match(/\d+/)[0]);
  const total = await left(), first = await now(page).getAttribute('data-key');
  await expect(now(page)).toContainText('Il devrait y en avoir 20');
  await page.locator('[data-action="count.ok"]').click();
  await expect(now(page)).not.toHaveAttribute('data-key', first);
  expect(await left()).toBe(total - 1);
  const second = await now(page).getAttribute('data-key');
  await page.locator('[data-action="count.other"]').click();
  await expect(ok(page)).toHaveText('C\'est juste'); // rien de tapé
  await press(page, '10+8');
  await expect(page.locator('#modal .qty__sum')).toHaveText('= 18');
  await ok(page).click();
  await expect(toastText(page)).toContainText('Stock corrigé : 18 (−2)');
  await expect(now(page)).not.toHaveAttribute('data-key', second);
  const d = await db(page), counts = d.counts[paris(d)];
  expect([counts[first].ok, counts[second].ok, at20(d, first), at20(d, second)]).toEqual([true, false, 20, 18]);
});

test('« Plus tard » : la pièce attend la fin de la tournée ; une pièce scannée se compte tout de suite', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate: fresh });
  await go(page, '#/count');
  const first = await now(page).getAttribute('data-key');
  const next = page.locator('[data-key="next"] li');
  const third = await next.nth(1).getAttribute('data-key');
  await page.locator('[data-action="count.later"]').click();
  await expect(now(page)).not.toHaveAttribute('data-key', first);
  await wedge(page, third);
  await expect(page.locator('#modal')).toContainText('Combien en reste-t-il');
  await ok(page).click();
  await expect(toastText(page)).toContainText('Stock confirmé : 20');
  await expect(page.locator(`.count [data-key="${third}"]`)).toHaveCount(0);
  await page.locator('[data-action="count.other"]').click();
  await page.locator('#modal [data-action="counter.cancel"]').click(); // annulé : rien n'est compté
  await expect(page.locator('#modal')).toBeHidden();
  const d = await db(page);
  expect(Object.keys(d.counts[paris(d)])).toEqual([third]);
});

test('opérateur : l\'écart est signalé, le responsable le tranche', async ({ page }) => {
  await loginDemo(page, { ...JULIE, mutate: fresh });
  await go(page, '#/count');
  const ean = await now(page).getAttribute('data-key');
  await page.locator('[data-action="count.other"]').click();
  await press(page, '17');
  await ok(page).click();
  await expect(toastText(page)).toContainText('Écart signalé au responsable : 17 comptés, 20 attendus.');
  expect(at20(await db(page), ean)).toBe(20);
  await login(page, SOPHIE); // même appareil : la responsable se connecte
  await go(page, '#/count');
  await expect(page.locator('.gap')).toContainText('17 comptés par Julie Laurent, 20 attendus');
  await page.locator('[data-action="count.accept"]').click();
  await expect(toastText(page)).toContainText('Stock corrigé : 17');
  expect(at20(await db(page), ean)).toBe(17);
});

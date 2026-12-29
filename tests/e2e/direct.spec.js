// Atelier sans entrepôt central : il commande lui-même à ses fournisseurs et reçoit leurs livraisons.
import { test, expect, loginDemo, go, db, toastText, wedge, paris, noCentral } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
const DAY = 86_400_000;
/** Une pièce de Paris, sans réservation, en rupture, avec un seuil et (ou non) un fournisseur. */
const shortOf = (d, { supplier }) => {
  const held = new Set(Object.values(d.jobs).flatMap((j) => j.lines.map((l) => l.ean)));
  const on = new Set(Object.values(d.orders).filter((o) => ['draft', 'sent', 'partial'].includes(o.status)).flatMap((o) => o.lines.map((l) => l.ean)));
  const a = Object.values(d.articles).find((x) => !held.has(x.ean) && !on.has(x.ean) && x.supplierId);
  d.stocks[paris(d)][a.ean] = 0;
  (d.levels[paris(d)] ??= {})[a.ean] = { min: 4, max: 20 };
  a.pack = 1;
  if (!supplier) a.supplierId = '';
  return a;
};
const purchases = async (page, status) => Object.values((await db(page)).orders).filter((o) => o.kind === 'supplier' && o.status === status);

test('de la fiche d\'une pièce à la livraison : fournisseur choisi une fois, brouillon complété au scan, envoi annulable', async ({ page }) => {
  let part, supplier, other;
  await loginDemo(page, { ...SOPHIE, mutate: noCentral((d) => {
    part = shortOf(d, { supplier: false });
    supplier = Object.values(d.suppliers).find((s) => Object.values(d.articles).some((a) => a.supplierId === s.id));
    other = Object.values(d.articles).find((a) => a.supplierId === supplier.id && a.ean !== part.ean);
    other.pack = 10;
  }) });
  await expect(page.getByTestId('tile-order')).toContainText('Aux fournisseurs');

  // Commander depuis la fiche : l'app demande le fournisseur, et le retient
  await go(page, '#/articles');
  await page.locator('#articles-q').fill(part.ean);
  await expect(page.locator('#articles-list .row')).toHaveCount(1);
  await page.locator('#articles-list .row').click();
  await page.locator('#sheet [data-action="art.cart"]').click();
  await page.locator('#modal').getByRole('button', { name: supplier.name }).click();
  await expect(toastText(page)).toContainText(supplier.name);
  expect((await db(page)).articles[part.ean].supplierId).toBe(supplier.id);
  await page.locator('.toast__action', { hasText: 'Voir' }).click();
  await expect(page).toHaveURL(/#\/purchase\//);
  await expect(page.locator('.po-line')).toHaveCount(1);

  // Une autre pièce du même fournisseur, scannée : elle s'ajoute au conditionnement
  await wedge(page, other.ean);
  await expect(page.locator(`[data-change="pu.qty"][data-ean="${other.ean}"]`)).toHaveValue('10');

  // Envoi, puis « Annuler » : de nouveau un brouillon, sans changer de numéro
  await page.locator('[data-action="pu.send"]').click();
  await page.locator('#modal [data-r="done"]').click();
  await expect(toastText(page).last()).toContainText('envoyée à');
  const no = (await purchases(page, 'sent')).find((o) => o.lines.some((l) => l.ean === part.ean)).no;
  await page.locator('.toast__action', { hasText: 'Annuler' }).click();
  await expect(page.locator('.po-line')).toHaveCount(2);
  await page.locator('[data-action="pu.send"]').click();
  await page.locator('#modal [data-r="done"]').click();
  const link = page.locator('a[href^="#/preceive/"]');
  await expect(link).toBeVisible();
  expect((await purchases(page, 'sent')).find((o) => o.lines.some((l) => l.ean === part.ean)).no).toBe(no);

  // Livraison : tout est conforme, le stock monte
  await link.click();
  await page.getByTestId('recv-validate').click();
  if (await page.locator('#modal[open]').count()) await page.locator('#modal .btn--primary').click();
  await expect(page.getByTestId('terminus')).toBeVisible();
  const d = await db(page);
  expect(d.stocks[paris(d)][part.ean]).toBeGreaterThan(0);
});

test('à commander : un brouillon par fournisseur, la dernière pièce retirée le supprime, « Annuler » le rétablit', async ({ page }) => {
  let part;
  await loginDemo(page, { ...SOPHIE, mutate: noCentral((d) => { part = shortOf(d, { supplier: true }); }) });
  await go(page, '#/orders'); // l'onglet « Commandes » : les achats, puisqu'il n'y a pas d'entrepôt
  await expect(page).toHaveURL(/#\/purchases/);
  await page.locator('[data-action="pu.tab"][data-value="buy"]').click();
  const card = page.locator('.supplier-card', { has: page.locator(`[data-ean="${part.ean}"]`) });
  await card.locator('[data-action="pu.create"]').click();
  await expect(page).toHaveURL(/#\/purchase\//);
  const [draft] = (await purchases(page, 'draft')).filter((o) => o.lines.some((l) => l.ean === part.ean));
  expect(draft.lines.find((l) => l.ean === part.ean).qty).toBe(20);
  for (const l of draft.lines) {
    const field = page.locator(`[data-change="pu.qty"][data-ean="${l.ean}"]`);
    await field.fill('0');
    await field.dispatchEvent('change');
    await expect(field).toHaveCount(0);
  }
  await expect(page).toHaveURL(/#\/purchases/);
  expect((await purchases(page, 'draft')).some((o) => o.id === draft.id)).toBe(false);
  await page.locator('.toast__action', { hasText: 'Annuler' }).last().click();
  await expect(page.locator(`[data-change="pu.qty"][data-ean="${draft.lines.at(-1).ean}"]`)).toBeVisible();
});

test('pièces sans fournisseur : cochées ensemble, attribuées d\'un geste', async ({ page }) => {
  let part;
  await loginDemo(page, { ...SOPHIE, mutate: noCentral((d) => { part = shortOf(d, { supplier: false }); }) });
  await go(page, '#/purchases?tab=buy');
  await page.locator('[data-action="pu.orphans"]').click();
  await expect(page.locator(`#sheet input[data-ean="${part.ean}"]`)).toBeChecked();
  await page.locator('[data-action="pu.assign"]').click();
  const choice = page.locator('#modal .btn').first();
  const name = await choice.textContent();
  await choice.click();
  await expect(toastText(page)).toContainText(name.trim());
  await expect(page.locator('[data-action="pu.orphans"]')).toHaveCount(0);
  const d = await db(page);
  expect(d.suppliers[d.articles[part.ean].supplierId].name).toBe(name.trim());
});

test('livraison en retard : signalée partout ; un opérateur la réceptionne sans pouvoir commander', async ({ page }) => {
  let late;
  await loginDemo(page, { ...JULIE, mutate: noCentral((d) => {
    for (const o of Object.values(d.orders)) if (o.kind === 'supplier' && ['sent', 'partial'].includes(o.status)) o.sentAt = new Date().toISOString(); // à certaines dates, la démonstration a déjà un retard
    late = Object.values(d.orders).find((o) => o.status === 'sent');
    late.sentAt = new Date(Date.now() - 60 * DAY).toISOString();
  }) });
  await expect(page.getByTestId('ligne')).toContainText('1 en retard');
  await expect(page.locator('#orders-count')).toBeVisible();
  await expect(page.getByTestId('tile-order')).toHaveCount(0);
  await page.locator('.tabbar [data-nav="orders"]').click();
  await expect(page).toHaveURL(/#\/purchases/);
  await expect(page.locator('[data-action="pu.tab"][data-value="buy"]')).toHaveCount(0);
  const row = page.locator(`.order-row[href="#/purchase/${late.id}"]`);
  await expect(row).toContainText('En retard de');
  await row.click();
  await expect(page.getByRole('button', { name: 'Relancer' })).toBeVisible();
  await expect(page.locator('[data-action="pu.recall"]')).toHaveCount(0);
  await page.locator('a[href^="#/preceive/"]').click();
  await expect(page.getByTestId('recv-validate')).toBeVisible();
  await go(page, '#/order'); // panier de l'entrepôt : sans objet ici
  await expect(page).toHaveURL(/#\/purchases/);
});

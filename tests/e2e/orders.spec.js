// Parcours v3 de bout en bout (un seul appareil, base locale) : l'atelier commande, l'entrepôt prépare et
// expédie (reliquat), l'atelier réceptionne (écart) ; commande fournisseur ; seuils ; étiquettes ; rapport.
import { readFileSync } from 'node:fs';
import { test, expect, loginDemo, login, db, go, toastText, wedge } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const KARIM = { name: 'Karim Benali', pin: '2468', depot: 'Entrepôt' };
const depotBy = (d, code) => Object.values(d.depots).find((x) => x.code === code);
const confirmModal = (page) => page.locator('#modal [data-r="yes"]').click();

async function stubPrint(page) {
  await page.addInitScript(() => { window.print = () => { window.__printed = (window.__printed || 0) + 1; }; });
}

test('commande atelier → préparation entrepôt (reliquat) → réception avec écart', async ({ page }) => {
  await stubPrint(page);
  // L'entrepôt n'a que 4 boutons nacre : la commande de 10 partira incomplète
  await loginDemo(page, { ...SOPHIE, mutate(d) {
    const cen = depotBy(d, 'CEN');
    const nacre = Object.values(d.articles).find((a) => a.name.startsWith('Bouton nacre'));
    d.stocks[cen.id][nacre.ean] = 4;
    d.stocks[cen.id][Object.values(d.articles).find((a) => a.name.startsWith('Zip YKK 20cm')).ean] = 200;
    for (const o of Object.values(d.orders)) if (o.kind === 'internal' && o.status === 'draft') delete d.orders[o.id];
  } });
  const start = await db(page);
  const nacre = Object.values(start.articles).find((a) => a.name.startsWith('Bouton nacre'));
  const zip = Object.values(start.articles).find((a) => a.name.startsWith('Zip YKK 20cm'));

  // ── Atelier : panier ──
  await page.getByTestId('tile-order').click();
  await expect(page.locator('#topbar-title')).toHaveText('Panier');
  await page.locator('#cart-q').fill(nacre.ean);
  await page.locator('#cart-q').press('Enter');
  await expect(page.locator('.cart-line')).toHaveCount(1);
  await expect(page.locator('.cart-line input')).toHaveValue('10', { timeout: 3000 }); // conditionnement de 10
  await page.locator('#cart-q').fill('zip ykk 20');
  await page.locator('#cart-results .row').first().click();
  await expect(page.locator('.cart-line')).toHaveCount(2);
  await page.locator(`.cart-line [data-action="cart.step"][data-ean="${zip.ean}"][data-delta="1"]`).click();
  await expect(page.locator(`.cart-line input[data-ean="${zip.ean}"]`)).toHaveValue('20');
  await page.getByTestId('cart-submit').click();
  await expect(toastText(page)).toContainText(/Commande CMD \d+\senvoyée/); // sans question : « Annuler » la reprend
  await expect(page).toHaveURL(/#\/orders/);
  let d = await db(page);
  const order = Object.values(d.orders).filter((o) => o.depotId === depotBy(d, 'DEP-01').id && o.status === 'submitted').sort((a, b) => b.no - a.no)[0];
  expect(order.lines.map((l) => [l.ean, l.qty])).toEqual([[nacre.ean, 10], [zip.ean, 20]]);

  // ── Entrepôt central : préparation ──
  await login(page, KARIM);
  await go(page, '#/orders');
  await page.locator(`[data-action="orders.open"][data-id="${order.id}"]`).click();
  await expect(page).toHaveURL(new RegExp(`#/pick/${order.id}`));
  const now = page.getByTestId('check-now');
  await expect(now).toBeVisible();
  d = await db(page);
  expect(d.orders[order.id]).toMatchObject({ status: 'picking', pickedBy: 'Karim Benali' });
  await page.locator('#check-q').fill(zip.ean);
  await page.locator('#check-q').press('Enter');
  await expect(page.locator(`.check-row.is-done[data-ean="${zip.ean}"]`)).toBeVisible();
  await expect(now).toHaveAttribute('data-ean', nacre.ean);
  await expect(now.locator('input')).toHaveValue('4'); // limité au disponible
  await expect(now).toContainText('6 en moins');
  await page.getByTestId('check-ok').click();
  await expect(page.getByTestId('check-all')).toContainText('24 pièces');
  await page.getByTestId('pick-ship').click();
  await expect(page.locator('#modal')).toContainText('reliquat');
  await confirmModal(page); // une ligne incomplète : une seule question
  await expect(page.getByTestId('terminus')).toContainText('est partie');
  await page.getByRole('button', { name: 'Imprimer le bon de livraison' }).click();
  await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
  d = await db(page);
  expect(d.orders[order.id].status).toBe('shipped');
  expect(d.orders[order.id].lines.map((l) => l.shipped)).toEqual([4, 20]);
  const back = Object.values(d.orders).find((o) => o.backorderOf === order.id);
  expect(back).toMatchObject({ status: 'submitted', lines: [{ ean: nacre.ean, qty: 6 }] });

  // ── Atelier : réception avec un manquant ──
  await login(page, SOPHIE);
  await go(page, `#/receive/${order.id}`);
  await wedge(page, nacre.ean);
  await expect(now).toHaveAttribute('data-ean', nacre.ean); // la pièce scannée reste affichée
  await expect(now).toContainText('Conforme');
  await wedge(page, zip.ean);
  await now.locator('[data-delta="-1"]').click(); // 19 reçus sur 20
  await expect(now).toContainText('Manque 1');
  await page.getByTestId('recv-validate').click();
  await expect(page.locator('#modal')).toContainText('1 écart');
  await confirmModal(page);
  await expect(page.getByTestId('terminus')).toContainText('23 pièces ajoutées au stock');
  await expect(page.getByTestId('terminus')).toContainText('1 écart signalé');
  await expect(page.getByRole('button', { name: 'Étiqueter ces pièces (23)' })).toBeVisible();
  d = await db(page);
  expect(d.orders[order.id]).toMatchObject({ status: 'received', gaps: 1 });
  const paris = depotBy(d, 'DEP-01').id;
  expect(d.stocks[paris][zip.ean]).toBe(start.stocks[paris][zip.ean] + 19);
  expect(d.stocks[paris][nacre.ean]).toBe(start.stocks[paris][nacre.ean] + 4);
});

test('panier : envoyer, vider ou retirer se rattrape d\'un appui ; une commande envoyée se modifie tant que rien n\'est préparé', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate(d) { for (const o of Object.values(d.orders)) if (o.kind === 'internal' && o.status === 'draft') delete d.orders[o.id]; } });
  const cart = async () => { const d = await db(page); return Object.values(d.orders).find((o) => o.kind === 'internal' && o.status === 'draft' && o.depotId === depotBy(d, 'DEP-01').id) ?? null; };
  await go(page, '#/order');
  await page.locator('[data-action="cart.addall"]').click();
  await expect(page.locator('.cart-line').first()).toBeVisible();
  const start = await cart();
  const undo = page.locator('.toast__action', { hasText: 'Annuler' });

  await page.locator('[data-action="cart.discard"]').click();
  await expect(page.locator('.cart-line')).toHaveCount(0);
  await undo.click();
  await expect(page.locator('.cart-line')).toHaveCount(start.lines.length);

  const first = start.lines[0];
  const qty = page.locator(`.cart-line input[data-ean="${first.ean}"]`);
  await qty.fill('0');
  await qty.dispatchEvent('change');
  await expect(page.locator('.cart-line')).toHaveCount(start.lines.length - 1);
  await undo.click();
  await expect(qty).toHaveValue(String(first.qty));

  await page.getByTestId('cart-submit').click();
  await expect(page).toHaveURL(/#\/orders/);
  expect(await cart()).toBeNull();
  await undo.click();
  await expect(page).toHaveURL(/#\/order$/);
  await expect(page.locator('.cart-line')).toHaveCount(start.lines.length);

  await page.getByTestId('cart-submit').click();
  await page.locator('[data-action="orders.open"]').first().click();
  await page.locator('#sheet').getByRole('button', { name: 'Modifier' }).click();
  await expect(page).toHaveURL(/#\/order$/);
  const again = await cart();
  expect(again.no).toBeGreaterThan(0); // elle garde son numéro
  await page.getByTestId('cart-submit').click();
  await expect(toastText(page).last()).toContainText(`CMD ${again.no} envoyée`);
});

test('préparation : l\'avancement survit à un rechargement ; la commande suivante s\'enchaîne', async ({ page }) => {
  await loginDemo(page, KARIM);
  const d = await db(page);
  const cen = depotBy(d, 'CEN').id;
  const full = Object.values(d.orders).filter((o) => o.kind === 'internal' && o.status === 'submitted' && o.lines.length > 1 && o.lines.some((l) => d.stocks[cen][l.ean] >= l.qty));
  const order = full.sort((a, b) => b.lines.length - a.lines.length)[0];
  await go(page, `#/pick/${order.id}`);
  const now = page.getByTestId('check-now');
  const first = await now.getAttribute('data-ean');
  await page.getByTestId('check-ok').click();
  await expect(page.locator(`.check-row.is-done[data-ean="${first}"]`)).toBeVisible();
  await page.reload();
  await login(page, KARIM);
  await go(page, `#/pick/${order.id}`);
  await expect(page.locator(`.check-row.is-done[data-ean="${first}"]`)).toBeVisible();
  await expect(now).not.toHaveAttribute('data-ean', first);
  await page.getByTestId('pick-ship').click();
  await confirmModal(page); // lignes non pointées
  await expect(page.getByTestId('terminus')).toBeVisible();
  await page.getByRole('button', { name: /Préparer la suivante/ }).click();
  await expect(now).toBeVisible();
  await expect(page).not.toHaveURL(new RegExp(order.id));
});

test('commande fournisseur : suggestions → brouillon → envoi → réception partielle', async ({ page }) => {
  await loginDemo(page, KARIM);
  await go(page, '#/purchases?tab=buy');
  const create = page.locator('[data-action="pu.create"]').first();
  await expect(create).toBeVisible();
  await create.click();
  await expect(page).toHaveURL(/#\/purchase\//);
  const id = page.url().split('/purchase/')[1];
  const first = page.locator('[data-change="pu.qty"]').first();
  await first.fill('120');
  await first.dispatchEvent('change');
  await expect(page.locator('[data-change="pu.qty"]').first()).toHaveValue('120');
  await page.locator('[data-action="pu.send"]').click();
  await expect(page.locator('#modal [data-r="mail"]')).toBeVisible();
  await page.locator('#modal [data-r="done"]').click();
  await expect(toastText(page)).toContainText('envoyée à');
  let d = await db(page);
  expect(d.orders[id]).toMatchObject({ kind: 'supplier', status: 'sent' });
  expect(d.orders[id].lines[0].qty).toBe(120);
  // Réception partielle : la première ligne seulement
  await go(page, `#/preceive/${id}`);
  const lines = d.orders[id].lines;
  for (const l of lines.slice(1)) {
    await page.locator(`.check-row[data-ean="${l.ean}"]`).click();
    const qty = page.getByTestId('check-now').locator(`input[data-ean="${l.ean}"]`);
    await qty.fill('0');
    await qty.dispatchEvent('change');
  }
  await page.getByTestId('recv-validate').click();
  if (await page.locator('#modal[open]').count()) await confirmModal(page);
  await expect(page.getByTestId('terminus')).toContainText('120 pièces ajoutées au stock');
  d = await db(page);
  expect(d.orders[id].status).toBe(lines.length > 1 ? 'partial' : 'received');
  expect(d.orders[id].lines[0].received).toBe(120);
});

test('seuils intelligents : ce qui change est déjà coché, un appui applique, un autre rétablit', async ({ page }) => {
  // Deux pièces souvent sorties, au seuil démesuré : il y a toujours quelque chose à revoir, quel que soit le jour de la démonstration
  await loginDemo(page, { ...SOPHIE, mutate(d) {
    const paris = depotBy(d, 'DEP-01').id;
    const weeks = (ean) => Object.keys(d.usage[paris]?.[ean] ?? {}).length;
    for (const ean of Object.keys(d.articles).sort((a, b) => weeks(b) - weeks(a)).slice(0, 2)) (d.levels[paris] ??= {})[ean] = { min: 500, max: 900 };
  } });
  const levels = async () => { const d = await db(page); return d.levels[depotBy(d, 'DEP-01').id] ?? {}; };
  const before = await levels();
  await go(page, '#/levels');
  const rows = page.locator('.levels__row');
  await expect(rows.first()).toBeVisible();
  const first = rows.first().locator('input');
  await expect(first).toBeChecked();
  const all = Number((await page.locator('#levels-apply').textContent()).replace(/\D/g, ''));
  await first.uncheck();
  if (all > 1) await expect(page.locator('#levels-apply')).toContainText(`Appliquer ${all - 1}`); else await expect(page.locator('#levels-apply')).toHaveCount(0);
  await first.check();
  await page.locator('#levels-apply').click();
  await expect(toastText(page)).toContainText('mis');
  expect(await levels()).not.toEqual(before);
  await page.locator('.toast__action', { hasText: 'Annuler' }).click();
  await expect(toastText(page).last()).toContainText('rétablis');
  expect(await levels()).toEqual(before);
  await page.getByRole('button', { name: 'Toutes les pièces' }).click();
  const every = page.getByRole('checkbox', { name: /^Tout cocher/ });
  await expect(every).toBeVisible();
  await rows.first().locator('input').uncheck();
  await rows.last().locator('input').check();
  expect(await every.evaluate((el) => [el.checked, el.indeterminate])).toEqual([false, true]); // une partie seulement
  await every.check();
  await expect(page.locator('.levels__row input:not(:checked)')).toHaveCount(0);
  await every.uncheck();
  await expect(page.locator('.levels__row input:checked')).toHaveCount(0);
  await expect(page.locator('#levels-apply')).toHaveCount(0); // rien de coché : pas de bouton inutile
});

test('étiquettes : planche A4 imprimée, puis fichier ZPL pour imprimante thermique', async ({ page }) => {
  await stubPrint(page);
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const zip = Object.values(d.articles).find((a) => a.name.startsWith('Zip YKK 20cm'));
  await go(page, '#/labels');
  await page.locator('#labels-q').fill(zip.ean);
  await page.locator('#labels-q').press('Enter');
  await page.locator(`[data-action="labels.copies"][data-ean="${zip.ean}"][data-delta="1"]`).click();
  await page.locator('[data-action="labels.print"]').click();
  await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
  await expect(page.locator('#print-root .lbl--sheet')).toHaveCount(2);
  await expect(page.locator('#print-root .lbl--sheet').first()).toContainText(zip.name);
  expect(await page.evaluate(() => document.getElementById('print-page-rule').textContent)).toContain('A4');
  // Profil thermique ZPL
  await page.locator('[data-action="labels.printer"]').click();
  await page.locator('#sheet [data-action="labels.printer.type"][data-value="thermal"]').click();
  await page.locator('#sheet [name=output]').selectOption('zpl');
  await page.locator('#sheet button[type=submit]').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="labels.print"]').click()]);
  expect(download.suggestedFilename()).toMatch(/\.zpl$/);
  const zpl = readFileSync(await download.path(), 'utf8');
  expect(zpl).toContain('^XA');
  expect(zpl).toContain(`^FD${zip.ean.slice(0, 12)}^FS`);
  expect(zpl).toContain('^PQ2');
});

test('rapport hebdomadaire et consultation par douchette depuis l\'accueil', async ({ page }) => {
  await stubPrint(page);
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const zip = Object.values(d.articles).find((a) => a.name.startsWith('Zip YKK 20cm'));
  await page.locator('body').click({ position: { x: 5, y: 5 } });
  await wedge(page, zip.ean);
  await expect(page.locator('#sheet .sheet__title')).toHaveText(zip.name);
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
  await go(page, '#/reports');
  await expect(page.locator('.kpi').first()).toContainText('Pièces sorties');
  await page.locator('[data-action="rp.print"]').click();
  await expect.poll(() => page.evaluate(() => window.__printed)).toBe(1);
  await expect(page.locator('#print-root')).toContainText('Rapport 7 jours');
});

test('opérateur d\'atelier : pas de seuils, rapports ni fournisseurs ; achats réservés à l\'entrepôt', async ({ page }) => {
  await loginDemo(page, { name: 'Julie Laurent', pin: '4567', depot: 'Paris' });
  for (const h of ['#/levels', '#/reports', '#/suppliers']) {
    await go(page, h);
    await expect(page).toHaveURL(/#\/home/);
  }
  await go(page, '#/purchases'); // les achats se font à l'entrepôt : l'atelier retrouve ses propres commandes
  await expect(page).toHaveURL(/#\/orders/);
});

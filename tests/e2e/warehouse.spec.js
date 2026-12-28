// Ergonomie magasinier (passe 4) : douchette dans un champ, comptage d'inventaire au scan, historique de la
// session de scan avec annulation, garde-fou de stock, codes UPC-A/EAN-13 équivalents, connexion d'un grand site.
import { test, expect, loginDemo, seedDemo, db, go, toastText, stockedArticle, wedge } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const parisOf = (d) => Object.values(d.depots).find((x) => x.name.includes('Paris'));
const stockAt = (d, ean) => d.stocks[parisOf(d).id][ean] ?? 0;

test('douchette pendant qu\'un champ quantité a le focus : le champ est restauré, le code est traité comme un scan', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const paris = parisOf(d);
  const order = Object.values(d.orders).find((o) => o.kind === 'internal' && o.status === 'shipped' && o.depotId === paris.id && o.lines.length >= 2);
  test.skip(!order, 'aucune livraison à plusieurs lignes dans la démonstration');
  await go(page, `#/receive/${order.id}`);
  const [a, b] = order.lines;
  const now = page.getByTestId('check-now');
  const qtyA = now.locator(`input[data-ean="${a.ean}"]`);
  await expect(qtyA).toHaveValue(String(a.shipped));
  await qtyA.click();
  await wedge(page, b.ean); // rafale tapée par erreur dans la quantité de A
  await expect(now).toHaveAttribute('data-ean', b.ean);
  await expect(now.locator('input')).toHaveValue(String(b.shipped));
  const rowA = page.locator(`.check-row[data-ean="${a.ean}"]`);
  await expect(rowA.locator('.row__qty')).toHaveText(String(a.shipped));
  await expect(rowA).not.toHaveClass(/is-done/);
  // Une saisie humaine (lente) reste une saisie
  await rowA.click();
  await qtyA.fill(String(a.shipped + 2));
  await qtyA.press('Tab');
  await expect(now).toContainText('2 de plus');
});

test('inventaire : chaque lecture de la pièce affichée ajoute 1 ; une autre pièce de l\'inventaire s\'affiche', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  await go(page, '#/inventory');
  await page.locator('[data-action="inv.start"]').click();
  const now = page.getByTestId('inv-now'), qty = page.locator('#inv-qty');
  const first = await now.getAttribute('data-ean');
  for (let i = 0; i < 2; i++) await wedge(page, first);
  await expect(qty).toHaveValue('2');
  // Une pièce plus loin dans la tournée : elle s'affiche et compte 1 ; la précédente garde ses 2
  const rows = page.locator('[data-key="ahead"] .row');
  const third = await rows.nth(1).getAttribute('data-ean');
  await wedge(page, third);
  await expect(now).toHaveAttribute('data-ean', third);
  await expect(qty).toHaveValue('1');
  await expect(page.locator(`[data-key="behind"] [data-ean="${first}"] .row__qty`)).toHaveText('2');
  // Rafale reçue pendant que le champ a le focus : le code ne reste pas dans la quantité
  await qty.click();
  await wedge(page, first);
  await expect(now).toHaveAttribute('data-ean', first);
  await expect(qty).toHaveValue('3');
  await expect(page.locator(`[data-key="behind"] [data-ean="${third}"] .row__qty`)).toHaveText('1');
  // Code hors catalogue : refusé, rien ne change
  await wedge(page, '96385074');
  await expect(toastText(page)).toContainText('inconnu');
  await expect(qty).toHaveValue('3');
});

test('inventaire : une pièce rangée ailleurs, trouvée pendant la tournée, dit où est sa place', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page), here = parisOf(d).id;
  await go(page, '#/inventory');
  await page.locator('[name=scope][value=rack]').check();
  const chip = page.locator('[data-action="inv.rack"]').first();
  const rack = await chip.getAttribute('data-value');
  await chip.click();
  await page.locator('[data-action="inv.start"]').click();
  await expect(page.locator('#inv-qty')).toBeVisible();
  const rackOf = (a) => (a.locations?.[here] ?? []).map((id) => d.locations[id]);
  const lost = Object.values(d.articles).find((a) => rackOf(a).length && rackOf(a).every((l) => l.rack !== rack));
  await wedge(page, lost.ean);
  await expect(toastText(page)).toContainText(`n'est pas dans cet inventaire : sa place est en ${rackOf(lost)[0].rack}-`);
});

test('scan : historique de la session, annulation après la disparition du toast', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const art = stockedArticle(d, 'Paris', 3);
  const was = stockAt(d, art.ean);
  await go(page, '#/scan/out');
  await page.locator('#scan-q').fill(art.ean);
  await page.locator('#scan-q').press('Enter');
  await page.locator('.scan-card__go').click();
  await expect(page.locator('.recap')).toContainText('1 opération');
  await page.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())); // le toast « Annuler » a disparu
  expect(stockAt(await db(page), art.ean)).toBe(was - 1);
  const sheet = page.locator('#sheet[open]');
  await expect(async () => { // (les touches sont ignorées 400 ms après une validation : un double appui n'ouvre rien)
    await page.locator('.recap').getByRole('button', { name: 'Voir', exact: true }).click();
    await expect(sheet).toContainText(art.name, { timeout: 500 });
  }).toPass();
  await sheet.getByRole('button', { name: 'Annuler' }).click();
  await expect(sheet).toContainText('annulée');
  expect(stockAt(await db(page), art.ean)).toBe(was);
  await sheet.locator('[data-action="sheet.close"]').first().click();
  await expect(page.locator('.recap')).toHaveCount(0); // plus rien à récapituler
});

test('sortie au-delà du stock : signalée tout de suite, « Tout » remplit la quantité disponible', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const art = stockedArticle(d, 'Paris', 2);
  const n = stockAt(d, art.ean);
  await go(page, '#/scan/out');
  await page.locator('#scan-q').fill(art.ean);
  await page.locator('#scan-q').press('Enter');
  await page.locator('[name=qty]').fill(String(n + 1));
  await expect(page.locator('#scan-over')).toBeVisible();
  await expect(page.locator('#scan-over')).toContainText(`${n} disponible`);
  await expect(page.locator('.scan-card__go')).toBeDisabled();
  await page.getByRole('button', { name: `Tout (${n})` }).click();
  await expect(page.locator('[name=qty]')).toHaveValue(String(n));
  await expect(page.locator('#scan-over')).toBeHidden();
  await expect(page.locator('.scan-card__go')).toBeEnabled();
});

test('code UPC-A lu pour une pièce enregistrée en EAN-13 : la pièce est retrouvée (pas de doublon)', async ({ page }) => {
  await loginDemo(page, {
    ...SOPHIE,
    mutate: (d) => {
      const paris = parisOf(d);
      const model = Object.values(d.articles)[0];
      d.articles['0036000291452'] = { ...model, ean: '0036000291452', name: 'Pièce importée UPC', locations: {} };
      for (const id of Object.keys(d.stocks)) d.stocks[id]['0036000291452'] = id === paris.id ? 7 : 0;
    },
  });
  await go(page, '#/scan/out');
  await page.locator('#scan-q').fill('036000291452');
  await page.locator('#scan-q').press('Enter');
  await expect(page.locator('.scan-card__name')).toHaveText('Pièce importée UPC');
  await expect(page.locator('.scan-card__stock')).toContainText('7');
});

test('grand site : un champ filtre la liste des profils à la connexion', async ({ page }) => {
  await seedDemo(page, (d) => {
    const paris = parisOf(d);
    for (const [i, name] of ['Alice Roux', 'Bruno Petit', 'Chloé Garnier', 'David Faure', 'Emma Girard', 'Hugo Lambert'].entries()) {
      const id = `userextra${String(i).padStart(3, '0')}`;
      d.users[id] = { id, name, role: 'operator', depotId: paris.id, pin: null };
    }
  });
  await page.goto('./');
  await page.locator('[data-action="login.depot"]', { hasText: 'Paris' }).click();
  const filter = page.getByRole('searchbox', { name: 'Rechercher votre nom' });
  await expect(filter).not.toBeFocused(); // au doigt, le clavier ne s'ouvre pas sans qu'on le demande
  await filter.fill('chloe');
  await expect(page.locator('[data-action="login.user"]:visible')).toHaveCount(1);
  await expect(page.locator('[data-action="login.user"]:visible')).toContainText('Chloé Garnier');
  await filter.fill('zzz');
  await expect(page.getByText('Aucun profil ne correspond.')).toBeVisible();
  await filter.fill('');
  await expect(page.locator('[data-action="login.user"]:visible')).toHaveCount(await page.locator('[data-action="login.user"]').count());
});

test('indicateurs d\'un atelier : les livraisons de l\'entrepôt comptent comme entrées', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/dashboard');
  const entries = page.locator('.kpi', { hasText: 'Entrées 30 j' }).locator('.kpi__value');
  await expect(entries).not.toHaveText('+0');
  await expect(page.getByTestId('dash-health')).toContainText('au-dessus de leur seuil');
});

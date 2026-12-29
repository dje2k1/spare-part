import { test, expect, loginDemo, login, db, toastText, stockedArticle, wedge, paris } from './helpers.js';
import { countPlan } from '../../js/core/work.js';
import { KEYS } from '../../js/core/config.js';

const stockOf = (data, depotName, ean) => {
  const d = Object.values(data.depots).find((x) => x.name.includes(depotName));
  return data.stocks[d.id][ean] ?? 0;
};
const eanByName = (data, part) => Object.values(data.articles).find((a) => a.name.includes(part)).ean;

test.describe('scan continu', () => {
  test.beforeEach(async ({ page }) => { await loginDemo(page, { name: 'Julie Laurent', pin: '4567', depot: 'Paris' }); });

  test('entrée par saisie du nom : fiche, quantité rapide, validation, réarmement', async ({ page }) => {
    const before = await db(page);
    const ean = eanByName(before, 'Zip YKK 20cm');
    const was = stockOf(before, 'Paris', ean);
    await page.goto('./#/scan/in');
    await expect(page.locator('#topbar-title')).toHaveText('Entrée de stock');
    await page.locator('#scan-q').fill('zip ykk');
    await page.locator('#scan-suggest .row', { hasText: '20cm' }).click();
    await expect(page.locator('.scan-card__name')).toHaveText(/Zip YKK 20cm/);
    await page.getByRole('button', { name: '+5', exact: true }).click();
    await expect(page.locator('[name=qty]')).toHaveValue('6');
    await page.locator('.scan-card__go').click();
    await expect(toastText(page)).toContainText(`+6 × ${before.articles[ean].name} · stock ${was + 6}`);
    await expect(page.locator('.scan-card')).toHaveCount(0);       // réarmé pour la pièce suivante
    await expect(page.locator('.recap')).toContainText('1 opération');
    expect(stockOf(await db(page), 'Paris', ean)).toBe(was + 6);
  });

  test('annuler immédiatement une opération', async ({ page }) => {
    const data = await db(page);
    const art = stockedArticle(data, 'Paris', 2);
    const ean = art.ean;
    const was = stockOf(data, 'Paris', ean);
    await page.goto('./#/scan/out');
    await page.locator('#scan-q').fill(ean);
    await page.locator('#scan-q').press('Enter');
    await page.locator('.scan-card__go').click();
    await expect(toastText(page)).toContainText(`−1 × ${art.name}`);
    expect(stockOf(await db(page), 'Paris', ean)).toBe(was - 1);
    await page.locator('.toast__action').click();
    await expect(page.locator('.toast__text').last()).toContainText('Opération annulée');
    expect(stockOf(await db(page), 'Paris', ean)).toBe(was);
  });

  test('sortie supérieure au stock : signalée avant validation, rien ne change', async ({ page }) => {
    const data = await db(page);
    const ean = eanByName(data, 'Bouton nacre');
    const was = stockOf(data, 'Paris', ean);
    await page.goto('./#/scan/out');
    await page.locator('#scan-q').fill(ean);
    await page.locator('#scan-q').press('Enter');
    await page.locator('[name=qty]').fill(String(was + 1));
    await expect(page.locator('#scan-over')).toContainText('Stock insuffisant');
    await expect(page.locator('.scan-card__go')).toBeDisabled();
    expect(stockOf(await db(page), 'Paris', ean)).toBe(was);
    await expect(page.locator('.scan-card')).toBeVisible(); // la fiche reste ouverte pour corriger
  });

  test('stock consommé entre-temps dans un autre onglet : la fiche ouverte se met à jour, la sortie est bloquée', async ({ page }) => {
    const data = await db(page);
    const art = stockedArticle(data, 'Paris', 2);
    const was = stockOf(data, 'Paris', art.ean);
    await page.goto('./#/scan/out');
    await page.locator('#scan-q').fill(art.ean);
    await page.locator('#scan-q').press('Enter');
    await page.getByRole('button', { name: `Tout (${was})` }).click();
    // Un second onglet sort une pièce pendant que la fiche est ouverte
    const other = await page.context().newPage();
    await login(other, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
    await other.evaluate((h) => { location.hash = h; }, '#/scan/out');
    await other.locator('#scan-q').fill(art.ean);
    await other.locator('#scan-q').press('Enter');
    await other.locator('.scan-card__go').click();
    await expect(other.locator('.toast__text').last()).toContainText(`−1 × ${art.name}`);
    await other.close();
    await expect(page.locator('#scan-over')).toContainText(`Stock insuffisant : ${was - 1} disponible`);
    await expect(page.locator('.scan-card__go')).toBeDisabled();
    await expect(page.locator('[name=qty]')).toHaveValue(String(was)); // la quantité choisie n'est pas changée dans le dos de la personne
    expect(stockOf(await db(page), 'Paris', art.ean)).toBe(was - 1);
  });

  test('pièce inconnue : création avec l\'entrée (nom, famille, rangement)', async ({ page }) => {
    await page.goto('./#/scan/in');
    await page.locator('#scan-q').fill('2000000100019');
    await page.locator('#scan-q').press('Enter');
    await expect(page.locator('.eyebrow', { hasText: 'Code inconnu' })).toBeVisible();
    await page.locator('[name=name]').fill('Rivet cuivre 8mm');
    await page.locator('[name=family]').fill('Rivets');
    await page.locator('#scan-loc').fill('r2 a3 e1');
    await page.locator('[name=qty]').fill('40');
    await page.locator('.scan-card__go').click();
    await expect(toastText(page)).toContainText('+40 × Rivet cuivre 8mm');
    const data = await db(page);
    expect(data.articles['2000000100019']).toMatchObject({ name: 'Rivet cuivre 8mm', family: 'Rivets' });
    const loc = Object.values(data.locations).find((l) => l.rack === 'R2' && l.allee === 'A3' && l.etagere === 'E1' && !l.case);
    expect(loc).toBeTruthy();
    expect(data.articles['2000000100019'].locations[loc.depotId]).toEqual([loc.id]);
  });

  test('pièce inconnue en sortie : explication, pas de création', async ({ page }) => {
    await page.goto('./#/scan/out');
    await page.locator('#scan-q').fill('2000000100019');
    await page.locator('#scan-q').press('Enter');
    await expect(page.locator('.scan-card')).toContainText('pas encore au catalogue');
  });

  test('créer une pièce sans code-barres : code interne EAN-13 valide généré', async ({ page }) => {
    await page.goto('./#/scan/in');
    await page.locator('#scan-q').fill('Passe-poil');
    await page.getByRole('button', { name: /Créer « Passe-poil » sans code-barres/ }).click();
    await expect(page.locator('[name=name]')).toHaveValue('Passe-poil');
    const ean = await page.locator('.scan-card__name').innerText();
    expect(ean).toMatch(/^200\d{10}$/);
    await page.locator('.scan-card__go').click();
    const data = await db(page);
    expect(data.articles[ean].name).toBe('Passe-poil');
  });

  test('mode transfert : destinataire, débit immédiat, annulation restitue le stock', async ({ page }) => {
    const data = await db(page);
    const ean = stockedArticle(data, 'Paris', 3).ean;
    const was = stockOf(data, 'Paris', ean);
    await page.goto('./#/scan/transfer');
    await page.locator('#scan-q').fill(ean);
    await page.locator('#scan-q').press('Enter');
    await page.locator('[name=to]').selectOption({ label: 'Atelier Lyon – Sellerie' });
    await page.locator('[name=qty]').fill('3');
    await page.locator('.scan-card__go').click();
    await expect(toastText(page)).toContainText('→ Atelier Lyon');
    expect(stockOf(await db(page), 'Paris', ean)).toBe(was - 3);
    await page.locator('.toast__action').click();
    expect(stockOf(await db(page), 'Paris', ean)).toBe(was);
  });

  test('douchette (clavier) : une rafale de chiffres + Entrée ouvre la fiche', async ({ page }) => {
    const ean = eanByName(await db(page), 'Zip YKK 30cm');
    await page.goto('./#/scan/in');
    await page.locator('body').click({ position: { x: 5, y: 300 } });
    await wedge(page, ean); // rafale émulée sur l'horloge de la page (une douchette envoie ses caractères à < 30 ms d'écart)
    await expect(page.locator('.scan-card__name')).toHaveText(/Zip YKK 30cm/);
  });

  test('frappe humaine (lente) hors champ : jamais prise pour un scan', async ({ page }) => {
    const ean = eanByName(await db(page), 'Zip YKK 30cm');
    await page.goto('./#/scan/in');
    await page.locator('body').click({ position: { x: 5, y: 300 } });
    await page.keyboard.type(ean, { delay: 150 }); // ≥ 150 ms entre deux touches : un humain
    await page.keyboard.press('Enter');
    await page.waitForTimeout(300);
    await expect(page.locator('.scan-card')).toHaveCount(0);
  });

  test('le mode choisi est conservé et change le titre', async ({ page }) => {
    await page.goto('./#/scan/in');
    await page.getByRole('button', { name: 'Sortie' }).click();
    await expect(page.locator('#topbar-title')).toHaveText('Sortie de stock');
    await expect(page).toHaveURL(/#\/scan\/out/);
  });
});

test.describe('question après une sortie : le message « Annuler » ne couvre jamais les réponses', () => {
  /** Sort une pièce à vérifier ce jour-là, en petite quantité ; chaque réponse doit se trouver sous le doigt, sur toute sa hauteur. */
  async function askedAfterOut(page, start = async () => {}) {
    await loginDemo(page, { name: 'Julie Laurent', pin: '4567', depot: 'Paris', mutate(d) { const s = d.stocks[paris(d)]; for (const e of Object.keys(s)) s[e] = 8; } });
    const data = await db(page), ean = countPlan(data, paris(data)).rows[0].article.ean;
    await page.goto('./#/scan/out');
    await start();
    await wedge(page, ean);
    await page.locator('.scan-card__go').click();
    const ask = page.getByTestId('check');
    await expect(ask).toContainText('Il devrait en rester 7');
    await expect(page.locator('.toast__action')).toBeVisible();
    for (const button of await ask.getByRole('button').all()) {
      const free = await button.evaluate((el) => { const r = el.getBoundingClientRect(); return [0.15, 0.5, 0.85].every((k) => el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height * k))); });
      expect(free, await button.innerText()).toBe(true);
    }
  }

  for (const [name, height] of [['téléphone', 844], ['petit téléphone', 640]]) {
    test(`viseur au repos, ${name}`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height });
      await askedAfterOut(page);
      await page.locator('.toast__action').click(); // annulée : la question disparaît avec elle, et il n'y a plus rien à récapituler
      await expect(page.getByTestId('check')).toHaveCount(0);
      await expect(page.locator('.recap')).toHaveCount(0);
    });

    test(`caméra en marche, ${name}`, async ({ browser, baseURL }, info) => {
      // Le flux vidéo factice se choisit au lancement du navigateur ; autorisée (`permissions`), la caméra démarre d'elle-même
      const own = await browser.browserType().launch({ ...info.project.use.launchOptions, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
      try {
        const page = await (await own.newContext({ ...info.project.use, baseURL, viewport: { width: 390, height }, permissions: ['camera'] })).newPage();
        const size = () => page.locator('#scanner-video video').evaluate((v) => [v.clientWidth, v.clientHeight]);
        let was;
        await askedAfterOut(page, async () => { await expect(page.locator('#scanner')).toHaveAttribute('data-state', 'live', { timeout: 15_000 }); was = await size(); });
        expect(await size()).toEqual(was); // la zone lue est calculée sur cette taille : elle ne change pas quand le viseur se réduit
        await expect(page.getByText('Scanner paused')).toBeHidden(); // écrit en anglais par la bibliothèque
      } finally { await own.close(); }
    });
  }
});

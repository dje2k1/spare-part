// Accessibilité automatisée (axe-core, WCAG 2.1 A/AA) sur tous les écrans, thèmes clair et sombre.
// Ne remplace pas un audit manuel (lecteur d'écran, zoom 200 %), mais attrape contrastes, noms, rôles, étiquettes.
import { fileURLToPath } from 'node:url';
import { test, expect, seedDemo, loginDemo, login, go, db, noCentral } from './helpers.js';
import { audit } from './axe.js';

/** Écrans par lots : chaque lot est un test, ils tournent en parallèle. */
const SCREENS = {
  'pièces et stock': ['#/home', '#/search', '#/articles', '#/plan', '#/transfers', '#/scan/in', '#/scan/find', '#/photo', '#/photo?m=product', '#/labels'],
  'travail et suivi': ['#/jobs', '#/kits', '#/count', '#/inventory', '#/orders', '#/order', '#/levels', '#/journal', '#/dashboard', '#/reports'],
  administration: ['#/admin', '#/admin?s=users', '#/admin?s=depots', '#/admin?s=locations', '#/admin?s=import', '#/admin?s=export', '#/admin?s=settings', '#/admin?s=data'],
};
const CENTRAL = ['#/home', '#/orders', '#/purchases?tab=buy', '#/purchases?tab=open', '#/suppliers'];

test.setTimeout(90_000); // une analyse complète par écran : long sur une machine d'intégration chargée

for (const scheme of ['light', 'dark']) {
  test.describe(`accessibilité (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test('connexion : dépôt, profil, PIN', async ({ page }) => {
      await seedDemo(page);
      await page.goto('./');
      await audit(page, 'depot');
      await page.locator('[data-action="login.depot"]').first().click();
      await audit(page, 'profil');
      await page.locator('[data-action="login.user"]').first().click();
      await audit(page, 'pin');
    });

    for (const [name, routes] of Object.entries(SCREENS)) {
      test(`écrans : ${name}`, async ({ page }) => {
        test.setTimeout(90_000);
        await loginDemo(page, { depot: 'Paris' });
        for (const hash of routes) {
          await go(page, hash);
          await page.waitForTimeout(250);
          await audit(page, hash);
        }
      });
    }

    test('réparation, fiche de montage, comptage : le détail et la fin du travail', async ({ page }) => {
      await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
      const data = await db(page), here = Object.values(data.depots).find((d) => d.name.includes('Paris')).id;
      const job = Object.values(data.jobs).find((j) => j.depotId === here && j.status === 'open'), kit = Object.values(data.kits)[0];
      for (const hash of [`#/job/${job.id}`, `#/kit/${kit.id}`]) { await go(page, hash); await page.waitForTimeout(250); await audit(page, hash); }
      await go(page, '#/count');
      await page.locator('[data-action="count.ok"]').first().click();
      await audit(page, 'comptage entamé');
    });

    test('administration : import vérifié puis fini, série d\'emplacements, compte', async ({ page }) => {
      await loginDemo(page, { depot: 'Paris' });
      await go(page, '#/admin?s=import');
      await page.locator('#imp-file').setInputFiles(fileURLToPath(new URL('../fixtures/stock-openpyxl.xlsx', import.meta.url)));
      await page.locator('#view details summary').first().click();
      await audit(page, 'import : vérification');
      await page.getByRole('button', { name: /^Importer \d+\spièces?$/ }).click();
      await expect(page.getByTestId('terminus')).toBeVisible();
      await audit(page, 'import : terminé');
      await go(page, '#/admin?s=locations');
      await page.locator('[data-action="adm.loc.series"]').click();
      await audit(page, 'série d\'emplacements');
      await page.locator('#serie-etagere').fill('E?');
      await audit(page, 'série impossible');
      await page.locator('#sheet [data-action="sheet.close"]').first().click();
      await go(page, '#/admin?s=users');
      await page.locator('[data-action="adm.user"][data-id=""]').click();
      await audit(page, 'nouveau compte');
    });

    test('atelier sans entrepôt central : achats, brouillon, fournisseurs, retard', async ({ page }) => {
      await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris', mutate: noCentral((d) => {
        const [late, part] = Object.values(d.orders).filter((o) => o.status === 'sent');
        late.sentAt = new Date(Date.now() - 60 * 86_400_000).toISOString();
        Object.assign(part, { status: 'partial' });
        part.lines[0].received = part.lines[0].qty;
        // Quatre ruptures chez un fournisseur connu, quatre sans fournisseur, aucune déjà commandée : la démonstration seule n'en a pas chaque jour
        const coming = new Set(Object.values(d.orders).filter((o) => ['sent', 'partial'].includes(o.status)).flatMap((o) => o.lines.map((l) => l.ean)));
        for (const [i, a] of Object.values(d.articles).filter((x) => !coming.has(x.ean)).slice(0, 8).entries()) {
          if (i < 4) a.supplierId = '';
          for (const stock of Object.values(d.stocks)) if (a.ean in stock) stock[a.ean] = 0;
        }
      }) });
      for (const hash of ['#/home', '#/purchases?tab=open', '#/purchases?tab=buy', '#/suppliers', '#/reports']) { await go(page, hash); await page.waitForTimeout(250); await audit(page, hash); }
      await page.goBack(); // fournisseurs
      await page.locator('[data-action="pu.supplier"]').nth(1).click();
      await audit(page, 'fiche fournisseur');
      await page.locator('#sheet [data-action="sheet.close"]').first().click();
      await go(page, '#/purchases?tab=buy');
      await page.locator('[data-action="pu.orphans"]').click();
      await audit(page, 'même fournisseur pour…');
      await page.locator('#sheet [data-action="sheet.close"]').first().click();
      await page.locator('[data-action="pu.create"]').first().click();
      await expect(page.locator('.po-line').first()).toBeVisible();
      await audit(page, 'brouillon');
      await go(page, '#/purchases?tab=open');
      await page.locator('.order-row').first().click();
      await audit(page, 'livraison en retard');
    });

    test('livraison interne : tout est pris, partie, contrôlée, rangée', async ({ page }) => {
      await loginDemo(page, { name: 'Karim Benali', pin: '2468', depot: 'Entrepôt', mutate(d) {
        const cen = Object.values(d.depots).find((x) => x.kind === 'central').id;
        for (const ean of Object.keys(d.articles)) d.stocks[cen][ean] = 500; // la préparation est complète
      } });
      await go(page, '#/orders');
      await page.locator('[data-action="orders.open"]').first().click();
      const now = page.getByTestId('check-now'), all = page.getByTestId('check-all');
      await expect(now).toBeVisible();
      while (!(await all.count())) {
        const ean = await now.getAttribute('data-ean');
        await page.getByTestId('check-ok').click();
        await expect(page.locator(`.check-row.is-done[data-ean="${ean}"]`)).toBeVisible();
        await page.waitForTimeout(400); // un second appui dans les 350 ms est ignoré : personne n'a encore vu la pièce suivante
      }
      await audit(page, 'tout est pris');
      await page.getByTestId('pick-ship').click();
      await expect(page.getByTestId('terminus')).toContainText('est partie');
      await audit(page, 'commande partie');

      await login(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
      const data = await db(page), here = Object.values(data.depots).find((x) => x.name.includes('Paris')).id;
      const order = Object.values(data.orders).find((o) => o.kind === 'internal' && o.status === 'shipped' && o.depotId === here && o.lines.length > 1);
      await go(page, `#/receive/${order.id}`);
      await expect(now).toBeVisible();
      await audit(page, 'réception');
      await page.locator('[data-action="check.all"]').click();
      await expect(all).toBeVisible();
      await audit(page, 'tout est contrôlé');
      await page.getByTestId('recv-validate').click();
      await expect(page.getByTestId('terminus')).toContainText('au stock');
      await audit(page, 'réception validée');
    });

    test('pièce reconnue par photo : recherche en cours, trouvée, inconnue, service en panne', async ({ page }) => {
      const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'POST, OPTIONS' };
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
      const answers = [
        { seen: 'Anneau en D doré', name: '', family: '', matches: [{ n: 1, confidence: 'high', why: 'même forme' }, { n: 2, confidence: 'medium', why: 'taille à vérifier' }, { n: 3, confidence: 'low', why: 'même teinte' }] },
        { seen: 'Mousqueton noir', name: 'Mousqueton noir', family: '', matches: [] },
      ];
      let free;
      const held = new Promise((ok) => { free = ok; });
      await page.route('https://api.anthropic.com/**', async (route) => {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        await held;
        const obj = answers.shift();
        return obj ? route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'application/json' }, body: JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(obj) }] }) }) : route.abort();
      });
      await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
      await page.evaluate(() => localStorage.setItem('mode_anthropic_api_key', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'));
      const shoot = () => page.locator('#photo-file').setInputFiles({ name: 'piece.png', mimeType: 'image/png', buffer: png });
      const title = page.locator('#view h2').first();
      await go(page, '#/photo');
      await expect(page.locator('.photo-drop')).toBeVisible();
      await audit(page, 'question');
      await shoot();
      await expect(page.locator('.photo-look')).toBeVisible();
      await audit(page, 'recherche en cours');
      free();
      await expect(title).toHaveText('Sans doute celle-ci');
      await audit(page, 'pièce trouvée');
      await shoot();
      await expect(title).toHaveText('Pas au catalogue');
      await audit(page, 'pas au catalogue');
      await shoot();
      await expect(page.locator('#photo-body [role=alert]')).toBeVisible();
      await audit(page, 'service en panne');
    });

    test('entrepôt central : préparation, achats, réception', async ({ page }) => {
      await loginDemo(page, { name: 'Karim Benali', pin: '2468', depot: 'Entrepôt' });
      for (const hash of CENTRAL) { await go(page, hash); await page.waitForTimeout(250); await audit(page, hash); }
      await go(page, '#/orders');
      await page.locator('[data-action="orders.open"]').first().click();
      await page.waitForTimeout(300);
      await audit(page, 'préparation');
      await go(page, '#/purchases?tab=open');
      await page.locator('.order-row').first().click();
      await audit(page, 'commande fournisseur');
      await page.locator('a[href^="#/preceive/"]').click();
      await page.waitForTimeout(300);
      await audit(page, 'réception fournisseur');
    });

    test('parcours magasinier : sortie au-delà du stock, historique de session, comptage d\'inventaire', async ({ page }) => {
      await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
      await go(page, '#/scan/out');
      await page.locator('#scan-q').fill('bandouliere');
      await page.locator('#scan-suggest .row').first().click();
      await page.locator('[name=qty]').fill('9999');
      await expect(page.locator('#scan-over')).toBeVisible();
      await audit(page, 'sortie au-delà du stock');
      await page.locator('[name=qty]').fill('1');
      await page.locator('.scan-card__go').click();
      await expect(page.locator('.recap')).toBeVisible();
      await audit(page, 'récapitulatif de session');
      await page.locator('.recap').getByRole('button', { name: 'Voir', exact: true }).click();
      await audit(page, 'historique de session');
      await page.locator('#sheet [data-action="sheet.close"]').first().click();
      await go(page, '#/inventory');
      await page.locator('[data-action="inv.start"]').click();
      await audit(page, 'comptage d\'inventaire');
      for (const digit of ['9', '+', '3']) await page.locator(`.numpad [data-digit="${digit}"]`).click();
      await page.locator('[data-action="inv.next"]').click();
      await go(page, '#/home');
      await go(page, '#/inventory');
      await audit(page, 'inventaire en cours');
      await page.locator('[data-action="inv.resume"]').click();
      await page.locator('[data-action="inv.stop"]').click();
      await audit(page, 'résultat d\'inventaire');
    });

    test('grand écran : rail, fiche à côté, préparation, menu', async ({ page }) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1280, height: 800 });
      await loginDemo(page, { depot: 'Paris' });
      for (const hash of ['#/home', '#/search?q=bouton', '#/scan/out', '#/count', '#/dashboard', '#/plan', '#/journal', '#/admin?s=users']) { await go(page, hash); await page.waitForTimeout(250); await audit(page, `${hash} (1280)`); }
      await go(page, '#/articles');
      await page.locator('#articles-list .row').nth(1).click();
      await audit(page, 'fiche à côté');
      await page.keyboard.press('Escape');
      await page.locator('.rail__me').click();
      await audit(page, 'menu sur le rail');
      await page.keyboard.press('Escape');
      await go(page, '#/inventory');
      await page.locator('[data-action="inv.start"]').click();
      await audit(page, 'inventaire en deux colonnes');
    });

    test('connexion d\'un grand site : filtre des profils', async ({ page }) => {
      await seedDemo(page, (d) => {
        const paris = Object.values(d.depots).find((x) => x.name.includes('Paris'));
        for (let i = 0; i < 8; i++) { const id = `usera11y${String(i).padStart(4, '0')}`; d.users[id] = { id, name: `Personne ${i}`, role: 'operator', depotId: paris.id, pin: null }; }
      });
      await page.goto('./');
      await page.locator('[data-action="login.depot"]', { hasText: 'Paris' }).click();
      await page.getByRole('searchbox', { name: 'Rechercher votre nom' }).fill('zzz');
      await audit(page, 'filtre des profils');
    });

    test('feuille article, menu et dialogues', async ({ page }) => {
      await loginDemo(page);
      await go(page, '#/articles');
      await page.locator('#articles-list .row').first().click();
      await audit(page, 'feuille article');
      await page.getByRole('button', { name: 'Fiche', exact: true }).click();
      await audit(page, 'feuille fiche');
      await page.locator('#sheet [data-action="sheet.close"]').first().click();
      await page.locator('[data-action="menu.open"]').first().click();
      await audit(page, 'menu');
      await page.locator('[data-action="menu.printer"]').click();
      await audit(page, 'imprimante');
    });
  });
}

// Grands écrans : le rail remplace la barre du bas (≥ 1024 px) ; la fiche s'ouvre à côté de la liste (≥ 1280 px) ou
// par-dessus, à droite (entre les deux) ; clavier, choix du dépôt, fenêtre redimensionnée.
import { test, expect, loginDemo, go, db, toastText, paris } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const ADMIN = { depot: 'Paris' };
const LARGE = { width: 1280, height: 800 }, TABLET = { width: 1024, height: 768 }, PHONE = { width: 390, height: 844 };
const station = (page) => page.locator('.rail__stop[aria-current="page"] .rail__label');
const rows = (page) => page.locator('#articles-list .row');
const nameOf = (row) => row.locator('.row__title').evaluate((el) => el.firstChild.textContent.trim());
const title = (page) => page.locator('#sheet .sheet__title');
const beside = (page) => page.locator('#sheet').evaluate((d) => d.open && !d.matches(':modal'));
const over = (page) => page.locator('#sheet').evaluate((d) => d.open && d.matches(':modal'));

test.describe('ordinateur', () => {
  test.use({ viewport: LARGE, hasTouch: false });

  test('le rail remplace la barre du bas et dit où l\'on est', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await expect(page.locator('#rail')).toBeVisible();
    await expect(page.locator('.tabbar')).toBeHidden();
    await expect(station(page)).toHaveText('Accueil');
    await expect(page.locator('.rail__site')).toContainText('Atelier Paris');
    await page.locator('.rail').getByRole('link', { name: /^Réparations/ }).click();
    await expect(page.locator('#topbar-title')).toHaveText('Réparations');
    await expect(station(page)).toHaveText('Réparations');
    // Un écran de travail dépend d'une station : le détail d'une réparation reste sur « Réparations »
    await page.locator('#view a[href^="#/job/"]').first().click();
    await expect(page).toHaveURL(/#\/job\//);
    await expect(station(page)).toHaveText('Réparations');
    // Une seule station à la fois, y compris pour les trois sens du scan
    await go(page, '#/scan/out');
    await expect(station(page)).toHaveText('Sortie de stock');
    await expect(page.locator('.rail [aria-current]')).toHaveCount(1);
    await go(page, '#/scan/transfer');
    await expect(page.locator('.rail__scan')).toHaveAttribute('aria-current', 'page');
    // Le menu de la personne ne répète pas les écrans déjà dans le rail
    await page.locator('.rail__me').click();
    await expect(page.locator('#drawer')).toBeVisible();
    await expect(page.locator('#drawer a[href="#/articles"]')).toHaveCount(0);
    await expect(page.locator('#drawer').getByRole('button', { name: 'Se déconnecter' })).toBeVisible();
  });

  test('le nombre de choses à traiter suit le travail', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    const badge = page.locator('.rail__stop', { hasText: 'Comptage du jour' }).locator('.rail__badge');
    const before = parseInt(await badge.innerText(), 10);
    expect(before).toBeGreaterThan(1);
    await go(page, '#/count');
    await page.locator('[data-action="count.ok"]').first().click();
    await expect.poll(async () => parseInt(await badge.innerText(), 10)).toBe(before - 1);
  });

  test('une fiche ouverte à côté laisse la liste utilisable et garde l\'onglet', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await go(page, '#/articles');
    const [first, second, third] = [await nameOf(rows(page).nth(0)), await nameOf(rows(page).nth(1)), await nameOf(rows(page).nth(2))];
    await rows(page).nth(0).click();
    await expect(title(page)).toHaveText(first);
    expect(await beside(page)).toBe(true);
    await expect(rows(page).nth(0)).toHaveAttribute('aria-current', 'true');
    // La liste n'est ni couverte ni bloquée : la pièce suivante remplace la fiche, sur le même onglet
    await page.locator('#sheet [data-action="art.tab"][data-value="locs"]').click();
    await rows(page).nth(1).click();
    await expect(title(page)).toHaveText(second);
    await expect(page.locator('#sheet [data-action="art.tab"][data-value="locs"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(rows(page).nth(1)).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('#view [aria-current="true"]')).toHaveCount(1);
    // Flèches du clavier
    await page.keyboard.press('ArrowDown');
    await expect(title(page)).toHaveText(third);
    await expect(rows(page).nth(2)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(title(page)).toHaveText(second);
    // Chercher dans la liste ne ferme rien, et les flèches y restent celles du texte
    await page.locator('#view input[type="search"]').fill('bou');
    await page.keyboard.press('ArrowDown');
    await expect(title(page)).toHaveText(second);
    await page.keyboard.press('Escape');
    await expect(page.locator('#sheet')).toBeHidden();
    await expect(page.locator('body')).not.toHaveClass(/has-panel/);
    await expect(page.locator('#view [aria-current="true"]')).toHaveCount(0);
  });

  test('la fiche à côté ne prend pas de place dans l\'historique', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await go(page, '#/articles');
    for (const i of [0, 1, 2]) await rows(page).nth(i).click();
    await page.goBack();
    await expect(page).toHaveURL(/#\/home/);
    await expect(page.locator('#sheet')).toBeHidden();
    await expect(page.locator('body')).not.toHaveClass(/has-panel/);
    await expect(station(page)).toHaveText('Accueil');
  });

  test('un comptage fait depuis la fiche met à jour la fiche et la liste', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await go(page, '#/articles');
    const row = rows(page).nth(0), qty = parseInt(await row.locator('.row__qty').innerText(), 10);
    await row.click();
    await page.locator('#sheet [data-action="art.count"]').click();
    await page.locator('#modal .count-field, #modal input').first().fill(String(qty + 3));
    await page.locator('#modal [data-action="counter.ok"]').click();
    await expect(page.locator('#modal')).toBeHidden();
    await expect(row.locator('.row__qty')).toHaveText(String(qty + 3));
    await expect(page.locator('#sheet .art-head, #sheet .sheet__body').first()).toContainText(String(qty + 3));
    expect(await beside(page)).toBe(true);
  });

  test('administrateur : le dépôt se choisit dans le rail, pas dans chaque écran', async ({ page }) => {
    await loginDemo(page, ADMIN);
    await go(page, '#/plan');
    await expect(page.locator('#view select[data-change="site.set"]')).toHaveCount(0);
    await page.locator('.rail__sites').selectOption({ label: 'Atelier Lyon – Sellerie' });
    await expect(page.locator('.rail__place').first()).toContainText('Atelier Lyon');
    await expect(page).toHaveURL(/#\/plan/);
    await expect(page.locator('.page-head__sub')).toContainText('Lyon');
  });

  test('« / » ouvre la recherche dans la barre du haut, Échap en sort', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await go(page, '#/articles');
    const bar = await page.locator('.topbar__search').boundingBox();
    await page.keyboard.press('/');
    await expect(page.locator('#find-q')).toBeFocused();
    const field = await page.locator('.finder__bar').boundingBox();
    expect(Math.abs(field.x - bar.x)).toBeLessThan(2); // le champ s'agrandit sur place
    expect(Math.abs(field.y - bar.y)).toBeLessThan(6);
    await page.keyboard.type('bouton');
    await expect(page.locator('#view .row').first()).toBeVisible();
  });

  test('un message ne couvre pas l\'action principale', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await go(page, '#/order');
    await page.locator('[data-action="cart.addall"]').click();
    await expect(toastText(page)).toBeVisible();
    const [toast, go1] = [await page.locator('.toast').last().boundingBox(), await page.getByTestId('cart-submit').boundingBox()];
    const apart = toast.x >= go1.x + go1.width || toast.x + toast.width <= go1.x || toast.y >= go1.y + go1.height || toast.y + toast.height <= go1.y;
    expect(apart, `message ${JSON.stringify(toast)}, bouton ${JSON.stringify(go1)}`).toBe(true);
  });

  test('fenêtre redimensionnée : la fiche change de place, la saisie en cours reste', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await go(page, '#/articles');
    await rows(page).nth(0).click();
    await page.locator('#sheet [data-action="art.tab"][data-value="form"]').click();
    const note = page.locator('#sheet [name="note"]');
    await note.fill('Coller à froid');
    await page.setViewportSize(TABLET);
    await expect.poll(() => over(page)).toBe(true);
    await expect(note).toHaveValue('Coller à froid');
    await expect(page.locator('body')).not.toHaveClass(/has-panel/);
    await page.setViewportSize(PHONE);
    await expect(page.locator('#rail')).toBeHidden();
    await expect.poll(() => over(page)).toBe(true);
    await expect(note).toHaveValue('Coller à froid');
    await page.setViewportSize(LARGE);
    await expect.poll(() => beside(page)).toBe(true);
    await expect(note).toHaveValue('Coller à froid');
    await page.locator('#sheet [data-action="art.save"], #sheet form[data-submit="art.save"] button[type="submit"]').first().click();
    await expect(toastText(page)).toContainText('Pièce enregistrée');
    const saved = await db(page);
    expect(Object.values(saved.articles).filter((a) => a.note === 'Coller à froid')).toHaveLength(1);
    await page.locator('#sheet [data-action="sheet.close"]').click();
    await expect(page.locator('#sheet')).toBeHidden();
    await expect(page).toHaveURL(/#\/articles/); // l'entrée d'historique prise en passant par le téléphone est rendue
    await page.goBack();
    await expect(page).toHaveURL(/#\/home/);
  });

  test('préparation : la pièce du moment à gauche, la suite à droite', async ({ page }) => {
    await loginDemo(page, { name: 'Karim Benali', pin: '2468', depot: 'Entrepôt' });
    const data = await db(page);
    const o = Object.values(data.orders).filter((x) => x.kind === 'internal' && x.status === 'submitted').sort((a, b) => b.lines.length - a.lines.length)[0];
    await go(page, `#/pick/${o.id}`);
    const [now, next, ship] = [await page.getByTestId('check-now').boundingBox(), await page.locator('.tour__lists').boundingBox(), await page.getByTestId('pick-ship').boundingBox()];
    expect(next.x).toBeGreaterThanOrEqual(now.x + now.width);
    expect(ship.x).toBeLessThan(next.x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });
});

test.describe('tablette couchée', () => {
  test.use({ viewport: TABLET });

  test('la fiche couvre la liste à droite ; « Retour » la ferme sans quitter l\'écran', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await expect(page.locator('#rail')).toBeVisible();
    await go(page, '#/articles');
    await rows(page).nth(1).click();
    expect(await over(page)).toBe(true);
    const box = await page.locator('#sheet').boundingBox();
    expect(Math.round(box.x + box.width)).toBe(TABLET.width);
    expect(Math.round(box.height)).toBe(TABLET.height);
    await page.goBack();
    await expect(page.locator('#sheet')).toBeHidden();
    await expect(page).toHaveURL(/#\/articles/);
  });
});

/** Aucun écran ne déborde en largeur, à aucune des tailles où la mise en page change. */
for (const [name, size] of [['1024', TABLET], ['1280', LARGE], ['1920', { width: 1920, height: 1080 }]]) {
  test(`aucun écran ne déborde à ${name} px`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(size);
    await loginDemo(page, ADMIN);
    const data = await db(page), here = paris(data);
    const job = Object.values(data.jobs).find((j) => j.depotId === here && j.status === 'open').id, kit = Object.keys(data.kits)[0];
    const wide = [];
    for (const hash of ['#/home', '#/search?q=bouton', '#/articles', '#/plan', '#/transfers', '#/scan/in', '#/scan/transfer', '#/photo', '#/labels', '#/jobs', `#/job/${job}`, '#/kits', `#/kit/${kit}`, '#/count', '#/inventory', '#/orders', '#/order', '#/levels', '#/journal', '#/dashboard', '#/reports', '#/admin', '#/admin?s=users', '#/admin?s=depots', '#/admin?s=locations', '#/admin?s=import', '#/admin?s=export', '#/admin?s=settings', '#/admin?s=data']) {
      await go(page, hash);
      await page.waitForTimeout(120);
      const over = await page.evaluate(() => {
        const edge = document.documentElement.clientWidth, inside = document.querySelector('.stage').getBoundingClientRect().left;
        const out = document.documentElement.scrollWidth > edge ? ['la page'] : [];
        for (const el of document.querySelectorAll('#view :is(h1, h2, h3, button, a, input, select, .row, .card, .kpi, .tile)')) {
          const r = el.getBoundingClientRect();
          if (r.width && (r.right > edge + 1 || r.left < inside - 1) && !el.closest('.chips, .seg, .plan-scroll, .rack__scroll, [data-scroll-x], .sr-only')) out.push(`${el.tagName}.${el.className}`.slice(0, 80));
        }
        return out.slice(0, 4);
      });
      if (over.length) wide.push(`${hash} : ${over.join(', ')}`);
    }
    expect(wide).toEqual([]);
  });
}

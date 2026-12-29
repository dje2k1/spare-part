// Inventaire guidé : choix de ce qu'on compte, comptage au pavé, écarts, signature, PIN d'un responsable, brouillon qui
// survit au rechargement, mouvements enregistrés pendant le comptage.
import { test, expect, loginDemo, login, db, go, toastText, typePin, scribble, paris } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const digits = (page, text) => [...text].reduce((p, c) => p.then(() => page.locator(`.numpad [data-digit="${c}"]`).click()), Promise.resolve());
const next = (page) => page.locator('[data-action="inv.next"]').click();
const count = (page) => page.getByTestId('inv-progress');

/** Trois pièces exactement sous leur seuil à Paris : stock 1, 2 et 3, quel que soit le jour de la démonstration. */
function threeLow(d) {
  const here = paris(d);
  for (const ean of Object.keys(d.stocks[here])) if (d.stocks[here][ean] < 100) { d.stocks[here][ean] = 100; (d.levels[here] ??= {})[ean] = { min: 5, max: 200 }; }
  Object.keys(d.stocks[here]).slice(0, 3).forEach((ean, i) => { d.stocks[here][ean] = i + 1; d.levels[here][ean] = { min: 5, max: 200 }; });
}

async function start(page, { blind = true } = {}) {
  await go(page, '#/inventory');
  await page.locator('[name=scope][value=low]').check();
  if (!blind) await page.locator('[data-change="inv.blind"]').uncheck();
  await page.getByRole('button', { name: 'Compter 3 pièces' }).click();
  await expect(page.locator('#inv-qty')).toBeVisible();
}
const shownEan = (page) => page.getByTestId('inv-now').getAttribute('data-ean');

test.describe('inventaire guidé', () => {
  test.beforeEach(async ({ page }) => { await loginDemo(page, { ...SOPHIE, mutate: threeLow }); });

  test('parcours complet au pavé : comptage → écarts → signature → PIN → stock corrigé, procès-verbal', async ({ page }) => {
    await page.evaluate(() => { window.print = () => { window.__printed = document.querySelector('#print-root').innerText; }; });
    await start(page);
    await expect(count(page)).toHaveText('0 / 3');
    const real = {};
    for (const [typed, value] of [['50+50+12', 112], ['0', 0], ['7', 7]]) {
      const ean = await shownEan(page);
      await digits(page, typed);
      if (typed.includes('+')) await expect(page.locator('.qty__sum')).toHaveText('= 112');
      real[ean] = value;
      await next(page);
      await expect(page.getByTestId('inv-now').and(page.locator(`[data-ean="${ean}"]`))).toHaveCount(0);
    }
    await expect(page.getByTestId('inv-gaps').locator('.row')).toHaveCount(3);
    const before = await db(page);
    await page.locator('[data-action="inv.validate"]').click();
    await expect(toastText(page)).toContainText('Signez');
    await scribble(page, '#sig');
    await page.locator('[data-action="inv.validate"]').click();
    await typePin(page, '9999');
    await expect(page.locator('#modal')).toContainText(/incorrect/i);
    await typePin(page, '2345');
    await expect(page.locator('#view')).toContainText('Inventaire validé');
    await expect(page.locator('#view')).toContainText('3 corrections enregistrées. Validé par Sophie Martin.');

    const after = await db(page), here = paris(after);
    for (const [ean, n] of Object.entries(real)) expect(after.stocks[here][ean]).toBe(n);
    const entry = after.audit.find((e) => e.type === 'inv' && /nventaire/.test(e.action) && e.meta?.sig);
    expect(entry?.meta.sig).toMatch(/^data:image\/png;base64,/);
    expect(after.history.filter((h) => h.type === 'inv').length).toBe(before.history.filter((h) => h.type === 'inv').length + 3);
    expect(await page.evaluate(() => localStorage.getItem('mode_inventory_draft'))).toBeNull();
    // Le procès-verbal porte les écarts, le nom et la signature
    await page.locator('[data-action="inv.print"]').click();
    await expect.poll(() => page.evaluate(() => window.__printed ?? '')).toContain('Validé par Sophie Martin');
    await expect(page.locator('#print-root tbody tr')).toHaveCount(3);
    await expect(page.locator('#print-root .print-signed img')).toHaveAttribute('src', /^data:image\/png/);
  });

  test('stock affiché : un appui dit que c\'est juste ; une sortie enregistrée avant la validation n\'est pas effacée', async ({ page }) => {
    await start(page, { blind: false });
    const first = await shownEan(page), here = paris(await db(page));
    const had = (await db(page)).stocks[here][first];
    await expect(page.locator('#inv-go')).toHaveText(`${had}, c'est juste`);
    // Trois de plus que prévu sur la première, les deux autres sont justes
    await digits(page, String(had + 3));
    await expect(page.locator('.qty__sum')).toContainText('+3');
    await next(page);
    for (let i = 0; i < 2; i++) { await expect(page.locator('#inv-go')).toContainText('c\'est juste'); await next(page); }
    await expect(page.getByTestId('inv-gaps').locator('.row')).toHaveCount(1);
    // Pendant ce temps, une pièce sort de l'atelier
    await go(page, `#/scan/out?ean=${first}`);
    await page.locator('.scan-card__go').click();
    await expect.poll(async () => (await db(page)).stocks[here][first]).toBe(had - 1);
    await page.goBack();
    await expect(page.locator('#view')).toContainText('Écarts constatés'); // « Retour » ramène là où l'on en était
    await scribble(page, '#sig');
    await page.locator('[data-action="inv.validate"]').click();
    await typePin(page, '2345');
    await expect(page.locator('#view')).toContainText('Une pièce a bougé depuis le comptage');
    expect((await db(page)).stocks[here][first]).toBe(had - 1 + 3);
  });

  test('le brouillon survit au rechargement, l\'accueil le rappelle, il se reprend ou s\'abandonne', async ({ page }) => {
    await start(page);
    await digits(page, '7');
    await next(page);
    await digits(page, '42'); // tapé, pas encore validé : gardé aussi
    await go(page, '#/home');
    await expect(page.locator('.today')).toContainText('Inventaire en cours');
    await login(page, SOPHIE); // un rechargement ramène à la connexion : la session n'est jamais conservée
    await expect(page.locator('.today')).toContainText('2 pièces comptées sur 3');
    await page.locator('.today__item', { hasText: 'Inventaire en cours' }).click();
    await expect(page.getByTestId('inv-draft')).toContainText('2 / 3');
    await page.locator('[data-action="inv.resume"]').click();
    await expect(page.locator('#inv-qty')).toHaveValue('42');
    await expect(count(page)).toHaveText('2 / 3');
    await go(page, '#/home');
    await go(page, '#/inventory');
    await page.locator('[data-action="inv.discard"]').click();
    await page.locator('#modal .btn--danger').click();
    await expect(page.getByTestId('inv-draft')).toHaveCount(0);
    await expect(page.locator('[name=scope]').first()).toBeVisible();
  });

  test('sans quantité on n\'avance pas ; une pièce passée se retrouve au résultat ; un écart se recompte', async ({ page }) => {
    await start(page);
    await next(page);
    await expect(toastText(page)).toContainText('Combien y en a-t-il');
    const skipped = await shownEan(page);
    await page.locator('[data-action="inv.skip"]').click();
    await expect(count(page)).toHaveText('0 / 3');
    for (let i = 0; i < 2; i++) { const ean = await shownEan(page); await digits(page, '9'); await next(page); await expect(page.locator(`[data-testid="inv-now"][data-ean="${ean}"]`)).toHaveCount(0); }
    // Recompter un écart : retour direct au résultat, qui n'en parle plus
    const gaps = page.getByTestId('inv-gaps').locator('.row');
    await expect(gaps).toHaveCount(2);
    const ean = await gaps.first().getAttribute('data-ean'), here = paris(await db(page));
    const stock = (await db(page)).stocks[here][ean];
    await gaps.first().click();
    await expect(page.locator('#inv-qty')).toHaveValue('9');
    await digits(page, String(stock)); // le premier chiffre remplace l'ancienne quantité
    await expect(page.locator('#inv-qty')).toHaveValue(String(stock));
    await next(page);
    await expect(gaps).toHaveCount(1);
    await page.locator('[data-action="inv.rest"]').click();
    expect(await shownEan(page)).toBe(skipped);
  });

  test('quelques racks : on ne compte que là, dans l\'ordre des emplacements', async ({ page }) => {
    const d = await db(page), here = paris(d);
    await go(page, '#/inventory');
    await page.locator('[name=scope][value=rack]').check();
    await expect(page.getByRole('button', { name: 'Choisissez un rack' })).toBeDisabled();
    await page.locator('[data-action="inv.rack"]').last().click();
    const rack = await page.locator('[data-action="inv.rack"]').last().getAttribute('data-value');
    const inRack = Object.values(d.articles).filter((a) => (a.locations?.[here] ?? []).some((id) => d.locations[id]?.rack === rack)).length;
    await page.locator('[data-action="inv.start"]').click();
    await expect(count(page)).toHaveText(`0 / ${inRack}`);
    await expect(page.locator('.plaque')).toHaveText(new RegExp(`^${rack}-`));
  });
});

test('tablette partagée : verrouillé en plein comptage, on reprend à la même pièce ; une autre personne compte sans rien effacer', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-10-10T09:00:00Z') });
  await loginDemo(page, { ...SOPHIE, mutate: threeLow });
  const lock = async () => { await page.clock.fastForward('16:00'); await page.clock.runFor(6000); await expect(page.locator('#login')).toContainText('inactivité'); };
  await start(page);
  await digits(page, '41');
  await next(page);
  await expect(count(page)).toHaveText('1 / 3');
  const second = await shownEan(page);
  await digits(page, '42'); // écrit, pas encore validé
  await lock();
  await login(page, { ...SOPHIE, stay: true });
  await expect(page.getByTestId('inv-now')).toHaveAttribute('data-ean', second);
  await expect(page.locator('#inv-qty')).toHaveValue('42');
  await lock();
  await login(page, { depot: 'Paris', stay: true }); // l'administrateur commence le sien
  await start(page);
  await expect(count(page)).toHaveText('0 / 3');
  await lock();
  await login(page, { ...SOPHIE, stay: true });
  await go(page, '#/inventory');
  await expect(page.locator('.inv__draft')).toContainText('2 / 3');
  await page.locator('[data-action="inv.resume"]').click();
  await expect(count(page)).toHaveText('2 / 3');
});

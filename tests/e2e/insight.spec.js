// Journal par jour et tableau de bord : lire, annuler, agir depuis les chiffres.
import { test, expect, loginDemo, db, go, toastText, wedge } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
const paris = (d) => Object.values(d.depots).find((x) => x.code === 'DEP-01').id;

test('journal : une sortie groupée est une ligne qui se déplie ; elle s\'annule là, une seule fois', async ({ page }) => {
  await loginDemo(page, JULIE);
  const before = await db(page);
  const [a, b] = Object.keys(before.articles).sort((x, y) => before.stocks[paris(before)][y] - before.stocks[paris(before)][x]);
  await go(page, '#/scan/out');
  await page.locator('[data-action="scan.lot"]').click();
  await wedge(page, a);
  await wedge(page, b);
  await page.getByTestId('lot-go').click();
  await expect(toastText(page).last()).toContainText('2 références');
  await go(page, '#/journal');
  await expect(page.locator('.day__name').first()).toHaveText('Aujourd\'hui');
  const entry = page.locator('.day').first().locator('.fold').first();
  await expect(entry.locator('summary')).toContainText('2 références');
  await entry.locator('summary').click();
  await expect(entry.locator('.sublines li')).toHaveCount(2);
  await entry.getByRole('button', { name: 'Annuler' }).click();
  await expect(toastText(page).last()).toContainText('le stock est rétabli');
  await expect(page.locator('.fold .is-undone').first()).toBeVisible();
  await expect(page.locator('.fold', { has: page.locator('.is-undone') }).first().getByRole('button', { name: 'Annuler' })).toHaveCount(0);
  const now = await db(page);
  for (const ean of [a, b]) expect(now.stocks[paris(now)][ean]).toBe(before.stocks[paris(before)][ean]);
});

test('journal : les réparations ont leur filtre, un magasinier ne peut pas annuler le geste d\'un autre', async ({ page }) => {
  await loginDemo(page, JULIE);
  await go(page, '#/journal');
  const others = page.locator('#journal-list .list > *', { hasText: 'Sophie Martin' });
  expect(await others.count()).toBeGreaterThan(0);
  await expect(others.getByRole('button', { name: 'Annuler' })).toHaveCount(0);
  const jobs = page.locator('[data-action="journal.type"][data-value="job"]');
  await jobs.click();
  await expect(jobs).toHaveAttribute('aria-pressed', 'true'); // l'écran se met à jour juste après l'appui
  const metas = await page.locator('#journal-list .row__meta').allTextContents();
  expect(metas.length).toBeGreaterThan(0);
  for (const m of metas) expect(m).toMatch(/SAV-|VITRINE|n° \d/);
});

test('tableau de bord : la courbe se lit au clavier et à la souris, les chiffres exacts sont à un appui', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/dashboard');
  const plot = page.locator('[data-readout="dash.stock"]');
  await plot.focus();
  await page.keyboard.press('Home');
  await expect(plot).toHaveAttribute('aria-valuenow', '1');
  await expect(plot.locator('.read__tip')).toContainText(/pièces?/);
  await page.keyboard.press('ArrowRight');
  await expect(plot).toHaveAttribute('aria-valuetext', /sur la veille/);
  await page.keyboard.press('Escape');
  await expect(plot.locator('.read__tip')).toHaveCount(0);

  const flow = page.locator('[data-readout="dash.flow"]');
  await flow.scrollIntoViewIfNeeded();
  const box = await flow.locator('.plot__area').boundingBox();
  await page.mouse.move(box.x + box.width - 3, box.y + box.height / 2);
  await expect(flow.locator('.read__tip')).toContainText('Aujourd\'hui');
  const today = await flow.getAttribute('aria-valuetext');
  await page.mouse.move(5, 5);
  await expect(flow.locator('.read__tip')).toHaveCount(0);

  const card = page.getByTestId('dash-flow');
  await card.getByRole('button', { name: /tableau des chiffres/ }).click();
  await expect(card.locator('tbody tr')).toHaveCount(30);
  const [ins, outs] = await card.locator('tbody tr').first().locator('td').allTextContents();
  expect(today.replace(/\s/g, ' ')).toContain(`${ins.replace(/\s/g, ' ')} entrée`);
  expect(today.replace(/\s/g, ' ')).toContain(`${outs.replace(/\s/g, ' ')} sortie`);
});

test('tableau de bord : commander une rupture annoncée, ouvrir une classe, suivre le stock qui dort', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/dashboard');
  const soon = page.getByTestId('dash-soon');
  const first = soon.locator('li').filter({ has: page.locator('[data-action="dash.order"]') }).first();
  const ean = await first.locator('[data-action="dash.order"]').getAttribute('data-ean');
  await first.locator('[data-action="dash.order"]').click();
  await expect(toastText(page).last()).toContainText('au panier');
  await expect(soon.locator(`li[data-key="${ean}"]`)).toContainText('au panier');
  const d = await db(page);
  const draft = Object.values(d.orders).find((o) => o.kind === 'internal' && o.status === 'draft' && o.depotId === paris(d));
  expect(draft.lines.find((l) => l.ean === ean).qty).toBeGreaterThan(0);

  await page.locator('[data-action="dash.class"][data-value="A"]').click();
  await expect(page.locator('#sheet .sheet__title')).toContainText('Les plus consommées');
  expect(await page.locator('#sheet .row').count()).toBeGreaterThan(1);
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
  await expect(page.getByTestId('dash-asleep')).toContainText('sans aucun mouvement depuis six mois');
});

test('tableau de bord : une longue classe s\'ouvre par nom, et la suite arrive en faisant défiler', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate(d) {
    const base = Object.values(d.articles)[0];
    for (let k = 0; k < 90; k++) {
      const ean = `29${String(k).padStart(11, '0')}`;
      d.articles[ean] = { ...base, ean, ref: '', name: `Zeste ${(k * 37) % 90}` }; // rangées dans le désordre
      d.stocks[paris(d)][ean] = 3;
    }
  } });
  await go(page, '#/dashboard');
  await page.locator('[data-action="dash.class"][data-value="D"]').click();
  const rows = page.locator('#sheet .list [data-ean]');
  await expect(rows).toHaveCount(60);
  await page.locator('#sheet [data-more]').scrollIntoViewIfNeeded();
  await expect(page.locator('#sheet [data-more]')).toHaveCount(0);
  const { articles } = await db(page), names = await rows.evaluateAll((list) => list.map((x) => x.dataset.ean)).then((eans) => eans.map((e) => articles[e].name));
  expect(names.length).toBeGreaterThanOrEqual(90);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, 'fr', { numeric: true })));
});

test('tableau de bord (administration) : toucher un dépôt affiche ses chiffres', async ({ page }) => {
  await loginDemo(page, { name: 'Administrateur', pin: '1234', depot: 'Paris' });
  await go(page, '#/dashboard');
  await page.getByTestId('dash-depots').getByRole('button', { name: /Lyon/ }).click();
  await expect(page.locator('.page-head__sub')).toContainText('Lyon');
  await expect(page.locator('#depot-chip')).toContainText('DEP-02');
});

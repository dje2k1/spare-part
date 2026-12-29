// Réparations et fiches de montage : réserver, prélever, remplacer, terminer — et revenir en arrière.
import { test, expect, loginDemo, db, go, toastText, wedge, paris } from './helpers.js';

const CUIR = '3700089690013', NOIR = '5706998051004', CAMEL = '5706998051011', BEIGE = '5706998051028', CORNE = '4006381333924', NACRE = '4006381333917';
const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' }, JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
const JOB = 'jobtest0000001';
/** Aucune réparation en cours, un stock connu ; `lines` : pièces prévues d'un dossier déjà ouvert. */
const calm = (stock = {}, lines = null) => (d) => {
  for (const [id, j] of Object.entries(d.jobs)) if (j.status === 'open') delete d.jobs[id];
  Object.assign(d.stocks[paris(d)], { [CUIR]: 12, [NOIR]: 20, [CORNE]: 9, [NACRE]: 9, ...stock });
  if (lines) d.jobs[JOB] = { id: JOB, no: 900, depotId: paris(d), status: 'open', ref: 'SAV-9001', title: 'Cabas, zip à changer', note: '', createdAt: new Date().toISOString(), createdBy: 'Sophie Martin',
    lines: lines.map(([ean, qty]) => ({ ean, name: d.articles[ean].name, qty, used: 0 })) };
};
const state = async (page) => { const d = await db(page); return { stock: (ean) => d.stocks[paris(d)][ean], job: (ref = 'SAV-9001') => Object.values(d.jobs).find((j) => j.ref === ref), db: d }; };
const line = (page, name) => page.locator('.job-line', { hasText: name });

test('un dossier de bout en bout : ouvrir, réserver, scanner, tout prélever et terminer ; « Annuler » rouvre et rend les pièces', async ({ page }) => {
  await loginDemo(page, { ...JULIE, mutate: calm() });
  await go(page, '#/jobs', /Réparations/);
  await page.getByTestId('job-new').click();
  await page.getByTestId('job-save').click();
  await expect(page.locator('#job-form [data-err]')).toContainText('Indiquez un numéro de dossier');
  await page.getByLabel('N° de dossier').fill('SAV-9001');
  await page.getByLabel('Objet').fill('Cabas, zip à changer');
  await page.getByTestId('job-save').click();
  await expect(page).toHaveURL(/#\/job\//);

  // Chercher ajoute à la liste (et réserve) ; scanner prélève
  await page.locator('#job-q').fill('cuir naturel');
  await page.locator('#job-results .row').first().click();
  await expect(line(page, 'Bandoulière cuir naturel')).toContainText('0 sur 1 · stock 12');
  await page.locator('#job-q').blur();
  await wedge(page, NOIR);
  await expect(line(page, 'Zip YKK 20cm')).toContainText('1 prélevée · non prévue · stock 19');
  let s = await state(page);
  expect([s.stock(CUIR), s.stock(NOIR)]).toEqual([12, 19]);

  await page.getByTestId('job-all-close').click();
  await expect(page).toHaveURL(/#\/jobs/);
  await expect(toastText(page)).toContainText('SAV-9001 terminée · 1 × Bandoulière cuir naturel 120cm prélevée');
  s = await state(page);
  expect([s.stock(CUIR), s.job().status]).toEqual([11, 'done']);
  await page.locator('.toast__action', { hasText: 'Annuler' }).last().click();
  await expect.poll(async () => { const x = await state(page); return [x.stock(CUIR), x.job().status]; }).toEqual([12, 'open']);
  await expect(page.locator('.row', { hasText: 'SAV-9001' })).toContainText('Prête');
});

test('pièce manquante : une équivalente la remplace, ou elle se commande ; la suite se prélève quand même', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate: calm({ [CAMEL]: 0, [BEIGE]: 5, [CORNE]: 1 }, [[CAMEL, 1], [CORNE, 3], [NACRE, 2]]) });
  await go(page, '#/job/' + JOB);
  await expect(line(page, 'Zip YKK 30cm')).toContainText('Il en manque 1');
  await expect(line(page, 'Bouton corne')).toContainText('Il en manque 2');
  await line(page, 'Zip YKK 30cm').getByRole('button', { name: /Remplacer par Zip invisible 40cm/ }).click();
  await expect(line(page, 'Zip invisible 40cm')).toContainText('1 sur 1 · stock 4');
  await expect(line(page, 'Zip YKK 30cm')).toHaveCount(0);

  await page.getByRole('button', { name: 'Commander', exact: true }).click();
  await expect.poll(async () => { const { db: d } = await state(page); return Object.values(d.orders).filter((o) => o.status === 'draft' && o.depotId === paris(d)).flatMap((o) => o.lines).find((l) => l.ean === CORNE)?.qty ?? 0; }).toBeGreaterThanOrEqual(2);

  await page.getByTestId('job-all').click();
  await expect(toastText(page)).toContainText('3 pièces');
  const s = await state(page);
  expect([s.stock(CORNE), s.stock(NACRE), s.stock(BEIGE), s.job().status]).toEqual([0, 7, 4, 'open']);
  await expect(page.locator('.job__short')).toContainText('2 pièces manquantes');
});

test('annuler un dossier entamé : les pièces retournent en stock si on le dit ; terminé, il se rouvre', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate: calm({}, [[NOIR, 2], [CORNE, 1]]) });
  await go(page, '#/job/' + JOB);
  await line(page, 'Zip YKK 20cm').getByRole('button', { name: /^Prélever 2/ }).click();
  await expect(line(page, 'Zip YKK 20cm')).toContainText('2 sur 2 · stock 18');
  // Une pièce rendue depuis sa ligne
  await line(page, 'Zip YKK 20cm').locator('.job-line__open').click();
  await page.locator('#sheet form[data-submit="job.return"] [name="qty"]').fill('1');
  await page.locator('#sheet').getByRole('button', { name: 'Rendre', exact: true }).click();
  await expect(line(page, 'Zip YKK 20cm')).toContainText('1 sur 2 · stock 19');

  await page.getByRole('button', { name: 'Annuler la réparation' }).click();
  await page.locator('#modal').getByRole('button', { name: 'Elles retournent en stock' }).click();
  await expect(page).toHaveURL(/#\/jobs/);
  let s = await state(page);
  expect([s.stock(NOIR), s.job().status]).toEqual([20, 'cancelled']);
  await page.locator('[data-action="job.tab"][data-value="past"]').click();
  await page.locator('.row', { hasText: 'SAV-9001' }).click();
  await page.getByRole('button', { name: 'Rouvrir' }).click();
  await expect(toastText(page)).toContainText('rouverte');
  s = await state(page);
  expect(s.job().status).toBe('open');
});

test('fiche de montage : la composer, savoir combien on peut en faire, sortir ses pièces ou ouvrir une réparation', async ({ page }) => {
  await loginDemo(page, { ...SOPHIE, mutate: calm() });
  await go(page, '#/kits', /Fiches/);
  await page.getByTestId('kit-new').click();
  await page.getByTestId('kit-name').fill('Rabat complet');
  for (const [q, name] of [['nacre', 'Bouton nacre'], ['zip noir', 'Zip YKK 20cm']]) {
    await page.locator('#kit-q').fill(q);
    await page.locator('#kit-results .row', { hasText: name }).click();
  }
  await page.locator('.cart-line', { hasText: 'Bouton nacre' }).getByRole('button', { name: /^Augmenter/ }).click();
  await page.getByTestId('kit-save').click();
  await expect(toastText(page)).toHaveText('Fiche créée.');
  await expect(page.locator('.kit__can')).toContainText('4 montages'); // 9 boutons, 2 par montage

  await page.locator('[data-action="kit.max"]').click();
  await expect(page.locator('#kit-times')).toHaveValue('4');
  await page.locator('[data-action="kit.times"][data-delta="1"]').click();
  await expect(page.locator('.row', { hasText: 'Bouton nacre' })).toContainText('manque 1');
  await expect(page.getByTestId('kit-take')).toBeDisabled();
  await page.locator('[data-action="kit.times"][data-delta="-1"]').click();
  await page.locator('[data-action="kit.times"][data-delta="-1"]').click();
  await page.getByTestId('kit-take').click();
  await expect(toastText(page)).toContainText('9 pièces sorties pour 3 montages');
  let s = await state(page);
  expect([s.stock(NACRE), s.stock(NOIR)]).toEqual([3, 17]);
  await page.locator('.toast__action', { hasText: 'Annuler' }).click();
  await expect.poll(async () => { s = await state(page); return [s.stock(NACRE), s.stock(NOIR)]; }).toEqual([9, 20]);

  // Une réparation reprend les pièces de deux montages, sans toucher au stock
  await page.locator('[data-action="kit.times"][data-delta="1"]').click();
  await page.locator('[data-action="kit.job"]').click();
  await page.getByLabel('N° de dossier').fill('SAV-9002');
  await page.getByTestId('job-save').click();
  await expect(line(page, 'Bouton nacre')).toContainText('0 sur 4');
  s = await state(page);
  expect([s.stock(NACRE), s.job('SAV-9002').lines.map((l) => l.qty).sort()]).toEqual([9, [2, 4]]);
});

test('un magasinier se sert des fiches mais ne les modifie pas ; il ne voit pas les dossiers d\'un autre atelier', async ({ page }) => {
  await loginDemo(page, { ...JULIE, mutate: (d) => { calm({}, [[NOIR, 1]])(d); d.jobs[JOB].depotId = Object.values(d.depots).find((x) => x.name.includes('Lyon')).id; } });
  await go(page, '#/kits', /Fiches/);
  await expect(page.getByTestId('kit-new')).toHaveCount(0);
  await go(page, '#/kit/new');
  await expect(page.locator('#view')).toContainText('Réservé aux responsables');
  await go(page, '#/job/' + JOB);
  await expect(page.locator('#view')).toContainText('Cette réparation n\'est pas accessible');
  await go(page, '#/jobs');
  await expect(page.locator('#view')).toContainText('Aucune réparation en cours');
});

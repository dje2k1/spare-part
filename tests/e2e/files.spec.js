// Donner un fichier à l'application depuis un ordinateur : le glisser, le coller, ou le choisir au clavier.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, loginDemo, db, go, toastText } from './helpers.js';

test.use({ viewport: { width: 1366, height: 850 }, hasTouch: false });

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const b64 = (text) => Buffer.from(text).toString('base64');
const IMAGE = { name: 'piece.png', type: 'image/png', data: PNG };
const CSV = { name: 'stock.csv', type: 'text/csv', data: b64('Désignation;Référence;Prix\nRivet laiton 6 mm;RIV-6;0,12\n') };

/** Geste de souris avec un fichier au bout. Rend, pour chaque étape, si l'application l'a pris en charge, et l'effet annoncé. */
const drag = (page, selector, file, steps = ['dragover', 'drop']) => page.evaluate(([sel, f, names]) => {
  const dt = new DataTransfer();
  dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
  return names.map((name) => {
    const e = new DragEvent(name, { bubbles: true, cancelable: true, dataTransfer: dt });
    document.querySelector(sel).dispatchEvent(e);
    return { taken: e.defaultPrevented, lit: document.querySelectorAll('label.is-over').length };
  });
}, [selector, file, steps]);

const paste = (page, selector, { files = [], text = '' }) => page.evaluate(([sel, list, t]) => {
  const dt = new DataTransfer();
  if (t) dt.setData('text/plain', t);
  for (const f of list) dt.items.add(new File([Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
  document.querySelector(sel).dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
}, [selector, files, text]);

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };

test('photo d\'un produit : glissée n\'importe où sur l\'écran, ou collée ; un autre fichier est refusé', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await page.evaluate(() => localStorage.setItem('mode_anthropic_api_key', 'sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789'));
  await go(page, '#/photo?m=product');
  await expect(page.locator('.photo-drop')).toContainText('glisser une photo ici');
  const [over, left] = await drag(page, '#view h2', IMAGE, ['dragover', 'dragleave']);
  expect(over).toEqual({ taken: true, lit: 1 });
  expect(left.lit).toBe(0); // le fichier est reparti hors de la fenêtre
  await drag(page, '#view h2', CSV);
  await expect(toastText(page)).toHaveText('Ce fichier ne convient pas ici.');
  await expect(page.locator('.photo-big')).toHaveCount(0);
  const [, dropped] = await drag(page, '#view h2', IMAGE);
  expect(dropped).toEqual({ taken: true, lit: 0 });
  await expect(page.getByRole('button', { name: 'Analyser le produit' })).toBeVisible();

  await go(page, '#/home');
  await go(page, '#/photo?m=product');
  await expect(page.locator('.photo-drop')).toBeVisible();
  await paste(page, 'body', { files: [IMAGE] });
  await expect(page.getByRole('button', { name: 'Analyser le produit' })).toBeVisible();
});

test('écran qui n\'attend aucun fichier : ignoré, l\'application reste ouverte', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/articles');
  for (const step of await drag(page, '#view', IMAGE)) expect(step).toEqual({ taken: true, lit: 0 });
  await expect(page.locator('.toast--error')).toHaveCount(0);
  await expect(page.locator('#articles-list .row').first()).toBeVisible();
  // Un texte sélectionné, lui, se glisse comme d'habitude (vers le champ de recherche, par exemple)
  const text = await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'zip');
    const e = new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt });
    document.querySelector('#articles-q').dispatchEvent(e);
    return e.defaultPrevented;
  });
  expect(text).toBe(false);
});

test('import : fichier glissé, puis remplacé par un autre ; cellules collées, même accompagnées d\'une image', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/admin?s=import');
  await drag(page, '#view', CSV);
  await expect(page.locator('.filecard')).toContainText('stock.csv');
  const xlsx = readFileSync(fileURLToPath(new URL('../fixtures/stock-openpyxl.xlsx', import.meta.url))).toString('base64');
  await drag(page, '#view', { name: 'tarif.XLSX', type: '', data: xlsx });
  await expect(page.locator('.filecard')).toContainText('tarif.XLSX');
  await paste(page, 'body', { files: [IMAGE], text: 'Désignation\tRéférence\nRivet acier 6 mm\tRIV-7' });
  await expect(page.locator('.filecard')).toContainText('Cellules collées');
  await expect(page.locator('.filecard')).toContainText('1 ligne');
  // « Changer » rouvre directement le choix du fichier
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.filecard label').click()]);
  await chooser.setFiles({ name: 'autre.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV.data, 'base64') });
  await expect(page.locator('.filecard')).toContainText('autre.csv');
});

test('fiche ouverte à côté de la liste : la photo glissée ou collée va à cette fiche', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/articles');
  const row = page.locator('#articles-list .row').first(), ean = await row.getAttribute('data-ean');
  await row.click();
  await page.locator('#sheet').getByRole('button', { name: 'Fiche', exact: true }).click();
  await expect(page.locator('#sheet .photo-pick')).toBeVisible();
  await paste(page, '#sheet [name=name]', { files: [IMAGE] }); // dans un champ de texte : c'est de la saisie
  await expect(page.locator('#sheet .photo-pick__img')).toHaveCount(0);
  const [over] = await drag(page, '#view', IMAGE); // seule la fiche attend un fichier : elle le reçoit, même déposé sur la liste
  expect(over).toEqual({ taken: true, lit: 1 });
  await expect(page.locator('#sheet .photo-pick__img')).toBeVisible();
  await page.locator('#sheet').getByRole('button', { name: 'Enregistrer' }).click();
  await expect(toastText(page)).toContainText('Pièce enregistrée');
  expect((await db(page)).articles[ean].photo).toMatch(/^data:image\/jpeg;base64,/);
});

test('au clavier : le bouton qui fait choisir un fichier montre qu\'il est actif', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const ring = () => page.evaluate(() => { const l = document.activeElement.closest('label'); return l && { width: getComputedStyle(l).outlineStyle, text: l.textContent.trim().slice(0, 18) }; });
  await go(page, '#/admin?s=import');
  await page.locator('#imp-file').evaluate((el) => el.closest('.pad').previousElementSibling?.querySelector('button, a, select')?.focus());
  for (let i = 0; i < 12 && !(await page.evaluate(() => document.activeElement.id === 'imp-file')); i++) await page.keyboard.press('Tab');
  expect(await ring()).toEqual({ width: 'solid', text: 'Choisir un fichier' });
});

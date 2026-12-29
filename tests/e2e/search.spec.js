// Recherche universelle : trouver n'importe quoi, et faire un geste sans changer d'écran.
import { test, expect, loginDemo, db, go, toastText, wedge, paris } from './helpers.js';

const CUIR = '3700089690013', NOIR = '5706998051004', CORNE = '4006381333924';
const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' }, JULIE = { name: 'Julie Laurent', pin: '4567', depot: 'Paris' };
/** Stock connu, aucune réparation en cours pour en réserver une partie. */
const calm = (more = () => {}) => (d) => {
  for (const [id, j] of Object.entries(d.jobs)) if (j.status === 'open') delete d.jobs[id];
  Object.assign(d.stocks[paris(d)], { [CUIR]: 12, [NOIR]: 20 });
  more(d);
};
const field = (page) => page.locator('#find-q');
const results = (page) => page.locator('#find-results');
const group = (page, title) => results(page).locator('.find__group', { has: page.getByRole('heading', { name: title, exact: true }) });
async function open(page, who = SOPHIE, more) {
  await loginDemo(page, { ...who, mutate: calm(more) });
  await go(page, '#/search', /Rechercher/);
  await expect(field(page)).toBeVisible();
}
/** Ouvre la pièce attendue (la recherche répond quelques instants après la frappe), puis referme sa fiche. */
async function look(page, q, name, then = async () => {}) {
  await field(page).fill(q);
  await results(page).locator('.row', { hasText: name }).first().click();
  await expect(page.locator('#sheet')).toContainText(name);
  await then();
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
}

test('des mots mal tapés, incomplets ou dans le désordre : la bonne pièce d\'abord, et sa fiche s\'ouvre par-dessus', async ({ page }) => {
  await open(page);
  await field(page).fill('ciur bandouliere');
  const rows = results(page).locator('.row');
  await expect(rows.first()).toContainText('Bandoulière cuir naturel 120cm');
  await rows.first().click();
  await expect(page.locator('#sheet')).toContainText('Bandoulière cuir naturel 120cm');
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
  await expect(field(page)).toHaveValue('ciur bandouliere');
  await expect(rows.first()).toContainText('Bandoulière cuir naturel 120cm');
  // Aucune pièce ne contient tous les mots : les plus proches, et c'est dit
  await field(page).fill('bouton corne turquoise');
  await expect(results(page).locator('.find__note')).toContainText('Aucune pièce ne contient tous ces mots');
  await expect(rows.first()).toContainText('Bouton corne');
  // Un numéro ne se devine pas : le voisin n'est pas une réponse
  await field(page).fill('btn-cr-99');
  await expect(results(page)).toContainText('Aucun résultat');
});

test('« sortir 3 cuir naturel » : le stock d\'après est annoncé, un appui suffit, deux ne comptent qu\'une fois, « Annuler » rend tout', async ({ page }) => {
  await open(page, JULIE);
  const stock = async () => { const d = await db(page); return d.stocks[paris(d)][CUIR]; };
  await field(page).fill('sortir 3 cuir naturel');
  const row = results(page).locator('.ask').first();
  await expect(row).toContainText('Stock 12 → 9');
  await expect(row).toContainText('Sortir 3');
  await row.dblclick();
  await expect(row).toContainText('Fait · stock 9');
  await expect(row).toBeDisabled();
  expect(await stock()).toBe(9);
  await page.locator('.toast__action', { hasText: 'Annuler' }).click();
  await expect.poll(stock).toBe(12);

  await field(page).fill('entrer cuir naturel x4');
  await results(page).locator('.ask').first().click();
  await expect.poll(stock).toBe(16);
  await field(page).fill('sortir 99 cuir naturel'); // plus que le stock : dit, et impossible
  await expect(row).toContainText('16 disponibles seulement');
  await expect(row).toBeDisabled();
  await field(page).fill('sortir cuir naturel'); // sans quantité : la fiche de sortie la demande
  await row.click();
  await expect(page).toHaveURL(/#\/scan\/out/);
  await expect(page.locator('.scan-card')).toContainText('Bandoulière cuir naturel 120cm');
});

test('« Entrée » ne sort jamais de pièce : la première réponse est désignée, c\'est l\'appui suivant qui valide', async ({ page }) => {
  await open(page, JULIE);
  await field(page).fill('sortir 2 cuir naturel');
  await field(page).press('Enter');
  await expect(results(page).locator('.ask').first()).toBeFocused();
  const d = await db(page);
  expect(d.stocks[paris(d)][CUIR]).toBe(12);
});

test('commander et compter depuis la recherche', async ({ page }) => {
  await open(page);
  await field(page).fill('commander 10 zip noir');
  await results(page).locator('.ask').first().click();
  const inCart = async () => { const d = await db(page); return Object.values(d.orders).filter((o) => o.status === 'draft' && o.depotId === paris(d) && o.kind === 'internal').flatMap((o) => o.lines).find((l) => l.ean === NOIR)?.qty ?? 0; };
  await expect.poll(inCart).toBeGreaterThanOrEqual(10);
  await field(page).fill('compter zip noir');
  await results(page).locator('.ask').first().click();
  await expect(page.locator('#modal')).toBeVisible();
  await expect(page.locator('#modal')).toContainText('Zip YKK 20cm');
});

test('un dossier, un emplacement, un écran : tout se cherche au même endroit, « Retour » ramène les réponses', async ({ page }) => {
  const id = 'jobsearch00001';
  await open(page, SOPHIE, (d) => { d.jobs[id] = { id, no: 900, depotId: paris(d), status: 'open', ref: 'SAV-9001', title: 'Cabas, anse décousue', note: '', lines: [{ ean: CORNE, name: 'Bouton corne Ø22mm', qty: 1, used: 0 }], createdAt: new Date().toISOString(), createdBy: 'Sophie Martin' }; });
  await field(page).fill('anse decousue');
  await group(page, 'Réparations').getByRole('link', { name: /SAV-9001/ }).click();
  await expect(page).toHaveURL(new RegExp(`#/job/${id}`));
  await page.goBack();
  await expect(field(page)).toHaveValue('anse decousue');
  await expect(group(page, 'Réparations')).toContainText('SAV-9001');
  await field(page).fill('sav-9002');
  await expect(results(page)).toContainText('Aucun résultat');

  await field(page).fill('r1-a1-e1');
  await expect(group(page, 'Emplacements')).toBeVisible();
  await expect(group(page, 'Pièces')).toContainText('Bandoulière cuir naturel 120cm');
  await results(page).locator('.chip', { hasText: 'Emplacements' }).click();
  await expect(group(page, 'Pièces')).toHaveCount(0);
  await group(page, 'Emplacements').locator('.row').first().click();
  await expect(page.locator('#sheet')).toContainText('Bandoulière cuir naturel 120cm');
  await page.locator('#sheet [data-action="sheet.close"]').first().click();

  await field(page).fill('tableau');
  await group(page, 'Aller à').getByRole('link', { name: /Tableau de bord/ }).click();
  await expect(page).toHaveURL(/#\/dashboard/);
});

test('un code lu ouvre la fiche ; inconnu, la recherche le dit et la création le reprend', async ({ page }) => {
  await open(page);
  await expect(field(page)).toBeFocused(); // le lecteur écrit dans le champ, puis valide
  await page.keyboard.type(NOIR);
  await page.keyboard.press('Enter');
  await expect(page.locator('#sheet')).toContainText('Zip YKK 20cm – Noir');
  await page.locator('#sheet [data-action="sheet.close"]').first().click();
  await field(page).blur();
  await wedge(page, '4902778913406');
  await expect(results(page)).toContainText('Code inconnu du catalogue');
  await results(page).getByRole('button', { name: 'Créer cette pièce' }).click();
  await expect(page.locator('#sheet [name="ean"]')).toHaveValue('4902778913406');
});

test('un fournisseur se trouve par son nom', async ({ page }) => {
  await open(page, { name: 'Karim Benali', pin: '2468', depot: 'central' });
  await field(page).fill('maison laiton');
  await expect(group(page, 'Fournisseurs')).toContainText('Maison Laiton');
});

test('avant de taper : ses favoris, puis les fiches ouvertes récemment', async ({ page }) => {
  await open(page, JULIE);
  await field(page).fill('maison laiton');
  await expect(group(page, 'Pièces')).toBeVisible();
  await expect(group(page, 'Fournisseurs')).toHaveCount(0); // un magasinier n'achète pas
  await look(page, 'corne', 'Bouton corne', async () => {
    await page.locator('#sheet [data-action="art.fav"]').click();
    await expect(toastText(page)).toContainText('favoris');
  });
  await look(page, 'nacre', 'Bouton nacre');
  await page.locator('[data-action="find.clear"]').click();
  await expect(group(page, 'Favoris')).toContainText('Bouton corne');
  await expect(group(page, 'Ouvertes récemment')).toContainText('Bouton nacre');
  await expect(group(page, 'Ouvertes récemment')).not.toContainText('Bouton corne');
});

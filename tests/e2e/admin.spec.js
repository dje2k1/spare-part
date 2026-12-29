// Administration : comptes, dépôts, emplacements en série, import (Excel, CSV, collage), exports, réglages, sauvegarde et
// restauration, passage en production, mise en service.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test, expect, loginDemo, login, db, go, toastText } from './helpers.js';

const fixture = (name) => fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url));
const undo = (page) => page.locator('.toast__action', { hasText: 'Annuler' }).last().click();
const paris = (data) => Object.values(data.depots).find((d) => d.name.includes('Paris'));

test.describe('administration', () => {
  test.beforeEach(async ({ page }) => { await loginDemo(page, { depot: 'Paris' }); });

  test('sommaire : chaque rubrique dit où elle en est', async ({ page }) => {
    await go(page, '#/admin');
    await expect(page.locator('#view .row')).toHaveCount(7);
    await expect(page.locator('#view .row', { hasText: 'Comptes' })).toContainText('7 personnes, 1 administrateur');
    await expect(page.locator('#view .row', { hasText: 'Données et sauvegardes' })).toContainText('Données de démonstration');
    await page.locator('#view .row', { hasText: 'Réglages' }).click();
    await expect(page.locator('#topbar-title')).toHaveText('Réglages');
  });

  test('créer un utilisateur : PIN faible refusé, puis connexion avec le nouveau compte', async ({ page }) => {
    await go(page, '#/admin?s=users');
    await page.locator('[data-action="adm.user"][data-id=""]').click();
    await page.locator('#sheet [name=name]').fill('Léa Test');
    await expect(page.locator('#sheet [name=role]:checked')).toHaveValue('operator'); // le moins de droits par défaut
    await page.locator('#sheet [name=pin]').fill('1234');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.locator('#sheet [data-err]')).toContainText('suite');
    await page.locator('#sheet [name=pin]').fill('7391');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(toastText(page)).toContainText('Compte enregistré');
    const u = Object.values((await db(page)).users).find((x) => x.name === 'Léa Test');
    expect(u.role).toBe('operator');
    expect(JSON.stringify(u)).not.toContain('7391'); // le PIN n'est jamais stocké en clair
    expect(u.pin).toMatchObject({ iter: expect.any(Number) });
    await page.locator('[data-action="menu.open"]').first().click();
    await page.locator('[data-action="menu.logout"]').click();
    await page.locator('#modal [data-r="yes"]').click();
    await expect(page.locator('#login')).toBeVisible();
    await login(page, { name: 'Léa Test', pin: '7391', depot: 'Paris' });
    await expect(page.locator('#view')).toBeVisible();
  });

  test('compte : PIN proposé lisible et conforme au rôle choisi', async ({ page }) => {
    await go(page, '#/admin?s=users');
    await page.locator('[data-action="adm.user"][data-id=""]').click();
    await page.locator('#sheet [name=name]').fill('Camille Roy');
    await page.locator('#sheet .row', { hasText: 'Administrateur' }).click();
    await page.locator('[data-action="adm.user.pin"]').click();
    const pin = page.locator('#sheet [name=pin]');
    await expect(pin).toHaveValue(/^\d{6}$/);
    await expect(pin).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Enregistrer' }).click();
    await expect(page.locator('#view .row', { hasText: 'Camille Roy' })).toContainText('Administrateur');
    await expect(page.locator('#view .row', { hasText: 'Camille Roy' })).toContainText('Jamais connecté');
  });

  test('emplacements : un rack entier créé en une fois, puis repris d\'un « Annuler »', async ({ page }) => {
    await go(page, '#/admin?s=locations');
    const count = async () => { const d = await db(page); return Object.values(d.locations).filter((l) => l.depotId === paris(d).id).length; };
    const before = await count();
    await page.locator('[data-action="adm.loc.series"]').click();
    await page.locator('#serie-rack').fill('Z1');
    await page.locator('#serie-allee').fill('A08');
    await page.locator('#serie-etagere').fill('B');
    await page.locator('#serie-case').fill('');
    for (const [label, n] of [['Rack', 1], ['Allée', 3], ['Étagère', 4]]) await page.getByLabel(`Nombre (${label})`).fill(String(n));
    await page.getByLabel('Nombre (Étagère)').blur();
    const plan = page.getByTestId('serie-plan');
    await expect(plan).toContainText('Z1-A08-B');
    await expect(plan).toContainText('Z1-A10-E');
    await page.getByRole('button', { name: 'Créer 12 emplacements' }).click();
    await expect(toastText(page)).toContainText('12 emplacements créés');
    await expect(page.locator('#view')).toContainText('Rack Z1');
    expect(await count()).toBe(before + 12);
    await undo(page);
    await expect(page.locator('#view')).not.toContainText('Rack Z1');
    expect(await count()).toBe(before);
  });

  test('emplacement vide : supprimé tout de suite, rétabli d\'un « Annuler » ; occupé : on demande', async ({ page }) => {
    await go(page, '#/admin?s=locations');
    const empty = page.locator('#view .row', { hasText: 'Vide' }).first(), code = (await empty.locator('.pick-loc').textContent()).trim();
    await empty.click();
    await page.locator('[data-action="adm.loc.delete"]').click();
    await expect(toastText(page)).toContainText(`Emplacement ${code} supprimé`);
    await expect(page.locator('#view .pick-loc', { hasText: code })).toHaveCount(0);
    await undo(page);
    await expect(page.locator('#view .pick-loc', { hasText: code })).toHaveCount(1);
    await page.locator('#view .row', { hasText: /\d\spièces?$/ }).first().click();
    await page.locator('[data-action="adm.loc.delete"]').click();
    await expect(page.locator('#modal')).toContainText(/cet emplacement/);
    await page.locator('#modal [data-r="no"]').click();
  });

  test('import CSV : aperçu sans écriture, puis application', async ({ page }) => {
    const before = await db(page);
    const csv = 'ean13;name;family;ref;price;threshold\n3700089699999;Rivet laiton 6mm;Rivets;RIV-6;0,12;50\n123;Code trop court;X;;;\n3700089699999;Doublon;Rivets;;;\n';
    await go(page, '#/admin?s=import');
    await page.locator('#imp-file').setInputFiles({ name: 'catalogue.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await expect(page.locator('#view')).toContainText('catalogue.csv');
    await expect(page.locator('#view .kpi').nth(0)).toContainText('1');
    await expect(page.locator('#view .kpi').nth(2)).toContainText('2'); // 2 lignes laissées de côté, avec leur raison
    await page.locator('#view details summary', { hasText: 'laissées de côté' }).click();
    await expect(page.locator('#view')).toContainText('Ligne 3');
    await expect(page.locator('#view')).toContainText('invalide');
    await expect(page.locator('#view')).toContainText('doublon');
    expect(Object.keys((await db(page)).articles)).toHaveLength(Object.keys(before.articles).length); // rien d'écrit
    await page.getByRole('button', { name: 'Importer 1 pièce' }).click();
    await expect(page.getByTestId('terminus')).toContainText('Catalogue importé');
    const after = await db(page);
    expect(after.articles['3700089699999']).toMatchObject({ name: 'Rivet laiton 6mm', price: 0.12, threshold: 50 });
  });

  test('import Excel : feuille et colonnes reconnues, quantités et emplacements repris dans le dépôt choisi', async ({ page }) => {
    await go(page, '#/admin?s=import');
    await page.locator('#imp-file').setInputFiles(fixture('stock-openpyxl.xlsx'));
    await expect(page.locator('#view')).toContainText('Colonnes reconnues');
    await expect(page.getByLabel('Colonne « Code-barres »')).toHaveValue('0');
    await expect(page.getByLabel('Colonne « Quantité »')).not.toHaveValue('-1');
    await page.getByLabel('Dépôt actif').selectOption({ label: 'Atelier Lyon – Sellerie' });
    await expect(page.locator('#view .check', { hasText: 'Reprendre les quantités' })).toContainText('Atelier Lyon');
    // Une colonne ne porte qu'une information : la donner à « Référence » la retire de « Désignation »
    const name = page.getByLabel('Colonne « Désignation »'), at = await name.inputValue();
    await page.getByLabel('Colonne « Référence »').selectOption(at);
    await expect(page.locator('#view .card > .columns > [data-key="name"]')).toHaveCount(0);
    await page.locator('#view details summary', { hasText: 'du fichier' }).click();
    await name.selectOption(at);
    await expect(name).toHaveValue(at);
    await page.getByRole('button', { name: /^Importer \d+\spièces?$/ }).click();
    await expect(page.getByTestId('terminus')).toContainText('quantités reprises');
    const d = await db(page), lyon = Object.values(d.depots).find((x) => x.name.includes('Lyon'));
    const moves = d.history.filter((h) => h.note === 'Import du catalogue');
    expect(moves.length).toBeGreaterThan(0);
    expect(moves.every((h) => h.depotId === lyon.id)).toBe(true);
    await page.getByRole('link', { name: 'Voir le catalogue' }).click();
    await go(page, '#/admin?s=import');
    await expect(page.getByText('Choisir un fichier')).toBeVisible(); // l'écran repart d'un choix de fichier
  });

  test('catalogue exporté en Excel puis réimporté : « Tout est déjà à jour »', async ({ page }) => {
    await go(page, '#/admin?s=export');
    const [file] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="adm.export"][data-value="catalogue"]').click()]);
    expect(file.suggestedFilename()).toMatch(/^catalogue-\d{4}-\d{2}-\d{2}\.xlsx$/);
    await go(page, '#/admin?s=import');
    await page.locator('#imp-file').setInputFiles({ name: file.suggestedFilename(), mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: readFileSync(await file.path()) });
    await expect(page.getByRole('button', { name: 'Tout est déjà à jour' })).toBeDisabled();
    await expect(page.locator('#view .kpi').nth(2)).toContainText('0');
  });

  test('import par collage : cellules copiées dans un tableur, pièce sans code-barres', async ({ page }) => {
    await go(page, '#/admin?s=import');
    await page.locator('[data-action="adm.import.pasting"]').click();
    await page.locator('#imp-paste').fill('Désignation\tRéférence\tPrix\tQté\nRivet laiton 6 mm\tRIV-6\t0,12\t850');
    await expect(page.locator('#view .check', { hasText: 'Créer un code interne' }).locator('input')).toBeChecked();
    await page.getByRole('button', { name: 'Importer 1 pièce' }).click();
    await expect(page.getByRole('button', { name: 'Imprimer 1 étiquette' })).toBeVisible();
    const d = await db(page), rivet = Object.values(d.articles).find((a) => a.name === 'Rivet laiton 6 mm');
    expect(rivet).toMatchObject({ ref: 'RIV-6', price: 0.12 });
    expect(rivet.ean).toMatch(/^2\d{12}$/);
    expect(d.stocks[paris(d).id][rivet.ean]).toBe(850);
  });

  test('import : fichier trop volumineux refusé', async ({ page }) => {
    await go(page, '#/admin?s=import');
    await page.locator('#imp-file').setInputFiles({ name: 'gros.csv', mimeType: 'text/csv', buffer: Buffer.alloc(5 * 1024 * 1024 + 1, 'a') });
    await expect(toastText(page)).toContainText('trop volumineux');
  });

  test('sauvegarde puis restauration : les données reviennent et la session est fermée', async ({ page }) => {
    await go(page, '#/admin?s=data');
    const [download] = await Promise.all([page.waitForEvent('download'), page.locator('[data-action="adm.backup"]').click()]);
    expect(download.suggestedFilename()).toMatch(/^mode-stock-sauvegarde-\d{4}-\d{2}-\d{2}\.json$/);
    const path = await download.path();
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    expect(saved.format ?? saved.app ?? Object.keys(saved)).toBeTruthy();

    // on modifie la base, puis on restaure
    await go(page, '#/articles');
    await page.locator('[data-action="articles.new"]').click();
    await page.locator('[data-action="art.gencode"]').click();
    await page.locator('#sheet [name=name]').fill('Pièce à oublier');
    await page.getByRole('button', { name: 'Créer la pièce' }).click();
    expect(Object.values((await db(page)).articles).some((a) => a.name === 'Pièce à oublier')).toBe(true);
    await page.locator('#sheet [data-action="sheet.close"]').first().click();

    await go(page, '#/admin?s=data');
    await page.locator('#restore-file').setInputFiles(path);
    await expect(page.locator('#modal')).toContainText('Remplacer toutes les données');
    await page.locator('#modal [data-r="yes"]').click();
    await expect(page.locator('#login')).toBeVisible();
    expect(Object.values(await db(page).then((d) => d.articles)).some((a) => a.name === 'Pièce à oublier')).toBe(false);
  });

  test('restauration d\'un fichier invalide : refus explicite, données intactes', async ({ page }) => {
    const before = await db(page);
    await go(page, '#/admin?s=data');
    await page.locator('#restore-file').setInputFiles({ name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"pas":"une sauvegarde"}') });
    await expect(toastText(page)).toBeVisible();
    await expect(page.locator('#modal[open]')).toHaveCount(0);
    expect(Object.keys((await db(page)).articles)).toEqual(Object.keys(before.articles));
  });

  test('délai de verrouillage : réglage enregistré', async ({ page }) => {
    await go(page, '#/admin?s=settings');
    const before = (await db(page)).meta.settings.sessionMinutes;
    const five = page.locator('[data-action="adm.set"][data-id="sessionMinutes"][data-value="5"]');
    await five.click();
    await expect(toastText(page)).toContainText('Réglage enregistré');
    await expect(five).toHaveAttribute('aria-pressed', 'true');
    expect((await db(page)).meta.settings.sessionMinutes).toBe(5);
    await undo(page);
    await expect(five).toHaveAttribute('aria-pressed', 'false');
    expect((await db(page)).meta.settings.sessionMinutes).toBe(before);
  });

  test('règle de calcul : une valeur hors limites est refusée et le champ reprend la bonne', async ({ page }) => {
    await go(page, '#/admin?s=settings');
    const field = page.locator('#rule-serviceLevel'), before = await field.inputValue();
    await field.fill('150');
    await field.blur();
    await expect(page.locator('.toast--error')).toBeVisible();
    await expect(field).toHaveValue(before);
    await field.fill('90');
    await field.blur();
    await expect(toastText(page)).toContainText('Réglage enregistré');
    expect((await db(page)).meta.settings.serviceLevel).toBe(90);
  });

  test('passage en production : base vide, PIN de démonstration supprimés, nouvel administrateur', async ({ page }) => {
    await go(page, '#/admin?s=data');
    await page.locator('[data-action="adm.production"]').click();
    await page.locator('#sheet [name=depot]').fill('Atelier Test');
    await page.locator('#sheet [name=admin]').fill('Camille');
    await page.locator('#sheet [name=pin]').fill('8264');
    await page.locator('#sheet [name=pin2]').fill('8264');
    await page.getByRole('button', { name: 'Effacer la démo et démarrer' }).click();
    await expect(page.locator('#sheet [data-err]')).toContainText('administrateur doit choisir un PIN de 6 chiffres'); // accès à tout : PIN plus long
    await page.locator('#sheet [name=pin]').fill('826419');
    await page.locator('#sheet [name=pin2]').fill('826419');
    await page.getByRole('button', { name: 'Effacer la démo et démarrer' }).click();
    await page.getByRole('button', { name: 'Effacer', exact: true }).click();
    await expect(page.locator('#login')).toBeVisible();
    const fresh = await db(page);
    expect(Object.keys(fresh.articles)).toHaveLength(0);
    expect(fresh.meta.demo).toBeFalsy();
    expect(fresh.meta.demoPins).toBeUndefined();
    expect(JSON.stringify(fresh)).not.toContain('"1234"');
    // Base neuve : l'accueil dit par où commencer, et chaque étape se coche d'elle-même
    await login(page, { name: 'Camille', pin: '826419' });
    const setup = page.locator('.setup');
    await expect(setup).toContainText('0 sur 5');
    await setup.getByRole('link', { name: /Créer les emplacements/ }).click();
    await page.locator('[data-action="adm.loc.series"]').click();
    await page.getByRole('button', { name: 'Créer 20 emplacements' }).click();
    await go(page, '#/home');
    await expect(setup).toContainText('1 sur 5');
    await setup.getByRole('button', { name: 'Masquer' }).click();
    await expect(setup).toHaveCount(0);
    await undo(page);
    await expect(setup).toBeVisible();
  });

  test('effacement total : confirmation par saisie, retour à l\'écran d\'installation', async ({ page }) => {
    await go(page, '#/admin?s=data');
    await page.locator('[data-action="adm.wipe"]').click();
    await page.locator('#modal [name=v]').fill('efface');
    await page.locator('#modal button[type=submit]').click();
    await expect(page.locator('#modal [data-err]')).toContainText('EFFACER');
    await page.locator('#modal [name=v]').fill('EFFACER');
    await page.locator('#modal button[type=submit]').click();
    await expect(page.getByRole('heading', { name: 'Bienvenue' })).toBeVisible();
  });
});

test('un responsable n\'accède qu\'aux sections autorisées', async ({ page }) => {
  await loginDemo(page, { name: 'Sophie Martin', pin: '2345', depot: 'Paris' });
  await go(page, '#/admin');
  await expect(page.locator('#view .row')).toHaveCount(3); // emplacements, import, exports
  await go(page, '#/admin?s=users');
  await expect(page.locator('#view')).not.toContainText('Comptes');
  await expect(page.locator('[data-action="adm.user"]')).toHaveCount(0);
});

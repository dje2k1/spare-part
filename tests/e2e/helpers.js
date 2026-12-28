// Aides E2E : base de démo pré-injectée (rapide), connexion par profil + PIN, et fixture qui fait
// ÉCHOUER tout test produisant une erreur JS, une violation de CSP ou une erreur réseau inattendue.
import { test as base, expect } from '@playwright/test';
import { buildDemoDb } from '../../js/core/seed.js';
import { createStore } from '../../js/core/store.js';
import { KEYS } from '../../js/core/config.js';

let cachedDemo = null;
/** Base de démo avec vrais PIN hachés (150 000 itérations), générée une fois par worker. */
export async function demoJson() {
  cachedDemo ??= JSON.stringify(await buildDemoDb(new Date()));
  return cachedDemo;
}

export const test = base.extend({
  /** Réponses HTTP ≥ 400 attendues (ex. API simulée renvoyant 401) : liste d'expressions régulières d'URL. */
  expectedHttpErrors: [[], { option: true }],
  /** Page qui échoue si la console signale une erreur (dont les violations de CSP). */
  page: async ({ page, expectedHttpErrors }, use) => {
    const problems = [];
    const expected = (url) => expectedHttpErrors.some((re) => re.test(url));
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
    page.on('response', (r) => { if (r.status() >= 400 && !expected(r.url())) problems.push(`HTTP ${r.status()} : ${r.url()}`); });
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const t = m.text();
      if (/^Failed to load resource/.test(t)) return; // déjà signalé (ou attendu) via l'écouteur « response »
      problems.push(`console.error: ${t}`);
    });
    await use(page);
    const appErrors = await page.evaluate(() => window.__errors ?? []).catch(() => []);
    expect([...problems, ...appErrors.map((e) => `__errors: ${e}`)], 'erreurs JS / CSP pendant le test').toEqual([]);
  },
});
export { expect };

/** Injecte la base de démo dans localStorage avant le chargement de la page (une seule fois). */
export async function seedDemo(page, mutate) {
  let json = await demoJson();
  if (mutate) { const d = JSON.parse(json); mutate(d); json = JSON.stringify(d); }
  // Une seule fois par onglet : un effacement volontaire (ou une restauration) ne doit pas être « réparé » par le test.
  await page.addInitScript(([key, value]) => {
    if (sessionStorage.getItem('__seeded')) return;
    sessionStorage.setItem('__seeded', '1');
    if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, [KEYS.db, json]);
}

/** Écrans de connexion : dépôt (si plusieurs) → profil → PIN. */
export async function login(page, { name = 'Administrateur', pin = '1234', depot, keepBriefing = false } = {}) {
  await page.goto('./');
  const depotBtn = page.locator('[data-action="login.depot"]');
  if (await depotBtn.count()) await (depot ? depotBtn.filter({ hasText: depot }) : depotBtn.first()).click();
  await page.locator('[data-action="login.user"]', { hasText: name }).click();
  for (const d of pin) await page.locator(`.keypad [data-key="${d}"]`).click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#view')).toBeVisible();
  if (keepBriefing) return;
  // « Votre journée » s'ouvre à la première connexion du jour : on la ferme pour la suite du test
  const sheet = page.locator('#sheet[open]');
  if (await sheet.count() && /Votre journée/.test(await sheet.locator('.sheet__title').innerText())) {
    await sheet.getByRole('button', { name: 'C\'est parti' }).click();
    await expect(page.locator('#sheet[open]')).toHaveCount(0);
  }
}

export const paris = (d) => Object.values(d.depots).find((x) => x.code === 'DEP-01').id;
/** `mutate` : la même démonstration sans entrepôt central. Plus de commande interne, les achats sont ceux de l'atelier de Paris. */
export const noCentral = (more = () => {}) => (d) => {
  for (const x of Object.values(d.depots)) x.kind = 'atelier';
  for (const [id, o] of Object.entries(d.orders)) if (o.kind === 'internal') delete d.orders[id]; else o.depotId = paris(d);
  more(d);
};

/** Raccourci : base de démo + connexion. */
export async function loginDemo(page, opts = {}) {
  await seedDemo(page, opts.mutate);
  await login(page, opts);
}

/** Base enregistrée sur l'appareil, relue comme au prochain démarrage : instantané + journal des opérations. */
export async function db(page) {
  const saved = await page.evaluate((keys) => keys.map((k) => localStorage.getItem(k)), [KEYS.db, KEYS.log]);
  const storage = { getItem: (k) => ({ [KEYS.db]: saved[0], [KEYS.log]: saved[1] })[k] ?? null, setItem() {}, removeItem() {} };
  return createStore({ storage }).load();
}

/**
 * Pièce en stock (au moins `min`) dans le dépôt dont le nom contient `depotName`, la mieux pourvue.
 * La démonstration est simulée jusqu'à l'instant présent : le stock d'une pièce donnée varie selon l'heure.
 */
export function stockedArticle(data, depotName, min = 1) {
  const d = Object.values(data.depots).find((x) => x.name.includes(depotName));
  const best = Object.entries(data.stocks[d.id]).filter(([ean, q]) => q >= min && data.articles[ean]).sort(([, a], [, b]) => b - a)[0];
  if (!best) throw new Error(`aucune pièce avec au moins ${min} en stock à ${depotName}`);
  return data.articles[best[0]];
}
export const toastText = (page) => page.locator('.toast__text').last();

/** Navigue par hash et attend le rendu du titre. */
export async function go(page, hash, titleRe) {
  await page.evaluate((h) => { location.hash = h; }, hash);
  if (titleRe) await expect(page.locator('#topbar-title')).toHaveText(titleRe);
}

/** Tape un PIN sur le clavier à l'écran (connexion ou dialogue de validation). */
export async function typePin(page, pin, { ok = false } = {}) {
  for (const d of pin) await page.locator(`.keypad:visible [data-key="${d}"]`).click();
  if (ok) await page.locator('.keypad:visible [data-key="ok"]').click(); // longueur inconnue : validation explicite
}

/** Dessine un trait sur un canvas (signature). */
export async function scribble(page, selector) {
  await page.locator(selector).evaluate((el) => el.scrollIntoView({ block: 'center' }));
  const box = await page.locator(selector).boundingBox();
  await page.mouse.move(box.x + 20, box.y + 30);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 70, { steps: 6 });
  await page.mouse.move(box.x + 140, box.y + 25, { steps: 6 });
  await page.mouse.up();
}

/**
 * Douchette émulée dans la page : rafale de touches sur l'horloge de la page (insensible à la charge de la machine de
 * test), avec l'insertion des caractères dans le champ qui a le focus, comme le ferait le navigateur.
 */
export async function wedge(page, code) {
  await page.evaluate((text) => {
    const fire = (key) => {
      const el = document.activeElement || document.body;
      const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      el.dispatchEvent(ev);
      if (!ev.defaultPrevented && key.length === 1 && el.matches?.('input, textarea')) {
        el.value += key;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    for (const ch of text) fire(ch);
    fire('Enter');
  }, String(code));
}

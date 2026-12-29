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

/** Dans la page : un message affiché doit être visible et sous le doigt, jamais recouvert ni inerte. Sinon, erreur de console. */
function watchToasts() {
  addEventListener('DOMContentLoaded', () => {
    const host = document.getElementById('toasts');
    if (!host) return;
    const check = (el) => {
      if (!el.isConnected || el.getAnimations().some((a) => a.playState === 'running')) return;
      const r = el.getBoundingClientRect(), over = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      if (!el.contains(over)) console.error(`Message recouvert par ${over ? `${over.tagName}.${over.className}` : 'rien (hors écran ou inerte)'} : ${el.textContent}`);
    };
    new MutationObserver((changes) => { for (const el of changes.flatMap((c) => [...c.addedNodes])) setTimeout(check, 400, el); }).observe(host, { childList: true });
  });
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
    await page.addInitScript(watchToasts);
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
    if (location.protocol === 'about:' || sessionStorage.getItem('__seeded')) return; // page vide : l'application est refermée
    sessionStorage.setItem('__seeded', '1');
    if (!localStorage.getItem(key)) localStorage.setItem(key, value);
  }, [KEYS.db, json]);
}

/**
 * Dépôt et profil, quel que soit l'écran de départ : appareil neuf (dépôt), déjà utilisé par plusieurs personnes (profils)
 * ou par une seule (son PIN est demandé tout de suite).
 */
export async function chooseProfile(page, name, depot) {
  const depots = page.locator('[data-action="login.depot"]'), back = page.locator('[data-action="login.back"]'), who = page.locator('.login__who');
  // Mode serveur : après le code d'accès, les dépôts et les personnes arrivent du serveur ; on les attend
  const ready = page.locator('.login__step:is([data-key^="depot"], [data-key^="user"], [data-key^="pin"])');
  const step = async () => { await ready.first().waitFor(); return page.locator('.login__step').last().getAttribute('data-key'); };
  if ((await step()).startsWith('pin')) {
    const shown = await who.innerText();
    if (shown.includes(name) && (!depot || shown.includes(depot))) return;
    await back.click();
    await expect(who).toHaveCount(0);
  }
  if ((await step()).startsWith('user') && depot && await back.count() && !(await page.locator('.login__where').innerText()).includes(depot)) {
    await back.click();
    await expect(depots.first()).toBeVisible();
  }
  if (await depots.count()) await (depot ? depots.filter({ hasText: depot }) : depots.first()).click();
  await page.locator('[data-action="login.user"]', { hasText: name }).click();
}

/** Connexion : dépôt et profil si nécessaire, puis PIN. `stay` : sur la page déjà ouverte, sans la recharger. */
export async function login(page, { name = 'Administrateur', pin = '1234', depot, keepBriefing = false, stay = false } = {}) {
  if (!stay) await page.goto('./');
  await chooseProfile(page, name, depot);
  for (const d of pin) await page.locator(`.keypad [data-key="${d}"]`).click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#view')).toBeVisible();
  await expect(page.locator('.doors')).toHaveCount(0); // avec les animations, les portes s'ouvrent d'abord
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

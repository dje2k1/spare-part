// L'application, tenue en main par le guide : une base de démonstration neuve pour chaque page, une connexion, puis des gestes.
import { buildDemoDb } from '../../js/core/seed.js';
import { KEYS } from '../../js/core/config.js';
import { wedge } from '../../tests/e2e/helpers.js';

const PHONE = { width: 390, height: 780 };
const WIDE = { width: 1280, height: 1152 };
export const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';
const PEOPLE = {
  sophie: ['Paris', 'Sophie Martin', '2345'], // responsable d'un atelier
  karim: ['central', 'Karim Benali', '2468'], // responsable de l'entrepôt
  admin: ['Paris', 'Administrateur', '1234'],
};

/** Un jour ouvré, vers 10 h : le guide raconte la même matinée, quel que soit le moment où on le fabrique. */
const NOW = new Date();
NOW.setUTCHours(9, 0, 0, 0);
while ([0, 6].includes(NOW.getUTCDay())) NOW.setUTCDate(NOW.getUTCDate() - 1);

/** La démonstration, sans ce qui n'existe que pour elle : bandeau « données fictives », PIN affichés, récapitulatif du matin. */
const demo = buildDemoDb(NOW).then((db) => { db.meta.demo = false; db.meta.settings.briefing = false; return JSON.stringify(db); });

/**
 * @param {{as?: string|null, wide?: boolean, agent?: string, fresh?: boolean, before?: (app: object) => Promise<void>}} page
 *   `as` : qui se connecte (null : personne) ; `fresh` : appareil neuf, sans données ; `before` : ce qui précède la connexion
 */
export async function openApp(browser, base, { as = 'sophie', wide = false, agent, fresh = false, before }) {
  const size = wide ? WIDE : PHONE;
  const ctx = await browser.newContext({
    viewport: size, screen: wide ? size : { width: 390, height: 844 }, deviceScaleFactor: wide ? 1.5 : 2, hasTouch: !wide, userAgent: agent,
    locale: 'fr-FR', timezoneId: 'Europe/Paris', colorScheme: 'light', reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(6000);
  await p.clock.setFixedTime(NOW);
  const db = JSON.parse(await demo);
  await p.addInitScript(([k, v]) => { if (v && !localStorage.getItem(k)) localStorage.setItem(k, v); window.print = () => {}; }, [KEYS.db, fresh ? '' : await demo]);
  const [depot, name, pin] = PEOPLE[as ?? 'sophie'];

  const app = {
    p, ctx, db, depot: Object.values(db.depots).find((d) => new RegExp(depot, 'i').test(d.name)),
    tap: (target) => p.locator(target).first().click(),
    keys: async (digits, pad = '.keypad:visible', at = 'key') => { for (const d of digits) await p.locator(`${pad} [data-${at}="${d}"]`).click(); },
    go: async (screen) => { await p.evaluate((x) => { location.hash = `#/${x}`; }, screen); await app.rest(); },
    fill: async (fields) => { for (const [target, text] of Object.entries(fields)) await p.locator(target).first().fill(text); await app.rest(); },
    /** Lecteur de codes-barres. */
    scan: async (...codes) => { await p.evaluate(() => document.activeElement?.blur()); for (const c of codes) { await wedge(p, c); await app.rest(); } },
    /** Fait défiler l'écran jusqu'à mettre l'élément sous l'en-tête (`gap` pixels plus bas). */
    up: async (target, gap = 72) => { await p.locator(target).first().evaluate((el, y) => scrollBy(0, el.getBoundingClientRect().top - y), gap); await app.rest(); },
    /** Écran posé : mouvements finis, images décodées. */
    rest: async () => {
      await p.waitForTimeout(140);
      await p.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getComputedTiming().iterations === Infinity) && [...document.images].every((i) => i.complete));
    },
    quiet: () => p.evaluate(() => document.querySelectorAll('.toast').forEach((t) => t.remove())),
    login: async () => {
      await p.locator('.login__step').first().waitFor();
      if (await p.locator('[data-action="login.depot"]').count()) await p.locator('[data-action="login.depot"]').filter({ hasText: new RegExp(depot, 'i') }).click();
      if (await p.locator('[data-action="login.user"]').count()) await p.locator('[data-action="login.user"]', { hasText: name }).click();
      await app.keys(pin);
      await p.locator('#view > *').first().waitFor();
      await app.rest();
    },
    close: () => ctx.close(),
  };
  await before?.(app);
  await p.goto(base);
  if (as) await app.login();
  return app;
}

// Tests E2E : serveur statique local (sous-chemin /spare-part/ comme GitHub Pages), Chromium, mobile.
import { defineConfig, devices } from '@playwright/test';
import { existsSync } from 'node:fs';

process.env.TZ = 'Europe/Paris'; // le fuseau du navigateur : la démonstration préparée par le test et l'application sont au même jour

const executablePath = process.env.CHROMIUM_PATH || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const PORT = Number(process.env.PW_PORT || 4173);
const PREFIX = process.env.PW_PREFIX ?? '/spare-part/'; // PW_PREFIX=/ : vérifie que l'application ne dépend pas du sous-chemin GitHub Pages

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}${PREFIX}`,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    locale: 'fr-FR',
    timezoneId: 'Europe/Paris',
    serviceWorkers: 'block', // les tests dédiés au hors-ligne l'autorisent explicitement
    reducedMotion: 'reduce', // tests déterministes : animations décoratives coupées (préférence système respectée par l'application)
    launchOptions: { executablePath },
    trace: process.env.CI ? 'on-first-retry' : 'retain-on-failure', // en CI, un test raté est rejoué : c'est ce second passage qui est enregistré
  },
  projects: [{ name: 'mobile', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: false, hasTouch: true } }],
  webServer: {
    command: 'node tests/serve.js',
    url: `http://127.0.0.1:${PORT}${PREFIX}`,
    reuseExistingServer: !process.env.CI,
    env: { PORT: String(PORT), PREFIX },
  },
});

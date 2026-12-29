// Ouvrir sans PIN (Face ID, empreinte) avec le capteur simulé de Chromium. WebAuthn refuse les adresses en chiffres : « localhost ».
import { generateKeyPairSync } from 'node:crypto';
import { test as base, expect, seedDemo, login, chooseProfile, typePin, db, toastText, go } from './helpers.js';
import { audit as axe } from './axe.js';
import { startApp, ORG, byName, opId } from '../server/helpers.js';
import { hashPin } from '../../js/core/auth.js';
import { KEYS } from '../../js/core/config.js';

const PORT = process.env.PW_PORT || 4173, PREFIX = process.env.PW_PREFIX ?? '/spare-part/';
const test = base.extend({
  baseURL: `http://localhost:${PORT}${PREFIX}`,
  /** Capteur de l'appareil : `sensor.knows(false)` : il ne reconnaît personne ; `sensor.asked()` : clés qu'il garde et nombre de signatures. */
  sensor: async ({ page, context }, use) => {
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
      protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true,
    } });
    await use({
      knows: (isUserVerified) => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified }),
      signed: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.reduce((n, c) => n + c.signCount, 0),
      count: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials.length,
    });
  },
});
test.describe.configure({ mode: 'parallel' });

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };
const touchKey = (page) => page.locator('#login [data-action="login.unlock"]');
const inside = (page) => expect(page.locator('#app')).toBeVisible();
const menu = async (page) => { await page.locator('.tabbar [data-action="menu.open"]').click(); await expect(page.locator('#drawer')).toBeVisible(); };
const yes = (page) => page.locator('#modal [data-r="yes"]').click();
async function logout(page) { await menu(page); await page.locator('[data-action="menu.logout"]').click(); await yes(page); await expect(page.locator('#login')).toBeVisible(); }
/** Active depuis le menu. Le message reste affiché : le test suivant peut le lire. */
async function enable(page, pin) {
  await menu(page);
  await page.locator('#drawer [data-action="unlock.on"]').click();
  await typePin(page, pin);
  await expect(toastText(page)).toHaveText(/Activé/);
}

test('proposé après deux connexions par PIN, activé, puis plus de PIN : ni au toucher, ni au lancement', async ({ page, sensor }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  const offer = page.getByTestId('unlock-offer');
  await expect(offer).toHaveCount(0);
  await logout(page);
  await expect(touchKey(page)).toHaveCount(0);
  await typePin(page, SOPHIE.pin);
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Activer' }).click();
  await expect(page.locator('#modal')).toContainText(/qui peut le déverrouiller pourra se connecter à votre place/);
  await typePin(page, '0000');
  await expect(page.locator('#modal [data-err]')).toHaveText('PIN incorrect.');
  expect(await sensor.count(), 'aucune clé sans le PIN').toBe(0);
  await typePin(page, SOPHIE.pin);
  await expect(toastText(page)).toHaveText(/Activé/);
  await expect(offer).toHaveCount(0);

  await logout(page); // déconnexion voulue : rien n'est demandé avant qu'elle ne touche la clé
  await expect(touchKey(page)).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.locator('#login')).toBeVisible();
  await touchKey(page).click();
  await inside(page);

  await page.reload(); // lancement : aucun appui
  await inside(page);
  const { audit } = await db(page);
  expect(audit.slice(0, 5).map((a) => a.action)).toEqual([
    'Connexion de Sophie Martin par Face ID ou empreinte', 'Connexion de Sophie Martin par Face ID ou empreinte', 'Déconnexion de Sophie Martin',
    'Face ID ou empreinte activé sur un appareil par Sophie Martin', 'Connexion de Sophie Martin',
  ]);
});

for (const colorScheme of ['light', 'dark']) {
  test(`accessibilité (${colorScheme}) : proposition, activation, connexion avec la clé, non reconnu`, async ({ page, sensor }) => {
    await page.emulateMedia({ colorScheme });
    await seedDemo(page);
    await login(page, SOPHIE);
    await logout(page);
    await typePin(page, SOPHIE.pin);
    await expect(page.getByTestId('unlock-offer')).toBeVisible();
    await axe(page, 'proposition');
    await page.getByTestId('unlock-offer').getByRole('button', { name: 'Activer' }).click();
    await expect(page.locator('#modal')).toBeVisible();
    await axe(page, 'activation');
    await typePin(page, SOPHIE.pin);
    await expect(toastText(page)).toHaveText(/Activé/);
    await menu(page);
    await axe(page, 'menu');
    await page.locator('[data-action="menu.logout"]').click();
    await yes(page);
    await expect(touchKey(page)).toBeVisible();
    await axe(page, 'connexion avec la clé');
    await sensor.knows(false);
    await touchKey(page).click();
    await expect(page.locator('#login [data-err]')).toHaveText(/^Non reconnu/);
    await axe(page, 'non reconnu');
  });
}

test('non reconnu : rien n\'est dit au lancement, un message après un appui ; le PIN marche toujours', async ({ page, sensor }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  await enable(page, SOPHIE.pin);
  await sensor.knows(false);
  await page.reload();
  await expect(touchKey(page)).toBeVisible();
  await page.waitForTimeout(400);
  const err = page.locator('#login [data-err]');
  await expect(err).toHaveText('');
  await touchKey(page).click();
  await expect(err).toHaveText('Non reconnu. Réessayez ou tapez votre PIN.');
  // Reconnue, mais la réponse n'est pas signée par la clé enregistrée
  await sensor.knows(true);
  const other = generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
  await page.evaluate(([k, key]) => { const p = JSON.parse(localStorage.getItem(k)); localStorage.setItem(k, JSON.stringify({ ...p, unlock: { ...p.unlock, key } })); }, [KEYS.prefs, other]);
  await touchKey(page).click();
  await expect(err).toHaveText('Réponse refusée : tapez votre PIN.');
  await typePin(page, SOPHIE.pin);
  await inside(page);
});

/** Remplace la question posée par l'appareil : le test décide de la réponse. */
const holdQuestions = (page) => page.evaluate(() => {
  window.asked = [];
  navigator.credentials.get = ({ signal }) => new Promise((_, no) => {
    signal.addEventListener('abort', () => no(signal.reason));
    window.asked.push({ signal, refuse: () => no(new DOMException('refusé', 'NotAllowedError')) });
  });
});

test('un PIN tapé pendant la demande l\'emporte : elle est retirée', async ({ page, sensor }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  await enable(page, SOPHIE.pin);
  await logout(page);
  await holdQuestions(page);
  await touchKey(page).click();
  await touchKey(page).click(); // deux appuis : une seule question
  await expect.poll(() => page.evaluate(() => window.asked.length)).toBe(1);
  await typePin(page, SOPHIE.pin);
  await inside(page);
  expect(await page.evaluate(() => window.asked[0].signal.aborted)).toBe(true);
  expect((await db(page)).audit[0].action).toBe('Connexion de Sophie Martin');
  expect(await sensor.count()).toBe(1);
});

test('son PIN changé ici : la clé suit ; réinitialisé par un responsable : elle ne vaut plus rien', async ({ page, sensor }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  await enable(page, SOPHIE.pin);
  await menu(page);
  await page.locator('[data-action="menu.pin"]').click();
  for (const [name, v] of [['old', '2345'], ['new', '8642'], ['new2', '8642']]) await page.locator(`#sheet [name=${name}]`).fill(v);
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(toastText(page)).toHaveText('PIN modifié.');
  await logout(page);
  await touchKey(page).click();
  await inside(page);
  await logout(page);
  await page.locator('[data-action="login.back"]').click();
  await chooseProfile(page, 'Administrateur', 'Paris');
  await expect(touchKey(page), 'une seule personne par appareil').toHaveCount(0);
  await typePin(page, '1234');
  await inside(page);
  await go(page, '#/admin?s=users');
  await page.locator('[data-action="adm.user"]', { hasText: 'Sophie Martin' }).click();
  await page.locator('#sheet [name=pin]').fill('97531');
  await page.locator('#sheet').getByRole('button', { name: /Enregistrer/ }).click();
  await expect(page.locator('#sheet[open]')).toHaveCount(0);
  await logout(page);
  await page.locator('[data-action="login.user"]', { hasText: 'Sophie Martin' }).click();
  await expect(page.locator('.login__who')).toContainText('Sophie Martin');
  await expect(touchKey(page)).toHaveCount(0);
  expect(await sensor.count()).toBe(1);
});

test('désactivé : PIN demandé, plus proposé ; refusé : plus proposé non plus ; appareil partagé : jamais proposé, et averti', async ({ page, sensor }) => {
  await seedDemo(page);
  await page.addInitScript((k) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k) ?? '{}'), pins: 5 })), KEYS.prefs);
  await login(page, SOPHIE);
  const offer = page.getByTestId('unlock-offer');
  await enable(page, SOPHIE.pin);
  await menu(page);
  await page.locator('[data-action="unlock.off"]').click();
  await yes(page);
  await expect(toastText(page)).toHaveText(/Désactivé/);
  await go(page, '#/articles');
  await go(page, '#/home');
  await expect(offer).toHaveCount(0);
  await logout(page);
  await expect(touchKey(page)).toHaveCount(0);
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ pins: 5 })), KEYS.prefs); // appareil neuf
  await page.reload();
  await login(page, SOPHIE);
  await offer.getByRole('button', { name: 'Non merci' }).click();
  await expect(offer).toHaveCount(0);
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)), unlockNo: false, pins: 5 })), KEYS.prefs);
  await logout(page);
  await login(page, { name: 'Julie Laurent', pin: '4567', depot: 'Paris' });
  await expect(page.locator('.tiles')).toBeVisible();
  await expect(offer).toHaveCount(0);
  await menu(page);
  await page.locator('#drawer [data-action="unlock.on"]').click();
  await expect(page.locator('#modal')).toContainText(/2\spersonnes se servent de cet appareil/);
  expect(await sensor.count()).toBe(1);
});

const screen = (page, shown) => page.evaluate((v) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }, shown ? 'visible' : 'hidden');
const later = (page, ms) => page.evaluate((d) => { const now = Date.now; Date.now = () => now() + d; }, ms);
/** L'application passe en arrière-plan `ms`, puis revient. */
async function away(page, ms) { await screen(page, false); await later(page, ms); await screen(page, true); }

test('retour dans l\'application : elle se rouvre ; un simple aller-retour ou une demande refusée ne relancent rien', async ({ page, sensor }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  await enable(page, SOPHIE.pin);
  await logout(page);
  const before = await sensor.signed();
  await away(page, 1000);
  await page.waitForTimeout(300);
  expect(await sensor.signed(), 'une seconde ailleurs').toBe(before);
  await away(page, 60_000);
  await inside(page);
  // Restée ouverte trop longtemps dans la poche : verrouillée avant le premier appui, et rouverte d'un regard
  await away(page, 9 * 3_600_000);
  await expect.poll(async () => (await db(page)).audit.slice(0, 2).map((a) => a.action)).toEqual(['Connexion de Sophie Martin par Face ID ou empreinte', 'Déconnexion de Sophie Martin']);
  await inside(page);
});

test('la fenêtre de l\'appareil masque la page : refuser la demande ne la fait pas revenir', async ({ page, sensor }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  await enable(page, SOPHIE.pin);
  await logout(page);
  await holdQuestions(page);
  await touchKey(page).click();
  const asked = () => page.evaluate(() => window.asked.length);
  await expect.poll(asked).toBe(1);
  await screen(page, false);
  await later(page, 20_000);
  await page.evaluate(() => window.asked[0].refuse());
  await expect(page.locator('#login [data-err]')).toHaveText(/Non reconnu/);
  await screen(page, true);
  await page.waitForTimeout(200);
  expect(await asked()).toBe(1);
  // Un vrai départ, lui, la repose ; choisir quelqu'un d'autre la retire, revenir sur son nom la repose
  await away(page, 20_000);
  await expect.poll(asked).toBe(2);
  await page.locator('[data-action="login.back"]').click();
  expect(await page.evaluate(() => window.asked[1].signal.aborted)).toBe(true);
  await page.locator('[data-action="login.user"]', { hasText: 'Sophie' }).click();
  await expect.poll(asked).toBe(3);
  expect(await sensor.count()).toBe(1);
});

test('réveil de l\'appareil : un appui n\'empêche pas le verrouillage', async ({ page }) => {
  await seedDemo(page);
  await login(page, SOPHIE);
  await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 9 * 3_600_000; });
  await page.locator('.tabbar [data-action="menu.open"]').dispatchEvent('pointerdown');
  await expect(page.locator('#login')).toContainText('inactivité', { timeout: 1000 });
});

// ── Mode serveur ──
const online = test.extend({
  srv: async ({}, use) => { const s = await startApp(); await use(s); await s.stop(); }, // eslint-disable-line no-empty-pattern
  expectedHttpErrors: [[/\/api\//], { option: true }],
});

async function connect(page, srv, { name, pin, depot }) {
  await page.goto(srv.base.replace('127.0.0.1', 'localhost'));
  await page.locator('[name=org]').fill(ORG);
  await page.getByRole('button', { name: 'Continuer' }).click();
  await chooseProfile(page, name, depot);
  await typePin(page, pin);
  await inside(page);
  await page.waitForTimeout(300);
  const start = page.getByRole('button', { name: 'C\'est parti' });
  if (await start.count()) await start.click();
}

online('mode serveur : le serveur vérifie la clé, et ouvre la session ; PIN changé ailleurs, l\'appareil l\'oublie', async ({ page, srv, sensor }) => {
  await connect(page, srv, SOPHIE);
  await enable(page, SOPHIE.pin);
  expect(srv.app.store.db.audit[0].action).toMatch(/activé sur un appareil par Sophie Martin/);
  await logout(page);
  await touchKey(page).click();
  await inside(page);
  await expect(page.locator('#sync-btn')).toHaveAttribute('data-state', 'ok');
  expect(srv.app.store.db.audit[0].action).toMatch(/Connexion de Sophie Martin par Face ID/);
  await page.reload();
  await inside(page);

  // Un administrateur réinitialise son PIN depuis un autre poste : tous ses appareils sont déconnectés, la clé ne vaut plus rien
  const admin = srv.client(), me = await admin.login('Administrateur', '1234'), sophie = byName(srv.app.store.db, 'Sophie Martin');
  const op = { opId: opId(), name: 'saveUser', depotId: me.depotId, at: new Date().toISOString(), params: { id: sophie.id, name: sophie.name, role: sophie.role, depotId: sophie.depotId, pin: await hashPin('97531') } };
  expect((await admin.post('/api/ops', { userId: me.user.id, ops: [op] })).json.results[0].status).toBe('ok');
  await page.reload();
  await expect(page.locator('#login')).toContainText('Cet appareil n\'est plus reconnu : tapez votre PIN.');
  await expect(touchKey(page)).toHaveCount(0);
  await typePin(page, '97531');
  await inside(page);
  expect(await sensor.count()).toBe(1);
});

online('mode serveur : coupure du réseau, l\'appareil vérifie lui-même, dans la journée seulement', async ({ page, context, srv, sensor }) => {
  await connect(page, srv, SOPHIE);
  await enable(page, SOPHIE.pin);
  await page.waitForTimeout(700); // copie locale enregistrée
  await page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); });
  // Verrouillée pour inactivité, sans réseau : la copie de l'appareil s'ouvre
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await page.route('**/api/**', (r) => r.abort());
  const lock = () => page.evaluate(async (base) => { const { endSession } = await import(`${base}js/ui/session.js`); const { state } = await import(`${base}js/ui/state.js`); endSession('Session verrouillée.', { userId: state.session.user.id }); }, `${new URL(page.url()).origin}/`);
  await lock();
  await touchKey(page).click();
  await inside(page);
  await expect(toastText(page)).toHaveText(/Hors ligne\s: vous travaillez sur la copie/);
  // Le lendemain, il faut le réseau
  await page.evaluate((k) => { const all = JSON.parse(localStorage.getItem(k)); for (const u of Object.values(all)) u.at -= 13 * 3_600_000; localStorage.setItem(k, JSON.stringify(all)); }, KEYS.knownUsers);
  await lock();
  await touchKey(page).click();
  await expect(page.locator('#login [data-err]')).toHaveText(/ne s'est pas connecté en ligne sur cet appareil depuis 12\s?heures/);
  await page.unroute('**/api/**');
  await touchKey(page).click();
  await inside(page);
  await expect(page.locator('#sync-btn')).toHaveAttribute('data-state', 'ok');
  expect(await sensor.count()).toBe(1);
  expect(context.pages()).toHaveLength(1);
});

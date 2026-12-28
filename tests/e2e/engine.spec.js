// Moteur d'affichage : mise à jour sans reconstruction (morph), saisie jamais perdue, défilement retrouvé au retour,
// feuille agrandie du pouce, listes longues, animations qui ne laissent rien derrière elles.
import { test, expect, loginDemo, login, go, db, wedge, toastText, stockedArticle } from './helpers.js';

const SOPHIE = { name: 'Sophie Martin', pin: '2345', depot: 'Paris' };

test('morph : 400 arbres tirés au hasard, résultat identique au contenu voulu', async ({ page }) => {
  await page.goto('./');
  const bad = await page.evaluate(async () => {
    const { morph } = await import(new URL('js/ui/morph.js', document.baseURI).href);
    let seed = 20260704;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    const tree = (depth) => {
      const out = [];
      const keys = [...'abcdefgh'].sort(() => rnd(3) - 1).slice(0, rnd(9));
      for (let i = 0; i < rnd(6) + (depth ? 0 : 2); i++) {
        const tag = ['div', 'p', 'button', 'ul', 'span'][rnd(5)];
        const key = rnd(3) === 0 && keys.length ? ` data-key="${keys.pop()}"` : '';
        const cls = rnd(2) ? ` class="c${rnd(3)} x${rnd(2)}"` : '';
        const extra = rnd(4) === 0 ? ` data-n="${rnd(9)}"` : '';
        out.push(`${rnd(3) ? '' : `texte ${rnd(5)} `}<${tag}${key}${cls}${extra}>${depth < 3 && rnd(3) ? tree(depth + 1) : `t${rnd(9)}`}</${tag}>`);
      }
      return out.join(rnd(2) ? '\n' : '');
    };
    const failures = [];
    for (let i = 0; i < 400; i++) {
      const make = (src) => { const t = document.createElement('div'); t.append(new DOMParser().parseFromString(`<body>${src}</body>`, 'text/html').body); return t.firstChild; };
      const a = make(tree(0));
      const src = tree(0);
      morph(a, make(src));
      const expected = make(src);
      if (a.innerHTML !== expected.innerHTML) failures.push([i, expected.innerHTML, a.innerHTML]);
    }
    return failures.slice(0, 2);
  });
  expect(bad).toEqual([]);
});

test('morph : une ligne reste la même ligne quand la liste change ; focus, curseur et volets sont conservés', async ({ page }) => {
  await page.goto('./');
  const r = await page.evaluate(async () => {
    const at = (f) => import(new URL(f, document.baseURI).href);
    const { patchHtml } = await at('js/ui/patch.js');
    const { html, raw } = await at('js/lib/text.js');
    const host = document.createElement('div');
    document.body.append(host);
    const row = (k, v = k) => html`<li data-key="${k}"><input name="n" value="${v}"><b>${v}</b></li>`;
    patchHtml(host, html`<ul>${['a', 'b', 'c'].map((k) => row(k))}</ul><details><summary>?</summary>x</details>`);
    const [a, b, c] = host.querySelectorAll('li');
    host.querySelector('details').open = true;
    const field = b.querySelector('input');
    field.focus();
    field.value = 'en cours';
    field.setSelectionRange(2, 4);
    patchHtml(host, html`<ul>${['c', 'x', 'b', 'a'].map((k) => row(k, `${k}2`))}</ul><details><summary>?</summary>y</details>`);
    const now = [...host.querySelectorAll('li')];
    const out = {
      same: now[0] === c && now[2] === b && now[3] === a,
      focus: document.activeElement === field, typed: field.value, range: [field.selectionStart, field.selectionEnd],
      others: [now[0].querySelector('input').value, now[3].querySelector('input').value], label: b.querySelector('b').textContent,
      open: host.querySelector('details').open, text: host.querySelector('details').lastChild.nodeValue,
    };
    field.blur();
    patchHtml(host, html`<ul>${['b'].map((k) => row(k, 'modèle'))}</ul>${raw('')}`);
    out.after = field.value;
    out.left = host.children.length;
    host.remove();
    return out;
  });
  expect(r).toEqual({ same: true, focus: true, typed: 'en cours', range: [2, 4], others: ['c2', 'a2'], label: 'b2', open: true, text: 'y', after: 'modèle', left: 1 });
});

test('modification venue d\'ailleurs pendant une saisie : le texte tapé et le curseur restent, l\'écran se met à jour', async ({ page, context }) => {
  await loginDemo(page, SOPHIE);
  const piece = stockedArticle(await db(page), 'Paris', 3);
  await go(page, '#/articles');
  await page.locator('#articles-list .row', { hasText: piece.name }).first().click();
  const here = page.locator('#sheet .kpi__value').first(), was = Number((await here.textContent()).replace(/\D/g, ''));
  const qty = page.locator('#sheet .adjust [name="qty"]'), min = page.locator('#sheet .level-form [name="min"]');
  await qty.fill('77'); // tapé, pas encore envoyé
  await min.click(); // le curseur est passé à un autre champ
  const other = await context.newPage(); // même appareil, autre onglet : une pièce sort du stock
  await login(other, SOPHIE);
  await go(other, '#/scan/out');
  await wedge(other, piece.ean);
  await other.getByRole('button', { name: /^Valider/ }).click();
  await expect(toastText(other)).toBeVisible();
  await expect(here).toHaveText(String(was - 1)); // la fiche ouverte se met à jour…
  await expect(qty).toHaveValue('77'); // … sans toucher à ce qui est tapé
  await expect(min).toBeFocused();
});

test('« Retour » ramène à l\'endroit exact de la liste ; un lien ouvre une nouvelle étape', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await page.locator('.tabbar [data-nav="articles"]').click();
  await expect(page.locator('#articles-list .row').first()).toBeVisible();
  await page.evaluate(() => window.scrollTo(0, 700));
  const y = await page.evaluate(() => window.scrollY);
  expect(y).toBeGreaterThan(300);
  await page.locator('.tabbar [data-nav="orders"]').click();
  await expect(page.locator('#topbar-title')).toHaveText('Commandes');
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
  await page.goBack();
  await expect(page.locator('#topbar-title')).toHaveText('Articles');
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(y);
  // Lien dans un écran, puis bouton Retour de l'application : retour à l'écran précédent (et non à l'accueil)
  await go(page, '#/orders');
  await page.evaluate(() => { const a = document.createElement('a'); a.href = '#/transfers'; a.id = 'lien'; a.textContent = 'x'; document.querySelector('#view section').prepend(a); });
  await page.locator('#lien').click();
  await expect(page.locator('#topbar-title')).toHaveText('Transferts');
  await page.locator('#btn-back').click();
  await expect(page.locator('#topbar-title')).toHaveText('Commandes');
});

test('feuille : tirée vers le haut elle prend tout l\'écran, vers le bas elle reprend sa taille puis se ferme', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await go(page, '#/journal');
  // Une feuille courte : la situation d'origine (« elle reste sur 1 ou 2 cm »)
  await page.evaluate(async () => {
    const at = (f) => import(new URL(f, document.baseURI).href);
    const { openSheet } = await at('js/ui/dialogs.js');
    const { html } = await at('js/lib/text.js');
    openSheet({ title: 'Courte', body: html`<p>Deux lignes.</p>` });
  });
  const sheet = page.locator('#sheet');
  const height = async () => (await sheet.boundingBox()).height;
  const short = await height();
  expect(short).toBeLessThan(300);
  const pull = async (dy) => {
    const b = await page.locator('#sheet .sheet__title').boundingBox();
    await page.mouse.move(b.x + 20, b.y + 10);
    await page.mouse.down();
    await page.mouse.move(b.x + 20, b.y + 10 + dy / 2, { steps: 4 });
    const during = await height();
    await page.mouse.move(b.x + 20, b.y + 10 + dy, { steps: 4 });
    await page.mouse.up();
    return during;
  };
  const during = await pull(-200);
  expect(Math.abs(during - (short + 100))).toBeLessThan(3); // elle grandit sous le doigt
  const vh = page.viewportSize().height;
  await expect.poll(height).toBeGreaterThan(vh - 40);
  await pull(220);
  await expect.poll(height).toBeLessThan(300);
  await expect(sheet).toBeVisible();
  // Appui simple sur la poignée : agrandit, puis réduit
  await page.locator('#sheet .sheet__grab').click();
  await expect.poll(height).toBeGreaterThan(vh - 40);
  await page.locator('#sheet .sheet__grab').click();
  await expect.poll(height).toBeLessThan(300);
  await pull(200);
  await expect(page.locator('#sheet[open]')).toHaveCount(0);
});

test('liste longue : 60 lignes d\'abord, la suite arrive en défilant', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  await page.evaluate(async () => {
    const { store } = await import(new URL('js/ui/state.js', document.baseURI).href);
    store.run((d) => { for (let i = 0; i < 400; i++) { const ean = String(2000000000000 + i); d.articles[ean] = { ean, name: `Essai ${i}`, family: 'Essai', ref: '', price: 1, threshold: 0, photo: '', supplierId: '', supplierRef: '', pack: 1, note: '', locations: {} }; } });
  });
  await go(page, '#/articles');
  const rows = page.locator('#articles-list .row');
  await expect.poll(() => rows.count()).toBeLessThan(240);
  await expect(page.locator('[data-more]')).toHaveCount(1);
  for (let i = 0; i < 12 && await page.locator('[data-more]').count(); i++) { await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await page.waitForTimeout(60); }
  await expect(rows).toHaveCount(417);
  await expect(page.locator('[data-more]')).toHaveCount(0);
});

test.describe('avec les animations', () => {
  test.use({ reducedMotion: 'no-preference' });

  test('la plaque touchée voyage jusqu\'à l\'en-tête, les fenêtres sortent, et rien ne reste dans la page', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await page.evaluate(() => { window.__seen = []; new MutationObserver((l) => l.forEach((m) => m.addedNodes.forEach((n) => { if (n.className && /flight|ghost-layer/.test(n.className)) window.__seen.push(n.className); }))).observe(document.body, { childList: true }); });
    await page.locator('[data-testid="tile-order"]').click();
    await expect(page.locator('#topbar-title')).toHaveText('Panier');
    await page.goBack();
    await expect(page.locator('.tile').first()).toBeVisible();
    await go(page, '#/articles');
    await page.locator('#view .row').first().click();
    await page.locator('#sheet [data-action="sheet.close"]').click();
    await expect(page.locator('#sheet[open]')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__seen)).toEqual(['flight', 'flight', 'ghost-layer']);
    await expect(page.locator('.flight, .ghost-layer')).toHaveCount(0);
    expect(await page.evaluate(() => window.__errors)).toEqual([]);
    expect(Object.keys((await db(page)).articles).length).toBe(17);
  });

  test('notification écartée d\'un glissement ; la suivante prend sa place', async ({ page }) => {
    await loginDemo(page, SOPHIE);
    await page.evaluate(async () => { const { toast } = await import(new URL('js/ui/toast.js', document.baseURI).href); toast('Première', { ms: 60_000 }); toast('Seconde', { ms: 60_000 }); });
    const first = page.locator('.toast', { hasText: 'Première' });
    await page.waitForTimeout(300);
    const b = await first.boundingBox();
    await page.mouse.move(b.x + 40, b.y + b.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + 190, b.y + b.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(first).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'Seconde' })).toBeVisible();
  });
});

test('un champ suit la pièce dont il parle : la saisie est gardée pour la même, jamais montrée pour une autre', async ({ page }) => {
  await page.goto('./');
  const values = await page.evaluate(async () => {
    const at = (path) => import(new URL(path, document.baseURI).href);
    const [{ patchHtml }, { html }] = [await at('js/ui/patch.js'), await at('js/lib/text.js')];
    const host = document.body.appendChild(document.createElement('div'));
    const show = (ean, qty) => { patchHtml(host, html`<p>${ean}</p><div class="qty"><input class="q" type="number" data-ean="${ean}" value="${qty}"></div>`); return host.querySelector('input').value; };
    show('A', 1);
    const input = host.querySelector('input');
    input.focus();
    input.value = '7';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    return [show('A', 1), show('B', 3)];
  });
  expect(values).toEqual(['7', '3']);
});

test('scanner une autre pièce pendant qu\'on tape une quantité : les deux passent en liste, avec la bonne quantité', async ({ page }) => {
  await loginDemo(page, SOPHIE);
  const d = await db(page);
  const paris = Object.values(d.depots).find((x) => x.code === 'DEP-01').id;
  const [a, b] = Object.keys(d.articles).sort((x, y) => (d.stocks[paris][y] ?? 0) - (d.stocks[paris][x] ?? 0));
  await go(page, '#/scan/in');
  await wedge(page, a);
  const qty = page.locator('.scan-card input[name="qty"]');
  await qty.click();
  await qty.fill('7');
  await wedge(page, b);
  await expect(page.getByRole('spinbutton', { name: `Quantité de ${d.articles[a].name}` })).toHaveValue('7');
  await expect(page.getByRole('spinbutton', { name: `Quantité de ${d.articles[b].name}` })).toHaveValue('1');
});

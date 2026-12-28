// Mise en page de tous les écrans, du plus petit téléphone au grand écran : rien ne déborde, aucun texte de bouton, de plaque
// ou de liste déroulante n'est coupé, et au doigt aucun champ sous 16 px (un iPhone agrandirait la page en le touchant).
import { test, expect, loginDemo, go, db, paris } from './helpers.js';

const SIZES = { 320: [320, 568], 390: [390, 844], 1024: [1024, 768], 1280: [1280, 800], 1920: [1920, 1080] };

/** Un dossier, une fiche, une commande de la démonstration : `ok` choisit lequel. */
const first = (list, ok = () => true) => Object.values(list).find(ok).id;

/** Tous les écrans ouverts à un administrateur, dans un atelier… */
function workshop(d) {
  const here = paris(d), job = first(d.jobs, (j) => j.depotId === here && j.status === 'open'), kit = first(d.kits);
  const coming = first(d.orders, (o) => o.depotId === here && o.status === 'shipped'), bought = first(d.orders, (o) => o.kind === 'supplier');
  return ['home', 'search?q=bouton', 'articles', 'plan', 'transfers', 'scan/in', 'scan/out', 'scan/transfer', 'photo', 'photo?m=product', 'labels', 'jobs', `job/${job}`, 'kits', `kit/${kit}`, `kit/${kit}/edit`, 'kit/new',
    'count', 'inventory', 'orders', 'orders?tab=past', 'order', `receive/${coming}`, `purchase/${bought}`, 'suppliers', 'levels', 'journal', 'dashboard', 'reports', 'admin',
    ...['users', 'depots', 'locations', 'import', 'export', 'settings', 'data'].map((s) => `admin?s=${s}`)];
}
/** … et ceux qui n'ont de sens que dans l'entrepôt central. */
const warehouse = (d) => ['home', 'orders', `pick/${first(d.orders, (o) => o.status === 'submitted')}`, 'purchases', 'purchases?tab=open', `preceive/${first(d.orders, (o) => o.kind === 'supplier' && o.status === 'sent')}`, 'levels', 'journal', 'dashboard'];

/** Dans la page : ce qui dépasse, ce qui est coupé, ce qui est trop petit au doigt. */
function check() {
  const edge = document.documentElement.clientWidth, inside = document.querySelector('.stage').getBoundingClientRect().left;
  const out = document.documentElement.scrollWidth > edge ? ['la page défile de côté'] : [];
  const name = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} « ${(el.selectedOptions?.[0] ?? el).textContent.trim().replace(/\s+/g, ' ').slice(0, 40)} »`;
  const shown = (sel) => [...document.querySelectorAll(sel)].filter((el) => el.getClientRects().length && !el.closest('.sr-only'));
  for (const el of shown('#view :is(h1, h2, h3, button, a, input, select, .row, .card, .kpi, .tile)')) {
    const r = el.getBoundingClientRect();
    if (r.width && (r.right > edge + 1 || r.left < inside - 1) && !el.closest('.chips, .seg, .shortcuts, .plan-scroll, .rack__scroll, [data-scroll-x]')) out.push(`déborde : ${name(el)}`);
  }
  for (const el of shown('#view :is(button, .btn, .pill, .loc, .plaque, .pick-loc, .chip, .kpi__value, .row__qty, h2, h3), .rail :is(a, button), .tabbar a, .topbar:not(.has-hero) .topbar__title')) if (el.clientWidth > 2 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline') out.push(`coupé : ${name(el)}`);
  const bar = document.querySelector('.topbar.has-hero:not(.is-scrolled)'), top = bar?.querySelector('.topbar__title');
  bar?.classList.add('is-scrolled'); // le titre de la barre ne paraît qu'une fois la page défilée
  if (top?.clientWidth > 2 && top.scrollWidth > top.clientWidth + 1) out.push(`coupé, page défilée : ${name(top)}`);
  bar?.classList.remove('is-scrolled');
  const ruler = document.createElement('span');
  ruler.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap';
  document.body.append(ruler);
  for (const el of shown('#view select')) {
    const css = getComputedStyle(el);
    for (const p of ['fontFamily', 'fontSize', 'fontWeight', 'fontStretch', 'letterSpacing']) ruler.style[p] = css[p];
    ruler.textContent = el.selectedOptions[0]?.textContent ?? '';
    const room = el.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    if (ruler.offsetWidth > room + 1) out.push(`choix coupé (${Math.round(ruler.offsetWidth)} px pour ${Math.round(room)}) : ${name(el)}`);
  }
  ruler.remove();
  if (matchMedia('(pointer: coarse)').matches) for (const el of shown('#view :is(input:not([type=checkbox], [type=radio], [type=file], [type=range]), select, textarea)')) if (parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`champ sous 16 px : ${name(el)}`);
  return [...new Set(out)].slice(0, 5);
}

for (const [name, [width, height]] of Object.entries(SIZES)) {
  test.describe(`${name} px`, () => {
    test.use({ viewport: { width, height }, hasTouch: width < 1200 });
    for (const [place, screens] of [['Paris', workshop], ['Entrepôt central', warehouse]]) test(`rien ne déborde, rien n'est coupé : ${place}`, async ({ page }) => {
      test.setTimeout(90_000);
      await loginDemo(page, { depot: place });
      const wrong = [];
      for (const screen of screens(await db(page))) {
        await go(page, `#/${screen}`);
        await page.waitForTimeout(110);
        const list = await page.evaluate(check);
        if (!(await page.evaluate(() => location.hash)).startsWith(`#/${screen}`)) list.unshift('un autre écran s\'est affiché');
        if (list.length) wrong.push(`${screen} — ${list.join(' | ')}`);
      }
      expect(wrong).toEqual([]);
    });
  });
}

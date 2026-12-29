// Guide d'utilisation (docs/guide-utilisateur.pdf) : ouvre l'application sur ses données de démonstration, fait chaque geste,
// photographie l'écran, puis compose les pages. Le guide montre donc toujours l'application telle qu'elle est.
//   npm run guide                  tout le guide
//   npm run guide -- lot fiche     ces pages seulement, dans test-results/guide.pdf (pour travailler une page)
// Textes et gestes : guide/pages.js. Une page trop longue, un geste impossible ou un repère qui en touche un autre : le guide
// n'est pas écrit et le problème est nommé.
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { html, raw, plural } from '../js/lib/text.js';
import { createServer } from '../tests/serve.js';
import { openApp } from './guide/app.js';
import { COVER, INDEX, PARTS } from './guide/pages.js';

const MAX_PAGES = 40, MAX_WORDS = 62, HANDS = 4; // HANDS : écrans photographiés en même temps
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path));
const only = process.argv.slice(2);
const parts = only.length ? PARTS.map((p) => ({ ...p, pages: p.pages.filter((x) => only.includes(x.id)) })).filter((p) => p.pages.length) : PARTS;
const pages = parts.flatMap((p) => p.pages);

// ── Écrans ──
/** Fait les gestes d'une page et photographie chaque écran ; `at` : où se trouve, sur l'image, ce que chaque numéro désigne. */
async function shoot(browser, base, page) {
  if (!page.screens) return [];
  const app = await openApp(browser, base, page), shots = [];
  for (const s of page.screens) {
    await s.go(app);
    await app.rest();
    const { width, height } = app.p.viewportSize();
    const at = [];
    for (const [n, target] of Object.entries(s.marks ?? {})) {
      const box = await app.p.locator(target).first().boundingBox();
      if (!box || box.y < 0 || box.y + box.height / 2 > height) throw new Error(`le repère ${n} (${target}) n'est pas à l'écran`);
      at.push({ n: Number(n), x: box.x / width, right: (box.x + box.width) / width, y: (box.y + Math.min(box.height, 120) / 2) / height });
    }
    shots.push({ body: await app.p.screenshot({ type: 'jpeg', quality: 74 }), at, ratio: height / width });
  }
  await app.close();
  return shots;
}

async function shootAll(browser, base) {
  const shots = new Map(), queue = [...pages], failed = [];
  await Promise.all(Array.from({ length: HANDS }, async () => {
    for (let page = queue.shift(); page; page = queue.shift()) {
      try { shots.set(page.id, await shoot(browser, base, page)); } catch (e) { failed.push(`${page.id} : ${e.message.split('\n')[0]}`); }
    }
  }));
  if (failed.length) throw new Error(`écrans impossibles à photographier\n  ${failed.join('\n  ')}`);
  return shots;
}

// ── Mise en page (en pixels ; une page : 1280 × 720, la scène à droite : 800 × 720) ──
const STAGE = 800, SHEET = 720;
/** Largeur et place de chaque écran : seul, posé au bas de la page ; à deux, côte à côte ; grand écran, à fond perdu. */
function place(shots, wide) {
  if (wide) return [{ left: 0, top: 0, width: STAGE, height: SHEET }];
  const [width, gap] = shots.length > 1 ? [304, 64] : [328, 236];
  return shots.map((s, i) => { const height = width * s.ratio; return { left: gap + i * (width + gap), top: SHEET - 2 * width, width, height }; });
}

/** Le numéro d'une étape, relié par un trait fin à l'endroit de l'écran où elle se fait : du côté le plus proche. */
function mark({ n, x, right, y }, box) {
  const side = x + right > 1.3 ? 'right' : 'left', out = box.left === 0 ? 14 : 22;
  const inside = Math.max(0, side === 'left' ? x : 1 - right) * box.width, reach = out + (inside < 44 ? inside : 0); // jusqu'à l'élément s'il est tout près du bord
  const left = side === 'left' ? box.left - out : box.left + box.width - (reach - out);
  return html`<i class="mark mark--${side}" style="left:${left.toFixed(1)}px;top:${(box.top + y * box.height).toFixed(1)}px;width:${reach.toFixed(1)}px"><b>${n}</b></i>`;
}

function stage(page, shots) {
  const boxes = place(shots, page.wide);
  return html`<div class="stage">${shots.map((s, i) => {
    const { left, top, width, height } = boxes[i], { say, alt } = page.screens[i];
    return html`<figure class="shot" style="left:${left}px;top:${top}px;width:${width}px;height:${height}px"><img src="http://guide/${page.id}-${i}.jpg" alt="${alt ?? say}">${say ? html`<figcaption class="small">${say}</figcaption>` : ''}</figure>
      ${s.at.map((m) => mark(m, boxes[i]))}`;
  })}</div>`;
}

/** Apostrophes typographiques ; un bouton cité ne se coupe pas en bout de ligne. */
const typeset = (safe) => raw(String(safe).replace(/&#39;|'/g, '’').replace(/«[^»]{1,26}»/g, (label) => label.replaceAll(' ', '\u00a0')));
const foot = (n, real) => html`<p class="foot small"><span>${real ? 'Écrans réels, données de démonstration' : ''}</span><span>${n}</span></p>`;
const step = (text, i) => html`<li><span class="small">${i + 1}</span><span>${text}</span></li>`;
const sheet = (page, n, shots) => html`<section class="page" id="${page.id}">
  <div class="text"><h3>${page.title}</h3><p class="lead">${page.lead}</p></div>
  ${page.steps ? html`<div class="steps"><ol>${page.steps.map(step)}</ol>${page.note ? html`<p class="small">${page.note}</p>` : ''}</div>` : ''}
  ${page.body ?? stage(page, shots)}${foot(n, page.screens)}</section>`;

function book(shots) {
  let n = only.length ? 0 : 2; // couverture et sommaire
  const numbered = parts.map((p) => { const from = ++n; return { ...p, from, pages: p.pages.map((x) => ({ ...x, n: ++n })), to: n }; });
  const front = only.length ? '' : html`<section class="page page--cover"><p class="small">${COVER.kicker}</p><h1>${COVER.title}</h1></section>
    <section class="page"><div class="text"><h2>${INDEX.title}</h2><p class="lead">${INDEX.lead}</p></div>
      <nav class="index">${numbered.map((p) => html`<section><p class="small">${p.title}</p>${p.pages.map((x) => html`<a href="#${x.id}"><span>${x.short}</span><span class="small">${x.n}</span></a>`)}</section>`)}</nav>${foot(2)}</section>`;
  return { n, doc: typeset(html`${front}${numbered.map((p) => html`<section class="page page--part"><p class="small">Pages ${p.from + 1} à ${p.to}</p><h2>${p.title}</h2></section>
    ${p.pages.map((x) => sheet(x, x.n, shots.get(x.id)))}`)}`) };
}

// ── Contrôles, dans la page composée ──
function flaws({ MAX_WORDS }) {
  const bad = [], hit = (a, b, gap = 0) => a.left < b.right + gap && b.left < a.right + gap && a.top < b.bottom + gap && b.top < a.bottom + gap;
  if (![...document.fonts].every((f) => f.status === 'loaded')) bad.push('la police n\'est pas chargée');
  for (const page of document.querySelectorAll('.page')) {
    const name = page.id || page.querySelector('h1, h2').textContent, edge = page.getBoundingClientRect();
    const say = (what) => bad.push(`${name} : ${what}`);
    const blocks = [...page.querySelectorAll('.text, .steps, .foot, .index, table')].map((el) => [el.className || 'tableau', el.getBoundingClientRect()]);
    blocks.forEach(([a, r], i) => {
      if (r.right > edge.right - 40 || r.bottom > edge.bottom - 40) say(`« ${a} » sort de la page`);
      for (const [b, q] of blocks.slice(i + 1)) if (hit(r, q, 18)) say(`« ${a} » touche « ${b} »`);
    });
    const marks = [...page.querySelectorAll('.mark b')].map((el) => [el.textContent, el.getBoundingClientRect()]);
    marks.forEach(([a, r], i) => { for (const [b, q] of marks.slice(i + 1)) if (hit(r, q, 2)) say(`les repères ${a} et ${b} se touchent`); });
    for (const img of page.querySelectorAll('img')) if (!img.naturalWidth) say('image absente');
    const words = [...page.querySelectorAll('.lead, .steps')].map((el) => el.textContent).join(' ').split(/\s+/).filter((w) => /[\p{L}\d]/u.test(w)).length;
    if (words > MAX_WORDS) say(`${words} mots, ${MAX_WORDS} au plus`);
  }
  return bad;
}

// ── Fabrication ──
const started = Date.now();
const server = createServer();
await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
const exe = process.env.CHROMIUM_PATH || (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined);
const browser = await chromium.launch({ executablePath: exe });
try {
  const shots = await shootAll(browser, `http://localhost:${server.address().port}/spare-part/`); // « localhost » : Face ID refuse une adresse en chiffres
  const { doc, n } = book(shots);
  if (n > MAX_PAGES) throw new Error(`${n} pages, ${MAX_PAGES} au plus`);
  const p = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await p.route('http://guide/**', (route) => {
    const [, id, i] = /\/([\w-]+)-(\d+)\.jpg$/.exec(route.request().url()) ?? [];
    if (id) return route.fulfill({ contentType: 'image/jpeg', body: shots.get(id)[i].body });
    if (route.request().url().endsWith('/icon.png')) return route.fulfill({ contentType: 'image/png', body: read('icons/icon-512.png') });
    return route.fulfill({ contentType: 'text/html; charset=utf-8', body: String(html`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>MODE Stock — ${typeset(html`${COVER.kicker}`)}</title>
      <style>@font-face{font-family:Guide;src:url(data:font/woff2;base64,${read('scripts/guide/archivo-regular.woff2').toString('base64')}) format("woff2")}
      ${raw(read('scripts/guide/style.css').toString())}</style></head><body>${doc}</body></html>`) });
  });
  await p.goto('http://guide/', { waitUntil: 'load' });
  await p.evaluate(() => document.fonts.ready);
  const bad = await p.evaluate(flaws, { MAX_WORDS });
  if (bad.length) throw new Error(`pages à reprendre\n  ${bad.join('\n  ')}`);
  const out = join(root, only.length ? 'test-results/guide.pdf' : 'docs/guide-utilisateur.pdf');
  mkdirSync(dirname(out), { recursive: true });
  await p.pdf({ path: out, printBackground: true, preferCSSPageSize: true, tagged: true, outline: true });
  console.log(`✓ ${out} : ${plural(n, 'page')}, ${(statSync(out).size / 1e6).toFixed(1).replace('.', ',')} Mo, en ${Math.round((Date.now() - started) / 1000)} s`);
} catch (e) {
  console.error(`Guide non écrit : ${e.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}

// Contrôles statiques du code source : hygiène (imports inutilisés) et sécurité (XSS, CSP).
// Ils échouent dès qu'une règle d'équipe est enfreinte — avant même d'ouvrir un navigateur.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? walk(p) : [p]; });
const jsFiles = walk(join(root, 'js')).filter((f) => f.endsWith('.js'));
const serverFiles = readdirSync(join(root, 'server')).filter((n) => n.endsWith('.js')).map((n) => join(root, 'server', n));
const scriptFiles = walk(join(root, 'scripts')).filter((f) => f.endsWith('.js'));
const rel = (f) => relative(root, f);
const src = (f) => readFileSync(f, 'utf8');
const esc = (n) => n.replace(/[$]/g, '\\$&');
/** Nombre d'occurrences d'un identifiant (bornes correctes y compris pour `$`). */
const count = (text, name) => text.split(new RegExp(`(?<![\\w$])${esc(name)}(?![\\w$])`)).length - 1;
/** Sans les commentaires (« image/* » n'en ouvre pas un). */
const noComments = (s) => s.replace(/(^|\s)\/\*[\s\S]*?\*\//g, '$1').replace(/(^|\s)\/\/ .*$/gm, '$1');

test('syntaxe valide de tous les modules (application, serveur, outils), sans navigateur', () => {
  const bad = [];
  for (const f of [...jsFiles, ...serverFiles, ...scriptFiles, join(root, 'sw.js')]) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' });
    if (r.status !== 0) bad.push(`${rel(f)} : ${r.stderr.split('\n').find((l) => /Error/.test(l)) ?? r.stderr}`);
  }
  assert.deepEqual(bad, []);
});

test('aucun import inutilisé', () => {
  const bad = [];
  for (const f of [...jsFiles, ...serverFiles, ...scriptFiles]) {
    const text = src(f);
    for (const m of text.matchAll(/import\s*\{([^}]+)\}\s*from\s*['"][^'"]+['"]/g)) {
      for (const raw of m[1].split(',')) {
        const name = raw.trim().split(/\s+as\s+/).pop().trim();
        if (!name) continue;
        if (count(text, name) < 2) bad.push(`${rel(f)} : « ${name} » importé mais jamais utilisé`);
      }
    }
    for (const m of text.matchAll(/import\s+(\w+)\s+from/g)) {
      if (count(text, m[1]) < 2) bad.push(`${rel(f)} : import par défaut « ${m[1]} » inutilisé`);
    }
  }
  assert.deepEqual(bad, []);
});

test('toute fonction partagée appelée dans un module y est importée ou définie (sinon : écran blanc à l\'exécution)', () => {
  const shared = new Set(jsFiles.flatMap((f) => [...src(f).matchAll(/^export (?:async )?(?:function|const|class) ([\w$]+)/gm)].map((m) => m[1])));
  const bad = [];
  for (const f of jsFiles) {
    const text = noComments(src(f));
    const called = new Set([...text.matchAll(/(?<![\w$.'"-])([a-zA-Z$][\w$]*)(?:\(|(?<=\bhtml)`)/g)].map((m) => m[1]).filter((n) => shared.has(n)));
    for (const n of called) {
      const known = new RegExp(`(?:function\\*?|const|let|class|as)\\s+${esc(n)}(?![\\w$])|[{(,[]\\s*${esc(n)}\\s*(?:[,})\\]=]|$)|(?<![\\w$])${esc(n)} =>|^\\s+(?:async )?${esc(n)}\\([^)]*\\) \\{`, 'm');
      if (!known.test(text)) bad.push(`${rel(f)} : « ${n} » appelé sans être importé`);
    }
  }
  assert.deepEqual(bad, []);
});

test('aucun export de simple ré-export d\'imports (réflexe de masquage d\'imports inutiles)', () => {
  const bad = [];
  for (const f of jsFiles) {
    const text = src(f);
    const imported = new Set([...text.matchAll(/import\s*\{([^}]+)\}/g)].flatMap((m) => m[1].split(',').map((s) => s.trim().split(/\s+as\s+/).pop())));
    for (const m of text.matchAll(/^export\s*\{([^}]+)\}\s*;?\s*$/gm)) {
      const names = m[1].split(',').map((s) => s.trim());
      if (names.some((n) => imported.has(n))) bad.push(`${rel(f)} : export { ${names.join(', ')} } ré-exporte des imports`);
    }
  }
  // Ré-exports volontaires (façades) : liste blanche explicite
  const allowed = new Set(['js/ui/dom.js : export { html } ré-exporte des imports']);
  assert.deepEqual(bad.filter((b) => !allowed.has(b)), []);
});

// ── Code mort : ce que plus rien n'emploie est retiré, pas gardé « au cas où » ──
const page = src(join(root, 'index.html'));
const styles = readdirSync(join(root, 'css')).map((n) => noComments(src(join(root, 'css', n)))).join('\n');

test('aucun export que personne n\'importe (application, serveur, tests)', () => {
  const all = [...jsFiles, ...serverFiles, ...walk(join(root, 'tests')).filter((f) => f.endsWith('.js')), join(root, 'sw.js')];
  const taken = new Set(), whole = new Set();
  for (const f of all) {
    const text = src(f);
    for (const m of text.matchAll(/(?:import|export)\s*\{([^}]+)\}\s*from/g)) for (const n of m[1].split(',')) taken.add(n.trim().split(/\s+as\s+/)[0]);
    for (const m of text.matchAll(/\{([^}]*)\}\s*=\s*await import\(/g)) for (const n of m[1].split(',')) taken.add(n.trim().split(/\s*:\s*/)[0]);
    for (const m of text.matchAll(/import\s+\*\s+as\s+\w+\s+from\s+'[^']*\/([\w-]+\.js)'/g)) whole.add(m[1]);
  }
  const bad = [];
  for (const f of [...jsFiles, ...serverFiles]) {
    if (whole.has(f.split('/').pop())) continue; // importé en bloc (import * as …)
    for (const m of src(f).matchAll(/^export (?:async )?(?:function\*?|const|let|class) ([\w$]+)/gm)) if (!taken.has(m[1])) bad.push(`${rel(f)} : ${m[1]}`);
  }
  assert.deepEqual(bad, []);
});

test('aucune icône, aucune classe, aucune variable CSS sans emploi', () => {
  const code = jsFiles.map((f) => noComments(src(f))).join('\n') + page;
  const has = (word) => new RegExp(`(?<![\\w-])${esc(word)}(?![\\w-])`).test(code);
  const icons = [...page.matchAll(/<symbol id="i-([\w-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(icons.filter((n) => !new RegExp(`['"\`]${n}['"\`]|#i-${n}(?![\\w-])`).test(code)), [], 'icônes du sprite que rien n\'affiche');
  // Une classe assemblée (`due--${ton}`) est reconnue à son début ; posée par la bibliothèque de lecture : qr-shaded-region
  const built = [...new Set([...code.matchAll(/([a-zA-Z][\w-]*[-_][a-z]?)\$\{/g)].map((m) => m[1]))];
  const classes = new Set([...styles.replace(/\{[^{}]*\}/g, '{}').matchAll(/\.([a-zA-Z_][\w-]*)/g)].map((m) => m[1]));
  assert.deepEqual([...classes].filter((c) => !has(c) && !built.some((b) => c.startsWith(b))), [], 'classes CSS que rien ne pose');
  const vars = new Set([...styles.matchAll(/(?<![\w-])(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const read = new Set([...(styles + code).matchAll(/var\(\s*(--[\w-]+)/g), ...code.matchAll(/['"`](--[\w-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...vars].filter((v) => !read.has(v)), [], 'variables CSS que rien ne lit');
});

test('guide d\'utilisation : chaque bouton cité existe dans l\'application (sinon le texte a vieilli, et le PDF avec lui)', () => {
  const plain = (text) => text.replaceAll('\\\'', '\'');
  const app = plain(jsFiles.map(src).join('\n'));
  const elsewhere = ['Partager', 'Sur l\'écran d\'accueil', 'Ouvrir avec Face ID']; // écrits par l'iPhone, ou composés par l'application
  const cited = [...plain(noComments(src(join(root, 'scripts/guide/pages.js')))).matchAll(/« (.+?) »/g)].map((m) => m[1]);
  assert.ok(cited.length > 60, `${cited.length} citations reconnues`);
  assert.deepEqual(cited.filter((label) => !elsewhere.includes(label) && !app.includes(label)), []);
});

test('aucun gestionnaire en ligne ni style en ligne dans les gabarits JS', () => {
  const bad = [];
  for (const f of jsFiles) {
    const text = src(f);
    if (/\bon(click|input|change|submit|keydown|keyup|load|error)\s*=\s*["'`]/.test(text)) bad.push(`${rel(f)} : gestionnaire en ligne`);
    // Seules les variables CSS (--w, --h…) sont tolérées : elles portent une donnée, pas de la mise en forme.
    for (const m of text.matchAll(/style="([^"]*)"/g)) if (!/^(--[a-z-]+:[^;"]*;?)+$/.test(m[1]) && !/^\$\{cssVars\(/.test(m[1])) bad.push(`${rel(f)} : style en ligne « ${m[1].slice(0, 40)} » (utiliser une classe)`);
  }
  assert.deepEqual(bad, []);
});

test('index.html : aucun script/style/gestionnaire en ligne, CSP présente', () => {
  const html = src(join(root, 'index.html'));
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'script en ligne');
  assert.ok(!/\son[a-z]+\s*=/i.test(html.replace(/<!--[\s\S]*?-->/g, '')), 'gestionnaire en ligne');
  assert.ok(!/<style[\s>]/i.test(html), 'balise <style>');
  const csp = /Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
  assert.match(csp, /default-src 'none'/);
  assert.match(csp, /script-src 'self'(;|$)/, 'script-src doit être \'self\' seul (pas d\'unsafe-inline/eval)');
  assert.ok(!/unsafe-eval|script-src[^;]*unsafe-inline/.test(csp));
  assert.match(csp, /connect-src 'self' https:\/\/api\.anthropic\.com/);
  assert.ok(!/https?:\/\/(?!api\.anthropic\.com)[^"'\s]+\.(js|css|woff2?)/i.test(html), 'ressource tierce');
});

test('aucune interpolation d\'attribut non quotée dans les gabarits html``', () => {
  const bad = [];
  for (const f of jsFiles) {
    for (const m of src(f).matchAll(/\s[a-z-]+=\$\{/g)) bad.push(`${rel(f)} : attribut non quoté « ${m[0].trim()} »`);
  }
  assert.deepEqual(bad, []);
});

test('attributs ARIA d\'état : html`` ignore les booléens, il faut String(…)', () => {
  const bad = [];
  for (const f of jsFiles) {
    for (const m of src(f).matchAll(/aria-(pressed|selected|checked|expanded|current|busy)="\$\{(?!String\()([^}]*)\}"/g)) bad.push(`${rel(f)} : aria-${m[1]}="\${${m[2]}}" rendrait un attribut vide`);
  }
  assert.deepEqual(bad, []);
});

test('accessibilité : pas d\'aria-label sur un <span> sans rôle (attribut interdit, ignoré par les lecteurs d\'écran)', () => {
  const bad = [];
  for (const f of jsFiles) for (const m of src(f).matchAll(/<span(?![^>]*\srole=)[^>]*\saria-label=/g)) bad.push(`${rel(f)} : ${m[0].slice(0, 60)}`);
  assert.deepEqual(bad, []);
});

test('innerHTML : uniquement via setHtml (SafeHtml), jamais avec une chaîne', () => {
  const bad = [];
  for (const f of jsFiles) {
    const text = src(f);
    for (const m of text.matchAll(/\.(innerHTML|outerHTML)\s*=|insertAdjacentHTML\s*\(|document\.write\s*\(/g)) {
      if (rel(f) !== 'js/ui/dom.js') bad.push(`${rel(f)} : ${m[0]}`);
    }
    if (/\beval\s*\(|new Function\s*\(/.test(text)) bad.push(`${rel(f)} : eval/new Function`);
  }
  assert.deepEqual(bad, []);
});

test('toute action data-action utilisée dans les gabarits est enregistrée, et toute action enregistrée est utilisée', () => {
  const used = new Set(), defined = new Set();
  for (const f of jsFiles) {
    const text = src(f);
    for (const m of text.matchAll(/data-(?:action|input|change|submit|enter)="([a-z.]+)"/g)) used.add(m[1]);
    for (const m of text.matchAll(/^\s+(?:async\s+)?['"]([a-z]+\.[a-z.]+)['"]\s*[:(]/gm)) defined.add(m[1]);
  }
  const missing = [...used].filter((u) => !defined.has(u));
  assert.deepEqual(missing, [], `actions utilisées mais non définies : ${missing}`);
  const all = jsFiles.map((f) => noComments(src(f))).join('\n') + page; // un nom peut aussi être passé à un composant, ou assemblé (`unlock.${…}`)
  const idle = [...defined].filter((d) => all.split(new RegExp(`(?<![\\w.])${d.replaceAll('.', '\\.')}(?![\\w.])`)).length < 3 && !all.includes(`"${d.split('.')[0]}.\${`));
  assert.deepEqual(idle, [], `actions que rien ne déclenche : ${idle}`);
});

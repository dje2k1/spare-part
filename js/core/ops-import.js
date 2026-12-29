// Import du catalogue : reconnaissance des colonnes d'un fichier, aperçu, écriture ; et pièces suggérées par l'analyse
// photo. Mêmes règles que ops.js : tout est validé avant la première écriture, une ligne douteuse est laissée de côté avec
// sa raison plutôt que devinée.
import { LIMITS } from './config.js';
import { locCode, stockOf, resolveEan, articleLocations } from './queries.js';
import { isCode, hasValidCheck, internalEan, nextInternalEan } from '../lib/ean.js';
import { intIn, toMoney, fold, plural } from '../lib/text.js';
import { normHeader } from '../lib/csv.js';
import { fail, own, obj, need, depotFor, clean, newId, audit, logMove, setStock, parseLocCode, initStocks, readParts } from './ops-kit.js';
import { kitName, saveKit } from './ops-work.js';

/** Ce qu'une colonne peut contenir : [rôle, libellé, titres reconnus (en-tête normalisé : voir csv.js)]. */
export const COLUMNS = [
  ['ean', 'Code-barres', ['ean13', 'ean', 'gtin', 'codebarres', 'codebarre', 'barcode', 'code']],
  ['name', 'Désignation', ['name', 'nom', 'designation', 'libelle', 'article', 'description']],
  ['ref', 'Référence', ['ref', 'reference', 'codearticle', 'refarticle', 'sku', 'code']],
  ['family', 'Famille', ['family', 'famille', 'categorie', 'rayon']],
  ['price', 'Prix', ['price', 'prix', 'prixunitaire', 'pu', 'prixht', 'puht']],
  ['threshold', 'Seuil d\'alerte', ['threshold', 'seuil', 'seuilalerte', 'min', 'stockmini', 'stockmin', 'mini']],
  ['stock', 'Quantité', ['stock', 'quantite', 'qte', 'qty', 'quantiteenstock', 'stockactuel']],
  ['place', 'Emplacement', ['place', 'emplacement', 'rangement', 'casier', 'location', 'loc']],
  ['pack', 'Conditionnement', ['pack', 'conditionnement', 'colisage', 'lot']],
  ['supplier', 'Fournisseur', ['supplier', 'fournisseur']],
  ['supplierRef', 'Réf. fournisseur', ['supplierref', 'reffournisseur', 'referencefournisseur', 'codefournisseur']],
];
const ALIASES = Object.fromEntries(COLUMNS.map(([role, , names]) => [role, names]));
const TITLE = Object.fromEntries(COLUMNS.map(([role, label]) => [role, label]));

/** Colonnes de l'export « catalogue complet » : les titres de l'import, le fichier se modifie dans un tableur et se réimporte tel quel. */
export const catalogueColumns = (db) => [
  ...['ean', 'name', 'ref', 'family', 'price', 'threshold'].map((role) => ({ label: TITLE[role], get: (a) => a[role] })),
  { label: TITLE.pack, get: (a) => a.pack || 1 },
  { label: TITLE.supplier, get: (a) => db.suppliers[a.supplierId]?.name ?? '' },
  { label: TITLE.supplierRef, get: (a) => a.supplierRef },
  ...Object.values(db.depots).flatMap((d) => [
    { label: `${TITLE.stock} ${d.code || d.name}`, get: (a) => stockOf(db, d.id, a.ean) },
    { label: `${TITLE.place} ${d.code || d.name}`, get: (a) => articleLocations(db, a.ean, d.id).map(locCode).join(', ') },
  ]),
];
const pick = (row, keys) => { for (const k of keys) if (Object.hasOwn(row, k) && String(row[k]).trim() !== '') return row[k]; return ''; };

/**
 * Rôle probable de chaque colonne d'un tableau (voir lib/tabular.js) : par son titre, sinon par ce qu'elle contient.
 * Une colonne « Quantité Lyon » ou « Emplacement Lyon » n'est proposée qu'au dépôt de Lyon.
 * @returns {Record<string, number>} rôle → indice de colonne (-1 : aucune)
 */
export function guessColumns({ columns, rows }, { depot, depots = [] } = {}) {
  const roles = Object.fromEntries(COLUMNS.map(([role]) => [role, -1]));
  const free = (i) => !Object.values(roles).includes(i);
  const titled = (names) => names.map((n) => columns.findIndex((c, i) => c.key === n && free(i))).filter((i) => i >= 0);
  const share = (i, test) => { const seen = rows.slice(0, 200).map((r) => r.cells[i] ?? '').filter(Boolean); return seen.length ? seen.filter(test).length / seen.length : 0; };
  // Le code-barres se reconnaît d'abord à ses chiffres : une colonne « Code » contient souvent des références maison
  const codes = [...titled(ALIASES.ean), ...[...columns.keys()].filter((i) => /^(?:n|no|num|numero|code)?ean|codebarre|barcode|gtin/.test(columns[i].key))];
  roles.ean = codes.find((i) => share(i, (v) => isCode(readCode(v))) > 0.5) ?? [...columns.keys()].find((i) => share(i, (v) => /^\d{13}$/.test(v) || hasValidCheck(readCode(v)) === true) > 0.5) ?? codes[0] ?? -1;
  for (const [role, , names] of COLUMNS) if (roles[role] < 0) roles[role] = titled(names)[0] ?? -1;
  // Titres approchants (« Désignation produit », « Nom du fournisseur ») : le mot reconnu le plus long l'emporte
  const sites = [depot, ...depots].filter(Boolean).flatMap((d) => [d.code, d.name, d.location].map(normHeader).filter((x) => x.length > 2).map((x) => ({ x, mine: d.id === depot?.id })));
  /** Dépôt cité dans un titre : le nom le plus long (« DEP-12 » n'est pas « DEP-1 »), le dépôt courant à égalité. */
  const cited = (key) => sites.filter((s) => key.includes(s.x)).sort((a, b) => b.x.length - a.x.length || Number(b.mine) - Number(a.mine))[0];
  const near = [];
  for (const [role, , names] of COLUMNS) {
    if (roles[role] >= 0 || role === 'ean') continue;
    columns.forEach(({ key }, i) => {
      if (!free(i)) return;
      const len = Math.max(0, ...names.filter((n) => key.startsWith(n) || (role !== 'stock' && n.length > 4 && key.includes(n))).map((n) => n.length));
      const site = cited(key), local = Boolean(site?.mine);
      if (role === 'stock' && key.includes('max')) return;
      if ((role === 'stock' || role === 'place') && site && !local) return;
      if (len) near.push({ role, i, rank: len + (local ? 100 : 0) });
    });
  }
  for (const { role, i } of near.sort((a, b) => b.rank - a.rank || a.i - b.i)) if (roles[role] < 0 && free(i)) roles[role] = i;
  if (roles.name < 0) roles.name = [...columns.keys()].find((i) => free(i) && share(i, (v) => /\p{L}{3}/u.test(v)) > 0.5) ?? -1;
  return roles;
}

/** Lignes du tableau rangées par rôle, prêtes pour `importCatalogue` (l'apostrophe qui protège une cellule de notre CSV est retirée). */
export function rowsFor({ rows }, roles) {
  const used = COLUMNS.filter(([role]) => roles[role] >= 0).map(([role, , [key]]) => [key, roles[role]]);
  const cell = (cells, i) => (cells[i] ?? '').replace(/^'(?=[=+\-@])/, '').slice(0, 200);
  return rows.map(({ cells, line }) => ({ _line: line, ...Object.fromEntries(used.map(([key, i]) => [key, cell(cells, i)]).filter(([, v]) => v !== '')) }));
}

const quoted = (v, max = 20) => `« ${clean(v, max)} »`;
/** « R1-A2, R3-B1 » → emplacements lus, le premier par défaut ; null si l'un d'eux n'en est pas un. */
function readPlaces(raw) {
  try { return [...new Map(String(raw).split(/[,;|]/).map((s) => s.trim()).filter(Boolean).map((s) => { const x = parseLocCode(s); return [x.code, x]; })).values()]; } catch { return null; }
}

/** Un tableur a remplacé le code par une valeur arrondie (« 3,70009E+12 ») : ses derniers chiffres sont perdus. */
const ROUNDED = /^\d(?:[.,]\d+)?E\+?\d+$/i;
/** Code écrit par un tableur ou une personne → code-barres : espaces et « ,00 » retirés, zéros de tête rendus (la clé fait foi). */
function readCode(raw) {
  const s = String(raw).replace(/\s/g, '').replace(/^(\d+)[.,]0+$/, '$1');
  const full = /^\d{7}$/.test(s) ? `0${s}` : /^\d{9,11}$/.test(s) ? s.padStart(12, '0') : s;
  return hasValidCheck(full) ? full : s;
}
/** Texte → code de la pièce qui le porte ; `null` s'il désigne plusieurs pièces. */
function indexBy(db, field) {
  const m = new Map();
  for (const a of Object.values(db.articles)) { const k = fold(a[field]); if (k) m.set(k, m.has(k) ? null : a.ean); }
  return m;
}

/**
 * Importe des lignes `{ _line, ean13, name, … }`. Une pièce se reconnaît à son code-barres ; une ligne qui n'en a pas, à sa
 * référence ou, faute de référence, à sa désignation : le même fichier se réimporte donc sans créer de doublon. Une pièce
 * déjà connue est complétée, jamais vidée : une case absente laisse la valeur en place. Options :
 *   `dryRun` : aperçu, rien n'est écrit ;
 *   `applyStock` : reprend les quantités dans le dépôt courant (écart tracé en « inventaire ») ;
 *   `applyPlaces` : range les pièces aux emplacements indiqués dans le dépôt courant (créés au besoin) ;
 *   `makeCodes` : crée aussi les nouvelles pièces sans code-barres, avec un code interne ;
 *   `makeSuppliers` : crée les fournisseurs cités qui n'existent pas encore.
 */
export function importCatalogue(db, ctx, rows, { dryRun = false, applyStock = false, applyPlaces = false, makeCodes = false, makeSuppliers = false } = {}) {
  need(ctx, 'import');
  if (makeSuppliers) need(ctx, 'supplier.manage');
  const depot = depotFor(db, ctx, ctx.depotId);
  if (!Array.isArray(rows)) fail('Fichier illisible.');
  if (rows.length > LIMITS.rows) fail(`Fichier trop volumineux : ${LIMITS.rows} lignes maximum.`);
  const report = { total: rows.length, created: 0, updated: 0, unchanged: 0, stockSet: 0, placed: 0, newPlaces: 0, codeless: 0, coded: [], newSuppliers: [], skipped: [] };
  const seen = new Map(); // identité de la pièce → ligne où elle figure déjà
  const plan = [];
  const suppliers = new Map(Object.values(db.suppliers).map((x) => [x.name.toLowerCase(), x]));
  const absent = new Map(); // fournisseurs cités et inconnus : nom en minuscules → nom écrit
  const byRef = indexBy(db, 'ref'), byName = indexBy(db, 'name');
  let lastCode = '';
  const freshCode = () => {
    lastCode = lastCode ? internalEan(Number(lastCode.slice(3, 12)) + 1)
      : nextInternalEan([...Object.keys(db.articles), ...rows.map((r) => readCode(pick(obj(r), ALIASES.ean)))]);
    return lastCode;
  };

  for (const raw of rows) {
    const row = obj(raw);
    const line = Number.isInteger(row._line) ? row._line : 0;
    const skip = (reason) => report.skipped.push({ line, reason });
    const typed = String(pick(row, ALIASES.ean)).trim();
    const name = clean(pick(row, ALIASES.name), LIMITS.name);
    let ref = clean(pick(row, ALIASES.ref), LIMITS.ref);
    if (!typed && !name && !ref) continue;
    if (ROUNDED.test(typed)) { skip(`code ${quoted(typed)} arrondi par le tableur : importez plutôt le classeur Excel`); continue; }
    const code = readCode(typed);
    let ean = isCode(code) ? resolveEan(db, code) ?? code : '';
    let identity = ean.replace(/^0+/, ''), label = `du code ${ean}`;
    if (!ean) {
      ref ||= clean(typed, LIMITS.ref); // un code maison sert de référence
      const known = ref ? byRef.get(fold(ref)) : byName.get(fold(name));
      if (known === null) { skip(`${ref ? `référence ${quoted(ref, LIMITS.ref)} portée` : 'désignation portée'} par plusieurs pièces du catalogue`); continue; }
      ean = known ?? '';
      if (!ean && /^(?:sous[- ]?)?total\b/i.test(name || ref)) continue; // ligne de total en bas du tableau
      identity = ean.replace(/^0+/, '') || `:${fold(ref || name)}`;
      label = `de ${quoted(ref || name, LIMITS.ref)}`;
    }
    const known = own(db.articles, ean);
    if (!name && !known) { skip('désignation manquante'); continue; }
    if (seen.has(identity)) { skip(`doublon ${label} (déjà ligne ${seen.get(identity)})`); continue; }
    if (!ean && !makeCodes) { report.codeless++; skip(typed ? `code ${quoted(typed)} invalide (8 à 14 chiffres)` : 'pas de code-barres'); continue; }
    const priceRaw = pick(row, ALIASES.price), thrRaw = pick(row, ALIASES.threshold), stockRaw = pick(row, ALIASES.stock), packRaw = pick(row, ALIASES.pack), placeRaw = pick(row, ALIASES.place);
    const price = priceRaw === '' ? null : toMoney(String(priceRaw).replace(/\s*€\s*$/, ''));
    const threshold = thrRaw === '' ? null : intIn(thrRaw, 0, 100000);
    const pack = packRaw === '' ? null : intIn(packRaw, 1, 10000);
    if (Number.isNaN(price)) { skip(`prix ${quoted(priceRaw)} invalide`); continue; }
    if (Number.isNaN(threshold)) { skip(`seuil ${quoted(thrRaw)} invalide`); continue; }
    if (Number.isNaN(pack)) { skip(`conditionnement ${quoted(packRaw)} invalide`); continue; }
    const qty = stockRaw === '' ? null : intIn(stockRaw, 0, LIMITS.maxStock);
    if (applyStock && Number.isNaN(qty)) { skip(`quantité ${quoted(stockRaw)} invalide`); continue; }
    const places = applyPlaces && placeRaw !== '' ? readPlaces(placeRaw) : [];
    if (!places) { skip(`emplacement ${quoted(placeRaw, 40)} invalide`); continue; }
    // Fournisseur désigné par son nom (colonne de l'export du catalogue) : il doit déjà exister
    const supplierName = clean(pick(row, ALIASES.supplier), LIMITS.short);
    const supplier = supplierName ? suppliers.get(supplierName.toLowerCase()) : null;
    if (supplierName && !supplier) {
      if (!absent.has(supplierName.toLowerCase())) absent.set(supplierName.toLowerCase(), supplierName);
      if (!makeSuppliers) { skip(`fournisseur ${quoted(supplierName, LIMITS.short)} inconnu`); continue; }
    }
    seen.set(identity, line);
    if (!ean) { ean = freshCode(); report.coded.push(ean); }
    plan.push({ ean, name, family: clean(pick(row, ALIASES.family), LIMITS.short), ref, price, threshold, pack, qty: Number.isNaN(qty) ? null : qty, places,
      supplierId: supplier?.id ?? null, supplierName: supplier ? '' : supplierName, supplierRef: clean(pick(row, ALIASES.supplierRef), LIMITS.ref) });
  }

  report.newSuppliers = [...absent.values()];
  if (makeSuppliers && dryRun !== true) for (const [key, name] of absent) {
    const s = { id: newId(ctx), name, email: '', phone: '', note: '', leadDays: null };
    db.suppliers[s.id] = s;
    suppliers.set(key, s);
  }
  const locs = new Map(Object.values(db.locations).filter((l) => l.depotId === depot.id).map((l) => [locCode(l), l]));
  for (const p of plan) {
    const a = own(db.articles, p.ean);
    if (p.supplierName) p.supplierId = suppliers.get(p.supplierName.toLowerCase())?.id ?? `:${p.supplierName}`; // (aperçu : pas encore créé)
    const next = {
      name: p.name || a.name, family: p.family || a?.family || '', ref: p.ref || a?.ref || '', price: p.price ?? a?.price ?? 0, threshold: p.threshold ?? a?.threshold ?? 0, pack: p.pack ?? a?.pack ?? 1,
      supplierId: p.supplierId ?? a?.supplierId ?? '', supplierRef: p.supplierRef || a?.supplierRef || '',
    };
    const changed = !a || Object.keys(next).some((k) => a[k] !== next[k]);
    if (!a) report.created++; else if (changed) report.updated++; else report.unchanged++;
    const cur = stockOf(db, depot.id, p.ean);
    const willSet = applyStock === true && p.qty !== null && p.qty !== cur;
    if (willSet) report.stockSet++;
    const had = own(a?.locations, depot.id) ?? [];
    for (const x of p.places) {
      if (locs.has(x.code)) continue;
      const loc = { id: dryRun === true ? x.code : newId(ctx), depotId: depot.id, rack: x.rack, allee: x.allee, etagere: x.etagere, case: x.case, desc: '' };
      locs.set(x.code, loc);
      report.newPlaces++;
      if (dryRun !== true) db.locations[loc.id] = loc;
    }
    const ids = p.places.map((x) => locs.get(x.code).id);
    const sorted = [...ids, ...had.filter((id) => !ids.includes(id))];
    const willPlace = sorted.join() !== had.join();
    if (willPlace) report.placed++;
    if (dryRun === true) continue;
    if (changed) {
      db.articles[p.ean] = { ...(a ?? { locations: {}, photo: '', supplierId: '', supplierRef: '', note: '' }), ean: p.ean, ...next };
      initStocks(db, p.ean);
    }
    if (willPlace) db.articles[p.ean].locations[depot.id] = sorted;
    if (willSet) {
      setStock(db, depot.id, p.ean, p.qty);
      logMove(db, ctx, { ean: p.ean, name: next.name, type: 'inv', qty: p.qty, delta: p.qty - cur, depotId: depot.id, depotName: depot.name, note: 'Import du catalogue' });
    }
  }
  if (dryRun !== true) audit(db, ctx, 'admin', `Import du catalogue : ${[plural(report.created, 'pièce créée', 'pièces créées'), plural(report.updated, 'modifiée'), report.stockSet && plural(report.stockSet, 'quantité reprise', 'quantités reprises'), report.newPlaces && plural(report.newPlaces, 'emplacement créé', 'emplacements créés'), makeSuppliers && absent.size && plural(absent.size, 'fournisseur créé', 'fournisseurs créés')].filter(Boolean).join(', ')}`, { created: report.created, updated: report.updated, skipped: report.skipped.length });
  return report;
}

/** Suggestions qui sont déjà au catalogue, au même nom : identifiant de la suggestion → code-barres. */
export function knownParts(db, parts) {
  const names = new Map(Object.values(db.articles).map((a) => [fold(a.name).trim(), a.ean]));
  return new Map(parts.map((p) => [p.id, names.get(fold(p.name).trim())]).filter(([, ean]) => ean));
}

/**
 * Pièces suggérées par l'analyse photo : `{ parts, kit? }`. Les codes-barres proposés par le modèle sont ignorés.
 * `kit` : `{ name, known }`, pour en faire aussi la fiche de montage du produit, avec celles déjà au catalogue (`known`).
 * @returns {{eans:string[], kitId:string}}
 */
export function importSuggestedParts(db, ctx, p) {
  const { parts, kit } = obj(p);
  need(ctx, 'article.edit');
  depotFor(db, ctx, ctx.depotId);
  if (!Array.isArray(parts)) fail('Liste de pièces invalide.');
  const wanted = parts.slice(0, 50).map(obj).map((x) => ({ ...x, name: clean(x.name, LIMITS.name) })).filter((x) => x.name);
  let name = '', known = [];
  if (kit) {
    need(ctx, 'kit.manage');
    name = kitName(db, obj(kit).name);
    const list = obj(kit).known;
    known = readParts(db, Array.isArray(list) ? list.map((ean) => ({ ean, qty: 1 })) : [], LIMITS.kitLines);
    if (!known.length && !wanted.length) fail('Ajoutez au moins une pièce à la fiche.');
    if (known.length + wanted.length > LIMITS.kitLines) fail(`${LIMITS.kitLines} pièces au maximum par fiche.`);
  }
  const eans = wanted.map((x) => {
    const ean = nextInternalEan(Object.keys(db.articles));
    const threshold = Math.max(0, intIn(x.typical_threshold ?? x.threshold, 0, 100000, 5));
    db.articles[ean] = { ean, name: x.name, family: clean(x.family, LIMITS.short), ref: '', price: 0, threshold, photo: '', supplierId: '', supplierRef: '', pack: 1, note: '', locations: {} };
    initStocks(db, ean);
    return ean;
  });
  if (eans.length) audit(db, ctx, 'admin', `Import de ${plural(eans.length, 'pièce suggérée', 'pièces suggérées')} par l'analyse photo`, { count: eans.length });
  return { eans, kitId: kit ? saveKit(db, ctx, { name, lines: [...known.map((l) => l.ean), ...eans].map((ean) => ({ ean, qty: 1 })) }).id : '' };
}

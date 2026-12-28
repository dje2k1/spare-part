// Commander, quel que soit le dépôt : un atelier complète son panier pour l'entrepôt ; l'entrepôt — ou un atelier sans
// entrepôt — complète le brouillon de chaque fournisseur. Les écrans appellent les mêmes fonctions dans les deux cas.
import { html, fmtInt, plural } from '../lib/text.js';
import { db, depot, can, run, cached } from './state.js';
import { buysDirect, reservedIndex, stockOf, levelOf } from '../core/queries.js';
import { purchaseDraft } from '../core/planning.js';
import { setDraftLines, setPurchaseLines, assignSupplier, saveSupplier } from '../core/ops-orders.js';
import { choiceDialog, promptDialog } from './dialogs.js';
import { navigate } from './router.js';
import { feedback } from './feedback.js';
import { toast } from './toast.js';

/** Le dépôt actif achète-t-il directement aux fournisseurs ? */
export const direct = () => buysDirect(db(), depot());
/** Atelier sans entrepôt central : il ne connaît que ses fournisseurs. */
export const alone = () => direct() && depot().kind !== 'central';
export const canOrder = () => can(direct() ? 'purchase.manage' : 'order.request');
/** Où sont les pièces commandées et pas encore envoyées. */
export const cartName = () => (direct() ? 'en brouillon' : 'au panier');

/** Quantités déjà au panier ou en brouillon dans ce dépôt (Map ean → qté). */
const drafts = () => cached('drafts', () => {
  const out = new Map();
  for (const o of Object.values(db().orders)) if (o.status === 'draft' && o.depotId === depot().id) for (const l of o.lines) out.set(l.ean, (out.get(l.ean) ?? 0) + l.qty);
  return out;
});
export const inCart = (ean) => drafts().get(ean) ?? 0;

/** Ligne d'une liste à commander : ce qui est disponible face au seuil. Le stock réservé par les réparations ne compte pas. */
export const against = (r) => html`<span class="muted num">${!r.min ? `manque ${fmtInt(r.reserved - r.qty - r.incoming)}` : `${r.reserved ? plural(Math.max(0, r.qty - r.reserved), 'libre') : fmtInt(r.qty)} / ${fmtInt(r.min)}`}</span>`;
/** « Stock 12, 6 réservées · seuil 6 · max 29 · par 10 » : de quoi juger une quantité à commander. */
export function stockNote(a, depotId = depot().id) {
  const { min, max } = levelOf(db(), depotId, a), held = cached(`held|${depotId}`, () => reservedIndex(db(), depotId)).get(a.ean) ?? 0;
  return `Stock ${fmtInt(stockOf(db(), depotId, a.ean))}${held ? `, ${plural(held, 'réservée')}` : ''}${min ? ` · seuil ${fmtInt(min)} · max ${fmtInt(max)}` : ''}${a.pack > 1 ? ` · par ${a.pack}` : ''}`;
}

/**
 * Demande le fournisseur de pièces qui n'en ont pas et le retient sur leur fiche. Ceux qui livrent déjà la même famille
 * viennent en premier. @returns {Promise<string>} son identifiant, '' si la personne renonce
 */
export async function askSupplier(eans) {
  const parts = eans.map((ean) => db().articles[ean]), families = new Set(parts.map((a) => a.family).filter(Boolean));
  const near = new Map();
  for (const a of Object.values(db().articles)) if (a.supplierId && families.has(a.family)) near.set(a.supplierId, (near.get(a.supplierId) ?? 0) + 1);
  const list = Object.values(db().suppliers).sort((a, b) => (near.get(b.id) ?? 0) - (near.get(a.id) ?? 0) || a.name.localeCompare(b.name, 'fr'));
  const what = parts.length === 1 ? parts[0].name : plural(parts.length, 'pièce');
  let id = list.length ? await choiceDialog({ title: 'Quel fournisseur ?', message: `${what}. Votre choix sera retenu pour la suite.`,
    choices: [...list.map((s) => ({ value: s.id, label: s.name })), { value: 'new', label: 'Nouveau fournisseur…', tone: 'ghost' }] }) : 'new';
  if (id === 'new') {
    const name = await promptDialog({ title: 'Nouveau fournisseur', label: 'Nom', hint: `Pour ${what}.`, confirmLabel: 'Créer', validate: (v) => (v.trim() ? '' : 'Donnez-lui un nom.') });
    id = name ? run(saveSupplier, { name }).id : '';
  }
  if (id) run(assignSupplier, { supplierId: id, eans });
  return id ?? '';
}

/**
 * Commande des pièces, en plus de ce qui l'est déjà : au panier de l'atelier, ou dans le brouillon de leur fournisseur.
 * `lines` : [{ ean, qty }]. @returns {Promise<boolean>} faux si la personne renonce à choisir un fournisseur
 */
export async function addToCart(lines) {
  const only = lines.length === 1 ? db().articles[lines[0].ean].name : '';
  if (!direct()) {
    const next = lines.map((l) => ({ ean: l.ean, qty: inCart(l.ean) + l.qty }));
    run(setDraftLines, { lines: next });
    said(only ? `${only} : ${fmtInt(next[0].qty)} au panier.` : `${lines.length} pièces au panier.`, 'order');
    return true;
  }
  const orphans = lines.map((l) => l.ean).filter((ean) => !db().suppliers[db().articles[ean].supplierId]);
  if (orphans.length && !(await askSupplier(orphans))) return false;
  const groups = new Map();
  for (const l of lines) { const id = db().articles[l.ean].supplierId; groups.set(id, [...(groups.get(id) ?? []), l]); }
  let orderId = '';
  for (const [supplierId, list] of groups) {
    const have = new Map(purchaseDraft(db(), depot().id, supplierId)?.lines.map((l) => [l.ean, l.qty]));
    ({ orderId } = run(setPurchaseLines, { supplierId, lines: list.map((l) => ({ ean: l.ean, qty: (have.get(l.ean) ?? 0) + l.qty })) }));
  }
  const [first] = groups.keys(), one = groups.size === 1;
  said(`${only ? `${only} : ajoutée` : `${lines.length} pièces ajoutées`} ${one ? `à la commande ${db().suppliers[first].name}` : `à ${groups.size} commandes`}.`, one ? `purchase/${orderId}` : 'purchases?tab=drafts');
  return true;
}

function said(message, to) {
  feedback('ok');
  toast(message, { tone: 'ok', key: 'cart', action: { label: 'Voir', run: () => navigate(to) } });
}

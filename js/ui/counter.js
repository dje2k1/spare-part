// « Combien en reste-t-il ? » : la même question partout (fiche, recherche, sortie, comptage du jour), avec le pavé. Rien de
// tapé : un appui dit que le stock est juste.
import { html, fmtInt, sumOf, typeDigit, typedDigits } from '../lib/text.js';
import { icon, actions, $ } from './dom.js';
import { db, depot } from './state.js';
import { stockOf, articleLocations, locCode } from '../core/queries.js';
import { LIMITS } from '../core/config.js';
import { liveDialog } from './dialogs.js';
import { numpad, countField, addPack, hasKeyboard } from './numpad.js';
import { feedback, haptic } from './feedback.js';
import { locBadge } from './components.js';

let c = null; // { ean, sys, text, fresh, error, dlg }

function view() {
  const a = db().articles[c.ean], loc = articleLocations(db(), c.ean, depot().id)[0], qty = sumOf(c.text);
  return html`<h2 class="modal__title" id="modal-title">Combien en reste-t-il ?</h2>
    <p class="counter__what">${loc ? locBadge(locCode(loc)) : ''}<strong>${a.name}</strong></p>
    <p class="muted counter__sys">Le stock en indique ${fmtInt(c.sys)}.</p>
    ${countField({ id: 'counter-qty', article: a, text: c.text, sys: c.sys, submit: 'counter.ok', type: 'counter.type', add: 'counter.pack' })}
    <p class="field__error" role="alert">${c.error}</p>
    ${numpad('counter.key')}
    <div class="modal__actions modal__actions--main"><button type="button" class="btn btn--secondary" data-action="counter.cancel">Annuler</button>
      <button type="button" class="btn btn--primary" data-action="counter.ok">${c.text === '' || qty === c.sys ? html`${icon('check')}C'est juste` : 'Valider'}</button></div>`;
}

/** @returns {Promise<{real:number, sys:number}|null>} quantité comptée et stock qui était affiché ; null : annulé */
export async function askQuantity(ean) {
  c = { ean, sys: stockOf(db(), depot().id, ean), text: '', fresh: true, error: '' };
  c.dlg = liveDialog(view);
  if (hasKeyboard()) $('#counter-qty').focus();
  const real = await c.dlg.done;
  return real === null ? null : { real, sys: c.sys };
}

const write = (text, fresh = false) => { Object.assign(c, { text, fresh, error: '' }); c.dlg.paint(); };

export function initCounter() {
  actions({
    'counter.key'(el) { haptic('tick'); write(typeDigit(c.text, el.dataset.digit, c.fresh)); },
    'counter.type': (el) => write(typedDigits(el.value)),
    'counter.pack': () => write(addPack(c.text, db().articles[c.ean]), true),
    'counter.cancel': () => c.dlg.close(null),
    'counter.ok'() {
      const n = c.text === '' ? c.sys : sumOf(c.text);
      if (n <= LIMITS.maxStock) { c.dlg.close(n); return; }
      feedback('error');
      c.error = 'Quantité illisible.';
      c.dlg.paint();
    },
  });
}

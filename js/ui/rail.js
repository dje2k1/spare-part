// Rail des grands écrans : le plan de la ligne du dépôt. La ligne porte sa couleur, chaque écran en est une station, et
// l'écran ouvert y est une plaque. Mêmes destinations que le menu « Plus » et la recherche (nav.js).
import { html, fmtInt } from '../lib/text.js';
import { $, icon } from './dom.js';
import { patchHtml } from './patch.js';
import { state, db, depot } from './state.js';
import { route } from './router.js';
import { destinations, destinationGroups } from './nav.js';
import { avatar, splitName } from './components.js';
import { depotHue, familyOf } from './look.js';
import { manySites, siteSelect } from './site.js';
import { slideFrom } from './motion.js';
import { isWide } from './wide.js';
import { ROLES } from '../core/config.js';

const HOME = { to: 'home', icon: 'home', label: 'Accueil', badge: 0 };
/** Écran de travail → station dont il dépend. */
const UNDER = { job: 'jobs', kit: 'kits', pick: 'orders', receive: 'orders', preceive: 'purchases', purchase: 'purchases' };

/** Station de l'écran ouvert ('' : aucune, par exemple la recherche). */
function here(list) {
  const { name, rest } = route();
  return [`${name}/${rest[0] ?? ''}`, name, UNDER[name]].find((to) => to === 'scan' || list.some((x) => x.to === to)) ?? '';
}

const stop = ({ to, icon: ic, label, badge }, at) => html`<li data-key="${to}"><a class="rail__stop fam-${familyOf(to)}" href="#/${to}" ${to === at ? html`aria-current="page"` : ''}>
  <span class="rail__dot">${icon(ic)}</span><span class="rail__label">${label}</span>${badge ? html`<span class="rail__badge num">${fmtInt(badge)}<span class="sr-only"> à traiter</span></span>` : ''}</a></li>`;

function rail() {
  const u = state.session.user, d = depot();
  const at = here([HOME, ...destinations()]);
  const [place, trade] = splitName(d.name);
  return html`<div class="rail__in ${depotHue(d)}">
    <a class="rail__sign" href="#/home">MODE<span class="sr-only"> : accueil</span></a>
    <a class="btn btn--primary fam-brand rail__scan" href="#/scan" ${at === 'scan' ? html`aria-current="page"` : ''}>${icon('scan')}Scanner</a>
    <div class="rail__site"><span class="rail__dot">${icon(d.kind === 'central' ? 'store' : 'pin')}</span><span class="rail__place"><strong>${place}</strong>${trade ? html`<small>${trade}</small>` : ''}</span>${manySites() ? html`${icon('chevron', 'i--sm')}${siteSelect('rail__sites')}` : ''}</div>
    <div class="rail__plan"><div class="rail__stops">
      <ul>${stop(HOME, at)}</ul>
      ${destinationGroups().map(([title, items], i) => html`<div data-key="${title}"><p class="rail__title" id="rail-${i}">${title}</p><ul aria-labelledby="rail-${i}">${items.map((x) => stop(x, at))}</ul></div>`)}
    </div></div>
    <button type="button" class="rail__me" data-action="menu.open" aria-haspopup="dialog">${avatar(u.name, 'avatar--sm')}<span class="rail__place"><strong>${u.name}</strong><small>${ROLES[u.role].label}</small></span>${icon('settings', 'i--sm')}</button>
  </div>`;
}

/** Dessine le rail ; la plaque glisse le long de la ligne, de l'ancienne station à la nouvelle. */
export function paintRail() {
  const host = $('#rail');
  const on = isWide() && Boolean(state.session) && Boolean(db());
  host.hidden = !on;
  if (!on) return;
  const old = $('.rail__stop[aria-current]', host), was = old?.getBoundingClientRect();
  patchHtml(host, rail());
  const now = $('.rail__stop[aria-current]', host);
  if (!now || now === old) return;
  now.scrollIntoView({ block: 'nearest' });
  if (was) slideFrom(now, was, { pseudo: '::before', scale: false, down: true });
}

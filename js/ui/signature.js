// Signature au doigt : trait lissé, conservé tant que l'écran est affiché, réduit avant d'être enregistré.
import { html } from '../lib/text.js';
import { $ } from './dom.js';

export const signatureBox = () => html`<div class="sig" data-keep><canvas id="sig" class="sig__pad" width="600" height="200" role="img" aria-label="Zone de signature"></canvas><span class="sig__hint" id="sig-hint">Signez ici</span></div>`;

let pad = null; // { canvas, ctx, signed }

/** À appeler après chaque affichage : branche la zone une seule fois. */
export function watchSignature() {
  const canvas = $('#sig');
  if (!canvas || pad?.canvas === canvas) return;
  const ctx = canvas.getContext('2d');
  Object.assign(ctx, { lineWidth: 3.5, lineCap: 'round', lineJoin: 'round', strokeStyle: '#0f1631' });
  pad = { canvas, ctx, signed: false };
  let last = null, mid = null;
  const at = (e) => { const r = canvas.getBoundingClientRect(); return [(e.clientX - r.left) * (canvas.width / r.width), (e.clientY - r.top) * (canvas.height / r.height)]; };
  canvas.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    canvas.setPointerCapture?.(e.pointerId);
    last = mid = at(e);
    $('#sig-hint').hidden = true;
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!last) return;
    const steps = e.getCoalescedEvents?.() ?? [];
    for (const step of steps.length ? steps : [e]) { // courbe d'un milieu à l'autre : pas d'angles, même en signant vite
      const p = at(step), half = [(last[0] + p[0]) / 2, (last[1] + p[1]) / 2];
      ctx.beginPath(); ctx.moveTo(...mid); ctx.quadraticCurveTo(...last, ...half); ctx.stroke();
      last = p; mid = half; pad.signed = true;
    }
  });
  for (const name of ['pointerup', 'pointercancel']) canvas.addEventListener(name, () => { last = null; });
}

export const isSigned = () => Boolean(pad?.signed && pad.canvas.isConnected);

export function clearSignature() {
  if (!pad) return;
  pad.ctx.clearRect(0, 0, pad.canvas.width, pad.canvas.height);
  pad.signed = false;
  $('#sig-hint').hidden = false;
}

/** Image réduite (300 × 100) : quelques ko seulement dans le journal d'audit. */
export function signatureImage() {
  const small = Object.assign(document.createElement('canvas'), { width: 300, height: 100 });
  const ctx = small.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 300, 100);
  ctx.drawImage(pad.canvas, 0, 0, 300, 100);
  return small.toDataURL('image/png');
}

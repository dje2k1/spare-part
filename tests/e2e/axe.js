// Audit d'accessibilité d'un écran affiché (axe-core, WCAG 2.1 A/AA).
import AxeBuilder from '@axe-core/playwright';
import { expect } from './helpers.js';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

/** Les animations d'arrivée (opacité, glissement) doivent être terminées : axe mesure les contrastes réels. */
const settled = (page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running' || !(a.effect?.getComputedTiming().endTime < 3000)), null, { timeout: 5000 });

export async function audit(page, label) {
  await settled(page);
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  const summary = violations.map((v) => `${label} — ${v.id} (${v.impact}) : ${v.help}\n   ${v.nodes.slice(0, 4).map((n) => n.target.join(' ')).join('\n   ')}`);
  expect(summary, `violations d'accessibilité\n${summary.join('\n')}`).toEqual([]);
}

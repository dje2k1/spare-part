import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { esc, html, typo, raw, SafeHtml, fold, matches, toInt, intIn, toMoney, sumOf, typeDigit, typedDigits, fmtRelative, fmtSpan, fmtDay, fmtDayMonth, fmtTime, fmtInt, initials, plural, clamp, localDay, natCompare } from '../../js/lib/text.js';

test('esc échappe & < > " \' et `', () => {
  assert.equal(esc(`<img src="x" onerror='a'>&\``), '&lt;img src=&quot;x&quot; onerror=&#39;a&#39;&gt;&amp;&#96;');
  assert.equal(esc(null), '');
  assert.equal(esc(undefined), '');
  assert.equal(esc(0), '0');
});

test('sumOf : des paquets puis le vrac ; vide ou illisible → NaN', () => {
  assert.deepEqual(['12', '0', '50+50+12', ' 50 + 3 ', '50+', '+7', '007'].map(sumOf), [12, 0, 112, 53, 50, 7, 7]);
  for (const v of ['', '+', null, undefined, '3.5', '1e3', '-2', 'dix', '5+x']) assert.ok(Number.isNaN(sumOf(v)), String(v));
});

test('pavé : le premier chiffre remplace la quantité affichée, pas de zéro en tête, « + » entre deux lots seulement', () => {
  const press = (start, keys, fresh = false) => keys.split(' ').reduce((t, k, i) => typeDigit(t, k, fresh && i === 0), start);
  assert.equal(press('', '1 2'), '12');
  assert.equal(press('48', '7', true), '7');
  assert.equal(press('48', 'back', true), '4', 'corriger la quantité affichée');
  assert.equal(press('', '+'), '');
  assert.equal(press('', '5 0 + + 0 7'), '50+7');
  assert.equal(press('0', '3'), '3');
  assert.equal(press('', '0'), '0');
  assert.equal(press('', 'back'), '');
  assert.equal(press('9'.repeat(30), '1'), '9'.repeat(30));
  assert.equal(typedDigits('12 a+3-'), '12+3');
});

test('html`` échappe toute valeur interpolée', () => {
  const evil = '<script>alert(1)</script>';
  assert.equal(html`<b>${evil}</b>`.value, '<b>&lt;script&gt;alert(1)&lt;/script&gt;</b>');
  assert.equal(html`<a title="${'" onmouseover="x'}">`.value, '<a title="&quot; onmouseover=&quot;x">');
});

test('typographie : aucun signe ni unité ne peut se retrouver seul en début de ligne', () => {
  const shown = (s) => String(s).replace(/\u00a0/g, '_');
  assert.equal(shown(typo('Annuler « Zip » ? Oui : 12 € !')), 'Annuler «_Zip_»_? Oui_: 12_€_!');
  assert.equal(shown(typo('SAV n° 12 – 5 cm, 3 h, 30 s, ≈ 2 j, × 3, 5 hommes, 4 joints, 2 sorties')), 'SAV n°_12_– 5_cm, 3_h, 30_s, ≈_2_j, ×_3, 5 hommes, 4 joints, 2 sorties');
  assert.equal(shown(html`<p title="Quoi ?">Total : ${12} € « ${'Fil : or'} » ${3} j ${4} jours ${html`<b>5 cm</b>`} ?</p>`), '<p title="Quoi ?">Total_: 12_€ «_Fil_: or_» 3_j 4 jours <b>5_cm</b>_?</p>');
});

test('typographie : ce qui est saisi n\'est jamais modifié (champ, attribut, fragment d\'attribut, zone de texte)', () => {
  const name = 'Fil : noir 5 cm ?';
  assert.equal(html`<input data-x="a > b : ${name}" value="${name}"> ${''}`.value, `<input data-x="a > b : ${name}" value="${name}"> `);
  assert.equal(html`value="${name}" data-y="${name}"`.value, `value="${name}" data-y="${name}"`);
  assert.equal(html`<textarea rows="3">${name} ?</textarea>`.value, `<textarea rows="3">${name} ?</textarea>`);
  assert.equal(html`<button ${html`data-name="${name}"`}>${'x'}</button>`.value, `<button data-name="${name}">x</button>`);
});

test('html`` : imbrication sans double échappement, tableaux, valeurs ignorées', () => {
  const inner = html`<i>${'a&b'}</i>`;
  assert.equal(html`<p>${inner}</p>`.value, '<p><i>a&amp;b</i></p>');
  assert.equal(html`${['<', html`<br>`, 'x']}`.value, '&lt;<br>x');
  assert.equal(html`[${false}${null}${undefined}${true}]`.value, '[]');
  assert.equal(html`${0}`.value, '0');
});

test('raw() produit un SafeHtml ; une simple chaîne n\'en est pas un', () => {
  assert.ok(raw('<b>') instanceof SafeHtml);
  assert.ok(!(('<b>') instanceof SafeHtml));
  assert.equal(html`${raw('<b>')}`.value, '<b>');
});

test('fold : insensible à la casse, aux accents, œ/æ', () => {
  assert.equal(fold('Bandoulière CUIR'), 'bandouliere cuir');
  assert.equal(fold('Œillet pression – Or'), 'oeillet pression – or');
  assert.equal(fold(null), '');
});

test('matches : tous les mots, dans n\'importe quel ordre', () => {
  assert.ok(matches('bandouliere cuir', 'Bandoulière cuir naturel 120cm', 'BND-CN-120'));
  assert.ok(matches('cuir band', 'Bandoulière cuir naturel'));
  assert.ok(!matches('cuir zip', 'Bandoulière cuir naturel'));
  assert.ok(matches('', 'x'));
  assert.ok(matches('   ', 'x'));
  assert.ok(matches('bnd-cn', 'Bandoulière', 'BND-CN-120'));
});

test('toInt strict', () => {
  assert.equal(toInt('3'), 3);
  assert.equal(toInt(' 12 '), 12);
  assert.equal(toInt('-5'), -5);
  assert.equal(toInt(7), 7);
  for (const bad of ['3.5', '1e3', '', ' ', 'abc', null, undefined, NaN, 2.5, '0x10', '12abc']) {
    assert.ok(Number.isNaN(toInt(bad)), `devrait refuser ${JSON.stringify(bad)}`);
  }
});

test('intIn : bornes et repli', () => {
  assert.equal(intIn('5', 1, 10), 5);
  assert.ok(Number.isNaN(intIn('0', 1, 10)));
  assert.equal(intIn('11', 1, 10, 1), 1);
  assert.equal(intIn('x', 1, 10, 3), 3);
});

test('toMoney : virgule française, refuse négatif et texte', () => {
  assert.equal(toMoney('2,5'), 2.5);
  assert.equal(toMoney('1 234,56'), 1234.56);
  assert.equal(toMoney('3.999'), 4);
  assert.ok(Number.isNaN(toMoney('-1')));
  assert.ok(Number.isNaN(toMoney('12€')));
  assert.ok(Number.isNaN(toMoney('')));
});

test('fmtRelative', () => {
  const now = new Date('2026-10-10T12:00:00Z');
  assert.equal(fmtRelative(new Date(now - 10_000), now), "à l'instant");
  assert.equal(fmtRelative(new Date(now - 5 * 60_000), now), 'il y a 5 min');
  assert.equal(fmtRelative(new Date(now - 3 * 3600_000), now), 'il y a 3 h');
  assert.equal(fmtRelative(new Date(now - 2 * 86400_000), now), 'il y a 2 j');
  assert.equal(fmtRelative('2026-12-21T10:00:00', new Date('2027-01-10T10:00:00')), 'le 21 décembre');
  assert.equal(fmtRelative('2027-01-01T10:00:00', new Date('2027-01-10T10:00:00')), 'le 1er janvier');
  assert.match(fmtRelative(new Date(now - 400 * 86400_000), now), /^le \d{2}\/\d{2}\/\d{2}$/);
  assert.equal(fmtRelative('pas une date', now), '—');
});

test('formats et petits utilitaires', () => {
  assert.match(fmtInt(1045), /^1\s?045$/);
  assert.equal(fmtInt(1045), '1\u00a0045', 'espace insécable visible dans toutes les polices');
  assert.equal(initials('Sophie Martin'), 'SM');
  assert.equal(initials('  '), '?');
  assert.equal(initials('cher'), 'C');
  assert.match(plural(2, 'article'), /^2 articles$/);
  assert.match(plural(1, 'article'), /^1 article$/);
  assert.equal(clamp(5, 0, 3), 3);
});

test('localDay : jour LOCAL (et non UTC) au format AAAA-MM-JJ', () => {
  const d = new Date(2026, 9, 11, 0, 30); // 00 h 30, heure locale : déjà le 11, même si UTC est encore la veille
  assert.equal(localDay(d), '2026-10-11');
  assert.equal(localDay(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.match(localDay(), /^\d{4}-\d{2}-\d{2}$/);
});

test('jour en clair : aujourd\'hui, hier (même au changement de mois ou d\'année), sinon le jour, et l\'année si ce n\'est pas celle-ci', () => {
  const now = new Date(2027, 0, 1, 9);
  assert.equal(fmtDay('2027-01-01', now), 'Aujourd\'hui');
  assert.equal(fmtDay('2026-12-31', now), 'Hier');
  assert.equal(fmtDay('2026-12-21', now), 'lundi 21 décembre 2026');
  assert.equal(fmtDay('2026-12-21', new Date(2026, 11, 28, 23, 59)), 'lundi 21 décembre');
  assert.equal(fmtDay('2026-11-01', new Date(2026, 11, 28)), 'dimanche 1er novembre');
  assert.equal(fmtDay('demain', now), '—');
  assert.deepEqual([fmtTime(new Date(2026, 11, 28, 9, 5)), fmtTime('demain')], ['09:05', '—']);
  assert.deepEqual([fmtDayMonth(new Date(2027, 0, 1)), fmtDayMonth('demain')], ['1er janvier', '—']);
});

test('« Hier » reste la veille quand l\'heure change : ce jour-là a 23 ou 25 heures', () => {
  const code = `import { fmtDay } from ${JSON.stringify(new URL('../../js/lib/text.js', import.meta.url).href)};
    console.log(fmtDay('2026-03-29', new Date(2026, 2, 30, 0, 5)), fmtDay('2026-10-24', new Date(2026, 9, 25, 23, 30)));`;
  assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...process.env, TZ: 'Europe/Paris' }, encoding: 'utf8' }).trim(), 'Hier Hier');
});

test('tri naturel français et recherche répétée (cache) cohérents', () => {
  assert.deepEqual(['R10', 'r2', 'R1', 'Établi', 'etagere'].sort(natCompare), ['Établi', 'etagere', 'R1', 'r2', 'R10']);
  assert.equal(natCompare('A2', 'A10') < 0, true);
  for (let i = 0; i < 3; i++) assert.equal(matches('bandouliere 120', 'Bandoulière cuir 120cm'), true, 'même résultat à chaque appel');
  assert.equal(matches('zip', 'Bandoulière cuir 120cm'), false);
});

test('fmtSpan : le mois n\'est écrit qu\'une fois quand il est le même', () => {
  const at = (y, m, d) => new Date(y, m - 1, d, 12);
  assert.equal(fmtSpan(at(2026, 12, 21), at(2026, 12, 28)), 'du 21 au 28 décembre');
  assert.equal(fmtSpan(at(2026, 12, 28), at(2027, 1, 4)), 'du 28 décembre au 4 janvier');
  assert.equal(fmtSpan(at(2026, 12, 1), at(2026, 12, 8)), 'du 1er au 8 décembre');
});

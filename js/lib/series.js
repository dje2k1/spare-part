// Série de codes : « R1, 2 racks », « A1, 4 allées », « E1, 5 étagères » → R1-A1-E1, R1-A1-E2… R2-A4-E5.

/** Codes qui suivent `first` : son nombre final augmente (A08, A09, A10), ou sa dernière lettre (B, C, D). `null` : impossible. */
export function countFrom(first, count) {
  const s = String(first ?? '').trim().toUpperCase();
  if (!s) return [''];
  const n = Math.max(1, Math.floor(count) || 1);
  const [, stem, digits] = /^(.*?)(\d*)$/.exec(s);
  if (digits) return Array.from({ length: n }, (_, i) => stem + String(Number(digits) + i).padStart(digits.length, '0'));
  const last = s.charCodeAt(s.length - 1);
  if (n === 1) return [s];
  if (last < 65 || last + n - 1 > 90) return null;
  return Array.from({ length: n }, (_, i) => s.slice(0, -1) + String.fromCharCode(last + i));
}

/** Toutes les combinaisons des niveaux `[{ first, count }]`, dans l'ordre de marche ; un niveau vide est sauté. `null` : impossible. */
export function series(levels) {
  let codes = [''];
  for (const { first, count } of levels) {
    const next = countFrom(first, count);
    if (!next) return null;
    if (codes.length * next.length > 10_000) return null;
    codes = codes.flatMap((c) => next.map((x) => [c, x].filter(Boolean).join('-')));
  }
  return codes.filter(Boolean);
}

// Écran maintenu allumé pendant le travail en rayon (scan, préparation, réception, comptage) : le téléphone posé sur une
// étagère ne s'éteint pas entre deux pièces. Le verrouillage de la session après inactivité, lui, reste actif.
let lock = null;
let wanted = false;

async function ask() {
  try {
    const got = await navigator.wakeLock.request('screen');
    if (!wanted) { got.release(); return; }
    lock = got;
    got.addEventListener('release', () => { if (lock === got) lock = null; });
  } catch { /* refusé (batterie faible) : l'écran suit le réglage du téléphone */ }
}

/** @param {boolean} on l'écran affiché est un poste de travail */
export function keepAwake(on) {
  wanted = on;
  if (!navigator.wakeLock) return;
  if (on) { if (!lock) ask(); } else { lock?.release(); lock = null; }
}

// Le système rend le verrou quand l'application passe en arrière-plan : il est repris au retour
if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (wanted && !lock && !document.hidden && navigator.wakeLock) ask(); });

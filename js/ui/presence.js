// La personne revient devant l'écran : l'application ressort de la poche, ou l'ordinateur se réveille.
const AWAY_MS = 5000, returns = [];
let left = 0, asking = false;

/** `fn` est appelée quand l'application revient à l'écran après quelques secondes ailleurs. */
export function onReturn(fn) { returns.push(fn); }

/**
 * Attend la réponse à une question posée par l'appareil lui-même (Face ID, empreinte). Sa fenêtre peut masquer la page : ce
 * n'est pas un départ, sinon refuser la demande la ferait revenir.
 * @template T @param {Promise<T>} answer @returns {Promise<T>}
 */
export async function whileAsking(answer) {
  asking = true;
  try { return await answer; } finally { asking = false; }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { left = asking ? 0 : Date.now(); return; }
  const away = left && Date.now() - left;
  left = 0;
  if (away > AWAY_MS) for (const fn of returns) fn();
});

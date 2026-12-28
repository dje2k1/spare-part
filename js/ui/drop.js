// Ordinateur : un fichier glissé sur l'application, ou collé (Ctrl + V), arrive dans le champ qui en attend un — import,
// photo, sauvegarde — comme s'il y avait été choisi. Ailleurs il est ignoré : le navigateur quitterait l'application pour l'ouvrir.
import { $ } from './dom.js';
import { typing } from './keys.js';
import { toast } from './toast.js';

/** Champ de fichier visé : celui de la fenêtre sous la souris, sinon le seul que l'écran propose. */
function fieldFor(e) {
  const modal = $('dialog:modal');
  const box = modal ?? (e.target instanceof Element ? e.target.closest('dialog') : null);
  const all = [...document.querySelectorAll('label > input[type="file"]:enabled')].filter((i) => i.parentElement.offsetParent);
  return all.find((i) => i.closest('dialog') === box) ?? (modal ? null : all[0] ?? null);
}

/** Même tri que la fenêtre « Ouvrir » du système : `accept` liste des extensions, des types, ou une famille (image/*). */
const accepts = (input, { name, type }) => !input.accept || input.accept.toLowerCase().split(',').some((a) => (
  a.startsWith('.') ? name.toLowerCase().endsWith(a) : a.endsWith('/*') ? type.startsWith(a.slice(0, -1)) : type === a));

function give(input, files) {
  const file = [...files].find((f) => accepts(input, f));
  if (!file) return false;
  const box = new DataTransfer();
  box.items.add(file);
  input.files = box.files;
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}

let lit = null; // étiquette éclairée pendant que le fichier passe au-dessus de l'écran
function light(label) {
  if (label === lit) return;
  lit?.classList.remove('is-over');
  label?.classList.add('is-over');
  lit = label;
}

const carriesFile = (e) => Boolean(e.dataTransfer?.types.includes('Files')); // un texte sélectionné se glisse toujours normalement

export function initDrop() {
  document.addEventListener('dragover', (e) => {
    if (!carriesFile(e)) return;
    const input = fieldFor(e);
    e.preventDefault();
    e.dataTransfer.dropEffect = input ? 'copy' : 'none';
    light(input?.parentElement ?? null);
  });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) light(null); });
  document.addEventListener('drop', (e) => {
    if (!carriesFile(e)) return;
    e.preventDefault();
    light(null);
    const input = fieldFor(e);
    if (input && !give(input, e.dataTransfer.files)) toast('Ce fichier ne convient pas ici.', { tone: 'error' });
  });
  document.addEventListener('paste', (e) => {
    if (!e.clipboardData?.files.length || (typing(e.target) && e.target.type !== 'file')) return;
    const input = fieldFor(e);
    if (input && give(input, e.clipboardData.files)) e.preventDefault(); // un tableur joint une image aux cellules copiées : l'import ne la prend pas
  });
}

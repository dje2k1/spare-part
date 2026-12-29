// Exports de tableaux : classeur Excel par défaut, CSV au choix (préférence de cet appareil, réglée dans Exports).
import { stringify } from '../lib/csv.js';
import { writeXlsx } from '../lib/xlsx.js';
import { localDay } from '../lib/text.js';
import { prefs, depot } from './state.js';
import { download } from './dom.js';

export const exportFormat = () => (prefs.get('export') === 'csv' ? 'csv' : 'xlsx');
/** Mot du bouton d'export. */
export const exportLabel = () => (exportFormat() === 'csv' ? 'CSV' : 'Excel');
/** Dépôt courant dans un nom de fichier : « stock-DEP-01-2026-12-28.xlsx ». */
export const depotTag = () => depot().code || 'depot';

/** Téléphone : la feuille de partage (Fichiers, e-mail, message…) si elle accepte ce fichier ; sinon un téléchargement. */
async function hand(name, blob) {
  const file = new File([blob], name, { type: blob.type });
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  download(name, blob);
}

/**
 * Exporte des lignes. Un nombre et une date (objet Date) restent calculables dans le tableur ; le reste est du texte.
 * @param {string} name nom du fichier, sans date ni extension
 * @param {{label:string, get:(row:any) => string|number|Date}[]} columns
 * @param {string} sheet nom de la feuille
 */
export async function exportTable(name, columns, rows, sheet) {
  const csv = exportFormat() === 'csv';
  await hand(`${name}-${localDay()}.${csv ? 'csv' : 'xlsx'}`, csv ? new Blob([stringify(rows, columns)], { type: 'text/csv;charset=utf-8' }) : await writeXlsx(rows, columns, { sheet }));
}

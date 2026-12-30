import { MATRIX_STATE } from '../../state-matrix.js';
import type { MatrixConfig } from '../../matrix-selection.js';
import type { MatrixRow } from '../../matrix-selection-domain.js';
import { determinant, invertRigid, multiply, type Matrix16 } from '../../matrix.js';
import { IDENTITY } from '../assembler.js';
import type { AssemblyInput, StepSource } from '../assembler.js';
import { fetchRowRecipes, RECIPE_LINK, recipeSources, rowsInBuild, rowStepLink, settledBuild, subassemblyFileLabel, subassemblyFolderLabel } from '../adapter.js';
import type { CadRecipe, HiddenPart, ManifestPart, MissingSource, StepAdapter, StepAdapterOptionsBase, StepManifest } from '../adapter.js';

export interface StationFilesOptions extends StepAdapterOptionsBase {
  name: string;
  recipes?: ReadonlyMap<string, CadRecipe> | undefined;
}

const sameMatrix = (a: Matrix16, b: Matrix16): boolean => a.every((v, i) => Math.abs(v - (b[i] as number)) < (i % 4 === 3 ? 0.01 : 1e-4));

/** The larger this is, the less the move turns. It is 3 for a move that only shifts. */
const trace = (m: Matrix16): number => (m[0] as number) + (m[5] as number) + (m[10] as number);

/** The rigid move that puts every part of one row on a part of the other, or null when the rows are not copies.
    Parts placed symmetrically allow several moves. A seat the file already has goes first, then the move that turns the least. */
function moveBetween(from: readonly ManifestPart[], to: readonly ManifestPart[], known: readonly Matrix16[]): Matrix16 | null {
  const seats = (parts: readonly ManifestPart[]) => parts.flatMap(part => part.m?.length === 16 ? [{ comp: part.comp, at: part.m.map((v, i) => i % 4 === 3 && i < 12 ? v * 10 : v) }] : []);
  const own = seats(from), other = seats(to), first = own[0];
  if (!first || own.length !== from.length || other.length !== to.length || own.length !== other.length) return null;
  const fits = (move: Matrix16): boolean => {
    const left = [...other];
    return own.every(part => {
      const at = multiply(move, part.at), found = left.findIndex(o => o.comp === part.comp && sameMatrix(o.at, at));
      if (found >= 0) left.splice(found, 1);
      return found >= 0;
    });
  };
  const seat = known.find(fits);
  if (seat) return seat;
  const back = invertRigid(first.at);
  let best: Matrix16 | null = null;
  for (const target of other) {
    if (target.comp !== first.comp) continue;
    const move = multiply(target.at, back);
    if (determinant(move) > 0 && (!best || trace(move) > trace(best)) && fits(move)) best = move;
  }
  return best;
}

export function stationFilesStepManifest(o: StationFilesOptions): StepManifest {
  const build = settledBuild(o.config, o.build);
  const config = build.config as MatrixConfig;
  const matrix = o.matrix !== undefined ? o.matrix : MATRIX_STATE.MAT;
  const rows = rowsInBuild(matrix, build);

  const sources: StepSource[] = [];
  const missing: MissingSource[] = [];
  const placedSections = new Set<string>();
  const seenRecipes = new Set<string>();
  const partOf = new Map(o.parts.map(part => [part.occId, part]));
  const urlSources = new Map<string, { entry: StepSource & { seats: Matrix16[]; seatIds: string[][] }; rows: ManifestPart[][] }>();
  rows.forEach(row => {
    const link = rowStepLink(row);
    const url = link ? o.sourceUrl(link) : null;
    if (!link || !url) return;
    placedSections.add(String(row.section || ''));
    if (RECIPE_LINK.test(link)) {
      if (seenRecipes.has(link)) return;
      seenRecipes.add(link);
      const recipe = o.recipes?.get(link);
      const label = subassemblyFileLabel(link);
      if (!recipe) {
        missing.push({ what: label, file: label, reason: 'its recipe could not be read' });
        return;
      }
      sources.push(...recipeSources(recipe, link, o.sourceUrl, undefined, instance => [[...instance.m]], missing));
      return;
    }
    const rowOccs = (row.occurrences || []).map(String).filter(Boolean);
    const found = rowOccs.flatMap(occId => partOf.get(occId) ?? []), rowParts = found.length === rowOccs.length ? found : [];
    const known = urlSources.get(url);
    if (known) {
      const { seats, seatIds } = known.entry;
      // A row that repeats another row of this file in a second place is a second copy of the file. Any other row is more of the same file.
      const move = known.rows.map(row => moveBetween(row, rowParts, seats)).find(m => m && !sameMatrix(m, IDENTITY));
      if (!move) known.rows.push(rowParts);
      let seat = move ? seats.findIndex(at => sameMatrix(at, move)) : 0;
      if (move && seat < 0) seat = seats.push(move) - 1;
      (seatIds[seat] ??= []).push(...rowOccs);
      return;
    }
    const entry = {
      url, folder: subassemblyFolderLabel(link), label: subassemblyFileLabel(link),
      seats: [[...IDENTITY]] as Matrix16[], seatAt: [...IDENTITY], seatIds: [rowOccs],
    };
    urlSources.set(url, { entry, rows: [rowParts] });
    sources.push(entry);
  });

  const rowOf = new Map<string, MatrixRow>();
  rows.forEach(row => (row.occurrences || []).forEach(occId => { if (!rowOf.has(occId)) rowOf.set(occId, row); }));
  const { hidden, outOfBuild } = o.hidden;
  const name = o.nameOf || ((comp: string) => comp);
  const uncarried = new Map<string, number>(), hiddenCounts = new Map<string, number>();
  o.parts.forEach(part => {
    if (outOfBuild.has(part.occId)) return;
    const row = rowOf.get(part.occId);
    if (row && placedSections.has(String(row.section || ''))) return;
    const what = row ? String(row.name || row.id) : name(part.comp, part.occId);
    const counts = hidden.has(part.occId) ? hiddenCounts : uncarried;
    counts.set(what, (counts.get(what) || 0) + 1);
  });
  missing.push(...[...uncarried].map(([what, count]) => ({ what, count, reason: 'no published file carries it' })));
  const hiddenParts: HiddenPart[] = [...hiddenCounts].map(([what, count]) => ({ what, count }));

  const input: AssemblyInput = { name: o.name, sources, parts: [], extrusions: [], rails: [], belts: [] };
  return { input, config, missing, hidden: hiddenParts, size: null };
}

export const stationFilesAdapter: StepAdapter = {
  id: 'station-files',
  async manifest(context) {
    const build = settledBuild(context.config, context.build);
    const recipes = await fetchRowRecipes(context, build);
    return stationFilesStepManifest({
config: context.config, build, hidden: context.hidden, matrix: context.matrix, parts: context.parts,
      guide: context.guide, sourceUrl: context.sourceUrl, nameOf: context.nameOf, name: context.label, recipes
});
  }
};

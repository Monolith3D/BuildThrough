import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { bundleLacksData, fetchData } from './data-transport.js';
import { sizeRecipeProblems, type SizeRecipe } from './size-recipe.js';

export const PARAMETRIC_SURFACE = 'builder.parametric-scene';
const SIZE_RECIPE_FILE = 'size_recipe.json';

let recipe: SizeRecipe | null = null;
let readFor: unknown = null;
const listeners = new Set<() => void>();

export const sizeRecipeRead = (): boolean => readFor !== null && readFor === MATRIX_STATE.MAT;
export const openSizeRecipe = (): SizeRecipe | null => sizeRecipeRead() ? recipe : null;
export function onSizeRecipe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function setSizeRecipe(read: SizeRecipe | null): void {
  recipe = read;
  readFor = MATRIX_STATE.MAT ?? {};
  listeners.forEach(listener => listener());
}

function treeDeclaresSizes(tree: unknown): boolean {
  const declared = tree && typeof tree === 'object' && Array.isArray((tree as { dimensions?: unknown }).dimensions) ? (tree as { dimensions: unknown[] }).dimensions : [];
  return declared.some(d => !!d && typeof d === 'object' && (d as { surface?: unknown }).surface === PARAMETRIC_SURFACE);
}

export async function readSizeRecipeFor(tree: unknown, datasetBase: string): Promise<SizeRecipe | null> {
  const path = datasetBase.replace(/\/?$/, '/') + SIZE_RECIPE_FILE;
  if (!treeDeclaresSizes(tree) || bundleLacksData(path)) return null;
  const response = await fetchData(path);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Size recipe HTTP ${response.status}`);
  const doc: unknown = await response.json(), problems = sizeRecipeProblems(doc);
  if (problems.length) throw new Error(`Size recipe ${path}: ${problems.join('; ')}`);
  return doc as SizeRecipe | null;
}

export async function loadSizeRecipe(): Promise<void> {
  const tree = MATRIX_STATE.MAT, own = tree?.combination?.members.find(m => m.id === PROJECT_STATE.projKey)?.matrix;
  recipe = null; readFor = null;
  const read = await readSizeRecipeFor(own ?? tree, String(PROJECT_STATE.DS?.base || ''));
  if (MATRIX_STATE.MAT === tree) setSizeRecipe(read);
}

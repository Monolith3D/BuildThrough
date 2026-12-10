import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { bundleLacksData, fetchData } from './data-transport.js';
import { DEFAULT_FRAME_RULES, FRAME_CATALOG_FILE, isFrameCatalog, setFrameCatalog } from './frame-model.js';
import type { ExtrusionProfile, FrameTier } from './frame-model.js';
import { frameProfileFiles, isSectionProfile, profileFilePath } from './frame-geometry.js';
import type { SectionProfile } from './frame-geometry.js';
import { sizePlaybackProblems, sizeRecipeProblems } from './size-recipe.js';
import type { SizePlaybackDoc, SizeRecipe } from './size-recipe.js';

export const PARAMETRIC_SURFACE = 'builder.parametric-scene';
const SIZE_RECIPE_FILE = 'size_recipe.json';
const SIZE_PLAYBACK_FILE = 'size_playback.json';

export interface SizeDocuments { recipe: SizeRecipe; playback: SizePlaybackDoc | null; sections: Map<string, SectionProfile> }

let documents: SizeDocuments | null = null;
let readFor: unknown = null;
const listeners = new Set<() => void>();

export function sizeDocuments(): SizeDocuments | null {
  return readFor !== null && readFor === MATRIX_STATE.MAT ? documents : null;
}
export function sizeDocumentsRead(): boolean {
  return readFor !== null && readFor === MATRIX_STATE.MAT;
}
export function onSizeDocuments(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function setSizeDocuments(docs: SizeDocuments | null): void {
  documents = docs;
  readFor = MATRIX_STATE.MAT ?? {};
  listeners.forEach(listener => listener());
}

function treeDeclaresSizes(tree: unknown): boolean {
  const declared = tree && typeof tree === 'object' && Array.isArray((tree as { dimensions?: unknown }).dimensions) ? (tree as { dimensions: unknown[] }).dimensions : [];
  return declared.some(d => !!d && typeof d === 'object' && (d as { surface?: unknown }).surface === PARAMETRIC_SURFACE);
}

async function optionalJson(path: string, label: string, problemsOf: (doc: unknown) => string[]): Promise<unknown> {
  if (bundleLacksData(path)) return null;
  const response = await fetchData(path);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${label} HTTP ${response.status}`);
  const doc = await response.json();
  const problems = problemsOf(doc);
  if (problems.length) throw new Error(`${label} ${path}: ${problems.join('; ')}`);
  return doc;
}

async function readSizeDocuments(): Promise<SizeDocuments | null> {
  return readSizeDocumentsFor(MATRIX_STATE.MAT, String(PROJECT_STATE.DS?.base || ''));
}

export async function readSizeDocumentsFor(tree: unknown, datasetBase: string): Promise<SizeDocuments | null> {
  if (!treeDeclaresSizes(tree)) return null;
  const base = datasetBase.replace(/\/?$/, '/');
  const recipe = await optionalJson(base + SIZE_RECIPE_FILE, 'Size recipe', sizeRecipeProblems) as SizeRecipe | null;
  if (!recipe) return null;
  let playback: SizePlaybackDoc | null = null;
  try { playback = await optionalJson(base + SIZE_PLAYBACK_FILE, 'Size playback', sizePlaybackProblems) as SizePlaybackDoc | null; }
  catch (error) { console.warn('[sizes] the size playback could not be read: bench spots stay where the reference size has them', error); }
  const catalogPath = base + FRAME_CATALOG_FILE;
  if (!bundleLacksData(catalogPath)) {
    try {
      const response = await fetchData(catalogPath);
      if (response.ok) {
        const doc = await response.json();
        if (isFrameCatalog(doc)) setFrameCatalog(doc);
      }
    } catch { }
  }
  const tier = DEFAULT_FRAME_RULES.tiers[recipe.frame.input.tier as FrameTier];
  const profiles = tier ? [...new Set<ExtrusionProfile>([tier.verticalProfile, tier.bandProfile])] : [];
  const profileFiles = frameProfileFiles();
  const sections = new Map<string, SectionProfile>();
  await Promise.all(profiles.map(async profile => {
    const path = profileFilePath(profileFiles[profile]);
    if (bundleLacksData(path)) return;
    try {
      const response = await fetchData(path);
      const doc = response.ok ? await response.json() : null;
      if (isSectionProfile(doc)) sections.set(profile, doc);
      else console.warn('[sizes] the frame section ' + path + ' did not load: its members are stretched instead');
    } catch (error) { console.warn('[sizes] the frame section ' + path + ' did not load', error); }
  }));
  return { recipe, playback, sections };
}

export async function loadSizeDocuments(): Promise<void> {
  const tree = MATRIX_STATE.MAT;
  documents = null; readFor = null;
  const read = await readSizeDocuments();
  if (MATRIX_STATE.MAT !== tree) return;
  documents = read;
  readFor = tree ?? {};
  listeners.forEach(listener => listener());
}

import type { MatrixConfig } from '../matrix-selection.js';
import { buildSpecFromMatrix } from '../build-resolve.js';
import { MATRIX_STATE } from '../state-matrix.js';
import type { PROJECT_STATE } from '../state-project.js';
import type { SizingDocument } from '../configure-sizing.js';
import { matrixTabs } from '../build-lanes.js';
import { configureHiddenOccurrences, wholeBuildTab, type ConfigureHidden, type ConfigureHideGroup, type ConfigureHideSequence } from '../configure-hidden.js';
import { matrixSourceLabel } from '../matrix-seed.js';
import type { PlacementPart } from '../placement.js';
import { RECIPE_VERSION_RE } from '../dataset-schema.js';
import { isRecord } from '../doc-check.js';
import { matrixProblems, multiply, treeName, type AssemblyInput, type Matrix16, type StepSource } from './assembler.js';

export interface ManifestPart extends PlacementPart {
  occId: string;
  comp: string;
  path: string;
  name?: string;
  rel?: readonly string[];
  c?: readonly number[]
}
export type ConfigureGroup = ConfigureHideGroup;
export type ConfigureSequence = ConfigureHideSequence;
export type { ConfigureHidden };
export interface MissingSource {
  what: string;
  count?: number;
  reason: string;
  file?: string;
  kit?: boolean
}
export interface HiddenPart { what: string; count: number }
export interface StepManifest {
  input: AssemblyInput;
  config: Record<string, unknown>;
  missing: MissingSource[];
  hidden: HiddenPart[];
  size: { x: number; y: number } | null
}
export interface ResolvedStepBuild { config: Record<string, unknown>; rows: readonly string[] }
export interface CadRecipeInstance {
  part: string;
  name: string;
  group?: string;
  m: readonly number[];
  c?: readonly number[]
}
export interface CadRecipe {
  format?: string;
  recipe: string;
  station?: string;
  variant?: string;
  channel?: string;
  status?: string;
  version?: string;
  notes?: string;
  resolvedFromVersions?: readonly string[];
  parts?: Readonly<Record<string, number>>;
  files: Readonly<Record<string, string>>;
  instances: readonly CadRecipeInstance[];
}
export interface RecipePartSwap {
  matchRecipes?: string | readonly string[];
  replacePart: string;
  withPart: string;
  file?: string;
  transform?: readonly number[];
  renameInstance?: boolean;
  status?: string
}
export interface RecipeOverride {
  removeParts?: readonly string[];
  replaceInstances?: readonly CadRecipeInstance[];
  addInstances?: readonly CadRecipeInstance[];
  files?: Readonly<Record<string, string>>;
  status?: string;
  notes?: string
}
export interface RecipeVersionOverlay {
  format?: string;
  version?: string;
  channel?: string;
  extends?: string | null;
  description?: string;
  partSwaps?: readonly RecipePartSwap[];
  recipeOverrides?: Readonly<Record<string, RecipeOverride>>
}
export interface StepAdapterOptionsBase {
  config: Record<string, unknown>;
  build?: ResolvedStepBuild | null;
  hidden?: ConfigureHidden | undefined;
  unlisted?: ReadonlySet<string> | undefined;
  matrix?: typeof MATRIX_STATE.MAT | undefined;
  parts: readonly ManifestPart[];
  sequence: ConfigureSequence | null;
  sourceUrl: (url: string) => string | null;
  nameOf?: (comp: string, occId?: string) => string;
}
export interface StepAdapterContext {
  project: string;
  base: string;
  label: string;
  config: Record<string, unknown>;
  build: ResolvedStepBuild | null;
  hidden?: ConfigureHidden | undefined;
  unlisted?: ReadonlySet<string> | undefined;
  parts: readonly ManifestPart[];
  sequence: ConfigureSequence | null;
  smartObjects: unknown;
  matrix?: typeof MATRIX_STATE.MAT | undefined;
  dataset?: typeof PROJECT_STATE.DS | undefined;
  cfgSize?: Readonly<Record<string, number>> | null | undefined;
  ownGantry?: boolean | undefined;
  gantrySize?: Readonly<{ x: number; y: number }> | null | undefined;
  sizing?: SizingDocument | null | undefined;
  recipeVersion?: string | undefined;
  recipeOverlays?: readonly RecipeVersionOverlay[] | undefined;
  sourceUrl: (url: string) => string | null;
  nameOf: (comp: string, occId?: string) => string;
  fetchJson: (path: string) => Promise<unknown>;
}
export interface StepAdapter {
  id: string;
  sourcesFromTree?: boolean;
  size(): { x: number; y: number } | null;
  manifest(context: StepAdapterContext): Promise<StepManifest>
}

export const RECIPE_LINK = /(?:^|\/)CAD\/Recipes\/(?!versions\/).+\.json$/i;

export function resolvedStepBuild(config: Record<string, unknown>): ResolvedStepBuild | null {
  const spec = buildSpecFromMatrix(config as MatrixConfig);
  return spec ? { config: spec.config, rows: spec.rows } : null;
}

export function settledBuild(config: Record<string, unknown>, build?: ResolvedStepBuild | null): ResolvedStepBuild {
  const settled = build && Array.isArray(build.rows) && build.config ? build : resolvedStepBuild(config);
  if (!settled) throw new Error('This build has no decision tree to resolve.');
  return settled;
}

export const configureHidden = (config: MatrixConfig, sequence: ConfigureSequence | null, occurrenceIds: Iterable<string>, matrix: typeof MATRIX_STATE.MAT = MATRIX_STATE.MAT): ConfigureHidden =>
  configureHiddenOccurrences(config, sequence, wholeBuildTab(matrixTabs(matrix)), occurrenceIds);

export const rowStepLink = (row: { files?: readonly { url?: string }[] }): string | null =>
  (row.files || []).map(file => String(file?.url || '')).find(url => /\.(?:step|stp)$/i.test(url) || RECIPE_LINK.test(url)) || null;

export const repositoryLabel = (segment: string): string => matrixSourceLabel(String(segment || '').replace(/^X_(?=[^_])/, 'X '));

export function subassemblyFileLabel(url: string): string {
  const leaf = decodeURIComponent(url.split('/').pop() || '').replace(/\.(?:step|stp|json)$/i, '');
  return repositoryLabel(leaf) || leaf;
}

export function subassemblyFolderLabel(url: string): string {
  const parts = (/\/(?:blob|raw|tree)\/[^/]+\/(.+)$/.exec(url)?.[1] || url).split('/');
  const raw = parts.length > 1 ? parts[parts.length - 2] || '' : '';
  const seg = RECIPE_LINK.test(url) && /^Recipes$/i.test(raw) && parts.length > 2 ? parts[parts.length - 3] || '' : raw;
  return repositoryLabel(seg) || 'Subassemblies';
}

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const isOptString = (value: unknown) => value === undefined || typeof value === 'string';
const isStringArray = (value: unknown) => Array.isArray(value) && value.every(p => typeof p === 'string');
const isOptArray = <T>(value: unknown, check: (item: unknown) => item is T) => value === undefined || (Array.isArray(value) && value.every(check));
const isSafeRecipePath = (file: unknown): file is string => typeof file === 'string' && !!file && !file.startsWith('/') && !/[\\:?#]/.test(file) && file.split('/').every(seg => seg.length > 0 && seg !== '.' && seg !== '..');
const isSafeStepPath = (file: unknown): file is string => isSafeRecipePath(file) && /\.(?:step|stp)$/i.test(file);
const isStepFileMap = (value: unknown) => isRecord(value) && Object.entries(value).every(([key, file]) => key.trim().length > 0 && isSafeStepPath(file));

const recipeRoot = (recipeLink: string): string => /\/CAD\/Recipes\/.+$/i.test(recipeLink) ? recipeLink.replace(/\/CAD\/Recipes\/.+$/i, '')
  : /^CAD\/Recipes\/.+$/i.test(recipeLink) ? '' : recipeLink.replace(/(\/(?:blob|raw)\/[^/]+)\/.*$/, '$1');

export function recipePartLink(recipeLink: string, file: string): string {
  if (!isSafeRecipePath(file)) return '';
  const encoded = file.split('/').map(encodeURIComponent).join('/');
  if (/\/CAD\/Recipes\/.+$/i.test(recipeLink)) return recipeLink.replace(/\/CAD\/Recipes\/.+$/i, '/' + encoded);
  if (/^CAD\/Recipes\/.+$/i.test(recipeLink)) return encoded;
  return recipeLink.replace(/(\/(?:blob|raw)\/[^/]+\/).*$/, '$1' + encoded);
}

export const recipeVersionLink = (recipeLink: string, version: string): string => RECIPE_VERSION_RE.test(version) ? recipePartLink(recipeLink, 'CAD/Recipes/versions/' + version + '.json') : '';

const cleanMatrix16 = (m: readonly number[]): number[] => m.map((raw, idx) => {
  const v = Number(raw);
  if (Math.abs(v) < 1e-11) return 0;
  if (idx === 3 || idx === 7 || idx === 11) return Math.round(v * 1e7) / 1e7;
  return idx >= 12 ? (idx === 15 ? 1 : 0) : Math.round(v * 1e10) / 1e10;
});

function globMatch(text: string, pattern: string): boolean {
  const compact = pattern.replace(/\*+/g, '*');
  let re = '^';
  for (let i = 0; i < compact.length; i++) {
    const ch = compact.charAt(i);
    if (ch === '*') {
      re += '.*';
      continue;
    }
    if (ch === '?') {
      re += '.';
      continue;
    }
    if (ch === '[') {
      let j = i + 1;
      if (compact.charAt(j) === '!') j++;
      if (compact.charAt(j) === ']') j++;
      while (j < compact.length && compact.charAt(j) !== ']') j++;
      if (j < compact.length) {
        let body = compact.slice(i + 1, j).replace(/\\/g, '\\\\');
        body = body.startsWith('!') ? '^' + body.slice(1) : body.startsWith('^') ? '\\' + body : body;
        re += '[' + body + ']';
        i = j;
        continue;
      }
    }
    re += ch.replace(/[.+^$(){}|[\]\\]/g, '\\$&');
  }
  return new RegExp(re + '$', 's').test(text);
}

const cloneInstance = (inst: CadRecipeInstance): { part: string; name: string; group?: string; m: number[]; c?: number[] } => ({
  part: inst.part, name: inst.name, ...(inst.group !== undefined ? { group: inst.group } : {}), m: [...inst.m], ...(inst.c !== undefined ? { c: [...inst.c] } : {})
});

export function applyRecipeOverlay(recipe: CadRecipe, overlays: readonly RecipeVersionOverlay[]): CadRecipe {
  const files: Record<string, string> = { ...recipe.files };
  const recipeId = recipe.recipe;
  const appliedVersions: string[] = [];
  let instances = recipe.instances.map(cloneInstance);
  let { channel, status, version, notes } = recipe;
  for (const ver of overlays) {
    appliedVersions.push(ver.version || '');
    if (ver.channel) channel = ver.channel;
    if (ver.version) version = ver.version;
    for (const swap of ver.partSwaps || []) {
      if (swap.matchRecipes !== undefined) {
        const patterns = typeof swap.matchRecipes === 'string' ? [swap.matchRecipes] : swap.matchRecipes;
        if (!patterns.some(pat => globMatch(recipeId, pat))) continue;
      }
      let changed = false;
      for (const inst of instances) {
        if (inst.part !== swap.replacePart) continue;
        inst.part = swap.withPart;
        if (swap.renameInstance) {
          const colon = inst.name.lastIndexOf(':');
          inst.name = swap.withPart + (colon >= 0 ? inst.name.slice(colon) : '');
        }
        if (swap.transform !== undefined) inst.m = cleanMatrix16(multiply(inst.m, swap.transform));
        changed = true;
      }
      if (changed) {
        if (swap.file) files[swap.withPart] = swap.file;
        if (!instances.some(inst => inst.part === swap.replacePart)) delete files[swap.replacePart];
        if (swap.status) status = swap.status;
      }
    }
    const override = ver.recipeOverrides?.[recipeId];
    if (override) {
      if (override.removeParts?.length) {
        const drop = new Set(override.removeParts);
        instances = instances.filter(inst => !drop.has(inst.part));
        for (const part of drop) delete files[part];
      }
      if (override.replaceInstances !== undefined) instances = override.replaceInstances.map(cloneInstance);
      if (override.addInstances !== undefined) instances.push(...override.addInstances.map(cloneInstance));
      if (override.files) Object.assign(files, override.files);
      if (override.status) status = override.status;
      if (override.notes) notes = override.notes;
    }
  }
  const counts = new Map<string, number>();
  for (const inst of instances) counts.set(inst.part, (counts.get(inst.part) || 0) + 1);
  const parts = Object.fromEntries([...counts.keys()].sort().map(key => [key, counts.get(key) ?? 0]));
  const nextFiles = Object.fromEntries(Object.keys(files).sort().flatMap(key => counts.has(key) && files[key] !== undefined ? [[key, files[key]] as const] : []));
  const resolvedFromVersions = appliedVersions.length ? appliedVersions.filter(Boolean) : recipe.resolvedFromVersions;
  return {
    ...recipe, ...(channel !== undefined ? { channel } : {}), ...(status !== undefined ? { status } : {}), ...(version !== undefined ? { version } : {}),
    ...(notes !== undefined ? { notes } : {}), ...(resolvedFromVersions !== undefined ? { resolvedFromVersions } : {}), parts, files: nextFiles, instances
  };
}

const isCadRecipeInstance = (value: unknown): value is CadRecipeInstance =>
  isRecord(value) && isNonEmptyString(value.part) && isNonEmptyString(value.name) && !matrixProblems(value.m).length
  && (value.c === undefined || (Array.isArray(value.c) && value.c.length === 3 && value.c.every(v => typeof v === 'number' && Number.isFinite(v)))) && isOptString(value.group);

export const isCadRecipe = (value: unknown): value is CadRecipe =>
  isRecord(value) && isNonEmptyString(value.recipe) && Array.isArray(value.instances) && value.instances.every(isCadRecipeInstance) && isStepFileMap(value.files);

const isRecipePartSwap = (value: unknown): value is RecipePartSwap =>
  isRecord(value) && isNonEmptyString(value.replacePart) && isNonEmptyString(value.withPart) && (value.file === undefined || isSafeStepPath(value.file))
  && (value.transform === undefined || !matrixProblems(value.transform).length) && (value.matchRecipes === undefined || typeof value.matchRecipes === 'string' || isStringArray(value.matchRecipes))
  && (value.renameInstance === undefined || typeof value.renameInstance === 'boolean') && isOptString(value.status);

const isRecipeOverride = (value: unknown): value is RecipeOverride =>
  isRecord(value) && (value.removeParts === undefined || isStringArray(value.removeParts)) && isOptArray(value.replaceInstances, isCadRecipeInstance)
  && isOptArray(value.addInstances, isCadRecipeInstance) && (value.files === undefined || isStepFileMap(value.files)) && isOptString(value.status) && isOptString(value.notes);

export const isRecipeVersionOverlay = (value: unknown): value is RecipeVersionOverlay =>
  isRecord(value) && (value.version === undefined || (typeof value.version === 'string' && RECIPE_VERSION_RE.test(value.version)))
  && (value.extends === undefined || value.extends === null || (typeof value.extends === 'string' && RECIPE_VERSION_RE.test(value.extends)))
  && isOptString(value.channel) && isOptString(value.description) && isOptArray(value.partSwaps, isRecipePartSwap)
  && (value.recipeOverrides === undefined || (isRecord(value.recipeOverrides) && Object.values(value.recipeOverrides).every(isRecipeOverride)));

export function recipeSources(
  recipe: CadRecipe, link: string, sourceUrl: (url: string) => string | null, place: string | undefined,
  seated: (instance: CadRecipeInstance) => Matrix16[], missing: MissingSource[]
): (StepSource & { seats: Matrix16[] })[] {
  const folder = subassemblyFolderLabel(link);
  const label = subassemblyFileLabel(link);
  const out = new Map<string, StepSource & { seats: Matrix16[] }>();
  for (const instance of recipe.instances) {
    const seats = seated(instance);
    if (!seats.length) continue;
    const file = recipe.files[instance.part];
    const resolved = file ? recipePartLink(link, file) : '';
    const url = resolved ? sourceUrl(resolved) : null;
    if (!url) {
      missing.push({ what: instance.part, file: label, reason: 'its recipe names no part file for it' });
      continue;
    }
    const sub = instance.group ? instance.group.split('/').map(treeName).filter(Boolean) : [];
    const group = [folder, label, ...(place ? [place] : []), ...sub];
    const partName = treeName(instance.name);
    const id = url + '\u0000' + group.join('\u0000') + '\u0000' + partName, known = out.get(id);
    if (known) known.seats.push(...seats);
    else out.set(id, { url, id, folder, label: instance.part, group, partName, seats: [...seats] });
  }
  return [...out.values()];
}

const MAX_OVERLAY_DEPTH = 8;

async function fetchRootOverlayChain(context: Pick<StepAdapterContext, 'sourceUrl' | 'fetchJson'>, sampleLink: string, version: string): Promise<RecipeVersionOverlay[] | null> {
  const chain: RecipeVersionOverlay[] = [], seen = new Set<string>();
  let cur: string | null | undefined = version;
  while (cur) {
    if (seen.has(cur)) throw new Error('Recipe version cycle at ' + cur);
    if (seen.size >= MAX_OVERLAY_DEPTH) throw new Error('Recipe version chain is too deep at ' + cur);
    seen.add(cur);
    const link = recipeVersionLink(sampleLink, cur);
    const url = link ? context.sourceUrl(link) : null;
    let raw: unknown = undefined;
    if (url) { try { raw = await context.fetchJson(url); } catch { raw = undefined; } }
    if (raw === undefined) {
      if (cur === version) return null;
      throw new Error('Recipe version ' + cur + ' could not be loaded');
    }
    if (!isRecipeVersionOverlay(raw)) throw new Error('Recipe version ' + cur + ' has an invalid shape');
    chain.push(raw);
    cur = raw.extends;
  }
  return chain.reverse();
}

export async function fetchRowRecipes(
  context: Pick<StepAdapterContext, 'matrix' | 'sourceUrl' | 'fetchJson' | 'recipeVersion' | 'recipeOverlays'>,
  build: ResolvedStepBuild, overlays: readonly RecipeVersionOverlay[] = []
): Promise<Map<string, CadRecipe>> {
  const matrix = context.matrix !== undefined ? context.matrix : MATRIX_STATE.MAT;
  const winners = new Set(build.rows.map(String));
  const links = new Set((matrix?.rows || []).filter(row => row.kind !== 'option' && winners.has(String(row.id || row.name)))
    .map(rowStepLink).filter((link): link is string => !!link && RECIPE_LINK.test(link)));
  const direct = overlays.length ? overlays : context.recipeOverlays?.length ? context.recipeOverlays : null;
  if (direct && !direct.every(isRecipeVersionOverlay)) throw new Error('Recipe overlay has an invalid shape');
  const rootOverlays = new Map<string, readonly RecipeVersionOverlay[]>();
  const version = direct ? undefined : context.recipeVersion?.trim() || undefined;
  if (version && links.size) {
    if (!RECIPE_VERSION_RE.test(version)) throw new Error('Invalid recipe version ' + version);
    const sampleByRoot = new Map<string, string>();
    for (const link of links) {
      const root = recipeRoot(link);
      if (!sampleByRoot.has(root)) sampleByRoot.set(root, link);
    }
    let resolvedRoots = 0;
    await Promise.all([...sampleByRoot.entries()].map(async ([root, sampleLink]) => {
      const chain = await fetchRootOverlayChain(context, sampleLink, version);
      if (chain) {
        resolvedRoots++;
        rootOverlays.set(root, chain);
      }
    }));
    if (!resolvedRoots) throw new Error('Recipe version ' + version + ' could not be loaded');
  }
  const recipes = new Map<string, CadRecipe>();
  await Promise.all([...links].map(async link => {
    const url = context.sourceUrl(link);
    const recipe = url ? await context.fetchJson(url).catch(() => null) : null;
    if (!isCadRecipe(recipe)) return;
    const active = direct || rootOverlays.get(recipeRoot(link)) || [];
    recipes.set(link, active.length ? applyRecipeOverlay(recipe, active) : recipe);
  }));
  return recipes;
}

import type { Object3D } from 'three';
import { manifestParts, type BomSource, type ManifestDocument } from './bom.js';
import { hasGuide, type BuildConfig } from './build-lanes.js';
import { must } from './checked.js';
import type { DatasetRow } from './datasets.js';
import { effectiveDimensionValues } from './dimensions.js';
import { BuildGuide, type Guide } from './guide.js';
import type { MatrixDocument } from './matrix-document.js';
import { partsLeftOut, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { activePairs, combineMatrices, matches, memberConfig, pairEffects, type Alignment, type PairMatrix } from './pairs.js';
import { partNamesDocument, type PartNamesDocument } from './part-names.js';
import type { PluginContext } from './project-plugins.js';
import { pairs } from './project-selector.js';
import { PROJECTS } from './projects.js';
import { sceneOccurrenceId, sceneOf, type SceneAsset } from './scene-assets.js';
import type { ProjectSizes } from './sizing.js';
import { AUTHORED_STATE, type AuthoredDocument } from './state-authored.js';
import { BUILDER_DOCS_STATE } from './state-builder-docs.js';
import { CONFIGURATION_STATE } from './state-configuration.js';
import { GUIDE_STATE } from './state-guide.js';
import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { currentProjectKey, PROJECT_STATE } from './state-project.js';
import type { BuilderRegistryEntry } from './state.js';
import { occurrenceRegistryKey } from './util.js';

export type ProjectRole = 'guide' | 'view' | 'context' | 'out';
export interface LoadedProject {
  id: string;
  ds: DatasetRow;
  role: ProjectRole;
  registry: Map<string, BuilderRegistryEntry>;
  cell: Object3D | undefined;
  manifest: ManifestDocument | null;
  materialBindings: Record<string, string>;
  smartObjects: unknown;
  matrix: MatrixDocument | null;
  guide: Guide | null;
  bom: BomSource | null;
  partNames: PartNamesDocument | null;
  sizes: ProjectSizes | null;
  geometryMeta: NonNullable<AuthoredDocument['geometryMeta']>;
  geometryAppearances: NonNullable<AuthoredDocument['geometryAppearances']>;
  drawnByGuide?: ReadonlySet<string>;
  fixed?: { config: BuildConfig; size: Record<string, number> };
}
export interface BuildProject extends LoadedProject { config: BuildConfig }
export interface Build {
  projects: BuildProject[];
  pairs: PairMatrix[];
  choices: BuildConfig;
  size: Record<string, number>;
  hidden: ReadonlyMap<string, ReadonlySet<string>>;
}

let partners: readonly LoadedProject[] = [];
export function setPartners(list: readonly Omit<LoadedProject, 'role'>[]): void {
  for (const { cell } of partners) cell?.removeFromParent();
  for (const { id, cell } of list) if (cell) cell.userData.project = id;
  const guide = currentProjectKey(), rules = activePairs([guide, ...list.map(project => project.id)], pairs).flatMap(pair => pair.assemble ?? []);
  partners = list.map(project => ({
    ...project, role: rules.some(rule => rule.project === guide && rule.partner === project.id) ? 'context' : project.ds.generated || rules.some(rule => rule.project === project.id && rule.partner === guide) ? 'out' : 'view',
  }));
}
export const allPartners = (): readonly LoadedProject[] => partners;
export const partnerOf = (id: string): LoadedProject | null => partners.find(project => project.id === id) ?? null;

const unchanged = (was: readonly unknown[], now: readonly unknown[]): boolean => was.length === now.length && now.every((value, i) => value === was[i]);
let open: { of: readonly unknown[]; project: LoadedProject } | null = null;
export function openProject(): LoadedProject {
  const id = currentProjectKey(), { MAT, SIZES } = MATRIX_STATE, { DS } = PROJECT_STATE, { registry, cells, MANIFEST, MATERIAL_BINDINGS, smartObjectDescriptors } = MODEL_STATE, { AUTHORED } = AUTHORED_STATE, { GUIDE } = GUIDE_STATE;
  const cell = cells?.[0]?.group, bom = BUILDER_DOCS_STATE._deliv?.bom ?? null, partNames = partNamesDocument(), of = [id, DS, registry, cell, MANIFEST, MATERIAL_BINDINGS, smartObjectDescriptors, MAT, GUIDE, bom, partNames, SIZES, AUTHORED?.geometryMeta, AUTHORED?.geometryAppearances];
  if (!open || !unchanged(open.of, of)) open = { of, project: {
    id, ds: DS, role: 'guide', registry, cell, manifest: MANIFEST, materialBindings: MATERIAL_BINDINGS, smartObjects: smartObjectDescriptors,
    matrix: MAT?.combination?.members.find(member => member.id === id)?.matrix ?? MAT, guide: GUIDE, bom, partNames,
    sizes: SIZES ?? null, geometryMeta: AUTHORED?.geometryMeta ?? {}, geometryAppearances: AUTHORED?.geometryAppearances ?? {},
  } };
  return open.project;
}
const loaded = (): LoadedProject[] => [openProject(), ...partners].sort((a, b) => a.id < b.id ? -1 : 1);

export function combinedMatrix(own: MatrixDocument): MatrixDocument {
  const members = loaded().flatMap(({ id, role, matrix, fixed }) => fixed ? [] : [{ id, label: PROJECTS[id]?.label || id, matrix: role === 'guide' ? own : matrix as MatrixDocument }]);
  return members.length < 2 ? own : combineMatrices(members, activePairs(members.map(member => member.id), pairs), currentProjectKey());
}

let builds: { of: readonly unknown[]; build: Build }[] = [];
function buildOf(list: readonly LoadedProject[], chosen: BuildConfig): Build {
  const { MAT } = MATRIX_STATE, { cfgSize } = CONFIGURATION_STATE, c = MAT?.combination, size = Object.assign({}, cfgSize, effectiveDimensionValues(MAT, cfgSize, chosen), ...list.map(project => project.fixed?.size)) as Record<string, number>;
  const of = [MAT, pairs, JSON.stringify([chosen, size]), ...list], known = builds.find(entry => unchanged(entry.of, of));
  if (known) return known.build;
  const config = { ...chosen }, active = activePairs(list.map(project => project.id), pairs), projects = list.map(project => ({ ...project, config: project.fixed?.config ?? (c ? memberConfig(c, project, config) : config) }));
  const choices = Object.fromEntries(projects.flatMap(({ id, config: own }) => Object.entries(own).map(([axis, code]) => [id + '.' + axis, code]))), build = { projects, pairs: active, choices, size, hidden: pairEffects(active, choices) };
  builds = [{ of, build }, ...builds.slice(0, 2)];
  return build;
}
export const currentBuild = (config: BuildConfig = CONFIGURATION_STATE.treeCfg ?? {}): Build => buildOf(loaded().filter(project => !project.fixed), config);
export const stageBuild = (config: BuildConfig = CONFIGURATION_STATE.treeCfg ?? {}): Build => buildOf(loaded(), config);
export const guideOf = ({ projects }: Build): BuildProject => projects.find(project => project.role === 'guide') as BuildProject;

export function hasOwnGuide(id: string): boolean {
  const own = currentBuild().projects.find(project => project.id === id);
  return !own || hasGuide(own.matrix, own.config);
}

export function alignmentOf(build: Build, id: string): { align: Alignment; partner: BuildProject } | null {
  for (const { projects, align } of build.pairs) for (const rule of align ?? []) if (rule.project === id && matches(rule.when, build.choices)) {
    const partner = build.projects.find(project => project.id !== id && projects.includes(project.id));
    return partner ? { align: rule, partner } : null;
  }
  return null;
}
const lefts = new WeakMap<BuildProject, ReadonlySet<string>>();
export function leftOut(build: Build, project: BuildProject): ReadonlySet<string> {
  const known = lefts.get(project), { id, matrix, config, manifest } = project;
  if (known) return known;
  const chosen = new Set([...selectedOccurrenceIds(matrix, config)].map(occurrenceRegistryKey)), paths = alignmentOf(build, id)?.align.paths;
  const out = new Set([...[...partsLeftOut(matrix, config)].map(name => name.includes('|') ? name : occurrenceRegistryKey(name)).filter(key => !chosen.has(key)), ...[...build.hidden.get(id) ?? []].map(occurrenceRegistryKey)]);
  if (paths) for (const { occId, path } of manifestParts(manifest)) if (occId && !String(path ?? '').split('+').some(part => paths.includes(part))) out.add(occurrenceRegistryKey(occId));
  lefts.set(project, out);
  return out;
}
export const isLeftOut = (out: ReadonlySet<string>, key: string): boolean => out.has(key) || out.has(sceneOf(key) ?? key);
export interface Owner extends PluginContext { readonly parts: readonly (readonly [string, BuilderRegistryEntry])[] }
const owners = new WeakMap<BuildProject, { size: number; owner: Owner }>();
export function ownerOf(id: string): Owner {
  const build = (partnerOf(id)?.fixed ? stageBuild : currentBuild)(MODEL_STATE.BUILD?.config), project = must(build.projects.find(own => own.id === id), id), { registry } = project, { size } = registry, known = owners.get(project);
  if (known?.size === size) return known.owner;
  const out = leftOut(build, project), owner: Owner = { build, project, parts: [...registry].filter(([key, { smartObject }]) => !smartObject && !isLeftOut(out, key)) };
  owners.set(project, { size, owner });
  return owner;
}
export function chosenParts(build: Build, project: BuildProject): string[] {
  const out = leftOut(build, project);
  return [...selectedOccurrenceIds(project.matrix, project.config)].filter(part => !out.has(occurrenceRegistryKey(part)));
}
export function drawnParts(choice: BuildConfig, assets: readonly { id: string; asset: Pick<SceneAsset, 'project' | 'library' | 'parts'> }[] = [], surroundings = true): Map<string, Set<string>> {
  const drawn = new Map<string, Set<string>>(), add = (from: string, part: string) => { drawn.set(from, (drawn.get(from) ?? new Set<string>()).add(part)); };
  for (const build of surroundings && partners.some(({ fixed }) => fixed) ? [currentBuild(choice), stageBuild(choice)] : [currentBuild(choice)]) for (const project of build.projects) {
    const { id, role, manifest, guide, config } = project, out = leftOut(build, project);
    for (const { occId } of manifestParts(manifest)) if (occId && !out.has(occurrenceRegistryKey(occId))) add(id, occId);
    const open = role === 'guide' && guide && assets.length ? new BuildGuide(guide, { config, has: key => !isLeftOut(out, key) }) : null;
    for (const { id: descriptor, asset } of open ? assets : []) for (const { id: part } of asset.parts) if (open?.holds(occurrenceRegistryKey(sceneOccurrenceId(descriptor, part)))) add(asset.project ?? asset.library, part);
  }
  return drawn;
}

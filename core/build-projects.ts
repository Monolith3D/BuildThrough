import type { Object3D } from 'three';
import { manifestParts, type BomSource, type ManifestDocument } from './bom.js';
import type { BuildConfig } from './build-lanes.js';
import type { DatasetRow } from './datasets.js';
import { effectiveDimensionValues } from './dimensions.js';
import { BuildGuide, type Guide } from './guide.js';
import type { MatrixDocument } from './matrix-document.js';
import { partsLeftOut, selectedOccurrenceIds } from './matrix-selection-domain.js';
import { activePairs, combineMatrices, matches, memberConfig, memberView, pairEffects, type Alignment, type PairMatrix } from './pairs.js';
import { partNamesDocument, type PartNamesDocument } from './part-names.js';
import type { GeneratorContext } from './project-plugins.js';
import { pairs } from './project-selector.js';
import { PROJECTS } from './projects.js';
import { sceneOccurrenceId, sceneTarget, type SceneAsset } from './scene-assets.js';
import { openSizeRecipe } from './size-documents.js';
import type { SizeRecipe } from './size-recipe.js';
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
  sizes: SizeRecipe | null;
  geometryMeta: NonNullable<AuthoredDocument['geometryMeta']>;
  geometryAppearances: NonNullable<AuthoredDocument['geometryAppearances']>;
  drawnByGuide?: ReadonlySet<string>;
  fixed?: { config: BuildConfig; size: Record<string, number> };
}
export interface BuildProject extends LoadedProject { config: BuildConfig; view: BuildConfig }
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
  const guide = currentProjectKey(), rules = activePairs([guide, ...list.map(project => project.id)], pairs).flatMap(pair => pair.assemble ?? []);
  partners = list.map(project => ({
    ...project, role: rules.some(rule => rule.project === guide && rule.partner === project.id) ? 'context' : project.ds.generated || rules.some(rule => rule.project === project.id && rule.partner === guide) ? 'out' : 'view',
  }));
}
export const allPartners = (): readonly LoadedProject[] => partners;
export const partnerOf = (id: string): LoadedProject | null => partners.find(project => project.id === id) ?? null;

export function openProject(): LoadedProject {
  const id = currentProjectKey(), { MAT } = MATRIX_STATE, { registry, cells, MANIFEST, MATERIAL_BINDINGS, smartObjectDescriptors } = MODEL_STATE, { AUTHORED } = AUTHORED_STATE;
  return {
    id, ds: PROJECT_STATE.DS, role: 'guide', registry, cell: cells?.[0]?.group, manifest: MANIFEST, materialBindings: MATERIAL_BINDINGS, smartObjects: smartObjectDescriptors,
    matrix: MAT?.combination?.members.find(member => member.id === id)?.matrix ?? MAT, guide: GUIDE_STATE.GUIDE, bom: BUILDER_DOCS_STATE._deliv?.bom ?? null, partNames: partNamesDocument(),
    sizes: openSizeRecipe(), geometryMeta: AUTHORED?.geometryMeta ?? {}, geometryAppearances: AUTHORED?.geometryAppearances ?? {},
  };
}
const loaded = (): LoadedProject[] => [openProject(), ...partners].sort((a, b) => a.id < b.id ? -1 : 1);

export function combinedMatrix(own: MatrixDocument): MatrixDocument {
  const members = loaded().flatMap(({ id, role, matrix, fixed }) => fixed ? [] : [{ id, label: PROJECTS[id]?.label || id, matrix: role === 'guide' ? own : matrix as MatrixDocument }]);
  return members.length < 2 ? own : combineMatrices(members, activePairs(members.map(member => member.id), pairs), currentProjectKey());
}

function buildOf(list: readonly LoadedProject[], chosen: BuildConfig): Build {
  const { MAT } = MATRIX_STATE, { cfgSize } = CONFIGURATION_STATE, c = MAT?.combination, config = { ...chosen }, active = activePairs(list.map(project => project.id), pairs);
  const projects = list.map(project => ({ ...project, config: project.fixed?.config ?? (c ? memberConfig(c, project, config) : config), view: project.fixed?.config ?? (c ? memberView(c, project, config) : config) }));
  const choices = Object.fromEntries(projects.flatMap(({ id, config: own }) => Object.entries(own).map(([axis, code]) => [id + '.' + axis, code])));
  return { projects, pairs: active, choices, size: Object.assign({}, cfgSize, effectiveDimensionValues(MAT, cfgSize, config), ...list.map(project => project.fixed?.size)) as Record<string, number>, hidden: pairEffects(active, choices) };
}
export const currentBuild = (config: BuildConfig = CONFIGURATION_STATE.treeCfg ?? {}): Build => buildOf(loaded().filter(project => !project.fixed), config);
export const stageBuild = (config: BuildConfig = CONFIGURATION_STATE.treeCfg ?? {}): Build => buildOf(loaded(), config);
export const guideOf = ({ projects }: Build): BuildProject => projects.find(project => project.role === 'guide') as BuildProject;

export function alignmentOf(build: Build, id: string): { align: Alignment; partner: BuildProject } | null {
  for (const { projects, align } of build.pairs) for (const rule of align ?? []) if (rule.project === id && matches(rule.when, build.choices)) {
    const partner = build.projects.find(project => project.id !== id && projects.includes(project.id));
    return partner ? { align: rule, partner } : null;
  }
  return null;
}
export const onPath = (entry: Pick<BuilderRegistryEntry, 'path'> | undefined, paths: readonly string[] | undefined): boolean => !paths || String(entry?.path || '').split('+').some(part => paths.includes(part));
export function leftOut(build: Build, { id, matrix, config }: BuildProject): Set<string> {
  const chosen = new Set([...selectedOccurrenceIds(matrix, config)].map(occurrenceRegistryKey));
  return new Set([...[...partsLeftOut(matrix, config)].map(name => name.includes('|') ? name : occurrenceRegistryKey(name)).filter(key => !chosen.has(key)), ...[...build.hidden.get(id) ?? []].map(occurrenceRegistryKey)]);
}
export const isLeftOut = (out: ReadonlySet<string>, key: string, entry?: Pick<BuilderRegistryEntry, 'sceneAsset'>): boolean => out.has(key) || (!!entry?.sceneAsset && out.has(sceneTarget(entry.sceneAsset.descriptor)));
export function hasPart(build: Build, project: BuildProject): (key: string, entry: Pick<BuilderRegistryEntry, 'path' | 'sceneAsset'> | undefined) => boolean {
  const out = leftOut(build, project), paths = alignmentOf(build, project.id)?.align.paths;
  return (key, entry) => !isLeftOut(out, key, entry) && onPath(entry, paths);
}
export function chosenParts(build: Build, project: BuildProject): string[] {
  const has = hasPart(build, project);
  return [...selectedOccurrenceIds(project.matrix, project.config)].filter(part => { const key = occurrenceRegistryKey(part); return has(key, project.registry?.get(key)); });
}
export const generatorContext = ({ size }: Build, { ds, view }: BuildProject): GeneratorContext => ({ dataset: ds, matrix: MATRIX_STATE.MAT, config: view, cfgSize: size });
export function drawnParts(choice: BuildConfig, assets: readonly { id: string; asset: Pick<SceneAsset, 'project' | 'library' | 'parts'> }[] = []): Map<string, Set<string>> {
  const drawn = new Map<string, Set<string>>(), add = (from: string, part: string) => { drawn.set(from, (drawn.get(from) ?? new Set<string>()).add(part)); };
  for (const build of partners.some(({ fixed }) => fixed) ? [currentBuild(choice), stageBuild(choice)] : [currentBuild(choice)]) for (const project of build.projects) {
    const { id, role, manifest, guide, config } = project, out = leftOut(build, project), has = role === 'guide' ? (key: string) => !out.has(key) : hasPart(build, project);
    for (const { occId, path } of manifestParts(manifest)) if (occId && has(occurrenceRegistryKey(occId), { path: path ?? '' })) add(id, occId);
    const open = role === 'guide' && guide && assets.length ? new BuildGuide(guide, { config, has: key => !out.has(key) }) : null;
    for (const { id: descriptor, asset } of open ? assets : []) if (!out.has(sceneTarget(descriptor))) for (const { id: part } of asset.parts) if (open?.holds(occurrenceRegistryKey(sceneOccurrenceId(descriptor, part)))) add(asset.project ?? asset.library, part);
  }
  return drawn;
}

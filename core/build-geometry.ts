import { matrixAxes, optionExclusions, resolveBuildConfig, type BuildConfig } from './build-lanes.ts';
import { currentBuild, drawnParts, stageBuild } from './build-projects.ts';
import { formatByteProgress } from './download-progress.ts';
import { GeometryFiles } from './geometry-files.ts';
import { followModels, modelName, type ModelAsset, type ModelLoader } from './model-files.ts';
import type { ProjectPayload } from './project-payload.ts';
import { assetsOfGuide } from './scene-asset-runtime.ts';
import { CONFIGURATION_STATE } from './state-configuration.ts';
import { SIZE_SHAPES_FILE } from './size-recipe.ts';
import { atSize } from './sizing.ts';
import { MATRIX_STATE } from './state-matrix.ts';
import { sani } from './util.ts';

interface Model { files: GeometryFiles; meshes: ReadonlyMap<string, string> }
interface MeshPart { comp?: string; componentId?: string; geomId?: string }
export interface ShapeFile { path: string; load: () => Promise<void> }
export type ShapesFor = 'configure' | 'guide' | 'everything';

const models = new Map<string, Model>(), sizes = new Map<string, number>();
let arrived = false;

export const meshOfPart = (part: MeshPart): string => sani(part.comp || part.componentId || part.geomId || '');
export const knowSizes = (payload: ProjectPayload | null): void => { payload?.assets.forEach(({ path, bytes }) => sizes.set(modelName(path), bytes)); };

export async function openModel(loader: ModelLoader, id: string, [index, ...files]: readonly [string, ...string[]], parts: Promise<readonly (readonly [string, string])[]>): Promise<ModelAsset> {
  const [asset, meshes] = await Promise.all([loader.loadAsync(index), parts]);
  if (files.length) models.set(id, { files: new GeometryFiles(asset.scene, files, async path => (await loader.loadAsync(path)).scene), meshes: new Map(meshes) });
  return asset;
}

const shapeFiles = ({ files }: Model, paths: readonly string[]): ShapeFile[] => paths.map(path => ({ path, load: () => files.load(path).then(() => { arrived = true; }) }));
export async function loadMeshes(id: string, names: readonly string[]): Promise<void> {
  const model = models.get(id);
  if (model) await Promise.all(shapeFiles(model, model.files.missing(names)).map(file => file.load()));
}

export function missingShapes(use: ShapesFor, config: BuildConfig = CONFIGURATION_STATE.treeCfg ?? {}): ShapeFile[] {
  if (use === 'everything') return [...models.values()].flatMap(model => shapeFiles(model, model.files.missing()));
  const choice = resolveBuildConfig(MATRIX_STATE.MAT, config), onPages = use === 'guide', build = onPages ? stageBuild(choice) : currentBuild(choice);
  return [...drawnParts(choice, onPages ? assetsOfGuide() : [], onPages)].flatMap(([id, parts]) => {
    const project = build.projects.find(own => own.id === id), sized = project && atSize(build, project, onPages ? 'pages' : 'configure');
    return [[id, (part: string) => models.get(id)?.meshes.get(part)] as const, [id + '/' + SIZE_SHAPES_FILE, (part: string) => sized?.shapeOf?.(part)] as const].flatMap(([name, meshOf]) => {
      const model = models.get(name);
      return model ? shapeFiles(model, model.files.missing([...parts].flatMap(part => meshOf(part) ?? []))) : [];
    });
  });
}

export function* likelyShapes(): Generator<ShapeFile[]> {
  yield missingShapes('guide');
  const { MAT } = MATRIX_STATE, now = { ...CONFIGURATION_STATE.treeCfg }, shut = optionExclusions(MAT, now);
  for (const axis of matrixAxes(MAT)) for (const { code } of axis.values ?? []) {
    if (code !== now[axis.id] && !shut.has(axis.id + '|' + code)) yield missingShapes('configure', resolveBuildConfig(MAT, { ...now, [axis.id]: code }, axis.id));
  }
}

export interface ShownDownload { text: string; fraction: number | null }
export async function loadShapes(files: readonly ShapeFile[], show: (progress: ShownDownload) => void, others: readonly string[] = [], beside: () => Promise<unknown> = () => Promise.resolve()): Promise<void> {
  const stop = await followModels([...files.map(({ path }) => path), ...others], name => sizes.get(name), ({ loaded, total }) => {
    const text = formatByteProgress(loaded, total);
    if (text) show({ text, fraction: total ? Math.min(1, loaded / total) : null });
  });
  try { await Promise.all([...files.map(file => file.load()), beside()]); } finally { stop(); }
}
export function takeArrivals(): boolean {
  const some = arrived;
  arrived = false;
  return some;
}

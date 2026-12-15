import { spawnSync } from 'node:child_process';
import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from 'node:child_process';
import { childFailure } from './child_failure.ts';

export { childFailure } from './child_failure.ts';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as dsreg from './dataset_registry.ts';
import * as buildProjectPayload from './build_project_payload.ts';
import * as builderProjectProjection from './builder_project_projection.ts';
import * as builderSequenceProjection from './builder_sequence_projection.ts';
import * as builderStageRelease from './builder_stage_release.ts';
import * as builderConfigureProjection from './builder_configure_projection.ts';
import * as quantizeGlb from './quantize_glb.ts';
import * as deployPolicy from './builder_deploy_policy.ts';
import * as deployScope from './builder_deploy_scope.ts';
import { DOWNLOADS_SURFACE, DOWNLOAD_PAGES_DIR, MODEL_FILE, downloadFilesDir, downloadPagePath, downloadPageProblems } from '../core/download-page.ts';
import { cardRecordProves } from '../core/project-card-record.ts';
import * as builderVersion from './builder_version.ts';
import * as builderDataAssets from './builder_data_assets.ts';
import * as builderRuntimeAssets from './builder_runtime_assets.ts';
import * as refreshDerivedData from './refresh_derived_data.ts';
import * as conformance from './check_dataset_conformance.ts';
import * as renderMeshQuality from './render_mesh_quality.ts';
import { THREE_SERVED, THREE_URL_PREFIX, threePackageFile } from './three_package.ts';
import { isLink, posixRelative, rglob, rglobSuffix, sha256Bytes, sha256File, sortedPaths, walk } from './builder_bundle_files.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { FileSystemError, InputError, MissingKeyError, NotAnObjectError, OperationError, WrongTypeError, errorText } from '../server/errors.ts';
import { WINDOWS, isInside, pathKey, resolvePath, samePath, slashRelative } from '../server/files.ts';
import { compareCodePoints, isFilled, isObject, jsonEquals, show } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { JsonFloat, deepCopy, dumps, objectFrom, objectKeys, parse, parseBytes, setKey } from '../server/storage_json.ts';
import { lockedTargets } from '../server/studio_file_transaction.ts';
import * as browserBuild from '../server/browser_build.ts';
import { at, got, must } from '../server/checked.ts';
import { LEGACY_BRAND_OPTION_ERROR, hasLegacyBrandOption, loadTheme, siteThemeLeaks, themePage, themeSettings } from '../server/theme.ts';
import { projectSceneAssets } from '../server/scene_assets.ts';
import { projectSceneDescriptors, sceneDescriptorAssets } from './builder_scene_release.ts';
import { FRAME_HARDWARE_INDEX, PART_STEP_DIR, frameHardwareSteps, partLibraryStepEntries, partStepFile, readPartLibraryStep, type PartLibraryStep } from './frame_hardware_steps.ts';
import {
  BUILDER_FILES, DATA_DIR, PROJECTS_DIR, PROJECTS_ENV, PROJECT_FILE_KINDS, areaFolderRel, builderFile, bundlePath, configureProjects, dataArea, folderName, profileFiles, projectAddress, projectCheckFile, projectFolderRel,
  projectFolders, settingsWithProjects, shippedAreas, sourceFile, spec,
} from '../server/project_files.ts';

type Dict = Record<string, unknown>;
type Registry = dsreg.Registry;

const INITIAL_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const packagerConfig = { ROOT: INITIAL_ROOT };

export const SHARED_UI_DIR = path.join(INITIAL_ROOT, 'assets');
export const SHARED_UI_ASSETS: Record<string, string> = {
  'assets/monolith-ui-contracts.css': path.join(SHARED_UI_DIR, 'monolith-ui-contracts.css'),
  'assets/monolith-ui-primitives.css': path.join(SHARED_UI_DIR, 'monolith-ui-primitives.css'),
  'assets/monolith-ui-primitives.js': path.join(SHARED_UI_DIR, 'monolith-ui-primitives.js'),
};
export const RUNTIME_CLOSURE = path.join(INITIAL_ROOT, 'scripts', 'builder-runtime-closure.ts');
export const SCENE_PLAYBACK = path.join(INITIAL_ROOT, 'pipeline', 'builder_scene_release.ts');
export const COMPUTED_RUNTIME_IMPORTS: Record<string, string[]> = { 'core/step-assembly/kernel.js': ['options.moduleUrl'] };
export const RUNTIME_RESOURCE_SCRIPTS: Record<string, string[]> = { 'builder/reader-deliverables.js': ['assets/package/checklist.js'] };
export const LOADING_BUDGETS: Record<string, number> = {
  metadataModules: 256 * 1024, stylesheets: 384 * 1024, projectMetadata: 128 * 1024, configureScene: 2 * 1024 * 1024,
};
export const METADATA_FORBIDDEN_MODULES = new Set(['builder/app.js', THREE_URL_PREFIX + 'three.module.js', 'core/boot.js', 'core/sequence-storage.js', 'core/stage-timeline.js']);
export const MANIFEST_NAME = 'bundle-manifest.json';
export const SOURCE_PROVENANCE_NAME = 'source-provenance.json';
export const GEOMETRY_LICENSE_NOTICE = 'assets/project-geometry-license.txt';
export const ROOT_NOTICES: Record<string, string> = { 'LICENSE.txt': 'LICENSE', 'NOTICE.txt': 'NOTICE' };
export const FORBIDDEN_PARTS = new Set(['pipeline', 'authoring', '.transactions', '_history', '_intake', '_rebuild', '_authored']);
export const FORBIDDEN_SUFFIXES = new Set(['.step', '.stp', '.obj', '.mtl', '.f3d', '.fcstd']);
export const STATIC_SUFFIXES = new Set(['.js', '.mjs', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.hdr', '.txt']);
export const TEST_ONLY_SUFFIXES = ['.test.ts', '.support.ts', '.fixture.json'] as const;
export const TEXT_SUFFIXES = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);
export const RETAINED_GEOMETRY_NAME = 'retained-geometry.json';

function isFileFailure(error: unknown): boolean { return error instanceof FileSystemError || (error instanceof Error && /^E[A-Z]+$/.test(String((error as unknown as { code?: unknown }).code ?? ''))); }

function isRefusedInput(error: unknown): boolean { return error instanceof InputError || error instanceof SyntaxError; }

function isWrongType(error: unknown): boolean { return error instanceof WrongTypeError || error instanceof TypeError; }

function say(line: string): void {
  process.stdout.write(line + '\n');
}

export function rel(target: string): string {
  return projectAddress(resolvePath(target)) ?? slashRelative(resolvePath(target), resolvePath(packagerConfig.ROOT));
}

function jsonText(document: unknown): string {
  return dumps(document, { separators: [',', ':'], ensureAscii: false }) + '\n';
}

export function writeJson(target: string, document: unknown): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, jsonText(document), 'utf8');
}

function readJsonBytes(data: Uint8Array): unknown {
  return parseBytes(data);
}

function readJsonText(target: string): unknown {
  return parse(fs.readFileSync(target, 'utf8').replace(/\r\n?/g, '\n'));
}

function sourceBytes(source: string, expectedSha256: string | null = null): Buffer {
  const content = fs.readFileSync(source);
  if (expectedSha256 !== null && sha256Bytes(content) !== expectedSha256) {
    throw new OperationError(`source changed after provenance validation: ${path.basename(source)}`);
  }
  return content;
}

export function copy(source: string, outDir: string, destination: string | null = null, expectedSha256: string | null = null): void {
  if (!isInside(resolvePath(source), resolvePath(packagerConfig.ROOT)) && projectAddress(resolvePath(source)) === null) throw new OperationError(`source escapes Builder root: ${source}`);
  if (isLink(source)) throw new OperationError(`symlink source refused: ${source}`);
  const target = path.join(outDir, destination || rel(source));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (deployPolicy.pathSuffix(target).toLowerCase() === '.json') {
    writeJson(target, readJsonBytes(sourceBytes(source, expectedSha256)));
    return;
  }
  if (expectedSha256 !== null) {
    fs.writeFileSync(target, sourceBytes(source, expectedSha256));
    return;
  }
  copyFile2(source, target);
  if (['.js', '.mjs'].includes(deployPolicy.pathSuffix(target).toLowerCase())) dropSourceMapLink(target);
}

const SOURCE_MAP_LINK = Buffer.from('\n//# sourceMappingURL=');

export function withoutSourceMapLink(bytes: Buffer): Buffer {
  const start = bytes.lastIndexOf(SOURCE_MAP_LINK);
  if (start < 0) return bytes;
  const end = bytes.indexOf(0x0a, start + 1);
  if (end !== -1 && end !== bytes.length - 1) return bytes;
  return bytes.subarray(0, start + 1);
}

function dropSourceMapLink(target: string): void {
  const bytes = fs.readFileSync(target);
  const shipped = withoutSourceMapLink(bytes);
  if (shipped.length === bytes.length) return;
  const info = fs.statSync(target);
  fs.writeFileSync(target, shipped);
  fs.utimesSync(target, info.atime, info.mtime);
}

function copyFile2(source: string, target: string): void {
  fs.copyFileSync(source, target);
  const info = fs.statSync(source);
  fs.utimesSync(target, info.atime, info.mtime);
}

function publicJsonValue(value: unknown): unknown {
  if (isObject(value)) return objectFrom(objectKeys(value).map(key => [key, publicJsonValue(value[key])] as const));
  if (Array.isArray(value)) return value.map(publicJsonValue);
  if (typeof value === 'string' && deployPolicy.LOCAL_PATH_RE.test(value)) return '[local-path-removed]';
  return value;
}

function copyPublicJson(source: string, outDir: string, destination: string | null = null, expectedSha256: string | null = null): string[] {
  const relative = destination || rel(source);
  const document = readJsonBytes(sourceBytes(source, expectedSha256));
  const [pruned, removed] = deployPolicy.stripInternalJsonFields(relative, document);
  writeJson(path.join(outDir, relative), publicJsonValue(pruned));
  return removed.map(field => `${relative}:${field}`);
}

export function copyDataJson(source: string, outDir: string, expectedSha256: string | null = null): string[] {
  const relative = rel(source);
  const hasInternal = deployPolicy.internalJsonFieldPaths(relative).length > 0;
  const hasProvenance = deployPolicy.provenanceJsonKeys(relative).length > 0;
  if (!hasInternal && !hasProvenance) {
    copy(source, outDir, null, expectedSha256);
    return [];
  }
  let document: unknown = readJsonBytes(sourceBytes(source, expectedSha256));
  const removed: string[] = [];
  if (hasInternal) { const [p, r] = deployPolicy.stripInternalJsonFields(relative, document); document = p; removed.push(...r); }
  if (hasProvenance) { const [p, r] = deployPolicy.stripProvenanceJsonKeys(relative, document); document = p; removed.push(...r); }
  if (!removed.length) {
    copy(source, outDir, null, expectedSha256);
    return [];
  }
  writeJson(path.join(outDir, relative), document);
  return removed.map(field => `${relative}:${field}`);
}

function nodeExecutable(): string {
  return process.env.NODE || process.execPath;
}

export const packagingHooks = {
  spawn: (file: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string> => spawnSync(file, args, options),
};

function typescriptReady(node: string): { ready: true } | { ready: false; missing: true } | { ready: false; failure: string } {
  const probe = packagingHooks.spawn(node, ['-e', "import('typescript').then(() => process.exit(0), () => process.exit(3))"], { cwd: packagerConfig.ROOT, encoding: 'utf8' });
  if (probe.status === 0 && !probe.signal && !probe.error) return { ready: true };
  if (probe.status === 3 && !probe.signal && !probe.error) return { ready: false, missing: true };
  return { ready: false, failure: childFailure(probe, 'the TypeScript probe') ?? 'the TypeScript probe failed' };
}

function which(name: string): string | null {
  const directories = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const extensions = WINDOWS ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const directory of directories) {
    for (const extension of WINDOWS ? extensions : ['']) {
      const candidate = path.join(directory, name + extension);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
      }
    }
  }
  return null;
}

export function installSpawn(command: readonly string[], windows = WINDOWS): { file: string; args: string[]; shell: boolean } {
  const [exe, ...args] = command;
  if (exe === undefined) throw new OperationError('an install command needs an executable');
  if (!windows) return { file: exe, args, shell: false };
  return { file: [`"${exe}"`, ...args].join(' '), args: [], shell: true };
}

function ensureTypeScript(node: string): void {
  const before = typescriptReady(node);
  if (before.ready) return;
  if ('failure' in before) throw new OperationError(`the TypeScript dependency probe failed: ${before.failure}`);
  const pkg = readJsonText(path.join(packagerConfig.ROOT, 'package.json')) as Dict;
  const version = ((isFilled(pkg.devDependencies) ? pkg.devDependencies : {}) as Dict).typescript || ((isFilled(pkg.dependencies) ? pkg.dependencies : {}) as Dict).typescript;
  if (!version) throw new OperationError('package.json pins no typescript version');
  const attempts: string[][] = [];
  const pnpm = which('pnpm');
  if (pnpm && fs.existsSync(path.join(packagerConfig.ROOT, 'pnpm-lock.yaml'))) attempts.push([pnpm, 'install', '--frozen-lockfile', '--prod=false', '--ignore-scripts']);
  const npm = which('npm');
  if (npm) attempts.push([npm, 'install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', `typescript@${String(version)}`]);
  const failures: string[] = [];
  for (const command of attempts) {
    const spawn = installSpawn(command);
    const name = path.basename(at(command, 0));
    const result = packagingHooks.spawn(spawn.file, spawn.args, { cwd: packagerConfig.ROOT, encoding: 'utf8', shell: spawn.shell });
    const failed = childFailure(result, `${name} install`);
    if (failed) { failures.push(failed); continue; }
    const after = typescriptReady(node);
    if (after.ready) {
      say(`  typescript installed via ${name}`);
      return;
    }
    failures.push('failure' in after ? `after ${name} install, ${after.failure}` : `after ${name} install, typescript still does not import`);
  }
  throw new OperationError('packaging needs the typescript package (devDependency) and it could not be installed. Run pnpm install or npm install before packaging' + (failures.length ? `. Attempts: ${failures.join('. ')}` : '. No pnpm or npm was found'));
}

const BROWSER_RUNTIME_BUILT = new Set<string>();

export function buildBrowserRuntime(): void {
  const root = resolvePath(packagerConfig.ROOT);
  if (BROWSER_RUNTIME_BUILT.has(root) || !fs.existsSync(path.join(root, 'tsconfig.json'))) return;
  ensureTypeScript(nodeExecutable());
  let report: browserBuild.BuildReport;
  try {
    report = browserBuild.buildStrict(root);
  } catch (error) {
    throw new OperationError(`the browser runtime does not compile:\n${errorText(error)}`);
  }
  BROWSER_RUNTIME_BUILT.add(root);
  say(`  browser runtime: ${String(report.sources)} modules compiled, ${String(report.written.length)} output files changed on disk`);
}

export function playedScenes(projectRoot: string, project: string, sequenceFile: string): Set<string> {
  const smartObjects = path.join(projectRoot, folderName('smartObjects'));
  if (!fs.existsSync(smartObjects) || !sceneDescriptorAssets(readJsonText(smartObjects)).size) return new Set();
  buildBrowserRuntime();
  const result = packagingHooks.spawn(nodeExecutable(), [SCENE_PLAYBACK, packagerConfig.ROOT, projectRoot, project, sequenceFile], { cwd: packagerConfig.ROOT, encoding: 'utf8', maxBuffer: 1 << 30 });
  const failure = childFailure(result, 'scene playback');
  if (failure) throw new OperationError(`scene playback failed: ${failure}`);
  const answer = String(result.stdout ?? '').trim().split('\n').pop() ?? '';
  let played: unknown;
  try {
    played = (JSON.parse(answer) as { played?: unknown }).played;
  } catch {
    played = null;
  }
  if (!Array.isArray(played)) throw new OperationError(`scene playback failed: it exited 0 without an answer${answer ? `: ${answer.slice(-2000)}` : ''}`);
  return new Set(played.map(String));
}

function copyRuntimeJson(source: string, outDir: string, relative: string): string[] {
  const document = readJsonText(source);
  const [pruned, removed] = deployPolicy.stripProvenanceJsonKeys(relative, document);
  if (!removed.length) {
    copy(source, outDir, relative);
    return [];
  }
  writeJson(path.join(outDir, relative), pruned);
  return removed.map(field => `${relative}:${field}`);
}

function isRegularFile(target: string): boolean {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

export function copyRuntimeTree(source: string, outDir: string, destination: string, removedFields: string[] | null = null,
  withheldFiles: Set<string> | null = null, runtimeFiles: Set<string> | null = null): void {
  if (!fs.existsSync(source)) return;
  for (const item of rglob(source)) {
    if (!isRegularFile(item) || isLink(item)) continue;
    const relative = destination + '/' + posixRelative(item, source);
    if (relative === 'builder/builder.html' || relative === 'builder/favicon.svg') continue;
    const suffix = deployPolicy.pathSuffix(item).toLowerCase();
    if ((suffix === '.js' || suffix === '.mjs') && runtimeFiles !== null && !runtimeFiles.has(relative)) continue;
    if (withheldFiles?.has(relative)) {
      say(`  withheld (disabled surface asset): ${relative}`);
      continue;
    }
    if (!STATIC_SUFFIXES.has(suffix) || TEST_ONLY_SUFFIXES.some(ending => path.basename(item).endsWith(ending))) continue;
    const reason = deployPolicy.forbiddenBundlePathReason(relative);
    if (reason) {
      say(`  withheld (${reason}): ${relative}`);
      continue;
    }
    if (suffix === '.json' && deployPolicy.provenanceJsonKeys(relative).length) {
      const fields = copyRuntimeJson(item, outDir, relative);
      if (removedFields !== null) removedFields.push(...fields);
      continue;
    }
    copy(item, outDir, relative);
  }
}

export function copyThreeRuntime(outDir: string, runtimeFiles: ReadonlySet<string>): void {
  const names = [...runtimeFiles].filter(name => name.startsWith(THREE_URL_PREFIX)).concat(THREE_URL_PREFIX + 'LICENSE.txt').sort(compareCodePoints);
  for (const name of names) {
    const source = threePackageFile(name);
    if (source === null || isLink(source) || !isRegularFile(source)) throw new OperationError(`invalid Three.js runtime file: ${name}`);
    const target = path.join(outDir, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    copyFile2(source, target);
  }
}

export function copyNotices(outDir: string): void {
  for (const [shipped, source] of Object.entries(ROOT_NOTICES)) copy(path.join(packagerConfig.ROOT, source), outDir, shipped);
}

export function verifyNotices(outDir: string, violations: string[]): void {
  for (const [shipped, source] of [...Object.entries(ROOT_NOTICES), [GEOMETRY_LICENSE_NOTICE, GEOMETRY_LICENSE_NOTICE] as const]) {
    const target = path.join(outDir, shipped);
    if (!isRegularFile(target) || isLink(target)) violations.push(`notice missing: ${shipped}`);
    else if (!fs.readFileSync(target).equals(fs.readFileSync(path.join(packagerConfig.ROOT, source)))) violations.push(`notice differs from source: ${shipped}`);
  }
}

export function copySharedUiAssets(outDir: string): void {
  buildBrowserRuntime();
  const sharedRoot = resolvePath(SHARED_UI_DIR);
  for (const [destination, source] of Object.entries(SHARED_UI_ASSETS)) {
    if (!samePath(path.dirname(resolvePath(source)), sharedRoot) || isLink(source) || !isRegularFile(source)) {
      throw new OperationError(`invalid shared UI source: ${source}`);
    }
    const target = path.join(outDir, destination);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    copyFile2(source, target);
    if (['.js', '.mjs'].includes(deployPolicy.pathSuffix(target).toLowerCase())) dropSourceMapLink(target);
  }
}

function lookSkeleton(): Dict {
  return { version: 2, _rev: 0, exposure: new JsonFloat(1), env: new JsonFloat(1), mats: {}, materialNames: {}, light: {}, lightV: 10, matV: 7 };
}

function copySkeleton(): Dict {
  return { version: 1, _rev: 0, records: {} };
}

function sequenceSkeleton(dataset: string): Dict {
  return {
    version: 1, _rev: 0, format: 'monolith-sequence-doc-v1', dataset,
    seq: { subassembly: 'Manual', unit: 'mm', steps: [], groups: [], roleGroup: {}, faceGroups: { format: 'monolith-face-groups-v1', groups: {} } },
  };
}

function settingsSkeleton(): Dict {
  return { version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null };
}

export function shippedSequence(document: unknown, seq: string, project: string, settings: Dict | null | undefined,
  release: Parameters<typeof builderStageRelease.bundledSequenceSource>[4]): unknown {
  return builderSequenceProjection.projectSequenceDoc(builderStageRelease.bundledSequenceSource(document, seq, project, settings, release));
}

export function projectOf(datasetId: string, row: Dict): string {
  return isFilled(row.project) ? String(row.project) : datasetId;
}

export function selectedRegistry(registry: Registry, datasets: string[] | null, includeDisabled = false, settings: Dict | null = null): Registry {
  const current = settings ?? deployScope.scopeHooks.settingsDocument();
  let selected: string[];
  if (datasets === null) {
    selected = objectKeys(registry.datasets).filter(datasetId =>
      includeDisabled || deployScope.projectShipped(projectOf(datasetId, registry.datasets[datasetId] as Dict), current));
    if (!selected.length) throw new OperationError(objectKeys(registry.datasets).length ? `every registered project is disabled in ${BUILDER_FILES.settings}` : 'no project to package: name a project folder with --projects');
  } else {
    selected = [];
    for (const value of datasets) {
      const datasetId = dsreg.resolveDatasetId(value, registry);
      if (selected.includes(datasetId)) throw new OperationError(`duplicate dataset selection: ${datasetId}`);
      const project = projectOf(datasetId, registry.datasets[datasetId] as Dict);
      if (!includeDisabled && !deployScope.projectShipped(project, current)) {
        throw new OperationError(`${datasetId}: project ${project} is disabled in ${BUILDER_FILES.settings} (pass --include-disabled to package it anyway)`);
      }
      selected.push(datasetId);
    }
    if (!selected.length) throw new OperationError('at least one dataset must be selected');
  }
  const result = {
    schemaVersion: registry.schemaVersion,
    datasets: objectFrom(selected.map(datasetId => [datasetId, must(registry.datasets[datasetId], `registry row ${datasetId}`)] as const)),
  } as Registry;
  dsreg.validateRegistry(result);
  return result;
}

export function scopedRegistry(registry: Registry, includeDisabled = false, settings: Dict | null = null, flags: Record<string, boolean> | null = null): Registry {
  if (includeDisabled) return deepCopy(registry);
  const current = settings ?? deployScope.scopeHooks.settingsDocument();
  const resolved = flags ?? deployScope.scopeHooks.deployFlagDefaults();
  const result = { schemaVersion: registry.schemaVersion, datasets: {} } as Registry;
  for (const datasetId of objectKeys(registry.datasets)) {
    const row = registry.datasets[datasetId] as Dict;
    const state = deployScope.surfaceState(projectOf(datasetId, row), current, resolved);
    setKey(result.datasets, datasetId, deployScope.scopeDatasetRow(row, state));
  }
  dsreg.validateRegistry(result);
  return result;
}

export function registryWithPartNames(registry: Registry): Registry {
  const result = deepCopy(registry);
  for (const datasetId of objectKeys(result.datasets)) {
    const paths = packagerHooks.datasetPaths(datasetId, registry);
    (result.datasets[datasetId] as Dict).partNames = fs.existsSync(path.join(paths.root, folderName('partNames')));
  }
  return result;
}

export function builderSettings(registry: Registry, settings: Dict | null = null, flags: Record<string, boolean> | null = null): Dict {
  const source = builderFile(packagerConfig.ROOT, 'settings');
  const document: Dict = settings !== null ? deepCopy(settings) : fs.existsSync(source) ? settingsWithProjects(readJsonText(source) as Dict) : settingsSkeleton();
  const projectIds = new Set(objectKeys(registry.datasets).map(datasetId => projectOf(datasetId, registry.datasets[datasetId] as Dict)));
  const allowed = new Set([...projectIds, ...Object.values(registry.datasets).map(row => String((row as Dict).seq)), ...objectKeys(registry.datasets)]);
  for (const field of ['projectAvailability', 'unlistedSurfaces', 'withheldSurfacePaths', 'projectPresentation', 'phaseSurfaces']) {
    const value = document[field];
    if (isObject(value)) document[field] = objectFrom(objectKeys(value).filter(key => allowed.has(key)).map(key => [key, value[key]] as const));
  }
  setKey(document, 'phaseSurfaces', deployScope.bundlePhaseSurfaces([...projectIds].sort(compareCodePoints), settings, flags));
  builderStageRelease.applyToBundleSettings(document, { withheld: new Map(), heldBack: new Map(), gates: {} });
  return document;
}

export class PathMap<V> {
  private readonly map = new Map<string, V>();
  has(key: string): boolean { return this.map.has(pathKey(key)); }
  get(key: string): V | undefined { return this.map.get(pathKey(key)); }
  set(key: string, value: V): void { this.map.set(pathKey(key), value); }
}
export type SourceHashes = PathMap<string | null>;

export interface CopyOptions {
  removedFields?: string[] | null;
  sourceHashes?: SourceHashes | null;
  bundleSettings?: Dict | null;
  settings?: Dict | null;
  flags?: Record<string, boolean> | null;
  stageRelease?: builderStageRelease.StageRelease | null;
}

function derivedEntries(paths: dsreg.DatasetPaths): [string, boolean][] {
  const derived = paths.derived;
  return objectKeys(derived).map(name => [name, Boolean(derived[name])]);
}

export function copyProjectData(outDir: string, registry: Registry, options: CopyOptions = {}): string[] {
  const copied: string[] = [];
  const removedFields = options.removedFields ?? [];
  const settings = options.settings ?? deployScope.scopeHooks.settingsDocument();
  const flags = options.flags ?? deployScope.scopeHooks.deployFlagDefaults();
  const sourceHashes = options.sourceHashes ?? null;
  let profilesNeeded = false, partStepsNeeded = false;
  const projectPartSteps: PartLibraryStep[] = [];
  for (const datasetId of objectKeys(registry.datasets)) {
    const row = registry.datasets[datasetId] as Dict;
    const paths = packagerHooks.datasetPaths(datasetId, registry);
    const seq = String(row.seq);
    const sequenceRelative = bundlePath(datasetId, row, 'sequence');
    const sequenceSource = sourceFile(packagerConfig.ROOT, sequenceRelative);
    writeJson(path.join(outDir, sequenceRelative), fs.existsSync(sequenceSource)
      ? shippedSequence(readJsonText(sequenceSource), seq, projectOf(datasetId, row), settings, options.stageRelease)
      : sequenceSkeleton(seq));
    const state = deployScope.surfaceState(projectOf(datasetId, row), settings, flags);
    const surfaceFiles = deployScope.surfaceProjectFiles(state).map(name => path.join(paths.root, name)).filter(item => fs.existsSync(item));
    profilesNeeded = profilesNeeded || (surfaceFiles.length > 0 && deployScope.needsProfiles(state));
    profilesNeeded = profilesNeeded || fs.existsSync(path.join(paths.root, folderName('members')));
    const faceGroups = path.join(paths.root, folderName('faceGroups'));
    const faceGroupsExists = fs.existsSync(faceGroups);
    if (sourceHashes !== null && sourceHashes.has(faceGroups)) {
      if (faceGroupsExists !== (sourceHashes.get(faceGroups) !== null)) {
        throw new OperationError('source changed after provenance validation: face_groups.json presence');
      }
    }
    const smartObjects = path.join(paths.root, folderName('smartObjects'));
    const releasedScenes = playedScenes(paths.root, projectOf(datasetId, row), path.join(outDir, sequenceRelative));
    const sceneAssets=projectSceneAssets(packagerConfig.ROOT,paths.root,releasedScenes);
    if(sceneAssets.references.length) row.sceneLibraries=[...new Set(sceneAssets.references.map(ref=>ref.asset.library))].sort(compareCodePoints);
    else delete row.sceneLibraries;
    const generated = row.generated === 'frame';
    const required: string[] = [];
    for (const kind of PROJECT_FILE_KINDS) {
      const entry = spec(kind), ships = entry.ships, file = dsreg.datasetFile(paths, kind);
      if (file === null) continue;
      if (ships === 'always' || ships === 'declared' || entry.declared) required.push(file);
      else if (ships === 'present') { if (fs.existsSync(file)) required.push(file); }
      else if (ships === 'generated') {
        if (!generated) continue;
        if (kind === 'frameHardware') {
          required.push(file, ...profileFiles(packagerConfig.ROOT));
          partStepsNeeded = partStepsNeeded || state['builder.step-download'] === true;
        } else if (fs.existsSync(file)) required.push(file);
      } else if (typeof ships !== 'string' && surfaceFiles.includes(file)) required.push(file);
      if (kind === 'smartObjects') required.push(...sceneAssets.files);
    }
    if (state['builder.step-download'] === true) {
      const partLibrary = row.stepAdapter === 'part-library', cadFile = dsreg.datasetFile(paths, 'cadSources');
      if (partLibrary && (!cadFile || !fs.existsSync(cadFile))) throw new OperationError(`${datasetId}: part-library STEP download requires cad_sources.json`);
      try { projectPartSteps.push(...partLibraryStepEntries(paths.root, partLibrary)); } catch (error) { throw new OperationError(errorText(error)); }
    }
    for (const item of new Set(required)) {
      if (!fs.existsSync(item)) throw new OperationError(`${datasetId}: declared file missing: ${rel(item)}`);
      const expected = sourceHashes?.get(item) ?? null;
      if (samePath(item, paths.appearances)) removedFields.push(...copyPublicJson(item, outDir, null, expected));
      else if (deployPolicy.pathSuffix(item).toLowerCase() === '.json') {
        removedFields.push(...copyDataJson(item, outDir, expected));
        if (samePath(item, smartObjects)) {
          const target = path.join(outDir, rel(item));
          const bundled = readJsonText(target);
          const projected = projectSceneDescriptors(bundled, releasedScenes);
          if (projected !== bundled) writeJson(target, projected);
        }
      }
      else copy(item, outDir, null, expected);
      copied.push(rel(item));
    }
    const bundledGlb = path.join(outDir, rel(paths.glb));
    const quantization = quantizeGlb.isGlb(bundledGlb) ? quantizeGlb.quantizeFile(bundledGlb) : { changed: false } as Dict;
    if (quantization.changed) {
      say(`  quantized ${rel(paths.glb)}: ${String(quantization.before)} -> ${String(quantization.after)} bytes, `
        + `max vertex displacement ${toFixedHalfEven(quantization.maxDisplacementMm as number, 6)} mm`);
    }
    const authoredPath = sourceFile(packagerConfig.ROOT, bundlePath(datasetId, row, 'authored'));
    const authored = fs.existsSync(authoredPath) ? readJsonText(authoredPath) : {};
    const builderProjectPath = bundlePath(datasetId, row, 'builderProject');
    writeJson(path.join(outDir, builderProjectPath), builderProjectProjection.projectAuthoredDoc(authored, seq));
    copied.push(builderProjectPath);
    copied.push(sequenceRelative);
    const skeletons: [string, Dict][] = [
      [bundlePath(datasetId, row, 'look'), lookSkeleton()],
      [bundlePath(datasetId, row, 'builderCopy'), copySkeleton()],
    ];
    for (const [relative, fallback] of skeletons) {
      const source = sourceFile(packagerConfig.ROOT, relative);
      if (fs.existsSync(source)) copy(source, outDir);
      else writeJson(path.join(outDir, relative), fallback);
      copied.push(relative);
    }
  }
  if (profilesNeeded) {
    for (const item of profileFiles(packagerConfig.ROOT)) {
      if (!fs.existsSync(path.join(outDir, rel(item)))) {
        removedFields.push(...copyDataJson(item, outDir));
        copied.push(rel(item));
      }
    }
  }
  if (partStepsNeeded || projectPartSteps.length) copied.push(...copyPartSteps(outDir, { includeFrame: partStepsNeeded, partLibrarySteps: projectPartSteps }));
  writeJson(builderFile(outDir, 'settings'), options.bundleSettings ?? builderSettings(registry, settings, flags));
  copied.push(BUILDER_FILES.settings);
  const globalLook = builderFile(packagerConfig.ROOT, 'globalLook');
  if (fs.existsSync(globalLook)) copy(globalLook, outDir);
  else writeJson(builderFile(outDir, 'globalLook'), lookSkeleton());
  copied.push(BUILDER_FILES.globalLook);
  return [...new Set(copied)].sort(compareCodePoints);
}

export function copyPartSteps(outDir: string, options: { includeFrame?: boolean; partLibrarySteps?: readonly PartLibraryStep[]; cadSourceRoot?: string | null } = {}): string[] {
  const shipped: string[] = [], written = new Map<string, Buffer>();
  const write = (relative: string, bytes: Buffer): void => {
    const prev = written.get(relative);
    if (prev) { if (!prev.equals(bytes)) throw new OperationError(`conflicting part STEPs for ${relative}`); return; }
    fs.mkdirSync(path.dirname(path.join(outDir, relative)), { recursive: true });
    fs.writeFileSync(path.join(outDir, relative), bytes);
    written.set(relative, bytes); shipped.push(relative);
  };
  if (options.includeFrame ?? true) {
    const steps = frameHardwareSteps(packagerConfig.ROOT);
    for (const refused of steps.refused) say(`  frame hardware STEP left out: ${refused.part}, ${refused.reason}`);
    for (const relative of [FRAME_HARDWARE_INDEX, ...steps.parts.map(step => PART_STEP_DIR + step.file)]) {
      const bytes = partStepFile(relative, packagerConfig.ROOT);
      if (bytes === null) throw new OperationError(`a cleared frame hardware STEP could not be read: ${relative}`);
      write(relative, bytes);
    }
  }
  for (const step of options.partLibrarySteps ?? []) {
    try { write(step.relative, readPartLibraryStep(step, options.cadSourceRoot)); } catch (error) { throw new OperationError(errorText(error)); }
  }
  return shipped;
}

export const SELECTOR_SURFACE = 'builder.project-selector';
export const SELECTOR_INDEX = BUILDER_FILES.selectorIndex;
export const SELECTOR_COVERS = BUILDER_FILES.selectorCovers;
const SELECTOR_INDEX_FILE = /^bases\.local(?:\.[a-f0-9]{64})?\.json$/;
const SELECTOR_COVER_FILE = /^[a-z0-9][a-z0-9-]*\.jpg$/;

export function selectorPlatforms(projects: Iterable<string>, bundleSettings: Dict): string[] {
  const recorded = deployScope.phaseSurfaces(bundleSettings);
  return [...projects].filter(project => recorded[project]?.[SELECTOR_SURFACE] === true).sort(compareCodePoints);
}

export function copySelectorData(outDir: string, projects: Iterable<string>, bundleSettings: Dict): string[] {
  const shipped = new Set(projects);
  const offered = selectorPlatforms(shipped, bundleSettings);
  if (!offered.length) return [];
  const source = path.join(packagerConfig.ROOT, SELECTOR_INDEX);
  if (!fs.existsSync(source)) throw new OperationError(`the project selector is on for ${offered.join(', ')} but ${SELECTOR_INDEX} is missing`);
  if (isLink(source)) throw new OperationError(`symlink source refused: ${SELECTOR_INDEX}`);
  const index = readJsonText(source);
  if (!isObject(index) || index.format !== 'monolith-bases-v1' || !isObject(index.bases)) throw new OperationError(`${SELECTOR_INDEX} is not a monolith-bases-v1 index`);
  const bases: Dict = {};
  for (const platform of offered) {
    const record = index.bases[platform];
    if (!isObject(record)) throw new OperationError(`the project selector is on for ${platform} but ${SELECTOR_INDEX} has no record of it`);
    for (const mod of Array.isArray(record.mods) ? record.mods as Dict[] : []) {
      if (!shipped.has(String(mod.project))) throw new OperationError(`${platform} offers ${String(mod.project)}, which this bundle does not ship`);
    }
    bases[platform] = record;
  }
  writeJson(path.join(outDir, SELECTOR_INDEX), { ...index, bases });
  const written: string[] = [SELECTOR_INDEX];
  for (const platform of offered) {
    for (const part of Array.isArray((bases[platform] as Dict).parts) ? (bases[platform] as Dict).parts as Dict[] : []) {
      const cover = path.join(packagerConfig.ROOT, SELECTOR_COVERS, `${platform}-${String(part.id)}.jpg`);
      if (!fs.existsSync(cover)) continue;
      copy(cover, outDir);
      written.push(rel(cover));
    }
  }
  return written;
}

export function selectorFileProblem(outDir: string, relative: string, offered: readonly string[]): string | null {
  const parts = relative.split('/');
  if (!offered.length) return `withheld surface data shipped: ${relative}`;
  if (parts.length === 3 && SELECTOR_INDEX_FILE.test(at(parts, 2))) {
    let index: unknown;
    try { index = readJsonText(path.join(outDir, relative)); } catch { return `selector index unreadable: ${relative}`; }
    const listed = isObject(index) && isObject(index.bases) ? objectKeys(index.bases) : null;
    if (listed === null) return `selector index is not a monolith-bases-v1 index: ${relative}`;
    const extra = listed.filter(platform => !offered.includes(platform));
    return extra.length ? `selector index names platforms this bundle does not offer (${extra.join(', ')}): ${relative}` : null;
  }
  if (parts.length === 4 && at(parts, 2) === 'parts' && SELECTOR_COVER_FILE.test(at(parts, 3))) {
    return offered.some(platform => at(parts, 3).startsWith(`${platform}-`)) ? null : `withheld surface data shipped: ${relative}`;
  }
  return `unexpected selector data shipped: ${relative}`;
}

export function downloadPageProjects(pagesDir: string): string[] {
  return fs.readdirSync(pagesDir).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)).sort(compareCodePoints);
}

export function copyDownloadPages(outDir: string, pagesDir: string): string[] {
  const written: string[] = [];
  for (const project of downloadPageProjects(pagesDir)) {
    const source = path.join(pagesDir, `${project}.json`), page = readJsonText(source);
    const problems = downloadPageProblems(page, project);
    if (problems.length) throw new OperationError(`download page ${project}: ${problems.join('; ')}`);
    writeJson(path.join(outDir, downloadPagePath(project)), page);
    written.push(downloadPagePath(project));
    for (const file of (isObject(page) && Array.isArray(page.files) ? page.files : []) as Dict[]) {
      const relative = String(file.path), from = path.join(pagesDir, project, relative.slice(downloadFilesDir(project).length)), to = path.join(outDir, relative);
      if (!isRegularFile(from) || sha256File(from) !== file.sha256) throw new OperationError(`download page ${project}: ${relative} is not the file the page names`);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      copyFile2(from, to);
      written.push(relative);
    }
  }
  return written;
}

export function downloadPageFileProblem(outDir: string, relative: string, pages: readonly string[]): string | null {
  const name = at(relative.slice(DOWNLOAD_PAGES_DIR.length).split('/'), 0), project = name.replace(/\.json$/, '');
  if (!pages.includes(project)) return `withheld surface data shipped: ${relative}`;
  if (MODEL_FILE.test(relative)) return `model file shipped for a project offered without its model: ${relative}`;
  if (relative !== downloadPagePath(project)) return null;
  let page: unknown;
  try { page = readJsonText(path.join(outDir, relative)); } catch { return `download page unreadable: ${relative}`; }
  const problems = downloadPageProblems(page, project);
  for (const file of (isObject(page) && Array.isArray(page.files) ? page.files : []) as Dict[]) {
    const sealed = fs.existsSync(path.join(outDir, '_runtime')) ? fs.readdirSync(path.join(outDir, '_runtime')).map(id => path.join(outDir, '_runtime', id, String(file.path))) : [];
    const shipped = [path.join(outDir, String(file.path)), ...sealed].find(item => isRegularFile(item));
    if (!shipped || sha256File(shipped) !== file.sha256 || fs.statSync(shipped).size !== file.bytes) problems.push(`${String(file.path)} is not the file the page names`);
  }
  return problems.length ? `download page refused: ${relative}: ${problems.join('; ')}` : null;
}

export function bundledPayloadDocument(outDir: string, datasetId: string, registry: Registry): Dict {
  const rows = bundledPayloadRows(outDir, datasetId, registry), glb = rel(packagerHooks.datasetPaths(datasetId, registry).glb);
  return {
    format: buildProjectPayload.PAYLOAD_FORMAT,
    dataset: datasetId,
    bytes: rows.reduce((sum, item) => sum + item.bytes, 0),
    probe: isRegularFile(path.join(outDir, glb)) ? [glb] : [],
    assets: buildProjectPayload.sortPayloadRows(rows),
  };
}

function bundledPayloadRows(outDir: string, datasetId: string, registry: Registry): buildProjectPayload.PayloadRow[] {
  const paths = packagerHooks.datasetPaths(datasetId, registry);
  const row = registry.datasets[datasetId] as Dict;
  const candidates: string[] = [];
  for (const kind of PROJECT_FILE_KINDS) {
    if (!spec(kind).payload) continue;
    const file = spec(kind).place.in === 'area' ? path.join(packagerConfig.ROOT, bundlePath(datasetId, row, kind)) : dsreg.datasetFile(paths, kind);
    if (file !== null) candidates.push(file);
    if (kind === 'meshLibrary') candidates.push(...libraryFiles(row).slice(1).map(item => path.join(packagerConfig.ROOT, item)));
    if (kind === 'smartObjects' && file !== null) {
      const bundled = path.join(outDir, rel(file));
      candidates.push(...[...sceneDescriptorAssets(fs.existsSync(bundled) ? readJsonText(bundled) : {}).values()].map(asset => path.join(packagerConfig.ROOT, asset)),
        ...(row.sceneLibraries as string[] ?? []).map(item => path.join(packagerConfig.ROOT, item)));
    }
  }
  const rows: buildProjectPayload.PayloadRow[] = [];
  const seen = new Set<string>();
  for (const candidate of candidates) {
    const relative = rel(candidate);
    if (seen.has(relative)) continue;
    seen.add(relative);
    const bundled = path.join(outDir, relative);
    if (!isRegularFile(bundled)) continue;
    rows.push({ path: relative, bytes: fs.statSync(bundled).size });
  }
  return rows;
}

export interface CardPlacement { project: string; path: string; inputs: string; from: 'project' | 'store' | 'stale' | null }

function cardInputs(outDir: string, datasetId: string, registry: Registry, settings: Dict): string {
  const row = registry.datasets[datasetId] as Dict, paths = packagerHooks.datasetPaths(datasetId, registry);
  const card = rel(must(dsreg.datasetFile(paths, 'thumbnail'), 'card path'));
  const generated = PROJECT_FILE_KINDS.filter(kind => spec(kind).ships === 'generated').flatMap(kind => { const file = dsreg.datasetFile(paths, kind); return file ? [rel(file)] : []; });
  const files = [...bundledPayloadRows(outDir, datasetId, registry).map(asset => asset.path), ...generated, BUILDER_FILES.globalLook]
    .filter(relative => relative !== card && isRegularFile(path.join(outDir, relative)));
  const presentation = isObject(settings.projectPresentation) ? settings.projectPresentation[projectOf(datasetId, row)] ?? null : null;
  return sha256Bytes(Buffer.from(jsonText({
    files: objectFrom([...new Set(files)].sort(compareCodePoints).map(relative => [relative, sha256File(path.join(outDir, relative))] as const)),
    settings: { cfgCameraDir: settings.cfgCameraDir ?? null, projectPresentation: presentation },
  })));
}

function provenCard(image: string, record: string, inputs: string | null): boolean {
  try { return isRegularFile(image) && cardRecordProves(readJsonText(record), inputs, sha256File(image)); } catch { return false; }
}

export function placeCards(outDir: string, registry: Registry, settings: Dict, cards: string | null): Record<string, CardPlacement> {
  const placed: Record<string, CardPlacement> = {};
  for (const datasetId of objectKeys(registry.datasets)) {
    const paths = packagerHooks.datasetPaths(datasetId, registry), inputs = cardInputs(outDir, datasetId, registry, settings);
    const own = must(dsreg.datasetFile(paths, 'thumbnail'), 'card path'), record = must(dsreg.datasetFile(paths, 'thumbnailRecord'), 'card record path');
    const sources: [CardPlacement['from'], string, string][] = [['project', own, record]];
    if (cards) sources.push(['store', path.join(cards, datasetId, `${inputs}.jpg`), path.join(cards, datasetId, `${inputs}.json`)]);
    const found = sources.find(([, image, proof]) => provenCard(image, proof, inputs));
    const stale = !found && provenCard(own, record, null);
    if (found) copyFile2(found[1], path.join(outDir, rel(own)));
    placed[datasetId] = { project: projectOf(datasetId, registry.datasets[datasetId] as Dict), path: rel(own), inputs, from: found ? found[0] : stale ? 'stale' : null };
    if (stale) say(`  card ${datasetId}: stale earlier capture left out (inputs ${inputs}), the site build must re-render it`);
    else say(`  card ${datasetId}: ${found ? `the capture ${found[0] === 'project' ? 'its project folder holds' : 'in the store'}` : 'none yet'}, inputs ${inputs}`
      + (!found && isRegularFile(own) ? `. Its folder's ${folderName('thumbnail')} is not a capture and is left out` : ''));
  }
  return placed;
}

function configureSources(outDir: string, datasetId: string, registry: Registry): builderConfigureProjection.ConfigureSources {
  const paths = packagerHooks.datasetPaths(datasetId, registry);
  const sequenceId = String((registry.datasets[datasetId] as Dict).seq);
  return {
    dataset: datasetId,
    sequenceDataset: sequenceId,
    sequence: fs.readFileSync(path.join(outDir, bundlePath(datasetId, registry.datasets[datasetId] as Dict, 'sequence'))),
    matrix: paths.matrix ? fs.readFileSync(path.join(outDir, rel(paths.matrix))) : null,
    manifest: fs.readFileSync(path.join(outDir, rel(paths.manifest))),
  };
}

export async function writeConfigureScenes(outDir: string, registry: Registry): Promise<string[]> {
  const written: string[] = [];
  for (const datasetId of objectKeys(registry.datasets)) {
    const document = await builderConfigureProjection.projectScene(configureSources(outDir, datasetId, registry));
    const relative = bundlePath(datasetId, registry.datasets[datasetId] as Dict, 'configureScene');
    writeJson(path.join(outDir, relative), document);
    written.push(relative);
  }
  return written;
}

export async function verifyConfigureScenes(outDir: string, violations: string[]): Promise<Dict> {
  let registry: unknown;
  try {
    registry = parseBytes(fs.readFileSync(builderFile(outDir, 'registry')));
  } catch (error) {
    if (isFileFailure(error) || isRefusedInput(error)) return { datasets: [] };
    throw error;
  }
  if (!isObject(registry) || !isObject(registry.datasets)) return { datasets: [] };
  const verified: string[] = [];
  for (const datasetId of objectKeys(registry.datasets)) {
    const relative = bundlePath(datasetId, registry.datasets[datasetId] as Dict, 'configureScene');
    try {
      await builderConfigureProjection.verifyScene({ ...configureSources(outDir, datasetId, registry as Registry), scene: fs.readFileSync(path.join(outDir, relative)) });
      verified.push(datasetId);
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      violations.push(`invalid Configure scene ${relative}: ${errorText(error)}`);
    }
  }
  return { datasets: verified };
}

export function rebuildPayloadSidecars(outDir: string, registry: Registry): string[] {
  const rebuilt: string[] = [];
  for (const datasetId of objectKeys(registry.datasets)) {
    const relative = rel(path.join(packagerHooks.datasetPaths(datasetId, registry).root, buildProjectPayload.PAYLOAD_NAME));
    if (!isRegularFile(path.join(outDir, relative))) continue;
    writeJson(path.join(outDir, relative), bundledPayloadDocument(outDir, datasetId, registry));
    rebuilt.push(relative);
  }
  return rebuilt;
}

function derivedMap(paths: dsreg.DatasetPaths, base: ((target: string) => string) | null = null): Map<string, string> {
  const out = new Map<string, string>();
  for (const [name, enabled] of derivedEntries(paths)) if (enabled) out.set(name, base ? base(paths.derivedFile(name)) : paths.derivedFile(name));
  return out;
}

export function validateSourceProvenance(registry: Registry): SourceHashes {
  const hashes: SourceHashes = new PathMap();
  for (const datasetId of objectKeys(registry.datasets)) {
    const paths = packagerHooks.datasetPaths(datasetId, registry);
    if (!paths.derived.provenance) continue;
    const artifacts = derivedMap(paths);
    const provenance = got(artifacts, 'provenance');
    const provenanceBytes = fs.readFileSync(provenance);
    const document = parseBytes(provenanceBytes) as { sources: Record<string, unknown> & Record<'manifest' | 'geometry', { sha256: string | null }>; artifacts: Record<string, { sha256: string | null }> };
    const issues = refreshDerivedData.validateGenerated(datasetId, {
      manifestPath: paths.manifest, glbPath: paths.glb, artifacts, validateContent: new Set(),
    });
    if (issues.length) throw new OperationError('invalid source provenance: ' + issues.join('; '));
    const faceGroups = path.join(path.dirname(paths.manifest), folderName('faceGroups'));
    if (('faceGroups' in document.sources) !== isRegularFile(faceGroups)) {
      throw new OperationError('invalid source provenance: face-group presence mismatch');
    }
    hashes.set(provenance, sha256Bytes(provenanceBytes));
    sourceBytes(provenance, hashes.get(provenance) ?? null);
    hashes.set(paths.manifest, document.sources.manifest.sha256);
    hashes.set(paths.glb, document.sources.geometry.sha256);
    const recorded = Object.prototype.hasOwnProperty.call(document.sources, 'faceGroups') ? document.sources.faceGroups : {};
    hashes.set(faceGroups, isObject(recorded) && Object.prototype.hasOwnProperty.call(recorded, 'sha256') ? recorded.sha256 as string | null : null);
    for (const [name, target] of artifacts) if (name !== 'provenance') hashes.set(target, must(document.artifacts[name], `provenance artifact ${name}`).sha256);
  }
  return hashes;
}

export function rebuildDerivedProvenance(outDir: string, registry: Registry): void {
  for (const datasetId of objectKeys(registry.datasets)) {
    const paths = packagerHooks.datasetPaths(datasetId, registry);
    if (!paths.derived.provenance) continue;
    const artifacts = derivedMap(paths, target => path.join(outDir, rel(target)));
    const document = withWholeLibrary(outDir, registry.datasets[datasetId] as Dict, glbPath => refreshDerivedData.provenanceDocument(datasetId, {
      manifestPath: path.join(outDir, rel(paths.manifest)),
      glbPath,
      artifacts,
      sourcePaths: new Map([['manifest', paths.manifest], ['geometry', paths.glb], ['faceGroups', path.join(path.dirname(paths.manifest), folderName('faceGroups'))]]),
    }));
    writeJson(got(artifacts, 'provenance'), document);
  }
}

const ADDRESSED_GLB = /^.+\.([a-f0-9]{64})\.glb$/s;

export const HOST_FILE_LIMIT_BYTES = 25 * 1024 * 1024;

export const GEOMETRY_CHUNK_BYTES = HOST_FILE_LIMIT_BYTES - 1024 * 1024;

export function verifyHostFileSizes(outDir: string, violations: string[]): Dict {
  let largest = 0;
  let largestPath: string | null = null;
  const oversized: string[] = [];
  for (const item of fs.existsSync(outDir) ? sortedPaths(rglob(outDir)) : []) {
    if (isLink(item) || !isRegularFile(item)) continue;
    const size = fs.statSync(item).size;
    const relative = posixRelative(item, outDir);
    if (size > largest) {
      largest = size;
      largestPath = relative;
    }
    if (size > HOST_FILE_LIMIT_BYTES) {
      oversized.push(relative);
      violations.push(`file exceeds the host's ${HOST_FILE_LIMIT_BYTES} byte limit: ${relative} (${size} bytes)`);
    }
  }
  return { limitBytes: HOST_FILE_LIMIT_BYTES, largestBytes: largest, largestPath, oversized };
}

export function libraryFiles(row: Dict): string[] {
  return [row.lib as string, ...(Array.isArray(row.libParts) ? row.libParts as string[] : [])];
}

export function modelChunkFiles(row: Dict): string[] {
  return isObject(row.modelChunks) ? Object.values(row.modelChunks).flatMap(files => files as string[]) : [];
}

export function geometryFiles(row: Dict): string[] {
  return [...libraryFiles(row), ...modelChunkFiles(row), ...(Array.isArray(row.sceneLibraries)?row.sceneLibraries as string[]:[])];
}

export function withWholeLibrary<T>(outDir: string, row: Dict, use: (glb: string) => T): T {
  const files = libraryFiles(row).map(item => path.join(outDir, item));
  if (files.length === 1) return use(at(files, 0));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-library-'));
  const whole = path.join(scratch, path.basename(at(files, 0)));
  try {
    fs.writeFileSync(whole, Buffer.concat(files.map(item => fs.readFileSync(item))));
    return use(whole);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

export function geometryFamily(relative: unknown): string {
  if (typeof relative !== 'string' || relative.includes('\\') || relative.startsWith('/')
      || relative.split('/').some(part => part === '' || part === '.' || part === '..')
      || (!relative.startsWith(PROJECTS_DIR)&&!relative.startsWith(BUILDER_FILES.library)) || !ADDRESSED_GLB.test(relative)) {
    throw new InputError(`unsafe addressed geometry path: ${String(relative)}`);
  }
  return relative.slice(0, -69);
}

export interface RetainedGeometry { path: string; sha256: string; sourceBundle: string }

function wholeModelFamilies(outDir: string): string[] {
  const logical = new Set<string>(objectKeys(builderRuntimeAssets.identity(outDir)?.files ?? {}));
  const projects = path.join(outDir, PROJECTS_DIR);
  for (const item of fs.existsSync(projects) ? rglobSuffix(projects, '.glb') : []) logical.add(posixRelative(item, outDir));
  return [...logical].filter(item => item.startsWith(PROJECTS_DIR) && item.endsWith('.glb') && !ADDRESSED_GLB.test(item))
    .map(item => item.slice(0, -'.glb'.length)).sort(compareCodePoints);
}

function retentionFamilies(outDir: string, active: Iterable<string>): Set<string> {
  return new Set([...[...active].map(geometryFamily), ...wholeModelFamilies(outDir)]);
}

export function retainedGeometry(outDir: string, active: string[]): RetainedGeometry[] {
  const target = path.join(outDir, RETAINED_GEOMETRY_NAME);
  if (!fs.existsSync(target)) return [];
  const document = parseBytes(fs.readFileSync(target));
  if (!isObject(document) || objectKeys(document).length !== 2 || !('schemaVersion' in document) || !('libraries' in document) || !jsonEquals(document.schemaVersion, 1)) {
    throw new InputError('invalid retained geometry contract');
  }
  const rows = document.libraries;
  if (!Array.isArray(rows) || !rows.length) throw new InputError('invalid retained geometry libraries');
  const families = retentionFamilies(outDir, active);
  const seen = new Set(active);
  for (const row of rows) {
    if (!isObject(row) || objectKeys(row).length !== 3 || !['path', 'sha256', 'sourceBundle'].every(key => key in row)) {
      throw new InputError('invalid retained geometry entry');
    }
    const relative = row.path as string;
    if (!families.has(geometryFamily(relative)) || seen.has(relative)) {
      throw new InputError(`retained geometry is duplicate or outside current library scope: ${relative}`);
    }
    seen.add(relative);
    if (row.sha256 !== (ADDRESSED_GLB.exec(relative) as RegExpExecArray)[1]
        || typeof row.sourceBundle !== 'string' || !/^[a-f0-9]{64}$/.test(row.sourceBundle)) {
      throw new InputError(`invalid retained geometry identity: ${relative}`);
    }
  }
  return rows as unknown as RetainedGeometry[];
}

function registryLibraries(outDir: string): string[] {
  const registry = parseBytes(fs.readFileSync(builderRuntimeAssets.resource(outDir, BUILDER_FILES.registry))) as Dict;
  return Object.values(registry.datasets as Dict).flatMap(row => geometryFiles(row as Dict));
}

export function geometryRetentionPlan(outDir: string, previous: string): Promise<RetainedGeometry[]> {
  try {
    if (!fs.existsSync(path.join(previous, MANIFEST_NAME)) || !fs.existsSync(path.join(outDir, MANIFEST_NAME))) return Promise.resolve([]);
    const issues: string[] = [];
    verifyManifest(previous, issues);
    const sourceBundle = verifyStaticBundle(previous, issues);
    const previousGeometry = verifyGeometryCache(previous, issues);
    if (issues.length) throw new OperationError('previous Builder artifact cannot supply retained geometry: ' + issues.join('; '));
    const active = new Set(registryLibraries(outDir));
    const families = retentionFamilies(outDir, active);
    const history = new Map(retainedGeometry(previous, previousGeometry.libraries).map(row => [row.path, row]));
    const result: RetainedGeometry[] = [];
    for (const relative of [...previousGeometry.libraries, ...previousGeometry.retainedLibraries].sort(compareCodePoints)) {
      if (!active.has(relative) && families.has(geometryFamily(relative))) {
        result.push(history.get(relative) ?? { path: relative, sha256: at(must(ADDRESSED_GLB.exec(relative), `addressed geometry name ${relative}`), 1), sourceBundle: sourceBundle as string });
      }
    }
    return Promise.resolve(result);
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)));
  }
}

function headersFor(outDir: string, geometry: string[]): void {
  fs.writeFileSync(path.join(outDir, '_headers'), geometryCacheHeaders([...geometry, ...builderDataAssets.paths(outDir), ...builderRuntimeAssets.paths(outDir)]), 'utf8');
}

function restampManifest(outDir: string): void {
  stampStaticBundle(outDir);
  const document = parseBytes(fs.readFileSync(path.join(outDir, MANIFEST_NAME))) as Dict;
  setKey(document, 'files', manifest(outDir));
  writeJson(path.join(outDir, MANIFEST_NAME), document);
}

export function retainGeometry(outDir: string, previous: string, rows: RetainedGeometry[]): void {
  if (!rows.length) return;
  for (const row of rows) {
    geometryFamily(row.path);
    const source = path.join(previous, row.path), destination = path.join(outDir, row.path);
    if (!isInside(resolvePath(source), resolvePath(previous)) || !isInside(resolvePath(destination), resolvePath(outDir))) {
      throw new OperationError('retained geometry escapes artifact roots');
    }
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.writeFileSync(destination, sourceBytes(source, row.sha256));
    if (sha256File(destination) !== row.sha256) throw new OperationError(`retained geometry copy differs: ${row.path}`);
  }
  writeJson(path.join(outDir, RETAINED_GEOMETRY_NAME), { schemaVersion: 1, libraries: rows });
  headersFor(outDir, [...registryLibraries(outDir), ...rows.map(row => row.path)]);
  restampManifest(outDir);
}

export function dataRetentionPlan(outDir: string, previous: string): builderDataAssets.RetainedData[] {
  if (!fs.existsSync(path.join(previous, MANIFEST_NAME)) || !fs.existsSync(path.join(outDir, MANIFEST_NAME))) return [];
  const issues: string[] = [];
  verifyManifest(previous, issues);
  const sourceBundle = verifyStaticBundle(previous, issues);
  if (issues.length) throw new OperationError('previous Builder artifact cannot supply retained data: ' + issues.join('; '));
  return builderDataAssets.retentionPlan(outDir, previous, sourceBundle as string);
}

function activeAndRetainedGeometry(outDir: string): string[] {
  const geometry = registryLibraries(outDir);
  return [...geometry, ...retainedGeometry(outDir, geometry).map(row => row.path)];
}

export function retainData(outDir: string, previous: string, rows: builderDataAssets.RetainedData[]): void {
  builderDataAssets.retain(outDir, previous, rows);
  headersFor(outDir, activeAndRetainedGeometry(outDir));
  restampManifest(outDir);
}

export function refreshAssetHeaders(outDir: string): void {
  headersFor(outDir, activeAndRetainedGeometry(outDir));
}

export function runtimeRetentionPlan(outDir: string, previous: string): builderRuntimeAssets.RetainedRuntime[] {
  if (!fs.existsSync(path.join(previous, MANIFEST_NAME)) || !fs.existsSync(path.join(outDir, MANIFEST_NAME))) return [];
  const issues: string[] = [];
  verifyManifest(previous, issues);
  const sourceBundle = verifyStaticBundle(previous, issues);
  if (issues.length) throw new OperationError('previous Builder artifact cannot supply retained runtime: ' + issues.join('; '));
  return builderRuntimeAssets.retentionPlan(outDir, previous, sourceBundle as string);
}

export function retainRuntime(outDir: string, previous: string, rows: builderRuntimeAssets.RetainedRuntime[]): void {
  builderRuntimeAssets.retain(outDir, previous, rows);
  refreshAssetHeaders(outDir);
  restampManifest(outDir);
}

const LIBRARY_ASSET = new RegExp(`^${BUILDER_FILES.library.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z0-9_-]+/`);
const PROJECT_FOLDER = new RegExp(`^${PROJECTS_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^/]+/`);
export function geometryCacheHeaders(paths: string[]): string {
  const rules = new Set(paths.map(item => {
    if(item.startsWith('_runtime/'))return '_runtime/*';
    const addressed=item.replace(/\.[a-f0-9]{64}\.(json|glb)(?=\n?$)/, '.*.$1');
    return addressed!==item?addressed.replace(LIBRARY_ASSET,`${BUILDER_FILES.library}:asset/`).replace(PROJECT_FOLDER,`${PROJECTS_DIR}:project/`):addressed;
  }));
  if (rules.size > 100) throw new InputError('immutable asset families exceed the host\'s 100 header rules');
  return [...rules].sort(compareCodePoints).map(item => `/${item}\n  Cache-Control: public, max-age=31536000, immutable\n\n`).join('');
}

function writeAddressedChunks(source: string, root: string): string[] {
  const bytes = fs.readFileSync(source);
  const count = Math.max(1, Math.ceil(bytes.length / GEOMETRY_CHUNK_BYTES));
  const size = Math.ceil(bytes.length / count);
  const written: string[] = [];
  for (let index = 0; index < count; index++) {
    const chunk = bytes.subarray(index * size, Math.min(bytes.length, (index + 1) * size));
    const destination = path.join(path.dirname(source), `${deployPolicy.pathStem(source)}.${sha256Bytes(chunk)}.glb`);
    if (fs.existsSync(destination)) throw new InputError(`packaged geometry destination already exists: ${path.basename(destination)}`);
    fs.writeFileSync(destination, chunk);
    written.push(slashRelative(destination, root));
  }
  fs.unlinkSync(source);
  return written;
}

export function addressGeometry(outDir: string, registry: Registry): Map<string, string> {
  const renamed = new Map<string, string>();
  const chunks = new Map<string, string[]>();
  const root = resolvePath(outDir);
  const rows = Object.values(registry.datasets) as Dict[];
  for (const row of rows) {
    const original = row.lib as string;
    if (!renamed.has(original)) {
      const source = resolvePath(path.join(outDir, original));
      if (!isInside(source, root) || deployPolicy.pathSuffix(source) !== '.glb') throw new InputError(`unsafe packaged geometry path: ${original}`);
      const written = writeAddressedChunks(source, root);
      renamed.set(original, at(written, 0));
      chunks.set(original, written.slice(1));
    }
    row.lib = renamed.get(original);
    const parts = chunks.get(original) || [];
    if (parts.length) row.libParts = parts;
    else delete row.libParts;
  }
  const models = new Map<string, Record<string, string[]>>();
  for (const row of rows) {
    const base = String(row.base ?? path.posix.dirname(row.lib as string)).replace(/\/*$/, '/');
    if (!models.has(base)) {
      const split: Record<string, string[]> = {};
      const directory = resolvePath(path.join(outDir, base));
      if (!isInside(directory, root)) throw new InputError(`unsafe packaged project path: ${base}`);
      for (const item of fs.existsSync(directory) ? sortedPaths(rglobSuffix(directory, '.glb')) : []) {
        if (ADDRESSED_GLB.test(path.basename(item)) || isLink(item) || !isRegularFile(item)) continue;
        if (fs.statSync(item).size <= GEOMETRY_CHUNK_BYTES) continue;
        const source = resolvePath(item);
        const written = writeAddressedChunks(source, root);
        split[slashRelative(source, root)] = written;
        renamed.set(slashRelative(source, root), at(written, 0));
      }
      models.set(base, split);
    }
    const split = got(models, base);
    if (objectKeys(split).length) row.modelChunks = split;
    else delete row.modelChunks;
  }
  writeJson(builderFile(outDir, 'registry'), registry);
  fs.writeFileSync(path.join(outDir, '_headers'), geometryCacheHeaders(rows.flatMap(geometryFiles)), 'utf8');
  return renamed;
}

export interface GeometryCacheReport { libraries: string[]; retainedLibraries: string[] }

export function verifyGeometryCache(outDir: string, violations: string[]): GeometryCacheReport {
  const paths: string[] = [];
  let retained: string[] = [];
  const root = resolvePath(outDir);
  try {
    const registry = parseBytes(fs.readFileSync(builderRuntimeAssets.resource(outDir, BUILDER_FILES.registry))) as Dict;
    for (const row of Object.values(registry.datasets as Dict) as Dict[]) {
      const library = new Set(libraryFiles(row));
      for (const relative of geometryFiles(row)) {
        const kind = library.has(relative) ? 'mesh library' : 'model chunk';
        const target = resolvePath(path.join(outDir, relative));
        const name = ADDRESSED_GLB.exec(path.basename(target));
        if (!isInside(target, root) || !name) throw new InputError(`${kind} lacks a content address: ${relative}`);
        if (sha256File(target) !== name[1]) throw new InputError(`${kind} content address mismatch: ${relative}`);
        if (fs.statSync(target).size > GEOMETRY_CHUNK_BYTES) throw new InputError(`${kind} file exceeds the host limit: ${relative}`);
        paths.push(relative);
      }
    }
    retained = retainedGeometry(outDir, paths).map(row => row.path);
    for (const relative of retained) {
      const target = resolvePath(path.join(outDir, relative));
      if (!isInside(target, root) || sha256File(target) !== (ADDRESSED_GLB.exec(relative) as RegExpExecArray)[1]) {
        throw new InputError(`retained mesh content address mismatch: ${relative}`);
      }
    }
    const addressed = new Set([...rglobSuffix(path.join(outDir, PROJECTS_DIR), '.glb'),...rglobSuffix(path.join(outDir,BUILDER_FILES.library),'.glb')]
      .filter(item => ADDRESSED_GLB.test(path.basename(item))).map(item => posixRelative(item, outDir)));
    const expectedAddressed = new Set([...paths, ...retained]);
    if (addressed.size !== expectedAddressed.size || [...addressed].some(item => !expectedAddressed.has(item))) {
      throw new InputError('addressed mesh libraries differ from registry and retention receipt');
    }
    const expected = geometryCacheHeaders([...paths, ...retained, ...builderDataAssets.paths(outDir), ...builderRuntimeAssets.paths(outDir)]);
    const accepted = new Set([expected]);
    if (builderRuntimeAssets.identity(outDir) === null) {
      accepted.add([...new Set([...paths, ...retained, ...builderDataAssets.paths(outDir)])].sort(compareCodePoints)
        .map(item => `/${item}\n  Cache-Control: public, max-age=31536000, immutable\n\n`).join(''));
    }
    if (!accepted.has(fs.readFileSync(path.join(outDir, '_headers'), 'utf8').replace(/\r\n?/g, '\n'))) {
      throw new InputError('immutable cache rules differ from addressed mesh libraries');
    }
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error) || error instanceof MissingKeyError || isWrongType(error) || error instanceof NotAnObjectError)) throw error;
    violations.push(`geometry cache: ${errorText(error)}`);
  }
  return { libraries: [...new Set(paths)].sort(compareCodePoints), retainedLibraries: retained };
}

export interface ManifestRow { path: string; size: number; sha256: string }

export function manifest(outDir: string): ManifestRow[] {
  const rows: ManifestRow[] = [];
  const unmanaged = new Set([MANIFEST_NAME, 'deploy-report.json']);
  for (const step of walk(outDir)) {
    if (step.directory === outDir) {
      step.directories.splice(0, step.directories.length, ...step.directories.filter(name => name !== '.git'));
      step.files = step.files.filter(name => name !== '.git');
    }
    for (const name of step.files) {
      if (unmanaged.has(name)) continue;
      const target = path.join(step.directory, name);
      rows.push({ path: posixRelative(target, outDir), size: fs.statSync(target).size, sha256: sha256File(target) });
    }
  }
  return rows.sort((a, b) => compareCodePoints(a.path, b.path));
}

const HTML_ROOT = /<html\b[^>]*>/i;
const BUNDLE_ATTRIBUTE = /[ \t\n\r\f\v]+data-builder-bundle="[^"]*"/g;
export const DATA_IDENTITY = /<script type="application\/json" id="builder-data-identity">([\s\S]*?)<\/script>/g;

function latin1(target: string): string {
  return fs.readFileSync(target).toString('latin1');
}

function dataIdentity(outDir: string): Dict {
  const files: Dict = {};
  for (const item of sortedPaths(rglobSuffix(path.join(outDir, DATA_DIR), '.json'))) {
    if (isRegularFile(item)) setKey(files, posixRelative(item, outDir), sha256File(item));
  }
  return { version: 1, files };
}

export function stampDataIdentity(outDir: string): void {
  builderDataAssets.seal(outDir);
  const registryPath = builderFile(outDir, 'registry');
  const registry = fs.existsSync(registryPath) ? parseBytes(fs.readFileSync(registryPath)) as Dict : { datasets: {} };
  headersFor(outDir, Object.values(registry.datasets as Dict).flatMap(row => geometryFiles(row as Dict)));
}

export function verifyDataIdentity(outDir: string, violations: string[]): Dict {
  try {
    if (builderDataAssets.identity(outDir) !== null) {
      const value = builderDataAssets.validate(outDir);
      return { documents: Object.keys(value.files).length, immutable: true };
    }
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error) || error instanceof MissingKeyError || isWrongType(error))) throw error;
    violations.push(`data identity: ${errorText(error)}`);
    return { documents: 0 };
  }
  const expected = dataIdentity(outDir);
  for (const name of ['builder.html', 'index.html']) {
    try {
      const matches = [...latin1(path.join(outDir, name)).matchAll(DATA_IDENTITY)].map(match => at(match, 1));
      if (matches.length !== 1 || !jsonEquals(parseBytes(Buffer.from(at(matches, 0), 'latin1')), expected)) {
        throw new InputError('document identities differ from packaged bytes');
      }
    } catch (error) {
      if (!(isFileFailure(error) || isRefusedInput(error) || isWrongType(error))) throw error;
      violations.push(`${name} data identity: ${errorText(error)}`);
    }
  }
  return { documents: Object.keys(expected.files as Dict).length };
}

function stripBundleAttribute(content: string): string {
  return content.replace(HTML_ROOT, match => match.replace(BUNDLE_ATTRIBUTE, ''));
}

export function bundleIdentity(outDir: string): string {
  const rows = manifest(outDir);
  for (const row of rows) {
    let content: Buffer;
    if (row.path === 'builder.html' || row.path === 'index.html') {
      content = Buffer.from(stripBundleAttribute(latin1(path.join(outDir, row.path))), 'latin1');
    } else if (row.path === builderVersion.FILE_NAME) {
      const document = parseBytes(fs.readFileSync(path.join(outDir, row.path))) as Dict;
      delete document.bundleId;
      content = Buffer.from(jsonText(document), 'utf8');
    } else {
      continue;
    }
    row.size = content.length;
    row.sha256 = sha256Bytes(content);
  }
  return sha256Bytes(Buffer.from(dumps(rows, { separators: [',', ':'], sortKeys: true }), 'utf8'));
}

export function stampStaticBundle(outDir: string): string {
  const bundleId = bundleIdentity(outDir);
  for (const name of ['builder.html', 'index.html']) {
    const target = path.join(outDir, name);
    const content = latin1(target);
    if (!HTML_ROOT.test(content)) throw new OperationError(`${name} has no HTML root for the static bundle marker`);
    const stamped = content.replace(HTML_ROOT, match => match.replace(BUNDLE_ATTRIBUTE, '').slice(0, -1) + ` data-builder-bundle="${bundleId}">`);
    fs.writeFileSync(target, Buffer.from(stamped, 'latin1'));
  }
  const stampPath = path.join(outDir, builderVersion.FILE_NAME);
  const stamp = parseBytes(fs.readFileSync(stampPath)) as Dict;
  setKey(stamp, 'bundleId', bundleId);
  writeJson(stampPath, stamp);
  return bundleId;
}

export function verifyStaticBundle(outDir: string, violations: string[]): string | null {
  try {
    const expected = bundleIdentity(outDir);
    const stamp = parseBytes(fs.readFileSync(path.join(outDir, builderVersion.FILE_NAME)));
    if ((isObject(stamp) ? stamp.bundleId : undefined) !== expected) {
      if (!isObject(stamp)) throw new NotAnObjectError(`expected an object, got ${Array.isArray(stamp) ? 'array' : stamp === null ? 'null' : typeof stamp}`);
      violations.push('builder-version.json bundle identity mismatch');
    }
    for (const name of ['builder.html', 'index.html']) {
      const root = HTML_ROOT.exec(latin1(path.join(outDir, name)));
      const attributes = root ? [...root[0].matchAll(BUNDLE_ATTRIBUTE)].map(match => match[0]) : [];
      if (attributes.length !== 1 || attributes[0] !== ` data-builder-bundle="${expected}"`) {
        violations.push(`${name} static bundle marker missing or identity mismatch`);
      }
    }
    return expected;
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error) || isWrongType(error) || error instanceof NotAnObjectError)) throw error;
    violations.push(`static bundle identity unavailable: ${errorText(error)}`);
    return null;
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

function unescapeHtml(value: string): string {
  return value.replace(/&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[A-Za-z][A-Za-z0-9]*;?)/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.replace(/^#[xX]?/, '').replace(/;$/, ''), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    const name = body.replace(/;$/, '');
    return NAMED_ENTITIES[name] ?? whole;
  });
}

const ATTRIBUTE = /((?<=['"\s/])[^\s/>][^\s/=>]*)(\s*=+\s*('[^']*'|"[^"]*"|(?!['"])[^>\s]*))?(?:\s|\/(?!>))*/g;

export interface RuntimeScripts { entries: string[]; inline: { filename: string; text: string }[] }

export function runtimeScripts(html: string): RuntimeScripts {
  const entries: string[] = [];
  const inline: { filename: string; text: string }[] = [];
  let script: string[] | null = null;
  let position = 0;
  const endScript = (): void => {
    if (script !== null) {
      inline.push({ filename: 'builder.html', text: script.join('') });
      script = null;
    }
  };
  while (position < html.length) {
    const lt = html.indexOf('<', position);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      position = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt) || html.startsWith('</', lt)) {
      const end = html.indexOf('>', lt + 2);
      position = end < 0 ? html.length : end + 1;
      continue;
    }
    const open = /^<([a-zA-Z][^\t\n\r\f />\x00]*)/.exec(html.slice(lt, lt + 256));
    if (!open) {
      position = lt + 1;
      continue;
    }
    const tag = at(open, 1).toLowerCase();
    let end = lt + open[0].length;
    let quote: string | null = null;
    while (end < html.length) {
      const char = html.charAt(end);
      if (quote) {
        if (char === quote) quote = null;
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === '>') {
        break;
      }
      end += 1;
    }
    const attributeText = html.slice(lt + open[0].length, end);
    position = end + 1;
    const selfClosing = attributeText.trimEnd().endsWith('/');
    if (tag !== 'script' && tag !== 'style') continue;
    if (tag === 'script') {
      const attributes = new Map<string, string | null>();
      for (const match of (' ' + attributeText).matchAll(ATTRIBUTE)) {
        const name = at(match, 1).toLowerCase();
        let value: string | null = match[3] ?? null;
        if (value !== null) {
          if ((value.startsWith("'") && value.endsWith("'") && value.length >= 2) || (value.startsWith('"') && value.endsWith('"') && value.length >= 2)) value = value.slice(1, -1);
          value = unescapeHtml(value);
        }
        attributes.set(name, value);
      }
      const type = attributes.has('type') ? attributes.get('type') : '';
      if (type === null || type === undefined || !['', 'module', 'text/javascript', 'application/javascript'].includes(type)) {
      } else {
        const src = attributes.get('src');
        if (src) {
          if (src.includes(':') || src.startsWith('//')) throw new OperationError(`external Builder entrypoint not declared: ${src}`);
          let entry = src.startsWith('/') ? src.slice(1) : src;
          if (entry.startsWith('./')) entry = entry.slice(2);
          entries.push(entry);
        } else {
          script = [];
        }
      }
    }
    if (selfClosing) {
      if (tag === 'script') endScript();
      continue;
    }
    const closer = new RegExp(`</${tag}[\\s/>]`, 'i');
    const rest = closer.exec(html.slice(position));
    const bodyEnd = rest ? position + rest.index : html.length;
    if (tag === 'script' && script !== null) (script).push(html.slice(position, bodyEnd));
    const closeEnd = html.indexOf('>', bodyEnd);
    position = rest ? (closeEnd < 0 ? html.length : closeEnd + 1) : html.length;
    if (tag === 'script' && rest) endScript();
  }
  return { entries, inline };
}

export function runtimeClosure(root: string, auditAll = false, mounts: Readonly<Record<string, string>> = {}, withheldModules: readonly string[] = []): Dict {
  const sourcePage = path.join(root, 'builder', 'builder.html');
  const html = fs.readFileSync(fs.existsSync(sourcePage) ? sourcePage : path.join(root, 'builder.html'), 'utf8').replace(/\r\n?/g, '\n');
  const scripts = runtimeScripts(html);
  if (!scripts.entries.length) throw new OperationError('Builder has no script entrypoints');
  const node = nodeExecutable();
  ensureTypeScript(node);
  const input = {
    root: resolvePath(root),
    entries: scripts.entries,
    inlineScripts: scripts.inline,
    staticProfiles: { metadata: [...scripts.entries, 'builder/gallery-entry.js'] },
    auditEntries: auditAll ? rglob(root).filter(item => ['.js', '.mjs'].includes(deployPolicy.pathSuffix(item))).map(item => posixRelative(item, root)).sort(compareCodePoints) : [],
    externalImports: deployPolicy.ALLOWED_EXTERNAL_DYNAMIC_IMPORTS,
    computedImports: COMPUTED_RUNTIME_IMPORTS,
    resourceScripts: RUNTIME_RESOURCE_SCRIPTS,
    importMap: Object.fromEntries(Object.entries(deployPolicy.importmapImports(html))
      .flatMap(([key, value]) => typeof value === 'string' ? [[key, value.replace(/^\.\//, '')]] : [])),
    mounts,
    withheldModules,
  };
  const result = packagingHooks.spawn(node, [RUNTIME_CLOSURE], { cwd: packagerConfig.ROOT, input: dumps(input), encoding: 'utf8', maxBuffer: 1 << 30 });
  const failure = childFailure(result, 'the Builder runtime closure');
  if (failure) throw new OperationError(`Builder runtime closure failed: ${failure}`);
  if (!String(result.stdout ?? '').trim()) throw new OperationError(`Builder runtime closure failed: it exited 0 and printed nothing${String(result.stderr ?? '').trim() ? `: ${String(result.stderr).trim().slice(-2000)}` : ''}`);
  return parse(result.stdout) as Dict;
}

export function verifyClosure(outDir: string, violations: string[]): Dict {
  let closure: Dict;
  try {
    closure = runtimeClosure(outDir, true, {}, deployScope.surfaceRuntimeModules());
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error) || error instanceof OperationError)) throw error;
    violations.push(errorText(error));
    return { ok: false };
  }
  const reachable = new Set(closure.files as string[]);
  const unexpected = rglob(outDir).filter(item => ['.js', '.mjs'].includes(deployPolicy.pathSuffix(item)))
    .map(item => posixRelative(item, outDir)).filter(item => !reachable.has(item)).sort(compareCodePoints);
  violations.push(...unexpected.map(item => `unreachable runtime module: ${item}`));
  return { ok: !unexpected.length, ...closure };
}

export function verifyLoadingBudgets(outDir: string, closure: Dict, violations: string[]): Dict {
  const issues: string[] = [];
  const measurements: Dict[] = [];
  const measure = (name: string, files: string[]): void => {
    const size = files.reduce((sum, relative) => sum + fs.statSync(path.join(outDir, relative)).size, 0);
    const limit = must(LOADING_BUDGETS[name], `loading budget ${name}`);
    measurements.push({ budget: name, files, bytes: size, limitBytes: limit });
    if (size > limit) issues.push(`loading budget ${name}: ${size} bytes exceeds ${limit} (${files.join(', ')})`);
  };
  try {
    if (!isFilled(closure.ok)) throw new InputError('runtime closure did not pass');
    const profile = (closure.staticProfiles as Dict).metadata as Dict;
    const files = profile.files as string[];
    const forbidden = [...new Set(files.filter(item => METADATA_FORBIDDEN_MODULES.has(item)))].sort(compareCodePoints);
    if (forbidden.length) issues.push('metadata entry imports scene/guide runtime: ' + forbidden.join(', '));
    if (isFilled(profile.externalImports)) issues.push('metadata entry has external static imports: ' + (profile.externalImports as string[]).join(', '));
    measure('metadataModules', files);
    measure('stylesheets', rglobSuffix(outDir, '.css').map(item => posixRelative(item, outDir)).sort(compareCodePoints));
    const registry = parseBytes(fs.readFileSync(builderFile(outDir, 'registry'))) as Dict;
    for (const datasetId of objectKeys(registry.datasets as Dict).sort(compareCodePoints)) {
      const row = (registry.datasets as Dict)[datasetId] as Dict;
      measure('projectMetadata', [bundlePath(datasetId, row, 'builderProject')]);
      measure('configureScene', [bundlePath(datasetId, row, 'configureScene')]);
    }
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error) || error instanceof MissingKeyError || isWrongType(error))) throw error;
    issues.push(`loading budgets unavailable: ${errorText(error)}`);
  }
  violations.push(...issues);
  return { ok: !issues.length, basis: 'decoded-artifact-bytes-and-static-imports', measurements, violations: issues };
}

function collectJsonStrings(node: unknown, out: string[]): void {
  if (typeof node === 'string') { out.push(node); return; }
  if (Array.isArray(node)) { for (const item of node) collectJsonStrings(item, out); return; }
  if (isObject(node)) for (const key of objectKeys(node)) collectJsonStrings(node[key], out);
}

export function verifyTextPrivacy(outDir: string, violations: string[], logicalPaths: Map<string, string> | null = null): void {
  const files = sortedPaths(rglob(outDir).filter(item => isRegularFile(item) && TEXT_SUFFIXES.has(deployPolicy.pathSuffix(item).toLowerCase())));
  for (const item of files) {
    const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(fs.readFileSync(item)).replace(/\r\n?/g, '\n');
    const relative = posixRelative(item, outDir);
    for (const [reason, line] of deployPolicy.localTextLeaks(text)) violations.push(`${reason} in ${relative}:${line}`);
    for (const [label, line] of deployPolicy.publicCredentialLeaks(text)) violations.push(`credential shape (${label}) in ${relative}:${line}`);
    const policyPath = logicalPaths?.get(relative) ?? relative;
    const rawInternal = deployPolicy.internalTextLeaks(policyPath, text);
    for (const [reason, line] of rawInternal) violations.push(`internal text: ${reason} in ${relative}:${line}`);
    if (deployPolicy.pathSuffix(item).toLowerCase() !== '.json') continue;
    let document: unknown;
    try {
      document = parse(text);
    } catch (error) {
      if (!isRefusedInput(error)) throw error;
      violations.push(`invalid JSON: ${relative}`);
      continue;
    }
    const strings: string[] = [];
    collectJsonStrings(document, strings);
    if (strings.length) {
      const decoded = strings.join('\n'), seenReasons = new Set(rawInternal.map(([reason]) => reason));
      for (const [reason] of deployPolicy.internalTextLeaks(policyPath, decoded)) {
        if (seenReasons.has(reason)) continue;
        seenReasons.add(reason);
        violations.push(`internal text: ${reason} in ${relative} (decoded JSON)`);
      }
      if (!deployPolicy.localTextLeaks(text).length && deployPolicy.localTextLeaks(decoded).length) {
        violations.push(`local-path in ${relative} (decoded JSON)`);
      }
      const seenCreds = new Set(deployPolicy.publicCredentialLeaks(text).map(([label]) => label));
      for (const [label] of deployPolicy.publicCredentialLeaks(decoded)) {
        if (seenCreds.has(label)) continue;
        seenCreds.add(label);
        violations.push(`credential shape (${label}) in ${relative} (decoded JSON)`);
      }
    }
    for (const field of deployPolicy.shippedPipelineDiagnosticFields(document)) violations.push(`internal pipeline diagnostic JSON field shipped: ${relative}:${field}`);
    if (!deployPolicy.internalJsonFieldPaths(policyPath).length && !deployPolicy.provenanceJsonKeys(policyPath).length) continue;
    for (const field of deployPolicy.shippedAuthoringFields(policyPath, document)) violations.push(`authoring-only JSON field shipped: ${relative}:${field}`);
  }
}

export function verifyTheme(outDir: string, violations: string[]): void {
  const shipped = builderFile(outDir, 'registry');
  const rows = [dsreg.loadTrackedRegistry() as Dict, isRegularFile(shipped) ? parseBytes(fs.readFileSync(shipped)) as Dict : {}].flatMap(registry => Object.values(isObject(registry.datasets) ? registry.datasets : {}));
  violations.push(...siteThemeLeaks(outDir, packagerConfig.ROOT, rows.flatMap(row => isObject(row) ? [row.projectLabel, row.label].filter(isFilled).map(String) : [])));
}

export function verifyManifest(outDir: string, violations: string[]): Dict {
  const target = path.join(outDir, MANIFEST_NAME);
  if (!fs.existsSync(target)) {
    violations.push(`${MANIFEST_NAME} missing`);
    return { files: 0, datasets: [] };
  }
  let document: unknown;
  try {
    document = readJsonText(target);
  } catch (error) {
    violations.push(`invalid ${MANIFEST_NAME}: ${errorText(error)}`);
    return { files: 0, datasets: [] };
  }
  const doc = isObject(document) ? document : {};
  const allowed = new Set(['schemaVersion', 'artifact', 'datasets', 'files']);
  if (objectKeys(doc).some(key => !allowed.has(key))) violations.push(`unexpected ${MANIFEST_NAME} fields`);
  if (!jsonEquals(doc.schemaVersion ?? null, 2) || doc.artifact !== 'monolith-builder-bundle') violations.push(`invalid ${MANIFEST_NAME} contract`);
  const expected = manifest(outDir);
  if (!jsonEquals(doc.files ?? null, expected)) violations.push(`${MANIFEST_NAME} does not match bundle bytes`);
  let datasets = doc.datasets;
  if (!Array.isArray(datasets) || datasets.some(item => typeof item !== 'string')) {
    violations.push(`invalid ${MANIFEST_NAME} datasets`);
    datasets = [];
  }
  return { files: expected.length, datasets };
}

export function verifySourceProvenance(outDir: string, violations: string[]): Dict {
  const target = path.join(outDir, SOURCE_PROVENANCE_NAME);
  if (!fs.existsSync(target)) return { present: false };
  let document: unknown;
  try {
    document = readJsonText(target);
  } catch (error) {
    violations.push(`invalid ${SOURCE_PROVENANCE_NAME}: ${errorText(error)}`);
    return { present: true, valid: false };
  }
  const doc = isObject(document) ? document : {};
  const allowed = new Set(['schemaVersion', 'artifact', 'sourceCommit', 'sourceTreeClean']);
  if (objectKeys(doc).some(key => !allowed.has(key))) violations.push(`invalid ${SOURCE_PROVENANCE_NAME} fields`);
  if (!jsonEquals(doc.schemaVersion ?? null, 1) || doc.artifact !== 'monolith-builder-source') violations.push(`invalid ${SOURCE_PROVENANCE_NAME} contract`);
  const commit = doc.sourceCommit;
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) violations.push(`invalid ${SOURCE_PROVENANCE_NAME} commit`);
  const clean = doc.sourceTreeClean;
  if (typeof clean !== 'boolean') violations.push(`invalid ${SOURCE_PROVENANCE_NAME} clean state`);
  return {
    present: true,
    valid: !violations.some(item => item.includes(SOURCE_PROVENANCE_NAME)),
    sourceCommit: typeof commit === 'string' ? commit : null,
    sourceTreeClean: typeof clean === 'boolean' ? clean : null,
  };
}

export interface ConformanceTarget { label: string; root: string; manifest: string; glb: string; meta: string; generated: boolean; members: string }

export const packagerHooks = {
  datasetPaths: (datasetId: string, registry: Registry | null = null): dsreg.DatasetPaths => dsreg.paths(datasetId, registry),
  checkDataset: (target: ConformanceTarget): Dict => conformance.checkDataset(target, conformance.loadProfile()),
  checkLibraryMeshQuality: (glb: string, refs: readonly string[]): Dict => renderMeshQuality.checkLibraryMeshQuality(glb, refs),
  buildBundle: (outDir: string, datasets: string[] | null, options: BuildOptions): Promise<Dict> => buildBundleImpl(outDir, datasets, options),
  verify: (outDir: string): Promise<Dict> => verifyImpl(outDir),
  verifyLogicalBundle: (outDir: string): Promise<Dict> => verifyLogicalBundleImpl(outDir),
  replace: (source: string, destination: string): void => { fs.renameSync(source, destination); },
};

export function geometrySourceProblems(registry: Registry): string[] {
  return objectKeys(registry.datasets).filter(datasetId => {
    const row = registry.datasets[datasetId] as Dict;
    return !(typeof row.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(row.repo) && typeof row.repoLicense === 'string' && row.repoLicense.trim());
  }).map(datasetId => `${datasetId}: no geometry source and licence (registry repo and repoLicense)`);
}

export function verifyRegistry(outDir: string, violations: string[]): Dict {
  const target = builderFile(outDir, 'registry');
  if (!fs.existsSync(target)) {
    violations.push(`${BUILDER_FILES.registry} missing`);
    return { datasets: 0, datasetIds: [], reports: [] };
  }
  let registry: Registry;
  try {
    registry = readJsonText(target) as Registry;
    dsreg.validateRegistry(registry);
  } catch (error) {
    violations.push(`invalid dataset registry: ${errorText(error)}`);
    return { datasets: 0, datasetIds: [], reports: [] };
  }
  violations.push(...geometrySourceProblems(registry));
  const reports: Dict[] = [];
  for (const datasetId of objectKeys(registry.datasets)) {
    const row = registry.datasets[datasetId] as Dict;
    const base = path.join(outDir, row.base as string).replace(/(?<=[^\\/:])[\\/]+$/, '');
    const report = withWholeLibrary(outDir, row, glb => packagerHooks.checkDataset({
      label: datasetId,
      root: base,
      manifest: path.join(outDir, row.manifest as string),
      glb,
      meta: path.join(base, folderName('importMeta')),
      generated: isFilled(row.generated),
      members: sourceFile(packagerConfig.ROOT, String(row.derivedDir) + folderName('generatedMembers')),
    }));
    reports.push(report);
    for (const issue of (isFilled(report.issues) ? report.issues : []) as unknown[]) {
      violations.push(`${datasetId}: ${isObject(issue) && isFilled(issue.message) ? String(issue.message) : show(issue)}`);
    }
    if (!fs.existsSync(path.join(outDir, row.appearances as string))) violations.push(`${datasetId}: appearances missing`);
    const derived = isObject(row.derived) ? row.derived : {};
    for (const name of objectKeys(derived)) {
      if (derived[name] && !fs.existsSync(path.join(outDir, row.derivedDir as string, must(dsreg.DERIVED_FILES[name], `derived file name ${name}`)))) {
        violations.push(`${datasetId}: derived ${name} missing`);
      }
    }
    const artifacts = new Map<string, string>();
    for (const name of objectKeys(derived)) {
      const file = path.join(outDir, row.derivedDir as string, must(dsreg.DERIVED_FILES[name], `derived file name ${name}`));
      if (derived[name] && fs.existsSync(file)) artifacts.set(name, file);
    }
    violations.push(...withWholeLibrary(outDir, row, glbPath => refreshDerivedData.validateGenerated(datasetId, {
      manifestPath: path.join(outDir, row.manifest as string), glbPath, artifacts,
    })));
  }
  return { datasets: objectKeys(registry.datasets).length, datasetIds: objectKeys(registry.datasets), reports };
}

export function verifyScope(outDir: string, violations: string[]): Dict {
  const target = builderFile(outDir, 'registry');
  if (!fs.existsSync(target)) return { projects: [], withheld: [] };
  let datasets: Dict;
  try {
    const registry = readJsonText(target) as Dict;
    datasets = registry.datasets as Dict;
    if (datasets === undefined) throw new MissingKeyError('datasets');
  } catch {
    return { projects: [], withheld: [] };
  }
  const ids = objectKeys(datasets);
  const projects = new Set(ids.map(datasetId => projectOf(datasetId, datasets[datasetId] as Dict)));
  const sequences = new Set(ids.map(datasetId => String((datasets[datasetId] as Dict).seq)));
  const forms = new Set(ids.filter(datasetId => isFilled((datasets[datasetId] as Dict).form)).map(datasetId => String((datasets[datasetId] as Dict).form).replace(/\\/g, '/')));
  let generated = ids.some(datasetId => (datasets[datasetId] as Dict).generated === 'frame');
  generated = generated || ids.some(datasetId => fs.existsSync(path.join(outDir, String((datasets[datasetId] as Dict).base), folderName('members'))));
  const settingsPath = builderFile(outDir, 'settings');
  let bundleSettings: Dict = {};
  try {
    const parsed = readJsonText(settingsPath);
    if (isObject(parsed)) bundleSettings = parsed;
    else violations.push(`bundle settings are not a JSON object: ${BUILDER_FILES.settings}`);
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error))) throw error;
    violations.push(`bundle settings missing or unreadable: ${BUILDER_FILES.settings} (${errorText(error)})`);
  }
  const recorded = deployScope.phaseSurfaces(bundleSettings);
  const states = new Map<string, deployScope.SurfaceState>();
  for (const project of [...projects].sort(compareCodePoints)) {
    const state: deployScope.SurfaceState = { ...(recorded[project] ?? {}) };
    const missing = deployScope.unrecordedSurfaces(state);
    if (missing.length) violations.push(`bundle settings do not record ${project} surfaces: ${missing.join(', ')}`);
    for (const surface of missing) state[surface] = false;
    states.set(project, state);
  }
  const pages = objectKeys(recorded).filter(project => !projects.has(project) && recorded[project]?.[DOWNLOADS_SURFACE] === true).sort(compareCodePoints);
  const runtimeAssets = deployScope.runtimeAssetState([...projects, ...pages].sort(compareCodePoints), bundleSettings);
  for (const relative of objectKeys(runtimeAssets)) {
    const asset = path.join(outDir, relative);
    if (runtimeAssets[relative] && (!isRegularFile(asset) || isLink(asset))) {
      violations.push(`required surface runtime asset missing or unsafe: ${relative}`);
    } else if (!runtimeAssets[relative] && (fs.existsSync(asset) || isLink(asset))) {
      violations.push(`withheld surface runtime asset shipped: ${relative}`);
    }
  }
  const surfaceFiles = new Map<string, string>();
  let sized = false;
  for (const project of projects) {
    const state = got(states, project);
    for (const name of deployScope.withheldSurfaceProjectFiles(state)) surfaceFiles.set(projectFolderRel(project) + name, 'withheld');
    if (deployScope.needsProfiles(state) && deployScope.surfaceProjectFiles(state).some(name => fs.existsSync(path.join(outDir, projectFolderRel(project), name)))) {
      sized = true;
    }
  }
  const derivedDeclared = new Set<string>();
  const derivedPossible = new Set<string>();
  for (const datasetId of ids) {
    const row = datasets[datasetId] as Dict;
    for (const name of objectKeys(dsreg.DERIVED_FILES)) {
      const relative = path.join(row.derivedDir as string, must(dsreg.DERIVED_FILES[name], `derived file name ${name}`)).split(path.sep).join('/');
      derivedPossible.add(relative);
      if (isFilled(row.derived) && (row.derived as Dict)[name]) derivedDeclared.add(relative);
    }
  }
  const profileRoot = BUILDER_FILES.profiles;
  const offered = [...projects].filter(project => got(states, project)[SELECTOR_SURFACE] === true).sort(compareCodePoints);
  const runtimeRoot = path.join(outDir, '_runtime');
  for (const id of fs.existsSync(runtimeRoot) ? fs.readdirSync(runtimeRoot).sort(compareCodePoints) : []) {
    const sealed = path.join(runtimeRoot, id, BUILDER_FILES.printerData);
    for (const item of fs.existsSync(sealed) ? sortedPaths(rglob(sealed)) : []) {
      if (!isRegularFile(item)) continue;
      const problem = selectorFileProblem(path.join(runtimeRoot, id), posixRelative(item, path.join(runtimeRoot, id)), offered);
      if (problem) violations.push(`${problem} (sealed in _runtime/${id})`);
    }
  }
  const root = path.join(outDir, DATA_DIR);
  const PRINTER_AREA = dataArea(BUILDER_FILES.printerData), RULES_AREA = dataArea(BUILDER_FILES.rules), PROJECTS_AREA = dataArea(PROJECTS_DIR);
  const FORMS_AREA = dataArea(areaFolderRel('form')), BY_DATASET = shippedAreas('dataset'), BY_SEQUENCE = shippedAreas('seq');
  const GLOBAL_LOOK = deployPolicy.pathStem(BUILDER_FILES.globalLook);
  for (const item of fs.existsSync(root) ? sortedPaths(rglob(root)) : []) {
    if (!isRegularFile(item)) continue;
    const relative = posixRelative(item, outDir);
    const parts = relative.split('/');
    const area = at(parts, 1);
    const stem = deployPolicy.pathStem(at(parts, parts.length - 1));
    if (area === PRINTER_AREA) {
      const problem = selectorFileProblem(outDir, relative, offered);
      if (problem) violations.push(problem);
    } else if (relative.startsWith(DOWNLOAD_PAGES_DIR)) {
      const problem = downloadPageFileProblem(outDir, relative, pages);
      if (problem) violations.push(problem);
    } else if (area === PROJECTS_AREA && parts.length > 2 && !projects.has(at(parts, 2))) {
      violations.push(`withheld project data shipped: ${relative}`);
    } else if (surfaceFiles.has(relative)) {
      violations.push(`withheld surface data shipped: ${relative}`);
    } else if (derivedPossible.has(relative) && !derivedDeclared.has(relative)) {
      violations.push(`withheld surface data shipped: ${relative}`);
    } else if (area === FORMS_AREA && !forms.has(relative)) {
      violations.push(`withheld surface data shipped: ${relative}`);
    } else if (area === RULES_AREA && !((generated || sized) && relative.startsWith(profileRoot) && relative.endsWith('.profile.json'))) {
      violations.push(`rule data shipped without a generated project to read it: ${relative}`);
    } else if (BY_DATASET.includes(area) && !Object.prototype.hasOwnProperty.call(datasets, stem)) {
      violations.push(`withheld project data shipped: ${relative}`);
    } else if (BY_SEQUENCE.includes(area)) {
      if (stem !== GLOBAL_LOOK && !sequences.has(stem)) violations.push(`withheld project data shipped: ${relative}`);
    }
  }
  const withheld: string[] = [];
  for (const datasetId of ids) {
    const row = datasets[datasetId] as Dict;
    if (!isFilled(row.form)) withheld.push(`${datasetId}: builder.guide`);
    if (!(isFilled(row.derived) && isFilled((row.derived as Dict).bom))) withheld.push(`${datasetId}: builder.download`);
  }
  return { projects: [...projects].sort(compareCodePoints), withheld, runtimeAssets, selectorPlatforms: offered, downloadPages: pages };
}

function verifyPayloadSidecars(outDir: string, violations: string[]): Dict {
  const target = builderFile(outDir, 'registry');
  if (!fs.existsSync(target)) return { sidecars: [] };
  let registry: Registry;
  try {
    registry = readJsonText(target) as Registry;
  } catch {
    return { sidecars: [] };
  }
  const rows: Dict[] = [];
  for (const datasetId of objectKeys(isFilled(registry.datasets) ? registry.datasets : {})) {
    let relative: string;
    try {
      relative = rel(path.join(packagerHooks.datasetPaths(datasetId, registry).root, buildProjectPayload.PAYLOAD_NAME));
    } catch {
      continue;
    }
    const sidecar = path.join(outDir, relative);
    if (!isRegularFile(sidecar)) continue;
    const expected = bundledPayloadDocument(outDir, datasetId, registry);
    let actual: unknown;
    try {
      actual = readJsonText(sidecar);
    } catch (error) {
      violations.push(`invalid payload sidecar ${relative}: ${errorText(error)}`);
      continue;
    }
    if (!jsonEquals(actual, expected)) violations.push(`payload sidecar does not match bundle bytes: ${relative}`);
    rows.push({ path: relative, bytes: expected.bytes, assets: (expected.assets as unknown[]).length });
  }
  return { sidecars: rows };
}

export function verifyPlayedScenes(outDir: string, violations: string[]): Dict {
  const target = builderFile(outDir, 'registry');
  const rows: Dict[] = [];
  let registry: Registry;
  try {
    registry = readJsonText(target) as Registry;
  } catch {
    return { projects: rows };
  }
  for (const datasetId of objectKeys(isFilled(registry.datasets) ? registry.datasets : {})) {
    const row = registry.datasets[datasetId] as Dict;
    let root: string;
    try {
      root = packagerHooks.datasetPaths(datasetId, registry).root;
    } catch {
      continue;
    }
    const source = path.join(root, folderName('smartObjects')), bundled = path.join(outDir, rel(source));
    if (!fs.existsSync(source)) continue;
    const carried = sceneDescriptorAssets(isRegularFile(bundled) ? readJsonText(bundled) : {});
    const leftOut = [...sceneDescriptorAssets(readJsonText(source)).keys()].filter(id => !carried.has(id));
    if (!leftOut.length) continue;
    const sequence = path.join(outDir, bundlePath(datasetId, row, 'sequence'));
    let played: Set<string>;
    try {
      played = isRegularFile(sequence) ? playedScenes(root, projectOf(datasetId, row), sequence) : new Set();
    } catch (error) {
      violations.push(`${datasetId}: the narration scenes its bundled sequence plays could not be resolved: ${errorText(error)}`);
      continue;
    }
    const missing = leftOut.filter(id => played.has(id));
    if (missing.length) violations.push(`${datasetId}: the bundled sequence plays narration scenes the bundle does not carry: ${missing.join(', ')}`);
    rows.push({ dataset: datasetId, carried: carried.size, leftOut: leftOut.length, played: [...played].sort(compareCodePoints) });
  }
  return { projects: rows };
}

export function verifySharedUiAssets(outDir: string, violations: string[]): Dict {
  buildBrowserRuntime();
  const rows: Dict[] = [];
  for (const [destination, source] of Object.entries(SHARED_UI_ASSETS)) {
    const bundled = path.join(outDir, destination);
    if (!isRegularFile(source) || isLink(source)) {
      violations.push(`shared UI source missing or unsafe: ${source}`);
      continue;
    }
    if (!isRegularFile(bundled) || isLink(bundled)) {
      violations.push(`shared UI asset missing or unsafe: ${destination}`);
      continue;
    }
    const bytes = fs.readFileSync(bundled);
    if (!bytes.equals(withoutSourceMapLink(fs.readFileSync(source)))) violations.push(`shared UI asset differs from source: ${destination}`);
    rows.push({ path: destination, source: path.basename(source), sha256: sha256Bytes(bytes) });
  }
  return { count: rows.length, assets: rows };
}

export function ensureSafeOutDir(outDir: string): string {
  if (isLink(outDir)) throw new OperationError('bundle output must not be a link');
  const resolved = resolvePath(outDir);
  const sourceRoot = resolvePath(packagerConfig.ROOT);
  if (samePath(resolved, sourceRoot) || isInside(sourceRoot, resolved) || isInside(resolved, sourceRoot)) {
    throw new OperationError('bundle output must be separate from the Builder source root');
  }
  return resolved;
}

export function outputSnapshot(outDir: string): string | null {
  if (isLink(outDir)) throw new OperationError('bundle output must be an ordinary directory');
  if (!fs.existsSync(outDir)) return null;
  if (!fs.statSync(outDir).isDirectory()) throw new OperationError('bundle output must be an ordinary directory');
  const rows: [string, string | null][] = [];
  const pending = [outDir];
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    for (const name of fs.readdirSync(directory)) {
      const item = path.join(directory, name);
      if (isLink(item)) throw new OperationError(`bundle output contains a link: ${item}`);
      if (name === '.git') throw new OperationError('bundle output must not contain a Git checkout');
      let digest: string | null = null;
      if (fs.statSync(item).isDirectory()) pending.push(item);
      else digest = sha256File(item);
      rows.push([posixRelative(item, outDir), digest]);
    }
  }
  rows.sort((a, b) => compareCodePoints(a[0], b[0]) || compareCodePoints(a[1] ?? '', b[1] ?? ''));
  return JSON.stringify(rows);
}

export interface BuildOptions {
  sourceProvenance?: Dict | null;
  includeDisabled?: boolean;
  settings?: Dict | null;
  flags?: Record<string, boolean> | null;
  theme?: string | null;
  pages?: string | null;
  cards?: string | null;
}

export async function packageBundle(outDirInput: string, datasets: string[] | null = null, options: BuildOptions = {}): Promise<Dict> {
  const outDir = ensureSafeOutDir(outDirInput);
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  const expected = lockedTargets([outDir], () => outputSnapshot(outDir));
  const workspace = resolvePath(fs.mkdtempSync(path.join(path.dirname(outDir), `.${path.basename(outDir)}.build-`)));
  const candidate = path.join(workspace, 'candidate'), previous = path.join(workspace, 'previous');
  let published = false;
  try {
    const result = await packagerHooks.buildBundle(candidate, datasets, options);
    if (!result.ok) return result;
    lockedTargets([outDir], () => {
      if (outputSnapshot(outDir) !== expected) throw new OperationError('bundle output changed while packaging; retry against the new output');
      if (fs.existsSync(outDir)) packagerHooks.replace(outDir, previous);
      try {
        packagerHooks.replace(candidate, outDir);
      } catch (error) {
        if (fs.existsSync(previous)) {
          try {
            packagerHooks.replace(previous, outDir);
          } catch {
            throw new OperationError(`bundle replacement and recovery failed; previous bundle retained at ${previous}`);
          }
        }
        throw error;
      }
      published = true;
    });
    return result;
  } finally {
    if (published || !fs.existsSync(previous)) {
      if (!samePath(path.dirname(workspace), path.dirname(outDir)) || !path.basename(workspace).startsWith(`.${path.basename(outDir)}.build-`)) {
        throw new OperationError('unsafe package workspace cleanup path');
      }
      try {
        fs.rmSync(workspace, { recursive: true });
      } catch (error) {
        process.emitWarning(`package workspace retained at ${workspace}: ${errorText(error)}`, 'RuntimeWarning');
      }
    }
  }
}

async function buildBundleImpl(outDir: string, datasets: string[] | null, options: BuildOptions): Promise<Dict> {
  const includeDisabled = options.includeDisabled ?? false;
  fs.mkdirSync(outDir);
  buildBrowserRuntime();
  const pack = options.theme ? loadTheme(packagerConfig.ROOT, options.theme) : null;
  const settings = options.settings ?? deployScope.scopeHooks.settingsDocument();
  const flags = options.flags ?? deployScope.scopeHooks.deployFlagDefaults();
  const registry = registryWithPartNames(scopedRegistry(selectedRegistry(dsreg.loadTrackedRegistry(), datasets, includeDisabled, settings), includeDisabled, settings, flags));
  const bundleSettings = themeSettings(builderSettings(registry, settings, flags), pack);
  const stageRelease = includeDisabled ? builderStageRelease.keepEveryStage() : await builderStageRelease.prepareStageRelease(builderStageRelease.stageReleaseSources(
    objectKeys(registry.datasets).map(datasetId => {
      const row = registry.datasets[datasetId] as Dict, paths = packagerHooks.datasetPaths(datasetId, registry);
      return { project: projectOf(datasetId, row), seq: String(row.seq), sequencePath: sourceFile(packagerConfig.ROOT, bundlePath(datasetId, row, 'sequence')), matrixPath: paths.matrix, manifestPath: paths.manifest };
    })), settings);
  builderStageRelease.applyToBundleSettings(bundleSettings, stageRelease);
  for (const line of builderStageRelease.releaseReport(stageRelease)) say(`  stage left out: ${line}`);
  const projects = [...new Set(objectKeys(registry.datasets).map(datasetId => projectOf(datasetId, registry.datasets[datasetId] as Dict)))].sort(compareCodePoints);
  const pages = options.pages ? downloadPageProjects(options.pages) : [];
  for (const page of pages) {
    if (projects.includes(page)) throw new OperationError(`${page} is packaged with its model and has a page without one`);
    (bundleSettings.phaseSurfaces as Dict)[page] = { [DOWNLOADS_SURFACE]: true };
  }
  const runtimeAssets = deployScope.runtimeAssetState([...projects, ...pages], bundleSettings);
  const withheldFiles = new Set(objectKeys(runtimeAssets).filter(item => !runtimeAssets[item]));
  const runtimeFiles = new Set(runtimeClosure(packagerConfig.ROOT, false, THREE_SERVED).files as string[]);
  const sourcePage = fs.existsSync(path.join(packagerConfig.ROOT, 'builder', 'builder.html'))
    ? path.join(packagerConfig.ROOT, 'builder', 'builder.html')
    : path.join(packagerConfig.ROOT, 'builder.html');
  const sourceIcon = fs.existsSync(path.join(packagerConfig.ROOT, 'builder', 'favicon.svg'))
    ? path.join(packagerConfig.ROOT, 'builder', 'favicon.svg')
    : path.join(packagerConfig.ROOT, 'favicon.svg');
  copy(sourcePage, outDir, 'builder.html');
  copy(sourceIcon, outDir, 'favicon.svg');
  copy(sourcePage, outDir, 'index.html');
  const removedFields: string[] = [];
  for (const directory of ['builder', 'core', 'assets']) {
    copyRuntimeTree(path.join(packagerConfig.ROOT, directory), outDir, directory, removedFields, withheldFiles, runtimeFiles);
  }
  copyThreeRuntime(outDir, runtimeFiles);
  copySharedUiAssets(outDir);
  copyNotices(outDir);
  if (pack) {
    const themeRoot = resolvePath(pack.dir);
    for (const [file, source] of pack.files) {
      if (!isInside(resolvePath(source), themeRoot)) throw new OperationError(`source escapes theme root: ${source}`);
      if (isLink(source) || !isRegularFile(source)) throw new OperationError(`invalid theme source: ${source}`);
      const target = path.join(outDir, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      copyFile2(source, target);
    }
    for (const name of ['builder.html', 'index.html']) fs.writeFileSync(path.join(outDir, name), themePage(fs.readFileSync(path.join(outDir, name), 'utf8'), pack));
  }
  writeJson(builderFile(outDir, 'registry'), registry);
  const sourceHashes = validateSourceProvenance(registry);
  let data = copyProjectData(outDir, registry, { removedFields, sourceHashes, bundleSettings, settings, flags, stageRelease });
  data.push(...copySelectorData(outDir, projects, bundleSettings));
  if (options.pages) data.push(...copyDownloadPages(outDir, options.pages));
  if (options.sourceProvenance !== undefined && options.sourceProvenance !== null) writeJson(path.join(outDir, SOURCE_PROVENANCE_NAME), options.sourceProvenance);
  const stamp = builderVersion.builderVersion();
  writeJson(path.join(outDir, builderVersion.FILE_NAME), stamp);
  say(`  builder version: ${String(stamp.version)} ${String(stamp.commit)}`);
  const renamedGeometry = addressGeometry(outDir, registry);
  data = data.map(item => renamedGeometry.get(item) ?? item);
  data.push(...(Object.values(registry.datasets) as Dict[]).flatMap(row => libraryFiles(row).slice(1)));
  data.push(...(Object.values(registry.datasets) as Dict[]).flatMap(row => isObject(row.modelChunks) ? Object.values(row.modelChunks).flatMap(files => (files as string[]).slice(1)) : []));
  rebuildDerivedProvenance(outDir, registry);
  data.push(...await writeConfigureScenes(outDir, registry));
  const cards = placeCards(outDir, registry, bundleSettings, options.cards ? resolvePath(options.cards) : null);
  data.push(...Object.values(cards).flatMap(card => card.from === 'project' || card.from === 'store' ? [card.path] : []));
  for (const relative of rebuildPayloadSidecars(outDir, registry)) say(`  payload sidecar rebuilt from bundle bytes: ${relative}`);
  if (removedFields.length) say(`  authoring-only JSON fields removed: ${removedFields.length}`);
  stampDataIdentity(outDir);
  const identities = (builderDataAssets.identity(outDir) as builderDataAssets.DataIdentity).files;
  data = data.map(item => Object.prototype.hasOwnProperty.call(identities, item) ? builderDataAssets.address(item, identities[item]) : item);
  const runtime = builderRuntimeAssets.seal(outDir);
  data = data.map(item => Object.prototype.hasOwnProperty.call(runtime.files, item) ? builderRuntimeAssets.prefix(runtime) + item : item);
  refreshAssetHeaders(outDir);
  stampStaticBundle(outDir);
  const rows = manifest(outDir);
  writeJson(path.join(outDir, MANIFEST_NAME), {
    schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: objectKeys(registry.datasets), files: rows,
  });
  const result = await packagerHooks.verify(outDir);
  Object.assign(result, {
    file_count: rows.length + 1,
    total_bytes: rows.reduce((sum, row) => sum + row.size, 0),
    data,
    removedJsonFields: removedFields,
    cards,
    staleCards: objectKeys(cards).filter(id => cards[id]?.from === 'stale'),
  });
  return result;
}

export function verify(outDir: string): Promise<Dict> {
  return packagerHooks.verify(outDir);
}

async function verifyImpl(outDirInput: string): Promise<Dict> {
  buildBrowserRuntime();
  const outDir = resolvePath(outDirInput);
  try {
    const runtime = builderRuntimeAssets.identity(outDir);
    if (runtime !== null) {
      const violations: string[] = [];
      verifyManifest(outDir, violations);
      verifyStaticBundle(outDir, violations);
      const hostFiles = verifyHostFileSizes(outDir, violations);
      builderRuntimeAssets.validate(outDir);
      verifyGeometryCache(outDir, violations);
      const trees = [runtime, ...builderRuntimeAssets.retained(outDir).map(row => row.identity)];
      const logicalPaths = new Map<string, string>();
      for (const tree of trees) for (const item of objectKeys(tree.files)) logicalPaths.set(builderRuntimeAssets.prefix(tree) + item, item);
      const data = builderDataAssets.identity(outDir);
      if (data) {
        for (const logical of objectKeys(data.files)) logicalPaths.set(builderDataAssets.address(logical, data.files[logical]), logical);
        for (const row of builderDataAssets.retained(outDir, data.files)) logicalPaths.set(row.path, row.logical);
      }
      verifyTextPrivacy(outDir, violations, logicalPaths);
      const result = await builderRuntimeAssets.withLogicalView(outDir, async view => {
        refreshAssetHeaders(view);
        restampManifest(view);
        return packagerHooks.verify(view);
      });
      result.violations = [...violations, ...(result.violations as unknown[])];
      result.ok = !(result.violations as unknown[]).length;
      (result.gateReports as Dict).runtimeIdentity = { id: runtime.id, files: Object.keys(runtime.files).length, retained: trees.length - 1 };
      (result.gateReports as Dict).hostFileSizes = hostFiles;
      result.file_count = manifest(outDir).length;
      return result;
    }
    const addressed = builderDataAssets.identity(outDir);
    if (addressed === null) return await packagerHooks.verifyLogicalBundle(outDir);
    const violations: string[] = [];
    verifyManifest(outDir, violations);
    verifyStaticBundle(outDir, violations);
    const hostFiles = verifyHostFileSizes(outDir, violations);
    const identityReport = verifyDataIdentity(outDir, violations);
    verifyGeometryCache(outDir, violations);
    return await builderDataAssets.withLogicalView(outDir, async view => {
      const logicalPaths = new Map<string, string>();
      for (const logical of objectKeys(addressed.files)) logicalPaths.set(builderDataAssets.address(logical, addressed.files[logical]), logical);
      for (const row of builderDataAssets.retained(outDir, addressed.files)) logicalPaths.set(row.path, row.logical);
      verifyTextPrivacy(outDir, violations, logicalPaths);
      const registry = parseBytes(fs.readFileSync(builderFile(view, 'registry'))) as Dict;
      const geometry = Object.values(registry.datasets as Dict).flatMap(row => geometryFiles(row as Dict));
      geometry.push(...retainedGeometry(view, geometry).map(row => row.path));
      fs.writeFileSync(path.join(view, '_headers'), geometryCacheHeaders(geometry), 'utf8');
      restampManifest(view);
      const result = await packagerHooks.verifyLogicalBundle(view);
      result.violations = [...violations, ...(result.violations as unknown[])];
      result.ok = !(result.violations as unknown[]).length;
      (result.gateReports as Dict).dataIdentity = identityReport;
      (result.gateReports as Dict).hostFileSizes = hostFiles;
      result.file_count = manifest(outDir).length;
      return result;
    });
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error) || error instanceof MissingKeyError || isWrongType(error))) throw error;
    return { ok: false, violations: [`immutable data: ${errorText(error)}`], gateReports: {}, file_count: 0 };
  }
}

function verifyRenderMeshQuality(outDir: string, violations: string[]): Dict {
  const isQualityError = (error: unknown): boolean => isFileFailure(error) || isRefusedInput(error) || error instanceof MissingKeyError || isWrongType(error) || error instanceof RangeError;
  try {
    const reg = parseBytes(fs.readFileSync(builderFile(outDir, 'registry'))) as Dict, datasets = isObject(reg.datasets) ? reg.datasets : {};
    const folders = new Map(projectFolders().map(project => [project.id, project.folder])), reports: Dict = {};
    for (const [datasetId, row] of Object.entries(datasets)) {
      const folder = folders.get(datasetId), refs = folder ? renderMeshQuality.curvedReferencesIn(projectCheckFile(folder, 'meshQuality')) : [];
      if (!refs.length) continue;
      try { reports[datasetId] = withWholeLibrary(outDir, row as Dict, glb => packagerHooks.checkLibraryMeshQuality(glb, refs)); }
      catch (error) { if (!isQualityError(error)) throw error; violations.push(`${datasetId} render mesh quality: ${errorText(error)}`); reports[datasetId] = { ok: false, error: errorText(error) }; }
    }
    return Object.keys(reports).length ? { ok: Object.values(reports).every(report => (report as Dict).ok === true), projects: reports } : { applicable: false };
  } catch (error) { if (!isQualityError(error)) throw error; violations.push('render mesh quality: ' + errorText(error)); return { ok: false, error: errorText(error) }; }
}

function bundledPartLibrarySteps(outDir: string, violations: string[]): Map<string, string> {
  const expected = new Map<string, string>(), regFile = builderFile(outDir, 'registry');
  if (!isRegularFile(regFile)) return expected;
  try {
    const datasets = (parseBytes(fs.readFileSync(regFile)) as Dict).datasets;
    const settings = isRegularFile(builderFile(outDir, 'settings')) ? parseBytes(fs.readFileSync(builderFile(outDir, 'settings'))) as Dict : null;
    for (const [datasetId, row] of isObject(datasets) ? Object.entries(datasets) : []) {
      if (!isObject(row) || typeof row.base !== 'string') continue;
      const projectDir = path.join(outDir, ...row.base.split('/').filter(Boolean)), partLibrary = row.stepAdapter === 'part-library';
      if (!isRegularFile(path.join(projectDir, folderName('cadSources')))) {
        if (partLibrary && settings && deployScope.phaseSurfaces(settings)[projectOf(datasetId, row)]?.['builder.step-download'] === true) violations.push(`${datasetId}: part-library cad_sources.json missing`);
        continue;
      }
      try {
        for (const step of partLibraryStepEntries(projectDir, partLibrary)) {
          const prev = expected.get(step.relative);
          if (prev && prev !== step.sha256) violations.push(`conflicting part-library STEPs for ${step.relative}`);
          else expected.set(step.relative, step.sha256);
        }
      } catch (error) { violations.push(`${datasetId}: part-library STEP map invalid: ${errorText(error)}`); }
    }
  } catch (error) { violations.push(`part-library STEP map invalid: ${errorText(error)}`); }
  return expected;
}

export function verifyLogicalBundle(outDir: string): Promise<Dict> {
  return packagerHooks.verifyLogicalBundle(outDir);
}

async function verifyLogicalBundleImpl(outDirInput: string): Promise<Dict> {
  buildBrowserRuntime();
  const outDir = resolvePath(outDirInput);
  const violations: string[] = [];
  if (!fs.existsSync(path.join(outDir, 'builder.html'))) violations.push('builder.html missing');
  if (!isRegularFile(path.join(outDir, 'index.html'))) violations.push('index.html missing');
  else if (isRegularFile(path.join(outDir, 'builder.html')) && !fs.readFileSync(path.join(outDir, 'index.html')).equals(fs.readFileSync(path.join(outDir, 'builder.html')))) {
    violations.push('index.html differs from builder.html');
  }
  let stamp: unknown;
  try {
    stamp = readJsonText(path.join(outDir, builderVersion.FILE_NAME));
  } catch (error) {
    if (!(isFileFailure(error) || isRefusedInput(error))) throw error;
    stamp = null;
  }
  if (!builderVersion.valid(stamp) || (isObject(stamp) && isFilled(stamp.local))) violations.push(`${builderVersion.FILE_NAME} missing or not a release stamp`);
  verifyNotices(outDir, violations);
  const partLibrarySteps = bundledPartLibrarySteps(outDir, violations);
  for (const item of rglob(outDir)) {
    const relative = posixRelative(item, outDir);
    if (isLink(item)) {
      violations.push(`symlink forbidden: ${relative}`);
      continue;
    }
    if (!isRegularFile(item)) continue;
    if (relative.startsWith(PART_STEP_DIR)) {
      const bytes = fs.readFileSync(item), expectedSha = partLibrarySteps.get(relative);
      const cleared = partStepFile(relative, packagerConfig.ROOT)?.equals(bytes) === true || (expectedSha !== undefined && sha256Bytes(bytes) === expectedSha);
      if (!cleared) violations.push(`part STEP not cleared to ship: ${relative}`);
      continue;
    }
    if (relative.split('/').some(part => FORBIDDEN_PARTS.has(part.toLowerCase()))) violations.push(`forbidden path: ${relative}`);
    if (FORBIDDEN_SUFFIXES.has(deployPolicy.pathSuffix(item).toLowerCase())) violations.push(`source geometry forbidden: ${relative}`);
    const forbidden = deployPolicy.forbiddenBundlePathReason(relative);
    if (forbidden) violations.push(`${forbidden}: ${relative}`);
  }
  for (const relative of partLibrarySteps.keys()) {
    if (!isRegularFile(path.join(outDir, relative))) violations.push(`part-library STEP missing: ${relative}`);
  }
  const hostFiles = verifyHostFileSizes(outDir, violations);
  const closure = verifyClosure(outDir, violations);
  const loadingBudgets = verifyLoadingBudgets(outDir, closure, violations);
  verifyTextPrivacy(outDir, violations);
  verifyTheme(outDir, violations);
  const bundleManifest = verifyManifest(outDir, violations);
  verifyStaticBundle(outDir, violations);
  const identityReport = verifyDataIdentity(outDir, violations);
  const sourceProvenance = verifySourceProvenance(outDir, violations);
  const registered = verifyRegistry(outDir, violations);
  const geometryCache = verifyGeometryCache(outDir, violations);
  const renderQuality = verifyRenderMeshQuality(outDir, violations);
  const configureScenes = await verifyConfigureScenes(outDir, violations);
  if (!jsonEquals(bundleManifest.datasets, registered.datasetIds)) violations.push(`${MANIFEST_NAME} dataset list differs from registry`);
  const sharedUi = verifySharedUiAssets(outDir, violations);
  const scope = verifyScope(outDir, violations);
  const payload = verifyPayloadSidecars(outDir, violations);
  const playedSceneReport = verifyPlayedScenes(outDir, violations);
  return {
    ok: !violations.length,
    violations,
    gateReports: {
      runtimeClosure: closure,
      loadingBudgets,
      bundleManifest,
      dataIdentity: identityReport,
      sourceProvenance,
      registeredData: registered,
      geometryCache,
      renderMeshQuality: renderQuality,
      configureScenes,
      sharedUiAssets: sharedUi,
      deployScope: scope,
      payloadSidecars: payload,
      playedScenes: playedSceneReport,
      hostFileSizes: hostFiles,
    },
    file_count: manifest(outDir).length,
  };
}

export function printReport(result: Dict): void {
  say(result.ok ? 'BUNDLE OK' : 'BUNDLE FAIL');
  say(`files: ${String(result.file_count ?? 0)}`);
  for (const violation of (isFilled(result.violations) ? result.violations : []) as unknown[]) say('  - ' + String(violation));
}

export function artifactReceipt(outDir: string, result: Dict): Dict {
  const receipt: Dict = { format: 'monolith-builder-verification-v1', verification: result };
  if (!result.ok) return receipt;
  const raw = fs.readFileSync(path.join(outDir, MANIFEST_NAME));
  const document = parseBytes(raw) as Dict;
  const rows = manifest(outDir);
  if (!jsonEquals(rows, document.files)) throw new InputError('bundle changed after verification');
  const bySuffix = new Map<string, number>();
  for (const row of rows) {
    const suffix = deployPolicy.pathSuffix(row.path) || '(none)';
    bySuffix.set(suffix, (bySuffix.get(suffix) ?? 0) + row.size);
  }
  receipt.artifact = {
    manifestSha256: sha256Bytes(raw),
    version: parseBytes(fs.readFileSync(path.join(outDir, builderVersion.FILE_NAME))),
    datasets: document.datasets,
    managedFiles: rows.length,
    managedBytes: rows.reduce((sum, row) => sum + row.size, 0),
    manifestBytes: raw.length,
    managedBytesBySuffix: objectFrom([...bySuffix.keys()].sort(compareCodePoints).map(key => [key, got(bySuffix, key)] as const)),
  };
  receipt.coverage = { packageVerification: 'passed', browserJourney: 'not-run', stepKernelExecution: 'not-run' };
  return receipt;
}

function deployFlagsOf(value: unknown): Record<string, boolean> {
  const known = deployScope.deployFlagDefaults();
  if (!isObject(value) || Object.entries(value).some(([flag, on]) => !Object.hasOwn(known, flag) || typeof on !== 'boolean')) throw new InputError(`--deploy-flags must set only ${objectKeys(known).join(', ')}, each true or false`);
  return value as Record<string, boolean>;
}

function usageError(parser: CliParser, message: string): number {
  process.stderr.write(`${parser.usage()}\npackage_builder_deploy.ts: error: ${message}\n`);
  return 2;
}

export async function main(argv: string[]): Promise<number> {
  const parser = new CliParser('package_builder_deploy.ts', 'Package the static Builder.');
  parser.option('--out');
  parser.option('--verify-only');
  parser.option('--dataset', { action: 'append', dest: 'datasets' });
  parser.option('--report', { help: 'write a JSON verification receipt outside the bundle' });
  parser.option('--include-disabled', { action: 'store_true', help: 'package projects and Builder surfaces this deployment does not offer (testing only)' });
  parser.option('--settings', { help: `package against this Builder settings document instead of ${BUILDER_FILES.settings} (testing only)` });
  parser.option('--projects', { action: 'append', help: `a projects root: its project folders take the place of the checkout's projects (repeatable, also ${PROJECTS_ENV})` });
  parser.option('--deploy-flags', { help: 'a JSON object of deploy flags set in place of their defaults' });
  parser.option('--theme', { help: 'the theme themes/<name>/ or folder path the site wears (server/theme.ts); without it the site is neutral' });
  parser.option('--pages', { help: 'a pages folder: the projects this site offers with no 3D model (core/download-page.ts)' });
  parser.option('--cards', { help: 'a capture store the projects\' cards may come from (scripts/site.ts fills it)' });
  if (hasLegacyBrandOption(argv)) return usageError(parser, LEGACY_BRAND_OPTION_ERROR);
  const args = parser.parse(argv);
  if ((args.projects as string[] | null)?.length) configureProjects(args.projects as string[]);
  const out = args.out as string | null, verifyOnly = args.verify_only as string | null;
  const datasets = args.datasets as string[];
  if (Boolean(out) === Boolean(verifyOnly)) return usageError(parser, 'choose exactly one of --out or --verify-only');
  if (verifyOnly && datasets.length) return usageError(parser, '--dataset is only valid with --out');
  if (verifyOnly && args.include_disabled) return usageError(parser, '--include-disabled is only valid with --out');
  const settingsPath = args.settings as string | null;
  if (verifyOnly && (settingsPath || args.deploy_flags)) return usageError(parser, '--settings and --deploy-flags are only valid with --out');
  if (verifyOnly && (args.theme || args.pages || args.cards)) return usageError(parser, '--theme, --pages and --cards are only valid with --out');
  const outDir = resolvePath((verifyOnly || out) as string);
  const reportPath = args.report as string | null;
  if (reportPath && isInside(resolvePath(reportPath), outDir)) return usageError(parser, '--report must be outside the bundle so it cannot alter verified bytes');
  let result: Dict;
  let receipt: Dict | null;
  try {
    let settings: Dict | null = null;
    if (settingsPath) {
      const parsed = readJsonText(settingsPath);
      if (!isObject(parsed)) throw new InputError(`--settings is not a JSON object: ${settingsPath}`);
      settings = parsed;
    }
    const flags = args.deploy_flags ? { ...deployScope.deployFlagDefaults(), ...deployFlagsOf(JSON.parse(String(args.deploy_flags))) } : null;
    result = verifyOnly ? await verify(verifyOnly) : await packageBundle(out as string, datasets.length ? datasets : null, { includeDisabled: Boolean(args.include_disabled), settings, flags, theme: args.theme as string | null, pages: args.pages as string | null, cards: args.cards as string | null });
    receipt = reportPath ? artifactReceipt(outDir, result) : null;
  } catch (error) {
    result = { ok: false, violations: [errorText(error)], file_count: 0 };
    receipt = { format: 'monolith-builder-verification-v1', verification: result };
  }
  if (reportPath) {
    try {
      writeJson(reportPath, receipt);
    } catch (error) {
      result = { ...result, ok: false, violations: [...((result.violations as unknown[] | undefined) ?? []), `cannot write verification receipt: ${errorText(error)}`] };
    }
  }
  printReport(result);
  return result.ok ? 0 : 1;
}

runCli(import.meta.url, main);

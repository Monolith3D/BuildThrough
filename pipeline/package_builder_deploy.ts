import { projectLinkIndex } from '../core/dataset-schema.ts';
import { PAIR_DIR, pairFileName, parsePairFileName, summarizePairMatrix, validatePairMatrixAgainstProjects, validatePairMatrixDocument, type PairMatrixDocument, type PairProjectMetadata } from '../core/pair-matrix.ts';
import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as dsreg from './dataset_registry.ts';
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
import { computeRuntimeClosure } from './builder_runtime_closure.ts';
import * as refreshDerivedData from './refresh_derived_data.ts';
import * as conformance from './check_dataset_conformance.ts';
import * as renderMeshQuality from './render_mesh_quality.ts';
import { THREE_SERVED, THREE_URL_PREFIX, threePackageFile } from './three_package.ts';
import { HTML_PAGES, SHA256_RE, isLink, posixRelative, readLatin1, readRetentionReceipt, realInside, rglob, rglobSuffix, scriptMatches, sha256Bytes, sha256File, sortedPaths, writeLatin1 } from './builder_bundle_files.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { FileSystemError, InputError, MissingKeyError, NotAnObjectError, OperationError, WrongTypeError, errorText } from '../server/errors.ts';
import { WINDOWS, copyWithTimes as copyFile2, isFile as isRegularFile, isInside, pathKey, resolvePath, samePath, slashRelative, which } from '../server/files.ts';
import { compareCodePoints, isFilled, isObject, jsonEquals, show } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { siteGlobalLook } from '../server/global_look.ts';
import { JsonFloat, deepCopy, dumps, objectFrom, objectKeys, parse, parseBytes, setKey } from '../server/storage_json.ts';
import { lockedTargets } from '../server/studio_file_transaction.ts';
import * as browserBuild from '../server/browser_build.ts';
import { at, got, must } from '../server/checked.ts';
import { LEGACY_BRAND_OPTION_ERROR, hasLegacyBrandOption, loadTheme, siteThemeLeaks, themePage, themeSettings } from '../server/theme.ts';
import { CORE_IMPORT_PREFIX, PLUGINS_DIR, PLUGINS_ENV, configurePlugins, loadPlugins, pluginEntryPaths, pluginManifestFromHtml, pluginsPage, pluginsRoots, stagePluginBrowserFiles } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { projectSceneAssets } from '../server/scene_assets.ts';
import { stubPageAddress } from '../server/node_three.ts';
import { PART_STEP_DIR, hardwarePackNames, hardwarePackStepFile, hardwarePackSteps, libraryPartNames, partLibraryStepEntries, readPartLibraryStep, type PartLibraryStep } from './standard_components.ts';
import {
  BUILDER_FILES, DATA_DIR, PAIRS_ENV, PROJECTS_DIR, PROJECTS_ENV, PROJECT_FILE_KINDS, areaFolderRel, builderFile, bundlePath, configurePairs, configureProjects, dataArea, folderName, pairsDir, profileFiles, projectAddress, projectCheckFile, projectFolderRel,
  projectFolders, settingsWithProjects, shippedAreas, sourceFile, spec,
} from '../server/project_files.ts';

type Dict = Record<string, unknown>;
type Registry = dsreg.Registry;
type ChildResult = Pick<SpawnSyncReturns<string>, 'status' | 'stderr'> & { signal?: NodeJS.Signals | null | undefined; error?: Error | undefined };

export function childFailure(result: ChildResult, what: string): string | null {
  const stderr = String(result.stderr ?? '').trim();
  const tail = stderr ? `: ${stderr.slice(-2000)}` : ' (nothing on stderr)';
  if (result.error) return `${what} could not finish (${(result.error as NodeJS.ErrnoException).code ?? result.error.name}: ${result.error.message})${tail}`;
  if (result.signal) return `${what} was killed by ${result.signal}${tail}`;
  if (result.status === null) return `${what} ended without an exit status${tail}`;
  return result.status !== 0 ? `${what} exited with status ${result.status}${tail}` : null;
}

const THIS_FILE = fileURLToPath(import.meta.url);
const INITIAL_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const packagerConfig = { ROOT: INITIAL_ROOT };

const SHARED_UI_DIR = path.join(INITIAL_ROOT, 'assets');
export const SHARED_UI_ASSETS: Record<string, string> = {
  'assets/monolith-ui-contracts.css': path.join(SHARED_UI_DIR, 'monolith-ui-contracts.css'),
  'assets/monolith-ui-primitives.css': path.join(SHARED_UI_DIR, 'monolith-ui-primitives.css'),
  'assets/monolith-ui-primitives.js': path.join(SHARED_UI_DIR, 'monolith-ui-primitives.js'),
};
const COMPUTED_RUNTIME_IMPORTS: Record<string, string[]> = { 'core/step-assembly/kernel.js': ['options.moduleUrl'], 'core/project-plugins.js': ['moduleUrl'], 'core/datasets.js': ['NODE_REGISTRY'] };
const RUNTIME_RESOURCE_SCRIPTS: Record<string, string[]> = { 'builder/reader-deliverables.js': ['assets/package/checklist.js'] };
export const LOADING_BUDGETS: Record<string, number> = { metadataModules: 256 * 1024, stylesheets: 384 * 1024, projectMetadata: 128 * 1024, configureScene: 2 * 1024 * 1024 };
const METADATA_FORBIDDEN_MODULES = new Set(['builder/app.js', THREE_URL_PREFIX + 'three.module.js', 'core/boot.js', 'core/sequence-storage.js', 'core/stage-timeline.js']);
export const MANIFEST_NAME = 'bundle-manifest.json';
export const SOURCE_PROVENANCE_NAME = 'source-provenance.json';
export const GEOMETRY_LICENSE_NOTICE = 'assets/project-geometry-license.txt';
export const ROOT_NOTICES: Record<string, string> = { 'LICENSE.txt': 'LICENSE', 'NOTICE.txt': 'NOTICE' };
export const FORBIDDEN_PARTS = new Set(['pipeline', 'authoring', '.transactions', '_history', '_intake', '_rebuild', '_authored']);
export const FORBIDDEN_SUFFIXES = new Set(['.step', '.stp', '.obj', '.mtl', '.f3d', '.fcstd']);
const STATIC_SUFFIXES = new Set(['.js', '.mjs', '.css', '.json', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.woff', '.woff2', '.hdr', '.txt']);
const TEST_ONLY_SUFFIXES = ['.test.ts', '.support.ts', '.fixture.json'] as const;
export const TEXT_SUFFIXES = new Set(['.html', '.js', '.mjs', '.css', '.json', '.svg', '.txt']);
export const RETAINED_GEOMETRY_NAME = 'retained-geometry.json';
const PAYLOAD_NAME = folderName('payload');
const PAYLOAD_FORMAT = 'monolith-project-payload-v1';

interface PayloadRow { path: string; bytes: number }
interface BundleFileEntry {
  full: string;
  relative: string;
  isLink: boolean;
  isFile: boolean;
  size: number;
  inTopGit: boolean
}
interface ManifestRow { path: string; size: number; sha256: string }

class BundleScan {
  readonly outDir: string;
  readonly entries: BundleFileEntry[] = [];
  readonly regularByRel = new Map<string, BundleFileEntry>();
  private readonly shaCache = new Map<string, string>();
  private cachedManifest: ManifestRow[] | null = null;
  constructor(outDir: string) {
    this.outDir = outDir;
    if (!fs.existsSync(outDir)) return;
    const pending: [string, boolean][] = [[outDir, false]];
    for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
      const [dir, inTopGit] = next;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const relative = posixRelative(full, outDir);
        const topGit = inTopGit || (dir === outDir && entry.name === '.git');
        if (entry.isDirectory()) {
          pending.push([full, topGit]);
          continue;
        }
        const link = entry.isSymbolicLink(), regular = !link && entry.isFile();
        const row: BundleFileEntry = { full, relative, isLink: link, isFile: regular, size: regular ? fs.statSync(full).size : -1, inTopGit: topGit };
        this.entries.push(row);
        if (regular) this.regularByRel.set(relative, row);
      }
    }
    this.entries.sort((a, b) => compareCodePoints(a.relative, b.relative));
  }
  sha256(relative: string): string {
    let digest = this.shaCache.get(relative);
    if (digest === undefined) this.shaCache.set(relative, digest = sha256File(this.regularByRel.get(relative)?.full ?? path.join(this.outDir, relative)));
    return digest;
  }
  sizeOf(relative: string): number {
    const hit = this.regularByRel.get(relative);
    return hit ? hit.size : fs.statSync(path.join(this.outDir, relative)).size;
  }
  manifestRows(): ManifestRow[] {
    if (this.cachedManifest) return this.cachedManifest;
    const unmanaged = new Set([MANIFEST_NAME, 'deploy-report.json']), rows: ManifestRow[] = [];
    for (const entry of this.entries) {
      if (entry.inTopGit || unmanaged.has(path.basename(entry.relative))) continue;
      rows.push({ path: entry.relative, size: entry.isFile ? entry.size : fs.statSync(entry.full).size, sha256: this.sha256(entry.relative) });
    }
    return (this.cachedManifest = rows);
  }
}

type ErrorCtor = abstract new (...args: never[]) => Error;
const isFileFailure = (error: unknown): boolean => error instanceof FileSystemError || (error instanceof Error && /^E[A-Z]+$/.test(String((error as unknown as { code?: unknown }).code ?? '')));
const isRefusedInput = (error: unknown): boolean => error instanceof InputError || error instanceof SyntaxError;
const isInputOrFs = (error: unknown, ...extra: ErrorCtor[]): boolean => isFileFailure(error) || isRefusedInput(error) || extra.some(Kind => error instanceof Kind);
const isBundleDataError = (error: unknown, ...extra: ErrorCtor[]): boolean => isInputOrFs(error, WrongTypeError, TypeError, ...extra);
const say = (line: string): void => { process.stdout.write(line + '\n'); };
const suffixOf = (target: string): string => deployPolicy.pathSuffix(target).toLowerCase();
const isScript = (target: string): boolean => {
  const s = suffixOf(target);
  return s === '.js' || s === '.mjs';
};
const jsonText = (document: unknown): string => dumps(document, { separators: [',', ':'], ensureAscii: false }) + '\n';
const readJson = (target: string): unknown => parseBytes(fs.readFileSync(target));
const readJsonText = (target: string): unknown => parse(fs.readFileSync(target, 'utf8').replace(/\r\n?/g, '\n'));
const datasetRow = (registry: Registry, id: string): Dict => registry.datasets[id] as Dict;
const datasetEntries = (registry: Registry): [string, Dict][] => objectKeys(registry.datasets).map(id => [id, datasetRow(registry, id)]);
const nodeExecutable = (): string => process.env.NODE || process.execPath;

export function sceneDescriptorAssets(smartObjects: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (isObject(smartObjects) && isObject(smartObjects.descriptors)) {
    for (const [id, descriptor] of Object.entries(smartObjects.descriptors)) if (isObject(descriptor) && descriptor.kind === 'asset') out.set(id, String(descriptor.asset));
  }
  return out;
}

export function projectSceneDescriptors(document: unknown, used: ReadonlySet<string>): unknown {
  if (!isObject(document) || !isObject(document.descriptors)) return document;
  const scenes = sceneDescriptorAssets(document);
  if ([...scenes.keys()].every(id => used.has(id))) return document;
  return { ...document, descriptors: Object.fromEntries(Object.entries(document.descriptors).filter(([id]) => !scenes.has(id) || used.has(id))) };
}

export async function playedSceneDescriptors(source: { root: string; projectDir: string; project: string; document: unknown }): Promise<string[]> {
  const [{ bootHeadlessBuilder }, { MODEL_STATE }, { SEQUENCE_STATE }, { sourceKeys }, { makeVisibilityExpander, timelineRecord, timelineRecordTracks, timelineRecordBridgeTracks }, { partsFromMotionTargets, occurrenceSlotMembers }] = await Promise.all([
    import('../server/frames/headless_builder.ts'), import('../core/state-model.js'), import('../core/state-sequence.js'),
    import('../core/narration-duplicates.js'), import('../core/stage-timeline.js'), import('../core/instance.js'),
  ]);
  bootHeadlessBuilder(source.project, { root: source.root, projectDir: source.projectDir, sequenceDoc: source.document });
  const seq = SEQUENCE_STATE.SEQ;
  if (!seq) return [];
  const shown = new Set<string>();
  const moved = new Set<string>();
  const copied = new Set<string>();
  const expand = makeVisibilityExpander(seq);
  seq.steps.forEach((step, index) => {
    const played = timelineRecord(seq, index);
    if (!played) return;
    for (const state of [played.bridgeStart, played.bridgeFinish, played.start, played.finish]) {
      state.visible.forEach(k => shown.add(k));
      for (const field of [state.pose, state.rotation]) Object.keys(field).forEach(k => moved.add(k));
    }
    for (const item of [played.segment.bridgeBefore, played.segment]) for (const k of item?.visibility?.reveal ?? []) expand(k, played.segment.stepKey).forEach(m => shown.add(m));
    for (const cells of [step.bCell, step.vCell]) for (const [k, on] of Object.entries(cells ?? {})) if (on) shown.add(String(k.split('#')[0]));
    for (const track of [...timelineRecordTracks(played), ...timelineRecordBridgeTracks(played)]) moved.add(track.target);
  });
  for (const stageId of seq.stageOrder || Object.keys(seq.stageTimelines || {})) {
    for (const pattern of seq.stageTimelines?.[stageId]?.narrationDuplicates || []) sourceKeys(seq, stageId, pattern).forEach(k => copied.add(k));
  }
  const scenes = new Set<string>();
  for (const key of [...shown, ...copied, ...partsFromMotionTargets(moved)]) {
    const scene = MODEL_STATE.registry.get(key)?.sceneAsset;
    if (scene) scenes.add(scene.descriptor);
  }
  const physical = [...MODEL_STATE.registry].filter(([, e]) => !e.narrationOnly);
  const top = (e: { path?: string; sourcePath?: string }): string => {
    const parts = String(e.sourcePath || e.path || '').split('+').map(p => p.trim()).filter(Boolean);
    return parts.length > 1 ? String(parts[0]) : '';
  };
  const assemblies = new Set(physical.map(([, e]) => top(e)).filter(Boolean));
  const loaded = new Set(physical.map(([k]) => k));
  for (const [key, entry] of MODEL_STATE.registry) {
    if (entry.sceneAsset && (assemblies.has(top(entry)) || occurrenceSlotMembers(key).some(m => loaded.has(m)))) scenes.add(entry.sceneAsset.descriptor);
  }
  return [...scenes].sort();
}

export const rel = (target: string): string => projectAddress(resolvePath(target)) ?? slashRelative(resolvePath(target), resolvePath(packagerConfig.ROOT));

function writeBytesTo(target: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  if (typeof data === 'string') fs.writeFileSync(target, data, 'utf8'); else fs.writeFileSync(target, data);
}

export const writeJson = (target: string, document: unknown): void => {
  writeBytesTo(target, jsonText(document));
};

function copyTo(source: string, target: string, stripSourceMap = false): void {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  copyFile2(source, target);
  if (stripSourceMap && isScript(target)) {
    const bytes = fs.readFileSync(target), shipped = withoutSourceMapLink(bytes);
    if (shipped.length !== bytes.length) {
      const info = fs.statSync(target);
      fs.writeFileSync(target, shipped);
      fs.utimesSync(target, info.atime, info.mtime);
    }
  }
}

function assertBuilderSource(source: string): void {
  if (!realInside(source, packagerConfig.ROOT) && projectAddress(resolvePath(source)) === null) throw new OperationError(`source escapes Builder root: ${source}`);
  if (isLink(source)) throw new OperationError(`symlink source refused: ${source}`);
}

const registryFile = (outDir: string): string => builderDataAssets.resource(outDir, BUILDER_FILES.siteRegistry);

function tryReadRegistry(outDir: string, useBytes = false): Registry | null {
  const target = registryFile(outDir);
  if (!fs.existsSync(target)) return null;
  try {
    const doc = useBytes ? readJson(target) : readJsonText(target);
    return isObject(doc) && isObject(doc.datasets) ? doc as Registry : null;
  } catch (error) {
    if (useBytes && !isInputOrFs(error)) throw error;
    return null;
  }
}

function sourceBytes(source: string, expectedSha256: string | null = null): Buffer {
  const content = fs.readFileSync(source);
  if (expectedSha256 !== null && sha256Bytes(content) !== expectedSha256) throw new OperationError(`source changed after provenance validation: ${path.basename(source)}`);
  return content;
}

export function copy(source: string, outDir: string, destination: string | null = null, expectedSha256: string | null = null): void {
  assertBuilderSource(source);
  const target = path.join(outDir, destination || rel(source));
  if (suffixOf(target) === '.json') {
    writeJson(target, parseBytes(sourceBytes(source, expectedSha256)));
    return;
  }
  if (expectedSha256 !== null) {
    writeBytesTo(target, sourceBytes(source, expectedSha256));
    return;
  }
  copyTo(source, target, true);
}

const SOURCE_MAP_LINK = Buffer.from('\n//# sourceMappingURL=');
export function withoutSourceMapLink(bytes: Buffer): Buffer {
  const start = bytes.lastIndexOf(SOURCE_MAP_LINK);
  if (start < 0) return bytes;
  const end = bytes.indexOf(0x0a, start + 1);
  return end !== -1 && end !== bytes.length - 1 ? bytes : bytes.subarray(0, start + 1);
}

function publicJsonValue(value: unknown): unknown {
  if (isObject(value)) return objectFrom(objectKeys(value).map(key => [key, publicJsonValue(value[key])] as const));
  if (Array.isArray(value)) return value.map(publicJsonValue);
  return typeof value === 'string' && deployPolicy.LOCAL_PATH_RE.test(value) ? '[local-path-removed]' : value;
}

function stripJson(relative: string, document: unknown, internal: boolean, provenance: boolean): [unknown, string[]] {
  const removed: string[] = [];
  if (internal) {
    const [p, r] = deployPolicy.stripInternalJsonFields(relative, document);
    document = p;
    removed.push(...r);
  }
  if (provenance) {
    const [p, r] = deployPolicy.stripProvenanceJsonKeys(relative, document);
    document = p;
    removed.push(...r);
  }
  return [document, removed];
}

function copyPublicJson(source: string, outDir: string, destination: string | null = null, expectedSha256: string | null = null): string[] {
  const relative = destination || rel(source);
  const [pruned, removed] = stripJson(relative, parseBytes(sourceBytes(source, expectedSha256)), true, false);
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
  const [document, removed] = stripJson(relative, parseBytes(sourceBytes(source, expectedSha256)), hasInternal, hasProvenance);
  if (!removed.length) assertBuilderSource(source);
  writeJson(path.join(outDir, relative), document);
  return removed.map(field => `${relative}:${field}`);
}

export const packagingHooks = {
  spawn: (file: string, args: readonly string[], options: SpawnSyncOptionsWithStringEncoding): SpawnSyncReturns<string> => spawnSync(file, args, options),
  runtimeClosure: computeRuntimeClosure,
};

function typescriptReady(node: string): { ready: true } | { ready: false; missing: true } | { ready: false; failure: string } {
  const probe = packagingHooks.spawn(node, ['-e', "import('typescript').then(() => process.exit(0), () => process.exit(3))"], { cwd: packagerConfig.ROOT, encoding: 'utf8' });
  if (probe.status === 0 && !probe.signal && !probe.error) return { ready: true };
  if (probe.status === 3 && !probe.signal && !probe.error) return { ready: false, missing: true };
  return { ready: false, failure: childFailure(probe, 'the TypeScript probe') ?? 'the TypeScript probe failed' };
}

export function installSpawn(command: readonly string[], windows = WINDOWS): { file: string; args: string[]; shell: boolean } {
  const [exe, ...args] = command;
  if (exe === undefined) throw new OperationError('an install command needs an executable');
  return windows ? { file: [`"${exe}"`, ...args].join(' '), args: [], shell: true } : { file: exe, args, shell: false };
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
  const npm = which('npm');
  if (pnpm && fs.existsSync(path.join(packagerConfig.ROOT, 'pnpm-lock.yaml'))) attempts.push([pnpm, 'install', '--frozen-lockfile', '--prod=false', '--ignore-scripts']);
  if (npm) attempts.push([npm, 'install', '--no-save', '--no-audit', '--no-fund', '--ignore-scripts', `typescript@${String(version)}`]);
  const failures: string[] = [];
  for (const command of attempts) {
    const spawn = installSpawn(command), name = path.basename(at(command, 0));
    const failed = childFailure(packagingHooks.spawn(spawn.file, spawn.args, { cwd: packagerConfig.ROOT, encoding: 'utf8', shell: spawn.shell }), `${name} install`);
    if (failed) {
      failures.push(failed);
      continue;
    }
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

function playedScenes(projectRoot: string, project: string, sequenceFile: string, pluginDirs: readonly string[] | null = null): Set<string> {
  const smartObjects = path.join(projectRoot, folderName('smartObjects'));
  if (!fs.existsSync(smartObjects) || !sceneDescriptorAssets(readJsonText(smartObjects)).size) return new Set();
  buildBrowserRuntime();
  const spawnOptions: SpawnSyncOptionsWithStringEncoding = {
    cwd: packagerConfig.ROOT, encoding: 'utf8', maxBuffer: 1 << 30,
    ...(pluginDirs?.length ? { env: { ...process.env, [PLUGINS_ENV]: pluginDirs.join(path.delimiter) } } : {}),
  };
  const result = packagingHooks.spawn(nodeExecutable(), [THIS_FILE, '--played-scenes', packagerConfig.ROOT, projectRoot, project, sequenceFile], spawnOptions);
  const failure = childFailure(result, 'scene playback');
  if (failure) throw new OperationError(`scene playback failed: ${failure}`);
  const answer = String(result.stdout ?? '').trim().split('\n').pop() ?? '';
  let played: unknown;
  try { played = (JSON.parse(answer) as { played?: unknown }).played; } catch { played = null; }
  if (!Array.isArray(played)) throw new OperationError(`scene playback failed: it exited 0 without an answer${answer ? `: ${answer.slice(-2000)}` : ''}`);
  return new Set(played.map(String));
}

export function copyRuntimeTree(source: string, outDir: string, destination: string, removedFields: string[] | null = null, withheldFiles: Set<string> | null = null, runtimeFiles: Set<string> | null = null): void {
  if (!fs.existsSync(source)) return;
  for (const item of rglob(source)) {
    if (!isRegularFile(item) || isLink(item)) continue;
    const relative = destination + '/' + posixRelative(item, source);
    const suffix = suffixOf(item);
    if (relative === 'builder/builder.html' || relative === 'builder/favicon.svg' || relative === BUILDER_FILES.registry) continue;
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
      const [pruned, removed] = stripJson(relative, readJsonText(item), false, true);
      if (removed.length) {
        writeJson(path.join(outDir, relative), pruned);
        removedFields?.push(...removed.map(f => `${relative}:${f}`));
      }
      else copy(item, outDir, relative);
      continue;
    }
    copy(item, outDir, relative);
  }
}

function copyThreeRuntime(outDir: string, runtimeFiles: ReadonlySet<string>): void {
  for (const name of [...runtimeFiles].filter(n => n.startsWith(THREE_URL_PREFIX)).concat(THREE_URL_PREFIX + 'LICENSE.txt').sort(compareCodePoints)) {
    const source = threePackageFile(name);
    if (source === null || isLink(source) || !isRegularFile(source)) throw new OperationError(`invalid Three.js runtime file: ${name}`);
    copyTo(source, path.join(outDir, name));
  }
}

function copyPluginRuntime(outDir: string, pluginMounts: Readonly<Record<string, string>>, runtimeFiles: ReadonlySet<string>): void {
  for (const relative of [...runtimeFiles].filter(name => name.startsWith(PLUGINS_DIR)).sort(compareCodePoints)) {
    if (relative.split('/').some(part => FORBIDDEN_PARTS.has(part.toLowerCase()))) throw new OperationError(`forbidden plugin path: ${relative}`);
    if (FORBIDDEN_SUFFIXES.has(suffixOf(relative))) throw new OperationError(`forbidden plugin suffix: ${relative}`);
    const reason = deployPolicy.forbiddenBundlePathReason(relative);
    if (reason) throw new OperationError(`forbidden plugin file (${reason}): ${relative}`);
    const mount = Object.entries(pluginMounts).find(([prefix]) => relative.startsWith(prefix));
    if (!mount) throw new OperationError(`plugin file has no declared mount: ${relative}`);
    const [prefix, stageRoot] = mount;
    const source = path.resolve(stageRoot, ...relative.slice(prefix.length).split('/'));
    if (!realInside(source, stageRoot) || isLink(source) || !isRegularFile(source)) throw new OperationError(`invalid plugin runtime file: ${relative}`);
    copyTo(source, path.join(outDir, relative), true);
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
    if (!samePath(path.dirname(resolvePath(source)), sharedRoot) || isLink(source) || !isRegularFile(source)) throw new OperationError(`invalid shared UI source: ${source}`);
    copyTo(source, path.join(outDir, destination), true);
  }
}

const lookSkeleton = (): Dict => ({ version: 2, _rev: 0, exposure: new JsonFloat(1), env: new JsonFloat(1), mats: {}, materialNames: {}, light: {}, lightV: 10, matV: 7 });
const copySkeleton = (): Dict => ({ version: 1, _rev: 0, records: {} });
const sequenceSkeleton = (dataset: string): Dict => ({ version: 1, _rev: 0, format: 'monolith-sequence-doc-v1', dataset, seq: { subassembly: 'Manual', unit: 'mm', steps: [], groups: [], roleGroup: {}, faceGroups: { format: 'monolith-face-groups-v1', groups: {} } } });
const settingsSkeleton = (): Dict => ({ version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null });

export const shippedSequence = (document: unknown, seq: string, project: string, settings: Dict | null | undefined, release: Parameters<typeof builderStageRelease.bundledSequenceSource>[4]): unknown =>
  builderSequenceProjection.projectSequenceDoc(builderStageRelease.bundledSequenceSource(document, seq, project, settings, release));

export const projectOf = (datasetId: string, row: Dict): string => (isFilled(row.project) ? String(row.project) : datasetId);

export function selectedRegistry(registry: Registry, datasets: string[] | null, includeDisabled = false, settings: Dict | null = null): Registry {
  const current = settings ?? deployScope.scopeHooks.settingsDocument();
  let selected: string[];
  if (datasets === null) {
    selected = objectKeys(registry.datasets).filter(id => includeDisabled || deployScope.projectShipped(projectOf(id, datasetRow(registry, id)), current));
    if (!selected.length) throw new OperationError(objectKeys(registry.datasets).length ? `every registered project is disabled in ${BUILDER_FILES.settings}` : 'no project to package: name a project folder with --projects');
  } else {
    selected = [];
    for (const value of datasets) {
      const datasetId = dsreg.resolveDatasetId(value, registry);
      if (selected.includes(datasetId)) throw new OperationError(`duplicate dataset selection: ${datasetId}`);
      const project = projectOf(datasetId, datasetRow(registry, datasetId));
      if (!includeDisabled && !deployScope.projectShipped(project, current)) throw new OperationError(`${datasetId}: project ${project} is disabled in ${BUILDER_FILES.settings} (pass --include-disabled to package it anyway)`);
      selected.push(datasetId);
    }
    if (!selected.length) throw new OperationError('at least one dataset must be selected');
  }
  const result = { schemaVersion: registry.schemaVersion, datasets: objectFrom(selected.map(id => [id, must(registry.datasets[id], `registry row ${id}`)] as const)) } as Registry;
  dsreg.validateRegistry(result);
  return result;
}

export function scopedRegistry(registry: Registry, includeDisabled = false, settings: Dict | null = null, flags: Record<string, boolean> | null = null): Registry {
  if (includeDisabled) return deepCopy(registry);
  const current = settings ?? deployScope.scopeHooks.settingsDocument();
  const resolved = flags ?? deployScope.scopeHooks.deployFlagDefaults();
  const result = { schemaVersion: registry.schemaVersion, datasets: objectFrom(datasetEntries(registry).map(([id, row]) => [id, deployScope.scopeDatasetRow(row, deployScope.surfaceState(projectOf(id, row), current, resolved))] as const)) } as Registry;
  dsreg.validateRegistry(result);
  return result;
}

export function registryWithPartNames(registry: Registry): Registry {
  const result = deepCopy(registry);
  for (const [id, row] of datasetEntries(result)) row.partNames = fs.existsSync(path.join(packagerHooks.datasetPaths(id, registry).root, folderName('partNames')));
  return result;
}

export function builderSettings(registry: Registry, settings: Dict | null = null, flags: Record<string, boolean> | null = null): Dict {
  const source = builderFile(packagerConfig.ROOT, 'settings');
  const document: Dict = settings !== null ? deepCopy(settings) : settingsWithProjects(fs.existsSync(source) ? readJsonText(source) as Dict : settingsSkeleton());
  const entries = datasetEntries(registry);
  const projectIds = new Set(entries.map(([id, row]) => projectOf(id, row)));
  const allowed = new Set([...projectIds, ...entries.map(([, row]) => String(row.seq)), ...entries.map(([id]) => id)]);
  for (const field of ['projectAvailability', 'unlistedSurfaces', 'withheldSurfacePaths', 'projectPresentation', 'phaseSurfaces']) {
    const value = document[field];
    if (isObject(value)) document[field] = objectFrom(objectKeys(value).filter(k => allowed.has(k)).map(k => [k, value[k]] as const));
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

interface CopyOptions {
  removedFields?: string[] | null;
  sourceHashes?: SourceHashes | null;
  bundleSettings?: Dict | null;
  settings?: Dict | null;
  flags?: Record<string, boolean> | null;
  stageRelease?: builderStageRelease.StageRelease | null;
  pluginDirs?: readonly string[] | null
}

export function copyProjectData(outDir: string, registry: Registry, options: CopyOptions = {}): string[] {
  const copied: string[] = [];
  const removedFields = options.removedFields ?? [];
  const sourceHashes = options.sourceHashes ?? null;
  const settings = options.settings ?? deployScope.scopeHooks.settingsDocument();
  const flags = options.flags ?? deployScope.scopeHooks.deployFlagDefaults();
  let profilesNeeded = false, partStepsNeeded = false;
  const projectPartSteps: PartLibraryStep[] = [];
  const copyOrFallback = (source: string, relative: string, fallback: Dict): void => {
    if (fs.existsSync(source)) copy(source, outDir); else writeJson(path.join(outDir, relative), fallback);
    copied.push(relative);
  };
  for (const datasetId of objectKeys(registry.datasets)) {
    const row = datasetRow(registry, datasetId);
    const paths = packagerHooks.datasetPaths(datasetId, registry);
    const seq = String(row.seq);
    const project = projectOf(datasetId, row);
    const sequenceRelative = bundlePath(datasetId, row, 'sequence');
    const sequenceSource = sourceFile(packagerConfig.ROOT, sequenceRelative);
    writeJson(path.join(outDir, sequenceRelative), fs.existsSync(sequenceSource) ? shippedSequence(readJsonText(sequenceSource), seq, project, settings, options.stageRelease) : sequenceSkeleton(seq));
    const state = deployScope.surfaceState(project, settings, flags);
    const surfaceFiles = deployScope.surfaceProjectFiles(state).map(name => path.join(paths.root, name)).filter(item => fs.existsSync(item));
    profilesNeeded ||= (surfaceFiles.length > 0 && deployScope.needsProfiles(state)) || fs.existsSync(path.join(paths.root, folderName('members')));
    const faceGroups = path.join(paths.root, folderName('faceGroups'));
    if (sourceHashes?.has(faceGroups) && fs.existsSync(faceGroups) !== (sourceHashes.get(faceGroups) !== null)) throw new OperationError('source changed after provenance validation: face_groups.json presence');
    const smartObjects = path.join(paths.root, folderName('smartObjects'));
    const releasedScenes = playedScenes(paths.root, project, path.join(outDir, sequenceRelative), options.pluginDirs ?? null);
    const sceneAssets = projectSceneAssets(packagerConfig.ROOT, paths.root, releasedScenes);
    if (sceneAssets.references.length) row.sceneLibraries = [...new Set(sceneAssets.references.map(ref => ref.asset.library))].sort(compareCodePoints);
    else delete row.sceneLibraries;
    const generated = row.generated === 'frame', required: string[] = [];
    for (const kind of PROJECT_FILE_KINDS) {
      const entry = spec(kind);
      const ships = entry.ships;
      const file = dsreg.datasetFile(paths, kind);
      if (file === null) continue;
      if (ships === 'always' || ships === 'declared' || entry.declared) required.push(file);
      else if (ships === 'present') { if (fs.existsSync(file)) required.push(file); }
      else if (ships === 'generated') {
        if (!generated) continue;
        if (kind === 'frameHardware') {
          required.push(file, ...profileFiles(packagerConfig.ROOT));
          partStepsNeeded ||= state['builder.step-download'] === true;
        }
        else if (fs.existsSync(file)) required.push(file);
      } else if (typeof ships !== 'string' && surfaceFiles.includes(file)) required.push(file);
      if (kind === 'smartObjects') required.push(...sceneAssets.files);
    }
    if (state['builder.step-download'] === true) {
      const partLibrary = row.stepAdapter === 'part-library';
      const cadFile = dsreg.datasetFile(paths, 'cadSources');
      if (partLibrary && (!cadFile || !fs.existsSync(cadFile))) throw new OperationError(`${datasetId}: part-library STEP download requires cad_sources.json`);
      try {
        projectPartSteps.push(...partLibraryStepEntries(paths.root, partLibrary));
      } catch (error) {
        throw new OperationError(errorText(error));
      }
    }
    for (const item of new Set(required)) {
      if (!fs.existsSync(item)) throw new OperationError(`${datasetId}: declared file missing: ${rel(item)}`);
      const expected = sourceHashes?.get(item) ?? null;
      if (samePath(item, paths.appearances)) removedFields.push(...copyPublicJson(item, outDir, null, expected));
      else if (suffixOf(item) === '.json') {
        removedFields.push(...copyDataJson(item, outDir, expected));
        if (samePath(item, smartObjects)) {
          const target = path.join(outDir, rel(item));
          const bundled = readJsonText(target);
          const projected = projectSceneDescriptors(bundled, releasedScenes);
          if (projected !== bundled) writeJson(target, projected);
        }
      } else copy(item, outDir, null, expected);
      copied.push(rel(item));
    }
    const bundledGlb = path.join(outDir, rel(paths.glb));
    const quantization = quantizeGlb.isGlb(bundledGlb) ? quantizeGlb.quantizeFile(bundledGlb) : { changed: false } as Dict;
    if (quantization.changed) say(`  quantized ${rel(paths.glb)}: ${String(quantization.before)} -> ${String(quantization.after)} bytes, max vertex displacement ${toFixedHalfEven(quantization.maxDisplacementMm as number, 6)} mm`);
    const authoredPath = sourceFile(packagerConfig.ROOT, bundlePath(datasetId, row, 'authored'));
    const builderProjectPath = bundlePath(datasetId, row, 'builderProject');
    writeJson(path.join(outDir, builderProjectPath), builderProjectProjection.projectAuthoredDoc(fs.existsSync(authoredPath) ? readJsonText(authoredPath) : {}, seq));
    copied.push(builderProjectPath, sequenceRelative);
    for (const [relative, fallback] of [[bundlePath(datasetId, row, 'look'), lookSkeleton()], [bundlePath(datasetId, row, 'builderCopy'), copySkeleton()]] as [string, Dict][]) copyOrFallback(sourceFile(packagerConfig.ROOT, relative), relative, fallback);
  }
  if (profilesNeeded) for (const item of profileFiles(packagerConfig.ROOT)) if (!fs.existsSync(path.join(outDir, rel(item)))) {
    removedFields.push(...copyDataJson(item, outDir));
    copied.push(rel(item));
  }
  if (partStepsNeeded || projectPartSteps.length) copied.push(...copyPartSteps(outDir, { includeFrame: partStepsNeeded, partLibrarySteps: projectPartSteps }));
  writeJson(builderFile(outDir, 'settings'), options.bundleSettings ?? builderSettings(registry, settings, flags));
  copied.push(BUILDER_FILES.settings);
  const look = siteGlobalLook(packagerConfig.ROOT, lookSkeleton);
  if (look) {
    writeJson(path.join(outDir, BUILDER_FILES.globalLook), look);
    copied.push(BUILDER_FILES.globalLook);
  } else copyOrFallback(builderFile(packagerConfig.ROOT, 'globalLook'), BUILDER_FILES.globalLook, lookSkeleton());
  const libraryNames = libraryPartNames();
  if (libraryNames) {
    writeJson(builderFile(outDir, 'libraryNames'), libraryNames);
    copied.push(BUILDER_FILES.libraryNames);
  }
  return [...new Set(copied)].sort(compareCodePoints);
}

export function copyPartSteps(outDir: string, options: { includeFrame?: boolean; partLibrarySteps?: readonly PartLibraryStep[]; cadSourceRoot?: string | null } = {}): string[] {
  const shipped: string[] = [], written = new Map<string, Buffer>();
  const write = (relative: string, bytes: Buffer): void => {
    const prev = written.get(relative);
    if (prev) {
      if (!prev.equals(bytes)) throw new OperationError(`conflicting part STEPs for ${relative}`);
      return;
    }
    writeBytesTo(path.join(outDir, relative), bytes);
    written.set(relative, bytes);
    shipped.push(relative);
  };
  if (options.includeFrame ?? true) {
    for (const pack of hardwarePackNames(packagerConfig.ROOT)) {
      const steps = hardwarePackSteps(pack, packagerConfig.ROOT);
      for (const refused of steps.refused) say(`  hardware pack ${pack} STEP left out: ${refused.part}, ${refused.reason}`);
      for (const relative of [`${PART_STEP_DIR}${pack}.json`, ...steps.parts.map(step => PART_STEP_DIR + step.file)]) {
        const bytes = hardwarePackStepFile(relative, packagerConfig.ROOT);
        if (bytes === null) throw new OperationError(`a cleared hardware pack STEP could not be read: ${relative}`);
        write(relative, bytes);
      }
    }
  }
  for (const step of options.partLibrarySteps ?? []) {
    try {
      write(step.relative, readPartLibraryStep(step, options.cadSourceRoot));
    } catch (error) {
      throw new OperationError(errorText(error));
    }
  }
  return shipped;
}

const SELECTOR_SURFACE = 'builder.project-selector';
export const SELECTOR_INDEX = BUILDER_FILES.selectorIndex;
export const SELECTOR_COVERS = BUILDER_FILES.selectorCovers;
const SELECTOR_INDEX_FILE = /^bases\.local(?:\.[a-f0-9]{64})?\.json$/;
const SELECTOR_COVER_FILE = /^[a-z0-9][a-z0-9-]*\.jpg$/;

export function selectorPlatforms(projects: Iterable<string>, bundleSettings: Dict): string[] {
  const recorded = deployScope.phaseSurfaces(bundleSettings);
  return [...projects].filter(p => recorded[p]?.[SELECTOR_SURFACE] === true).sort(compareCodePoints);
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
    for (const mod of Array.isArray(record.mods) ? record.mods as Dict[] : []) if (!shipped.has(String(mod.project))) throw new OperationError(`${platform} offers ${String(mod.project)}, which this bundle does not ship`);
    bases[platform] = record;
  }
  writeJson(path.join(outDir, SELECTOR_INDEX), { ...index, bases });
  const written: string[] = [SELECTOR_INDEX];
  for (const platform of offered) {
    for (const part of Array.isArray((bases[platform] as Dict).parts) ? (bases[platform] as Dict).parts as Dict[] : []) {
      const cover = path.join(packagerConfig.ROOT, SELECTOR_COVERS, `${platform}-${String(part.id)}.jpg`);
      if (fs.existsSync(cover)) {
        copy(cover, outDir);
        written.push(rel(cover));
      }
    }
  }
  return written;
}

function pairProjectMetadata(outDir: string, registry: Registry): Record<string, PairProjectMetadata> {
  const out: Record<string, PairProjectMetadata> = {};
  for (const id of objectKeys(registry.datasets)) {
    const row = datasetRow(registry, id);
    const project = projectOf(id, row);
    const manifestRel = typeof row.manifest === 'string' ? row.manifest : '';
    const matrixRel = typeof row.matrix === 'string' ? row.matrix : '';
    const manifestPath = manifestRel ? path.join(outDir, manifestRel) : '';
    const matrixPath = matrixRel ? path.join(outDir, matrixRel) : '';
    const hasManifest = Boolean(manifestPath && isRegularFile(manifestPath));
    const hasMatrix = Boolean(matrixPath && isRegularFile(matrixPath));
    if (!hasManifest && !hasMatrix) continue;
    const meta: PairProjectMetadata = {};
    if (hasMatrix) {
      const mat = readJsonText(matrixPath);
      if (isObject(mat)) {
        if (Array.isArray(mat.axes)) meta.axes = mat.axes as NonNullable<PairProjectMetadata['axes']>;
        if (Array.isArray(mat.dimensions)) meta.dimensions = mat.dimensions as NonNullable<PairProjectMetadata['dimensions']>;
        if (Array.isArray(mat.rows)) meta.rows = mat.rows as NonNullable<PairProjectMetadata['rows']>;
        if (isObject(mat.partGroups)) meta.partGroups = mat.partGroups as NonNullable<PairProjectMetadata['partGroups']>;
        if (Array.isArray(mat.places)) meta.places = mat.places as NonNullable<PairProjectMetadata['places']>;
        if (Array.isArray(mat.seats)) meta.seats = mat.seats as NonNullable<PairProjectMetadata['seats']>;
      }
    }
    if (hasManifest) {
      const manifest = readJsonText(manifestPath);
      if (isObject(manifest)) {
        const occs = new Set<string>();
        for (const variant of Object.values(manifest)) {
          if (!isObject(variant) || !Array.isArray(variant.parts)) continue;
          for (const part of variant.parts) {
            if (isObject(part) && typeof part.occId === 'string' && part.occId.trim()) occs.add(part.occId);
          }
        }
        meta.occurrences = occs;
      }
    }
    out[project] = meta;
  }
  return out;
}

export function copyPairData(outDir: string, registry: Registry, pairsSourceDir: string | null): string[] {
  if (!pairsSourceDir) return [];
  const sourceRoot = resolvePath(pairsSourceDir);
  if (!fs.existsSync(sourceRoot)) throw new OperationError(`pairs source folder does not exist: ${pairsSourceDir}`);
  if (isLink(sourceRoot) || !fs.statSync(sourceRoot).isDirectory()) throw new OperationError(`invalid pairs source folder: ${pairsSourceDir}`);
  const shipped = new Set(objectKeys(registry.datasets).map(id => projectOf(id, datasetRow(registry, id))));
  const metadata = pairProjectMetadata(outDir, registry);
  const written: string[] = [];
  const summaries: Dict = {};
  for (const name of fs.readdirSync(sourceRoot).sort(compareCodePoints)) {
    if (!name.endsWith('.json')) continue;
    const file = path.join(sourceRoot, name);
    if (isLink(file) || !isRegularFile(file)) throw new OperationError(`invalid pair file: ${name}`);
    const parsedName = parsePairFileName(name);
    if (!parsedName) throw new OperationError(`invalid pair matrix filename: ${name}`);
    const raw = readJsonText(file);
    const problems = validatePairMatrixDocument(raw, { fileName: name });
    if (problems.length) throw new OperationError(`pair matrix ${name}: ${problems.join('; ')}`);
    const doc = raw as PairMatrixDocument;
    if (!shipped.has(doc.projects[0]) || !shipped.has(doc.projects[1])) continue;
    if (metadata[doc.projects[0]] && metadata[doc.projects[1]]) {
      const xrefProblems = validatePairMatrixAgainstProjects(doc, metadata);
      if (xrefProblems.length) throw new OperationError(`pair matrix ${name}: ${xrefProblems.join('; ')}`);
    }
    const key = `${doc.projects[0]}+${doc.projects[1]}`;
    const relative = `${PAIR_DIR}${name}`;
    const [pruned] = stripJson(relative, doc, true, false);
    writeJson(path.join(outDir, relative), pruned);
    written.push(relative);
    summaries[key] = summarizePairMatrix(doc);
    for (const extra of doc.extra ?? []) {
      if (!extra.asset) continue;
      const assetSource = path.resolve(sourceRoot, key, ...extra.asset.split('/'));
      if (!realInside(assetSource, path.join(sourceRoot, key)) || isLink(assetSource) || !isRegularFile(assetSource)) {
        throw new OperationError(`pair matrix ${name}: missing or unsafe extra asset ${extra.asset}`);
      }
      const assetRel = `${PAIR_DIR}${key}/${extra.asset}`;
      copyTo(assetSource, path.join(outDir, assetRel));
      written.push(assetRel);
    }
  }
  if (objectKeys(summaries).length) {
    setKey(registry, 'pairs', objectFrom(objectKeys(summaries).sort(compareCodePoints).map(k => [k, summaries[k]] as const)));
    writeJson(registryFile(outDir), registry);
  }
  return written;
}

function pairFileProblem(
  outDir: string,
  relative: string,
  projects: ReadonlySet<string>,
  registryPairs: Dict | null,
  metadata: Readonly<Record<string, PairProjectMetadata>>,
): string | null {
  const rest = relative.slice(PAIR_DIR.length);
  const segments = rest.split('/');
  if (segments.length === 1) {
    const name = at(segments, 0);
    const parsed = parsePairFileName(name);
    if (!parsed) return `invalid pair matrix file shipped: ${relative}`;
    const [a, b] = parsed;
    if (!projects.has(a) || !projects.has(b)) return `withheld pair matrix shipped: ${relative}`;
    let doc: unknown;
    try { doc = readJsonText(path.join(outDir, relative)); }
    catch { return `pair matrix unreadable: ${relative}`; }
    const problems = validatePairMatrixDocument(doc, { fileName: name });
    if (problems.length) return `pair matrix refused: ${relative}: ${problems.join('; ')}`;
    const pairDoc = doc as PairMatrixDocument;
    if ('note' in pairDoc) return `authoring note shipped in pair matrix: ${relative}`;
    if (metadata[a] && metadata[b]) {
      const xrefProblems = validatePairMatrixAgainstProjects(pairDoc, metadata);
      if (xrefProblems.length) return `pair matrix cross-project check failed: ${relative}: ${xrefProblems.join('; ')}`;
    }
    const key = `${a}+${b}`;
    const expected = summarizePairMatrix(pairDoc);
    if (!registryPairs || !jsonEquals(registryPairs[key] ?? null, expected)) {
      return `pair matrix summary disagrees with registry: ${relative}`;
    }
    for (const extra of pairDoc.extra ?? []) {
      if (!extra.asset) continue;
      const assetPath = path.resolve(outDir, PAIR_DIR, key, ...extra.asset.split('/'));
      if (!realInside(assetPath, path.join(outDir, PAIR_DIR, key)) || !isRegularFile(assetPath)) {
        return `pair matrix names missing extra asset: ${PAIR_DIR}${key}/${extra.asset}`;
      }
    }
    return null;
  }
  if (segments.length >= 3 && at(segments, 1) === 'parts') {
    const pairSeg = at(segments, 0);
    const parsed = parsePairFileName(`${pairSeg}.json`);
    if (!parsed || !projects.has(parsed[0]) || !projects.has(parsed[1])) return `withheld pair asset shipped: ${relative}`;
    const docPath = path.join(outDir, PAIR_DIR, `${pairSeg}.json`);
    if (!isRegularFile(docPath)) return `undeclared pair asset shipped without pair matrix: ${relative}`;
    let doc: unknown;
    try { doc = readJsonText(docPath); }
    catch { return `pair matrix unreadable for asset: ${relative}`; }
    const docProblems = validatePairMatrixDocument(doc, { fileName: `${pairSeg}.json` });
    if (docProblems.length) return `pair matrix refused for asset: ${relative}: ${docProblems.join('; ')}`;
    const pairDoc = doc as PairMatrixDocument;
    const assetRel = segments.slice(1).join('/');
    if (!(pairDoc.extra ?? []).some(e => e.asset === assetRel)) {
      return `undeclared pair asset shipped: ${relative}`;
    }
    return null;
  }
  return `unexpected pair data shipped: ${relative}`;
}

function selectorFileProblem(outDir: string, relative: string, offered: readonly string[]): string | null {
  const parts = relative.split('/');
  if (!offered.length) return `withheld surface data shipped: ${relative}`;
  if (parts.length === 3 && SELECTOR_INDEX_FILE.test(at(parts, 2))) {
    let index: unknown;
    try {
      index = readJsonText(path.join(outDir, relative));
    } catch {
      return `selector index unreadable: ${relative}`;
    }
    const listed = isObject(index) && isObject(index.bases) ? objectKeys(index.bases) : null;
    if (listed === null) return `selector index is not a monolith-bases-v1 index: ${relative}`;
    const extra = listed.filter(p => !offered.includes(p));
    return extra.length ? `selector index names platforms this bundle does not offer (${extra.join(', ')}): ${relative}` : null;
  }
  if (parts.length === 4 && at(parts, 2) === 'parts' && SELECTOR_COVER_FILE.test(at(parts, 3))) {
    return offered.some(p => at(parts, 3).startsWith(`${p}-`)) ? null : `withheld surface data shipped: ${relative}`;
  }
  return `unexpected selector data shipped: ${relative}`;
}

const downloadPageProjects = (pagesDir: string): string[] => fs.readdirSync(pagesDir).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5)).sort(compareCodePoints);

export function copyDownloadPages(outDir: string, pagesDir: string): string[] {
  const written: string[] = [];
  for (const project of downloadPageProjects(pagesDir)) {
    const page = readJsonText(path.join(pagesDir, `${project}.json`));
    const problems = downloadPageProblems(page, project);
    if (problems.length) throw new OperationError(`download page ${project}: ${problems.join('; ')}`);
    writeJson(path.join(outDir, downloadPagePath(project)), page);
    written.push(downloadPagePath(project));
    for (const file of (isObject(page) && Array.isArray(page.files) ? page.files : []) as Dict[]) {
      const relative = String(file.path);
      const from = path.join(pagesDir, project, relative.slice(downloadFilesDir(project).length));
      if (!isRegularFile(from) || sha256File(from) !== file.sha256) throw new OperationError(`download page ${project}: ${relative} is not the file the page names`);
      copyTo(from, path.join(outDir, relative));
      written.push(relative);
    }
    if (isObject(page) && typeof page.thumbnail === 'string') {
      const relative = page.thumbnail;
      const from = path.join(pagesDir, project, relative.slice(downloadFilesDir(project).length));
      if (!isRegularFile(from) || MODEL_FILE.test(relative)) throw new OperationError(`download page ${project}: ${relative} is missing or not an image`);
      copyTo(from, path.join(outDir, relative));
      written.push(relative);
    }
  }
  return written;
}

export function downloadPageFileProblem(outDir: string, relative: string, pages: readonly string[]): string | null {
  const project = at(relative.slice(DOWNLOAD_PAGES_DIR.length).split('/'), 0).replace(/\.json$/, '');
  if (!pages.includes(project)) return `withheld surface data shipped: ${relative}`;
  if (MODEL_FILE.test(relative)) return `model file shipped for a project offered without its model: ${relative}`;
  if (relative !== downloadPagePath(project)) return null;
  let page: unknown;
  try {
    page = readJsonText(path.join(outDir, relative));
  } catch {
    return `download page unreadable: ${relative}`;
  }
  const problems = downloadPageProblems(page, project);
  const runtimeDir = path.join(outDir, '_runtime');
  const runtimeIds = fs.existsSync(runtimeDir) ? fs.readdirSync(runtimeDir) : [];
  for (const file of (isObject(page) && Array.isArray(page.files) ? page.files : []) as Dict[]) {
    const filePath = String(file.path);
    const shipped = [path.join(outDir, filePath), ...runtimeIds.map(id => path.join(runtimeDir, id, filePath))].find(isRegularFile);
    if (!shipped || sha256File(shipped) !== file.sha256 || fs.statSync(shipped).size !== file.bytes) problems.push(`${filePath} is not the file the page names`);
  }
  if (isObject(page) && typeof page.thumbnail === 'string') {
    const thumbPath = page.thumbnail;
    const shipped = [path.join(outDir, thumbPath), ...runtimeIds.map(id => path.join(runtimeDir, id, thumbPath))].find(isRegularFile);
    if (!shipped || MODEL_FILE.test(thumbPath)) problems.push(`${thumbPath} is missing`);
  }
  return problems.length ? `download page refused: ${relative}: ${problems.join('; ')}` : null;
}

function bundledPayloadRows(outDir: string, datasetId: string, registry: Registry): PayloadRow[] {
  const paths = packagerHooks.datasetPaths(datasetId, registry);
  const row = datasetRow(registry, datasetId);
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
  const rows: PayloadRow[] = [], seen = new Set<string>();
  for (const candidate of candidates) {
    const relative = rel(candidate);
    if (seen.has(relative)) continue;
    seen.add(relative);
    const bundled = path.join(outDir, relative);
    if (isRegularFile(bundled)) rows.push({ path: relative, bytes: fs.statSync(bundled).size });
  }
  return rows;
}

function bundledPayloadDocument(outDir: string, datasetId: string, registry: Registry): Dict {
  const rows = bundledPayloadRows(outDir, datasetId, registry);
  const glb = rel(packagerHooks.datasetPaths(datasetId, registry).glb);
  return {
    format: PAYLOAD_FORMAT, dataset: datasetId, bytes: rows.reduce((sum, item) => sum + item.bytes, 0),
    probe: isRegularFile(path.join(outDir, glb)) ? [glb] : [],
    assets: [...rows].sort((a, b) => (b.bytes - a.bytes) || compareCodePoints(a.path, b.path)),
  };
}

export interface CardPlacement {
  project: string;
  path: string;
  inputs: string;
  from: 'project' | 'store' | 'stale' | null
}

function cardCode(outDir: string): Dict {
  const html = fs.readFileSync(path.join(outDir, 'builder.html'), 'utf8').replace(/\r\n?/g, '\n');
  const scripts = runtimeScripts(html), files: [string, string][] = [];
  for (const item of rglob(outDir)) {
    const relative = posixRelative(item, outDir);
    if (relative.startsWith(DATA_DIR) || relative === builderVersion.FILE_NAME || !isRegularFile(item)) continue;
    try { builderRuntimeAssets.logicalPath(relative); }
    catch (error) {
      if (error instanceof InputError) continue;
      throw error;
    }
    files.push([relative, sha256File(item)]);
  }
  return {
    entries: scripts.entries, inline: scripts.inline.map(script => script.text), imports: deployPolicy.importmapImports(html), plugins: pluginEntryPaths(html),
    files: objectFrom(files.sort(([x], [y]) => compareCodePoints(x, y))),
  };
}

function cardInputs(outDir: string, datasetId: string, registry: Registry, settings: Dict, code: Dict): string {
  const row = datasetRow(registry, datasetId);
  const paths = packagerHooks.datasetPaths(datasetId, registry);
  const card = rel(must(dsreg.datasetFile(paths, 'thumbnail'), 'card path'));
  const generated = PROJECT_FILE_KINDS.filter(k => spec(k).ships === 'generated').flatMap(k => {
    const f = dsreg.datasetFile(paths, k);
    return f ? [rel(f)] : [];
  });
  const files = [...bundledPayloadRows(outDir, datasetId, registry).map(a => a.path), ...generated, BUILDER_FILES.globalLook].filter(r => r !== card && isRegularFile(path.join(outDir, r)));
  return sha256Bytes(Buffer.from(jsonText({
    files: objectFrom([...new Set(files)].sort(compareCodePoints).map(r => [r, sha256File(path.join(outDir, r))] as const)),
    settings: { cfgCameraDir: settings.cfgCameraDir ?? null, projectPresentation: isObject(settings.projectPresentation) ? settings.projectPresentation[projectOf(datasetId, row)] ?? null : null },
    code,
  })));
}

export function placeCards(outDir: string, registry: Registry, settings: Dict, cards: string | null): Record<string, CardPlacement> {
  const placed: Record<string, CardPlacement> = {}, code = cardCode(outDir);
  const proven = (image: string, record: string, inputs: string | null): boolean => {
    try {
      return isRegularFile(image) && cardRecordProves(readJsonText(record), inputs, sha256File(image));
    } catch {
      return false;
    }
  };
  for (const datasetId of objectKeys(registry.datasets)) {
    const paths = packagerHooks.datasetPaths(datasetId, registry);
    const inputs = cardInputs(outDir, datasetId, registry, settings, code);
    const own = must(dsreg.datasetFile(paths, 'thumbnail'), 'card path');
    const record = must(dsreg.datasetFile(paths, 'thumbnailRecord'), 'card record path');
    const sources: [CardPlacement['from'], string, string][] = [['project', own, record]];
    if (cards) sources.push(['store', path.join(cards, datasetId, `${inputs}.jpg`), path.join(cards, datasetId, `${inputs}.json`)]);
    const found = sources.find(([, image, proof]) => proven(image, proof, inputs));
    const stale = !found && proven(own, record, null);
    if (found) copyFile2(found[1], path.join(outDir, rel(own)));
    placed[datasetId] = { project: projectOf(datasetId, datasetRow(registry, datasetId)), path: rel(own), inputs, from: found ? found[0] : stale ? 'stale' : null };
    if (stale) say(`  card ${datasetId}: stale earlier capture left out (inputs ${inputs}), the site build must re-render it`);
    else say(`  card ${datasetId}: ${found ? `the capture ${found[0] === 'project' ? 'its project folder holds' : 'in the store'}` : 'none yet'}, inputs ${inputs}`
      + (!found && isRegularFile(own) ? `. Its folder's ${folderName('thumbnail')} is not a capture and is left out` : ''));
  }
  return placed;
}

function configureSources(outDir: string, datasetId: string, registry: Registry): builderConfigureProjection.ConfigureSources {
  const paths = packagerHooks.datasetPaths(datasetId, registry);
  const row = datasetRow(registry, datasetId);
  return {
    dataset: datasetId, sequenceDataset: String(row.seq),
    sequence: fs.readFileSync(path.join(outDir, bundlePath(datasetId, row, 'sequence'))),
    matrix: paths.matrix ? fs.readFileSync(path.join(outDir, rel(paths.matrix))) : null,
    manifest: fs.readFileSync(path.join(outDir, rel(paths.manifest))),
  };
}

export async function writeConfigureScenes(outDir: string, registry: Registry): Promise<string[]> {
  const written: string[] = [];
  for (const id of objectKeys(registry.datasets)) {
    const relative = bundlePath(id, datasetRow(registry, id), 'configureScene');
    writeJson(path.join(outDir, relative), await builderConfigureProjection.projectScene(configureSources(outDir, id, registry)));
    written.push(relative);
  }
  return written;
}

export async function verifyConfigureScenes(outDir: string, violations: string[]): Promise<Dict> {
  const registry = tryReadRegistry(outDir, true), verified: string[] = [];
  if (!registry) return { datasets: verified };
  for (const id of objectKeys(registry.datasets)) {
    const relative = bundlePath(id, datasetRow(registry, id), 'configureScene');
    try {
      await builderConfigureProjection.verifyScene({ ...configureSources(outDir, id, registry), scene: fs.readFileSync(path.join(outDir, relative)) });
      verified.push(id);
    }
    catch (error) {
      if (!(error instanceof Error)) throw error;
      violations.push(`invalid Configure scene ${relative}: ${errorText(error)}`);
    }
  }
  return { datasets: verified };
}

export function rebuildPayloadSidecars(outDir: string, registry: Registry): string[] {
  const rebuilt: string[] = [];
  for (const id of objectKeys(registry.datasets)) {
    const relative = rel(path.join(packagerHooks.datasetPaths(id, registry).root, PAYLOAD_NAME));
    if (!isRegularFile(path.join(outDir, relative))) continue;
    writeJson(path.join(outDir, relative), bundledPayloadDocument(outDir, id, registry));
    rebuilt.push(relative);
  }
  return rebuilt;
}

const derivedMap = (paths: dsreg.DatasetPaths, base?: (target: string) => string): Map<string, string> =>
  new Map(objectKeys(paths.derived).filter(n => paths.derived[n]).map(n => [n, base ? base(paths.derivedFile(n)) : paths.derivedFile(n)]));

export function validateSourceProvenance(registry: Registry): SourceHashes {
  const hashes: SourceHashes = new PathMap();
  for (const id of objectKeys(registry.datasets)) {
    const paths = packagerHooks.datasetPaths(id, registry);
    if (!paths.derived.provenance) continue;
    const artifacts = derivedMap(paths);
    const provenance = got(artifacts, 'provenance');
    const provenanceBytes = fs.readFileSync(provenance);
    const document = parseBytes(provenanceBytes) as { sources: Record<string, unknown> & Record<'manifest' | 'geometry', { sha256: string | null }>; artifacts: Record<string, { sha256: string | null }> };
    const issues = refreshDerivedData.validateGenerated(id, { manifestPath: paths.manifest, glbPath: paths.glb, artifacts, validateContent: new Set() });
    if (issues.length) throw new OperationError('invalid source provenance: ' + issues.join('; '));
    const faceGroups = path.join(path.dirname(paths.manifest), folderName('faceGroups'));
    if (('faceGroups' in document.sources) !== isRegularFile(faceGroups)) throw new OperationError('invalid source provenance: face-group presence mismatch');
    hashes.set(provenance, sha256Bytes(provenanceBytes));
    sourceBytes(provenance, hashes.get(provenance) ?? null);
    hashes.set(paths.manifest, document.sources.manifest.sha256);
    hashes.set(paths.glb, document.sources.geometry.sha256);
    const recorded = Object.hasOwn(document.sources, 'faceGroups') ? document.sources.faceGroups : {};
    hashes.set(faceGroups, isObject(recorded) && Object.hasOwn(recorded, 'sha256') ? recorded.sha256 as string | null : null);
    for (const [name, target] of artifacts) if (name !== 'provenance') hashes.set(target, must(document.artifacts[name], `provenance artifact ${name}`).sha256);
  }
  return hashes;
}

export function rebuildDerivedProvenance(outDir: string, registry: Registry): void {
  for (const id of objectKeys(registry.datasets)) {
    const paths = packagerHooks.datasetPaths(id, registry);
    if (!paths.derived.provenance) continue;
    const artifacts = derivedMap(paths, target => path.join(outDir, rel(target)));
    const document = withWholeLibrary(outDir, datasetRow(registry, id), glbPath => refreshDerivedData.provenanceDocument(id, {
      manifestPath: path.join(outDir, rel(paths.manifest)), glbPath, artifacts,
      sourcePaths: new Map([['manifest', paths.manifest], ['geometry', paths.glb], ['faceGroups', path.join(path.dirname(paths.manifest), folderName('faceGroups'))]]),
    }));
    writeJson(got(artifacts, 'provenance'), document);
  }
}

const ADDRESSED_GLB = /^.+\.([a-f0-9]{64})\.glb$/s;
export const HOST_FILE_LIMIT_BYTES = 25 * 1024 * 1024;
export const GEOMETRY_CHUNK_BYTES = HOST_FILE_LIMIT_BYTES - 1024 * 1024;

export function verifyHostFileSizes(outDir: string, violations: string[], scan?: BundleScan): Dict {
  let largest = 0, largestPath: string | null = null;
  const oversized: string[] = [], source = scan ?? new BundleScan(outDir);
  for (const relative of sortedPaths(source.regularByRel.keys())) {
    const size = got(source.regularByRel, relative).size;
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

export const libraryFiles = (row: Dict): string[] => [row.lib as string, ...(Array.isArray(row.libParts) ? row.libParts as string[] : [])];
const modelChunkFiles = (row: Dict): string[] => isObject(row.modelChunks) ? Object.values(row.modelChunks).flatMap(files => files as string[]) : [];
export const geometryFiles = (row: Dict): string[] => [...libraryFiles(row), ...modelChunkFiles(row), ...(Array.isArray(row.sceneLibraries) ? row.sceneLibraries as string[] : [])];

export function withWholeLibrary<T>(outDir: string, row: Dict, use: (glb: string) => T): T {
  const files = libraryFiles(row).map(item => path.join(outDir, item));
  if (files.length === 1) return use(at(files, 0));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-library-'));
  const whole = path.join(scratch, path.basename(at(files, 0)));
  try {
    fs.writeFileSync(whole, Buffer.concat(files.map(item => fs.readFileSync(item))));
    return use(whole);
  }
  finally { fs.rmSync(scratch, { recursive: true, force: true }); }
}

export function geometryFamily(relative: unknown): string {
  if (typeof relative !== 'string' || relative.includes('\\') || relative.startsWith('/')
    || relative.split('/').some(p => !p || p === '.' || p === '..')
    || (!relative.startsWith(PROJECTS_DIR) && !relative.startsWith(BUILDER_FILES.library)) || !ADDRESSED_GLB.test(relative)) {
    throw new InputError(`unsafe addressed geometry path: ${String(relative)}`);
  }
  return relative.slice(0, -69);
}

export interface RetainedGeometry { path: string; sha256: string; sourceBundle: string }

function retentionFamilies(outDir: string, active: Iterable<string>): Set<string> {
  const logical = new Set<string>(objectKeys(builderRuntimeAssets.identity(outDir)?.files ?? {}));
  const projects = path.join(outDir, PROJECTS_DIR);
  for (const item of fs.existsSync(projects) ? rglobSuffix(projects, '.glb') : []) logical.add(posixRelative(item, outDir));
  const whole = [...logical].filter(i => i.startsWith(PROJECTS_DIR) && i.endsWith('.glb') && !ADDRESSED_GLB.test(i)).map(i => i.slice(0, -4));
  return new Set([...[...active].map(geometryFamily), ...whole]);
}

export function retainedGeometry(outDir: string, active: string[]): RetainedGeometry[] {
  const rows = readRetentionReceipt(outDir, RETAINED_GEOMETRY_NAME, 'libraries', 'invalid retained geometry contract');
  const families = retentionFamilies(outDir, active), seen = new Set(active);
  for (const row of rows) {
    if (!isObject(row) || objectKeys(row).length !== 3 || !['path', 'sha256', 'sourceBundle'].every(k => k in row)) throw new InputError('invalid retained geometry entry');
    const relative = row.path as string;
    if (!families.has(geometryFamily(relative)) || seen.has(relative)) throw new InputError(`retained geometry is duplicate or outside current library scope: ${relative}`);
    seen.add(relative);
    if (row.sha256 !== (ADDRESSED_GLB.exec(relative) as RegExpExecArray)[1] || typeof row.sourceBundle !== 'string' || !SHA256_RE.test(row.sourceBundle)) throw new InputError(`invalid retained geometry identity: ${relative}`);
  }
  return rows as RetainedGeometry[];
}

const registryLibraries = (outDir: string): string[] => Object.values((readJson(registryFile(outDir)) as Dict).datasets as Dict).flatMap(row => geometryFiles(row as Dict));
const activeAndRetainedGeometry = (outDir: string): string[] => {
  const g = registryLibraries(outDir);
  return [...g, ...retainedGeometry(outDir, g).map(r => r.path)];
};

function verifiedPreviousBundle(outDir: string, previous: string, kind: string, extra?: (issues: string[], scan: BundleScan) => void): string | null {
  if (!fs.existsSync(path.join(previous, MANIFEST_NAME)) || !fs.existsSync(path.join(outDir, MANIFEST_NAME))) return null;
  const issues: string[] = [], scan = new BundleScan(previous);
  verifyManifest(previous, issues, scan);
  const sourceBundle = verifyStaticBundle(previous, issues, scan);
  extra?.(issues, scan);
  if (issues.length) throw new OperationError(`previous Builder artifact cannot supply retained ${kind}: ` + issues.join('; '));
  return sourceBundle;
}

const planRetention = <T>(outDir: string, previous: string, kind: string, plan: (sourceBundle: string) => T[]): T[] => {
  const sourceBundle = verifiedPreviousBundle(outDir, previous, kind);
  return sourceBundle === null ? [] : plan(sourceBundle);
};

const headersFor = (outDir: string, geometry: string[]): void => {
  fs.writeFileSync(path.join(outDir, '_headers'), geometryCacheHeaders([...geometry, ...builderDataAssets.paths(outDir), ...builderRuntimeAssets.paths(outDir)]), 'utf8');
};

function restampManifest(outDir: string): void {
  stampStaticBundle(outDir);
  const document = readJson(path.join(outDir, MANIFEST_NAME)) as Dict;
  setKey(document, 'files', manifest(outDir));
  writeJson(path.join(outDir, MANIFEST_NAME), document);
}

const applyRetained = (outDir: string, apply: () => void, geometry?: string[]): void => {
  apply();
  if (geometry) headersFor(outDir, geometry); else refreshAssetHeaders(outDir);
  restampManifest(outDir);
};

export const refreshAssetHeaders = (outDir: string): void => {
  headersFor(outDir, activeAndRetainedGeometry(outDir));
};

export function geometryRetentionPlan(outDir: string, previous: string): Promise<RetainedGeometry[]> {
  try {
    let previousGeometry: GeometryCacheReport | null = null;
    const sourceBundle = verifiedPreviousBundle(outDir, previous, 'geometry', (issues, scan) => {
      previousGeometry = verifyGeometryCache(previous, issues, scan);
    });
    if (sourceBundle === null || previousGeometry === null) return Promise.resolve([]);
    const geometry: GeometryCacheReport = previousGeometry;
    const active = new Set(registryLibraries(outDir));
    const families = retentionFamilies(outDir, active);
    const history = new Map(retainedGeometry(previous, geometry.libraries).map(row => [row.path, row]));
    return Promise.resolve([...geometry.libraries, ...geometry.retainedLibraries].sort(compareCodePoints)
      .filter(relative => !active.has(relative) && families.has(geometryFamily(relative)))
      .map(relative => history.get(relative) ?? { path: relative, sha256: at(must(ADDRESSED_GLB.exec(relative), `addressed geometry name ${relative}`), 1), sourceBundle }));
  } catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
}

export function retainGeometry(outDir: string, previous: string, rows: RetainedGeometry[]): void {
  if (!rows.length) return;
  applyRetained(outDir, () => {
    for (const row of rows) {
      geometryFamily(row.path);
      const source = path.join(previous, row.path);
      const destination = path.join(outDir, row.path);
      if (!realInside(source, previous) || !realInside(destination, outDir)) throw new OperationError('retained geometry escapes artifact roots');
      writeBytesTo(destination, sourceBytes(source, row.sha256));
      if (sha256File(destination) !== row.sha256) throw new OperationError(`retained geometry copy differs: ${row.path}`);
    }
    writeJson(path.join(outDir, RETAINED_GEOMETRY_NAME), { schemaVersion: 1, libraries: rows });
  }, [...registryLibraries(outDir), ...rows.map(row => row.path)]);
}

export const dataRetentionPlan = (outDir: string, previous: string): builderDataAssets.RetainedData[] => planRetention(outDir, previous, 'data', sb => builderDataAssets.retentionPlan(outDir, previous, sb));
export const retainData = (outDir: string, previous: string, rows: builderDataAssets.RetainedData[]): void => applyRetained(outDir, () => builderDataAssets.retain(outDir, previous, rows));
export const runtimeRetentionPlan = (outDir: string, previous: string): builderRuntimeAssets.RetainedRuntime[] => planRetention(outDir, previous, 'runtime', sb => builderRuntimeAssets.retentionPlan(outDir, previous, sb));
export const retainRuntime = (outDir: string, previous: string, rows: builderRuntimeAssets.RetainedRuntime[]): void => applyRetained(outDir, () => builderRuntimeAssets.retain(outDir, previous, rows));

const LIBRARY_ASSET = new RegExp(`^${BUILDER_FILES.library.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[a-z0-9_-]+/`);
const PROJECT_FOLDER = new RegExp(`^${PROJECTS_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^/]+/`);
const cacheHeaderLines = (items: Iterable<string>): string => [...new Set(items)].sort(compareCodePoints).map(item => `/${item}\n  Cache-Control: public, max-age=31536000, immutable\n\n`).join('');

const ADDRESSED_NAME = /^[^/]+\.[a-f0-9]{64}\.(json|glb|jpe?g|png|webp|svg|hdr|txt|woff2?)$/i;
const CONTENT_ADDRESS = /(?:^|[/.])[a-f0-9]{64}(?=[/.])/i;

export function geometryCacheHeaders(paths: string[]): string {
  const rules = new Set(paths.map(item => {
    if (item.startsWith('_runtime/')) return '_runtime/*';
    const folder = item.slice(0, item.lastIndexOf('/') + 1), addressed = ADDRESSED_NAME.exec(item.slice(folder.length));
    if (!addressed) return item;
    return `${folder.replace(LIBRARY_ASSET, `${BUILDER_FILES.library}:asset/`).replace(PROJECT_FOLDER, `${PROJECTS_DIR}:project/`)}:name.:hash.${at(addressed, 1)}`;
  }));
  if (rules.size > 100) throw new InputError("immutable asset families exceed the host's 100 header rules");
  return cacheHeaderLines(rules);
}

const hostRule = (rule: string): RegExp => new RegExp(`^${rule.split('*').map(part => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/:[A-Za-z]\w*/g, '[^/]+')).join('.*')}$`);

function unaddressedImmutable(headers: string, files: string[]): string | undefined {
  const rules = headers.split('\n').filter(line => line.startsWith('/')).map(hostRule);
  return files.find(item => !CONTENT_ADDRESS.test(item) && rules.some(rule => rule.test(`/${item}`)));
}

function writeAddressedChunks(source: string, root: string): string[] {
  const bytes = fs.readFileSync(source);
  const count = Math.max(1, Math.ceil(bytes.length / GEOMETRY_CHUNK_BYTES));
  const size = Math.ceil(bytes.length / count);
  const written: string[] = [];
  for (let i = 0; i < count; i++) {
    const chunk = bytes.subarray(i * size, Math.min(bytes.length, (i + 1) * size));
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
  const models = new Map<string, Record<string, string[]>>();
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
    if (parts.length) row.libParts = parts; else delete row.libParts;
    const base = String(row.base ?? path.posix.dirname(row.lib as string)).replace(/\/*$/, '/');
    if (!models.has(base)) {
      const split: Record<string, string[]> = {};
      const directory = resolvePath(path.join(outDir, base));
      if (!isInside(directory, root)) throw new InputError(`unsafe packaged project path: ${base}`);
      for (const item of fs.existsSync(directory) ? sortedPaths(rglobSuffix(directory, '.glb')) : []) {
        if (ADDRESSED_GLB.test(path.basename(item)) || isLink(item) || !isRegularFile(item)) continue;
        const source = resolvePath(item);
        const written = writeAddressedChunks(source, root);
        const relSource = slashRelative(source, root);
        split[relSource] = written;
        renamed.set(relSource, at(written, 0));
      }
      models.set(base, split);
    }
    const split = got(models, base);
    if (objectKeys(split).length) row.modelChunks = split; else delete row.modelChunks;
  }
  writeJson(registryFile(outDir), registry);
  fs.writeFileSync(path.join(outDir, '_headers'), geometryCacheHeaders(rows.flatMap(geometryFiles)), 'utf8');
  return renamed;
}

interface GeometryCacheReport { libraries: string[]; retainedLibraries: string[] }

export function verifyGeometryCache(outDir: string, violations: string[], scan?: BundleScan): GeometryCacheReport {
  const paths: string[] = [], root = resolvePath(outDir);
  let retained: string[] = [];
  const digestOf = (relative: string, target: string): string => (scan ? scan.sha256(relative) : sha256File(target));
  const sizeOf = (relative: string, target: string): number => (scan ? scan.sizeOf(relative) : fs.statSync(target).size);
  try {
    const registry = readJson(registryFile(outDir)) as Dict;
    for (const row of Object.values(registry.datasets as Dict) as Dict[]) {
      const library = new Set(libraryFiles(row));
      for (const relative of geometryFiles(row)) {
        const kind = library.has(relative) ? 'mesh library' : 'model chunk';
        const target = resolvePath(path.join(outDir, relative));
        const name = ADDRESSED_GLB.exec(path.basename(target));
        if (!isInside(target, root) || !name) throw new InputError(`${kind} lacks a content address: ${relative}`);
        if (digestOf(relative, target) !== name[1]) throw new InputError(`${kind} content address mismatch: ${relative}`);
        if (sizeOf(relative, target) > GEOMETRY_CHUNK_BYTES) throw new InputError(`${kind} file exceeds the host limit: ${relative}`);
        paths.push(relative);
      }
    }
    retained = retainedGeometry(outDir, paths).map(row => row.path);
    for (const relative of retained) {
      const target = resolvePath(path.join(outDir, relative));
      if (!isInside(target, root) || digestOf(relative, target) !== (ADDRESSED_GLB.exec(relative) as RegExpExecArray)[1]) throw new InputError(`retained mesh content address mismatch: ${relative}`);
    }
    const addressed = scan
      ? new Set(scan.entries.filter(e => e.isFile && (e.relative.startsWith(PROJECTS_DIR) || e.relative.startsWith(BUILDER_FILES.library)) && ADDRESSED_GLB.test(path.basename(e.relative))).map(e => e.relative))
      : new Set([...rglobSuffix(path.join(outDir, PROJECTS_DIR), '.glb'), ...rglobSuffix(path.join(outDir, BUILDER_FILES.library), '.glb')].filter(item => ADDRESSED_GLB.test(path.basename(item))).map(item => posixRelative(item, outDir)));
    const expectedAddressed = new Set([...paths, ...retained]);
    if (addressed.size !== expectedAddressed.size || [...addressed].some(item => !expectedAddressed.has(item))) throw new InputError('addressed mesh libraries differ from registry and retention receipt');
    const dataPaths = builderDataAssets.paths(outDir);
    const accepted = new Set([geometryCacheHeaders([...paths, ...retained, ...dataPaths, ...builderRuntimeAssets.paths(outDir)])]);
    if (builderRuntimeAssets.identity(outDir) === null) accepted.add(cacheHeaderLines([...paths, ...retained, ...dataPaths]));
    const headers = fs.readFileSync(path.join(outDir, '_headers'), 'utf8').replace(/\r\n?/g, '\n');
    if (!accepted.has(headers)) throw new InputError('immutable cache rules differ from addressed mesh libraries');
    const files = scan ? scan.entries.filter(e => e.isFile && !e.inTopGit).map(e => e.relative) : rglob(outDir).filter(isRegularFile).map(item => posixRelative(item, outDir));
    const loose = unaddressedImmutable(headers, files);
    if (loose) throw new InputError(`an immutable cache rule matches a file without a content address: ${loose}`);
  } catch (error) {
    if (!isBundleDataError(error, MissingKeyError, NotAnObjectError)) throw error;
    violations.push(`geometry cache: ${errorText(error)}`);
  }
  return { libraries: [...new Set(paths)].sort(compareCodePoints), retainedLibraries: retained };
}

export const manifest = (outDir: string, scan?: BundleScan): ManifestRow[] => (scan ?? new BundleScan(outDir)).manifestRows();

const HTML_ROOT = /<html\b[^>]*>/i;
const BUNDLE_ATTRIBUTE = /[ \t\n\r\f\v]+data-builder-bundle="[^"]*"/g;
export const DATA_IDENTITY = /<script type="application\/json" id="builder-data-identity">([\s\S]*?)<\/script>/g;

function dataIdentity(outDir: string, scan?: BundleScan): Dict {
  const files: Dict = {};
  if (scan) {
    for (const e of scan.entries) if (e.isFile && builderDataAssets.isDataPath(e.relative)) setKey(files, e.relative, scan.sha256(e.relative));
  } else {
    for (const item of sortedPaths(rglob(path.join(outDir, DATA_DIR)))) {
      if (isRegularFile(item) && builderDataAssets.isDataPath(posixRelative(item, outDir))) setKey(files, posixRelative(item, outDir), sha256File(item));
    }
  }
  return { version: 1, files };
}

export function stampDataIdentity(outDir: string): void {
  builderDataAssets.seal(outDir);
  const registryPath = registryFile(outDir);
  const registry = fs.existsSync(registryPath) ? readJson(registryPath) as Dict : { datasets: {} };
  headersFor(outDir, Object.values(registry.datasets as Dict).flatMap(row => geometryFiles(row as Dict)));
}

export function verifyDataIdentity(outDir: string, violations: string[], scan?: BundleScan): Dict {
  try {
    if (builderDataAssets.identity(outDir) !== null) return { documents: Object.keys(builderDataAssets.validate(outDir).files).length, immutable: true };
  }
  catch (error) {
    if (!isBundleDataError(error, MissingKeyError)) throw error;
    violations.push(`data identity: ${errorText(error)}`);
    return { documents: 0 };
  }
  const expected = dataIdentity(outDir, scan);
  for (const name of HTML_PAGES) {
    try {
      const matches = scriptMatches(readLatin1(path.join(outDir, name)), DATA_IDENTITY, 'data identity');
      if (matches.length !== 1 || !jsonEquals(parseBytes(Buffer.from(at(matches, 0), 'latin1')), expected)) throw new InputError('document identities differ from packaged bytes');
    } catch (error) {
      if (!isBundleDataError(error)) throw error;
      violations.push(`${name} data identity: ${errorText(error)}`);
    }
  }
  return { documents: Object.keys(expected.files as Dict).length };
}

export function bundleIdentity(outDir: string, scan?: BundleScan): string {
  const rows = manifest(outDir, scan).map(row => ({ ...row }));
  for (const row of rows) {
    let content: Buffer;
    if (row.path === 'builder.html' || row.path === 'index.html') content = Buffer.from(readLatin1(path.join(outDir, row.path)).replace(HTML_ROOT, m => m.replace(BUNDLE_ATTRIBUTE, '')), 'latin1');
    else if (row.path === builderVersion.FILE_NAME) {
      const doc = readJson(path.join(outDir, row.path)) as Dict;
      delete doc.bundleId;
      content = Buffer.from(jsonText(doc), 'utf8');
    }
    else continue;
    row.size = content.length;
    row.sha256 = sha256Bytes(content);
  }
  return sha256Bytes(Buffer.from(dumps(rows, { separators: [',', ':'], sortKeys: true }), 'utf8'));
}

export function stampStaticBundle(outDir: string): string {
  const bundleId = bundleIdentity(outDir);
  for (const name of HTML_PAGES) {
    const target = path.join(outDir, name), content = readLatin1(target);
    if (!HTML_ROOT.test(content)) throw new OperationError(`${name} has no HTML root for the static bundle marker`);
    writeLatin1(target, content.replace(HTML_ROOT, m => m.replace(BUNDLE_ATTRIBUTE, '').slice(0, -1) + ` data-builder-bundle="${bundleId}">`));
  }
  const stampPath = path.join(outDir, builderVersion.FILE_NAME);
  const stamp = readJson(stampPath) as Dict;
  setKey(stamp, 'bundleId', bundleId);
  writeJson(stampPath, stamp);
  return bundleId;
}

export function verifyStaticBundle(outDir: string, violations: string[], scan?: BundleScan): string | null {
  try {
    const expected = bundleIdentity(outDir, scan);
    const stamp = readJson(path.join(outDir, builderVersion.FILE_NAME));
    if (!isObject(stamp)) throw new NotAnObjectError(`expected an object, got ${Array.isArray(stamp) ? 'array' : stamp === null ? 'null' : typeof stamp}`);
    if (stamp.bundleId !== expected) violations.push('builder-version.json bundle identity mismatch');
    for (const name of HTML_PAGES) {
      const root = HTML_ROOT.exec(readLatin1(path.join(outDir, name)));
      const attrs = root ? [...root[0].matchAll(BUNDLE_ATTRIBUTE)].map(m => m[0]) : [];
      if (attrs.length !== 1 || attrs[0] !== ` data-builder-bundle="${expected}"`) violations.push(`${name} static bundle marker missing or identity mismatch`);
    }
    return expected;
  } catch (error) {
    if (!isBundleDataError(error, NotAnObjectError)) throw error;
    violations.push(`static bundle identity unavailable: ${errorText(error)}`);
    return null;
  }
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const ATTRIBUTE = /((?<=['"\s/])[^\s/>][^\s/=>]*)(\s*=+\s*('[^']*'|"[^"]*"|(?!['"])[^>\s]*))?(?:\s|\/(?!>))*/g;
const SCRIPT_TYPES = new Set(['', 'module', 'text/javascript', 'application/javascript']);

const unescapeHtml = (value: string): string => value.replace(/&(#[0-9]+;?|#[xX][0-9a-fA-F]+;?|[A-Za-z][A-Za-z0-9]*;?)/g, (whole, body: string) => {
  if (!body.startsWith('#')) return NAMED_ENTITIES[body.replace(/;$/, '')] ?? whole;
  const code = parseInt(body.replace(/^#[xX]?/, '').replace(/;$/, ''), body[1] === 'x' || body[1] === 'X' ? 16 : 10);
  return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
});

function runtimeScripts(html: string): { entries: string[]; inline: { filename: string; text: string }[] } {
  const entries: string[] = [], inline: { filename: string; text: string }[] = [];
  let pos = 0;
  while (pos < html.length) {
    const lt = html.indexOf('<', pos);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      pos = end < 0 ? html.length : end + 3;
      continue;
    }
    if (html.startsWith('<!', lt) || html.startsWith('<?', lt) || html.startsWith('</', lt)) {
      const end = html.indexOf('>', lt + 2);
      pos = end < 0 ? html.length : end + 1;
      continue;
    }
    const open = /^<([a-zA-Z][^\t\n\r\f />\x00]*)/.exec(html.slice(lt, lt + 256));
    if (!open) {
      pos = lt + 1;
      continue;
    }
    const tag = at(open, 1).toLowerCase();
    let end = lt + open[0].length, quote: string | null = null;
    for (; end < html.length; end += 1) {
      const ch = html.charAt(end);
      if (quote) {
        if (ch === quote) quote = null;
      }
      else if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '>') break;
    }
    const attrText = html.slice(lt + open[0].length, end);
    const selfClosing = attrText.trimEnd().endsWith('/');
    pos = end + 1;
    if (tag !== 'script' && tag !== 'style') continue;
    let inlineScript = false;
    if (tag === 'script') {
      const attrs = new Map<string, string | null>();
      for (const m of (' ' + attrText).matchAll(ATTRIBUTE)) {
        let v: string | null = m[3] ?? null;
        if (v !== null) {
          if (v.length >= 2 && ((v.startsWith("'") && v.endsWith("'")) || (v.startsWith('"') && v.endsWith('"')))) v = v.slice(1, -1);
          v = unescapeHtml(v);
        }
        attrs.set(at(m, 1).toLowerCase(), v);
      }
      const type = attrs.has('type') ? attrs.get('type') : '';
      if (typeof type === 'string' && SCRIPT_TYPES.has(type)) {
        const src = attrs.get('src');
        if (src) {
          if (src.includes(':') || src.startsWith('//')) throw new OperationError(`external Builder entrypoint not declared: ${src}`);
          entries.push(src.replace(/^\//, '').replace(/^\.\//, ''));
        } else inlineScript = true;
      }
    }
    if (selfClosing) {
      if (inlineScript) inline.push({ filename: 'builder.html', text: '' });
      continue;
    }
    const rest = new RegExp(`</${tag}[\\s/>]`, 'i').exec(html.slice(pos));
    const bodyEnd = rest ? pos + rest.index : html.length;
    if (inlineScript && rest) inline.push({ filename: 'builder.html', text: html.slice(pos, bodyEnd) });
    const closeEnd = html.indexOf('>', bodyEnd);
    pos = rest && closeEnd >= 0 ? closeEnd + 1 : html.length;
  }
  return { entries, inline };
}

export function runtimeClosure(root: string, auditAll = false, mounts: Readonly<Record<string, string>> = {}, withheldModules: readonly string[] = [], scan?: BundleScan, pageHtml?: string): Dict {
  const sourcePage = path.join(root, 'builder', 'builder.html');
  const html = (pageHtml ?? fs.readFileSync(fs.existsSync(sourcePage) ? sourcePage : path.join(root, 'builder.html'), 'utf8')).replace(/\r\n?/g, '\n');
  const scripts = runtimeScripts(html);
  if (!scripts.entries.length) throw new OperationError('Builder has no script entrypoints');
  ensureTypeScript(nodeExecutable());
  const scriptPaths = auditAll ? (scan ? scan.entries.filter(e => !e.inTopGit && e.isFile && isScript(e.relative)).map(e => e.relative) : rglob(root).filter(isScript).map(i => posixRelative(i, root)).sort(compareCodePoints)) : [];
  const lazyEntries = pluginEntryPaths(html);
  try {
    return packagingHooks.runtimeClosure({
      root: resolvePath(root), entries: scripts.entries, ...(lazyEntries.length ? { lazyEntries } : {}), inlineScripts: scripts.inline,
      staticProfiles: { metadata: [...scripts.entries, 'builder/gallery-entry.js'] }, auditEntries: scriptPaths,
      externalImports: deployPolicy.ALLOWED_EXTERNAL_DYNAMIC_IMPORTS, computedImports: COMPUTED_RUNTIME_IMPORTS, resourceScripts: RUNTIME_RESOURCE_SCRIPTS,
      importMap: Object.fromEntries(Object.entries(deployPolicy.importmapImports(html)).flatMap(([k, v]) => typeof v === 'string' ? [[k, v.replace(/^\.\//, '')]] : [])),
      mounts, withheldModules,
    }) as unknown as Dict;
  } catch (error) { throw new OperationError(`Builder runtime closure failed: ${errorText(error)}`); }
}

export function verifyClosure(outDir: string, violations: string[], scan?: BundleScan): Dict {
  let closure: Dict;
  try { closure = runtimeClosure(outDir, true, {}, deployScope.surfaceRuntimeModules(), scan); }
  catch (error) {
    if (!isInputOrFs(error, OperationError)) throw error;
    violations.push(errorText(error));
    return { ok: false };
  }
  const reachable = new Set(closure.files as string[]);
  const scripts = scan ? scan.entries.filter(e => !e.inTopGit && e.isFile && isScript(e.relative)).map(e => e.relative) : rglob(outDir).filter(isScript).map(i => posixRelative(i, outDir)).sort(compareCodePoints);
  const unexpected = scripts.filter(i => !reachable.has(i));
  violations.push(...unexpected.map(i => `unreachable runtime module: ${i}`));
  return { ok: !unexpected.length, ...closure };
}

export function verifyLoadingBudgets(outDir: string, closure: Dict, violations: string[], scan?: BundleScan): Dict {
  const issues: string[] = [], measurements: Dict[] = [];
  const measure = (name: string, files: string[]): void => {
    const size = files.reduce((sum, relative) => sum + (scan ? scan.sizeOf(relative) : fs.statSync(path.join(outDir, relative)).size), 0);
    const limit = must(LOADING_BUDGETS[name], `loading budget ${name}`);
    measurements.push({ budget: name, files, bytes: size, limitBytes: limit });
    if (size > limit) issues.push(`loading budget ${name}: ${size} bytes exceeds ${limit} (${files.join(', ')})`);
  };
  try {
    if (!isFilled(closure.ok)) throw new InputError('runtime closure did not pass');
    const profile = (closure.staticProfiles as Dict).metadata as Dict, files = profile.files as string[];
    const forbidden = [...new Set(files.filter(i => METADATA_FORBIDDEN_MODULES.has(i)))].sort(compareCodePoints);
    if (forbidden.length) issues.push('metadata entry imports scene/guide runtime: ' + forbidden.join(', '));
    if (isFilled(profile.externalImports)) issues.push('metadata entry has external static imports: ' + (profile.externalImports as string[]).join(', '));
    measure('metadataModules', files);
    measure('stylesheets', scan ? scan.entries.filter(e => !e.inTopGit && e.isFile && suffixOf(e.relative) === '.css').map(e => e.relative) : rglobSuffix(outDir, '.css').map(i => posixRelative(i, outDir)).sort(compareCodePoints));
    const registry = readJson(registryFile(outDir)) as Dict;
    for (const id of objectKeys(registry.datasets as Dict).sort(compareCodePoints)) {
      const row = (registry.datasets as Dict)[id] as Dict;
      measure('projectMetadata', [bundlePath(id, row, 'builderProject')]);
      measure('configureScene', [bundlePath(id, row, 'configureScene')]);
    }
  } catch (error) {
    if (!isBundleDataError(error, MissingKeyError)) throw error;
    issues.push(`loading budgets unavailable: ${errorText(error)}`);
  }
  violations.push(...issues);
  return { ok: !issues.length, basis: 'decoded-artifact-bytes-and-static-imports', measurements, violations: issues };
}

function collectJsonStrings(node: unknown, out: string[]): void {
  if (typeof node === 'string') out.push(node);
  else if (Array.isArray(node)) for (const item of node) collectJsonStrings(item, out);
  else if (isObject(node)) for (const key of objectKeys(node)) collectJsonStrings(node[key], out);
}

export function verifyTextPrivacy(outDir: string, violations: string[], logicalPaths: Map<string, string> | null = null, scan?: BundleScan): void {
  const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
  const targets = scan
    ? scan.entries.filter(e => !e.inTopGit && e.isFile && TEXT_SUFFIXES.has(suffixOf(e.relative))).map(e => [e.full, e.relative] as const)
    : sortedPaths(rglob(outDir).filter(i => isRegularFile(i) && TEXT_SUFFIXES.has(suffixOf(i)))).map(i => [i, posixRelative(i, outDir)] as const);
  for (const [item, relative] of targets) {
    const text = decoder.decode(fs.readFileSync(item)).replace(/\r\n?/g, '\n');
    const policyPath = logicalPaths?.get(relative) ?? relative;
    const rawLocal = deployPolicy.localTextLeaks(text);
    const rawCreds = deployPolicy.publicCredentialLeaks(text);
    const rawInternal = deployPolicy.internalTextLeaks(policyPath, text);
    for (const [reason, line] of rawLocal) violations.push(`${reason} in ${relative}:${line}`);
    for (const [label, line] of rawCreds) violations.push(`credential shape (${label}) in ${relative}:${line}`);
    for (const [reason, line] of rawInternal) violations.push(`internal text: ${reason} in ${relative}:${line}`);
    if (suffixOf(item) !== '.json') continue;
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
      const decoded = strings.join('\n');
      const seenReasons = new Set(rawInternal.map(([r]) => r));
      const seenCreds = new Set(rawCreds.map(([l]) => l));
      for (const [reason] of deployPolicy.internalTextLeaks(policyPath, decoded)) if (!seenReasons.has(reason)) {
        seenReasons.add(reason);
        violations.push(`internal text: ${reason} in ${relative} (decoded JSON)`);
      }
      if (!rawLocal.length && deployPolicy.localTextLeaks(decoded).length) violations.push(`local-path in ${relative} (decoded JSON)`);
      for (const [label] of deployPolicy.publicCredentialLeaks(decoded)) if (!seenCreds.has(label)) {
        seenCreds.add(label);
        violations.push(`credential shape (${label}) in ${relative} (decoded JSON)`);
      }
    }
    for (const field of deployPolicy.shippedPipelineDiagnosticFields(document)) violations.push(`internal pipeline diagnostic JSON field shipped: ${relative}:${field}`);
    if (deployPolicy.internalJsonFieldPaths(policyPath).length || deployPolicy.provenanceJsonKeys(policyPath).length) {
      for (const field of deployPolicy.shippedAuthoringFields(policyPath, document)) violations.push(`authoring-only JSON field shipped: ${relative}:${field}`);
    }
  }
}

function verifyTheme(outDir: string, violations: string[]): void {
  const shipped = registryFile(outDir);
  const rows = [dsreg.loadTrackedRegistry() as Dict, isRegularFile(shipped) ? readJson(shipped) as Dict : {}].flatMap(reg => Object.values(isObject(reg.datasets) ? reg.datasets : {}));
  violations.push(...siteThemeLeaks(outDir, packagerConfig.ROOT, rows.flatMap(r => isObject(r) ? [r.projectLabel, r.label].filter(isFilled).map(String) : [])));
}

function verifyPlugins(outDir: string, violations: string[], scan: BundleScan): Dict {
  const parsedByPage = new Map<string, ReturnType<typeof pluginManifestFromHtml>>();
  const expectedWithCore = { ...deployPolicy.REQUIRED_IMPORTMAP, [CORE_IMPORT_PREFIX]: './core/' };
  for (const name of HTML_PAGES) {
    const page = path.join(outDir, name);
    if (!isRegularFile(page)) continue;
    const html = fs.readFileSync(page, 'utf8');
    const parsed = pluginManifestFromHtml(html);
    parsedByPage.set(name, parsed);
    for (const problem of parsed.invalid) violations.push(`${name} plugins manifest: ${problem}`);
    if (parsed.present && !parsed.invalid.length && !parsed.modules.length) violations.push(`${name} plugins manifest declares no modules`);
    const imports = deployPolicy.importmapImports(html);
    if (!parsed.present) {
      if (!jsonEquals(imports, deployPolicy.REQUIRED_IMPORTMAP)) violations.push(`${name} importmap differs from required importmap`);
    } else if (!jsonEquals(imports, expectedWithCore)) {
      violations.push(`${name} importmap must contain only the required importmap and ${CORE_IMPORT_PREFIX}`);
    }
  }
  const builderParsed = parsedByPage.get('builder.html');
  const indexParsed = parsedByPage.get('index.html');
  if (builderParsed && indexParsed && (builderParsed.present !== indexParsed.present || !jsonEquals(builderParsed.modules, indexParsed.modules))) {
    violations.push('index.html plugins manifest differs from builder.html');
  }
  const declaredIds = new Set<string>();
  const declaredModules = builderParsed?.present && !builderParsed.invalid.length ? builderParsed.modules : [];
  for (const item of declaredModules) {
    const relPath = item.replace(/^\.\/(?:_runtime\/[a-f0-9]{64}\/)?/, '');
    if (!scan.regularByRel.has(relPath)) violations.push(`declared plugin entry missing: ${relPath}`);
    const tail = relPath.slice(PLUGINS_DIR.length);
    const slash = tail.indexOf('/');
    if (slash > 0) declaredIds.add(tail.slice(0, slash));
  }
  const pluginFiles: string[] = [];
  for (const entry of scan.entries) {
    if (entry.inTopGit || !entry.isFile || !entry.relative.startsWith(PLUGINS_DIR)) continue;
    pluginFiles.push(entry.relative);
    if (!builderParsed?.present) {
      violations.push(`undeclared plugin file shipped: ${entry.relative}`);
      continue;
    }
    const tail = entry.relative.slice(PLUGINS_DIR.length);
    const slash = tail.indexOf('/');
    const id = slash > 0 ? tail.slice(0, slash) : '';
    if (!id || !declaredIds.has(id)) violations.push(`undeclared plugin file shipped: ${entry.relative}`);
  }
  return { declared: [...declaredIds].sort(compareCodePoints), modules: declaredModules, files: pluginFiles.length };
}

export function verifyManifest(outDir: string, violations: string[], scan?: BundleScan): Dict {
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
  const expected = manifest(outDir, scan);
  const allowed = new Set(['schemaVersion', 'artifact', 'datasets', 'files']);
  if (objectKeys(doc).some(k => !allowed.has(k))) violations.push(`unexpected ${MANIFEST_NAME} fields`);
  if (!jsonEquals(doc.schemaVersion ?? null, 2) || doc.artifact !== 'monolith-builder-bundle') violations.push(`invalid ${MANIFEST_NAME} contract`);
  if (!jsonEquals(doc.files ?? null, expected)) violations.push(`${MANIFEST_NAME} does not match bundle bytes`);
  const datasets = Array.isArray(doc.datasets) && !doc.datasets.some(i => typeof i !== 'string') ? doc.datasets : (violations.push(`invalid ${MANIFEST_NAME} datasets`), []);
  return { files: expected.length, datasets };
}

function verifySourceProvenance(outDir: string, violations: string[]): Dict {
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
  if (objectKeys(doc).some(k => !allowed.has(k))) violations.push(`invalid ${SOURCE_PROVENANCE_NAME} fields`);
  if (!jsonEquals(doc.schemaVersion ?? null, 1) || doc.artifact !== 'monolith-builder-source') violations.push(`invalid ${SOURCE_PROVENANCE_NAME} contract`);
  const commit = doc.sourceCommit, clean = doc.sourceTreeClean;
  if (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit)) violations.push(`invalid ${SOURCE_PROVENANCE_NAME} commit`);
  if (typeof clean !== 'boolean') violations.push(`invalid ${SOURCE_PROVENANCE_NAME} clean state`);
  return { present: true, valid: !violations.some(i => i.includes(SOURCE_PROVENANCE_NAME)), sourceCommit: typeof commit === 'string' ? commit : null, sourceTreeClean: typeof clean === 'boolean' ? clean : null };
}

interface ConformanceTarget {
  label: string;
  root: string;
  manifest: string;
  glb: string;
  meta: string;
  generated: boolean;
  members: string
}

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
  return objectKeys(registry.datasets).filter(id => {
    const row = datasetRow(registry, id);
    return !(typeof row.repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(row.repo) && typeof row.repoLicense === 'string' && row.repoLicense.trim());
  }).map(id => `${id}: no geometry source and licence (registry repo and repoLicense)`);
}

function verifyRegistry(outDir: string, violations: string[]): Dict {
  const target = registryFile(outDir);
  if (!fs.existsSync(target)) {
    violations.push(`${BUILDER_FILES.siteRegistry} missing`);
    return { datasets: 0, datasetIds: [], reports: [] };
  }
  let registry: Registry;
  try {
    registry = readJsonText(target) as Registry;
    dsreg.validateRegistry(registry);
  }
  catch (error) {
    violations.push(`invalid dataset registry: ${errorText(error)}`);
    return { datasets: 0, datasetIds: [], reports: [] };
  }
  violations.push(...geometrySourceProblems(registry));
  const reports: Dict[] = [], ids = objectKeys(registry.datasets);
  for (const id of ids) {
    const row = datasetRow(registry, id);
    const base = path.join(outDir, row.base as string).replace(/(?<=[^\\/:])[\\/]+$/, '');
    const manifestPath = path.join(outDir, row.manifest as string);
    if (!fs.existsSync(path.join(outDir, row.appearances as string))) violations.push(`${id}: appearances missing`);
    const derived = isObject(row.derived) ? row.derived : {}, artifacts = new Map<string, string>();
    for (const name of objectKeys(derived)) {
      if (!derived[name]) continue;
      const file = path.join(outDir, row.derivedDir as string, must(dsreg.DERIVED_FILES[name], `derived file name ${name}`));
      if (fs.existsSync(file)) artifacts.set(name, file); else violations.push(`${id}: derived ${name} missing`);
    }
    withWholeLibrary(outDir, row, glb => {
      const report = packagerHooks.checkDataset({ label: id, root: base, manifest: manifestPath, glb, meta: path.join(base, folderName('importMeta')), generated: isFilled(row.generated), members: sourceFile(packagerConfig.ROOT, String(row.derivedDir) + folderName('generatedMembers')) });
      reports.push(report);
      for (const issue of (isFilled(report.issues) ? report.issues : []) as unknown[]) violations.push(`${id}: ${isObject(issue) && isFilled(issue.message) ? String(issue.message) : show(issue)}`);
      violations.push(...refreshDerivedData.validateGenerated(id, { manifestPath, glbPath: glb, artifacts }));
    });
  }
  return { datasets: ids.length, datasetIds: ids, reports };
}

export function verifyScope(outDir: string, violations: string[]): Dict {
  const registry = tryReadRegistry(outDir);
  if (!registry) return { projects: [], withheld: [] };
  const datasets = registry.datasets as Dict;
  const ids = objectKeys(datasets);
  const projects = new Set<string>();
  const sequences = new Set<string>();
  const forms = new Set<string>();
  const derivedDeclared = new Set<string>();
  const derivedPossible = new Set<string>();
  const withheld: string[] = [];
  let generated = false;
  for (const id of ids) {
    const row = datasets[id] as Dict;
    projects.add(projectOf(id, row));
    sequences.add(String(row.seq));
    if (isFilled(row.form)) forms.add(String(row.form).replace(/\\/g, '/')); else withheld.push(`${id}: builder.guide`);
    if (!(isFilled(row.derived) && isFilled((row.derived as Dict).bom))) withheld.push(`${id}: builder.download`);
    generated ||= row.generated === 'frame' || fs.existsSync(path.join(outDir, String(row.base), folderName('members')));
    for (const name of objectKeys(dsreg.DERIVED_FILES)) {
      const relative = path.join(row.derivedDir as string, must(dsreg.DERIVED_FILES[name], `derived file name ${name}`)).split(path.sep).join('/');
      derivedPossible.add(relative);
      if (isFilled(row.derived) && (row.derived as Dict)[name]) derivedDeclared.add(relative);
    }
  }
  let bundleSettings: Dict = {};
  try {
    const parsed = readJsonText(builderFile(outDir, 'settings'));
    if (isObject(parsed)) bundleSettings = parsed;
    else violations.push(`bundle settings are not a JSON object: ${BUILDER_FILES.settings}`);
  } catch (error) {
    if (!isInputOrFs(error)) throw error;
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
  const pages = objectKeys(recorded).filter(p => !projects.has(p) && recorded[p]?.[DOWNLOADS_SURFACE] === true).sort(compareCodePoints);
  const runtimeAssets = deployScope.runtimeAssetState([...projects, ...pages].sort(compareCodePoints), bundleSettings);
  for (const relative of objectKeys(runtimeAssets)) {
    const asset = path.join(outDir, relative);
    if (runtimeAssets[relative] && (!isRegularFile(asset) || isLink(asset))) violations.push(`required surface runtime asset missing or unsafe: ${relative}`);
    else if (!runtimeAssets[relative] && (fs.existsSync(asset) || isLink(asset))) violations.push(`withheld surface runtime asset shipped: ${relative}`);
  }
  const surfaceFiles = new Map<string, string>();
  let sized = false;
  for (const project of projects) {
    const state = got(states, project);
    for (const name of deployScope.withheldSurfaceProjectFiles(state)) surfaceFiles.set(projectFolderRel(project) + name, 'withheld');
    if (deployScope.needsProfiles(state) && deployScope.surfaceProjectFiles(state).some(n => fs.existsSync(path.join(outDir, projectFolderRel(project), n)))) sized = true;
  }
  const offered = [...projects].filter(p => got(states, p)[SELECTOR_SURFACE] === true).sort(compareCodePoints);
  const runtimeRoot = path.join(outDir, '_runtime');
  for (const id of fs.existsSync(runtimeRoot) ? fs.readdirSync(runtimeRoot).sort(compareCodePoints) : []) {
    const viewDir = path.join(runtimeRoot, id);
    const sealed = path.join(viewDir, BUILDER_FILES.printerData);
    for (const item of fs.existsSync(sealed) ? sortedPaths(rglob(sealed)) : []) {
      if (!isRegularFile(item)) continue;
      const problem = selectorFileProblem(viewDir, posixRelative(item, viewDir), offered);
      if (problem) violations.push(`${problem} (sealed in _runtime/${id})`);
    }
  }
  const root = path.join(outDir, DATA_DIR);
  const PRINTER_AREA = dataArea(BUILDER_FILES.printerData);
  const PAIRS_AREA = dataArea(BUILDER_FILES.pairs);
  const RULES_AREA = dataArea(BUILDER_FILES.rules);
  const PROJECTS_AREA = dataArea(PROJECTS_DIR);
  const FORMS_AREA = dataArea(areaFolderRel('form'));
  const BY_DATASET = shippedAreas('dataset');
  const BY_SEQUENCE = shippedAreas('seq');
  const GLOBAL_LOOK = deployPolicy.pathStem(BUILDER_FILES.globalLook);
  const registryPairs = isObject(registry.pairs) ? registry.pairs : null;
  const pairMeta = pairProjectMetadata(outDir, registry);
  const shippedPairKeys = new Set<string>();
  for (const item of fs.existsSync(root) ? sortedPaths(rglob(root)) : []) {
    if (!isRegularFile(item)) continue;
    const relative = posixRelative(item, outDir);
    const parts = relative.split('/');
    const area = at(parts, 1);
    const stem = deployPolicy.pathStem(at(parts, parts.length - 1));
    if (area === PRINTER_AREA) {
      const problem = selectorFileProblem(outDir, relative, offered);
      if (problem) violations.push(problem);
    }
    else if (area === PAIRS_AREA) {
      const problem = pairFileProblem(outDir, relative, projects, registryPairs, pairMeta);
      if (problem) violations.push(problem);
      else if (parts.length === 3) shippedPairKeys.add(stem);
    }
    else if (relative.startsWith(DOWNLOAD_PAGES_DIR)) {
      const problem = downloadPageFileProblem(outDir, relative, pages);
      if (problem) violations.push(problem);
    }
    else if (area === PROJECTS_AREA && parts.length > 2 && !projects.has(at(parts, 2))) violations.push(`withheld project data shipped: ${relative}`);
    else if (surfaceFiles.has(relative) || (derivedPossible.has(relative) && !derivedDeclared.has(relative)) || (area === FORMS_AREA && !forms.has(relative))) violations.push(`withheld surface data shipped: ${relative}`);
    else if (area === RULES_AREA && !((generated || sized) && relative.startsWith(BUILDER_FILES.profiles) && relative.endsWith('.profile.json'))) violations.push(`rule data shipped without a generated project to read it: ${relative}`);
    else if ((BY_DATASET.includes(area) && !Object.hasOwn(datasets, stem)) || (BY_SEQUENCE.includes(area) && stem !== GLOBAL_LOOK && !sequences.has(stem))) violations.push(`withheld project data shipped: ${relative}`);
  }
  if (registryPairs) {
    for (const key of objectKeys(registryPairs)) {
      if (!shippedPairKeys.has(key)) violations.push(`registry pair summary lacks shipped file: ${PAIR_DIR}${pairFileName(...(parsePairFileName(`${key}.json`) ?? ['a', 'b']))}`);
    }
  }
  return { projects: [...projects].sort(compareCodePoints), withheld, runtimeAssets, selectorPlatforms: offered, downloadPages: pages };
}

function verifyPayloadSidecars(outDir: string, violations: string[]): Dict {
  const registry = tryReadRegistry(outDir), rows: Dict[] = [];
  if (!registry) return { sidecars: rows };
  for (const id of objectKeys(registry.datasets)) {
    let relative: string;
    try {
      relative = rel(path.join(packagerHooks.datasetPaths(id, registry).root, PAYLOAD_NAME));
    } catch {
      continue;
    }
    const sidecar = path.join(outDir, relative);
    if (!isRegularFile(sidecar)) continue;
    const expected = bundledPayloadDocument(outDir, id, registry);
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
  const registry = tryReadRegistry(outDir), rows: Dict[] = [];
  if (!registry) return { projects: rows };
  for (const id of objectKeys(registry.datasets)) {
    const row = datasetRow(registry, id);
    let root: string;
    try { root = packagerHooks.datasetPaths(id, registry).root; } catch { continue; }
    const source = path.join(root, folderName('smartObjects'));
    const bundled = path.join(outDir, rel(source));
    if (!fs.existsSync(source)) continue;
    const carried = sceneDescriptorAssets(isRegularFile(bundled) ? readJsonText(bundled) : {});
    const leftOut = [...sceneDescriptorAssets(readJsonText(source)).keys()].filter(k => !carried.has(k));
    if (!leftOut.length) continue;
    const sequence = path.join(outDir, bundlePath(id, row, 'sequence'));
    let played: Set<string>;
    try { played = isRegularFile(sequence) ? playedScenes(root, projectOf(id, row), sequence) : new Set(); }
    catch (error) {
      violations.push(`${id}: the narration scenes its bundled sequence plays could not be resolved: ${errorText(error)}`);
      continue;
    }
    const missing = leftOut.filter(k => played.has(k));
    if (missing.length) violations.push(`${id}: the bundled sequence plays narration scenes the bundle does not carry: ${missing.join(', ')}`);
    rows.push({ dataset: id, carried: carried.size, leftOut: leftOut.length, played: [...played].sort(compareCodePoints) });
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
  if (samePath(resolved, sourceRoot) || isInside(sourceRoot, resolved) || isInside(resolved, sourceRoot)) throw new OperationError('bundle output must be separate from the Builder source root');
  return resolved;
}

function outputSnapshot(outDir: string): string | null {
  if (isLink(outDir)) throw new OperationError('bundle output must be an ordinary directory');
  if (!fs.existsSync(outDir)) return null;
  if (!fs.statSync(outDir).isDirectory()) throw new OperationError('bundle output must be an ordinary directory');
  const rows: [string, string | null][] = [], pending = [outDir];
  for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
    for (const name of fs.readdirSync(directory)) {
      const item = path.join(directory, name);
      if (isLink(item)) throw new OperationError(`bundle output contains a link: ${item}`);
      if (name === '.git') throw new OperationError('bundle output must not contain a Git checkout');
      const isDir = fs.statSync(item).isDirectory();
      if (isDir) pending.push(item);
      rows.push([posixRelative(item, outDir), isDir ? null : sha256File(item)]);
    }
  }
  return JSON.stringify(rows.sort((a, b) => compareCodePoints(a[0], b[0]) || compareCodePoints(a[1] ?? '', b[1] ?? '')));
}

export interface BuildOptions {
  sourceProvenance?: Dict | null;
  includeDisabled?: boolean;
  settings?: Dict | null;
  flags?: Record<string, boolean> | null;
  theme?: string | null;
  pages?: string | null;
  pairs?: string | null;
  cards?: string | null;
  plugins?: readonly string[] | null
}

export async function packageBundle(outDirInput: string, datasets: string[] | null = null, options: BuildOptions = {}): Promise<Dict> {
  const outDir = ensureSafeOutDir(outDirInput);
  fs.mkdirSync(path.dirname(outDir), { recursive: true });
  const expected = lockedTargets([outDir], () => outputSnapshot(outDir));
  const workspace = resolvePath(fs.mkdtempSync(path.join(path.dirname(outDir), `.${path.basename(outDir)}.build-`)));
  const candidate = path.join(workspace, 'candidate');
  const previous = path.join(workspace, 'previous');
  let published = false;
  try {
    const result = await packagerHooks.buildBundle(candidate, datasets, options);
    if (!result.ok) return result;
    lockedTargets([outDir], () => {
      if (outputSnapshot(outDir) !== expected) throw new OperationError('bundle output changed while packaging; retry against the new output');
      if (fs.existsSync(outDir)) packagerHooks.replace(outDir, previous);
      try { packagerHooks.replace(candidate, outDir); }
      catch (error) {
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
      if (!samePath(path.dirname(workspace), path.dirname(outDir)) || !path.basename(workspace).startsWith(`.${path.basename(outDir)}.build-`)) throw new OperationError('unsafe package workspace cleanup path');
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
  const plugins = loadPlugins(options.plugins ?? pluginsRoots());
  if (plugins.length) await ensureNodePluginsLoaded({ plugins });
  const browserPlugins = plugins.filter(plugin => plugin.browser !== null);
  const pluginStage = browserPlugins.length ? fs.mkdtempSync(path.join(os.tmpdir(), 'builder-plugins-stage-')) : null;
  try {
    const pluginMounts: Record<string, string> = {};
    if (pluginStage !== null) {
      for (const plugin of browserPlugins) pluginMounts[`${PLUGINS_DIR}${plugin.id}/`] = stagePluginBrowserFiles(plugin, pluginStage);
    }
    const pack = options.theme ? loadTheme(packagerConfig.ROOT, options.theme) : null;
    const settings = options.settings ?? deployScope.scopeHooks.settingsDocument();
    const flags = options.flags ?? deployScope.scopeHooks.deployFlagDefaults();
    const registry = registryWithPartNames(scopedRegistry(selectedRegistry(dsreg.loadTrackedRegistry(), datasets, includeDisabled, settings), includeDisabled, settings, flags));
    const bundleSettings = themeSettings(builderSettings(registry, settings, flags), pack);
    const stageRelease = includeDisabled ? builderStageRelease.keepEveryStage() : await builderStageRelease.prepareStageRelease(builderStageRelease.stageReleaseSources(
      objectKeys(registry.datasets).map(id => {
        const row = datasetRow(registry, id);
        const paths = packagerHooks.datasetPaths(id, registry);
        return { project: projectOf(id, row), seq: String(row.seq), sequencePath: sourceFile(packagerConfig.ROOT, bundlePath(id, row, 'sequence')), matrixPath: paths.matrix, manifestPath: paths.manifest };
      })), settings);
    builderStageRelease.applyToBundleSettings(bundleSettings, stageRelease);
    for (const line of builderStageRelease.releaseReport(stageRelease)) say(`  stage left out: ${line}`);
    const projects = [...new Set(objectKeys(registry.datasets).map(id => projectOf(id, datasetRow(registry, id))))].sort(compareCodePoints);
    const pages = options.pages ? downloadPageProjects(options.pages) : [];
    const pageRows = pages.map(project => {
      const { slug, previousSlugs } = readJsonText(path.join(String(options.pages), project + '.json')) as Dict;
      return { project, ...(slug !== undefined ? { slug } : {}), ...(previousSlugs !== undefined ? { previousSlugs } : {}) };
    });
    const pageLinks = pageRows.filter(row => row.slug !== undefined || row.previousSlugs !== undefined);
    if (pageLinks.length) bundleSettings.pageLinks = pageLinks;
    for (const page of pages) {
      if (projects.includes(page)) throw new OperationError(`${page} is packaged with its model and has a page without one`);
      (bundleSettings.phaseSurfaces as Dict)[page] = { [DOWNLOADS_SURFACE]: true };
    }
    if (bundleSettings.projectOrder !== undefined) {
      const listed = new Set([...projects, ...pages]), order = Array.isArray(bundleSettings.projectOrder) ? bundleSettings.projectOrder : [];
      const kept = [...new Set(order.filter((id): id is string => typeof id === 'string' && listed.has(id)))];
      if (kept.length) bundleSettings.projectOrder = kept; else delete bundleSettings.projectOrder;
    }
    projectLinkIndex([...Object.values(registry.datasets), ...pageRows]);
    const runtimeAssets = deployScope.runtimeAssetState([...projects, ...pages], bundleSettings);
    const withheldFiles = new Set(objectKeys(runtimeAssets).filter(item => !runtimeAssets[item]));
    const builderOrRoot = (name: string): string => {
      const nested = path.join(packagerConfig.ROOT, 'builder', name);
      return fs.existsSync(nested) ? nested : path.join(packagerConfig.ROOT, name);
    };
    const sourcePage = builderOrRoot('builder.html');
    const pluginBuilderHtml = browserPlugins.length ? pluginsPage(fs.readFileSync(sourcePage, 'utf8'), plugins) : undefined;
    const runtimeFiles = new Set(runtimeClosure(packagerConfig.ROOT, false, { ...THREE_SERVED, ...pluginMounts }, [], undefined, pluginBuilderHtml).files as string[]);
    copy(sourcePage, outDir, 'builder.html');
    copy(builderOrRoot('favicon.svg'), outDir, 'favicon.svg');
    copy(sourcePage, outDir, 'index.html');
    const removedFields: string[] = [];
    for (const directory of ['builder', 'core', 'assets']) copyRuntimeTree(path.join(packagerConfig.ROOT, directory), outDir, directory, removedFields, withheldFiles, runtimeFiles);
    copyThreeRuntime(outDir, runtimeFiles);
    if (browserPlugins.length) copyPluginRuntime(outDir, pluginMounts, runtimeFiles);
    copySharedUiAssets(outDir);
    copyNotices(outDir);
    if (pack) {
      const themeRoot = resolvePath(pack.dir);
      for (const [file, source] of pack.files) {
        if (!isInside(resolvePath(source), themeRoot)) throw new OperationError(`source escapes theme root: ${source}`);
        if (isLink(source) || !isRegularFile(source)) throw new OperationError(`invalid theme source: ${source}`);
        copyTo(source, path.join(outDir, file));
      }
      for (const name of HTML_PAGES) fs.writeFileSync(path.join(outDir, name), themePage(fs.readFileSync(path.join(outDir, name), 'utf8'), pack));
    }
    if (browserPlugins.length) {
      for (const name of HTML_PAGES) fs.writeFileSync(path.join(outDir, name), pluginsPage(fs.readFileSync(path.join(outDir, name), 'utf8'), plugins));
    }
    writeJson(registryFile(outDir), registry);
    let data = copyProjectData(outDir, registry, { removedFields, sourceHashes: validateSourceProvenance(registry), bundleSettings, settings, flags, stageRelease, pluginDirs: plugins.length ? plugins.map(plugin => plugin.dir) : null });
    data.push(...copySelectorData(outDir, projects, bundleSettings));
    data.push(...copyPairData(outDir, registry, options.pairs ?? pairsDir()));
    if (options.pages) data.push(...copyDownloadPages(outDir, options.pages));
    if (options.sourceProvenance !== undefined && options.sourceProvenance !== null) writeJson(path.join(outDir, SOURCE_PROVENANCE_NAME), options.sourceProvenance);
    const stamp = builderVersion.builderVersion();
    writeJson(path.join(outDir, builderVersion.FILE_NAME), stamp);
    say(`  builder version: ${String(stamp.version)} ${String(stamp.commit)}`);
    const renamedGeometry = addressGeometry(outDir, registry);
    const datasetRows = Object.values(registry.datasets) as Dict[];
    data = data.map(item => renamedGeometry.get(item) ?? item).concat(
      datasetRows.flatMap(row => libraryFiles(row).slice(1)),
      datasetRows.flatMap(row => isObject(row.modelChunks) ? Object.values(row.modelChunks).flatMap(files => (files as string[]).slice(1)) : []),
    );
    rebuildDerivedProvenance(outDir, registry);
    data.push(...await writeConfigureScenes(outDir, registry));
    const cards = placeCards(outDir, registry, bundleSettings, options.cards ? resolvePath(options.cards) : null);
    data.push(...Object.values(cards).flatMap(card => card.from === 'project' || card.from === 'store' ? [card.path] : []));
    for (const relative of rebuildPayloadSidecars(outDir, registry)) say(`  payload sidecar rebuilt from bundle bytes: ${relative}`);
    if (removedFields.length) say(`  authoring-only JSON fields removed: ${removedFields.length}`);
    stampDataIdentity(outDir);
    const identities = (builderDataAssets.identity(outDir) as builderDataAssets.DataIdentity).files;
    data = data.map(item => Object.hasOwn(identities, item) ? builderDataAssets.address(item, identities[item]) : item);
    const runtime = builderRuntimeAssets.seal(outDir);
    data = data.map(item => Object.hasOwn(runtime.files, item) ? builderRuntimeAssets.prefix(runtime) + item : item);
    refreshAssetHeaders(outDir);
    stampStaticBundle(outDir);
    const rows = manifest(outDir);
    writeJson(path.join(outDir, MANIFEST_NAME), { schemaVersion: 2, artifact: 'monolith-builder-bundle', datasets: objectKeys(registry.datasets), files: rows });
    return Object.assign(await packagerHooks.verify(outDir), {
      file_count: rows.length + 1, total_bytes: rows.reduce((sum, row) => sum + row.size, 0), data, removedJsonFields: removedFields, cards,
      staleCards: objectKeys(cards).filter(id => cards[id]?.from === 'stale'),
    });
  } finally {
    if (pluginStage !== null) fs.rmSync(pluginStage, { recursive: true, force: true });
  }
}

export const verify = (outDir: string): Promise<Dict> => packagerHooks.verify(outDir);

function addDataLogicalPaths(outDir: string, data: builderDataAssets.DataIdentity, logicalPaths: Map<string, string>): void {
  for (const logical of objectKeys(data.files)) logicalPaths.set(builderDataAssets.address(logical, data.files[logical]), logical);
  for (const row of builderDataAssets.retained(outDir, data.files)) logicalPaths.set(row.path, row.logical);
}

function finishWrappedVerify(fileCount: number, violations: string[], hostFiles: Dict, reportKey: string, reportValue: unknown, result: Dict): Dict {
  result.violations = [...violations, ...(result.violations as unknown[])];
  result.ok = !(result.violations as unknown[]).length;
  (result.gateReports as Dict)[reportKey] = reportValue;
  (result.gateReports as Dict).hostFileSizes = hostFiles;
  result.file_count = fileCount;
  return result;
}

async function verifyImpl(outDirInput: string): Promise<Dict> {
  buildBrowserRuntime();
  const outDir = resolvePath(outDirInput);
  try {
    const runtime = builderRuntimeAssets.identity(outDir);
    const addressed = runtime === null ? builderDataAssets.identity(outDir) : null;
    if (runtime === null && addressed === null) return await packagerHooks.verifyLogicalBundle(outDir);
    const violations: string[] = [], scan = new BundleScan(outDir);
    verifyManifest(outDir, violations, scan);
    verifyStaticBundle(outDir, violations, scan);
    const hostFiles = verifyHostFileSizes(outDir, violations, scan);
    if (runtime !== null) {
      builderRuntimeAssets.validate(outDir);
      verifyGeometryCache(outDir, violations, scan);
      const trees = [runtime, ...builderRuntimeAssets.retained(outDir).map(row => row.identity)];
      const logicalPaths = new Map<string, string>();
      for (const tree of trees) for (const item of objectKeys(tree.files)) logicalPaths.set(builderRuntimeAssets.prefix(tree) + item, item);
      const data = builderDataAssets.identity(outDir);
      if (data) addDataLogicalPaths(outDir, data, logicalPaths);
      verifyTextPrivacy(outDir, violations, logicalPaths, scan);
      const result = await builderRuntimeAssets.withLogicalView(outDir, async view => {
        refreshAssetHeaders(view);
        restampManifest(view);
        return packagerHooks.verify(view);
      });
      return finishWrappedVerify(scan.manifestRows().length, violations, hostFiles, 'runtimeIdentity', { id: runtime.id, files: Object.keys(runtime.files).length, retained: trees.length - 1 }, result);
    }
    const data = must(addressed, 'data identity');
    const identityReport = verifyDataIdentity(outDir, violations, scan);
    verifyGeometryCache(outDir, violations, scan);
    return await builderDataAssets.withLogicalView(outDir, async view => {
      const logicalPaths = new Map<string, string>();
      addDataLogicalPaths(outDir, data, logicalPaths);
      verifyTextPrivacy(outDir, violations, logicalPaths, scan);
      fs.writeFileSync(path.join(view, '_headers'), geometryCacheHeaders(activeAndRetainedGeometry(view)), 'utf8');
      restampManifest(view);
      return finishWrappedVerify(scan.manifestRows().length, violations, hostFiles, 'dataIdentity', identityReport, await packagerHooks.verifyLogicalBundle(view));
    });
  } catch (error) {
    if (!isBundleDataError(error, MissingKeyError)) throw error;
    return { ok: false, violations: [`immutable data: ${errorText(error)}`], gateReports: {}, file_count: 0 };
  }
}

function verifyRenderMeshQuality(outDir: string, violations: string[]): Dict {
  try {
    const reg = readJson(registryFile(outDir)) as Dict;
    const datasets = isObject(reg.datasets) ? reg.datasets : {};
    const folders = new Map(projectFolders().map(p => [p.id, p.folder]));
    const reports: Dict = {};
    for (const [id, row] of Object.entries(datasets)) {
      const folder = folders.get(id);
      const refs = folder ? renderMeshQuality.curvedReferencesIn(projectCheckFile(folder, 'meshQuality')) : [];
      if (!refs.length) continue;
      try {
        reports[id] = withWholeLibrary(outDir, row as Dict, glb => packagerHooks.checkLibraryMeshQuality(glb, refs));
      }
      catch (error) {
        if (!isBundleDataError(error, MissingKeyError, RangeError)) throw error;
        violations.push(`${id} render mesh quality: ${errorText(error)}`);
        reports[id] = { ok: false, error: errorText(error) };
      }
    }
    return Object.keys(reports).length ? { ok: Object.values(reports).every(r => (r as Dict).ok === true), projects: reports } : { applicable: false };
  } catch (error) {
    if (!isBundleDataError(error, MissingKeyError, RangeError)) throw error;
    violations.push('render mesh quality: ' + errorText(error));
    return { ok: false, error: errorText(error) };
  }
}

function bundledPartLibrarySteps(outDir: string, violations: string[]): Map<string, string> {
  const expected = new Map<string, string>();
  const regFile = registryFile(outDir);
  if (!isRegularFile(regFile)) return expected;
  try {
    const datasets = (readJson(regFile) as Dict).datasets;
    const settings = isRegularFile(builderFile(outDir, 'settings')) ? readJson(builderFile(outDir, 'settings')) as Dict : null;
    for (const [id, row] of isObject(datasets) ? Object.entries(datasets) : []) {
      if (!isObject(row) || typeof row.base !== 'string') continue;
      const projectDir = path.join(outDir, ...row.base.split('/').filter(Boolean));
      const partLibrary = row.stepAdapter === 'part-library';
      if (!isRegularFile(path.join(projectDir, folderName('cadSources')))) {
        if (partLibrary && settings && deployScope.phaseSurfaces(settings)[projectOf(id, row)]?.['builder.step-download'] === true) violations.push(`${id}: part-library cad_sources.json missing`);
        continue;
      }
      try {
        for (const step of partLibraryStepEntries(projectDir, partLibrary)) {
          const prev = expected.get(step.relative);
          if (prev && prev !== step.sha256) violations.push(`conflicting part-library STEPs for ${step.relative}`);
          else expected.set(step.relative, step.sha256);
        }
      } catch (error) { violations.push(`${id}: part-library STEP map invalid: ${errorText(error)}`); }
    }
  } catch (error) { violations.push(`part-library STEP map invalid: ${errorText(error)}`); }
  return expected;
}

export const verifyLogicalBundle = (outDir: string): Promise<Dict> => packagerHooks.verifyLogicalBundle(outDir);

async function verifyLogicalBundleImpl(outDirInput: string): Promise<Dict> {
  buildBrowserRuntime();
  const outDir = resolvePath(outDirInput);
  const violations: string[] = [];
  const scan = new BundleScan(outDir);
  const builderHtml = path.join(outDir, 'builder.html');
  const indexHtml = path.join(outDir, 'index.html');
  if (!fs.existsSync(builderHtml)) violations.push('builder.html missing');
  if (!isRegularFile(indexHtml)) violations.push('index.html missing');
  else if (isRegularFile(builderHtml) && !fs.readFileSync(indexHtml).equals(fs.readFileSync(builderHtml))) violations.push('index.html differs from builder.html');
  let stamp: unknown = null;
  try {
    stamp = readJsonText(path.join(outDir, builderVersion.FILE_NAME));
  } catch (error) {
    if (!isInputOrFs(error)) throw error;
  }
  if (!builderVersion.valid(stamp) || (isObject(stamp) && isFilled(stamp.local))) violations.push(`${builderVersion.FILE_NAME} missing or not a release stamp`);
  verifyNotices(outDir, violations);
  const partLibrarySteps = bundledPartLibrarySteps(outDir, violations);
  for (const entry of scan.entries) {
    const { full, relative } = entry;
    if (entry.isLink) {
      violations.push(`symlink forbidden: ${relative}`);
      continue;
    }
    if (!entry.isFile) continue;
    if (relative.startsWith(PART_STEP_DIR)) {
      const bytes = fs.readFileSync(full);
      const expectedSha = partLibrarySteps.get(relative);
      if (hardwarePackStepFile(relative, packagerConfig.ROOT)?.equals(bytes) !== true && !(expectedSha !== undefined && sha256Bytes(bytes) === expectedSha)) violations.push(`part STEP not cleared to ship: ${relative}`);
      continue;
    }
    if (relative.split('/').some(part => FORBIDDEN_PARTS.has(part.toLowerCase()))) violations.push(`forbidden path: ${relative}`);
    if (FORBIDDEN_SUFFIXES.has(suffixOf(full))) violations.push(`source geometry forbidden: ${relative}`);
    const forbidden = deployPolicy.forbiddenBundlePathReason(relative);
    if (forbidden) violations.push(`${forbidden}: ${relative}`);
  }
  for (const relative of partLibrarySteps.keys()) if (!scan.regularByRel.has(relative)) violations.push(`part-library STEP missing: ${relative}`);
  const hostFileSizes = verifyHostFileSizes(outDir, violations, scan);
  const runtimeClosureReport = verifyClosure(outDir, violations, scan);
  const loadingBudgets = verifyLoadingBudgets(outDir, runtimeClosureReport, violations, scan);
  verifyTextPrivacy(outDir, violations, null, scan);
  verifyTheme(outDir, violations);
  const pluginsReport = verifyPlugins(outDir, violations, scan);
  const bundleManifest = verifyManifest(outDir, violations, scan);
  verifyStaticBundle(outDir, violations, scan);
  const dataIdentityReport = verifyDataIdentity(outDir, violations, scan);
  const sourceProvenance = verifySourceProvenance(outDir, violations);
  const registeredData = verifyRegistry(outDir, violations);
  const geometryCache = verifyGeometryCache(outDir, violations, scan);
  const renderMeshQualityReport = verifyRenderMeshQuality(outDir, violations);
  const configureScenes = await verifyConfigureScenes(outDir, violations);
  if (!jsonEquals(bundleManifest.datasets, registeredData.datasetIds)) violations.push(`${MANIFEST_NAME} dataset list differs from registry`);
  const sharedUiAssets = verifySharedUiAssets(outDir, violations);
  const deployScopeReport = verifyScope(outDir, violations);
  const payloadSidecars = verifyPayloadSidecars(outDir, violations);
  const playedSceneReport = verifyPlayedScenes(outDir, violations);
  return {
    ok: !violations.length, violations, file_count: scan.manifestRows().length,
    gateReports: {
      runtimeClosure: runtimeClosureReport, loadingBudgets, plugins: pluginsReport, bundleManifest, dataIdentity: dataIdentityReport,
      sourceProvenance, registeredData, geometryCache, renderMeshQuality: renderMeshQualityReport,
      configureScenes, sharedUiAssets, deployScope: deployScopeReport, payloadSidecars, playedScenes: playedSceneReport, hostFileSizes,
    },
  };
}

export function printReport(result: Dict): void {
  say(result.ok ? 'BUNDLE OK' : 'BUNDLE FAIL');
  say(`files: ${String(result.file_count ?? 0)}`);
  for (const violation of (isFilled(result.violations) ? result.violations : []) as unknown[]) say('  - ' + String(violation));
}

function artifactReceipt(outDir: string, result: Dict): Dict {
  const receipt: Dict = { format: 'monolith-builder-verification-v1', verification: result };
  if (!result.ok) return receipt;
  const raw = fs.readFileSync(path.join(outDir, MANIFEST_NAME));
  const document = parseBytes(raw) as Dict;
  const rows = manifest(outDir);
  if (!jsonEquals(rows, document.files)) throw new InputError('bundle changed after verification');
  const bySuffix = new Map<string, number>();
  for (const row of rows) {
    const s = deployPolicy.pathSuffix(row.path) || '(none)';
    bySuffix.set(s, (bySuffix.get(s) ?? 0) + row.size);
  }
  receipt.artifact = {
    manifestSha256: sha256Bytes(raw), version: readJson(path.join(outDir, builderVersion.FILE_NAME)),
    datasets: document.datasets, managedFiles: rows.length, managedBytes: rows.reduce((sum, r) => sum + r.size, 0), manifestBytes: raw.length,
    managedBytesBySuffix: objectFrom([...bySuffix.keys()].sort(compareCodePoints).map(k => [k, got(bySuffix, k)] as const)),
  };
  receipt.coverage = { packageVerification: 'passed', browserJourney: 'not-run', stepKernelExecution: 'not-run' };
  return receipt;
}

function deployFlagsOf(value: unknown): Record<string, boolean> {
  const known = deployScope.deployFlagDefaults();
  if (!isObject(value) || Object.entries(value).some(([flag, on]) => !Object.hasOwn(known, flag) || typeof on !== 'boolean')) {
    throw new InputError(`--deploy-flags must set only ${objectKeys(known).join(', ')}, each true or false`);
  }
  return value as Record<string, boolean>;
}

const usageError = (parser: CliParser, message: string): number => {
  process.stderr.write(`${parser.usage()}\npackage_builder_deploy.ts: error: ${message}\n`);
  return 2;
};

export async function main(argv: string[]): Promise<number> {
  if (argv[0] === '--played-scenes') {
    const [, root, projectDir, project, sequenceFile] = argv;
    if (!root || !projectDir || !project || !sequenceFile) {
      console.error('usage: package_builder_deploy.ts --played-scenes <root> <project folder> <project> <sequence file>');
      return 2;
    }
    stubPageAddress('', '/builder.html');
    await ensureNodePluginsLoaded();
    const played = await playedSceneDescriptors({ root, projectDir, project, document: JSON.parse(fs.readFileSync(sequenceFile, 'utf8')) as unknown });
    process.stdout.write(JSON.stringify({ played }) + '\n');
    return 0;
  }
  const parser = new CliParser('package_builder_deploy.ts', 'Package the static Builder.')
    .option('--out').option('--verify-only').option('--dataset', { action: 'append', dest: 'datasets' })
    .option('--report', { help: 'write a JSON verification receipt outside the bundle' })
    .option('--include-disabled', { action: 'store_true', help: 'package projects and Builder surfaces this deployment does not offer (testing only)' })
    .option('--settings', { help: `package against this Builder settings document instead of ${BUILDER_FILES.settings} (testing only)` })
    .option('--projects', { action: 'append', help: `a projects root: its project folders take the place of the checkout's projects (repeatable, also ${PROJECTS_ENV})` })
    .option('--plugins', { action: 'append', help: `a site plugin folder (repeatable, also ${PLUGINS_ENV})` })
    .option('--deploy-flags', { help: 'a JSON object of deploy flags set in place of their defaults' })
    .option('--theme', { help: 'the theme themes/<name>/ or folder path the site wears (server/theme.ts); without it the site is neutral' })
    .option('--pages', { help: 'a pages folder: the projects this site offers with no 3D model (core/download-page.ts)' })
    .option('--pairs', { help: `a pair matrices folder: pair rules copied only when both projects ship (also ${PAIRS_ENV})` })
    .option('--cards', { help: 'a capture store the projects\' cards may come from (scripts/site.ts fills it)' });
  if (hasLegacyBrandOption(argv)) return usageError(parser, LEGACY_BRAND_OPTION_ERROR);
  const args = parser.parse(argv);
  if ((args.projects as string[] | null)?.length) configureProjects(args.projects as string[]);
  if ((args.plugins as string[] | null)?.length) configurePlugins(args.plugins as string[]);
  if (typeof args.pairs === 'string' && args.pairs) configurePairs(args.pairs);
  const out = args.out as string | null;
  const verifyOnly = args.verify_only as string | null;
  const datasets = args.datasets as string[];
  const settingsPath = args.settings as string | null;
  const reportPath = args.report as string | null;
  const outDir = verifyOnly || out ? resolvePath((verifyOnly || out) as string) : '';
  const bad = ([
    [Boolean(out) === Boolean(verifyOnly), 'choose exactly one of --out or --verify-only'],
    [Boolean(verifyOnly && datasets.length), '--dataset is only valid with --out'],
    [Boolean(verifyOnly && args.include_disabled), '--include-disabled is only valid with --out'],
    [Boolean(verifyOnly && (settingsPath || args.deploy_flags)), '--settings and --deploy-flags are only valid with --out'],
    [Boolean(verifyOnly && (args.theme || args.pages || args.pairs || args.cards)), '--theme, --pages, --pairs and --cards are only valid with --out'],
    [Boolean(reportPath && outDir && isInside(resolvePath(reportPath), outDir)), '--report must be outside the bundle so it cannot alter verified bytes'],
  ] as [boolean, string][]).find(([failed]) => failed);
  if (bad) return usageError(parser, bad[1]);
  let result: Dict, receipt: Dict | null;
  try {
    const parsedSettings = settingsPath ? readJsonText(settingsPath) : null;
    if (settingsPath && !isObject(parsedSettings)) throw new InputError(`--settings is not a JSON object: ${settingsPath}`);
    const flags = args.deploy_flags ? { ...deployScope.deployFlagDefaults(), ...deployFlagsOf(JSON.parse(String(args.deploy_flags))) } : null;
    result = verifyOnly ? await verify(verifyOnly) : await packageBundle(out as string, datasets.length ? datasets : null, {
      includeDisabled: Boolean(args.include_disabled), settings: parsedSettings as Dict | null, flags,
      theme: args.theme as string | null, pages: args.pages as string | null, pairs: args.pairs as string | null, cards: args.cards as string | null,
      plugins: (args.plugins as string[] | null)?.length ? args.plugins as string[] : null,
    });
    receipt = reportPath ? artifactReceipt(outDir, result) : null;
  } catch (error) {
    result = { ok: false, violations: [errorText(error)], file_count: 0 };
    receipt = { format: 'monolith-builder-verification-v1', verification: result };
  }
  if (reportPath) {
    try { writeJson(reportPath, receipt); } catch (error) {
      result = { ...result, ok: false, violations: [...((result.violations as unknown[] | undefined) ?? []), `cannot write verification receipt: ${errorText(error)}`] };
    }
  }
  printReport(result);
  return result.ok ? 0 : 1;
}

runCli(import.meta.url, main);

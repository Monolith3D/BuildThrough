import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readSceneTransport, writeSceneTransport } from './scene_transport.ts';
import { BUILDER_ROOT, builderImport, builderThreeUrl, loadCore } from './studio_checkout.ts';
import { compareCodePoints, isFilled as truthy, jsonEquals as pyEq, numberValueOf as num, show } from '../json_value.ts';
import { toFixedHalfEven as formatFixed } from '../rounding.ts';
import { foldCase as casefold } from '../text.ts';
import { InputError as ValueError, OperationError as RuntimeError } from '../errors.ts';
import { isInside as isRelativeTo, resolvePath, sha256File } from '../files.ts';
import { readGlbChunks } from '../glb.ts';
import { at, got, nonNull, numAt, present } from '../checked.ts';
import {
  ArgumentTypeError, CameraFrame, DEFAULT_ASPECT, DEFAULT_ASPECT_LABEL, FAR, FIT_MARGIN, FOV_DEGREES, ISO,
  MESH_OCCLUSION_CONFIRM, MESH_RAY_EPS_MM, MESH_RAY_SAMPLE_FLOOR, NEAR, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V,
  aggregateMetrics, bboxCorners, boundsOfPoints, cornerDepths, dot, inFrameShare, jsonVec, norm, parseAspect, projectPoints, projectedMetrics,
  radians, rayForFrame, rayTriangleDistance, rectArea, rectUnionArea, referenceFovDegrees, round, sub, toRect, transformPoint, unionRect,
  type Float, type Mat4, type Rect, type Triangle, type Vec3,
} from './camera_frame.ts';
import { frameCoverage, meshHiddenShare, meshTree, type PlacedMesh } from './mesh_visibility.ts';
import { alongDegrees, benchUp, facingOf, flatPart, travelOf } from './propose_cameras.ts';
import type { GizmoFace } from '../../core/gizmo-views.ts';
import { EXAMPLE_LIMIT, STEP_LIMIT, FullOutputError, bounded, ephemeralRunDir, exampleOf, fullOutputCap, fullOutputNote, fullOutputPath, writeCappedOutput } from '../check_output.ts';
import { configurePlugins } from '../plugins.ts';
import { ensureNodePluginsLoaded, legacyPluginsEnabled } from '../plugin_runtime.ts';
import { builderFile, folderName, projectModelBase, sourceFile, standardComponentsRoot } from '../project_files.ts';

const { CliParser } = await builderImport<typeof import('../cli_args.ts')>('server/cli_args.ts');
const { deepCopy, dumpChunks, dumps, parse, toFloat, isNumber, numberValue } = await builderImport<typeof import('../storage_json.ts')>('server/storage_json.ts');

export {
  ArgumentTypeError, CameraFrame, DEFAULT_ASPECT, DEFAULT_ASPECT_LABEL, FIT_MARGIN, FOV_DEGREES, ISO, MESH_OCCLUSION_CONFIRM, NEAR,
  REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V, aggregateMetrics, bboxCorners, inFrameShare, parseAspect,
  projectPoints, projectedMetrics, rayForFrame, rayTriangleDistance, referenceFovDegrees, round, sha256File, transformPoint,
};
export type { Triangle };

type Json = Record<string, unknown>;
type OcclusionResult = { boxTested: boolean; boxSuspect: boolean; boxCoverageFraction: Float | null; occlusionTested: boolean; meshConfirmed: boolean; validRaySamples: number; occludedRaySamples: number; meshOcclusionFraction: Float | null; hiddenBy?: { occurrence: string; name: string; rays: number }[] };
type CameraProvenance = { sources: Record<string, string>; tools: Record<string, string>; modules: Json[]; project: string | null; nodeVersion?: unknown };
type StageReport = { stageId: string; stageLabel: string; findingCounts: Record<string, number>; steps: Json[] };
export type CameraReport = {
  format: string; configurations: unknown; coverage: Json[]; reuse: unknown; provenance: CameraProvenance;
  source: { dataset: string | null; sequence: string; sequenceRevision: number; manifest: string; runtime: string; glbSha256: string };
  cameraContract: { projection: 'perspective'; fovDegrees: Float; near: Float; far: Float; aspect: Float; aspectLabel: string; fitMargin: Float; isoDirectionTargetToCamera: Float[]; savedZoomMapping: string; fitSamples: string; referenceFrameAspect: Float; referenceFovDegrees: Float; viewportFovDegrees: Float };
  thresholds: { legibilityFloor: Float | null; outOfFrameInFrameFraction: Float; fullyOutInFrameFraction: Float; centerOffset: Float; boxCoverageSuspect: Float; meshOcclusionConfirm: Float; mirrorDivergence: Float; focusCutInFrameFraction: Float; minFrameMm?: Float; allowTight?: string[]; minFrameScope?: string };
  calibration: Record<string, unknown>; validationResiduals: Json[];
  summary: { stages: number; steps: number; configuredCases: number; configurationStepCount: number; findings: number; findingCounts: Record<string, number>; frameFloorSkipped?: Record<string, number> };
  findings: Json[]; stages: StageReport[];
};
type DescribedState = { parts: Json[]; onScreen: number; cutByFrameEdge: number; occlusion: Json[]; occludedUnits: Json[]; occlusionUntested: number; focusPartsOnScreen: boolean; focusVisible: boolean; nearestShownPart: { occurrence: unknown; name: unknown; depthMm: unknown } | null };
export type DescribedCase = Json & { format: string; partsMoving: unknown; camera: Json; framedSubjects: { members: unknown; groups: Json[]; states: Record<'start' | 'finish', Json & DescribedState> }; upDirection: Float[]; productUpright: boolean; declaredGround: Json | null; states: Record<'start' | 'finish', DescribedState> };
export interface AnalyzerOptions {
  aspect?: number;
  smartObjectsPath?: string | null;
  builderRoot?: string;
  config?: Record<string, string> | null;
  verifyNativeFit?: boolean;
  timeout?: number;
  aspectLabel?: string | null;
  project?: string | null
}
export type FocusPart = { occurrence: string; name: string; inFrameFraction: Float; boxInFrameFraction: Float; screenBox: Float[] | null; measuredOn: 'mesh vertices' | 'bounding box' };

const BOUNDARIES = ['start', 'finish'] as const;
const GIZMO_FACES = new Set<GizmoFace>(['TOP', 'BOTTOM', 'FRONT', 'BACK', 'LEFT', 'RIGHT']);
export const FORMAT = 'monolith-studio-camera-frame-v2';
export const VERDICT_FORMAT = 'monolith-studio-camera-frame-verdict-v1';
export const FOCUS_CUT_FRACTION = 0.98;
export const MIRROR_DIVERGENCE_TOLERANCE = 0.03;
export const OCC_PREFIX = 'occ|';
const OUT_OF_FRAME_FRACTION = 0.50;
const FULLY_OUT_FRACTION = 0.05;
const CENTER_OFFSET_LIMIT = 0.35;
const BOX_COVERAGE_SUSPECT = 0.98;
const BELT_PREFIX = 'belt|';
const LEGACY_CALIBRATION_STAGES: readonly string[] = ['stage_front-idlers-2wd'];
const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const SELF = import.meta.filename;
const RECORDER = path.join(import.meta.dirname, 'studio_module_recorder.ts');
const SMART_OBJECTS_FILE = folderName('smartObjects');
export const BUILDER_REPO = process.env.MONOLITH_STUDIO_ROOT ? resolvePath(process.env.MONOLITH_STUDIO_ROOT) : BUILDER_ROOT;

const sortedStr = (values: Iterable<string>): string[] => [...values].sort(compareCodePoints);
const stripOcc = (key: string): string => (key.startsWith(OCC_PREFIX) ? key.slice(OCC_PREFIX.length) : key);
const F = (value: number): Float => toFloat(value);
const stepKeyOf = (step: Json): string => String(step.key || step._k || step.id || '').trim();
const readJson = (file: string): unknown => parse(fs.readFileSync(file, 'utf8'));
const memo = <K, V>(map: Map<K, V>, key: K, make: () => V): V => {
  let v = map.get(key);
  if (v === undefined) map.set(key, v = make());
  return v;
};
const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => { memo(map, key, () => []).push(value); };
const verifyHashes = (entries: Iterable<readonly [string, string]>, message: string): void => {
  for (const [file, sha] of entries) if (sha256File(file) !== sha) throw new RuntimeError(message + file);
};
const positiveNumber = (v: unknown): number | null => {
  if (typeof v !== 'number' && !isNumber(v)) return null;
  const p = numberValue(v);
  return Number.isFinite(p) && p > 0 ? p : null;
};
const nonEmptyString = (v: unknown): string | null => typeof v === 'string' && v.trim() ? v.trim() : null;
const recordOf = (v: unknown): Json | null => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Json : null;
const asRecord = (v: unknown): Json => recordOf(v) ?? {};
const asList = <T = unknown>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);
const str = (v: unknown): string => (v === null ? 'null' : v === undefined ? 'undefined' : String(v));

export class DatasetResolutionError extends RuntimeError {}
type RegistryModule = typeof import('../../pipeline/dataset_registry.ts');
async function loadDatasetRegistry(builderRoot: string): Promise<RegistryModule> {
  const modulePath = path.join(resolvePath(builderRoot), 'pipeline', 'dataset_registry.ts');
  if (!fs.existsSync(modulePath)) throw new DatasetResolutionError(`Builder checkout has no dataset registry module: ${modulePath}`);
  return import(pathToFileURL(modulePath).href) as Promise<RegistryModule>;
}
export async function listDatasetIds(builderRoot: string | null = null): Promise<string[]> {
  const registry = await loadDatasetRegistry(builderRoot ?? BUILDER_REPO);
  try {
    return registry.datasetIds();
  } catch (error) {
    if (error instanceof registry.DatasetRegistryError) throw new DatasetResolutionError(`dataset registry is invalid: ${error.message}`);
    throw error;
  }
}

export class DatasetInputs {
  readonly id: string | null; readonly label: string; readonly builderRoot: string; readonly sequence: string; readonly manifest: string;
  readonly glb: string; readonly bboxIndex: string; readonly decision: string | null; readonly smartObjects: string; readonly project: string | null;
  constructor(f: { id: string | null; label: string; builderRoot: string; sequence: string; manifest: string; glb: string; bboxIndex: string; decision: string | null; smartObjects: string; project?: string | null }) {
    this.id = f.id;
    this.label = f.label;
    this.builderRoot = f.builderRoot;
    this.sequence = f.sequence;
    this.manifest = f.manifest;
    this.glb = f.glb;
    this.bboxIndex = f.bboxIndex;
    this.decision = f.decision;
    this.smartObjects = f.smartObjects;
    this.project = f.project ?? null;
  }
  withOverrides(o: { sequence?: string | null; manifest?: string | null; glb?: string | null; bboxIndex?: string | null; decision?: string | null; smartObjects?: string | null } = {}): DatasetInputs {
    const pick = (v: string | null | undefined, fallback: string): string => (v ? resolvePath(v) : fallback);
    return new DatasetInputs({ id: this.id, label: this.label, builderRoot: this.builderRoot, project: this.project, sequence: pick(o.sequence, this.sequence), manifest: pick(o.manifest, this.manifest), glb: pick(o.glb, this.glb), bboxIndex: pick(o.bboxIndex, this.bboxIndex), decision: o.decision ? resolvePath(o.decision) : this.decision, smartObjects: pick(o.smartObjects, this.smartObjects) });
  }
}

export async function resolveDatasetPaths(datasetId: string, builderRoot: string | null = null): Promise<DatasetInputs> {
  const root = resolvePath(builderRoot ?? BUILDER_REPO);
  const registry = await loadDatasetRegistry(root);
  let table: Awaited<ReturnType<RegistryModule['loadRegistry']>> | null = null;
  let paths: InstanceType<RegistryModule['DatasetPaths']>;
  try {
    table = registry.loadRegistry();
    paths = registry.paths(String(datasetId), table);
  }
  catch (error) {
    if (!(error instanceof registry.DatasetRegistryError)) throw error;
    throw new DatasetResolutionError(`${error.message}; registered datasets: ${table ? sortedStr(Object.keys(table.datasets)).join(', ') : '(registry unreadable)'}`);
  }
  const row = paths.row;
  return new DatasetInputs({ id: paths.id, project: typeof row.project === 'string' && row.project ? row.project : paths.id, label: typeof row.label === 'string' && row.label ? row.label : paths.id, builderRoot: root, sequence: registry.datasetDocument(root, paths.id, 'sequence'), manifest: paths.manifest, glb: paths.glb, bboxIndex: path.join(paths.derivedDir, folderName('boundingBoxes')), decision: paths.matrix, smartObjects: path.join(paths.root, SMART_OBJECTS_FILE) });
}

type BackendOptions = { input: string; cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number };
export const cameraHooks = {
  runBackend: (command: string[], options: BackendOptions): { status: number | null; stderr: string } => {
    const run = spawnSync(at(command, 0), command.slice(1), { input: options.input, cwd: options.cwd, env: options.env, timeout: options.timeoutMs, encoding: 'utf8', maxBuffer: 1 << 28 });
    return { status: run.error ? 1 : run.status, stderr: run.error ? String(run.error.message) : run.stderr };
  },
  runBackendAsync: (command: string[], options: BackendOptions): Promise<{ status: number | null; stderr: string }> => new Promise(resolve => {
    const child = spawn(at(command, 0), command.slice(1), { cwd: options.cwd, env: options.env, timeout: options.timeoutMs });
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.stdout.resume();
    child.once('error', error => resolve({ status: 1, stderr: error.message }));
    child.once('close', code => resolve({ status: code ?? 1, stderr }));
    child.stdin.end(options.input);
  }),
};
type BackendRun = { command: string[]; options: BackendOptions; keys: Set<string>; temp: string; output: string; modules: string; before: Record<string, string>; owned: Record<string, string> };
type Selected = [string, number];
type CalibrationTarget = { mode: 'floor'; floor: number; stageId: null; source: 'explicit' | 'metadata' } | { mode: 'stage'; floor: null; stageId: string; source: 'explicit' | 'metadata' | 'stage-hook' } | { mode: 'none'; floor: null; stageId: null; source: null };

function subtractIds(source: readonly number[], remove: readonly number[]): { kept: number[]; unmatched: boolean } {
  const left = new Map<number, number>();
  for (const id of remove) left.set(id, (left.get(id) ?? 0) + 1);
  return {
    kept: source.filter(id => {
      const n = left.get(id) ?? 0;
      if (!n) return true;
      left.set(id, n - 1);
      return false;
    }), unmatched: [...left.values()].some(n => n > 0)
  };
}
export const captureSceneDelta = (base: readonly number[], sample: readonly number[]): { remove: number[]; add: number[] } => ({ remove: subtractIds(base, sample).kept, add: subtractIds(sample, base).kept });

function checkedScene(value: unknown, count: number): number[] {
  const ids = Array.isArray(value) && value.every(isNumber) ? value.map(numberValue) : null;
  if (!ids || !ids.every(id => Number.isSafeInteger(id) && id >= 0 && id < count)) throw new ValueError('Invalid native motion-boundary state reference');
  return ids;
}
export function applySceneDelta(base: readonly number[], raw: unknown, count: number): number[] {
  const source = checkedScene(base, count), delta = recordOf(raw);
  if (!delta) throw new ValueError('Invalid native motion-boundary scene delta');
  const { kept, unmatched } = subtractIds(source, checkedScene(delta.remove, count));
  if (unmatched) throw new ValueError('Native motion-boundary delta removes a state absent from the scene');
  return [...kept, ...checkedScene(delta.add, count)];
}
function numericPair(value: unknown): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new ValueError('Invalid captured Builder motion window');
  const [a, b] = value as unknown[];
  if (!isNumber(a) || !isNumber(b)) throw new ValueError('Invalid native motion-window numbers');
  return [numberValue(a), numberValue(b)];
}
function motionWindow(group: Json): { raw: Json; span: number; win: [number, number]; fractions: [number, number] } | undefined {
  if (group.motionBoundaries === undefined) return undefined;
  const raw = recordOf(group.motionBoundaries);
  if (!raw) throw new ValueError('Invalid captured Builder motion window');
  if (!isNumber(raw.spanMs)) throw new ValueError('Invalid native motion-window numbers');
  const span = numberValue(raw.spanMs);
  const win = numericPair(raw.windowMs);
  const fractions = numericPair(raw.fractions);
  if (!Number.isFinite(span) || span <= 0 || ![...win, ...fractions].every(Number.isFinite) || fractions.some(v => v < 0 || v > 1) || win[0] < 0 || win[1] < win[0] || win[1] > span || fractions.some((v, i) => Math.abs(v - at(win, i) / span) > 1e-9)) throw new ValueError('Captured motion window disagrees with its native playback span');
  return { raw, span, win, fractions };
}
function cadRoot(item: Json): { vector: (v: Vec3) => Vec3; point: (p: Vec3) => Vec3 } | null {
  const root = item.cadRootWorld as number[] | undefined;
  if (!root) return null;
  const vector = (v: Vec3): Vec3 => [0, 4, 8].map(i => numAt(root, i) * v[0] + numAt(root, i + 1) * v[1] + numAt(root, i + 2) * v[2]) as Vec3;
  return { vector, point: p => vector(sub(p, [numAt(root, 12), numAt(root, 13), numAt(root, 14)])) };
}
export function motionBoundaryScene(item: Json, group: Json, boundary: 'start' | 'finish', count: number): number[] {
  const window = motionWindow(group);
  if (!window) return checkedScene(item[boundary], count);
  const t = window.fractions[boundary === 'start' ? 0 : 1];
  const initial = checkedScene(item.start, count);
  const delta = window.raw[boundary];
  const endpoint = t === 0 ? initial : t === 1 ? checkedScene(item.finish, count) : undefined;
  if (endpoint) {
    if (delta !== undefined) {
      const res = captureSceneDelta(endpoint, applySceneDelta(initial, delta, count));
      if (res.remove.length || res.add.length) throw new ValueError('Captured motion boundary disagrees with its whole-step endpoint');
    }
    return endpoint;
  }
  if (delta === undefined) throw new ValueError('Native intermediate motion-boundary evidence is missing');
  return applySceneDelta(initial, delta, count);
}

export class CameraAnalyzer {
  readonly sequencePath: string; readonly manifestPath: string; readonly glbPath: string; readonly bboxIndexPath: string | null;
  readonly decisionPath: string; readonly smartObjectsPath: string | null; readonly builderRoot: string; datasetId: string | null = null;
  readonly project: string | null; readonly aspect: number; readonly aspectLabel: string; readonly config: Record<string, string>;
  readonly verifyNativeFit: boolean; readonly timeout: number; readonly sequenceDocument: Json; readonly sequence: Json;
  readonly steps: Json[]; readonly stepIndex: Map<string, number>; readonly stages: Json;
  dataset: Json | null = null; provenance: CameraProvenance = { sources: {}, tools: {}, modules: [], project: null };
  sourceHash = ''; parts: Map<string, Json> = new Map(); preparedKeys: Set<string> = new Set();
  private readonly basicCache = new Map<string, Json>(); private readonly geometryCache = new Map<number, Vec3[]>();
  private readonly boundsCache = new Map<string, [Vec3, Vec3] | null>(); private readonly verticesCache = new Map<number, Vec3[]>();
  private readonly meshBoxCache = new Map<string, Rect | null>(); private readonly projectionCache = new Map<string, Vec3[]>();
  private readonly occlusionCache = new Map<string, OcclusionResult>(); private defaultCalibrationCache: CalibrationTarget | undefined;

  static async forDataset(datasetId: string, options: AnalyzerOptions & { overrides?: Parameters<DatasetInputs['withOverrides']>[0] } = {}): Promise<CameraAnalyzer> {
    const inputs = await resolveDatasetPaths(datasetId, options.builderRoot ?? null);
    return CameraAnalyzer.fromInputs(options.overrides ? inputs.withOverrides(options.overrides) : inputs, options);
  }
  static fromInputs(inputs: DatasetInputs, options: AnalyzerOptions = {}): CameraAnalyzer {
    const analyzer = new CameraAnalyzer(inputs.sequence, inputs.manifest, inputs.glb, inputs.bboxIndex, inputs.decision, { ...options, smartObjectsPath: inputs.smartObjects, builderRoot: inputs.builderRoot, project: inputs.project });
    analyzer.datasetId = inputs.id;
    return analyzer;
  }

  constructor(sequencePath: string, manifestPath: string, glbPath: string, bboxIndexPath: string | null = null, decisionPath: string | null = null, options: AnalyzerOptions = {}) {
    if (decisionPath === null) throw new ValueError('decision matrix path is required (a dataset without a matrix cannot gate configurations)');
    this.sequencePath = resolvePath(sequencePath);
    this.manifestPath = resolvePath(manifestPath);
    this.glbPath = resolvePath(glbPath);
    this.bboxIndexPath = bboxIndexPath ? resolvePath(bboxIndexPath) : null;
    this.decisionPath = resolvePath(decisionPath);
    this.smartObjectsPath = options.smartObjectsPath ? resolvePath(options.smartObjectsPath) : null;
    this.builderRoot = resolvePath(options.builderRoot ?? BUILDER_REPO);
    this.project = options.project ?? null;
    this.aspect = options.aspect ?? DEFAULT_ASPECT;
    if (!Number.isFinite(this.aspect) || !(this.aspect >= 0.3 && this.aspect <= 8)) throw new ValueError('Aspect must be finite and between 0.3 and 8');
    this.aspectLabel = options.aspectLabel ? String(options.aspectLabel) : formatFixed(this.aspect, 6);
    this.config = options.config ?? {};
    this.verifyNativeFit = options.verifyNativeFit ?? false;
    this.timeout = options.timeout ?? 1800;
    this.sequenceDocument = asRecord(readJson(this.sequencePath));
    this.sequence = recordOf(this.sequenceDocument.seq) ?? this.sequenceDocument;
    this.steps = [...asList<Json>(this.sequence.steps)];
    this.stepIndex = new Map(this.steps.map((s, i) => [stepKeyOf(s), i]));
    this.stages = { ...asRecord(this.sequence.stageTimelines) };
  }

  private segmentsOf(stageId: string): Json[] { return asList<Json>(recordOf(this.stages[stageId])?.segments); }
  private tryResolveStage(value: string): string | null {
    if (Object.hasOwn(this.stages, value)) return value;
    const matches = Object.entries(this.stages).filter(([, s]) => {
      const l = recordOf(s)?.['label'];
      return typeof l === 'string' && casefold(l) === casefold(value);
    }).map(([k]) => k);
    return matches.length === 1 ? at(matches, 0) : null;
  }

  resolveCalibrationTarget(options: { legibilityFloor?: number | null; legibilityStage?: string | null } = {}): CalibrationTarget {
    if (options.legibilityFloor != null) {
      const floor = num(options.legibilityFloor);
      if (!Number.isFinite(floor) || !(floor > 0)) throw new ValueError('--legibility-floor must be a positive number');
      return { mode: 'floor', floor, stageId: null, source: 'explicit' };
    }
    const explicitStage = nonEmptyString(options.legibilityStage);
    if (explicitStage !== null) return { mode: 'stage', floor: null, stageId: this.resolveStage(explicitStage), source: 'explicit' };
    if (this.defaultCalibrationCache !== undefined) return this.defaultCalibrationCache;
    let manifest: Json | null = null;
    if (fs.existsSync(this.manifestPath)) try {
      manifest = recordOf(readJson(this.manifestPath));
    } catch {
      manifest = null;
    }
    for (const doc of [recordOf(this.sequenceDocument), recordOf(this.sequence), manifest]) {
      const cal = recordOf(doc?.['calibration']);
      const floor = positiveNumber(doc?.['legibilityFloor']) ?? positiveNumber(cal?.['legibilityFloor']);
      if (floor !== null) return this.defaultCalibrationCache = { mode: 'floor', floor, stageId: null, source: 'metadata' };
      const rawStage = nonEmptyString(doc?.['legibilityStage']) ?? nonEmptyString(cal?.['stageId']) ?? nonEmptyString(cal?.['legibilityStage']);
      const stageId = rawStage !== null ? this.tryResolveStage(rawStage) : null;
      if (stageId !== null) return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'metadata' };
    }
    const stageOrder = asList(recordOf(this.sequence)?.['stageOrder']).filter((id): id is string => typeof id === 'string');
    for (const stageId of [...new Set([...stageOrder, ...Object.keys(this.stages)])].filter(id => Object.hasOwn(this.stages, id))) {
      const stage = recordOf(this.stages[stageId]);
      if (stage?.['legibilityCalibration'] === true || stage?.['calibrationReference'] === true || recordOf(stage?.['calibration'])?.['legibility'] === true) return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'stage-hook' };
    }
    for (const stageId of LEGACY_CALIBRATION_STAGES) if (Object.hasOwn(this.stages, stageId) && this.segmentsOf(stageId).length > 0) return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'stage-hook' };
    return this.defaultCalibrationCache = { mode: 'none', floor: null, stageId: null, source: null };
  }

  prepare(selected: Selected[], options: { calibrationStage?: string | null; skipCalibration?: boolean } = {}): void {
    const run = this.backendRun(selected, options);
    if (run) this.adopt(run, cameraHooks.runBackend(run.command, run.options));
  }
  async prepareAsync(selected: Selected[], options: { calibrationStage?: string | null; skipCalibration?: boolean } = {}): Promise<void> {
    const run = this.backendRun(selected, options);
    if (run) this.adopt(run, await cameraHooks.runBackendAsync(run.command, run.options));
  }

  private backendRun(selected: Selected[], options: { calibrationStage?: string | null; skipCalibration?: boolean } = {}): BackendRun | null {
    const keys = new Set<string>(selected.map(([stage, index]) => str(at(this.segmentsOf(stage), index).stepKey)));
    if (options.skipCalibration !== true) {
      const calStage = options.calibrationStage !== undefined ? options.calibrationStage : (() => {
        const t = this.resolveCalibrationTarget();
        return t.mode === 'stage' ? t.stageId : null;
      })();
      if (calStage !== null && Object.hasOwn(this.stages, calStage)) for (const segment of this.segmentsOf(calStage)) keys.add(str(segment.stepKey));
    }
    for (const step of this.steps) {
      const link = asRecord(step.orientationLink);
      if (typeof step.key === 'string' && keys.has(step.key) && link.transform === 'mirror-yz') keys.add(str(link.stepKey));
    }
    if (this.dataset !== null) {
      if ([...keys].every(key => this.preparedKeys.has(key))) {
        this.verifyPreparedSources();
        return null;
      }
      for (const key of this.preparedKeys) keys.add(key);
    }
    const smart = this.smartObjectsPath && fs.existsSync(this.smartObjectsPath) ? this.smartObjectsPath : null;
    const paths = [this.sequencePath, this.manifestPath, this.decisionPath, this.glbPath, ...(smart ? [smart] : []), ...(this.datasetId ? [builderFile(this.builderRoot, 'registry')] : [])];
    const before = Object.fromEntries(paths.map(file => [file, sha256File(file)]));
    const current = readJson(this.sequencePath);
    if (!pyEq(current, this.sequenceDocument)) throw new RuntimeError('Sequence changed after analyzer creation');
    const owned = Object.fromEntries([SELF, RECORDER].map(file => [file, sha256File(file)]));
    const temp = ephemeralRunDir('camera-frames-transport');
    const output = path.join(temp, 'scene.json');
    const modules = path.join(temp, 'modules.jsonl');
    const matrix = readJson(this.decisionPath);
    for (const [key, value] of Object.entries(this.config)) {
      const axis = asList<Json>(asRecord(matrix).axes).find(item => item.id === key);
      if (!axis || !asList<Json>(axis.values).some(item => item.code === value)) throw new ValueError('Unknown configuration filter: ' + key + '=' + value);
    }
    const payload: Json = { builderRoot: this.builderRoot, project: this.project, sequence: current, manifest: readJson(this.manifestPath), matrix, geometryPath: this.glbPath, aspect: this.aspect, config: this.config, stepKeys: sortedStr(keys), verifyNativeFit: this.verifyNativeFit, smartObjects: smart ? readJson(smart) : null, output, outputCap: fullOutputCap(null) };
    const env = { ...process.env, MONOLITH_STUDIO_ROOT: this.builderRoot, STUDIO_AUTHORING_MODULE_MANIFEST: modules, STUDIO_AUTHORING_ROOT: this.builderRoot };
    return { command: [process.execPath, '--no-warnings', '--import', pathToFileURL(RECORDER).href, SELF, '--backend'], options: { input: dumps(payload), cwd: this.builderRoot, env, timeoutMs: this.timeout * 1000 }, keys, temp, output, modules, before, owned };
  }

  private adopt(run: BackendRun, result: { status: number | null; stderr: string }): void {
    const { keys, before, owned } = run;
    let dataset: Json, loaded: Json[];
    try {
      if (result.status) throw new RuntimeError(result.stderr.slice(-4000));
      dataset = readSceneTransport(run.output);
      loaded = fs.readFileSync(run.modules, 'utf8').split(/\r?\n/).filter(Boolean).map(line => asRecord(parse(line)));
    } finally { fs.rmSync(run.temp, { recursive: true, force: true }); }
    const dataSources = Object.fromEntries(asList<Json>(dataset.dataSources).map(r => [str(r.path), str(r.sha256)]));
    verifyHashes(loaded.map(r => [str(r.path), str(r.sha256)] as const), 'Runtime changed during camera review: ');
    verifyHashes(Object.entries({ ...before, ...owned, ...dataSources }), 'Source changed during camera review: ');
    this.provenance = { sources: { ...before, ...dataSources }, tools: owned, modules: loaded, project: this.project, nodeVersion: dataset.nodeVersion };
    this.sourceHash = present(before[this.glbPath], 'geometry source hash');
    this.dataset = dataset;
    this.preparedKeys = keys;
    this.parts = new Map(asList<Json>(dataset.inventory).map(row => [stripOcc(str(row.key)), row]));
    for (const state of asList<Json>(dataset.states)) {
      const k = stripOcc(str(state.occurrence));
      if (!this.parts.has(k)) this.parts.set(k, { key: state.occurrence, name: state.occurrence });
    }
    for (const cache of [this.basicCache, this.geometryCache, this.boundsCache, this.projectionCache, this.occlusionCache, this.verticesCache, this.meshBoxCache]) cache.clear();
  }

  private verifyPreparedSources(): void {
    verifyHashes(Object.entries({ ...this.provenance.sources, ...this.provenance.tools, ...Object.fromEntries(this.provenance.modules.map(r => [str(r.path), str(r.sha256)])) }), 'Source changed after camera preparation: ');
  }
  get data(): Json {
    if (this.dataset === null) throw new RuntimeError('camera review has not been prepared');
    return this.dataset;
  }

  camera(frameId: number): CameraFrame {
    const frame = at(this.data.frames as Json[], frameId);
    const m = (frame.matrixWorld as unknown[]).map(num);
    const p = (frame.projectionMatrix as unknown[]).map(num);
    const target = (frame.target as unknown[]).map(num) as Vec3;
    const position = (frame.position as unknown[]).map(num) as Vec3;
    return new CameraFrame({ target, position, right: [numAt(m, 0), numAt(m, 1), numAt(m, 2)], up: [numAt(m, 4), numAt(m, 5), numAt(m, 6)], outward: [numAt(m, 8), numAt(m, 9), numAt(m, 10)], aspect: num(frame.aspect), fovDegrees: frame.fov as Float, tanVertical: 1 / numAt(p, 5), tanHorizontal: 1 / numAt(p, 0), distance: norm(sub(position, target)), zoom: num(frame.zoom), margin: num(frame.margin), orthographic: frame.orthographic === true, ...(frame.near != null ? { near: num(frame.near) } : {}) });
  }

  private geometry(geometryId: number): Vec3[] {
    return memo(this.geometryCache, geometryId, () => bboxCorners((at(this.data.geometries as Json[], geometryId).bounds as unknown[][]).map(row => row.map(num))));
  }
  private stateMatrix(record: Json): Mat4 { return (record.matrix as unknown[]).map(num); }
  private worldCorners(record: Json): Vec3[] {
    const m = this.stateMatrix(record);
    return this.geometry(num(record.geometry)).map(c => transformPoint(c, m));
  }
  private unitSolids(scene: readonly number[], members: ReadonlySet<string>): Map<string, Vec3[][]> {
    const out = new Map<string, Vec3[][]>();
    for (const sid of scene) {
      const r = at(this.data.states as Json[], sid);
      const k = stripOcc(String(r.occurrence));
      if (members.has(k)) pushTo(out, k, this.worldCorners(r));
    }
    return out;
  }
  private focusBox(frameId: number): Json | null {
    const states = asList(at(this.data.frames as Json[], frameId).fitStates);
    const bounds = boundsOfPoints(states.flatMap(sid => this.worldCorners(at(this.data.states as Json[], num(sid)))));
    if (!bounds) return null;
    const size = sub(bounds[1], bounds[0]);
    return { focusStates: states.length, focusBoxMm: { dx: round(size[0]), dy: round(size[1]), dz: round(size[2]) }, focusExtentMm: round(Math.max(...size)) };
  }
  private stateRecords(stateIds: unknown[], frameId: number): Json[] {
    const camera = this.camera(frameId), byOcc = new Map<string, Vec3[][]>();
    for (const raw of stateIds) {
      const sid = num(raw);
      const s = at(this.data.states as Json[], sid);
      pushTo(byOcc, String(s.occurrence), memo(this.projectionCache, `${sid},${frameId}`, () => projectPoints(this.worldCorners(s), camera)));
    }
    const records: Json[] = [...byOcc].map(([key, points]) => {
      const proj = points.flat();
      const part = got(this.parts, stripOcc(key));
      return { occurrence: key, name: truthy(part.name) ? part.name : key, cornersNormalized: proj.map(row => row.map(F)), ...projectedMetrics(proj) };
    });
    const ranks = new Map(records.filter(r => r.depth != null).sort((a, b) => num(a.depth) - num(b.depth)).map((r, i) => [str(r.occurrence), i + 1]));
    for (const row of records) row.depthRank = ranks.get(str(row.occurrence)) ?? null;
    return records;
  }
  private vertices(geometryId: number): Vec3[] {
    return memo(this.verticesCache, geometryId, () => {
      const pos = asList(at(this.data.geometries as Json[], geometryId).positions);
      const out: Vec3[] = [];
      for (let i = 0; i + 2 < pos.length; i += 3) out.push([num(pos[i]), num(pos[i + 1]), num(pos[i + 2])]);
      return out;
    });
  }
  private meshScreenBox(sid: number, frameId: number): Rect | null | undefined {
    const token = `${sid},${frameId}`;
    if (this.meshBoxCache.has(token)) return this.meshBoxCache.get(token);
    const state = at(this.data.states as Json[], sid);
    const vertices = this.vertices(num(state.geometry));
    if (!vertices.length) return undefined;
    const matrix = this.stateMatrix(state);
    let rect: Rect | null = null;
    for (const [x, y, d] of projectPoints(vertices.map(v => transformPoint(v, matrix)), this.camera(frameId))) {
      if (Number.isFinite(x) && Number.isFinite(y) && d > NEAR) rect = rect === null ? [x, y, x, y] : [Math.min(rect[0], x), Math.min(rect[1], y), Math.max(rect[2], x), Math.max(rect[3], y)];
    }
    this.meshBoxCache.set(token, rect);
    return rect;
  }
  private fitStateSet(caseId: number): { item: Json; frame: number; fit: Set<number> } {
    const item = at(this.data.cases as Json[], caseId), frame = num(item.frame);
    return { item, frame, fit: new Set(asList(at(this.data.frames as Json[], frame).fitStates).map(num)) };
  }
  focusParts(caseId: number): Record<'start' | 'finish', FocusPart[]> {
    const { item, frame, fit } = this.fitStateSet(caseId);
    const describe = (stateIds: unknown[]): FocusPart[] => {
      const byOcc = new Map<string, number[]>();
      for (const raw of stateIds) {
        const sid = num(raw);
        if (fit.has(sid)) pushTo(byOcc, String(at(this.data.states as Json[], sid).occurrence), sid);
      }
      return [...byOcc].map(([occurrence, sids]): FocusPart => {
        const record = at(this.stateRecords(sids, frame), 0);
        const name = String(record.name);
        const boxFraction = record.inFrameFraction as Float;
        const boxes = sids.map(sid => this.meshScreenBox(sid, frame));
        if (boxes.some(box => box === undefined)) return { occurrence, name, inFrameFraction: boxFraction, boxInFrameFraction: boxFraction, screenBox: record.screenBox as Float[] | null, measuredOn: 'bounding box' };
        const rect = unionRect(boxes.filter((box): box is Rect => box != null));
        return { occurrence, name, inFrameFraction: round(rect === null ? 0.0 : inFrameShare(rect)), boxInFrameFraction: boxFraction, screenBox: rect ? jsonVec(rect) : null, measuredOn: 'mesh vertices' };
      });
    };
    return { start: describe(item.start as unknown[]), finish: describe(item.finish as unknown[]) };
  }
  focusMetrics(caseId: number): Record<'start' | 'finish', Json> {
    const { item, frame, fit } = this.fitStateSet(caseId);
    const shown = (ids: unknown[]): Json => aggregateMetrics(this.stateRecords(ids.filter(sid => fit.has(num(sid))), frame));
    return { start: shown(item.start as unknown[]), finish: shown(item.finish as unknown[]) };
  }

  private stateIdsFor(occId: string, state: unknown[]): number[] {
    return state.map(num).filter(sid => stripOcc(String(at(this.data.states as Json[], sid).occurrence)) === occId);
  }
  private *displayTriangles(occId: string, state: unknown[]): Generator<Triangle, void> {
    for (const sid of this.stateIdsFor(occId, state)) {
      const record = at(this.data.states as Json[], sid);
      const m = this.stateMatrix(record);
      const g = at(this.data.geometries as Json[], num(record.geometry));
      const pos = (g.positions as unknown[]).map(num);
      const idx = (g.indices as unknown[]).map(num);
      const pt = (i: number): Vec3 => transformPoint([numAt(pos, 3 * i), numAt(pos, 3 * i + 1), numAt(pos, 3 * i + 2)], m);
      for (let i = 0; i + 2 < idx.length; i += 3) yield [pt(numAt(idx, i)), pt(numAt(idx, i + 1)), pt(numAt(idx, i + 2))];
    }
  }

  occlusion(members: Set<string>, metrics: Json, records: Json[], state: unknown[], camera: CameraFrame | null): OcclusionResult {
    const untested: OcclusionResult = { boxTested: false, boxSuspect: false, boxCoverageFraction: null, occlusionTested: false, meshConfirmed: false, validRaySamples: 0, occludedRaySamples: 0, meshOcclusionFraction: null };
    const targetRect = metrics.clippedScreenBox as unknown[] | null | undefined;
    const targetDepth = metrics.depth;
    if (!targetRect || !truthy(targetRect) || targetDepth == null) return { ...untested };
    const far = records.filter(row => members.has(stripOcc(str(row.occurrence)))).map(row => cornerDepths(row, Math.max)).filter(Number.isFinite);
    const targetFar = far.length ? Math.max(...far) : num(targetDepth);
    const candidates = records.filter(row => !members.has(stripOcc(str(row.occurrence))) && truthy(row.clippedScreenBox) && row.depth != null && cornerDepths(row, Math.min) < targetFar - MESH_RAY_EPS_MM);
    const target = toRect(targetRect.map(num));
    const targetArea = rectArea(target);
    const coverage = targetArea > 0 ? rectUnionArea(candidates.map(row => row.clippedScreenBox as unknown[]), target) / targetArea : 0.0;
    const result: OcclusionResult = { ...untested, boxTested: true, boxSuspect: coverage >= BOX_COVERAGE_SUSPECT, boxCoverageFraction: round(coverage) };
    if (!(coverage > 0)) return result;
    if (camera === null) throw new Error('Internal error: the occlusion rays need a camera.');
    const meshes = (id: string): PlacedMesh[] => [{ tree: meshTree([...this.displayTriangles(id, state)]), inverse: IDENTITY }];
    const own = sortedStr([...members].filter(m => this.parts.has(m))).flatMap(meshes);
    const blockers = candidates.map(r => stripOcc(str(r.occurrence)));
    const box = own.flatMap(({ tree }) => tree.root ? [tree.root.bounds] : []);
    const boxes = new Map<string, [Vec3, Vec3]>(box.length ? [['', [[0, 1, 2].map(a => Math.min(...box.map(b => b[a] ?? 0))) as Vec3, [3, 4, 5].map(a => Math.max(...box.map(b => b[a] ?? 0))) as Vec3]]] : []);
    for (const id of blockers) {
      const b = memo(this.boundsCache, `${id}:${this.stateIdsFor(id, state).join(',')}`, () => {
        const tris = this.displayTriangles(id, state);
        return boundsOfPoints(function*() {
          for (const tri of tris) yield* tri;
        }());
      });
      if (b) boxes.set(id, b);
    }
    const measured = meshHiddenShare(camera, '', blockers, { boxes, meshes: key => key === '' ? own : meshes(key) }, undefined, true);
    if (!measured) return result;
    const names = new Map(candidates.map(r => [stripOcc(str(r.occurrence)), { occurrence: str(r.occurrence), name: str(r.name ?? r.occurrence) }]));
    const hiddenBy = Object.entries(measured.by ?? {}).sort(([x, a], [y, b]) => b - a || (x < y ? -1 : 1)).map(([id, rays]) => ({ ...(names.get(id) ?? { occurrence: id, name: id }), rays }));
    return { ...result, occlusionTested: true, meshConfirmed: measured.rays >= MESH_RAY_SAMPLE_FLOOR && measured.share >= MESH_OCCLUSION_CONFIRM, validRaySamples: measured.rays, occludedRaySamples: hiddenBy.reduce((n, r) => n + r.rays, 0), meshOcclusionFraction: round(measured.share), hiddenBy };
  }

  private allMovers(moverGroups: Json[], recordsByState: Record<string, Json[]>): Json {
    const members = new Set(moverGroups.flatMap(g => asList<string>(g.members).map(stripOcc)));
    return { members: sortedStr(members).map(m => (m.startsWith(OCC_PREFIX) || m.startsWith(BELT_PREFIX) || m.startsWith('tmpdup|') ? m : OCC_PREFIX + m)), states: Object.fromEntries(Object.entries(recordsByState).map(([state, records]) => [state, aggregateMetrics(records.filter(r => members.has(stripOcc(str(r.occurrence)))))])) };
  }

  private groupRecords(groups: Json[], item: Json, records: Record<string, Json[]>, withOcclusion: boolean): Json[] {
    const frame = num(item.frame);
    const camera = this.camera(frame);
    const root = cadRoot(item);
    return groups.map(group => {
      const window = motionWindow(group);
      const states: Record<'start' | 'finish', Json> = { start: {}, finish: {} };
      const row: Json = { id: group.id, name: group.name, members: group.members, states, ...(window ? { motionBoundaries: { spanMs: window.span, windowMs: window.win, fractions: window.fractions } } : {}) };
      const members = new Set(asList<string>(group.members).map(stripOcc));
      const boxes = { start: new Map<string, [Vec3, Vec3]>(), finish: new Map<string, [Vec3, Vec3]>() };
      for (const name of BOUNDARIES) {
        const scene = motionBoundaryScene(item, group, name, asList(this.data.states).length);
        const atBoundary = window ? this.stateRecords(scene, frame) : present(records[name], `boundary records ${name}`);
        const selected = atBoundary.filter(r => members.has(stripOcc(str(r.occurrence))));
        const metric = aggregateMetrics(selected);
        const solids = this.unitSolids(scene, members);
        metric.visibleMembers = selected.length;
        metric.frameShare = round(frameCoverage(camera, [...solids.values()].flat()), 4);
        if (root) {
          for (const [key, placed] of solids) {
            const box = boundsOfPoints(placed.flat().map(root.point));
            if (box) boxes[name].set(key, box);
          }
          const flat = flatPart(boxes[name]);
          if (flat) metric.facing = { part: str(this.parts.get(flat.key)?.name ?? flat.key), degrees: round(Math.asin(facingOf(flat.normal, root.vector(camera.outward))) * 180 / Math.PI, 1) };
        }
        if (withOcclusion) metric.occlusion = memo(this.occlusionCache, dumps([scene, frame, sortedStr(members)]), () => this.occlusion(members, metric, atBoundary, scene, camera));
        states[name] = metric;
      }
      const travel = travelOf([...boxes.finish].flatMap(([k, end]) => {
        const begin = boxes.start.get(k);
        return begin ? [[begin, end] as const] : [];
      }));
      if (travel && root) row.alongDeg = round(alongDegrees(root.vector(camera.outward), travel), 1);
      return row;
    });
  }

  analyzeCase(caseId: number, withOcclusion = true): Json {
    return deepCopy(memo(this.basicCache, `${caseId},${withOcclusion}`, () => {
      const item = at(asList<Json>(this.data.cases), caseId);
      const stage = str(item.stageId);
      const key = str(item.stepKey);
      const frame = num(item.frame);
      const records = { start: this.stateRecords(asList(item.start), frame), finish: this.stateRecords(asList(item.finish), frame) };
      const units = this.groupRecords(asList<Json>(item.groups), item, records, withOcclusion);
      const subjects = this.groupRecords(asList<Json>(item.subjects), item, records, withOcclusion);
      return { stageId: stage, stageLabel: asRecord(this.stages[stage]).label ?? stage, stageStep: typeof item.stageStep === 'number' ? item.stageStep : this.segmentsOf(stage).findIndex(s => s.stepKey === key) + 1, stepKey: key, title: item.title, configIds: item.configIds, frameId: item.frame, explicitView: item.explicitView, orientationLink: item.orientationLink, effectiveView: item.view, focus: item.focus, camera: this.camera(frame).toJson(), parts: records, moverGroups: units, subjectGroups: subjects, highlightUnits: [], allMovers: this.allMovers(units, records), allSubjects: this.allMovers(subjects, records), findings: [], ...(this.focusBox(frame) ?? {}) };
    }));
  }

  analyzeStep(stageId: string, localIndex: number): Json {
    this.prepare([[stageId, localIndex]]);
    const key = at(this.segmentsOf(stageId), localIndex).stepKey;
    const rows = asList<Json>(this.data.cases).flatMap((item, index) => (item.stepKey === key ? [this.analyzeCase(index)] : []));
    if (rows.length !== 1) throw new ValueError('Step has ' + String(rows.length) + ' configured cases; use analyze() or restrict --config');
    return at(rows, 0);
  }

  describeCase(caseId: number): DescribedCase {
    const row = this.analyzeCase(caseId, true);
    const physicalGroups = asList<Json>(row.moverGroups);
    const nativeGroups = physicalGroups.filter(g => motionWindow(g)).length;
    const item = at(asList<Json>(this.data.cases), caseId);
    const frame = num(item.frame);
    const camera = this.camera(frame);
    const statesList = asList<Json>(this.data.states);
    const focused = new Set(asList(at(asList<Json>(this.data.frames), frame).fitStates).map(id => str(at(statesList, num(id)).occurrence)));
    const rowParts = asRecord(row.parts);
    const describeState = (name: 'start' | 'finish', groups: Json[], members?: Set<string>): DescribedState => {
      const parts: Json[] = asList<Json>(rowParts[name]).filter(r => !members || members.has(str(r.occurrence))).map(r => ({ occurrence: r.occurrence, name: r.name, screenBox: r.screenBox, clippedScreenBox: r.clippedScreenBox, inFrameFraction: r.inFrameFraction, depth: r.depth, depthRank: r.depthRank, focus: focused.has(str(r.occurrence)) }));
      const onScreen = parts.filter(p => num(p.inFrameFraction) > 0);
      const focus = parts.filter(p => p.focus);
      const occlusion: Json[] = groups.map(g => {
        const w = motionWindow(g);
        const st = asRecord(asRecord(g.states)[name]);
        const facing = recordOf(st.facing);
        return { id: g.id, name: g.name, members: g.members, inFrameFraction: st.inFrameFraction, ...(st.screenAreaFraction !== undefined ? { screenAreaFraction: st.screenAreaFraction } : {}), frameShare: st.frameShare, ...(facing ? { facing } : {}), ...(g.alongDeg !== undefined ? { alongDeg: g.alongDeg as Float } : {}), ...(w ? { motionBoundaryProgress: w.fractions[name === 'start' ? 0 : 1], motionWindowMs: w.win } : {}), ...asRecord(st.occlusion) };
      });
      const hidden = occlusion.filter(u => u.meshConfirmed);
      return {
        parts, onScreen: onScreen.length, cutByFrameEdge: onScreen.filter(p => num(p.inFrameFraction) < 1).length, occlusion, occludedUnits: hidden,
        occlusionUntested: occlusion.filter(u => !truthy(u.occlusionTested) && (!truthy(u.boxTested) || truthy(u.boxSuspect))).length,
        focusPartsOnScreen: focus.length > 0 && focus.every(p => num(p.inFrameFraction) > 0),
        focusVisible: focus.length > 0 && focus.every(p => num(p.inFrameFraction) > 0 && !hidden.some(u => asList(u.members).includes(p.occurrence))),
        nearestShownPart: [...parts].filter(p => p.depth != null).sort((a, b) => num(a.depth) - num(b.depth)).map(p => ({ occurrence: p.occurrence, name: p.name, depthMm: p.depth }))[0] ?? null,
      };
    };
    const describeStates = (groups: Json[], members?: Set<string>): Record<'start' | 'finish', DescribedState> => ({ start: describeState('start', groups, members), finish: describeState('finish', groups, members) });
    const allSubjects = asRecord(row.allSubjects);
    const allSubjectsStates = asRecord(allSubjects.states);
    const subjectGroups = asList<Json>(row.subjectGroups);
    const subjectBase = describeStates(subjectGroups, new Set(asList<string>(allSubjects.members)));
    const { findings: _f, parts: _p, subjectGroups: _sg, allSubjects: _as, ...observations } = row;
    const root = cadRoot(item);
    if (!root) throw new RuntimeError('Camera capture lacks the configured CAD root transform');
    const up = root.vector(camera.up);
    const viewGround = recordOf(asRecord(item.view).ground);
    const groundFace = viewGround && GIZMO_FACES.has(str(viewGround.face) as GizmoFace) ? str(viewGround.face) as GizmoFace : 'BOTTOM';
    return {
      format: FORMAT, ...observations, partsMoving: asRecord(row.allMovers).members, ...(nativeGroups ? { motionBoundaryScope: { nativeGroups, wholeStepGroups: physicalGroups.length - nativeGroups } } : {}),
      camera: { ...asRecord(row.camera), coordinateFrame: 'CAD root (mm, Z up)', target: jsonVec(root.point(camera.target)), position: jsonVec(root.point(camera.position)), directionTargetToCamera: jsonVec(root.vector(camera.outward)) },
      framedSubjects: { members: allSubjects.members, groups: subjectGroups, states: { start: { ...asRecord(allSubjectsStates.start), ...subjectBase.start }, finish: { ...asRecord(allSubjectsStates.finish), ...subjectBase.finish } } },
      upDirection: jsonVec(up), productUpright: dot(benchUp(groundFace), up) > 1e-9, declaredGround: viewGround ?? null, states: describeStates(physicalGroups),
    };
  }

  resolveStage(value: string): string {
    const r = this.tryResolveStage(value);
    if (r !== null) return r;
    throw new ValueError(`unknown or ambiguous stage ${show(value)}`);
  }
  resolveLocalStep(stageId: string, value: string): number {
    const segments = this.segmentsOf(stageId);
    if (/^[0-9]+$/.test(value)) {
      const index = Number.parseInt(value, 10) - 1;
      if (index >= 0 && index < segments.length) return index;
    }
    const matches = segments.flatMap((seg, i) => {
      const key = String(truthy(seg.stepKey) ? seg.stepKey : '');
      const gi = this.stepIndex.get(key);
      const gs = gi !== undefined ? at(this.steps, gi) : undefined;
      return value === key || casefold(value) === casefold(gs && truthy(gs.title) ? String(gs.title) : '') ? [i] : [];
    });
    if (matches.length === 1) return at(matches, 0);
    throw new ValueError(`unknown or ambiguous stage-local step ${stageId}/${value}`);
  }
}

export function classifyMetric(metric: Json, legibilityFloor: number | null): [string, Json][] {
  const findings: [string, Json][] = [];
  const inFrame = truthy(metric.inFrameFraction) ? num(metric.inFrameFraction) : 0.0;
  const center = asRecord(metric.centerOffset);
  const occ = asRecord(metric.occlusion);
  if (inFrame < OUT_OF_FRAME_FRACTION) findings.push(['mover-out-of-frame', { level: inFrame <= FULLY_OUT_FRACTION ? 'fully' : 'mostly' }]);
  if (legibilityFloor !== null && legibilityFloor > 0 && (truthy(metric.screenAreaFraction) ? num(metric.screenAreaFraction) : 0.0) + 1.0e-12 < legibilityFloor) findings.push(['mover-below-legibility-floor', {}]);
  if ((truthy(center.norm) ? num(center.norm) : 0.0) > CENTER_OFFSET_LIMIT) findings.push(['mover-center-far-off-frame', {}]);
  if (truthy(occ.meshConfirmed)) findings.push(['mover-occluded', {}]);
  else if (truthy(occ.boxSuspect) && !truthy(occ.occlusionTested)) findings.push(['mover-occlusion-untested', {}]);
  return findings;
}

const FRAME_FLOOR_SKIPPED: Record<string, string> = { unfocused: 'no focus: the fit frames everything visible, so the frame is the subject\'s own size and closeness is not a composition choice', allowlisted: 'named in --allow-tight because the view is occlusion-limited' };
export const frameScope = (step: Json): 'named' | 'none' => (asList(step.focus).length > 0 ? 'named' : 'none');
export function frameFloorScope(step: Json, minFrameMm: number | null, allow: Set<string>) {
  if (minFrameMm === null) return null;
  const scope = frameScope(step);
  const skipped = typeof step.stepKey === 'string' && allow.has(step.stepKey) ? 'allowlisted' : scope === 'none' ? 'unfocused' : null;
  const why = skipped ? FRAME_FLOOR_SKIPPED[skipped] : undefined;
  return { minFrameMm: round(minFrameMm, 3), focusScope: scope, applied: skipped === null, ...(skipped ? { skipped, ...(why !== undefined ? { why } : {}) } : {}) };
}
const stepMeta = (step: { configIds?: unknown; stageId?: unknown; stageStep?: unknown; stepKey?: unknown; title?: unknown }) =>
  ({ configIds: step.configIds ?? null, stageId: step.stageId ?? null, stageStep: step.stageStep ?? null, stepKey: step.stepKey ?? null, title: step.title ?? null });
export function frameFinding(step: Json, minFrameMm: number | null, allow: Set<string>) {
  const scope = frameFloorScope(step, minFrameMm, allow);
  const camera = asRecord(step.camera);
  const height = camera.frameHeightMm;
  const width = camera.frameWidthMm;
  if (!scope?.applied || height == null || width == null) return null;
  const smallest = Math.min(num(height), num(width));
  const floor = nonNull(minFrameMm, 'frame floor');
  return smallest + 1.0e-9 >= floor ? null : { kind: 'frame-too-tight' as const, scope: 'step frame' as const, ...stepMeta(step), frameHeightMm: round(num(height), 3), frameWidthMm: round(num(width), 3), smallestFrameMm: round(smallest, 3), minFrameMm: round(floor, 3), zoom: camera.zoom ?? null, focusExtentMm: step.focusExtentMm ?? null };
}
export function focusCutFindings(step: { configIds?: unknown; stageId?: unknown; stageStep?: unknown; stepKey?: unknown; title?: unknown; focus?: unknown; camera?: unknown }, parts: Partial<Record<'start' | 'finish', readonly FocusPart[]>>) {
  if (frameScope(step) !== 'named') return [];
  const camera = asRecord(step.camera);
  const meta = stepMeta(step);
  const findings = [];
  for (const boundary of BOUNDARIES) for (const part of parts[boundary] ?? []) {
    const fraction = num(part.inFrameFraction);
    if (fraction >= FOCUS_CUT_FRACTION) continue;
    const box = part.screenBox;
    const cutEdges = box ? ([['left', num(box[0]) < 0], ['top', num(box[1]) < 0], ['right', num(box[2]) > 1], ['bottom', num(box[3]) > 1]] as const).filter(([, cut]) => cut).map(([e]) => e) : [];
    findings.push({ kind: 'focus-cut-off' as const, scope: 'focus part' as const, ...meta, boundary, occurrence: part.occurrence, partName: part.name, inFrameFraction: part.inFrameFraction, boxInFrameFraction: part.boxInFrameFraction, measuredOn: part.measuredOn, screenBox: box, cutEdges, level: fraction <= FULLY_OUT_FRACTION ? 'fully' : 'partly', zoom: camera.zoom ?? null });
  }
  return findings;
}
function mirrorDivergence(source: Json, target: Json) {
  const sc = source.center as unknown[] | null | undefined;
  const tc = target.center as unknown[] | null | undefined;
  if (!sc || !tc || !truthy(sc) || !truthy(tc)) return { centerResidual: F(1.0), screenAreaResidual: F(1.0), inFrameResidual: F(1.0), maxResidual: F(1.0) };
  const center = Math.hypot(num(tc[0]) - (1.0 - num(sc[0])), num(tc[1]) - num(sc[1]));
  const val = (r: Json, k: string): number => (truthy(r[k]) ? num(r[k]) : 0.0);
  const area = Math.abs(val(target, 'screenAreaFraction') - val(source, 'screenAreaFraction'));
  const inFrame = Math.abs(val(target, 'inFrameFraction') - val(source, 'inFrameFraction'));
  return { centerResidual: round(center), screenAreaResidual: round(area), inFrameResidual: round(inFrame), maxResidual: round(Math.max(center, area, inFrame)) };
}
type MirrorSide = { movers: Json; focus: Record<'start' | 'finish', Json> };
export const mirrorPairDivergence = (source: MirrorSide, target: MirrorSide, boundary: 'start' | 'finish') =>
  !asList(source.movers.members).length && !asList(target.movers.members).length
    ? { compared: 'focus parts' as const, ...mirrorDivergence(source.focus[boundary], target.focus[boundary]) }
    : { compared: 'movers' as const, ...mirrorDivergence(asRecord(asRecord(source.movers.states)[boundary]), asRecord(asRecord(target.movers.states)[boundary])) };

function calibrateLegibility(analyzer: CameraAnalyzer, options: { legibilityFloor?: number | null; legibilityStage?: string | null } = {}): Json {
  const result = (stageId: string | null, method: string, legibilityFloor: Float | null, rows: Json[] = []): Json => ({ stageId, method, legibilityFloor, available: legibilityFloor !== null, rows });
  const target = analyzer.resolveCalibrationTarget(options);
  if (target.mode === 'floor') return result(null, `${target.source === 'explicit' ? 'explicit' : 'configured dataset'} legibility floor; numerical reference, not readability proof`, F(target.floor));
  if (target.mode !== 'stage') return result(null, 'calibration unavailable; no legibility reference stage or floor configured', null);
  const rows: Json[] = [];
  asList<Json>(analyzer.data.cases).forEach((item, index) => {
    if (item['stageId'] !== target.stageId) return;
    const step = analyzer.analyzeCase(index, false);
    for (const g of asList<Json>(step.moverGroups)) for (const [name, m] of Object.entries(asRecord(g.states) as Record<string, Json>)) {
      if (truthy(m.visibleMembers) && num(m.screenAreaFraction ?? 0) > 0) rows.push({ stepKey: step.stepKey, configIds: step.configIds, moverGroup: g.id, boundary: name, screenAreaFraction: m.screenAreaFraction });
    }
  });
  if (!rows.length) return result(target.stageId, 'calibration stage has no visible moving units; legibility calibration unavailable', null);
  return result(target.stageId, 'minimum configured calibration-stage mover area; numerical reference, not readability proof', rows.reduce<Float>((min, r) => (num(r['screenAreaFraction']) < num(min) ? r['screenAreaFraction'] as Float : min), at(rows, 0)['screenAreaFraction'] as Float), rows);
}

const increment = (counts: Record<string, number>, key: string): void => { counts[key] = (counts[key] ?? 0) + 1; };
const countKinds = (findings: Iterable<Json>): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const finding of findings) increment(counts, str(finding.kind));
  return counts;
};

export function analyze(analyzer: CameraAnalyzer, selected: Selected[], options: { minFrameMm?: number | null; allowTight?: readonly string[]; legibilityFloor?: number | null; legibilityStage?: string | null } = {}): CameraReport {
  const minFrameMm = options.minFrameMm ?? null;
  const calOptions = { legibilityFloor: options.legibilityFloor ?? null, legibilityStage: options.legibilityStage ?? null };
  const calTarget = analyzer.resolveCalibrationTarget(calOptions);
  analyzer.prepare(selected, calTarget.mode === 'stage' ? { calibrationStage: calTarget.stageId } : { skipCalibration: true });
  const dataset = analyzer.data;
  const cases = asList<Json>(dataset.cases);
  const calibrationResult = calibrateLegibility(analyzer, calOptions);
  const floor = calibrationResult['available'] === true && calibrationResult['legibilityFloor'] != null ? num(calibrationResult['legibilityFloor']) : null;
  const wanted = new Set(selected.map(([stage, index]) => str(at(asList<Json>(asRecord(analyzer.stages[stage]).segments), index).stepKey)));
  const selectedCases = cases.flatMap((item, index) => (typeof item.stepKey === 'string' && wanted.has(item.stepKey) ? [index] : []));
  const selectedRows = selectedCases.map(index => analyzer.analyzeCase(index));
  const stepFindings = new Map<Json, Json[]>(selectedRows.map(step => {
    const list: Json[] = [];
    step.findings = list;
    return [step, list];
  }));
  const flatFindings: Json[] = [];
  const pushFinding = (step: Json, finding: Json): void => {
    got(stepFindings, step).push(finding);
    flatFindings.push(finding);
  };
  const allow = new Set((options.allowTight ?? []).filter(Boolean));
  const floorSkipped: Record<string, number> = {};
  selectedRows.forEach((step, index) => {
    for (const g of asList<Json>(step.moverGroups)) for (const boundary of BOUNDARIES) {
      const m = asRecord(asRecord(g.states)[boundary]);
      for (const [kind, details] of classifyMetric(m, floor)) pushFinding(step, { kind, configIds: step.configIds, stageId: step.stageId, stageStep: step.stageStep, stepKey: step.stepKey, moverGroup: g.id, moverName: g.name, boundary, inFrameFraction: m.inFrameFraction ?? null, screenAreaFraction: m.screenAreaFraction ?? null, centerOffset: m.centerOffset ?? null, depthRank: m.depthRank ?? null, occlusion: m.occlusion ?? null, ...details });
    }
    step.focusScope = frameScope(step);
    const scope = frameFloorScope(step, minFrameMm, allow);
    const tight = frameFinding(step, minFrameMm, allow);
    if (scope !== null) {
      step.frameFloor = scope;
      if (scope.skipped) increment(floorSkipped, scope.skipped);
    }
    if (tight !== null) pushFinding(step, tight);
    if (step.focusScope === 'named') for (const finding of focusCutFindings(step, analyzer.focusParts(at(selectedCases, index)))) pushFinding(step, finding);
  });
  const selectedByKey = new Map<string, number[]>();
  cases.forEach((item, index) => pushTo(selectedByKey, str(item.stepKey), index));
  for (const [targetIndex, target] of selectedRows.entries()) {
    const link = asRecord(target.orientationLink);
    if (link.transform !== 'mirror-yz' || typeof link.stepKey !== 'string') continue;
    const targetIds = new Set(asList(target.configIds).map(num));
    for (const sourceId of selectedByKey.get(link.stepKey) ?? []) {
      const common = [...new Set(asList(at(cases, sourceId).configIds).map(num))].filter(id => targetIds.has(id)).sort((a, b) => a - b);
      if (!common.length) continue;
      const source = analyzer.analyzeCase(sourceId, false);
      const sourceSide: MirrorSide = { movers: asRecord(source.allMovers), focus: analyzer.focusMetrics(sourceId) };
      const targetSide: MirrorSide = { movers: asRecord(target.allMovers), focus: analyzer.focusMetrics(at(selectedCases, targetIndex)) };
      for (const boundary of BOUNDARIES) {
        const residual = mirrorPairDivergence(sourceSide, targetSide, boundary);
        if (num(residual.maxResidual) > MIRROR_DIVERGENCE_TOLERANCE) pushFinding(target, { kind: 'mirror-linked-framing-divergence', stageId: target.stageId, stageStep: target.stageStep, stepKey: target.stepKey, configIds: common, sourceStepKey: source.stepKey, boundary, ...residual });
      }
    }
  }
  const residualCandidates: Json[] = [], seenStages = new Set<string>();
  for (const row of [...selectedRows].sort((a, b) => {
    const sa = str(a.stageId);
    const sb = str(b.stageId);
    return sa < sb ? -1 : sa > sb ? 1 : num(a.stageStep) - num(b.stageStep);
  })) {
    const stageId = str(row.stageId);
    const metric = asRecord(asRecord(asRecord(row.allMovers).states).finish);
    if (!truthy(row.explicitView) || seenStages.has(stageId) || !truthy(metric.centerOffset)) continue;
    const offset = asRecord(metric.centerOffset);
    residualCandidates.push({ stageId: row.stageId, stageStep: row.stageStep, stepKey: row.stepKey, movers: asList<Json>(row.moverGroups).map(g => g.name), dx: offset.dx, dy: offset.dy, residual: offset.norm });
    seenStages.add(stageId);
  }
  const stagesOut: StageReport[] = Object.entries(analyzer.stages).flatMap(([stageId, stage]) => {
    const rows = selectedRows.filter(row => row.stageId === stageId);
    const label = recordOf(stage)?.label;
    return rows.length ? [{ stageId, stageLabel: str(truthy(label) ? label : stageId), findingCounts: countKinds(rows.flatMap(r => asList<Json>(r.findings))), steps: rows }] : [];
  });
  const rev = analyzer.sequenceDocument._rev;
  return {
    format: FORMAT, configurations: dataset.configs, coverage: asList<Json>(dataset.coverage).filter(r => typeof r.stepKey === 'string' && wanted.has(r.stepKey)), reuse: dataset.statistics, provenance: analyzer.provenance,
    source: { dataset: analyzer.datasetId, sequence: analyzer.sequencePath, sequenceRevision: truthy(rev) ? Math.trunc(num(rev)) : 0, manifest: analyzer.manifestPath, runtime: analyzer.builderRoot, glbSha256: analyzer.sourceHash },
    cameraContract: { projection: 'perspective', fovDegrees: F(FOV_DEGREES), near: F(NEAR), far: F(FAR), aspect: round(analyzer.aspect), aspectLabel: analyzer.aspectLabel, fitMargin: F(FIT_MARGIN), isoDirectionTargetToCamera: jsonVec(ISO), savedZoomMapping: 'native Builder motionFramingOf and effective configured zoom', fitSamples: 'visible bbox corners at authored start and finish poses', referenceFrameAspect: round(REFERENCE_FRAME_ASPECT), referenceFovDegrees: F(FOV_DEGREES), viewportFovDegrees: round(referenceFovDegrees(analyzer.aspect), 6) },
    thresholds: { legibilityFloor: floor !== null ? F(floor) : null, outOfFrameInFrameFraction: F(OUT_OF_FRAME_FRACTION), fullyOutInFrameFraction: F(FULLY_OUT_FRACTION), centerOffset: F(CENTER_OFFSET_LIMIT), boxCoverageSuspect: F(BOX_COVERAGE_SUSPECT), meshOcclusionConfirm: F(MESH_OCCLUSION_CONFIRM), mirrorDivergence: F(MIRROR_DIVERGENCE_TOLERANCE), focusCutInFrameFraction: F(FOCUS_CUT_FRACTION), ...(minFrameMm !== null ? { minFrameMm: F(minFrameMm), allowTight: sortedStr(allow), minFrameScope: 'steps whose resolved focus names a subject; unfocused steps are out of scope' } : {}) },
    calibration: calibrationResult, validationResiduals: [...residualCandidates].sort((a, b) => num(a.residual) - num(b.residual)).slice(0, 3),
    summary: { stages: stagesOut.length, steps: wanted.size, configuredCases: selectedRows.length, configurationStepCount: selectedRows.reduce((t, r) => t + (r.configIds as unknown[]).length, 0), findings: flatFindings.length, findingCounts: countKinds(flatFindings), ...(minFrameMm !== null ? { frameFloorSkipped: floorSkipped } : {}) },
    findings: flatFindings, stages: stagesOut,
  };
}

export function cameraVerdict(result: Json, full: { path: string; bytes: number } | null = null): Json {
  const summary = result.summary as Json;
  const cal = (result.calibration ?? {}) as Json;
  const rawFloor = cal['legibilityFloor'];
  const examples = bounded(result.findings as Json[]);
  const stages = (result.stages as Json[]).map(stage => {
    const steps = new Map<string, { stageStep: number; stepKey: string; cases: number; builds: number; findings: number; findingCounts: Record<string, number> }>();
    for (const row of stage['steps'] as Json[]) {
      const key = String(row['stepKey']);
      const step = memo(steps, key, () => ({ stageStep: num(row['stageStep']), stepKey: key, cases: 0, builds: 0, findings: 0, findingCounts: {} }));
      step.cases++;
      step.builds += (row['configIds'] as unknown[]).length;
      for (const finding of row['findings'] as Json[]) {
        step.findings++;
        increment(step.findingCounts, String(finding['kind']));
      }
    }
    const all = [...steps.values()].sort((a, b) => a.stageStep - b.stageStep || (a.stepKey < b.stepKey ? -1 : 1));
    const failing = all.filter(s => s.findings);
    const named = bounded(failing, STEP_LIMIT);
    return { stageId: stage['stageId'], stageLabel: stage['stageLabel'], verdict: failing.length ? 'fail' : 'pass', findingCounts: stage['findingCounts'], steps: all.length, passingSteps: all.length - failing.length, failingSteps: named.items.map(s => ({ ...s, verdict: 'fail' })), ...(named.more ? { moreFailingSteps: named.more } : {}) };
  });
  return {
    format: VERDICT_FORMAT, verdict: num(summary['findings']) ? 'fail' : 'pass', source: result.source,
    coverage: { builds: (result.configurations as unknown[]).length, configurationStepCount: summary['configurationStepCount'], configuredCases: summary['configuredCases'], steps: summary['steps'], stages: summary['stages'] },
    findings: summary['findings'], findingCounts: summary['findingCounts'], ...(summary['frameFloorSkipped'] ? { frameFloorSkipped: summary['frameFloorSkipped'] } : {}),
    legibilityFloor: rawFloor == null ? null : num(rawFloor), legibilityCalibrationAvailable: cal['available'] === true || (cal['available'] === undefined && rawFloor != null && num(rawFloor) > 0),
    thresholds: result.thresholds, stages, examples: examples.items.map(exampleOf), ...(examples.more ? { moreFindings: examples.more } : {}), ...fullOutputNote(full, '--full'),
  };
}

export function humanSummary(result: Json, full: { path: string; bytes: number } | null = null): string {
  const summary = asRecord(result.summary);
  const source = asRecord(result.source);
  const thresholds = asRecord(result.thresholds);
  const reuse = asRecord(result.reuse);
  const contract = asRecord(result.cameraContract);
  const cal = asRecord(result.calibration);
  const fx = (v: unknown, d = 6): string => formatFixed(num(v), d);
  const lines = [
    `camera-frame review: ${str(summary.findings)} findings across ${str(summary.steps)} steps in ${str(summary.stages)} stage(s) at rev ${str(source.sequenceRevision)}`,
    `camera: perspective, reference frame 4:3 at ${fx(contract.referenceFovDegrees, 0)} deg (shown in full everywhere); viewport ${str(contract.aspectLabel ?? '')} (${fx(contract.aspect)}) at ${fx(contract.viewportFovDegrees, 2)} deg vertical FOV, fit margin ${fx(contract.fitMargin, 2)}`,
    cal.available !== false && cal.legibilityFloor != null ? `legibility floor: ${fx(cal.legibilityFloor, 9)} frame area` : 'legibility floor: unavailable (no calibration reference)',
    `coverage: ${asList(result.configurations).length} valid builds, ${str(summary.configurationStepCount)} applicable build/step pairs, ${str(summary.configuredCases)} distinct cases`,
  ];
  if (thresholds.minFrameMm != null) {
    const skipped = asRecord(summary.frameFloorSkipped) as Record<string, number>;
    const judged = num(summary.configuredCases) - Object.values(skipped).reduce((t, c) => t + c, 0);
    lines.push(`frame floor ${fx(thresholds.minFrameMm, 0)}mm: judged ${judged} focused cases; ${sortedStr(Object.keys(skipped)).map(r => `skipped ${present(skipped[r], `skip count ${r}`)} ${r}`).join(', ') || 'skipped none'}`);
  }
  lines.push(`reuse: ${str(reuse.fitRequests)} fit requests, ${str(reuse.uniqueFits)} native fits; geometry loaded once`);
  let frameLines = 0;
  let findingLines = 0;
  let framesLeft = 0;
  let findingsLeft = 0;
  for (const stage of asList<Json>(result.stages)) {
    const counts = asRecord(stage.findingCounts) as Record<string, number>;
    const keys = sortedStr(Object.keys(counts));
    lines.push(`${str(stage.stageId)} (${str(stage.stageLabel)}): ${keys.length ? 'FAIL ' + keys.map(k => `${k}=${present(counts[k], `finding count ${k}`)}`).join(', ') : 'pass none'}`);
    for (const step of asList<Json>(stage.steps)) {
      const cam = asRecord(step.camera);
      const extra = truthy(cam.extraWidthMm) || truthy(cam.extraHeightMm) ? ` +${fx(cam.extraWidthMm ?? 0, 2)}x${fx(cam.extraHeightMm ?? 0, 2)}mm extra` : '';
      if (frameLines < EXAMPLE_LIMIT) {
        frameLines++;
        lines.push(`  frame ${str(step.stageStep)}:${str(step.stepKey)} distance=${fx(cam.distance, 2)}mm frame=${fx(cam.frameWidthMm, 2)}x${fx(cam.frameHeightMm, 2)}mm zoom=${fx(cam.zoom, 2)}${extra}`);
      }
      else framesLeft++;
      for (const f of asList<Json>(step.findings)) {
        if (findingLines >= EXAMPLE_LIMIT) {
          findingsLeft++;
          continue;
        }
        findingLines++;
        const group = [f.moverName, f.partName, f.sourceStepKey, f.scope].find(truthy) ?? 'mirror pair';
        const numbers = ['inFrameFraction', 'screenAreaFraction', 'maxResidual', 'frameHeightMm', 'frameWidthMm'].filter(k => f[k] != null).map(k => `${k}=${fx(f[k])}`);
        lines.push(`  ${str(f.kind)} ${str(step.stageStep)}:${str(step.stepKey)} ${str(f.boundary ?? '')} ${str(group)} ${numbers.join(' ')}`.replace(/\s+$/, ''));
      }
    }
  }
  if (framesLeft || findingsLeft) lines.push(`... ${framesLeft} more step frames and ${findingsLeft} more findings not listed (the counts above hold them all; --full writes every one)`);
  if (full) lines.push(`full result: ${full.path} (${(full.bytes / 1048576).toFixed(1)} MB, single-use: delete it after reading)`);
  const residuals = asList<Json>(result.validationResiduals);
  if (residuals.length) lines.push('numerical center residuals:', ...residuals.map(r => `  ${str(r.stageId)}/${str(r.stageStep)}:${str(r.stepKey)} residual=${fx(r.residual)} (dx=${fx(r.dx)}, dy=${fx(r.dy)})`));
  return lines.join('\n');
}

function runSelftest(print: (line: string) => void = line => { process.stdout.write(line + '\n'); }): number {
  const kinds = (over: Json): Set<string> => new Set(classifyMetric({ inFrameFraction: 1.0, screenAreaFraction: 0.02, centerOffset: { norm: 0.0 }, occlusion: { meshConfirmed: false }, ...over }, 0.01).map(([k]) => k));
  const makeFrame = (distance: number, aspect: number, fov = FOV_DEGREES): CameraFrame => {
    const tv = Math.tan(radians(fov * 0.5));
    return new CameraFrame({ target: [0, 0, 0], position: [0, 0, distance], right: [1, 0, 0], up: [0, 1, 0], outward: [0, 0, 1], aspect, fovDegrees: F(fov), tanVertical: tv, tanHorizontal: tv * aspect, distance, zoom: 1.0, margin: FIT_MARGIN });
  };
  const [origin, direction] = rayForFrame(makeFrame(5.0, 1.0), 0.5, 0.5);
  const mover: Triangle[] = [[[-1, -1, 0], [1, -1, 0], [1, 1, 0]], [[-1, -1, 0], [1, 1, 0], [-1, 1, 0]]];
  const moverHit = rayTriangleDistance(origin, direction, mover);
  const blockerHit = rayTriangleDistance(origin, direction, mover.map(t => t.map(([x, y]) => [x, y, 1.0]) as Triangle));
  const hand = makeFrame(200.0, 2.0).toJson();
  const refH = 2.0 * 200.0 * REFERENCE_TAN_HALF_V;
  const phoneFov = referenceFovDegrees(9 / 19.5);
  const phone = makeFrame(200.0, 9 / 19.5, phoneFov).toJson();
  const empty = new Set<string>();
  const step = { stepKey: 'tight_s01', stageId: 'stage', stageStep: 1, configIds: [0], title: 't', camera: hand, focusExtentMm: 40.0, focus: ['set|cart_subject'] };
  const blanket = { ...step, focus: [] };
  const tight = frameFinding(step, refH + 100.0, empty);
  const rail = (f: number, b: number[]): Record<'start' | 'finish', FocusPart[]> => ({ start: [], finish: [{ occurrence: 'occ|rail', name: 'rail', inFrameFraction: f, boxInFrameFraction: f, screenBox: b, measuredOn: 'mesh vertices' }] });
  const cut = focusCutFindings(step, rail(0.96, [0.2, 0.2, 1.04, 0.9]));
  const eq = (a: unknown, b: number, eps = 1e-6): boolean => Math.abs(num(a) - b) < eps;
  const tests: [string, boolean][] = [
    ['fully out of frame', kinds({ inFrameFraction: 0.0 }).has('mover-out-of-frame')], ['below legibility floor', kinds({ screenAreaFraction: 0.001 }).has('mover-below-legibility-floor')],
    ['center far off frame', kinds({ centerOffset: { norm: 0.5 } }).has('mover-center-far-off-frame')], ['mesh-confirmed occlusion', kinds({ occlusion: { meshConfirmed: true } }).has('mover-occluded')],
    ['tested-and-clear occlusion is silent', kinds({ occlusion: { boxTested: true, boxSuspect: true, occlusionTested: true, meshConfirmed: false, validRaySamples: 25, meshOcclusionFraction: 0.0 } }).size === 0],
    ['untested occlusion is not clear', kinds({ occlusion: { boxTested: true, boxSuspect: true, occlusionTested: false, meshConfirmed: false, validRaySamples: 0, meshOcclusionFraction: null } }).has('mover-occlusion-untested')],
    ['mirror divergence', num(mirrorDivergence({ center: [0.25, 0.45], screenAreaFraction: 0.10, inFrameFraction: 1.0 }, { center: [0.60, 0.45], screenAreaFraction: 0.10, inFrameFraction: 1.0 }).maxResidual) > MIRROR_DIVERGENCE_TOLERANCE],
    ['mesh ray nearer blocker', moverHit !== null && blockerHit !== null && blockerHit < moverHit], ['reference frame height at target', eq(hand.frameHeightMm, refH)],
    ['reference frame is 4:3', eq(hand.frameWidthMm, num(hand.frameHeightMm) * REFERENCE_FRAME_ASPECT)], ['a 2:1 viewport reports its extra width', num(hand.extraWidthMm) > 0 && num(hand.extraHeightMm) === 0],
    ['the guaranteed frame is not the viewport', num(hand.viewportWidthMm) > num(hand.frameWidthMm)], ['16:9 keeps the reference FOV', eq(referenceFovDegrees(16 / 9), FOV_DEGREES, 1e-9)],
    ['4:3 keeps the reference FOV', eq(referenceFovDegrees(4 / 3), FOV_DEGREES, 1e-9)], ['a 9:19.5 phone widens to about 85 deg', eq(phoneFov, 84.658472, 1e-5)],
    ['the reported frame is aspect-independent', eq(phone.frameWidthMm, num(hand.frameWidthMm)) && eq(phone.frameHeightMm, num(hand.frameHeightMm))],
    ['a phone shows the whole frame width', num(phone.viewportWidthMm) + 1e-6 >= num(phone.frameWidthMm)], ['a phone extra is height, not width', num(phone.extraHeightMm) > 0 && num(phone.extraWidthMm) < 1e-6],
    ['frame floor off by default', frameFinding(step, null, empty) === null], ['frame floor clears a wide enough view', frameFinding(step, refH - 1.0, empty) === null],
    ['frame floor judges the short side', tight !== null && eq(tight.smallestFrameMm, num(round(refH, 3)), 1e-3)], ['frame floor allowlist exempts a step', frameFinding(step, refH + 100.0, new Set(['tight_s01'])) === null],
    ['frame floor skips an unfocused step', frameFinding(blanket, refH + 100.0, empty) === null], ['an unfocused skip says why', (frameFloorScope(blanket, refH + 100.0, empty) ?? {}).skipped === 'unfocused'],
    ['a focus part past the frame edge is cut off', cut.length === 1 && cut[0]?.kind === 'focus-cut-off' && cut[0].boundary === 'finish' && cut[0].cutEdges.join() === 'right'],
    ['a framed focus part is silent', focusCutFindings(step, rail(1.0, [0.2, 0.2, 0.8, 0.9])).length === 0], ['an unfocused step has no focus part to cut', focusCutFindings(blanket, rail(0.5, [0.2, 0.2, 1.5, 0.9])).length === 0],
  ];
  for (const [name, passed] of tests) print(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  const failed = tests.filter(([, p]) => !p).length;
  print(`selftest: ${tests.length - failed}/${tests.length} passed`);
  return failed ? 1 : 0;
}

const CLI_OPTIONS: readonly [string, Parameters<InstanceType<typeof CliParser>['option']>[1]?][] = [
  ['--all', { action: 'store_true', help: 'analyze every stage and step' }], ['--stage', { help: 'stage id or exact stage label' }],
  ['--step', { help: 'stage-local 1-based ordinal, step key, or exact title; requires --stage' }], ['--selftest', { action: 'store_true', help: 'run synthetic fixtures for every finding class' }],
  ['--dataset', { default: null, help: 'registered Builder dataset to review (core/datasets.registry.json); resolves --sequence, --manifest, --glb, --decision and --smart-objects' }],
  ['--builder-root', { default: BUILDER_REPO }], ['--plugins', { action: 'append', default: [], help: 'plugin folder(s) providing site or context generators' }], ['--config', { action: 'append', default: [], help: 'Filter valid builds; all valid configurations by default' }],
  ['--verify-native-fit', { action: 'store_true', help: 'Compare every reused fit to uncached native focus fitting' }], ['--timeout', { type: 'float', default: 1800 }],
  ['--aspect', { default: DEFAULT_ASPECT_LABEL, help: 'viewport shape as W:H (16:9 default) or bare ratio' }],
  ['--min-frame-mm', { type: 'float', default: null, help: 'report frame-too-tight below MM on focused steps' }], ['--allow-tight', { action: 'append', default: [], help: 'step keys exempt from --min-frame-mm' }],
  ['--legibility-stage', { default: null, help: 'stage id or label calibrating the legibility floor' }], ['--legibility-floor', { type: 'float', default: null, help: 'explicit minimum mover screenAreaFraction' }],
  ['--sequence', { default: null }], ['--manifest', { default: null }], ['--glb', { default: null }], ['--decision', { default: null }], ['--smart-objects', { default: null }],
  ['--format', { choices: ['human', 'json'], default: 'human' }], ['--full', { action: 'store_true', help: 'write the complete per-part result under the ephemeral root' }],
  ['--json-out', { default: null, help: 'where --full writes inside the ephemeral root (implies --full)' }], ['--full-cap-mb', { type: 'float', default: null }], ['--fail-on-findings', { action: 'store_true' }],
];

export function parseArgs(argv: string[]): Json {
  const cli = new CliParser('check_camera_frames.ts', 'Configured camera review through Builder\'s native scene and framing code.');
  for (const [flag, opts] of CLI_OPTIONS) cli.option(flag, opts);
  return cli.parse(argv);
}

export async function resolveInputs(args: Json): Promise<DatasetInputs> {
  const opt = (v: unknown): string | null => (v === null || v === undefined ? null : str(v));
  const overrides = { sequence: opt(args.sequence), manifest: opt(args.manifest), glb: opt(args.glb), decision: opt(args.decision), smartObjects: opt(args.smart_objects) };
  if (args.dataset) return (await resolveDatasetPaths(str(args.dataset), str(args.builder_root))).withOverrides(overrides);
  const missing = ['sequence', 'manifest', 'glb', 'decision'].filter(flag => args[flag] == null).map(flag => `--${flag}`);
  if (missing.length) throw new DatasetResolutionError('--dataset is required (no project is the default); registered datasets: ' + (await listDatasetIds(str(args.builder_root))).join(', ') + '; or name every source yourself with ' + missing.join(', '));
  return new DatasetInputs({ id: null, label: '(explicit paths)', builderRoot: resolvePath(str(args.builder_root)), sequence: resolvePath(str(args.sequence)), manifest: resolvePath(str(args.manifest)), glb: resolvePath(str(args.glb)), decision: resolvePath(str(args.decision)), bboxIndex: path.join(path.dirname(resolvePath(str(args.glb))), 'derived', 'bbox_index.json'), smartObjects: args.smart_objects ? resolvePath(str(args.smart_objects)) : path.join(path.dirname(resolvePath(str(args.manifest))), SMART_OBJECTS_FILE) });
}

const fail = (message: string, code = 1): number => {
  process.stderr.write(message + '\n');
  return code;
};

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const pluginArgs = asList<string>(args.plugins);
  if (pluginArgs.length) configurePlugins(pluginArgs);
  if (args.selftest) return runSelftest();
  if (args.all && (args.stage || args.step)) return fail('--all cannot be combined with --stage or --step');
  if (args.step && !args.stage) return fail('--step uses stage-local addressing and requires --stage');
  const config: Record<string, string> = {};
  for (const item of args.config as string[]) {
    const idx = item.indexOf('=');
    if (idx < 0) return fail('--config requires AXIS=VALUE');
    const key = item.slice(0, idx);
    if (key in config) return fail('Duplicate configuration filter: ' + key);
    config[key] = item.slice(idx + 1);
  }
  const aspect = parseAspect(args.aspect);
  const minFrame = args.min_frame_mm === null ? null : num(args.min_frame_mm);
  const legibilityFloor = args.legibility_floor === null ? null : num(args.legibility_floor);
  const legibilityStage = nonEmptyString(args.legibility_stage);
  for (const [bad, msg] of [
    [minFrame !== null && !(Number.isFinite(minFrame) && minFrame > 0), '--min-frame-mm must be a positive number of millimetres'],
    [legibilityFloor !== null && legibilityStage !== null, '--legibility-floor cannot be combined with --legibility-stage'],
    [legibilityFloor !== null && !(Number.isFinite(legibilityFloor) && legibilityFloor > 0), '--legibility-floor must be a positive number'],
  ] as const) if (bad) return fail(msg);

  let analyzer: CameraAnalyzer;
  let selected: Selected[];
  let fullOut: string | null = null;
  let cap = 0;
  try {
    const inputs = await resolveInputs(args);
    if (inputs.decision === null) throw new DatasetResolutionError(`dataset ${String(inputs.id)} registers no decision matrix; pass --decision`);
    analyzer = CameraAnalyzer.fromInputs(inputs, { aspect, config, verifyNativeFit: Boolean(args.verify_native_fit), timeout: num(args.timeout), aspectLabel: String(args.aspect) });
    if (args.all || !args.stage) {
      const order = asList<string>(analyzer.sequence.stageOrder);
      selected = (order.length ? order : Object.keys(analyzer.stages)).flatMap(stageId => asList<Json>(asRecord(analyzer.stages[stageId]).segments).map((_s, i): Selected => [stageId, i]));
    } else {
      const stageId = analyzer.resolveStage(str(args.stage));
      selected = (args.step ? [analyzer.resolveLocalStep(stageId, str(args.step))] : asList<Json>(asRecord(analyzer.stages[stageId]).segments).map((_s, i) => i)).map((i): Selected => [stageId, i]);
    }
    if (args.full || args.json_out) {
      if (args.json_out) {
        const out = resolvePath(String(args.json_out));
        const inputsList = [analyzer.sequencePath, analyzer.manifestPath, analyzer.glbPath, analyzer.decisionPath, analyzer.smartObjectsPath];
        if (isRelativeTo(out, analyzer.builderRoot) || inputsList.some(item => item !== null && item.toLowerCase() === out.toLowerCase())) return fail('Review output must be outside the Builder repo and must not overwrite an input');
      }
      cap = fullOutputCap(args.full_cap_mb);
      fullOut = fullOutputPath(args.json_out ? String(args.json_out) : null, 'camera-frames', 'camera-frame-review.json', process.env, [analyzer.builderRoot, BUILDER_ROOT]);
    }
    if (legibilityStage !== null) analyzer.resolveStage(legibilityStage);
  } catch (error) {
    if (error instanceof DatasetResolutionError || error instanceof ValueError || error instanceof FullOutputError) return fail(`ERROR ${error.message}`, 2);
    throw error;
  }
  const allowTight = (args.allow_tight as string[]).flatMap(item => String(item).split(',').map(k => k.trim()).filter(Boolean));
  const result = analyze(analyzer, selected, { minFrameMm: minFrame, allowTight, legibilityFloor, legibilityStage });
  let full: { path: string; bytes: number } | null = null;
  if (fullOut !== null) {
    try {
      full = {
        path: fullOut, bytes: writeCappedOutput(fullOut, cap, write => {
          dumpChunks(result, { ensureAscii: false }, write);
          write('\n');
        })
      };
    }
    catch (error) {
      if (error instanceof FullOutputError) return fail(`ERROR ${error.message}`, 2);
      throw error;
    }
  }
  process.stdout.write((args.format === 'json' ? dumps(cameraVerdict(result, full), { indent: 1, ensureAscii: false }) : humanSummary(result, full)) + '\n');
  return args.fail_on_findings && truthy(asRecord(result.summary).findings) ? 1 : 0;
}

interface GltfLoader {
  register(plugin: () => { name: string; loadTexture: () => Promise<null> }): void;
  parseAsync(data: ArrayBuffer, path: string): Promise<{ scene: Parameters<typeof import('../../core/meshlib.ts')['buildMeshLib']>[0] }>
}
interface BackendInput {
  builderRoot: string;
  project: string | null;
  sequence: Json;
  manifest: Json;
  matrix: Json;
  geometryPath: string;
  aspect: number;
  config: Record<string, string> | null;
  stepKeys: string[];
  verifyNativeFit: boolean;
  smartObjects: unknown;
  output: string;
  outputCap?: number
}

export async function runBackend(input: BackendInput): Promise<void> {
  Object.assign(globalThis, { window: globalThis, location: { search: '', pathname: '/builder.html', origin: 'http://localhost' } });
  const [THREE, { GLTFLoader }, core] = await Promise.all([
    import(builderThreeUrl(input.builderRoot)) as Promise<typeof import('three')>,
    import(builderThreeUrl(input.builderRoot, 'examples/jsm/loaders/GLTFLoader.js')) as Promise<{ GLTFLoader: new () => GltfLoader }>,
    loadCore(input.builderRoot, [
      'state.js', 'state-model.js', 'state-sequence.js', 'state-matrix.js', 'state-configuration.js', 'state-cursor.js', 'state-player.js', 'state-surfaces.js',
      'stage-timeline.js', 'carts.js', 'loader.js', 'scene-asset-runtime.js', 'generated-members.js', 'meshlib.js', 'build-lanes.js', 'build-resolve.js',
      'sequence.js', 'orient-apply.js', 'consumer-player.js', 'consumer-fit.js', 'camera-fit.js', 'util.js', 'constants.js', 'reference-frame.js',
      'scoped-operations.js', 'view-link.js', 'playback-units.js', 'playback-plan.js', 'callout-name.js', 'smart-objects.js', 'narration-duplicates.js', 'step-chain.js', 'project-plugins.js',
    ]),
  ]);
  const [
    { ST }, { MODEL_STATE }, { SEQUENCE_STATE }, { MATRIX_STATE }, { CONFIGURATION_STATE }, { CURSOR_STATE }, { setPlayer }, { setSurfaces },
    timeline, { cartStationResolverFromManifest, setCartStationResolver }, { buildShared }, { loadSceneAssetLibrary, syncSceneAssetSeats },
    { loadMemberSections, overlayGeneratedMembers, parseMemberSpecs }, { buildMeshLib, centerCells, cellMeshes }, { matrixBuildConfigs, canonicalBuildConfig },
    { buildSpecFromMatrix }, { playbackVariant, stepAffectsBuildVariants, meshInBuild, stepMotionInvolved, inBuild }, { applyVariantOrient },
    { applyConsumerState }, { inFocus, stepFraming }, { effZoom, orthographicAt }, { inVar, visIn, buildOverrides }, { FIT_M, STATIC_FACE_FIT_M },
    { referenceFovDegrees: coreReferenceFov }, { stepHasResolvedFaceHighlights }, { resolveStepFocus, resolveStepView }, { playbackSubstepUnits },
    { compilePlaybackStep }, { builderCalloutName }, { syncSmartObjectRegistry }, { syncNarrationDuplicateRegistry }, { displayedIndexOf, displayedStepIndexes }, { contextGeneratorByKind },
  ] = core;
  const sha256 = (data: Buffer | string): string => crypto.createHash('sha256').update(data).digest('hex');
  const started = performance.now();
  const dataSources: Json[] = [];
  const sourceBytes = (rel: string): Buffer<ArrayBuffer> => {
    const file = sourceFile(input.builderRoot, rel);
    const data = fs.readFileSync(file);
    dataSources.push({ path: file, sha256: sha256(data) });
    return data;
  };
  const sourceJson = <T = unknown>(rel: string): Promise<T> => Promise.resolve(JSON.parse(sourceBytes(rel).toString('utf8')) as T);
  const st = ST as unknown as Json;
  const model = MODEL_STATE as unknown as Json;
  const seqState = SEQUENCE_STATE as unknown as Json;
  const cfgState = CONFIGURATION_STATE as unknown as Json;
  const cursor = CURSOR_STATE as unknown as Json;
  setCartStationResolver(cartStationResolverFromManifest(input.manifest));
  const seq = timeline.hydrateTimelineRuntime(timeline.canonicalSequence(structuredClone(input.sequence.seq || input.sequence))) as unknown as Json;
  Object.assign(st, { spreadRoot: new THREE.Group(), _m4: new THREE.Matrix4(), _logicalBuildPaths: null });
  Object.assign(cfgState, { treeCfg: {} });
  Object.assign(cursor, { previewVariant: null, cur: 0, t: 0 });
  Object.assign(seqState, { SEQ: seq, SEQDOC: input.sequence, seqRev: 1 });
  Object.assign(MATRIX_STATE as unknown as Json, { MAT: input.matrix });
  Object.assign(model, { MANIFEST: input.manifest, BUILD: null, VIEW_BUILD: null, registry: new Map(), variants: [], VARIANT_INDEX: [], cells: [], smartObjectDescriptors: input.smartObjects });
  const bytes = fs.readFileSync(input.geometryPath);
  const geometrySha256 = sha256(bytes);
  const loader = new GLTFLoader();
  loader.register(() => ({ name: 'CAMERA_GEOMETRY', loadTexture: () => Promise.resolve(null) }));
  const parseGlb = (data: Buffer<ArrayBuffer>) => loader.parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const glb = asRecord(JSON.parse(Buffer.from(readGlbChunks(bytes, { requireVersion: 2 }).json).toString('utf8')));
  if (asList<Json>(glb.buffers).some(b => Boolean(b.uri)) || asList(glb.skins).length || asList(glb.animations).length || asList<Json>(glb.meshes).some(m => asList<Json>(m.primitives).some(p => asList(p.targets).length))) throw Error('Only self-contained static geometry libraries are supported');
  const asset = await parseGlb(bytes);
  const projectBase = projectModelBase(input.builderRoot, input.geometryPath, input.project);
  const membersFile = sourceFile(input.builderRoot, projectBase + folderName('members'));
  const library = buildMeshLib(asset.scene);
  const memberSpecs = fs.existsSync(membersFile) ? parseMemberSpecs(JSON.parse(fs.readFileSync(membersFile, 'utf8'))) : [];
  const generatedMembers = memberSpecs.length ? overlayGeneratedMembers(library, memberSpecs, await loadMemberSections(memberSpecs, rel => sourceJson<never>(rel))) : null;
  if (generatedMembers && (generatedMembers.missing.length || generatedMembers.fastenersMissing.length)) throw Error('Generated member geometry is incomplete: ' + JSON.stringify(generatedMembers));
  const narration = await loadSceneAssetLibrary(input.smartObjects, sourceJson, rel => parseGlb(sourceBytes(rel)), library);
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    buildShared(Object.entries(input.manifest as Record<string, { parts?: unknown[] }>).map(([k, row]) => [k, { ...row, parts: [...(row.parts || []), ...narration] }]) as never, library);
  } finally {
    console.warn = warn;
  }
  const registry = (): Map<string, Json> => model.registry as Map<string, Json>;
  const inventory = [...registry()].filter(([, e]) => !e.narrationOnly).map(([key, e]) => ({ key, name: e.name, geometry: e.geomId, meshes: asList(e.meshes).length }));
  const camera = new THREE.PerspectiveCamera(coreReferenceFov(input.aspect), input.aspect, 0.1, 8000);
  const target = new THREE.Vector3();
  const pivot = new THREE.Group();
  Object.assign(st, {
    coverRender: false, fitPass: true, camera, cameraP: camera, canvas: { clientWidth: input.aspect * 720, clientHeight: 720 }, fitAspect: input.aspect, controls: {
      target, update() {
        camera.lookAt(target);
        camera.updateMatrixWorld(true);
      }
    }, pivot
  });
  setSurfaces('configOn', false);
  setPlayer('unison', null);
  centerCells();
  pivot.rotation.x = -Math.PI / 2;
  pivot.add(st.spreadRoot as InstanceType<typeof THREE.Group>);
  pivot.updateMatrixWorld(true);
  const selectedKeys = new Set(input.stepKeys);
  const steps = asList<Json>(seq.steps).map((s, i) => ({ s, i })).filter(({ s }) => typeof s.key === 'string' && selectedKeys.has(s.key));
  if (steps.length !== selectedKeys.size) throw Error('Unknown or duplicate requested step');
  const plugins = await ensureNodePluginsLoaded({ builderRoot: input.builderRoot });
  const stagesList = Object.values(asRecord(seq.stageTimelines)).map(asRecord);
  const hasSmart = stagesList.some(s => asList(s.smartObjects).length > 0);
  const hasDuplicates = stagesList.some(s => asList(s.narrationDuplicates).length > 0);
  if (hasSmart) {
    const descriptors = asRecord(asRecord(input.smartObjects).descriptors);
    const builtInModels = !plugins.length && legacyPluginsEnabled();
    const models = new Set(builtInModels ? Object.values(descriptors).map(d => asRecord(d).model) : []);
    const [{ loadBeltDescriptorData }] = await loadCore(input.builderRoot, ['belt-driver/index.js']);
    if (models.has('xy-belt')) await loadCore(input.builderRoot, ['belt-driver/xy_belt_model.js']);
    if (models.has('z-belt')) await loadCore(input.builderRoot, ['belt-driver/z_belt_model.js']);
    await loadBeltDescriptorData(input.smartObjects, projectBase, sourceJson);
  }
  const smartKinds = new Set(stagesList.flatMap(s => asList<Json>(s.smartObjects)).map(r => r.kind).filter((kind): kind is string => typeof kind === 'string' && kind.length > 0));
  for (const kind of smartKinds) {
    await contextGeneratorByKind(kind)?.prepareNode?.({
      builderRoot: input.builderRoot,
      standardComponentsDir: standardComponentsRoot(),
      readBytes: sourceBytes,
    });
  }
  const matrix = input.matrix as never;
  const configs = [...new Map(matrixBuildConfigs(matrix).map(c => {
    const v = canonicalBuildConfig(matrix, c);
    return [JSON.stringify(v), v] as const;
  })).values()].filter(c => Object.entries(input.config || {}).every(([k, v]) => (c as Record<string, unknown>)[k] === v));
  if (!configs.length) throw Error('No valid configurations match the requested filters');
  const geometries: Json[] = [];
  const states: Json[] = [];
  const frames: Json[] = [];
  const cases: Json[] = [];
  const uniqNum = (xs: number[]): number[] => [...new Set(xs)].sort((a, b) => a - b);
  const geometryMap = new Map<string, number>();
  const stateMap = new Map<string, number>();
  const frameMap = new Map<string, number>();
  const caseMap = new Map<string, number>();
  const intern = (map: Map<string, number>, list: Json[], key: string, make: () => Json): number => memo(map, key, () => {
    const id = list.length;
    list.push(make());
    return id;
  });
  const coverage = steps.map(({ s }) => ({ stepKey: s.key, admitted: 0, unadmitted: 0 }));
  let stateUses = 0;
  let fitRequests = 0;
  let verifiedFits = 0;
  let maxFitError = 0;
  const geometryId = (mesh: InstanceType<typeof THREE.Mesh>, dynamic: boolean): number => {
    const g = mesh.geometry;
    const p = present(g.attributes.position, 'mesh position attribute');
    const idx = g.index;
    const count = Math.min(Number.isFinite(g.drawRange.count) ? g.drawRange.count : Infinity, idx?.count ?? p.count);
    const start = g.drawRange.start || 0;
    const token = dynamic ? sha256(JSON.stringify([Array.from(p.array as ArrayLike<number>), idx ? Array.from(idx.array as ArrayLike<number>) : null, start, count])) : g.uuid;
    return intern(geometryMap, geometries, token, () => {
      const positions: number[] = [], indices: number[] = [];
      for (let n = 0; n < p.count; n++) positions.push(p.getX(n), p.getY(n), p.getZ(n));
      for (let n = start; n < start + count; n++) indices.push(idx ? idx.getX(n) : n);
      if (dynamic || !g.boundingBox) g.computeBoundingBox();
      const box = nonNull(g.boundingBox, 'geometry bounding box');
      return { positions, indices, bounds: [box.min.toArray(), box.max.toArray()] };
    });
  };
  const capture = (vi: number, i: number): { scene: number[]; fit: number[] } => {
    const scene: number[] = [], fit: number[] = [];
    registry().forEach((entry, key) => {
      for (const mesh of cellMeshes(entry as never, vi)) {
        if (!mesh.visible || !mesh.parent || !mesh.geometry || !meshInBuild(key, mesh)) continue;
        const geometry = geometryId(mesh, !!entry.smartObject);
        const matrix4 = mesh.matrixWorld.toArray();
        stateUses++;
        const id = intern(stateMap, states, JSON.stringify([key, geometry, matrix4]), () => ({ occurrence: key, geometry, matrix: matrix4 }));
        scene.push(id);
        if (!mesh.userData.noFrame && inVar(entry as never, vi) && inFocus(key, i)) fit.push(id);
      }
    });
    return { scene: uniqNum(scene), fit: uniqNum(fit) };
  };
  const syncRegistry = (sync: (s: never) => { errors: string[] }): void => {
    const res = sync(seq as never);
    if (res.errors.length) throw Error(res.errors.join('; '));
    model.registry = new Map(registry());
    seqState.seqRev = num(seqState.seqRev) + 1;
  };
  const controls = st.controls as { update(): void };
  const applyAt = (i: number, t: number): void => {
    cursor.t = t;
    applyConsumerState(i, t);
    pivot.updateMatrixWorld(true);
  };
  for (const [ci, config] of configs.entries()) {
    model.BUILD = buildSpecFromMatrix(config);
    syncSceneAssetSeats(config);
    cfgState.treeCfg = config;
    cursor.previewVariant = null;
    Object.assign(st, { _logicalBuildPaths: null });
    seqState.seqRev = num(seqState.seqRev) + 1;
    const vi = playbackVariant();
    if (vi == null) throw Error('Configuration has no playback variant');
    cursor.previewVariant = vi;
    if (hasSmart) syncRegistry(syncSmartObjectRegistry);
    if (hasDuplicates) syncRegistry(syncNarrationDuplicateRegistry);
    const rows = seq.steps as never[], stageSteps = new Map<number, number>();
    for (const stageId of new Set(steps.map(({ s }) => String(s.stageId)))) {
      const admitted = (seq.steps as Json[]).flatMap((row, idx) => row.stageId === stageId && stepAffectsBuildVariants(row as never, [vi]) ? [idx] : []);
      const heads = displayedStepIndexes(rows, admitted), shown = new Set(heads);
      for (const idx of admitted) stageSteps.set(idx, heads.indexOf(displayedIndexOf(rows, idx, head => shown.has(head))) + 1);
    }
    for (const [si, { s, i }] of steps.entries()) {
      const stepCoverage = at(coverage, si);
      if (!stepAffectsBuildVariants(s, [vi])) {
        stepCoverage.unadmitted++;
        continue;
      }
      stepCoverage.admitted++;
      const record = nonNull(timeline.timelineRecord(seq as never, i), 'timeline record');
      const visible = new Set(record.finish.visible);
      const cells = buildOverrides(s.bCell as object | undefined);
      for (const key of visible) {
        if (!inBuild(key) || !visIn(s, visible, key, vi, cells)) continue;
        const entry = registry().get(key);
        if (!entry || !(cellMeshes(entry as never, vi) as unknown[]).length) throw Error('Configured visible geometry is missing at ' + String(s.key) + ': ' + key);
      }
      cursor.cur = i;
      cursor.t = 0;
      applyVariantOrient(vi);
      pivot.updateMatrixWorld(true);
      const sample = (t: number) => {
        applyAt(i, t);
        return capture(vi, i);
      };
      const samples = { start: sample(0), finish: sample(1) };
      const fitIds = uniqNum([...samples.start.fit, ...samples.finish.fit]);
      if (!fitIds.length) throw Error('Step ' + String(s.key) + ' aims at parts it does not show (its own aim, or the one it carries on from the step before it in its stage), so it has no picture to check. Name its aim: camera.focus, [] for all it shows.');
      const zoom = effZoom(i, vi);
      const margin = stepHasResolvedFaceHighlights(s, model.BUILD as never) ? STATIC_FACE_FIT_M : FIT_M;
      fitRequests++;
      const frameId = intern(frameMap, frames, JSON.stringify(['step', i, vi, fitIds, zoom, margin, input.aspect]), () => {
        const native = stepFraming(i, vi, margin);
        camera.position.copy(native.pos);
        target.copy(native.target);
        controls.update();
        camera.updateProjectionMatrix();
        return { target: target.toArray(), position: camera.position.toArray(), zoom, margin, aspect: camera.aspect, fov: camera.fov, near: camera.near, far: camera.far, orthographic: orthographicAt(i, vi), matrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray(), fitStates: fitIds };
      });
      if (input.verifyNativeFit) {
        const baseline = stepFraming(i, vi, margin);
        const frame = at(frames, frameId);
        const error = Math.max(baseline.target.distanceTo(new THREE.Vector3().fromArray(frame.target as number[])), baseline.pos.distanceTo(new THREE.Vector3().fromArray(frame.position as number[])));
        maxFitError = Math.max(maxFitError, error);
        verifiedFits++;
        if (error > 1e-6) throw Error('Shared fit diverges from native fit: ' + String(s.key) + ' ' + String(error));
      }
      const context = new Set(timeline.timelineStepContextSmartTargets?.(seq as never, i) ?? []);
      const moving = stepMotionInvolved(s, vi).filter(key => !context.has(key));
      const span = compilePlaybackStep(i).motion.cells[String(vi)]?.span;
      const sampled = new Map<number, number[]>([[0, samples.start.scene], [1, samples.finish.scene]]);
      const groups = playbackSubstepUnits(i, vi, moving).map(u => {
        if (span === undefined || !(span > 0) || !Number.isFinite(span) || u.win.some(v => !Number.isFinite(v)) || u.win[0] < 0 || u.win[1] < u.win[0] || u.win[1] > span) throw Error('Canonical playback motion window is invalid at ' + String(s.key));
        const fractions = u.win.map(v => v / span);
        const boundaries: Json = { spanMs: span, windowMs: u.win, fractions };
        for (const [j, name] of BOUNDARIES.entries()) {
          const t = at(fractions, j);
          if (t !== 0 && t !== 1) boundaries[name] = captureSceneDelta(samples.start.scene, memo(sampled, t, () => sample(t).scene));
        }
        return { id: (u as { id?: string }).id || u.keys.join(','), name: builderCalloutName(seq as never, i, u.keys), members: u.keys, motionBoundaries: boundaries };
      });
      applyAt(i, 1);
      const revealed = new Set([...(record.segment.bridgeBefore?.visibility?.reveal ?? []), ...(record.segment.visibility?.reveal ?? [])]);
      const shown = new Set([...samples.start.scene, ...samples.finish.scene].map(id => String(at(states, id).occurrence)));
      const subjects = (record.stage.narrationDuplicates ?? []).filter(p => p.createdAtStepKey === s.key).map(p => 'tmpdup|' + p.id).filter(k => revealed.has(k) && shown.has(k)).map(k => ({ id: k, name: builderCalloutName(seq as never, i, [k]), members: [k] }));
      const focus = resolveStepFocus(seq.steps as never, i);
      const view = resolveStepView(seq.steps as never, i, vi);
      const stageStep = stageSteps.get(i) ?? 0;
      const signature = JSON.stringify([s.key, stageStep, frameId, samples.start.scene, samples.finish.scene, groups, subjects, focus, view]);
      const found = caseMap.get(signature);
      if (found !== undefined) {
        (at(cases, found).configIds as number[]).push(ci);
        continue;
      }
      const cell = asRecord(asList(model.cells)[vi]);
      const views: unknown = Array.isArray(s.views) ? asList(s.views)[vi] : recordOf(s.views)?.[String(vi)];
      caseMap.set(signature, cases.length);
      cases.push({ cadRootWorld: (cell.group as InstanceType<typeof THREE.Group>).matrixWorld.toArray(), stepKey: s.key, stageId: s.stageId, stageStep, title: s.title || '', index: i, configIds: [ci], frame: frameId, start: samples.start.scene, finish: samples.finish.scene, groups, subjects, focus, view, orientationLink: s.orientationLink || null, explicitView: views != null });
    }
  }
  writeSceneTransport(input.output, input.outputCap ?? fullOutputCap(null), { schemaVersion: 2, geometrySha256, dataSources, generatedMembers, inventory, geometries, states, frames, cases, configs, coverage, statistics: { geometryLoads: 1, uniqueGeometries: geometries.length, occurrenceStateUses: stateUses, uniqueOccurrenceStates: states.length, fitRequests, uniqueFits: frames.length, uniqueCases: cases.length, verifiedFits, maxFitError, seconds: (performance.now() - started) / 1000 }, warnings: [], nodeVersion: process.version });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--backend') await runBackend(JSON.parse(fs.readFileSync(0, 'utf8')) as BackendInput);
  else process.exitCode = await main(argv);
}

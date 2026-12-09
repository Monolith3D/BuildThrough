import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {readSceneTransport, writeSceneTransport} from './scene_transport.ts';
import { builderImport, builderThreeUrl } from './studio_checkout.ts';
import { compareCodePoints, isFilled as truthy, jsonEquals as pyEq, numberValueOf as num, show } from '../json_value.ts';
import { toFixedHalfEven as formatFixed } from '../rounding.ts';
import { foldCase as casefold } from '../text.ts';
import { InputError as ValueError, OperationError as RuntimeError } from '../errors.ts';
import { isInside as isRelativeTo, resolvePath } from '../files.ts';
const { CliParser } = await builderImport<typeof import('../cli_args.ts')>('server/cli_args.ts');
const sortedStr = (values: Iterable<string>): string[] => [...values].sort(compareCodePoints);
const { deepCopy, dumpChunks, dumps, parse, toFloat, isNumber, numberValue } = await builderImport<typeof import('../storage_json.ts')>('server/storage_json.ts');
import { at, got, nonNull, numAt, present } from '../checked.ts';
import { BUILDER_ROOT } from './studio_checkout.ts';
import {
  ArgumentTypeError, CameraFrame, DEFAULT_ASPECT, DEFAULT_ASPECT_LABEL, FAR, FIT_MARGIN, FOV_DEGREES, ISO,
  MESH_OCCLUSION_CONFIRM, MESH_RAY_EPS_MM, MESH_RAY_SAMPLE_FLOOR, NEAR, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V,
  aggregateMetrics, bboxCorners, cornerDepths, dot, inFrameShare, jsonVec, norm, parseAspect, projectPoints, projectedMetrics,
  radians, rayForFrame, rayTriangleDistance, rectArea, rectUnionArea, referenceFovDegrees, round, sub, toRect, transformPoint,
} from './camera_frame.ts';
import type { Float, Mat4, Rect, Triangle, Vec3 } from './camera_frame.ts';
import { frameCoverage, meshHiddenShare, meshTree } from './mesh_visibility.ts';
import { alongDegrees, facingOf, flatPart, travelOf } from './propose_cameras.ts';
import type { PlacedMesh } from './mesh_visibility.ts';
import { EXAMPLE_LIMIT, STEP_LIMIT, FullOutputError, bounded, ephemeralRunDir, exampleOf, fullOutputCap, fullOutputNote, fullOutputPath, writeCappedOutput } from '../check_output.ts';
import { builderFile, folderName, projectModelBase, sourceFile, standardComponentsRoot } from '../project_files.ts';

export {
  ArgumentTypeError, CameraFrame, DEFAULT_ASPECT, DEFAULT_ASPECT_LABEL, FIT_MARGIN, FOV_DEGREES, ISO,
  MESH_OCCLUSION_CONFIRM, NEAR, REFERENCE_FRAME_ASPECT, REFERENCE_TAN_HALF_H, REFERENCE_TAN_HALF_V,
  aggregateMetrics, bboxCorners, inFrameShare, parseAspect, projectPoints, projectedMetrics,
  rayForFrame, rayTriangleDistance, referenceFovDegrees, round, transformPoint,
};
export type { Triangle };

type Json = Record<string, unknown>;
type OcclusionBlocker = { occurrence: string; name: string; rays: number };
type OcclusionResult = {
  boxTested: boolean;
  boxSuspect: boolean;
  boxCoverageFraction: Float | null;
  occlusionTested: boolean;
  meshConfirmed: boolean;
  validRaySamples: number;
  occludedRaySamples: number;
  meshOcclusionFraction: Float | null;
  hiddenBy?: OcclusionBlocker[];
};
type FrameFloorScope = { minFrameMm: Float; focusScope: 'named' | 'none'; applied: boolean; skipped?: string; why?: string };
type FrameFinding = {
  kind: 'frame-too-tight';
  scope: 'step frame';
  configIds: unknown;
  stageId: unknown;
  stageStep: unknown;
  stepKey: unknown;
  title: unknown;
  frameHeightMm: Float;
  frameWidthMm: Float;
  smallestFrameMm: Float;
  minFrameMm: Float;
  zoom: unknown;
  focusExtentMm: unknown;
};
type MirrorDivergence = { centerResidual: Float; screenAreaResidual: Float; inFrameResidual: Float; maxResidual: Float };
type MirrorPairDivergence = MirrorDivergence & { compared: 'focus parts' | 'movers' };
type CameraProvenance = {
  sources: Record<string, string>;
  tools: Record<string, string>;
  modules: Json[];
  project: string | null;
  nodeVersion?: unknown;
};
type StageReport = {
  stageId: string;
  stageLabel: string;
  findingCounts: Record<string, number>;
  steps: Json[];
};
type CameraReportSummary = {
  stages: number;
  steps: number;
  configuredCases: number;
  configurationStepCount: number;
  findings: number;
  findingCounts: Record<string, number>;
  frameFloorSkipped?: Record<string, number>;
};
type CameraReportThresholds = {
  legibilityFloor: Float | null;
  outOfFrameInFrameFraction: Float;
  fullyOutInFrameFraction: Float;
  centerOffset: Float;
  boxCoverageSuspect: Float;
  meshOcclusionConfirm: Float;
  mirrorDivergence: Float;
  focusCutInFrameFraction: Float;
  minFrameMm?: Float;
  allowTight?: string[];
  minFrameScope?: string;
};
type CameraContract = {
  projection: 'perspective';
  fovDegrees: Float;
  near: Float;
  far: Float;
  aspect: Float;
  aspectLabel: string;
  fitMargin: Float;
  isoDirectionTargetToCamera: Float[];
  savedZoomMapping: string;
  fitSamples: string;
  referenceFrameAspect: Float;
  referenceFovDegrees: Float;
  viewportFovDegrees: Float;
  frameSizeMm: string;
  viewportSizeMm: string;
  referenceFrame: string;
};
export type CameraReport = {
  format: string;
  configurations: unknown;
  coverage: Json[];
  reuse: unknown;
  limitations: unknown;
  provenance: CameraProvenance;
  source: { dataset: string | null; sequence: string; sequenceRevision: number; manifest: string; runtime: string; glbSha256: string };
  cameraContract: CameraContract;
  thresholds: CameraReportThresholds;
  calibration: Record<string, unknown>;
  validationResiduals: Json[];
  summary: CameraReportSummary;
  findings: Json[];
  stages: StageReport[];
};
type DescribedState = {
  parts: Json[];
  onScreen: number;
  cutByFrameEdge: number;
  occlusion: Json[];
  occludedUnits: Json[];
  occlusionUntested: number;
  focusPartsOnScreen: boolean;
  focusVisible: boolean;
  nearestShownPart: { occurrence: unknown; name: unknown; depthMm: unknown } | null;
};
export type DescribedCase = Json & {
  format: string;
  partsMoving: unknown;
  camera: Json;
  framedSubjects: { members: unknown; groups: Json[]; states: Record<'start' | 'finish', Json & DescribedState> };
  upDirection: Float[];
  productUpright: boolean;
  declaredGround: Json | null;
  states: Record<'start' | 'finish', DescribedState>;
  limitations: unknown[];
};

export const FORMAT = 'monolith-studio-camera-frame-v2';
const OUT_OF_FRAME_FRACTION = 0.50;
const FULLY_OUT_FRACTION = 0.05;
export const FOCUS_CUT_FRACTION = 0.98;
const CENTER_OFFSET_LIMIT = 0.35;
export const MIRROR_DIVERGENCE_TOLERANCE = 0.03;
const BOX_COVERAGE_SUSPECT = 0.98;
export const OCC_PREFIX = 'occ|';
const BELT_PREFIX = 'belt|';
const LEGACY_CALIBRATION_STAGES: readonly string[] = ['stage_front-idlers-2wd'];
const SELF = import.meta.filename;
const RECORDER = path.join(import.meta.dirname, 'studio_module_recorder.ts');

export const BUILDER_REPO = process.env.MONOLITH_STUDIO_ROOT ? resolvePath(process.env.MONOLITH_STUDIO_ROOT) : BUILDER_ROOT;
const SMART_OBJECTS_FILE = folderName('smartObjects');

const stripOcc = (key: string): string => (key.startsWith(OCC_PREFIX) ? key.slice(OCC_PREFIX.length) : key);
const F = (value: number): Float => toFloat(value);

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
  readonly id: string | null;
  readonly label: string;
  readonly builderRoot: string;
  readonly sequence: string;
  readonly manifest: string;
  readonly glb: string;
  readonly bboxIndex: string;
  readonly decision: string | null;
  readonly smartObjects: string;
  readonly project: string | null;

  constructor(fields: { id: string | null; label: string; builderRoot: string; sequence: string; manifest: string; glb: string; bboxIndex: string; decision: string | null; smartObjects: string; project?: string | null }) {
    this.id = fields.id;
    this.label = fields.label;
    this.builderRoot = fields.builderRoot;
    this.sequence = fields.sequence;
    this.manifest = fields.manifest;
    this.glb = fields.glb;
    this.bboxIndex = fields.bboxIndex;
    this.decision = fields.decision;
    this.smartObjects = fields.smartObjects;
    this.project = fields.project ?? null;
  }

  withOverrides(overrides: { sequence?: string | null; manifest?: string | null; glb?: string | null; bboxIndex?: string | null; decision?: string | null; smartObjects?: string | null } = {}): DatasetInputs {
    const pick = (value: string | null | undefined, fallback: string): string => (value ? resolvePath(value) : fallback);
    return new DatasetInputs({
      id: this.id, label: this.label, builderRoot: this.builderRoot, project: this.project,
      sequence: pick(overrides.sequence, this.sequence), manifest: pick(overrides.manifest, this.manifest), glb: pick(overrides.glb, this.glb),
      bboxIndex: pick(overrides.bboxIndex, this.bboxIndex), decision: overrides.decision ? resolvePath(overrides.decision) : this.decision,
      smartObjects: pick(overrides.smartObjects, this.smartObjects),
    });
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
  } catch (error) {
    if (!(error instanceof registry.DatasetRegistryError)) throw error;
    const known = table ? sortedStr(Object.keys(table.datasets)).join(', ') : '(registry unreadable)';
    throw new DatasetResolutionError(`${error.message}; registered datasets: ${known}`);
  }
  const row = paths.row;
  return new DatasetInputs({
    id: paths.id,
    project: typeof row.project === 'string' && row.project ? row.project : paths.id,
    label: typeof row.label === 'string' && row.label ? row.label : paths.id,
    builderRoot: root, sequence: registry.datasetDocument(root, paths.id, 'sequence'),
    manifest: paths.manifest, glb: paths.glb, bboxIndex: path.join(paths.derivedDir, folderName('boundingBoxes')), decision: paths.matrix,
    smartObjects: path.join(paths.root, folderName('smartObjects')),
  });
}

export function sha256File(file: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

const boxOfPoints = (points: readonly Vec3[]): [Vec3, Vec3] => [
  ([0, 1, 2] as const).map(a => Math.min(...points.map(p => p[a]))) as Vec3, ([0, 1, 2] as const).map(a => Math.max(...points.map(p => p[a]))) as Vec3,
];

const stepKeyOf = (step: Json): string => String(step.key || step._k || step.id || '').trim();

const IDENTITY: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export interface AnalyzerOptions {
  aspect?: number;
  smartObjectsPath?: string | null;
  builderRoot?: string;
  config?: Record<string, string> | null;
  verifyNativeFit?: boolean;
  timeout?: number;
  aspectLabel?: string | null;
  project?: string | null;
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
type CalibrationTarget =
  | { mode: 'floor'; floor: number; stageId: null; source: 'explicit' | 'metadata' }
  | { mode: 'stage'; floor: null; stageId: string; source: 'explicit' | 'metadata' | 'stage-hook' }
  | { mode: 'none'; floor: null; stageId: null; source: null };

function positiveNumber(value: unknown): number | null {
  if (typeof value !== 'number' && !isNumber(value)) return null;
  const parsed = numberValue(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function recordOf(value: unknown): Json | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Json : null;
}

const asRecord = (value: unknown): Json => recordOf(value) ?? {};
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asRecords = (value: unknown): Json[] => (Array.isArray(value) ? value as Json[] : []);
const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value as string[] : []);
const asNumRecord = (value: unknown): Record<string, number> => (recordOf(value) as Record<string, number> | null) ?? {};
const str = (value: unknown): string => (value === null ? 'null' : value === undefined ? 'undefined' : String(value));
const optStr = (value: unknown): string | null => (value === null || value === undefined ? null : str(value));

function metadataCalibration(doc: Record<string, unknown> | null): { floor: number | null; stage: string | null } {
  if (!doc) return { floor: null, stage: null };
  const cal = recordOf(doc['calibration']);
  const floor = positiveNumber(doc['legibilityFloor']) ?? positiveNumber(cal?.['legibilityFloor']);
  const stage = nonEmptyString(doc['legibilityStage']) ?? nonEmptyString(cal?.['stageId']) ?? nonEmptyString(cal?.['legibilityStage']);
  return { floor, stage };
}
export type FocusPart = { occurrence: string; name: string; inFrameFraction: Float; boxInFrameFraction: Float; screenBox: Float[] | null; measuredOn: 'mesh vertices' | 'bounding box' };

interface SceneDelta { remove: number[]; add: number[] }

export function captureSceneDelta(base: readonly number[], sample: readonly number[]): SceneDelta {
  const counts = (values: readonly number[]): Map<number, number> => {
    const out = new Map<number, number>();
    for (const id of values) out.set(id, (out.get(id) ?? 0) + 1);
    return out;
  };
  const missing = (values: readonly number[], other: readonly number[]): number[] => {
    const left = counts(other);
    return values.filter(id => {
      const n = left.get(id) ?? 0;
      if (!n) return true;
      left.set(id, n - 1);
      return false;
    });
  };
  return { remove: missing(base, sample), add: missing(sample, base) };
}

function checkedScene(value: unknown, count: number): number[] {
  if (!Array.isArray(value) || !value.every(isNumber)) throw new ValueError('Invalid native motion-boundary state reference');
  const ids = value.map(numberValue);
  if (!ids.every(id => Number.isSafeInteger(id) && id >= 0 && id < count)) throw new ValueError('Invalid native motion-boundary state reference');
  return ids;
}

export function applySceneDelta(base: readonly number[], raw: unknown, count: number): number[] {
  const source = checkedScene(base, count);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new ValueError('Invalid native motion-boundary scene delta');
  const delta = raw as Record<string, unknown>, remove = checkedScene(delta.remove, count), add = checkedScene(delta.add, count);
  const left = new Map<number, number>();
  for (const id of remove) left.set(id, (left.get(id) ?? 0) + 1);
  const kept = source.filter(id => {
    const n = left.get(id) ?? 0;
    if (!n) return true;
    left.set(id, n - 1);
    return false;
  });
  if ([...left.values()].some(n => n)) throw new ValueError('Native motion-boundary delta removes a state absent from the scene');
  return [...kept, ...add];
}

function numericPair(value: unknown): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new ValueError('Invalid captured Builder motion window');
  const [a, b] = value as unknown[];
  if (!isNumber(a) || !isNumber(b)) throw new ValueError('Invalid native motion-window numbers');
  return [numberValue(a), numberValue(b)];
}

function motionWindow(group: Record<string, unknown>): { raw: Record<string, unknown>; span: number; win: [number, number]; fractions: [number, number] } | undefined {
  if (group.motionBoundaries === undefined) return undefined;
  const source = group.motionBoundaries;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    throw new ValueError('Invalid captured Builder motion window');
  }
  const raw = source as Record<string, unknown>;
  if (!isNumber(raw.spanMs)) throw new ValueError('Invalid native motion-window numbers');
  const span = numberValue(raw.spanMs), win = numericPair(raw.windowMs), fractions = numericPair(raw.fractions);
  if (!Number.isFinite(span) || span <= 0 || ![...win, ...fractions].every(Number.isFinite)
    || fractions.some(v => v < 0 || v > 1) || win[0] < 0 || win[1] < win[0] || win[1] > span || fractions.some((v, i) => Math.abs(v - at(win, i) / span) > 1e-9)) {
    throw new ValueError('Captured motion window disagrees with its native playback span');
  }
  return { raw, span, win, fractions };
}

function cadRoot(item: Record<string, unknown>): { vector: (v: Vec3) => Vec3; point: (p: Vec3) => Vec3 } | null {
  const root = item.cadRootWorld as number[] | undefined;
  if (!root) return null;
  const vector = (v: Vec3): Vec3 => [0, 4, 8].map(i => numAt(root, i) * v[0] + numAt(root, i + 1) * v[1] + numAt(root, i + 2) * v[2]) as Vec3;
  return { vector, point: p => vector(sub(p, [numAt(root, 12), numAt(root, 13), numAt(root, 14)])) };
}

export function motionBoundaryScene(item: Record<string, unknown>, group: Record<string, unknown>, boundary: 'start' | 'finish', count: number): number[] {
  const window = motionWindow(group);
  if (!window) return checkedScene(item[boundary], count);
  const t = window.fractions[boundary === 'start' ? 0 : 1];
  const initial = checkedScene(item.start, count), delta = window.raw[boundary];
  const endpoint = t === 0 ? checkedScene(item.start, count) : t === 1 ? checkedScene(item.finish, count) : undefined;
  if (endpoint) {
    if (delta !== undefined) {
      const actual = applySceneDelta(initial, delta, count), residual = captureSceneDelta(endpoint, actual);
      if (residual.remove.length || residual.add.length) throw new ValueError('Captured motion boundary disagrees with its whole-step endpoint');
    }
    return endpoint;
  }
  if (delta === undefined) throw new ValueError('Native intermediate motion-boundary evidence is missing');
  return applySceneDelta(initial, delta, count);
}

export class CameraAnalyzer {
  readonly sequencePath: string;
  readonly manifestPath: string;
  readonly glbPath: string;
  readonly bboxIndexPath: string | null;
  readonly decisionPath: string;
  readonly smartObjectsPath: string | null;
  readonly builderRoot: string;
  datasetId: string | null = null;
  readonly project: string | null;
  readonly aspect: number;
  readonly aspectLabel: string;
  readonly config: Record<string, string>;
  readonly verifyNativeFit: boolean;
  readonly timeout: number;
  readonly sequenceDocument: Json;
  readonly sequence: Json;
  readonly steps: Json[];
  readonly stepIndex: Map<string, number>;
  readonly stages: Json;
  dataset: Json | null = null;
  provenance: CameraProvenance = { sources: {}, tools: {}, modules: [], project: null };
  sourceHash = '';
  parts: Map<string, Json> = new Map();
  preparedKeys: Set<string> = new Set();
  private readonly basicCache = new Map<string, Json>();
  private readonly geometryCache = new Map<number, Vec3[]>();
  private readonly boundsCache = new Map<string, [Vec3, Vec3] | null>();
  private readonly verticesCache = new Map<number, Vec3[]>();
  private readonly meshBoxCache = new Map<string, Rect | null>();
  private readonly projectionCache = new Map<string, Vec3[]>();
  private readonly occlusionCache = new Map<string, OcclusionResult>();
  private defaultCalibrationCache: CalibrationTarget | undefined;

  static async forDataset(datasetId: string, options: AnalyzerOptions & { overrides?: Parameters<DatasetInputs['withOverrides']>[0] } = {}): Promise<CameraAnalyzer> {
    let inputs = await resolveDatasetPaths(datasetId, options.builderRoot ?? null);
    if (options.overrides) inputs = inputs.withOverrides(options.overrides);
    return CameraAnalyzer.fromInputs(inputs, options);
  }

  static fromInputs(inputs: DatasetInputs, options: AnalyzerOptions = {}): CameraAnalyzer {
    const analyzer = new CameraAnalyzer(inputs.sequence, inputs.manifest, inputs.glb, inputs.bboxIndex, inputs.decision,
      { ...options, smartObjectsPath: inputs.smartObjects, builderRoot: inputs.builderRoot, project: inputs.project });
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
    this.sequenceDocument = asRecord(parse(fs.readFileSync(this.sequencePath, 'utf8')));
    this.sequence = recordOf(this.sequenceDocument.seq) ?? this.sequenceDocument;
    this.steps = [...asRecords(truthy(this.sequence.steps) ? this.sequence.steps : [])];
    this.stepIndex = new Map(this.steps.map((step, index) => [stepKeyOf(step), index]));
    this.stages = { ...asRecord(truthy(this.sequence.stageTimelines) ? this.sequence.stageTimelines : {}) };
  }

  private segmentsOf(stageId: string): Json[] {
    const stage = recordOf(this.stages[stageId]);
    return truthy(stage?.segments) ? asRecords(stage?.segments) : [];
  }

  private tryResolveStage(value: string): string | null {
    const stagesRecord = this.stages as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(stagesRecord, value)) return value;
    const matches = Object.entries(stagesRecord).filter(([, stage]) => {
      const label = recordOf(stage)?.['label'];
      return typeof label === 'string' && casefold(label) === casefold(value);
    }).map(([key]) => key);
    return matches.length === 1 ? at(matches, 0) : null;
  }

  resolveCalibrationTarget(options: { legibilityFloor?: number | null; legibilityStage?: string | null } = {}): CalibrationTarget {
    if (options.legibilityFloor !== null && options.legibilityFloor !== undefined) {
      const floor = num(options.legibilityFloor);
      if (!Number.isFinite(floor) || !(floor > 0)) throw new ValueError('--legibility-floor must be a positive number');
      return { mode: 'floor', floor, stageId: null, source: 'explicit' };
    }
    const explicitStage = nonEmptyString(options.legibilityStage);
    if (explicitStage !== null) {
      return { mode: 'stage', floor: null, stageId: this.resolveStage(explicitStage), source: 'explicit' };
    }
    if (this.defaultCalibrationCache !== undefined) return this.defaultCalibrationCache;
    for (const source of [recordOf(this.sequenceDocument), recordOf(this.sequence)]) {
      const meta = metadataCalibration(source);
      if (meta.floor !== null) return this.defaultCalibrationCache = { mode: 'floor', floor: meta.floor, stageId: null, source: 'metadata' };
      if (meta.stage !== null) {
        const stageId = this.tryResolveStage(meta.stage);
        if (stageId !== null) return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'metadata' };
      }
    }
    if (fs.existsSync(this.manifestPath)) {
      try {
        const manifest = recordOf(parse(fs.readFileSync(this.manifestPath, 'utf8')));
        const meta = metadataCalibration(manifest);
        if (meta.floor !== null) return this.defaultCalibrationCache = { mode: 'floor', floor: meta.floor, stageId: null, source: 'metadata' };
        if (meta.stage !== null) {
          const stageId = this.tryResolveStage(meta.stage);
          if (stageId !== null) return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'metadata' };
        }
      } catch {
        /* ignore unreadable manifest metadata; backendRun validates manifest contents */
      }
    }
    const stagesRecord = this.stages as Record<string, unknown>;
    const rawOrder = recordOf(this.sequence)?.['stageOrder'];
    const stageOrder = Array.isArray(rawOrder) ? rawOrder.filter((id): id is string => typeof id === 'string') : [];
    const orderedStages = [...new Set([...stageOrder, ...Object.keys(stagesRecord)])].filter(id => Object.prototype.hasOwnProperty.call(stagesRecord, id));
    for (const stageId of orderedStages) {
      const stage = recordOf(stagesRecord[stageId]);
      const stageCal = recordOf(stage?.['calibration']);
      if (stage?.['legibilityCalibration'] === true || stage?.['calibrationReference'] === true || stageCal?.['legibility'] === true) {
        return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'stage-hook' };
      }
    }
    for (const stageId of LEGACY_CALIBRATION_STAGES) {
      if (Object.prototype.hasOwnProperty.call(stagesRecord, stageId) && this.segmentsOf(stageId).length > 0) {
        return this.defaultCalibrationCache = { mode: 'stage', floor: null, stageId, source: 'stage-hook' };
      }
    }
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
      const calStage = options.calibrationStage !== undefined
        ? options.calibrationStage
        : (() => {
          const target = this.resolveCalibrationTarget();
          return target.mode === 'stage' ? target.stageId : null;
        })();
      if (calStage !== null && Object.prototype.hasOwnProperty.call(this.stages, calStage)) {
        for (const segment of this.segmentsOf(calStage)) keys.add(str(segment.stepKey));
      }
    }
    for (const step of this.steps) {
      const link = truthy(step.orientationLink) ? asRecord(step.orientationLink) : {};
      if (typeof step.key === 'string' && keys.has(step.key) && link.transform === 'mirror-yz') keys.add(str(link.stepKey));
    }
    if (this.dataset !== null) {
      if ([...keys].every(key => this.preparedKeys.has(key))) {
        this.verifyPreparedSources();
        return null;
      }
      for (const key of this.preparedKeys) keys.add(key);
    }
    const paths = [this.sequencePath, this.manifestPath, this.decisionPath, this.glbPath];
    if (this.smartObjectsPath && fs.existsSync(this.smartObjectsPath)) paths.push(this.smartObjectsPath);
    if (this.datasetId) paths.push(builderFile(this.builderRoot, 'registry'));
    const before = Object.fromEntries(paths.map(file => [file, sha256File(file)]));
    const current = parse(fs.readFileSync(this.sequencePath, 'utf8'));
    if (!pyEq(current, this.sequenceDocument)) throw new RuntimeError('Sequence changed after analyzer creation');
    const owned = Object.fromEntries([SELF, RECORDER].map(file => [file, sha256File(file)]));
    const readJson = (file: string): unknown => parse(fs.readFileSync(file, 'utf8'));
    const payload: Json = {
      builderRoot: this.builderRoot, project: this.project, sequence: current, manifest: readJson(this.manifestPath), matrix: readJson(this.decisionPath),
      geometryPath: this.glbPath, aspect: this.aspect, config: this.config, stepKeys: sortedStr(keys), verifyNativeFit: this.verifyNativeFit,
      smartObjects: this.smartObjectsPath && fs.existsSync(this.smartObjectsPath) ? readJson(this.smartObjectsPath) : null,
    };
    const matrixAxes = asRecords(asRecord(payload.matrix).axes);
    for (const [key, value] of Object.entries(this.config)) {
      const axis = matrixAxes.find(item => item.id === key);
      if (!axis || !asRecords(axis.values).map(item => item.code).includes(value)) throw new ValueError('Unknown configuration filter: ' + key + '=' + value);
    }
    const temp = ephemeralRunDir('camera-frames-transport');
    const output = path.join(temp, 'scene.json'), modules = path.join(temp, 'modules.jsonl');
    payload.output = output;
    payload.outputCap = fullOutputCap(null);
    const env = { ...process.env, MONOLITH_STUDIO_ROOT: this.builderRoot, STUDIO_AUTHORING_MODULE_MANIFEST: modules, STUDIO_AUTHORING_ROOT: this.builderRoot };
    return { command: [process.execPath, '--no-warnings', '--import', pathToFileURL(RECORDER).href, SELF, '--backend'], options: { input: dumps(payload), cwd: this.builderRoot, env, timeoutMs: this.timeout * 1000 },
      keys, temp, output, modules, before, owned };
  }

  private adopt(run: BackendRun, result: { status: number | null; stderr: string }): void {
    const { keys, before, owned } = run;
    let dataset: Json;
    let loaded: Json[];
    try {
      if (result.status) throw new RuntimeError(result.stderr.slice(-4000));
      dataset = readSceneTransport(run.output);
      loaded = fs.readFileSync(run.modules, 'utf8').split(/\r?\n/).filter(line => line).map(line => asRecord(parse(line)));
    } finally {
      fs.rmSync(run.temp, { recursive: true, force: true });
    }
    const dataSources = Object.fromEntries(asRecords(dataset.dataSources).map(record => [str(record.path), str(record.sha256)]));
    for (const record of loaded) {
      const file = str(record.path);
      if (sha256File(file) !== record.sha256) throw new RuntimeError('Runtime changed during camera review: ' + file);
    }
    for (const [file, sha] of Object.entries({ ...before, ...owned, ...dataSources })) {
      if (sha256File(file) !== sha) throw new RuntimeError('Source changed during camera review: ' + file);
    }
    this.provenance = { sources: { ...before, ...dataSources }, tools: owned, modules: loaded, project: this.project, nodeVersion: dataset.nodeVersion };
    this.sourceHash = present(before[this.glbPath], 'geometry source hash');
    this.dataset = dataset;
    this.preparedKeys = keys;
    this.parts = new Map(asRecords(dataset.inventory).map(row => [stripOcc(str(row.key)), row]));
    for (const state of asRecords(dataset.states)) {
      const key = stripOcc(str(state.occurrence));
      if (!this.parts.has(key)) this.parts.set(key, { key: state.occurrence, name: state.occurrence });
    }
    this.basicCache.clear(); this.geometryCache.clear(); this.boundsCache.clear(); this.projectionCache.clear(); this.occlusionCache.clear();
    this.verticesCache.clear(); this.meshBoxCache.clear();
  }

  private verifyPreparedSources(): void {
    const sources: Record<string, string> = { ...this.provenance.sources, ...this.provenance.tools };
    for (const row of this.provenance.modules) sources[str(row.path)] = str(row.sha256);
    for (const [file, sha] of Object.entries(sources)) {
      if (sha256File(file) !== sha) throw new RuntimeError('Source changed after camera preparation: ' + file);
    }
  }

  get data(): Json {
    if (this.dataset === null) throw new RuntimeError('camera review has not been prepared');
    return this.dataset;
  }

  camera(frameId: number): CameraFrame {
    const frame = at(this.data.frames as Json[], frameId);
    const m = (frame.matrixWorld as unknown[]).map(num), p = (frame.projectionMatrix as unknown[]).map(num);
    const target = (frame.target as unknown[]).map(num) as Vec3, position = (frame.position as unknown[]).map(num) as Vec3;
    return new CameraFrame({
      target, position, right: [numAt(m, 0), numAt(m, 1), numAt(m, 2)], up: [numAt(m, 4), numAt(m, 5), numAt(m, 6)], outward: [numAt(m, 8), numAt(m, 9), numAt(m, 10)],
      aspect: num(frame.aspect), fovDegrees: frame.fov as Float, tanVertical: 1 / numAt(p, 5), tanHorizontal: 1 / numAt(p, 0),
      distance: norm(sub(position, target)), zoom: num(frame.zoom), margin: num(frame.margin), orthographic: frame.orthographic === true,
      ...(frame.near !== null && frame.near !== undefined ? { near: num(frame.near) } : {}),
    });
  }

  private geometry(geometryId: number): Vec3[] {
    let cached = this.geometryCache.get(geometryId);
    if (cached === undefined) this.geometryCache.set(geometryId, cached = bboxCorners((at(this.data.geometries as Json[], geometryId).bounds as unknown[][]).map(row => row.map(num))));
    return cached;
  }

  private stateMatrix(record: Json): Mat4 {
    return (record.matrix as unknown[]).map(num);
  }

  private unitSolids(scene: readonly number[], members: ReadonlySet<string>): Map<string, Vec3[][]> {
    const out = new Map<string, Vec3[][]>();
    for (const sid of scene) {
      const record = at(this.data.states as Json[], sid), key = stripOcc(String(record.occurrence));
      if (!members.has(key)) continue;
      const solids = out.get(key) ?? [];
      solids.push(this.worldCorners(record));
      out.set(key, solids);
    }
    return out;
  }

  private worldCorners(record: Json): Vec3[] {
    const corners = this.geometry(num(record.geometry)), matrix = this.stateMatrix(record);
    return corners.map(corner => transformPoint(corner, matrix));
  }

  private focusBox(frameId: number): Json | null {
    const states = (at(this.data.frames as Json[], frameId).fitStates ?? []) as unknown[];
    if (!states.length) return null;
    const low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (const sid of states) {
      for (const world of this.worldCorners(at(this.data.states as Json[], num(sid)))) {
        for (const axis of [0, 1, 2] as const) {
          low[axis] = Math.min(low[axis], world[axis]);
          high[axis] = Math.max(high[axis], world[axis]);
        }
      }
    }
    const size = sub(high, low);
    return { focusStates: states.length, focusBoxMm: { dx: round(size[0]), dy: round(size[1]), dz: round(size[2]) }, focusExtentMm: round(Math.max(...size)) };
  }

  private stateRecords(stateIds: unknown[], frameId: number): Json[] {
    const records: Json[] = [];
    const camera = this.camera(frameId);
    const byOcc = new Map<string, Vec3[][]>();
    for (const raw of stateIds) {
      const sid = num(raw);
      const state = at(this.data.states as Json[], sid);
      const key = String(state.occurrence);
      const token = `${sid},${frameId}`;
      let projected = this.projectionCache.get(token);
      if (projected === undefined) {
        projected = projectPoints(this.worldCorners(state), camera);
        this.projectionCache.set(token, projected);
      }
      const list = byOcc.get(key) ?? [];
      list.push(projected);
      byOcc.set(key, list);
    }
    for (const [key, points] of byOcc) {
      const projected = points.flat();
      const part = got(this.parts, stripOcc(key));
      records.push({ occurrence: key, name: truthy(part.name) ? part.name : key, cornersNormalized: projected.map(row => row.map(F)), ...projectedMetrics(projected) });
    }
    const ranked = records.filter(row => row.depth !== null && row.depth !== undefined).map((row, index) => ({ row, index }))
      .sort((a, b) => num(a.row.depth) - num(b.row.depth) || a.index - b.index);
    const ranks = new Map(ranked.map(({ row }, index) => [str(row.occurrence), index + 1]));
    for (const row of records) row.depthRank = ranks.get(str(row.occurrence)) ?? null;
    return records;
  }

  private vertices(geometryId: number): Vec3[] {
    let cached = this.verticesCache.get(geometryId);
    if (cached === undefined) {
      const positions = (at(this.data.geometries as Json[], geometryId).positions ?? []) as unknown[];
      cached = [];
      for (let i = 0; i + 2 < positions.length; i += 3) cached.push([num(positions[i]), num(positions[i + 1]), num(positions[i + 2])]);
      this.verticesCache.set(geometryId, cached);
    }
    return cached;
  }

  private meshScreenBox(sid: number, frameId: number): Rect | null | undefined {
    const token = `${sid},${frameId}`;
    if (this.meshBoxCache.has(token)) return this.meshBoxCache.get(token);
    const state = at(this.data.states as Json[], sid);
    const vertices = this.vertices(num(state.geometry));
    if (!vertices.length) return undefined;
    const matrix = this.stateMatrix(state);
    const projected = projectPoints(vertices.map(vertex => transformPoint(vertex, matrix)), this.camera(frameId));
    let rect: Rect | null = null;
    for (const [x, y, depth] of projected) {
      if (!(Number.isFinite(x) && Number.isFinite(y) && depth > NEAR)) continue;
      rect = rect === null ? [x, y, x, y] : [Math.min(rect[0], x), Math.min(rect[1], y), Math.max(rect[2], x), Math.max(rect[3], y)];
    }
    this.meshBoxCache.set(token, rect);
    return rect;
  }

  focusParts(caseId: number): Record<'start' | 'finish', FocusPart[]> {
    const item = at(this.data.cases as Json[], caseId), frame = num(item.frame);
    const fit = new Set(((at(this.data.frames as Json[], frame).fitStates ?? []) as unknown[]).map(num));
    const describe = (stateIds: unknown[]): FocusPart[] => {
      const byOcc = new Map<string, number[]>();
      for (const raw of stateIds) {
        const sid = num(raw);
        if (!fit.has(sid)) continue;
        const key = String(at(this.data.states as Json[], sid).occurrence);
        byOcc.set(key, [...(byOcc.get(key) ?? []), sid]);
      }
      return [...byOcc].map(([occurrence, sids]): FocusPart => {
        const record = at(this.stateRecords(sids, frame), 0);
        const name = String(record.name), boxFraction = record.inFrameFraction as Float;
        const boxes = sids.map(sid => this.meshScreenBox(sid, frame));
        if (boxes.some(box => box === undefined)) {
          return { occurrence, name, inFrameFraction: boxFraction, boxInFrameFraction: boxFraction, screenBox: record.screenBox as Float[] | null, measuredOn: 'bounding box' };
        }
        const shown = boxes.filter((box): box is Rect => box !== null && box !== undefined);
        const rect: Rect | null = shown.length
          ? [Math.min(...shown.map(box => box[0])), Math.min(...shown.map(box => box[1])), Math.max(...shown.map(box => box[2])), Math.max(...shown.map(box => box[3]))]
          : null;
        return {
          occurrence, name, inFrameFraction: round(rect === null ? 0.0 : inFrameShare(rect)),
          boxInFrameFraction: boxFraction, screenBox: rect ? jsonVec(rect) : null, measuredOn: 'mesh vertices',
        };
      });
    };
    return { start: describe(item.start as unknown[]), finish: describe(item.finish as unknown[]) };
  }

  focusMetrics(caseId: number): Record<'start' | 'finish', Json> {
    const item = at(this.data.cases as Json[], caseId), frame = num(item.frame);
    const fit = new Set(((at(this.data.frames as Json[], frame).fitStates ?? []) as unknown[]).map(num));
    const shown = (stateIds: unknown[]): Json => aggregateMetrics(this.stateRecords(stateIds.filter(sid => fit.has(num(sid))), frame));
    return { start: shown(item.start as unknown[]), finish: shown(item.finish as unknown[]) };
  }

  private *displayTriangles(occId: string, state: unknown[]): Generator<Triangle, void> {
    const ids = state.map(num).filter(sid => stripOcc(String(at(this.data.states as Json[], sid).occurrence)) === occId);
    for (const sid of ids) {
      const record = at(this.data.states as Json[], sid);
      const g = at(this.data.geometries as Json[], num(record.geometry)), positions = (g.positions as unknown[]).map(num), indices = (g.indices as unknown[]).map(num);
      const matrix = this.stateMatrix(record);
      const point = (index: number): Vec3 => transformPoint([numAt(positions, 3 * index), numAt(positions, 3 * index + 1), numAt(positions, 3 * index + 2)], matrix);
      for (let i = 0; i + 2 < indices.length; i += 3) yield [point(numAt(indices, i)), point(numAt(indices, i + 1)), point(numAt(indices, i + 2))];
    }
  }

  private compatibleWithAny(_candidate: string, _movers: Set<string>): boolean {
    return true;
  }

  occlusion(members: Set<string>, metrics: Json, records: Json[], state: unknown[], camera: CameraFrame | null): OcclusionResult {
    const untested: OcclusionResult = {
      boxTested: false, boxSuspect: false, boxCoverageFraction: null, occlusionTested: false, meshConfirmed: false,
      validRaySamples: 0, occludedRaySamples: 0, meshOcclusionFraction: null,
    };
    const targetRect = metrics.clippedScreenBox as unknown[] | null | undefined;
    const targetDepth = metrics.depth;
    if (!targetRect || !truthy(targetRect) || targetDepth === null || targetDepth === undefined) return { ...untested };
    const far = records.filter(row => members.has(stripOcc(str(row.occurrence)))).map(row => cornerDepths(row, Math.max)).filter(Number.isFinite);
    const targetFar = far.length ? Math.max(...far) : num(targetDepth);
    const candidates = records.filter(row => !members.has(stripOcc(str(row.occurrence))) && truthy(row.clippedScreenBox)
      && row.depth !== null && row.depth !== undefined && cornerDepths(row, Math.min) < targetFar - MESH_RAY_EPS_MM
      && this.compatibleWithAny(stripOcc(str(row.occurrence)), members));
    const target = toRect(targetRect.map(num));
    const targetArea = rectArea(target);
    const coverage = targetArea > 0 ? rectUnionArea(candidates.map(row => row.clippedScreenBox as unknown[]), target) / targetArea : 0.0;
    const suspect = coverage >= BOX_COVERAGE_SUSPECT;
    const result: OcclusionResult = { ...untested, boxTested: true, boxSuspect: suspect, boxCoverageFraction: round(coverage) };
    if (!(coverage > 0)) return result;
    if (camera === null) throw new Error('Internal error: the occlusion rays need a camera.');
    const meshes = (id: string): PlacedMesh[] => [{ tree: meshTree([...this.displayTriangles(id, state)]), inverse: IDENTITY }];
    const unit = sortedStr([...members].filter(member => this.parts.has(member))), blockers = candidates.map(row => stripOcc(str(row.occurrence)));
    const own = unit.flatMap(meshes), box = own.flatMap(({ tree }) => tree.root ? [tree.root.bounds] : []);
    const boxes = new Map<string, [Vec3, Vec3]>(box.length ? [['', [[0, 1, 2].map(a => Math.min(...box.map(b => b[a] ?? 0))) as Vec3, [3, 4, 5].map(a => Math.max(...box.map(b => b[a] ?? 0))) as Vec3]]] : []);
    for (const id of blockers) {
      const token = `${id}:${state.map(num).filter(sid => stripOcc(str(at(asRecords(this.data.states), sid).occurrence)) === id).join(',')}`;
      let bounds = this.boundsCache.get(token);
      if (bounds === undefined) {
        const low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity]; let found = false;
        for (const triangle of this.displayTriangles(id, state)) for (const point of triangle) {
          found = true;
          for (const a of [0, 1, 2] as const) { low[a] = Math.min(low[a], point[a]); high[a] = Math.max(high[a], point[a]); }
        }
        this.boundsCache.set(token, bounds = found ? [low, high] : null);
      }
      if (bounds) boxes.set(id, bounds);
    }
    const measured = meshHiddenShare(camera, '', blockers, { boxes, meshes: key => key === '' ? own : meshes(key) }, undefined, true);
    if (!measured) return result;
    const names = new Map(candidates.map(row => [stripOcc(str(row.occurrence)), { occurrence: str(row.occurrence), name: str(row.name ?? row.occurrence) }]));
    const hiddenBy: OcclusionBlocker[] = Object.entries(measured.by ?? {}).sort(([x, a], [y, b]) => b - a || (x < y ? -1 : 1))
      .map(([id, rays]) => ({ ...(names.get(id) ?? { occurrence: id, name: id }), rays }));
    const occluded = hiddenBy.reduce((n, row) => n + row.rays, 0);
    return {
      ...result,
      occlusionTested: true, meshConfirmed: measured.rays >= MESH_RAY_SAMPLE_FLOOR && measured.share >= MESH_OCCLUSION_CONFIRM,
      validRaySamples: measured.rays, occludedRaySamples: occluded, meshOcclusionFraction: round(measured.share), hiddenBy,
    };
  }

  private allMovers(moverGroups: Json[], recordsByState: Record<string, Json[]>): Json {
    const members = new Set(moverGroups.flatMap(group => asStrings(group.members).map(stripOcc)));
    return {
      members: sortedStr(members).map(member => (member.startsWith(OCC_PREFIX) || member.startsWith(BELT_PREFIX) || member.startsWith('tmpdup|') ? member : OCC_PREFIX + member)),
      states: Object.fromEntries(Object.entries(recordsByState).map(([state, records]) => [state, aggregateMetrics(records.filter(row => members.has(stripOcc(str(row.occurrence)))))])),
    };
  }

  private groupRecords(groups: Json[], item: Json, records: Record<string, Json[]>, withOcclusion: boolean): Json[] {
    const frame = num(item.frame);
    const units: Json[] = [];
    const camera = this.camera(frame), root = cadRoot(item);
    for (const group of groups) {
      const window = motionWindow(group);
      const states: Record<'start' | 'finish', Json> = { start: {}, finish: {} };
      const row: Json = { id: group.id, name: group.name, members: group.members, states, ...(window ? { motionBoundaries: { spanMs: window.span, windowMs: window.win, fractions: window.fractions } } : {}) };
      const members = new Set(asStrings(group.members).map(stripOcc)), boxes = { start: new Map<string, [Vec3, Vec3]>(), finish: new Map<string, [Vec3, Vec3]>() };
      for (const name of ['start', 'finish'] as const) {
        const scene = motionBoundaryScene(item, group, name, asArray(this.data.states).length);
        const atBoundary = window ? this.stateRecords(scene, frame) : present(records[name], `boundary records ${name}`);
        const selected = atBoundary.filter(record => members.has(stripOcc(str(record.occurrence))));
        const metric = aggregateMetrics(selected);
        metric.visibleMembers = selected.length;
        const solids = this.unitSolids(scene, members);
        metric.frameShare = round(frameCoverage(camera, [...solids.values()].flat()), 4);
        if (root) {
          for (const [key, placed] of solids) boxes[name].set(key, boxOfPoints(placed.flat().map(root.point)));
          const flat = flatPart(boxes[name]);
          if (flat) metric.facing = { part: str(this.parts.get(flat.key)?.name ?? flat.key), degrees: round(Math.asin(facingOf(flat.normal, root.vector(camera.outward))) * 180 / Math.PI, 1) };
        }
        if (withOcclusion) {
          const token = dumps([scene, frame, sortedStr(members)]);
          let occlusion = this.occlusionCache.get(token);
          if (occlusion === undefined) {
            occlusion = this.occlusion(members, metric, atBoundary, scene, camera);
            this.occlusionCache.set(token, occlusion);
          }
          metric.occlusion = occlusion;
        }
        states[name] = metric;
      }
      const travel = travelOf([...boxes.finish].flatMap(([key, end]) => { const begin = boxes.start.get(key); return begin ? [[begin, end] as const] : []; }));
      if (travel && root) row.alongDeg = round(alongDegrees(root.vector(camera.outward), travel), 1);
      units.push(row);
    }
    return units;
  }

  analyzeCase(caseId: number, withOcclusion = true): Json {
    const cacheKey = `${caseId},${withOcclusion}`;
    const cached = this.basicCache.get(cacheKey);
    if (cached !== undefined) return deepCopy(cached);
    const item = at(asRecords(this.data.cases), caseId);
    const stage = str(item.stageId), key = str(item.stepKey);
    const frame = num(item.frame);
    const records = { start: this.stateRecords(asArray(item.start), frame), finish: this.stateRecords(asArray(item.finish), frame) };
    const camera = this.camera(frame);
    const units = this.groupRecords(asRecords(item.groups), item, records, withOcclusion);
    const subjects = this.groupRecords(asRecords(item.subjects), item, records, withOcclusion);
    const stageObj = asRecord(this.stages[stage]);
    const local = this.segmentsOf(stage).findIndex(segment => segment.stepKey === key);
    const row: Json = {
      stageId: stage, stageLabel: stageObj.label ?? stage, stageStep: typeof item.stageStep === 'number' ? item.stageStep : local + 1, stepKey: key, title: item.title, configIds: item.configIds,
      frameId: item.frame, explicitView: item.explicitView, orientationLink: item.orientationLink, effectiveView: item.view, focus: item.focus,
      camera: camera.toJson(), parts: records, moverGroups: units, subjectGroups: subjects, highlightUnits: [], allMovers: this.allMovers(units, records), allSubjects: this.allMovers(subjects, records), findings: [],
      ...(this.focusBox(frame) ?? {}),
    };
    this.basicCache.set(cacheKey, row);
    return deepCopy(row);
  }

  analyzeStep(stageId: string, localIndex: number): Json {
    this.prepare([[stageId, localIndex]]);
    const key = at(this.segmentsOf(stageId), localIndex).stepKey;
    const rows = asRecords(this.data.cases).flatMap((item, index) => (item.stepKey === key ? [this.analyzeCase(index)] : []));
    if (rows.length !== 1) throw new ValueError('Step has ' + String(rows.length) + ' configured cases; use analyze() or restrict --config');
    return at(rows, 0);
  }

  describeCase(caseId: number): DescribedCase {
    const row = this.analyzeCase(caseId, true);
    const physicalGroups = asRecords(row.moverGroups);
    const nativeGroups = physicalGroups.filter(group => motionWindow(group)).length;
    const item = at(asRecords(this.data.cases), caseId), frame = num(item.frame), camera = this.camera(frame);
    const statesList = asRecords(this.data.states);
    const focused = new Set(asArray(at(asRecords(this.data.frames), frame).fitStates).map(id => str(at(statesList, num(id)).occurrence)));
    const rowParts = asRecord(row.parts);
    const describeState = (name: 'start' | 'finish', groups: Json[], members?: Set<string>): DescribedState => {
      const records = asRecords(rowParts[name]).filter(record => !members || members.has(str(record.occurrence)));
      const parts: Json[] = records.map(record => ({ occurrence: record.occurrence, name: record.name,
        screenBox: record.screenBox, clippedScreenBox: record.clippedScreenBox, inFrameFraction: record.inFrameFraction,
        depth: record.depth, depthRank: record.depthRank, focus: focused.has(str(record.occurrence)) }));
      const onScreen = parts.filter(part => num(part.inFrameFraction) > 0);
      const focus = parts.filter(part => part.focus);
      const occlusion: Json[] = groups.map(group => {
        const window = motionWindow(group);
        const state = asRecord(asRecord(group.states)[name]);
        const evidence = asRecord(state.occlusion);
        const { inFrameFraction, screenAreaFraction, frameShare } = state;
        const facing = recordOf(state.facing);
        return { id: group.id, name: group.name, members: group.members, inFrameFraction, ...(screenAreaFraction !== undefined ? { screenAreaFraction } : {}), frameShare, ...(facing ? { facing } : {}), ...(group.alongDeg !== undefined ? { alongDeg: group.alongDeg as Float } : {}),
          ...(window ? { motionBoundaryProgress: window.fractions[name === 'start' ? 0 : 1], motionWindowMs: window.win } : {}), ...evidence };
      });
      const hidden = occlusion.filter(unit => unit.meshConfirmed);
      return { parts, onScreen: onScreen.length, cutByFrameEdge: onScreen.filter(part => num(part.inFrameFraction) < 1).length,
        occlusion, occludedUnits: hidden, occlusionUntested: occlusion.filter(unit => !truthy(unit.occlusionTested) && (!truthy(unit.boxTested) || truthy(unit.boxSuspect))).length,
        focusPartsOnScreen: focus.length > 0 && focus.every(part => num(part.inFrameFraction) > 0),
        focusVisible: focus.length > 0 && focus.every(part => num(part.inFrameFraction) > 0 && !hidden.some(unit => asArray(unit.members).includes(part.occurrence))),
        nearestShownPart: [...parts].filter(part => part.depth != null).sort((a, b) => num(a.depth) - num(b.depth)).map(part => ({ occurrence: part.occurrence, name: part.name, depthMm: part.depth }))[0] ?? null };
    };
    const describeStates = (groups: Json[], members?: Set<string>): Record<'start' | 'finish', DescribedState> => ({
      start: describeState('start', groups, members),
      finish: describeState('finish', groups, members),
    });
    const allSubjects = asRecord(row.allSubjects), allSubjectsStates = asRecord(allSubjects.states);
    const subjectGroups = asRecords(row.subjectGroups);
    const subjectBase = describeStates(subjectGroups, new Set(asStrings(allSubjects.members)));
    const subjects: Record<'start' | 'finish', Json & DescribedState> = {
      start: { ...asRecord(allSubjectsStates.start), ...subjectBase.start },
      finish: { ...asRecord(allSubjectsStates.finish), ...subjectBase.finish },
    };
    const { findings: _findings, parts: _parts, subjectGroups: _subjectGroups, allSubjects: _allSubjects, ...observations } = row;
    const root = cadRoot(item);
    if (!root) throw new RuntimeError('Camera capture lacks the configured CAD root transform');
    const up = root.vector(camera.up), outward = root.vector(camera.outward);
    const normals: Record<string, Vec3> = { TOP: [0, 0, 1], BOTTOM: [0, 0, -1], FRONT: [0, -1, 0], BACK: [0, 1, 0], LEFT: [-1, 0, 0], RIGHT: [1, 0, 0] };
    const viewGround = recordOf(asRecord(item.view).ground);
    const restsOn = viewGround ? normals[str(viewGround.face)] : undefined;
    const groundUp = restsOn ? [-restsOn[0], -restsOn[1], -restsOn[2]] as Vec3 : [0, 0, 1] as Vec3;
    return { format: FORMAT, ...observations, partsMoving: asRecord(row.allMovers).members,
      ...(nativeGroups ? { motionBoundaryScope: { nativeGroups, wholeStepGroups: physicalGroups.length - nativeGroups } } : {}),
      camera: { ...asRecord(row.camera), coordinateFrame: 'CAD root (mm, Z up)', target: jsonVec(root.point(camera.target)), position: jsonVec(root.point(camera.position)), directionTargetToCamera: jsonVec(outward) },
      framedSubjects: { members: allSubjects.members, groups: subjectGroups, states: subjects },
      upDirection: jsonVec(up), productUpright: !!groundUp && dot(groundUp, up) > 1e-9,
      declaredGround: viewGround ?? null, states: describeStates(physicalGroups),
      limitations: [...asArray(this.data.limitations), 'Occlusion measures physical movers and revealed-copy subjects separately, each unit with the mesh rays of mesh_visibility.ts. Untested is unknown. Nearest shown part is ranked by median projected depth in mm.'] };
  }

  resolveStage(value: string): string {
    if (Object.prototype.hasOwnProperty.call(this.stages, value)) return value;
    const matches = Object.entries(this.stages).filter(([, stage]) => {
      const label = recordOf(stage)?.label;
      return casefold(str(truthy(label) ? label : '')) === casefold(value);
    }).map(([key]) => key);
    if (matches.length === 1) return at(matches, 0);
    throw new ValueError(`unknown or ambiguous stage ${show(value)}`);
  }

  resolveLocalStep(stageId: string, value: string): number {
    const segments = this.segmentsOf(stageId);
    if (/^[0-9]+$/.test(value)) {
      const index = Number.parseInt(value, 10) - 1;
      if (index >= 0 && index < segments.length) return index;
    }
    const matches: number[] = [];
    segments.forEach((segment, index) => {
      const key = String(truthy(segment.stepKey) ? segment.stepKey : '');
      const globalIndex = this.stepIndex.get(key);
      const globalStep = globalIndex !== undefined ? at(this.steps, globalIndex) : undefined;
      const title = globalStep !== undefined ? String(truthy(globalStep.title) ? globalStep.title : '') : '';
      if (value === key || casefold(value) === casefold(title)) matches.push(index);
    });
    if (matches.length === 1) return at(matches, 0);
    throw new ValueError(`unknown or ambiguous stage-local step ${stageId}/${value}`);
  }
}

export function classifyMetric(metric: Json, legibilityFloor: number | null): [string, Json][] {
  const findings: [string, Json][] = [];
  const inFrame = truthy(metric.inFrameFraction) ? num(metric.inFrameFraction) : 0.0;
  if (inFrame < OUT_OF_FRAME_FRACTION) findings.push(['mover-out-of-frame', { level: inFrame <= FULLY_OUT_FRACTION ? 'fully' : 'mostly' }]);
  if (legibilityFloor !== null && legibilityFloor > 0 && (truthy(metric.screenAreaFraction) ? num(metric.screenAreaFraction) : 0.0) + 1.0e-12 < legibilityFloor) findings.push(['mover-below-legibility-floor', {}]);
  const center = (truthy(metric.centerOffset) ? metric.centerOffset : {}) as Json;
  if ((truthy(center.norm) ? num(center.norm) : 0.0) > CENTER_OFFSET_LIMIT) findings.push(['mover-center-far-off-frame', {}]);
  const occlusion = (truthy(metric.occlusion) ? metric.occlusion : {}) as Json;
  if (truthy(occlusion.meshConfirmed)) {
    findings.push(['mover-occluded', {}]);
  } else if (truthy(occlusion.boxSuspect) && !truthy(occlusion.occlusionTested)) {
    findings.push(['mover-occlusion-untested', {}]);
  }
  return findings;
}

const FRAME_FLOOR_SKIPPED: Record<string, string> = {
  unfocused: 'no focus: the fit frames everything visible, so the frame is the subject\'s own size and closeness is not a composition choice',
  allowlisted: 'named in --allow-tight because the view is occlusion-limited',
};

export function frameScope(step: Json): 'named' | 'none' {
  return truthy(step.focus) && asArray(step.focus).length ? 'named' : 'none';
}

export function frameFloorScope(step: Json, minFrameMm: number | null, allow: Set<string>): FrameFloorScope | null {
  if (minFrameMm === null) return null;
  const scope = frameScope(step);
  const skipped = typeof step.stepKey === 'string' && allow.has(step.stepKey) ? 'allowlisted' : scope === 'none' ? 'unfocused' : null;
  const why = skipped ? FRAME_FLOOR_SKIPPED[skipped] : undefined;
  return {
    minFrameMm: round(minFrameMm, 3), focusScope: scope, applied: skipped === null,
    ...(skipped ? { skipped, ...(why !== undefined ? { why } : {}) } : {}),
  };
}

export function frameFinding(step: Json, minFrameMm: number | null, allow: Set<string>): FrameFinding | null {
  const scope = frameFloorScope(step, minFrameMm, allow);
  if (scope === null || !scope.applied) return null;
  const camera = truthy(step.camera) ? asRecord(step.camera) : {};
  const height = camera.frameHeightMm, width = camera.frameWidthMm;
  if (height === null || height === undefined || width === null || width === undefined) return null;
  const smallest = Math.min(num(height), num(width));
  const floor = nonNull(minFrameMm, 'frame floor');
  if (smallest + 1.0e-9 >= floor) return null;
  return {
    kind: 'frame-too-tight', scope: 'step frame', configIds: step.configIds ?? null, stageId: step.stageId ?? null, stageStep: step.stageStep ?? null,
    stepKey: step.stepKey ?? null, title: step.title ?? null, frameHeightMm: round(num(height), 3), frameWidthMm: round(num(width), 3),
    smallestFrameMm: round(smallest, 3), minFrameMm: round(floor, 3), zoom: camera.zoom ?? null, focusExtentMm: step.focusExtentMm ?? null,
  };
}

type FocusCutStep = { configIds?: unknown; stageId?: unknown; stageStep?: unknown; stepKey?: unknown; title?: unknown; focus?: unknown; camera?: unknown };
type FocusCutFinding = {
  kind: 'focus-cut-off'; scope: 'focus part'; configIds: unknown; stageId: unknown; stageStep: unknown; stepKey: unknown; title: unknown;
  boundary: 'start' | 'finish'; occurrence: string; partName: string; inFrameFraction: Float; boxInFrameFraction: Float; measuredOn: FocusPart['measuredOn'];
  screenBox: Float[] | null; cutEdges: ('left' | 'top' | 'right' | 'bottom')[]; level: 'fully' | 'partly'; zoom: unknown;
};

export function focusCutFindings(step: FocusCutStep, parts: Partial<Record<'start' | 'finish', readonly FocusPart[]>>): FocusCutFinding[] {
  if (frameScope(step) !== 'named') return [];
  const camera = (truthy(step.camera) ? step.camera : {}) as { zoom?: unknown };
  const findings: FocusCutFinding[] = [];
  for (const boundary of ['start', 'finish'] as const) {
    for (const part of parts[boundary] ?? []) {
      const fraction = num(part.inFrameFraction);
      if (fraction >= FOCUS_CUT_FRACTION) continue;
      const box = part.screenBox;
      const edges = box ? ([['left', num(box[0]) < 0], ['top', num(box[1]) < 0], ['right', num(box[2]) > 1], ['bottom', num(box[3]) > 1]] as const)
        .filter(([, cut]) => cut).map(([edge]) => edge) : [];
      findings.push({
        kind: 'focus-cut-off', scope: 'focus part', configIds: step.configIds ?? null, stageId: step.stageId ?? null, stageStep: step.stageStep ?? null,
        stepKey: step.stepKey ?? null, title: step.title ?? null, boundary, occurrence: part.occurrence, partName: part.name,
        inFrameFraction: part.inFrameFraction, boxInFrameFraction: part.boxInFrameFraction, measuredOn: part.measuredOn,
        screenBox: box, cutEdges: edges, level: fraction <= FULLY_OUT_FRACTION ? 'fully' : 'partly', zoom: camera.zoom ?? null,
      });
    }
  }
  return findings;
}

function mirrorDivergence(source: Json, target: Json): MirrorDivergence {
  const sourceCenter = source.center as unknown[] | null | undefined, targetCenter = target.center as unknown[] | null | undefined;
  if (!sourceCenter || !targetCenter || !truthy(sourceCenter) || !truthy(targetCenter)) return { centerResidual: F(1.0), screenAreaResidual: F(1.0), inFrameResidual: F(1.0), maxResidual: F(1.0) };
  const center = Math.hypot(num(targetCenter[0]) - (1.0 - num(sourceCenter[0])), num(targetCenter[1]) - num(sourceCenter[1]));
  const value = (row: Json, key: string): number => (truthy(row[key]) ? num(row[key]) : 0.0);
  const area = Math.abs(value(target, 'screenAreaFraction') - value(source, 'screenAreaFraction'));
  const inFrame = Math.abs(value(target, 'inFrameFraction') - value(source, 'inFrameFraction'));
  return { centerResidual: round(center), screenAreaResidual: round(area), inFrameResidual: round(inFrame), maxResidual: round(Math.max(center, area, inFrame)) };
}

type MirrorSide = { movers: Json; focus: Record<'start' | 'finish', Json> };

export function mirrorPairDivergence(source: MirrorSide, target: MirrorSide, boundary: 'start' | 'finish'): MirrorPairDivergence {
  const moves = (side: MirrorSide): boolean => asArray(side.movers.members).length > 0;
  if (!moves(source) && !moves(target)) return { compared: 'focus parts', ...mirrorDivergence(source.focus[boundary], target.focus[boundary]) };
  const stateOf = (side: MirrorSide): Json => asRecord(asRecord(side.movers.states)[boundary]);
  return { compared: 'movers', ...mirrorDivergence(stateOf(source), stateOf(target)) };
}

function calibrateLegibility(analyzer: CameraAnalyzer, options: { legibilityFloor?: number | null; legibilityStage?: string | null } = {}): Record<string, unknown> {
  const target = analyzer.resolveCalibrationTarget(options);
  if (target.mode === 'floor') {
    return {
      stageId: null,
      method: target.source === 'explicit'
        ? 'explicit legibility floor; numerical reference, not readability proof'
        : 'configured dataset legibility floor; numerical reference, not readability proof',
      legibilityFloor: F(target.floor),
      available: true,
      rows: [],
    };
  }
  if (target.mode === 'stage') {
    const rows: Record<string, unknown>[] = [];
    const cases = analyzer.data.cases as Record<string, unknown>[];
    cases.forEach((item, index) => {
      if (item['stageId'] !== target.stageId) return;
      const step = analyzer.analyzeCase(index, false) as Record<string, unknown>;
      for (const group of (step['moverGroups'] ?? []) as Record<string, unknown>[]) {
        const states = (group['states'] ?? {}) as Record<string, Record<string, unknown>>;
        for (const [name, metric] of Object.entries(states)) {
          if (truthy(metric['visibleMembers']) && num(metric['screenAreaFraction'] ?? 0) > 0) {
            rows.push({
              stepKey: step['stepKey'], configIds: step['configIds'], moverGroup: group['id'],
              boundary: name, screenAreaFraction: metric['screenAreaFraction'],
            });
          }
        }
      }
    });
    if (!rows.length) {
      return {
        stageId: target.stageId,
        method: 'calibration stage has no visible moving units; legibility calibration unavailable',
        legibilityFloor: null,
        available: false,
        rows: [],
      };
    }
    let floor = at(rows, 0)['screenAreaFraction'] as Float;
    for (const row of rows) {
      if (num(row['screenAreaFraction']) < num(floor)) floor = row['screenAreaFraction'] as Float;
    }
    return {
      stageId: target.stageId,
      method: 'minimum configured calibration-stage mover area; numerical reference, not readability proof',
      legibilityFloor: floor,
      available: true,
      rows,
    };
  }
  return {
    stageId: null,
    method: 'calibration unavailable; no legibility reference stage or floor configured',
    legibilityFloor: null,
    available: false,
    rows: [],
  };
}

const increment = (counts: Record<string, number>, key: string): void => { counts[key] = (counts[key] ?? 0) + 1; };

export function analyze(analyzer: CameraAnalyzer, selected: Selected[], options: { minFrameMm?: number | null; allowTight?: readonly string[]; legibilityFloor?: number | null; legibilityStage?: string | null } = {}): CameraReport {
  const minFrameMm = options.minFrameMm ?? null;
  const calOptions = { legibilityFloor: options.legibilityFloor ?? null, legibilityStage: options.legibilityStage ?? null };
  const calTarget = analyzer.resolveCalibrationTarget(calOptions);
  analyzer.prepare(selected, calTarget.mode === 'stage' ? { calibrationStage: calTarget.stageId } : { skipCalibration: true });
  const dataset = analyzer.data;
  const calibrationResult = calibrateLegibility(analyzer, calOptions);
  const floor = calibrationResult['available'] === true && calibrationResult['legibilityFloor'] !== null && calibrationResult['legibilityFloor'] !== undefined
    ? num(calibrationResult['legibilityFloor'])
    : null;
  const wanted = new Set(selected.map(([stage, index]) => str(at(asRecords(asRecord(analyzer.stages[stage]).segments), index).stepKey)));
  const selectedCases = asRecords(dataset.cases).flatMap((item, index) => (typeof item.stepKey === 'string' && wanted.has(item.stepKey) ? [index] : []));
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
  for (const step of selectedRows) {
    for (const group of asRecords(step.moverGroups)) {
      const states = asRecord(group.states);
      for (const boundary of ['start', 'finish'] as const) {
        const metric = asRecord(states[boundary]);
        for (const [kind, details] of classifyMetric(metric, floor)) {
          const finding: Json = {
            kind, configIds: step.configIds, stageId: step.stageId, stageStep: step.stageStep, stepKey: step.stepKey, moverGroup: group.id,
            moverName: group.name, boundary, inFrameFraction: metric.inFrameFraction ?? null, screenAreaFraction: metric.screenAreaFraction ?? null,
            centerOffset: metric.centerOffset ?? null, depthRank: metric.depthRank ?? null, occlusion: metric.occlusion ?? null, ...details,
          };
          pushFinding(step, finding);
        }
      }
    }
  }

  const allow = new Set((options.allowTight ?? []).filter(key => key));
  const floorSkipped: Record<string, number> = {};
  for (const step of selectedRows) {
    step.focusScope = frameScope(step);
    const scope = frameFloorScope(step, minFrameMm, allow);
    if (scope !== null) {
      step.frameFloor = scope;
      if (scope.skipped) increment(floorSkipped, scope.skipped);
    }
    const finding = frameFinding(step, minFrameMm, allow);
    if (finding !== null) pushFinding(step, finding);
  }

  selectedRows.forEach((step, index) => {
    if (frameScope(step) !== 'named') return;
    for (const finding of focusCutFindings(step, analyzer.focusParts(at(selectedCases, index)))) pushFinding(step, finding);
  });

  const selectedByKey = new Map<string, number[]>();
  asRecords(dataset.cases).forEach((item, index) => {
    const key = str(item.stepKey);
    const list = selectedByKey.get(key) ?? [];
    list.push(index);
    selectedByKey.set(key, list);
  });
  for (const [targetIndex, target] of selectedRows.entries()) {
    const link = truthy(target.orientationLink) ? asRecord(target.orientationLink) : {};
    if (link.transform !== 'mirror-yz') continue;
    for (const sourceId of (typeof link.stepKey === 'string' ? selectedByKey.get(link.stepKey) : undefined) ?? []) {
      const sourceCase = at(asRecords(dataset.cases), sourceId);
      const targetIds = new Set(asArray(target.configIds).map(num));
      const common = [...new Set(asArray(sourceCase.configIds).map(num))].filter(id => targetIds.has(id)).sort((a, b) => a - b);
      if (!common.length) continue;
      const source = analyzer.analyzeCase(sourceId, false);
      const sourceSide: MirrorSide = { movers: asRecord(source.allMovers), focus: analyzer.focusMetrics(sourceId) };
      const targetSide: MirrorSide = { movers: asRecord(target.allMovers), focus: analyzer.focusMetrics(at(selectedCases, targetIndex)) };
      for (const boundary of ['start', 'finish'] as const) {
        const residual = mirrorPairDivergence(sourceSide, targetSide, boundary);
        if (num(residual.maxResidual) > MIRROR_DIVERGENCE_TOLERANCE) {
          const finding: Json = { kind: 'mirror-linked-framing-divergence', stageId: target.stageId, stageStep: target.stageStep, stepKey: target.stepKey, configIds: common, sourceStepKey: source.stepKey, boundary, ...residual };
          pushFinding(target, finding);
        }
      }
    }
  }

  const residualCandidates: Json[] = [];
  const seenStages = new Set<string>();
  const ordered = selectedRows.map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const sa = str(a.row.stageId), sb = str(b.row.stageId);
      return sa < sb ? -1 : sa > sb ? 1 : num(a.row.stageStep) - num(b.row.stageStep) || a.index - b.index;
    }).map(({ row }) => row);
  for (const row of ordered) {
    const stageId = str(row.stageId);
    if (!truthy(row.explicitView) || seenStages.has(stageId)) continue;
    const metric = asRecord(asRecord(asRecord(row.allMovers).states).finish);
    if (truthy(metric.centerOffset)) {
      const offset = asRecord(metric.centerOffset);
      residualCandidates.push({
        stageId: row.stageId, stageStep: row.stageStep, stepKey: row.stepKey, movers: asRecords(row.moverGroups).map(group => group.name),
        dx: offset.dx, dy: offset.dy, residual: offset.norm,
      });
      seenStages.add(stageId);
    }
  }
  const validation = residualCandidates.map((row, index) => ({ row, index })).sort((a, b) => num(a.row.residual) - num(b.row.residual) || a.index - b.index).slice(0, 3).map(({ row }) => row);

  const stagesOut: StageReport[] = [];
  for (const [stageId, stage] of Object.entries(analyzer.stages)) {
    const rows = selectedRows.filter(row => row.stageId === stageId);
    if (rows.length) {
      const counts: Record<string, number> = {};
      for (const row of rows) for (const finding of asRecords(row.findings)) increment(counts, str(finding.kind));
      const label = recordOf(stage)?.label;
      stagesOut.push({ stageId, stageLabel: str(truthy(label) ? label : stageId), findingCounts: counts, steps: rows });
    }
  }
  const counts: Record<string, number> = {};
  for (const finding of flatFindings) increment(counts, str(finding.kind));
  const rev = analyzer.sequenceDocument._rev;
  return {
    format: FORMAT,
    configurations: dataset.configs,
    coverage: asRecords(dataset.coverage).filter(row => typeof row.stepKey === 'string' && wanted.has(row.stepKey)),
    reuse: dataset.statistics,
    limitations: dataset.limitations,
    provenance: analyzer.provenance,
    source: {
      dataset: analyzer.datasetId, sequence: analyzer.sequencePath, sequenceRevision: truthy(rev) ? Math.trunc(num(rev)) : 0,
      manifest: analyzer.manifestPath, runtime: analyzer.builderRoot, glbSha256: analyzer.sourceHash,
    },
    cameraContract: {
      projection: 'perspective', fovDegrees: F(FOV_DEGREES), near: F(NEAR), far: F(FAR), aspect: round(analyzer.aspect), aspectLabel: analyzer.aspectLabel,
      fitMargin: F(FIT_MARGIN), isoDirectionTargetToCamera: jsonVec(ISO),
      savedZoomMapping: 'native Builder motionFramingOf and effective configured zoom',
      fitSamples: 'visible bbox corners at authored start and finish poses',
      referenceFrameAspect: round(REFERENCE_FRAME_ASPECT), referenceFovDegrees: F(FOV_DEGREES),
      viewportFovDegrees: round(referenceFovDegrees(analyzer.aspect), 6),
      frameSizeMm: `the REFERENCE frame in the plane through the focus target - height = 2 * distance * tan(${formatFixed(FOV_DEGREES / 2, 1)} deg), width = height * ${formatFixed(REFERENCE_FRAME_ASPECT, 6)} - guaranteed visible on every device; saved zoom z divides the fit distance, so it scales as 1/z`,
      viewportSizeMm: 'what THIS --aspect shows around that frame, read back from the native projection; extraWidthMm / extraHeightMm are the surplus on each axis',
    referenceFrame: 'one frame for every device: the fit distance does not change with --aspect; a viewport narrower than 4:3 widens its vertical field of view to 2*atan(tan(17.5 deg)*(4/3)/aspect) so the frame\'s full width stays visible',
    },
    thresholds: {
      legibilityFloor: floor !== null ? F(floor) : null, outOfFrameInFrameFraction: F(OUT_OF_FRAME_FRACTION), fullyOutInFrameFraction: F(FULLY_OUT_FRACTION),
      centerOffset: F(CENTER_OFFSET_LIMIT), boxCoverageSuspect: F(BOX_COVERAGE_SUSPECT), meshOcclusionConfirm: F(MESH_OCCLUSION_CONFIRM),
      mirrorDivergence: F(MIRROR_DIVERGENCE_TOLERANCE), focusCutInFrameFraction: F(FOCUS_CUT_FRACTION),
      ...(minFrameMm !== null ? { minFrameMm: F(minFrameMm), allowTight: sortedStr(allow), minFrameScope: 'steps whose resolved focus names a subject; unfocused steps are out of scope' } : {}),
    },
    calibration: calibrationResult,
    validationResiduals: validation,
    summary: {
      stages: stagesOut.length, steps: wanted.size, configuredCases: selectedRows.length,
      configurationStepCount: selectedRows.reduce((total, row) => total + (row.configIds as unknown[]).length, 0),
      findings: flatFindings.length, findingCounts: counts, ...(minFrameMm !== null ? { frameFloorSkipped: floorSkipped } : {}),
    },
    findings: flatFindings,
    stages: stagesOut,
  };
}

export const VERDICT_FORMAT = 'monolith-studio-camera-frame-verdict-v1';

export function cameraVerdict(result: Json, full: { path: string; bytes: number } | null = null): Json {
  const summary = result.summary as Record<string, unknown>;
  const stages = (result.stages as Record<string, unknown>[]).map(stage => {
    const steps = new Map<string, { stageStep: number; stepKey: string; cases: number; builds: number; findings: number; findingCounts: Record<string, number> }>();
    for (const row of stage['steps'] as Record<string, unknown>[]) {
      const key = String(row['stepKey']);
      const step = steps.get(key) ?? { stageStep: num(row['stageStep']), stepKey: key, cases: 0, builds: 0, findings: 0, findingCounts: {} };
      step.cases++;
      step.builds += (row['configIds'] as unknown[]).length;
      for (const finding of row['findings'] as Record<string, unknown>[]) { step.findings++; increment(step.findingCounts, String(finding['kind'])); }
      steps.set(key, step);
    }
    const all = [...steps.values()].sort((a, b) => a.stageStep - b.stageStep || (a.stepKey < b.stepKey ? -1 : 1));
    const failing = all.filter(step => step.findings);
    const named = bounded(failing, STEP_LIMIT);
    const verdict: Record<string, unknown> = {
      stageId: stage['stageId'], stageLabel: stage['stageLabel'], verdict: failing.length ? 'fail' : 'pass', findingCounts: stage['findingCounts'],
      steps: all.length, passingSteps: all.length - failing.length, failingSteps: named.items.map(step => ({ ...step, verdict: 'fail' })),
    };
    if (named.more) verdict['moreFailingSteps'] = named.more;
    return verdict;
  });
  const examples = bounded(result.findings as Record<string, unknown>[]);
  const out: Record<string, unknown> = {
    format: VERDICT_FORMAT, verdict: num(summary['findings']) ? 'fail' : 'pass', source: result.source,
    coverage: { builds: (result.configurations as unknown[]).length, configurationStepCount: summary['configurationStepCount'], configuredCases: summary['configuredCases'], steps: summary['steps'], stages: summary['stages'] },
    findings: summary['findings'], findingCounts: summary['findingCounts'],
  };
  if (summary['frameFloorSkipped']) out['frameFloorSkipped'] = summary['frameFloorSkipped'];
  const cal = (result.calibration ?? {}) as Record<string, unknown>;
  const rawFloor = cal['legibilityFloor'];
  out['legibilityFloor'] = rawFloor === null || rawFloor === undefined ? null : num(rawFloor);
  out['legibilityCalibrationAvailable'] = cal['available'] === true || (cal['available'] === undefined && rawFloor !== null && rawFloor !== undefined && num(rawFloor) > 0);
  out['thresholds'] = result.thresholds;
  out['stages'] = stages;
  out['examples'] = examples.items.map(exampleOf);
  if (examples.more) out['moreFindings'] = examples.more;
  return { ...out, ...fullOutputNote(full, '--full') };
}

export function humanSummary(result: Json, full: { path: string; bytes: number } | null = null): string {
  const summary = asRecord(result.summary), source = asRecord(result.source), thresholds = asRecord(result.thresholds), reuse = asRecord(result.reuse);
  const contract = asRecord(result.cameraContract);
  const cal = asRecord(result.calibration);
  const floorText = cal.available !== false && cal.legibilityFloor !== null && cal.legibilityFloor !== undefined
    ? `legibility floor: ${formatFixed(num(cal.legibilityFloor), 9)} frame area`
    : 'legibility floor: unavailable (no calibration reference)';
  const lines = [
    `camera-frame review: ${str(summary.findings)} findings across ${str(summary.steps)} steps in ${str(summary.stages)} stage(s) at rev ${str(source.sequenceRevision)}`,
    `camera: perspective, reference frame 4:3 at ${formatFixed(num(contract.referenceFovDegrees), 0)} deg `
      + `(shown in full everywhere); viewport ${str(contract.aspectLabel ?? '')} `
      + `(${formatFixed(num(contract.aspect), 6)}) at ${formatFixed(num(contract.viewportFovDegrees), 2)} deg vertical FOV, `
      + `fit margin ${formatFixed(num(contract.fitMargin), 2)}`,
    floorText,
  ];
  lines.push(`coverage: ${asArray(result.configurations).length} valid builds, ${str(summary.configurationStepCount)} applicable build/step pairs, ${str(summary.configuredCases)} distinct cases`);
  if (thresholds.minFrameMm !== undefined && thresholds.minFrameMm !== null) {
    const skipped = truthy(summary.frameFloorSkipped) ? asNumRecord(summary.frameFloorSkipped) : {};
    const judged = num(summary.configuredCases) - Object.values(skipped).reduce((total, count) => total + count, 0);
    lines.push(`frame floor ${formatFixed(num(thresholds.minFrameMm), 0)}mm: judged ${judged} focused cases; `
      + (sortedStr(Object.keys(skipped)).map(reason => `skipped ${present(skipped[reason], `skip count ${reason}`)} ${reason}`).join(', ') || 'skipped none'));
  }
  lines.push(`reuse: ${str(reuse.fitRequests)} fit requests, ${str(reuse.uniqueFits)} native fits; geometry loaded once`);
  let frameLines = 0, findingLines = 0, framesLeft = 0, findingsLeft = 0;
  for (const stage of asRecords(result.stages)) {
    const counts = asNumRecord(stage.findingCounts);
    const rendered = Object.keys(counts).length ? sortedStr(Object.keys(counts)).map(kind => `${kind}=${present(counts[kind], `finding count ${kind}`)}`).join(', ') : 'none';
    lines.push(`${str(stage.stageId)} (${str(stage.stageLabel)}): ${Object.keys(counts).length ? 'FAIL' : 'pass'} ${rendered}`);
    for (const step of asRecords(stage.steps)) {
      const showFrame = frameLines < EXAMPLE_LIMIT;
      if (showFrame) frameLines++; else framesLeft++;
      const cam = asRecord(step.camera);
      let extra = '';
      if (truthy(cam.extraWidthMm) || truthy(cam.extraHeightMm)) extra = ` +${formatFixed(num(cam.extraWidthMm ?? 0), 2)}x${formatFixed(num(cam.extraHeightMm ?? 0), 2)}mm extra`;
      if (showFrame) lines.push(`  frame ${str(step.stageStep)}:${str(step.stepKey)} distance=${formatFixed(num(cam.distance), 2)}mm `
        + `frame=${formatFixed(num(cam.frameWidthMm), 2)}x${formatFixed(num(cam.frameHeightMm), 2)}mm zoom=${formatFixed(num(cam.zoom), 2)}${extra}`);
      for (const finding of asRecords(step.findings)) {
        if (findingLines >= EXAMPLE_LIMIT) { findingsLeft++; continue; }
        findingLines++;
        const group = truthy(finding.moverName) ? finding.moverName : truthy(finding.partName) ? finding.partName : truthy(finding.sourceStepKey) ? finding.sourceStepKey : truthy(finding.scope) ? finding.scope : 'mirror pair';
        const numbers: string[] = [];
        for (const key of ['inFrameFraction', 'screenAreaFraction', 'maxResidual', 'frameHeightMm', 'frameWidthMm']) {
          if (finding[key] !== null && finding[key] !== undefined) numbers.push(`${key}=${formatFixed(num(finding[key]), 6)}`);
        }
        lines.push(`  ${str(finding.kind)} ${str(step.stageStep)}:${str(step.stepKey)} ${str(finding.boundary ?? '')} ${str(group)} ${numbers.join(' ')}`.replace(/\s+$/, ''));
      }
    }
  }
  if (framesLeft || findingsLeft) lines.push(`... ${framesLeft} more step frames and ${findingsLeft} more findings not listed (the counts above hold them all; --full writes every one)`);
  if (full) lines.push(`full result: ${full.path} (${(full.bytes / 1048576).toFixed(1)} MB, single-use: delete it after reading)`);
  if (asArray(result.validationResiduals).length) {
    lines.push('numerical center residuals:');
    for (const row of asRecords(result.validationResiduals)) {
      lines.push(`  ${str(row.stageId)}/${str(row.stageStep)}:${str(row.stepKey)} residual=${formatFixed(num(row.residual), 6)} (dx=${formatFixed(num(row.dx), 6)}, dy=${formatFixed(num(row.dy), 6)})`);
    }
  }
  return lines.join('\n');
}

function runSelftest(print: (line: string) => void = line => { process.stdout.write(line + '\n'); }): number {
  const tests: [string, boolean][] = [];
  const kinds = (fixture: Json): Set<string> => new Set(classifyMetric(fixture, 0.01).map(([kind]) => kind));
  tests.push(['fully out of frame', kinds({ inFrameFraction: 0.0, screenAreaFraction: 0.02, centerOffset: { norm: 0.0 }, occlusion: { meshConfirmed: false } }).has('mover-out-of-frame')]);
  tests.push(['below legibility floor', kinds({ inFrameFraction: 1.0, screenAreaFraction: 0.001, centerOffset: { norm: 0.0 }, occlusion: { meshConfirmed: false } }).has('mover-below-legibility-floor')]);
  tests.push(['center far off frame', kinds({ inFrameFraction: 1.0, screenAreaFraction: 0.02, centerOffset: { norm: 0.5 }, occlusion: { meshConfirmed: false } }).has('mover-center-far-off-frame')]);
  tests.push(['mesh-confirmed occlusion', kinds({ inFrameFraction: 1.0, screenAreaFraction: 0.02, centerOffset: { norm: 0.0 }, occlusion: { meshConfirmed: true } }).has('mover-occluded')]);
  const clear = { boxTested: true, boxSuspect: true, occlusionTested: true, meshConfirmed: false, validRaySamples: 25, meshOcclusionFraction: 0.0 };
  tests.push(['tested-and-clear occlusion is silent', kinds({ inFrameFraction: 1.0, screenAreaFraction: 0.02, centerOffset: { norm: 0.0 }, occlusion: clear }).size === 0]);
  const gap = { boxTested: true, boxSuspect: true, occlusionTested: false, meshConfirmed: false, validRaySamples: 0, meshOcclusionFraction: null };
  tests.push(['untested occlusion is not clear', kinds({ inFrameFraction: 1.0, screenAreaFraction: 0.02, centerOffset: { norm: 0.0 }, occlusion: gap }).has('mover-occlusion-untested')]);
  const source = { center: [0.25, 0.45], screenAreaFraction: 0.10, inFrameFraction: 1.0 };
  const target = { center: [0.60, 0.45], screenAreaFraction: 0.10, inFrameFraction: 1.0 };
  tests.push(['mirror divergence', num(mirrorDivergence(source, target).maxResidual) > MIRROR_DIVERGENCE_TOLERANCE]);

  const tan = Math.tan(radians(FOV_DEGREES * 0.5));
  const camera = new CameraFrame({
    target: [0, 0, 0], position: [0.0, 0.0, 5.0], right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], outward: [0.0, 0.0, 1.0], aspect: 1.0,
    fovDegrees: F(FOV_DEGREES), tanVertical: tan, tanHorizontal: tan, distance: 5.0, zoom: 1.0, margin: FIT_MARGIN,
  });
  const [origin, direction] = rayForFrame(camera, 0.5, 0.5);
  const mover: Triangle[] = [[[-1, -1, 0], [1, -1, 0], [1, 1, 0]], [[-1, -1, 0], [1, 1, 0], [-1, 1, 0]]];
  const blocker = mover.map(triangle => triangle.map(([x, y]) => [x, y, 1.0]) as Triangle);
  const moverHit = rayTriangleDistance(origin, direction, mover), blockerHit = rayTriangleDistance(origin, direction, blocker);
  tests.push(['mesh ray nearer blocker', moverHit !== null && blockerHit !== null && blockerHit < moverHit]);

  const hand = new CameraFrame({
    target: [0, 0, 0], position: [0.0, 0.0, 200.0], right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], outward: [0.0, 0.0, 1.0], aspect: 2.0,
    fovDegrees: F(FOV_DEGREES), tanVertical: REFERENCE_TAN_HALF_V, tanHorizontal: REFERENCE_TAN_HALF_V * 2.0, distance: 200.0, zoom: 1.0, margin: FIT_MARGIN,
  }).toJson();
  const referenceHeight = 2.0 * 200.0 * REFERENCE_TAN_HALF_V;
  const n = (value: unknown): number => num(value);
  tests.push(['reference frame height at target', Math.abs(n(hand.frameHeightMm) - referenceHeight) < 1.0e-6]);
  tests.push(['reference frame is 4:3', Math.abs(n(hand.frameWidthMm) - n(hand.frameHeightMm) * REFERENCE_FRAME_ASPECT) < 1.0e-6]);
  tests.push(['a 2:1 viewport reports its extra width', n(hand.extraWidthMm) > 0.0 && n(hand.extraHeightMm) === 0.0]);
  tests.push(['the guaranteed frame is not the viewport', n(hand.viewportWidthMm) > n(hand.frameWidthMm)]);

  tests.push(['16:9 keeps the reference FOV', Math.abs(referenceFovDegrees(16 / 9) - FOV_DEGREES) < 1.0e-9]);
  tests.push(['4:3 keeps the reference FOV', Math.abs(referenceFovDegrees(4 / 3) - FOV_DEGREES) < 1.0e-9]);
  tests.push(['a 9:19.5 phone widens to about 85 deg', Math.abs(referenceFovDegrees(9 / 19.5) - 84.658472) < 1.0e-5]);
  const phoneFov = referenceFovDegrees(9 / 19.5);
  const phoneTanV = Math.tan(radians(phoneFov * 0.5));
  const phone = new CameraFrame({
    target: [0, 0, 0], position: [0.0, 0.0, 200.0], right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], outward: [0.0, 0.0, 1.0], aspect: 9 / 19.5,
    fovDegrees: F(phoneFov), tanVertical: phoneTanV, tanHorizontal: phoneTanV * (9 / 19.5), distance: 200.0, zoom: 1.0, margin: FIT_MARGIN,
  }).toJson();
  tests.push(['the reported frame is aspect-independent', Math.abs(n(phone.frameWidthMm) - n(hand.frameWidthMm)) < 1.0e-6 && Math.abs(n(phone.frameHeightMm) - n(hand.frameHeightMm)) < 1.0e-6]);
  tests.push(['a phone shows the whole frame width', n(phone.viewportWidthMm) + 1.0e-6 >= n(phone.frameWidthMm)]);
  tests.push(['a phone extra is height, not width', n(phone.extraHeightMm) > 0.0 && n(phone.extraWidthMm) < 1.0e-6]);

  const step = { stepKey: 'tight_s01', stageId: 'stage', stageStep: 1, configIds: [0], title: 't', camera: hand, focusExtentMm: 40.0, focus: ['set|cart_subject'] };
  tests.push(['frame floor off by default', frameFinding(step, null, new Set()) === null]);
  tests.push(['frame floor clears a wide enough view', frameFinding(step, referenceHeight - 1.0, new Set()) === null]);
  const tight = frameFinding(step, referenceHeight + 100.0, new Set());
  tests.push(['frame floor judges the short side', tight !== null && Math.abs(n(tight.smallestFrameMm) - n(round(referenceHeight, 3))) < 1.0e-3]);
  tests.push(['frame floor allowlist exempts a step', frameFinding(step, referenceHeight + 100.0, new Set(['tight_s01'])) === null]);
  const blanket = { ...step, focus: [] };
  tests.push(['frame floor skips an unfocused step', frameFinding(blanket, referenceHeight + 100.0, new Set()) === null]);
  tests.push(['an unfocused skip says why', (frameFloorScope(blanket, referenceHeight + 100.0, new Set()) ?? {}).skipped === 'unfocused']);

  const rail = (fraction: number, box: number[]): Record<'start' | 'finish', FocusPart[]> => ({ start: [], finish: [{ occurrence: 'occ|rail', name: 'rail', inFrameFraction: fraction, boxInFrameFraction: fraction, screenBox: box, measuredOn: 'mesh vertices' }] });
  const cut = focusCutFindings(step, rail(0.96, [0.2, 0.2, 1.04, 0.9]));
  tests.push(['a focus part past the frame edge is cut off', cut.length === 1 && cut[0]?.kind === 'focus-cut-off' && cut[0].boundary === 'finish' && cut[0].cutEdges.join() === 'right']);
  tests.push(['a framed focus part is silent', focusCutFindings(step, rail(1.0, [0.2, 0.2, 0.8, 0.9])).length === 0]);
  tests.push(['an unfocused step has no focus part to cut', focusCutFindings(blanket, rail(0.5, [0.2, 0.2, 1.5, 0.9])).length === 0]);

  const failed = tests.filter(([, passed]) => !passed);
  for (const [name, passed] of tests) print(`${passed ? 'PASS' : 'FAIL'} ${name}`);
  print(`selftest: ${tests.length - failed.length}/${tests.length} passed`);
  return failed.length ? 1 : 0;
}

export function parseArgs(argv: string[]): Json {
  const cli = new CliParser('check_camera_frames.ts', 'Configured camera review through Builder\'s native scene and framing code.');
  cli.option('--all', { action: 'store_true', help: 'analyze every stage and step' });
  cli.option('--stage', { help: 'stage id or exact stage label' });
  cli.option('--step', { help: 'stage-local 1-based ordinal, step key, or exact title; requires --stage' });
  cli.option('--selftest', { action: 'store_true', help: 'run synthetic fixtures for every finding class' });
  cli.option('--dataset', { default: null, help: 'registered Builder dataset to review (core/datasets.registry.json); there is no default - a run without it stops and lists the datasets. Resolves --sequence, --manifest, --glb, --bbox-index, --decision and the smart-objects file; each explicit path flag overrides its one file' });
  cli.option('--builder-root', { default: BUILDER_REPO });
  cli.option('--config', { action: 'append', default: [], help: 'Filter valid builds; all valid configurations by default' });
  cli.option('--verify-native-fit', { action: 'store_true', help: 'Compare every reused fit to uncached native focus fitting' });
  cli.option('--timeout', { type: 'float', default: 1800 });
  cli.option('--aspect', { default: DEFAULT_ASPECT_LABEL, help: 'viewport shape as W:H (16:9 default, 9:19.5 for a portrait phone) or a bare ratio; the camera distance, the reported frame and every finding are the same at every aspect, because findings are judged inside the 4:3 reference frame - this only changes the extra visible area reported' });
  cli.option('--min-frame-mm', { type: 'float', default: null, help: 'report frame-too-tight when the short side of the visible rectangle at the focus target is below MM; judges only steps whose resolved focus names a subject - an unfocused step frames everything visible and is skipped with its reason in the row; off by default' });
  cli.option('--allow-tight', { action: 'append', default: [], help: 'step keys exempt from --min-frame-mm because the view is occlusion-limited; repeatable and comma-separated' });
  cli.option('--legibility-stage', { default: null, help: 'stage id or exact stage label whose smallest visible mover area calibrates the legibility floor' });
  cli.option('--legibility-floor', { type: 'float', default: null, help: 'explicit minimum mover screenAreaFraction for mover-below-legibility-floor; overrides stage calibration' });
  cli.option('--sequence', { default: null, help: 'override the dataset\'s sequence document' });
  cli.option('--manifest', { default: null, help: 'override the dataset\'s manifest' });
  cli.option('--glb', { default: null, help: 'override the dataset\'s mesh library' });
  cli.option('--bbox-index', { default: null, help: 'Legacy option, no longer read; bounds come from native scene geometry' });
  cli.option('--decision', { default: null, help: 'override the dataset\'s decision MATRIX (never the forms document)' });
  cli.option('--smart-objects', { default: null, help: 'override the dataset\'s smart-objects file' });
  cli.option('--format', { choices: ['human', 'json'], default: 'human', help: 'the verdict as text or as JSON; neither prints the per-part result' });
  cli.option('--full', { action: 'store_true', help: 'also write the complete per-part result once, in a new run folder under the ephemeral root (MONOLITH_EPHEMERAL_DIR); single-use, delete it after reading' });
  cli.option('--json-out', { default: null, help: 'where --full writes, a path inside the ephemeral root (implies --full); a graph store, a projects/ folder or the repository is refused' });
  cli.option('--full-cap-mb', { type: 'float', default: null, help: 'stop and remove a full result past this size (default MONOLITH_FULL_OUTPUT_CAP_MB, else 200)' });
  cli.option('--fail-on-findings', { action: 'store_true' });
  return cli.parse(argv);
}

const SOURCE_FLAGS = ['sequence', 'manifest', 'glb', 'decision'];

export async function resolveInputs(args: Json): Promise<DatasetInputs> {
  const overrides = {
    sequence: optStr(args.sequence), manifest: optStr(args.manifest), glb: optStr(args.glb),
    bboxIndex: optStr(args.bbox_index), decision: optStr(args.decision), smartObjects: optStr(args.smart_objects),
  };
  if (args.dataset) return (await resolveDatasetPaths(str(args.dataset), str(args.builder_root))).withOverrides(overrides);
  const missing = SOURCE_FLAGS.filter(flag => args[flag] === null || args[flag] === undefined).map(flag => `--${flag}`);
  if (!missing.length) {
    return new DatasetInputs({
      id: null, label: '(explicit paths)', builderRoot: resolvePath(str(args.builder_root)), sequence: resolvePath(str(args.sequence)), manifest: resolvePath(str(args.manifest)),
      glb: resolvePath(str(args.glb)), decision: resolvePath(str(args.decision)),
      bboxIndex: args.bbox_index ? resolvePath(str(args.bbox_index)) : path.join(path.dirname(resolvePath(str(args.glb))), 'derived', 'bbox_index.json'),
      smartObjects: args.smart_objects ? resolvePath(str(args.smart_objects)) : path.join(path.dirname(resolvePath(str(args.manifest))), SMART_OBJECTS_FILE),
    });
  }
  const known = (await listDatasetIds(str(args.builder_root))).join(', ');
  throw new DatasetResolutionError('--dataset is required (no project is the default); registered datasets: ' + known + '; or name every source yourself with ' + missing.join(', '));
}

const fail = (message: string): number => {
  process.stderr.write(message + '\n');
  return 1;
};

export async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  if (args.selftest) return runSelftest();
  if (args.all && (args.stage || args.step)) return fail('--all cannot be combined with --stage or --step');
  if (args.step && !args.stage) return fail('--step uses stage-local addressing and requires --stage');
  const config: Record<string, string> = {};
  for (const item of args.config as string[]) {
    if (!item.includes('=')) return fail('--config requires AXIS=VALUE');
    const at = item.indexOf('=');
    const key = item.slice(0, at), value = item.slice(at + 1);
    if (key in config) return fail('Duplicate configuration filter: ' + key);
    config[key] = value;
  }
  const aspect = parseAspect(args.aspect);
  let inputs: DatasetInputs;
  try {
    inputs = await resolveInputs(args);
    if (inputs.decision === null) throw new DatasetResolutionError(`dataset ${String(inputs.id)} registers no decision matrix; pass --decision`);
  } catch (error) {
    if (!(error instanceof DatasetResolutionError)) throw error;
    process.stderr.write(`ERROR ${error.message}\n`);
    return 2;
  }
  const analyzer = CameraAnalyzer.fromInputs(inputs, { aspect, config, verifyNativeFit: Boolean(args.verify_native_fit), timeout: num(args.timeout), aspectLabel: String(args.aspect) });
  let selected: Selected[];
  try {
    if (args.all || !args.stage) {
      const order = truthy(analyzer.sequence.stageOrder) ? asStrings(analyzer.sequence.stageOrder) : Object.keys(analyzer.stages);
      selected = order.flatMap(stageId => asRecords(asRecord(analyzer.stages[stageId]).segments).map((_segment, index): Selected => [stageId, index]));
    } else {
      const stageId = analyzer.resolveStage(str(args.stage));
      const indices = args.step ? [analyzer.resolveLocalStep(stageId, str(args.step))] : asRecords(asRecord(analyzer.stages[stageId]).segments).map((_segment, index) => index);
      selected = indices.map((index): Selected => [stageId, index]);
    }
  } catch (error) {
    if (!(error instanceof ValueError)) throw error;
    process.stderr.write(`ERROR ${error.message}\n`);
    return 2;
  }
  let fullOut: string | null = null, cap = 0;
  if (args.full || args.json_out) {
    const inputsList = [analyzer.sequencePath, analyzer.manifestPath, analyzer.glbPath, analyzer.decisionPath, analyzer.smartObjectsPath];
    if (args.json_out) {
      const out = resolvePath(String(args.json_out));
      if (isRelativeTo(out, analyzer.builderRoot) || inputsList.some(item => item !== null && item.toLowerCase() === out.toLowerCase())) {
        return fail('Review output must be outside the Builder repo and must not overwrite an input');
      }
    }
    try {
      cap = fullOutputCap(args.full_cap_mb);
      fullOut = fullOutputPath(args.json_out ? String(args.json_out) : null, 'camera-frames', 'camera-frame-review.json', process.env, [analyzer.builderRoot, BUILDER_ROOT]);
    } catch (error) {
      if (!(error instanceof FullOutputError)) throw error;
      process.stderr.write(`ERROR ${error.message}\n`);
      return 2;
    }
  }
  const minFrame = args.min_frame_mm === null ? null : num(args.min_frame_mm);
  if (minFrame !== null && !(Number.isFinite(minFrame) && minFrame > 0)) return fail('--min-frame-mm must be a positive number of millimetres');
  const legibilityFloor = args.legibility_floor === null ? null : num(args.legibility_floor);
  const legibilityStage = nonEmptyString(args.legibility_stage);
  if (legibilityFloor !== null && legibilityStage !== null) return fail('--legibility-floor cannot be combined with --legibility-stage');
  if (legibilityFloor !== null && !(Number.isFinite(legibilityFloor) && legibilityFloor > 0)) return fail('--legibility-floor must be a positive number');
  if (legibilityStage !== null) {
    try {
      analyzer.resolveStage(legibilityStage);
    } catch (error) {
      if (!(error instanceof ValueError)) throw error;
      process.stderr.write(`ERROR ${error.message}\n`);
      return 2;
    }
  }
  const allowTight = (args.allow_tight as string[]).flatMap(item => String(item).split(',').map(key => key.trim()).filter(key => key));
  const result = analyze(analyzer, selected, { minFrameMm: minFrame, allowTight, legibilityFloor, legibilityStage });
  let full: { path: string; bytes: number } | null = null;
  if (fullOut !== null) {
    try {
      const bytes = writeCappedOutput(fullOut, cap, write => { dumpChunks(result, { ensureAscii: false }, write); write('\n'); });
      full = { path: fullOut, bytes };
    } catch (error) {
      if (!(error instanceof FullOutputError)) throw error;
      process.stderr.write(`ERROR ${error.message}\n`);
      return 2;
    }
  }
  if (args.format === 'json') process.stdout.write(dumps(cameraVerdict(result, full), { indent: 1, ensureAscii: false }) + '\n');
  else process.stdout.write(humanSummary(result, full) + '\n');
  return args.fail_on_findings && truthy(asRecord(result.summary).findings) ? 1 : 0;
}

type Core = {
  state: typeof import('../../core/state.ts');
  model: typeof import('../../core/state-model.ts');
  seqState: typeof import('../../core/state-sequence.ts');
  matState: typeof import('../../core/state-matrix.ts');
  cfgState: typeof import('../../core/state-configuration.ts');
  cursor: typeof import('../../core/state-cursor.ts');
  playerState: typeof import('../../core/state-player.ts');
  surfaces: typeof import('../../core/state-surfaces.ts');
  timeline: typeof import('../../core/stage-timeline.ts');
  carts: typeof import('../../core/carts.ts');
  loader: typeof import('../../core/loader.ts');
  members: typeof import('../../core/generated-members.ts');
  meshlib: typeof import('../../core/meshlib.ts');
  lanes: typeof import('../../core/build-lanes.ts');
  resolve: typeof import('../../core/build-resolve.ts');
  sequence: typeof import('../../core/sequence.ts');
  orient: typeof import('../../core/orient-apply.ts');
  player: typeof import('../../core/consumer-player.ts');
  fit: typeof import('../../core/consumer-fit.ts');
  cameraFit: typeof import('../../core/camera-fit.ts');
  util: typeof import('../../core/util.ts');
  constants: typeof import('../../core/constants.ts');
  reference: typeof import('../../core/reference-frame.ts');
  scoped: typeof import('../../core/scoped-operations.ts');
  view: typeof import('../../core/view-link.ts');
  units: typeof import('../../core/playback-units.ts');
  plan: typeof import('../../core/playback-plan.ts');
  callout: typeof import('../../core/callout-name.ts');
  smart: typeof import('../../core/smart-objects.ts');
  frameScene: typeof import('../../core/frame-scene.ts');
  duplicates: typeof import('../../core/narration-duplicates.ts');
  chain: typeof import('../../core/step-chain.ts');
  sceneAssets: typeof import('../../core/scene-asset-runtime.ts');
  three: typeof import('three');
};

interface GltfLoader {
  register(plugin: () => { name: string; loadTexture: () => Promise<null> }): void;
  parseAsync(data: ArrayBuffer, path: string): Promise<{ scene: Parameters<Core['meshlib']['buildMeshLib']>[0] }>;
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
  outputCap?: number;
}

export async function runBackend(input: BackendInput): Promise<void> {
  const base = pathToFileURL(input.builderRoot.replace(/\\/g, '/') + '/'), coreUrl = new URL('core/', base);
  Object.assign(globalThis, { window: globalThis, location: { search: '', pathname: '/builder.html', origin: 'http://localhost' } });
  const load = <T>(name: string, root: URL = coreUrl): Promise<T> => import(new URL(name, root).href) as Promise<T>;
  const THREE = await import(builderThreeUrl(input.builderRoot)) as Core['three'];
  const { ST } = await load<Core['state']>('state.js');
  const { MODEL_STATE } = await load<Core['model']>('state-model.js');
  const { SEQUENCE_STATE } = await load<Core['seqState']>('state-sequence.js');
  const { MATRIX_STATE } = await load<Core['matState']>('state-matrix.js');
  const { CONFIGURATION_STATE } = await load<Core['cfgState']>('state-configuration.js');
  const { CURSOR_STATE } = await load<Core['cursor']>('state-cursor.js');
  const { setPlayer } = await load<Core['playerState']>('state-player.js');
  const { setSurfaces } = await load<Core['surfaces']>('state-surfaces.js');
  const timeline = await load<Core['timeline']>('stage-timeline.js');
  const { cartStationResolverFromManifest, setCartStationResolver } = await load<Core['carts']>('carts.js');
  const { buildShared } = await load<Core['loader']>('loader.js');
  const { loadSceneAssetLibrary, syncSceneAssetSeats } = await load<Core['sceneAssets']>('scene-asset-runtime.js');
  const { loadMemberSections, overlayGeneratedMembers, parseMemberSpecs } = await load<Core['members']>('generated-members.js');
  const { GLTFLoader } = await import(builderThreeUrl(input.builderRoot, 'examples/jsm/loaders/GLTFLoader.js')) as { GLTFLoader: new () => GltfLoader };
  const { buildMeshLib, centerCells, cellMeshes } = await load<Core['meshlib']>('meshlib.js');
  const { matrixBuildConfigs, canonicalBuildConfig } = await load<Core['lanes']>('build-lanes.js');
  const { buildSpecFromMatrix } = await load<Core['resolve']>('build-resolve.js');
  const { playbackVariant, stepAffectsBuildVariants, meshInBuild, stepMotionInvolved, inBuild } = await load<Core['sequence']>('sequence.js');
  const { applyVariantOrient } = await load<Core['orient']>('orient-apply.js');
  const { applyConsumerState } = await load<Core['player']>('consumer-player.js');
  const { inFocus, stepFraming } = await load<Core['fit']>('consumer-fit.js');
  const { effZoom, orthographicAt } = await load<Core['cameraFit']>('camera-fit.js');
  const { inVar, visIn, buildOverrides } = await load<Core['util']>('util.js');
  const { FIT_M, STATIC_FACE_FIT_M } = await load<Core['constants']>('constants.js');
  const { referenceFovDegrees: coreReferenceFov } = await load<Core['reference']>('reference-frame.js');
  const { stepHasResolvedFaceHighlights } = await load<Core['scoped']>('scoped-operations.js');
  const { resolveStepFocus, resolveStepView } = await load<Core['view']>('view-link.js');
  const { playbackSubstepUnits } = await load<Core['units']>('playback-units.js');
  const { compilePlaybackStep } = await load<Core['plan']>('playback-plan.js');
  const { builderCalloutName } = await load<Core['callout']>('callout-name.js');
  const { syncSmartObjectRegistry } = await load<Core['smart']>('smart-objects.js');
  const { syncNarrationDuplicateRegistry } = await load<Core['duplicates']>('narration-duplicates.js');
  const { displayedIndexOf, displayedStepIndexes } = await load<Core['chain']>('step-chain.js');
  const digest = (value: unknown): string => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const started = performance.now();
  const st = ST as unknown as Json;
  const model = MODEL_STATE as unknown as Json;
  const seqState = SEQUENCE_STATE as unknown as Json;
  const matState = MATRIX_STATE as unknown as Json;
  const cfgState = CONFIGURATION_STATE as unknown as Json;
  const cursor = CURSOR_STATE as unknown as Json;
  matState.MAT = input.matrix; model.MANIFEST = input.manifest;
  setCartStationResolver(cartStationResolverFromManifest(input.manifest));
  const seq = timeline.hydrateTimelineRuntime(timeline.canonicalSequence(structuredClone(input.sequence.seq || input.sequence))) as unknown as Json;
  Object.assign(st, {
    spreadRoot: new THREE.Group(), _m4: new THREE.Matrix4(), _logicalBuildPaths: null,
  });
  Object.assign(cfgState, { treeCfg: {} });
  Object.assign(cursor, { previewVariant: null });
  Object.assign(seqState, { SEQ: seq, SEQDOC: input.sequence, seqRev: 1 });
  Object.assign(matState, { MAT: input.matrix });
  Object.assign(model, { MANIFEST: input.manifest, BUILD: null, VIEW_BUILD: null, registry: new Map(), variants: [], VARIANT_INDEX: [], cells: [] });
  const bytes = fs.readFileSync(input.geometryPath), geometrySha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  const loader = new GLTFLoader();
  loader.register(() => ({ name: 'CAMERA_GEOMETRY', loadTexture: () => Promise.resolve(null) }));
  if (bytes.readUInt32LE(0) !== 0x46546c67 || bytes.readUInt32LE(4) !== 2 || bytes.readUInt32LE(16) !== 0x4e4f534a) throw Error('Expected a GLB 2 geometry library');
  const glb = asRecord(JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString('utf8')));
  if (asRecords(glb.buffers).some(b => Boolean(b.uri)) || asArray(glb.skins).length || asArray(glb.animations).length || asRecords(glb.meshes).some(m => asRecords(m.primitives).some(p => asArray(p.targets).length))) {
    throw Error('Only self-contained static geometry libraries are supported');
  }
  const asset = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), '');
  const projectBase = projectModelBase(input.builderRoot, input.geometryPath, input.project), membersFile = sourceFile(input.builderRoot, projectBase + folderName('members'));
  const library = buildMeshLib(asset.scene), dataSources: Json[] = [];
  const memberSpecs = fs.existsSync(membersFile) ? parseMemberSpecs(JSON.parse(fs.readFileSync(membersFile, 'utf8'))) : [];
  const sections = await loadMemberSections(memberSpecs, relative => {
    const file = sourceFile(input.builderRoot, relative), data = fs.readFileSync(file);
    dataSources.push({ path: file, sha256: crypto.createHash('sha256').update(data).digest('hex') });
    return Promise.resolve(JSON.parse(data.toString('utf8')) as never);
  });
  const generatedMembers = memberSpecs.length ? overlayGeneratedMembers(library, memberSpecs, sections) : null;
  if (generatedMembers && (generatedMembers.missing.length || generatedMembers.fastenersMissing.length)) {
    throw Error('Generated member geometry is incomplete: ' + JSON.stringify(generatedMembers));
  }
  model.smartObjectDescriptors=input.smartObjects;
  const sourceBytes=(relative:string)=>{
    const file=sourceFile(input.builderRoot,relative),data=fs.readFileSync(file);
    dataSources.push({path:file,sha256:crypto.createHash('sha256').update(data).digest('hex')});return data;
  };
  const narration=await loadSceneAssetLibrary(input.smartObjects,relative=>Promise.resolve(JSON.parse(sourceBytes(relative).toString('utf8')) as unknown),relative=>{
    const data=sourceBytes(relative);return loader.parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');
  },library);
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    buildShared(Object.entries(input.manifest as Record<string,{parts?:unknown[]}>).map(([key,row])=>[key,{...row,parts:[...(row.parts||[]),...narration]}]) as never, library);
  } finally {
    console.warn = warn;
  }
  const registry = (): Map<string, Json> => model.registry as Map<string, Json>;
  const inventory = [...registry()].filter(([,entry])=>!entry.narrationOnly).map(([key, e]) => ({ key, name: e.name, geometry: e.geomId, meshes: asArray(e.meshes).length }));
  const camera = new THREE.PerspectiveCamera(coreReferenceFov(input.aspect), input.aspect, 0.1, 8000), target = new THREE.Vector3();
  Object.assign(st, {
    coverRender: false, fitPass: true, camera, cameraP: camera, canvas: { clientWidth: input.aspect * 720, clientHeight: 720 },
    fitAspect: input.aspect, controls: { target, update() { camera.lookAt(target); camera.updateMatrixWorld(true); } }, pivot: new THREE.Group(),
  });
  setSurfaces('configOn', false);
  Object.assign(cursor, { cur: 0, t: 0 });
  setPlayer('unison', null);
  centerCells();
  const pivot = st.pivot as InstanceType<Core['three']['Group']>;
  pivot.rotation.x = -Math.PI / 2; pivot.add(st.spreadRoot as InstanceType<Core['three']['Group']>); pivot.updateMatrixWorld(true);
  const selectedKeys = new Set(input.stepKeys), steps = asRecords(seq.steps).map((s, i) => ({ s, i })).filter(({ s }) => typeof s.key === 'string' && selectedKeys.has(s.key));
  if (steps.length !== selectedKeys.size) throw Error('Unknown or duplicate requested step');
  const stagesList = Object.values(asRecord(seq.stageTimelines)).map(asRecord);
  const hasSmart = stagesList.some(s => asArray(s.smartObjects).length > 0);
  const hasDuplicates = stagesList.some(s => asArray(s.narrationDuplicates).length > 0);
  if (hasSmart) {
    model.smartObjectDescriptors = input.smartObjects;
    const { loadBeltDescriptorData } = await load<typeof import('../../core/belt-driver/index.ts')>('belt-driver/index.js');
    await loadBeltDescriptorData(input.smartObjects, projectBase, rel => Promise.resolve(JSON.parse(sourceBytes(rel).toString('utf8')) as unknown));
  }
  if (stagesList.some(s => asRecords(s.smartObjects).some(r => r.kind === 'frame-context'))) {
    await load('frame-context-driver.js');
    const { FRAME_CATALOG_FILE, isFrameCatalog, setFrameCatalog } = await load<typeof import('../../core/frame-model.ts')>('frame-model.js');
    const standardDir = standardComponentsRoot();
    const catalogFile = standardDir ? path.join(standardDir, FRAME_CATALOG_FILE) : null;
    if (catalogFile && fs.existsSync(catalogFile)) {
      const parsed: unknown = JSON.parse(fs.readFileSync(catalogFile, 'utf8'));
      if (isFrameCatalog(parsed)) setFrameCatalog(parsed);
    }
    const { setFrameSections, frameProfileFiles, frameRailProfileFiles, profileFilePath } = await load<Core['frameScene']>('frame-scene.js');
    const loaded: Record<string, never> = {};
    for (const [id, name] of [...Object.entries(frameProfileFiles()), ...Object.entries(frameRailProfileFiles())]) {
      const file = sourceFile(fileURLToPath(base), profileFilePath(name)), data = fs.readFileSync(file);
      dataSources.push({ path: file, sha256: crypto.createHash('sha256').update(data).digest('hex') });
      loaded[id] = JSON.parse(data.toString('utf8')) as never;
    }
    setFrameSections(loaded);
  }
  const matrix = input.matrix as never;
  const configs = [...new Map(matrixBuildConfigs(matrix).map(c => { const v = canonicalBuildConfig(matrix, c); return [JSON.stringify(v), v] as const; })).values()]
    .filter(c => Object.entries(input.config || {}).every(([k, v]) => (c as Record<string, unknown>)[k] === v));
  if (!configs.length) throw Error('No valid configurations match the requested filters');
  const geometries: Json[] = [], states: Json[] = [], frames: Json[] = [], cases: Json[] = [];
  const geometryMap = new Map<string, number>(), stateMap = new Map<string, number>(), frameMap = new Map<string, number>(), caseMap = new Map<string, number>();
  const coverage = steps.map(({ s }) => ({ stepKey: s.key, admitted: 0, unadmitted: 0 }));
  let stateUses = 0, fitRequests = 0, verifiedFits = 0, maxFitError = 0;
  const runtimeWarnings = new Set<string>();
  type Mesh = InstanceType<Core['three']['Mesh']>;
  function geometryId(mesh: Mesh, dynamic: boolean): number {
    const g = mesh.geometry, p = present(g.attributes.position, 'mesh position attribute'), idx = g.index;
    const count = Math.min(Number.isFinite(g.drawRange.count) ? g.drawRange.count : Infinity, idx?.count ?? p.count), start = g.drawRange.start || 0;
    const token = dynamic ? digest([Array.from(p.array as ArrayLike<number>), idx ? Array.from(idx.array as ArrayLike<number>) : null, start, count]) : g.uuid;
    const known = geometryMap.get(token);
    if (known !== undefined) return known;
    const positions: number[] = [];
    for (let n = 0; n < p.count; n++) positions.push(p.getX(n), p.getY(n), p.getZ(n));
    const indices: number[] = [];
    for (let n = start; n < start + count; n++) indices.push(idx ? idx.getX(n) : n);
    if (dynamic || !g.boundingBox) g.computeBoundingBox();
    const id = geometries.length;
    const box = nonNull(g.boundingBox, 'geometry bounding box');
    geometries.push({ positions, indices, bounds: [box.min.toArray(), box.max.toArray()] });
    geometryMap.set(token, id);
    return id;
  }
  function capture(vi: number, i: number): { scene: number[]; fit: number[] } {
    const scene: number[] = [], fit: number[] = [];
    registry().forEach((entry, key) => {
      for (const mesh of cellMeshes(entry as never, vi)) {
        if (!mesh.visible || !mesh.parent || !mesh.geometry || !meshInBuild(key, mesh)) continue;
        const geometry = geometryId(mesh, !!entry.smartObject), matrix4 = mesh.matrixWorld.toArray();
        const token = JSON.stringify([key, geometry, matrix4]);
        let id = stateMap.get(token);
        stateUses++;
        if (id === undefined) {
          id = states.length;
          states.push({ occurrence: key, geometry, matrix: matrix4 });
          stateMap.set(token, id);
        }
        scene.push(id);
        if (!mesh.userData.noFrame && inVar(entry as never, vi) && inFocus(key, i)) fit.push(id);
      }
    });
    return { scene: [...new Set(scene)].sort((a, b) => a - b), fit: [...new Set(fit)].sort((a, b) => a - b) };
  }
  const controls = st.controls as { update(): void };
  for (const [ci, config] of configs.entries()) {
    model.BUILD = buildSpecFromMatrix(config);
    syncSceneAssetSeats(config); cfgState.treeCfg = config; cursor.previewVariant = null; Object.assign(st, { _logicalBuildPaths: null });
    seqState.seqRev = num(seqState.seqRev) + 1;
    const vi = playbackVariant();
    if (vi === null || vi === undefined) throw Error('Configuration has no playback variant');
    cursor.previewVariant = vi;
    if (hasSmart) {
      const result = syncSmartObjectRegistry(seq as never);
      if (result.errors.length) throw Error(result.errors.join('; '));
      model.registry = new Map(registry()); seqState.seqRev = num(seqState.seqRev) + 1;
    }
    if (hasDuplicates) {
      const result = syncNarrationDuplicateRegistry(seq as never);
      if (result.errors.length) throw Error(result.errors.join('; '));
      model.registry = new Map(registry()); seqState.seqRev = num(seqState.seqRev) + 1;
    }
    const rows = seq.steps as never[], stageSteps = new Map<number, number>();
    for (const stageId of new Set(steps.map(({ s }) => String(s.stageId)))) {
      const admitted = (seq.steps as Json[]).flatMap((row, index) => row.stageId === stageId && stepAffectsBuildVariants(row as never, [vi]) ? [index] : []);
      const heads = displayedStepIndexes(rows, admitted), shown = new Set(heads);
      for (const index of admitted) stageSteps.set(index, heads.indexOf(displayedIndexOf(rows, index, head => shown.has(head))) + 1);
    }
    for (const [si, { s, i }] of steps.entries()) {
      const stepCoverage = at(coverage, si);
      if (!stepAffectsBuildVariants(s, [vi])) { stepCoverage.unadmitted++; continue; }
      stepCoverage.admitted++;
      const record = nonNull(timeline.timelineRecord(seq as never, i), 'timeline record'), visible = new Set(record.finish.visible), cells = buildOverrides(s.bCell as object | undefined);
      for (const key of visible) {
        if (!inBuild(key) || !visIn(s, visible, key, vi, cells)) continue;
        const entry = registry().get(key);
        if (!entry || !(cellMeshes(entry as never, vi) as unknown[]).length) throw Error('Configured visible geometry is missing at ' + String(s.key) + ': ' + key);
      }
      cursor.cur = i; cursor.t = 0; applyVariantOrient(vi); pivot.updateMatrixWorld(true);
      const sample = (t: number): { scene: number[]; fit: number[] } => {
        cursor.t = t; applyConsumerState(i, t); pivot.updateMatrixWorld(true);
        return capture(vi, i);
      };
      const samples = { start: sample(0), finish: sample(1) };
      const fitIds = [...new Set([...samples.start.fit, ...samples.finish.fit])].sort((a, b) => a - b);
      if (!fitIds.length) throw Error('Step ' + String(s.key) + ' aims at parts it does not show (its own aim, or the one it carries on from the step before it in its stage), so it has no picture to check. Name its aim: camera.focus, [] for all it shows.');
      const zoom = effZoom(i, vi), margin = stepHasResolvedFaceHighlights(s, model.BUILD as never) ? STATIC_FACE_FIT_M : FIT_M;
      const fitKey = JSON.stringify(['step', i, vi, fitIds, zoom, margin, input.aspect]);
      fitRequests++;
      let frameId = frameMap.get(fitKey);
      if (frameId === undefined) {
        const native = stepFraming(i, vi, margin);
        camera.position.copy(native.pos); target.copy(native.target); controls.update(); camera.updateProjectionMatrix();
        frameId = frames.length;
        frames.push({
          target: target.toArray(), position: camera.position.toArray(), zoom, margin, aspect: camera.aspect, fov: camera.fov, near: camera.near, far: camera.far, orthographic: orthographicAt(i, vi),
          matrixWorld: camera.matrixWorld.toArray(), projectionMatrix: camera.projectionMatrix.toArray(), fitStates: fitIds,
        });
        frameMap.set(fitKey, frameId);
      }
      if (input.verifyNativeFit) {
        const baseline = stepFraming(i, vi, margin), frame = at(frames, frameId);
        const error = Math.max(baseline.target.distanceTo(new THREE.Vector3().fromArray(frame.target as number[])), baseline.pos.distanceTo(new THREE.Vector3().fromArray(frame.position as number[])));
        maxFitError = Math.max(maxFitError, error);
        verifiedFits++;
        if (error > 1e-6) throw Error('Shared fit diverges from native fit: ' + String(s.key) + ' ' + String(error));
      }
      const context = new Set(timeline.timelineStepContextSmartTargets?.(seq as never, i) ?? []);
      const moving = stepMotionInvolved(s, vi).filter(key => !context.has(key));
      const span = compilePlaybackStep(i).motion.cells[String(vi)]?.span;
      const sampled = new Map<number, number[]>([[0, samples.start.scene], [1, samples.finish.scene]]);
      const sceneAt = (t: number): number[] => {
        let scene = sampled.get(t);
        if (!scene) { scene = sample(t).scene; sampled.set(t, scene); }
        return scene;
      };
      const groups = playbackSubstepUnits(i, vi, moving).map(u => {
        const group: Json = { id: (u as { id?: string }).id || u.keys.join(','), name: builderCalloutName(seq as never, i, u.keys), members: u.keys };
        if (span === undefined || !(span > 0) || !Number.isFinite(span) || u.win.some(v => !Number.isFinite(v)) || u.win[0] < 0 || u.win[1] < u.win[0] || u.win[1] > span) {
          throw Error('Canonical playback motion window is invalid at ' + String(s.key));
        }
        const fractions = u.win.map(v => v / span), boundaries: Json = { spanMs: span, windowMs: u.win, fractions };
        for (const [j, name] of ['start', 'finish'].entries()) {
          const t = at(fractions, j);
          if (t !== 0 && t !== 1) boundaries[name] = captureSceneDelta(samples.start.scene, sceneAt(t));
        }
        group.motionBoundaries = boundaries;
        return group;
      });
      cursor.t = 1; applyConsumerState(i, 1); pivot.updateMatrixWorld(true);
      const revealed = new Set([...(record.segment.bridgeBefore?.visibility?.reveal ?? []), ...(record.segment.visibility?.reveal ?? [])]);
      const shown = new Set([...samples.start.scene, ...samples.finish.scene].map(id => String(at(states,id).occurrence)));
      const subjects = (record.stage.narrationDuplicates ?? []).filter(pattern => pattern.createdAtStepKey === s.key)
        .map(pattern => 'tmpdup|' + pattern.id).filter(key => revealed.has(key) && shown.has(key))
        .map(key => ({ id: key, name: builderCalloutName(seq as never, i, [key]), members: [key] }));
      const focus = resolveStepFocus(seq.steps as never, i), view = resolveStepView(seq.steps as never, i, vi);
      const stageStep = stageSteps.get(i) ?? 0;
      const signature = JSON.stringify([s.key, stageStep, frameId, samples.start.scene, samples.finish.scene, groups, subjects, focus, view]);
      const found = caseMap.get(signature);
      if (found !== undefined) { (at(cases, found).configIds as number[]).push(ci); continue; }
      const id = cases.length;
      const cell = asRecord(asArray(model.cells)[vi]);
      const views: unknown = Array.isArray(s.views) ? asArray(s.views)[vi] : recordOf(s.views)?.[String(vi)];
      cases.push({
        cadRootWorld: (cell.group as InstanceType<Core['three']['Group']>).matrixWorld.toArray(),
        stepKey: s.key, stageId: s.stageId, stageStep, title: s.title || '', index: i, configIds: [ci], frame: frameId, start: samples.start.scene, finish: samples.finish.scene,
        groups, subjects, focus, view, orientationLink: s.orientationLink || null, explicitView: views != null,
      });
      caseMap.set(signature, id);
    }
  }
  writeSceneTransport(input.output, input.outputCap ?? fullOutputCap(null), {
    schemaVersion: 2, geometrySha256, dataSources, generatedMembers, inventory, geometries, states, frames, cases, configs, coverage,
    statistics: { geometryLoads: 1, uniqueGeometries: geometries.length, occurrenceStateUses: stateUses, uniqueOccurrenceStates: states.length, fitRequests, uniqueFits: frames.length, uniqueCases: cases.length, verifiedFits, maxFitError, seconds: (performance.now() - started) / 1000 },
    limitations: ['Geometric evidence, not rasterized visual judgment.', 'Camera fit uses the whole step start/finish. Moving-unit visibility uses its canonical Builder motion boundaries. Inter-step camera transitions, synthetic entrances/exits and magazine camera tracking are not evaluated.', 'Textures and UI chrome are excluded; aspect describes the clear composition area.'],
    warnings: [...runtimeWarnings], nodeVersion: process.version,
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  if (argv[0] === '--backend') await runBackend(JSON.parse(fs.readFileSync(0, 'utf8')) as BackendInput);
  else process.exitCode = await main(argv);
}

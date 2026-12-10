import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as assetIdentity from '../pipeline/asset_identity.ts';
import * as buildBuilderAssets from '../pipeline/build_studio_assets.ts';
import * as conformance from '../pipeline/check_dataset_conformance.ts';
import * as dsreg from '../pipeline/dataset_registry.ts';
import { glbMaterials } from '../pipeline/glb_materials.ts';
import * as projectManifest from '../pipeline/project_manifest.ts';
import * as quantizeGlb from '../pipeline/quantize_glb.ts';
import * as sourceFidelity from '../pipeline/source_fidelity.ts';
import * as stepUnion from '../pipeline/step_union.ts';
import * as cadSources from './cad_sources.ts';
import * as refreshDerivedData from '../pipeline/refresh_derived_data.ts';
import { loadGeometryCatalog, memberCachePath } from './studio_geometry_meshes.ts';
import { readGlb } from './glb.ts';
import { at, got, must } from './checked.ts';
import { canonicalMaterialKey, displayMaterialName } from '../pipeline/normalize_materials.ts';
import { FileSystemError, InputError, MissingKeyError, OperationError, StaleRevError, errorText } from './errors.ts';
import {
  appendText, commitLock, copyWithTimes, createTempFile, isDir, isFile, isInside, makeFolders, pathText, readBytes, readText, removeFile,
  replaceFile, resolvePath, samePath, slashRelative, writeText,
} from './files.ts';
import { compareCodePoints, filledText, integerFrom, isFilled, isObject, jsonEquals, numberFrom, numberValueOf, storedText } from './json_value.ts';
import { roundHalfEven } from './rounding.ts';
import { isoformat, runtime, strftime } from './runtime.ts';
import { deepCopy, dumps, objectKeys, parse, parseBytes, setKey, toFloat } from './storage_json.ts';
import { foldCase, splitLines, trimText } from './text.ts';
import * as fileTransaction from './studio_file_transaction.ts';
import type { TransactionFile } from './studio_file_transaction.ts';
import { loadLibraryDoc, validateBindingTargets } from './studio_material_library.ts';
import {
  BUILDER_FILES, DERIVED_DIR, PROJECT_DOCUMENT, builderFile, dataFolder, folderFile, folderName, foldProject, newRowPaths, projectFileRel, projectFolders, projectsRoots, readerRow,
} from './project_files.ts';
import type { ProjectFileKind, ProjectFolder } from './project_files.ts';
import { writeCatalogPartFacts } from './part_facts.ts';
import { reconcileMatrixWithManifest, seedMatrixFromManifest } from './studio_matrix_seed.ts';

type Dict = Record<string, unknown>;

const APP_ROOT = resolvePath(path.join(import.meta.dirname, '..'));

export const importConfig = {
  BUILDER_DIR: APP_ROOT,
  PIPELINE_DIR: path.join(APP_ROOT, 'pipeline'),
  INTAKE_ROOT: path.join(APP_ROOT, 'pipeline', '_intake'),
  VARIANTS_DIR: dataFolder(APP_ROOT),
  TRANSACTION_ROOT: builderFile(APP_ROOT, 'transactions'),
  TRANSACTION_INDEX: path.join(builderFile(APP_ROOT, 'transactions'), 'index.json'),
};
export const IMPORT_JOB_LOG_NAME = 'import_jobs.jsonl';

export class ImportBusyError extends OperationError {}
export class ImportNotFoundError extends OperationError {}
export class ImportRefusedError extends OperationError {}
export class StageFailed extends OperationError {}

export interface SourceFidelity {
  VERSION: number;
  CONTRACT_FILE: string;
  REPORT_FILE: string;
  validatePackage(root: string): Dict;
  requirePass(report: Dict): void;
}

export interface ConformancePaths {
  label: string;
  root: string;
  manifest: string;
  glb: string;
  meta: string;
  isReference: boolean;
  row?: Dict | null;
}

export interface ImportPipeline {
  sourceFidelity: SourceFidelity;
  computeIdentities(objMap: Dict, componentsDir: string): Dict;
  detectAnomalies(occurrences: Dict[], identities: Dict): Dict;
  buildGeometry(objMap: Dict, root: string, appearanceSource: string | null): void;
  writeProjectManifest(workDir: string, dataset: string, oldManifestPath: string | null): Dict;
  roundedMatrix(value: unknown[]): unknown;
  roundedCentroid(value: unknown[]): unknown;
  checkDataset(paths: ConformancePaths): Dict;
  isGlb(target: string): boolean;
  quantizeFile(target: string): Dict;
  glbMaterials(target: string): { name: unknown; baseColorFactor: number[] | null; metallicFactor: unknown; roughnessFactor: unknown }[];
  runStepImport(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

export const importPipeline: ImportPipeline = {
  sourceFidelity: {
    VERSION: sourceFidelity.VERSION,
    CONTRACT_FILE: sourceFidelity.CONTRACT_FILE,
    REPORT_FILE: sourceFidelity.REPORT_FILE,
    validatePackage: root => sourceFidelity.validatePackage(root),
    requirePass: report => sourceFidelity.requirePass(report),
  },
  computeIdentities: (objMap, componentsDir) => assetIdentity.computeIdentities(objMap, componentsDir),
  detectAnomalies: (occurrences, identities) => assetIdentity.detectAnomalies(occurrences, identities),
  buildGeometry: (objMap, root, appearanceSource) => {
    buildBuilderAssets.buildGeometry(objMap as Record<string, string>, appearanceSource, { root, log: () => undefined });
  },
  writeProjectManifest: (workDir, dataset, oldManifestPath) => projectManifest.writeProjectManifest(workDir, dataset, { oldManifestPath }),
  roundedMatrix: value => projectManifest.roundedMatrix(value),
  roundedCentroid: value => projectManifest.roundedCentroid(value),
  checkDataset: paths => conformance.checkDataset({ label: paths.label, root: paths.root, manifest: paths.manifest, glb: paths.glb, meta: paths.meta, isReference: paths.isReference, row: paths.row ?? null }),
  isGlb: target => quantizeGlb.isGlb(target),
  quantizeFile: target => quantizeGlb.quantizeFile(target),
  glbMaterials: target => glbMaterials(target),
  runStepImport: args => runNode(['--max-old-space-size=8192', path.join(importConfig.PIPELINE_DIR, 'step_obj_import.ts'), ...args]),
};

const JOBS = new Map<string, Dict>();
let activeJobId: string | null = null;
let jobsLoaded = false;

function now(): string {
  return isoformat(runtime().utcNow());
}

function safeId(value: string, label = 'dataset'): string {
  const text = trimText(value).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(text)) throw new InputError(`invalid ${label}`);
  return text;
}

function asPosix(target: string): string {
  return target.replace(/\\/g, '/');
}

export function rel(target: string): string {
  const resolved = resolvePath(target);
  for (const [label, owner] of [['intake', importConfig.INTAKE_ROOT], ['transactions', importConfig.TRANSACTION_ROOT]] as const) {
    const ownerResolved = resolvePath(owner);
    if (!isInside(resolved, ownerResolved)) continue;
    const relative = slashRelative(resolved, ownerResolved);
    if (!isInside(ownerResolved, resolvePath(importConfig.BUILDER_DIR))) return `state:${label}/${relative}`;
  }
  const builder = resolvePath(importConfig.BUILDER_DIR);
  if (isInside(resolved, builder)) return slashRelative(resolved, builder);
  return asPosix(resolved);
}

export function storedPath(value: string): string {
  const text = trimText(value);
  const normalized = text.replace(/\\/g, '/');
  const stateRoots: [string, string][] = [
    ['state:intake/', importConfig.INTAKE_ROOT],
    ['state:transactions/', importConfig.TRANSACTION_ROOT],
    ['pipeline/_intake/', importConfig.INTAKE_ROOT],
    [BUILDER_FILES.transactions, importConfig.TRANSACTION_ROOT],
  ];
  for (const [prefix, owner] of stateRoots) {
    if (normalized.startsWith(prefix)) return resolvePath(path.join(owner, normalized.slice(prefix.length)));
  }
  return path.isAbsolute(text) ? resolvePath(text) : resolvePath(path.join(importConfig.BUILDER_DIR, text));
}

function readJson(target: string, fallback: unknown): unknown {
  if (!fs.existsSync(target)) return fallback;
  return parse(readText(target));
}

function readJsonSnapshot(target: string): [Dict | null, Buffer | null] {
  let raw: Buffer;
  try {
    raw = fs.readFileSync(target);
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return [null, null];
    return [null, readBytes(target)];
  }
  const document = parseBytes(raw);
  if (!isObject(document)) throw new InputError(`existing store is not a JSON object: ${pathText(target)}`);
  return [document, raw];
}

function writeJson(target: string, payload: unknown): void {
  makeFolders(path.dirname(target));
  const temp = path.join(path.dirname(target), path.basename(target) + '.tmp');
  writeText(temp, dumps(payload, { indent: 2, ensureAscii: false }) + '\n');
  replaceFile(temp, target);
}

function sha256(target: string): string {
  return crypto.createHash('sha256').update(readBytes(target)).digest('hex');
}

export function importJobLogPath(): string {
  return path.join(importConfig.TRANSACTION_ROOT, IMPORT_JOB_LOG_NAME);
}

function persistJob(job: Dict): void {
  const target = importJobLogPath();
  makeFolders(path.dirname(target));
  const record = { schema: 2, time: now(), job: deepCopy(job) };
  appendText(target, dumps(record, { ensureAscii: false, sortKeys: true }) + '\n');
}

function loadPersistedJobs(): void {
  if (jobsLoaded) return;
  const latest = new Map<string, Dict>();
  const target = importJobLogPath();
  if (fs.existsSync(target)) {
    for (const line of splitLines(readText(target))) {
      let record: unknown;
      try {
        record = parse(line);
      } catch {
        continue;
      }
      const job = isObject(record) ? record.job : null;
      if (isObject(job) && isFilled(job.job_id)) {
        latest.set(storedText(job.job_id), job);
      }
    }
  }
  for (const [jobId, job] of latest) {
    const state = job.state;
    if (state === 'queued' || state === 'running') {
      setKey(job, 'state', 'interrupted');
      setKey(job, 'ok', false);
      setKey(job, 'gates_green', false);
      setKey(job, 'error', 'import job interrupted by server restart');
      setKey(job, 'finished_at', now());
    }
    if (!JOBS.has(jobId)) JOBS.set(jobId, job);
  }
  jobsLoaded = true;
}

function intakeDir(dataset: string): string {
  const datasetId = safeId(dataset);
  const target = resolvePath(path.join(importConfig.INTAKE_ROOT, datasetId));
  if (!isInside(target, resolvePath(importConfig.INTAKE_ROOT)) || !isDir(target)) throw new ImportNotFoundError(`intake dataset not found: ${datasetId}`);
  return target;
}

function mtimeSeconds(target: string): number {
  const stat = fs.statSync(target, { bigint: true });
  const seconds = stat.mtimeNs / 1_000_000_000n;
  const nanos = stat.mtimeNs % 1_000_000_000n;
  return Number(seconds) + Number(nanos) * 1e-9;
}

function suffixOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index !== -1 && name.slice(0, index).replace(/^\.+/, '') ? name.slice(index) : '';
}

function firstFile(paths: string[]): string | null {
  if (!paths.length) return null;
  const keyed = paths.map(item => ({ item, name: foldCase(path.basename(item)), mtime: mtimeSeconds(item) }));
  keyed.sort((a, b) => compareCodePoints(a.name, b.name) || a.mtime - b.mtime);
  return at(keyed, 0).item;
}

function largestFile(paths: string[]): string | null {
  if (!paths.length) return null;
  const keyed = paths.map(item => ({ item, size: fs.statSync(item).size, name: foldCase(path.basename(item)) }));
  keyed.sort((a, b) => b.size - a.size || compareCodePoints(a.name, b.name));
  return at(keyed, 0).item;
}

function fileInfo(target: string): Dict {
  return { path: rel(target), size: fs.statSync(target).size, mtime: toFloat(mtimeSeconds(target)) };
}

function childFiles(directory: string): string[] {
  return fs.readdirSync(directory).map(name => path.join(directory, name)).filter(isFile);
}

function intakeItem(datasetDir: string): Dict | null {
  if (!isDir(datasetDir) || path.basename(datasetDir).startsWith('.')) return null;
  const files = childFiles(datasetDir);
  const steps = files.filter(item => ['.step', '.stp'].includes(foldCase(suffixOf(path.basename(item)))))
    .sort((a, b) => compareCodePoints(foldCase(path.basename(a)), foldCase(path.basename(b))));
  const step = firstFile(steps);
  if (step === null) return null;
  const obj = largestFile(files.filter(item => foldCase(suffixOf(path.basename(item))) === '.obj'));
  const appearances = firstFile(files.filter(item => {
    const name = foldCase(path.basename(item));
    return name === 'appearances.json' || name.endsWith('.appearances.json');
  }));
  const occurrences = firstFile(files.filter(item => {
    const name = foldCase(path.basename(item));
    return name === 'occurrences.json' || name.endsWith('.occurrences.json');
  }));
  const confirmations = firstFile(files.filter(item => foldCase(path.basename(item)) === projectManifest.CONFIRMATIONS_FILE));
  const stepInfo = fileInfo(step);
  const info: Record<string, Dict> = { step: stepInfo };
  if (obj) info.obj = fileInfo(obj);
  if (appearances) info.appearances = fileInfo(appearances);
  if (occurrences) info.occurrences = fileInfo(occurrences);
  if (confirmations) info.confirmations = fileInfo(confirmations);
  const sizes: Dict = {}, mtimes: Dict = {};
  for (const [key, value] of Object.entries(info)) {
    sizes[key] = value.size;
    mtimes[key] = value.mtime;
  }
  return {
    dataset: path.basename(datasetDir),
    step: stepInfo.path,
    steps: steps.map(item => fileInfo(item).path),
    obj: info.obj?.path ?? null,
    appearances: info.appearances?.path ?? null,
    ...(info.occurrences ? { occurrences: info.occurrences.path } : {}),
    ...(info.confirmations ? { confirmations: info.confirmations.path } : {}),
    files: info,
    sizes,
    mtimes,
  };
}

export function listIntake(): Dict[] {
  if (!fs.existsSync(importConfig.INTAKE_ROOT)) return [];
  const children = fs.readdirSync(importConfig.INTAKE_ROOT).map(name => path.join(importConfig.INTAKE_ROOT, name));
  children.sort((a, b) => compareCodePoints(foldCase(path.basename(a)), foldCase(path.basename(b))));
  return children.map(intakeItem).filter((item): item is Dict => item !== null);
}

function itemForDataset(dataset: string): Dict {
  const item = intakeItem(intakeDir(dataset));
  if (item === null) throw new ImportNotFoundError(`dataset has no STEP file: ${dataset}`);
  return item;
}

type StageResult = string | Dict | null | undefined;

async function stage(job: Dict, name: string, action: (print: (line: string) => void) => StageResult | Promise<StageResult>): Promise<boolean> {
  setKey(job, 'stage', name);
  persistJob(job);
  const started = performance.now();
  let output = '';
  const print = (line: string): void => {
    output += line + '\n';
  };
  const elapsed = (): unknown => toFloat(roundHalfEven((performance.now() - started) / 1000, 3));
  try {
    const result = await action(print);
    let payload: Dict;
    let ok: boolean;
    let summary: string;
    if (isObject(result)) {
      payload = { ...result };
      ok = isFilled('ok' in payload ? payload.ok : true);
      delete payload.ok;
      summary = storedText('summary' in payload ? payload.summary : (ok ? 'PASS' : 'FAIL'));
      delete payload.summary;
    } else {
      payload = {};
      ok = true;
      summary = result || 'PASS';
    }
    if (!ok) throw new StageFailed(summary);
    (job.stages as Dict[]).push({ stage: name, ok: true, summary, elapsed_s: elapsed(), log_tail: output.slice(-4000), ...payload });
    persistJob(job);
    return true;
  } catch (error) {
    (job.stages as Dict[]).push({ stage: name, ok: false, summary: errorText(error), elapsed_s: elapsed(), log_tail: output.slice(-4000) });
    setKey(job, 'error', errorText(error));
    persistJob(job);
    return false;
  }
}

function runNode(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', ...args], { cwd: importConfig.PIPELINE_DIR, windowsHide: true });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function occurrencesArgs(item: Dict): string[] {
  return isFilled(item.occurrences) ? ['--occurrences', storedPath(storedText(item.occurrences))] : [];
}

function stepsOf(item: Dict): string[] {
  const listed = item.steps;
  return Array.isArray(listed) && listed.length ? listed.map(step => storedPath(storedText(step))) : [storedPath(storedText(item.step))];
}

async function runMultiStepIntake(steps: string[], item: Dict, workDir: string, print: (line: string) => void): Promise<string> {
  if (isFilled(item.obj) || isFilled(item.appearances)) {
    throw new OperationError('an intake with several STEP exports takes no OBJ or appearances file');
  }
  const parts: string[] = [];
  const lines: string[] = [];
  for (const [index, step] of steps.entries()) {
    const partDir = path.join(path.dirname(workDir), `${path.basename(workDir)}.step-${index + 1}`);
    fs.rmSync(partDir, { recursive: true, force: true });
    const args = ['--step', step, '--out', partDir, ...occurrencesArgs(item)];
    const imported = await importPipeline.runStepImport(args);
    if (imported.code !== 0) throw new OperationError(`${path.basename(step)}: ${imported.stderr.trim().split(/\r?\n/).pop() || 'STEP import failed'}`);
    parts.push(partDir);
    print(`imported ${path.basename(step)}`);
  }
  try {
    const merged = stepUnion.mergeIntakes(parts, workDir);
    lines.push(`merged ${storedText(merged.exports)} STEP exports: ${storedText(merged.occurrences)} occurrences (${storedText(merged.repeated)} repeated across exports), ${storedText(merged.components)} components`);
  } finally {
    for (const partDir of parts) fs.rmSync(partDir, { recursive: true, force: true });
  }
  return lines.join('\n') + '\nappearance source: STEP colours';
}

function writeFusionPaths(item: Dict, workDir: string): string {
  if (!isFilled(item.occurrences)) return '';
  const sidecar = storedPath(storedText(item.occurrences));
  const occurrences = readJson(path.join(workDir, 'occurrences.json'), []);
  const paths = projectManifest.fusionPathsFromSidecar(Array.isArray(occurrences) ? occurrences as Dict[] : [], readJson(sidecar, null));
  writeJson(path.join(workDir, projectManifest.FUSION_PATHS_FILE), Object.fromEntries([...paths].sort(([a], [b]) => compareCodePoints(a, b))));
  return `\noccurrence sidecar: ${path.basename(sidecar)}, ${paths.size} of ${Array.isArray(occurrences) ? occurrences.length : 0} occurrences listed`;
}

export async function runIntakeStage(item: Dict, workDir: string, opts: Dict, print: (line: string) => void): Promise<string> {
  const summary = await runStepIntake(item, workDir, opts, print);
  let confirmed = '';
  if (isFilled(item.confirmations)) {
    const source = storedPath(storedText(item.confirmations));
    copyWithTimes(source, path.join(workDir, projectManifest.CONFIRMATIONS_FILE));
    const decisions = projectManifest.confirmationsFrom(readJson(source, null));
    confirmed = `\nidentity decisions: ${decisions.carry.size} carried, ${decisions.release.size} released`;
  }
  return summary + writeFusionPaths(item, workDir) + confirmed;
}

async function runStepIntake(item: Dict, workDir: string, opts: Dict, print: (line: string) => void): Promise<string> {
  const steps = stepsOf(item);
  if (steps.length > 1) return runMultiStepIntake(steps, item, workDir, print);
  const stepPath = storedPath(storedText(item.step));
  const objPath = isFilled(item.obj) ? storedPath(storedText(item.obj)) : null;
  const appearancesPath = isFilled(item.appearances) ? storedPath(storedText(item.appearances)) : null;
  const appearanceNote = appearancesPath !== null ? path.basename(appearancesPath) : 'STEP colours';
  const summaryFile = createTempFile(os.tmpdir(), 'builder-import-summary-', '.txt');
  try {
    const args = ['--step', stepPath, '--out', workDir, ...occurrencesArgs(item), '--summary-out', summaryFile];
    if (objPath !== null) args.push('--obj', objPath);
    if (appearancesPath !== null) args.push('--appearances', appearancesPath);
    const wrap = opts.wrap_section;
    if (wrap !== null && wrap !== undefined) args.push('--wrap-section', storedText(wrap));
    const imported = await importPipeline.runStepImport(args);
    if (imported.stdout) print(imported.stdout.replace(/\r\n/g, '\n').replace(/\n$/, ''));
    if (imported.code !== 0) throw new OperationError(imported.stderr.trim().split(/\r?\n/).pop() || 'STEP import failed');
    return readText(summaryFile) + `\nappearance source: ${appearanceNote}`;
  } finally {
    removeFile(summaryFile, true);
  }
}

function loadRebuildDocs(workDir: string): [Dict[], Dict] {
  const occurrences = readJson(path.join(workDir, 'occurrences.json'), []);
  const objMap = readJson(path.join(workDir, 'comp_obj_map.json'), {});
  if (!Array.isArray(occurrences) || !occurrences.length || !isObject(objMap) || !objectKeys(objMap).length) throw new StageFailed('missing or empty rebuild contract');
  return [occurrences as Dict[], objMap];
}

export function runGate0Stage(workDir: string): Dict {
  const [occurrences, objMap] = loadRebuildDocs(workDir);
  const identities = importPipeline.computeIdentities(objMap, path.join(workDir, 'components'));
  const report = importPipeline.detectAnomalies(occurrences, identities);
  writeJson(path.join(workDir, 'identities.json'), identities);
  writeJson(path.join(workDir, 'anomalies.json'), report);
  return {
    ok: integerFrom(isFilled(report.open_hard) ? report.open_hard : 0) === 0,
    summary: `open_hard=${storedText(report.open_hard)} components=${objectKeys(identities).length}`,
    report,
  };
}

function normalizeProjectDir(value: unknown): string | null {
  const text = typeof value === 'string' ? trimText(value) : '';
  return text ? resolvePath(text) : null;
}

function diskDatasetRow(datasetId: string): Dict | null {
  for (const file of [dsreg.registryConfig.REGISTRY_PATH, dsreg.localRegistryPath()]) {
    if (!fs.existsSync(file)) continue;
    const doc = readJson(file, {});
    const datasets = isObject(doc) && isObject(doc.datasets) ? doc.datasets : null;
    if (datasets && isObject(datasets[datasetId])) return datasets[datasetId];
  }
  return null;
}

function readRegistryFile(target: string): dsreg.Registry {
  const document = parseBytes(readBytes(target));
  dsreg.validateRegistry(document);
  return document as dsreg.Registry;
}

function isLocalDataset(datasetId: string): boolean {
  const localFile = dsreg.localRegistryPath();
  if (!fs.existsSync(localFile)) return false;
  const local = readJson(localFile, {});
  const localDatasets = isObject(local) && isObject(local.datasets) ? local.datasets : null;
  if (!localDatasets || !Object.hasOwn(localDatasets, datasetId)) return false;
  const tracked = readJson(dsreg.registryConfig.REGISTRY_PATH, {});
  const trackedDatasets = isObject(tracked) && isObject(tracked.datasets) ? tracked.datasets : null;
  return !(trackedDatasets && Object.hasOwn(trackedDatasets, datasetId));
}

function liveManifestFor(dataset: string, projectDir: string | null = null): string | null {
  if (projectDir !== null) {
    const candidate = path.join(projectDir, must(folderFile('manifest'), 'manifest folder path'));
    return fs.existsSync(candidate) ? candidate : null;
  }
  const registry = dsreg.loadRegistry();
  if (dataset in (registry.datasets as Dict)) return dsreg.paths(dataset, registry).manifest;
  const diskRow = projectsRoots().length ? diskDatasetRow(dataset) : null;
  const manifestRel = diskRow !== null && isFilled(diskRow.manifest) ? storedText(diskRow.manifest) : storedText(dsreg.defaultDatasetRow(dataset).manifest);
  const candidate = path.join(importConfig.BUILDER_DIR, manifestRel);
  return fs.existsSync(candidate) ? candidate : null;
}

export function runBuildStage(workDir: string, dataset: string, projectDir: string | null = null): Dict {
  const [, objMap] = loadRebuildDocs(workDir);
  const appearancePath = path.join(workDir, 'appearances.json');
  importPipeline.buildGeometry(objMap, workDir, fs.existsSync(appearancePath) ? appearancePath : null);
  const report = importPipeline.writeProjectManifest(workDir, dataset, liveManifestFor(dataset, projectDir));
  if (!fs.existsSync(path.join(workDir, 'appearances.json'))) writeText(path.join(workDir, 'appearances.json'), '{}\n');
  return { ok: true, summary: `built shared.glb + manifest.json; ${storedText(report.parts)} occurrences`, identityReport: report };
}

function validateSourceFinal(workDir: string): Dict {
  const fidelity = importPipeline.sourceFidelity;
  const meta = readJson(path.join(workDir, 'export_meta.json'), {});
  const contract = path.join(workDir, fidelity.CONTRACT_FILE);
  const version = isObject(meta) ? meta.source_fidelity_version : null;
  const contractSha = isObject(meta) ? meta.source_contract_sha256 : null;
  if (!jsonEquals(version, fidelity.VERSION) || !isFile(contract) || contractSha !== sha256(contract)) {
    throw new StageFailed('source contract missing or changed; rerun intake');
  }
  return fidelity.validatePackage(workDir);
}

export function runGate1Stage(workDir: string): Dict {
  const report = validateSourceFinal(workDir);
  writeJson(path.join(workDir, importPipeline.sourceFidelity.REPORT_FILE), report);
  return {
    ok: report.ok,
    summary: `source-to-final checked=${storedText(report.checked)} failures=${storedText(report.failure_count)}`,
    failures: (report.failures as unknown[]).slice(0, 20),
  };
}

function safeName(value: string): string {
  return value.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

export function runGate2Stage(workDir: string): Dict {
  const [occurrences] = loadRebuildDocs(workDir);
  const scene = readGlb(readBytes(path.join(workDir, 'shared.glb')));
  const nodes = new Set(scene.geometry.keys());
  const baseNodes = new Set([...nodes].map(name => {
    const index = name.lastIndexOf('--');
    return index === -1 ? name : name.slice(0, index);
  }));
  const components = new Set(occurrences.map(row => filledText(isObject(row) ? row.comp : null)));
  const missing = [...components].filter(comp => !baseNodes.has(safeName(comp))).sort(compareCodePoints);
  return { ok: !missing.length, summary: `nodes=${nodes.size} components=${components.size} missing=${missing.length}`, missing: missing.slice(0, 20) };
}

export function runGate3Stage(workDir: string): Dict {
  const [occurrences] = loadRebuildDocs(workDir);
  const manifest = readJson(path.join(workDir, 'manifest.json'), {}) as Dict;
  const parts = new Map<string, Dict>();
  for (const entry of Object.values(manifest)) {
    if (!isObject(entry)) continue;
    for (const part of ((isFilled(entry.parts) ? entry.parts : []) as unknown[])) {
      if (!isObject(part)) continue;
      parts.set(filledText(part.sourcePath, filledText(part.path)), part);
    }
  }
  const byPath = new Map<string, Dict>();
  for (const row of occurrences) {
    byPath.set(filledText(isObject(row) ? row.path : null), row);
  }
  const onlyOcc = [...byPath.keys()].filter(key => !parts.has(key)).sort(compareCodePoints);
  const onlyManifest = [...parts.keys()].filter(key => !byPath.has(key)).sort(compareCodePoints);
  const rounded = (row: Dict, field: string): unknown => {
    const value = isObject(row) ? row[field] : null;
    if (field === 'm' && Array.isArray(value)) return importPipeline.roundedMatrix(value);
    if (field === 'c' && Array.isArray(value)) return importPipeline.roundedCentroid(value);
    return value;
  };
  let mismatch = 0;
  for (const [key, occurrence] of byPath) {
    const part = parts.get(key);
    if (part === undefined) continue;
    if (['m', 'c', 'meshFrame'].some(field => !jsonEquals(rounded(occurrence, field), part[field]))) mismatch += 1;
  }
  const ids = [...parts.values()].map(part => filledText(part.occId));
  const idErrors = ids.filter(value => !value).length + (ids.length - new Set(ids).size);
  return {
    ok: !onlyOcc.length && !onlyManifest.length && mismatch === 0 && idErrors === 0,
    summary: `occurrences=${byPath.size} manifest=${parts.size} placement_mismatch=${mismatch} id_errors=${idErrors}`,
    onlyOccurrences: onlyOcc.slice(0, 20),
    onlyManifest: onlyManifest.slice(0, 20),
  };
}

export function runConsolidatedGateStage(workDir: string, dataset: string): Dict {
  const report = importPipeline.checkDataset({
    label: dataset, root: workDir, manifest: path.join(workDir, 'manifest.json'), glb: path.join(workDir, 'shared.glb'),
    meta: path.join(workDir, 'export_meta.json'), isReference: false,
  });
  const issues = ((isFilled(report.issues) ? report.issues : []) as unknown[]);
  return {
    ok: isFilled(report.ok),
    summary: `conformance=${isFilled(report.ok) ? 'ok' : 'fail'} issues=${issues.length}`,
    issues: issues.slice(0, 20),
    notes: isFilled(report.notes) ? report.notes : [],
  };
}

function jobOutputHashes(workDir: string): Dict {
  const fidelity = importPipeline.sourceFidelity;
  const names = ['shared.glb', 'manifest.json', 'face_groups.json', 'export_meta.json', 'identities.json',
    'identity_report.json', 'appearances.json', 'occurrences.json', 'comp_obj_map.json',
    fidelity.CONTRACT_FILE, fidelity.REPORT_FILE, 'obj_assignment.json'];
  const missing = names.filter(name => !fs.existsSync(path.join(workDir, name)));
  if (missing.length) throw new StageFailed('missing import outputs: ' + missing.join(', '));
  if (fs.existsSync(path.join(workDir, stepUnion.STEP_SOURCES_FILE))) names.push(stepUnion.STEP_SOURCES_FILE);
  if (fs.existsSync(path.join(workDir, projectManifest.FUSION_PATHS_FILE))) names.push(projectManifest.FUSION_PATHS_FILE);
  if (fs.existsSync(path.join(workDir, projectManifest.CONFIRMATIONS_FILE))) names.push(projectManifest.CONFIRMATIONS_FILE);
  const out: Dict = {};
  for (const name of names) out[name] = sha256(path.join(workDir, name));
  return out;
}

function inputHashes(item: Dict): Dict {
  const paths = new Map<string, string>();
  for (const key of ['step', 'obj', 'appearances', 'occurrences', 'confirmations']) {
    if (isFilled(item[key])) paths.set(key, storedPath(storedText(item[key])));
  }
  for (const step of stepsOf(item).slice(1)) paths.set('step:' + path.basename(step), step);
  const obj = paths.get('obj');
  if (obj !== undefined) {
    const folder = path.dirname(obj);
    const mtls = fs.readdirSync(folder).filter(name => /\.mtl$/i.test(name)).sort((a, b) => compareCodePoints(a.toLowerCase(), b.toLowerCase()));
    for (const name of mtls) paths.set('mtl:' + name, path.join(folder, name));
  }
  const out: Dict = {};
  for (const [key, target] of paths) out[key] = sha256(target);
  return out;
}

export const IMPORT_WORK = {
  identity: (args: Dict): Dict => runGate0Stage(String(args.workDir)),
  build: (args: Dict): Dict => runBuildStage(String(args.workDir), String(args.dataset), normalizeProjectDir(args.projectDir)),
  placement: (args: Dict): Dict => runGate1Stage(String(args.workDir)),
  geometry: (args: Dict): Dict => runGate2Stage(String(args.workDir)),
  manifest: (args: Dict): Dict => runGate3Stage(String(args.workDir)),
  conformance: (args: Dict): Dict => runConsolidatedGateStage(String(args.workDir), String(args.dataset)),
  inputHashes: (args: Dict): Dict => inputHashes(args.item as Dict),
  outputHashes: (args: Dict): Dict => jobOutputHashes(String(args.workDir)),
  materials: (args: Dict): Dict[] => discoverImportMaterials(String(args.workDir)),
  sourceFinal: (args: Dict): Dict => validateSourceFinal(String(args.workDir)),
  promotionGeometry: (args: Dict): Dict => promotionGeometry(args),
};

export type ImportWorkName = keyof typeof IMPORT_WORK;

export interface ImportWorkRequest { name: ImportWorkName; args: Dict }

export const importWork = {
  // eslint-disable-next-line @typescript-eslint/require-await
  run: async (name: ImportWorkName, args: Dict): Promise<unknown> => IMPORT_WORK[name](args),
};

type WorkSteps<T> = Generator<ImportWorkRequest, T, unknown>;

function runStepsHere<T>(steps: WorkSteps<T>): T {
  let next = steps.next();
  while (!next.done) {
    let value: unknown;
    try {
      value = IMPORT_WORK[next.value.name](next.value.args);
    } catch (error) {
      next = steps.throw(error);
      continue;
    }
    next = steps.next(value);
  }
  return next.value;
}

const BBOX_INDEX_FILE = folderName('boundingBoxes');

const PROMOTED_RECORDS: ProjectFileKind[] = ['faceGroups', 'materialBindings', 'importMeta', 'identities', 'identityReport', 'sourceContract', 'sourceFidelity', 'objAssignment', 'cadSources'];

function* work<T>(name: ImportWorkName, args: Dict): WorkSteps<T> {
  return (yield { name, args }) as T;
}

function promotionGeometry(args: Dict): Dict {
  const dataset = String(args.dataset);
  const promotedGlb = String(args.promotedGlb);
  const beside = path.join(String(args.generatedDir), 'project'), manifestPath = path.join(beside, 'manifest.json');
  makeFolders(beside);
  for (const [name, from] of [['manifest.json', path.join(String(args.workDir), 'manifest.json')], ['face_groups.json', path.join(String(args.workDir), 'face_groups.json')],
    ['appearances.json', String(args.appearanceSource)], ['bom_rules.json', path.join(path.dirname(String(args.liveManifestPath)), folderName('bomRules'))]]) {
    if (fs.existsSync(String(from))) copyWithTimes(String(from), path.join(beside, String(name)));
  }
  const quantization = importPipeline.quantizeFile(promotedGlb);
  const generated = refreshDerivedData.generateDatasetArtifacts(dataset, {
    row: args.row as Dict, manifestPath, glbPath: promotedGlb, outputDir: String(args.generatedDir),
    provenanceSourcePaths: new Map([
      ['manifest', String(args.provenanceManifestPath ?? args.liveManifestPath)],
      ['geometry', String(args.provenanceGlbPath ?? args.liveGlbPath)],
      ['faceGroups', String(args.provenanceFaceGroupsPath ?? args.liveFaceGroupsPath)],
    ]),
  });
  const issues = refreshDerivedData.validateGenerated(dataset, { manifestPath, glbPath: promotedGlb, artifacts: generated });
  const bboxIndex = path.join(String(args.generatedDir), BBOX_INDEX_FILE);
  const members = memberCachePath(String(args.liveDerivedDir));
  const catalog = loadGeometryCatalog(manifestPath, promotedGlb, bboxIndex, fs.existsSync(members) ? members : null, null, String(args.liveGlbPath));
  const writtenFacts = writeCatalogPartFacts(catalog, {
    dataset,
    factsDir: path.join(String(args.generatedDir), 'joins'),
    existingFactsFile: String(args.liveFactsPath),
  });
  return { quantization, generated: [...generated], issues, bboxIndex, factsFile: writtenFacts.factsFile, directionalFile: writtenFacts.directionalFile };
}

function materialSig(name: unknown): string {
  const key = canonicalMaterialKey(name);
  return key ? 'n:' + key : '';
}

function clamp01(value: number): number {
  return Math.max(0.0, Math.min(1.0, value));
}

function materialValues(pbrValue: unknown = null): Dict {
  const pbr: Dict = isObject(pbrValue) ? pbrValue : {};
  let color = pbr.baseColorFactor;
  if (!Array.isArray(color) || color.length < 3) color = [0.5, 0.5, 0.5];
  const colors = color as unknown[];
  const number = (value: unknown, fallback: number): number => {
    try {
      const result = numberFrom(value);
      return result === result ? result : fallback;
    } catch {
      return fallback;
    }
  };
  return {
    color: colors.slice(0, 3).map(value => toFloat(clamp01(number(value, 0.5)))),
    metal: toFloat(clamp01(number(pbr.metallicFactor, 0.0))),
    rough: toFloat(clamp01(number(pbr.roughnessFactor, 0.45))),
    opacity: toFloat(clamp01(number(colors.length > 3 ? colors[3] : 1.0, 1.0))),
  };
}

function sortedMaterialRows(rows: Map<string, Dict>): Dict[] {
  return [...rows.values()].sort((a, b) => compareCodePoints(foldCase(storedText(a.name)), foldCase(storedText(b.name))) || compareCodePoints(storedText(a.sourceId), storedText(b.sourceId)));
}

function discoverGlbMaterials(target: string): Dict[] {
  let materials: ReturnType<ImportPipeline['glbMaterials']>;
  try {
    materials = importPipeline.glbMaterials(target);
  } catch {
    return [];
  }
  const rows = new Map<string, Dict>();
  for (const material of materials) {
    const name = displayMaterialName(material.name);
    const sourceId = materialSig(name);
    if (!name || !sourceId) continue;
    if (!rows.has(sourceId)) {
      const factor = material.baseColorFactor === null ? null : material.baseColorFactor.map(value => (value > 1.0 ? value / 255.0 : value));
      rows.set(sourceId, { sourceId, name, uses: 0, values: materialValues({ baseColorFactor: factor, metallicFactor: material.metallicFactor, roughnessFactor: material.roughnessFactor }) });
    }
    const row = got(rows, sourceId);
    row.uses = numberValueOf(row.uses) + 1;
  }
  return sortedMaterialRows(rows);
}

export function discoverImportMaterials(workDir: string): Dict[] {
  const source = readJson(path.join(workDir, 'appearances.json'), {});
  const materials = isObject(source) ? source.materials : null;
  const rows = new Map<string, Dict>();
  if (isObject(materials)) {
    for (const [rawName, raw] of Object.entries(materials)) {
      const name = displayMaterialName(rawName);
      const sourceId = materialSig(name);
      if (!name || !sourceId) continue;
      const row: Dict = isObject(raw) ? raw : {};
      const assignments = isObject(row.assignments) ? row.assignments : {};
      const uses = Object.values(assignments).reduce<number>((total, value) => total + integerFrom(isFilled(value) ? value : 0), 0);
      rows.set(sourceId, { sourceId, name, uses, values: materialValues(row.pbr) });
    }
  } else if (isObject(source)) {
    for (const rawName of Object.values(source)) {
      if (typeof rawName !== 'string') continue;
      const name = displayMaterialName(rawName);
      const sourceId = materialSig(name);
      if (!name || !sourceId) continue;
      if (!rows.has(sourceId)) rows.set(sourceId, { sourceId, name, uses: 0, values: materialValues() });
      const row = got(rows, sourceId);
      row.uses = numberValueOf(row.uses) + 1;
    }
  }
  if (rows.size) return sortedMaterialRows(rows);
  return discoverGlbMaterials(path.join(workDir, 'shared.glb'));
}

function existingMaterialBindings(dataset: string, projectDir: string | null = null): Dict {
  let target: string | null = null;
  if (projectDir !== null) {
    target = path.join(projectDir, must(folderFile('materialBindings'), 'material bindings folder path'));
  } else {
    const registry = dsreg.loadRegistry();
    if (dataset in ((isFilled(registry.datasets) ? registry.datasets : {}) as Dict)) {
      target = path.join(dsreg.paths(dataset, registry).root, folderName('materialBindings'));
    } else if (projectsRoots().length) {
      const diskRow = diskDatasetRow(dataset);
      if (diskRow !== null && isFilled(diskRow.base)) target = path.join(targetPath(storedText(diskRow.base)), folderName('materialBindings'));
    }
  }
  if (target === null) return {};
  const doc = readJson(target, {});
  const bindings = isObject(doc) ? doc.bindings : null;
  const out: Dict = {};
  for (const [key, value] of Object.entries(isObject(bindings) ? bindings : {})) if (typeof value === 'string') out[key] = value;
  return out;
}

async function runJob(jobId: string, dataset: string, opts: Dict): Promise<void> {
  const job = got(JOBS, jobId);
  setKey(job, 'state', 'running');
  persistJob(job);
  try {
    const item = itemForDataset(dataset);
    const workDir = path.join(intakeDir(dataset), '.out', jobId);
    const jobProjectDir = normalizeProjectDir(opts.projectDir);
    makeFolders(path.dirname(workDir));
    fs.mkdirSync(workDir);
    setKey(job, 'work_dir', rel(workDir));
    setKey(job, 'item', item);
    setKey(job, 'input_hashes', await importWork.run('inputHashes', { item }));
    setKey(job, 'source_fidelity_version', importPipeline.sourceFidelity.VERSION);
    persistJob(job);
    const gate = (name: ImportWorkName) => () => importWork.run(name, { workDir, dataset, ...(jobProjectDir !== null ? { projectDir: jobProjectDir } : {}) }) as Promise<Dict>;
    const ok = (
      await stage(job, 'intake', print => runIntakeStage(item, workDir, opts, print))
      && await stage(job, 'identity', gate('identity'))
      && await stage(job, 'build', gate('build'))
      && await stage(job, 'placement', gate('placement'))
      && await stage(job, 'geometry', gate('geometry'))
      && await stage(job, 'manifest', gate('manifest'))
      && await stage(job, 'conformance', gate('conformance'))
    );
    setKey(job, 'ok', ok);
    setKey(job, 'gates_green', ok);
    if (ok) {
      if (!jsonEquals(job.input_hashes, await importWork.run('inputHashes', { item }))) throw new StageFailed('CAD inputs changed during import');
      setKey(job, 'materials', await importWork.run('materials', { workDir }));
      setKey(job, 'existing_material_bindings', existingMaterialBindings(dataset, jobProjectDir));
      setKey(job, 'output_hashes', await importWork.run('outputHashes', { workDir }));
    }
    setKey(job, 'finished_at', now());
    setKey(job, 'state', ok ? 'done' : 'failed');
    persistJob(job);
  } catch (error) {
    setKey(job, 'state', 'failed');
    setKey(job, 'ok', false);
    setKey(job, 'gates_green', false);
    setKey(job, 'error', errorText(error));
    setKey(job, 'finished_at', now());
    persistJob(job);
  } finally {
    if (activeJobId === jobId) activeJobId = null;
  }
}

export const runningJobs = new Map<string, Promise<void>>();

export function runImport(dataset: string, opts: Dict | null = null): Dict {
  const datasetId = safeId(dataset);
  const options = { ...(opts ?? {}) };
  const normalizedDir = normalizeProjectDir(options.projectDir);
  if (normalizedDir !== null) options.projectDir = normalizedDir;
  itemForDataset(datasetId);
  loadPersistedJobs();
  if (activeJobId && JOBS.get(activeJobId)?.state === 'running') throw new ImportBusyError(`import already running: ${activeJobId}`);
  const jobId = 'imp-' + strftime(runtime().utcNow(), '%Y%m%d-%H%M%S') + '-' + runtime().uuid4Hex().slice(0, 8);
  JOBS.set(jobId, {
    job_id: jobId,
    dataset: datasetId,
    opts: options,
    input_kind: 'raw-cad',
    state: 'queued',
    stage: 'queued',
    ok: false,
    gates_green: false,
    stages: [],
    registry_rev: dsreg.registryRev(),
    created_at: now(),
  });
  activeJobId = jobId;
  persistJob(got(JOBS, jobId));
  const running = new Promise<void>(resolve => setImmediate(resolve)).then(() => runJob(jobId, datasetId, options));
  runningJobs.set(jobId, running);
  void running.finally(() => runningJobs.delete(jobId));
  return importStatus(jobId);
}

export function importStatus(jobId: string): Dict {
  loadPersistedJobs();
  const job = JOBS.get(jobId);
  if (job === undefined) throw new ImportNotFoundError(`unknown import job: ${jobId}`);
  return deepCopy(job);
}

function* greenJobSteps(dataset: string, jobId: string): WorkSteps<[Dict, string]> {
  loadPersistedJobs();
  const job = JOBS.get(jobId);
  if (job === undefined) throw new ImportNotFoundError(`unknown import job: ${jobId}`);
  if (job.dataset !== dataset) throw new ImportRefusedError('job does not belong to dataset');
  if (job.state !== 'done' || !isFilled(job.gates_green)) throw new ImportRefusedError('import job is not gate-green');
  if (!jsonEquals(job.source_fidelity_version, importPipeline.sourceFidelity.VERSION)) throw new ImportRefusedError('legacy import was not source-validated; rerun intake');
  if (job.registry_rev !== dsreg.registryRev()) throw new ImportRefusedError('registry changed after this import started; rerun the import');
  const workDir = storedPath(filledText(job.work_dir));
  if (!isDir(workDir) || !isInside(workDir, resolvePath(importConfig.INTAKE_ROOT))) throw new ImportNotFoundError('job output directory is missing');
  const expected = isFilled(job.output_hashes) ? job.output_hashes : {};
  if (!jsonEquals(expected, yield* work('outputHashes', { workDir }))) throw new ImportRefusedError('gate-green job outputs changed after verification');
  try {
    if (!isFilled(job.input_hashes) || !jsonEquals(job.input_hashes, yield* work('inputHashes', { item: job.item }))) throw new ImportRefusedError('CAD inputs changed after verification; rerun intake');
    importPipeline.sourceFidelity.requirePass(yield* work<Dict>('sourceFinal', { workDir }));
  } catch (error) {
    if (error instanceof ImportRefusedError) throw error;
    if (error instanceof InputError || error instanceof MissingKeyError || error instanceof FileSystemError || error instanceof StageFailed) throw new ImportRefusedError(errorText(error));
    throw error;
  }
  return [job, workDir];
}

function targetPath(value: string): string {
  const target = resolvePath(path.join(importConfig.BUILDER_DIR, value));
  if (!isInside(target, resolvePath(importConfig.BUILDER_DIR))) throw new ImportRefusedError(`target escapes Builder root: ${value}`);
  return target;
}

function projectTarget(projectRoot: string, relative: string): string {
  const root = resolvePath(projectRoot);
  const target = resolvePath(path.join(root, relative));
  if (!isInside(target, root) || samePath(target, root)) throw new ImportRefusedError(`target escapes project folder: ${relative}`);
  return target;
}

function rollbackTargetPath(value: string, projectRoot: string | null): string {
  if (projectRoot === null) return targetPath(value);
  if (value.replace(/\\/g, '/').split('/').includes('..')) throw new ImportRefusedError(`target escapes project folder: ${value}`);
  const root = resolvePath(projectRoot);
  const target = storedPath(value);
  if (!isInside(target, root) || samePath(target, root)) throw new ImportRefusedError(`target escapes project folder: ${value}`);
  return target;
}

function jobProjectDir(jobId: string): string | null {
  loadPersistedJobs();
  const job = JOBS.get(jobId);
  return isObject(job) && isObject(job.opts) ? normalizeProjectDir(job.opts.projectDir) : null;
}

function loadExistingProjectFolder(datasetId: string, projectDir: string): ProjectFolder | null {
  if (fs.existsSync(projectDir) && !isDir(projectDir)) throw new ImportRefusedError(`project folder is not a directory: ${projectDir}`);
  const docFile = path.join(projectDir, PROJECT_DOCUMENT);
  if (!fs.existsSync(docFile)) return null;
  let found: ProjectFolder[];
  try {
    found = projectFolders([projectDir]);
  } catch (error) {
    throw new ImportRefusedError(errorText(error));
  }
  const project = found[0];
  if (!project || project.id !== datasetId) throw new ImportRefusedError(`project folder belongs to dataset ${project?.id ?? 'unknown'}, not ${datasetId}`);
  return project;
}

function transactionRecords(): Dict[] {
  const rows = readJson(importConfig.TRANSACTION_INDEX, []);
  return Array.isArray(rows) ? rows as Dict[] : [];
}

function appendTransaction(record: Dict): void {
  commitLock(importConfig.TRANSACTION_INDEX, () => {
    const rows = transactionRecords();
    rows.push(record);
    writeJson(importConfig.TRANSACTION_INDEX, rows);
  });
}

function applyTransaction(pairs: [string, string][], transactionDir: string, options: {
  expectedHashes?: Map<string, string | null>;
  expectedTargets?: Map<string, string | null>;
  matrixPaths?: string[];
  verify?: () => void;
} = {}): TransactionFile[] {
  try {
    return fileTransaction.applyFiles(pairs, transactionDir, {
      expectedSources: options.expectedHashes ?? null,
      expectedTargets: options.expectedTargets ?? fileTransaction.captureTargets(pairs.map(([, target]) => target)),
      matrixPaths: options.matrixPaths ?? [], describe: rel, verify: options.verify ?? null,
    });
  } catch (error) {
    if (error instanceof InputError || error instanceof StaleRevError) throw new ImportRefusedError(errorText(error));
    throw error;
  }
}

interface LiveDatasetTarget {
  root: string;
  manifest: string;
  glb: string;
  derivedDir: string;
  derived: Record<string, boolean>;
  row: Dict;
  projectDir: string | null;
}

function validateLiveDataset(dataset: string, live: LiveDatasetTarget): void {
  if (live.projectDir !== null) {
    const [project] = projectFolders([live.projectDir]);
    if (!project || project.id !== dataset) throw new ImportRefusedError(`post-promote project folder mismatch for ${dataset}`);
    dsreg.validateRegistry({ schemaVersion: dsreg.SCHEMA_VERSION, datasets: { [dataset]: readerRow(project) } });
  }
  const report = importPipeline.checkDataset({
    label: dataset, root: live.root, manifest: live.manifest, glb: live.glb, meta: path.join(live.root, 'import_meta.json'), isReference: false, row: live.row,
  });
  if (!isFilled(report.ok)) {
    const issues = ((isFilled(report.issues) ? report.issues : []) as unknown[]).slice(0, 5);
    throw new ImportRefusedError('post-promote conformance failed: ' + issues.map(item => storedText(isObject(item) && isFilled(item.message) ? item.message : item)).join('; '));
  }
  const artifacts = new Map<string, string>();
  for (const [name, enabled] of Object.entries(live.derived)) if (enabled) artifacts.set(name, path.join(live.derivedDir, must(dsreg.DERIVED_FILES[name], `the derived file name for ${name}`)));
  const issues = refreshDerivedData.validateGenerated(dataset, { manifestPath: live.manifest, glbPath: live.glb, artifacts });
  if (issues.length) throw new ImportRefusedError('post-promote derived validation failed: ' + issues.join('; '));
}

function materialBindingDoc(job: Dict, rawBindings: unknown): Dict {
  const materials = ((isFilled(job.materials) ? job.materials : []) as Dict[]);
  const sourceNames = new Map<string, string>();
  for (const row of materials) {
    sourceNames.set(filledText(isObject(row) ? row.sourceId : null), filledText(isObject(row) ? row.name : null));
  }
  for (const [key, value] of [...sourceNames]) if (!key || !value) sourceNames.delete(key);
  let bindings: Record<string, string>;
  if (rawBindings === null || rawBindings === undefined) {
    const existing = isObject(job.existing_material_bindings) ? job.existing_material_bindings : {};
    bindings = Object.fromEntries(Object.entries(existing).filter(([key, value]) => sourceNames.has(key) && typeof value === 'string')) as Record<string, string>;
  } else if (!isObject(rawBindings)) {
    throw new ImportRefusedError('material bindings must be an object');
  } else {
    bindings = {};
    for (const [key, value] of Object.entries(rawBindings)) bindings[key] = storedText(value);
    const unknown = Object.keys(bindings).filter(key => !sourceNames.has(key)).sort(compareCodePoints);
    const missing = [...sourceNames.keys()].filter(key => !(key in bindings)).sort(compareCodePoints);
    if (unknown.length) throw new ImportRefusedError('material bindings contain unknown imported materials: ' + unknown.join(', '));
    if (missing.length) throw new ImportRefusedError('choose a Builder material for: ' + missing.map(key => sourceNames.get(key)).join(', '));
    const library = loadLibraryDoc(builderFile(importConfig.BUILDER_DIR, 'globalLook'));
    try {
      validateBindingTargets(bindings, objectKeys((isFilled(library.mats) ? library.mats : {}) as object));
    } catch (error) {
      if (error instanceof InputError) throw new ImportRefusedError(errorText(error));
      throw error;
    }
  }
  const sorted: Dict = {};
  for (const key of Object.keys(bindings).sort(compareCodePoints)) sorted[key] = bindings[key];
  return { version: 1, sourceMaterials: Object.fromEntries(sourceNames), bindings: sorted };
}

function promotionAppearanceSource(workDir: string, liveAppearancesPath: string): string {
  const candidate = path.join(workDir, 'appearances.json');
  const exportMeta = readJson(path.join(workDir, 'export_meta.json'), {});
  const candidateDoc = readJson(candidate, {});
  const hasImportedSource = isObject(exportMeta) ? isFilled(exportMeta.appearance_source) : false;
  if (hasImportedSource || isFilled(candidateDoc) || !fs.existsSync(liveAppearancesPath)) return candidate;
  const liveDoc = readJson(liveAppearancesPath, {});
  return isFilled(liveDoc) ? liveAppearancesPath : candidate;
}

export interface PromoteOptions { label?: string | null; materialBindings?: unknown; projectDir?: string | null }

export function promote(dataset: string, jobId: string, options: PromoteOptions = {}): Dict {
  return runStepsHere(promoteSteps(dataset, jobId, options));
}

function importCadSources(dataset: string, job: Dict, workDir: string, manifestDoc: unknown): { doc: cadSources.CadSourcesDoc; steps: Map<string, string> } {
  const item = job.item as Dict;
  const steps = new Map(stepsOf(item).map(step => [path.basename(step), step]));
  const pinned = job.input_hashes as Dict;
  const exports = [...steps].map(([name, step], index) => {
    const sha = sha256(step);
    const key = index === 0 ? 'step' : 'step:' + name;
    const expected = isObject(pinned) && Object.hasOwn(pinned, key) ? pinned[key] : null;
    if (expected !== undefined && expected !== sha) throw new ImportRefusedError(`the STEP export changed after its import: ${name}`);
    return { name, sha256: sha };
  });
  const originsFile = path.join(workDir, stepUnion.STEP_SOURCES_FILE);
  const origins = fs.existsSync(originsFile) ? new Map(Object.entries(readJson(originsFile, {}) as Record<string, string>)) : null;
  const parts: { occId: string; path: string }[] = [];
  for (const entry of Object.values(isObject(manifestDoc) ? manifestDoc : {})) {
    for (const part of (isObject(entry) ? ((isFilled(entry.parts) ? entry.parts : []) as unknown[]) : [])) {
      if (isObject(part)) parts.push({ occId: filledText(part.occId), path: filledText(part.sourcePath, filledText(part.path)) });
    }
  }
  return { doc: cadSources.cadSourcesDoc(dataset, parts, exports, origins), steps };
}

function* promoteSteps(dataset: string, jobId: string, options: PromoteOptions): WorkSteps<Dict> {
  const fidelity = importPipeline.sourceFidelity;
  const datasetId = safeId(dataset);
  const projectDir = normalizeProjectDir(options.projectDir) ?? jobProjectDir(jobId);
  const registryFile = projectDir === null
    ? (isLocalDataset(datasetId) ? dsreg.localRegistryPath() : dsreg.registryConfig.REGISTRY_PATH)
    : projectTarget(projectDir, PROJECT_DOCUMENT);
  const registrySnapshot = fileTransaction.captureTargets([registryFile]);
  const [job, workDir] = yield* importInternals.greenJobSteps(datasetId, jobId);

  let row: Dict;
  let candidate: unknown;
  if (projectDir !== null) {
    const existing = loadExistingProjectFolder(datasetId, projectDir);
    if (existing !== null) {
      const existingProject = filledText(existing.row.project) || datasetId;
      row = { ...existing.row, ...newRowPaths(existingProject) };
      if (fs.existsSync(path.join(projectDir, must(folderFile('form'), 'form folder path')))) row.form = readerRow(existing).form;
    } else {
      row = dsreg.defaultDatasetRow(datasetId, options.label ?? null);
    }
    if (options.label) row = { ...row, projectLabel: options.label, label: options.label };
    row = dsreg.normalizeDatasetRow(datasetId, row);
    const projectName = filledText(row.project) || datasetId;
    const settingsMap: Dict = existing !== null
      ? Object.fromEntries(Object.entries(existing.settings).map(([key, value]) => [key, { [projectName]: value }]))
      : {};
    candidate = foldProject(datasetId, row, settingsMap);
  } else {
    const registry = readRegistryFile(registryFile);
    const datasets = registry.datasets as Dict;
    const existed = datasetId in datasets;
    row = (datasets[datasetId] as Dict | undefined) ?? dsreg.defaultDatasetRow(datasetId, options.label ?? null);
    if (options.label) row = { ...row, projectLabel: options.label, label: options.label };
    row = dsreg.normalizeDatasetRow(datasetId, row);
    candidate = dsreg.registryWithDataset(registry, datasetId, row, existed);
  }

  const base = projectDir !== null ? projectTarget(projectDir, 'model') : targetPath(storedText(row.base));
  const inProject = (kind: ProjectFileKind): string => projectDir !== null
    ? projectTarget(projectDir, must(folderFile(kind), `project folder file for ${kind}`))
    : path.join(base, folderName(kind));
  const liveManifestPath = projectDir !== null ? inProject('manifest') : targetPath(storedText(row.manifest));
  const liveGlbPath = projectDir !== null ? inProject('meshLibrary') : targetPath(storedText(row.lib));
  const liveMatrixPath = projectDir !== null ? inProject('decisionTree') : targetPath(storedText(row.matrix));
  const liveAppearancesPath = projectDir !== null ? inProject('appearances') : targetPath(storedText(row.appearances));
  const liveFaceGroupsPath = inProject('faceGroups');
  const liveFactsDir = projectDir !== null
    ? projectTarget(projectDir, must(folderFile('joins'), 'joins folder path'))
    : targetPath(projectFileRel(datasetId, row, 'joins'));
  const liveFactsPath = path.join(liveFactsDir, 'facts.json');
  const liveDirectionalPath = path.join(liveFactsDir, 'directional.json');
  const liveDerivedDir = projectDir !== null
    ? projectTarget(projectDir, path.posix.join('model', DERIVED_DIR.slice(0, -1)))
    : targetPath(storedText(row.derivedDir));
  const derivedTarget = (filename: string): string => projectDir !== null
    ? projectTarget(projectDir, path.posix.join('model', DERIVED_DIR.slice(0, -1), filename))
    : path.join(liveDerivedDir, filename);

  const expectedTargets = fileTransaction.captureTargets([
    builderFile(importConfig.BUILDER_DIR, 'globalLook'),
    liveMatrixPath, liveManifestPath, liveGlbPath, liveAppearancesPath, liveFactsPath, liveDirectionalPath,
    ...PROMOTED_RECORDS.map(inProject),
    ...[...Object.values(dsreg.DERIVED_FILES), BBOX_INDEX_FILE].map(derivedTarget),
  ]);
  for (const [key, value] of registrySnapshot) expectedTargets.set(key, value);

  const stamp = strftime(runtime().utcNow(), '%Y%m%dT%H%M%SZ');
  const recordId = `promote-${stamp}-${datasetId}-${jobId.slice(-8)}-${runtime().uuid4Hex().slice(0, 8)}`;
  const transactionDir = path.join(importConfig.TRANSACTION_ROOT, recordId);
  makeFolders(path.dirname(transactionDir));
  fs.mkdirSync(transactionDir);
  const generatedDir = path.join(transactionDir, 'generated');
  const bindingPath = path.join(generatedDir, folderName('materialBindings'));
  const bindingJob = projectDir !== null && (!isObject(job.opts) || !isFilled(job.opts.projectDir))
    ? { ...job, existing_material_bindings: existingMaterialBindings(datasetId, projectDir) }
    : job;
  writeJson(bindingPath, materialBindingDoc(bindingJob, options.materialBindings));
  const matrixPath = path.join(generatedDir, folderName('decisionTree'));
  const manifestDoc = readJson(path.join(workDir, 'manifest.json'), {});
  const [oldMatrix] = readJsonSnapshot(liveMatrixPath);
  let matrixDoc = oldMatrix !== null ? reconcileMatrixWithManifest(oldMatrix, manifestDoc) : seedMatrixFromManifest(manifestDoc);
  matrixDoc = fileTransaction.prepareMatrixDoc(matrixDoc, oldMatrix);
  writeJson(matrixPath, matrixDoc);
  const promotedGlb = path.join(generatedDir, 'shared.glb');
  copyWithTimes(path.join(workDir, 'shared.glb'), promotedGlb);
  const pinnedOutputs = job.output_hashes;
  if (sha256(promotedGlb) !== (isObject(pinnedOutputs) ? pinnedOutputs['shared.glb'] : null)) throw new ImportRefusedError('transaction source changed after verification: shared.glb');
  if (!importPipeline.isGlb(promotedGlb)) throw new ImportRefusedError('gate-green job output is not binary glTF: shared.glb');
  const appearanceSource = promotionAppearanceSource(workDir, liveAppearancesPath);
  const provenanceManifestPath = projectDir !== null ? path.join(refreshDerivedData.BUILDER_ROOT, storedText(row.manifest)) : liveManifestPath;
  const provenanceGlbPath = projectDir !== null ? path.join(refreshDerivedData.BUILDER_ROOT, storedText(row.lib)) : liveGlbPath;
  const provenanceFaceGroupsPath = projectDir !== null ? path.join(refreshDerivedData.BUILDER_ROOT, storedText(row.base), folderName('faceGroups')) : liveFaceGroupsPath;
  const geometry = yield* work<{ quantization: Dict; generated: [string, string][]; issues: string[]; bboxIndex: string; factsFile: string; directionalFile: string }>('promotionGeometry', {
    dataset: datasetId, row, workDir, promotedGlb, generatedDir, liveManifestPath, liveGlbPath, liveFaceGroupsPath, liveFactsPath,
    provenanceManifestPath, provenanceGlbPath, provenanceFaceGroupsPath,
    liveDerivedDir, appearanceSource,
  });
  const quantization = geometry.quantization;
  const generated = new Map(geometry.generated);
  const issues = geometry.issues;
  if (issues.length) throw new ImportRefusedError('derived generation failed: ' + issues.join('; '));
  const candidatePath = path.join(generatedDir, projectDir !== null ? PROJECT_DOCUMENT : path.posix.basename(BUILDER_FILES.registry));
  writeJson(candidatePath, candidate);
  const sources = importCadSources(datasetId, job, workDir, manifestDoc);
  const sourcesPath = path.join(generatedDir, cadSources.CAD_SOURCES_FILE);
  writeJson(sourcesPath, sources.doc);

  const pairs: [string, string][] = [
    [promotedGlb, liveGlbPath],
    [path.join(workDir, 'manifest.json'), liveManifestPath],
    [path.join(workDir, 'face_groups.json'), liveFaceGroupsPath],
    [appearanceSource, liveAppearancesPath],
    [bindingPath, inProject('materialBindings')],
    [matrixPath, liveMatrixPath],
    [path.join(workDir, 'export_meta.json'), inProject('importMeta')],
    [path.join(workDir, 'identities.json'), inProject('identities')],
    [path.join(workDir, 'identity_report.json'), inProject('identityReport')],
    [path.join(workDir, fidelity.CONTRACT_FILE), inProject('sourceContract')],
    [path.join(workDir, fidelity.REPORT_FILE), inProject('sourceFidelity')],
    [path.join(workDir, 'obj_assignment.json'), inProject('objAssignment')],
    [sourcesPath, inProject('cadSources')],
  ];
  for (const [name, source] of generated) pairs.push([source, derivedTarget(must(dsreg.DERIVED_FILES[name], `the derived file name for ${name}`))]);
  pairs.push([geometry.bboxIndex, derivedTarget(BBOX_INDEX_FILE)]);
  pairs.push([geometry.factsFile, liveFactsPath]);
  pairs.push([geometry.directionalFile, liveDirectionalPath]);
  pairs.push([candidatePath, registryFile]);

  const expectedHashes = new Map<string, string | null>();
  const outputHashes = job.output_hashes as Dict;
  for (const [source] of pairs) {
    const fromWork = path.dirname(source) === workDir;
    const known = fromWork && path.basename(source) in outputHashes ? storedText(outputHashes[path.basename(source)]) : sha256(source);
    expectedHashes.set(source, known);
  }
  const root = cadSources.configuredCadSourceRoot();
  const storedSources = root === null ? null : cadSources.storeCadSources(sources.doc, sources.steps, root);
  const liveTarget: LiveDatasetTarget = {
    root: base, manifest: liveManifestPath, glb: liveGlbPath, derivedDir: liveDerivedDir,
    derived: dsreg.normalizeDerived(row.derived), row, projectDir,
  };
  const files = applyTransaction(pairs, transactionDir, { expectedHashes, expectedTargets, matrixPaths: [liveMatrixPath], verify: () => validateLiveDataset(datasetId, liveTarget) });
  if (projectDir !== null) makeFolders(projectTarget(projectDir, 'guide'));
  const record: Dict = {
    record_id: recordId,
    kind: 'promote',
    dataset: datasetId,
    job_id: jobId,
    ...(projectDir !== null ? { project_dir: rel(projectDir) } : {}),
    created_at: now(),
    transaction_dir: rel(transactionDir),
    matrixPath: liveMatrixPath,
    geometry: {
      quantized: isFilled(quantization.changed),
      sourceBytes: Object.hasOwn(quantization, 'before') ? quantization.before : null,
      promotedBytes: Object.hasOwn(quantization, 'after') ? quantization.after : null,
      maxDisplacementMm: Object.hasOwn(quantization, 'maxDisplacementMm') ? quantization.maxDisplacementMm : null,
    },
    files: files.map(item => Object.fromEntries(Object.entries(item).filter(([key]) => !key.endsWith('Path')))),
    cadSources: { files: Object.keys(sources.doc.files), stored: storedSources, root: root === null ? 'not configured' : root },
  };
  writeJson(path.join(transactionDir, 'record.json'), record);
  appendTransaction(record);
  return record;
}

export function rollback(recordIdValue: string): Dict {
  const recordId = trimText(recordIdValue);
  const record = transactionRecords().find(row => isObject(row) && row.record_id === recordId);
  if (record === undefined) throw new ImportNotFoundError(`unknown promote record: ${recordId}`);
  const projectRoot = isFilled(record.project_dir) ? storedPath(storedText(record.project_dir)) : null;
  const files = [...((isFilled(record.files) ? record.files : []) as Dict[])];
  for (const entry of files) {
    if (isObject(entry) && isFilled(entry.existed) && !isFilled(entry.backup)) throw new ImportRefusedError(`rollback backup metadata missing for ${storedText(entry.target)}`);
    if (isObject(entry) && isFilled(entry.backup) && !fs.existsSync(storedPath(storedText(entry.backup)))) throw new ImportNotFoundError(`rollback backup missing: ${storedText(entry.backup)}`);
  }
  const stamp = strftime(runtime().utcNow(), '%Y%m%dT%H%M%SZ');
  const rollbackId = `rollback-${stamp}-${recordId}-${runtime().uuid4Hex().slice(0, 8)}`;
  const rollbackDir = path.join(importConfig.TRANSACTION_ROOT, rollbackId);
  const prepared = files.map(entry => ({
    ...entry,
    targetPath: rollbackTargetPath(storedText(entry.target), projectRoot),
    backupPath: isFilled(entry.backup) ? storedPath(storedText(entry.backup)) : null,
  })) as unknown as TransactionFile[];
  const matrixPath = record.matrixPath || prepared.find(entry => path.basename(entry.targetPath) === 'decision_matrix.json')?.targetPath || null;
  let changed: TransactionFile[];
  try {
    changed = fileTransaction.rollbackFiles(prepared, rollbackDir, { matrixPaths: matrixPath ? [storedText(matrixPath)] : [], describe: rel });
  } catch (error) {
    if (error instanceof InputError || error instanceof StaleRevError) throw new ImportRefusedError(errorText(error));
    throw error;
  }
  const rollbackRecord: Dict = {
    record_id: rollbackId,
    kind: 'rollback',
    source_record_id: recordId,
    dataset: record.dataset ?? null,
    ...(projectRoot !== null ? { project_dir: rel(projectRoot) } : {}),
    created_at: now(),
    transaction_dir: rel(rollbackDir),
    files: changed.map(item => Object.fromEntries(Object.entries(item).filter(([key]) => !key.endsWith('Path')))),
  };
  writeJson(path.join(rollbackDir, 'record.json'), rollbackRecord);
  appendTransaction(rollbackRecord);
  return rollbackRecord;
}

export const importInternals = {
  jobs: JOBS,
  jobOutputHashes,
  applyTransaction,
  greenJobSteps,
  greenJob: (dataset: string, jobId: string): [Dict, string] => runStepsHere(importInternals.greenJobSteps(dataset, jobId)),
};

export function resetForTests(): void {
  JOBS.clear();
  activeJobId = null;
  jobsLoaded = false;
}

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { displayMaterialName, materialSigFromName } from '../core/material-identity.ts';
import * as assetIdentity from '../pipeline/asset_identity.ts';
import * as buildBuilderAssets from '../pipeline/build_studio_assets.ts';
import * as conformance from '../pipeline/check_dataset_conformance.ts';
import * as dsreg from '../pipeline/dataset_registry.ts';
import { glbMaterials } from '../pipeline/glb_materials.ts';
import * as projectManifest from '../pipeline/project_manifest.ts';
import * as quantizeGlb from '../pipeline/quantize_glb.ts';
import * as sourceFidelity from '../pipeline/source_fidelity.ts';
import * as stepUnion from '../pipeline/step_union.ts';
import * as refreshDerivedData from '../pipeline/refresh_derived_data.ts';
import * as cadSources from './cad_sources.ts';
import { loadGeometryCatalog, memberCachePath } from './studio_geometry_meshes.ts';
import { readGlb } from './glb.ts';
import { at, got, must } from './checked.ts';
import { FileSystemError, InputError, MissingKeyError, OperationError, StaleRevError, errorText } from './errors.ts';
import { appendText, commitLock, copyWithTimes, createTempFile, isDir, isFile, isInside, makeFolders, mtimeSeconds, pathText, readBytes, readText, removeFile, replaceFile, resolvePath, samePath, sha256File as sha256, slashRelative, writeText } from './files.ts';
import { compareCodePoints, filledText, integerFrom, isFilled, isObject, jsonEquals, manifestParts, numberFrom, numberValueOf, storedText } from './json_value.ts';
import { roundHalfEven } from './rounding.ts';
import { isoformat, runtime, strftime } from './runtime.ts';
import { JsonFloat, copyObject, deepCopy, dumps, objectKeys, parse, parseBytes, setKey, toFloat, type JsonObject } from './storage_json.ts';
import { foldCase, sani, splitLines, trimText } from './text.ts';
import * as fileTransaction from './studio_file_transaction.ts';
import type { TransactionFile } from './studio_file_transaction.ts';
import { BUILDER_FILES, DERIVED_DIR, PROJECT_DOCUMENT, builderFile, dataFolder, folderFile, folderName, foldProject, newRowPaths, projectFileRel, projectFolders, projectsRoots, readerRow, type ProjectFileKind, type ProjectFolder } from './project_files.ts';
import { writeCatalogPartFacts } from './part_facts.ts';
import { reconcileMatrixWithManifest, seedMatrixFromManifest } from './studio_matrix_seed.ts';

type Dict = Record<string, unknown>;
const APP_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
const MATERIAL_ID_RE = /^n:[a-z0-9]+(?:-[a-z0-9]+)*$/;

export const importConfig = {
  BUILDER_DIR: APP_ROOT, PIPELINE_DIR: path.join(APP_ROOT, 'pipeline'), INTAKE_ROOT: path.join(APP_ROOT, 'pipeline', '_intake'),
  VARIANTS_DIR: dataFolder(APP_ROOT), TRANSACTION_ROOT: builderFile(APP_ROOT, 'transactions'), TRANSACTION_INDEX: path.join(builderFile(APP_ROOT, 'transactions'), 'index.json'),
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
  requirePass(report: Dict): void
}
export interface ConformancePaths {
  label: string;
  root: string;
  manifest: string;
  glb: string;
  meta: string;
  isReference: boolean;
  row?: Dict | null
}
export interface ImportPipeline {
  sourceFidelity: SourceFidelity;
  checkDataset(paths: ConformancePaths): Dict;
  runStepImport(args: string[]): Promise<{ code: number; stdout: string; stderr: string }>;
}

export const importPipeline: ImportPipeline = {
  sourceFidelity: { VERSION: sourceFidelity.VERSION, CONTRACT_FILE: sourceFidelity.CONTRACT_FILE, REPORT_FILE: sourceFidelity.REPORT_FILE, validatePackage: root => sourceFidelity.validatePackage(root), requirePass: report => sourceFidelity.requirePass(report) },
  checkDataset: paths => conformance.checkDataset({ label: paths.label, root: paths.root, manifest: paths.manifest, glb: paths.glb, meta: paths.meta, isReference: paths.isReference, row: paths.row ?? null }),
  runStepImport: args => runNode(['--max-old-space-size=8192', path.join(importConfig.PIPELINE_DIR, 'step_obj_import.ts'), ...args]),
};

const JOBS = new Map<string, Dict>();
let activeJobId: string | null = null, jobsLoaded = false;
const now = (): string => isoformat(runtime().utcNow());
const safeId = (value: string, label = 'dataset'): string => {
  const text = trimText(value).toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*$/.test(text)) throw new InputError(`invalid ${label}`);
  return text;
};
const asPosix = (target: string): string => target.replace(/\\/g, '/');

export function rel(target: string): string {
  const resolved = resolvePath(target);
  const builder = resolvePath(importConfig.BUILDER_DIR);
  for (const [label, owner] of [['intake', importConfig.INTAKE_ROOT], ['transactions', importConfig.TRANSACTION_ROOT]] as const) {
    const ownerResolved = resolvePath(owner);
    if (isInside(resolved, ownerResolved) && !isInside(ownerResolved, builder)) return `state:${label}/${slashRelative(resolved, ownerResolved)}`;
  }
  return isInside(resolved, builder) ? slashRelative(resolved, builder) : asPosix(resolved);
}

export function storedPath(value: string): string {
  const text = trimText(value), normalized = text.replace(/\\/g, '/');
  for (const [prefix, owner] of [['state:intake/', importConfig.INTAKE_ROOT], ['state:transactions/', importConfig.TRANSACTION_ROOT], ['pipeline/_intake/', importConfig.INTAKE_ROOT], [BUILDER_FILES.transactions, importConfig.TRANSACTION_ROOT]] as const) {
    if (normalized.startsWith(prefix)) return resolvePath(path.join(owner, normalized.slice(prefix.length)));
  }
  return path.isAbsolute(text) ? resolvePath(text) : resolvePath(path.join(importConfig.BUILDER_DIR, text));
}

const readJson = (target: string, fallback: unknown): unknown => fs.existsSync(target) ? parse(readText(target)) : fallback;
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

const lookSkeleton = (): JsonObject => ({ version: 2, _rev: 0, exposure: new JsonFloat(1.0), env: new JsonFloat(1.0), mats: {}, materialNames: {}, light: {}, lightV: 10, matV: 7 });
function loadLibraryDoc(target: string): Dict {
  const doc = copyObject(fs.existsSync(target) ? parse(readText(target)) as Dict : lookSkeleton());
  const defaults = lookSkeleton();
  for (const key of objectKeys(defaults)) if (!Object.hasOwn(doc, key)) setKey(doc, key, defaults[key]);
  return doc;
}
function validateBindingTargets(bindings: Dict, materialIds: Iterable<string>): void {
  const available = new Set(materialIds);
  for (const sourceId of objectKeys(bindings)) {
    const target = bindings[sourceId];
    if (!MATERIAL_ID_RE.test(sourceId)) throw new InputError(`invalid imported material id: ${sourceId}`);
    if (typeof target !== 'string' || !available.has(target)) throw new InputError(`unknown Builder material: ${storedText(target)}`);
  }
}

export const importJobLogPath = (): string => path.join(importConfig.TRANSACTION_ROOT, IMPORT_JOB_LOG_NAME);
function persistJob(job: Dict): void {
  const target = importJobLogPath();
  makeFolders(path.dirname(target));
  appendText(target, dumps({ schema: 2, time: now(), job: deepCopy(job) }, { ensureAscii: false, sortKeys: true }) + '\n');
}
function patchJob(job: Dict, fields: Dict, persist = false): void {
  for (const [k, v] of Object.entries(fields)) setKey(job, k, v);
  if (persist) persistJob(job);
}
const failJob = (job: Dict, state: string, error: string, persist = false): void => patchJob(job, { state, ok: false, gates_green: false, error, finished_at: now() }, persist);

function loadPersistedJobs(): void {
  if (jobsLoaded) return;
  const latest = new Map<string, Dict>(), target = importJobLogPath();
  if (fs.existsSync(target)) {
    for (const line of splitLines(readText(target))) {
      let record: unknown;
      try { record = parse(line); } catch { continue; }
      const job = isObject(record) ? record.job : null;
      if (isObject(job) && isFilled(job.job_id)) latest.set(storedText(job.job_id), job);
    }
  }
  for (const [jobId, job] of latest) {
    if (job.state === 'queued' || job.state === 'running') failJob(job, 'interrupted', 'import job interrupted by server restart');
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
const suffixOf = (name: string): string => {
  const i = name.lastIndexOf('.');
  return i !== -1 && name.slice(0, i).replace(/^\.+/, '') ? name.slice(i) : '';
};
const firstFile = (paths: string[]): string | null => paths.length ? at(paths.map(item => ({ item, name: foldCase(path.basename(item)), mtime: mtimeSeconds(item) })).sort((a, b) => compareCodePoints(a.name, b.name) || a.mtime - b.mtime), 0).item : null;
const largestFile = (paths: string[]): string | null => paths.length ? at(paths.map(item => ({ item, size: fs.statSync(item).size, name: foldCase(path.basename(item)) })).sort((a, b) => b.size - a.size || compareCodePoints(a.name, b.name)), 0).item : null;
const fileInfo = (target: string): Dict => ({ path: rel(target), size: fs.statSync(target).size, mtime: toFloat(mtimeSeconds(target)) });

function intakeItem(datasetDir: string): Dict | null {
  if (!isDir(datasetDir) || path.basename(datasetDir).startsWith('.')) return null;
  const files = fs.readdirSync(datasetDir).map(name => path.join(datasetDir, name)).filter(isFile);
  const nameOf = (item: string): string => foldCase(path.basename(item));
  const steps = files.filter(item => ['.step', '.stp'].includes(foldCase(suffixOf(path.basename(item))))).sort((a, b) => compareCodePoints(nameOf(a), nameOf(b)));
  const step = firstFile(steps);
  if (step === null) return null;
  const pickNamed = (base: string): string | null => firstFile(files.filter(item => {
    const n = nameOf(item);
    return n === base || n.endsWith('.' + base);
  }));
  const candidates: [string, string | null][] = [
    ['step', step], ['obj', largestFile(files.filter(item => foldCase(suffixOf(path.basename(item))) === '.obj'))],
    ['appearances', pickNamed('appearances.json')], ['occurrences', pickNamed('occurrences.json')],
    ['confirmations', firstFile(files.filter(item => nameOf(item) === projectManifest.CONFIRMATIONS_FILE))],
  ];
  const info: Record<string, Dict> = {};
  const sizes: Dict = {};
  const mtimes: Dict = {};
  for (const [key, file] of candidates) if (file) {
    const entry = fileInfo(file);
    info[key] = entry;
    sizes[key] = entry.size;
    mtimes[key] = entry.mtime;
  }
  return {
    dataset: path.basename(datasetDir), step: info.step?.path, steps: steps.map(item => fileInfo(item).path),
    obj: info.obj?.path ?? null, appearances: info.appearances?.path ?? null,
    ...(info.occurrences ? { occurrences: info.occurrences.path } : {}), ...(info.confirmations ? { confirmations: info.confirmations.path } : {}),
    files: info, sizes, mtimes,
  };
}

export function listIntake(): Dict[] {
  if (!fs.existsSync(importConfig.INTAKE_ROOT)) return [];
  return fs.readdirSync(importConfig.INTAKE_ROOT).map(name => path.join(importConfig.INTAKE_ROOT, name))
    .sort((a, b) => compareCodePoints(foldCase(path.basename(a)), foldCase(path.basename(b)))).map(intakeItem).filter((item): item is Dict => item !== null);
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
  const elapsed = (): unknown => toFloat(roundHalfEven((performance.now() - started) / 1000, 3));
  try {
    const result = await action(line => { output += line + '\n'; });
    let payload: Dict = {};
    let ok = true;
    let summary = result && !isObject(result) ? result : 'PASS';
    if (isObject(result)) {
      payload = { ...result };
      ok = isFilled('ok' in payload ? payload.ok : true);
      delete payload.ok;
      summary = storedText('summary' in payload ? payload.summary : (ok ? 'PASS' : 'FAIL'));
      delete payload.summary;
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
    child.stdout.setEncoding('utf8').on('data', (c: string) => { stdout += c; });
    child.stderr.setEncoding('utf8').on('data', (c: string) => { stderr += c; });
    child.on('error', reject).on('close', code => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

const occurrencesArgs = (item: Dict): string[] => isFilled(item.occurrences) ? ['--occurrences', storedPath(storedText(item.occurrences))] : [];
const stepsOf = (item: Dict): string[] => Array.isArray(item.steps) && item.steps.length ? item.steps.map(s => storedPath(storedText(s))) : [storedPath(storedText(item.step))];

async function runStepCommand(args: string[], prefix = '', print?: (line: string) => void): Promise<void> {
  const imported = await importPipeline.runStepImport(args);
  if (print && imported.stdout) print(imported.stdout.replace(/\r\n/g, '\n').replace(/\n$/, ''));
  if (imported.code !== 0) throw new OperationError(`${prefix}${imported.stderr.trim().split(/\r?\n/).pop() || 'STEP import failed'}`);
}

async function runMultiStepIntake(steps: string[], item: Dict, workDir: string, print: (line: string) => void): Promise<string> {
  if (isFilled(item.obj) || isFilled(item.appearances)) throw new OperationError('an intake with several STEP exports takes no OBJ or appearances file');
  const parts: string[] = [];
  for (const [index, step] of steps.entries()) {
    const partDir = path.join(path.dirname(workDir), `${path.basename(workDir)}.step-${index + 1}`);
    fs.rmSync(partDir, { recursive: true, force: true });
    await runStepCommand(['--step', step, '--out', partDir, ...occurrencesArgs(item)], `${path.basename(step)}: `);
    parts.push(partDir);
    print(`imported ${path.basename(step)}`);
  }
  try {
    const merged = stepUnion.mergeIntakes(parts, workDir);
    return `merged ${storedText(merged.exports)} STEP exports: ${storedText(merged.occurrences)} occurrences (${storedText(merged.repeated)} repeated across exports), ${storedText(merged.components)} components\nappearance source: STEP colours`;
  } finally { for (const partDir of parts) fs.rmSync(partDir, { recursive: true, force: true }); }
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
  const steps = stepsOf(item);
  let summary: string;
  if (steps.length > 1) summary = await runMultiStepIntake(steps, item, workDir, print);
  else {
    const stepPath = storedPath(storedText(item.step));
    const objPath = isFilled(item.obj) ? storedPath(storedText(item.obj)) : null;
    const appearancesPath = isFilled(item.appearances) ? storedPath(storedText(item.appearances)) : null;
    const summaryFile = createTempFile(os.tmpdir(), 'builder-import-summary-', '.txt');
    try {
      const args = ['--step', stepPath, '--out', workDir, ...occurrencesArgs(item), '--summary-out', summaryFile];
      if (objPath !== null) args.push('--obj', objPath);
      if (appearancesPath !== null) args.push('--appearances', appearancesPath);
      if (opts.wrap_section != null) args.push('--wrap-section', storedText(opts.wrap_section));
      await runStepCommand(args, '', print);
      summary = readText(summaryFile) + `\nappearance source: ${appearancesPath !== null ? path.basename(appearancesPath) : 'STEP colours'}`;
    } finally { removeFile(summaryFile, true); }
  }
  let confirmed = '';
  if (isFilled(item.confirmations)) {
    const source = storedPath(storedText(item.confirmations));
    copyWithTimes(source, path.join(workDir, projectManifest.CONFIRMATIONS_FILE));
    const decisions = projectManifest.confirmationsFrom(readJson(source, null));
    confirmed = `\nidentity decisions: ${decisions.carry.size} carried, ${decisions.release.size} released`;
  }
  return summary + writeFusionPaths(item, workDir) + confirmed;
}

function loadRebuildDocs(workDir: string): [Dict[], Dict] {
  const occurrences = readJson(path.join(workDir, 'occurrences.json'), []);
  const objMap = readJson(path.join(workDir, 'comp_obj_map.json'), {});
  if (!Array.isArray(occurrences) || !occurrences.length || !isObject(objMap) || !objectKeys(objMap).length) throw new StageFailed('missing or empty rebuild contract');
  return [occurrences as Dict[], objMap];
}

export function runGate0Stage(workDir: string): Dict {
  const [occurrences, objMap] = loadRebuildDocs(workDir);
  const identities = assetIdentity.computeIdentities(objMap, path.join(workDir, 'components'));
  const report = assetIdentity.detectAnomalies(occurrences, identities);
  writeJson(path.join(workDir, 'identities.json'), identities);
  writeJson(path.join(workDir, 'anomalies.json'), report);
  return { ok: integerFrom(isFilled(report.open_hard) ? report.open_hard : 0) === 0, summary: `open_hard=${storedText(report.open_hard)} components=${objectKeys(identities).length}`, report };
}

const normalizeProjectDir = (value: unknown): string | null => {
  const text = typeof value === 'string' ? trimText(value) : '';
  return text ? resolvePath(text) : null;
};
const registryDatasets = (file: string): Dict | null => {
  if (!fs.existsSync(file)) return null;
  const doc = readJson(file, {});
  return isObject(doc) && isObject(doc.datasets) ? doc.datasets : null;
};
function diskDatasetRow(datasetId: string): Dict | null {
  for (const file of [dsreg.registryConfig.REGISTRY_PATH, dsreg.localRegistryPath()]) {
    const d = registryDatasets(file);
    if (d && isObject(d[datasetId])) return d[datasetId];
  }
  return null;
}
function isLocalDataset(datasetId: string): boolean {
  const local = registryDatasets(dsreg.localRegistryPath());
  if (!local || !Object.hasOwn(local, datasetId)) return false;
  const tracked = registryDatasets(dsreg.registryConfig.REGISTRY_PATH);
  return !(tracked && Object.hasOwn(tracked, datasetId));
}
function liveManifestFor(dataset: string, projectDir: string | null = null): string | null {
  if (projectDir !== null) {
    const candidate = path.join(projectDir, must(folderFile('manifest'), 'manifest folder path'));
    return fs.existsSync(candidate) ? candidate : null;
  }
  const registry = dsreg.loadRegistry();
  if (dataset in (registry.datasets as Dict)) return dsreg.paths(dataset, registry).manifest;
  const diskRow = projectsRoots().length ? diskDatasetRow(dataset) : null;
  const candidate = path.join(importConfig.BUILDER_DIR, diskRow !== null && isFilled(diskRow.manifest) ? storedText(diskRow.manifest) : storedText(dsreg.defaultDatasetRow(dataset).manifest));
  return fs.existsSync(candidate) ? candidate : null;
}

export function runBuildStage(workDir: string, dataset: string, projectDir: string | null = null): Dict {
  const [, objMap] = loadRebuildDocs(workDir);
  const appearancePath = path.join(workDir, 'appearances.json');
  buildBuilderAssets.buildGeometry(objMap as Record<string, string>, fs.existsSync(appearancePath) ? appearancePath : null, { root: workDir, log: () => undefined });
  const report = projectManifest.writeProjectManifest(workDir, dataset, { oldManifestPath: liveManifestFor(dataset, projectDir) });
  if (!fs.existsSync(appearancePath)) writeText(appearancePath, '{}\n');
  return { ok: true, summary: `built shared.glb + manifest.json; ${storedText(report.parts)} occurrences`, identityReport: report };
}

function validateSourceFinal(workDir: string): Dict {
  const fidelity = importPipeline.sourceFidelity;
  const meta = readJson(path.join(workDir, 'export_meta.json'), {});
  const contract = path.join(workDir, fidelity.CONTRACT_FILE);
  if (!jsonEquals(isObject(meta) ? meta.source_fidelity_version : null, fidelity.VERSION) || !isFile(contract) || (isObject(meta) ? meta.source_contract_sha256 : null) !== sha256(contract)) {
    throw new StageFailed('source contract missing or changed; rerun intake');
  }
  return fidelity.validatePackage(workDir);
}

export function runGate1Stage(workDir: string): Dict {
  const report = validateSourceFinal(workDir);
  writeJson(path.join(workDir, importPipeline.sourceFidelity.REPORT_FILE), report);
  return { ok: report.ok, summary: `source-to-final checked=${storedText(report.checked)} failures=${storedText(report.failure_count)}`, failures: (report.failures as unknown[]).slice(0, 20) };
}

export function runGate2Stage(workDir: string): Dict {
  const [occurrences] = loadRebuildDocs(workDir);
  const nodes = new Set(readGlb(readBytes(path.join(workDir, 'shared.glb'))).geometry.keys());
  const baseNodes = new Set([...nodes].map(name => {
    const i = name.lastIndexOf('--');
    return i === -1 ? name : name.slice(0, i);
  }));
  const components = new Set(occurrences.map(row => filledText(isObject(row) ? row.comp : null)));
  const missing = [...components].filter(comp => !baseNodes.has(sani(comp))).sort(compareCodePoints);
  return { ok: !missing.length, summary: `nodes=${nodes.size} components=${components.size} missing=${missing.length}`, missing: missing.slice(0, 20) };
}

export function runGate3Stage(workDir: string): Dict {
  const [occurrences] = loadRebuildDocs(workDir);
  const parts = new Map<string, Dict>();
  const byPath = new Map<string, Dict>();
  for (const part of manifestParts(readJson(path.join(workDir, 'manifest.json'), {}))) parts.set(filledText(part.sourcePath, filledText(part.path)), part);
  for (const row of occurrences) byPath.set(filledText(isObject(row) ? row.path : null), row);
  const onlyOcc = [...byPath.keys()].filter(k => !parts.has(k)).sort(compareCodePoints);
  const onlyManifest = [...parts.keys()].filter(k => !byPath.has(k)).sort(compareCodePoints);
  const rounded = (row: Dict, field: string): unknown => {
    const v = isObject(row) ? row[field] : null;
    return field === 'm' && Array.isArray(v) ? projectManifest.roundedMatrix(v) : field === 'c' && Array.isArray(v) ? projectManifest.roundedCentroid(v) : v;
  };
  let mismatch = 0;
  for (const [key, occ] of byPath) {
    const p = parts.get(key);
    if (p !== undefined && ['m', 'c', 'meshFrame'].some(f => !jsonEquals(rounded(occ, f), p[f]))) mismatch++;
  }
  const ids = [...parts.values()].map(part => filledText(part.occId));
  const idErrors = ids.filter(v => !v).length + (ids.length - new Set(ids).size);
  return { ok: !onlyOcc.length && !onlyManifest.length && mismatch === 0 && idErrors === 0, summary: `occurrences=${byPath.size} manifest=${parts.size} placement_mismatch=${mismatch} id_errors=${idErrors}`, onlyOccurrences: onlyOcc.slice(0, 20), onlyManifest: onlyManifest.slice(0, 20) };
}

export function runConsolidatedGateStage(workDir: string, dataset: string): Dict {
  const report = importPipeline.checkDataset({ label: dataset, root: workDir, manifest: path.join(workDir, 'manifest.json'), glb: path.join(workDir, 'shared.glb'), meta: path.join(workDir, 'export_meta.json'), isReference: false });
  const issues = (isFilled(report.issues) ? report.issues : []) as unknown[];
  return { ok: isFilled(report.ok), summary: `conformance=${isFilled(report.ok) ? 'ok' : 'fail'} issues=${issues.length}`, issues: issues.slice(0, 20), notes: isFilled(report.notes) ? report.notes : [] };
}

function jobOutputHashes(workDir: string): Dict {
  const fidelity = importPipeline.sourceFidelity;
  const names = ['shared.glb', 'manifest.json', 'face_groups.json', 'export_meta.json', 'identities.json', 'identity_report.json', 'appearances.json', 'occurrences.json', 'comp_obj_map.json', fidelity.CONTRACT_FILE, fidelity.REPORT_FILE, 'obj_assignment.json'];
  const missing = names.filter(name => !fs.existsSync(path.join(workDir, name)));
  if (missing.length) throw new StageFailed('missing import outputs: ' + missing.join(', '));
  for (const opt of [stepUnion.STEP_SOURCES_FILE, projectManifest.FUSION_PATHS_FILE, projectManifest.CONFIRMATIONS_FILE]) if (fs.existsSync(path.join(workDir, opt))) names.push(opt);
  return Object.fromEntries(names.map(name => [name, sha256(path.join(workDir, name))]));
}

function inputHashes(item: Dict): Dict {
  const paths = new Map<string, string>();
  for (const key of ['step', 'obj', 'appearances', 'occurrences', 'confirmations']) if (isFilled(item[key])) paths.set(key, storedPath(storedText(item[key])));
  for (const step of stepsOf(item).slice(1)) paths.set('step:' + path.basename(step), step);
  const obj = paths.get('obj');
  if (obj !== undefined) {
    const folder = path.dirname(obj);
    for (const name of fs.readdirSync(folder).filter(n => /\.mtl$/i.test(n)).sort((a, b) => compareCodePoints(a.toLowerCase(), b.toLowerCase()))) paths.set('mtl:' + name, path.join(folder, name));
  }
  return Object.fromEntries([...paths].map(([key, target]) => [key, sha256(target)]));
}

const BBOX_INDEX_FILE = folderName('boundingBoxes');
const PROMOTED_RECORDS: ProjectFileKind[] = ['faceGroups', 'materialBindings', 'importMeta', 'identities', 'identityReport', 'sourceContract', 'sourceFidelity', 'objAssignment', 'cadSources'];

function promotionGeometry(args: {
  dataset: string; row: Dict; workDir: string; promotedGlb: string; generatedDir: string; liveManifestPath: string; liveGlbPath: string; liveFaceGroupsPath: string; liveFactsPath: string;
  provenanceManifestPath?: string; provenanceGlbPath?: string; provenanceFaceGroupsPath?: string; liveDerivedDir: string; appearanceSource: string;
}) {
  const beside = path.join(args.generatedDir, 'project');
  const manifestPath = path.join(beside, 'manifest.json');
  makeFolders(beside);
  for (const [name, from] of [['manifest.json', path.join(args.workDir, 'manifest.json')], ['face_groups.json', path.join(args.workDir, 'face_groups.json')], ['appearances.json', args.appearanceSource], ['bom_rules.json', path.join(path.dirname(args.liveManifestPath), folderName('bomRules'))]] as const) {
    if (fs.existsSync(from)) copyWithTimes(from, path.join(beside, name));
  }
  const quantization = quantizeGlb.quantizeFile(args.promotedGlb);
  const generated = refreshDerivedData.generateDatasetArtifacts(args.dataset, {
    row: args.row, manifestPath, glbPath: args.promotedGlb, outputDir: args.generatedDir,
    provenanceSourcePaths: new Map([['manifest', args.provenanceManifestPath ?? args.liveManifestPath], ['geometry', args.provenanceGlbPath ?? args.liveGlbPath], ['faceGroups', args.provenanceFaceGroupsPath ?? args.liveFaceGroupsPath]]),
  });
  const issues = refreshDerivedData.validateGenerated(args.dataset, { manifestPath, glbPath: args.promotedGlb, artifacts: generated });
  const bboxIndex = path.join(args.generatedDir, BBOX_INDEX_FILE);
  const members = memberCachePath(args.liveDerivedDir);
  const catalog = loadGeometryCatalog(manifestPath, args.promotedGlb, bboxIndex, fs.existsSync(members) ? members : null, null, args.liveGlbPath);
  const writtenFacts = writeCatalogPartFacts(catalog, { dataset: args.dataset, factsDir: path.join(args.generatedDir, 'joins'), existingFactsFile: args.liveFactsPath });
  return { quantization, generated: [...generated], issues, bboxIndex, factsFile: writtenFacts.factsFile, directionalFile: writtenFacts.directionalFile };
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));
function materialValues(pbrValue: unknown = null): Dict {
  const pbr: Dict = isObject(pbrValue) ? pbrValue : {};
  const colors = Array.isArray(pbr.baseColorFactor) && pbr.baseColorFactor.length >= 3 ? pbr.baseColorFactor as unknown[] : [0.5, 0.5, 0.5];
  const n = (v: unknown, fb: number): number => {
    try {
      const r = numberFrom(v);
      return Number.isNaN(r) ? fb : r;
    } catch {
      return fb;
    }
  };
  return { color: colors.slice(0, 3).map(v => toFloat(clamp01(n(v, 0.5)))), metal: toFloat(clamp01(n(pbr.metallicFactor, 0))), rough: toFloat(clamp01(n(pbr.roughnessFactor, 0.45))), opacity: toFloat(clamp01(n(colors.length > 3 ? colors[3] : 1, 1))) };
}
const sortedMaterialRows = (rows: Map<string, Dict>): Dict[] => [...rows.values()].sort((a, b) => compareCodePoints(foldCase(storedText(a.name)), foldCase(storedText(b.name))) || compareCodePoints(storedText(a.sourceId), storedText(b.sourceId)));
function addMaterialRow(rows: Map<string, Dict>, rawName: unknown, makeValues: () => Dict, usesDelta = 1): void {
  const name = displayMaterialName(rawName), sourceId = materialSigFromName(name);
  if (!name || !sourceId) return;
  if (!rows.has(sourceId)) rows.set(sourceId, { sourceId, name, uses: 0, values: makeValues() });
  const row = got(rows, sourceId);
  row.uses = numberValueOf(row.uses) + usesDelta;
}

export function discoverImportMaterials(workDir: string): Dict[] {
  const source = readJson(path.join(workDir, 'appearances.json'), {});
  const materials = isObject(source) ? source.materials : null;
  const rows = new Map<string, Dict>();
  if (isObject(materials)) {
    for (const [rawName, raw] of Object.entries(materials)) {
      const name = displayMaterialName(rawName);
      const sourceId = materialSigFromName(name);
      if (!name || !sourceId) continue;
      const row: Dict = isObject(raw) ? raw : {};
      const assignments = isObject(row.assignments) ? row.assignments : {};
      const uses = Object.values(assignments).reduce<number>((t, v) => t + integerFrom(isFilled(v) ? v : 0), 0);
      rows.set(sourceId, { sourceId, name, uses, values: materialValues(row.pbr) });
    }
  } else if (isObject(source)) {
    for (const rawName of Object.values(source)) if (typeof rawName === 'string') addMaterialRow(rows, rawName, () => materialValues());
  }
  if (rows.size) return sortedMaterialRows(rows);
  let glb: ReturnType<typeof glbMaterials>;
  try { glb = glbMaterials(path.join(workDir, 'shared.glb')); } catch { return []; }
  for (const m of glb) addMaterialRow(rows, m.name, () => materialValues({ baseColorFactor: m.baseColorFactor === null ? null : m.baseColorFactor.map(v => (v > 1 ? v / 255 : v)), metallicFactor: m.metallicFactor, roughnessFactor: m.roughnessFactor }));
  return sortedMaterialRows(rows);
}

function existingMaterialBindings(dataset: string, projectDir: string | null = null): Dict {
  let target: string | null = null;
  if (projectDir !== null) target = path.join(projectDir, must(folderFile('materialBindings'), 'material bindings folder path'));
  else {
    const registry = dsreg.loadRegistry();
    if (dataset in ((isFilled(registry.datasets) ? registry.datasets : {}) as Dict)) target = path.join(dsreg.paths(dataset, registry).root, folderName('materialBindings'));
    else if (projectsRoots().length) {
      const diskRow = diskDatasetRow(dataset);
      if (diskRow !== null && isFilled(diskRow.base)) target = path.join(targetPath(storedText(diskRow.base)), folderName('materialBindings'));
    }
  }
  if (target === null) return {};
  const doc = readJson(target, {}), bindings = isObject(doc) ? doc.bindings : null;
  return Object.fromEntries(Object.entries(isObject(bindings) ? bindings : {}).filter(([, v]) => typeof v === 'string'));
}

async function runJob(jobId: string, dataset: string, opts: Dict): Promise<void> {
  const job = got(JOBS, jobId);
  patchJob(job, { state: 'running' }, true);
  try {
    const item = itemForDataset(dataset);
    const workDir = path.join(intakeDir(dataset), '.out', jobId);
    const jobProjectDir = normalizeProjectDir(opts.projectDir);
    makeFolders(path.dirname(workDir));
    fs.mkdirSync(workDir);
    patchJob(job, { work_dir: rel(workDir), item, input_hashes: inputHashes(item), source_fidelity_version: importPipeline.sourceFidelity.VERSION }, true);
    const ok = await stage(job, 'intake', print => runIntakeStage(item, workDir, opts, print))
      && await stage(job, 'identity', () => runGate0Stage(workDir))
      && await stage(job, 'build', () => runBuildStage(workDir, dataset, jobProjectDir))
      && await stage(job, 'placement', () => runGate1Stage(workDir))
      && await stage(job, 'geometry', () => runGate2Stage(workDir))
      && await stage(job, 'manifest', () => runGate3Stage(workDir))
      && await stage(job, 'conformance', () => runConsolidatedGateStage(workDir, dataset));
    patchJob(job, { ok, gates_green: ok });
    if (ok) {
      if (!jsonEquals(job.input_hashes, inputHashes(item))) throw new StageFailed('CAD inputs changed during import');
      patchJob(job, { materials: discoverImportMaterials(workDir), existing_material_bindings: existingMaterialBindings(dataset, jobProjectDir), output_hashes: jobOutputHashes(workDir) });
    }
    patchJob(job, { finished_at: now(), state: ok ? 'done' : 'failed' }, true);
  } catch (error) { failJob(job, 'failed', errorText(error), true); }
  finally { if (activeJobId === jobId) activeJobId = null; }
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
  JOBS.set(jobId, { job_id: jobId, dataset: datasetId, opts: options, input_kind: 'raw-cad', state: 'queued', stage: 'queued', ok: false, gates_green: false, stages: [], registry_rev: dsreg.registryRev(), created_at: now() });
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

function greenJobSteps(dataset: string, jobId: string): [Dict, string] {
  loadPersistedJobs();
  const job = JOBS.get(jobId);
  if (job === undefined) throw new ImportNotFoundError(`unknown import job: ${jobId}`);
  if (job.dataset !== dataset) throw new ImportRefusedError('job does not belong to dataset');
  if (job.state !== 'done' || !isFilled(job.gates_green)) throw new ImportRefusedError('import job is not gate-green');
  if (!jsonEquals(job.source_fidelity_version, importPipeline.sourceFidelity.VERSION)) throw new ImportRefusedError('legacy import was not source-validated; rerun intake');
  if (job.registry_rev !== dsreg.registryRev()) throw new ImportRefusedError('registry changed after this import started; rerun the import');
  const workDir = storedPath(filledText(job.work_dir));
  if (!isDir(workDir) || !isInside(workDir, resolvePath(importConfig.INTAKE_ROOT))) throw new ImportNotFoundError('job output directory is missing');
  if (!jsonEquals(isFilled(job.output_hashes) ? job.output_hashes : {}, jobOutputHashes(workDir))) throw new ImportRefusedError('gate-green job outputs changed after verification');
  try {
    if (!isFilled(job.input_hashes) || !jsonEquals(job.input_hashes, inputHashes(job.item as Dict))) throw new ImportRefusedError('CAD inputs changed after verification; rerun intake');
    importPipeline.sourceFidelity.requirePass(validateSourceFinal(workDir));
  } catch (error) {
    if (error instanceof ImportRefusedError) throw error;
    if (error instanceof InputError || error instanceof MissingKeyError || error instanceof FileSystemError || error instanceof StageFailed) throw new ImportRefusedError(errorText(error));
    throw error;
  }
  return [job, workDir];
}

function checkedInside(target: string, root: string, label: string, value: string, allowRoot = false): string {
  if (!isInside(target, root) || (!allowRoot && samePath(target, root))) throw new ImportRefusedError(`target escapes ${label}: ${value}`);
  return target;
}
const targetPath = (value: string): string => checkedInside(resolvePath(path.join(importConfig.BUILDER_DIR, value)), resolvePath(importConfig.BUILDER_DIR), 'Builder root', value, true);
const projectTarget = (projectRoot: string, relative: string): string => checkedInside(resolvePath(path.join(resolvePath(projectRoot), relative)), resolvePath(projectRoot), 'project folder', relative);
function rollbackTargetPath(value: string, projectRoot: string | null): string {
  if (projectRoot === null) return targetPath(value);
  if (value.replace(/\\/g, '/').split('/').includes('..')) throw new ImportRefusedError(`target escapes project folder: ${value}`);
  return checkedInside(storedPath(value), resolvePath(projectRoot), 'project folder', value);
}

function loadExistingProjectFolder(datasetId: string, projectDir: string): ProjectFolder | null {
  if (fs.existsSync(projectDir) && !isDir(projectDir)) throw new ImportRefusedError(`project folder is not a directory: ${projectDir}`);
  if (!fs.existsSync(path.join(projectDir, PROJECT_DOCUMENT))) return null;
  let found: ProjectFolder[];
  try { found = projectFolders([projectDir]); } catch (error) { throw new ImportRefusedError(errorText(error)); }
  const project = found[0];
  if (!project || project.id !== datasetId) throw new ImportRefusedError(`project folder belongs to dataset ${project?.id ?? 'unknown'}, not ${datasetId}`);
  return project;
}

const transactionRecords = (): Dict[] => {
  const rows = readJson(importConfig.TRANSACTION_INDEX, []);
  return Array.isArray(rows) ? rows as Dict[] : [];
};
function finishTransaction(dir: string, record: Dict, files: TransactionFile[]): Dict {
  record.files = files.map(item => Object.fromEntries(Object.entries(item).filter(([k]) => !k.endsWith('Path'))));
  writeJson(path.join(dir, 'record.json'), record);
  commitLock(importConfig.TRANSACTION_INDEX, () => {
    const rows = transactionRecords();
    rows.push(record);
    writeJson(importConfig.TRANSACTION_INDEX, rows);
  });
  return record;
}
const transactionId = (prefix: string, middle: string): string => `${prefix}-${strftime(runtime().utcNow(), '%Y%m%dT%H%M%SZ')}-${middle}-${runtime().uuid4Hex().slice(0, 8)}`;
function withTransactionErrors<T>(action: () => T): T {
  try {
    return action();
  } catch (error) {
    if (error instanceof InputError || error instanceof StaleRevError) throw new ImportRefusedError(errorText(error));
    throw error;
  }
}
function applyTransaction(pairs: [string, string][], transactionDir: string, options: { expectedHashes?: Map<string, string | null>; expectedTargets?: Map<string, string | null>; matrixPaths?: string[]; verify?: () => void } = {}): TransactionFile[] {
  return withTransactionErrors(() => fileTransaction.applyFiles(pairs, transactionDir, {
    expectedSources: options.expectedHashes ?? null, expectedTargets: options.expectedTargets ?? fileTransaction.captureTargets(pairs.map(([, target]) => target)),
    matrixPaths: options.matrixPaths ?? [], describe: rel, verify: options.verify ?? null,
  }));
}

function validateLiveDataset(dataset: string, live: { root: string; manifest: string; glb: string; derivedDir: string; derived: Record<string, boolean>; row: Dict; projectDir: string | null }): void {
  if (live.projectDir !== null) {
    const [project] = projectFolders([live.projectDir]);
    if (!project || project.id !== dataset) throw new ImportRefusedError(`post-promote project folder mismatch for ${dataset}`);
    dsreg.validateRegistry({ schemaVersion: dsreg.SCHEMA_VERSION, datasets: { [dataset]: readerRow(project) } });
  }
  const report = importPipeline.checkDataset({ label: dataset, root: live.root, manifest: live.manifest, glb: live.glb, meta: path.join(live.root, 'import_meta.json'), isReference: false, row: live.row });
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
  const sourceNames = new Map<string, string>();
  for (const row of (isFilled(job.materials) ? job.materials : []) as Dict[]) {
    const k = filledText(isObject(row) ? row.sourceId : null);
    const v = filledText(isObject(row) ? row.name : null);
    if (k && v) sourceNames.set(k, v);
  }
  let bindings: Record<string, string>;
  if (rawBindings == null) {
    const existing = isObject(job.existing_material_bindings) ? job.existing_material_bindings : {};
    bindings = Object.fromEntries(Object.entries(existing).filter(([k, v]) => sourceNames.has(k) && typeof v === 'string')) as Record<string, string>;
  } else if (!isObject(rawBindings)) {
    throw new ImportRefusedError('material bindings must be an object');
  } else {
    bindings = Object.fromEntries(Object.entries(rawBindings).map(([k, v]) => [k, storedText(v)]));
    const unknown = Object.keys(bindings).filter(k => !sourceNames.has(k)).sort(compareCodePoints);
    const missing = [...sourceNames.keys()].filter(k => !(k in bindings)).sort(compareCodePoints);
    if (unknown.length) throw new ImportRefusedError('material bindings contain unknown imported materials: ' + unknown.join(', '));
    if (missing.length) throw new ImportRefusedError('choose a Builder material for: ' + missing.map(k => sourceNames.get(k)).join(', '));
    const library = loadLibraryDoc(builderFile(importConfig.BUILDER_DIR, 'globalLook'));
    try { validateBindingTargets(bindings, objectKeys((isFilled(library.mats) ? library.mats : {}) as object)); }
    catch (error) {
      if (error instanceof InputError) throw new ImportRefusedError(errorText(error));
      throw error;
    }
  }
  return { version: 1, sourceMaterials: Object.fromEntries(sourceNames), bindings: Object.fromEntries(Object.keys(bindings).sort(compareCodePoints).map(k => [k, bindings[k]])) };
}

function promotionAppearanceSource(workDir: string, liveAppearancesPath: string): string {
  const candidate = path.join(workDir, 'appearances.json');
  const exportMeta = readJson(path.join(workDir, 'export_meta.json'), {});
  if ((isObject(exportMeta) && isFilled(exportMeta.appearance_source)) || isFilled(readJson(candidate, {})) || !fs.existsSync(liveAppearancesPath)) return candidate;
  return isFilled(readJson(liveAppearancesPath, {})) ? liveAppearancesPath : candidate;
}

export interface PromoteOptions { label?: string | null; materialBindings?: unknown; projectDir?: string | null }

function importCadSources(dataset: string, job: Dict, workDir: string, manifestDoc: unknown): { doc: cadSources.CadSourcesDoc; steps: Map<string, string> } {
  const steps = new Map(stepsOf(job.item as Dict).map(step => [path.basename(step), step]));
  const pinned = job.input_hashes as Dict;
  const exports = [...steps].map(([name, step], index) => {
    const sha = sha256(step), key = index === 0 ? 'step' : 'step:' + name;
    const expected = isObject(pinned) && Object.hasOwn(pinned, key) ? pinned[key] : null;
    if (expected !== undefined && expected !== sha) throw new ImportRefusedError(`the STEP export changed after its import: ${name}`);
    return { name, sha256: sha };
  });
  const originsFile = path.join(workDir, stepUnion.STEP_SOURCES_FILE);
  const origins = fs.existsSync(originsFile) ? new Map(Object.entries(readJson(originsFile, {}) as Record<string, string>)) : null;
  const parts = manifestParts(manifestDoc).map(part => ({ occId: filledText(part.occId), path: filledText(part.sourcePath, filledText(part.path)) }));
  return { doc: cadSources.cadSourcesDoc(dataset, parts, exports, origins), steps };
}

export function promote(dataset: string, jobId: string, options: PromoteOptions = {}): Dict {
  loadPersistedJobs();
  const fidelity = importPipeline.sourceFidelity;
  const datasetId = safeId(dataset);
  const jobEntry = JOBS.get(jobId);
  const projectDir = normalizeProjectDir(options.projectDir) ?? (isObject(jobEntry) && isObject(jobEntry.opts) ? normalizeProjectDir(jobEntry.opts.projectDir) : null);
  const registryFile = projectDir === null ? (isLocalDataset(datasetId) ? dsreg.localRegistryPath() : dsreg.registryConfig.REGISTRY_PATH) : projectTarget(projectDir, PROJECT_DOCUMENT);
  const registrySnapshot = fileTransaction.captureTargets([registryFile]);
  const [job, workDir] = importInternals.greenJobSteps(datasetId, jobId);

  let row: Dict, candidate: unknown;
  const finishRow = (baseRow: Dict): Dict => dsreg.normalizeDatasetRow(datasetId, options.label ? { ...baseRow, projectLabel: options.label, label: options.label } : baseRow);
  if (projectDir !== null) {
    const existing = loadExistingProjectFolder(datasetId, projectDir);
    let baseRow: Dict = existing !== null ? { ...existing.row, ...newRowPaths(filledText(existing.row.project) || datasetId) } : dsreg.defaultDatasetRow(datasetId, options.label ?? null);
    if (existing !== null && fs.existsSync(path.join(projectDir, must(folderFile('form'), 'form folder path')))) baseRow = { ...baseRow, form: readerRow(existing).form };
    row = finishRow(baseRow);
    const projectName = filledText(row.project) || datasetId;
    candidate = foldProject(datasetId, row, existing !== null ? Object.fromEntries(Object.entries(existing.settings).map(([k, v]) => [k, { [projectName]: v }])) : {});
  } else {
    const doc = parseBytes(readBytes(registryFile));
    dsreg.validateRegistry(doc);
    const registry = doc as dsreg.Registry;
    const datasets = registry.datasets as Dict;
    const existed = datasetId in datasets;
    row = finishRow((datasets[datasetId] as Dict | undefined) ?? dsreg.defaultDatasetRow(datasetId, options.label ?? null));
    candidate = dsreg.registryWithDataset(registry, datasetId, row, existed);
  }

  const base = projectDir !== null ? projectTarget(projectDir, 'model') : targetPath(storedText(row.base));
  const inProject = (kind: ProjectFileKind): string => projectDir !== null ? projectTarget(projectDir, must(folderFile(kind), `project folder file for ${kind}`)) : path.join(base, folderName(kind));
  const livePath = (kind: ProjectFileKind, rowRel: unknown): string => projectDir !== null ? inProject(kind) : targetPath(storedText(rowRel));
  const liveManifestPath = livePath('manifest', row.manifest);
  const liveGlbPath = livePath('meshLibrary', row.lib);
  const liveMatrixPath = livePath('decisionTree', row.matrix);
  const liveAppearancesPath = livePath('appearances', row.appearances);
  const liveFaceGroupsPath = inProject('faceGroups');
  const liveFactsDir = projectDir !== null ? projectTarget(projectDir, must(folderFile('joins'), 'joins folder path')) : targetPath(projectFileRel(datasetId, row, 'joins'));
  const liveFactsPath = path.join(liveFactsDir, 'facts.json');
  const liveDirectionalPath = path.join(liveFactsDir, 'directional.json');
  const liveDerivedDir = projectDir !== null ? projectTarget(projectDir, path.posix.join('model', DERIVED_DIR.slice(0, -1))) : targetPath(storedText(row.derivedDir));
  const derivedTarget = (filename: string): string => projectDir !== null ? projectTarget(projectDir, path.posix.join('model', DERIVED_DIR.slice(0, -1), filename)) : path.join(liveDerivedDir, filename);

  const expectedTargets = fileTransaction.captureTargets([
    builderFile(importConfig.BUILDER_DIR, 'globalLook'), liveMatrixPath, liveManifestPath, liveGlbPath, liveAppearancesPath, liveFactsPath, liveDirectionalPath,
    ...PROMOTED_RECORDS.map(inProject), ...[...Object.values(dsreg.DERIVED_FILES), BBOX_INDEX_FILE].map(derivedTarget),
  ]);
  for (const [k, v] of registrySnapshot) expectedTargets.set(k, v);

  const recordId = transactionId('promote', `${datasetId}-${jobId.slice(-8)}`);
  const transactionDir = path.join(importConfig.TRANSACTION_ROOT, recordId);
  const generatedDir = path.join(transactionDir, 'generated');
  makeFolders(path.dirname(transactionDir));
  fs.mkdirSync(transactionDir);
  const bindingPath = path.join(generatedDir, folderName('materialBindings'));
  const bindingJob = projectDir !== null && (!isObject(job.opts) || !isFilled(job.opts.projectDir)) ? { ...job, existing_material_bindings: existingMaterialBindings(datasetId, projectDir) } : job;
  writeJson(bindingPath, materialBindingDoc(bindingJob, options.materialBindings));
  const matrixPath = path.join(generatedDir, folderName('decisionTree'));
  const manifestDoc = readJson(path.join(workDir, 'manifest.json'), {});
  const [oldMatrix] = readJsonSnapshot(liveMatrixPath);
  writeJson(matrixPath, fileTransaction.prepareMatrixDoc(oldMatrix !== null ? reconcileMatrixWithManifest(oldMatrix, manifestDoc) : seedMatrixFromManifest(manifestDoc), oldMatrix));
  const promotedGlb = path.join(generatedDir, 'shared.glb');
  copyWithTimes(path.join(workDir, 'shared.glb'), promotedGlb);
  if (sha256(promotedGlb) !== (isObject(job.output_hashes) ? job.output_hashes['shared.glb'] : null)) throw new ImportRefusedError('transaction source changed after verification: shared.glb');
  if (!quantizeGlb.isGlb(promotedGlb)) throw new ImportRefusedError('gate-green job output is not binary glTF: shared.glb');
  const appearanceSource = promotionAppearanceSource(workDir, liveAppearancesPath);
  const geometry = promotionGeometry({
    dataset: datasetId, row, workDir, promotedGlb, generatedDir, liveManifestPath, liveGlbPath, liveFaceGroupsPath, liveFactsPath,
    provenanceManifestPath: projectDir !== null ? path.join(refreshDerivedData.BUILDER_ROOT, storedText(row.manifest)) : liveManifestPath,
    provenanceGlbPath: projectDir !== null ? path.join(refreshDerivedData.BUILDER_ROOT, storedText(row.lib)) : liveGlbPath,
    provenanceFaceGroupsPath: projectDir !== null ? path.join(refreshDerivedData.BUILDER_ROOT, storedText(row.base), folderName('faceGroups')) : liveFaceGroupsPath,
    liveDerivedDir, appearanceSource,
  });
  if (geometry.issues.length) throw new ImportRefusedError('derived generation failed: ' + geometry.issues.join('; '));
  const candidatePath = path.join(generatedDir, projectDir !== null ? PROJECT_DOCUMENT : path.posix.basename(BUILDER_FILES.registry));
  writeJson(candidatePath, candidate);
  const sources = importCadSources(datasetId, job, workDir, manifestDoc);
  const sourcesPath = path.join(generatedDir, cadSources.CAD_SOURCES_FILE);
  writeJson(sourcesPath, sources.doc);

  const workFiles: [string, ProjectFileKind][] = [['export_meta.json', 'importMeta'], ['identities.json', 'identities'], ['identity_report.json', 'identityReport'], [fidelity.CONTRACT_FILE, 'sourceContract'], [fidelity.REPORT_FILE, 'sourceFidelity'], ['obj_assignment.json', 'objAssignment']];
  const pairs: [string, string][] = [
    [promotedGlb, liveGlbPath], [path.join(workDir, 'manifest.json'), liveManifestPath], [path.join(workDir, 'face_groups.json'), liveFaceGroupsPath],
    [appearanceSource, liveAppearancesPath], [bindingPath, inProject('materialBindings')], [matrixPath, liveMatrixPath],
    ...workFiles.map(([file, kind]): [string, string] => [path.join(workDir, file), inProject(kind)]), [sourcesPath, inProject('cadSources')],
    ...geometry.generated.map(([name, source]): [string, string] => [source, derivedTarget(must(dsreg.DERIVED_FILES[name], `the derived file name for ${name}`))]),
    [geometry.bboxIndex, derivedTarget(BBOX_INDEX_FILE)], [geometry.factsFile, liveFactsPath], [geometry.directionalFile, liveDirectionalPath], [candidatePath, registryFile],
  ];
  const outputHashes = job.output_hashes as Dict;
  const expectedHashes = new Map<string, string | null>(pairs.map(([source]) => {
    const bn = path.basename(source);
    return [source, path.dirname(source) === workDir && bn in outputHashes ? storedText(outputHashes[bn]) : sha256(source)];
  }));
  const root = cadSources.configuredCadSourceRoot();
  const storedSources = root === null ? null : cadSources.storeCadSources(sources.doc, sources.steps, root);
  const liveTarget = { root: base, manifest: liveManifestPath, glb: liveGlbPath, derivedDir: liveDerivedDir, derived: dsreg.normalizeDerived(row.derived), row, projectDir };
  const files = applyTransaction(pairs, transactionDir, { expectedHashes, expectedTargets, matrixPaths: [liveMatrixPath], verify: () => validateLiveDataset(datasetId, liveTarget) });
  if (projectDir !== null) makeFolders(projectTarget(projectDir, 'guide'));
  const q = geometry.quantization;
  return finishTransaction(transactionDir, {
    record_id: recordId, kind: 'promote', dataset: datasetId, job_id: jobId, ...(projectDir !== null ? { project_dir: rel(projectDir) } : {}),
    created_at: now(), transaction_dir: rel(transactionDir), matrixPath: liveMatrixPath,
    geometry: { quantized: isFilled(q.changed), sourceBytes: Object.hasOwn(q, 'before') ? q.before : null, promotedBytes: Object.hasOwn(q, 'after') ? q.after : null, maxDisplacementMm: Object.hasOwn(q, 'maxDisplacementMm') ? q.maxDisplacementMm : null },
    cadSources: { files: Object.keys(sources.doc.files), stored: storedSources, root: root === null ? 'not configured' : root },
  }, files);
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
  const rollbackId = transactionId('rollback', recordId);
  const rollbackDir = path.join(importConfig.TRANSACTION_ROOT, rollbackId);
  const prepared = files.map(entry => ({ ...entry, targetPath: rollbackTargetPath(storedText(entry.target), projectRoot), backupPath: isFilled(entry.backup) ? storedPath(storedText(entry.backup)) : null })) as unknown as TransactionFile[];
  const matrixPath = record.matrixPath || prepared.find(entry => path.basename(entry.targetPath) === 'decision_matrix.json')?.targetPath || null;
  const changed = withTransactionErrors(() => fileTransaction.rollbackFiles(prepared, rollbackDir, { matrixPaths: matrixPath ? [storedText(matrixPath)] : [], describe: rel }));
  return finishTransaction(rollbackDir, { record_id: rollbackId, kind: 'rollback', source_record_id: recordId, dataset: record.dataset ?? null, ...(projectRoot !== null ? { project_dir: rel(projectRoot) } : {}), created_at: now(), transaction_dir: rel(rollbackDir) }, changed);
}

export const importInternals = {
  jobs: JOBS, jobOutputHashes, applyTransaction, greenJobSteps,
  greenJob: (dataset: string, jobId: string): [Dict, string] => importInternals.greenJobSteps(dataset, jobId),
};
export function resetForTests(): void {
  JOBS.clear();
  activeJobId = null;
  jobsLoaded = false;
}

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileSystemError, InputError, NotAnObjectError, OperationError, errorText } from '../server/errors.ts';
import { copyWithTimes, createTempFolder, isInside, makeFolders, readText, removeFile, removeTree, replaceFile, resolvePath, samePath, sha256File as sha256, slashRelative } from '../server/files.ts';
import { compareCodePoints, isFilled, isObject, jsonEquals, kindOf, manifestParts as readManifestParts, show, storedText } from '../server/json_value.ts';
import { trimText } from '../server/text.ts';
import { runtime, strftime } from '../server/runtime.ts';
import { dumps, parse } from '../server/storage_json.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { BomRules, BomRulesError, bomItemsDocument, loadRules, rulesFromBomDocument, rulesPathFor } from './bom_items.ts';
import * as dsreg from './dataset_registry.ts';
import { got, must } from '../server/checked.ts';
import { dataFolder, projectAddress } from '../server/project_files.ts';
import { PROJECT_BASE_FILES } from '../core/dataset-schema.ts';
import { duplicateParts, type MatrixRow } from '../core/matrix-selection-domain.ts';

export { sha256 };
type Dict = Record<string, unknown>;
interface RefreshOptions {
  datasets: string[];
  allDatasets: boolean;
  only: string[] | null;
  apply: boolean;
  variantsRoot: string
}
interface Prepared {
  row: Dict;
  target: string;
  backup: string | null;
  staging: string;
  existed: boolean
}

export const BUILDER_ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const refreshHooks = { replace: replaceFile };
class RefreshError extends OperationError {}

export const readJson = (target: string): unknown => parse(readText(target));
export const writeJson = (target: string, data: unknown): void => {
  makeFolders(path.dirname(target));
  fs.writeFileSync(target, dumps(data, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
};

export function relToBuilder(target: string): string {
  const named = path.resolve(target);
  const resolved = resolvePath(target);
  const address = projectAddress(resolved);
  if (address !== null) return address;
  return isInside(named, BUILDER_ROOT) ? slashRelative(named, BUILDER_ROOT) : isInside(resolved, BUILDER_ROOT) ? slashRelative(resolved, BUILDER_ROOT) : resolved.split(path.sep).join('/');
}

export const manifestParts = (manifest: unknown): Dict[] => readManifestParts(manifest, {
  onInvalidRoot: empty => { if (!empty) throw new RefreshError('manifest root must be an object'); },
  onInvalidEntry: id => { throw new RefreshError(`manifest entry ${show(id)} must contain a parts array`); },
  onInvalidPart: id => { throw new RefreshError(`manifest entry ${show(id)} contains a non-object part`); },
});
export const bomDocument = (manifest: unknown, rules: BomRules = new BomRules(), twice: ReadonlySet<unknown> = new Set()): Dict => bomItemsDocument(manifestParts(manifest).filter(({ occId }) => !twice.has(occId)), rules);
function drawnTwice(manifestPath: string): ReadonlySet<string> {
  const matrix = path.join(path.dirname(manifestPath), PROJECT_BASE_FILES.matrix);
  return duplicateParts(fs.existsSync(matrix) ? readJson(matrix) as { rows?: MatrixRow[] } : null);
}

function bomRulesFor(manifestPath: string, bomPath: string | null = null): BomRules {
  if (fs.existsSync(rulesPathFor(manifestPath))) return loadRules(manifestPath);
  if (bomPath !== null && fs.existsSync(bomPath)) {
    try { return rulesFromBomDocument(readJson(bomPath)); }
    catch (e) {
      if (e instanceof InputError || e instanceof FileSystemError) return new BomRules();
      throw e;
    }
  }
  return new BomRules();
}

export function provenanceDocument(datasetId: string, options: { manifestPath: string; glbPath: string; artifacts: Map<string, string>; sourcePaths?: Map<string, string> | null }): Dict {
  const labels = options.sourcePaths ?? new Map<string, string>();
  const src = (k: string, file: string): Dict => ({ path: relToBuilder(labels.get(k) ?? file), sha256: sha256(file) });
  const sources: Dict = { manifest: src('manifest', options.manifestPath), geometry: src('geometry', options.glbPath) };
  const faceGroups = path.join(path.dirname(options.manifestPath), 'face_groups.json');
  if (fs.existsSync(faceGroups)) sources.faceGroups = src('faceGroups', faceGroups);
  const generated: Dict = {};
  for (const name of [...options.artifacts.keys()].sort(compareCodePoints)) {
    const target = got(options.artifacts, name);
    if (name !== 'provenance' && fs.existsSync(target)) generated[name] = { file: path.basename(target), sha256: sha256(target) };
  }
  return { schemaVersion: 1, dataset: datasetId, sources, artifacts: generated };
}

export function selectedArtifacts(only: string[] | null, declared: Record<string, boolean>): string[] {
  const enabled = Object.keys(dsreg.DERIVED_FILES).filter(n => declared[n]);
  if (!only?.length) return enabled;
  const aliases = new Map<string, string>(Object.entries(dsreg.DERIVED_FILES).flatMap(([n, f]) => [[n, n], [f, n]]));
  const wanted = only.flatMap(v => v.split(',').map(trimText).filter(Boolean));
  const unknown = [...new Set(wanted.filter(i => !aliases.has(i)))].sort(compareCodePoints);
  if (unknown.length) throw new RefreshError('unknown artifacts: ' + unknown.join(', '));
  const chosen = new Set(wanted.map(i => aliases.get(i)));
  if ([...chosen].some(n => n !== 'provenance')) chosen.add('provenance');
  return enabled.filter(n => chosen.has(n));
}

export function generateDatasetArtifacts(datasetId: string, options: {
  row: Dict; manifestPath: string; glbPath: string; outputDir: string;
  provenanceArtifactOverrides?: Map<string, string> | null; provenanceSourcePaths?: Map<string, string> | null;
}): Map<string, string> {
  if (!fs.existsSync(options.manifestPath)) throw new RefreshError(`${datasetId}: manifest missing`);
  if (!fs.existsSync(options.glbPath)) throw new RefreshError(`${datasetId}: geometry missing`);
  const declared = dsreg.normalizeDerived(options.row.derived);
  const outputs = new Map<string, string>();
  if (declared.bom) {
    const target = path.join(options.outputDir, must(dsreg.DERIVED_FILES.bom, 'BOM file name'));
    writeJson(target, bomDocument(readJson(options.manifestPath), loadRules(options.manifestPath), drawnTwice(options.manifestPath)));
    outputs.set('bom', target);
  }
  if (declared.provenance) {
    const target = path.join(options.outputDir, must(dsreg.DERIVED_FILES.provenance, 'provenance file name'));
    writeJson(target, provenanceDocument(datasetId, { manifestPath: options.manifestPath, glbPath: options.glbPath, artifacts: new Map([...outputs, ...(options.provenanceArtifactOverrides ?? [])]), sourcePaths: options.provenanceSourcePaths ?? null }));
    outputs.set('provenance', target);
  }
  return outputs;
}

function recordedHash(record: unknown, key: string): unknown {
  const entry = isObject(record) && Object.hasOwn(record, key) ? record[key] : null;
  if (!isFilled(entry)) return null;
  if (!isObject(entry)) throw new NotAnObjectError(`expected an object, got ${kindOf(entry)}`);
  return Object.hasOwn(entry, 'sha256') ? entry.sha256 : null;
}

export function validateGenerated(datasetId: string, options: { manifestPath: string; glbPath: string; artifacts: Map<string, string>; validateContent?: Set<string> | null }): string[] {
  const issues: string[] = [];
  const { manifestPath, glbPath, artifacts } = options;
  const contentNames = options.validateContent ?? new Set(artifacts.keys());
  const bomPath = artifacts.get('bom');
  if (bomPath !== undefined && contentNames.has('bom')) {
    try {
      if (!jsonEquals(readJson(bomPath), bomDocument(readJson(manifestPath), bomRulesFor(manifestPath, bomPath), drawnTwice(manifestPath)))) issues.push(`${datasetId}: BOM does not match manifest`);
    }
    catch (e) {
      if (!(e instanceof BomRulesError)) throw e;
      issues.push(`${datasetId}: BOM rules invalid: ${errorText(e)}`);
    }
  }
  const provenancePath = artifacts.get('provenance');
  if (provenancePath !== undefined) {
    const doc = readJson(provenancePath);
    const sources = isObject(doc) ? doc.sources : null;
    if (!isObject(sources)) issues.push(`${datasetId}: provenance sources missing`);
    else {
      if (recordedHash(sources, 'manifest') !== sha256(manifestPath)) issues.push(`${datasetId}: provenance manifest hash mismatch`);
      if (recordedHash(sources, 'geometry') !== sha256(glbPath)) issues.push(`${datasetId}: provenance geometry hash mismatch`);
      const faceGroups = path.join(path.dirname(manifestPath), 'face_groups.json');
      if (fs.existsSync(faceGroups) && recordedHash(sources, 'faceGroups') !== sha256(faceGroups)) issues.push(`${datasetId}: provenance face-group hash mismatch`);
    }
    const recorded = isObject(doc) ? doc.artifacts : null;
    for (const [name, target] of artifacts) if (name !== 'provenance' && (!isObject(recorded) || recordedHash(recorded, name) !== sha256(target))) issues.push(`${datasetId}: provenance hash missing for ${name}`);
  }
  return issues;
}

function targetFor(ds: dsreg.DatasetPaths, artifact: string, variantsRoot: string): string {
  const target = ds.derivedFile(artifact);
  const defaultRoot = resolvePath(dataFolder(BUILDER_ROOT));
  const requestedRoot = resolvePath(variantsRoot);
  if (samePath(requestedRoot, defaultRoot)) return target;
  const resolved = resolvePath(target);
  if (!isInside(resolved, defaultRoot)) throw new InputError(`${resolved} is not inside ${defaultRoot}`);
  return path.join(requestedRoot, ...slashRelative(resolved, defaultRoot).split('/'));
}

export function applyGenerated(rows: Dict[]): Dict[] {
  const stamp = strftime(runtime().utcNow(), '%Y%m%dT%H%M%SZ');
  const prepared: Prepared[] = [];
  const replaced: Prepared[] = [];
  const backupDir = createTempFolder(os.tmpdir(), 'builder-derived-rollback-');
  try {
    rows.forEach((row, i) => {
      const target = row.targetPath as string, source = row.generated as string;
      makeFolders(path.dirname(target));
      const existed = fs.existsSync(target);
      const backup = existed ? path.join(backupDir, `${String(i).padStart(3, '0')}-${path.basename(target)}`) : null;
      const staging = path.join(path.dirname(target), `.${path.basename(target)}.${stamp}.tmp`);
      if (backup) copyWithTimes(target, backup);
      copyWithTimes(source, staging);
      prepared.push({ row, target, backup, staging, existed });
    });
    try {
      for (const item of prepared) {
        refreshHooks.replace(item.staging, item.target);
        replaced.push(item);
      }
    }
    catch (error) {
      for (const item of [...replaced].reverse()) {
        if (item.backup && fs.existsSync(item.backup)) copyWithTimes(item.backup, item.target);
        else if (!item.existed && fs.existsSync(item.target)) removeFile(item.target);
      }
      for (const item of prepared) if (fs.existsSync(item.staging)) removeFile(item.staging);
      throw error;
    }
  } finally { removeTree(backupDir, true); }
  return prepared.map(i => ({ dataset: i.row.dataset, name: i.row.name, target: i.row.target, backup: null }));
}

function runRefresh(options: RefreshOptions, extra: { registry?: dsreg.Registry | null; keepTemp?: boolean } = {}): Dict {
  const registry = extra.registry ?? dsreg.loadRegistry();
  const datasetNames = options.datasets.length ? options.datasets.map(i => dsreg.resolveDatasetId(i, registry)) : dsreg.datasetIds(registry);
  const inventory: Dict[] = [], rows: Dict[] = [];
  const report: Dict = { ok: false, mode: options.apply ? 'apply' : 'dry-run', datasets: datasetNames, inventory, rows, applied: [] };
  const workRoot = createTempFolder(os.tmpdir(), 'builder-derived-refresh-');
  try {
    for (const datasetId of datasetNames) {
      const ds = dsreg.paths(datasetId, registry);
      const selected = selectedArtifacts(options.only, ds.derived);
      const overrides = new Map<string, string>();
      if (selected.includes('provenance')) {
        for (const [name, declared] of Object.entries(ds.derived)) {
          if (name === 'provenance' || !declared || selected.includes(name)) continue;
          const target = targetFor(ds, name, options.variantsRoot);
          if (!fs.existsSync(target)) throw new RefreshError(`${datasetId}: provenance-only refresh needs live ${name} at ${relToBuilder(target)}`);
          overrides.set(name, target);
        }
      }
      const generated = generateDatasetArtifacts(datasetId, { row: ds.row, manifestPath: ds.manifest, glbPath: ds.glb, outputDir: path.join(workRoot, datasetId), provenanceArtifactOverrides: overrides });
      const issues = validateGenerated(datasetId, { manifestPath: ds.manifest, glbPath: ds.glb, artifacts: new Map([...generated, ...overrides]), validateContent: new Set(selected) });
      if (issues.length) throw new RefreshError(issues.join('; '));
      for (const name of selected) {
        const source = generated.get(name);
        if (source === undefined) throw new RefreshError(`${datasetId}: declared artifact ${name} was not generated`);
        const target = targetFor(ds, name, options.variantsRoot);
        const rel = relToBuilder(target);
        const present = fs.existsSync(target);
        inventory.push({ dataset: datasetId, name, target: rel });
        rows.push({ dataset: datasetId, name, target: rel, targetPath: target, generated: source, status: 'generated', diff: { liveExists: present, shaChanged: !present || sha256(target) !== sha256(source), sizeDelta: fs.statSync(source).size - (present ? fs.statSync(target).size : 0) } });
      }
    }
    if (options.apply) report.applied = applyGenerated(rows);
    report.ok = true;
    return report;
  } finally { if (extra.keepTemp) report.tempRoot = workRoot; else removeTree(workRoot, true); }
}

export function main(argv: string[]): number {
  const args = new CliParser('refresh_derived_data.ts', 'Regenerate generic Builder derived data.')
    .option('--dataset', { action: 'append', dest: 'datasets' }).option('--all', { action: 'store_true', dest: 'all_datasets' })
    .option('--only', { action: 'append', default: null }).option('--apply', { action: 'store_true' }).parse(argv);
  try {
    const only = args.only as string[] | null;
    const report = runRefresh({ datasets: (args.datasets as string[] | null) ?? [], allDatasets: Boolean(args.all_datasets), only: only?.length ? only : null, apply: Boolean(args.apply), variantsRoot: dataFolder(BUILDER_ROOT) });
    const lines = [
      '=== DERIVED DATA REFRESH ===', `mode: ${storedText(report.mode)}`, 'datasets: ' + (((report.datasets as string[] | undefined) ?? []).join(', ') || 'none'),
      ...((report.rows as Dict[] | undefined) ?? []).map(r => {
        const d = r.diff as Dict;
        return `  - ${storedText(r.dataset)}/${storedText(r.name)}: shaChanged=${storedText(d.shaChanged)} sizeDelta=${storedText(d.sizeDelta)}`;
      }),
    ];
    process.stdout.write(lines.join('\n') + '\n');
    return 0;
  } catch (e) {
    process.stdout.write(`ERROR: ${errorText(e)}\n`);
    return 2;
  }
}

runCli(import.meta.url, main);

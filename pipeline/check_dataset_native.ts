import fs from 'node:fs';
import { CliParser, runCli } from '../server/cli_args.ts';
import { errorText } from '../server/errors.ts';
import { isFilled, isObject, manifestParts, storedText } from '../server/json_value.ts';
import { sizeKeyed } from '../core/matrix-axis.ts';
import { projectFile, takeProjectsOption } from '../server/project_files.ts';
import { dumps, objectKeys, parse } from '../server/storage_json.ts';
import * as dsreg from './dataset_registry.ts';
import * as refreshDerivedData from './refresh_derived_data.ts';

type Dict = Record<string, unknown>;
const OPTION_COPY_PREFIX = 'config.option.', FORBIDDEN_OPTION_PUNCT = /[\u2013\u2014;]/;

export const issue = (code: string, message: string, detail: Dict = {}): Dict => ({ code, message, ...detail });
export const readJson = (target: string): unknown => parse(fs.readFileSync(target, 'utf8'));

export function validateOptionCopy(datasetId: string, matrixPath: string, copyPath: string): Dict[] {
  if (!fs.existsSync(matrixPath)) return [];
  let matrix: unknown;
  try {
    matrix = readJson(matrixPath);
  } catch (e) {
    return [issue('invalid_matrix', `${datasetId}: decision_matrix is invalid`, { path: dsreg.pathForReport(matrixPath), error: errorText(e) })];
  }
  const expected = new Set<string>();
  const includeIds = new Set(isObject(matrix) && Array.isArray(matrix.tabs)
    ? matrix.tabs.flatMap(t => isObject(t) && typeof t.include === 'string' && t.include ? [t.include] : []) : []);
  for (const axis of isObject(matrix) && Array.isArray(matrix.axes) ? matrix.axes : []) {
    if (!isObject(axis) || typeof axis.id !== 'string' || axis.id.startsWith('with_') || includeIds.has(axis.id) || sizeKeyed(axis) || !Array.isArray(axis.values)) continue;
    for (const val of axis.values) if (isObject(val) && typeof val.code === 'string') expected.add(`${OPTION_COPY_PREFIX}${axis.id}.${val.code}`);
  }
  if (!expected.size) return [];
  const label = dsreg.pathForReport(copyPath);
  if (!fs.existsSync(copyPath)) return [issue('missing_option_copy', `${datasetId}: missing builder copy for ${expected.size} Configure option(s)`, { path: label })];
  let doc: unknown;
  try {
    doc = readJson(copyPath);
  } catch (e) {
    return [issue('invalid_option_copy', `${datasetId}: builder copy is invalid`, { path: label, error: errorText(e) })];
  }
  const records = isObject(doc) && isObject(doc.records) ? doc.records : null;
  if (!records) return [issue('invalid_option_copy', `${datasetId}: builder copy records must be an object`, { path: label })];
  const issues: Dict[] = [];
  for (const key of expected) {
    const entry = records[key];
    if (!isObject(entry) || typeof entry.body !== 'string') issues.push(issue('missing_option_copy', `${datasetId}: missing Configure option description ${key}`, { key, path: label }));
    else if (FORBIDDEN_OPTION_PUNCT.test(entry.body)) issues.push(issue('option_copy_hygiene', `${datasetId}: ${key} uses a forbidden dash or semicolon`, { key, path: label }));
  }
  for (const key of objectKeys(records)) if (key.startsWith(OPTION_COPY_PREFIX) && !expected.has(key)) issues.push(issue('stale_option_copy', `${datasetId}: ${key} does not match any Configure option`, { key, path: label }));
  return issues;
}

export function validateDataset(datasetId: string, registry: dsreg.Registry): Dict[] {
  const ds = dsreg.paths(datasetId, registry), issues: Dict[] = [];
  for (const [label, target] of [['manifest', ds.manifest], ['geometry', ds.glb], ['appearances', ds.appearances]] as const) {
    if (!fs.existsSync(target)) issues.push(issue('missing_input', `${datasetId}: ${label} missing`, { path: dsreg.pathForReport(target) }));
  }
  if (issues.length) return issues;
  let manifest: unknown;
  try {
    manifest = readJson(ds.manifest);
  } catch (e) {
    return [issue('invalid_manifest', `${datasetId}: manifest is invalid`, { error: errorText(e) })];
  }
  const seenOccs = new Set<string>();
  let dupOcc = false;
  manifestParts(manifest, {
    onInvalidRoot: () => { issues.push(issue('empty_manifest', `${datasetId}: manifest has no entries`)); },
    onInvalidEntry: id => { issues.push(issue('manifest_entry', `${datasetId}: ${id} has no parts array`)); },
    onInvalidPart: (id, idx) => {
      issues.push(issue('manifest_part', `${datasetId}: ${id}[${idx}] is not an object`));
    },
    onPart: (part, id, idx) => {
      const missing = ['occId', 'geomId', 'componentId', 'path', 'comp', 'm', 'c'].filter(name => !isFilled(part[name]));
      if (missing.length) issues.push(issue('manifest_identity', `${datasetId}: ${id}[${idx}] missing ${missing.join(', ')}`));
      if (isFilled(part.occId)) {
        const occ = storedText(part.occId);
        if (seenOccs.has(occ)) dupOcc = true;
        else seenOccs.add(occ);
      }
    },
  });
  if (dupOcc) issues.push(issue('duplicate_occurrence_id', `${datasetId}: occurrence IDs are not unique`));
  const artifacts = new Map<string, string>();
  for (const [name, enabled] of Object.entries(ds.derived)) {
    if (!enabled) continue;
    const target = ds.derivedFile(name);
    if (!fs.existsSync(target)) issues.push(issue('missing_derived', `${datasetId}: ${name} missing`, { path: dsreg.pathForReport(target) }));
    else artifacts.set(name, target);
  }
  for (const message of refreshDerivedData.validateGenerated(datasetId, { manifestPath: ds.manifest, glbPath: ds.glb, artifacts })) issues.push(issue('derived_mismatch', message));
  if (ds.matrix && fs.existsSync(ds.matrix)) issues.push(...validateOptionCopy(datasetId, ds.matrix, projectFile(dsreg.registryConfig.BUILDER_ROOT, datasetId, ds.row, 'builderCopy')));
  return issues;
}

export function checkAll(): Dict {
  const registry = dsreg.loadRegistry(), datasets = dsreg.datasetIds(registry);
  const issues = datasets.flatMap(id => validateDataset(id, registry));
  return { ok: !issues.length, datasets, issues };
}

export function main(argv: string[]): number {
  const args = new CliParser('check_dataset_native.ts', 'Validate registered Builder datasets.').option('--json', { action: 'store_true' }).parse(takeProjectsOption(argv));
  const report = checkAll(), datasets = report.datasets as string[];
  const text = args.json ? dumps(report, { indent: 2, ensureAscii: false }) : [
    'datasets: ' + (datasets.join(', ') || 'none'),
    ...(report.ok ? ['DATASET-NATIVE PASS'] : ['DATASET-NATIVE VIOLATIONS:', ...(report.issues as Dict[]).map(r => `  [${storedText(r.code)}] ${storedText(r.message)}`)]),
  ].join('\n');
  process.stdout.write(text + '\n');
  return report.ok ? 0 : 1;
}

runCli(import.meta.url, main);

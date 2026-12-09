import fs from 'node:fs';
import { CliParser, runCli } from '../server/cli_args.ts';
import { isFilled, isObject, storedText } from '../server/json_value.ts';
import { projectFile, takeProjectsOption } from '../server/project_files.ts';
import { dumps, objectKeys, parse } from '../server/storage_json.ts';
import * as dsreg from './dataset_registry.ts';
import * as refreshDerivedData from './refresh_derived_data.ts';

type Dict = Record<string, unknown>;

export function issue(code: string, message: string, detail: Dict = {}): Dict {
  return { code, message, ...detail };
}

export function readJson(target: string): unknown {
  return parse(fs.readFileSync(target, 'utf8'));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const OPTION_COPY_PREFIX = 'config.option.';
const FORBIDDEN_OPTION_PUNCT = /[\u2013\u2014;]/;

export function validateOptionCopy(datasetId: string, matrixPath: string, copyPath: string): Dict[] {
  if (!fs.existsSync(matrixPath)) return [];
  let matrix: unknown;
  try { matrix = readJson(matrixPath); } catch (error) { return [issue('invalid_matrix', `${datasetId}: decision_matrix is invalid`, { path: dsreg.pathForReport(matrixPath), error: errorText(error) })]; }
  const expected = new Set<string>();
  const axes = isObject(matrix) && Array.isArray(matrix.axes) ? matrix.axes : [];
  const includeIds = new Set(isObject(matrix) && Array.isArray(matrix.tabs)
    ? matrix.tabs.flatMap(tab => isObject(tab) && typeof tab.include === 'string' && tab.include ? [tab.include] : []) : []);
  for (const axis of axes) {
    if (!isObject(axis) || typeof axis.id !== 'string' || axis.id.startsWith('with_') || includeIds.has(axis.id) || !Array.isArray(axis.values)) continue;
    for (const value of axis.values) if (isObject(value) && typeof value.code === 'string') expected.add(`${OPTION_COPY_PREFIX}${axis.id}.${value.code}`);
  }
  if (!expected.size) return [];
  const label = dsreg.pathForReport(copyPath);
  if (!fs.existsSync(copyPath)) return [issue('missing_option_copy', `${datasetId}: missing builder copy for ${expected.size} Configure option(s)`, { path: label })];
  let document: unknown;
  try { document = readJson(copyPath); } catch (error) { return [issue('invalid_option_copy', `${datasetId}: builder copy is invalid`, { path: label, error: errorText(error) })]; }
  const records = isObject(document) && isObject(document.records) ? document.records : null;
  if (!records) return [issue('invalid_option_copy', `${datasetId}: builder copy records must be an object`, { path: label })];
  const issues: Dict[] = [];
  for (const key of expected) {
    const entry = records[key];
    if (!isObject(entry) || typeof entry.body !== 'string') issues.push(issue('missing_option_copy', `${datasetId}: missing Configure option description ${key}`, { key, path: label }));
    else if (FORBIDDEN_OPTION_PUNCT.test(entry.body)) issues.push(issue('option_copy_hygiene', `${datasetId}: ${key} uses a forbidden dash or semicolon`, { key, path: label }));
  }
  for (const key of objectKeys(records)) {
    if (key.startsWith(OPTION_COPY_PREFIX) && !expected.has(key)) issues.push(issue('stale_option_copy', `${datasetId}: ${key} does not match any decision_matrix option`, { key, path: label }));
  }
  return issues;
}

export function validateDataset(datasetId: string, registry: dsreg.Registry): Dict[] {
  const ds = dsreg.paths(datasetId, registry);
  const issues: Dict[] = [];
  for (const [label, target] of [['manifest', ds.manifest], ['geometry', ds.glb], ['appearances', ds.appearances]] as const) {
    if (!fs.existsSync(target)) issues.push(issue('missing_input', `${datasetId}: ${label} missing`, { path: dsreg.relToBuilder(target) }));
  }
  if (issues.length) return issues;
  let manifest: unknown;
  try {
    manifest = readJson(ds.manifest);
  } catch (error) {
    return [issue('invalid_manifest', `${datasetId}: manifest is invalid`, { error: errorText(error) })];
  }
  const occurrenceIds: string[] = [];
  if (!isObject(manifest) || !objectKeys(manifest).length) {
    issues.push(issue('empty_manifest', `${datasetId}: manifest has no entries`));
  } else {
    for (const entryId of objectKeys(manifest)) {
      const entry = manifest[entryId];
      const parts = isObject(entry) ? entry.parts : null;
      if (!Array.isArray(parts)) {
        issues.push(issue('manifest_entry', `${datasetId}: ${entryId} has no parts array`));
        continue;
      }
      parts.forEach((part, index) => {
        if (!isObject(part)) {
          issues.push(issue('manifest_part', `${datasetId}: ${entryId}[${index}] is not an object`));
          return;
        }
        const missing = ['occId', 'geomId', 'componentId', 'path', 'comp', 'm', 'c'].filter(name => !isFilled(part[name]));
        if (missing.length) issues.push(issue('manifest_identity', `${datasetId}: ${entryId}[${index}] missing ${missing.join(', ')}`));
        if (isFilled(part.occId)) occurrenceIds.push(storedText(part.occId));
      });
    }
  }
  if (occurrenceIds.length !== new Set(occurrenceIds).size) {
    issues.push(issue('duplicate_occurrence_id', `${datasetId}: occurrence IDs are not unique`));
  }
  const artifacts = new Map<string, string>();
  for (const [name, enabled] of Object.entries(ds.derived)) {
    if (!enabled) continue;
    const target = ds.derivedFile(name);
    if (!fs.existsSync(target)) issues.push(issue('missing_derived', `${datasetId}: ${name} missing`, { path: dsreg.relToBuilder(target) }));
    else artifacts.set(name, target);
  }
  for (const message of refreshDerivedData.validateGenerated(datasetId, { manifestPath: ds.manifest, glbPath: ds.glb, artifacts })) {
    issues.push(issue('derived_mismatch', message));
  }
  if (ds.matrix && fs.existsSync(ds.matrix)) {
    issues.push(...validateOptionCopy(datasetId, ds.matrix, projectFile(dsreg.registryConfig.BUILDER_ROOT, datasetId, ds.row, 'builderCopy')));
  }
  return issues;
}

export function checkAll(): Dict {
  const registry = dsreg.loadRegistry();
  const datasets = dsreg.datasetIds(registry);
  const issues = datasets.flatMap(datasetId => validateDataset(datasetId, registry));
  return { ok: !issues.length, datasets, issues };
}

function renderHuman(report: Dict): string {
  const datasets = report.datasets as string[];
  const lines = ['datasets: ' + (datasets.join(', ') || 'none')];
  if (report.ok) lines.push('DATASET-NATIVE PASS');
  else {
    lines.push('DATASET-NATIVE VIOLATIONS:');
    for (const row of report.issues as Dict[]) lines.push(`  [${storedText(row.code)}] ${storedText(row.message)}`);
  }
  return lines.join('\n');
}

export function main(argv: string[]): number {
  const args = new CliParser('check_dataset_native.ts', 'Validate registered Builder datasets.')
    .option('--json', { action: 'store_true' })
    .parse(takeProjectsOption(argv));
  const report = checkAll();
  process.stdout.write((args.json ? dumps(report, { indent: 2, ensureAscii: false }) : renderHuman(report)) + '\n');
  return report.ok ? 0 : 1;
}

runCli(import.meta.url, main);

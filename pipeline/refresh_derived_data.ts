#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FileSystemError, InputError, NotAnObjectError, OperationError, errorText } from '../server/errors.ts';
import {
  copyWithTimes, createTempFolder, isInside, makeFolders, readText, removeFile, removeTree, replaceFile, resolvePath, samePath, slashRelative,
} from '../server/files.ts';
import { compareCodePoints, isFilled, isObject, jsonEquals, kindOf, show, storedText } from '../server/json_value.ts';
import { trimText } from '../server/text.ts';
import { runtime, strftime } from '../server/runtime.ts';
import { dumps, parse } from '../server/storage_json.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { BomRules, BomRulesError, bomItemsDocument, loadRules, rulesFromBomDocument, rulesPathFor } from './bom_items.ts';
import * as dsreg from './dataset_registry.ts';
import { got, must } from '../server/checked.ts';
import { dataFolder, projectAddress } from '../server/project_files.ts';

type Dict = Record<string, unknown>;

export const BUILDER_ROOT = resolvePath(path.join(import.meta.dirname, '..'));

class RefreshError extends OperationError {}

class RefreshOptions {
  readonly datasets: string[];
  readonly allDatasets: boolean;
  readonly only: string[] | null;
  readonly apply: boolean;
  readonly variantsRoot: string;

  constructor(fields: { datasets: string[]; allDatasets: boolean; only: string[] | null; apply: boolean; variantsRoot: string }) {
    this.datasets = fields.datasets;
    this.allDatasets = fields.allDatasets;
    this.only = fields.only;
    this.apply = fields.apply;
    this.variantsRoot = fields.variantsRoot;
  }
}

export function readJson(target: string): unknown {
  return parse(readText(target));
}

export function writeJson(target: string, data: unknown): void {
  makeFolders(path.dirname(target));
  fs.writeFileSync(target, dumps(data, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
}

export function sha256(target: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex');
}

function asPosix(target: string): string {
  return target.split(path.sep).join('/');
}

export function relToBuilder(target: string): string {
  const named = path.resolve(target), address = projectAddress(resolvePath(target));
  if (address !== null) return address;
  if (isInside(named, BUILDER_ROOT)) return slashRelative(named, BUILDER_ROOT);
  const resolved = resolvePath(target);
  if (isInside(resolved, BUILDER_ROOT)) return slashRelative(resolved, BUILDER_ROOT);
  return asPosix(resolved);
}

export function manifestParts(manifest: unknown): Dict[] {
  if (!isObject(manifest)) throw new RefreshError('manifest root must be an object');
  const parts: Dict[] = [];
  for (const [entryId, entry] of Object.entries(manifest)) {
    const list = isObject(entry) ? entry.parts : null;
    if (!Array.isArray(list)) throw new RefreshError(`manifest entry ${show(entryId)} must contain a parts array`);
    for (const part of list) {
      if (!isObject(part)) throw new RefreshError(`manifest entry ${show(entryId)} contains a non-object part`);
      parts.push(part);
    }
  }
  return parts;
}

export function bomDocument(manifest: unknown, rules: BomRules = new BomRules()): Dict {
  return bomItemsDocument(manifestParts(manifest), rules);
}

function bomRulesFor(manifestPath: string, bomPath: string | null = null): BomRules {
  if (fs.existsSync(rulesPathFor(manifestPath))) return loadRules(manifestPath);
  if (bomPath !== null && fs.existsSync(bomPath)) {
    try {
      return rulesFromBomDocument(readJson(bomPath));
    } catch (error) {
      if (error instanceof InputError || error instanceof FileSystemError) return new BomRules();
      throw error;
    }
  }
  return new BomRules();
}

export function provenanceDocument(datasetId: string, options: {
  manifestPath: string;
  glbPath: string;
  artifacts: Map<string, string>;
  sourcePaths?: Map<string, string> | null;
}): Dict {
  const labels = options.sourcePaths ?? new Map<string, string>();
  const sources: Dict = {
    manifest: { path: relToBuilder(labels.get('manifest') ?? options.manifestPath), sha256: sha256(options.manifestPath) },
    geometry: { path: relToBuilder(labels.get('geometry') ?? options.glbPath), sha256: sha256(options.glbPath) },
  };
  const faceGroupsPath = path.join(path.dirname(options.manifestPath), 'face_groups.json');
  if (fs.existsSync(faceGroupsPath)) {
    sources.faceGroups = { path: relToBuilder(labels.get('faceGroups') ?? faceGroupsPath), sha256: sha256(faceGroupsPath) };
  }
  const generated: Dict = {};
  for (const name of [...options.artifacts.keys()].sort(compareCodePoints)) {
    const target = got(options.artifacts, name);
    if (name !== 'provenance' && fs.existsSync(target)) generated[name] = { file: path.basename(target), sha256: sha256(target) };
  }
  return { schemaVersion: 1, dataset: datasetId, sources, artifacts: generated };
}

export function selectedArtifacts(only: string[] | null, declared: Record<string, boolean>): string[] {
  const enabled = Object.keys(dsreg.DERIVED_FILES).filter(name => declared[name]);
  if (!only || !only.length) return enabled;
  const aliases = new Map<string, string>();
  for (const name of Object.keys(dsreg.DERIVED_FILES)) aliases.set(name, name);
  for (const [name, file] of Object.entries(dsreg.DERIVED_FILES)) aliases.set(file, name);
  const wanted = only.flatMap(value => value.split(',').map(item => trimText(item)).filter(Boolean));
  const unknown = [...new Set(wanted.filter(item => !aliases.has(item)))].sort(compareCodePoints);
  if (unknown.length) throw new RefreshError('unknown artifacts: ' + unknown.join(', '));
  const chosen = new Set(wanted.map(item => aliases.get(item)));
  if ([...chosen].some(name => name !== 'provenance')) chosen.add('provenance');
  return enabled.filter(name => chosen.has(name));
}

export function generateDatasetArtifacts(datasetId: string, options: {
  row: Dict;
  manifestPath: string;
  glbPath: string;
  outputDir: string;
  provenanceArtifactOverrides?: Map<string, string> | null;
  provenanceSourcePaths?: Map<string, string> | null;
}): Map<string, string> {
  if (!fs.existsSync(options.manifestPath)) throw new RefreshError(`${datasetId}: manifest missing`);
  if (!fs.existsSync(options.glbPath)) throw new RefreshError(`${datasetId}: geometry missing`);
  const declared = dsreg.normalizeDerived(options.row.derived);
  const outputs = new Map<string, string>();
  if (declared.bom) {
    const target = path.join(options.outputDir, must(dsreg.DERIVED_FILES.bom, 'BOM file name'));
    writeJson(target, bomDocument(readJson(options.manifestPath), loadRules(options.manifestPath)));
    outputs.set('bom', target);
  }
  if (declared.provenance) {
    const target = path.join(options.outputDir, must(dsreg.DERIVED_FILES.provenance, 'provenance file name'));
    const provenanceArtifacts = new Map(outputs);
    for (const [name, value] of options.provenanceArtifactOverrides ?? []) provenanceArtifacts.set(name, value);
    writeJson(target, provenanceDocument(datasetId, {
      manifestPath: options.manifestPath,
      glbPath: options.glbPath,
      artifacts: provenanceArtifacts,
      sourcePaths: options.provenanceSourcePaths ?? null,
    }));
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

export function validateGenerated(datasetId: string, options: {
  manifestPath: string;
  glbPath: string;
  artifacts: Map<string, string>;
  validateContent?: Set<string> | null;
}): string[] {
  const issues: string[] = [];
  const { manifestPath, glbPath, artifacts } = options;
  const contentNames = options.validateContent ?? new Set(artifacts.keys());
  const bomPath = artifacts.get('bom');
  if (bomPath !== undefined && contentNames.has('bom')) {
    let rules: BomRules | null;
    try {
      rules = bomRulesFor(manifestPath, bomPath);
    } catch (error) {
      if (!(error instanceof BomRulesError)) throw error;
      issues.push(`${datasetId}: BOM rules invalid: ${errorText(error)}`);
      rules = null;
    }
    if (rules !== null) {
      const expected = bomDocument(readJson(manifestPath), rules);
      if (!jsonEquals(readJson(bomPath), expected)) issues.push(`${datasetId}: BOM does not match manifest`);
    }
  }
  const provenancePath = artifacts.get('provenance');
  if (provenancePath !== undefined) {
    const doc = readJson(provenancePath);
    const sources = isObject(doc) ? doc.sources : null;
    if (!isObject(sources)) {
      issues.push(`${datasetId}: provenance sources missing`);
    } else {
      if (recordedHash(sources, 'manifest') !== sha256(manifestPath)) issues.push(`${datasetId}: provenance manifest hash mismatch`);
      if (recordedHash(sources, 'geometry') !== sha256(glbPath)) issues.push(`${datasetId}: provenance geometry hash mismatch`);
      const faceGroupsPath = path.join(path.dirname(manifestPath), 'face_groups.json');
      if (fs.existsSync(faceGroupsPath) && recordedHash(sources, 'faceGroups') !== sha256(faceGroupsPath)) {
        issues.push(`${datasetId}: provenance face-group hash mismatch`);
      }
    }
    const recorded = isObject(doc) ? doc.artifacts : null;
    for (const [name, target] of artifacts) {
      if (name === 'provenance') continue;
      if (!isObject(recorded) || recordedHash(recorded, name) !== sha256(target)) issues.push(`${datasetId}: provenance hash missing for ${name}`);
    }
  }
  return issues;
}

function jsonDiffSummary(livePath: string, generatedPath: string): Dict {
  const present = fs.existsSync(livePath);
  return {
    liveExists: present,
    shaChanged: !present || sha256(livePath) !== sha256(generatedPath),
    sizeDelta: fs.statSync(generatedPath).size - (present ? fs.statSync(livePath).size : 0),
  };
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

function selectedDatasets(options: RefreshOptions, registry: dsreg.Registry): string[] {
  if (options.datasets.length) return options.datasets.map(item => dsreg.resolveDatasetId(item, registry));
  return dsreg.datasetIds(registry);
}

export const refreshHooks = { replace: replaceFile };

interface Prepared { row: Dict; target: string; backup: string | null; staging: string; existed: boolean }

export function applyGenerated(rows: Dict[]): Dict[] {
  const stamp = strftime(runtime().utcNow(), '%Y%m%dT%H%M%SZ');
  const prepared: Prepared[] = [];
  const replaced: Prepared[] = [];
  const backupDir = createTempFolder(os.tmpdir(), 'builder-derived-rollback-');
  try {
    rows.forEach((row, index) => {
      const target = row.targetPath as string;
      const source = row.generated as string;
      makeFolders(path.dirname(target));
      const existed = fs.existsSync(target);
      const backup = existed ? path.join(backupDir, `${String(index).padStart(3, '0')}-${path.basename(target)}`) : null;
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
    } catch (error) {
      for (const item of [...replaced].reverse()) {
        if (item.backup && fs.existsSync(item.backup)) copyWithTimes(item.backup, item.target);
        else if (!item.existed && fs.existsSync(item.target)) removeFile(item.target);
      }
      for (const item of prepared) if (fs.existsSync(item.staging)) removeFile(item.staging);
      throw error;
    }
  } finally {
    removeTree(backupDir, true);
  }
  return prepared.map(item => ({ dataset: item.row.dataset, name: item.row.name, target: item.row.target, backup: null }));
}

function runRefresh(options: RefreshOptions, extra: { registry?: dsreg.Registry | null; keepTemp?: boolean } = {}): Dict {
  const registry = extra.registry ?? dsreg.loadRegistry();
  const datasetNames = selectedDatasets(options, registry);
  const inventory: Dict[] = [];
  const rows: Dict[] = [];
  const report: Dict = { ok: false, mode: options.apply ? 'apply' : 'dry-run', datasets: datasetNames, inventory, rows, applied: [] };
  const workRoot = createTempFolder(os.tmpdir(), 'builder-derived-refresh-');
  try {
    for (const datasetId of datasetNames) {
      const ds = dsreg.paths(datasetId, registry);
      const selected = selectedArtifacts(options.only, ds.derived);
      const provenanceOverrides = new Map<string, string>();
      if (selected.includes('provenance')) {
        for (const [name, declared] of Object.entries(ds.derived)) {
          if (name === 'provenance' || !declared || selected.includes(name)) continue;
          const target = targetFor(ds, name, options.variantsRoot);
          if (!fs.existsSync(target)) throw new RefreshError(`${datasetId}: provenance-only refresh needs live ${name} at ${relToBuilder(target)}`);
          provenanceOverrides.set(name, target);
        }
      }
      const generated = generateDatasetArtifacts(datasetId, {
        row: ds.row,
        manifestPath: ds.manifest,
        glbPath: ds.glb,
        outputDir: path.join(workRoot, datasetId),
        provenanceArtifactOverrides: provenanceOverrides,
      });
      const authoritative = new Map(generated);
      for (const [name, value] of provenanceOverrides) authoritative.set(name, value);
      const issues = validateGenerated(datasetId, {
        manifestPath: ds.manifest, glbPath: ds.glb, artifacts: authoritative, validateContent: new Set(selected),
      });
      if (issues.length) throw new RefreshError(issues.join('; '));
      for (const name of selected) {
        const source = generated.get(name);
        if (source === undefined) throw new RefreshError(`${datasetId}: declared artifact ${name} was not generated`);
        const target = targetFor(ds, name, options.variantsRoot);
        const row: Dict = {
          dataset: datasetId,
          name,
          target: relToBuilder(target),
          targetPath: target,
          generated: source,
          status: 'generated',
          diff: jsonDiffSummary(target, source),
        };
        inventory.push({ dataset: datasetId, name, target: row.target });
        rows.push(row);
      }
    }
    if (options.apply) report.applied = applyGenerated(rows);
    report.ok = true;
    return report;
  } finally {
    if (extra.keepTemp) report.tempRoot = workRoot;
    else removeTree(workRoot, true);
  }
}

function printReport(report: Dict): void {
  const lines = ['=== DERIVED DATA REFRESH ===', `mode: ${storedText(report.mode)}`];
  const datasets = (report.datasets as string[] | undefined) ?? [];
  lines.push('datasets: ' + (datasets.join(', ') || 'none'));
  for (const row of (report.rows as Dict[] | undefined) ?? []) {
    const diff = row.diff as Dict;
    lines.push(`  - ${storedText(row.dataset)}/${storedText(row.name)}: shaChanged=${storedText(diff.shaChanged)} sizeDelta=${storedText(diff.sizeDelta)}`);
  }
  process.stdout.write(lines.join('\n') + '\n');
}

export function main(argv: string[]): number {
  const parser = new CliParser('refresh_derived_data.ts', 'Regenerate generic Builder derived data.');
  parser.option('--dataset', { action: 'append', dest: 'datasets' });
  parser.option('--all', { action: 'store_true', dest: 'all_datasets' });
  parser.option('--only', { action: 'append', default: null });
  parser.option('--apply', { action: 'store_true' });
  const args = parser.parse(argv);
  try {
    const only = args.only as string[] | null;
    const report = runRefresh(new RefreshOptions({
      datasets: (args.datasets as string[] | null) ?? [],
      allDatasets: Boolean(args.all_datasets),
      only: only && only.length ? only : null,
      apply: Boolean(args.apply),
      variantsRoot: dataFolder(BUILDER_ROOT),
    }));
    printReport(report);
    return 0;
  } catch (error) {
    process.stdout.write(`ERROR: ${errorText(error)}\n`);
    return 2;
  }
}

runCli(import.meta.url, main);

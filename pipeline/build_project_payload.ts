import fs from 'node:fs';
import path from 'node:path';
import * as dsreg from './dataset_registry.ts';
import { projectSequenceDoc } from './builder_sequence_projection.ts';
import { compareCodePoints } from '../server/json_value.ts';
import { toFixedHalfEven } from '../server/rounding.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { isFile, resolvePath, slashRelative } from '../server/files.ts';
import { dumps, objectKeys, parse } from '../server/storage_json.ts';
import { PROJECT_FILE_KINDS, areaFolderRel, folderName, projectFile, spec } from '../server/project_files.ts';

export const ROOT = resolvePath(path.join(import.meta.dirname, '..'));
export const PAYLOAD_NAME = folderName('payload');
export const PAYLOAD_FORMAT = 'monolith-project-payload-v1';

export interface PayloadRow { path: string; bytes: number }
interface PayloadDocument { format: string; dataset: string; bytes: number; probe: string[]; assets: PayloadRow[] }

function rel(target: string): string {
  return slashRelative(resolvePath(target), ROOT);
}

export function sortPayloadRows(rows: PayloadRow[]): PayloadRow[] {
  return [...rows].sort((a, b) => (b.bytes - a.bytes) || compareCodePoints(a.path, b.path));
}

function payloadAssets(datasetId: string, registry: dsreg.Registry): string[] {
  const paths = dsreg.paths(datasetId, registry);
  const row = registry.datasets[datasetId] as Record<string, unknown>;
  const candidates: (string | null)[] = [];
  for (const kind of PROJECT_FILE_KINDS) {
    if (spec(kind).payload) candidates.push(spec(kind).place.in === 'area' ? projectFile(ROOT, datasetId, row, kind) : dsreg.datasetFile(paths, kind));
  }
  const seen = new Set<string>();
  const assets: string[] = [];
  for (const candidate of candidates) {
    if (candidate === null || !isFile(candidate)) continue;
    const key = rel(candidate);
    if (seen.has(key)) continue;
    seen.add(key);
    assets.push(candidate);
  }
  return assets;
}

function deployedBytes(target: string): number {
  if (path.basename(path.dirname(target)) === path.basename(areaFolderRel('sequence'))) {
    const document = projectSequenceDoc(parse(fs.readFileSync(target, 'utf8').replace(/\r\n?/g, '\n')));
    return Buffer.byteLength(dumps(document, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
  }
  return fs.statSync(target).size;
}

function payloadDocument(datasetId: string, registry: dsreg.Registry): PayloadDocument {
  const paths = dsreg.paths(datasetId, registry);
  const rows = payloadAssets(datasetId, registry).map(item => ({ path: rel(item), bytes: deployedBytes(item) }));
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  const glb = fs.existsSync(paths.glb) ? rel(paths.glb) : '';
  return { format: PAYLOAD_FORMAT, dataset: datasetId, bytes: total, probe: glb ? [glb] : [], assets: sortPayloadRows(rows) };
}

function writePayload(datasetId: string, registry: dsreg.Registry, check: boolean): [string, boolean] {
  const target = path.join(dsreg.paths(datasetId, registry).root, PAYLOAD_NAME);
  const text = dumps(payloadDocument(datasetId, registry), { indent: 2, ensureAscii: false }) + '\n';
  const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8').replace(/\r\n?/g, '\n') : '';
  if (current === text) return [rel(target), false];
  if (!check) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, text, 'utf8');
  }
  return [rel(target), true];
}

export function main(argv: string[]): number {
  const parser = new CliParser('build_project_payload.ts', 'Write the per-project download-size sidecar the Builder reads before loading.');
  parser.option('--dataset', { action: 'append', help: 'dataset id (repeatable); default every dataset' });
  parser.option('--check', { action: 'store_true', help: 'report staleness without writing' });
  const args = parser.parse(argv);
  const registry = dsreg.loadRegistry();
  const requested = args.dataset as string[];
  const ids = requested.length ? requested : objectKeys(registry.datasets);
  let stale = 0;
  for (const datasetId of ids) {
    if (!Object.prototype.hasOwnProperty.call(registry.datasets, datasetId)) {
      process.stderr.write(`unknown dataset: ${datasetId}\n`);
      return 2;
    }
    const [relative, changed] = writePayload(datasetId, registry, Boolean(args.check));
    const document = payloadDocument(datasetId, registry);
    const mb = toFixedHalfEven(document.bytes / (1024 * 1024), 2).padStart(8);
    const state = changed ? (args.check ? 'stale' : 'written') : 'current';
    process.stdout.write(`${datasetId.padEnd(16)} ${mb} MB  ${state.padEnd(8)} ${relative}\n`);
    stale += changed ? 1 : 0;
  }
  if (args.check && stale) {
    process.stderr.write(`${stale} payload sidecar(s) out of date - run pipeline/build_project_payload.ts\n`);
    return 1;
  }
  return 0;
}

runCli(import.meta.url, main);

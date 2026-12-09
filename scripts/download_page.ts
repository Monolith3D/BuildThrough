import fs from 'node:fs';
import path from 'node:path';
import { DOWNLOAD_PAGE_FORMAT } from '../core/download-page.ts';
import type { DownloadPage } from '../core/download-page.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { PROJECT_DOCUMENT, folderFile } from '../server/project_files.ts';
import { dumps } from '../server/storage_json.ts';

type Row = Record<string, unknown>;
const isRecord = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
const bare = (id: unknown): string => String(id ?? '').replace(/^occ\|/, '').trim();

export interface PageSource { project: string; label: string; intro?: string; matrix: unknown; bom: unknown; partNames?: unknown; sequence?: unknown }
export interface PageReport { lines: number; occurrences: number }

export function configuredPage(source: PageSource): { page: DownloadPage; report: PageReport } {
  const { matrix, bom } = source;
  if (!isRecord(matrix) || !Array.isArray(matrix['rows']) || !isRecord(bom) || !Array.isArray(bom['data']) || !isRecord(bom['occurrences']))
    throw new Error(`${source.project}: a page needs a decision tree and a bill of materials that maps occurrences to items`);
  const rules = isRecord(bom['rules']) ? bom['rules'] : {}, categories = isRecord(rules['categories']) ? rules['categories'] : {};
  const data = (bom['data'] as Row[]).map(({ mergedFrom: _merged, url: _url, external_links: _links, fileLabel: _file, ...row }) => row);
  const items = new Set(data.flatMap(row => [row['componentId'], row['geomId']]).filter(Boolean).map(String));
  const sequence = isRecord(source.sequence) && isRecord(source.sequence['seq']) ? source.sequence['seq'] : source.sequence;
  const groups = isRecord(sequence) && Array.isArray(sequence['groups']) ? sequence['groups'] as Row[] : [];
  const excluded = new Set(groups.filter(group => group['bomExclude'] === true).flatMap(group => Array.isArray(group['members']) ? group['members'].map(bare) : []));
  const occurrences = Object.fromEntries(Object.entries(bom['occurrences']).filter(([id, ref]) => isRecord(ref) && items.has(String(ref['item'])) && !excluded.has(bare(id))));
  const { note: _note, _rev: _revision, source: _source, ...tree } = matrix;
  const rows = (matrix['rows'] as Row[]).map(({ id, section, kind, optAxis, optCode, when, cells, occurrences: held }) => ({
    id, section, kind, ...(optAxis === undefined ? {} : { optAxis, optCode }), ...(when === undefined ? {} : { when }), cells,
    ...(Array.isArray(held) ? { occurrences: held.filter(occurrence => Object.prototype.hasOwnProperty.call(occurrences, bare(occurrence))) } : {}),
  }));
  const sections = Array.isArray(matrix['sections']) ? (matrix['sections'] as Row[]).map(section => ({ id: section['id'], label: section['id'] })) : undefined;
  const table = isRecord(source.partNames) ? source.partNames : null;
  const unlinked = (value: unknown): unknown => isRecord(value) ? Object.fromEntries(Object.entries(value).map(([name, entry]) => {
    if (!isRecord(entry)) return [name, entry];
    const { file: _file, fileLabel: _label, ...rest } = entry;
    return [name, rest];
  })) : value;
  const partNames = table ? { ...table, ordering: unlinked(table['ordering']) } : undefined;
  const supplies = rules['supplies'];
  const page: DownloadPage = {
    format: DOWNLOAD_PAGE_FORMAT, project: source.project, label: source.label, ...(source.intro ? { intro: source.intro } : {}),
    configure: {
      matrix: { ...tree, rows, ...(sections ? { sections } : {}) },
      bom: { schemaVersion: bom['schemaVersion'], data, occurrences, rules: { categories: { default: categories['default'], order: categories['order'] }, ...(supplies === undefined ? {} : { supplies }) } },
      ...(partNames ? { partNames } : {}),
    },
  };
  return { page, report: { lines: data.length, occurrences: Object.keys(occurrences).length } };
}

export function writeProjectPage(folder: string, out: string, intro?: string): { file: string; project: string; report: PageReport } {
  const document = readJson(path.join(folder, PROJECT_DOCUMENT)) as { id?: string; registry?: Row };
  const registry = document.registry ?? {}, project = String(registry['project'] ?? document.id ?? path.basename(folder));
  const at = (kind: Parameters<typeof folderFile>[0]): string => path.join(folder, folderFile(kind) as string);
  const optional = (file: string): unknown => fs.existsSync(file) ? readJson(file) : undefined;
  const { page, report } = configuredPage({
    project, label: String(registry['projectLabel'] ?? registry['label'] ?? project), ...(intro ? { intro } : {}),
    matrix: readJson(at('decisionTree')), bom: readJson(at('bom')),
    partNames: optional(at('partNames')), sequence: optional(at('sequence')),
  });
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `${project}.json`);
  fs.writeFileSync(file, dumps(page, { ensureAscii: false }) + '\n');
  return { file, project, report };
}

export function main(argv: string[]): number {
  const parser = new CliParser('download_page.ts', 'Write the page document of a project offered with no 3D model.');
  parser.positional('folder');
  parser.option('--out', { required: true, help: 'the pages folder the document is written to' });
  parser.option('--intro', { help: 'the sentence under the page title' });
  const args = parser.parse(argv);
  const { file, report } = writeProjectPage(path.resolve(String(args.folder)), path.resolve(String(args.out)), args.intro ? String(args.intro) : undefined);
  process.stdout.write(`${file}: ${report.lines} lines over ${report.occurrences} occurrences, no model and no file link\n`);
  return 0;
}

runCli(import.meta.url, main);

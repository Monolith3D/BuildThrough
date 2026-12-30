import { libraryKey, partAliases, partKeys, partNameKey } from '../core/library-parts.ts'
import { BomRules, displayName, instanceBaseName } from '../pipeline/bom_items.ts'
import { manifestParts } from '../server/json_value.ts'
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DOWNLOAD_PAGE_FORMAT, type DownloadPage } from '../core/download-page.ts';
import { duplicateParts } from '../core/matrix-selection-domain.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { PROJECT_DOCUMENT, folderFile } from '../server/project_files.ts';
import { dumps } from '../server/storage_json.ts';

type Row = Record<string, unknown>;
type Config = Record<string, string>;
const isRecord = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
const bare = (id: unknown): string => String(id ?? '').replace(/^occ\|/, '').trim();
const ROOT = path.resolve(import.meta.dirname, '..');

export type WithheldOptions = Record<string, string[]>;
export interface Withholding { matrix: Row; scene: Row; occurrences: Set<string> }
export interface PageSource {
  project: string;
  label: string;
  intro?: string;
  matrix: unknown;
  bom: unknown;
  partNames?: unknown
  manifest?: unknown
  copy?: unknown;
  withholding?: Withholding;
  partNameKey?: (name: string) => string;
}
export interface PageOptions { intro?: string; withheld?: WithheldOptions }
export interface PageReport { lines: number; occurrences: number }
interface Selection {
  matrixBuildConfigs: (matrix: unknown) => Config[];
  selectedMatrixRows: (matrix: unknown, config: Config) => Row[];
  partsLeftOut: (matrix: unknown, config: Config) => Set<string>;
  partNameKey: (name: string) => string;
}

async function coreSelection(): Promise<Selection> {
  const load = (name: string): Promise<Row> => import(pathToFileURL(path.join(ROOT, 'core', name)).href) as Promise<Row>;
  const [lanes, selection, names] = await Promise.all([load('build-lanes.js'), load('matrix-selection-domain.js'), load('part-names.js')]);
  return {
    matrixBuildConfigs: lanes['matrixBuildConfigs'] as Selection['matrixBuildConfigs'], selectedMatrixRows: selection['selectedMatrixRows'] as Selection['selectedMatrixRows'],
    partsLeftOut: selection['partsLeftOut'] as Selection['partsLeftOut'], partNameKey: names['partNameKey'] as Selection['partNameKey'],
  };
}

const isWithheld = (withheld: WithheldOptions, field: unknown, code: unknown): boolean => (withheld[String(field)] ?? []).includes(String(code));
const allowed = (row: Row, withheld: WithheldOptions): Row | null => {
  if (!isRecord(row['when'])) return row;
  const when = Object.fromEntries(Object.entries(row['when']).map(([field, codes]) => [field, (codes as string[]).filter(code => !isWithheld(withheld, field, code))]));
  return Object.values(when).every(codes => codes.length) ? { ...row, when } : null;
};
const allAllowed = (rows: unknown, withheld: WithheldOptions): Row[] => (rows as Row[]).map(row => allowed(row, withheld)).filter(row => row !== null);

export async function withholdOptions(project: string, matrix: Row, withheld: WithheldOptions): Promise<Withholding> {
  const { matrixBuildConfigs, selectedMatrixRows, partsLeftOut } = await coreSelection();
  const axes = Array.isArray(matrix['axes']) ? matrix['axes'] as Row[] : [];
  const refuse = (why: string): never => { throw new Error(`${project}: withheld options ${why}`); };
  for (const [field, codes] of Object.entries(withheld)) {
    const axis = axes.find(item => item['id'] === field);
    if (!axis) refuse(`name ${field}, which the decision tree does not ask`);
    const values = (axis?.['values'] ?? []) as Row[];
    for (const code of codes) if (!values.some(value => value['code'] === code)) refuse(`name ${field}.${code}, which ${field} does not offer`);
    if (values.every(value => codes.includes(String(value['code'])))) refuse(`leave ${field} with no value to choose`);
  }
  const out = (field: unknown, code: unknown): boolean => isWithheld(withheld, field, code);
  const kept = axes.map(axis => {
    const codes = withheld[String(axis['id'])];
    if (!codes) return axis;
    const values = (axis['values'] as Row[]).filter(value => !codes.includes(String(value['code'])));
    return { ...axis, values: values.some(value => value['default'] === true) ? values : values.map((value, at) => at ? value : { ...value, default: true }) };
  });
  const when = (row: Row): Row => allowed(row, withheld) ?? refuse(`leave ${String(row['id'])} with no value it allows`);
  const options = allAllowed(matrix['rows'], withheld).filter(row => !(row['kind'] === 'option' && out(row['optAxis'], row['optCode'])));
  const sizes = (matrix['dimensions'] as Row[] | undefined)?.map(size => size['bounds'] ? { ...when(size), bounds: allAllowed(size['bounds'], withheld) } : when(size));
  const tree = { ...matrix, axes: kept, rows: options, ...(sizes ? { dimensions: sizes } : {}) };
  const configs = matrixBuildConfigs(tree);
  if (!configs.length) refuse('leave no build to choose');
  const selected = new Set<unknown>(), excluded = new Map<string, number>();
  for (const config of configs) {
    for (const row of selectedMatrixRows(tree, config)) selected.add(row);
    for (const id of partsLeftOut(tree, config)) excluded.set(id, (excluded.get(id) ?? 0) + 1);
  }
  const never = new Set([...excluded].filter(([, count]) => count === configs.length).map(([id]) => bare(id)));
  const cells = (row: Row): Row => isRecord(row['cells']) ? {
    ...row, cells: Object.fromEntries(Object.entries(row['cells']).map(([field, marks]) =>
      [field, Object.fromEntries(Object.entries(marks as Row).filter(([code]) => !out(field, code)))]))
  } : row;
  const barred = (row: Row): Row => {
    const left = cells(row);
    for (const [field, marks] of Object.entries((row['cells'] ?? {}) as Record<string, Row>)) {
      const needed = Object.keys(marks).filter(code => marks[code] === 'need');
      if (needed.length && needed.every(code => out(field, code))) (left['cells'] as Row)[field] = Object.fromEntries((kept.find(axis => axis['id'] === field)?.['values'] as Row[]).map(value => [value['code'], 'out']));
    }
    return left;
  };
  return { matrix: { ...tree, rows: options.filter(row => row['kind'] === 'option' || selected.has(row)).map(cells) }, scene: { ...tree, rows: options.map(barred) }, occurrences: never };
}

export async function withholdFromProject(folder: string, project: string, withheld: WithheldOptions, to: string): Promise<string> {
  const { scene } = await withholdOptions(project, readJson(path.join(folder, folderFile('decisionTree') as string)) as Row, withheld);
  fs.rmSync(to, { recursive: true, force: true });
  await fs.promises.cp(folder, to, { recursive: true, dereference: true });
  const write = (kind: Parameters<typeof folderFile>[0], document: unknown): void => fs.writeFileSync(path.join(to, folderFile(kind) as string), dumps(document, { indent: 2, ensureAscii: false }) + '\n');
  write('decisionTree', scene);
  const primer = path.join(to, folderFile('primer') as string);
  if (fs.existsSync(primer)) {
    const document = readJson(primer) as Row;
    write('primer', { ...document, ...(document['glance'] ? { glance: allAllowed(document['glance'], withheld) } : {}), sections: (document['sections'] as Row[]).map(section => ({ ...section, items: allAllowed(section['items'], withheld) })).filter(section => section.items.length) });
  }
  const copy = path.join(to, folderFile('builderCopy') as string);
  if (!fs.existsSync(copy)) return to;
  const document = readJson(copy) as Row, gone = new Set(Object.entries(withheld).flatMap(([field, codes]) => codes.map(code => `config.option.${field}.${code}`)));
  if (isRecord(document['records'])) write('builderCopy', { ...document, records: Object.fromEntries(Object.entries(document['records']).filter(([id]) => !gone.has(id))) });
  return to;
}

function sizedOnPage({ at, bought, lengths, sheets, cuts, supplies }: Row, parts: ReadonlySet<string>, asked: ReadonlySet<string>) {
  const kept = (section: unknown, names: ReadonlySet<string>): Row => Object.fromEntries(Object.entries((section ?? {}) as Row).filter(([name, entry]) => names.has(name) && (section !== lengths || asked.has(String((entry as Row)['supply'])))));
  return { at, bought: kept(bought, parts), lengths: kept(lengths, parts), sheets: kept(sheets, parts), cuts: kept(cuts, parts), supplies: kept(supplies, asked) };
}

export function configuredPage(source: PageSource): { page: DownloadPage; report: PageReport } {
  const { bom, withholding } = source, matrix = withholding ? withholding.matrix : source.matrix;
  if (!isRecord(matrix) || !Array.isArray(matrix['rows']) || !isRecord(bom) || !Array.isArray(bom['data']) || !isRecord(bom['occurrences']))
    throw new Error(`${source.project}: a page needs a decision tree and a bill of materials that maps occurrences to items`);
  const gone = withholding?.occurrences ?? new Set<string>();
  const sourceOccurrences = Object.entries(bom['occurrences']);
  const reached = new Set(sourceOccurrences.filter(([id]) => !gone.has(bare(id))).map(([, ref]) => isRecord(ref) ? String(ref['item']) : ''));
  const lost = new Set(sourceOccurrences.filter(([id]) => gone.has(bare(id))).map(([, ref]) => isRecord(ref) ? String(ref['item']) : '').filter(item => !reached.has(item)));
  const rules = isRecord(bom['rules']) ? bom['rules'] : {};
  const categories = isRecord(rules['categories']) ? rules['categories'] : {};
  const data = (bom['data'] as Row[]).filter(row => !lost.has(String(row['componentId'])) && !lost.has(String(row['geomId'])))
    .map(({ mergedFrom: _merged, url: _url, external_links: _links, fileLabel: _file, ...row }) => row);
  const manifest = manifestParts(source.manifest)
  const keys = partKeys(manifest)
  const references = new Map(sourceOccurrences.map(([occ, ref]) => [bare(occ), isRecord(ref) ? String(ref['item']) : '']))
  const listed = manifest.filter(part => {
    const id = String(part.libraryId ?? '').trim()
    return id && references.get(bare(part.occId)) === libraryKey(id)
  })
  const kept = listed.filter(part => !gone.has(bare(part.occId)))
  const visible = partKeys(kept)
  if (gone.size && kept.length) {
    const naming = new BomRules({ aliases: isRecord(rules['aliases']) ? rules['aliases'] as Record<string, string> : {} })
    const labels = new Map<string, Set<string>>(), hidden = new Map<string, Set<string>>()
    for (const part of listed) {
      const label = displayName(String(part.comp || '') || instanceBaseName(part.name), naming)
      if (!label) continue
      const group = gone.has(bare(part.occId)) ? hidden : labels
      const id = libraryKey(String(part.libraryId).trim()), names = group.get(id) ?? new Set<string>()
      names.add(label)
      group.set(id, names)
    }
    for (const row of data) {
      const id = String(row['componentId'] ?? ''), name = String(row['name'] ?? '')
      const choices = labels.get(id)
      if (choices?.size && !choices.has(name) && hidden.get(id)?.has(name)) row['name'] = choices.values().next().value
    }
  }
  const items = new Set(data.flatMap(row => [row['componentId'], row['geomId']]).filter(Boolean).map(String));
  const twice = duplicateParts(matrix);
  const occurrences = Object.fromEntries(sourceOccurrences.filter(([id, ref]) => isRecord(ref) && items.has(String(ref['item'])) && !twice.has(bare(id)) && !gone.has(bare(id))));
  const { note: _note, _rev: _revision, source: _source, ...tree } = matrix;
  const rows = (matrix['rows'] as Row[]).map(({ id, section, kind, optAxis, optCode, when, cells, occurrences: held, smartObjects }) => ({
    id, section, kind, ...(optAxis === undefined ? {} : { optAxis, optCode }), ...(when === undefined ? {} : { when }), cells,
    ...(Array.isArray(held) ? { occurrences: held.filter(occurrence => Object.prototype.hasOwnProperty.call(occurrences, bare(occurrence))) } : {}),
    ...(Array.isArray(smartObjects) ? { smartObjects: smartObjects.filter(name => String(name).startsWith('supply|') && !gone.has(String(name))) } : {}),
  }));
  const sections = Array.isArray(matrix['sections']) ? (matrix['sections'] as Row[]).map(section => ({ id: section['id'], label: section['id'] })) : undefined;
  const table = isRecord(source.partNames) ? source.partNames : null;
  const key = source.partNameKey ?? partNameKey
  const supplies = (rules['supplies'] as Row[] | undefined)?.filter(supply => !gone.has('supply|' + String(supply['name'])));
  const [parts, asked] = [data, supplies ?? []].map(list => new Set(list.map(row => String(row['name'] ?? '').trim()).filter(Boolean))) as [Set<string>, Set<string>];
  const raw = new Set(asked)
  for (const row of data) {
    const id = String(row['componentId'] ?? '')
    if (!id.startsWith('part:') || id.includes('@')) raw.add(String(row['name'] ?? '').trim())
  }
  const named = new Set([...raw].map(key))
  for (const id of items) if (id.startsWith('part:')) named.add(id)
  const sized = isRecord(rules['sized']) ? sizedOnPage(rules['sized'], parts, asked) : null;
  const bought = Object.values(sized?.bought ?? {}).flatMap(rule => {
    if (!isRecord(rule) || typeof rule['name'] !== 'string' || !rule['name'].includes('{mm}')) return [];
    const pieces = rule['name'].split('{mm}').map(piece => piece.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    return [new RegExp('^' + pieces.join('\\d+(?:\\.\\d+)?') + '$')];
  });
  const lengths = new Set<string>()
  const aliases = new Map<string, string[]>()
  for (const row of data) {
    const id = String(row['componentId'] ?? '')
    if (!id.startsWith('part:')) continue
    const label = String(row['name'] ?? '')
    if (sized && Object.hasOwn(sized.bought, label)) lengths.add(id)
    if (id.includes('@')) continue
    const names = partAliases(keys, id, key(label)).filter(name =>
      !keys.owners.has(name) || visible.owners.get(name) === id)
    aliases.set(id, names)
    for (const name of names) named.add(name)
  }
  const sizedId = (name: string): boolean => {
    const split = name.lastIndexOf('@')
    return split > 0 && lengths.has(name.slice(0, split)) && /^\d+(?:\.\d+)?$/.test(name.slice(split + 1))
  }
  const keep = (value: unknown, exact = false): unknown => isRecord(value) ? Object.fromEntries(Object.entries(value).filter(([name]) =>
    named.has(name) || sizedId(name) || (exact && raw.has(name)) || bought.some(pattern => pattern.test(name)))) : value
  const unlinked = (value: unknown): unknown => isRecord(value) ? Object.fromEntries(Object.entries(value).map(([name, entry]) => {
    if (!isRecord(entry)) return [name, entry];
    const { file: _file, fileLabel: _label, ...rest } = entry;
    return [name, rest];
  })) : value;
  const partNames = table ? { ...table, ...(aliases.size ? { libraryAliases: Object.fromEntries(aliases) } : {}),
    ...(isRecord(table['names']) ? { names: keep(table['names']) } : {}), ...(isRecord(table['callouts']) ? { callouts: keep(table['callouts'], true) } : {}), ...(isRecord(table['texts']) ? { texts: keep(table['texts']) } : {}), ordering: unlinked(keep(table['ordering'])) } : undefined
  const offered = new Set((Array.isArray(matrix['axes']) ? matrix['axes'] as Row[] : []).flatMap(axis =>
    (Array.isArray(axis['values']) ? axis['values'] as Row[] : []).map(value => `config.option.${String(axis['id'])}.${String(value['code'])}`)));
  const records = isRecord(source.copy) && isRecord(source.copy['records']) ? Object.entries(source.copy['records']).filter(([id]) => offered.has(id)) : [];
  const page: DownloadPage = {
    format: DOWNLOAD_PAGE_FORMAT, project: source.project, label: source.label, ...(source.intro ? { intro: source.intro } : {}),
    configure: {
      matrix: { ...tree, rows, ...(sections ? { sections } : {}) },
      bom: { schemaVersion: bom['schemaVersion'], data, occurrences, rules: { categories: { default: categories['default'], order: categories['order'] }, ...(supplies === undefined ? {} : { supplies }), ...(sized ? { sized } : {}) } },
      ...(partNames ? { partNames } : {}), ...(records.length ? { copy: { version: 1, _rev: 0, records: Object.fromEntries(records) } } : {}),
    },
  };
  return { page, report: { lines: data.length, occurrences: Object.keys(occurrences).length } };
}

export async function writeProjectPage(folder: string, out: string, options: PageOptions = {}): Promise<{ file: string; project: string; report: PageReport }> {
  const { intro, withheld } = options;
  const document = readJson(path.join(folder, PROJECT_DOCUMENT)) as { id?: string; registry?: Row };
  const registry = document.registry ?? {};
  const project = String(document.id ?? path.basename(folder));
  const at = (kind: Parameters<typeof folderFile>[0]): string => path.join(folder, folderFile(kind) as string);
  const optional = (file: string): unknown => fs.existsSync(file) ? readJson(file) : undefined;
  const matrix = readJson(at('decisionTree'));
  const withholding = withheld && Object.keys(withheld).length && isRecord(matrix) && Array.isArray(matrix['rows']) ? await withholdOptions(project, matrix, withheld) : null;
  const { page, report } = configuredPage({
    project, label: String(registry['label'] ?? project), ...(intro ? { intro } : {}),
    matrix, bom: readJson(at('bom')), manifest: optional(at('manifest')), partNames: optional(at('partNames')), copy: optional(at('builderCopy')),
    ...(withholding ? { withholding } : {}), partNameKey: (await coreSelection()).partNameKey,
  });
  fs.mkdirSync(out, { recursive: true });
  const file = path.join(out, `${project}.json`);
  for (const key of ['slug', 'previousSlugs']) if (Object.hasOwn(registry, key)) Object.assign(page, { [key]: registry[key] });
  fs.writeFileSync(file, dumps(page, { ensureAscii: false }) + '\n');
  return { file, project, report };
}

export async function main(argv: string[]): Promise<number> {
  const args = new CliParser('download_page.ts', 'Write the page document of a project offered with no 3D model.')
    .positional('folder').option('--out', { required: true, help: 'the pages folder the document is written to' })
    .option('--intro', { help: 'the sentence under the page title' }).parse(argv);
  const { file, report } = await writeProjectPage(path.resolve(String(args.folder)), path.resolve(String(args.out)), args.intro ? { intro: String(args.intro) } : {});
  process.stdout.write(`${file}: ${report.lines} lines over ${report.occurrences} occurrences, no model and no file link\n`);
  return 0;
}

runCli(import.meta.url, main);

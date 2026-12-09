import fs from 'node:fs';

export type Digests = ReadonlyMap<string, string>;
export type PathMap = readonly (readonly [string, string])[];

export interface FileComparison {
  same: number;
  changed: [string, string][];
  gone: [string, string][];
  added: string[];
  unused: [string, string][];
  collisions: [string, string, string][];
}

const cleanPath = (value: unknown): value is string => typeof value === 'string' && !/[\\:]/.test(value)
  && value.split('/').every(part => part !== '' && part !== '.' && part !== '..');

export function parsePathMap(value: unknown, normalize: (file: string) => string = file => file): PathMap {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('A path map is a JSON object of old paths to new paths');
  const entries: [string, string][] = [];
  for (const [from, to] of Object.entries(value)) {
    if (!cleanPath(from) || !cleanPath(to)) throw new Error(`Path map entry ${JSON.stringify(from)}: both paths must be relative, with forward slashes and no trailing slash`);
    const entry: [string, string] = [normalize(from), normalize(to)];
    if (entry[0] === entry[1]) continue;
    if (entries.some(([known]) => known === entry[0])) throw new Error(`Path map moves ${entry[0]} twice`);
    entries.push(entry);
  }
  return entries.sort(([a], [b]) => b.length - a.length || (a < b ? -1 : 1));
}

export function readPathMap(file: string | null | undefined, normalize?: (file: string) => string): PathMap {
  return file ? parsePathMap(JSON.parse(fs.readFileSync(file, 'utf8')), normalize) : [];
}

export function mapPath(map: PathMap, file: string): [string, number] {
  const at = map.findIndex(([from]) => file === from || file.startsWith(from + '/'));
  const entry = map[at];
  return entry ? [entry[1] + file.slice(entry[0].length), at] : [file, -1];
}

export function compareFileSets(before: Digests, after: Digests, map: PathMap): FileComparison {
  const result: FileComparison = { same: 0, changed: [], gone: [], added: [], unused: [], collisions: [] };
  const landed = new Map<string, string>(), used = new Set<number>();
  for (const file of [...before.keys()].sort()) {
    const [to, entry] = mapPath(map, file);
    used.add(entry);
    const first = landed.get(to);
    if (first !== undefined) { result.collisions.push([first, file, to]); continue; }
    landed.set(to, file);
    const digest = after.get(to);
    if (digest === undefined) result.gone.push([file, to]);
    else if (digest === before.get(file)) result.same++;
    else result.changed.push([file, to]);
  }
  result.added = [...after.keys()].filter(file => !landed.has(file)).sort();
  result.unused = map.filter((_, at) => !used.has(at)).map(([from, to]) => [from, to]);
  return result;
}

export function report(result: FileComparison, kindOf: (before: string, after: string) => string, required: ReadonlySet<string>, print: (line: string) => void = console.log): boolean {
  const moved = (from: string, to: string): string => from === to ? from : `${from} -> ${to}`;
  for (const [first, second, to] of result.collisions) print(`Path map collision: ${first} and ${second} both land on ${to}`);
  for (const [from, to] of result.unused) print(`Unused path map entry: ${from} -> ${to}`);
  for (const [from, to] of result.gone) print(`Only before: ${from}${from === to ? '' : ` (mapped to ${to})`}`);
  for (const file of result.added) print(`Only after: ${file}`);
  const kinds = new Map<string, string[]>();
  for (const [from, to] of result.changed) {
    const kind = kindOf(from, to);
    kinds.set(kind, [...(kinds.get(kind) ?? []), moved(from, to)]);
  }
  let failed = result.collisions.length + result.unused.length + result.gone.length + result.added.length > 0;
  for (const [kind, files] of [...kinds].sort(([a], [b]) => a < b ? -1 : 1)) {
    const fails = required.has(kind);
    failed ||= fails;
    print(`${kind} differences (${files.length})${fails ? ', must be identical' : ''}:`);
    for (const file of files) print(`  ${file}`);
  }
  return failed;
}

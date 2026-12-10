import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { isInside, samePath } from '../server/files.ts';
import { BUILDER_FILES, PROJECT_DOCUMENT, configureProjects, projectAddress, projectsRoots } from '../server/project_files.ts';
import { releasedProjectFolders } from './site.ts';

function runnerList(source: string, name: string): string[] {
  const found = new RegExp(`^const ${name} = \\[([^\\]]*)\\];`, 'm').exec(source);
  const items = found?.[1]?.split(',').map(item => item.trim()).filter(Boolean) ?? [];
  if (!found || !items.length || !items.every(item => /^'[^'\\]*'$/.test(item))) {
    throw new AffectedError(`${RUNNER} does not declare ${name} as a list of quoted strings`);
  }
  return items.map(item => item.slice(1, -1));
}

export function jsTestFiles(root: string): string[] {
  const source = fs.readFileSync(path.join(root, RUNNER), 'utf8');
  const suffixes = runnerList(source, 'TEST_SUFFIXES');
  const files: string[] = [];
  for (const dir of runnerList(source, 'TEST_DIRS')) {
    const abs = path.join(root, dir);
    if (!fs.existsSync(abs)) continue;
    for (const name of fs.readdirSync(abs).filter(x => suffixes.some(suffix => x.endsWith(suffix))).sort()) {
      files.push(dir + '/' + name);
    }
  }
  return files;
}

export const FOUNDATION = [
  '.github/**',
  'scripts/ci/**',
  'package.json',
  'pnpm-lock.yaml',
  'tsconfig*.json',
  'eslint.config.js',
  'scripts/run_js_tests.ts',
  'scripts/check.ts',
  'scripts/affected.ts',
  'scripts/cache-step-kernel.ts',
  'requirements*.txt',
];
const RUNNER = 'scripts/run_js_tests.ts';

const PYTHON = /\.py$/;

const CODE = /\.(?:[cm]?ts|[cm]?js)$/;
const SCANNED = /\.(?:[cm]?ts|[cm]?js|py|html|css|json)$/;
const SCAN_LIMIT = 1024 * 1024;
const MARKUP = /\.(?:html|css)$/;
export const DOCS = ['**/*.md', 'docs/**', 'LICENSE*'];
const IMPORT_MAP = /<script\s+type=["']importmap["']\s*>([\s\S]*?)<\/script>/g;

export interface SelectedTest {
  file: string;
  reason: string;
}

export interface Selection {
  base: string;
  changed: string[];
  full: string | null;
  javascript: SelectedTest[];
  jsTotal: number;
}

export class AffectedError extends Error {}

function git(root: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk));
    child.on('error', error => reject(new AffectedError(`could not start git: ${error.message}`)));
    child.on('close', status => {
      if (status === 0) resolve(Buffer.concat(out).toString('utf8'));
      else reject(new AffectedError(`git ${args.join(' ')} failed: ${Buffer.concat(err).toString('utf8').trim() || `exit ${String(status)}`}`));
    });
  });
}

const nulList = (text: string): string[] => text.split('\0').filter(Boolean);

export async function changedFiles(root: string, baseRef: string, folders?: readonly string[]): Promise<{ base: string; changed: string[] }> {
  const base = (await git(root, ['merge-base', baseRef, 'HEAD'])).trim();
  const tracked = nulList(await git(root, ['diff', '--name-only', '--relative', '--no-renames', '-z', base, '--']));
  const untracked = nulList(await git(root, ['ls-files', '--others', '--exclude-standard', '-z']));
  return { base, changed: [...new Set([...tracked, ...untracked, ...projectFolderChanges(root, [base], folders)])].sort() };
}

export function projectFolderChanges(root: string, range: readonly string[], explicitFolders?: readonly string[]): string[] {
  const top = spawnSync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim();
  const supplied = explicitFolders ?? (projectsRoots().length ? projectsRoots() : releasedProjectFolders());
  const folders = supplied.filter(folder => top && (samePath(folder, top) || isInside(folder, top)) && fs.existsSync(path.join(folder, PROJECT_DOCUMENT)));
  if (!folders.length) return [];
  const diff = spawnSync('git', ['-C', top, 'diff', '--name-only', '--no-renames', '-z', ...range, '--', ...folders], { encoding: 'utf8', maxBuffer: 2 ** 28 });
  if (diff.status !== 0) throw new AffectedError(`git diff of the project folders failed: ${diff.stderr.trim()}`);
  const named = projectsRoots();
  configureProjects(folders);
  try {
    return nulList(diff.stdout).flatMap(file => {
      if (path.basename(file) === PROJECT_DOCUMENT) return [BUILDER_FILES.registry, BUILDER_FILES.settings];
      try { return projectAddress(path.join(top, file)) ?? []; } catch (error) {
        if (error instanceof Error && error.message.includes('no bundle address names it')) return [];
        throw error;
      }
    });
  } finally {
    configureProjects(named);
  }
}

async function repositoryFiles(root: string): Promise<string[]> {
  return nulList(await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']));
}

const posix = path.posix;

function normalized(raw: string, from: string): string | null {
  let name = raw.replace(/\\\\?/g, '/').replace(/[?#].*$/, '').trim();
  if (!/[A-Za-z]/.test(name)) return null;
  if (name.startsWith('./') || name.startsWith('../')) name = posix.join(posix.dirname(from), name);
  name = posix.normalize(name).replace(/^\/+/, '').replace(/\/+$/, '');
  if (!name || name === '.' || name.startsWith('../')) return null;
  return name;
}

const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const QUOTED = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
const JOINED = /\b(?:join|resolve)\(\s*(?:[\w$.[\]()]+\s*,\s*)*$/;
const RAW_PATH = /[\w.@-]+(?:\/[\w.@-]+)+/g;

const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

export function withoutComments(text: string): string {
  return text.replace(TOKEN, token => token.startsWith('//') || token.startsWith('/*') ? token.replace(/[^\n]/g, ' ') : token);
}

export function namesIn(text: string, bare = false): string[] {
  const names: string[] = [];
  const seen = new Set<number>();
  let run: string[] = [];
  let end = -1;
  const pathLike = (body: string): boolean => /[./\\]/.test(body);
  let joined = false;
  const flush = (): void => {
    const toFile = joined && run.length > 1 && pathLike(run.at(-1) ?? '');
    for (const body of run) if (!toFile || pathLike(body)) names.push(body);
    for (let start = 0; start < run.length; start++) {
      for (let stop = start + 2; stop <= Math.min(run.length, start + 6); stop++) names.push(run.slice(start, stop).join('/'));
    }
    run = [];
  };
  const route = (name: string): boolean => !bare && name.startsWith('/');
  for (const match of text.matchAll(LITERAL)) {
    seen.add(match.index);
    const body = match[1] ?? match[2] ?? match[3] ?? '';
    const parts = match[3] !== undefined ? body.split(/\$\{[^}]*\}/) : [body];
    if (route(body)) {
      names.push(...parts.slice(1));
      flush();
      end = match.index + match[0].length;
      continue;
    }
    if (end < 0 || !/^\s*,\s*$/.test(text.slice(end, match.index))) {
      flush();
      joined = JOINED.test(text.slice(Math.max(0, match.index - 200), match.index));
    }
    if (parts.length === 1) run.push(body);
    else {
      names.push(...parts);
      flush();
    }
    end = match.index + match[0].length;
  }
  flush();
  for (const match of text.matchAll(QUOTED)) {
    if (seen.has(match.index)) continue;
    const body = match[1] ?? match[2] ?? '';
    if (!route(body)) names.push(body);
  }
  if (bare) names.push(...text.match(RAW_PATH) ?? []);
  return names;
}

const IMPORT = /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?(['"])([^'"\n]+)\1/g;
const DYNAMIC = /\b(?:import|require)\s*\(\s*(['"`])([^'"`\n$]+)\1\s*\)/g;

export function specifiersIn(text: string): string[] {
  return [...text.matchAll(IMPORT), ...text.matchAll(DYNAMIC)].map(match => match[2] ?? '');
}

function candidates(target: string): string[] {
  const ext = posix.extname(target);
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return [target.slice(0, -ext.length) + ext.replace('j', 't'), target];
  if (ext) return [target];
  return ['.ts', '.mts', '.js', '.mjs', '/index.ts', '/index.js'].map(suffix => target + suffix);
}

interface Graph {
  files: Set<string>;
  importers: Map<string, Set<string>>;
  namers: Map<string, Set<string>>;
  bareNamers: Map<string, Set<string>>;
}

function add(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (!set) map.set(key, set = new Set());
  set.add(value);
}

export function importMaps(root: string, files: string[]): Map<string, string> {
  const maps = new Map<string, string>();
  for (const file of files.filter(name => name.endsWith('.html'))) {
    let text: string;
    try {
      text = fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    for (const match of text.matchAll(IMPORT_MAP)) {
      let imports: unknown;
      try {
        imports = (JSON.parse(match[1] ?? '') as { imports?: unknown }).imports;
      } catch {
        continue;
      }
      if (typeof imports !== 'object' || imports === null || Array.isArray(imports)) continue;
      for (const [key, value] of Object.entries(imports)) {
        const target = typeof value === 'string' ? normalized(value, file) : null;
        if (target !== null && !maps.has(key)) maps.set(key, key.endsWith('/') ? target + '/' : target);
      }
    }
  }
  return maps;
}

function mapped(specifier: string, maps: Map<string, string>): string | null {
  const exact = maps.get(specifier);
  if (exact !== undefined) return exact;
  let prefix = '';
  for (const key of maps.keys()) if (key.endsWith('/') && specifier.startsWith(key) && key.length > prefix.length) prefix = key;
  return prefix ? (maps.get(prefix) ?? '') + specifier.slice(prefix.length) : null;
}

export function moduleCandidates(specifier: string, from: string, maps = new Map<string, string>()): string[] {
  const target = specifier.startsWith('.') ? normalized(specifier, from) : mapped(specifier, maps);
  return target === null ? [] : candidates(target);
}

export function buildGraph(root: string, files: string[], gone: string[] = []): Graph {
  const known = new Set([...files, ...gone]);
  const graph: Graph = { files: known, importers: new Map(), namers: new Map(), bareNamers: new Map() };
  const maps = importMaps(root, files);
  for (const file of files) {
    if (!SCANNED.test(file)) continue;
    let text: string;
    try {
      if (fs.statSync(path.join(root, file)).size > SCAN_LIMIT) continue;
      text = fs.readFileSync(path.join(root, file), 'utf8');
    } catch {
      continue;
    }
    const code = CODE.test(file);
    if (code) text = withoutComments(text);
    if (code) {
      for (const specifier of specifiersIn(text)) {
        const resolved = moduleCandidates(specifier, file, maps).find(name => known.has(name));
        if (resolved && resolved !== file) add(graph.importers, resolved, file);
      }
    }
    for (const raw of namesIn(text, !code)) {
      const name = normalized(raw, file);
      const names = /[\\/]/.test(raw) ? graph.namers : graph.bareNamers;
      if (name !== null) add(names, name, file);
      const loaded = name !== null && MARKUP.test(file) ? candidates(name).find(target => known.has(target)) : undefined;
      if (loaded && loaded !== file) add(graph.importers, loaded, file);
      if (raw.startsWith('./')) {
        const fromRoot = normalized(raw.slice(2), '');
        if (fromRoot !== null) add(graph.namers, fromRoot, file);
      }
    }
  }
  return graph;
}

function namesOf(file: string): string[] {
  const ext = posix.extname(file);
  const forms = [file];
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') forms.push(file.slice(0, -ext.length) + ext.replace('t', 'j'));
  const names: string[] = [];
  for (const form of forms) {
    const segments = form.split('/');
    for (let start = 0; start < segments.length; start++) names.push(segments.slice(start).join('/'));
  }
  return names;
}

const TEST_SIDE = /^tests\/|\.test\.ts$|\.support\.ts$/;

function namersOf(graph: Graph, name: string, bare = false): string[] {
  const words = [...graph.bareNamers.get(name) ?? []].filter(file => bare || TEST_SIDE.test(file));
  return [...new Set([...graph.namers.get(name) ?? [], ...words])];
}

const foldersOf = (file: string): string[] => file.split('/').slice(0, -1).map((_, index, all) => all.slice(0, index + 1).join('/'));

export function globExpression(glob: string): RegExp {
  let source = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i] ?? '';
    if (c === '*' && glob[i + 1] === '*') {
      if (glob[i + 2] === '/') { source += '(?:.*/)?'; i += 2; } else { source += '.*'; i += 1; }
    } else if (c === '*') {
      source += '[^/]*';
    } else {
      source += c.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp('^' + source + '$');
}

export const matches = (file: string, globs: string[]): boolean => globs.some(glob => globExpression(glob).test(file));

function runnerModules(graph: Graph): Set<string> {
  const imports = new Map<string, string[]>();
  for (const [target, importers] of graph.importers) for (const importer of importers) imports.set(importer, [...imports.get(importer) ?? [], target]);
  const seen = new Set<string>();
  const queue = [RUNNER];
  for (let current = queue.shift(); current !== undefined; current = queue.shift()) {
    for (const target of imports.get(current) ?? []) {
      if (seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return seen;
}

export function foundationReason(file: string, runner: Set<string>): string | null {
  const listed = FOUNDATION.find(pattern => matches(file, [pattern]));
  if (listed) return `${file} is a shared foundation (${listed})`;
  return runner.has(file) ? `${file} is a shared foundation (imported by ${RUNNER})` : null;
}

interface Step {
  next: string;
  how: string;
}

const state = (file: string, named: boolean): string => (named ? 'n:' : 'i:') + file;
const fileOf = (key: string): string => key.slice(2);

export function select(graph: Graph, changed: string[], jsTests: string[]): Omit<Selection, 'base'> {
  const outcome = (fields: Partial<Omit<Selection, 'base'>>): Omit<Selection, 'base'> => ({
    changed, full: null, javascript: [], jsTotal: jsTests.length, ...fields,
  });
  const runner = runnerModules(graph);
  for (const file of changed) {
    const reason = foundationReason(file, runner);
    if (reason) return outcome({ full: reason });
  }
  const isChanged = new Set(changed);
  const steps = new Map<string, Step | null>(changed.map(file => [state(file, false), null]));
  const queue = [...steps.keys()];
  for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
    const file = fileOf(key);
    const named = key.startsWith('n:');
    const reached: Array<[string, string]> = [];
    for (const importer of graph.importers.get(file) ?? []) reached.push([state(importer, named), 'imports']);
    if (!named) {
      for (const name of namesOf(file)) {
        for (const namer of namersOf(graph, name)) reached.push([state(namer, true), `names '${name}' for`]);
      }
      if (isChanged.has(file) && !matches(file, DOCS)) {
        const code = CODE.test(file);
        for (const folder of foldersOf(file).filter(folder => !code || folder.includes('/'))) {
          for (const namer of namersOf(graph, folder, !code)) reached.push([state(namer, true), `names the folder '${folder}' of`]);
        }
      }
    }
    const readers = reached.filter(([by]) => fileOf(by) !== file);
    if (!named && isChanged.has(file) && !CODE.test(file) && !PYTHON.test(file) && !matches(file, DOCS) && !readers.length) {
      const why = `nothing names ${file}, so what reads it cannot be found`;
      return outcome({ full: why });
    }
    for (const [by, how] of readers) {
      if (steps.has(by)) continue;
      steps.set(by, { next: key, how });
      queue.push(by);
    }
  }
  const reached = new Map<string, string>();
  for (const key of steps.keys()) if (!reached.has(fileOf(key))) reached.set(fileOf(key), key);
  const reason = (file: string): string => {
    const parts: string[] = [];
    for (let step = steps.get(reached.get(file) ?? ''); step; step = steps.get(step.next)) parts.push(`${step.how} ${fileOf(step.next)}`);
    return parts.length ? parts.join(', which ') + ' (changed)' : 'changed';
  };
  const javascript = jsTests.filter(file => reached.has(file)).map(file => ({ file, reason: reason(file) }));
  return outcome({ javascript });
}

export async function selectAffected(root: string, baseRef: string, folders?: readonly string[]): Promise<Selection> {
  const { base, changed } = await changedFiles(root, baseRef, folders);
  const files = (await repositoryFiles(root)).filter(file => fs.existsSync(path.join(root, file)));
  const present = new Set(files);
  const graph = buildGraph(root, files, changed.filter(file => !present.has(file)));
  return { base, ...select(graph, changed, jsTestFiles(root)) };
}

export const STEP_KERNEL_TEST = 'core/step-assembly-kernel.test.ts';

export function selectionDocument(selection: Selection, jsTests: string[]): Record<string, unknown> {
  const javascript = selection.full === null ? selection.javascript : jsTests.map(file => ({ file, reason: selection.full ?? '' }));
  return {
    format: 'monolith-affected-tests-v1',
    base: selection.base,
    changed: selection.changed,
    full: selection.full,
    javascript,
    requireStepKernel: javascript.some(test => test.file === STEP_KERNEL_TEST),
    ...affectedCounts(selection),
  };
}

export function affectedCounts(selection: Selection): { selected: number; total: number } {
  const total = selection.jsTotal;
  if (selection.full !== null) return { selected: total, total };
  return { selected: selection.javascript.length, total };
}

export function selectionLines(selection: Selection): string[] {
  const { selected, total } = affectedCounts(selection);
  const lines = [`\n[Affected tests since ${selection.base.slice(0, 12)}]`, `changed: ${selection.changed.length} file(s)`];
  for (const file of selection.changed) lines.push(`  ${file}`);
  if (selection.full !== null) {
    lines.push(`every test runs: ${selection.full}`);
  } else {
    for (const test of selection.javascript) lines.push(`  ${test.file}: ${test.reason}`);
  }
  lines.push(`affected: ${selected} of ${total} tests`);
  return lines;
}

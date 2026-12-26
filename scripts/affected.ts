import fs from 'node:fs';
import path from 'node:path';
import { errorText } from '../server/errors.ts';
import { isInside } from '../server/files.ts';
import { BUILDER_FILES, PROJECT_DOCUMENT, projectAddress, projectsRoots } from '../server/project_files.ts';
import { releasedProjectFolders } from './site.ts';
import { gitText, withProjects } from './script_utils.ts';

const RUNNER = 'scripts/run_js_tests.ts', SCAN_LIMIT = 1024 * 1024;
export const FOUNDATION = ['.github/**', 'scripts/ci/**', 'package.json', 'pnpm-lock.yaml', 'tsconfig*.json', 'eslint.config.js', 'scripts/run_js_tests.ts', 'scripts/check.ts', 'scripts/affected.ts', 'scripts/cache-step-kernel.ts', 'requirements*.txt'];
export const DOCS = ['**/*.md', 'docs/**', 'LICENSE*'];
export const STEP_KERNEL_TEST = 'core/step-assembly-kernel.test.ts';
const PYTHON = /\.py$/;
const CODE = /\.(?:[cm]?ts|[cm]?js)$/;
const SCANNED = /\.(?:[cm]?ts|[cm]?js|py|html|css|json)$/;
const MARKUP = /\.(?:html|css)$/;
const IMPORT_MAP = /<script\s+type=["']importmap["']\s*>([\s\S]*?)<\/script>/g;
const TEST_SIDE = /^tests\/|\.test\.ts$|\.support\.ts$/;
const LITERAL = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g;
const QUOTED = /'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g;
const JOINED = /\b(?:join|resolve)\(\s*(?:[\w$.[\]()]+\s*,\s*)*$/, RAW_PATH = /[\w.@-]+(?:\/[\w.@-]+)+/g;
const TOKEN = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g;
const IMPORT = /\b(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?(['"])([^'"\n]+)\1/g;
const DYNAMIC = /\b(?:import|require)\s*\(\s*(['"`])([^'"`\n$]+)\1\s*\)/g;
const posix = path.posix;

export interface SelectedTest { file: string; reason: string }
export interface Selection {
  base: string;
  changed: string[];
  full: string | null;
  javascript: SelectedTest[];
  jsTotal: number
}
export class AffectedError extends Error {}

function runnerList(source: string, name: string): string[] {
  const found = new RegExp(`^const ${name} = \\[([^\\]]*)\\];`, 'm').exec(source);
  const items = found?.[1]?.split(',').map(s => s.trim()).filter(Boolean) ?? [];
  if (!found || !items.length || !items.every(s => /^'[^'\\]*'$/.test(s))) throw new AffectedError(`${RUNNER} does not declare ${name} as a list of quoted strings`);
  return items.map(s => s.slice(1, -1));
}

export function jsTestFiles(root: string): string[] {
  const source = fs.readFileSync(path.join(root, RUNNER), 'utf8');
  const suffixes = runnerList(source, 'TEST_SUFFIXES');
  return runnerList(source, 'TEST_DIRS').flatMap(dir => {
    const abs = path.join(root, dir);
    return fs.existsSync(abs) ? fs.readdirSync(abs).filter(x => suffixes.some(s => x.endsWith(s))).sort().map(n => `${dir}/${n}`) : [];
  });
}

const git = (root: string, args: string[]): string => {
  try {
    return gitText(args, { cwd: root });
  } catch (e) {
    throw new AffectedError(errorText(e));
  }
};
const nulList = (text: string): string[] => text.split('\0').filter(Boolean);

export function changedFiles(root: string, baseRef: string, folders?: readonly string[]): Promise<{ base: string; changed: string[] }> {
  return Promise.resolve().then(() => {
    const base = git(root, ['merge-base', baseRef, 'HEAD']).trim();
    const tracked = nulList(git(root, ['diff', '--name-only', '--relative', '--no-renames', '-z', base, '--']));
    const untracked = nulList(git(root, ['ls-files', '--others', '--exclude-standard', '-z']));
    return { base, changed: [...new Set([...tracked, ...untracked, ...projectFolderChanges(root, [base], folders)])].sort() };
  });
}

export function projectFolderChanges(root: string, range: readonly string[], explicitFolders?: readonly string[]): string[] {
  let top = '';
  try { top = gitText(['rev-parse', '--show-toplevel'], { cwd: root }).trim(); } catch {}
  const supplied = explicitFolders ?? (projectsRoots().length ? projectsRoots() : releasedProjectFolders());
  const folders = supplied.filter(f => top && isInside(f, top) && fs.existsSync(path.join(f, PROJECT_DOCUMENT)));
  if (!folders.length) return [];
  const diff = git(top, ['diff', '--name-only', '--no-renames', '-z', ...range, '--', ...folders]);
  return withProjects(folders, () => nulList(diff).flatMap(file => {
    if (path.basename(file) === PROJECT_DOCUMENT) return [BUILDER_FILES.siteRegistry, BUILDER_FILES.settings];
    try {
      return projectAddress(path.join(top, file)) ?? [];
    } catch (e) {
      if (e instanceof Error && e.message.includes('no bundle address names it')) return [];
      throw e;
    }
  }));
}

function normalized(raw: string, from: string): string | null {
  let name = raw.replace(/\\\\?/g, '/').replace(/[?#].*$/, '').trim();
  if (!/[A-Za-z]/.test(name)) return null;
  if (name.startsWith('./') || name.startsWith('../')) name = posix.join(posix.dirname(from), name);
  name = posix.normalize(name).replace(/^\/+/, '').replace(/\/+$/, '');
  return !name || name === '.' || name.startsWith('../') ? null : name;
}

export const withoutComments = (text: string): string =>
  text.replace(TOKEN, tok => tok.startsWith('//') || tok.startsWith('/*') ? tok.replace(/[^\n]/g, ' ') : tok);

export function namesIn(text: string, bare = false): string[] {
  const names: string[] = [], seen = new Set<number>();
  let run: string[] = [];
  let end = -1;
  let joined = false;
  const pathLike = (body: string): boolean => /[./\\]/.test(body);
  const route = (name: string): boolean => !bare && name.startsWith('/');
  const flush = (): void => {
    const toFile = joined && run.length > 1 && pathLike(run.at(-1) ?? '');
    for (const body of run) if (!toFile || pathLike(body)) names.push(body);
    for (let s = 0; s < run.length; s++) for (let e = s + 2; e <= Math.min(run.length, s + 6); e++) names.push(run.slice(s, e).join('/'));
    run = [];
  };
  for (const m of text.matchAll(LITERAL)) {
    seen.add(m.index);
    const body = m[1] ?? m[2] ?? m[3] ?? '';
    const parts = m[3] !== undefined ? body.split(/\$\{[^}]*\}/) : [body];
    if (route(body)) {
      names.push(...parts.slice(1));
      flush();
      end = m.index + m[0].length;
      continue;
    }
    if (end < 0 || !/^\s*,\s*$/.test(text.slice(end, m.index))) {
      flush();
      joined = JOINED.test(text.slice(Math.max(0, m.index - 200), m.index));
    }
    if (parts.length === 1) run.push(body); else {
      names.push(...parts);
      flush();
    }
    end = m.index + m[0].length;
  }
  flush();
  for (const m of text.matchAll(QUOTED)) if (!seen.has(m.index)) {
    const b = m[1] ?? m[2] ?? '';
    if (!route(b)) names.push(b);
  }
  if (bare) names.push(...text.match(RAW_PATH) ?? []);
  return names;
}

export const specifiersIn = (text: string): string[] => [...text.matchAll(IMPORT), ...text.matchAll(DYNAMIC)].map(m => m[2] ?? '');

function candidates(target: string): string[] {
  const ext = posix.extname(target);
  if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return [target.slice(0, -ext.length) + ext.replace('j', 't'), target];
  return ext ? [target] : ['.ts', '.mts', '.js', '.mjs', '/index.ts', '/index.js'].map(s => target + s);
}

interface Graph {
  files: Set<string>;
  importers: Map<string, Set<string>>;
  namers: Map<string, Set<string>>;
  bareNamers: Map<string, Set<string>>
}
const add = (map: Map<string, Set<string>>, k: string, v: string): void => {
  let s = map.get(k);
  if (!s) map.set(k, s = new Set());
  s.add(v);
};

export function importMaps(root: string, files: string[]): Map<string, string> {
  const maps = new Map<string, string>();
  for (const file of files.filter(n => n.endsWith('.html'))) {
    let text: string;
    try { text = fs.readFileSync(path.join(root, file), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(IMPORT_MAP)) {
      let imports: unknown;
      try { imports = (JSON.parse(m[1] ?? '') as { imports?: unknown }).imports; } catch { continue; }
      if (typeof imports !== 'object' || imports === null || Array.isArray(imports)) continue;
      for (const [k, v] of Object.entries(imports)) {
        const target = typeof v === 'string' ? normalized(v, file) : null;
        if (target !== null && !maps.has(k)) maps.set(k, k.endsWith('/') ? target + '/' : target);
      }
    }
  }
  return maps;
}

function mapped(specifier: string, maps: Map<string, string>): string | null {
  const exact = maps.get(specifier);
  if (exact !== undefined) return exact;
  let prefix = '';
  for (const k of maps.keys()) if (k.endsWith('/') && specifier.startsWith(k) && k.length > prefix.length) prefix = k;
  return prefix ? (maps.get(prefix) ?? '') + specifier.slice(prefix.length) : null;
}

export const moduleCandidates = (specifier: string, from: string, maps = new Map<string, string>()): string[] => {
  const target = specifier.startsWith('.') ? normalized(specifier, from) : mapped(specifier, maps);
  return target === null ? [] : candidates(target);
};

export function buildGraph(root: string, files: string[], gone: string[] = []): Graph {
  const known = new Set([...files, ...gone]);
  const graph: Graph = { files: known, importers: new Map(), namers: new Map(), bareNamers: new Map() };
  const maps = importMaps(root, files);
  for (const file of files) {
    if (!SCANNED.test(file)) continue;
    let text: string;
    try {
      const full = path.join(root, file);
      if (fs.statSync(full).size > SCAN_LIMIT) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch {
      continue;
    }
    const code = CODE.test(file);
    if (code) {
      text = withoutComments(text);
      for (const spec of specifiersIn(text)) {
        const resolved = moduleCandidates(spec, file, maps).find(n => known.has(n));
        if (resolved && resolved !== file) add(graph.importers, resolved, file);
      }
    }
    for (const raw of namesIn(text, !code)) {
      const name = normalized(raw, file);
      if (name !== null) add(/[\\/]/.test(raw) ? graph.namers : graph.bareNamers, name, file);
      const loaded = name !== null && MARKUP.test(file) ? candidates(name).find(t => known.has(t)) : undefined;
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
  const forms = ext === '.ts' || ext === '.mts' || ext === '.cts' ? [file, file.slice(0, -ext.length) + ext.replace('t', 'j')] : [file];
  return forms.flatMap(form => form.split('/').map((_, s, segs) => segs.slice(s).join('/')));
}

const namersOf = (graph: Graph, name: string, bare = false): string[] =>
  [...new Set([...graph.namers.get(name) ?? [], ...[...graph.bareNamers.get(name) ?? []].filter(f => bare || TEST_SIDE.test(f))])];
const foldersOf = (file: string): string[] => file.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));

export const globExpression = (glob: string): RegExp =>
  new RegExp('^' + glob.replace(/\*\*\/|\*\*|\*|[.+?^${}()|[\]\\]/g, t => t === '**/' ? '(?:.*/)?' : t === '**' ? '.*' : t === '*' ? '[^/]*' : '\\' + t) + '$');
export const matches = (file: string, globs: string[]): boolean => globs.some(g => globExpression(g).test(file));

function runnerModules(graph: Graph): Set<string> {
  const imports = new Map<string, Set<string>>();
  for (const [target, importers] of graph.importers) for (const imp of importers) add(imports, imp, target);
  const seen = new Set<string>(), queue = [RUNNER];
  for (let cur = queue.shift(); cur !== undefined; cur = queue.shift()) for (const t of imports.get(cur) ?? []) if (!seen.has(t)) {
    seen.add(t);
    queue.push(t);
  }
  return seen;
}

export function foundationReason(file: string, runner: Set<string>): string | null {
  const listed = FOUNDATION.find(p => matches(file, [p]));
  return listed ? `${file} is a shared foundation (${listed})` : runner.has(file) ? `${file} is a shared foundation (imported by ${RUNNER})` : null;
}

const state = (file: string, named: boolean): string => (named ? 'n:' : 'i:') + file;
const fileOf = (key: string): string => key.slice(2);

export function select(graph: Graph, changed: string[], jsTests: string[]): Omit<Selection, 'base'> {
  const outcome = (fields: Partial<Omit<Selection, 'base'>>): Omit<Selection, 'base'> => ({ changed, full: null, javascript: [], jsTotal: jsTests.length, ...fields });
  const runner = runnerModules(graph);
  for (const file of changed) {
    const r = foundationReason(file, runner);
    if (r) return outcome({ full: r });
  }
  const isChanged = new Set(changed);
  const steps = new Map<string, { next: string; how: string } | null>(changed.map(f => [state(f, false), null]));
  const queue = [...steps.keys()];
  for (let key = queue.shift(); key !== undefined; key = queue.shift()) {
    const file = fileOf(key);
    const named = key.startsWith('n:');
    const reached: Array<[string, string]> = [];
    for (const imp of graph.importers.get(file) ?? []) reached.push([state(imp, named), 'imports']);
    if (!named) {
      for (const n of namesOf(file)) for (const namer of namersOf(graph, n)) reached.push([state(namer, true), `names '${n}' for`]);
      if (isChanged.has(file) && !matches(file, DOCS)) {
        const code = CODE.test(file);
        for (const folder of foldersOf(file).filter(f => !code || f.includes('/'))) for (const namer of namersOf(graph, folder, !code)) reached.push([state(namer, true), `names the folder '${folder}' of`]);
      }
    }
    const readers = reached.filter(([by]) => fileOf(by) !== file);
    if (!named && isChanged.has(file) && !CODE.test(file) && !PYTHON.test(file) && !matches(file, DOCS) && !readers.length) return outcome({ full: `nothing names ${file}, so what reads it cannot be found` });
    for (const [by, how] of readers) if (!steps.has(by)) {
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
  return outcome({ javascript: jsTests.filter(f => reached.has(f)).map(file => ({ file, reason: reason(file) })) });
}

export async function selectAffected(root: string, baseRef: string, folders?: readonly string[]): Promise<Selection> {
  const { base, changed } = await changedFiles(root, baseRef, folders);
  const files = nulList(git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'])).filter(f => fs.existsSync(path.join(root, f)));
  const present = new Set(files);
  return { base, ...select(buildGraph(root, files, changed.filter(f => !present.has(f))), changed, jsTestFiles(root)) };
}

export const affectedCounts = (selection: Selection): { selected: number; total: number } =>
  ({ selected: selection.full !== null ? selection.jsTotal : selection.javascript.length, total: selection.jsTotal });

export function selectionDocument(selection: Selection, jsTests: string[]): Record<string, unknown> {
  const javascript = selection.full === null ? selection.javascript : jsTests.map(file => ({ file, reason: selection.full ?? '' }));
  return { format: 'monolith-affected-tests-v1', base: selection.base, changed: selection.changed, full: selection.full, javascript, requireStepKernel: javascript.some(t => t.file === STEP_KERNEL_TEST), ...affectedCounts(selection) };
}

export function selectionLines(selection: Selection): string[] {
  const { selected, total } = affectedCounts(selection);
  return [
    `\n[Affected tests since ${selection.base.slice(0, 12)}]`, `changed: ${selection.changed.length} file(s)`, ...selection.changed.map(f => `  ${f}`),
    ...(selection.full !== null ? [`every test runs: ${selection.full}`] : selection.javascript.map(t => `  ${t.file}: ${t.reason}`)), `affected: ${selected} of ${total} tests`,
  ];
}

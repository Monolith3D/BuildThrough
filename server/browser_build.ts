import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as TS from 'typescript';
import { renameWithRetry } from './files.ts';

type TypeScript = typeof TS;
export interface BuildReport {
  sources: number;
  emitted: number;
  written: string[];
  failed: Record<string, string>
}
export interface OutputState { source: string; error: string | null }
interface SourceEntry { version: string; file: TS.SourceFile }
interface RootState {
  ts: TypeScript;
  configVersion: string;
  options: TS.CompilerOptions;
  optionsKey: string;
  fileNames: Set<string>
  sources: Map<string, SourceEntry>;
  program: TS.Program | null;
  built: Map<string, string>
  checked: Map<string, string | null> | null;
  declarations: Map<string, string | null> | null
  validatedAt: number;
  dirty: boolean;
  watchers: Map<string, fs.FSWatcher>;
  watched: boolean;
  errors: Record<string, string>
}

declare global { var __builderBrowserBuild: Map<string, RootState> | undefined }

const STATES: Map<string, RootState> = globalThis.__builderBrowserBuild ??= new Map<string, RootState>();
const DECLARATION_FILE = /\.d\.[cm]?ts$/;

export const browserBuildHooks = {
  loadTypeScript: (root: string): TypeScript => createRequire(path.join(root, 'package.json'))('typescript') as TypeScript,
  validateTtlMs: 250,
};

function stat(file: string): fs.BigIntStats | null {
  try {
    const info = fs.statSync(file, { bigint: true });
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}
const fileVersion = (file: string): string | null => {
  const info = stat(file);
  return info === null ? null : `${String(info.mtimeNs)}:${String(info.size)}`;
};
const formatDiagnostics = (ts: TypeScript, root: string, diagnostics: readonly TS.Diagnostic[]): string =>
  ts.formatDiagnostics(diagnostics, { getCanonicalFileName: n => n, getCurrentDirectory: () => root, getNewLine: () => '\n' }).trimEnd();
const relative = (root: string, file: string): string => path.relative(root, file).split(path.sep).join('/');
const outputsOf = (source: string): [string, string] => {
  const base = source.slice(0, -3);
  return [base + '.js', base + '.js.map'];
};
const isExternalDependency = (root: string, file: string): boolean => {
  const rel = relative(root, file);
  return rel.startsWith('node_modules/') || rel.includes('/node_modules/') || rel.startsWith('..') || path.isAbsolute(rel);
};

function candidateSource(root: string, rel: string): string | null {
  const base = rel.endsWith('.js.map') ? rel.slice(0, -7) : rel.endsWith('.js') ? rel.slice(0, -3) : null;
  if (base === null || base.endsWith('.d')) return null;
  const source = path.resolve(root, base + '.ts');
  return source.startsWith(root + path.sep) ? source : null;
}

function isOrphanCompiledOutput(source: string): boolean {
  const [js, mapFile] = outputsOf(source);
  try {
    if (fs.lstatSync(source, { throwIfNoEntry: false }) || !fs.lstatSync(mapFile).isFile()) return false;
    const parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8')) as { version?: unknown; file?: unknown; sources?: unknown; sourceRoot?: unknown };
    if (parsed.version !== 3 || parsed.file !== path.basename(js) || parsed.sourceRoot ||
        !Array.isArray(parsed.sources) || parsed.sources.length !== 1 || parsed.sources[0] !== path.basename(source)) return false;
    const script = fs.lstatSync(js, { throwIfNoEntry: false });
    return !script || (script.isFile() && fs.readFileSync(js, 'utf8').trimEnd().endsWith('//# sourceMappingURL=' + path.basename(mapFile)));
  } catch { return false; }
}

export function pruneBrowserOutputs(root: string): void {
  const { config } = browserBuildHooks.loadTypeScript(root).readConfigFile(path.join(root, 'tsconfig.json'), name => fs.readFileSync(name, 'utf8')) as { config?: { include?: string[] } };
  function visit(dir: string, deep: boolean): void {
    if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      const file = path.join(dir, entry.name);
      if (entry.isDirectory() && deep) visit(file, deep);
      if (!entry.isFile() || !entry.name.endsWith('.js.map')) continue;
      const source = file.slice(0, -7) + '.ts';
      if (!isOrphanCompiledOutput(source)) continue;
      for (const output of outputsOf(source)) fs.rmSync(output, { force: true });
    }
  }
  for (const spec of config?.include ?? []) if (!DECLARATION_FILE.test(spec)) visit(path.join(root, path.dirname(spec.replace(/[*?].*/, '_'))), spec.includes('**'));
}

const invalidate = (state: RootState): void => {
  state.program = null;
  state.checked = null;
  state.declarations = null;
  state.dirty = true;
};

function removeOrphanOutputs(state: RootState, source: string): void {
  for (const output of outputsOf(source)) fs.rmSync(output, { force: true });
  state.fileNames.delete(source);
  state.built.delete(source);
  state.sources.delete(source);
  invalidate(state);
}

function closeWatchers(state: RootState): void {
  if (!state.watchers) return;
  for (const watcher of state.watchers.values()) try { watcher.close(); } catch {}
  state.watchers.clear();
  state.watched = false;
}

function syncWatchers(state: RootState, root: string): void {
  state.watchers ??= new Map();
  const dirs = new Set<string>([root]);
  for (const file of state.fileNames) if (!isExternalDependency(root, file)) dirs.add(path.dirname(file));
  for (const [dir, watcher] of state.watchers) if (!dirs.has(dir)) {
    try {
      watcher.close();
    } catch {}
    state.watchers.delete(dir);
  }
  let ok = true;
  for (const dir of dirs) {
    if (state.watchers.has(dir)) continue;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (typeof filename === 'string' && /\.(?:js|js\.map|tmp)$/.test(filename)) return;
        state.dirty = true;
      });
      watcher.on('error', () => {
        state.dirty = true;
        state.watched = false;
      });
      watcher.unref();
      state.watchers.set(dir, watcher);
    } catch { ok = false; }
  }
  state.watched = ok;
}

const upToDate = (state: RootState, source: string, version: string | null): boolean =>
  version !== null && state.built.get(source) === version && outputsOf(source).every(o => stat(o) !== null);

function readConfig(state: RootState, root: string): void {
  const { ts } = state;
  const configPath = path.join(root, 'tsconfig.json');
  const version = fileVersion(configPath);
  if (version === null) throw new Error(`the browser project has no tsconfig.json in ${root}`);
  const loaded = ts.readConfigFile(configPath, name => ts.sys.readFile(name));
  if (loaded.error) throw new Error(formatDiagnostics(ts, root, [loaded.error]));
  const parsed = ts.parseJsonConfigFileContent(loaded.config, ts.sys, root);
  if (parsed.errors.length) throw new Error(formatDiagnostics(ts, root, parsed.errors));
  const optionsKey = JSON.stringify(parsed.options);
  if (optionsKey !== state.optionsKey) {
    state.sources.clear();
    state.built.clear();
    invalidate(state);
  }
  const fileNames = new Set(parsed.fileNames.map(name => path.resolve(name)));
  for (const prev of state.fileNames) {
    if (!DECLARATION_FILE.test(prev) && !fileNames.has(prev) && fileVersion(prev) === null) {
      for (const output of outputsOf(prev)) fs.rmSync(output, { force: true });
      state.built.delete(prev);
      state.sources.delete(prev);
    }
  }
  if (version !== state.configVersion || state.fileNames.size !== fileNames.size || [...fileNames].some(n => !state.fileNames.has(n))) invalidate(state);
  state.options = parsed.options;
  state.optionsKey = optionsKey;
  state.fileNames = fileNames;
  state.configVersion = version;
  syncWatchers(state, root);
}

function trustUpToDateOutputs(state: RootState, root: string): void {
  let floor = 0n;
  for (const input of [path.join(root, 'tsconfig.json'), path.join(path.dirname(createRequire(path.join(root, 'package.json')).resolve('typescript')), '..', 'package.json')]) {
    const info = stat(input);
    if (info === null) return;
    if (info.mtimeNs > floor) floor = info.mtimeNs;
  }
  for (const source of state.fileNames) {
    if (DECLARATION_FILE.test(source)) continue;
    const info = stat(source);
    if (info && outputsOf(source).map(stat).every(o => o !== null && o.mtimeNs >= info.mtimeNs && o.mtimeNs >= floor)) {
      state.built.set(source, `${String(info.mtimeNs)}:${String(info.size)}`);
    }
  }
}

function rootState(root: string, trustDisk: boolean): RootState {
  const key = path.resolve(root);
  let state = STATES.get(key);
  if (state === undefined) {
    state = {
      ts: browserBuildHooks.loadTypeScript(key), configVersion: '', options: {}, optionsKey: '', fileNames: new Set(),
      sources: new Map(), program: null, built: new Map(), checked: null, declarations: null, validatedAt: 0, dirty: true, watchers: new Map(), watched: false, errors: {}
    };
    readConfig(state, key);
    if (trustDisk) try { trustUpToDateOutputs(state, key); } catch {}
    STATES.set(key, state);
  } else if (fileVersion(path.join(key, 'tsconfig.json')) !== state.configVersion) readConfig(state, key);
  return state;
}

function program(state: RootState): TS.Program {
  const { ts } = state;
  const host = ts.createCompilerHost(state.options);
  const original = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion, onError, shouldCreate) => {
    const file = path.resolve(fileName);
    const version = fileVersion(file);
    const cached = state.sources.get(file);
    if (version !== null && cached !== undefined && cached.version === version) return cached.file;
    const parsed = original(fileName, languageVersion, onError, shouldCreate);
    if (parsed === undefined || version === null) state.sources.delete(file);
    else state.sources.set(file, { version, file: parsed });
    return parsed;
  };
  return state.program = ts.createProgram([...state.fileNames], state.options, host, state.program ?? undefined);
}

function validate(state: RootState, root: string, forceCheck = false): TS.Program {
  const { program: cachedProgram, checked, declarations } = state;
  const now = performance.now();
  if (checked && declarations && cachedProgram !== null) {
    if (!forceCheck && state.dirty === false && state.watched && typeof state.validatedAt === 'number' && (now - state.validatedAt) < browserBuildHooks.validateTtlMs
      && [...declarations].every(([file, version]) => fileVersion(file) === version)) return cachedProgram;
    if ([...checked].every(([file, version]) => fileVersion(file) === version)) {
      state.validatedAt = now;
      state.dirty = false;
      syncWatchers(state, root);
      return cachedProgram;
    }
  }
  const current = program(state), grouped = new Map<string, TS.Diagnostic[]>();
  for (const diagnostic of state.ts.getPreEmitDiagnostics(current)) {
    const key = diagnostic.file ? relative(root, path.resolve(diagnostic.file.fileName)) : 'tsconfig.json';
    const list = grouped.get(key);
    if (list) list.push(diagnostic); else grouped.set(key, [diagnostic]);
  }
  state.errors = Object.fromEntries([...grouped].map(([file, diagnostics]) => [file, formatDiagnostics(state.ts, root, diagnostics)]));
  const programSources = current.getSourceFiles();
  const declarationFiles = new Set(programSources.filter(sf => sf.isDeclarationFile).map(sf => path.resolve(sf.fileName)));
  const isDeclaration = (file: string): boolean => declarationFiles.has(file) || DECLARATION_FILE.test(file);
  const trackedFiles = [...new Set([...state.fileNames, ...programSources.map(sf => path.resolve(sf.fileName))])].filter(f => !isExternalDependency(root, f) || isDeclaration(f));
  trackedFiles.push(path.join(root, 'tsconfig.json'), path.join(root, 'package.json'));
  const nextChecked = new Map(trackedFiles.map(file => [file, fileVersion(file)]));
  state.checked = nextChecked;
  state.declarations = new Map(trackedFiles.filter(f => isDeclaration(f) && !isExternalDependency(root, f)).map(f => [f, nextChecked.get(f) ?? null]));
  state.validatedAt = performance.now();
  state.dirty = false;
  syncWatchers(state, root);
  return current;
}

function writeIfChanged(file: string, text: string): boolean {
  let current: string | null = null;
  try { current = fs.readFileSync(file, 'utf8'); } catch {}
  if (current === text) return false;
  const temporary = `${file}.${String(process.pid)}.${String(Date.now())}.tmp`;
  fs.writeFileSync(temporary, text, 'utf8');
  try {
    renameWithRetry(temporary, file);
    return true;
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function emitFile(state: RootState, root: string, current: TS.Program, source: string): { outputs: Map<string, string>; error: string | null } {
  const outputs = new Map<string, string>(), file = current.getSourceFile(source);
  if (file === undefined) return { outputs, error: `${relative(root, source)} is not in the browser program` };
  const result = current.emit(file, (name, text) => outputs.set(path.resolve(name), text));
  return { outputs, error: result.emitSkipped ? formatDiagnostics(state.ts, root, result.diagnostics) || `${relative(root, source)} was not emitted` : null };
}

function writeOutputs(root: string, outputs: Map<string, string>, written: string[]): void {
  for (const [file, text] of outputs) {
    const rel = relative(root, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`the browser emit escapes the checkout: ${file}`);
    if (writeIfChanged(file, text)) written.push(rel);
  }
}

function resolveCandidate(root: string, rel: string): { key: string; source: string; state: RootState } | null {
  const key = path.resolve(root), source = candidateSource(key, rel);
  return source === null ? null : { key, source, state: rootState(key, true) };
}

export function outputSource(root: string, rel: string): string | null {
  const found = resolveCandidate(root, rel);
  if (!found) return null;
  const { key, source, state } = found;
  if (!state.fileNames.has(source) && fileVersion(source) !== null) readConfig(state, key);
  return state.fileNames.has(source) ? source : null;
}

export function ensureOutput(root: string, rel: string): OutputState | null {
  const found = resolveCandidate(root, rel);
  if (!found) return null;
  const { key, source, state } = found, version = fileVersion(source);
  if (version === null) {
    if (state.fileNames.has(source) || state.built.has(source) || isOrphanCompiledOutput(source)) removeOrphanOutputs(state, source);
    return null;
  }
  if (!state.fileNames.has(source)) readConfig(state, key);
  if (!state.fileNames.has(source)) return null;
  const current = validate(state, key, !state.checked || state.checked.get(source) !== version);
  const error = state.errors[relative(key, source)] ?? state.errors['tsconfig.json'];
  if (error !== undefined) return { source, error };
  if (upToDate(state, source, version)) return { source, error: null };
  const result = emitFile(state, key, current, source);
  if (result.error !== null) return { source, error: result.error };
  writeOutputs(key, result.outputs, []);
  state.built.set(source, state.sources.get(source)?.version ?? version);
  return { source, error: null };
}

export function refresh(root: string): BuildReport {
  const key = path.resolve(root), state = rootState(key, true);
  readConfig(state, key);
  pruneBrowserOutputs(key);
  const sources = [...state.fileNames].filter(f => !DECLARATION_FILE.test(f)).sort();
  const current = validate(state, key, true);
  const report: BuildReport = { sources: sources.length, emitted: 0, written: [], failed: { ...state.errors } };
  for (const source of sources.filter(f => !upToDate(state, f, fileVersion(f)))) {
    if (report.failed[relative(key, source)] !== undefined || report.failed['tsconfig.json'] !== undefined) continue;
    const result = emitFile(state, key, current, source);
    report.emitted += 1;
    if (result.error !== null) {
      report.failed[relative(key, source)] = result.error;
      continue;
    }
    writeOutputs(key, result.outputs, report.written);
    const version = state.sources.get(source)?.version;
    if (version !== undefined) state.built.set(source, version);
  }
  report.written.sort();
  return report;
}

export function emitProgram(root: string): Map<string, string> {
  const key = path.resolve(root), state = rootState(key, false);
  readConfig(state, key);
  const current = program(state), outputs = new Map<string, string>();
  const result = current.emit(undefined, (name, text) => outputs.set(path.resolve(name), text));
  const diagnostics = state.ts.getPreEmitDiagnostics(current).concat(result.diagnostics);
  if (diagnostics.length || result.emitSkipped) throw new Error(formatDiagnostics(state.ts, key, diagnostics) || 'the browser program was not emitted');
  return outputs;
}

export function buildStrict(root: string): BuildReport {
  const key = path.resolve(root);
  const outputs = emitProgram(key);
  pruneBrowserOutputs(key);
  const state = rootState(key, false);
  const report: BuildReport = { sources: 0, emitted: 0, written: [], failed: {} };
  writeOutputs(key, outputs, report.written);
  for (const file of state.fileNames) {
    if (DECLARATION_FILE.test(file)) continue;
    report.sources += 1;
    report.emitted += 1;
    const version = state.sources.get(file)?.version;
    if (version !== undefined) state.built.set(file, version);
  }
  report.written.sort();
  return report;
}

export function forget(root: string): void {
  const key = path.resolve(root), state = STATES.get(key);
  if (state !== undefined) closeWatchers(state);
  STATES.delete(key);
}

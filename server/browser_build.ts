import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type * as TS from 'typescript';
import { sleepSync } from './files.ts';

type TypeScript = typeof TS;

export interface BuildReport {
  sources: number;
  emitted: number;
  written: string[];
  failed: Record<string, string>;
}

export interface OutputState { source: string; error: string | null }

interface SourceEntry { version: string; file: TS.SourceFile }

interface RootState {
  ts: TypeScript;
  configVersion: string;
  options: TS.CompilerOptions;
  optionsKey: string;
  fileNames: Set<string>;
  sources: Map<string, SourceEntry>;
  program: TS.Program | null;
  built: Map<string, string>;
  checked: Map<string, string | null> | null;
  declarations: Map<string, string | null> | null;
  validatedAt: number;
  dirty: boolean;
  watchers: Map<string, fs.FSWatcher>;
  watched: boolean;
  errors: Record<string, string>;
}

declare global {
  var __builderBrowserBuild: Map<string, RootState> | undefined;
}

// Process-wide, so a hot reload of the server keeps what it already compiled.
const STATES: Map<string, RootState> = globalThis.__builderBrowserBuild ??= new Map<string, RootState>();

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

function fileVersion(file: string): string | null {
  const info = stat(file);
  return info === null ? null : `${String(info.mtimeNs)}:${String(info.size)}`;
}

function formatDiagnostics(ts: TypeScript, root: string, diagnostics: readonly TS.Diagnostic[]): string {
  const host: TS.FormatDiagnosticsHost = { getCanonicalFileName: name => name, getCurrentDirectory: () => root, getNewLine: () => '\n' };
  return ts.formatDiagnostics(diagnostics, host).trimEnd();
}

function relative(root: string, file: string): string {
  return path.relative(root, file).split(path.sep).join('/');
}

function outputsOf(source: string): [string, string] {
  const base = source.slice(0, -'.ts'.length);
  return [base + '.js', base + '.js.map'];
}

const DECLARATION_FILE = /\.d\.[cm]?ts$/;

function isExternalDependency(root: string, file: string): boolean {
  const rel = relative(root, file);
  return rel.startsWith('node_modules/') || rel.includes('/node_modules/') || rel.startsWith('..') || path.isAbsolute(rel);
}

function candidateSource(root: string, rel: string): string | null {
  const base = rel.endsWith('.js.map') ? rel.slice(0, -'.js.map'.length) : rel.endsWith('.js') ? rel.slice(0, -'.js'.length) : null;
  if (base === null || base.endsWith('.d')) return null;
  const source = path.resolve(root, base + '.ts');
  return source.startsWith(root + path.sep) ? source : null;
}

function isOrphanCompiledOutput(source: string): boolean {
  const [, mapFile] = outputsOf(source);
  if (stat(mapFile) === null) return false;
  try {
    const parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8')) as { sources?: unknown };
    return Array.isArray(parsed.sources) && parsed.sources.includes(path.basename(source));
  } catch {
    return false;
  }
}

function removeOrphanOutputs(state: RootState, source: string): void {
  for (const output of outputsOf(source)) fs.rmSync(output, { force: true });
  state.fileNames.delete(source);
  state.built.delete(source);
  state.sources.delete(source);
  state.program = null;
  state.checked = null;
  state.declarations = null;
  state.dirty = true;
}

function closeWatchers(state: RootState): void {
  if (!state.watchers) return;
  for (const watcher of state.watchers.values()) {
    try { watcher.close(); } catch { }
  }
  state.watchers.clear();
  state.watched = false;
}

function syncWatchers(state: RootState, root: string): void {
  state.watchers ??= new Map();
  const dirs = new Set<string>([root]);
  for (const file of state.fileNames) {
    if (!isExternalDependency(root, file)) dirs.add(path.dirname(file));
  }
  for (const [dir, watcher] of state.watchers) {
    if (!dirs.has(dir)) {
      try { watcher.close(); } catch { }
      state.watchers.delete(dir);
    }
  }
  let ok = true;
  for (const dir of dirs) {
    if (state.watchers.has(dir)) continue;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (typeof filename === 'string' && /\.(?:js|js\.map|tmp)$/.test(filename)) return;
        state.dirty = true;
      });
      watcher.on('error', () => { state.dirty = true; state.watched = false; });
      watcher.unref();
      state.watchers.set(dir, watcher);
    } catch {
      ok = false;
    }
  }
  state.watched = ok;
}

function upToDate(state: RootState, source: string, version: string | null): boolean {
  return version !== null && state.built.get(source) === version && outputsOf(source).every(output => stat(output) !== null);
}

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
    state.program = null;
    state.checked = null;
    state.declarations = null;
    state.dirty = true;
  }
  const fileNames = new Set(parsed.fileNames.map(name => path.resolve(name)));
  for (const prev of state.fileNames) {
    if (!DECLARATION_FILE.test(prev) && !fileNames.has(prev) && fileVersion(prev) === null) {
      for (const output of outputsOf(prev)) fs.rmSync(output, { force: true });
      state.built.delete(prev);
      state.sources.delete(prev);
    }
  }
  if (version !== state.configVersion || state.fileNames.size !== fileNames.size || [...fileNames].some(name => !state.fileNames.has(name))) {
    state.program = null;
    state.checked = null;
    state.declarations = null;
    state.dirty = true;
  }
  state.options = parsed.options;
  state.optionsKey = optionsKey;
  state.fileNames = fileNames;
  state.configVersion = version;
  syncWatchers(state, root);
}

function trustUpToDateOutputs(state: RootState, root: string): void {
  const inputs = [path.join(root, 'tsconfig.json'), path.join(path.dirname(createRequire(path.join(root, 'package.json')).resolve('typescript')), '..', 'package.json')];
  let floor = 0n;
  for (const input of inputs) {
    const info = stat(input);
    if (info === null) return;
    if (info.mtimeNs > floor) floor = info.mtimeNs;
  }
  for (const source of state.fileNames) {
    if (DECLARATION_FILE.test(source)) continue;
    const info = stat(source);
    if (info === null) continue;
    const outputs = outputsOf(source).map(stat);
    if (outputs.every(output => output !== null && output.mtimeNs >= info.mtimeNs && output.mtimeNs >= floor)) {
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
      sources: new Map(), program: null, built: new Map(), checked: null, declarations: null, validatedAt: 0,
      dirty: true, watchers: new Map(), watched: false, errors: {},
    };
    readConfig(state, key);
    if (trustDisk) {
      try {
        trustUpToDateOutputs(state, key);
      } catch {
      }
    }
    STATES.set(key, state);
  } else if (fileVersion(path.join(key, 'tsconfig.json')) !== state.configVersion) {
    readConfig(state, key);
  }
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
  state.program = ts.createProgram([...state.fileNames], state.options, host, state.program ?? undefined);
  return state.program;
}

function validate(state: RootState, root: string, forceCheck = false): TS.Program {
  const cachedProgram = state.program;
  const checked = state.checked;
  const declarations = state.declarations;
  const now = performance.now();
  if (checked && declarations && cachedProgram !== null) {
    if (!forceCheck && state.dirty === false && state.watched
      && typeof state.validatedAt === 'number' && (now - state.validatedAt) < browserBuildHooks.validateTtlMs
      && [...declarations].every(([file, version]) => fileVersion(file) === version)) {
      return cachedProgram;
    }
    if ([...checked].every(([file, version]) => fileVersion(file) === version)) {
      state.validatedAt = now;
      state.dirty = false;
      syncWatchers(state, root);
      return cachedProgram;
    }
  }
  const current = program(state);
  const grouped = new Map<string, TS.Diagnostic[]>();
  for (const diagnostic of state.ts.getPreEmitDiagnostics(current)) {
    const key = diagnostic.file ? relative(root, path.resolve(diagnostic.file.fileName)) : 'tsconfig.json';
    const list = grouped.get(key) ?? [];
    list.push(diagnostic);
    grouped.set(key, list);
  }
  state.errors = Object.fromEntries([...grouped].map(([file, diagnostics]) => [file, formatDiagnostics(state.ts, root, diagnostics)]));
  const programSources = current.getSourceFiles();
  const declarationFiles = new Set(programSources.filter(sf => sf.isDeclarationFile).map(sf => path.resolve(sf.fileName)));
  const isDeclaration = (file: string): boolean => declarationFiles.has(file) || DECLARATION_FILE.test(file);
  const trackedFiles = [...new Set([...state.fileNames, ...programSources.map(sf => path.resolve(sf.fileName))])]
    .filter(file => !isExternalDependency(root, file) || isDeclaration(file));
  trackedFiles.push(path.join(root, 'tsconfig.json'), path.join(root, 'package.json'));
  const nextChecked = new Map(trackedFiles.map(file => [file, fileVersion(file)]));
  state.checked = nextChecked;
  state.declarations = new Map(
    trackedFiles
      .filter(file => isDeclaration(file) && !isExternalDependency(root, file))
      .map(file => [file, nextChecked.get(file) ?? null]),
  );
  state.validatedAt = performance.now();
  state.dirty = false;
  syncWatchers(state, root);
  return current;
}

function writeIfChanged(file: string, text: string): boolean {
  let current: string | null = null;
  try {
    current = fs.readFileSync(file, 'utf8');
  } catch {
  }
  if (current === text) return false;
  const temporary = `${file}.${String(process.pid)}.${String(Date.now())}.tmp`;
  fs.writeFileSync(temporary, text, 'utf8');
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(temporary, file);
      return true;
    } catch (error) {
      if (attempt >= 20) {
        fs.rmSync(temporary, { force: true });
        throw error;
      }
      // A reader holds the file open on Windows: retry shortly.
      sleepSync(25);
    }
  }
}

interface Emitted { outputs: Map<string, string>; error: string | null }

function emitFile(state: RootState, root: string, current: TS.Program, source: string): Emitted {
  const outputs = new Map<string, string>();
  const file = current.getSourceFile(source);
  if (file === undefined) return { outputs, error: `${relative(root, source)} is not in the browser program` };
  const result = current.emit(file, (name, text) => outputs.set(path.resolve(name), text));
  if (result.emitSkipped) return { outputs, error: formatDiagnostics(state.ts, root, result.diagnostics) || `${relative(root, source)} was not emitted` };
  return { outputs, error: null };
}

function writeOutputs(root: string, outputs: Map<string, string>, written: string[]): void {
  for (const [file, text] of outputs) {
    const rel = relative(root, file);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`the browser emit escapes the checkout: ${file}`);
    if (writeIfChanged(file, text)) written.push(rel);
  }
}

export function outputSource(root: string, rel: string): string | null {
  const key = path.resolve(root);
  const source = candidateSource(key, rel);
  if (source === null) return null;
  const state = rootState(key, true);
  if (!state.fileNames.has(source) && fileVersion(source) !== null) readConfig(state, key);
  return state.fileNames.has(source) ? source : null;
}

export function ensureOutput(root: string, rel: string): OutputState | null {
  const key = path.resolve(root);
  const source = candidateSource(key, rel);
  if (source === null) return null;
  const state = rootState(key, true);
  const version = fileVersion(source);
  if (version === null) {
    if (state.fileNames.has(source) || state.built.has(source) || isOrphanCompiledOutput(source)) {
      removeOrphanOutputs(state, source);
    }
    return null;
  }
  if (!state.fileNames.has(source)) readConfig(state, key);
  if (!state.fileNames.has(source)) return null;
  const sourceChanged = !state.checked || state.checked.get(source) !== version;
  const current = validate(state, key, sourceChanged);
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
  const key = path.resolve(root);
  const state = rootState(key, true);
  readConfig(state, key);
  const sources = [...state.fileNames].filter(file => !file.endsWith('.d.ts')).sort();
  const report: BuildReport = { sources: sources.length, emitted: 0, written: [], failed: {} };
  const current = validate(state, key, true);
  report.failed = { ...state.errors };
  const changed = sources.filter(file => !upToDate(state, file, fileVersion(file)));
  if (!changed.length) return report;
  for (const source of changed) {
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
  const key = path.resolve(root);
  const state = rootState(key, false);
  readConfig(state, key);
  const current = program(state);
  const { ts } = state;
  const outputs = new Map<string, string>();
  const result = current.emit(undefined, (name, text) => outputs.set(path.resolve(name), text));
  const diagnostics = ts.getPreEmitDiagnostics(current).concat(result.diagnostics);
  if (diagnostics.length || result.emitSkipped) throw new Error(formatDiagnostics(ts, key, diagnostics) || 'the browser program was not emitted');
  return outputs;
}

export function buildStrict(root: string): BuildReport {
  const key = path.resolve(root);
  const outputs = emitProgram(key);
  const state = rootState(key, false);
  const report: BuildReport = { sources: 0, emitted: 0, written: [], failed: {} };
  writeOutputs(key, outputs, report.written);
  for (const file of state.fileNames) {
    if (file.endsWith('.d.ts')) continue;
    report.sources += 1;
    report.emitted += 1;
    const version = state.sources.get(file)?.version;
    if (version !== undefined) state.built.set(file, version);
  }
  report.written.sort();
  return report;
}

export function forget(root: string): void {
  const key = path.resolve(root);
  const state = STATES.get(key);
  if (state !== undefined) closeWatchers(state);
  STATES.delete(key);
}

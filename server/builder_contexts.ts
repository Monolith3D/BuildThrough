import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks, type ResolveFnOutput, type ResolveHookContext } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { THREE_PACKAGE_DIR } from '../pipeline/three_package.ts';

const BUILDER_ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const ROOT_URL = pathToFileURL(BUILDER_ROOT + path.sep).href;
const THREE_PACKAGE_URL = pathToFileURL(THREE_PACKAGE_DIR + path.sep).href;
const THREE_URL = pathToFileURL(path.join(THREE_PACKAGE_DIR, 'build', 'three.module.js')).href;
const TAG_RE = /[?&]builderctx=([^&#]+)/;
const APP_TAG_RE = /[?&]builderapp=([^&#]+)/;
const THREAD_GRAPH = 'thread';
const HOOKS_VERSION = 3;
const CORE_IMPORT_PREFIX = 'buildthrough/core/';

interface LoadedFile {
  size: bigint;
  mtimeNs: bigint;
  ino: bigint;
  sha256: string
}
interface SharedState {
  loadedByTag: Map<string, Map<string, LoadedFile>>;
  rootByName: Map<string, string>;
  pluginRoots: Set<string>;
  generation: number;
  loadQueue?: Promise<void>
}
type LocationStub = { search: string; pathname: string; hostname?: string } | undefined;
type AnyModule = Record<string, unknown>;
type NextResolve = (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput;
export interface ContextSpec {
  name: string;
  loadLocation: LocationStub;
  callLocation: LocationStub;
  entries: string[];
  lateEntries?: { path: string; location: LocationStub }[];
  root?: string;
  loadPlugins?: boolean
}

declare global {
  var __builderHooks: boolean | number | undefined;
  var __builderShared: SharedState | undefined;
}

const shared: SharedState = globalThis.__builderShared ??= { loadedByTag: new Map(), rootByName: new Map(), pluginRoots: new Set(), generation: 0 };
shared.pluginRoots ??= new Set();
const { loadedByTag, rootByName, pluginRoots } = shared;

export function registerPluginRoots(roots: readonly string[]): void {
  for (const root of roots) pluginRoots.add(pathToFileURL(path.resolve(root) + path.sep).href);
}

const isPluginUrl = (url: string): boolean => {
  const clean = url.replace(/[?#].*$/, '');
  for (const root of pluginRoots) if (clean.startsWith(root)) return true;
  return false;
};

const contextRoot = (tag: string | undefined): string => (tag && rootByName.get(tag.slice(0, tag.lastIndexOf('.')))) || ROOT_URL;
const withTag = (url: string, tag: string, name = 'builderctx'): string => `${url}${url.includes('?') ? '&' : '?'}${name}=${tag}`;
const urlFile = (url: string): string => fileURLToPath(url.replace(/[?#].*$/, ''));
const hashBytes = (bytes: Buffer | Uint8Array): string => crypto.createHash('sha256').update(bytes).digest('hex');

export const appModuleUrl = (file: string, tag: string): string => withTag(pathToFileURL(file).href, tag, 'builderapp');
export const appTagOf = (url: string): string | null => APP_TAG_RE.exec(url)?.[1] ?? null;
export const appModuleFiles = (tag: string): string[] => [...(loadedByTag.get('app.' + tag)?.keys() ?? [])].sort();
export const forgetGraph = (graph: string): void => { loadedByTag.delete(graph); };

function moduleGraph(url: string): string | null {
  if (!url.startsWith('file:')) return null;
  const tag = TAG_RE.exec(url)?.[1];
  if (tag) return tag;
  const appTag = APP_TAG_RE.exec(url)?.[1];
  return appTag ? 'app.' + appTag : (url.startsWith(ROOT_URL) || url.startsWith(THREE_PACKAGE_URL) || isPluginUrl(url) ? THREAD_GRAPH : null);
}

function recordLoad(graph: string, file: string, source: unknown): void {
  let files = loadedByTag.get(graph);
  if (!files) loadedByTag.set(graph, files = new Map<string, LoadedFile>());
  if (files.has(file)) return;
  try {
    const info = fs.statSync(file, { bigint: true });
    const bytes = source == null ? fs.readFileSync(file) : typeof source === 'string' ? Buffer.from(source, 'utf8') : Buffer.from(source as Uint8Array);
    files.set(file, { size: info.size, mtimeNs: info.mtimeNs, ino: info.ino, sha256: hashBytes(bytes) });
  } catch { files.set(file, { size: -1n, mtimeNs: -1n, ino: -1n, sha256: '' }); }
}

function withLocationLock<T>(action: () => Promise<T>): Promise<T> {
  const previous = shared.loadQueue ?? Promise.resolve();
  let release = () => {};
  shared.loadQueue = new Promise<void>(resolve => { release = resolve; });
  return previous.then(action).finally(release);
}

function resolveTagged(specifier: string, context: ResolveHookContext, nextResolve: NextResolve): ResolveFnOutput {
  const parent = context.parentURL ?? '';
  const tag = TAG_RE.exec(parent)?.[1];
  const appTag = tag ? undefined : APP_TAG_RE.exec(parent)?.[1];
  const active = appTag ?? tag, param = appTag ? 'builderapp' : 'builderctx';
  const root = appTag ? ROOT_URL : contextRoot(tag);
  if (specifier === 'three') return { url: active ? withTag(THREE_URL, active, param) : THREE_URL, shortCircuit: true };
  if (specifier.startsWith(CORE_IMPORT_PREFIX)) {
    const sub = specifier.slice(CORE_IMPORT_PREFIX.length);
    if (!sub || sub.includes('\\') || sub.split('/').some(part => !part || part === '.' || part === '..')) throw new Error(`invalid core import: ${specifier}`);
    const targetUrl = new URL(`core/${sub}`, root).href;
    return { url: active ? withTag(targetUrl, active, param) : targetUrl, shortCircuit: true };
  }
  if (specifier.startsWith('.') && specifier.endsWith('.js') && parent && isPluginUrl(parent)) {
    const cleanParent = parent.replace(/[?#].*$/, '');
    const candidateJs = fileURLToPath(new URL(specifier, cleanParent));
    if (!fs.existsSync(candidateJs)) {
      const candidateTs = candidateJs.slice(0, -3) + '.ts';
      const candidateUrl = pathToFileURL(candidateTs).href;
      if (isPluginUrl(candidateUrl) && fs.existsSync(candidateTs) && !fs.lstatSync(candidateTs).isSymbolicLink()) {
        return { url: active ? withTag(candidateUrl, active, param) : candidateUrl, shortCircuit: true };
      }
    }
  }
  const result = nextResolve(specifier, context);
  return active && (result.url.startsWith(root) || result.url.startsWith(THREE_PACKAGE_URL) || isPluginUrl(result.url)) && !TAG_RE.test(result.url) && (!appTag || !APP_TAG_RE.test(result.url))
    ? { ...result, url: withTag(result.url, active, param) } : result;
}

if (!globalThis.__builderHooks) {
  globalThis.__builderHooks = HOOKS_VERSION;
  registerHooks({
    resolve: resolveTagged,
    load(url, context, nextLoad) {
      const graph = moduleGraph(url), result = nextLoad(url, context);
      if (graph !== null) recordLoad(graph, urlFile(url), result.source);
      return result;
    },
  });
  if (moduleGraph(import.meta.url) === THREAD_GRAPH) recordLoad(THREAD_GRAPH, urlFile(import.meta.url), null);
}

const setGlobalLocation = (scope: { location?: unknown }, value: LocationStub): void => {
  if (value === undefined) delete scope.location; else scope.location = value;
};

function saveLocation(): { scope: { location?: unknown }; restore: () => void } {
  const scope = globalThis as unknown as { location?: unknown };
  const had = Object.prototype.hasOwnProperty.call(scope, 'location');
  const previous = scope.location;
  return { scope, restore: () => { if (had) scope.location = previous; else delete scope.location; } };
}

export class BuilderContext {
  readonly spec: ContextSpec;
  private generation = 0;
  private tag = '';
  private location: LocationStub;
  private modules: Map<string, AnyModule> | null = null;
  private loading: Promise<void> | null = null;
  private readonly rootUrl: string;

  constructor(spec: ContextSpec) {
    this.spec = spec;
    this.location = spec.callLocation;
    this.rootUrl = spec.root === undefined ? ROOT_URL : pathToFileURL(path.resolve(spec.root) + path.sep).href;
    if (spec.root !== undefined) rootByName.set(spec.name, this.rootUrl);
  }

  private runLoad(): Promise<void> {
    const run = this.load().finally(() => { if (this.loading === run) this.loading = null; });
    return this.loading = run;
  }

  load(): Promise<void> {
    return withLocationLock(async () => {
      if (this.spec.root !== undefined) rootByName.set(this.spec.name, this.rootUrl);
      this.generation = ++shared.generation;
      const tag = `${this.spec.name}.${this.generation}`;
      const modules = new Map<string, AnyModule>();
      const { scope, restore } = saveLocation();
      try {
        setGlobalLocation(scope, this.spec.loadLocation === undefined ? undefined : { ...this.spec.loadLocation });
        for (const entry of this.spec.entries) modules.set(entry, await import(withTag(new URL(entry, this.rootUrl).href, tag)) as AnyModule);
        for (const late of this.spec.lateEntries ?? []) {
          setGlobalLocation(scope, late.location === undefined ? undefined : { ...late.location });
          modules.set(late.path, await import(withTag(new URL(late.path, this.rootUrl).href, tag)) as AnyModule);
        }
        if (this.spec.loadPlugins) {
          setGlobalLocation(scope, this.spec.loadLocation === undefined ? undefined : { ...this.spec.loadLocation });
          const { ensureNodePluginsLoaded } = await import('./plugin_runtime.ts');
          await ensureNodePluginsLoaded({ ...(this.spec.root !== undefined ? { builderRoot: this.spec.root } : {}), graphTag: tag });
        }
      } catch (error) {
        forgetGraph(tag);
        throw error;
      } finally { restore(); }
      if (this.tag) forgetGraph(this.tag);
      this.tag = tag;
      this.modules = modules;
      this.location = this.spec.callLocation === undefined ? undefined : { ...this.spec.callLocation };
    });
  }

  ready(): Promise<void> { return this.loading ?? (this.modules !== null ? Promise.resolve() : this.runLoad()); }
  get loaded(): boolean { return this.modules !== null; }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- callers name the module type they load, a typed view of an untyped import
  module<T = AnyModule>(entry: string): T {
    const found = this.modules?.get(entry);
    if (!found) throw new Error(`Builder context ${this.spec.name} has not loaded ${entry}`);
    return found as T;
  }

  call<T>(action: () => T): T {
    const { scope, restore } = saveLocation();
    setGlobalLocation(scope, this.location);
    try { return action(); }
    finally {
      this.location = Object.prototype.hasOwnProperty.call(scope, 'location') ? scope.location as LocationStub : undefined;
      restore();
    }
  }

  stale(): boolean {
    const files = loadedByTag.get(this.tag);
    if (!files) return false;
    for (const [file, seen] of files) {
      let info: fs.BigIntStats;
      try { info = fs.statSync(file, { bigint: true }); } catch { return true; }
      if (info.size === seen.size && info.mtimeNs === seen.mtimeNs && info.ino === seen.ino) continue;
      let digest = '';
      try { digest = hashBytes(fs.readFileSync(file)); } catch { return true; }
      if (digest !== seen.sha256) return true;
      files.set(file, { size: info.size, mtimeNs: info.mtimeNs, ino: info.ino, sha256: digest });
    }
    return false;
  }

  async refresh(): Promise<boolean> {
    while (this.loading !== null) await this.loading;
    if (this.modules === null || !this.stale()) return false;
    await this.runLoad();
    return true;
  }

  close(): void {
    if (this.tag) forgetGraph(this.tag);
    this.tag = '';
    this.modules = null;
    if (this.spec.root !== undefined && rootByName.get(this.spec.name) === this.rootUrl) rootByName.delete(this.spec.name);
  }

  loadedFiles(): string[] { return [...(loadedByTag.get(this.tag)?.keys() ?? [])].sort(); }
}

const BUILDER_PAGE = { search: '', pathname: '/builder.html' };
export const SAMPLING_ENTRIES = ['core/playback-runtime.js', 'core/stage-timeline.js', 'core/playback-plan.js', 'core/instance.js', 'core/state.js', 'core/state-model.js', 'core/state-sequence.js'];

export const GATE = new BuilderContext({
  name: 'gate', loadLocation: undefined, callLocation: undefined, loadPlugins: true,
  entries: ['scripts/validate_sequence_doc.ts', 'scripts/cart_stations_node.ts'],
  lateEntries: SAMPLING_ENTRIES.map(entry => ({ path: entry, location: BUILDER_PAGE })),
});

const ALL = new Set<BuilderContext>([GATE]);
export const registerContext = (context: BuilderContext): BuilderContext => {
  ALL.add(context);
  return context;
};
export async function refreshAll(): Promise<string[]> {
  const reloaded: string[] = [];
  for (const context of ALL) if (await context.refresh()) reloaded.push(context.spec.name);
  return reloaded;
}
export function closeAll(): void {
  for (const context of ALL) context.close();
  const selfAppTag = appTagOf(import.meta.url);
  if (selfAppTag !== null) forgetGraph('app.' + selfAppTag);
}

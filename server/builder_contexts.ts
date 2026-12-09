import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import type { ResolveFnOutput, ResolveHookContext } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { THREE_PACKAGE_DIR } from '../pipeline/three_package.ts';

const BUILDER_ROOT = path.resolve(path.join(import.meta.dirname, '..'));
const ROOT_URL = pathToFileURL(BUILDER_ROOT + path.sep).href;
const THREE_PACKAGE_URL = pathToFileURL(THREE_PACKAGE_DIR + path.sep).href;
const THREE_URL = pathToFileURL(path.join(THREE_PACKAGE_DIR, 'build', 'three.module.js')).href;
const TAG_RE = /[?&]builderctx=([^&#]+)/;
const APP_TAG_RE = /[?&]builderapp=([^&#]+)/;

interface LoadedFile { size: bigint; mtimeNs: bigint; ino: bigint; sha256: string }

interface SharedState {
  loadedByTag: Map<string, Map<string, LoadedFile>>;
  rootByName: Map<string, string>;
  generation: number;
  loadQueue?: Promise<void>;
}

const HOOKS_VERSION = 2;

declare global {
  var __builderHooks: boolean | number | undefined;
  var __builderShared: SharedState | undefined;
}

const shared: SharedState = globalThis.__builderShared ??= { loadedByTag: new Map(), rootByName: new Map(), generation: 0 };
const loadedByTag = shared.loadedByTag;
const rootByName = shared.rootByName;

export const THREAD_GRAPH = 'thread';

function contextRoot(tag: string | undefined): string {
  return (tag && rootByName.get(tag.slice(0, tag.lastIndexOf('.')))) || ROOT_URL;
}

function withTag(url: string, tag: string, name = 'builderctx'): string {
  return url + (url.includes('?') ? '&' : '?') + name + '=' + tag;
}

export function appModuleUrl(file: string, tag: string): string {
  return withTag(pathToFileURL(file).href, tag, 'builderapp');
}

export function appTagOf(url: string): string | null {
  return APP_TAG_RE.exec(url)?.[1] ?? null;
}

export function appModuleFiles(tag: string): string[] {
  return [...(loadedByTag.get('app.' + tag)?.keys() ?? [])].sort();
}

export function moduleGraph(url: string): string | null {
  if (!url.startsWith('file:')) return null;
  const tag = TAG_RE.exec(url)?.[1];
  if (tag) return tag;
  const appTag = APP_TAG_RE.exec(url)?.[1];
  if (appTag) return 'app.' + appTag;
  return url.startsWith(ROOT_URL) || url.startsWith(THREE_PACKAGE_URL) ? THREAD_GRAPH : null;
}

function urlFile(url: string): string {
  return fileURLToPath(url.replace(/[?#].*$/, ''));
}

function recordLoad(graph: string, file: string, source: unknown): void {
  const files = loadedByTag.get(graph) ?? new Map<string, LoadedFile>();
  loadedByTag.set(graph, files);
  if (files.has(file)) return;
  try {
    const info = fs.statSync(file, { bigint: true });
    const bytes = source === null || source === undefined ? fs.readFileSync(file)
      : typeof source === 'string' ? Buffer.from(source, 'utf8') : Buffer.from(source as Uint8Array);
    files.set(file, { size: info.size, mtimeNs: info.mtimeNs, ino: info.ino, sha256: crypto.createHash('sha256').update(bytes).digest('hex') });
  } catch {
    files.set(file, { size: -1n, mtimeNs: -1n, ino: -1n, sha256: '' });
  }
}

export function forgetGraph(graph: string): void {
  loadedByTag.delete(graph);
}

function withLocationLock<T>(action: () => Promise<T>): Promise<T> {
  const previous = shared.loadQueue ?? Promise.resolve();
  let release = () => {};
  shared.loadQueue = new Promise<void>(resolve => { release = resolve; });
  return previous.then(action).finally(release);
}

type NextResolve = (specifier: string, context?: Partial<ResolveHookContext>) => ResolveFnOutput;

function resolveTagged(specifier: string, context: ResolveHookContext, nextResolve: NextResolve): ResolveFnOutput {
  const tag = TAG_RE.exec(context.parentURL ?? '')?.[1];
  const appTag = tag ? undefined : APP_TAG_RE.exec(context.parentURL ?? '')?.[1];
  if (appTag) {
    if (specifier === 'three') return { url: withTag(THREE_URL, appTag, 'builderapp'), shortCircuit: true };
    const result = nextResolve(specifier, context);
    if ((result.url.startsWith(ROOT_URL) || result.url.startsWith(THREE_PACKAGE_URL)) && !TAG_RE.test(result.url) && !APP_TAG_RE.test(result.url)) return { ...result, url: withTag(result.url, appTag, 'builderapp') };
    return result;
  }
  const root = contextRoot(tag);
  if (specifier === 'three') return { url: tag ? withTag(THREE_URL, tag) : THREE_URL, shortCircuit: true };
  const result = nextResolve(specifier, context);
  if (tag && (result.url.startsWith(root) || result.url.startsWith(THREE_PACKAGE_URL)) && !TAG_RE.test(result.url)) return { ...result, url: withTag(result.url, tag) };
  return result;
}

if (!globalThis.__builderHooks) {
  globalThis.__builderHooks = HOOKS_VERSION;
  registerHooks({
    resolve: resolveTagged,
    load(url, context, nextLoad) {
      const graph = moduleGraph(url);
      const result = nextLoad(url, context);
      if (graph !== null) recordLoad(graph, urlFile(url), result.source);
      return result;
    },
  });
  if (moduleGraph(import.meta.url) === THREAD_GRAPH) recordLoad(THREAD_GRAPH, urlFile(import.meta.url), null);
}

type LocationStub = { search: string; pathname: string; hostname?: string } | undefined;

export interface ContextSpec {
  name: string;
  loadLocation: LocationStub;
  callLocation: LocationStub;
  entries: string[];
  lateEntries?: { path: string; location: LocationStub }[];
  root?: string;
}

type AnyModule = Record<string, unknown>;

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

  load(): Promise<void> {
    return withLocationLock(async () => {
      if (this.spec.root !== undefined) rootByName.set(this.spec.name, this.rootUrl);
      shared.generation += 1;
      this.generation = shared.generation;
      const tag = `${this.spec.name}.${this.generation}`;
      const modules = new Map<string, AnyModule>();
      const scope = globalThis as unknown as { location?: unknown };
      const hadLocation = Object.prototype.hasOwnProperty.call(scope, 'location');
      const previous = scope.location;
      try {
        if (this.spec.loadLocation === undefined) delete scope.location;
        else scope.location = { ...this.spec.loadLocation };
        for (const entry of this.spec.entries) {
          modules.set(entry, await import(withTag(new URL(entry, this.rootUrl).href, tag)) as AnyModule);
        }
        for (const late of this.spec.lateEntries ?? []) {
          if (late.location === undefined) delete scope.location;
          else scope.location = { ...late.location };
          modules.set(late.path, await import(withTag(new URL(late.path, this.rootUrl).href, tag)) as AnyModule);
        }
      } catch (error) {
        forgetGraph(tag);
        throw error;
      } finally {
        if (hadLocation) scope.location = previous;
        else delete scope.location;
      }
      if (this.tag) forgetGraph(this.tag);
      this.tag = tag;
      this.modules = modules;
      this.location = this.spec.callLocation === undefined ? undefined : { ...this.spec.callLocation };
    });
  }

  ready(): Promise<void> {
    if (this.loading !== null) return this.loading;
    if (this.modules !== null) return Promise.resolve();
    const run = this.load().finally(() => { if (this.loading === run) this.loading = null; });
    this.loading = run;
    return run;
  }

  get loaded(): boolean {
    return this.modules !== null;
  }

  get generationTag(): string {
    return this.modules === null ? '' : this.tag;
  }

  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- callers name the module type they load, a typed view of an untyped import
  module<T = AnyModule>(entry: string): T {
    const found = this.modules?.get(entry);
    if (!found) throw new Error(`Builder context ${this.spec.name} has not loaded ${entry}`);
    return found as T;
  }

  call<T>(action: () => T): T {
    const scope = globalThis as unknown as { location?: unknown };
    const hadLocation = Object.prototype.hasOwnProperty.call(scope, 'location');
    const previous = scope.location;
    if (this.location === undefined) delete scope.location;
    else scope.location = this.location;
    try {
      return action();
    } finally {
      this.location = Object.prototype.hasOwnProperty.call(scope, 'location') ? scope.location as LocationStub : undefined;
      if (hadLocation) scope.location = previous;
      else delete scope.location;
    }
  }

  stale(): boolean {
    const files = loadedByTag.get(this.tag);
    if (!files) return false;
    for (const [file, seen] of files) {
      let info: fs.BigIntStats;
      try {
        info = fs.statSync(file, { bigint: true });
      } catch {
        return true;
      }
      if (info.size === seen.size && info.mtimeNs === seen.mtimeNs && info.ino === seen.ino) continue;
      let digest = '';
      try {
        digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
      } catch {
        return true;
      }
      if (digest !== seen.sha256) return true;
      files.set(file, { size: info.size, mtimeNs: info.mtimeNs, ino: info.ino, sha256: digest });
    }
    return false;
  }

  async refresh(): Promise<boolean> {
    while (this.loading !== null) await this.loading;
    if (this.modules === null || !this.stale()) return false;
    const run = this.load().finally(() => { if (this.loading === run) this.loading = null; });
    this.loading = run;
    await run;
    return true;
  }

  close(): void {
    if (this.tag) forgetGraph(this.tag);
    this.tag = '';
    this.modules = null;
    if (this.spec.root !== undefined && rootByName.get(this.spec.name) === this.rootUrl) {
      rootByName.delete(this.spec.name);
    }
  }

  loadedFiles(): string[] {
    return [...(loadedByTag.get(this.tag)?.keys() ?? [])].sort();
  }

  loadedHashes(): Map<string, string> {
    return new Map([...(loadedByTag.get(this.tag) ?? [])].map(([file, seen]) => [file, seen.sha256]));
  }
}

const BUILDER_PAGE = { search: '', pathname: '/builder.html' };

export const SAMPLING_ENTRIES = ['core/playback-runtime.js', 'core/stage-timeline.js', 'core/playback-plan.js', 'core/instance.js', 'core/state.js', 'core/state-model.js', 'core/state-sequence.js'];

export const GATE = new BuilderContext({
  name: 'gate',
  loadLocation: undefined,
  callLocation: undefined,
  entries: ['scripts/validate_sequence_doc.ts', 'scripts/cart_stations_node.ts'],
  lateEntries: SAMPLING_ENTRIES.map(entry => ({ path: entry, location: BUILDER_PAGE })),
});

const ALL = new Set<BuilderContext>([GATE]);

export function registerContext(context: BuilderContext): BuilderContext {
  ALL.add(context);
  return context;
}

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

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as checked from './checked.ts';
import * as errors from './errors.ts';
import { InputError, OperationError, errorText } from './errors.ts';
import * as files from './files.ts';
import * as jsonValue from './json_value.ts';
import * as rounding from './rounding.ts';
import * as text from './text.ts';
import * as runtimeModule from './runtime.ts';
import * as storageJson from './storage_json.ts';
import type * as revisionHistoryModule from './studio_revision_history.ts';

type Dict = Record<string, unknown>;
export const EXTENSIONS_ENV = 'MONOLITH_STUDIO_EXTENSIONS', CLIENT_PREFIX = '/ext/';
export const LIB = { checked, errors, files, jsonValue, rounding, text, runtime: runtimeModule, storageJson, revisionHistory: {} as typeof revisionHistoryModule };
export const provideRevisionHistory = (revisionHistory: typeof revisionHistoryModule): void => {
  Object.assign(LIB.revisionHistory, revisionHistory);
};
export type Lib = typeof LIB;

export interface RouteContext {
  readonly method: string;
  readonly path: string;
  readonly route: string;
  readonly query: Map<string, string[]>;
  readonly client: string;
  header(name: string): string | null;
  contentLength(): number;
  actor(): { actorId: string; role: string; isMaintainer: boolean };
  authorize(docKind: string, dataset: string | null, action: string): { actorId: string; role: string; isMaintainer: boolean };
  payload(): Promise<Dict>;
  body(size: number): Promise<Buffer>;
  loopback(): boolean;
  sameOrigin(): boolean;
  sendJson(status: number, value: unknown): void;
  send(status: number, headers: [string, string][], body: Buffer | null): void;
  sendFile(file: string, contentType?: string): void;
  sendError(status: number, message?: string | null): void;
  sendAuthError(error: unknown): void;
  onClose(listener: () => void): () => void;
  answered(): boolean;
  gone(): boolean;
}
export type RouteHandler = (context: RouteContext) => void | Promise<void>;
export interface StepNotesProvider {
  merge(dataset: string, sequence: Dict, opOf?: (stepKey: string) => string): void;
  holds(dataset: string): boolean;
  snapshot?(dataset: string): string | null
}
export type MetaFields = (fields: Dict) => Dict;
export interface HostServices extends Dict { appDir: string; stateRoot: string; dataRoot?: () => string }
export interface ExtensionHost {
  readonly lib: Lib;
  readonly appDir: string;
  readonly stateRoot: string;
  readonly services: HostServices;
  addRoute(method: 'GET' | 'POST', route: string, handler: RouteHandler): void;
  setMetaFields(fields: MetaFields): void;
  setStepNotes(provider: StepNotesProvider): void;
  addDocKind(kind: string, options: { contributorActions: string[]; unscoped?: string[] }): void;
  addClientRoot(name: string, directory: string): void;
  addClientModule(url: string, kind?: 'module' | 'style'): void;
  note(line: string): void;
  addMemoryReport(name: string, report: () => Dict): void;
}
export interface Extension { register(host: ExtensionHost): void | Promise<void> }
interface Loaded { spec: string; name: string }

const registry = {
  loaded: [] as Loaded[], routes: new Map<string, RouteHandler>(), metaFields: null as MetaFields | null, stepNotes: null as StepNotesProvider | null,
  docKinds: new Set<string>(), clientRoots: new Map<string, string>(), clientModules: [] as { url: string; kind: 'module' | 'style' }[], notes: [] as string[], memory: new Map<string, () => Dict>(),
};

export function resetExtensions(): void {
  registry.loaded = [];
  registry.routes.clear();
  registry.metaFields = null;
  registry.stepNotes = null;
  registry.docKinds.clear();
  registry.clientRoots.clear();
  registry.clientModules = [];
  registry.notes = [];
  registry.memory.clear();
}
export const specsFromEnv = (env: NodeJS.ProcessEnv = process.env): string[] => String(env[EXTENSIONS_ENV] ?? '').split(path.delimiter).map(item => item.trim()).filter(Boolean);
const routeKey = (method: string, route: string): string => method.toUpperCase() + ' ' + route;

export async function registerExtension(extension: Extension, spec: string, services: HostServices): Promise<void> {
  if (typeof extension.register !== 'function') throw new InputError(`${spec} exports no register(host)`);
  await extension.register({
    lib: LIB, appDir: services.appDir, stateRoot: services.stateRoot, services,
    addRoute(method, route, handler) {
      if (method !== 'GET' && method !== 'POST') throw new InputError(`extension route ${route}: method must be GET or POST`);
      if (!route.startsWith('/') || route.includes('?') || route.startsWith(CLIENT_PREFIX)) throw new InputError(`extension route ${route} is not a plain path outside ${CLIENT_PREFIX}`);
      const key = routeKey(method, route);
      if (registry.routes.has(key)) throw new InputError(`extension route ${key} is already answered`);
      registry.routes.set(key, handler);
    },
    setMetaFields(fields) {
      if (registry.metaFields !== null) throw new InputError('revision meta fields are already extended');
      registry.metaFields = fields;
    },
    setStepNotes(provider) {
      if (registry.stepNotes !== null) throw new InputError('step notes already have a provider');
      registry.stepNotes = provider;
    },
    addDocKind(kind) {
      if (!/^[a-z][a-z0-9_-]*$/.test(kind) || registry.docKinds.has(kind)) throw new InputError(`document kind ${kind} is invalid or already known`);
      registry.docKinds.add(kind);
    },
    addClientRoot(name, directory) {
      if (!/^[A-Za-z0-9_-]+$/.test(name) || name === 'manifest' || registry.clientRoots.has(name)) throw new InputError(`client root ${name} is invalid or already served`);
      registry.clientRoots.set(name, path.resolve(directory));
    },
    addClientModule(url, kind = 'module') {
      if (!url.startsWith(CLIENT_PREFIX)) throw new InputError(`client module ${url} is not under ${CLIENT_PREFIX}`);
      registry.clientModules.push({ url, kind });
    },
    note(line) { registry.notes.push(line); },
    addMemoryReport(name, report) {
      if (!name || registry.memory.has(name)) throw new InputError(`memory report ${name} is empty or already registered`);
      registry.memory.set(name, report);
    },
  });
  registry.loaded.push({ spec, name: path.basename(spec) });
}

export function memoryReports(): Dict {
  const out: Dict = {};
  for (const [name, report] of registry.memory) {
    try {
      out[name] = report();
    } catch (error) {
      out[name] = { error: errorText(error) };
    }
  }
  return out;
}

export async function loadExtensions(specs: readonly string[], services: HostServices): Promise<Loaded[]> {
  for (const spec of specs) {
    const url = /^file:/i.test(spec) ? spec : pathToFileURL(path.resolve(spec)).href;
    await registerExtension(await import(url) as Extension, spec, services);
  }
  return [...registry.loaded];
}

export const extensionNotes = (): string[] => [...registry.notes];
export const extensionRoute = (method: string, route: string): RouteHandler | undefined => registry.routes.get(routeKey(method, route));
export const metaFields = (): MetaFields | null => registry.metaFields;
export const stepNotes = (): StepNotesProvider | null => registry.stepNotes;
export const clientManifest = (): Dict => ({ version: 1, modules: registry.clientModules.map(item => ({ ...item })) });
export const servesClient = (): boolean => registry.clientRoots.size > 0 || registry.clientModules.length > 0;

const CLIENT_TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8', '.png': 'image/png',
};

export function clientFile(route: string): { file: string; body: Buffer; contentType: string } | null {
  if (!route.startsWith(CLIENT_PREFIX)) return null;
  const rest = route.slice(CLIENT_PREFIX.length), slash = rest.indexOf('/');
  const root = slash > 0 ? registry.clientRoots.get(rest.slice(0, slash)) : undefined;
  if (root === undefined) return null;
  let relative: string;
  try { relative = decodeURIComponent(rest.slice(slash + 1)); } catch { return null; }
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) return null;
  const ext = path.extname(target).toLowerCase(), contentType = CLIENT_TYPES[ext];
  if (contentType === undefined) return null;
  if (fs.existsSync(target) && fs.statSync(target).isFile()) return { file: target, body: fs.readFileSync(target), contentType };
  if (ext !== '.js') return null;
  const source = target.slice(0, -3) + '.ts';
  if (!fs.existsSync(source)) return null;
  const strip = (process.getBuiltinModule('node:module') as { stripTypeScriptTypes?: (code: string, options?: Dict) => string }).stripTypeScriptTypes;
  if (typeof strip !== 'function') throw new OperationError('this Node cannot strip TypeScript types for an extension browser module');
  return { file: source, body: Buffer.from(strip(fs.readFileSync(source, 'utf8'), { mode: 'strip' }), 'utf8'), contentType };
}

import type * as THREE from 'three';
import type { BuildMatrix } from './build-lanes.js';

export const OVERLAY_LAYER = 1;
const PLUGIN_MODULE_RE = /^\.\/(?:_runtime\/[a-f0-9]{64}\/)?plugins\/[a-z0-9][a-z0-9-]*\/.+\.m?js$/;

export interface ContextBox {
  min: [number, number, number];
  max: [number, number, number];
}

export interface GeneratorContext {
  dataset: { generated?: unknown; printer?: unknown } | null | undefined;
  matrix: BuildMatrix | null | undefined;
  config: Record<string, string>;
  cfgSize: Record<string, number> | null | undefined;
}

export interface GeneratorBomLine {
  name: string;
  quantity: number;
  include: string;
  componentId: string;
  category?: string;
}

export interface GeneratorCutFile {
  name: string;
  text: string;
  quantity: number;
  include: string;
}

export interface ConfigNoticeContext {
  dataset: { generated?: unknown; printer?: unknown } | null | undefined;
  matrix: BuildMatrix;
  config: Record<string, string>;
  activeTab: string;
  liveTabs: readonly { id: string }[];
}

export interface ConfigNoticeItem {
  key: string;
  text: string;
}

export interface GeneratorPlugin {
  readonly id: string;
  bomLines?(ctx: GeneratorContext): GeneratorBomLine[];
  cutFiles?(ctx: GeneratorContext): GeneratorCutFile[];
  contributorReferenceBox?(ctx: GeneratorContext): ContextBox | null;
  upgradeConfigCode?(matrix: BuildMatrix, code: unknown): unknown;
  configNotices?(ctx: ConfigNoticeContext): ConfigNoticeItem[];
  previewKeys?(row: { componentId?: string }, registry: ReadonlyMap<string, { name?: string }>): string[] | null;
}

export interface SceneGeneratorLoadContext {
  ds: { generated?: unknown; printer?: unknown; project?: unknown } | null | undefined;
  models: unknown;
}

export interface SceneGeneratorPlugin {
  readonly id: string;
  readonly phase: 'before-contributors' | 'after-contributors';
  applies(ds: { generated?: unknown; printer?: unknown } | null | undefined): boolean;
  load(ctx: SceneGeneratorLoadContext): Promise<void>;
  sync(): { registryChanged: boolean };
  dispose(): void;
  boxKey?(): string;
  syncCameraLayers?(camera: THREE.Camera | null | undefined): void;
  showOverlayLayers?(camera: THREE.Camera): () => void;
}

export interface ContextDeclared {
  generator: string;
  region?: unknown;
  choices?: Record<string, string>;
  compare?: Record<string, string>;
  standoff?: Record<string, number>;
  subjects?: string[];
}

export interface ContextProblem {
  code: string;
  message: string;
  alternatives?: string[];
}

export type ContextSampleResult =
  | { ok: true; input: unknown; box: ContextBox; subject: boolean }
  | { ok: false; problem: ContextProblem };

export interface ContextBrowserHost {
  onReady?: (() => void) | null;
  sequence?: unknown;
}

export interface ContextNodeHost {
  builderRoot: string;
  standardComponentsDir: string | null;
  readBytes: (relative: string) => Uint8Array;
}

export interface ContextGeneratorPlugin {
  readonly id: string;
  readonly smartKind: string;
  readonly hostAxes?: Readonly<Record<string, string>>;
  normalizeDeclared(raw: Readonly<Record<string, unknown>>): {
    region?: unknown;
    standoff?: Record<string, number>;
    problems: string[];
  };
  specProblems(spec: unknown): string[];
  resolveSample(args: {
    matrix: BuildMatrix;
    hostParams: Readonly<Record<string, unknown>>;
    declared: ContextDeclared;
    sampleLabel: string;
    joinId: string;
  }): ContextSampleResult;
  compileRecord(
    declared: ContextDeclared,
    inputs: readonly { when: Record<string, string[]>; input: unknown }[],
  ): { initialState: string; context: unknown };
  clipWindow(
    spec: unknown,
    config: Readonly<Record<string, string>>,
    dimensions: Readonly<Record<string, number>>,
  ): ContextBox | null;
  prepareBrowser?: (host: ContextBrowserHost) => Promise<void>;
  prepareNode?: (host: ContextNodeHost) => Promise<void>;
}

export interface ScenePlacement {
  kind: string;
  [field: string]: unknown;
}

export interface ScenePlacementRule {
  readonly kind: string;
  problems?(placement: Readonly<ScenePlacement>): string[];
  matrix(placement: Readonly<ScenePlacement>, config: Readonly<Record<string, unknown>>): number[];
}

export interface RouteShape {
  project: string;
  code: string;
  view: string;
  stage: string;
  step: number;
  page: number;
}

export interface RouteResolverPlugin {
  readonly id: string;
  resolveRoute?(route: Readonly<RouteShape>): Partial<RouteShape> | null | undefined;
  resolvePickTokens?(tokens: readonly string[]): string[] | null | undefined;
  resolveStorageKey?(kind: string, key: string): string | null | undefined;
}

const generators = new Map<string, GeneratorPlugin>();
const scenes = new Map<string, SceneGeneratorPlugin>();
const contextsById = new Map<string, ContextGeneratorPlugin>();
const contextsByKind = new Map<string, ContextGeneratorPlugin>();
const placements = new Map<string, ScenePlacementRule>();
const routeResolvers = new Map<string, RouteResolverPlugin>();

export function registerGeneratorPlugin(plugin: GeneratorPlugin): void {
  generators.set(plugin.id, plugin);
}
export const generatorPlugin = (id: unknown): GeneratorPlugin | null =>
  typeof id === 'string' && id ? generators.get(id) ?? null : null;

export function registerSceneGenerator(plugin: SceneGeneratorPlugin): void {
  scenes.set(plugin.id, plugin);
}
export const sceneGenerators = (phase?: SceneGeneratorPlugin['phase']): SceneGeneratorPlugin[] =>
  [...scenes.values()].filter(item => !phase || item.phase === phase);

export function registerScenePlacement(rule: ScenePlacementRule): void {
  placements.set(rule.kind, rule);
}

export function registerRouteResolver(plugin: RouteResolverPlugin): void {
  routeResolvers.set(plugin.id, plugin);
}

export function unregisterRouteResolver(id: string): void {
  routeResolvers.delete(id);
}

export function resolvePluginRoute<T extends RouteShape>(route: T): T {
  let current: T = { ...route };
  for (const resolver of routeResolvers.values()) {
    const patch = resolver.resolveRoute?.(current);
    if (!patch) continue;
    current = {
      ...current,
      ...(typeof patch.project === 'string' ? { project: patch.project } : {}),
      ...(typeof patch.code === 'string' ? { code: patch.code } : {}),
      ...(typeof patch.view === 'string' ? { view: patch.view } : {}),
      ...(typeof patch.stage === 'string' ? { stage: patch.stage } : {}),
      ...(typeof patch.step === 'number' && Number.isFinite(patch.step) ? { step: patch.step } : {}),
      ...(typeof patch.page === 'number' && Number.isFinite(patch.page) ? { page: patch.page } : {}),
    };
  }
  return current;
}

export function resolvePluginPickTokens(tokens: readonly string[]): string[] {
  let current = [...tokens];
  for (const resolver of routeResolvers.values()) {
    const next = resolver.resolvePickTokens?.(current);
    if (Array.isArray(next)) current = [...next];
  }
  return current;
}

export function resolvePluginStorageKey(kind: string, key: string): string {
  let current = key;
  for (const resolver of routeResolvers.values()) {
    const next = resolver.resolveStorageKey?.(kind, current);
    if (typeof next === 'string' && next.length > 0) current = next;
  }
  return current;
}

export function scenePlacementMatrix(placement: Readonly<ScenePlacement> | undefined, config: Readonly<Record<string, unknown>> = {}): number[] | undefined {
  if (!placement) return undefined;
  const rule = placements.get(placement.kind);
  if (!rule) throw new Error(`no site plugin places scene assets of kind ${placement.kind}`);
  const problems = rule.problems?.(placement) ?? [];
  if (problems.length) throw new Error(`scene placement ${placement.kind}: ${problems.join('; ')}`);
  const matrix = rule.matrix(placement, config);
  if (!Array.isArray(matrix) || matrix.length !== 16 || !matrix.every(value => typeof value === 'number' && Number.isFinite(value))) {
    throw new Error(`scene placement ${placement.kind} returned no 4 by 4 matrix`);
  }
  return matrix;
}

export function registerContextGenerator(plugin: ContextGeneratorPlugin): void {
  contextsById.set(plugin.id, plugin);
  contextsByKind.set(plugin.smartKind, plugin);
}
export const contextGenerator = (id: unknown): ContextGeneratorPlugin | null =>
  typeof id === 'string' && id ? contextsById.get(id) ?? null : null;
export const contextGeneratorByKind = (kind: unknown): ContextGeneratorPlugin | null =>
  typeof kind === 'string' && kind ? contextsByKind.get(kind) ?? null : null;
export const registeredContextGeneratorIds = (): string[] => [...contextsById.keys()].sort();
export const isContextGeneratorKind = (kind: unknown): boolean => contextGeneratorByKind(kind) !== null;
export const contextTarget = (kind: string, id: string): string => `${kind}|${id}`;
export function parseContextTarget(target: string): { kind: string; id: string; generator: ContextGeneratorPlugin } | null {
  const bar = target.indexOf('|');
  if (bar <= 0) return null;
  const kind = target.slice(0, bar);
  const gen = contextGeneratorByKind(kind);
  return gen ? { kind, id: target.slice(bar + 1), generator: gen } : null;
}
export const isContextSmartRecord = (record: { kind: string; role?: string; context?: unknown }): boolean =>
  record.context !== undefined || record.role === 'narration' || isContextGeneratorKind(record.kind);

export function syncCameraLayers(camera: THREE.Camera | null | undefined): void {
  for (const scene of scenes.values()) scene.syncCameraLayers?.(camera);
}

export function showOverlayLayers(camera: THREE.Camera): () => void {
  const restores: (() => void)[] = [];
  for (const scene of scenes.values()) {
    if (scene.showOverlayLayers) restores.push(scene.showOverlayLayers(camera));
  }
  return () => {
    for (let i = restores.length - 1; i >= 0; i--) restores[i]?.();
  };
}

export function sceneGeneratorBoxKey(): string {
  const keys: string[] = [];
  for (const scene of scenes.values()) {
    const key = scene.boxKey?.();
    if (key) keys.push(key);
  }
  return keys.join('|');
}

export function generatorBomLines(ctx: GeneratorContext): GeneratorBomLine[] {
  return generatorPlugin(ctx.dataset?.generated)?.bomLines?.(ctx) ?? [];
}

export function generatorCutFiles(ctx: GeneratorContext): GeneratorCutFile[] {
  return generatorPlugin(ctx.dataset?.generated)?.cutFiles?.(ctx) ?? [];
}

export function generatorReferenceBox(ctx: GeneratorContext): ContextBox | null {
  return generatorPlugin(ctx.dataset?.generated)?.contributorReferenceBox?.(ctx) ?? null;
}

export function upgradeConfigCode(matrix: BuildMatrix | null | undefined, code: unknown, ds: { generated?: unknown; printer?: unknown } | null | undefined): unknown {
  if (!matrix) return code;
  const plugin = generatorPlugin(ds?.generated);
  return plugin?.upgradeConfigCode ? plugin.upgradeConfigCode(matrix, code) : code;
}

export function pluginConfigNotices(ctx: ConfigNoticeContext): ConfigNoticeItem[] {
  const out: ConfigNoticeItem[] = [];
  const plugin = generatorPlugin(ctx.dataset?.generated);
  if (plugin?.configNotices) out.push(...plugin.configNotices(ctx));
  return out;
}

export function resolveBomPreviewKeys(row: { componentId?: string }, registry: ReadonlyMap<string, { name?: string }>): string[] | null {
  for (const plugin of generators.values()) {
    const keys = plugin.previewKeys?.(row, registry);
    if (keys !== undefined && keys !== null) return keys;
  }
  return null;
}

export function readDeclaredPluginUrls(): string[] | null {
  if (typeof document === 'undefined') return null;
  const el = document.getElementById('builder-plugins');
  if (!el) return null;
  const parsed = JSON.parse(el.textContent || '{}') as { version?: unknown; modules?: unknown };
  if (parsed.version !== 1 || !Array.isArray(parsed.modules)) throw new Error('invalid builder-plugins manifest');
  const urls: string[] = [];
  for (const entry of parsed.modules) {
    if (typeof entry !== 'string' || !PLUGIN_MODULE_RE.test(entry) || entry.includes('..') || entry.includes('?') || entry.includes('#')) {
      throw new Error(`invalid plugin module path: ${String(entry)}`);
    }
    urls.push(entry);
  }
  return urls;
}

let sitePluginsPromise: Promise<boolean> | null = null;
export function loadSitePlugins(): Promise<boolean> {
  if (sitePluginsPromise) return sitePluginsPromise;
  sitePluginsPromise = (async () => {
    const urls = readDeclaredPluginUrls();
    if (!urls) return false;
    const base = typeof document !== 'undefined' && document.baseURI ? document.baseURI : new URL('..', import.meta.url).href;
    for (const rel of urls) {
      const moduleUrl = new URL(rel, base).href;
      const mod = await import(moduleUrl) as { register?: () => void | Promise<void> };
      if (typeof mod.register === 'function') await mod.register();
    }
    return true;
  })();
  return sitePluginsPromise;
}

export async function ensureBrowserPlugins(_need?: string): Promise<void> {
  await loadSitePlugins();
}

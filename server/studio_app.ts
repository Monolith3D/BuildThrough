import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import v8 from 'node:v8';
import { parseCatalogue, type CatalogueSnapshot } from '../core/catalogue.ts';
import { parsePairFileName, summarizePairMatrix, validatePairMatrixDocument, type PairMatrixDocument } from '../core/pair-matrix.ts';
import { stripInternalJsonFields } from '../pipeline/builder_deploy_policy.ts';
import * as browserBuild from './browser_build.ts';
import { appTagOf, closeAll as closeBuilderContexts, refreshAll } from './builder_contexts.ts';
import { at, must } from './checked.ts';
import { FileSystemError, InputError, OperationError, StaleRevError, errorText } from './errors.ts';
import { isDir, isFile, isInside, isSymlink, mtimeSeconds, readBytes, readText, resolvePath, samePath, slashRelative } from './files.ts';
import { compareCodePoints, filledText, integerFrom, isObject, show } from './json_value.ts';
import { runtime } from './runtime.ts';
import { decodeUtf8, dumps, isInt, parse, parseBytes } from './storage_json.ts';
import { trimText } from './text.ts';
import * as extensions from './extensions.ts';
import { AuthorizationError, LOCAL_ACTOR } from './studio_authz.ts';
import * as configure from './studio_configure.ts';
import * as localState from './studio_local_state.ts';
import * as revisionHistory from './studio_revision_history.ts';
import { gateReady, setGateDataRoot } from './studio_sequence_gate.ts';
import * as builderProjectProjection from '../pipeline/builder_project_projection.ts';
import * as builderSequenceProjection from '../pipeline/builder_sequence_projection.ts';
import * as builderVersion from '../pipeline/builder_version.ts';
import * as datasetRegistry from '../pipeline/dataset_registry.ts';
import { configureRegistryBackupRoot } from '../pipeline/dataset_registry_write.ts';
import { LOCAL_SETTINGS_NAME, localShare, mergeLocalBuilderSettings } from './dataset_documents.ts';
import { BUILDER_FILES, DATA_DIR, PROJECTS_DIR, areaFolder, areaFolderRel, builderFile, builderRegistry, dataArea, documentPath, folderName, pairsDir, projectSource, projectsRoots, settingsWithProjects, type ProjectFileKind } from './project_files.ts';
import { loadTheme, themePage, themeSettings, type SiteTheme } from './theme.ts';
import { PLUGINS_DIR, loadPlugins, pluginBrowserFile, pluginsPage, type SitePlugin } from './plugins.ts';
import { ensureNodePluginsLoaded } from './plugin_runtime.ts';
import { siteGlobalLook } from './global_look.ts';
import { threePackageFile } from '../pipeline/three_package.ts';
import { PART_STEP_DIR, hardwarePackStepFile, libraryPartNames } from '../pipeline/standard_components.ts';

type Dict = Record<string, unknown>;

export const MAX_CATALOGUE_BYTES = 8 * 1024 * 1024;
export interface PublishedCatalogue { snapshot: CatalogueSnapshot; json: string; etag: string }
export class CatalogueConflict extends Error {}

function cataloguePublication(value: unknown): PublishedCatalogue {
  const snapshot = parseCatalogue(value), json = JSON.stringify(snapshot);
  if (Buffer.byteLength(json) > MAX_CATALOGUE_BYTES) throw new Error('Catalogue exceeds size limit');
  return { snapshot, json, etag: '"' + crypto.createHash('sha256').update(json).digest('hex') + '"' };
}

export class CatalogueStore {
  private lastGood: PublishedCatalogue | null = null;
  readonly filename: string;
  constructor(filename: string) { this.filename = filename; }
  read(): PublishedCatalogue | null {
    for (const file of [this.filename, this.filename + '.last-good']) {
      if (file !== this.filename && this.lastGood) return this.lastGood;
      try {
        if (fs.statSync(file).size > MAX_CATALOGUE_BYTES) continue;
        return this.lastGood = cataloguePublication(JSON.parse(fs.readFileSync(file, 'utf8')) as unknown);
      } catch {}
    }
    return this.lastGood;
  }
  publish(value: unknown, expectedEtag?: string): PublishedCatalogue {
    const next = cataloguePublication(value);
    fs.mkdirSync(path.dirname(this.filename), { recursive: true });
    const lock = this.filename + '.lock';
    let fd: number;
    try {
      fd = fs.openSync(lock, 'wx');
    } catch {
      throw new CatalogueConflict('Another catalogue publication is in progress');
    }
    try {
      const current = this.read();
      if (current?.snapshot.records.length && !next.snapshot.records.length) throw new Error('Refusing to replace a populated catalogue with an empty import');
      if (expectedEtag !== undefined && expectedEtag !== (current?.etag ?? '*')) throw new CatalogueConflict('Catalogue changed since review');
      for (const [dst, body] of [[this.filename + '.last-good', current?.json ?? next.json], [this.filename, next.json]] as const) {
        const temp = `${dst}.${crypto.randomUUID()}.tmp`;
        try {
          fs.writeFileSync(temp, body, { encoding: 'utf8', flag: 'wx' });
          fs.renameSync(temp, dst);
        }
        finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
      }
      return this.lastGood = next;
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(lock);
    }
  }
}

let configuredCatalogue: CatalogueStore | undefined;
function configuredCatalogueStore(): CatalogueStore | null {
  const filename = process.env.MONOLITH_CATALOGUE_PATH;
  if (!filename) return null;
  if (!path.isAbsolute(filename)) throw new Error('MONOLITH_CATALOGUE_PATH must be absolute');
  if (configuredCatalogue?.filename !== filename) configuredCatalogue = new CatalogueStore(filename);
  return configuredCatalogue;
}

const SHARE_RUNTIME = ['builder.html', 'favicon.svg', 'builder/', 'core/', 'assets/', 'vendor/three/', PLUGINS_DIR];
const SHARE_COMMON = [BUILDER_FILES.siteRegistry, BUILDER_FILES.settings, BUILDER_FILES.globalLook, BUILDER_FILES.libraryNames, BUILDER_FILES.rules, BUILDER_FILES.library];
const SHARE_GLOBAL_LOOK = path.posix.basename(BUILDER_FILES.globalLook, '.json');
const DEFAULT_GLOBAL_LOOK: Dict = { version: 2, _rev: 0, exposure: 1, env: 1, mats: {}, materialNames: {}, light: {}, lightV: 10, matV: 7 };
function globalLookDoc(target: string): Dict | null {
  if (!samePath(target, builderFile(appState.dataRoot, 'globalLook'))) return null;
  return siteGlobalLook(appState.dataRoot, () => ({ ...DEFAULT_GLOBAL_LOOK })) ?? (fs.existsSync(target) ? null : DEFAULT_GLOBAL_LOOK);
}
const DEFAULT_BUILDER_SETTINGS: Dict = { version: 1, _rev: 0, projectAvailability: {}, unlistedSurfaces: {}, withheldSurfacePaths: {}, phaseSurfaces: {}, cfgCameraDir: [0, 0.577858, 0.816137], projectPresentation: {}, stageReleases: {} };
const SHARE_DOCS = (['sequence', 'authored', 'look', 'form', 'builderCopy'] as const).map(kind => dataArea(areaFolderRel(kind)));
const SHARE_ROUTES = new Map(Object.entries({
  '/catalogue.json': '', '/builder-version.json': '', '/load-settings': 'name',
  '/load-builder-project': 'dataset', '/load-builder-copy': 'dataset', '/load-form': 'dataset', '/load-look': 'dataset',
  '/load-sequence': 'dataset', '/load-configure': 'dataset', '/load-configuration': 'dataset', '/source-revisions': 'dataset',
}));

function sharedNames(registry: Dict): { keys: Set<string>; projects: Set<string> } {
  const keys = new Set<string>(), projects = new Set<string>();
  for (const [id, row] of Object.entries(isObject(registry['datasets']) ? registry['datasets'] : {})) {
    const fields = isObject(row) ? row : {};
    keys.add(id);
    if (typeof fields['seq'] === 'string' && fields['seq']) keys.add(fields['seq']);
    projects.add((typeof fields['project'] === 'string' && fields['project']) || id);
  }
  return { keys, projects };
}

function readValidatedPairDocument(name: string, projects: ReadonlySet<string>): PairMatrixDocument | null {
  const root = pairsDir();
  if (!root || !isDir(root)) return null;
  const parsed = parsePairFileName(name);
  if (!parsed || !projects.has(parsed[0]) || !projects.has(parsed[1])) return null;
  const file = resolvePath(path.join(root, name));
  if (!isInside(file, resolvePath(root)) || !isFile(file) || isSymlink(file)) return null;
  try {
    const doc = parseBytes(readBytes(file));
    if (validatePairMatrixDocument(doc, { fileName: name }).length) return null;
    return doc as unknown as PairMatrixDocument;
  } catch {
    return null;
  }
}

function sharedPath(rel: string, registry: Dict): boolean {
  const parts = rel.split('/');
  if (parts.some(p => p.startsWith('.')) || rel === BUILDER_FILES.localRegistry) return false;
  if ([...SHARE_RUNTIME, ...SHARE_COMMON].some(item => item.endsWith('/') ? rel.startsWith(item) : rel === item)) return true;
  const [top, area = '', name = '', ...rest] = parts;
  if (`${top ?? ''}/` !== DATA_DIR) return false;
  const { keys, projects } = sharedNames(registry);
  if (area === dataArea(PROJECTS_DIR)) return projects.has(name) && rest.length > 0;
  if (area === dataArea(BUILDER_FILES.pairs)) {
    if (!rest.length) return readValidatedPairDocument(name, projects) !== null;
    if (rest.length >= 2 && rest[0] === 'parts') {
      const pairDoc = readValidatedPairDocument(`${name}.json`, projects);
      const assetRel = rest.join('/');
      return pairDoc !== null && (pairDoc.extra ?? []).some(e => e.asset === assetRel);
    }
    return false;
  }
  return SHARE_DOCS.includes(area) && !rest.length && name.endsWith('.json') && keys.has(name.slice(0, -5));
}

function sharedRequest(method: string, route: string, query: ReadonlyMap<string, string[]>, rel: string | null, registry: Dict): boolean {
  if (method !== 'GET' && method !== 'HEAD') return false;
  const field = SHARE_ROUTES.get(route);
  if (field === undefined) return rel !== null && sharedPath(rel, registry);
  const value = query.get(field)?.[0] ?? '';
  if (field === 'name') return (value || 'builder') === 'builder';
  return !field || sharedNames(registry).keys.has(value) || (route === '/load-look' && value === SHARE_GLOBAL_LOOK);
}

export const APP_DIR = resolvePath(path.join(import.meta.dirname, '..'));
export const SERVE_SCRIPT = path.join(APP_DIR, 'scripts', 'serve.ts');
export const DEFAULT_PORT = 8785;
const SHARED_UI_ASSETS: Record<string, string> = Object.fromEntries(
  ['monolith-ui-contracts.css', 'monolith-ui-primitives.css', 'monolith-ui-primitives.js'].map(f => [`assets/${f}`, path.join(APP_DIR, 'assets', f)]),
);
const OPTIONAL_PROJECT_FILES: readonly ProjectFileKind[] = ['faceGroups', 'smartObjects', 'members', 'partNames', 'composition', 'introduction', 'primer', 'sizeRecipe', 'sizePlayback', 'frameCatalog', 'thumbnail', 'payload'];
const PRINTER_BASES_INDEX = `${DATA_DIR}_printers/bases.local.json`;

function injectAbsentFiles(html: string, files: readonly string[]): string {
  if (!files.length || html.split('</head>').length !== 2) return html;
  const tag = '<script type="application/json" id="builder-absent-files">' + JSON.stringify({ version: 1, files }).replace(/</g, '\\u003c') + '</script>';
  return html.replace('</head>', () => tag + '</head>');
}

extensions.provideRevisionHistory(revisionHistory);
const APP_TAG = appTagOf(import.meta.url);
const rootDirs = (root: string) => ({
  studioDir: root, dataRoot: root, authDir: areaFolder(root, 'authored'), lookDir: areaFolder(root, 'look'),
  builderCopyDir: areaFolder(root, 'builderCopy'), formDir: areaFolder(root, 'form'),
  settingsDir: path.dirname(builderFile(root, 'settings')), sequenceDir: areaFolder(root, 'sequence'),
});

export const appState = {
  processStartedAt: runtime().time(), serveScriptMtimeAtStart: mtimeSeconds(SERVE_SCRIPT, true), ...rootDirs(APP_DIR),
  readonly: false, shared: null as string[] | null, serverBound: false, extensionSpecs: [] as string[], theme: null as SiteTheme | null, plugins: [] as SitePlugin[],
};

export interface CarriedState {
  processStartedAt: number;
  serveScriptMtimeAtStart: number;
  readonly: boolean;
  shared: string[] | null;
  extensionSpecs: string[];
  theme?: string | null;
  plugins?: string[];
}

export const exportState = (): CarriedState => ({
  processStartedAt: appState.processStartedAt, serveScriptMtimeAtStart: appState.serveScriptMtimeAtStart,
  readonly: appState.readonly, shared: appState.shared, extensionSpecs: [...appState.extensionSpecs],
  theme: appState.theme?.dir ?? null, plugins: appState.plugins.map(plugin => plugin.dir),
});

export function adoptState(carried: CarriedState): Dict {
  appState.processStartedAt = carried.processStartedAt;
  appState.serveScriptMtimeAtStart = carried.serveScriptMtimeAtStart;
  configureServerMode({ readonly: carried.readonly, shared: carried.shared, theme: carried.theme ?? null, plugins: carried.plugins ?? [] });
  appState.extensionSpecs = [...(carried.extensionSpecs ?? [])];
  const mount = configureBuilderDataRoot(APP_DIR);
  appState.serverBound = true;
  return mount;
}

export function lanCompanionPlan(options: { readonly: boolean; lanPort: number | null; share?: readonly string[] }): string[] | null {
  if (options.readonly || options.lanPort === null || Math.trunc(options.lanPort) <= 0) return null;
  return [process.execPath, SERVE_SCRIPT, '--host', '0.0.0.0', '--port', String(Math.trunc(options.lanPort)), '--readonly',
  ...(options.share ?? []).flatMap(dataset => ['--share', dataset]),
  ...(appState.theme ? ['--theme', appState.theme.dir] : []),
  ...(pairsDir() ? ['--pairs', pairsDir() as string] : []),
  ...appState.plugins.flatMap(plugin => ['--plugins', plugin.dir])];
}

export function configureServerMode(options: { readonly?: boolean; shared?: readonly string[] | null; theme?: string | null; plugins?: readonly string[] | null } = {}): void {
  appState.theme = options.theme ? loadTheme(APP_DIR, options.theme) : null;
  appState.plugins = options.plugins?.length ? loadPlugins(options.plugins) : [];
  appState.shared = options.shared == null ? null : [...options.shared];
  appState.readonly = Boolean(options.readonly) || appState.shared !== null;
  localShare.datasets = appState.shared === null ? null : new Set(appState.shared);
}

export function unlistedShares(share: readonly string[]): string[] {
  const listed = new Set(datasetRegistry.localDatasetIds());
  return share.filter(dataset => !listed.has(dataset));
}

function builderSettings(target: string): Dict | null {
  const local = path.join(appState.settingsDir, LOCAL_SETTINGS_NAME);
  if (!samePath(target, path.join(appState.settingsDir, path.basename(BUILDER_FILES.settings)))) return null;
  const exists = fs.existsSync(target);
  const tracked = exists ? JSON.parse(readText(target)) as Dict : DEFAULT_BUILDER_SETTINGS;
  if (projectsRoots().length) return themeSettings(settingsWithProjects(tracked), appState.theme);
  if (!(exists || fs.existsSync(local) || appState.theme)) return DEFAULT_BUILDER_SETTINGS;
  if (!(fs.existsSync(local) || appState.theme)) return null;
  const shared = appState.shared === null ? null : sharedNames(datasetRegistry.readRegistryDocument());
  return themeSettings(fs.existsSync(local) ? mergeLocalBuilderSettings(tracked, JSON.parse(readText(local)) as Dict, shared && new Set([...shared.keys, ...shared.projects])) : tracked, appState.theme);
}

export function configureBuilderDataRoot(dataRoot: string | null = null, options: { rebind?: boolean } = {}): Dict {
  if (appState.serverBound && !options.rebind) throw new OperationError('Builder data root cannot change after the server is bound');
  const root = resolvePath(dataRoot || APP_DIR);
  if (root !== APP_DIR) throw new InputError('this server mounts only its own Builder app root');
  Object.assign(appState, rootDirs(root));
  configure.closeCompilers();
  datasetRegistry.registryConfig.BUILDER_ROOT = root;
  datasetRegistry.registryConfig.REGISTRY_PATH = builderFile(root, 'registry');
  setGateDataRoot(root);
  const layout = localState.stateLayout(APP_DIR);
  revisionHistory.historyConfig.HERE = root;
  revisionHistory.historyConfig.HISTORY_DIR = layout.history;
  configureRegistryBackupRoot(layout.registryBackups);
  return { appRoot: APP_DIR, dataRoot: root, stateRoot: layout.root };
}

export function close(): Promise<void> {
  configure.closeCompilers();
  closeBuilderContexts();
  return Promise.resolve();
}

export function memoryReport(): Dict {
  const u = process.memoryUsage();
  return {
    ok: true, pid: process.pid, appCopy: APP_TAG,
    process: { rssBytes: u.rss, heapUsedBytes: u.heapUsed, heapTotalBytes: u.heapTotal, externalBytes: u.external, arrayBufferBytes: u.arrayBuffers, heapLimitBytes: v8.getHeapStatistics().heap_size_limit },
    extensions: extensions.memoryReports(),
  };
}

export function mergeStepNotes(dataset: string, document: unknown): boolean {
  const notes = extensions.stepNotes();
  const seq = isObject(document) ? document.seq : null;
  if (notes === null || !isObject(seq) || !notes.holds(dataset)) return false;
  notes.merge(dataset, seq);
  return true;
}

export const extensionServices = (): extensions.HostServices => ({
  appDir: APP_DIR, stateRoot: localState.stateLayout(APP_DIR).root,
  dataRoot: () => appState.dataRoot, studioDir: () => appState.studioDir, sequenceDir: () => appState.sequenceDir, authDir: () => appState.authDir,
  sequenceFile: (dataset: unknown): string => BuilderRequest.sequenceFile(dataset),
  revisions: { context: revisionHistory.revisionContext, validateMeta: revisionHistory.validateMeta },
  errors: { AuthorizationError, OSError: FileSystemError, RuntimeError: OperationError, StaleRevError, ValueError: InputError },
});

export async function startPlugins(): Promise<void> {
  await ensureNodePluginsLoaded({ plugins: appState.plugins });
}

export async function startExtensions(specs: readonly string[]): Promise<string[]> {
  extensions.resetExtensions();
  appState.extensionSpecs = [...specs];
  await startPlugins();
  if (!specs.length) return [];
  if (appState.readonly) return [`  ext     ${specs.length} extension(s) not loaded: this server is read-only`];
  const loaded = await extensions.loadExtensions(specs, extensionServices());
  return [`  ext     ${loaded.map(item => item.name).join(', ')}`, ...extensions.extensionNotes()];
}

export interface ReloadReport extends Dict {
  ok: boolean;
  reloaded: string[];
  notLoaded: string[];
  failed: Dict[];
  rebound: string[];
  dataRootRebound: boolean;
  dataRoot: unknown;
  serveScript: Dict;
  serveRestartRequired: boolean;
  processStartedAt: unknown;
  durationMs: number;
  note: string;
  dataRootError?: string;
}

let reloader: (() => Promise<ReloadReport>) | null = null;
export const setReloader = (action: (() => Promise<ReloadReport>) | null): void => { reloader = action; };

export function serveScriptState(): Dict {
  const now = mtimeSeconds(SERVE_SCRIPT, true);
  return { path: SERVE_SCRIPT, mtimeAtStart: appState.serveScriptMtimeAtStart, mtimeNow: now, changed: Boolean(now) && Math.abs(now - appState.serveScriptMtimeAtStart) > 0.001, reloaded: false };
}

const TOP_LEVEL_REV_RE = /"_rev"\s*:\s*(\d+)/;
export function documentRevision(target: string): number | null {
  let head: Buffer;
  try {
    const fd = fs.openSync(target, 'r'), buffer = Buffer.alloc(4096);
    try { head = buffer.subarray(0, fs.readSync(fd, buffer, 0, 4096, 0)); } finally { fs.closeSync(fd); }
  } catch { return null; }
  const text = head.toString('latin1'), match = TOP_LEVEL_REV_RE.exec(text);
  if (match && !text.slice(1, match.index).includes('{') && !text.slice(0, match.index).includes('[')) return Number(match[1]);
  let doc: unknown;
  try { doc = parse(readText(target)); } catch { return null; }
  const value = isObject(doc) ? doc._rev : null;
  return isInt(value) && value >= 0 ? value : null;
}

const RESPONSES: Record<number, [string, string]> = {
  200: ['OK', 'Request fulfilled, document follows'], 201: ['Created', 'Document created, URL follows'], 202: ['Accepted', 'Request accepted, processing continues off-line'],
  301: ['Moved Permanently', 'Object moved permanently -- see URI list'], 304: ['Not Modified', 'Document has not changed since given time'],
  400: ['Bad Request', 'Bad request syntax or unsupported method'], 403: ['Forbidden', 'Request forbidden -- authorization will not help'],
  404: ['Not Found', 'Nothing matches the given URI'], 409: ['Conflict', 'Request conflict'], 500: ['Internal Server Error', 'Server got itself in trouble'],
  501: ['Not Implemented', 'Server does not support this operation'], 503: ['Service Unavailable', 'The server cannot process the request due to a high load'],
};

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif',
  '.ico': 'image/vnd.microsoft.icon', '.avif': 'image/avif', '.bmp': 'image/bmp', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.stl': 'model/stl', '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv',
  '.xml': 'text/xml', '.yaml': 'application/yaml', '.yml': 'application/yaml', '.pdf': 'application/pdf', '.zip': 'application/zip', '.gz': 'application/gzip',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/vnd.wave',
};

export const guessType = (target: string): string => MIME_TYPES[path.extname(target.replace(/\\/g, '/')).toLowerCase()] ?? 'application/octet-stream';
const htmlEscape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const quote = (text: string): string => encodeURIComponent(text).replace(/%2F/g, '/');
export const unquote = (text: string): string => text.includes('%') ? text.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => new TextDecoder('utf-8', { fatal: false }).decode(Buffer.from(run.replace(/%/g, ''), 'hex'))) : text;

export function normalizeRelPath(value: string): string {
  const text = unquote(at(at(String(value || '').split('?'), 0).split('#'), 0)).replace(/\\/g, '/').replace(/^\/+/, '');
  if (text.includes('\0')) throw new AuthorizationError('static path contains a null byte');
  const parts = text.split('/').filter(part => part !== '' && part !== '.');
  if (parts.some(part => part === '..')) throw new AuthorizationError('static path escapes the Builder root');
  return parts.join('/');
}

export function parseQs(query: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const pair of query.split('&')) {
    const eq = pair.indexOf('=');
    if (eq === -1 || eq === pair.length - 1) continue;
    const name = unquote(pair.slice(0, eq).replace(/\+/g, ' '));
    const list = out.get(name) ?? [];
    list.push(unquote(pair.slice(eq + 1).replace(/\+/g, ' ')));
    out.set(name, list);
  }
  return out;
}

const queryOf = (target: string): string => {
  const base = at(target.split('#', 1), 0);
  const i = base.indexOf('?');
  return i === -1 ? '' : base.slice(i + 1);
};
const queryValue = (target: string, name: string, fallback = ''): string => parseQs(queryOf(target)).get(name)?.[0] ?? fallback;

export function isLoopback(address: string): boolean {
  const text = at(address.split('%', 1), 0);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  const parts = (mapped ? at(mapped, 1) : text).split('.');
  if (parts.length === 4 && parts.every(p => /^\d{1,3}$/.test(p) && Number(p) <= 255 && !(p.length > 1 && p.startsWith('0')))) return parts[0] === '127';
  if (text === '::1' || /^0*:0*:0*:0*:0*:0*:0*:0*1$/.test(text)) return true;
  if (/^[0-9a-f:]+$/i.test(text) && text.includes(':')) return false;
  throw new InputError(`${show(text)} is not an IPv4 or IPv6 address`);
}

class BodyReader {
  private readonly iterator: AsyncIterator<Buffer>;
  private pending: Buffer = Buffer.alloc(0);
  private ended = false;
  constructor(request: IncomingMessage) {
    this.iterator = (request as AsyncIterable<Buffer>)[Symbol.asyncIterator]();
  }
  async read(size: number): Promise<Buffer> {
    while (this.pending.length < size && !this.ended) {
      const next = await this.iterator.next();
      if (next.done) this.ended = true;
      else this.pending = this.pending.length ? Buffer.concat([this.pending, next.value]) : Buffer.from(next.value);
    }
    const out = this.pending.subarray(0, size);
    this.pending = this.pending.subarray(out.length);
    return out;
  }
}

class Unanswered extends Error {
  override readonly cause: unknown;
  constructor(cause: unknown) {
    super(errorText(cause));
    this.cause = cause;
  }
}

class BuilderRequest {
  readonly method: string; readonly path: string; readonly rawHeaders: [string, string][]; readonly client: string;
  private readonly body: BodyReader; private readonly res: ServerResponse;
  constructor(request: IncomingMessage, response: ServerResponse) {
    this.method = request.method ?? 'GET';
    this.path = request.url ?? '/';
    this.rawHeaders = [];
    for (let i = 0; i + 1 < request.rawHeaders.length; i += 2) this.rawHeaders.push([at(request.rawHeaders, i), at(request.rawHeaders, i + 1)]);
    this.client = request.socket.remoteAddress ?? '';
    this.body = new BodyReader(request);
    this.res = response;
  }

  header(name: string): string | null {
    const lower = name.toLowerCase();
    for (const [key, value] of this.rawHeaders) if (key.toLowerCase() === lower) return value;
    return null;
  }
  private contentLength(): number { return integerFrom(this.header('Content-Length') || 0); }
  private send(code: number, headers: [string, string][], body: Buffer | null, reason?: string, catalogueCache = false): void {
    const all: [string, string][] = catalogueCache ? headers : [...headers, ['Cache-Control', 'no-store']];
    this.res.writeHead(code, reason ?? RESPONSES[code]?.[0] ?? '', all.flat());
    this.res.end(body !== null && this.method !== 'HEAD' ? body : undefined);
  }
  private sendBytes(code: number, contentType: string, body: Buffer | string, withBody = true, extra: [string, string][] = [], reason?: string): void {
    const data = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
    this.send(code, [['Content-Type', contentType], ['Content-Length', String(data.length)], ...extra], withBody ? data : null, reason);
  }
  sendJson(code: number, value: unknown): void { this.sendBytes(code, 'application/json', dumps(value)); }
  sendError(code: number, message: string | null = null): void {
    const [short, long] = RESPONSES[code] ?? ['???', '???'];
    const text = message ?? short;
    const headers: [string, string][] = [['Connection', 'close']];
    let body: Buffer | null = null;
    if (code >= 200 && code !== 204 && code !== 205 && code !== 304) {
      body = Buffer.from(`<!DOCTYPE HTML>\n<html lang="en"><head><meta charset="utf-8"><style>:root{color-scheme:light dark;}</style><title>Error response</title></head><body><h1>Error response</h1><p>Error code: ${code}</p><p>Message: ${htmlEscape(text)}.</p><p>Error code explanation: ${code} - ${htmlEscape(long)}.</p></body></html>\n`, 'utf8');
      headers.push(['Content-Type', 'text/html;charset=utf-8'], ['Content-Length', String(body.length)]);
    }
    this.send(code, headers, body, text);
  }

  private sendAuthError(error: unknown): void {
    this.sendJson(403, { ok: false, error: 'forbidden', detail: errorText(error) });
  }
  private sendReadOnly(): void { this.sendJson(403, { ok: false, error: 'server is read-only (LAN serving)' }); }
  private query(name: string, fallback = ''): string { return queryValue(this.path, name, fallback); }
  private async loosePayload(): Promise<unknown> {
    const size = this.contentLength();
    return size ? parse(decodeUtf8(await this.body.read(size))) : {};
  }
  private async payload(): Promise<Dict> {
    const p = await this.loosePayload();
    if (!isObject(p)) throw new InputError('payload must be a JSON object');
    return p;
  }

  private static datasetFile(dir: string, dataset: unknown, invalidLabel: string, checkSlash = true, fallback = ''): string {
    const raw = filledText(dataset, fallback);
    const bad = invalidLabel === 'settings' ? 'missing/invalid settings name' : 'missing/invalid dataset';
    if (checkSlash && (raw.includes('/') || raw.includes('\\') || raw.includes('..'))) throw new InputError(bad);
    const clean = raw.replace(/[^A-Za-z0-9_-]/g, '');
    if (!clean) throw new InputError(bad);
    const target = resolvePath(path.join(dir, clean + '.json'));
    if (!isInside(target, resolvePath(dir))) throw new InputError(`invalid ${invalidLabel} path`);
    return BuilderRequest.dataFile(target);
  }
  private static dataFile(target: string): string {
    if (!isInside(target, appState.dataRoot)) return target;
    const rel = slashRelative(target, appState.dataRoot), own = projectSource(rel);
    if (own !== null || !fs.existsSync(datasetRegistry.localRegistryPath())) return own ?? target;
    const mapped = documentPath(rel, datasetRegistry.readRegistryDocument());
    return mapped === rel ? target : path.join(appState.dataRoot, ...mapped.split('/'));
  }
  static sequenceFile(dataset: unknown): string {
    return BuilderRequest.datasetFile(appState.sequenceDir, dataset, 'sequence');
  }

  private docPath(kind: 'sequence' | 'look' | 'builderCopy' | 'form' | 'settings' | 'auth', dataset: unknown): string {
    const dirs: Record<typeof kind, [string, string, boolean, string]> = {
      sequence: [appState.sequenceDir, 'sequence', true, ''], look: [appState.lookDir, 'look', true, ''],
      builderCopy: [appState.builderCopyDir, 'builder copy', true, ''], form: [appState.formDir, 'form', true, ''],
      settings: [appState.settingsDir, 'settings', true, 'builder'], auth: [appState.authDir, 'authored', false, ''],
    };
    const [dir, label, checkSlash, fallback] = dirs[kind];
    return BuilderRequest.datasetFile(dir, dataset, label, checkSlash, fallback);
  }

  async handle(): Promise<void> {
    if (appState.shared !== null && !sharedRequest(this.method, this.route(), parseQs(queryOf(this.path)), this.relPath(), datasetRegistry.readRegistryDocument())) {
      this.sendJson(403, { ok: false, error: 'not shared with the network' });
      return;
    }
    if (this.method === 'GET') return this.doGet();
    if (this.method === 'HEAD') return this.doHead();
    if (this.method === 'POST') return this.doPost();
    this.sendError(501, `Unsupported method (${show(this.method)})`);
  }

  private route(): string { return at(this.path.split('?', 1), 0); }

  private doHead(): Promise<void> {
    try {
      if (this.route() === '/catalogue.json') this.catalogueGet(true);
      else this.sendHead();
      return Promise.resolve();
    }
    catch (error) { return Promise.reject(error instanceof Error ? error : new Error(String(error))); }
  }

  private async doGet(): Promise<void> {
    const route = this.route();
    const routes: Record<string, () => void | Promise<void>> = {
      '/catalogue.json': () => this.catalogueGet(),
      '/load-builder-project': () => this.jsonRoute(() => {
        const dataset = this.query('dataset');
        const target = this.docPath('auth', dataset);
        return { ok: true, doc: builderProjectProjection.projectAuthoredDoc(fs.existsSync(target) ? parse(readText(target)) : {}, dataset) };
      }),
      '/load-look': () => this.loadDoc('look', { staleIsConflict: true, transform: target => globalLookDoc(target) ?? parse(readText(target)), missing: globalLookDoc }),
      '/load-builder-copy': () => this.loadDoc('builderCopy'),
      '/load-form': () => this.loadDoc('form'),
      '/load-settings': () => this.loadDoc('settings', { param: 'name', fallback: 'builder', transform: target => builderSettings(target) ?? parse(readText(target)), missing: target => builderSettings(target) }),
      '/load-sequence': () => this.loadSequence(),
      '/load-configure': async () => { if (await this.requireBuilderCode()) await this.loadConfigure(); },
      '/load-configuration': async () => { if (await this.requireBuilderCode()) await this.loadConfiguration(); },
      '/source-revisions': () => this.jsonRoute(() => {
        const dataset = this.query('dataset');
        return { ok: true, doc: { project: documentRevision(this.docPath('auth', dataset)), sequence: documentRevision(this.docPath('sequence', dataset)) } };
      }),
      ['/' + builderVersion.FILE_NAME]: () => this.sendJson(200, builderVersion.builderVersion(APP_DIR, true)),
      '/admin/memory': () => this.sendJson(200, memoryReport()),
      [extensions.CLIENT_PREFIX + 'manifest']: () => this.sendJson(extensions.servesClient() ? 200 : 404,
        extensions.servesClient() ? { ok: true, ...extensions.clientManifest() } : { ok: false, error: 'no extension serves browser modules' }),
    };
    const action = Object.hasOwn(routes, route) ? routes[route] : undefined;
    if (action) {
      await action();
      return;
    }
    if (await this.extensionRoute(route)) return;
    if (route.startsWith(extensions.CLIENT_PREFIX)) {
      this.extensionClientFile(route);
      return;
    }
    this.sendHead(true);
  }

  private async requireBuilderCode(): Promise<boolean> {
    try {
      await prepareBuilderCode();
      return true;
    }
    catch (error) {
      this.sendJson(503, { ok: false, error: 'builder-code-unavailable', detail: errorText(error) });
      return false;
    }
  }

  private async doPost(): Promise<void> {
    const route = this.route();
    if (route === '/catalogue-snapshot') {
      await this.cataloguePost();
      return;
    }
    if (!await this.requireBuilderCode()) return;
    if (route === '/admin/reload') {
      await this.adminReload();
      return;
    }
    if (await this.extensionRoute(route)) return;
    this.sendJson(404, { ok: false, error: 'unknown endpoint' });
  }

  private catalogueGet(head = false): void {
    const published = configuredCatalogueStore()?.read();
    if (!published) {
      this.send(404, [['Content-Length', '0'], ['Cache-Control', 'no-store']], null);
      return;
    }
    const headers: [string, string][] = [['Content-Type', 'application/json; charset=utf-8'], ['Cache-Control', 'public, no-cache'], ['ETag', published.etag]];
    if (this.header('If-None-Match')?.split(',').some(value => value.trim().replace(/^W\//, '') === published.etag || value.trim() === '*')) {
      this.send(304, headers, null, undefined, true);
      return;
    }
    const body = Buffer.from(published.json);
    headers.push(['Content-Length', String(body.length)]);
    this.send(200, headers, head ? null : body, undefined, true);
  }

  private async cataloguePost(): Promise<void> {
    if (appState.readonly) {
      this.sendReadOnly();
      return;
    }
    try {
      const origin = this.header('Origin');
      if (origin && new URL(origin).host !== this.header('Host')) throw new AuthorizationError('Cross-origin catalogue publication refused');
      if (!this.header('Content-Type')?.toLowerCase().startsWith('application/json')) {
        this.sendJson(415, { ok: false, error: 'application/json required' });
        return;
      }
      if (this.contentLength() > MAX_CATALOGUE_BYTES) {
        this.sendJson(413, { ok: false, error: 'Catalogue exceeds size limit' });
        return;
      }
      const store = configuredCatalogueStore();
      if (!store) {
        this.sendJson(503, { ok: false, error: 'Catalogue storage is not configured' });
        return;
      }
      const published = store.publish(await this.loosePayload(), this.header('If-Match') ?? undefined);
      this.sendJson(200, { ok: true, revision: published.snapshot.revision, etag: published.etag });
    } catch (error) {
      if (error instanceof AuthorizationError) {
        this.sendAuthError(error);
        return;
      }
      this.sendJson(error instanceof CatalogueConflict ? 409 : 400, { ok: false, error: 'Catalogue publication rejected' });
    }
  }

  private extensionContext(route: string): extensions.RouteContext {
    return {
      method: this.method, path: this.path, route, query: parseQs(queryOf(this.path)), client: this.client,
      header: name => this.header(name), contentLength: () => this.contentLength(), actor: () => LOCAL_ACTOR, authorize: () => LOCAL_ACTOR,
      payload: () => this.payload(), body: size => this.body.read(size),
      loopback: () => { try { return isLoopback(this.client); } catch { return false; } },
      sameOrigin: () => this.sameOrigin(),
      sendJson: (status, value) => this.sendJson(status, value), send: (status, headers, body) => this.send(status, headers, body),
      sendFile: (file, contentType) => this.sendBytes(200, contentType ?? guessType(file), readBytes(file)),
      sendError: (status, message = null) => this.sendError(status, message), sendAuthError: error => this.sendAuthError(error),
      onClose: listener => {
        const onClose = (): void => {
          if (!this.res.writableEnded) listener();
        };
        this.res.once('close', onClose);
        return () => this.res.removeListener('close', onClose);
      },
      answered: () => this.res.writableEnded, gone: () => this.res.socket === null || this.res.socket.destroyed,
    };
  }

  private sameOrigin(): boolean {
    const host = trimText(this.header('Host') ?? '');
    const expected = `http://${host}`.replace(/\/+$/, '');
    const origin = trimText(this.header('Origin') ?? '').replace(/\/+$/, '');
    const referer = trimText(this.header('Referer') ?? '');
    let refererOrigin = '';
    if (referer) {
      const parsed = /^([A-Za-z][A-Za-z0-9+.-]*):(.*)$/.exec(referer);
      const scheme = parsed ? at(parsed, 1).toLowerCase() : '';
      const rest = parsed ? at(parsed, 2) : referer;
      const netloc = rest.startsWith('//') ? at(must(/^\/\/([^/?#]*)/.exec(rest), 'the referer authority'), 1) : '';
      refererOrigin = `${scheme}://${netloc}`.replace(/\/+$/, '');
    }
    return Boolean(host) && (origin === expected || refererOrigin === expected);
  }

  private async extensionRoute(route: string): Promise<boolean> {
    const handler = extensions.extensionRoute(this.method, route);
    if (handler === undefined) return false;
    if (appState.readonly) {
      this.sendAuthError(new AuthorizationError('extension routes are available only in local authoring mode'));
      return true;
    }
    try { await handler(this.extensionContext(route)); }
    catch (error) {
      if (error instanceof AuthorizationError && !this.res.headersSent) this.sendAuthError(error);
      else throw new Unanswered(error);
    }
    return true;
  }

  private extensionClientFile(route: string): void {
    let found: ReturnType<typeof extensions.clientFile>;
    try {
      found = extensions.clientFile(unquote(route));
    } catch (error) {
      this.sendBytes(500, 'text/plain; charset=utf-8', errorText(error) + '\n');
      return;
    }
    if (found === null) {
      this.sendError(404, 'File not found');
      return;
    }
    this.sendBytes(200, found.contentType, found.body);
  }

  private relPath(): string | null {
    try { return normalizeRelPath(unquote(this.path)) || 'builder.html'; }
    catch (error) {
      if (error instanceof AuthorizationError) return null;
      throw error;
    }
  }

  private translatePath(): string {
    const rel = this.relPath();
    if (rel === null) return path.join(APP_DIR, '.forbidden-path');
    const themed = appState.theme?.files.get(rel);
    if (themed !== undefined) return themed;
    if (rel === 'builder.html' || rel === 'favicon.svg') return path.join(APP_DIR, 'builder', rel);
    if (SHARED_UI_ASSETS[rel] !== undefined) return SHARED_UI_ASSETS[rel];
    const three = threePackageFile(rel);
    if (three !== null) return three;
    const parts = rel.split('/').filter(Boolean);
    if (rel === BUILDER_FILES.siteRegistry) return builderFile(appState.dataRoot, 'registry');
    if (rel.startsWith(BUILDER_FILES.pairs)) {
      const root = pairsDir();
      if (root) {
        const rest = rel.slice(BUILDER_FILES.pairs.length);
        const candidate = resolvePath(path.join(root, ...rest.split('/').filter(Boolean)));
        if (isInside(candidate, resolvePath(root)) && !isSymlink(candidate)) return candidate;
      }
    }
    if (rel.startsWith(DATA_DIR)) return BuilderRequest.dataFile(path.join(appState.dataRoot, ...parts));
    return path.join(APP_DIR, ...parts);
  }

  private absentOptionalFiles(): string[] {
    let raw: Dict;
    try { raw = datasetRegistry.readRegistryDocument(); } catch { return []; }
    const served = builderRegistry(raw);
    const datasets = isObject(served['datasets']) ? served['datasets'] : {};
    const candidates = new Set<string>([PRINTER_BASES_INDEX]);
    for (const row of Object.values(datasets)) {
      if (!isObject(row)) continue;
      const base = filledText(row['base']).replace(/\/?$/, '/');
      if (base && base !== '/') for (const kind of OPTIONAL_PROJECT_FILES) candidates.add(base + folderName(kind));
    }
    const absent = [...candidates].filter(rel =>
      (appState.shared === null || rel === PRINTER_BASES_INDEX || sharedPath(rel, raw))
      && !appState.theme?.files.has(rel)
      && !isFile(BuilderRequest.dataFile(path.join(appState.dataRoot, ...rel.split('/')))),
    );
    return (libraryPartNames() ? absent : [...absent, BUILDER_FILES.libraryNames]).sort(compareCodePoints);
  }

  private servedPairSummaries(registry: Dict): Dict {
    const root = pairsDir();
    if (!root || !isDir(root)) return {};
    const { projects } = sharedNames(registry);
    const out: Dict = {};
    for (const name of fs.readdirSync(root).sort(compareCodePoints)) {
      if (!name.endsWith('.json')) continue;
      const doc = readValidatedPairDocument(name, projects);
      if (doc) out[`${doc.projects[0]}+${doc.projects[1]}`] = summarizePairMatrix(doc);
    }
    return out;
  }

  private sendHead(withBody = false): void {
    const rel = this.relPath();
    if (rel && rel.startsWith(BUILDER_FILES.pairs) && rel.endsWith('.json')) {
      const rest = rel.slice(BUILDER_FILES.pairs.length);
      if (!rest.includes('/')) {
        const servedRegistry = builderRegistry(datasetRegistry.readRegistryDocument());
        const doc = readValidatedPairDocument(rest, sharedNames(servedRegistry).projects);
        if (!doc) {
          this.sendError(404, 'File not found');
          return;
        }
        const [pruned] = stripInternalJsonFields(rel, doc);
        this.sendBytes(200, 'application/json', JSON.stringify(pruned, null, 2) + '\n', withBody);
        return;
      }
    }
    let target = this.translatePath();
    if (samePath(target, builderFile(appState.dataRoot, 'registry')) && (projectsRoots().length || fs.existsSync(datasetRegistry.localRegistryPath()) || pairsDir() !== null)) {
      const servedRegistry = builderRegistry(datasetRegistry.readRegistryDocument());
      const pairs = this.servedPairSummaries(servedRegistry);
      const body = Object.keys(pairs).length ? { ...servedRegistry, pairs } : servedRegistry;
      this.sendBytes(200, 'application/json', JSON.stringify(body, null, 2) + '\n', withBody);
      return;
    }
    const settings = builderSettings(target);
    if (settings) {
      this.sendBytes(200, 'application/json', JSON.stringify(settings, null, 2) + '\n', withBody);
      return;
    }
    if (samePath(target, builderFile(appState.dataRoot, 'libraryNames'))) {
      const names = libraryPartNames();
      if (names) this.sendBytes(200, 'application/json', JSON.stringify(names) + '\n', withBody);
      else this.sendError(404, 'File not found');
      return;
    }
    const look = globalLookDoc(target);
    if (look) {
      this.sendBytes(200, 'application/json', dumps(look, { indent: 2 }) + '\n', withBody);
      return;
    }
    if (samePath(target, path.join(APP_DIR, 'builder', 'builder.html'))) {
      const themed = appState.theme ? themePage(readText(target), appState.theme) : readText(target);
      const plugged = pluginsPage(themed, appState.plugins);
      this.sendBytes(200, guessType(target), injectAbsentFiles(plugged, this.absentOptionalFiles()), withBody);
      return;
    }
    const served = isInside(target, APP_DIR) ? slashRelative(target, APP_DIR) : '';
    if (served.startsWith(PLUGINS_DIR)) {
      const file = pluginBrowserFile(served, appState.plugins);
      if (file === null) {
        this.sendError(404, 'File not found');
        return;
      }
      this.sendBytes(200, file.contentType, file.bytes, withBody);
      return;
    }
    if (served.startsWith(PART_STEP_DIR)) {
      const body = hardwarePackStepFile(served);
      if (body === null) {
        this.sendError(404, 'File not found');
        return;
      }
      this.sendBytes(200, served.endsWith('.json') ? 'application/json' : 'application/octet-stream', body, withBody);
      return;
    }
    if (isDir(target)) {
      const [, urlPath = '', suffix = ''] = /^([^?#]*)(.*)$/.exec(this.path) ?? [];
      if (!(urlPath.endsWith('/') || /%2f$/i.test(urlPath))) {
        this.send(301, [['Location', urlPath + '/' + suffix], ['Content-Length', '0']], null);
        return;
      }
      const index = ['index.html', 'index.htm'].map(name => path.join(target, name)).find(isFile);
      if (index === undefined) {
        this.listDirectory(target);
        return;
      }
      target = index;
    }
    const compileError = compiledModuleError(target);
    if (compileError !== null) {
      this.sendBytes(500, 'text/plain; charset=utf-8', compileError + '\n', withBody, [], 'Browser module does not compile');
      return;
    }
    if (target.endsWith('/')) {
      this.sendError(404, 'File not found');
      return;
    }
    let fd: number;
    try { fd = fs.openSync(target, 'r'); } catch {
      this.sendError(404, 'File not found');
      return;
    }
    try {
      const info = fs.fstatSync(fd);
      const mtime = Math.floor(info.mtimeMs / 1000) * 1000;
      const modifiedSince = this.header('If-Modified-Since');
      if (modifiedSince !== null && this.header('If-None-Match') === null) {
        const since = Date.parse(modifiedSince);
        if (Number.isFinite(since) && mtime <= since) {
          this.send(304, [], null);
          return;
        }
      }
      this.send(200, [['Content-type', guessType(target)], ['Content-Length', String(info.size)], ['Last-Modified', new Date(mtime).toUTCString()]], withBody && this.method !== 'HEAD' ? fs.readFileSync(fd) : null);
    } finally { fs.closeSync(fd); }
  }

  private listDirectory(target: string): void {
    let names: string[];
    try {
      names = fs.readdirSync(target);
    } catch {
      this.sendError(404, 'No permission to list directory');
      return;
    }
    names.sort((a, b) => compareCodePoints(a.toLowerCase(), b.toLowerCase()));
    const title = `Directory listing for ${htmlEscape(unquote(at(at(this.path.split('#', 1), 0).split('?', 1), 0)))}`;
    const items = names.map(name => {
      const full = path.join(target, name), dir = isDir(full);
      return `<li><a href="${quote(dir ? name + '/' : name)}">${htmlEscape(isSymlink(full) ? name + '@' : dir ? name + '/' : name)}</a></li>`;
    });
    this.sendBytes(200, 'text/html; charset=utf-8', `<!DOCTYPE HTML>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<style type="text/css">\n:root {\ncolor-scheme: light dark;\n}\n</style>\n<title>${title}</title>\n</head>\n<body>\n<h1>${title}</h1>\n<hr>\n<ul>\n${items.join('\n')}\n</ul>\n<hr>\n</body>\n</html>\n`);
  }

  private async adminReload(): Promise<void> {
    if (appState.readonly) {
      this.sendReadOnly();
      return;
    }
    try {
      if (reloader === null) throw new OperationError('this Builder server was not started by serve.ts, so it cannot reload');
      const report = await reloader();
      this.sendJson(report.ok ? 200 : 500, report);
    } catch (error) { this.sendJson(500, { ok: false, error: errorText(error) }); }
  }

  private jsonRoute(action: () => Dict, options: { staleIsConflict?: boolean } = {}): void {
    try { this.sendJson(200, action()); }
    catch (error) {
      if (options.staleIsConflict && error instanceof StaleRevError) this.sendJson(409, { ok: false, error: 'stale', detail: errorText(error) });
      else this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private loadSequence(): void {
    this.jsonRoute(() => {
      const query = parseQs(queryOf(this.path));
      const dataset = query.get('dataset')?.[0] ?? '';
      const builderSurface = (query.get('surface')?.[0] ?? '') === 'builder';
      const target = this.docPath('sequence', dataset);
      if (!fs.existsSync(target)) return { ok: true, doc: null };
      const source = readBytes(target);
      let document = parseBytes(source);
      if (builderSurface) document = builderSequenceProjection.projectSequenceDoc(document) as typeof document;
      else mergeStepNotes(dataset, document);
      return { ok: true, doc: document, ...(builderSurface ? { sourceHash: crypto.createHash('sha256').update(source).digest('hex') } : {}) };
    });
  }

  private async loadConfigure(): Promise<void> {
    try {
      const dataset = this.query('dataset');
      const paths = datasetRegistry.paths(dataset);
      const sequenceDataset = filledText(paths.row.seq) || dataset;
      const doc = await configure.loadScene({ dataset: paths.id, sequenceDataset, sequencePath: this.docPath('sequence', sequenceDataset), matrixPath: paths.matrix, manifestPath: paths.manifest });
      this.sendJson(200, { ok: true, doc });
    } catch (error) {
      if (error instanceof configure.ConfigureSourceChanged) this.sendJson(409, { ok: false, error: 'configure-sources-changed', detail: errorText(error) });
      else this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private async loadConfiguration(): Promise<void> {
    try {
      const { sceneForBuilder } = await import('./joins/scene.ts');
      const out = await sceneForBuilder(this.query('dataset'), this.query('config'), { evaluate: this.query('evaluate') === '1' && !appState.readonly });
      this.sendJson(out.status, out.body);
    } catch (error) { this.sendJson(400, { ok: false, error: errorText(error) }); }
  }

  private loadDoc(kind: 'look' | 'builderCopy' | 'form' | 'settings', options: { param?: string; fallback?: string; staleIsConflict?: boolean; transform?: (target: string) => unknown; missing?: (target: string) => unknown } = {}): void {
    this.jsonRoute(() => {
      const target = this.docPath(kind, this.query(options.param ?? 'dataset', options.fallback ?? ''));
      if (!fs.existsSync(target)) return { ok: true, doc: options.missing ? options.missing(target) : null };
      return { ok: true, doc: options.transform ? options.transform(target) : parse(readText(target)) };
    }, { ...(options.staleIsConflict !== undefined ? { staleIsConflict: options.staleIsConflict } : {}) });
  }
}

let browserBuildUnavailable = '';
function browserBuildFailed(error: unknown): void {
  const text = errorText(error);
  if (text === browserBuildUnavailable) return;
  browserBuildUnavailable = text;
  process.stderr.write(`[builder] browser modules are not compiled, the files on disk are served as they are (run pnpm install): ${text}\n`);
}

function compiledModuleError(target: string): string | null {
  if (!target.endsWith('.js') && !target.endsWith('.js.map')) return null;
  const rel = path.relative(APP_DIR, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  let state: browserBuild.OutputState | null;
  try { state = browserBuild.ensureOutput(APP_DIR, rel.split(path.sep).join('/')); }
  catch (error) {
    browserBuildFailed(error);
    return null;
  }
  if (state?.error == null) return null;
  process.stderr.write(`[builder] ${rel.split(path.sep).join('/')} does not compile:\n${state.error}\n`);
  return state.error;
}

export function buildBrowserModules(): browserBuild.BuildReport | null {
  try {
    const report = browserBuild.refresh(APP_DIR);
    for (const [source, error] of Object.entries(report.failed)) process.stderr.write(`[builder] ${source} does not compile:\n${error}\n`);
    return report;
  } catch (error) {
    browserBuildFailed(error);
    return null;
  }
}

async function prepareBuilderCode(): Promise<void> {
  const report = buildBrowserModules();
  if (report === null) throw new Error('Browser compiler unavailable. Install Builder dependencies and retry.');
  const broken = Object.keys(report.failed);
  if (broken.length) throw new Error(`Browser code does not compile: ${broken.join(', ')}. Fix the reported TypeScript errors and retry.`);
  try {
    await ensureNodePluginsLoaded({ plugins: appState.plugins });
    await refreshAll();
    await gateReady();
  }
  catch (error) {
    process.stderr.write(`[builder] Builder code is unavailable: ${errorText(error)}\n`);
    throw error;
  }
}

export async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const builder = new BuilderRequest(request, response);
  try { await builder.handle(); }
  catch (error) {
    const cause = error instanceof Unanswered ? error.cause : error;
    process.stderr.write(`Builder request ${builder.method} ${builder.path} failed: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}\n`);
    if (!response.headersSent) response.destroy(); else response.end();
  }
}

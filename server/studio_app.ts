import crypto from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import v8 from 'node:v8';
import * as browserBuild from './browser_build.ts';
import { CatalogueConflict, MAX_CATALOGUE_BYTES, configuredCatalogueStore } from './catalogue_store.ts';
import { appTagOf, closeAll as closeBuilderContexts, refreshAll } from './builder_contexts.ts';
import { at, must } from './checked.ts';
import { FileSystemError, InputError, OperationError, StaleRevError, errorText } from './errors.ts';
import { isDir, isFile, isInside, readBytes, readText, resolvePath, samePath, slashRelative } from './files.ts';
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
import { BUILDER_FILES, DATA_DIR, areaFolder, builderFile, builderRegistry, documentPath, folderName, projectSource, projectsRoots, settingsWithProjects, type ProjectFileKind } from './project_files.ts';
import { sharedNames, sharedPath, sharedRequest } from './network_share.ts';
import { loadTheme, themePage, themeSettings, type SiteTheme } from './theme.ts';
import { threePackageFile } from '../pipeline/three_package.ts';
import { PART_STEP_DIR, partStepFile } from '../pipeline/frame_hardware_steps.ts';

type Dict = Record<string, unknown>;

export const APP_DIR = resolvePath(path.join(import.meta.dirname, '..'));
export const SERVE_SCRIPT = path.join(APP_DIR, 'scripts', 'serve.ts');
export const DEFAULT_PORT = 8785;
const SHARED_UI_ASSETS: Record<string, string> = {
  'assets/monolith-ui-contracts.css': path.join(APP_DIR, 'assets', 'monolith-ui-contracts.css'),
  'assets/monolith-ui-primitives.css': path.join(APP_DIR, 'assets', 'monolith-ui-primitives.css'),
  'assets/monolith-ui-primitives.js': path.join(APP_DIR, 'assets', 'monolith-ui-primitives.js'),
};
const READ_ONLY_TEXT = 'server is read-only (LAN serving)';
const NOT_SHARED_TEXT = 'not shared with the network';
const OPTIONAL_PROJECT_FILES: readonly ProjectFileKind[] = ['faceGroups', 'smartObjects', 'members', 'partNames', 'introduction', 'primer', 'sizeRecipe', 'sizePlayback', 'frameCatalog', 'thumbnail', 'payload'];
const PRINTER_BASES_INDEX = `${DATA_DIR}_printers/bases.local.json`;

function injectAbsentFiles(html: string, files: readonly string[]): string {
  if (!files.length || html.split('</head>').length !== 2) return html;
  const tag = '<script type="application/json" id="builder-absent-files">' + JSON.stringify({ version: 1, files }).replace(/</g, '\\u003c') + '</script>';
  return html.replace('</head>', () => tag + '</head>');
}

function mtimeSeconds(target: string): number {
  try {
    const stat = fs.statSync(target, { bigint: true });
    return Number(stat.mtimeNs / 1_000_000_000n) + Number(stat.mtimeNs % 1_000_000_000n) * 1e-9;
  } catch {
    return 0.0;
  }
}

extensions.provideRevisionHistory(revisionHistory);
const APP_TAG = appTagOf(import.meta.url);

export const appState = {
  processStartedAt: runtime().time(),
  serveScriptMtimeAtStart: mtimeSeconds(SERVE_SCRIPT),
  studioDir: APP_DIR,
  dataRoot: APP_DIR,
  authDir: areaFolder(APP_DIR, 'authored'),
  lookDir: areaFolder(APP_DIR, 'look'),
  builderCopyDir: areaFolder(APP_DIR, 'builderCopy'),
  formDir: areaFolder(APP_DIR, 'form'),
  settingsDir: path.dirname(builderFile(APP_DIR, 'settings')),
  sequenceDir: areaFolder(APP_DIR, 'sequence'),
  readonly: false,
  shared: null as string[] | null,
  serverBound: false,
  extensionSpecs: [] as string[],
  theme: null as SiteTheme | null,
};

export interface CarriedState {
  processStartedAt: number;
  serveScriptMtimeAtStart: number;
  readonly: boolean;
  shared: string[] | null;
  extensionSpecs: string[];
  theme?: string | null;
}

export function exportState(): CarriedState {
  return {
    processStartedAt: appState.processStartedAt,
    serveScriptMtimeAtStart: appState.serveScriptMtimeAtStart,
    readonly: appState.readonly,
    shared: appState.shared,
    extensionSpecs: [...appState.extensionSpecs],
    theme: appState.theme?.dir ?? null,
  };
}

export function adoptState(carried: CarriedState): Dict {
  appState.processStartedAt = carried.processStartedAt;
  appState.serveScriptMtimeAtStart = carried.serveScriptMtimeAtStart;
  configureServerMode({ readonly: carried.readonly, shared: carried.shared, theme: carried.theme ?? null });
  appState.extensionSpecs = [...(carried.extensionSpecs ?? [])];
  const mount = configureBuilderDataRoot(APP_DIR);
  appState.serverBound = true;
  return mount;
}

export function lanCompanionPlan(options: { readonly: boolean; lanPort: number | null; share?: readonly string[] }): string[] | null {
  if (options.readonly || options.lanPort === null || Math.trunc(options.lanPort) <= 0) return null;
  return [process.execPath, SERVE_SCRIPT, '--host', '0.0.0.0', '--port', String(Math.trunc(options.lanPort)), '--readonly',
    ...(options.share ?? []).flatMap(dataset => ['--share', dataset]), ...(appState.theme ? ['--theme', appState.theme.dir] : [])];
}

export function configureServerMode(options: { readonly?: boolean; shared?: readonly string[] | null; theme?: string | null } = {}): void {
  appState.theme = options.theme ? loadTheme(APP_DIR, options.theme) : null;
  appState.shared = options.shared == null ? null : [...options.shared];
  appState.readonly = Boolean(options.readonly) || appState.shared !== null;
  localShare.datasets = appState.shared === null ? null : new Set(appState.shared);
}

export function unlistedShares(share: readonly string[]): string[] {
  const listed = new Set(datasetRegistry.localDatasetIds());
  return share.filter(dataset => !listed.has(dataset));
}

function builderSettings(target: string): Record<string, unknown> | null {
  const local = path.join(appState.settingsDir, LOCAL_SETTINGS_NAME);
  if (!samePath(target, path.join(appState.settingsDir, path.basename(BUILDER_FILES.settings)))) return null;
  if (projectsRoots().length) return themeSettings(settingsWithProjects(JSON.parse(readText(target)) as Record<string, unknown>), appState.theme);
  if (!(fs.existsSync(local) || appState.theme)) return null;
  const shared = appState.shared === null ? null : sharedNames(datasetRegistry.readRegistryDocument());
  const tracked = JSON.parse(readText(target)) as Record<string, unknown>;
  return themeSettings(fs.existsSync(local) ? mergeLocalBuilderSettings(tracked, JSON.parse(readText(local)) as Record<string, unknown>,
    shared && new Set([...shared.keys, ...shared.projects])) : tracked, appState.theme);
}

export function configureBuilderDataRoot(dataRoot: string | null = null, options: { rebind?: boolean } = {}): Dict {
  if (appState.serverBound && !options.rebind) throw new OperationError('Builder data root cannot change after the server is bound');
  const root = resolvePath(dataRoot || APP_DIR);
  if (root !== APP_DIR) throw new InputError('this server mounts only its own Builder app root');
  appState.studioDir = root;
  appState.dataRoot = root;
  appState.authDir = areaFolder(root, 'authored');
  appState.lookDir = areaFolder(root, 'look');
  appState.builderCopyDir = areaFolder(root, 'builderCopy');
  appState.formDir = areaFolder(root, 'form');
  appState.settingsDir = path.dirname(builderFile(root, 'settings'));
  appState.sequenceDir = areaFolder(root, 'sequence');
  configure.closeCompilers();

  datasetRegistry.registryConfig.BUILDER_ROOT = root;
  datasetRegistry.registryConfig.REGISTRY_PATH = builderFile(root, 'registry');
  setGateDataRoot(root);

  const layout = localState.stateLayout(APP_DIR);
  revisionHistory.historyConfig.HERE = root;
  revisionHistory.historyConfig.HISTORY_DIR = layout.history;
  configureRegistryBackupRoot(layout.registryBackups);
  return {
    appRoot: APP_DIR,
    dataRoot: root,
    stateRoot: layout.root,
  };
}

export function close(): Promise<void> {
  configure.closeCompilers();
  closeBuilderContexts();
  return Promise.resolve();
}

export function memoryReport(): Dict {
  const usage = process.memoryUsage(), heap = v8.getHeapStatistics();
  return {
    ok: true, pid: process.pid, appCopy: APP_TAG,
    process: { rssBytes: usage.rss, heapUsedBytes: usage.heapUsed, heapTotalBytes: usage.heapTotal, externalBytes: usage.external, arrayBufferBytes: usage.arrayBuffers,
      heapLimitBytes: heap.heap_size_limit },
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

export function extensionServices(): extensions.HostServices {
  return {
    appDir: APP_DIR,
    stateRoot: localState.stateLayout(APP_DIR).root,
    dataRoot: () => appState.dataRoot,
    studioDir: () => appState.studioDir,
    sequenceDir: () => appState.sequenceDir,
    authDir: () => appState.authDir,
    sequenceFile: (dataset: unknown): string => BuilderRequest.sequenceFile(dataset),
    revisions: {
      context: revisionHistory.revisionContext,
      validateMeta: revisionHistory.validateMeta,
    },
    errors: {
      AuthorizationError, OSError: FileSystemError, RuntimeError: OperationError,
      StaleRevError, ValueError: InputError,
    },
  };
}

export async function startExtensions(specs: readonly string[]): Promise<string[]> {
  extensions.resetExtensions();
  appState.extensionSpecs = [...specs];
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

export function setReloader(action: (() => Promise<ReloadReport>) | null): void {
  reloader = action;
}

export function serveScriptState(): Dict {
  const now = mtimeSeconds(SERVE_SCRIPT);
  const changed = Boolean(now) && Math.abs(now - appState.serveScriptMtimeAtStart) > 0.001;
  return { path: SERVE_SCRIPT, mtimeAtStart: appState.serveScriptMtimeAtStart, mtimeNow: now, changed, reloaded: false };
}

const TOP_LEVEL_REV_RE = /"_rev"\s*:\s*(\d+)/;

export function documentRevision(target: string): number | null {
  let head: Buffer;
  try {
    const fd = fs.openSync(target, 'r');
    try {
      const buffer = Buffer.alloc(4096);
      head = buffer.subarray(0, fs.readSync(fd, buffer, 0, 4096, 0));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
  const text = head.toString('latin1');
  const match = TOP_LEVEL_REV_RE.exec(text);
  if (match && !text.slice(1, match.index).includes('{') && !text.slice(0, match.index).includes('[')) return Number(match[1]);
  let document: unknown;
  try {
    document = parse(readText(target));
  } catch {
    return null;
  }
  const value = isObject(document) ? document._rev : null;
  if (!isInt(value) || value < 0) return null;
  return value;
}

const RESPONSES: Record<number, [string, string]> = {
  200: ['OK', 'Request fulfilled, document follows'],
  201: ['Created', 'Document created, URL follows'],
  202: ['Accepted', 'Request accepted, processing continues off-line'],
  301: ['Moved Permanently', 'Object moved permanently -- see URI list'],
  304: ['Not Modified', 'Document has not changed since given time'],
  400: ['Bad Request', 'Bad request syntax or unsupported method'],
  403: ['Forbidden', 'Request forbidden -- authorization will not help'],
  404: ['Not Found', 'Nothing matches the given URI'],
  409: ['Conflict', 'Request conflict'],
  500: ['Internal Server Error', 'Server got itself in trouble'],
  501: ['Not Implemented', 'Server does not support this operation'],
  503: ['Service Unavailable', 'The server cannot process the request due to a high load'],
};

const ERROR_MESSAGE_FORMAT = `<!DOCTYPE HTML>
<html lang="en">
    <head>
        <meta charset="utf-8">
        <style type="text/css">
            :root {
                color-scheme: light dark;
            }
        </style>
        <title>Error response</title>
    </head>
    <body>
        <h1>Error response</h1>
        <p>Error code: %(code)d</p>
        <p>Message: %(message)s.</p>
        <p>Error code explanation: %(code)s - %(explain)s.</p>
    </body>
</html>
`;

const EXTENSIONS_MAP: Record<string, string> = {
  '.gz': 'application/gzip', '.Z': 'application/octet-stream', '.bz2': 'application/x-bzip2', '.xz': 'application/x-xz',
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8',
};
const MIME_TYPES: Record<string, string> = {
  '.js': 'text/javascript', '.mjs': 'text/javascript', '.epub': 'application/epub+zip', '.gz': 'application/gzip', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.doc': 'application/msword', '.dot': 'application/msword', '.wiz': 'application/msword',
  '.nq': 'application/n-quads', '.nt': 'application/n-triples', '.bin': 'application/octet-stream', '.a': 'application/octet-stream',
  '.dll': 'application/octet-stream', '.exe': 'application/octet-stream', '.o': 'application/octet-stream', '.obj': 'application/octet-stream',
  '.so': 'application/octet-stream', '.oda': 'application/oda', '.ogx': 'application/ogg', '.pdf': 'application/pdf',
  '.p7c': 'application/pkcs7-mime', '.ps': 'application/postscript', '.ai': 'application/postscript', '.eps': 'application/postscript',
  '.trig': 'application/trig', '.m3u': 'application/vnd.apple.mpegurl', '.m3u8': 'application/vnd.apple.mpegurl',
  '.xls': 'application/vnd.ms-excel', '.xlb': 'application/vnd.ms-excel', '.eot': 'application/vnd.ms-fontobject',
  '.ppt': 'application/vnd.ms-powerpoint', '.pot': 'application/vnd.ms-powerpoint', '.ppa': 'application/vnd.ms-powerpoint',
  '.pps': 'application/vnd.ms-powerpoint', '.pwz': 'application/vnd.ms-powerpoint', '.odg': 'application/vnd.oasis.opendocument.graphics',
  '.odp': 'application/vnd.oasis.opendocument.presentation', '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odt': 'application/vnd.oasis.opendocument.text', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.rar': 'application/vnd.rar', '.wasm': 'application/wasm', '.7z': 'application/x-7z-compressed', '.bcpio': 'application/x-bcpio',
  '.cpio': 'application/x-cpio', '.csh': 'application/x-csh', '.deb': 'application/x-debian-package', '.dvi': 'application/x-dvi',
  '.gtar': 'application/x-gtar', '.hdf': 'application/x-hdf', '.h5': 'application/x-hdf5', '.latex': 'application/x-latex',
  '.mif': 'application/x-mif', '.cdf': 'application/x-netcdf', '.nc': 'application/x-netcdf', '.p12': 'application/x-pkcs12',
  '.php': 'application/x-httpd-php', '.pfx': 'application/x-pkcs12', '.ram': 'application/x-pn-realaudio', '.pyc': 'application/x-python-code',
  '.pyo': 'application/x-python-code', '.rpm': 'application/x-rpm', '.sh': 'application/x-sh', '.shar': 'application/x-shar',
  '.swf': 'application/x-shockwave-flash', '.sv4cpio': 'application/x-sv4cpio', '.sv4crc': 'application/x-sv4crc', '.tar': 'application/x-tar',
  '.tcl': 'application/x-tcl', '.tex': 'application/x-tex', '.texi': 'application/x-texinfo', '.texinfo': 'application/x-texinfo',
  '.roff': 'application/x-troff', '.t': 'application/x-troff', '.tr': 'application/x-troff', '.man': 'application/x-troff-man',
  '.me': 'application/x-troff-me', '.ms': 'application/x-troff-ms', '.ustar': 'application/x-ustar', '.src': 'application/x-wais-source',
  '.xsl': 'application/xml', '.rdf': 'application/xml', '.wsdl': 'application/xml', '.xpdl': 'application/xml', '.yaml': 'application/yaml',
  '.yml': 'application/yaml', '.zip': 'application/zip', '.3gp': 'audio/3gpp', '.3gpp': 'audio/3gpp', '.3g2': 'audio/3gpp2',
  '.3gpp2': 'audio/3gpp2', '.aac': 'audio/aac', '.adts': 'audio/aac', '.loas': 'audio/aac', '.ass': 'audio/aac', '.au': 'audio/basic',
  '.snd': 'audio/basic', '.flac': 'audio/flac', '.mka': 'audio/matroska', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.mp2': 'audio/mpeg',
  '.ogg': 'audio/ogg', '.opus': 'audio/opus', '.aif': 'audio/x-aiff', '.aifc': 'audio/x-aiff', '.aiff': 'audio/x-aiff',
  '.ra': 'audio/x-pn-realaudio', '.wav': 'audio/vnd.wave', '.otf': 'font/otf', '.ttf': 'font/ttf', '.weba': 'audio/webm',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.avif': 'image/avif', '.bmp': 'image/bmp', '.emf': 'image/emf', '.fits': 'image/fits',
  '.g3': 'image/g3fax', '.gif': 'image/gif', '.ief': 'image/ief', '.jp2': 'image/jp2', '.jpg': 'image/jpeg', '.jpe': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.jpm': 'image/jpm', '.jpx': 'image/jpx', '.heic': 'image/heic', '.heif': 'image/heif', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.t38': 'image/t38', '.tiff': 'image/tiff', '.tif': 'image/tiff', '.tfx': 'image/tiff-fx',
  '.ico': 'image/vnd.microsoft.icon', '.webp': 'image/webp', '.wmf': 'image/wmf', '.ras': 'image/x-cmu-raster',
  '.pnm': 'image/x-portable-anymap', '.pbm': 'image/x-portable-bitmap', '.pgm': 'image/x-portable-graymap', '.ppm': 'image/x-portable-pixmap',
  '.rgb': 'image/x-rgb', '.xbm': 'image/x-xbitmap', '.xpm': 'image/x-xpixmap', '.xwd': 'image/x-xwindowdump', '.eml': 'message/rfc822',
  '.mht': 'message/rfc822', '.mhtml': 'message/rfc822', '.nws': 'message/rfc822', '.gltf': 'model/gltf+json', '.glb': 'model/gltf-binary',
  '.stl': 'model/stl', '.css': 'text/css', '.csv': 'text/csv', '.html': 'text/html', '.htm': 'text/html', '.md': 'text/markdown',
  '.markdown': 'text/markdown', '.n3': 'text/n3', '.txt': 'text/plain', '.bat': 'text/plain', '.c': 'text/plain', '.h': 'text/plain',
  '.ksh': 'text/plain', '.pl': 'text/plain', '.srt': 'text/plain', '.rtx': 'text/richtext', '.rtf': 'text/rtf',
  '.tsv': 'text/tab-separated-values', '.vtt': 'text/vtt', '.py': 'text/x-python', '.rst': 'text/x-rst', '.etx': 'text/x-setext',
  '.sgm': 'text/x-sgml', '.sgml': 'text/x-sgml', '.vcf': 'text/x-vcard', '.xml': 'text/xml', '.mkv': 'video/matroska',
  '.mk3d': 'video/matroska-3d', '.mp4': 'video/mp4', '.mpeg': 'video/mpeg', '.m1v': 'video/mpeg', '.mpa': 'video/mpeg', '.mpe': 'video/mpeg',
  '.mpg': 'video/mpeg', '.ogv': 'video/ogg', '.mov': 'video/quicktime', '.qt': 'video/quicktime', '.webm': 'video/webm',
  '.avi': 'video/vnd.avi', '.m4v': 'video/x-m4v', '.wmv': 'video/x-ms-wmv', '.movie': 'video/x-sgi-movie',
};
const SUFFIX_MAP: Record<string, string> = { '.svgz': '.svg.gz', '.tgz': '.tar.gz', '.taz': '.tar.gz', '.tz': '.tar.gz', '.tbz2': '.tar.bz2', '.txz': '.tar.xz' };
const ENCODINGS_MAP = new Set(['.gz', '.Z', '.bz2', '.xz', '.br']);

function splitext(target: string): [string, string] {
  const sep = Math.max(target.lastIndexOf('/'), target.lastIndexOf('\\'));
  const dot = target.lastIndexOf('.');
  if (dot > sep) {
    let index = sep + 1;
    while (index < dot) {
      if (target[index] !== '.') return [target.slice(0, dot), target.slice(dot)];
      index += 1;
    }
  }
  return [target, ''];
}

function guessFileType(target: string): string | null {
  let [base, ext] = splitext(target);
  while (ext.toLowerCase() in SUFFIX_MAP) [base, ext] = splitext(base + SUFFIX_MAP[ext.toLowerCase()]);
  if (ENCODINGS_MAP.has(ext)) [base, ext] = splitext(base);
  else if (ENCODINGS_MAP.has(ext.toLowerCase())) [base, ext] = splitext(base);
  return MIME_TYPES[ext] ?? MIME_TYPES[ext.toLowerCase()] ?? null;
}

export function guessType(target: string): string {
  const [, ext] = splitext(target.replace(/\\/g, '/'));
  const exact = EXTENSIONS_MAP[ext];
  if (exact !== undefined) return exact;
  const lower = ext.toLowerCase();
  const folded = EXTENSIONS_MAP[lower];
  if (folded !== undefined) return folded;
  return guessFileType(target) ?? 'application/octet-stream';
}

function htmlEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function quote(text: string): string {
  let out = '';
  for (const byte of Buffer.from(text, 'utf8')) {
    const char = String.fromCharCode(byte);
    out += /[A-Za-z0-9_.\-~/]/.test(char) ? char : '%' + byte.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

export function unquote(text: string): string {
  if (!text.includes('%')) return text;
  return text.replace(/(?:%[0-9A-Fa-f]{2})+/g, run => {
    const bytes = Buffer.from(run.replace(/%/g, ''), 'hex');
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  });
}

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
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq === -1) continue;
    const value = pair.slice(eq + 1);
    if (!value) continue;
    const name = unquote(pair.slice(0, eq).replace(/\+/g, ' '));
    const decoded = unquote(value.replace(/\+/g, ' '));
    const list = out.get(name) ?? [];
    list.push(decoded);
    out.set(name, list);
  }
  return out;
}

function queryOf(target: string): string {
  const noFragment = at(target.split('#', 1), 0);
  const index = noFragment.indexOf('?');
  return index === -1 ? '' : noFragment.slice(index + 1);
}

function queryValue(target: string, name: string, fallback = ''): string {
  return parseQs(queryOf(target)).get(name)?.[0] ?? fallback;
}

export function isLoopback(address: string): boolean {
  const text = at(address.split('%', 1), 0);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  const v4 = mapped ? at(mapped, 1) : text;
  const parts = v4.split('.');
  if (parts.length === 4 && parts.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255 && !(part.length > 1 && part.startsWith('0')))) return parts[0] === '127';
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
  readonly method: string;
  readonly path: string;
  readonly rawHeaders: [string, string][];
  readonly client: string;
  private readonly body: BodyReader;
  private readonly res: ServerResponse;

  constructor(request: IncomingMessage, response: ServerResponse) {
    this.method = request.method ?? 'GET';
    this.path = request.url ?? '/';
    this.rawHeaders = [];
    for (let index = 0; index + 1 < request.rawHeaders.length; index += 2) this.rawHeaders.push([at(request.rawHeaders, index), at(request.rawHeaders, index + 1)]);
    this.client = request.socket.remoteAddress ?? '';
    this.body = new BodyReader(request);
    this.res = response;
  }

  header(name: string): string | null {
    const lower = name.toLowerCase();
    for (const [key, value] of this.rawHeaders) if (key.toLowerCase() === lower) return value;
    return null;
  }

  private contentLength(): number {
    return integerFrom(this.header('Content-Length') || 0);
  }

  private send(code: number, headers: [string, string][], body: Buffer | null, reason?: string, catalogueCache = false): void {
    const all: [string, string][] = catalogueCache ? headers : [...headers, ['Cache-Control', 'no-store']];
    this.res.writeHead(code, reason ?? RESPONSES[code]?.[0] ?? '', all.flat());
    this.res.end(body !== null && this.method !== 'HEAD' ? body : undefined);
  }

  sendJson(code: number, value: unknown): void {
    const data = Buffer.from(dumps(value), 'utf8');
    this.send(code, [['Content-Type', 'application/json'], ['Content-Length', String(data.length)]], data);
  }

  sendError(code: number, message: string | null = null): void {
    const [short, long] = RESPONSES[code] ?? ['???', '???'];
    const text = message ?? short;
    const headers: [string, string][] = [['Connection', 'close']];
    let body: Buffer | null = null;
    if (code >= 200 && code !== 204 && code !== 205 && code !== 304) {
      body = Buffer.from(ERROR_MESSAGE_FORMAT.replace('%(code)d', String(code)).replace('%(message)s', htmlEscape(text))
        .replace('%(code)s', String(code)).replace('%(explain)s', htmlEscape(long)), 'utf8');
      headers.push(['Content-Type', 'text/html;charset=utf-8'], ['Content-Length', String(body.length)]);
    }
    this.send(code, headers, body, text);
  }

  private sendAuthError(error: unknown): void {
    this.sendJson(403, { ok: false, error: 'forbidden', detail: errorText(error) });
  }

  private sendReadOnly(): void {
    this.sendJson(403, { ok: false, error: READ_ONLY_TEXT });
  }

  private async readJsonBody(size: number): Promise<unknown> {
    return size ? parse(decodeUtf8(await this.body.read(size))) : {};
  }

  private async loosePayload(): Promise<unknown> {
    return this.readJsonBody(this.contentLength());
  }

  private async payload(): Promise<Dict> {
    const payload = await this.loosePayload();
    if (!isObject(payload)) throw new InputError('payload must be a JSON object');
    return payload;
  }

  private static datasetFile(dir: string, dataset: unknown, invalidLabel: string, checkSlash = true, fallback = ''): string {
    const raw = filledText(dataset, fallback);
    if (checkSlash && (raw.includes('/') || raw.includes('\\') || raw.includes('..'))) throw new InputError(invalidLabel === 'settings' ? 'missing/invalid settings name' : 'missing/invalid dataset');
    const clean = raw.replace(/[^A-Za-z0-9_-]/g, '');
    if (!clean) throw new InputError(invalidLabel === 'settings' ? 'missing/invalid settings name' : 'missing/invalid dataset');
    const target = resolvePath(path.join(dir, clean + '.json'));
    if (!isInside(target, resolvePath(dir))) throw new InputError(`invalid ${invalidLabel} path`);
    return BuilderRequest.dataFile(target);
  }

  private static dataFile(target: string): string {
    if (!isInside(target, appState.dataRoot)) return target;
    const own = projectSource(slashRelative(target, appState.dataRoot));
    if (own !== null || !fs.existsSync(datasetRegistry.localRegistryPath())) return own ?? target;
    const rel = slashRelative(target, appState.dataRoot);
    const mapped = documentPath(rel, datasetRegistry.readRegistryDocument());
    return mapped === rel ? target : path.join(appState.dataRoot, ...mapped.split('/'));
  }

  sequencePath(dataset: unknown): string {
    return BuilderRequest.sequenceFile(dataset);
  }

  static sequenceFile(dataset: unknown): string {
    return BuilderRequest.datasetFile(appState.sequenceDir, dataset, 'sequence');
  }

  private lookPath(dataset: unknown): string {
    return BuilderRequest.datasetFile(appState.lookDir, dataset, 'look');
  }

  private builderCopyPath(dataset: unknown): string {
    return BuilderRequest.datasetFile(appState.builderCopyDir, dataset, 'builder copy');
  }

  private formPath(dataset: unknown): string {
    return BuilderRequest.datasetFile(appState.formDir, dataset, 'form');
  }

  private settingsPath(name: unknown): string {
    return BuilderRequest.datasetFile(appState.settingsDir, name, 'settings', true, 'builder');
  }

  private authPath(dataset: unknown): string {
    return BuilderRequest.datasetFile(appState.authDir, dataset, 'authored', false);
  }

  async handle(): Promise<void> {
    if (appState.shared !== null && !sharedRequest(this.method, this.route(), parseQs(queryOf(this.path)), this.relPath(), datasetRegistry.readRegistryDocument())) {
      this.sendJson(403, { ok: false, error: NOT_SHARED_TEXT });
      return;
    }
    if (this.method === 'GET') return this.doGet();
    if (this.method === 'HEAD') return this.doHead();
    if (this.method === 'POST') return this.doPost();
    this.sendError(501, `Unsupported method (${show(this.method)})`);
  }

  private route(): string {
    return at(this.path.split('?', 1), 0);
  }

  private doHead(): Promise<void> {
    try {
      const route = this.route();
      if (route === '/catalogue.json') { this.catalogueGet(true); return Promise.resolve(); }
      this.sendHead();
      return Promise.resolve();
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  private async doGet(): Promise<void> {
    const route = this.route();
    const routes: Record<string, () => void | Promise<void>> = {
      '/catalogue.json': () => this.catalogueGet(),
      '/load-builder-project': () => this.loadBuilderProject(),
      '/load-look': () => this.loadLook(),
      '/load-builder-copy': () => this.loadBuilderCopy(),
      '/load-form': () => this.loadForm(),
      '/load-settings': () => this.loadSettings(),
      '/load-sequence': () => this.loadSequence(),
      '/load-configure': async () => {
        if (!await this.requireBuilderCode()) return;
        await this.loadConfigure();
      },
      '/load-configuration': async () => {
        if (!await this.requireBuilderCode()) return;
        await this.loadConfiguration();
      },
      '/source-revisions': () => this.sourceRevisions(),
      ['/' + builderVersion.FILE_NAME]: () => this.sendJson(200, builderVersion.builderVersion(APP_DIR, true)),
      '/admin/memory': () => this.adminMemory(),
      [extensions.CLIENT_PREFIX + 'manifest']: () => this.extensionManifest(),
    };
    const action = Object.prototype.hasOwnProperty.call(routes, route) ? routes[route] : undefined;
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
    } catch (error) {
      this.sendJson(503, { ok: false, error: 'builder-code-unavailable', detail: errorText(error) });
      return false;
    }
  }

  private async doPost(): Promise<void> {
    const route = this.route();
    if (route === '/catalogue-snapshot') { await this.cataloguePost(); return; }
    if (!await this.requireBuilderCode()) return;
    const routes: Record<string, () => void | Promise<void>> = {
      '/admin/reload': () => this.adminReload(),
    };
    const action = Object.prototype.hasOwnProperty.call(routes, route) ? routes[route] : undefined;
    if (action) {
      await action();
      return;
    }
    if (await this.extensionRoute(route)) return;
    this.sendJson(404, { ok: false, error: 'unknown endpoint' });
  }

  private catalogueGet(head = false): void {
    const published = configuredCatalogueStore()?.read();
    if (!published) { this.send(404, [['Content-Length', '0'], ['Cache-Control', 'no-store']], null); return; }
    const headers: [string, string][] = [['Content-Type', 'application/json; charset=utf-8'], ['Cache-Control', 'public, no-cache'], ['ETag', published.etag]];
    if (this.header('If-None-Match')?.split(',').some(value => value.trim().replace(/^W\//, '') === published.etag || value.trim() === '*')) {
      this.send(304, headers, null, undefined, true); return;
    }
    const body = Buffer.from(published.json);
    headers.push(['Content-Length', String(body.length)]);
    this.send(200, headers, head ? null : body, undefined, true);
  }

  private async cataloguePost(): Promise<void> {
    if (appState.readonly) { this.sendReadOnly(); return; }
    try {
      const origin = this.header('Origin');
      if (origin && new URL(origin).host !== this.header('Host')) throw new AuthorizationError('Cross-origin catalogue publication refused');
      if (!this.header('Content-Type')?.toLowerCase().startsWith('application/json')) {
        this.sendJson(415, { ok: false, error: 'application/json required' }); return;
      }
      if (this.contentLength() > MAX_CATALOGUE_BYTES) { this.sendJson(413, { ok: false, error: 'Catalogue exceeds size limit' }); return; }
      const store = configuredCatalogueStore();
      if (!store) { this.sendJson(503, { ok: false, error: 'Catalogue storage is not configured' }); return; }
      const published = store.publish(await this.loosePayload(), this.header('If-Match') ?? undefined);
      this.sendJson(200, { ok: true, revision: published.snapshot.revision, etag: published.etag });
    } catch (error) {
      if (error instanceof AuthorizationError) { this.sendAuthError(error); return; }
      this.sendJson(error instanceof CatalogueConflict ? 409 : 400, { ok: false, error: 'Catalogue publication rejected' });
    }
  }

  private extensionContext(route: string): extensions.RouteContext {
    return {
      method: this.method,
      path: this.path,
      route,
      query: parseQs(queryOf(this.path)),
      client: this.client,
      header: name => this.header(name),
      contentLength: () => this.contentLength(),
      actor: () => LOCAL_ACTOR,
      authorize: () => LOCAL_ACTOR,
      payload: () => this.payload(),
      body: size => this.body.read(size),
      loopback: () => {
        try {
          return isLoopback(this.client);
        } catch {
          return false;
        }
      },
      sameOrigin: () => this.sameOrigin(),
      sendJson: (status, value) => this.sendJson(status, value),
      send: (status, headers, body) => this.send(status, headers, body),
      sendFile: (file, contentType) => {
        const data = readBytes(file);
        this.send(200, [['Content-Type', contentType ?? guessType(file)], ['Content-Length', String(data.length)]], data);
      },
      sendError: (status, message = null) => this.sendError(status, message),
      sendAuthError: error => this.sendAuthError(error),
      onClose: listener => {
        const onClose = (): void => {
          if (!this.res.writableEnded) listener();
        };
        this.res.once('close', onClose);
        return () => this.res.removeListener('close', onClose);
      },
      answered: () => this.res.writableEnded,
      gone: () => this.res.socket === null || this.res.socket.destroyed,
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
    try {
      await handler(this.extensionContext(route));
    } catch (error) {
      if (error instanceof AuthorizationError && !this.res.headersSent) this.sendAuthError(error);
      else throw new Unanswered(error);
    }
    return true;
  }

  private extensionManifest(): void {
    if (!extensions.servesClient()) {
      this.sendJson(404, { ok: false, error: 'no extension serves browser modules' });
      return;
    }
    this.sendJson(200, { ok: true, ...extensions.clientManifest() });
  }

  private extensionClientFile(route: string): void {
    let found: ReturnType<typeof extensions.clientFile>;
    try {
      found = extensions.clientFile(unquote(route));
    } catch (error) {
      const body = Buffer.from(errorText(error) + '\n', 'utf8');
      this.send(500, [['Content-Type', 'text/plain; charset=utf-8'], ['Content-Length', String(body.length)]], body);
      return;
    }
    if (found === null) {
      this.sendError(404, 'File not found');
      return;
    }
    this.send(200, [['Content-Type', found.contentType], ['Content-Length', String(found.body.length)]], found.body);
  }

  private relPath(): string | null {
    try {
      return normalizeRelPath(unquote(this.path)) || 'builder.html';
    } catch (error) {
      if (error instanceof AuthorizationError) return null;
      throw error;
    }
  }

  private translatePath(): string {
    const rel = this.relPath();
    if (rel === null) return path.join(APP_DIR, '.forbidden-path');
    const themed = appState.theme?.files.get(rel);
    if (themed !== undefined) return themed;
    if (rel === 'builder.html') return path.join(APP_DIR, 'builder', 'builder.html');
    if (rel === 'favicon.svg') return path.join(APP_DIR, 'builder', 'favicon.svg');
    const shared = SHARED_UI_ASSETS[rel];
    if (shared !== undefined) return shared;
    const three = threePackageFile(rel);
    if (three !== null) return three;
    const parts = rel.split('/').filter(Boolean);
    if (rel.startsWith(DATA_DIR)) return BuilderRequest.dataFile(path.join(appState.dataRoot, ...parts));
    const base = rel === BUILDER_FILES.registry ? appState.dataRoot : APP_DIR;
    return path.join(base, ...parts);
  }

  private absentOptionalFiles(): string[] {
    let raw: Dict;
    try {
      raw = datasetRegistry.readRegistryDocument();
    } catch {
      return [];
    }
    const served = builderRegistry(raw);
    const datasets = isObject(served['datasets']) ? served['datasets'] : {};
    const candidates = new Set<string>([PRINTER_BASES_INDEX]);
    const bases = new Set<string>();
    for (const row of Object.values(datasets)) {
      if (!isObject(row)) continue;
      const base = filledText(row['base']).replace(/\/?$/, '/');
      if (base && base !== '/') bases.add(base);
    }
    for (const base of bases) {
      for (const kind of OPTIONAL_PROJECT_FILES) candidates.add(base + folderName(kind));
    }
    const absent: string[] = [];
    for (const rel of candidates) {
      if (appState.shared !== null && rel !== PRINTER_BASES_INDEX && !sharedPath(rel, raw)) continue;
      if (appState.theme?.files.has(rel)) continue;
      const target = BuilderRequest.dataFile(path.join(appState.dataRoot, ...rel.split('/')));
      if (!isFile(target)) absent.push(rel);
    }
    return absent.sort(compareCodePoints);
  }

  private sendHead(withBody = false): void {
    let target = this.translatePath();
    if (samePath(target, builderFile(appState.dataRoot, 'registry')) && (projectsRoots().length || fs.existsSync(datasetRegistry.localRegistryPath()))) {
      const body = Buffer.from(JSON.stringify(builderRegistry(datasetRegistry.readRegistryDocument()), null, 2) + '\n', 'utf8');
      this.send(200, [['Content-type', 'application/json'], ['Content-Length', String(body.length)]], withBody && this.method !== 'HEAD' ? body : null);
      return;
    }
    const settings = builderSettings(target);
    if (settings) {
      const body = Buffer.from(JSON.stringify(settings, null, 2) + '\n', 'utf8');
      this.send(200, [['Content-type', 'application/json'], ['Content-Length', String(body.length)]], withBody && this.method !== 'HEAD' ? body : null);
      return;
    }
    if (samePath(target, path.join(APP_DIR, 'builder', 'builder.html'))) {
      const themed = appState.theme ? themePage(readText(target), appState.theme) : readText(target);
      const body = Buffer.from(injectAbsentFiles(themed, this.absentOptionalFiles()), 'utf8');
      this.send(200, [['Content-type', guessType(target)], ['Content-Length', String(body.length)]], withBody && this.method !== 'HEAD' ? body : null);
      return;
    }
    const served = isInside(target, APP_DIR) ? slashRelative(target, APP_DIR) : '';
    if (served.startsWith(PART_STEP_DIR)) {
      const body = partStepFile(served);
      if (body === null) { this.sendError(404, 'File not found'); return; }
      this.send(200, [['Content-type', served.endsWith('.json') ? 'application/json' : 'application/octet-stream'], ['Content-Length', String(body.length)]], withBody && this.method !== 'HEAD' ? body : null);
      return;
    }
    if (isDir(target)) {
      const fragmentAt = this.path.indexOf('#');
      const beforeFragment = fragmentAt === -1 ? this.path : this.path.slice(0, fragmentAt);
      const fragment = fragmentAt === -1 ? '' : this.path.slice(fragmentAt + 1);
      const queryAt = beforeFragment.indexOf('?');
      const urlPath = queryAt === -1 ? beforeFragment : beforeFragment.slice(0, queryAt);
      const query = queryAt === -1 ? '' : beforeFragment.slice(queryAt + 1);
      if (!(urlPath.endsWith('/') || urlPath.endsWith('%2f') || urlPath.endsWith('%2F'))) {
        const location = urlPath + '/' + (query ? '?' + query : '') + (fragment ? '#' + fragment : '');
        this.send(301, [['Location', location], ['Content-Length', '0']], null);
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
      const body = Buffer.from(compileError + '\n', 'utf8');
      this.send(500, [['Content-Type', 'text/plain; charset=utf-8'], ['Content-Length', String(body.length)]], withBody ? body : null, 'Browser module does not compile');
      return;
    }
    const contentType = guessType(target);
    if (target.endsWith('/')) {
      this.sendError(404, 'File not found');
      return;
    }
    let fd: number;
    try {
      fd = fs.openSync(target, 'r');
    } catch {
      this.sendError(404, 'File not found');
      return;
    }
    try {
      const info = fs.fstatSync(fd);
      const modifiedSince = this.header('If-Modified-Since');
      if (modifiedSince !== null && this.header('If-None-Match') === null) {
        const since = parseHttpDate(modifiedSince);
        if (since !== null && Math.floor(info.mtimeMs / 1000) * 1000 <= since) {
          this.send(304, [], null);
          return;
        }
      }
      const data = withBody && this.method !== 'HEAD' ? fs.readFileSync(fd) : null;
      this.send(200, [['Content-type', contentType], ['Content-Length', String(info.size)], ['Last-Modified', new Date(Math.floor(info.mtimeMs / 1000) * 1000).toUTCString()]], data);
    } finally {
      fs.closeSync(fd);
    }
  }

  private listDirectory(target: string): void {
    let names: string[];
    try {
      names = fs.readdirSync(target);
    } catch {
      this.sendError(404, 'No permission to list directory');
      return;
    }
    names = names.map((name, order) => ({ name, key: name.toLowerCase(), order }))
      .sort((a, b) => compareCodePoints(a.key, b.key) || a.order - b.order).map(item => item.name);
    const displayPath = htmlEscape(unquote(at(at(this.path.split('#', 1), 0).split('?', 1), 0)));
    const title = `Directory listing for ${displayPath}`;
    const lines = ['<!DOCTYPE HTML>', '<html lang="en">', '<head>', '<meta charset="utf-8">',
      '<style type="text/css">\n:root {\ncolor-scheme: light dark;\n}\n</style>', `<title>${title}</title>\n</head>`,
      `<body>\n<h1>${title}</h1>`, '<hr>\n<ul>'];
    for (const name of names) {
      const full = path.join(target, name);
      let displayName = name, linkName = name;
      if (isDir(full)) {
        displayName = name + '/';
        linkName = name + '/';
      }
      if (isSymlinkNotJunction(full)) displayName = name + '@';
      lines.push(`<li><a href="${quote(linkName)}">${htmlEscape(displayName)}</a></li>`);
    }
    lines.push('</ul>\n<hr>\n</body>\n</html>\n');
    const encoded = Buffer.from(lines.join('\n'), 'utf8');
    this.send(200, [['Content-type', 'text/html; charset=utf-8'], ['Content-Length', String(encoded.length)]], encoded);
  }

  private async adminReload(): Promise<void> {
    if (appState.readonly) {
      this.sendReadOnly();
      return;
    }
    let report: ReloadReport;
    try {
      if (reloader === null) throw new OperationError('this Builder server was not started by serve.ts, so it cannot reload');
      report = await reloader();
    } catch (error) {
      this.sendJson(500, { ok: false, error: errorText(error) });
      return;
    }
    this.sendJson(report.ok ? 200 : 500, report);
  }

  private sourceRevisions(): void {
    try {
      const dataset = queryValue(this.path, 'dataset');
      this.sendJson(200, { ok: true, doc: { project: documentRevision(this.authPath(dataset)), sequence: documentRevision(this.sequencePath(dataset)) } });
    } catch (error) {
      this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private loadSequence(): void {
    try {
      const query = parseQs(queryOf(this.path));
      const dataset = query.get('dataset')?.[0] ?? '';
      const builderSurface = (query.get('surface')?.[0] ?? '') === 'builder';
      const target = this.sequencePath(dataset);
      if (!fs.existsSync(target)) {
        this.sendJson(200, { ok: true, doc: null });
        return;
      }
      const source = readBytes(target);
      let document = parseBytes(source);
      if (builderSurface) document = builderSequenceProjection.projectSequenceDoc(document) as typeof document;
      else mergeStepNotes(dataset, document);
      this.sendJson(200, { ok: true, doc: document, ...(builderSurface ? { sourceHash: crypto.createHash('sha256').update(source).digest('hex') } : {}) });
    } catch (error) {
      this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private async loadConfigure(): Promise<void> {
    try {
      const dataset = queryValue(this.path, 'dataset');
      const paths = datasetRegistry.paths(dataset);
      const sequenceDataset = filledText(paths.row.seq) || dataset;
      const doc = await configure.loadScene({
        dataset: paths.id, sequenceDataset, sequencePath: this.sequencePath(sequenceDataset), matrixPath: paths.matrix, manifestPath: paths.manifest,
      });
      this.sendJson(200, { ok: true, doc });
    } catch (error) {
      if (error instanceof configure.ConfigureSourceChanged) this.sendJson(409, { ok: false, error: 'configure-sources-changed', detail: errorText(error) });
      else this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private async loadConfiguration(): Promise<void> {
    try {
      const dataset = queryValue(this.path, 'dataset');
      const code = queryValue(this.path, 'config');
      const { sceneForBuilder } = await import('./joins/scene.ts');
      const out = await sceneForBuilder(dataset, code, { evaluate: queryValue(this.path, 'evaluate') === '1' && !appState.readonly });
      this.sendJson(out.status, out.body);
    } catch (error) {
      this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private loadDoc(pathFor: (dataset: string) => string, staleIsConflict = false): void {
    try {
      const dataset = queryValue(this.path, 'dataset');
      const target = pathFor(dataset);
      if (!fs.existsSync(target)) {
        this.sendJson(200, { ok: true, doc: null });
        return;
      }
      this.sendJson(200, { ok: true, doc: parse(readText(target)) });
    } catch (error) {
      if (staleIsConflict && error instanceof StaleRevError) this.sendJson(409, { ok: false, error: 'stale', detail: errorText(error) });
      else this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private loadLook(): void {
    this.loadDoc(dataset => this.lookPath(dataset), true);
  }

  private loadBuilderCopy(): void {
    this.loadDoc(dataset => this.builderCopyPath(dataset));
  }

  private loadForm(): void {
    this.loadDoc(dataset => this.formPath(dataset));
  }

  private loadSettings(): void {
    try {
      const qs = parseQs(queryOf(this.path));
      const name = qs.get('name')?.[0] ?? 'builder';
      const target = this.settingsPath(name);
      if (!fs.existsSync(target)) {
        this.sendJson(200, { ok: true, doc: null });
        return;
      }
      this.sendJson(200, { ok: true, doc: builderSettings(target) ?? parse(readText(target)) });
    } catch (error) {
      this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }

  private adminMemory(): void {
    this.sendJson(200, memoryReport());
  }

  private loadBuilderProject(): void {
    try {
      const dataset = queryValue(this.path, 'dataset');
      const target = this.authPath(dataset);
      const authored = fs.existsSync(target) ? parse(readText(target)) : {};
      this.sendJson(200, { ok: true, doc: builderProjectProjection.projectAuthoredDoc(authored, dataset) });
    } catch (error) {
      this.sendJson(400, { ok: false, error: errorText(error) });
    }
  }
}

function parseHttpDate(text: string): number | null {
  const match = /^\s*(?:[A-Za-z]{3},\s*)?(\d{1,2})\s+([A-Za-z]{3})\s+(\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([A-Za-z]+|[+-]\d{4})?\s*$/.exec(text);
  if (!match) return null;
  const months = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const month = months.indexOf(at(match, 2).toLowerCase());
  if (month === -1) return null;
  let year = Number(match[3]);
  if (at(match, 3).length === 2) year += year > 68 ? 1900 : 2000;
  const zone = (match[7] ?? '').toUpperCase();
  if (zone && !['GMT', 'UT', 'UTC', 'Z', '+0000', '-0000'].includes(zone)) return null;
  return Date.UTC(year, month, Number(match[1]), Number(match[4]), Number(match[5]), Number(match[6] ?? 0));
}

function isSymlinkNotJunction(target: string): boolean {
  try {
    if (!fs.lstatSync(target).isSymbolicLink()) return false;
    if (process.platform !== 'win32') return true;
    const link = fs.readlinkSync(target);
    return !(path.isAbsolute(link) && isDir(target));
  } catch {
    return false;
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
  try {
    state = browserBuild.ensureOutput(APP_DIR, rel.split(path.sep).join('/'));
  } catch (error) {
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
    await refreshAll();
    await gateReady();
  } catch (error) {
    process.stderr.write(`[builder] Builder code is unavailable: ${errorText(error)}
`);
    throw error;
  }
}

export async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const builder = new BuilderRequest(request, response);
  try {
    await builder.handle();
  } catch (error) {
    const cause = error instanceof Unanswered ? error.cause : error;
    process.stderr.write(`Builder request ${builder.method} ${builder.path} failed: ${cause instanceof Error ? cause.stack ?? cause.message : String(cause)}\n`);
    if (!response.headersSent) response.destroy();
    else response.end();
  }
}

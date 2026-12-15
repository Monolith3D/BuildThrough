import fs from 'node:fs';
import { createRequire, stripTypeScriptTypes } from 'node:module';
import path from 'node:path';
import type * as TS from 'typescript';
import { InputError } from './errors.ts';
import { isFile, isInside, isSymlink, resolvePath } from './files.ts';
import { isObject } from './json_value.ts';

export const PLUGINS_ENV = 'BUILDER_PLUGINS';
export const PLUGIN_DOCUMENT = 'plugin.json';
export const PLUGIN_FORMAT = 'builder-plugin-v1';
export const PLUGINS_DIR = 'plugins/';
export const CORE_IMPORT_PREFIX = 'buildthrough/core/';
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const PLUGINS_ELEMENT_RE = /<script type="application\/json" id="builder-plugins">([\s\S]*?)<\/script>/g;
const IMPORTMAP_RE = /(<script type="importmap">\s*)([\s\S]*?)(\s*<\/script>)/;
const MODULE_PATH_RE = /^\.\/(?:_runtime\/[a-f0-9]{64}\/)?plugins\/[a-z0-9][a-z0-9-]*\/.+\.m?js$/;
const SERVED_SUFFIX_RE = /\.(?:m?js|json|css|svg|png|jpe?g|webp|woff2?)$/i;

export interface SitePluginBrowser {
  dir: string;
  entry: string;
  moduleUrl: string;
}

export interface SitePluginNode {
  entry: string;
}

export interface SitePlugin {
  id: string;
  dir: string;
  browser: SitePluginBrowser | null;
  node: SitePluginNode | null;
}

let cachedTs: typeof TS | null = null;
const loadTs = (): typeof TS => cachedTs ??= createRequire(import.meta.url)('typescript') as typeof TS;

export function pluginsRoots(env: NodeJS.ProcessEnv = process.env): string[] {
  const raw = String(env[PLUGINS_ENV] ?? '').trim();
  if (!raw) return [];
  const seen = new Set<string>(), out: string[] = [];
  for (const part of raw.split(path.delimiter).map(item => item.trim()).filter(Boolean)) {
    const resolved = path.resolve(part);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      out.push(resolved);
    }
  }
  return out;
}

export function configurePlugins(roots: readonly string[] | null, env: NodeJS.ProcessEnv = process.env): string[] {
  const resolved = (roots ?? []).map(item => path.resolve(item));
  if (resolved.length) env[PLUGINS_ENV] = resolved.join(path.delimiter);
  else delete env[PLUGINS_ENV];
  return resolved;
}

export function takePluginsOption(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): string[] {
  const roots: string[] = [], rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    if (arg === '--plugins' && i + 1 < argv.length) roots.push(argv[++i] ?? '');
    else if (arg.startsWith('--plugins=')) roots.push(arg.slice('--plugins='.length));
    else rest.push(arg);
  }
  if (roots.length) configurePlugins(roots, env);
  return rest;
}

function checkRelativePluginPath(raw: unknown, label: string): string {
  if (typeof raw !== 'string' || !raw.trim() || raw.includes('\\') || raw.startsWith('/') || raw.includes('?') || raw.includes('#')) {
    throw new InputError(`${label}: must be a relative POSIX path`);
  }
  const normalized = path.posix.normalize(raw);
  if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../')) {
    throw new InputError(`${label}: must stay inside the plugin directory`);
  }
  return normalized;
}

function resolveContained(root: string, rel: string, label: string): string {
  const target = path.resolve(root, ...rel.split('/'));
  if (!isInside(target, root)) throw new InputError(`${label}: escapes ${root}`);
  if (fs.existsSync(target)) {
    if (isSymlink(target) || !isInside(resolvePath(target), root)) throw new InputError(`${label}: symlinks are forbidden`);
  }
  return target;
}

export function loadPlugin(spec: string): SitePlugin {
  const rawDir = path.resolve(spec);
  if (!fs.existsSync(rawDir) || !fs.statSync(rawDir).isDirectory()) throw new InputError(`plugin folder not found: ${spec}`);
  const dir = resolvePath(rawDir);
  const manifestPath = path.join(dir, PLUGIN_DOCUMENT);
  if (!isFile(manifestPath) || isSymlink(manifestPath)) throw new InputError(`no plugin manifest ${manifestPath}`);
  let doc: unknown;
  try { doc = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
  catch (error) { throw new InputError(`${manifestPath}: ${error instanceof Error ? error.message : String(error)}`); }
  if (!isObject(doc)) throw new InputError(`${manifestPath}: must be an object`);
  const unknown = Object.keys(doc).filter(key => !['format', 'id', 'browser', 'node'].includes(key));
  if (unknown.length) throw new InputError(`${manifestPath}: unknown fields ${unknown.join(', ')}`);
  if (doc['format'] !== PLUGIN_FORMAT) throw new InputError(`${manifestPath}: format must be ${PLUGIN_FORMAT}`);
  const id = doc['id'];
  if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id)) throw new InputError(`${manifestPath}: id must match ${PLUGIN_ID_RE.source}`);
  let browser: SitePluginBrowser | null = null;
  if (doc['browser'] !== undefined) {
    if (!isObject(doc['browser'])) throw new InputError(`${manifestPath}: browser must be an object`);
    const badBrowser = Object.keys(doc['browser']).filter(key => !['dir', 'entry'].includes(key));
    if (badBrowser.length) throw new InputError(`${manifestPath}: browser has unknown fields ${badBrowser.join(', ')}`);
    const subDir = doc['browser']['dir'] === undefined ? '.' : String(doc['browser']['dir']);
    const browserDir = subDir === '.' ? dir : resolveContained(dir, checkRelativePluginPath(subDir, `${manifestPath}: browser.dir`), `${manifestPath}: browser.dir`);
    if (!fs.existsSync(browserDir) || !fs.statSync(browserDir).isDirectory() || isSymlink(browserDir)) throw new InputError(`${manifestPath}: browser.dir is not a directory`);
    const entry = checkRelativePluginPath(doc['browser']['entry'], `${manifestPath}: browser.entry`);
    if (!/\.m?js$/.test(entry)) throw new InputError(`${manifestPath}: browser.entry must end in .js or .mjs`);
    const entryPath = resolveContained(browserDir, entry, `${manifestPath}: browser.entry`);
    const tsSibling = entry.endsWith('.js') ? resolveContained(browserDir, entry.slice(0, -3) + '.ts', `${manifestPath}: browser.entry`) : null;
    if (!isFile(entryPath) && !(tsSibling && isFile(tsSibling))) throw new InputError(`${manifestPath}: browser.entry not found: ${entry}`);
    browser = { dir: browserDir, entry, moduleUrl: `./${PLUGINS_DIR}${id}/${entry}` };
  }
  let node: SitePluginNode | null = null;
  if (doc['node'] !== undefined) {
    if (!isObject(doc['node'])) throw new InputError(`${manifestPath}: node must be an object`);
    const badNode = Object.keys(doc['node']).filter(key => key !== 'entry');
    if (badNode.length) throw new InputError(`${manifestPath}: node has unknown fields ${badNode.join(', ')}`);
    const entry = checkRelativePluginPath(doc['node']['entry'], `${manifestPath}: node.entry`);
    if (!/\.(?:[cm]?js|ts)$/.test(entry)) throw new InputError(`${manifestPath}: node.entry must be a .ts, .js, or .mjs file`);
    const entryPath = resolveContained(dir, entry, `${manifestPath}: node.entry`);
    if (!isFile(entryPath)) throw new InputError(`${manifestPath}: node.entry not found: ${entry}`);
    node = { entry: entryPath };
  }
  if (!browser && !node) throw new InputError(`${manifestPath}: must declare browser or node`);
  return { id, dir, browser, node };
}

export function loadPlugins(roots: readonly string[] = pluginsRoots()): SitePlugin[] {
  const seen = new Set<string>(), out: SitePlugin[] = [];
  for (const root of roots) {
    const plugin = loadPlugin(root);
    if (seen.has(plugin.id)) throw new InputError(`duplicate plugin id: ${plugin.id}`);
    seen.add(plugin.id);
    out.push(plugin);
  }
  return out;
}

export function pluginsPage(html: string, plugins: readonly SitePlugin[]): string {
  const modules = plugins.flatMap(plugin => plugin.browser ? [plugin.browser.moduleUrl] : []);
  if (!modules.length) return html;
  const match = IMPORTMAP_RE.exec(html);
  if (!match || html.split('</head>').length !== 2) throw new InputError('builder.html does not hold an importmap and one </head>');
  const map = JSON.parse(match[2] ?? '{}') as { imports?: Record<string, string> };
  const imports = { ...(map.imports ?? {}), [CORE_IMPORT_PREFIX]: './core/' };
  const nextMap = `${match[1]}${JSON.stringify({ ...map, imports })}${match[3]}`;
  const tag = `<script type="application/json" id="builder-plugins">${JSON.stringify({ version: 1, modules }).replace(/</g, '\\u003c')}</script>`;
  return html.replace(IMPORTMAP_RE, () => nextMap).replace('</head>', () => tag + '</head>');
}

export function pluginManifestFromHtml(html: string): { present: boolean; count: number; modules: string[]; invalid: string[] } {
  const matches = [...html.matchAll(PLUGINS_ELEMENT_RE)];
  if (!matches.length) return { present: false, count: 0, modules: [], invalid: [] };
  if (matches.length > 1) return { present: true, count: matches.length, modules: [], invalid: ['multiple builder-plugins manifests'] };
  const invalid: string[] = [];
  let parsed: unknown;
  try { parsed = JSON.parse(matches[0]?.[1] ?? ''); }
  catch (error) { return { present: true, count: 1, modules: [], invalid: [`invalid builder-plugins JSON: ${error instanceof Error ? error.message : String(error)}`] }; }
  if (!isObject(parsed) || parsed['version'] !== 1 || !Array.isArray(parsed['modules'])) {
    return { present: true, count: 1, modules: [], invalid: ['builder-plugins must be {version: 1, modules: [...]}'] };
  }
  const modules: string[] = [];
  for (const item of parsed['modules']) {
    if (typeof item !== 'string' || !MODULE_PATH_RE.test(item) || item.includes('..') || item.includes('?') || item.includes('#')) {
      invalid.push(`invalid plugin entry: ${String(item)}`);
    } else {
      modules.push(item);
    }
  }
  return { present: true, count: 1, modules, invalid };
}

export function pluginEntryPaths(html: string): string[] {
  const parsed = pluginManifestFromHtml(html);
  if (!parsed.present || parsed.invalid.length) return [];
  return parsed.modules.map(item => item.replace(/^\.\/(?:_runtime\/[a-f0-9]{64}\/)?/, ''));
}

export function pluginBrowserFile(relative: string, plugins: readonly SitePlugin[]): { bytes: Buffer; contentType: string } | null {
  if (!relative.startsWith(PLUGINS_DIR)) return null;
  const tail = relative.slice(PLUGINS_DIR.length);
  const slash = tail.indexOf('/');
  if (slash <= 0) return null;
  const id = tail.slice(0, slash), rest = tail.slice(slash + 1);
  if (!rest || rest.includes('\\') || rest.split('/').some(part => !part || part === '.' || part === '..')) return null;
  const plugin = plugins.find(item => item.id === id);
  if (!plugin?.browser || !SERVED_SUFFIX_RE.test(rest)) return null;
  const root = plugin.browser.dir;
  const target = path.resolve(root, ...rest.split('/'));
  if (!isInside(target, root)) return null;
  const mime = (name: string): string => name.endsWith('.mjs') || name.endsWith('.js') ? 'text/javascript; charset=utf-8'
    : name.endsWith('.json') ? 'application/json; charset=utf-8'
      : name.endsWith('.css') ? 'text/css; charset=utf-8'
        : name.endsWith('.svg') ? 'image/svg+xml' : 'application/octet-stream';
  if (isFile(target) && !isSymlink(target) && isInside(resolvePath(target), root)) {
    return { bytes: fs.readFileSync(target), contentType: mime(rest) };
  }
  if (rest.endsWith('.js')) {
    const tsFile = target.slice(0, -3) + '.ts';
    if (isFile(tsFile) && !isSymlink(tsFile) && isInside(resolvePath(tsFile), root)) {
      const stripped = stripTypeScriptTypes(fs.readFileSync(tsFile, 'utf8'), { mode: 'strip' });
      return { bytes: Buffer.from(stripped, 'utf8'), contentType: 'text/javascript; charset=utf-8' };
    }
  }
  return null;
}

export function stagePluginBrowserFiles(plugin: SitePlugin, stageDir: string): string {
  if (!plugin.browser) throw new InputError(`plugin ${plugin.id} has no browser entry`);
  const srcRoot = plugin.browser.dir;
  const destRoot = path.join(stageDir, plugin.id);
  fs.rmSync(destRoot, { recursive: true, force: true });
  fs.mkdirSync(destRoot, { recursive: true });
  const ts = loadTs();
  const walk = (current: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink() || !isInside(resolvePath(full), srcRoot)) throw new InputError(`plugin ${plugin.id}: symlink or escaping path ${entry.name}`);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const rel = path.relative(srcRoot, full).split(path.sep).join('/');
      if (rel.endsWith('.test.ts') || rel.endsWith('.test.js') || rel.endsWith('.d.ts') || rel.endsWith('.map')) continue;
      if (rel.endsWith('.ts')) {
        const jsRel = rel.slice(0, -3) + '.js';
        const target = path.join(destRoot, ...jsRel.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        const emitted = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
          fileName: full,
          compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: true, sourceMap: false },
        }).outputText;
        fs.writeFileSync(target, emitted, 'utf8');
      } else if (SERVED_SUFFIX_RE.test(rel)) {
        const target = path.join(destRoot, ...rel.split('/'));
        if (rel.endsWith('.js') && fs.existsSync(full.slice(0, -3) + '.ts')) continue;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(full, target);
      }
    }
  };
  walk(srcRoot);
  return destRoot;
}

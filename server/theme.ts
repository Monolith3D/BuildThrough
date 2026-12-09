import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { NEUTRAL_THEME, parseTheme, type Theme } from '../core/theme.ts';
import { InputError } from './errors.ts';
import { jsonEquals } from './json_value.ts';
import { DATA_DIR } from './project_files.ts';

export const THEMES_ROOT = 'themes';
export const THEME_DOCUMENT = 'theme.json';
export const LEGACY_BRAND_OPTION_ERROR = '--brand was renamed to --theme';
export const NEUTRAL_HEAD = '<title>BuildThrough</title>\n<link rel="icon" href="favicon.svg" type="image/svg+xml">\n';
const ELEMENT = /<script type="application\/json" id="builder-brand">([\s\S]*?)<\/script>/;
const THEME_NAME = /^[a-z0-9][a-z0-9-]*$/;
const CODE_SUFFIX = /\.(?:[cm]?[jt]sx?|py|sh|bash|zsh|ps1|bat|cmd|wasm)$/i;
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

export interface SiteTheme {
  name: string;
  dir: string;
  theme: Theme;
  home: Readonly<Record<string, string>> | null;
  head: string;
  files: ReadonlyMap<string, string>;
}

export const SITE_HOME_ENV = 'MONOLITH_BUILDER_HOME';
export const SITE_HOME_GIT_KEY = 'builder.home';

export function hasLegacyBrandOption(argv: readonly string[]): boolean {
  return argv.some(token => token === '--brand' || token.startsWith('--brand='));
}

export function isThemeName(value: string): boolean {
  return THEME_NAME.test(value);
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, ch => HTML_ESCAPES[ch] ?? ch);
}

function defaultHead(name: string): string {
  return `<title>${escapeHtml(name)}</title>\n<link rel="icon" href="favicon.svg" type="image/svg+xml">\n`;
}

export function siteHome(root: string, name: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const configured = String(env[SITE_HOME_ENV] ?? '').trim();
  const git = configured ? null : spawnSync('git', ['config', '--get', SITE_HOME_GIT_KEY], { cwd: root, encoding: 'utf8', windowsHide: true });
  const file = configured ? path.resolve(configured) : git?.status === 0 && git.stdout.trim() ? path.resolve(root, git.stdout.trim()) : null;
  if (file === null) return {};
  let document: unknown;
  try {
    document = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new InputError(`site home addresses ${file} cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const lanes = document !== null && typeof document === 'object' && !Array.isArray(document) ? (document as Record<string, unknown>)[name] ?? {} : null;
  if (lanes === null || typeof lanes !== 'object' || Array.isArray(lanes)) throw new InputError(`site home addresses ${file}: each theme is a map of lanes to addresses`);
  return lanes as Record<string, unknown>;
}

export function resolveThemeDir(root: string, spec: string): { name: string; dir: string; label: string } {
  if (isThemeName(spec)) {
    const dir = path.join(root, THEMES_ROOT, spec);
    return { name: spec, dir, label: `${THEMES_ROOT}/${spec}` };
  }
  const dir = path.resolve(spec);
  return { name: path.basename(dir), dir, label: dir };
}

function assertNoThemeCode(dir: string, label: string): void {
  for (const entry of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const full = path.join(dir, entry);
    if (!fs.statSync(full).isFile()) continue;
    const rel = entry.split(path.sep).join('/');
    if (CODE_SUFFIX.test(rel)) {
      throw new InputError(`theme ${label} contains code file ${rel}: a theme is values and images`);
    }
  }
}

export function loadTheme(root: string, spec: string): SiteTheme {
  if (!spec.trim()) throw new InputError('theme name or folder path must not be empty');
  const { name, dir, label } = resolveThemeDir(root, spec);
  const manifest = path.join(dir, THEME_DOCUMENT);
  if (!fs.existsSync(manifest) || !fs.statSync(manifest).isFile()) throw new InputError(`no theme ${label}/${THEME_DOCUMENT}`);
  assertNoThemeCode(dir, label);
  const { home: own = null, ...words } = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Record<string, unknown>;
  const local = siteHome(root, name);
  const home = Object.keys(local).length ? Object.fromEntries(Object.entries({ ...(own as object | null), ...local }).sort(([a], [b]) => (a < b ? -1 : 1))) : own;
  const lanes = home !== null && typeof home === 'object' && !Array.isArray(home) ? Object.values(home) : null;
  if (home !== null && !lanes?.every(address => typeof address === 'string' && URL.canParse(address))) throw new InputError(`${label}/${THEME_DOCUMENT}: home is a map of lanes to addresses`);
  const theme = parseTheme(words);
  const headFile = path.join(dir, 'head.html');
  const head = fs.existsSync(headFile) ? fs.readFileSync(headFile, 'utf8') : defaultHead(theme.name);
  const files = new Map<string, string>();
  const shipped = path.join(dir, 'files');
  for (const file of fs.existsSync(shipped) ? fs.readdirSync(shipped, { recursive: true, encoding: 'utf8' }).sort() : []) {
    if (fs.statSync(path.join(shipped, file)).isFile()) files.set(file.split(path.sep).join('/'), path.join(shipped, file));
  }
  return { name, dir, theme, home: home as SiteTheme['home'], head, files };
}

export function themesIn(root: string): SiteTheme[] {
  const dir = path.join(root, THEMES_ROOT);
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort().filter(name => fs.existsSync(path.join(dir, name, THEME_DOCUMENT))).map(name => loadTheme(root, name)) : [];
}

export function themePage(html: string, pack: SiteTheme): string {
  if (ELEMENT.test(html) || html.split(NEUTRAL_HEAD).length !== 2 || html.split('</head>').length !== 2) throw new InputError('builder.html does not hold the neutral head and one </head>');
  const element = '<script type="application/json" id="builder-brand">' + JSON.stringify(pack.theme).replace(/</g, '\\u003c') + '</script>';
  return html.replace(NEUTRAL_HEAD, () => pack.head).replace('</head>', () => element + '</head>');
}

export function pageTheme(html: string): Theme {
  const text = ELEMENT.exec(html)?.[1];
  return text ? parseTheme(JSON.parse(text)) : NEUTRAL_THEME;
}

export function themeSettings(document: Readonly<Record<string, unknown>>, pack: SiteTheme | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(document)) {
    if (key !== 'projectsHome') out[key] = value;
    if (key === '_rev' && pack?.home) out['projectsHome'] = pack.home;
  }
  if (pack?.home && !('projectsHome' in out)) out['projectsHome'] = pack.home;
  return out;
}

export function themeLeaks(dir: string, pack: SiteTheme, projectNames: readonly string[]): string[] {
  const own = new Set([NEUTRAL_THEME.name, ...NEUTRAL_THEME.name.split(/\W+/)].filter(Boolean));
  const phrases = [pack.theme.name, pack.theme.wordmark, pack.theme.prefix]
    .map(text => text.trim())
    .filter(phrase => phrase && !own.has(phrase));
  const hosts = [pack.theme.publicOrigin, ...Object.values(pack.home ?? {})].filter(Boolean).map(address => new URL(address).hostname);
  const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const terms = [...new Set(phrases)]
    .sort((a, b) => b.length - a.length)
    .map(phrase => `(?<![A-Za-z0-9_])${escape(phrase)}(?![A-Za-z0-9_])`)
    .concat([...new Set(hosts)].map(escape));
  const pattern = terms.length ? new RegExp(terms.join('|')) : null;
  const digest = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');
  const marks = new Set([...pack.files.values()].map(file => digest(fs.readFileSync(file))));
  const found: string[] = [];
  for (const file of fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).sort()) {
    const name = file.split(path.sep).join('/');
    if (name.startsWith(DATA_DIR) || ['LICENSE.txt', 'NOTICE.txt'].includes(name) || !fs.statSync(path.join(dir, file)).isFile()) continue;
    const bytes = fs.readFileSync(path.join(dir, file));
    if (marks.has(digest(bytes))) { found.push(`${name}: a file of theme ${pack.name}`); continue; }
    if (!/\.(html|[cm]?js|css|json|svg|txt)$/.test(name) || !pattern) continue;
    const text = projectNames.reduce((rest, project) => rest.split(project).join(''), bytes.toString('utf8'));
    const match = pattern.exec(text);
    if (match) found.push(`${name}: "${match[0]}" of theme ${pack.name}`);
  }
  return found;
}

export function siteThemeLeaks(dir: string, root: string, projectNames: readonly string[]): string[] {
  const page = path.join(dir, 'builder.html');
  if (!fs.existsSync(page)) return [];
  try {
    const worn = pageTheme(fs.readFileSync(page, 'utf8'));
    return themesIn(root).filter(pack => !jsonEquals(pack.theme, worn)).flatMap(pack => themeLeaks(dir, pack, projectNames)).map(leak => 'theme: ' + leak);
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
    return [`theme: builder.html carries no theme the Builder can read: ${error.message}`];
  }
}

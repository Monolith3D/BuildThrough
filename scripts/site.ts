import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DOWNLOADS_SURFACE, downloadFilesDir, downloadPageProblems } from '../core/download-page.ts';
import * as dsreg from '../pipeline/dataset_registry.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { mergeLocalBuilderSettings } from '../server/dataset_documents.ts';
import { errorText } from '../server/errors.ts';
import { resolvePath } from '../server/files.ts';
import { isObject } from '../server/json_value.ts';
import { BUILDER_FILES, PROJECT_DOCUMENT, PROJECT_FILE_KINDS, STANDARD_COMPONENTS_ENV, builderFile, configureProjects, declares, folderFile, foldProject, projectFile, projectFolders, projectsRoots, settingsWithProjects, spec } from '../server/project_files.ts';
import { projectSceneAssets } from '../server/scene_assets.ts';
import { THEME_DOCUMENT, THEMES_ROOT, isThemeName, loadTheme } from '../server/theme.ts';
import { PLUGINS_ENV, loadPlugins } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { dumps, parse } from '../server/storage_json.ts';
import { writeProjectPage, type WithheldOptions } from './download_page.ts';
import type { WantedCard } from './frames/project_cards.ts';
import { gitText } from './script_utils.ts';

type Row = Record<string, unknown>;
const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGER = path.join(ROOT, 'pipeline', 'package_builder_deploy.ts');
export const PROFILE_FORMAT = 'builder-site-v1';
export const PAGE_DOCUMENT = 'download-page.json';
export const RELEASED_ENV = 'BUILDER_RELEASED_PROJECTS';
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const SWITCHES = ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'deployFlags', 'withheldOptions'];

export type SiteProject = { path: string } | { repo: string; folder: string; ref: string };
export interface Profile {
  theme: string | null;
  printers?: string | null;
  standardComponents?: string | null;
  plugins?: string[];
  projects: SiteProject[];
  switches: { projectAvailability: Record<string, boolean>; phaseSurfaces: Record<string, Record<string, boolean>>; stageReleases: Record<string, 'released' | 'all'>; deployFlags: Record<string, boolean>; withheldOptions: Record<string, WithheldOptions> };
}

export const siteHooks = {
  git: (args: string[]): string => gitText(args, { maxBuffer: 1 << 26 }).trim(),
  packager: (args: string[], env?: NodeJS.ProcessEnv): number => spawnSync(process.execPath, [PACKAGER, ...args], { cwd: ROOT, stdio: 'inherit', ...(env ? { env } : {}) }).status ?? 1,
  captureCards: async (bundle: string, wanted: WantedCard[], store: string): Promise<unknown> => (await import('./frames/project_cards.ts')).captureCards(bundle, wanted, store),
};

const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8'));
const trackedSettings = (): Row => {
  const file = builderFile(ROOT, 'settings');
  return fs.existsSync(file) ? parse(fs.readFileSync(file, 'utf8')) as Row : { version: 1, _rev: 0, projectAvailability: {}, unlistedSurfaces: {}, withheldSurfacePaths: {}, phaseSurfaces: {}, cfgCameraDir: [0, 0.577858, 0.816137], projectPresentation: {}, stageReleases: {} };
};
const projectName = (project: { id: string; row: Row }): string => String(project.row['project'] ?? project.id);
const resolveThemeSpec = (theme: string, profileDir: string): string => isThemeName(theme) && fs.existsSync(path.join(ROOT, THEMES_ROOT, theme, THEME_DOCUMENT)) ? theme : path.resolve(profileDir, theme);
const booleans = (value: unknown): value is Record<string, boolean> => isObject(value) && Object.values(value).every(v => typeof v === 'boolean');
const nonEmptyStr = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export function readProfile(file: string): Profile {
  const refuse = (why: string): never => { throw new Error(`${file}: ${why}`); };
  const doc = readJson(file);
  if (!isObject(doc) || doc['format'] !== PROFILE_FORMAT) return refuse(`format must be ${PROFILE_FORMAT}`);
  if ('brand' in doc) refuse('"brand" was renamed to "theme"');
  const unknown = Object.keys(doc).filter(k => !['format', 'theme', 'printers', 'standardComponents', 'plugins', 'projects', 'switches'].includes(k));
  if (unknown.length) refuse(`unknown fields: ${unknown.join(', ')}`);
  const { theme, printers, standardComponents, plugins, projects, switches = {} } = doc;
  if (printers !== undefined && !nonEmptyStr(printers)) refuse('printers must name a printers file path');
  if (standardComponents !== undefined && !nonEmptyStr(standardComponents)) refuse('standardComponents must name a standard components folder path');
  if (plugins !== undefined) {
    if (!Array.isArray(plugins) || !plugins.every(nonEmptyStr)) return refuse('plugins must be a list of plugin folder paths');
    const profileDir = path.dirname(path.resolve(file));
    try { loadPlugins(plugins.map(item => path.resolve(profileDir, item))); }
    catch (error) { return refuse(`plugins: ${errorText(error)}`); }
  }
  if (theme !== undefined) {
    if (!nonEmptyStr(theme)) return refuse('theme must name a theme in themes/ or a theme folder path, or be left out for no theme');
    try { loadTheme(ROOT, resolveThemeSpec(theme, path.dirname(path.resolve(file)))); }
    catch (error) {
      return refuse(`theme must name a theme in themes/ or a theme folder path (${errorText(error)})`);
    }
  }
  if (!Array.isArray(projects) || !projects.length) return refuse('projects must list at least one project');
  const listed = projects.map((entry: unknown, at): SiteProject => {
    const where = `projects[${at}]`;
    if (isObject(entry) && Object.keys(entry).join() === 'path' && typeof entry['path'] === 'string' && entry['path']) return { path: entry['path'] };
    if (!isObject(entry) || Object.keys(entry).some(k => !['repo', 'folder', 'ref'].includes(k))) return refuse(`${where} must be { "path" } or { "repo", "folder", "ref" }`);
    const { repo, folder, ref = 'main' } = entry;
    if (typeof repo !== 'string' || !REPO.test(repo)) refuse(`${where}.repo must be <owner>/<name>`);
    if (typeof folder !== 'string' || !folder || path.isAbsolute(folder) || folder.split(/[\\/]/).includes('..')) refuse(`${where}.folder must be a folder inside the repository`);
    if (typeof ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)) refuse(`${where}.ref must be a branch or a commit`);
    return { repo: repo as string, folder: folder as string, ref: ref as string };
  });
  if (!isObject(switches) || Object.keys(switches).some(k => !SWITCHES.includes(k))) return refuse(`switches may hold only ${SWITCHES.join(', ')}`);
  const { projectAvailability = {}, phaseSurfaces = {}, stageReleases = {}, deployFlags = {}, withheldOptions = {} } = switches;
  if (!booleans(projectAvailability)) refuse('switches.projectAvailability must map projects to true or false');
  if (!isObject(phaseSurfaces) || !Object.values(phaseSurfaces).every(booleans)) refuse('switches.phaseSurfaces must map projects to surfaces set true or false');
  if (!isObject(stageReleases) || !Object.values(stageReleases).every(v => v === 'released' || v === 'all')) refuse('switches.stageReleases must map projects to "released" or "all"');
  if (!booleans(deployFlags)) refuse('switches.deployFlags must set flags true or false');
  const codes = (v: unknown): boolean => Array.isArray(v) && v.length > 0 && v.every(c => typeof c === 'string' && c.length > 0);
  if (!isObject(withheldOptions) || !Object.values(withheldOptions).every(f => isObject(f) && Object.values(f).every(codes))) refuse('switches.withheldOptions must map projects to option fields and the value codes the site leaves out');
  return {
    theme: theme ?? null,
    ...(typeof printers === 'string' ? { printers } : {}),
    ...(typeof standardComponents === 'string' ? { standardComponents } : {}),
    ...(Array.isArray(plugins) ? { plugins } : {}),
    projects: listed,
    switches: { projectAvailability, phaseSurfaces, stageReleases, deployFlags, withheldOptions } as Profile['switches'],
  };
}

export function profilePluginFolders(file: string): string[] {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return [];
  const doc = readJson(file);
  const plugins = isObject(doc) && Array.isArray(doc['plugins']) ? doc['plugins'] as unknown[] : [];
  return plugins.filter(nonEmptyStr).map(entry => path.resolve(path.dirname(file), entry));
}

export function profileProjectFolders(file: string): string[] {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return [];
  const doc = readJson(file);
  const projects = isObject(doc) && Array.isArray(doc['projects']) ? doc['projects'] as unknown[] : [];
  return projects.flatMap(e => isObject(e) && typeof e['path'] === 'string' ? [path.resolve(path.dirname(file), e['path'])] : []).filter(f => fs.existsSync(path.join(f, PROJECT_DOCUMENT)));
}

export const releasedProjectFolders = (site?: string | null): string[] =>
  site ? profileProjectFolders(site) : (process.env[RELEASED_ENV] ?? '').split(path.delimiter).filter(Boolean).map(e => path.resolve(ROOT, e));
export const liveProjectFolders = (site?: string | null): string[] => projectsRoots().length ? [] : releasedProjectFolders(site);

export function fetchProject(project: { repo: string; folder: string; ref: string }, cache: string): string {
  const clone = path.join(cache, 'repos', ...project.repo.split('/'));
  if (!fs.existsSync(clone)) siteHooks.git(['clone', '--no-checkout', '--filter=blob:none', `https://github.com/${project.repo}.git`, clone]);
  else siteHooks.git(['-C', clone, 'fetch', '--prune', 'origin']);
  const commitOf = (name: string): string | null => {
    try {
      return siteHooks.git(['-C', clone, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`]);
    } catch {
      return null;
    }
  };
  const commit = commitOf(`origin/${project.ref}`) ?? commitOf(project.ref);
  if (commit === null) throw new Error(`${project.repo} has no branch or commit ${project.ref}`);
  const folder = path.posix.normalize(project.folder.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '');
  const checkout = path.join(cache, 'checkouts', ...project.repo.split('/'), `${commit}-${crypto.createHash('sha256').update(folder).digest('hex').slice(0, 16)}`);
  if (!fs.existsSync(checkout)) {
    siteHooks.git(['-C', clone, 'worktree', 'add', '--no-checkout', '--detach', checkout, commit]);
    siteHooks.git(['-C', checkout, 'sparse-checkout', 'set', '--no-cone', `/${folder}/`]);
    siteHooks.git(['-C', checkout, 'reset', '--hard', commit]);
  }
  const target = path.join(checkout, ...folder.split('/').filter(Boolean));
  if (!fs.existsSync(target)) throw new Error(`${project.repo} has no folder ${project.folder} at ${project.ref}`);
  return target;
}

export function stageProject(datasetId: string, paths: dsreg.DatasetPaths, settings: Row, stage: string): string {
  const to = path.join(stage, datasetId);
  const row = paths.row;
  const copy = { recursive: true, dereference: true };
  fs.rmSync(to, { recursive: true, force: true });
  for (const kind of PROJECT_FILE_KINDS) {
    const own = folderFile(kind), from = projectFile(ROOT, datasetId, row, kind);
    if (own !== null && spec(kind).place.in !== 'area' && path.relative(paths.root, from) !== path.relative('model', own)) throw new Error(`${datasetId}: its ${kind} is not ${own} of its project folder`);
  }
  fs.cpSync(paths.root, path.join(to, path.dirname(folderFile('manifest') as string)), copy);
  for (const kind of PROJECT_FILE_KINDS) {
    const own = folderFile(kind), from = projectFile(ROOT, datasetId, row, kind);
    if (spec(kind).place.in === 'area' && own !== null && (!spec(kind).field || declares(row, kind)) && fs.existsSync(from)) fs.cpSync(from, path.join(to, own), copy);
  }
  const library = builderFile(ROOT, 'library');
  for (const file of projectSceneAssets(ROOT, paths.root).files.filter(item => item.startsWith(library + path.sep))) {
    const asset = path.relative(library, file).split(path.sep)[0] as string;
    fs.cpSync(path.join(library, asset), path.join(to, 'assets', asset), copy);
  }
  fs.writeFileSync(path.join(to, PROJECT_DOCUMENT), dumps(foldProject(datasetId, row, settings), { indent: 2, ensureAscii: false }) + '\n');
  return to;
}

export function resolveProjects(profile: Profile, profileDir: string, cache: string): string[] {
  return profile.projects.map(entry => {
    if (!('path' in entry)) return fetchProject(entry, cache);
    const folder = resolvePath(path.resolve(profileDir, entry.path));
    if (fs.existsSync(path.join(folder, PROJECT_DOCUMENT)) || fs.existsSync(path.join(folder, PAGE_DOCUMENT))) return folder;
    const registry = dsreg.loadRegistry();
    const localFile = builderFile(ROOT, 'localSettings');
    const own = Object.keys(registry.datasets).map(id => dsreg.paths(id, registry)).find(p => resolvePath(p.root) === folder);
    if (!own) throw new Error(`${entry.path} holds no ${PROJECT_DOCUMENT} and is no project folder of this checkout`);
    const tracked = trackedSettings();
    return stageProject(own.id, own, fs.existsSync(localFile) ? mergeLocalBuilderSettings(tracked, parse(fs.readFileSync(localFile, 'utf8')) as Row) : tracked, path.join(cache, 'stage'));
  });
}

export function siteSettings(profile: Profile, folders: readonly string[]): Row {
  configureProjects(folders);
  const settings = settingsWithProjects(trackedSettings());
  const named = new Map(projectFolders().map(p => [projectName(p), p]));
  for (const key of ['projectAvailability', 'phaseSurfaces'] as const) for (const [name, value] of Object.entries<unknown>(profile.switches[key])) {
    if (!named.has(name)) throw new Error(`switches.${key} names ${name}, which the profile does not list`);
    const map: Row = { ...(settings[key] as Row | undefined) };
    map[name] = isObject(value) ? { ...(map[name] as Row | undefined), ...value } : value;
    settings[key] = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a < b ? -1 : 1));
  }
  for (const [name, stages] of Object.entries(profile.switches.stageReleases)) {
    const project = named.get(name);
    if (!project) throw new Error(`switches.stageReleases names ${name}, which the profile does not list`);
    if (stages === 'released') continue;
    const seq = readJson(path.join(project.folder, folderFile('sequence') as string)) as { seq?: { stageOrder?: string[] } };
    settings['stageReleases'] = { ...(settings['stageReleases'] as Row), [name]: Object.fromEntries((seq.seq?.stageOrder ?? []).map(s => [s, true])) };
  }
  return settings;
}

function missingCards(report: string, settings: Row): WantedCard[] {
  const cards = ((readJson(report) as { verification?: { cards?: Record<string, { project: string; inputs: string; from: string | null }> } }).verification?.cards) ?? {};
  const presentation = (settings['projectPresentation'] ?? {}) as Record<string, { thumbnailConfig?: unknown } | undefined>;
  return Object.entries(cards).filter(([, card]) => card.from === null || card.from === 'stale').map(([dataset, card]) => {
    const code = presentation[card.project]?.thumbnailConfig;
    return { dataset, project: card.project, inputs: card.inputs, code: typeof code === 'string' ? code : '' };
  });
}

export async function buildSite(profileFile: string, out: string, cache: string): Promise<number> {
  configureProjects([]);
  const profile = readProfile(profileFile);
  const profileDir = path.dirname(path.resolve(profileFile));
  const site = path.basename(profileFile, '.json');
  const standardDir = profile.standardComponents ? path.resolve(profileDir, profile.standardComponents) : null;
  const pluginDirs = (profile.plugins ?? []).map(item => path.resolve(profileDir, item));
  const envOverrides: Record<string, string> = {};
  if (standardDir && !process.env[STANDARD_COMPONENTS_ENV]) envOverrides[STANDARD_COMPONENTS_ENV] = standardDir;
  if (pluginDirs.length && !process.env[PLUGINS_ENV]) envOverrides[PLUGINS_ENV] = pluginDirs.join(path.delimiter);
  const packagerEnv = Object.keys(envOverrides).length ? { ...process.env, ...envOverrides } : undefined;
  const listed = resolveProjects(profile, profileDir, cache);
  const authored = listed.filter(f => fs.existsSync(path.join(f, PAGE_DOCUMENT)));
  const settings = siteSettings(profile, listed.filter(f => !authored.includes(f)));
  const surfaces = (settings['phaseSurfaces'] ?? {}) as Record<string, Record<string, boolean> | undefined>;
  const pagesDir = path.join(cache, 'sites', `${site}.pages`);
  fs.rmSync(pagesDir, { recursive: true, force: true });
  const paged = projectFolders().filter(p => surfaces[projectName(p)]?.[DOWNLOADS_SURFACE] === true);
  const pages: string[] = [];
  for (const name of Object.keys(profile.switches.withheldOptions)) {
    if (!paged.some(p => projectName(p) === name)) throw new Error(`switches.withheldOptions names ${name}, which the site does not offer as a page with no 3D model`);
  }
  if (paged.length > 0) await ensureNodePluginsLoaded({ plugins: pluginDirs });
  for (const project of paged) {
    const withheld = profile.switches.withheldOptions[projectName(project)];
    const written = await writeProjectPage(project.folder, pagesDir, withheld ? { withheld } : {});
    pages.push(written.project);
    process.stdout.write(`page ${written.project}: ${written.report.lines} lines, no model and no file link\n`);
  }
  for (const folder of authored) {
    const page = readJson(path.join(folder, PAGE_DOCUMENT)) as { project?: string; files?: { path: string }[] };
    const project = String(page.project);
    const problems = downloadPageProblems(page, project);
    if (problems.length) throw new Error(`${path.join(folder, PAGE_DOCUMENT)}: ${problems.join('; ')}`);
    fs.mkdirSync(path.join(pagesDir, project), { recursive: true });
    fs.copyFileSync(path.join(folder, PAGE_DOCUMENT), path.join(pagesDir, `${project}.json`));
    for (const file of page.files ?? []) {
      const name = file.path.slice(downloadFilesDir(project).length);
      fs.copyFileSync(path.join(folder, 'files', name), path.join(pagesDir, project, name));
    }
    pages.push(project);
  }
  const folders = listed.filter(f => !authored.includes(f) && !paged.some(p => p.folder === f));
  for (const key of ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'projectPresentation', 'withheldSurfacePaths', 'unlistedSurfaces']) {
    const map = settings[key];
    if (isObject(map)) settings[key] = Object.fromEntries(Object.entries(map).filter(([name]) => !pages.includes(name)));
  }
  configureProjects(folders);
  const settingsFile = path.join(cache, 'sites', `${site}.settings.json`);
  const store = path.join(cache, 'cards');
  const report = path.join(cache, 'sites', `${site}.report.json`);
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, dumps(settings, { indent: 2, ensureAscii: false }) + '\n');
  const projects = folders.flatMap(f => ['--projects', f]);
  const pluginArgs = pluginDirs.flatMap(d => ['--plugins', d]);
  const packaging = [
    '--out', out, '--settings', settingsFile, ...projects, ...pluginArgs,
    ...(Object.keys(profile.switches.deployFlags).length ? ['--deploy-flags', JSON.stringify(profile.switches.deployFlags)] : []),
    ...(profile.theme ? ['--theme', resolveThemeSpec(profile.theme, profileDir)] : []), ...(pages.length ? ['--pages', pagesDir] : []), '--cards', store, '--report', report,
  ];
  const runPackager = (args: string[]): number => packagerEnv ? siteHooks.packager(args, packagerEnv) : siteHooks.packager(args);
  if (runPackager(packaging) !== 0) return 1;
  const wanted = missingCards(report, settings);
  if (wanted.length) {
    try {
      await siteHooks.captureCards(out, wanted, store);
      for (const card of wanted) process.stdout.write(`card ${card.dataset}: captured into ${path.join(store, card.dataset, card.inputs)}.jpg (its record beside it)\n`);
    } catch (error) {
      process.stderr.write(`site.ts: rendering project picker thumbnails for ${wanted.map(c => c.dataset).join(', ')} failed: ${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
    if (runPackager(packaging) !== 0) return 1;
    const left = missingCards(report, settings).map(c => c.dataset);
    if (left.length) {
      process.stderr.write(`site.ts: no current project picker thumbnail placed for ${left.join(', ')} after rendering it\n`);
      return 1;
    }
  }
  if (runPackager(['--verify-only', out, ...projects]) !== 0) return 1;
  const available = settings['projectAvailability'] as Record<string, unknown> | undefined;
  const expected = projectFolders().filter(p => available?.[projectName(p)] !== false).map(p => p.id);
  const shipped = (readJson(path.join(out, 'bundle-manifest.json')) as { datasets: string[] }).datasets;
  if (shipped.join() !== expected.join()) {
    process.stderr.write(`site.ts: the bundle ships ${shipped.join(', ')}, the profile names ${expected.join(', ')}\n`);
    return 1;
  }
  if (pages.length) process.stdout.write(`site ${site}: pages with no model: ${pages.join(', ')}\n`);
  process.stdout.write(`site ${site}: ${shipped.join(', ')} packaged into ${out} (${BUILDER_FILES.settings} from ${settingsFile})\n`);
  return 0;
}

export function main(argv: string[]): Promise<number> {
  const args = new CliParser('site.ts', 'Build a Builder site from its profile.')
    .positional('command', { choices: ['build'] }).positional('profile')
    .option('--out', { required: true, help: 'the folder the bundle is written to' })
    .option('--cache', { default: path.join(os.tmpdir(), 'builder-sites'), help: 'where fetched repositories and written project folders are kept' })
    .parse(argv);
  return buildSite(String(args.profile), path.resolve(String(args.out)), path.resolve(String(args.cache)));
}

runCli(import.meta.url, main);

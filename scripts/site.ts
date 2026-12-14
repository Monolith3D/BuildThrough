import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DOWNLOADS_SURFACE, downloadFilesDir, downloadPageProblems } from '../core/download-page.ts';
import * as dsreg from '../pipeline/dataset_registry.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { mergeLocalBuilderSettings } from '../server/dataset_documents.ts';
import { resolvePath } from '../server/files.ts';
import {
  BUILDER_FILES, PROJECT_DOCUMENT, PROJECT_FILE_KINDS, STANDARD_COMPONENTS_ENV, builderFile, configureProjects, declares, folderFile, foldProject, projectFile, projectFolders,
  projectsRoots, settingsWithProjects, spec,
} from '../server/project_files.ts';
import { projectSceneAssets } from '../server/scene_assets.ts';
import { THEME_DOCUMENT, THEMES_ROOT, isThemeName, loadTheme } from '../server/theme.ts';
import { dumps, parse } from '../server/storage_json.ts';
import { writeProjectPage } from './download_page.ts';
import type { WithheldOptions } from './download_page.ts';
import type { WantedCard } from './frames/project_cards.ts';

type Row = Record<string, unknown>;
const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGER = path.join(ROOT, 'pipeline', 'package_builder_deploy.ts');
export const PROFILE_FORMAT = 'builder-site-v1';
export const PAGE_DOCUMENT = 'download-page.json';
const REPO = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const SWITCHES = ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'deployFlags', 'withheldOptions'];

export type SiteProject = { path: string } | { repo: string; folder: string; ref: string };
export interface Profile {
  theme: string | null;
  printers?: string | null;
  standardComponents?: string | null;
  projects: SiteProject[];
  switches: {
    projectAvailability: Record<string, boolean>; phaseSurfaces: Record<string, Record<string, boolean>>; stageReleases: Record<string, 'released' | 'all'>; deployFlags: Record<string, boolean>;
    withheldOptions: Record<string, WithheldOptions>;
  };
}

export const siteHooks = {
  git: (args: string[]): string => run('git', args),
  packager: (args: string[], env?: NodeJS.ProcessEnv): number => spawnSync(process.execPath, [PACKAGER, ...args], { cwd: ROOT, stdio: 'inherit', ...(env ? { env } : {}) }).status ?? 1,
  captureCards: async (bundle: string, wanted: WantedCard[], store: string): Promise<unknown> => (await import('./frames/project_cards.ts')).captureCards(bundle, wanted, store),
};

function run(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed: ${(result.stderr || result.error?.message || '').trim()}`);
  return result.stdout.trim();
}

const isRecord = (value: unknown): value is Row => !!value && typeof value === 'object' && !Array.isArray(value);
const booleans = (value: unknown): value is Record<string, boolean> => isRecord(value) && Object.values(value).every(item => typeof item === 'boolean');

export function readProfile(file: string): Profile {
  const refuse = (why: string): never => { throw new Error(`${file}: ${why}`); };
  const document: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!isRecord(document) || document['format'] !== PROFILE_FORMAT) return refuse(`format must be ${PROFILE_FORMAT}`);
  if ('brand' in document) refuse('"brand" was renamed to "theme"');
  const unknown = Object.keys(document).filter(key => !['format', 'theme', 'printers', 'standardComponents', 'projects', 'switches'].includes(key));
  if (unknown.length) refuse(`unknown fields: ${unknown.join(', ')}`);
  const theme = document['theme'], printers = document['printers'], standardComponents = document['standardComponents'], projects = document['projects'], switches = document['switches'] ?? {};
  if (printers !== undefined && (typeof printers !== 'string' || !printers.trim())) refuse('printers must name a printers file path');
  if (standardComponents !== undefined && (typeof standardComponents !== 'string' || !standardComponents.trim())) refuse('standardComponents must name a standard components folder path');
  if (theme !== undefined) {
    if (typeof theme !== 'string' || !theme.trim()) return refuse('theme must name a theme in themes/ or a theme folder path, or be left out for no theme');
    const profileDir = path.dirname(path.resolve(file));
    const resolved = isThemeName(theme) && fs.existsSync(path.join(ROOT, THEMES_ROOT, theme, THEME_DOCUMENT)) ? theme : path.resolve(profileDir, theme);
    try {
      loadTheme(ROOT, resolved);
    } catch (error) {
      return refuse(`theme must name a theme in themes/ or a theme folder path (${error instanceof Error ? error.message : String(error)})`);
    }
  }
  if (!Array.isArray(projects) || !projects.length) return refuse('projects must list at least one project');
  const listed = projects.map((entry: unknown, at): SiteProject => {
    const where = `projects[${at}]`;
    if (isRecord(entry) && Object.keys(entry).join() === 'path' && typeof entry['path'] === 'string' && entry['path']) return { path: entry['path'] };
    if (!isRecord(entry) || Object.keys(entry).some(key => !['repo', 'folder', 'ref'].includes(key))) return refuse(`${where} must be { "path" } or { "repo", "folder", "ref" }`);
    const { repo, folder, ref = 'main' } = entry;
    if (typeof repo !== 'string' || !REPO.test(repo)) refuse(`${where}.repo must be <owner>/<name>`);
    if (typeof folder !== 'string' || !folder || path.isAbsolute(folder) || folder.split(/[\\/]/).includes('..')) refuse(`${where}.folder must be a folder inside the repository`);
    if (typeof ref !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref)) refuse(`${where}.ref must be a branch or a commit`);
    return { repo: repo as string, folder: folder as string, ref: ref as string };
  });
  if (!isRecord(switches) || Object.keys(switches).some(key => !SWITCHES.includes(key))) return refuse(`switches may hold only ${SWITCHES.join(', ')}`);
  const { projectAvailability = {}, phaseSurfaces = {}, stageReleases = {}, deployFlags = {}, withheldOptions = {} } = switches;
  if (!booleans(projectAvailability)) refuse('switches.projectAvailability must map projects to true or false');
  if (!isRecord(phaseSurfaces) || !Object.values(phaseSurfaces).every(booleans)) refuse('switches.phaseSurfaces must map projects to surfaces set true or false');
  if (!isRecord(stageReleases) || !Object.values(stageReleases).every(value => value === 'released' || value === 'all')) refuse('switches.stageReleases must map projects to "released" or "all"');
  if (!booleans(deployFlags)) refuse('switches.deployFlags must set flags true or false');
  const codes = (value: unknown): boolean => Array.isArray(value) && value.length > 0 && value.every(code => typeof code === 'string' && code.length > 0);
  if (!isRecord(withheldOptions) || !Object.values(withheldOptions).every(fields => isRecord(fields) && Object.values(fields).every(codes)))
    refuse('switches.withheldOptions must map projects to option fields and the value codes the site leaves out');
  return {
    theme: theme ?? null,
    ...(typeof printers === 'string' ? { printers } : {}),
    ...(typeof standardComponents === 'string' ? { standardComponents } : {}),
    projects: listed,
    switches: { projectAvailability, phaseSurfaces, stageReleases, deployFlags, withheldOptions } as Profile['switches'],
  };
}

export function profileProjectFolders(file: string): string[] {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return [];
  const document: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
  const projects = isRecord(document) && Array.isArray(document['projects']) ? document['projects'] as unknown[] : [];
  return projects.flatMap(entry => isRecord(entry) && typeof entry['path'] === 'string' ? [path.resolve(path.dirname(file), entry['path'])] : [])
    .filter(folder => fs.existsSync(path.join(folder, PROJECT_DOCUMENT)));
}

export const RELEASED_ENV = 'BUILDER_RELEASED_PROJECTS';

export function releasedProjectFolders(site?: string | null): string[] {
  if (site) return profileProjectFolders(site);
  const named = process.env[RELEASED_ENV];
  return named !== undefined ? named.split(path.delimiter).filter(Boolean).map(entry => path.resolve(ROOT, entry)) : [];
}

export function liveProjectFolders(site?: string | null): string[] {
  return projectsRoots().length ? [] : releasedProjectFolders(site);
}

export function fetchProject(project: { repo: string; folder: string; ref: string }, cache: string): string {
  const clone = path.join(cache, 'repos', ...project.repo.split('/'));
  if (!fs.existsSync(clone)) siteHooks.git(['clone', '--no-checkout', '--filter=blob:none', `https://github.com/${project.repo}.git`, clone]);
  else siteHooks.git(['-C', clone, 'fetch', '--prune', 'origin']);
  const commitOf = (name: string): string | null => { try { return siteHooks.git(['-C', clone, 'rev-parse', '--verify', '--quiet', `${name}^{commit}`]); } catch { return null; } };
  const commit = commitOf(`origin/${project.ref}`) ?? commitOf(project.ref);
  if (commit === null) throw new Error(`${project.repo} has no branch or commit ${project.ref}`);
  const folder = path.posix.normalize(project.folder.replace(/\\/g, '/')).replace(/^\/+|\/+$/g, '');
  const folderKey = crypto.createHash('sha256').update(folder).digest('hex').slice(0, 16);
  const checkout = path.join(cache, 'checkouts', ...project.repo.split('/'), `${commit}-${folderKey}`);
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
  const to = path.join(stage, datasetId), row = paths.row, copy = { recursive: true, dereference: true };
  fs.rmSync(to, { recursive: true, force: true });
  for (const kind of PROJECT_FILE_KINDS) {
    const own = folderFile(kind), from = projectFile(ROOT, datasetId, row, kind);
    if (own === null || spec(kind).place.in === 'area') continue;
    if (path.relative(paths.root, from) !== path.relative('model', own)) throw new Error(`${datasetId}: its ${kind} is not ${own} of its project folder`);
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
    const registry = dsreg.loadRegistry(), localFile = builderFile(ROOT, 'localSettings');
    const own = Object.keys(registry.datasets).map(datasetId => dsreg.paths(datasetId, registry)).find(paths => resolvePath(paths.root) === folder);
    if (!own) throw new Error(`${entry.path} holds no ${PROJECT_DOCUMENT} and is no project folder of this checkout`);
    const tracked = parse(fs.readFileSync(builderFile(ROOT, 'settings'), 'utf8')) as Row;
    const settings = fs.existsSync(localFile) ? mergeLocalBuilderSettings(tracked, parse(fs.readFileSync(localFile, 'utf8')) as Row) : tracked;
    return stageProject(own.id, own, settings, path.join(cache, 'stage'));
  });
}

export function siteSettings(profile: Profile, folders: readonly string[]): Row {
  configureProjects(folders);
  const settings = settingsWithProjects(parse(fs.readFileSync(builderFile(ROOT, 'settings'), 'utf8')) as Row);
  const named = new Map(projectFolders().map(project => [String(project.row['project'] ?? project.id), project]));
  const { stageReleases } = profile.switches;
  for (const key of ['projectAvailability', 'phaseSurfaces'] as const) for (const [name, value] of Object.entries<unknown>(profile.switches[key])) {
    if (!named.has(name)) throw new Error(`switches.${key} names ${name}, which the profile does not list`);
    const map: Row = { ...(settings[key] as Row | undefined) };
    map[name] = isRecord(value) ? { ...(map[name] as Row | undefined), ...value } : value;
    settings[key] = Object.fromEntries(Object.entries(map).sort(([a], [b]) => a < b ? -1 : 1));
  }
  for (const [name, stages] of Object.entries(stageReleases)) {
    const project = named.get(name);
    if (!project) throw new Error(`switches.stageReleases names ${name}, which the profile does not list`);
    if (stages === 'released') continue;
    const sequence = JSON.parse(fs.readFileSync(path.join(project.folder, folderFile('sequence') as string), 'utf8')) as { seq?: { stageOrder?: string[] } };
    settings['stageReleases'] = { ...(settings['stageReleases'] as Row), [name]: Object.fromEntries((sequence.seq?.stageOrder ?? []).map(stage => [stage, true])) };
  }
  return settings;
}

function placedCards(report: string): [string, { project: string; inputs: string; from: string | null }][] {
  return Object.entries(((JSON.parse(fs.readFileSync(report, 'utf8')) as { verification?: { cards?: Record<string, { project: string; inputs: string; from: string | null }> } }).verification?.cards) ?? {});
}

function missingCards(report: string, settings: Row): WantedCard[] {
  const presentation = (settings['projectPresentation'] ?? {}) as Record<string, { thumbnailConfig?: unknown } | undefined>;
  return placedCards(report).filter(([, card]) => card.from === null || card.from === 'stale').map(([dataset, card]) => {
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
  const packagerEnv = standardDir && !process.env[STANDARD_COMPONENTS_ENV]
    ? { ...process.env, [STANDARD_COMPONENTS_ENV]: standardDir }
    : undefined;
  const listed = resolveProjects(profile, profileDir, cache);
  const authored = listed.filter(folder => fs.existsSync(path.join(folder, PAGE_DOCUMENT)));
  const settings = siteSettings(profile, listed.filter(folder => !authored.includes(folder)));
  const surfaces = (settings['phaseSurfaces'] ?? {}) as Record<string, Record<string, boolean> | undefined>;
  const pagesDir = path.join(cache, 'sites', `${site}.pages`);
  fs.rmSync(pagesDir, { recursive: true, force: true });
  const paged = projectFolders().filter(project => surfaces[String(project.row['project'] ?? project.id)]?.[DOWNLOADS_SURFACE] === true);
  const pages: string[] = [];
  const projectName = (project: { id: string; row: Row }): string => String(project.row['project'] ?? project.id);
  for (const name of Object.keys(profile.switches.withheldOptions)) if (!paged.some(project => projectName(project) === name))
    throw new Error(`switches.withheldOptions names ${name}, which the site does not offer as a page with no 3D model`);
  for (const project of paged) {
    const withheld = profile.switches.withheldOptions[projectName(project)];
    const written = await writeProjectPage(project.folder, pagesDir, withheld ? { withheld } : {});
    pages.push(written.project);
    process.stdout.write(`page ${written.project}: ${written.report.lines} lines, no model and no file link\n`);
  }
  for (const folder of authored) {
    const page = JSON.parse(fs.readFileSync(path.join(folder, PAGE_DOCUMENT), 'utf8')) as { project?: string; files?: { path: string }[] };
    const project = String(page.project), problems = downloadPageProblems(page, project);
    if (problems.length) throw new Error(`${path.join(folder, PAGE_DOCUMENT)}: ${problems.join('; ')}`);
    fs.mkdirSync(path.join(pagesDir, project), { recursive: true });
    fs.copyFileSync(path.join(folder, PAGE_DOCUMENT), path.join(pagesDir, `${project}.json`));
    for (const file of page.files ?? []) {
      const name = file.path.slice(downloadFilesDir(project).length);
      fs.copyFileSync(path.join(folder, 'files', name), path.join(pagesDir, project, name));
    }
    pages.push(project);
  }
  const folders = listed.filter(folder => !authored.includes(folder) && !paged.some(project => project.folder === folder));
  for (const key of ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'projectPresentation', 'withheldSurfacePaths', 'unlistedSurfaces']) {
    const map = settings[key];
    if (isRecord(map)) settings[key] = Object.fromEntries(Object.entries(map).filter(([name]) => !pages.includes(name)));
  }
  configureProjects(folders);
  const settingsFile = path.join(cache, 'sites', `${site}.settings.json`);
  fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
  fs.writeFileSync(settingsFile, dumps(settings, { indent: 2, ensureAscii: false }) + '\n');
  const projects = folders.flatMap(folder => ['--projects', folder]);
  const flags = Object.keys(profile.switches.deployFlags).length ? ['--deploy-flags', JSON.stringify(profile.switches.deployFlags)] : [];
  const themeSpec = profile.theme
    ? (isThemeName(profile.theme) && fs.existsSync(path.join(ROOT, THEMES_ROOT, profile.theme, THEME_DOCUMENT))
      ? profile.theme
      : path.resolve(profileDir, profile.theme))
    : null;
  const theme = themeSpec ? ['--theme', themeSpec] : [];
  const store = path.join(cache, 'cards'), report = path.join(cache, 'sites', `${site}.report.json`);
  const packaging = ['--out', out, '--settings', settingsFile, ...projects, ...flags, ...theme, ...(pages.length ? ['--pages', pagesDir] : []), '--cards', store, '--report', report];
  const runPackager = (args: string[]) => packagerEnv ? siteHooks.packager(args, packagerEnv) : siteHooks.packager(args);
  if (runPackager(packaging) !== 0) return 1;
  const wanted = missingCards(report, settings);
  if (wanted.length) {
    try {
      await siteHooks.captureCards(out, wanted, store);
      for (const card of wanted) process.stdout.write(`card ${card.dataset}: captured into ${path.join(store, card.dataset, card.inputs)}.jpg (its record beside it)\n`);
    } catch (error) {
      process.stderr.write(`site.ts: capturing the cards of ${wanted.map(card => card.dataset).join(', ')} failed: ${error instanceof Error ? error.message : String(error)}\n`);
    }
    if (runPackager(packaging) !== 0) return 1;
    const cards = placedCards(report), left = cards.filter(([, card]) => card.from === null).map(([dataset]) => dataset);
    const stale = cards.filter(([, card]) => card.from === 'stale').map(([dataset]) => dataset);
    if (stale.length) process.stderr.write(`site.ts: WARNING STALE cards ship for ${stale.join(', ')}, each an earlier capture. Capture them again as soon as possible\n`);
    if (left.length) {
      process.stderr.write(`site.ts: no card placed for ${left.join(', ')} after capturing it\n`);
      return 1;
    }
  }
  if (runPackager(['--verify-only', out, ...projects]) !== 0) return 1;
  const available = settings['projectAvailability'] as Record<string, unknown> | undefined;
  const expected = projectFolders().filter(project => available?.[String(project.row['project'] ?? project.id)] !== false).map(project => project.id);
  const shipped = (JSON.parse(fs.readFileSync(path.join(out, 'bundle-manifest.json'), 'utf8')) as { datasets: string[] }).datasets;
  if (shipped.join() !== expected.join()) {
    process.stderr.write(`site.ts: the bundle ships ${shipped.join(', ')}, the profile names ${expected.join(', ')}\n`);
    return 1;
  }
  if (pages.length) process.stdout.write(`site ${site}: pages with no model: ${pages.join(', ')}\n`);
  process.stdout.write(`site ${path.basename(profileFile, '.json')}: ${shipped.join(', ')} packaged into ${out} (${BUILDER_FILES.settings} from ${settingsFile})\n`);
  return 0;
}

export function main(argv: string[]): Promise<number> {
  const parser = new CliParser('site.ts', 'Build a Builder site from its profile.');
  parser.positional('command', { choices: ['build'] });
  parser.positional('profile');
  parser.option('--out', { required: true, help: 'the folder the bundle is written to' });
  parser.option('--cache', { default: path.join(os.tmpdir(), 'builder-sites'), help: 'where fetched repositories and written project folders are kept' });
  const args = parser.parse(argv);
  return buildSite(String(args.profile), path.resolve(String(args.out)), path.resolve(String(args.cache)));
}

runCli(import.meta.url, main);

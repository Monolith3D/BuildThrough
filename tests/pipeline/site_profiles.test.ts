// A site profile (sites/<site>.json) and the command that builds its site (scripts/site.ts): the profile's rules,
// where each project folder comes from, the settings it is packaged with, and what the command asks the packager.
import '../server/enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildSite, fetchProject, readProfile, resolveProjects, siteHooks, siteSettings } from '../../scripts/site.ts';
import type { Profile } from '../../scripts/site.ts';
import { MATERIALS_ENV, PROJECTS_ENV, PROJECT_DOCUMENT, configureProjects, folderFile } from '../../server/project_files.ts';
import { memberBomRows, supplyRows, validateBomDocument } from '../../core/bom.js';
import { DOWNLOAD_PAGE_FORMAT, downloadPageProblems } from '../../core/download-page.ts';
import { sha256Bytes, sha256File } from '../../pipeline/builder_bundle_files.ts';
import { copyCardFilms, copyDownloadPages, downloadPageFileProblem, selectCardFilms } from '../../pipeline/package_builder_deploy.ts';
import { chromium, type Page } from 'playwright';
import { configuredPage, withholdFromProject, withholdOptions } from '../../scripts/download_page.ts';
import { buildConfigState, matrixBuildConfigs, type BuildMatrix } from '../../core/build-lanes.js';
import { partsLeftOut } from '../../core/matrix-selection-domain.js';
import { validateMatrixDocument } from '../../core/matrix-document.js';
import { partNameKey } from '../../core/part-names.js';
import { primerProblems, type PrimerDocument } from '../../core/primer.js';

type Dict = Record<string, unknown>;
const ROOT = path.resolve(import.meta.dirname, '..', '..');
const FIXTURE_THEME = path.join(ROOT, 'tests', 'fixtures', 'theme', 'acme');

function temporary(action: (dir: string) => void): void {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-'))), saved = process.env[PROJECTS_ENV];
  try {
    action(dir);
  } finally {
    if (saved === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = saved;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const write = (file: string, value: unknown): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value));
};

function must<T>(value: T | undefined): T {
  assert.ok(value !== undefined);
  return value;
}

/** A project folder `<dir>/<id>` with its project document and a sequence of two stages. */
function projectFolder(dir: string, id: string, settings: Dict = {}): string {
  write(path.join(dir, id, PROJECT_DOCUMENT), { format: 'builder-project-v1', id, registry: { label: id, derived: {} }, settings });
  write(path.join(dir, id, 'guide', 'sequence.json'), { stages: [{ id: 'first', label: 'First' }, { id: 'second', label: 'Second' }] });
  return path.join(dir, id);
}

test('a profile names its theme, its projects and its switches, and nothing else', () => {
  temporary(dir => {
    const file = path.join(dir, 'site.json');
    const relTheme = path.relative(dir, FIXTURE_THEME);
    const profile = (value: Dict): Profile => { write(file, { format: 'builder-site-v1', theme: relTheme, projects: [{ path: 'here' }], ...value }); return readProfile(file); };
    assert.deepEqual(profile({ projects: [{ path: 'here' }, { repo: 'acme/widget', folder: 'builder' }, { repo: 'acme/widget', folder: 'b', ref: 'abc123' }] }).projects,
      [{ path: 'here' }, { repo: 'acme/widget', folder: 'builder', ref: 'main' }, { repo: 'acme/widget', folder: 'b', ref: 'abc123' }], 'a repository is read at main unless pinned');
    assert.deepEqual(profile({ switches: { stageReleases: { here: 'all' } } }).switches, { projectAvailability: {}, phaseSurfaces: {}, stageReleases: { here: 'all' }, deployFlags: {}, withheldOptions: {} });
    assert.deepEqual(profile({ switches: { withheldOptions: { here: { heater: ['on'] } } } }).switches.withheldOptions, { here: { heater: ['on'] } });
    assert.throws(() => profile({ switches: { withheldOptions: { here: { heater: [] } } } }), /withheldOptions must map projects/);
    assert.equal(profile({}).theme, relTheme, 'a theme folder relative to the profile is accepted');
    assert.equal(profile({ theme: undefined }).theme, null, 'a profile without a theme is the neutral Builder');
    assert.equal(profile({}).libraryPartNames, undefined, 'library part names stay off unless the profile turns them on');
    assert.equal(profile({ libraryPartNames: true }).libraryPartNames, true);
    assert.equal(profile({ libraryPartNames: false }).libraryPartNames, undefined);
    assert.equal(profile({}).cardFilms, undefined, 'a site shows films only when its profile names their folder');
    assert.equal(profile({ cardFilms: './films' }).cardFilms, './films');
    assert.throws(() => profile({ cardFilms: true }), /cardFilms must name a folder/);
    assert.deepEqual(profile({ projectOrder: ['here', 'other'] }).projectOrder, ['here', 'other']);
    assert.throws(() => {
      write(file, { format: 'builder-site-v1', brand: 'acme', projects: [{ path: 'here' }] });
      readProfile(file);
    }, /"brand" was renamed to "theme"/);
    for (const [value, why] of [
      [{ format: 'other' }, /format must be builder-site-v1/], [{ theme: 'nonexistent-theme' }, /theme must name a theme in themes\/ or a theme folder path/], [{ host: {} }, /unknown fields: host/],
      [{ projects: [] }, /at least one project/], [{ projects: [{ path: 'here', ref: 'main' }] }, /must be \{ "path" \} or/],
      [{ projects: [{ repo: 'widget', folder: 'b' }] }, /repo must be <owner>\/<name>/], [{ projects: [{ repo: 'acme/widget', folder: '../b' }] }, /folder must be a folder inside/],
      [{ switches: { features: {} } }, /switches may hold only/], [{ switches: { stageReleases: { here: 'some' } } }, /"released" or "all"/],
      [{ switches: { phaseSurfaces: { here: true } } }, /surfaces set true or false/], [{ switches: { deployFlags: { guidedSetup: 'yes' } } }, /flags true or false/],
      [{ libraryPartNames: 'yes' }, /libraryPartNames must be true or false/],
      [{ projectOrder: [] }, /projectOrder must list project names/],
      [{ projectOrder: ['here', 'here'] }, /projectOrder must not repeat a project/],
    ] as const) assert.throws(() => profile(value), why, JSON.stringify(value));
  });
});

test('a profile may name a shared material list, which its packaging reads beside the projects', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-materials-'))), saved = { ...siteHooks }, env = process.env[PROJECTS_ENV], named = process.env[MATERIALS_ENV];
  try {
    projectFolder(dir, 'widget');
    const file = path.join(dir, 'site.json'), seen: (string | undefined)[] = [];
    write(file, { format: 'builder-site-v1', materials: './shared/materials.json', projects: [{ path: 'widget' }] });
    assert.equal(readProfile(file).materials, './shared/materials.json');
    delete process.env[MATERIALS_ENV];
    siteHooks.packager = (args, packagerEnv) => {
      seen.push(packagerEnv?.[MATERIALS_ENV]);
      write(path.join(dir, 'out', 'bundle-manifest.json'), { datasets: ['widget'] });
      const report = args.indexOf('--report');
      if (report >= 0) write(must(args[report + 1]), { verification: { cards: {} } });
      return 0;
    };
    await buildSite(file, path.join(dir, 'out'), path.join(dir, 'cache'));
    assert.equal(seen[0], path.join(dir, 'shared', 'materials.json'), 'the list is resolved against the profile');
    write(file, { format: 'builder-site-v1', materials: '', projects: [{ path: 'widget' }] });
    assert.throws(() => readProfile(file), /materials must name a material list file path/);
  } finally {
    Object.assign(siteHooks, saved);
    if (env === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = env;
    if (named === undefined) delete process.env[MATERIALS_ENV]; else process.env[MATERIALS_ENV] = named;
    configureProjects([]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a repository\'s project folder is checked out at its ref, and nothing else of the repository', () => {
  temporary(dir => {
    const work = path.join(dir, 'work'), git = (...args: string[]): string => {
      const result = spawnSync('git', ['-c', 'user.name=Builder', '-c', 'user.email=builder@example.invalid', '-C', work, ...args], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout.trim();
    };
    fs.mkdirSync(work);
    git('init', '-q', '-b', 'main');
    write(path.join(work, 'builder', PROJECT_DOCUMENT), 'first');
    write(path.join(work, 'other', PROJECT_DOCUMENT), 'other-first');
    write(path.join(work, 'cad', 'part.step'), 'not a project file');
    git('add', '.');
    git('commit', '-q', '-m', 'first');
    const first = git('rev-parse', 'HEAD');
    write(path.join(work, 'builder', PROJECT_DOCUMENT), 'second');
    write(path.join(work, 'other', PROJECT_DOCUMENT), 'other-second');
    git('commit', '-q', '-am', 'second');
    fs.mkdirSync(path.join(dir, 'remotes', 'acme'), { recursive: true });
    spawnSync('git', ['clone', '-q', '--bare', work, path.join(dir, 'remotes', 'acme', 'widget.git')]);
    const saved = { ...process.env };
    Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.file://${dir}/remotes/.insteadOf`, GIT_CONFIG_VALUE_0: 'https://github.com/' });
    try {
      const cache = path.join(dir, 'cache'), main = fetchProject({ repo: 'acme/widget', folder: 'builder', ref: 'main' }, cache);
      assert.equal(fs.readFileSync(path.join(main, PROJECT_DOCUMENT), 'utf8'), 'second');
      assert.equal(fs.existsSync(path.join(main, '..', 'cad')), false, 'only the project folder is checked out');
      const other = fetchProject({ repo: 'acme/widget', folder: 'other', ref: 'main' }, cache);
      assert.equal(fs.readFileSync(path.join(other, PROJECT_DOCUMENT), 'utf8'), 'other-second', 'a second folder at the same commit gets its own sparse checkout');
      assert.equal(fs.existsSync(path.join(other, '..', 'builder')), false, 'separate folders do not bleed into one worktree');
      const pinned = fetchProject({ repo: 'acme/widget', folder: 'builder', ref: first }, cache);
      assert.equal(fs.readFileSync(path.join(pinned, PROJECT_DOCUMENT), 'utf8'), 'first', 'a pinned commit keeps its own checkout');
      assert.throws(() => fetchProject({ repo: 'acme/widget', folder: 'missing-dir', ref: 'main' }, cache), /has no folder missing-dir/);
      assert.throws(() => fetchProject({ repo: 'acme/widget', folder: 'builder', ref: 'gone' }, cache), /has no branch or commit gone/);
    } finally {
      for (const key of ['GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0']) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  });
});

test('a path of a profile is a project folder or a page folder', () => {
  temporary(dir => {
    const at = (...paths: string[]): string[] => resolveProjects({ projects: paths.map(own => ({ path: own })) } as unknown as Profile, dir, dir);
    write(path.join(dir, 'page', 'download-page.json'), {});
    assert.deepEqual(at(path.basename(projectFolder(dir, 'widget')), 'page'), [path.join(dir, 'widget'), path.join(dir, 'page')]);
    assert.throws(() => at('.'), /holds no project.json and no download-page.json/);
  });
});

test('a site is packaged with the Builder\'s settings, each project\'s own entries, then the profile\'s switches', () => {
  temporary(dir => {
    const folders = [projectFolder(dir, 'widget', { phaseSurfaces: { 'builder.download': false } }), projectFolder(dir, 'gadget', { projectAvailability: true })];
    const profile: Profile = {
      theme: FIXTURE_THEME, projects: [],
      switches: { projectAvailability: { gadget: false }, phaseSurfaces: { widget: { 'builder.step-download': true } }, stageReleases: { widget: 'all', gadget: 'released' }, deployFlags: {}, withheldOptions: {} },
    };
    const settings = siteSettings({ ...profile, projectOrder: ['gadget', 'widget', 'docs'] }, folders);
    assert.deepEqual(settings['projectOrder'], ['gadget', 'widget', 'docs']);
    assert.deepEqual(settings['projectAvailability'], { gadget: false });
    assert.deepEqual(settings['phaseSurfaces'], { widget: { 'builder.download': false, 'builder.step-download': true } }, 'a switched surface joins the project\'s own');
    assert.deepEqual(settings['stageReleases'], { widget: { first: true, second: true } }, '"all" ships every stage of its sequence');
    const wildcard = siteSettings({ ...profile, switches: { ...profile.switches, stageReleases: { '*': 'all', gadget: 'released' } } }, folders);
    assert.deepEqual(wildcard['stageReleases'], { widget: { first: true, second: true } }, '"*" applies across unlisted projects while per-project "released" overrides it');
    const wildcardAll = siteSettings({ ...profile, switches: { ...profile.switches, stageReleases: { '*': 'all' } } }, folders);
    assert.deepEqual(wildcardAll['stageReleases'], { widget: { first: true, second: true }, gadget: { first: true, second: true } }, '"*" ships every project\'s stages');
    const trackedPath = path.join(ROOT, 'variants', '_settings', 'builder.json');
    const expectedRev = fs.existsSync(trackedPath) ? (JSON.parse(fs.readFileSync(trackedPath, 'utf8')) as Dict)['_rev'] : 0;
    assert.equal(settings['_rev'], expectedRev, 'the Builder\'s own settings underneath');
    assert.throws(() => siteSettings({ ...profile, switches: { ...profile.switches, projectAvailability: { other: true } } }, folders), /names other, which the profile does not list/);
    assert.throws(() => siteSettings({ ...profile, switches: { ...profile.switches, stageReleases: { '*': 'all', other: 'all' } } }, folders), /names other, which the profile does not list/);
  });
});

test('the command packages the profile\'s project folders in its order, captures the cards it could not place, verifies the bundle and checks what it ships', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-'))), saved = { ...siteHooks }, env = process.env[PROJECTS_ENV];
  try {
    const folders = [projectFolder(dir, 'widget', { projectPresentation: { thumbnailConfig: 'W-1' } }), projectFolder(dir, 'gadget', { projectAvailability: false })];
    const file = path.join(dir, 'site.json'), out = path.join(dir, 'out'), cache = path.join(dir, 'cache'), calls: string[][] = [], captured: unknown[] = [];
    const relTheme = path.relative(dir, FIXTURE_THEME);
    write(file, { format: 'builder-site-v1', theme: relTheme, projects: [{ path: 'widget' }, { path: 'gadget' }], switches: { deployFlags: { guidedSetup: true } } });
    let shipped = ['widget'], placed: string | null = null;
    siteHooks.packager = args => {
      calls.push(args);
      write(path.join(out, 'bundle-manifest.json'), { datasets: shipped });
      const report = args.indexOf('--report');
      if (report >= 0) write(must(args[report + 1]), { verification: { cards: { widget: { project: 'widget', path: 'card', inputs: 'h1', from: placed } } } });
      return 0;
    };
    siteHooks.captureCards = (bundle, wanted, store) => { captured.push([bundle, wanted, store]); placed = 'store'; return Promise.resolve([]); };
    assert.equal(await buildSite(file, out, cache), 0);
    const settingsFile = path.join(cache, 'sites', 'site.settings.json'), report = path.join(cache, 'sites', 'site.report.json'), store = path.join(cache, 'cards');
    const packaging = ['--out', out, '--settings', settingsFile, '--projects', folders[0] as string, '--projects', folders[1] as string, '--deploy-flags', '{"guidedSetup":true}', '--theme', FIXTURE_THEME, '--cards', store, '--report', report];
    assert.deepEqual(calls, [packaging, packaging, ['--verify-only', out, '--projects', folders[0] as string, '--projects', folders[1] as string]],
      'packaged again once its missing card is captured');
    assert.deepEqual(captured, [[out, [{ dataset: 'widget', project: 'widget', inputs: 'h1', code: 'W-1' }], store]], 'the card shows the project\'s presentation build');
    assert.deepEqual((JSON.parse(fs.readFileSync(settingsFile, 'utf8')) as Dict)['projectAvailability'], { gadget: false });
    calls.length = 0;
    assert.equal(await buildSite(file, out, cache), 0);
    assert.equal(calls.length, 2, 'every card placed: packaged once and verified');
    shipped = ['widget', 'gadget'];
    assert.equal(await buildSite(file, out, cache), 1, 'a bundle that ships a project switched off fails');
    placed = null;
    siteHooks.captureCards = () => Promise.resolve([]);
    assert.equal(await buildSite(file, out, cache), 1, 'a card still missing after its capture fails');
    placed = 'stale';
    shipped = ['widget'];
    calls.length = 0;
    captured.length = 0;
    siteHooks.captureCards = (bundle, wanted, store) => { captured.push([bundle, wanted, store]); placed = 'store'; return Promise.resolve([]); };
    assert.equal(await buildSite(file, out, cache), 0, 'a stale thumbnail is re-rendered and replaced during the site build');
    assert.equal(calls.length, 3, 're-packaged and verified after rendering the stale thumbnail');
    assert.equal(captured.length, 1, 'capture runs for a stale thumbnail');
    placed = 'stale';
    calls.length = 0;
    siteHooks.captureCards = () => Promise.reject(new Error('no GPU'));
    assert.equal(await buildSite(file, out, cache), 1, 'a failed thumbnail render fails the site build instead of shipping a stale picture');
    assert.equal(calls.length, 1, 'does not re-package or verify after a failed render');
    placed = 'stale';
    calls.length = 0;
    siteHooks.captureCards = () => Promise.resolve([]);
    assert.equal(await buildSite(file, out, cache), 1, 'a stale thumbnail left unreplaced after rendering fails the site build');
    placed = null;
    siteHooks.captureCards = () => Promise.reject(new Error('no GPU'));
    assert.equal(await buildSite(file, out, cache), 1, 'a failed capture with no earlier one fails the build');
  } finally {
    Object.assign(siteHooks, saved);
    if (env === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = env;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// A project a site offers with no 3D model (core/download-page.ts): what its page keeps, and what a bundle may ship for it.
const SOURCE = {
  project: 'demo', label: 'Demo',
  matrix: {
    version: 1, _rev: 4, note: 'authoring note', codeOrder: ['drive'],
    axes: [{ id: 'drive', label: 'Drive', values: [{ code: 'a', label: 'A', default: true, codeParts: ['A'] }] }],
    sections: [{ id: 'sec', label: 'Frame assembly', sourcePath: '_Frame' }],
    rows: [{ id: 'row', name: 'Frame', section: 'sec', kind: 'subassembly', sourcePath: '_Frame', occurrences: ['occ_screw', 'occ_plate', 'occ_spare'], duplicates: ['occ_spare'], cells: { drive: { a: 'need' } }, files: [{ label: 'STEP', url: 'files/Frame.step' }] }],
  },
  bom: {
    schemaVersion: 2,
    data: [
      { name: 'M3x8 BHCS', componentId: 'cmp_screw', geomId: 'geo_screw', categories: { '*': 'self-sourced' }, url: 'files/screw.step' },
      { name: 'Side_plate', componentId: 'cmp_plate', geomId: 'geo_plate', categories: { '*': 'sheet metal' } },
    ],
    occurrences: { occ_screw: { item: 'cmp_screw' }, occ_plate: { item: 'cmp_plate' }, occ_spare: { item: 'cmp_screw' } },
    rules: { categories: { default: 'self-sourced', order: ['sheet metal', 'self-sourced'], rules: [{ cat: 'sheet metal', names: ['Side_plate'] }] } },
  },
  partNames: { version: 1, names: { 'M3x8 BHCS': 'Machine Screw', Side_plate: 'Side plate' }, ordering: { 'M3x8 BHCS': { shop: 'fasteners', file: 'files/screw.step', fileLabel: 'STEP' } } },
};

test('a page keeps every line of the bill of materials by name and count, and nothing of the model', () => {
  const { page, report } = configuredPage(SOURCE);
  assert.deepEqual(report, { lines: 2, occurrences: 2 });
  assert.deepEqual(downloadPageProblems(page, 'demo'), []);
  const text = JSON.stringify(page);
  for (const withheld of ['.step', 'sourcePath', 'authoring note', 'occ_spare', 'Frame assembly', 'fileLabel']) assert.ok(!text.includes(withheld), withheld);
  const configure = page.configure as { matrix: { rows: { occurrences: string[] }[] }; bom: { data: { name: string }[]; rules: { categories: { order: string[] } } } };
  assert.deepEqual(configure.matrix.rows[0]?.occurrences, ['occ_screw', 'occ_plate']);
  assert.deepEqual(configure.bom.data.map(row => row.name), ['M3x8 BHCS', 'Side_plate']);
  assert.deepEqual(configure.bom.rules.categories.order, ['sheet metal', 'self-sourced']);
});

test('a page asks for a supply in the builds that need it, keeps its names, ordering and sized rules, and strips withheld supplies and file links', async () => {
  const supply = (name: string, heater: string) => ({ id: name, section: 'OPT', kind: 'subassembly', cells: { heater: { [heater]: 'need' } }, smartObjects: ['supply|' + name, 'belt|' + name] });
  const supplies = [
    { name: 'Tape', category: 'self-sourced', quantity: 1 },
    { name: 'Foil', category: 'self-sourced', quantity: 1 },
    { name: 'Glue', category: 'self-sourced', unit: 'm', quantity: 2 },
    { name: 'Edging', category: 'self-sourced', unit: 'm', quantityFrom: 'sizedLength' },
  ];
  const sized = {
    at: { len: 600 },
    bought: { Cover: { mm: 'len', name: 'Cover {mm}' }, 'PTC heater': { mm: 'len', name: 'Heater {mm}' } },
    lengths: { Foot: { mm: 'len', supply: 'Edging' }, 'PTC heater': { mm: 500, supply: 'Tape' } },
    supplies: { Edging: { roundUpM: 1 }, Tape: { roundUpM: 1 } },
    prints: { root: 'files/STLs/', files: { Cover: 'cover.stl' }, types: {}, occurrences: {} },
  };
  const partNames = {
    version: 1,
    shops: [{ id: 'fasteners', name: 'Fasteners' }, { id: 'belts', name: 'Belts' }],
    names: { ...HEATED.partNames.names, Tape: 'Heater tape', Foil: 'Cold foil', Glue: 'Open belt, 6 mm', Edging: 'Rubber edging' },
    callouts: { Glue: 'Belt', Tape: 'Tape' },
    ordering: {
      ...HEATED.partNames.ordering,
      Tape: { shop: 'belts', seller: 'Shop T', url: 'https://example.com/tape', option: 'High temp' },
      Glue: { shop: 'belts', seller: 'Shop A', url: 'https://example.com/belt', option: '6mm', pack: 2, spec: '2 m continuous', file: 'files/belt.step', fileLabel: 'STEP' },
      Edging: { shop: 'belts', seller: 'Shop E', url: 'https://example.com/edging', option: '1 m' },
    },
  };
  const heated = {
    ...HEATED,
    matrix: { ...HEATED.matrix, rows: [...HEATED.matrix.rows, supply('Tape', 'on'), supply('Foil', 'off')] },
    bom: { ...HEATED.bom, rules: { ...HEATED.bom.rules, supplies, sized } },
    partNames,
  };
  const listed = ({ configure }: ReturnType<typeof configuredPage>['page'], heater: string) => { const { matrix, bom } = configure as unknown as { matrix: Parameters<typeof partsLeftOut>[0]; bom: Parameters<typeof supplyRows>[0] }; return supplyRows(bom, partsLeftOut(matrix, { heater, feet: 'r' })).map(row => row.name); };
  const { page } = configuredPage(heated);
  assert.deepEqual(downloadPageProblems(page, 'demo'), []);
  assert.deepEqual([listed(page, 'on'), listed(page, 'off')], [['Tape', 'Glue', 'Edging'], ['Foil', 'Glue', 'Edging']]);
  assert.ok(!JSON.stringify(page).includes('belt|'));
  assert.ok(!JSON.stringify(page).includes('.stl') && !JSON.stringify(page).includes('.step'), 'neither prints nor supply file links leak');
  const without = configuredPage({ ...heated, withholding: await withholdOptions('demo', heated.matrix, { heater: ['on'] }) }).page;
  assert.deepEqual(downloadPageProblems(without, 'demo'), []);
  assert.ok(!JSON.stringify(without).includes('Tape') && !JSON.stringify(without).includes('PTC'));
  assert.deepEqual(listed(without, 'off'), ['Foil', 'Glue', 'Edging']);
  const cfg = without.configure as { bom: Parameters<typeof memberBomRows>[0]['source']; partNames: { names: Dict; callouts: Dict; ordering: Record<string, Dict> } };
  assert.deepEqual(validateBomDocument(cfg.bom), []);
  assert.deepEqual(cfg.bom?.rules?.sized?.bought, { Cover: sized.bought.Cover });
  assert.equal(cfg.partNames.names['Glue'], 'Open belt, 6 mm');
  assert.equal(cfg.partNames.callouts['Glue'], 'Belt');
  assert.deepEqual(cfg.partNames.ordering['Glue'], { shop: 'belts', seller: 'Shop A', url: 'https://example.com/belt', option: '6mm', pack: 2, spec: '2 m continuous' });
  assert.equal(cfg.partNames.names['Edging'], 'Rubber edging');
  assert.equal(cfg.partNames.ordering['Edging']?.['url'], 'https://example.com/edging');
  const rows = memberBomRows({ project: '', partNames: null, source: cfg.bom, manifest: null, occurrences: ['occ_cover', 'occ_nut_c', 'occ_foot'], geometryMeta: {}, material: '', leftOut: new Set(['supply|Tape']), size: null, sets: 1 });
  assert.deepEqual(rows.find(r => r.name === 'Edging'), { category: 'self-sourced', name: 'Edging', quantity: 1, unit: 'm' });
  assert.equal(rows.find(r => r.name === 'Foot'), undefined, 'sized length row collapses into its supply');
});

test('a page preserves option when predicates so allowed configurations stay identical, while stripping matrix.source', () => {
  const matrix = {
    version: 1, _rev: 2, note: 'authoring note', source: 'private-planning-sheet.xlsx',
    codeOrder: ['frame', 'panel', 'motor'],
    axes: [
      { id: 'frame', label: 'Frame', values: [{ code: '20', label: '2020', default: true }, { code: '40', label: '4040' }] },
      { id: 'panel', label: 'Panels', values: [{ code: 'Y', label: 'Yes', default: true }, { code: 'N', label: 'No' }] },
      { id: 'motor', label: 'Motor', values: [{ code: 'S', label: 'Short', default: true }, { code: 'L', label: 'Long' }] },
    ],
    sections: [{ id: 'OPT', label: 'Options' }],
    rows: [
      { id: 'opt_panel_Y', section: 'OPT', kind: 'option', optAxis: 'panel', optCode: 'Y', when: { frame: ['20'] }, cells: { motor: { L: 'out' } } },
    ],
  };
  const { page } = configuredPage({ ...SOURCE, matrix });
  const projected = (page.configure as { matrix: BuildMatrix & { source?: unknown; rows: { when?: unknown }[] } }).matrix;
  assert.equal('source' in projected, false, 'authoring-only matrix.source is stripped');
  assert.deepEqual(projected.rows[0]?.when, { frame: ['20'] }, 'option exclusion when predicate is preserved');
  const allowed = (doc: BuildMatrix) => matrixBuildConfigs(doc).filter(cfg => buildConfigState(doc, cfg).valid);
  assert.deepEqual(allowed(projected), allowed(matrix as BuildMatrix), 'allowed configurations match before and after projection');
  assert.equal(buildConfigState(projected, { frame: '40', panel: 'Y', motor: 'L' }).valid, true, '4040 + Panels + Long motor stays allowed');
  assert.equal(buildConfigState(projected, { frame: '20', panel: 'Y', motor: 'L' }).valid, false, '2020 + Panels + Long motor stays excluded');
});

// A site can leave option values out of a page: a heater the site does not offer yet, with the parts only it brings.
const HEATED = {
  ...SOURCE,
  matrix: {
    version: 1, codeOrder: ['heater', 'feet'],
    axes: [
      { id: 'heater', label: 'Heater', values: [{ code: 'on', label: 'Heater', default: true, codeParts: ['H'] }, { code: 'off', label: 'None', codeParts: ['0'] }] },
      { id: 'feet', label: 'Feet', values: [{ code: 'r', label: 'Rubber', default: true, codeParts: ['R'] }, { code: 'i', label: 'Isolation', codeParts: ['I'] }] },
    ],
    sections: [{ id: 'OPT' }, { id: 'sec' }],
    rows: [
      { id: 'opt_heater_on', section: 'OPT', kind: 'option', optAxis: 'heater', optCode: 'on', cells: {} },
      { id: 'opt_heater_off', section: 'OPT', kind: 'option', optAxis: 'heater', optCode: 'off', cells: {} },
      { id: 'opt_feet_r', section: 'OPT', kind: 'option', optAxis: 'feet', optCode: 'r', cells: {} },
      { id: 'opt_feet_i', section: 'OPT', kind: 'option', optAxis: 'feet', optCode: 'i', when: { heater: ['on', 'off'] }, cells: {} },
      { id: 'heater', section: 'sec', kind: 'subassembly', occurrences: ['occ_heater', 'occ_nut_h'], cells: { heater: { on: 'need' } } },
      { id: 'cover', section: 'sec', kind: 'subassembly', occurrences: ['occ_cover', 'occ_nut_c'], cells: { heater: { on: 'out' } } },
      { id: 'foot', section: 'sec', kind: 'subassembly', occurrences: ['occ_foot'], cells: { feet: { i: 'need' } } },
    ],
  },
  bom: {
    schemaVersion: 2,
    data: [
      { name: 'PTC heater', componentId: 'cmp_heater', categories: { '*': 'self-sourced' } },
      { name: 'M3 nut', componentId: 'cmp_nut', categories: { '*': 'self-sourced' } },
      { name: 'Cover', componentId: 'cmp_cover', categories: { '*': 'printed' } },
      { name: 'Foot', componentId: 'cmp_foot', categories: { '*': 'self-sourced' } },
    ],
    occurrences: { occ_heater: { item: 'cmp_heater' }, occ_nut_h: { item: 'cmp_nut' }, occ_nut_c: { item: 'cmp_nut' }, occ_cover: { item: 'cmp_cover' }, occ_foot: { item: 'cmp_foot' } },
    rules: { categories: { default: 'self-sourced', order: ['printed', 'self-sourced'] } },
  },
  partNames: { version: 1, names: { 'PTC heater': 'Heater, PTC 300 W', 'M3 nut': 'Hex nut, M3' }, ordering: { 'PTC heater': { shop: 'printer' }, 'M3 nut': { shop: 'fasteners' } } },
  sequence: undefined,
};

test('a withheld option value takes out its choice and the parts only it brings, and keeps every remaining build whole', async () => {
  const withheld = (codes: Record<string, string[]>) => withholdOptions('demo', HEATED.matrix, codes);
  const full = configuredPage(HEATED).page, { page } = configuredPage({ ...HEATED, withholding: await withheld({ heater: ['on'] }) });
  type Projected = { matrix: BuildMatrix & { rows: { id: string; cells: Record<string, Record<string, string>>; when?: Record<string, string[]> }[] }; bom: { data: { name: string }[]; occurrences: Record<string, unknown> }; partNames: { names: Record<string, string>; ordering: Record<string, unknown> } };
  const before = full.configure as Projected, after = page.configure as Projected;
  assert.deepEqual(downloadPageProblems(page, 'demo'), []);
  assert.ok(!JSON.stringify(page).includes('heater_on') && !JSON.stringify(page).includes('PTC'), 'nothing of the withheld heater is left');
  assert.deepEqual(after.matrix.axes?.[0]?.values, [{ code: 'off', label: 'None', codeParts: ['0'], default: true }]);
  assert.deepEqual(after.matrix.rows.map(row => row.id), ['opt_heater_off', 'opt_feet_r', 'opt_feet_i', 'cover', 'foot']);
  assert.deepEqual(after.matrix.rows.find(row => row.id === 'cover')?.cells, { heater: {} });
  assert.deepEqual(after.matrix.rows.find(row => row.id === 'opt_feet_i')?.when, { heater: ['off'] });
  assert.deepEqual(after.bom.data.map(row => row.name), ['M3 nut', 'Cover', 'Foot']);
  assert.deepEqual(Object.keys(after.bom.occurrences).sort(), ['occ_cover', 'occ_foot', 'occ_nut_c']);
  assert.deepEqual(Object.keys(after.partNames.names), ['M3 nut']);
  assert.deepEqual(Object.keys(after.partNames.ordering), ['M3 nut']);
  const remaining = matrixBuildConfigs(after.matrix).map(config => JSON.stringify(config));
  assert.deepEqual(remaining, matrixBuildConfigs(before.matrix).filter(config => config['heater'] === 'off').map(config => JSON.stringify(config)));
  const hot = { id: 'opt_feet_r_hot', section: 'OPT', kind: 'option', optAxis: 'feet', optCode: 'r', when: { heater: ['on'] }, cells: {}, guide: false };
  const { matrix } = await withholdOptions('demo', { ...HEATED.matrix, rows: [...HEATED.matrix.rows, hot] }, { heater: ['on'] });
  assert.deepEqual((matrix['rows'] as { id: string }[]).map(row => row.id), after.matrix.rows.map(row => row.id), 'a rule that only spoke of the withheld heater goes with it');
  await assert.rejects(withheld({ heater: ['on', 'off'] }), /leave heater with no value/);
  await assert.rejects(withheld({ heater: ['gas'] }), /heater does not offer/);
  await assert.rejects(withheld({ fan: ['on'] }), /does not ask/);
});

test('a project folder that links to the files of another one is copied, and the files it links to stay as they are', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-linked-'));
  try {
    const own = projectFolder(dir, 'widget'), card = projectFolder(dir, 'card'), tree = folderFile('decisionTree') as string, copy = folderFile('builderCopy') as string;
    write(path.join(own, tree), HEATED.matrix);
    write(path.join(own, copy), { version: 1, _rev: 1, records: { 'config.option.heater.on': { note: 'Hot' } } });
    const texts = () => [tree, copy].map(name => fs.readFileSync(path.join(own, name), 'utf8')), before = texts();
    for (const name of [tree, copy].map(file => path.dirname(file))) {
      fs.rmSync(path.join(card, name), { recursive: true, force: true });
      fs.symlinkSync(path.join(own, name), path.join(card, name), 'junction');
    }
    const shipped = await withholdFromProject(card, 'card', { heater: ['on'] }, path.join(dir, 'out'));
    assert.deepEqual(texts(), before);
    assert.ok(fs.readdirSync(shipped, { recursive: true, withFileTypes: true }).every(entry => !entry.isSymbolicLink()));
    assert.ok(!fs.readFileSync(path.join(shipped, tree), 'utf8').includes('opt_heater_on'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a project with a 3D model is packaged without a withheld option value, and no part of it becomes part of every build', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-withheld-'))), saved = { ...siteHooks }, env = process.env[PROJECTS_ENV];
  try {
    const folder = projectFolder(dir, 'widget'), at = (kind: 'decisionTree' | 'builderCopy' | 'primer', root = folder) => path.join(root, folderFile(kind) as string);
    const rows = [...HEATED.matrix.rows, { id: 'bracket', section: 'sec', kind: 'subassembly', occurrences: ['occ_bracket'], cells: { heater: { off: 'out' } } }];
    const size = { id: 'build_x', min: 100, max: 300, step: 50, default: 100, when: { heater: ['on', 'off'] }, bounds: [{ when: { heater: ['on'] }, max: 200 }, { when: { heater: ['off', 'on'] }, max: 250 }] };
    write(at('decisionTree'), { ...HEATED.matrix, rows, dimensions: [size] });
    const item = (id: string, heater: string[]) => ({ id, tag: 'Know', title: id, short: id, when: { heater } });
    const row = (label: string, heater?: string[]) => ({ label, value: label, ...(heater ? { when: { heater } } : {}) });
    write(at('primer'), { version: 1, title: 'Widget', lead: 'Read first', glance: [row('size'), row('power', ['on']), row('fan', ['on', 'off'])], sections: [{ id: 'both', title: 'Both', items: [item('any', ['on', 'off']), item('hot', ['on'])] }, { id: 'heat', title: 'Heat', items: [item('hotter', ['on'])] }] });
    write(at('builderCopy'), { version: 1, _rev: 1, records: { 'config.option.heater.on': { note: 'Hot' }, 'config.option.heater.off': { note: 'Cold' } } });
    const file = path.join(dir, 'site.json'), packaged: string[] = [];
    const build = (withheldOptions: Dict) => { write(file, { format: 'builder-site-v1', projects: [{ path: 'widget' }], switches: { withheldOptions } }); return buildSite(file, path.join(dir, 'out'), path.join(dir, 'cache')); };
    siteHooks.packager = args => {
      packaged.push(must(args[args.indexOf('--projects') + 1]));
      write(path.join(dir, 'out', 'bundle-manifest.json'), { datasets: ['widget'] });
      const report = args.indexOf('--report');
      if (report >= 0) write(must(args[report + 1]), { verification: { cards: {} } });
      return 0;
    };
    const source = fs.readFileSync(at('decisionTree'), 'utf8');
    assert.equal(await build({ widget: { heater: ['on'] } }), 0);
    const shipped = must(packaged[0]), tree = JSON.parse(fs.readFileSync(at('decisionTree', shipped), 'utf8')) as BuildMatrix;
    assert.notEqual(shipped, folder);
    assert.equal(fs.readFileSync(at('decisionTree'), 'utf8'), source, 'the project itself is left alone');
    assert.deepEqual(validateMatrixDocument(tree), []);
    assert.deepEqual(tree.axes?.[0]?.values?.map(value => value.code), ['off']);
    assert.deepEqual(tree.dimensions?.map(({ when, bounds }) => ({ when, bounds })), [{ when: { heater: ['off'] }, bounds: [{ when: { heater: ['off'] }, max: 250 }] }]);
    const primer = JSON.parse(fs.readFileSync(at('primer', shipped), 'utf8')) as PrimerDocument;
    assert.deepEqual(primerProblems(primer, tree), []);
    assert.deepEqual(primer.sections.map(s => [s.id, s.items.map(i => i.id)]), [['both', ['any']]]);
    assert.deepEqual(primer.glance, [row('size'), row('fan', ['off'])]);
    const whole = { ...HEATED.matrix, rows, dimensions: [size] } as unknown as BuildMatrix, builds = matrixBuildConfigs(tree);
    assert.deepEqual(builds, matrixBuildConfigs(whole).filter(config => config['heater'] === 'off'));
    const excluded = (doc: BuildMatrix, config: (typeof builds)[number]) => partsLeftOut(doc as Parameters<typeof partsLeftOut>[0], config);
    for (const config of builds) assert.deepEqual(excluded(tree, config), excluded(whole, config), 'every remaining build draws what it drew');
    assert.deepEqual(Object.keys((JSON.parse(fs.readFileSync(at('builderCopy', shipped), 'utf8')) as { records: Dict }).records), ['config.option.heater.off']);
    await assert.rejects(build({ other: { heater: ['on'] } }), /names other, which the site does not offer/);
  } finally {
    Object.assign(siteHooks, saved);
    if (env === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = env;
    configureProjects([]);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a bundle ships a page, its thumbnail and the files it names, and never a model file', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-download-page-'));
  const pages = path.join(root, 'pages'), out = path.join(root, 'out');
  fs.mkdirSync(path.join(pages, 'tool'), { recursive: true });
  fs.writeFileSync(path.join(pages, 'tool', 'tool.zip'), 'package');
  fs.writeFileSync(path.join(pages, 'tool', 'thumbnail.jpg'), 'jpeg');
  const file = { name: 'Tool', path: 'variants/_downloads/tool/tool.zip', bytes: 7, sha256: sha256File(path.join(pages, 'tool', 'tool.zip')), contents: [{ name: 'tool.sh', note: 'Installer' }] };
  const primer = { version: 1 as const, title: 'Before you build', lead: 'Check requirements.', sections: [{ id: 'fit', title: 'Compatibility', items: [{ id: 'host', tag: 'Check' as const, title: 'Host', short: 'Needs Linux.' }] }] };
  const page = { format: DOWNLOAD_PAGE_FORMAT, project: 'tool', label: 'Tool', thumbnail: 'variants/_downloads/tool/thumbnail.jpg', primer, files: [file] };
  fs.writeFileSync(path.join(pages, 'tool.json'), JSON.stringify(page));
  assert.deepEqual(copyDownloadPages(out, pages), ['variants/_downloads/tool.json', file.path, page.thumbnail]);
  assert.equal(downloadPageFileProblem(out, 'variants/_downloads/tool.json', ['tool']), null);
  assert.equal(downloadPageFileProblem(out, page.thumbnail, ['tool']), null);
  assert.match(String(downloadPageFileProblem(out, 'variants/_downloads/tool.json', [])), /withheld surface data shipped/);
  assert.match(String(downloadPageFileProblem(out, 'variants/_downloads/tool/part.stl', ['tool'])), /model file shipped/);
  fs.rmSync(path.join(out, page.thumbnail));
  assert.match(String(downloadPageFileProblem(out, 'variants/_downloads/tool.json', ['tool'])), /thumbnail\.jpg is missing/);
  fs.writeFileSync(path.join(out, page.thumbnail), 'jpeg');
  fs.writeFileSync(path.join(out, file.path), 'changed');
  assert.match(String(downloadPageFileProblem(out, 'variants/_downloads/tool.json', ['tool'])), /not the file the page names/);
  assert.match(downloadPageProblems({ ...page, files: [{ ...file, path: 'variants/_downloads/tool/part.step' }] }, 'tool').join(), /model file/);
  assert.match(downloadPageProblems({ ...page, thumbnail: 'variants/_downloads/tool/card.glb' }, 'tool').join(), /thumbnail must be an image/);
  assert.match(downloadPageProblems({ ...page, primer: { version: 2 } }, 'tool').join(), /primer:/);
  assert.match(downloadPageProblems({ ...page, files: [{ ...file, contents: [{ name: '' }] }] }, 'tool').join(), /contents must list/);
  const repository = [{ label: 'Repository', href: 'https://example.com/tool' }];
  assert.deepEqual(downloadPageProblems({ format: DOWNLOAD_PAGE_FORMAT, project: 'tool', label: 'Tool', links: repository }, 'tool'), [], 'a page with only links is a repository card');
  assert.match(downloadPageProblems({ format: DOWNLOAD_PAGE_FORMAT, project: 'tool', label: 'Tool' }, 'tool').join(), /files or links/);
  assert.match(downloadPageProblems({ ...page, links: [{ label: 'Repository', href: 'ftp://example.com' }] }, 'tool').join(), /links must list/);
});

test('buildSite captures a native card for an authored download page with card.glb and never copies the model into pages', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'builder-site-card-'))), saved = { ...siteHooks }, env = process.env[PROJECTS_ENV];
  try {
    const pageDir = path.join(dir, 'tool-page');
    write(path.join(pageDir, 'files', 'tool.zip'), 'package');
    const zipHash = sha256File(path.join(pageDir, 'files', 'tool.zip'));
    write(path.join(pageDir, 'download-page.json'), {
      format: DOWNLOAD_PAGE_FORMAT, project: 'tool', label: 'Tool',
      files: [{ name: 'Tool (.zip)', path: 'variants/_downloads/tool/tool.zip', bytes: 7, sha256: zipHash }],
    });
    write(path.join(pageDir, 'card.glb'), 'fake-glb-bytes');
    write(path.join(pageDir, 'card.json'), { thumbnailDir: [-0.1, 0.6, 0.8] });
    const profileFile = path.join(dir, 'site.json'), out = path.join(dir, 'out'), cache = path.join(dir, 'cache');
    write(profileFile, { format: 'builder-site-v1', theme: path.relative(dir, FIXTURE_THEME), projects: [{ path: 'tool-page' }] });
    const captured: unknown[] = [];
    let pagesDirSeen = '';
    siteHooks.packager = args => {
      const idx = args.indexOf('--pages');
      if (idx >= 0) pagesDirSeen = must(args[idx + 1]);
      write(path.join(out, 'bundle-manifest.json'), { datasets: [] });
      const report = args.indexOf('--report');
      if (report >= 0) write(must(args[report + 1]), { verification: { cards: {} } });
      return 0;
    };
    siteHooks.captureModelCards = async (_bundle, wanted, store) => {
      captured.push(wanted);
      for (const card of wanted) {
        const jpg = 'rendered-jpeg';
        write(path.join(store, card.project, `${card.inputs}.jpg`), jpg);
        write(path.join(store, card.project, `${card.inputs}.json`), { dataset: card.project, config: '', inputs: card.inputs, image: sha256Bytes(Buffer.from(jpg)), capturedAt: '2026-12-16T00:00:00Z' });
      }
      return [];
    };
    assert.equal(await buildSite(profileFile, out, cache), 0);
    assert.equal(captured.length, 1);
    const job = (captured[0] as { project: string; model: string; thumbnailDir?: readonly number[] }[])[0];
    assert.equal(job?.project, 'tool');
    assert.equal(job?.model, path.join(pageDir, 'card.glb'));
    assert.deepEqual(job?.thumbnailDir, [-0.1, 0.6, 0.8]);
    const writtenPage = JSON.parse(fs.readFileSync(path.join(pagesDirSeen, 'tool.json'), 'utf8')) as { thumbnail?: string };
    assert.equal(writtenPage.thumbnail, 'variants/_downloads/tool/thumbnail.jpg');
    assert.ok(fs.existsSync(path.join(pagesDirSeen, 'tool', 'thumbnail.jpg')));
    assert.equal(fs.existsSync(path.join(pagesDirSeen, 'tool', 'card.glb')), false, 'card.glb never enters pagesDir');
    captured.length = 0;
    assert.equal(await buildSite(profileFile, out, cache), 0, 'warm store reuses the proven capture');
    assert.equal(captured.length, 0);
  } finally {
    Object.assign(siteHooks, saved);
    if (env === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = env;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a page carries the copy of the options it offers and the names of its own lines', async () => {
  const copy = { version: 1, _rev: 3, records: {
    'config.option.feet.i': { body: 'Rolling feet.' }, 'config.option.heater.off': { body: 'No heater.' },
    'config.option.heater.on': { body: 'Active heating.' }, 'builder.stage.frame': { title: 'Frame' },
  } };
  const bom = { ...HEATED.bom, data: HEATED.bom.data.map(row => row.name === 'Cover' ? { ...row, name: 'Cover__variant_standard' } : row) };
  const partNames = {
    ...HEATED.partNames,
    names: { ...HEATED.partNames.names, Cover: 'Cover', Cover__variant_heater: 'Heater cover', Cover__geo_heater: 'Heater cover geo' },
    callouts: { Cover: 'Cover', Cover__variant_standard: 'Standard cover', Cover__variant_heater: 'Heater cover' },
    ordering: { ...HEATED.partNames.ordering, Cover: { shop: 'printed' }, Cover__variant_heater: { shop: 'heater' } },
  };
  const { page } = configuredPage({ ...HEATED, bom, partNames, copy, partNameKey, withholding: await withholdOptions('demo', HEATED.matrix, { heater: ['on'] }) });
  const configure = page.configure as { copy: { records: Dict }; partNames: { names: Dict; callouts: Dict; ordering: Dict } };
  assert.deepEqual(Object.keys(configure.copy.records), ['config.option.feet.i', 'config.option.heater.off'], 'only the options the page offers');
  assert.deepEqual(Object.keys(configure.partNames.names), ['M3 nut', 'Cover'], 'withheld variant keys are left out even when the base part survives');
  assert.deepEqual(Object.keys(configure.partNames.callouts), ['Cover', 'Cover__variant_standard'], 'callouts keep normalized and surviving raw names only');
  assert.deepEqual(Object.keys(configure.partNames.ordering), ['M3 nut', 'Cover'], 'ordering leaves out withheld variant keys');
});

// The page in a real browser with the shipped stylesheets: the Builder's own Download step beside its own Configure
// options, recounting the bill of materials on every choice and reading no data but the page.
async function pageView(width: number, look: (tab: Page, asked: string[]) => Promise<void>, extra: Dict = {}): Promise<void> {
  const copy = { version: 1, _rev: 0, records: { 'config.option.feet.i': { body: 'Rolling feet.' }, 'config.option.heater.on': { body: 'Active heating.' } } };
  const bom = { ...HEATED.bom, data: HEATED.bom.data.map(row => row.name === 'Cover' ? { ...row, categories: { '*': 'included in another purchase' } } : row) };
  const document = { ...configuredPage({ ...HEATED, bom, copy, partNameKey, withholding: await withholdOptions('demo', HEATED.matrix, { heater: ['on'] }) }).page, ...extra };
  const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css', 'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
  const html = '<!doctype html><html class="dev-pointer"><head><script type="importmap">'
    + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
    + '</script>' + sheets.map(file => `<link rel="stylesheet" href="/${file}">`).join('')
    + '</head><body class="m-ui-root"><script type="module">const entry="/builder/downloads-entry.js";(await import(entry)).bootDownloads("demo");</script></body></html>';
  const asked: string[] = [];
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost'), file = path.resolve(ROOT, '.' + decodeURIComponent(url.pathname));
    asked.push(url.pathname);
    if (url.pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end(html); return; }
    if (url.pathname === '/variants/_downloads/demo.json') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(document)); return; }
    if (url.pathname === '/variants/_registry/datasets.json') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ schemaVersion: 3, datasets: {} })); return; }
    if (!file.startsWith(ROOT + path.sep) || url.pathname.startsWith('/variants/') || !fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
    response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript');
    response.end(fs.readFileSync(file));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const tab = await browser.newPage({ viewport: { width, height: 900 } });
    await tab.goto(`http://127.0.0.1:${String(address.port)}/#demo`);
    await tab.waitForSelector('body.booted.deliv #bomTable details.bomcat');
    await look(tab, asked);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

test('a page opens on its parts with the Configure options beside them, and every choice recounts its bill of materials', async () => {
  await pageView(1280, async (tab, asked) => {
    const seen = await tab.evaluate(() => ({
      kicker: document.querySelector('#delivHd .k')?.textContent,
      count: document.getElementById('bomCount')?.textContent,
      lines: document.getElementById('bomTable')?.textContent ?? '',
      options: [...document.querySelectorAll('#delivBody > .delivcol-side #cfgSec .cs .csl')].map(label => label.textContent),
      heater: [...document.querySelectorAll('#cfgSec .cs[data-axis-id="heater"] .stab')].map(button => button.textContent),
      copy: [...document.querySelectorAll('#cfgSec .cfgdetail .cfgdb')].map(body => body.textContent).filter(Boolean),
      packageColumn: !!document.getElementById('pkgCol'),
      canvas: document.getElementById('c')?.getBoundingClientRect().width ?? 0,
    }));
    assert.equal(seen.kicker, 'Parts & files');
    assert.equal(seen.count, '2 distinct items · 2 parts');
    assert.ok(!/heater/i.test(seen.lines), 'nothing of the withheld heater is counted');
    assert.deepEqual(seen.options, ['Heater', 'Feet'], 'the Configure options sit in the side column of the page');
    assert.deepEqual(seen.heater, ['None'], 'the withheld value is not offered');
    assert.deepEqual(seen.copy, ['Rolling feet.'], 'the options keep their copy');
    assert.equal(seen.packageColumn, false, 'no package is offered');
    assert.equal(seen.canvas, 0, 'no 3D view is shown');
    await tab.locator('#cfgSec .stab', { hasText: 'Isolation' }).click();
    await tab.waitForFunction(() => document.getElementById('bomCount')?.textContent === '3 distinct items · 3 parts');
    assert.equal(new URL(tab.url()).hash, '#demo/0-I/deliverables', 'the address names the chosen build');
    assert.match(await tab.locator('#delivChoiceStrip').innerText(), /Isolation/, 'the choice strip follows the choice');
    const [download] = await Promise.all([tab.waitForEvent('download'), tab.locator('#dlBom').click()]);
    assert.equal(download.suggestedFilename(), 'Demo-0-I-BOM.csv', 'CSV filename tracks the chosen build');
    const csvPath = await download.path();
    assert.ok(csvPath);
    const csvText = fs.readFileSync(csvPath, 'utf8');
    assert.match(csvText, /Part Name,Quantity,Category/);
    assert.match(csvText, /Foot,1,/);
    assert.ok(!/PTC heater/i.test(csvText));
    assert.deepEqual(asked.filter(file => file.startsWith('/variants/') || /\.(glb|gltf|bin|stl|step|stp|3mf)$/i.test(file)).sort(), ['/variants/_downloads/demo.json', '/variants/_registry/datasets.json'],
      'the page and the site\'s project list are the only data the view reads, and no model file is asked for');
  });
});

test('a hybrid configured page also shows its files, notes and related links', async () => {
  const extra = {
    intro: 'Custom page intro.',
    files: [{ name: 'Release notes', path: 'variants/_downloads/demo/notes.zip', bytes: 2048, sha256: 'a'.repeat(64), note: 'Latest package' }],
    sections: [{ title: 'Included', lines: ['Bill of materials'] }],
    links: [{ label: 'Project home', href: 'https://example.invalid/demo', note: 'Overview' }],
  };
  await pageView(1280, async tab => {
    const seen = await tab.evaluate(() => ({
      lead: document.querySelector('#delivHd .lead')?.textContent,
      csv: document.getElementById('dlBom')?.textContent?.trim(),
      fileLink: document.querySelector('.delivcol-side .delivsec a.cfgdone')?.textContent?.trim(),
      fileHref: document.querySelector('.delivcol-side .delivsec a.cfgdone')?.getAttribute('href'),
      headings: [...document.querySelectorAll('.delivcol-side .delivsec .delivhead h3')].map(el => el.textContent?.trim()),
      relatedLink: document.querySelector('.delivcol-side .delivsec .pkglist a')?.getAttribute('href'),
    }));
    assert.equal(seen.lead, 'Custom page intro.');
    assert.equal(seen.csv, 'Download BOM (.csv)');
    assert.equal(seen.fileLink, 'Release notes');
    assert.match(seen.fileHref ?? '', /variants\/_downloads\/demo\/notes\.zip$/);
    assert.ok(seen.headings.includes('Included'));
    assert.equal(seen.relatedLink, 'https://example.invalid/demo');
  }, extra);
});

test('a file-only page with a primer opens on Before you build and switches to the native Download surface', async () => {
  const zipBody = Buffer.from('PK\x05\x06' + '\0'.repeat(18));
  const pageDoc = {
    format: DOWNLOAD_PAGE_FORMAT, project: 'demo', label: 'Demo Module',
    intro: 'Download the Klipper module package and check its SHA-256.',
    primer: {
      version: 1, title: 'Before you build', lead: 'Check printer requirements and install steps before downloading.',
      glance: [{ label: 'Firmware', value: 'Klipper or Kalico' }],
      help: [{ label: 'Community Discord', href: 'https://example.invalid/discord', note: 'Ask before installing' }],
      sections: [{
        id: 'overview', title: 'Overview',
        items: [{
          id: 'fit', tag: 'Check', title: 'Printer requirements', short: 'AWD CoreXY with a toolhead accelerometer.',
          body: 'Runs a short sweep with both motor pairs and calculates belt tension.',
          links: [{ label: 'Open Download', to: 'deliv' }],
        }],
      }],
    },
    files: [{
      name: 'Demo Module (.zip)', path: 'variants/_downloads/demo/demo.zip', bytes: zipBody.length, sha256: sha256Bytes(zipBody),
      note: 'Module 1.0 · verified package',
      contents: [{ name: 'install.sh', note: 'Installer script' }, { name: 'README.txt', note: 'Setup reference' }],
    }],
  };
  let served: object = pageDoc;
  const sheets = ['assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'core/tokens.css', 'core/types.css', 'core/showroom.css', 'core/chrome.css', 'core/studio.css', 'core/edge-fade.css'];
  const html = '<!doctype html><html class="dev-pointer"><head><script type="importmap">'
    + JSON.stringify({ imports: { three: '/node_modules/three/build/three.module.js', 'three/addons/': '/node_modules/three/examples/jsm/' } })
    + '</script>' + sheets.map(file => `<link rel="stylesheet" href="/${file}">`).join('')
    + '</head><body class="m-ui-root"><script type="module">const entry="/builder/downloads-entry.js";(await import(entry)).bootDownloads("demo");</script></body></html>';
  const server = http.createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://localhost'), file = path.resolve(ROOT, '.' + decodeURIComponent(url.pathname));
    if (url.pathname === '/') { response.setHeader('Content-Type', 'text/html'); response.end(html); return; }
    if (url.pathname === '/variants/_downloads/demo.json') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify(served)); return; }
    if (url.pathname === '/variants/_downloads/demo/demo.zip') { response.setHeader('Content-Type', 'application/zip'); response.end(zipBody); return; }
    if (url.pathname === '/variants/_registry/datasets.json') { response.setHeader('Content-Type', 'application/json'); response.end(JSON.stringify({ schemaVersion: 3, datasets: {} })); return; }
    if (!file.startsWith(ROOT + path.sep) || url.pathname.startsWith('/variants/') || !fs.existsSync(file)) { response.writeHead(404); response.end(); return; }
    response.setHeader('Content-Type', file.endsWith('.css') ? 'text/css' : file.endsWith('.json') ? 'application/json' : 'text/javascript');
    response.end(fs.readFileSync(file));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true });
  try {
    const address = server.address();
    assert(address && typeof address !== 'string');
    const tab = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    await tab.goto(`http://127.0.0.1:${String(address.port)}/#demo`);
    await tab.waitForSelector('body.booted.primer #primerSections details.bomcat');
    assert.equal(await tab.locator('#primerHd .k').textContent(), 'Before you build');
    assert.equal(await tab.locator('#primerGo').textContent(), 'Go to Download');
    assert.deepEqual(await tab.locator('#primerTop .journey .jstep .jlbl').allTextContents(), ['Plan', 'Download']);
    await tab.locator('#primerSections details.bomcat summary').click();
    assert.equal(await tab.locator('#primerSections details.bomcat').evaluate(el => (el as HTMLDetailsElement).open), true);
    await tab.locator('#primerGo').click();
    await tab.waitForSelector('body.booted.deliv #dlPkg');
    assert.equal(new URL(tab.url()).hash, '#demo/deliverables');
    assert.equal(await tab.locator('#bomCount').textContent(), '2 files');
    assert.match(await tab.locator('#pkgList').innerText(), /demo\.zip/);
    const [download] = await Promise.all([tab.waitForEvent('download'), tab.locator('#dlPkg').click()]);
    assert.equal(download.suggestedFilename(), 'demo.zip');
    await tab.locator('#delivHd .crumbs a.clink', { hasText: 'Demo Module' }).click();
    await tab.waitForSelector('body.booted.primer #primerGo');
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    served = { format: DOWNLOAD_PAGE_FORMAT, project: 'demo', label: 'Demo Module', intro: 'Kept in its own repository.', links: [{ label: 'Repository', href: 'https://example.invalid/demo', note: 'Install it from there.' }] };
    await tab.goto(`http://127.0.0.1:${String(address.port)}/?linked#demo`);
    await tab.waitForSelector('body.booted.deliv');
    assert.equal(await tab.locator('#bomSec').isVisible(), false, 'a page with no files shows no empty downloads card');
    assert.equal(await tab.getByRole('link', { name: 'Repository' }).isVisible(), true);
    const elsewhere = `http://127.0.0.1:${String(address.port)}/package.json?elsewhere`;
    served = { ...served, links: [{ label: 'Repository', href: elsewhere }] };
    await tab.goto(`http://127.0.0.1:${String(address.port)}/?single#demo`);
    await tab.waitForURL(elsewhere);
  } finally {
    await browser.close();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('on a phone the Configure options of a page come before its bill of materials', async () => {
  await pageView(390, async tab => {
    const [options, bom] = await Promise.all([tab.locator('#cfgSec').boundingBox(), tab.locator('#bomSec').boundingBox()]);
    assert.ok(options && bom && options.y < bom.y, 'the options lead');
    assert.ok(options && bom && Math.abs(options.width - bom.width) < 1, 'and both span the page');
    assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'nothing scrolls sideways');
    const heads = await tab.evaluate(() => [...document.querySelectorAll('#bomTable .bomcat > summary')].map(head => {
      const tag = head.querySelector('.bcname')?.getBoundingClientRect(), count = head.querySelector('.bccount')?.getBoundingClientRect();
      return { tag: head.querySelector('.bcname')?.textContent, clear: !!tag && !!count && tag.right <= count.left };
    }));
    assert.deepEqual(heads.map(head => head.tag), ['self-sourced', 'included in another purchase']);
    assert.ok(heads.every(head => head.clear), 'every category tag ends before its count');
  });
});

test('a bundle ships the films of the projects it offers, and a listed film that is missing stops it', () => {
  temporary(dir => {
    const films = path.join(dir, 'films'), out = path.join(dir, 'out');
    write(path.join(films, 'films.json'), { tool: {}, widget: { round: 6 }, elsewhere: {} });
    const files = ['tool.webm', 'tool.mp4', 'widget.webm', 'widget.mp4'];
    for (const file of [...files, 'elsewhere.webm']) write(path.join(films, file), 'film');
    const listed = selectCardFilms(films, ['tool', 'widget', 'plain']);
    assert.deepEqual(listed, { tool: {}, widget: { round: 6 } });
    assert.deepEqual(copyCardFilms(out, films, listed), files.map(file => 'variants/_films/' + file));
    assert.deepEqual(fs.readdirSync(path.join(out, 'variants', '_films')).sort(), [...files].sort());
    assert.throws(() => copyCardFilms(out, films, selectCardFilms(films, ['elsewhere'])), /card film elsewhere: .*elsewhere\.mp4 is missing/);
    write(path.join(films, 'films.json'), { tool: { round: 0 } });
    assert.throws(() => selectCardFilms(films, ['tool']), /tool may hold only "round"/);
    assert.throws(() => selectCardFilms(path.join(dir, 'nowhere'), []), /must map projects to their films/);
  });
});

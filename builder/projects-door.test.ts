// THE BUILDER HAS NO PROJECT SELECTOR. The home page lists the projects, so an address that names none
// leaves for its Projects section before anything loads, and every "All projects" door leaves for it too.
// Run: node --test builder/projects-door.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const MAIN = 'https://projects.example/#projects';
const DEV = 'https://preview.example/#projects';
const visits: string[] = [];
let hash = '';
globalThis.location = ({
  hostname: 'build.projects.example', search: '', pathname: '/builder.html', origin: 'https://build.projects.example',
  get hash() { return hash; }, get href() { return 'https://build.projects.example/builder.html' + hash; },
  assign: (url: string) => { visits.push('assign ' + url); },
  replace: (url: string) => { visits.push('replace ' + url); },
  reload: () => { visits.push('reload'); },
}) as unknown as Location;
// No document: a boot that leaves must not paint anything, and the doors below must not enter a surface.
globalThis.localStorage = ({ getItem: () => null, setItem() {}, removeItem() {} }) as unknown as Storage;
const settings = { version: 1, _rev: 0, projectAvailability: { alpha: true, unreleased: false }, phaseSurfaces: {}, cfgCameraDir: null, projectsHome: { dev: DEV, main: MAIN } };
globalThis.fetch = (async (url: unknown) => {
  if (String(url).startsWith('/load-settings')) return { ok: true, status: 200, json: async () => ({ ok: true, doc: settings }) };
  return { ok: false, status: 404, json: async () => ({}) };
}) as unknown as typeof fetch;

const { loadBuilderSettings } = await import('../core/builder-settings.js');
const { bootGallery } = await import('./gallery-entry.js');
const { createReaderSurfaces } = await import('./reader-surfaces.js');
const { builderShellHTML } = await import('./shell.js');
const { PHASE_SURFACES } = await import('../core/phase-surface-policy.js');

// builder/main.ts loads the settings, then admits the project before the scene runtime is imported.
await loadBuilderSettings();

test('an address that names no project leaves for the home page before anything is painted', async () => {
  visits.length = 0; hash = '';
  assert.equal(await bootGallery(), true, 'the metadata entry handled the address: the scene runtime is never loaded for it');
  assert.deepEqual(visits, ['replace ' + MAIN], 'the Builder takes its own entry out of the history, so Back does not bounce');
  for (const address of ['#no-such-project', '#unreleased']) {
    visits.length = 0; hash = address;
    assert.equal(await bootGallery(), true, address + ' is handled by the metadata entry too');
    assert.deepEqual(visits, ['replace ' + MAIN], address + ' leaves the same way');
  }
  hash = '';
});

test('every "All projects" door leaves for the home page, whatever the history', () => {
  for (const historyEnabled of [true, false]) {
    visits.length = 0;
    const entered: string[] = [];
    const api = createReaderSurfaces({ $: () => null, enterSurface: id => { entered.push(id); }, exitSurface() {}, historyEnabled });
    api.gotoProjects();
    api.introductionBack();   // the introduction is not open: its Back is the projects door
    assert.deepEqual(visits, ['assign ' + MAIN, 'assign ' + MAIN], 'a real navigation the reader can come Back from');
    assert.deepEqual(entered, [], 'no surface is entered on the way out');
  }
});

test('a host app can route the door elsewhere', () => {
  visits.length = 0;
  const calls: string[] = [];
  const api = createReaderSurfaces({ $: () => null, enterSurface() {}, exitSurface() {}, historyEnabled: false, leaveForProjects: () => { calls.push('own door'); } });
  api.gotoProjects();
  assert.deepEqual(calls, ['own door']);
  assert.deepEqual(visits, []);
});

test('no projects surface is routed, mounted or offered', () => {
  const api = createReaderSurfaces({ $: () => null, enterSurface() {}, exitSurface() {}, historyEnabled: false });
  assert.equal(api.routeView('projects'), '', 'projects is not a view the Builder routes to');
  assert.doesNotMatch(builderShellHTML(), /projPanel|projTiles|projHd|projTop/, 'the shell mounts no project selector');
  assert.ok(!PHASE_SURFACES.some(surface => surface.id === 'builder.projects'), 'no project picker surface is registered');
});

test('landingHasChoices skips the Configure landing only for zero-axis, zero-dimension matrices', async () => {
  const { landingHasChoices } = await import('./project-landing.js');
  const { DATASETS } = await import('../core/datasets.js');
  const { PROJECTS } = await import('../core/projects.js');
  const { datasetRow } = await import('../core/state-doubles.support.ts');
  const savedFetch = globalThis.fetch;
  PROJECTS['probe'] = { label: 'Probe', description: '', sets: ['probe'] };
  DATASETS['probe'] = datasetRow({ project: 'probe', seq: 'probe', matrix: 'variants/projects/probe/decision_matrix.json' });
  try {
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ axes: [], rows: [] }) })) as unknown as typeof fetch;
    assert.equal(await landingHasChoices('probe'), false, 'zero-axis matrix skips Configure landing');
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ axes: [{ id: 'a', values: [{ code: '1' }] }], rows: [] }) })) as unknown as typeof fetch;
    assert.equal(await landingHasChoices('probe'), true, 'matrix with axes keeps Configure landing');
    globalThis.fetch = (async () => ({ ok: true, json: async () => ({ axes: [], dimensions: [{ id: 'x', min: 100, max: 200, step: 10, default: 150 }], rows: [] }) })) as unknown as typeof fetch;
    assert.equal(await landingHasChoices('probe'), true, 'matrix with dimensions keeps Configure landing');
    globalThis.fetch = (async () => ({ ok: false, status: 500, json: async () => ({}) })) as unknown as typeof fetch;
    assert.equal(await landingHasChoices('probe'), true, 'unreadable matrix falls back safely');
  } finally {
    delete PROJECTS['probe'];
    delete DATASETS['probe'];
    globalThis.fetch = savedFetch;
  }
});

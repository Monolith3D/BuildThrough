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

const { loadBuilderSettings } = await import('../core/builder-settings.ts');
const { admittedProject } = await import('./project-gallery.ts');
const { leaveForProjects } = await import('../core/projects-home.ts');
const { readBuilderRoute } = await import('../core/builder-route.ts');
const { createReaderSurfaces } = await import('./reader-surfaces.ts');
const { builderShellHTML } = await import('./shell.ts');
const { PHASE_SURFACES } = await import('../core/phase-surface-policy.ts');

// builder/main.ts loads the settings, then admits the project before the scene runtime is imported.
await loadBuilderSettings();

test('an address that names no offered project is not admitted and leaves for the home page', () => {
  for (const address of ['', '#no-such-project', '#unreleased']) {
    visits.length = 0; hash = address;
    assert.equal(admittedProject(readBuilderRoute(location)), '', (address || 'no address') + ' opens no project');
    leaveForProjects({ replace: true });
    assert.deepEqual(visits, ['replace ' + MAIN], 'the Builder takes its own entry out of the history, so Back does not bounce');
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

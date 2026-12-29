// A Builder whose theme names a projects home lists no projects: every way out of a project, and every
// address that names none, leaves for that address in the lane the Builder is served from. A Builder
// with no such address lists its projects itself. Run: node --test core/projects-home.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { builderLane, leaveForProjects, pickerReturnAddress, projectsHomeAddress, projectsListedHere } = await import('./projects-home.js');
const { setSettings } = await import('./state-settings.js');

const DEV = 'https://preview.example/#projects';
const MAIN = 'https://example.org/#projects';

test('the live home page domain is the main lane, every other host is dev', () => {
  for (const host of ['example.org', 'build.example.org', 'BUILD.example.org.']) assert.equal(builderLane(host, MAIN), 'main', host);
  for (const host of ['dev.builder-preview.example', 'builder-preview.example', 'notexample.org', 'example.org.other.invalid', '127.0.0.1', 'localhost', '192.168.1.68', ''])
    assert.equal(builderLane(host, MAIN), 'dev', host || 'no host');
  assert.equal(builderLane('build.example.org', ''), 'dev', 'without a main address there is no main lane');
});

test('the address follows the lane the Builder is served in', () => {
  const settings = { projectsHome: { dev: DEV, main: MAIN } };
  assert.equal(projectsHomeAddress(settings, 'build.example.org'), MAIN);
  assert.equal(projectsHomeAddress(settings, 'dev.builder-preview.example'), DEV);
  assert.equal(projectsHomeAddress(settings, '127.0.0.1'), DEV, 'a local Builder is reviewing unshipped work: the dev lane');
  assert.equal(projectsHomeAddress({}, 'build.example.org'), '', 'no settings, no address');
  assert.equal(projectsHomeAddress({ projectsHome: { main: MAIN } }, 'localhost'), MAIN, 'a site that names no dev address sends its dev lane to main');
  assert.equal(projectsHomeAddress({ projectsHome: { dev: 'javascript:alert(1)', main: MAIN } }, 'localhost'), '', 'only an http(s) address is followed');
  assert.equal(projectsHomeAddress({ projectsHome: [DEV] }, 'localhost'), '', 'a malformed map names nothing');
});

test('the Builder lists its own projects unless a projects home takes them, or the selector is on', () => {
  const selector = { phaseSurfaces: { 'fixed-base': { 'builder.project-selector': true } } };
  for (const settings of [{}, null, { phaseSurfaces: { example: {} } }, { projectsHome: {} }, { projectsHome: { main: 'mailto:home@example.com' } }])
    for (const host of ['127.0.0.1', 'builder.example.org', '']) assert.equal(projectsListedHere(settings, host), true, JSON.stringify(settings) + ' on ' + host);
  for (const home of [{ main: MAIN }, { dev: DEV, main: MAIN }, { dev: DEV }]) {
    for (const host of ['build.example.org', 'dev.builder-preview.example', '127.0.0.1'])
      assert.equal(projectsListedHere({ projectsHome: home, phaseSurfaces: { example: { 'builder.step-download': true } } }, host), false, 'a site with a projects home leaves for it on ' + host);
    assert.equal(projectsListedHere({ projectsHome: home, ...selector }, '127.0.0.1'), true, 'the selector lists them whatever the home');
  }
  const mainOnly = { projectsHome: { dev: 'javascript:alert(1)', main: MAIN } };
  assert.equal(projectsListedHere(mainOnly, 'build.example.org'), false);
  assert.equal(projectsListedHere(mainOnly, 'localhost'), true, 'a lane with no address to leave for lists the projects');
});

test('leaving assigns the address, or replaces the entry for a boot with nothing to show', () => {
  const visits: string[] = [];
  const hadLocation = 'location' in globalThis;
  const saved = globalThis.location;
  globalThis.location = ({ hostname: 'build.example.org', assign: (url: string) => visits.push('assign ' + url), replace: (url: string) => visits.push('replace ' + url) }) as unknown as Location;
  try {
    setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null, projectsHome: { dev: DEV, main: MAIN } });
    leaveForProjects();
    leaveForProjects({ replace: true });
    assert.deepEqual(visits, ['assign ' + MAIN, 'replace ' + MAIN]);
    setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: {}, phaseSurfaces: {}, cfgCameraDir: null });
    assert.throws(() => leaveForProjects(), /No projects page is configured/, 'a Builder with no address says so instead of showing a page without a project');
    assert.equal(visits.length, 2);
  } finally {
    if (hadLocation) globalThis.location = saved;
    else Reflect.deleteProperty(globalThis, 'location');
  }
});

test('the public picker returns to its separate home with only the combined selection', () => {
  const prod = 'https://build.example.org', settings = { projectsHome: { dev: DEV, main: MAIN } };
  const path = '/builder?base=demo&pick=alpha%2Cbeta&guide=alpha#anything';
  assert.equal(pickerReturnAddress(prod + path, prod + '/', settings), 'https://example.org/?pick=alpha%2Cbeta#projects');
  assert.equal(pickerReturnAddress(prod + '/builder', prod, settings), MAIN);
  assert.equal(pickerReturnAddress(prod + '/builder', prod, { projectsHome: { main: 'https://example.org/?pick=old#projects' } }), MAIN);
  for (const host of ['https://preview.example.org', 'http://localhost:3000', 'https://build.example.org:8080', 'https://example.org', 'http://127.0.0.1:8080', 'https://build.example.org.invalid']) {
    assert.equal(pickerReturnAddress(host + path, prod, settings), host + path);
  }
  for (const projectsHome of [{}, { main: prod + '/#projects' }, { main: 'javascript:alert(1)' }]) {
    assert.equal(pickerReturnAddress(prod + path, prod, { projectsHome }), prod + path);
  }
  assert.equal(pickerReturnAddress(prod + path, '', settings), prod + path);
});

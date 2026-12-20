import { test } from 'node:test';
import assert from 'node:assert/strict';

const selector = await import('./project-selector.js');
const { projectsHomeAddress } = await import('./projects-home.js');
const { PHASE_SURFACES } = await import('./phase-surface-policy.js');

const ON = { phaseSurfaces: { 'alpha-one': { 'builder.project-selector': true }, alpha: { 'builder.configure-sizing': true } } };

test('the selector is a project surface that is off by default', () => {
  const surface = PHASE_SURFACES.find(item => item.id === selector.PROJECT_SELECTOR_SURFACE);
  assert.ok(surface, 'a declared surface');
  assert.equal(surface.projectScoped, true);
  assert.equal(surface.defaultOff, true);
  for (const settings of [{}, null, { phaseSurfaces: {} }, { phaseSurfaces: { 'alpha-one': {} } }, { phaseSurfaces: { 'alpha-one': { 'builder.project-selector': false } } }]) {
    assert.equal(selector.projectSelectorOn('alpha-one', settings), false);
    assert.equal(selector.projectSelectorOffered(settings), false);
  }
});

test('settings turn it on for one project at a time', () => {
  assert.equal(selector.projectSelectorOn('alpha-one', ON), true);
  assert.equal(selector.projectSelectorOn('alpha-two', ON), false);
  assert.equal(selector.projectSelectorOn('alpha', ON), false);
  assert.equal(selector.projectSelectorOn('', ON), false);
  assert.equal(selector.projectSelectorOffered(ON), true);
});

test('without the selector the shared pages name the project alone and leave for the home page', () => {
  selector.installProjectSelectorHooks(null);
  assert.deepEqual(selector.projectCrumbs('alpha', 'Alpha Assembly'), [{ label: 'Alpha Assembly' }]);
  assert.equal(selector.selectorBuildParts('alpha-one', {}), null, 'a build is one project');
  assert.equal(selector.projectName('alpha', 'Alpha Assembly'), 'Alpha Assembly');
  assert.equal(selector.projectFileLabel('alpha', 'Alpha Assembly'), 'Alpha Assembly');
  const settings = { projectsHome: { dev: 'https://home.example/#projects', main: 'https://live.example/#projects' } };
  assert.equal(projectsHomeAddress(settings, 'localhost'), 'https://home.example/#projects');
});

test('a combined build shows its count title on screen and names every project in its downloads', async () => {
  const about = await import('../builder/about-surface.js');
  const { PROJECT_STATE, setProject } = await import('./state-project.js');
  const { buildDownloadStem } = await import('./step-assembly/client.js');
  const held = ['Motion for Fixed', 'Frame', 'Doors'];
  const project = PROJECT_STATE.projKey;
  selector.installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects: () => {}, buildParts: () => null,
    crumbs: (key, label) => key === 'alpha-one' ? [{label:'3 combined projects', fileLabel:held.slice(0,2).join(', ') + ' and Doors'}] : [{label}],
  });
  try {
    setProject('projKey', 'alpha-one');
    assert.deepEqual(selector.projectCrumbs('alpha-one', 'Alpha One').map(crumb => crumb.label), ['3 combined projects'], 'the breadcrumb carries the count title');
    assert.equal(selector.projectName('alpha-one', 'Alpha One'), '3 combined projects', 'and so does the page header');
    assert.equal(selector.projectFileLabel('alpha-one', 'Alpha One'), 'Motion for Fixed, Frame and Doors');
    assert.equal(buildDownloadStem(), 'Motion-for-Fixed-Frame-and-Doors', 'the downloaded files are named after every project');
    const names = about.packageSheetNames('alpha-one', 'Alpha One', 'Build 7');
    assert.equal(names.label, 'Motion for Fixed, Frame and Doors', 'the build sheet heading names every project');
    assert.equal(names.title, 'Motion for Fixed, Frame and Doors | Build 7', 'and so does its title, the name a saved PDF takes');
    assert.equal(about.packageNoticeText({ label: names.label }, []).split('\n')[0], 'Motion for Fixed, Frame and Doors', 'the NOTICE opens with every project');
    assert.equal(about.packageSheetNames('alpha', 'Alpha', '').title, 'Alpha', 'a single project keeps its own name and no build leaves no separator');
  } finally {
    setProject('projKey', project);
    selector.installProjectSelectorHooks(null);
  }
});

test('a site that names a project order shows those projects first, in that order, and the rest as listed', async () => {
  const { orderedItems } = await import('../builder/project-picker.js');
  const item = (id: string, project?: string) => ({ id, label: id, note: '', cover: '', ...(project ? { project } : {}) });
  const items = [item('frame'), item('panels'), item('beta', 'beta'), item('alpha', 'alpha'), item('gamma', 'gamma')];
  const ids = (order: unknown) => orderedItems(items, order).map(entry => entry.id);
  assert.deepEqual(ids(undefined), ['frame', 'panels', 'beta', 'alpha', 'gamma'], 'without an order the listed order stays');
  assert.deepEqual(ids(['gamma', 'alpha']), ['gamma', 'alpha', 'frame', 'panels', 'beta']);
  assert.deepEqual(ids(['panels', 'gone', 'gamma', 'panels']), ['panels', 'gamma', 'frame', 'beta', 'alpha'], 'unknown and repeated names change nothing');
  assert.deepEqual(ids('alpha'), ['frame', 'panels', 'beta', 'alpha', 'gamma'], 'an order that is not a list is ignored');
});

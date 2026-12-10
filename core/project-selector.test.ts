// The project picker is the surface `builder.project-selector`, off unless a project's settings turn it on
// (core/project-selector.ts). Off, the Builder is the one without a picker: nothing loads its module, a
// printer build is not opened, and the shared pages name projects as they always did. That its modules are
// reached only lazily, and leave a bundle that switches it off, is tested with the packager
// (tests/pipeline/package_builder_deploy.test.ts).
// Run: node --test core/project-selector.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const selector = await import('./project-selector.js');
const { projectsHomeAddress, leaveForProjects } = await import('./projects-home.js');
const { PHASE_SURFACES } = await import('./phase-surface-policy.js');

const ON = { phaseSurfaces: { 'fixed-base': { 'builder.project-selector': true }, alpha: { 'builder.configure-sizing': true } } };

test('the selector is a project surface that is off by default', () => {
  const surface = PHASE_SURFACES.find(item => item.id === selector.PROJECT_SELECTOR_SURFACE);
  assert.ok(surface, 'a declared surface');
  assert.equal(surface.projectScoped, true);
  assert.equal(surface.defaultOff, true);
  for (const settings of [{}, null, { phaseSurfaces: {} }, { phaseSurfaces: { 'fixed-base': {} } }, { phaseSurfaces: { 'fixed-base': { 'builder.project-selector': false } } }]) {
    assert.equal(selector.projectSelectorOn('fixed-base', settings), false);
    assert.equal(selector.projectSelectorOffered(settings), false);
  }
});

test('settings turn it on for one platform at a time', () => {
  assert.equal(selector.projectSelectorOn('fixed-base', ON), true);
  assert.equal(selector.projectSelectorOn('flying-base', ON), false);
  assert.equal(selector.projectSelectorOn('alpha', ON), false);
  assert.equal(selector.projectSelectorOn('', ON), false);
  assert.equal(selector.projectSelectorOffered(ON), true);
});

test('a platform opens only while the selector is on for it, every other project as before', () => {
  assert.equal(selector.selectorAdmits('fixed-base', {}, true), false, 'off hides the platform');
  assert.equal(selector.selectorAdmits('fixed-base', ON, true), true, 'on shows it');
  assert.equal(selector.selectorAdmits('flying-base', ON, true), false);
  assert.equal(selector.selectorAdmits('alpha', {}, false), true);
  assert.equal(selector.selectorAdmits('alpha', ON, false), true);
  for (const project of ['alpha', 'beta']) assert.equal(selector.platformProject(project), false, `${project} is no platform`);
});

test('without the selector the shared pages name the project alone and leave for the home page', () => {
  selector.installProjectSelectorHooks(null);
  assert.deepEqual(selector.projectCrumbs('alpha', 'Alpha Assembly'), [{ label: 'Alpha Assembly' }]);
  assert.equal(selector.takeSelectorIncludes('fixed-base'), null);
  assert.equal(selector.takeSelectorSize('fixed-base'), null);
  assert.equal(selector.selectorBuildChoice('fixed-base', {}), null);
  assert.equal(selector.selectorBuildParts('fixed-base', {}), null, 'a build is one project');
  assert.equal(selector.projectName('alpha', 'Alpha Assembly'), 'Alpha Assembly');
  const settings = { projectsHome: { dev: 'https://home.example/#projects', main: 'https://live.example/#projects' } };
  assert.equal(projectsHomeAddress(settings, 'localhost'), 'https://home.example/#projects');
});

test('the loaded selector names the way back to itself, the crumbs and the ticked parts', () => {
  const calls: unknown[] = [];
  selector.installProjectSelectorHooks({
    projectsAddress: () => 'http://localhost/builder.html',
    leaveForProjects: replace => { calls.push(replace); },
    crumbs: (project, label) => [{ label: 'Fixed base' }, { label: `${project}:${label}` }],
    takeIncludes: project => project === 'fixed-base' ? { with_frame: 'Y' } : null,
    takeSize: project => project === 'fixed-base' ? { build_x: 300 } : null,
    buildChoice: project => project === 'fixed-base' ? { id: 'printer', label: 'Printer', value: 'fixed-base', options: [], pick: value => { calls.push(value); } } : null,
    buildParts: project => project === 'fixed-base' ? [{ label: 'Frame', fields: ['with_frame'], guide: false }] : null,
  });
  try {
    assert.equal(projectsHomeAddress({ projectsHome: { dev: 'https://home.example/#projects' } }, 'localhost'), 'http://localhost/builder.html');
    leaveForProjects({ replace: true });
    assert.deepEqual(calls, [true]);
    assert.deepEqual(selector.projectCrumbs('fixed-base', 'Fixed base'), [{ label: 'Fixed base' }, { label: 'fixed-base:Fixed base' }]);
    assert.deepEqual(selector.takeSelectorIncludes('fixed-base'), { with_frame: 'Y' });
    assert.deepEqual(selector.takeSelectorSize('fixed-base'), { build_x: 300 });
    assert.equal(selector.takeSelectorSize('alpha'), null);
    selector.selectorBuildChoice('fixed-base', {})?.pick('flying-base');
    assert.deepEqual(calls, [true, 'flying-base']);
    assert.equal(selector.selectorBuildChoice('alpha', {}), null);
    assert.deepEqual(selector.selectorBuildParts('fixed-base', {}), [{ label: 'Frame', fields: ['with_frame'], guide: false }]);
    assert.equal(selector.projectName('fixed-base', 'Fixed base'), 'fixed-base:Fixed base', 'a build is named by its last crumb');
  } finally {
    selector.installProjectSelectorHooks(null);
  }
});

test('the picker lists a part made for one printer once per printer and the others once, and locks what does not fit', async () => {
  const picker = await import('../builder/project-picker.js');
  const part = (id: string, requires: string[] = [], perPrinter = false, label = id.charAt(0).toUpperCase() + id.slice(1)) => ({ id, label, note: '', fields: [`with_${id}`], requires, ...(perPrinter ? { perPrinter } : {}) });
  const parts = [part('motion', [], true), part('frame'), part('panels', ['frame'], false, 'Panels'), part('doors', ['frame'], false, 'Doors')];
  const bases = { 'fixed-base': { label: 'Fixed base', printer: 'Fixed', parts }, 'flying-base': { label: 'Flying base', printer: 'Flying', parts } };
  const items = [...picker.pickItems(bases), { id: 'addon', label: 'Addon', note: '', cover: '', part: '', bases: [], requires: [], project: 'addon' }];
  assert.deepEqual(items.map(item => item.label), ['Motion for Fixed', 'Motion for Flying', 'Frame', 'Panels', 'Doors', 'Addon']);
  const by = (id: string) => items.find(item => item.id === id) ?? assert.fail(id);
  assert.deepEqual(by('frame').bases, ['fixed-base', 'flying-base'], 'the frame spans the printers');
  const reason = (id: string, ...picked: string[]) => picker.lockReason(by(id), picked.map(by), items);
  assert.equal(reason('frame'), '', 'the frame opens on its own');
  assert.equal(reason('panels'), 'Needs the Frame');
  assert.equal(reason('panels', 'frame'), '');
  assert.equal(reason('frame', 'flying-base-motion'), '', 'the frame joins either motion assembly');
  assert.equal(reason('fixed-base-motion', 'flying-base-motion', 'frame'), 'Not with the Motion for Flying');
  assert.equal(reason('addon', 'frame'), 'Opens on its own');
  assert.equal(reason('frame', 'addon'), 'Not with Addon');
  assert.deepEqual(picker.admissible([by('panels'), by('doors')], items), [], 'what needs the frame leaves with it');
  assert.deepEqual(picker.includeFields(bases['flying-base'], [by('flying-base-motion'), by('frame')]), { with_motion: 'Y', with_frame: 'Y', with_panels: 'N', with_doors: 'N' });
  // A mod part that is its own project: one item, opening that project on its own, never beside a part it excludes.
  const { PROJECTS } = await import('./projects.js');
  const hadAlpha = Object.prototype.hasOwnProperty.call(PROJECTS, 'alpha');
  const savedAlpha = PROJECTS['alpha'];
  PROJECTS['alpha'] = { label: 'Alpha', sets: [] };
  try {
    const mod = { ...part('printed'), label: 'Printed', project: 'alpha', excludes: ['panels'] };
    const withMod = { 'fixed-base': { ...bases['fixed-base'], parts: [...parts, mod] }, 'flying-base': { ...bases['flying-base'], parts: [...parts, mod] } };
    const modItems = picker.pickItems(withMod, ['alpha']);
    const printed = modItems.find(item => item.id === 'printed') ?? assert.fail('printed');
    assert.equal(printed.opens, 'alpha');
    assert.equal(modItems.filter(item => item.project === 'alpha').length, 0, 'its project is not listed again');
    const panels = modItems.find(item => item.id === 'panels') ?? assert.fail('panels');
    const frame = modItems.find(item => item.id === 'frame') ?? assert.fail('frame');
    assert.equal(picker.lockReason(panels, [frame, printed], modItems), 'Not with Printed');
    assert.equal(picker.lockReason(printed, [frame, panels], modItems), 'Not with Panels');
    assert.equal(picker.lockReason(printed, [frame], modItems), '');
  } finally {
    if (hadAlpha && savedAlpha) PROJECTS['alpha'] = savedAlpha;
    else delete PROJECTS['alpha'];
  }
});

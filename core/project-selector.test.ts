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
  assert.equal(selector.projectFileLabel('alpha', 'Alpha Assembly'), 'Alpha Assembly');
  const settings = { projectsHome: { dev: 'https://home.example/#projects', main: 'https://live.example/#projects' } };
  assert.equal(projectsHomeAddress(settings, 'localhost'), 'https://home.example/#projects');
});

test('the loaded selector names the way back to itself, the crumbs and the ticked parts', () => {
  const calls: unknown[] = [];
  selector.installProjectSelectorHooks({
    projectsAddress: () => 'http://localhost/builder.html',
    leaveForProjects: replace => { calls.push(replace); },
    crumbs: (project, label) => [{ label: 'Fixed base' }, { label: `${project}:${label}`, ...(project === 'fixed-base' ? { fileLabel: 'Frame and Doors' } : {}) }],
    takeIncludes: project => project === 'fixed-base' ? { with_frame: 'Y' } : null,
    takeSize: project => project === 'fixed-base' ? { build_x: 300 } : null,
    buildChoice: project => project === 'fixed-base' ? { id: 'printer', label: 'Printer', value: 'fixed-base', options: [], pick: value => { calls.push(value); } } : null,
    buildParts: project => project === 'fixed-base' ? [{ label: 'Frame', fields: ['with_frame'], guide: false }] : null,
  });
  try {
    assert.equal(projectsHomeAddress({ projectsHome: { dev: 'https://home.example/#projects' } }, 'localhost'), 'http://localhost/builder.html');
    leaveForProjects({ replace: true });
    assert.deepEqual(calls, [true]);
    assert.deepEqual(selector.projectCrumbs('fixed-base', 'Fixed base'), [{ label: 'Fixed base' }, { label: 'fixed-base:Fixed base', fileLabel: 'Frame and Doors' }]);
    assert.deepEqual(selector.takeSelectorIncludes('fixed-base'), { with_frame: 'Y' });
    assert.deepEqual(selector.takeSelectorSize('fixed-base'), { build_x: 300 });
    selector.selectorBuildChoice('fixed-base', {})?.pick('flying-base');
    assert.deepEqual(calls, [true, 'flying-base']);
    assert.equal(selector.selectorBuildChoice('alpha', {}), null);
    assert.deepEqual(selector.selectorBuildParts('fixed-base', {}), [{ label: 'Frame', fields: ['with_frame'], guide: false }]);
    assert.equal(selector.projectName('fixed-base', 'Fixed base'), 'fixed-base:Fixed base', 'a build is named by its last crumb');
    assert.equal(selector.projectFileLabel('fixed-base', 'Fixed base'), 'Frame and Doors', 'its files keep the crumb\'s full name');
    assert.equal(selector.projectFileLabel('alpha', 'Alpha'), 'alpha:Alpha', 'a crumb without one names its files by its label');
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
  assert.deepEqual(picker.selectionProblems([by('panels'), by('doors')], items).map(picker.problemText), ['Panels needs the Frame', 'Doors needs the Frame'],
    'a selection without what it needs keeps its picks and names what is missing');
  assert.equal(picker.openSelection([by('panels'), by('doors')], items), null, 'and does not open');
  assert.equal(picker.pickReason(by('panels'), [by('frame')], items), '');

  const withMod = {
    'fixed-base': {
      label: 'Fixed base', printer: 'Fixed',
      parts: [...parts, { id: 'custom_panels', label: 'Custom Panels', note: 'Custom', fields: ['with_custom_panels'], requires: ['frame'], project: 'custom-panels', excludes: ['panels', 'doors'] }],
    },
  };
  const modItems = picker.pickItems(withMod, ['custom-panels']);
  assert.equal(modItems.filter(item => item.id === 'custom-panels').length, 0, 'mod project is not duplicated as a standalone tile');
  const modBy = (id: string) => modItems.find(item => item.id === id) ?? assert.fail(id);
  assert.equal(picker.lockReason(modBy('custom_panels'), [modBy('frame'), modBy('panels')], modItems), 'Not with Panels');
  assert.equal(picker.lockReason(modBy('doors'), [modBy('frame'), modBy('custom_panels')], modItems), 'Not with Custom Panels');
  assert.equal(picker.lockReason(modBy('custom_panels'), [modBy('frame')], modItems), '');
  const onMotion = (id: string) => ({ id, label: 'Belt add-on', note: '', fields: [`with_${id}`], requires: ['motion'], project: id });
  const oneBase = picker.pickItems({ ...bases, 'flying-base': { ...bases['flying-base'], parts: [...parts, onMotion('belt_addon')] } }, ['belt_addon']);
  const addOn = oneBase.find(item => item.id === 'belt_addon') ?? assert.fail('belt add-on');
  assert.equal(picker.lockReason(addOn, [], oneBase), 'Needs the Motion for Flying', 'an add-on one base takes names that base\'s part, not the first one listed');
  const bothBases = picker.pickItems(Object.fromEntries(Object.entries(bases).map(([id, record]) => [id, { ...record, parts: [...parts, onMotion('belt_addon')] }])), ['belt_addon']);
  assert.equal(picker.lockReason(bothBases.find(item => item.id === 'belt_addon') ?? assert.fail('belt add-on'), [], bothBases), 'Needs the Motion for Fixed or Motion for Flying');
  assert.deepEqual(picker.includeFields(bases['flying-base'], [by('flying-base-motion'), by('frame')]), { with_motion: 'Y', with_frame: 'Y', with_panels: 'N', with_doors: 'N' });
  assert.deepEqual(picker.pickerCrumbs(['Motion for Fixed', 'Frame'], 'Fixed', 'Fixed base'), [{ label: '2 combined projects for Fixed', fileLabel: 'Motion for Fixed and Frame' }],
    'a combined build says how many projects it combines and its printer, and its files name every project');
  assert.equal(picker.pickerCrumbs(['Motion for Flying', 'Frame', 'Panels', 'Doors'], 'Flying', 'Flying base')[0]?.label, '4 combined projects for Flying');
  assert.deepEqual(picker.pickerCrumbs(['Frame', 'Doors'], '', 'Fixed base'), [{ label: '2 combined projects', fileLabel: 'Frame and Doors' }], 'no printer, no printer in the title');
  assert.deepEqual(picker.pickerCrumbs(['Frame'], 'Fixed', 'Fixed base'), [{ label: 'Frame', fileLabel: 'Frame' }], 'one project keeps its own name');
  assert.deepEqual(picker.pickerCrumbs([], 'Fixed', 'Fixed base'), [{ label: 'Fixed base', fileLabel: 'Fixed base' }], 'nothing held keeps the project label');
});

test('a page offered with no 3D model has a tile of its own, named by its page, after the printer parts', async () => {
  const picker = await import('../builder/project-picker.js');
  const { SETTINGS_STATE, setSettings } = await import('./state-settings.js');
  const { DOWNLOADS_SURFACE, DOWNLOAD_PAGE_FORMAT, downloadPagePath } = await import('./download-page.js');
  const page = { format: DOWNLOAD_PAGE_FORMAT, project: 'paged', label: 'Paged', intro: 'Options and a parts list', configure: { matrix: {}, bom: {} } };
  const fetched: string[] = [];
  const settings = SETTINGS_STATE.BUILDER_SETTINGS, fetchBefore = globalThis.fetch, windowBefore = Reflect.get(globalThis, 'window');
  globalThis.fetch = (async (url: string) => {
    fetched.push(String(url));
    return String(url) === downloadPagePath('paged') ? new Response(JSON.stringify(page)) : new Response('', { status: 404 });
  }) as typeof fetch;
  Reflect.set(globalThis, 'window', { addEventListener: () => {} });
  try {
    setSettings('BUILDER_SETTINGS', { version: 1, _rev: 0, projectAvailability: {}, cfgCameraDir: null,
      phaseSurfaces: { 'fixed-base': { 'builder.project-selector': true }, paged: { [DOWNLOADS_SURFACE]: true }, shut: { [DOWNLOADS_SURFACE]: false } } });
    const items = await picker.installProjectPicker();
    assert.deepEqual(items.map(item => [item.id, item.label, item.note, item.project]), [['paged', 'Paged', 'Options and a parts list', 'paged']], 'the page is listed by the label its page gives');
    assert.ok(!fetched.includes(downloadPagePath('shut')), 'a page switched off is not fetched');
    const parts = [{ id: 'frame', label: 'Frame', note: '', fields: ['with_frame'], requires: [] }];
    const listed = picker.pickItems({ 'fixed-base': { label: 'Fixed base', printer: 'Fixed', parts } }, [], [{ ...page, thumbnail: 'variants/_downloads/paged/thumbnail.jpg' }]);
    assert.deepEqual(listed.map(item => item.id), ['frame', 'paged'], 'the printer parts keep their tiles and order');
    assert.equal(listed[1]?.cover, 'variants/_downloads/paged/thumbnail.jpg', 'a download page thumbnail resolves as the picker tile cover');
    assert.equal(picker.lockReason(listed[1] ?? assert.fail('paged'), [listed[0] ?? assert.fail('frame')], listed), 'Opens on its own');
    const links = [{ label: 'Repository', href: 'https://example.com/linked' }];
    const linked = picker.pickItems({}, [], [page, { project: 'linked', label: 'Linked', links }]);
    assert.deepEqual(linked.map(item => item.links), [undefined, links], 'a page with only links lists them as its card, a page with content opens');
  } finally {
    setSettings('BUILDER_SETTINGS', settings);
    globalThis.fetch = fetchBefore;
    Reflect.set(globalThis, 'window', windowBefore);
    selector.installProjectSelectorHooks(null);
  }
});

test('a part that opens its own project opens alone, and its requirement applies only in a combination', async () => {
  const picker = await import('../builder/project-picker.js');
  const { PROJECTS } = await import('./projects.js');
  PROJECTS['mounted'] = { label: 'Mounted', sets: [] };
  try {
    const parts = [
      { id: 'base_a', label: 'Base A', note: '', fields: ['with_base_a'], requires: [] },
      { id: 'part_x', label: 'Part X', note: '', fields: ['with_part_x'], requires: [] },
      { id: 'mounted', label: 'Mounted', note: '', fields: ['with_mounted'], requires: ['base_a'], project: 'mounted' },
    ];
    const items = picker.pickItems({ 'base-a': { label: 'Base', printer: 'Base', parts } }, ['mounted']);
    const by = (id: string) => items.find(item => item.id === id) ?? assert.fail(id);
    assert.equal(by('mounted').opens, 'mounted');
    const reason = (id: string, ...picked: string[]) => picker.lockReason(by(id), picked.map(by), items);
    assert.equal(reason('mounted'), '', 'picked alone it opens its project');
    assert.deepEqual(picker.selectionProblems([by('mounted')], items), []);
    assert.equal(picker.pickReason(by('part_x'), [by('mounted')], items), 'Mounted needs the Base A', 'joining it would leave it without what it needs');
    assert.equal(picker.pickReason(by('base_a'), [by('mounted')], items), '');
    assert.equal(reason('mounted', 'base_a'), '', 'with its requirement it combines');
    assert.equal(reason('mounted', 'part_x'), 'Needs the Base A', 'with another part but not its requirement it is locked');
    assert.equal(picker.openSelection([by('mounted')], items)?.project, 'mounted', 'without openWithRequired it still opens on its own');
  } finally {
    delete PROJECTS['mounted'];
  }
});

test('a part that opens with what it requires opens combined, never on its own', async () => {
  const picker = await import('../builder/project-picker.js');
  const { PROJECTS } = await import('./projects.js');
  const { DATASETS } = await import('./datasets.js');
  PROJECTS['addon-a'] = { label: 'Add-on A', sets: ['addon-a'] };
  DATASETS['addon-a'] = { id: 'addon-a', base: 'projects/addon-a/' } as never;
  try {
    const parts = [
      { id: 'base_a', label: 'Base A', note: '', fields: ['with_base_a'], requires: [] },
      { id: 'part_x', label: 'Part X', note: '', fields: ['with_part_x'], requires: [] },
      { id: 'addon_a', label: 'Add-on A', note: '', fields: ['with_addon_a'], requires: ['base_a'], project: 'addon-a', openWithRequired: true },
      { id: 'part_y', label: 'Part Y', note: '', fields: ['with_part_y'], requires: ['addon_a'], openWithRequired: true },
      { id: 'part_z', label: 'Part Z', note: '', fields: ['with_part_z'], requires: ['missing'], openWithRequired: true },
    ];
    const items = picker.pickItems({ 'host-a': { label: 'Host A', printer: 'Host A', parts }, 'host-b': { label: 'Host B', printer: 'Host B', parts } }, ['addon-a']);
    const by = (id: string) => items.find(item => item.id === id) ?? assert.fail(id);
    assert.equal(items.filter(item => item.id === 'addon-a').length, 0, 'no second tile opens the project on its own');
    assert.equal(by('addon_a').opens, undefined, 'it does not open on its own');
    assert.match(by('addon_a').cover, /projects\/addon-a\//, 'the tile keeps its project picture');
    assert.deepEqual(by('addon_a').bases, ['host-a', 'host-b']);
    const reason = (id: string, ...picked: string[]) => picker.lockReason(by(id), picked.map(by), items);
    assert.equal(reason('addon_a'), '', 'picked alone it is open');
    assert.equal(reason('addon_a', 'base_a'), '', 'with its requirement it combines');
    assert.equal(reason('addon_a', 'part_x'), 'Needs the Base A', 'with another part but not its requirement it is locked');
    assert.equal(reason('part_z'), 'Needs the missing', 'a requirement nothing offers keeps it locked');
    const opened = picker.openSelection([by('addon_a')], items);
    assert.equal(opened?.project, undefined);
    assert.equal(opened?.base, 'host-a');
    assert.deepEqual(opened?.picked.map(item => item.id), ['addon_a', 'base_a'], 'picked alone it opens with its requirement');
    assert.deepEqual(picker.openSelection([by('part_y')], items)?.picked.map(item => item.id), ['part_y', 'addon_a', 'base_a'], 'requirements of requirements come along');
    assert.deepEqual(picker.openSelection([by('base_a'), by('addon_a')], items)?.picked.map(item => item.id), ['base_a', 'addon_a'], 'a combination already picked opens as picked');
    assert.equal(picker.openSelection([by('part_z')], items), null);
  } finally {
    delete PROJECTS['addon-a'];
    delete DATASETS['addon-a'];
  }
});

test('a combined build shows its count title on screen and names every project in its downloads', async () => {
  const picker = await import('../builder/project-picker.js');
  const about = await import('../builder/about-surface.js');
  const { PROJECT_STATE, setProject } = await import('./state-project.js');
  const { buildDownloadStem } = await import('./step-assembly/client.js');
  const held = ['Motion for Fixed', 'Frame', 'Doors'];
  const project = PROJECT_STATE.projKey;
  selector.installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects: () => {}, takeIncludes: () => null, buildChoice: () => null, buildParts: () => null,
    crumbs: (key, label) => picker.pickerCrumbs(key === 'fixed-base' ? held : [], 'Fixed', label),
  });
  try {
    setProject('projKey', 'fixed-base');
    assert.deepEqual(selector.projectCrumbs('fixed-base', 'Fixed base').map(crumb => crumb.label), ['3 combined projects for Fixed'], 'the breadcrumb carries the count title');
    assert.equal(selector.projectName('fixed-base', 'Fixed base'), '3 combined projects for Fixed', 'and so does the page header');
    assert.equal(selector.projectFileLabel('fixed-base', 'Fixed base'), 'Motion for Fixed, Frame and Doors');
    assert.equal(buildDownloadStem(), 'Motion-for-Fixed-Frame-and-Doors', 'the downloaded files are named after every project');
    const names = about.packageSheetNames('fixed-base', 'Fixed base', 'Build 7');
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
  const item = (id: string, project?: string) => ({ id, label: id, note: '', cover: '', part: '', bases: [], requires: [], ...(project ? { project } : {}) });
  const items = [item('frame'), item('panels'), item('beta', 'beta'), item('alpha', 'alpha'), item('gamma', 'gamma')];
  const ids = (order: unknown) => orderedItems(items, order).map(entry => entry.id);
  assert.deepEqual(ids(undefined), ['frame', 'panels', 'beta', 'alpha', 'gamma'], 'without an order the listed order stays');
  assert.deepEqual(ids(['gamma', 'alpha']), ['gamma', 'alpha', 'frame', 'panels', 'beta']);
  assert.deepEqual(ids(['panels', 'gone', 'gamma', 'panels']), ['panels', 'gamma', 'frame', 'beta', 'alpha'], 'unknown and repeated names change nothing');
  assert.deepEqual(ids('alpha'), ['frame', 'panels', 'beta', 'alpha', 'gamma'], 'an order that is not a list is ignored');
});

test('a printer part card stands for its own project, and the motion made for one printer for the project it comes from', async () => {
  const picker = await import('../builder/project-picker.js');
  const { PROJECTS } = await import('./projects.js');
  const { DATASETS } = await import('./datasets.js');
  PROJECTS['mounted'] = { label: 'Mounted', sets: [] };
  PROJECTS['base-a'] = { label: 'Base A', sets: ['base-a'] };
  DATASETS['base-a'] = { id: 'base-a', base: 'projects/base-a/', printer: { id: 'base-a', label: 'Base A', role: 'frame', source: 'motion-project' } } as never;
  try {
    const parts = [
      { id: 'motion', label: 'Motion', note: '', fields: ['with_motion'], requires: [], perPrinter: true },
      { id: 'frame', label: 'Frame', note: '', fields: ['with_frame'], requires: [] },
      { id: 'mounted', label: 'Mounted', note: '', fields: ['with_mounted'], requires: [], project: 'mounted' },
    ];
    const items = picker.pickItems({ 'base-a': { label: 'Base', printer: 'Base', parts } }, ['mounted']);
    const by = (id: string) => items.find(item => item.id === id) ?? assert.fail(id);
    assert.equal(by('base-a-motion').presents, 'motion-project');
    assert.equal(by('mounted').presents, 'mounted');
    assert.equal(by('frame').presents, undefined, 'a part of no project stands for none');
  } finally {
    delete PROJECTS['mounted'];
    delete PROJECTS['base-a'];
    delete DATASETS['base-a'];
  }
});

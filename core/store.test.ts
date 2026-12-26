// How far a reader has come: kept on the device for one configuration of each project, stage by stage, and asked about before it is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as unknown as Location;
const kept = new Map<string, string>();
globalThis.localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } as unknown as Storage;
const { must } = await import('./checked.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { PROG_KEY } = await import('./progress-constants.js');
const { installProjectLinks } = await import('./project-links.js');
const { setConfiguration } = await import('./state-configuration.js');
const { GUIDE_STATE } = await import('./state-guide.js');
const { setMatrix } = await import('./state-matrix.js');
const { PLAYER_STATE, setPlayer } = await import('./state-player.js');
const { setProject } = await import('./state-project.js');
const { liveGroups, progForBuild, progressForCode, progressSwitchImpact, readStore, recordReach, resumeFrom, switchProgressToCurrentBuild } = await import('./store.js');
const { cfgCode } = await import('./util.js');

type Stages = Record<string, [pages: number, parts: string]>;
const guideWith = (stages: Stages, rev = 0) => guideOf(Object.entries(stages).flatMap(([stage, [count, parts]]) => Array.from({ length: count }, (_, i) => ({ stage, id: `${stage}_${i}`, opens: [`${parts}:${i ? i - 1 : 'base'}`], shows: [`${parts}:${i}`] }))), { rev });
const save = (builds: object, more: object = { v: 2 }) => { kept.set(PROG_KEY + '|', JSON.stringify({ ...more, builds })); };
const group = (n: number, r: number, fp?: string) => ({ n, r, ...(fp !== undefined && { fp }) }), build = (groups: object, ts = 10) => ({ tot: 3, ts, groups });
/** Opens the build ALPHA-FAST with these stages and what was saved before. */
function open(stages: Stages, saved: object = {}): void {
  setProject('projKey', '');
  setMatrix('MAT', { version: 1, sections: [], axes: ['family', 'mode'].map(id => ({ id, values: [] })), rows: [] });
  setConfiguration('cfgSize', null);
  setConfiguration('treeCfg', { family: 'alpha', mode: 'fast' });
  openTestGuide(guideWith(stages));
  save(saved);
}
const markOf = (stages: Stages, stage = 'Frame') => { const { GUIDE } = GUIDE_STATE; openTestGuide(guideWith(stages)); const { fp } = must(liveGroups()[stage], stage); openTestGuide(GUIDE); return fp; };
/** Plays these pages of the Assembly stage up to the page at `place`. */
function play(steps: number[], place: number): void {
  for (const [key, value] of [['builderPlayGroup', 'Assembly'], ['builderPlayStart', 0], ['builderPlayEnd', steps.at(-1) ?? 0], ['builderPlaySteps', steps]] as const) setPlayer(key, value as never);
  recordReach(place);
}
const NOTHING = { keys: [], total: 0, groups: [] };

test('another configuration names what would be lost, and after the switch it is gone, equal stages too', () => {
  const stages: Stages = { Frame: [2, 'frame'], 'Z joint': [5, 'z'] };
  open(stages);
  const { Frame, 'Z joint': joint } = liveGroups();
  assert.deepEqual([Frame?.n, joint?.n], [2, 5]);
  save({ 'beta-slow': build({ Frame: group(4, 2, Frame?.fp), 'Z joint': group(5, 1, joint?.fp), Removed: group(2, 1, 'removed') }) });
  assert.deepEqual([progressSwitchImpact(), progressForCode('beta-slow'), progressForCode('ALPHA-FAST')], [{ keys: ['beta-slow'], total: 3, groups: ['Frame', 'Z joint', 'Removed'] }, true, false]);
  switchProgressToCurrentBuild();
  assert.deepEqual([readStore().builds, progForBuild().groups, progressSwitchImpact(), progressForCode('beta-slow')], [{}, {}, NOTHING, false]);
  open({ Frame: [2, 'matte'] }, { 'beta-slow': build({ Frame: group(2, 1, markOf({ Frame: [2, 'printed'] })) }) });
  assert.deepEqual(progressSwitchImpact(), { keys: ['beta-slow'], total: 1, groups: ['Frame'] }, 'also a stage with other parts');
  switchProgressToCurrentBuild();
  assert.deepEqual(readStore().builds, {});
});

test('a look into another build, by its link, leaves what was reached in the own one', () => {
  const stages: Stages = { Assembly: [8, 'assembly'] }, steps = [0, 1, 2, 5];
  open(stages);
  play(steps, 2);
  setConfiguration('treeCfg', { family: 'alpha', mode: 'slow' });
  play(steps, 1);
  assert.deepEqual([progForBuild().groups['Assembly']?.r, progressSwitchImpact().total], [1, 1]);
  setConfiguration('treeCfg', { family: 'alpha', mode: 'fast' });
  assert.equal(progForBuild().groups['Assembly']?.r, 2);
  switchProgressToCurrentBuild();
  assert.deepEqual(Object.keys(readStore().builds), ['ALPHA-FAST'], 'only the switch that asked first ends the other');
});

test('the build a reader is on keeps its place, and a stage starts again when it changes', () => {
  const now = markOf({ Frame: [2, 'a'], Panel: [2, 'b'] });
  assert.equal(markOf({ Frame: [2, 'a'], Panel: [3, 'c'] }), now, 'another stage may change');
  assert.ok([markOf({ Frame: [3, 'a'], Panel: [2, 'b'] }), markOf({ Frame: [2, 'd'], Panel: [2, 'b'] })].every(mark => mark !== now), 'a page more, or other parts');
  open({ Frame: [2, 'd'] }, { 'ALPHA-FAST': build({ Frame: group(2, 1, now) }) });
  assert.deepEqual(progForBuild().groups, {});
});

test('a stage changes with what its pages tell and move, not with how they are looked at', () => {
  const page = { stage: 'Frame', id: 'f1', title: 'Mount it', shows: ['occ|a', 'occ|b'], moving: ['occ|a'], ms: 500 }, marks = (more: object, edit = (_page: { [field: string]: unknown }): void => {}) => { const guide = guideOf([{ ...page, ...more }] as Parameters<typeof guideOf>[0]); edit(guide.pages[0] as never); openTestGuide(guide); return must(liveGroups()['Frame'], 'the stage').fp; };
  const move = (to: number[]) => (own: { [field: string]: unknown }) => { own['moves'] = [{ of: own['moving'], start: 0, ms: 500, from: [0, 0, 20], to }]; }, same = marks({}, move([0, 0, 0]));
  const how = (more: object, lay: object = {}) => marks({}, own => { own['moves'] = [{ of: own['moving'], start: 0, ms: 500, turn: [[0, 0, 0, 1], [0, 0, 1, 0]], about: { at: [1, 0, 0] }, how: { screw: true, thread: { pitchMm: 0.5, travelMm: 6 } }, ...more }]; own['lay'] = [{ of: own['moving'], at: [0, 0, 20], ...lay }]; }), turned = how({});
  assert.equal(marks({}, own => { move([0, 0, 0])(own); Object.assign(own, { view: { r: [0, 0, 0, 1] }, ms: 900, lead: 0 }); }), same, 'another camera or pace');
  assert.equal(how({ start: 200, ms: 300 }), turned, 'nor when a piece moves or how fast');
  for (const [what, changed] of [['what it turns about', how({ about: { at: [2, 0, 0] } })], ['its thread', how({ how: { screw: true, thread: { pitchMm: 0.7, travelMm: 6 } } })], ['where it waits', how({}, { at: [0, 0, 30] })]]) assert.notEqual(changed, turned, what);
  for (const [what, changed] of [['its title', marks({ title: 'Screw it on' }, move([0, 0, 0]))], ['its text', marks({ text: 'From below.' }, move([0, 0, 0]))], ['its motion', marks({}, move([0, 0, 5]))]]) assert.notEqual(changed, same, what);
});

test('only pages of the build count, and a stage goes on at the page that was seen last', () => {
  openTestGuide(guideOf([{ stage: 'Core', id: 'core_1', shows: ['keep'] }, { stage: 'Core', id: 'core_2', opens: ['keep'], shows: ['keep', 'drop'] }, { stage: 'Other', id: 'other_1', shows: ['drop'] }]), key => key === 'keep');
  assert.deepEqual(Object.entries(liveGroups()).map(([stage, { n }]) => [stage, n]), [['Core', 1]]);
  assert.equal(liveGroups(), liveGroups(), 'an open guide is read once');
  open({ Assembly: [8, 'assembly'] });
  const steps = [0, 1, 2, 5], after = (...places: number[]) => { places.forEach(place => { play(steps, place); }); const { n, r } = must(readStore().builds['ALPHA-FAST']?.groups['Assembly'], 'the stage'); return [n, r, resumeFrom('Assembly', 0, 7, PLAYER_STATE.builderPlaySteps)]; };
  assert.deepEqual([after(0, 1, 2), after(1), after(5), after(1)], [[4, 2, 2], [4, 2, 1], [4, 3, 0], [4, 3, 0]], 'how far it was played never goes back, and one played to its end starts again');
});

test('a new version of the guide keeps the place in every stage it left alone, and a record of a newer Builder is not touched', () => {
  openTestGuide(guideWith({ Frame: [2, 'a'], Assembly: [4, 'b'] }, 32));
  open({ Frame: [2, 'a'], Assembly: [4, 'b'] });
  play([2, 3, 4, 5], 4);
  openTestGuide(guideWith({ Frame: [3, 'new'], Assembly: [4, 'b'] }, 33));
  assert.equal(progForBuild().groups['Assembly']?.r, 2);
  openTestGuide(guideWith({ Frame: [3, 'new'], Assembly: [4, 'new'] }, 34));
  assert.deepEqual(progForBuild().groups, {});
  play([3, 4, 5, 6], 3);
  assert.deepEqual([progForBuild().groups['Assembly']?.r, resumeFrom('Assembly', 3, 6, [3, 4, 5, 6])], [0, 3], 'a changed stage opened by its link starts at the page that was seen, not at what was reached in the old one');
  const before = kept.get(PROG_KEY + '|'), put = localStorage.setItem.bind(localStorage);
  localStorage.setItem = (key, value) => { if (Object.keys((JSON.parse(value) as { builds: object }).builds).length > 1) throw new Error('full'); put(key, value); };
  setConfiguration('treeCfg', { family: 'beta', mode: 'fast' });
  try { play([3, 4, 5, 6], 3); } finally { localStorage.setItem = put; setConfiguration('treeCfg', { family: 'alpha', mode: 'fast' }); }
  assert.equal(kept.get(PROG_KEY + '|'), before, 'a device without room keeps what it has');
  const newer = { v: 99, builds: { 'ALPHA-FAST': 'something new' } };
  kept.set(PROG_KEY + '|', JSON.stringify(newer));
  play([3, 4, 5, 6], 5);
  assert.deepEqual([progForBuild().groups, JSON.parse(must(kept.get(PROG_KEY + '|'), 'the record'))], [{}, newer]);
});

test('projects without choices have the same code and still their own places', () => {
  open({ Assembly: [4, 'assembly'] });
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [] });
  setConfiguration('treeCfg', {});
  setProject('projKey', 'first');
  play([0, 1, 2, 3], 2);
  assert.deepEqual([cfgCode(), Object.keys(readStore().builds), progForBuild().groups['Assembly']?.r], ['ALL', ['first'], 2]);
  setProject('projKey', 'second');
  assert.deepEqual(progForBuild().groups, {});
  play([0, 1, 2, 3], 1);
  setProject('projKey', 'first');
  assert.equal(progForBuild().groups['Assembly']?.r, 2, 'another project does not end it');
});

test('in a build of two projects each guide has its place, and another configuration ends both', () => {
  const guides = { desk: guideWith({ Assembly: [4, 'desk'] }, 3), lamp: guideWith({ Assembly: [6, 'lamp'] }, 9) }, matrix = { version: 1, sections: [], axes: [{ id: 'size', label: 'Size', values: ['S', 'L'].map(code => ({ code, label: code })) }], rows: [] };
  const show = (project: 'desk' | 'lamp') => { setProject('projKey', project); openTestGuide(guides[project]); }, both = ['desk', 'lamp'] as const, reached = () => progForBuild().groups['Assembly']?.r;
  open({});
  setMatrix('MAT', { ...matrix, axes: [], combination: { members: both.map(id => ({ id, label: id, matrix })), field: name => name } });
  setConfiguration('treeCfg', { 'desk.size': 'S', 'lamp.size': 'S' });
  show('desk');
  const desk = { project: 'desk', open: GUIDE_STATE.OPEN };
  play([0, 1, 2, 3, 4, 5], 2);
  show('lamp');
  play([0, 1, 2, 3, 4, 5], 4);
  assert.deepEqual([reached(), progForBuild(desk).groups['Assembly']?.r, progressSwitchImpact().total], [4, 2, 0]);
  setConfiguration('treeCfg', { 'desk.size': 'L', 'lamp.size': 'S' });
  for (const project of both) { show(project); assert.equal(progressSwitchImpact().total, 2, project); }
  recordReach(1);
  switchProgressToCurrentBuild();
  assert.deepEqual(both.map(project => { show(project); return [progressSwitchImpact().total, reached()]; }), [[0, undefined], [0, 1]], 'what was built in this one stays');
});

test('a place follows a project to its new name', () => {
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['table'] }]);
  try {
    open({});
    const old = build({ base: group(1, 0) }, 1), newer = { ...old, ts: 2 };
    save({ table: old, 'A-B': old }, { v: 3 });
    assert.deepEqual(readStore().builds, { a1: old, 'A-B': old });
    save({ a1: newer, table: old, 'A-B': old }, { v: 3 });
    assert.deepEqual(readStore().builds, { a1: newer, 'A-B': old });
  } finally { installProjectLinks([]); }
});

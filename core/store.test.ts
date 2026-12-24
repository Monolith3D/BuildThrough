// How far a reader has come: kept for one configuration, one guide and one revision of it, and asked about before it is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as unknown as Location;
const kept = new Map<string, string>();
globalThis.localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } as unknown as Storage;
const { setPartners } = await import('./build-projects.js');
const { must } = await import('./checked.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { BUNDLE_VERSION, PROG_KEY } = await import('./progress-constants.js');
const { installProjectLinks } = await import('./project-links.js');
const { setConfiguration } = await import('./state-configuration.js');
const { loadedProject } = await import('./state-doubles.support.ts');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { setMatrix } = await import('./state-matrix.js');
const { PLAYER_STATE, setPlayer } = await import('./state-player.js');
const { setProject } = await import('./state-project.js');
const { liveGroups, progForBuild, progressForCode, progressSwitchImpact, readStore, recordReach, resumeFrom, switchProgressToCurrentBuild } = await import('./store.js');
const { cfgCode } = await import('./util.js');

type Stages = Record<string, [pages: number, parts: string]>;
const guideWith = (stages: Stages, rev = 0) => guideOf(Object.entries(stages).flatMap(([stage, [count, parts]]) => Array.from({ length: count }, (_, i) => ({ stage, id: `${stage}_${i}`, opens: [`${parts}:${i ? i - 1 : 'base'}`], shows: [`${parts}:${i}`] }))), { rev });
const save = (builds: object, more: object = { v: 2 }) => { kept.set(PROG_KEY, JSON.stringify({ ...more, builds })); };
const group = (n: number | null, r: number, fp?: string) => ({ n, r, ...(fp !== undefined && { fp }) }), build = (groups: object, ts = 10) => ({ tot: 3, ts, groups });
/** Opens the build ALPHA-FAST with these stages and what was saved before. */
function open(stages: Stages, saved: object = {}): void {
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
  assert.deepEqual(progressSwitchImpact(), { keys: ['beta-slow'], total: 3, groups: ['Frame', 'Z joint', 'Removed'] });
  switchProgressToCurrentBuild();
  assert.deepEqual([readStore().builds, progForBuild().groups, progressSwitchImpact()], [{}, {}, NOTHING]);
  for (const saved of [group(null, -1), group(2, 1, markOf({ Frame: [2, 'printed'] }))]) {
    open({ Frame: [2, 'matte'] }, { 'beta-slow': build({ Frame: saved }) });
    assert.deepEqual(progressSwitchImpact(), { keys: ['beta-slow'], total: 1, groups: ['Frame'] }, 'also an old record, and a stage with other parts');
    switchProgressToCurrentBuild();
    assert.deepEqual(readStore().builds, {});
  }
});

test('the build a reader is on keeps its place, and a stage starts again when it changes', () => {
  const now = markOf({ Frame: [2, 'a'], Panel: [2, 'b'] });
  assert.equal(markOf({ Frame: [2, 'a'], Panel: [3, 'c'] }), now, 'another stage may change');
  assert.ok([markOf({ Frame: [3, 'a'], Panel: [2, 'b'] }), markOf({ Frame: [2, 'd'], Panel: [2, 'b'] })].every(mark => mark !== now), 'a page more, or other parts');
  open({ Frame: [2, 'd'] }, { 'ALPHA-FAST': build({ Frame: group(2, 1, now) }) });
  assert.deepEqual(progForBuild().groups, {});
  open({ Frame: [3, 'frame'] }, { 'ALPHA-FAST': build({ Frame: group(null, -1) }) });
  assert.deepEqual([progForBuild().groups, progressSwitchImpact()], [{ Frame: { n: 3, r: 2, fp: must(liveGroups()['Frame'], 'Frame').fp } }, NOTHING], 'an old record counts for the stage as it is');
});

test('only pages of the build count, and the next one to play is one of them', () => {
  openTestGuide(guideOf([{ stage: 'Core', id: 'core_1', shows: ['keep'] }, { stage: 'Core', id: 'core_2', opens: ['keep'], shows: ['keep', 'drop'] }, { stage: 'Other', id: 'other_1', shows: ['drop'] }]), key => key === 'keep');
  assert.deepEqual(Object.entries(liveGroups()).map(([stage, { n }]) => [stage, n]), [['Core', 1]]);
  assert.equal(liveGroups(), liveGroups(), 'an open guide is read once');
  open({ Assembly: [8, 'assembly'] });
  play([0, 1, 2, 5], 2);
  const { n, r } = must(readStore().builds['ALPHA-FAST']?.groups['Assembly'], 'the stage');
  assert.deepEqual([n, r, resumeFrom('Assembly', 0, 7, PLAYER_STATE.builderPlaySteps)], [4, 2, 5]);
});

test('a place in an older version of the guide does not count, and is not thrown away by reading it', () => {
  const saved = { v: 3, stamp: { rev: 32, bundle: BUNDLE_VERSION } }, builds = { 'alpha-slow': build({ Frame: group(2, 1) }) };
  open({});
  save(builds, saved);
  setGuide('GUIDE', guideWith({}, 32));
  assert.deepEqual([progressForCode('alpha-slow'), progressSwitchImpact().total], [true, 1]);
  setGuide('GUIDE', guideWith({}, 33));
  assert.equal(progressForCode('alpha-slow'), false);
  assert.deepEqual(JSON.parse(must(kept.get(PROG_KEY), 'the record')), { ...saved, builds });
});

test('projects without choices have the same code and still their own places', () => {
  open({ Assembly: [4, 'assembly'] });
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [] });
  setConfiguration('treeCfg', {});
  setProject('dsKey', 'first');
  play([0, 1, 2, 3], 2);
  assert.deepEqual([cfgCode(), Object.keys(readStore().builds), progForBuild().groups['Assembly']?.r], ['ALL', ['first'], 2]);
  setProject('dsKey', 'second');
  assert.deepEqual(progForBuild().groups, {});
  setProject('dsKey', null);
});

test('in a build of two projects each guide has its place, and another configuration ends both', () => {
  const guides = { desk: guideWith({ Assembly: [4, 'desk'] }, 3), lamp: guideWith({ Assembly: [6, 'lamp'] }, 9) }, matrix = { version: 1, sections: [], axes: [{ id: 'size', label: 'Size', values: ['S', 'L'].map(code => ({ code, label: code })) }], rows: [] };
  const show = (project: 'desk' | 'lamp') => { setProject('projKey', project); setProject('dsKey', project); openTestGuide(guides[project]); }, both = ['desk', 'lamp'] as const, reached = () => progForBuild().groups['Assembly']?.r;
  open({});
  setMatrix('MAT', { ...matrix, axes: [], combination: { members: both.map(id => ({ id, label: id, matrix })), field: name => name } });
  setPartners(both.map(id => loadedProject(id, { guide: guides[id] })));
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
  setPartners([]);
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

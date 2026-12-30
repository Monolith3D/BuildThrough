// How far a reader has come: kept on the device for one configuration of each project, stage by stage, and asked about before it is lost.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Guide, GuidePage, Quat } from './guide.js';
import type { SizeTable } from './size-recipe.js';

globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as unknown as Location;
const kept = new Map<string, string>();
globalThis.localStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value); }, removeItem: (key: string) => { kept.delete(key); } } as unknown as Storage;
const { must } = await import('./checked.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { BuildGuide } = await import('./guide.js');
const { keepPlace, lastPlace } = await import('./builder-route.js');
const { PROG_KEY } = await import('./progress-constants.js');
const { installProjectLinks } = await import('./project-links.js');
const { setConfiguration } = await import('./state-configuration.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { setMatrix } = await import('./state-matrix.js');
const { PLAYER_STATE, setPlayer } = await import('./state-player.js');
const { setProject } = await import('./state-project.js');
const { liveGroups, persistReconcile, progForBuild, progressForCode, progressSwitchImpact, readStore, recordReach, resumeFrom, switchProgressToCurrentBuild } = await import('./store.js');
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

test('returning through a project link counts the rest of the stage without a builder query', () => {
  const previous = globalThis.location, doc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const steps = [0, 1, 2, 3], entry = new URL('https://example.org/#gantry');
  try {
    open({ Assembly: [4, 'assembly'] });
    play(steps, 1);
    keepPlace(new URL('https://example.org/?builder=1#gantry/ALPHA-FAST/assembly/2'));
    const resumed = new URL(must(lastPlace(entry), 'the saved stage'));
    assert.equal(resumed.href, 'https://example.org/#gantry/ALPHA-FAST/assembly/2');
    globalThis.location = resumed as unknown as Location;
    const dataset = { builderBundle: 'invalid' };
    Object.defineProperty(globalThis, 'document', { configurable: true, value: { documentElement: { dataset } } });
    play(steps, 2);
    assert.equal(resumeFrom('Assembly', 0, 3), 1, 'an unmarked preview leaves the saved step alone');
    dataset.builderBundle = 'a'.repeat(64);
    play(steps, 2);
    assert.equal(resumeFrom('Assembly', 0, 3), 2);
    play(steps, 3);
    assert.equal(progForBuild().groups['Assembly']?.r, 3);
  } finally {
    globalThis.location = previous;
    if (doc) Object.defineProperty(globalThis, 'document', doc);
    else Reflect.deleteProperty(globalThis, 'document');
    kept.clear();
  }
});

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

test('a stage changes with what its pages say and do, not with what stands around, the camera or the pace', () => {
  const turned = [[0, 0, 0, 1], [0, 0, 1, 0]] as [Quat, Quat], tables = (x: number): [SizeTable, SizeTable, SizeTable] => [[x], [0], [0]].map(values => ({ dims: [], values })) as unknown as [SizeTable, SizeTable, SizeTable];
  const mark = (edit: (page: GuidePage, guide: Guide) => void = () => undefined): string => {
    const guide = guideOf([{ stage: 'Frame', id: 'f1', title: 'Mount it', opens: ['occ|frame', 'belt|1'], shows: ['occ|frame', 'belt|1', 'occ|a', 'occ|b', 'tmpdup|c1'], moving: ['occ|a', 'occ|b'] }]), page = guide.pages[0] as GuidePage, own = page.moving, belt = guide.parts.indexOf('belt|1');
    Object.assign(guide, { sizes: { grid: {}, shifts: [tables(1), tables(2)] }, copies: [{ id: 'c1', of: own, page: 0, copies: 2, offset: [0, 10, 0], by: [[0, null]], standsFor: page.shows }], drawn: [{ key: 'belt|1', id: '1', kind: 'belt', descriptor: 'loose.json', initialState: 'loose' }] });
    Object.assign(page, { order: [own], marks: [{ id: 'm', of: own, faces: [{ target: 'occ|a', faces: [1, 2] }] }], drawn: [[belt, 'loose', 'tight']], lay: [{ of: own, at: [0, 0, 20], by: 0 }],
      moves: [{ of: own, start: 0, ms: 500, from: [0, 0, 20], to: [0, 0, 0], by: [0, null, null, null] }, { of: own, start: 500, ms: 500, turn: turned, about: { at: [1, 0, 0], on: belt }, how: { screw: true, thread: { pitchMm: 0.5, travelMm: 6 } } }] });
    edit(page, guide);
    setGuide('GUIDE', guide);
    setGuide('OPEN', new BuildGuide(guide, { config: {}, size: { bed: 250 }, has: () => true }));
    return must(liveGroups()['Frame'], 'the stage').fp;
  }, now = mark(), move = ({ moves }: GuidePage, at: number) => must(moves?.[at], 'move ' + at), lay = (page: GuidePage) => must(page.lay?.[0], 'the lay'), copy = (guide: Guide) => must(guide.copies[0], 'the copy');
  const counts: Record<string, Parameters<typeof mark>[0]> = {
    'its title': page => { page.title = 'Screw it on'; }, 'its text': page => { page.text = 'From below.'; }, 'that it follows the page before': page => { page.follows = true; },
    'its parts': (page, guide) => { page.acts = guide.lists.push([0]) - 1; }, 'another part with the same number': (_page, guide) => { guide.parts[guide.parts.indexOf('occ|a')] = 'occ|a2'; }, 'the order of its pieces': (page, guide) => { page.order = [guide.lists.push([2]) - 1, guide.lists.push([3]) - 1]; },
    'where a piece ends': page => { move(page, 0).to = [0, 0, 5]; }, 'where it comes from at this size': page => { move(page, 0).by = [1, null, null, null]; }, 'what it turns about': page => { move(page, 1).about = { at: [2, 0, 0] }; }, 'its thread': page => { move(page, 1).how = { screw: true, thread: { pitchMm: 0.7, travelMm: 6 } }; },
    'where it waits': page => { lay(page).at = [0, 0, 30]; }, 'where it waits at this size': page => { lay(page).by = 1; }, 'the faces it points at': page => { page.marks = [{ id: 'm', of: page.moving, faces: [{ target: 'occ|a', faces: [1] }] }]; },
    'how many lie beside it': (_page, guide) => { copy(guide).copies = 3; }, 'where they lie': (_page, guide) => { copy(guide).lay = [{ of: copy(guide).of, at: [0, 0, 30] }]; }, 'where they lie at this size': (_page, guide) => { copy(guide).by = [[1, null]]; }, 'what they stand for': (_page, guide) => { copy(guide).standsFor = guide.lists.push([0]) - 1; },
    'the state of a belt': page => { page.drawn = [[1, 'loose', 'open']]; }, 'the shape of a belt': (_page, guide) => { must(guide.drawn[0], 'the belt').descriptor = 'other.json'; },
  };
  for (const [what, edit] of Object.entries(counts)) assert.notEqual(mark(edit), now, what);
  const around: typeof counts = {
    'the camera': page => { Object.assign(page, { view: { r: [0, 0, 0, 1] }, focus: page.moving, keyed: true, rests: 'top', cover: {}, tile: true }); }, 'the pace': page => { Object.assign(page, { ms: 900, lead: 0 }); Object.assign(move(page, 1), { start: 200, ms: 300 }); },
    'a part more that only stands there': (page, guide) => { page.shows = guide.lists.push([...must(guide.lists[page.shows], 'the parts'), guide.parts.push('occ|wall') - 1]) - 1; }, 'a belt that only hangs there': (page, guide) => { page.drawn?.push([guide.parts.push('belt|2') - 1, 'tight', 'tight']); },
    'another numbering of everything': (page, guide) => {
      const { parts, lists, sizes, stages, pages } = guide, next = (at: number | null | undefined) => (at ?? 0) + 1, before = { id: 'f0', stage: 0, title: '', ms: 500, lead: 0, shows: 0, moving: 0 };
      parts.unshift('occ|new');
      lists.splice(0, lists.length, [0], ...lists.map(list => list.map(next)));
      sizes?.shifts.unshift(tables(9));
      stages.unshift({ id: 'first', label: 'First' });
      Object.assign(page, { stage: 1, opens: next(page.opens), shows: next(page.shows), moving: next(page.moving), order: page.order?.map(next), marks: page.marks?.map(one => ({ ...one, of: next(one.of) })), drawn: [[2, 'loose', 'tight']], lay: page.lay?.map(one => ({ ...one, of: next(one.of), by: next(one.by) })) });
      Object.assign(move(page, 0), { of: next(move(page, 0).of), by: [1, null, null, null] });
      Object.assign(move(page, 1), { of: next(move(page, 1).of), about: { at: [1, 0, 0], on: 2 } });
      Object.assign(copy(guide), { of: next(copy(guide).of), standsFor: next(copy(guide).standsFor), page: 1, by: [[1, null]] });
      pages.unshift(before);
    },
  };
  for (const [what, edit] of Object.entries(around)) assert.equal(mark(edit), now, what);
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

const height = { id: 'build_z', min: 250, max: 350, step: 50, default: 300 };
const byHeight = { version: 1, sections: [], axes: [], rows: [], dimensions: [height] };

test('a size-only build resumes migrated progress and warns only about another size', () => {
  open({ Assembly: [3, 'assembly'] }, { 'ALL-250': build({ Assembly: group(3, 1) }) });
  setMatrix('MAT', byHeight);
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', { build_z: 250 });
  assert.equal(progForBuild().groups['Assembly']?.r, 1);
  assert.deepEqual(progressSwitchImpact(), NOTHING);
  setConfiguration('cfgSize', { build_z: 300 });
  assert.deepEqual(progressSwitchImpact(), { keys: ['ALL-250'], total: 1, groups: ['Assembly'] });
  assert.equal(progressForCode('ALL-250'), true);
});

test('each size keeps its place under the build code once configuration is ready', () => {
  open({ Assembly: [3, 'assembly'] });
  setProject('projKey', 'adjustable');
  setMatrix('MAT', byHeight);
  setConfiguration('treeCfg', undefined as never);
  play([0, 1, 2], 2);
  assert.deepEqual(readStore().builds, {});
  setConfiguration('treeCfg', {});
  assert.equal(cfgCode(), 'ALL-300', 'without a chosen size the default applies');
  for (const [step, size] of [250, 300, 350].entries()) {
    setConfiguration('cfgSize', { build_z: size });
    play([0, 1, 2], step);
  }
  const reached = Object.entries(readStore().builds).map(([code, saved]) => [code, saved.groups['Assembly']?.r]);
  assert.deepEqual(reached, [['ALL-250', 0], ['ALL-300', 1], ['ALL-350', 2]]);
  switchProgressToCurrentBuild();
  assert.deepEqual(Object.keys(readStore().builds), ['ALL-350']);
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

for (const width of [200, 300]) test(`a stage saved at ${width} mm keeps its place when the partner guide is open`, async () => {
  const { everyAlignment, only, openBuild } = await import('./build-scene.support.ts');
  const { currentBuild } = await import('./build-projects.js');
  const { guideOfPartner, openGuideOfBuild } = await import('./open-guide.js');
  const world = only(everyAlignment(width), 'chassis', 'clips'), still = { dims: [], values: [0] };
  const guide = guideOf([{ stage: 'Assembly', id: 'mount', shows: ['occ|left'] }], {
    sizes: { grid: { width: [200, 300] }, shifts: [[{ dims: ['width'], values: [0, 100] }, still, still]] },
  });
  const page = must(guide.pages[0], 'mount');
  page.lay = [{ of: page.moving, at: [0, 0, 10], by: 0 }];
  openBuild('clips', world);
  setGuide('GUIDE', guide);
  openGuideOfBuild();
  assert.deepEqual(GUIDE_STATE.OPEN?.shift(0), [width - 200, 0, 0]);
  play([0], 0);
  const saved = progForBuild().groups['Assembly'];
  assert.equal(saved?.r, 0);
  const clips = openBuild('chassis', world)('clips');
  const open = guideOfPartner(currentBuild(), { ...clips, guide });
  assert.deepEqual(progForBuild({ project: clips.id, open }).groups['Assembly'], saved);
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

test('reordering parts in a group or changing another build keeps saved progress while active changes restart the stage', () => {
  const buildGuide = (opts: {
    group?: string[];
    otherMove?: { name?: string; owner?: string; to?: [number, number, number] };
    ownMove?: { name?: string; owner?: string; to?: [number, number, number]; turn?: [Quat, Quat] };
    swapMoves?: boolean;
    swapSteps?: boolean;
    swapOrder?: boolean;
    title?: string;
    otherPart?: string;
  } = {}) => {
    const groupParts = opts.group ?? ['occ|b', 'occ|a'], otherPart = opts.otherPart ?? 'occ|other_1';
    const guide = guideOf([
      { stage: 'Assembly', id: 's1', title: opts.title ?? 'Fit clamps', opens: ['occ|frame'], shows: ['occ|frame', ...groupParts, 'occ|c', otherPart], moving: [...groupParts, otherPart] },
      { stage: 'Assembly', id: 's2', title: 'Tighten screws', opens: ['occ|frame', ...groupParts], shows: ['occ|frame', ...groupParts, 'occ|c'], moving: ['occ|c'] },
    ]);
    const p1 = guide.pages[0] as GuidePage, idx = (key: string) => guide.parts.indexOf(key);
    const listOf = (keys: string[]) => guide.lists.push(keys.map(idx)) - 1;
    const ownA = listOf(groupParts), ownC = listOf(['occ|c']), other = listOf([otherPart]);
    const moveA = { of: ownA, start: 0, ms: 500, from: [0, 0, 20] as [number, number, number], to: opts.ownMove?.to ?? [0, 0, 0], ...(opts.ownMove?.turn ? { turn: opts.ownMove.turn } : {}), ...(opts.ownMove?.name ? { name: opts.ownMove.name } : {}), ...(opts.ownMove?.owner ? { owner: opts.ownMove.owner } : {}) };
    const moveC = { of: ownC, start: 500, ms: 500, from: [0, 10, 0] as [number, number, number], to: [0, 0, 0] as [number, number, number] };
    const moveOther = { of: other, start: 0, ms: 500, from: [0, 0, 10] as [number, number, number], to: opts.otherMove?.to ?? [0, 0, 0], ...(opts.otherMove?.name ? { name: opts.otherMove.name } : {}), ...(opts.otherMove?.owner ? { owner: opts.otherMove.owner } : {}) };
    p1.moves = opts.swapMoves ? [moveC, moveA, moveOther] : [moveA, moveC, moveOther];
    p1.lay = [{ of: ownA, at: [0, 0, 20] }, { of: other, at: [0, 0, 10] }];
    p1.order = opts.swapOrder ? [ownC, ownA, other] : [ownA, ownC, other];
    if (opts.swapSteps) guide.pages.reverse();
    return guide;
  };
  const openFor = (guide: Guide, has: (key: string) => boolean) => {
    setGuide('GUIDE', guide);
    setGuide('OPEN', new BuildGuide(guide, { config: {}, has }));
  };
  const activeOnly = (key: string) => !key.startsWith('occ|other_');
  const otherOnly = (key: string) => key === 'occ|frame' || key === 'occ|c' || key.startsWith('occ|other_');
  open({});
  const base = buildGuide();
  openFor(base, activeOnly);
  const baseFp = must(liveGroups()['Assembly'], 'Assembly').fp;
  play([0, 1], 0);
  assert.equal(progForBuild().groups['Assembly']?.r, 0);

  for (const [why, next] of [
    ['part IDs reordered within a group', buildGuide({ group: ['occ|a', 'occ|b'] })],
    ['unused move name and owner changed for another build', buildGuide({ otherMove: { name: 'Prepared joint', owner: 'i0', to: [0, 0, 5] } })],
    ['unused part renamed for another build', buildGuide({ otherPart: 'occ|other_2', otherMove: { name: 'Alt', owner: 'i1' } })],
  ] as const) {
    openFor(next, activeOnly);
    assert.equal(must(liveGroups()['Assembly'], why).fp, baseFp, why);
    assert.equal(progForBuild().groups['Assembly']?.r, 0, why + ' keeps saved progress');
  }

  openFor(base, otherOnly);
  const otherBaseFp = must(liveGroups()['Assembly'], 'other build').fp;
  openFor(buildGuide({ otherMove: { name: 'Prepared joint', owner: 'i0' } }), otherOnly);
  assert.notEqual(must(liveGroups()['Assembly'], 'other build').fp, otherBaseFp, 'the build that actually uses that move still restarts');

  for (const [why, next] of [
    ['active move endpoint changed', buildGuide({ ownMove: { to: [0, 0, 4] } })],
    ['active move orientation changed', buildGuide({ ownMove: { turn: [[0, 0, 0, 1], [0, 0, 1, 0]] } })],
    ['active move name changed', buildGuide({ ownMove: { name: 'Subassembly' } })],
    ['active movement order swapped', buildGuide({ swapMoves: true })],
    ['step order swapped', buildGuide({ swapSteps: true })],
    ['active order groups swapped', buildGuide({ swapOrder: true })],
    ['step title changed', buildGuide({ title: 'Clamp belt' })],
  ] as const) {
    openFor(next, activeOnly);
    assert.notEqual(must(liveGroups()['Assembly'], why).fp, baseFp, why);
    assert.deepEqual(progForBuild().groups, {}, why + ' restarts the stage');
  }
});

test('existing saved positions written before the stable fingerprint stay intact and upgrade cleanly', () => {
  const mix = (h: number, n: number) => Math.imul(h ^ n, 16777619), hash = (raw: string) => {
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) h = mix(h, raw.charCodeAt(i));
    return h >>> 0;
  };
  const oldGuide = guideOf([
    { stage: 'Assembly', id: 'a1', title: 'Mount', opens: ['occ|base'], shows: ['occ|base', 'occ|b', 'occ|a'], moving: ['occ|b', 'occ|a'] },
    { stage: 'Assembly', id: 'a2', title: 'Check', opens: ['occ|base', 'occ|b', 'occ|a'], shows: ['occ|base', 'occ|b', 'occ|a', 'occ|c'], moving: ['occ|c'] },
  ]);
  const parts = oldGuide.parts.map(part => hash(JSON.stringify([part, undefined])));
  const lists = oldGuide.lists.map(list => {
    const ids: number[] = [];
    for (const n of list) if (n >= 0) ids.push(n); else for (let m = -n, at = ids[ids.length - 1] as number; m > 0; m--) ids.push(++at);
    return ids.reduce((h, at) => mix(h, parts[at] ?? 0), 2166136261);
  });
  const skip = new Set(['stage', 'page', 'opens', 'shows', 'lead', 'start', 'ms', 'ease', 'view', 'focus', 'keyed', 'rests', 'tile', 'cover', 'approved']);
  const sigs = oldGuide.pages.map(page => JSON.stringify({ drawn: [], ...page, copies: [] }, (k, v: unknown) => skip.has(k) ? undefined : k === 'moving' ? lists[v as number] : v));
  const legacyFp = sigs.length + ':' + hash(sigs.join('~')).toString(36);

  open({});
  setGuide('GUIDE', oldGuide);
  setGuide('OPEN', new BuildGuide(oldGuide, { config: {}, has: () => true }));
  const newFp = must(liveGroups()['Assembly'], 'Assembly').fp;
  assert.notEqual(legacyFp, newFp, 'unsorted part list changes the fingerprint format');

  save({ 'ALPHA-FAST': build({ Assembly: group(2, 1, legacyFp) }) });
  assert.equal(progForBuild().groups['Assembly']?.r, 1, 'pre-fix saved position is preserved');
  assert.equal(progForBuild().groups['Assembly']?.fp, newFp, 'reconcile upgrades the stored fingerprint');
  persistReconcile();
  assert.equal(readStore().builds['ALPHA-FAST']?.groups['Assembly']?.fp, newFp);

  const reordered = guideOf([
    { stage: 'Assembly', id: 'a1', title: 'Mount', opens: ['occ|base'], shows: ['occ|base', 'occ|a', 'occ|b'], moving: ['occ|a', 'occ|b'] },
    { stage: 'Assembly', id: 'a2', title: 'Check', opens: ['occ|base', 'occ|a', 'occ|b'], shows: ['occ|base', 'occ|a', 'occ|b', 'occ|c'], moving: ['occ|c'] },
  ]);
  setGuide('GUIDE', reordered);
  setGuide('OPEN', new BuildGuide(reordered, { config: {}, has: () => true }));
  assert.equal(progForBuild().groups['Assembly']?.r, 1, 'upgraded position survives part-order change');

  const changed = guideOf([
    { stage: 'Assembly', id: 'a1', title: 'Mount differently', opens: ['occ|base'], shows: ['occ|base', 'occ|b', 'occ|a'], moving: ['occ|b', 'occ|a'] },
    { stage: 'Assembly', id: 'a2', title: 'Check', opens: ['occ|base', 'occ|b', 'occ|a'], shows: ['occ|base', 'occ|b', 'occ|a', 'occ|c'], moving: ['occ|c'] },
  ]);
  save({ 'ALPHA-FAST': build({ Assembly: group(2, 1, legacyFp) }) });
  setGuide('GUIDE', changed);
  setGuide('OPEN', new BuildGuide(changed, { config: {}, has: () => true }));
  assert.deepEqual(progForBuild().groups, {}, 'pre-fix saved position still restarts when the stage actually changed');
});

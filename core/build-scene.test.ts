import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const { arrangePages, pageContext, placementProblems, showPartners, stageRevision } = await import('./build-scene.js');
const { registerSizingEngine, setSizingDocument } = await import('./configure-sizing.js');
const { fitSamples } = await import('./consumer-fit.js');
const { setDimensionSurfaceGate } = await import('./dimensions.js');
const { registerSceneGenerator } = await import('./project-plugins.js');
const { ST } = await import('./state.js');
const { setGuide } = await import('./state-guide.js');
const { boxPart, configure, drawnFrom, everyAlignment, middleOf, only, openBuild, openRegistry, partOf, parts, tree } = await import('./build-scene.support.ts');
const { must } = await import('./checked.js');
import type { SizingDocument } from './configure-sizing.js';
import type { PairMatrix } from './pairs.js';
import type { Side } from './build-scene.support.ts';

test('a build looks the same whichever of its guides is open, at every size', () => {
  for (const [size, corner] of [[200, 100], [300, 150]] as const) {
    const world = everyAlignment(size);
    const seen = Object.keys(world.sides).map(guide => {
      openBuild(guide, world);
      configure();
      assert.deepEqual(placementProblems(), [], guide);
      if (guide === 'chassis') assert.deepEqual(parts().map(mesh => [mesh.userData.partKey, ...middleOf(mesh)].join(' ')).sort(), [
        `occ|left ${String(-corner)} -140 10`, `occ|pad ${String(-corner - 10)} -45 -15`, `occ|pad ${String(corner + 10)} 45 -15`, 'occ|panel 0 63 40', 'occ|plate 0 0 5', `occ|right ${String(corner)} -140 10`,
      ]);
      return drawnFrom('plate');
    });
    for (const drawn of seen) assert.deepEqual(drawn, seen[0]);
  }
});

test('a project that finds no place is left out and named', () => {
  const told = (guide: string) => {
    const at = openBuild(guide, { ...only(everyAlignment(200), 'chassis', 'clips'), pairs: [{ projects: ['chassis', 'clips'], rows: [], align: [{ project: 'clips', datum: { occurrences: ['plate'], min: [-50, 0, 0], max: [50, 200, 10], span: 'x' } }] }] });
    configure();
    return [placementProblems(), at(guide === 'clips' ? 'chassis' : 'clips').cell?.visible];
  };
  assert.deepEqual(told('chassis'), [['clips: The matching parts differ in size.'], false]);
  assert.deepEqual(told('clips'), [['clips: The matching parts differ in size.'], false], 'the open project stays, whichever of the two has the rule');
});

test('a scene generator draws into its own project, from its own choices', () => {
  const calls: string[] = [];
  registerSceneGenerator({
    id: 'posts', phase: 'before-contributors', applies: ds => ds?.generated === 'chassis', load: () => Promise.resolve(), dispose() {},
    sync({ cell, config, registry, registries, guide }) {
      calls.push([config.family, registries.length, guide ? 'own guide' : 'no guide'].join(' '));
      if (registry.has('occ|post')) return { registryChanged: false };
      const post = boxPart('post', [[0, 0, 0], [10, 10, 100]]);
      cell.add(post);
      registry.set('occ|post', { meshes: [post], name: 'Post', comp: 'post' });
      return { registryChanged: true };
    },
  });
  const world = only(everyAlignment(200), 'chassis', 'shell');
  const at = openBuild('shell', world);
  configure();
  assert.deepEqual([at('chassis').registry.has('occ|post'), openRegistry().has('occ|post')], [true, false]);
  assert.deepEqual(middleOf(partOf(at('chassis'), 'post')), [5, -55, 30], 'and the part stands where its project stands');
  openBuild('chassis', world);
  assert.deepEqual([...new Set(calls)], ['B 2 no guide', 'B 2 own guide'], 'only the open guide divides what is drawn');
});

const lamp: Side = { matrix: tree({ glow: ['G'] }, ['bulb']), boxes: { bulb: [[0, 0, 90], [5, 5, 95]] } };
const rail: Side = {
  matrix: tree({ kind: ['K'] }, ['beam', 'cap', 'old'], { dimensions: ['build_x', 'build_y'].map(id => ({ id, label: id, min: 100, max: 200, step: 50, default: 100, surface: 'builder.configure-sizing' })) }),
  boxes: { beam: [[-50, 100, 0], [50, 120, 20]], cap: [[-5, 130, 0], [5, 140, 5]], old: [[0, 100, 60], [5, 105, 65]] },
};
const slider: Side = { matrix: tree({ opt: ['O'] }, ['left', 'right', 'dummy']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]], dummy: [[45, 30, 0], [50, 35, 5]] } };
const out = (project: string, occurrence: string) => ({ target: { project, occurrences: [occurrence] }, cells: { pair: { both: 'out' as const } } });
const beside: PairMatrix = {
  projects: ['rail', 'slider'], rows: [out('rail', 'old'), out('slider', 'dummy')], assemble: [{ project: 'slider', partner: 'rail' }],
  align: [{ project: 'slider', datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' } }],
};
setDimensionSurfaceGate({ available: () => true, offered: () => true });
const railSizes = { schema: 1, baselineMm: 100, containers: {}, parts: {}, belts: {} } as unknown as SizingDocument;
const stretchBeam = () => registerSizingEngine({
  plan(_doc, { x }, { registry }) {
    const beam = must(registry.get('occ|beam')?.meshes[0], 'beam');
    return { errors: [], write() { beam.scale.x = x / 100; return String(x); }, undo() { beam.scale.x = 1; } };
  },
  beltLengths() { throw new Error('no belt'); },
});
const seenOn = (at: ReturnType<typeof openBuild>, page: string) => {
  arrangePages();
  showPartners(pageContext(key => key === 'occ|' + page));
  return parts().map(mesh => String(mesh.userData.partKey).slice(4)).filter(id => !at('slider').registry.has('occ|' + id));
};

test('a guide shows its partner only on the pages with the part it stands in for, and every other project always', () => {
  const at = openBuild('slider', { sides: { lamp, rail, slider }, pairs: [beside, { projects: ['lamp', 'slider'], rows: [out('slider', 'left')] }] });
  assert.deepEqual(seenOn(at, 'dummy'), ['bulb', 'beam', 'cap']);
  assert.deepEqual(seenOn(at, 'right'), ['bulb']);
  assert.deepEqual(seenOn(at, 'left'), ['bulb'], 'a part another project replaces does not bring the partner in');
  assert.deepEqual([...pageContext(() => true).replaced], ['occ|dummy']);
});

test('on the pages a partner leaves out the parts the guide draws itself, in Configure it shows them', () => {
  const at = openBuild('slider', { sides: { rail: { ...rail, drawnByGuide: new Set(['cap']) }, slider }, pairs: [beside] });
  assert.deepEqual(seenOn(at, 'dummy'), ['beam']);
  configure();
  assert.deepEqual([partOf(at('rail'), 'beam').visible, partOf(at('rail'), 'cap').visible], [true, true]);
});

test('the camera frames the work and what is always in view, not the partner beside it', () => {
  openBuild('slider', { sides: { lamp, rail, slider }, pairs: [beside, { projects: ['lamp', 'slider'], rows: [] }] });
  arrangePages();
  showPartners(pageContext(() => true));
  assert.deepEqual(fitSamples().box.max.toArray(), [60, 20, 95]);
});

test('a project built later in the guide of another has no place on its pages', () => {
  const at = openBuild('rail', { sides: { rail, slider }, pairs: [beside] });
  arrangePages();
  showPartners(pageContext(() => true));
  assert.equal(at('slider').cell?.visible, false);
});

test('beside its partner a guide plays at the chosen size, and a tool goes along unless it spans both ends', () => {
  stretchBeam();
  setSizingDocument(railSizes);
  try {
    const at = openBuild('slider', { sides: { rail, slider }, pairs: [beside], size: { build_x: 200, build_y: 200 } });
    for (const [id, end] of [['jig', -50], ['ruler', 100]] as const) {
      const mesh = boxPart(id, [[-100, 0, 0], [end, 5, 5]]);
      must(at('slider').cell, 'cell').add(mesh);
      openRegistry().set('occ|' + id, { meshes: [mesh], name: id, narrationOnly: true });
    }
    setGuide('OPEN', { holds: () => true } as never);
    arrangePages();
    assert.deepEqual(['left', 'right', 'jig', 'ruler'].map(id => { const { seat, placedSeat } = partOf({ registry: openRegistry() }, id).userData; return placedSeat && placedSeat.x - must(seat, id).x; }), [-50, 50, -50, undefined]);
    assert.equal(pageContext(() => true).seated, true);
  } finally { registerSizingEngine(null); setSizingDocument(null); }
});

test('a partner turns with the work on the pages, and Configure puts it back', () => {
  const at = openBuild('slider', { sides: { rail, slider }, pairs: [beside] }), root = must(at('slider').cell, 'guide'), beam = partOf(at('rail'), 'beam');
  configure();
  assert.deepEqual(middleOf(beam), [0, 10, 10]);
  arrangePages();
  root.rotation.z = Math.PI / 2;
  assert.deepEqual(middleOf(beam), [-10, 0, 10]);
  configure();
  assert.equal(at('rail').cell?.parent, ST.spreadRoot);
});

test('without a rule for guides the other projects stand still while the work turns', () => {
  const at = openBuild('slider', { sides: { lamp, slider }, pairs: [{ projects: ['lamp', 'slider'], rows: [] }] }), bulb = partOf(at('lamp'), 'bulb');
  must(at('slider').cell, 'guide').rotation.z = Math.PI / 2;
  arrangePages();
  assert.deepEqual(middleOf(bulb), [3, 3, 93]);
});

test('the pages are arranged once, and again after a failure or when the sizing data changes', () => {
  setSizingDocument(railSizes);
  try {
    openBuild('slider', { sides: { rail, slider }, pairs: [beside], size: { build_x: 200, build_y: 200 } });
    registerSizingEngine({ plan() { throw new Error('no plan'); }, beltLengths() { throw new Error('no belt'); } });
    assert.throws(arrangePages, /no plan/);
    stretchBeam();
    const turns = [arrangePages, arrangePages, () => { setSizingDocument({ ...railSizes }); arrangePages(); }].map(turn => { turn(); return stageRevision(); });
    assert.deepEqual(turns.map(turn => turn - must(turns[0], 'first')), [0, 0, 1]);
  } finally { registerSizingEngine(null); setSizingDocument(null); }
});

test('a guide opened alone plays beside the fixed build of its partner, and Configure shows the project alone', () => {
  const at = openBuild('slider', { sides: { rail: { ...rail, fixed: { config: { kind: 'K' }, size: { build_x: 100, build_y: 100 } } }, slider }, pairs: [beside] });
  assert.deepEqual(seenOn(at, 'dummy'), ['beam', 'cap'], 'without the part the guide replaces');
  assert.deepEqual(middleOf(partOf(at('rail'), 'beam')), [0, 10, 10]);
  assert.deepEqual(middleOf(partOf(at('slider'), 'left')), [-50, 10, 10]);
  configure();
  assert.deepEqual(parts().map(mesh => mesh.userData.partKey), ['occ|left', 'occ|right', 'occ|dummy']);
});

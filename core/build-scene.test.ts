import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const { Vector3 } = await import('three');
const { geometryArrived, setBuildState } = await import('./boot.js');
const { arrangePages, pageContext, placementProblems, showPartners, stageRevision, standsOf } = await import('./build-scene.js');
const { buildSpecFromMatrix } = await import('./build-resolve.js');
const { currentBuild, setPartners } = await import('./build-projects.js');
const { registerSizingEngine, setSizingDocument } = await import('./configure-sizing.js');
const { fitSamples } = await import('./consumer-fit.js');
const { setDimensionSurfaceGate } = await import('./dimensions.js');
const { showPage } = await import('./page-player.js');
const { generatorPlugin, registerGeneratorPlugin, registerSceneGenerator } = await import('./project-plugins.js');
const { ST } = await import('./state.js');
const { GUIDE_STATE, setGuide } = await import('./state-guide.js');
const { setModel } = await import('./state-model.js');
const { defCfg } = await import('./config-resolve.js');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { guideOfPartner, openGuideOfBuild } = await import('./open-guide.js');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { beamSizing, boxPart, configure, drawnFrom, everyAlignment, middleOf, only, openBuild, openRegistry, partOf, parts, tree } = await import('./build-scene.support.ts');
const { must } = await import('./checked.js');
import type { SizingDocument } from './configure-sizing.js';
import type { PairMatrix } from './pairs.js';
import type { Side } from './build-scene.support.ts';

test('a build looks the same whichever of its guides is open, at every size', () => {
  for (const [size, corner] of [[200, 100], [300, 150]] as const) {
    const world = everyAlignment(size);
    const framed: string[] = [], seen = Object.keys(world.sides).map(guide => {
      openBuild(guide, world);
      configure();
      assert.deepEqual(placementProblems(), [], guide);
      if (guide === 'chassis') assert.deepEqual(parts().map(mesh => [mesh.userData.partKey, ...middleOf(mesh)].join(' ')).sort(), [
        `occ|left ${String(-corner)} -140 10`, `occ|pad ${String(-corner - 10)} -45 -15`, `occ|pad ${String(corner + 10)} 45 -15`, 'occ|panel 0 63 40', 'occ|plate 0 0 5', `occ|right ${String(corner)} -140 10`,
      ]);
      framed.push(fitSamples().box.getSize(new Vector3()).toArray().map(Math.round).sort((a, b) => a - b).join(' '));
      return drawnFrom('plate');
    });
    for (const drawn of seen) assert.deepEqual(drawn, seen[0]);
    assert.deepEqual(new Set(framed), new Set([framed[0]]), 'and the camera frames all of it');
  }
});

test('a guide has the same pages whether it is the open one or the one of another project', () => {
  const guide = guideOf([{ stage: 'Foot', id: 'pad', shows: ['occ|pad'] }, { stage: 'Foot', id: 'stand', shows: ['occ|stand'] }, { stage: 'Foot', id: 'tool', shows: ['occ|occ_narr_key_1'] }, { stage: 'Foot', id: 'jig', shows: ['occ|occ_narr_jig_1'] }]), world = everyAlignment(200), own = tree({ mount: ['M', 'N'] }, ['pad', 'stand']);
  world.sides.foot = { ...must(world.sides.foot, 'foot'), matrix: { ...own, rows: [...own.rows, { id: 'jig', name: 'Jig', section: 'all', cells: { mount: { N: 'need' } }, occurrences: ['asset|jig'] }] } };
  openBuild('foot', world);
  for (const id of ['key', 'jig']) openRegistry().set(`occ|occ_narr_${id}_1`, { meshes: [], name: id, occId: `occ_narr_${id}_1`, path: id, narrationOnly: true });
  setModel('BUILD', buildSpecFromMatrix(defCfg()));
  setGuide('GUIDE', guide);
  openGuideOfBuild();
  const open = GUIDE_STATE.OPEN?.pages.map(page => page.id);
  openBuild('chassis', world);
  const build = currentBuild(), foot = must(build.projects.find(({ id }) => id === 'foot'), 'foot');
  assert.deepEqual(open, ['pad', 'tool'], 'the stand is not on the path the foot is placed by, a tool needs no path, and the jig belongs to another choice');
  assert.deepEqual(guideOfPartner(build, { ...foot, guide })?.pages.map(page => page.id), open);
});

test('a project that finds no place is left out and named', () => {
  const told = (guide: string) => {
    const at = openBuild(guide, { ...only(everyAlignment(200), 'chassis', 'clips'), pairs: [{ projects: ['chassis', 'clips'], rows: [], align: [{ project: 'clips', datum: { occurrences: ['plate'], min: [-50, 0, 0], max: [50, 200, 10], span: 'x' } }] }] });
    configure();
    return [placementProblems(), at(guide === 'clips' ? 'chassis' : 'clips').cell?.visible, fitSamples().box.max.toArray()];
  };
  assert.deepEqual(told('chassis'), [['clips: The matching parts differ in size.'], false, [100, 50, 10]], 'and the camera frames what is drawn');
  assert.deepEqual(told('clips'), [['clips: The matching parts differ in size.'], false, [60, 20, 20]], 'the open project stays, whichever of the two has the rule');
});

test('a guide with a part across both ends is not pushed apart at all', () => {
  const { sides, ...world } = only(everyAlignment(200), 'chassis', 'clips'), clips = must(sides.clips, 'clips');
  const at = openBuild('clips', { ...world, sides: { ...sides, clips: { ...clips, matrix: tree({ opt: ['O'] }, ['left', 'rod']), boxes: { ...clips.boxes, rod: [[-60, 0, 0], [60, 20, 20]] } } } });
  configure();
  assert.deepEqual([middleOf(partOf(at('clips'), 'left')), placementProblems()], [[-50, 10, 10], ['clips: A part crosses both ends.']]);
});

test('a project that stands on one without a place is left out with it, and only the one at fault is named', () => {
  const { chassis, clips } = everyAlignment(200).sides, crossing: Side = { ...must(clips, 'clips'), matrix: tree({ opt: ['O'] }, ['left', 'rod']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], rod: [[-60, 0, 0], [60, 20, 20]] } };
  const knob: Side = { matrix: tree({ kind: ['K'] }, ['cap']), boxes: { cap: [[0, 0, 0], [5, 5, 5]] } }, world = {
    ...everyAlignment(200), sides: { chassis: must(chassis, 'chassis'), clips: crossing, knob },
    pairs: [everyAlignment(200).pairs[0] as PairMatrix, { projects: ['clips', 'knob'], rows: [], align: [{ project: 'knob', points: [{ at: [0, 0, 20] }] }] } as PairMatrix],
  };
  const told = (guide: string) => { const at = openBuild(guide, world); configure(); return [placementProblems(), [...standsOf(currentBuild()).lost].sort(), ...['chassis', 'clips', 'knob'].filter(id => id !== guide).map(id => at(id).cell?.visible)]; };
  for (const guide of ['chassis', 'clips', 'knob']) assert.deepEqual(told(guide), [['clips: A part crosses both ends.'], ['clips', 'knob'], false, false], guide);
  const around = { ...world, pairs: [...world.pairs, { projects: ['chassis', 'knob'], rows: [], align: [{ project: 'chassis', points: [{ at: [0, 0, 0] }] }] } as PairMatrix], sides: { ...world.sides, clips: must(clips, 'clips') } };
  openBuild('chassis', around);
  configure();
  assert.deepEqual(placementProblems(), ['clips: Circular alignment between projects.']);
});

test('a plugin that registers late still decides where the projects stand', () => {
  const chassis = must(generatorPlugin('chassis'), 'the plugin');
  try {
    registerGeneratorPlugin({ id: 'chassis' });
    openBuild('chassis', only(everyAlignment(200), 'chassis', 'shell'));
    assert.deepEqual(placementProblems(), ['shell: The matching outlines are unavailable.']);
  } finally { registerGeneratorPlugin(chassis); }
  assert.deepEqual(placementProblems(), []);
  setSizingDocument(railSizes);
  try {
    openBuild('slider', { sides: { rail, slider }, pairs: [beside], size: { build_x: 200, build_y: 200 } });
    const moved = () => [...standsOf(currentBuild()).stands.get('slider')?.span?.offsets ?? []];
    assert.deepEqual(moved(), []);
    registerSizingEngine(beamSizing);
    assert.deepEqual(moved(), [['left', -50], ['right', 50]]);
  } finally { registerSizingEngine(null); setSizingDocument(null); }
});

test('without pages a guide lies in its place as in Configure, however often it is drawn and whatever was drawn before', () => {
  const at = openBuild('clips', only(everyAlignment(300), 'chassis', 'clips')), left = partOf(at('clips'), 'left'), root = must(at('clips').cell, 'guide'), rest = left.quaternion.clone();
  configure();
  const inConfigure = middleOf(left);
  configure(false);
  left.position.x += 40;
  left.userData.baseQuat = rest;
  left.quaternion.set(0, 0, 1, 0);
  root.rotation.z = Math.PI / 2;
  for (const _ of [1, 2, 3]) {
    showPage(0, 1);
    assert.deepEqual([middleOf(left), left.quaternion.toArray(), root.quaternion.w], [inConfigure, rest.toArray(), 1]);
  }
});

test('a project finds its place when the part it stands on has arrived', () => {
  const at = openBuild('chassis', only(everyAlignment(200), 'chassis', 'clips')), shape = partOf(at('chassis'), 'plate').geometry, triangles = shape.getAttribute('position');
  shape.deleteAttribute('position');
  shape.boundingBox = null;
  geometryArrived();
  assert.deepEqual(placementProblems(), ['clips: The matching part has no geometry.']);
  assert.ok(fitSamples().pts.every(Number.isFinite), 'and the camera waits for it');
  shape.setAttribute('position', triangles);
  geometryArrived();
  assert.deepEqual(placementProblems(), []);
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
  setBuildState(buildSpecFromMatrix({ family: 'A' }));
  assert.equal(calls.at(-1), 'A 2 own guide', 'also for a build that is only shown');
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

test('on a guide page the camera frames the work, and in Configure all that is drawn', () => {
  const wide = () => Math.round(fitSamples().box.getSize(new Vector3()).x);
  openBuild('clips', everyAlignment(300));
  openTestGuide(guideOf([{ id: 'one', stage: 'Stage', shows: ['occ|left', 'occ|right'] }]));
  showPage(0, 1);
  assert.deepEqual(parts().map(mesh => mesh.userData.partKey).sort(), ['occ|left', 'occ|pad', 'occ|pad', 'occ|panel', 'occ|right']);
  assert.equal(wide(), 120);
  configure();
  assert.equal(wide(), 340);
});

test('a project built later in the guide of another has no place on its pages', () => {
  const at = openBuild('rail', { sides: { rail, slider }, pairs: [beside] });
  arrangePages();
  showPartners(pageContext(() => true));
  assert.equal(at('slider').cell?.visible, false);
});

test('beside its partner a guide plays at the chosen size, and a tool goes along unless it spans both ends', () => {
  registerSizingEngine(beamSizing);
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

test('without a partner this guide is built onto the other projects stand still while the work turns, also where a guide has no pages', () => {
  for (const [guide, sides, rules] of [['slider', { lamp, slider }, []], ['rail', { lamp, rail, slider }, [beside]]] as const) {
    const at = openBuild(guide, { sides, pairs: [...rules, { projects: ['lamp', guide], rows: [] }] }), bulb = partOf(at('lamp'), 'bulb');
    must(at(guide).cell, 'guide').rotation.z = Math.PI / 2;
    arrangePages();
    assert.deepEqual(middleOf(bulb), [3, 3, 93], guide);
    showPage(0, 1);
    assert.ok(parts().includes(bulb));
  }
});

test('on its pages a guide is neither copied nor pushed nor cut, whatever its pair says', () => {
  const { sides, ...world } = everyAlignment(200), kept = (guide: string, part: string) => {
    const at = openBuild(guide, { ...world, sides: { chassis: must(sides.chassis, 'chassis'), [guide]: must(sides[guide], guide) } }), { position, visible, userData } = partOf(at(guide), part), still = position.x;
    arrangePages();
    return [must(at(guide).cell, guide).children.length === at(guide).registry.size, position.x - still, partOf(at(guide), part).visible === visible, (userData.placedSeat?.x ?? still) - still];
  };
  assert.deepEqual(kept('foot', 'stand'), [true, 0, true, 0]);
  assert.deepEqual(kept('clips', 'left'), [true, 0, true, -50], 'it notes where the part would sit');
});

test('the pages are arranged once, and again after a failure or when the open guide, the sizing data, the tree or the partners change', () => {
  setSizingDocument(railSizes);
  try {
    openBuild('slider', { sides: { rail, slider }, pairs: [beside], size: { build_x: 200, build_y: 200 } });
    registerSizingEngine({ ...beamSizing, plan() { throw new Error('no plan'); } });
    assert.throws(arrangePages, /no plan/);
    registerSizingEngine(beamSizing);
    const turns = [() => undefined, () => undefined, () => setGuide('OPEN', { holds: () => false } as never), () => setSizingDocument({ ...railSizes }), () => setMatrix('MAT', { ...must(MATRIX_STATE.MAT, 'tree') }), () => setPartners([])].map(turn => { turn(); arrangePages(); return stageRevision(); });
    assert.deepEqual(turns.map((turn, i) => turn === turns[i - 1]), [false, true, false, false, false, false]);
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

test('a project that sizes itself is worked out again when geometry has arrived, and only then', () => {
  let planned = 0;
  registerSizingEngine({ ...beamSizing, plan(...asked) { planned++; return beamSizing.plan(...asked); } });
  setSizingDocument(railSizes);
  try {
    openBuild('rail', { sides: { rail }, pairs: [], size: { build_x: 200, build_y: 200 } });
    configure();
    configure();
    assert.equal(planned, 1);
    geometryArrived();
    configure();
    assert.equal(planned, 2);
  } finally { registerSizingEngine(null); setSizingDocument(null); }
});

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { geometryArrived, setBuildState } = await import('./boot.ts');
const { arrangePages, pageContext, showPartners, stageRevision, standsOf } = await import('./build-scene.ts');
const { buildSpecFromMatrix } = await import('./build-resolve.ts');
const { currentBuild, partnerOf, setPartners } = await import('./build-projects.ts');
const { fitSamples } = await import('./consumer-fit.ts');
const { showPage } = await import('./page-player.ts');
const { generatorPlugin, registerGeneratorPlugin, registerSceneGenerator } = await import('./project-plugins.ts');
const { registerSmartObjectDriver, syncSmartObjectRegistry } = await import('./smart-objects.ts');
const { ST } = await import('./state.ts');
const { setSettings } = await import('./state-settings.ts');
const { GUIDE_STATE, setGuide } = await import('./state-guide.ts');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.ts');
const { setModel } = await import('./state-model.ts');
const { defCfg } = await import('./config-resolve.ts');
const { guideOf, openTestGuide } = await import('./guide.support.ts');
const { guideOfPartner, openGuideOfBuild } = await import('./open-guide.ts');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.ts');
const { beamLength, beamSizer, beamSizes, boxPart, configure, drawnFrom, everyAlignment, middleOf, only, openBuild, openRegistry, partOf, parts, tree, unplaced } = await import('./build-scene.support.ts');
const { must } = await import('./checked.ts');
import type { Guide } from './guide.ts';
import type { PairMatrix } from './pairs.ts';
import type { Side, World } from './build-scene.support.ts';

test('a build looks the same whichever of its guides is open, at every size', () => {
  for (const [size, corner] of [[200, 100], [300, 150]] as const) {
    const world = everyAlignment(size);
    const framed: string[] = [], seen = Object.keys(world.sides).map(guide => {
      openBuild(guide, world);
      configure();
      assert.deepEqual(unplaced(), [], guide);
      if (guide === 'chassis') assert.deepEqual(parts().map(mesh => [mesh.userData.partKey, ...middleOf(mesh)].join(' ')).sort(), [
        `occ|left ${String(-corner)} -140 10`, `occ|pad ${String(-corner - 10)} -45 -15`, `occ|pad ${String(corner + 10)} 45 -15`, 'occ|panel 0 63 40', 'occ|plate 0 0 5', `occ|right ${String(corner)} -140 10`,
      ]);
      framed.push(fitSamples().box.getSize(new THREE.Vector3()).toArray().map(Math.round).sort((a, b) => a - b).join(' '));
      return drawnFrom('plate');
    });
    for (const drawn of seen) assert.deepEqual(drawn, seen[0]);
    assert.deepEqual(new Set(framed), new Set([framed[0]]), 'and the camera frames all of it');
  }
});

test('a place that is only assumed counts until a project of the build knows better, whichever name comes first', () => {
  const world = everyAlignment(200), at = (z: number, fallback?: boolean) => ({ project: 'foot', points: [{ at: [0, 0, z] as [number, number, number] }], ...(fallback ? { fallback } : {}) });
  const high = (...known: [string, ReturnType<typeof at>][]): number => {
    openBuild('chassis', { ...only(world, 'chassis', 'foot', ...known.map(([id]) => id).filter(id => id !== 'chassis')), pairs: [...world.pairs.filter(({ projects }) => !projects.includes('foot')), ...known.map(([id, align]) => ({ projects: [id, 'foot'].sort() as [string, string], rows: [], align: [align] }))] });
    configure();
    assert.deepEqual(unplaced(), []);
    return middleOf(must(parts().find(({ userData }) => userData.partKey === 'occ|pad'), 'pad'))[2] as number - 15;
  };
  assert.equal(high(['chassis', at(100, true)]), 100, 'nothing else says where it stands');
  assert.equal(high(['chassis', at(100, true)], ['shell', at(300)]), 320, 'on the shell, which stands 20 up itself');
  assert.equal(high(['chassis', at(100)], ['shell', at(300, true)]), 100);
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
  const again = (config = foot.config) => guideOfPartner(currentBuild(), { ...foot, guide, config });
  assert.equal(again(), again(), 'the same choice opens it once');
  assert.notEqual(guideOfPartner(currentBuild(), { ...foot, guide, registry: new Map(foot.registry) }), again(), 'and again when its parts were loaded anew');
  assert.notEqual(again({ ...foot.config, mount: 'N' }), again());
});

test('a project that finds no place is left out and named', () => {
  const told = (guide: string) => {
    const at = openBuild(guide, { ...only(everyAlignment(200), 'chassis', 'clips'), pairs: [{ projects: ['chassis', 'clips'], rows: [], align: [{ project: 'clips', datum: { occurrences: ['plate'], min: [-50, 0, 0], max: [50, 200, 10], span: 'x' } }] }] });
    configure();
    return [unplaced(), at(guide === 'clips' ? 'chassis' : 'clips').cell?.visible, fitSamples().box.max.toArray()];
  };
  assert.deepEqual(told('chassis'), [['clips: The matching parts differ in size.'], false, [100, 50, 10]], 'and the camera frames what is drawn');
  assert.deepEqual(told('clips'), [['clips: The matching parts differ in size.'], false, [60, 20, 20]], 'the open project stays, whichever of the two has the rule');
});

test('a guide with a part across both ends is not pushed apart at all', () => {
  const { sides, ...world } = only(everyAlignment(200), 'chassis', 'clips'), clips = must(sides.clips, 'clips');
  const at = openBuild('clips', { ...world, sides: { ...sides, clips: { ...clips, matrix: tree({ opt: ['O'] }, ['left', 'rod']), boxes: { ...clips.boxes, rod: [[-60, 0, 0], [60, 20, 20]] } } } });
  configure();
  assert.deepEqual([middleOf(partOf(at('clips'), 'left')), unplaced()], [[-50, 10, 10], ['clips: A part crosses both ends.']]);
});

test('a project that stands on one without a place is left out with it, for the same reason', () => {
  const { chassis, clips } = everyAlignment(200).sides, crossing: Side = { ...must(clips, 'clips'), matrix: tree({ opt: ['O'] }, ['left', 'rod']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], rod: [[-60, 0, 0], [60, 20, 20]] } };
  const knob: Side = { matrix: tree({ kind: ['K'] }, ['cap']), boxes: { cap: [[0, 0, 0], [5, 5, 5]] } }, world = {
    ...everyAlignment(200), sides: { chassis: must(chassis, 'chassis'), clips: crossing, knob },
    pairs: [everyAlignment(200).pairs[0] as PairMatrix, { projects: ['clips', 'knob'], rows: [], align: [{ project: 'knob', points: [{ at: [0, 0, 20] }] }] } as PairMatrix],
  };
  const told = (guide: string) => { const at = openBuild(guide, world); configure(); return [unplaced().sort(), [...standsOf(currentBuild()).lost.keys()].sort(), ...['chassis', 'clips', 'knob'].filter(id => id !== guide).map(id => at(id).cell?.visible)]; };
  for (const guide of ['chassis', 'clips', 'knob']) assert.deepEqual(told(guide), [['clips: A part crosses both ends.', 'knob: A part crosses both ends.'], ['clips', 'knob'], false, false], guide);
  const around = { ...world, pairs: [...world.pairs, { projects: ['chassis', 'knob'], rows: [], align: [{ project: 'chassis', points: [{ at: [0, 0, 0] }] }] } as PairMatrix], sides: { ...world.sides, clips: must(clips, 'clips') } };
  openBuild('chassis', around);
  configure();
  assert.deepEqual(unplaced().sort(), ['chassis', 'clips', 'knob'].map(id => id + ': Circular alignment between projects.'));
});

test('a plugin that registers late still decides where the projects stand', () => {
  const chassis = must(generatorPlugin('chassis'), 'the plugin');
  try {
    registerGeneratorPlugin({ id: 'chassis' });
    openBuild('chassis', only(everyAlignment(200), 'chassis', 'shell'));
    assert.deepEqual(unplaced(), ['shell: The matching outlines are unavailable.']);
  } finally { registerGeneratorPlugin(chassis); }
  assert.deepEqual(unplaced(), []);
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
  assert.deepEqual(unplaced(), ['clips: The matching part has no geometry.']);
  assert.ok(fitSamples().pts.every(Number.isFinite), 'and the camera waits for it');
  shape.setAttribute('position', triangles);
  geometryArrived();
  assert.deepEqual(unplaced(), []);
});

test('a scene generator draws into its own project, from its own choices', () => {
  const calls: string[] = [];
  registerSceneGenerator({
    id: 'posts', phase: 'before-contributors', applies: ds => ds?.generated === 'chassis', load: () => Promise.resolve(), dispose() {},
    sync({ build, project: { cell, config, registry, role } }) {
      calls.push([config.family, build.projects.length, role].join(' '));
      if (registry.has('occ|post')) return { registryChanged: false };
      const post = boxPart('post', [[0, 0, 0], [10, 10, 100]]);
      cell?.add(post);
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
  assert.deepEqual([...new Set(calls)], ['B 2 out', 'B 2 guide']);
  setBuildState(buildSpecFromMatrix({ family: 'A' }));
  assert.equal(calls.at(-1), 'A 2 guide', 'also for a build that is only shown');
});

const lamp: Side = { matrix: tree({ glow: ['G'] }, ['bulb']), boxes: { bulb: [[0, 0, 90], [5, 5, 95]] } };
const rail: Side = {
  matrix: tree({ kind: ['K'] }, ['beam', 'cap', 'old'], { dimensions: [beamLength] }), sizes: beamSizes,
  boxes: { beam: [[-50, 100, 0], [50, 120, 20]], cap: [[-5, 130, 0], [5, 140, 5]], old: [[0, 100, 60], [5, 105, 65]] },
};
const slider: Side = { matrix: tree({ opt: ['O'] }, ['left', 'right', 'dummy']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]], dummy: [[45, 30, 0], [50, 35, 5]] } };
const out = (project: string, occurrence: string) => ({ target: { project, occurrences: [occurrence] }, cells: { pair: { both: 'out' as const } } });
const beside: PairMatrix = {
  projects: ['rail', 'slider'], rows: [out('rail', 'old'), out('slider', 'dummy')], assemble: [{ project: 'slider', partner: 'rail' }],
  align: [{ project: 'slider', datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' } }],
};
const seenOn = (at: ReturnType<typeof openBuild>, page: string) => {
  arrangePages();
  showPartners(pageContext(key => key === 'occ|' + page, () => true));
  return parts().map(mesh => String(mesh.userData.partKey).slice(4)).filter(id => !at('slider').registry.has('occ|' + id));
};

test('a guide shows its partner only on the pages with the part it stands in for, and no other project of the build', () => {
  const at = openBuild('slider', { sides: { lamp, rail, slider }, pairs: [beside, { projects: ['lamp', 'slider'], rows: [out('slider', 'left')], align: [{ project: 'slider', points: [{ at: [0, 0, 0] }], fallback: true }] }] });
  assert.deepEqual(['dummy', 'right', 'left'].map(page => seenOn(at, page)), [['beam', 'cap'], [], []], 'a part another project replaces does not bring the partner in');
  assert.deepEqual([...pageContext(() => true, () => true).replaced], ['occ|dummy']);
});

test('on a page at the bench the partner around the guide is away, and the guide keeps its place', () => {
  const around: PairMatrix = { ...beside, rows: [] }, at = openBuild('slider', { sides: { lamp, rail, slider }, pairs: [around, { projects: ['lamp', 'slider'], rows: [] }] });
  const drawn = [true, false, true].map(inPlace => { arrangePages(); const context = pageContext(() => true, () => inPlace); showPartners(context); return [at('rail').cell?.visible, at('lamp').cell?.visible, context.seated]; });
  assert.deepEqual(drawn, [[true, false, true], [false, false, true], [true, false, true]]);
  openBuild('slider', { sides: { rail, slider }, pairs: [beside] });
  assert.deepEqual([...pageContext(() => true, () => false).partners], ['rail'], 'a partner with a stand-in follows that part alone');
});

test('however many projects a build has, the pages of each guide show it as with the partners its pairs name', () => {
  const world: World = { sides: { lamp, rail, slider }, pairs: [{ ...beside, rows: [] }, { projects: ['lamp', 'rail'], rows: [], align: [{ project: 'lamp', points: [{ at: [0, 0, 0] }] }] }, { projects: ['lamp', 'slider'], rows: [] }] };
  const pagesOf = (guide: string, ...ids: string[]) => {
    openBuild(guide, only(world, ...ids));
    arrangePages();
    return [true, false].map(inPlace => { showPartners(pageContext(() => true, () => inPlace)); return drawnFrom({ lamp: 'bulb', rail: 'beam', slider: 'left' }[guide] ?? ''); });
  };
  for (const [guide, ...named] of [['lamp'], ['rail'], ['slider', 'rail']] as const) assert.deepEqual(pagesOf(guide, 'lamp', 'rail', 'slider'), pagesOf(guide, guide, ...named), guide);
});

test('on the pages a partner leaves out the parts the guide draws itself, in Configure it shows them', () => {
  const at = openBuild('slider', { sides: { rail: { ...rail, drawnByGuide: new Set(['cap']) }, slider }, pairs: [beside] });
  assert.deepEqual(seenOn(at, 'dummy'), ['beam']);
  configure();
  assert.deepEqual([partOf(at('rail'), 'beam').visible, partOf(at('rail'), 'cap').visible], [true, true]);
});

test('a guide shows only the assembly of its partner the pair names, and Configure shows the whole partner', () => {
  const paths = { beam: 'rail:1+track:1+beam:1', cap: 'rail:1+track:10+cap:1' }, seen = (assembly?: string) => {
    const at = openBuild('slider', { sides: { rail: { ...rail, paths }, slider }, pairs: [{ ...beside, assemble: [{ project: 'slider', partner: 'rail', ...(assembly ? { assembly } : {}) }] }] }), page = seenOn(at, 'dummy');
    configure();
    return [page, ['beam', 'cap'].filter(id => partOf(at('rail'), id).visible)];
  };
  assert.deepEqual([undefined, 'rail:1', 'rail:1+track:1'].map(seen), [[['beam', 'cap'], ['beam', 'cap']], [['beam', 'cap'], ['beam', 'cap']], [['beam'], ['beam', 'cap']]]);
});

test('on a guide page the camera frames the work, and in Configure all that is drawn', () => {
  const wide = () => Math.round(fitSamples().box.getSize(new THREE.Vector3()).x);
  const world = everyAlignment(300);
  openBuild('clips', { ...world, pairs: [...world.pairs, { projects: ['clips', 'shell'], rows: [], assemble: [{ project: 'clips', partner: 'shell' }] }] });
  openTestGuide(guideOf([{ id: 'one', stage: 'Stage', shows: ['occ|left', 'occ|right'] }]));
  showPage(0, 1);
  assert.deepEqual(parts().map(mesh => mesh.userData.partKey).sort(), ['occ|left', 'occ|panel', 'occ|right']);
  assert.equal(wide(), 120);
  configure();
  assert.equal(wide(), 340);
});

test('every project draws its own things in Configure, from its own choices and parts, and a page only those of its guide', () => {
  const asked: string[] = [];
  registerSmartObjectDriver('ring', {
    create: ({ record, owner }) => ({
      meshes: [boxPart(record.id, [[0, 0, 0], [1, 1, 1]])], stateOrder: () => ['loose', 'fitted'],
      apply(_from, to) { const { project, parts } = owner(); asked.push([record.id, to, project.id, Object.values(project.config).join(), parts.map(([key]) => key.slice(4)).join('+')].join(' ')); },
    }),
  });
  const ringed = (id: string, part: string) => guideOf([{ id: 'one', stage: 'Stage', shows: ['belt|' + id, 'occ|' + part], drawn: [[0, 'loose', 'fitted']] }], { drawn: [{ key: 'belt|' + id, id, kind: 'ring', descriptor: '', initialState: 'loose' }] });
  const world: World = { sides: { lamp: { ...lamp, guide: ringed('shade', 'bulb') }, slider: { ...slider, guide: ringed('band', 'left') } }, pairs: [{ projects: ['lamp', 'slider'], rows: [out('slider', 'dummy')] }] };
  const rings = () => parts().map(mesh => String(mesh.userData.partKey)).filter(key => key.startsWith('belt|')).sort();
  for (const guide of ['lamp', 'slider']) {
    openBuild(guide, world);
    setGuide('GUIDE', must(world.sides[guide]?.guide, guide));
    assert.deepEqual(syncSmartObjectRegistry(), { objects: 2, errors: [] });
    openGuideOfBuild();
    asked.length = 0;
    configure();
    assert.deepEqual([rings(), [...new Set(asked)].sort()], [['belt|band', 'belt|shade'], ['band fitted slider O left+right', 'shade fitted lamp G bulb']], guide);
    configure(false);
    showPage(0, 1);
    assert.deepEqual(rings(), [guide === 'lamp' ? 'belt|shade' : 'belt|band'], guide);
  }
  openBuild('slider', { ...world, sides: { ...world.sides, lamp: { ...world.sides['lamp'] as Side, fixed: { config: { glow: 'G' }, size: {} } } } });
  setGuide('GUIDE', must(world.sides['slider']?.guide, 'slider'));
  assert.deepEqual(syncSmartObjectRegistry(), { objects: 2, errors: [] }, 'also beside a project whose choices are fixed');
});

test('what another project draws has its materials, turns its parts back when it goes, and goes with it', () => {
  const rubber = (id: string) => Object.assign(boxPart(id, [[0, 0, 0], [1, 1, 1]]), { material: new THREE.MeshStandardMaterial({ name: 'Rubber' }) }), thrown: string[] = [];
  registerSmartObjectDriver('ring', { create: ({ record }) => ({ meshes: [rubber(record.id)], apply: () => undefined, drivenRotations: () => [{ key: 'occ|bulb', axis: new THREE.Vector3(0, 0, 1), angle: 1 }], dispose: () => { thrown.push(record.id); } }) });
  const guide = guideOf([{ id: 'one', stage: 'Stage', shows: ['belt|shade', 'occ|bulb'] }], { drawn: [{ key: 'belt|shade', id: 'shade', kind: 'ring', descriptor: '', initialState: 'on' }], cells: { 'belt|shade': { glow: { G: 'need' } } } });
  const at = openBuild('slider', { sides: { lamp: { ...lamp, guide }, slider }, pairs: [{ projects: ['lamp', 'slider'], rows: [] }] }), partner = must(partnerOf('lamp'), 'lamp'), bulb = must(partner.registry.get('occ|bulb')?.meshes[0], 'bulb');
  partner.materialBindings = { 'n:rubber': 'n:rubber-black' };
  setSettings('MATERIAL_REFERENCE_DOC', { version: 2, mats: { 'n:rubber-black': { rough: 0.4 } } });
  syncSmartObjectRegistry();
  setSettings('MATERIAL_REFERENCE_DOC', null);
  assert.equal((must(partner.registry.get('belt|shade')?.meshes[0], 'ring').material as import('three').MeshStandardMaterial).roughness, 0.4);
  const turned = (glow: string) => { setConfiguration('treeCfg', { ...CONFIGURATION_STATE.treeCfg, glow }); setModel('BUILD', buildSpecFromMatrix({ ...CONFIGURATION_STATE.treeCfg })); configure(); return Math.round(2e6 * Math.asin(bulb.quaternion.z)) / 1e6; };
  assert.deepEqual([turned('G'), turned('R'), turned('G')], [1, 0, 1]);
  arrangePages();
  assert.equal(bulb.quaternion.z, 0, 'and on the pages of the guide it lies as it was made');
  assert.ok(at('lamp'));
  setPartners([]);
  syncSmartObjectRegistry();
  assert.deepEqual(thrown, ['shade']);
});

test('a project built later in the guide of another has no place on its pages', () => {
  const at = openBuild('rail', { sides: { rail, slider }, pairs: [beside] });
  arrangePages();
  showPartners(pageContext(() => true, () => true));
  assert.equal(at('slider').cell?.visible, false);
});

test('beside its partner a guide plays at the chosen size, and a tool goes along unless it spans both ends', () => {
  const at = openBuild('slider', { sides: { rail, slider }, pairs: [beside], size: { length: 200 } });
  for (const [id, end] of [['jig', -50], ['ruler', 100]] as const) {
    const mesh = boxPart(id, [[-100, 0, 0], [end, 5, 5]]);
    must(at('slider').cell, 'cell').add(mesh);
    openRegistry().set('occ|' + id, { meshes: [mesh], name: id, narrationOnly: true });
  }
  setGuide('OPEN', { holds: () => true, guide: { copies: [] } } as never);
  arrangePages();
  assert.deepEqual(['left', 'right', 'jig', 'ruler'].map(id => { const { seat, placedSeat } = partOf({ registry: openRegistry() }, id).userData; return placedSeat && placedSeat.x - must(seat, id).x; }), [-50, 50, -50, undefined]);
  assert.equal(pageContext(() => true, () => true).seated, true);
});

const still = { dims: [], values: [0] };
const slidingGuide = guideOf([{ stage: 'All', id: 'one', shows: ['occ|left'] }], {
  sizes: { grid: { length: [100, 200] }, shifts: [[{ dims: ['length'], values: [0, 100] }, still, still]] },
});
function shiftIn(world: World, guide: Guide = slidingGuide) {
  openBuild('slider', world);
  setGuide('GUIDE', guide);
  openGuideOfBuild();
  return GUIDE_STATE.OPEN?.shift(0);
}

test('a guide steps with the size of the build it stands on, also when its own project has no sizes', () => {
  const both = { sides: { rail, slider }, pairs: [beside] };
  assert.deepEqual([100, 200].map(length => shiftIn({ ...both, size: { length } })), [[0, 0, 0], [100, 0, 0]]);
  assert.equal(shiftIn({ sides: { slider }, pairs: [] }), null, 'alone no size is chosen');
  assert.equal(shiftIn({ sides: { slider }, pairs: [], size: { length: 200 } }), null, 'a previous choice alone supplies no partner');
});

test('a guide without size dimensions keeps its steps beside a sized partner', () => {
  const guide = { ...slidingGuide, sizes: { grid: {}, shifts: [[still, still, still]] } } satisfies Guide;
  assert.equal(shiftIn({ sides: { rail, slider }, pairs: [beside], size: { length: 200 } }, guide), null);
});

test('a project missing its own sizing document keeps its steps at standard size beside a partner', () => {
  for (const own of [{ ds: { sizes: beamSizer.file } }, { sizes: { sizer: beamSizer, doc: null } }, { matrix: { ...slider.matrix, dimensions: [beamLength] } }]) {
    assert.equal(shiftIn({ sides: { rail, slider: { ...slider, ...own } }, pairs: [beside], size: { length: 200 } }), null);
  }
});

test('a cached partner guide follows a change of size with the same parts', () => {
  const own = openBuild('rail', { sides: { rail, slider: { ...slider, guide: slidingGuide } }, pairs: [beside] })('slider');
  const at = (length: number) => guideOfPartner({ ...currentBuild(), size: { length } }, own)?.shift(0);
  assert.deepEqual([at(100), at(200)], [[0, 0, 0], [100, 0, 0]]);
});

test('on the pages only the project whose guide is open keeps its standard size', () => {
  for (const pairs of [[beside], [{ projects: ['rail', 'slider'], rows: [] }] as PairMatrix[]]) {
    const at = openBuild('slider', { sides: { rail, slider }, pairs, size: { length: 200 } });
    arrangePages();
    assert.equal(partOf(at('rail'), 'beam').scale.x, 2);
  }
  const at = openBuild('rail', { sides: { rail, slider }, pairs: [beside], size: { length: 200 } });
  arrangePages();
  assert.equal(partOf(at('rail'), 'beam').scale.x, 1);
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

test('where a guide has no pages every project of the build stands in its place', () => {
  const at = openBuild('rail', { sides: { lamp, rail, slider }, pairs: [beside, { projects: ['lamp', 'rail'], rows: [] }] }), bulb = partOf(at('lamp'), 'bulb');
  arrangePages();
  showPage(0, 1);
  assert.deepEqual([middleOf(bulb), parts().includes(bulb)], [[3, 3, 93], true]);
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

test('the pages are arranged once, and again after a failure or when the tree, its sizes, the guide or the partners change', () => {
  let fails = true;
  const draw = () => { if (fails) throw new Error('no drawing'); return { write: () => '', undo() {} }; }, sizer: typeof beamSizer = { ...beamSizer, at: (...of) => ({ ...must(beamSizer.at(...of), 'sized'), draw }) };
  openBuild('slider', { sides: { rail: { ...rail, sizes: { sizer, doc: {} } }, slider }, pairs: [beside], size: { length: 200 } });
  assert.throws(arrangePages, /no drawing/);
  fails = false;
  const turns = [() => undefined, () => undefined, () => setMatrix('MAT', { ...must(MATRIX_STATE.MAT, 'tree') }), () => setMatrix('SIZES', beamSizes), () => setGuide('OPEN', null), () => setConfiguration('cfgSize', { length: 100 }), () => setPartners([])].map(turn => { turn(); arrangePages(); return stageRevision(); });
  assert.deepEqual(turns.map((turn, i) => turn === turns[i - 1]), [false, true, false, false, false, false, false]);
});

test('a guide opened alone plays beside the fixed build of its partner, and Configure shows the project alone', () => {
  const at = openBuild('slider', { sides: { rail: { ...rail, fixed: { config: { kind: 'K' }, size: { length: 100 } } }, slider }, pairs: [beside] });
  assert.deepEqual(seenOn(at, 'dummy'), ['beam', 'cap'], 'without the part the guide replaces');
  assert.deepEqual(middleOf(partOf(at('rail'), 'beam')), [0, 10, 10]);
  assert.deepEqual(middleOf(partOf(at('slider'), 'left')), [-50, 10, 10]);
  configure();
  assert.deepEqual(parts().map(mesh => mesh.userData.partKey), ['occ|left', 'occ|right', 'occ|dummy']);
});

test('a project that sizes itself is drawn again when geometry has arrived, and only then', () => {
  let drawings = 0;
  const sizer: typeof beamSizer = { ...beamSizer, at: (...of) => { const sized = must(beamSizer.at(...of), 'sized'); return { ...sized, draw: () => { drawings++; return sized.draw(); } }; } };
  openBuild('rail', { sides: { rail: { ...rail, sizes: { sizer, doc: {} } } }, pairs: [], size: { length: 200 } });
  configure();
  configure();
  assert.equal(drawings, 1);
  geometryArrived();
  configure();
  assert.equal(drawings, 2);
});

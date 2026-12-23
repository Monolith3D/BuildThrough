import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { ST } = await import('./state.js');
const { setMatrix, MATRIX_STATE } = await import('./state-matrix.js');
const { setModel, MODEL_STATE } = await import('./state-model.js');
const { setProject, PROJECT_STATE } = await import('./state-project.js');
const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');
const { setGuide } = await import('./state-guide.js');
const { setAuthored } = await import('./state-authored.js');
const { setBuilderDocs } = await import('./state-builder-docs.js');
const { setPartNames } = await import('./part-names.js');
const { memberSlot, playbackSlot, setSlots, slotOf, slots } = await import('./member-slots.js');
const { combineMatrices } = await import('./pairs.js');
const { ensureStageSizing, framesMesh, framesStage, memberProblems, memberRefused, memberRevision, memberStepAlignments, partnerMesh, setBeside, showStageMembers, stageContext, syncMembers, syncStageMembers } = await import('./members.js');
const { bomCsv, bomDonorOptions, bomNativeIssue, bomSections, setBomDonor, generatedPackageFiles, packageFolder, setExactBeltLength } = await import('./bom.js');
const { registerGeneratorPlugin } = await import('./project-plugins.js');
const { installProjectSelectorHooks } = await import('./project-selector.js');
const { setDimensionSurfaceGate } = await import('./dimensions.js');
const { gantryBeltAnswer, ensureSizingDocument, registerSizingEngine, setSizingDocument, sizingDocument, syncConfigureSizing } = await import('./configure-sizing.js');
const { setBuildState } = await import('./boot.js');
const { datasetRow, listGuide } = await import('./state-doubles.support.ts');
const { must } = await import('./checked.js');
const { projectChoiceRows } = await import('../builder/reader-stages.js');
import type { MatrixDocument } from './matrix-document.js';
import type { MemberSlot } from './member-slots.js';
import type { PairMatrix } from './pairs.js';
import type { PartNamesDocument } from './part-names.js';
import type { BomSource } from './bom.js';
import type { SizingDocument } from './configure-sizing.js';

type Box = [[number, number, number], [number, number, number]];
interface Side { matrix: MatrixDocument; boxes: Record<string, Box>; bom: BomSource; names: PartNamesDocument; hidden: string[]; unlisted?: string[]; paths?: Record<string, string>; generated?: string; notes: Record<string, { links: { title: string; url: string }[] }> }

const tree = (axes: Record<string, string[]>, occurrences: string[]): MatrixDocument => ({
  version: 1, sections: [{ id: 'sec', label: 'Sec' }],
  axes: Object.entries(axes).map(([id, codes]) => ({ id, label: id, values: codes.map((code, i) => ({ code, label: code, ...(i ? {} : { default: true }) })) })),
  rows: [{ id: 'all', name: 'All', section: 'sec', cells: {}, occurrences }],
});
const billOf = (parts: Record<string, string>, rules: object = {}): BomSource => ({
  schemaVersion: 2, data: [...new Set(Object.values(parts))].map(name => ({ name, componentId: name, category: 'bought' })),
  occurrences: Object.fromEntries(Object.entries(parts).map(([id, name]) => [id, { item: name, unit: id }])), rules,
});

const sides: Record<string, Side> = {
  carrier: {
    matrix: {
      ...tree({ supply: ['K', 'S'] }, ['beam', 'lid', 'bolt_1', 'bolt_2', 'gone']),
      dimensions: ['build_x', 'build_y'].map(id => ({ id, label: id, min: 100, max: 200, step: 50, default: 100, surface: 'builder.configure-sizing' })),
    },
    boxes: { beam: [[-50, 0, 0], [50, 20, 20]], lid: [[-5, 30, 0], [5, 40, 5]], bolt_1: [[-30, 0, 30], [-20, 5, 35]], bolt_2: [[20, 0, 30], [30, 5, 35]], gone: [[0, 0, 60], [5, 5, 65]] },
    bom: billOf({ beam: 'Beam', lid: 'Lid', bolt_1: 'Bolt', bolt_2: 'Bolt', gone: 'Old clamp' }, { supplies: [{ name: 'Belt', category: 'bought', unit: 'm', quantityFrom: 'beltLength' }] }),
    names: {
      version: 1, names: { Lid: 'Top lid' }, supplyAxis: 'supply', shops: [{ id: 'metal', name: 'Metal shop' }], ordering: { Beam: { shop: 'metal', spec: 'Anodised' } },
      kits: [{ id: 'kit', name: { '*': 'Bolt kit' }, material: 'K', contents: { '*': { Bolt: 2 } } }],
      donors: [{ id: 'old', label: 'old carrier', parts: [{ name: 'Beam', quantity: 1 }] }],
    },
    hidden: ['lid'], notes: { Lid: { links: [{ title: 'STL', url: 'https://github.com/example/lid/blob/main/lid.stl' }] } },
  },
  module: {
    matrix: tree({ opt: ['O'] }, ['left_end', 'right_end', 'stop']),
    boxes: { left_end: [[-60, 0, 0], [-40, 20, 20]], right_end: [[40, 0, 0], [60, 20, 20]], stop: [[45, 30, 0], [50, 35, 5]] },
    bom: billOf({ left_end: 'End', right_end: 'End', stop: 'Stop' }), names: { version: 1, names: {} }, hidden: ['stop'], notes: {},
  },
};
const pair: PairMatrix = {
  projects: ['carrier', 'module'],
  rows: [{ target: { project: 'carrier', occurrences: ['gone'] }, cells: { pair: { both: 'out' } }, replaces: true }],
  align: [{ project: 'module', datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' } }],
};
const sizing = { schema: 1, baselineMm: 100, containers: {}, parts: {}, belts: {} } as unknown as SizingDocument;

const base = () => ({ sides, pair, config: { supply: 'K', opt: 'O' } });
interface World { sides: Record<string, Side>; pair: PairMatrix; config: Record<string, string>; more?: PairMatrix[]; size?: Record<string, number> }
function openWith(guide: string, { sides: members, pair: rules, config, more = [], size = { build_x: 200, build_y: 200 } }: World = base()) {
  ST.spreadRoot = new THREE.Group();
  ST._m4 = new THREE.Matrix4();
  setModel('registry', new Map());
  setModel('cells', []);
  setModel('BUILD', null);
  setModel('OCCURRENCE_SLOTS', new Map());
  setModel('OCCURRENCE_SLOT_REP', new Map());
  const list: MemberSlot[] = Object.entries(members).map(([id, side]) => {
    const ds = datasetRow({ id, project: id, ...(side.generated ? { generated: side.generated as 'frame', derived: { bom: true } } : {}) }), primary = id === guide, shown = listGuide({ hidden: [{ parts: side.hidden.map(occ => 'occ|' + occ) }], unlisted: (side.unlisted ?? []).map(occ => 'occ|' + occ) });
    if (primary) {
      setProject('projKey', id);
      setProject('dsKey', id);
      setProject('DS', ds);
      setBuilderDocs('_deliv', { bom: side.bom });
      setPartNames(side.names);
      setAuthored('AUTHORED', { geometryMeta: side.notes } as never);
      setGuide('GUIDE', shown);
    }
    const slot = primary ? playbackSlot() : memberSlot(id, ds), group = new THREE.Group();
    ST.spreadRoot.add(group);
    slot.cells[0] = { group, root: group };
    if (!primary) Object.assign(slot, { MAT: side.matrix, bom: side.bom, partNames: side.names, geometryMeta: side.notes, guide: shown });
    for (const [occId, [min, max]] of Object.entries(side.boxes)) {
      const low = new THREE.Vector3(...min), high = new THREE.Vector3(...max), span = high.clone().sub(low), seat = low.add(high).multiplyScalar(0.5);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(span.x, span.y, span.z), new THREE.MeshBasicMaterial());
      mesh.position.copy(seat);
      mesh.userData = { partKey: 'occ|' + occId, cellVi: 0, seat: seat.clone() };
      group.add(mesh);
      slot.registry.set('occ|' + occId, { meshes: [mesh], name: occId, comp: occId, occId, path: side.paths?.[occId] ?? id });
    }
    return slot;
  });
  setSlots(list);
  setMatrix('MAT', combineMatrices(Object.entries(members).map(([id, side]) => ({ id, label: id, matrix: side.matrix })), [rules, ...more], guide));
  const field = must(MATRIX_STATE.MAT?.combination, 'combination').field;
  setConfiguration('treeCfg', Object.fromEntries(Object.entries(config).map(([name, code]) => [name.includes('.') ? field(name) : name, code])));
  setConfiguration('cfgSize', size);
  setBuildState({ config: CONFIGURATION_STATE.treeCfg, rows: [], exclude: new Set(guide === 'carrier' ? ['occ|gone'] : []) });
  return (id: string) => must(list.find(slot => slot.ds.id === id), id);
}
const centre = (slot: MemberSlot, id: string) => {
  const mesh = must(must(slot.registry.get('occ|' + id), id).meshes[0], id);
  mesh.updateWorldMatrix(true, false);
  return new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
};

const engine = (planned: unknown[] = []) => registerSizingEngine({
  plan: (_doc, size) => {
    planned.push([PROJECT_STATE.DS.id, MODEL_STATE.registry.has('occ|beam'), { ...CONFIGURATION_STATE.treeCfg }.supply, { ...CONFIGURATION_STATE.treeCfg }.opt, size]);
    const mesh = must(MODEL_STATE.registry.get('occ|beam')?.meshes[0], 'beam');
    return { errors: [], write: () => { mesh.scale.x = size.x / 100; return String(size.x); }, undo: () => { mesh.scale.x = 1; } };
  },
  beltLengths: (_doc, config, x) => ({ drive: 'awd', widthMm: 9, perBeltMm: x, belts: 2, totalMm: 2 * x, purchaseM: config?.supply === 'K' ? x / 50 : 0 }),
});

test('a combined build has the same size, parts list and placement whichever of its guides is open', () => {
  const planned: unknown[] = [];
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  engine(planned);
  setExactBeltLength(() => { const belt = gantryBeltAnswer(); return belt && !('unavailable' in belt) ? belt.purchaseM : belt; });
  installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects() {}, crumbs: (_, label) => [{ label }],
    buildParts: project => Object.keys(sides).map(id => ({ label: id === 'carrier' ? 'Carrier' : 'Module', project: id, guide: id === project })),
  });
  setSizingDocument(sizing, '');
  try {
    const seen = Object.keys(sides).map(guide => {
      const slotFor = openWith(guide);
      syncConfigureSizing(true);
      syncMembers();
      assert.deepEqual(memberProblems(), [], guide);
      const beam = centre(slotFor('carrier'), 'beam');
      const out = {
        sections: bomSections().map(({ label, categories }) => [label, categories.map(([category, items]) => [category, items.map(({ name, quantity, unit, kit }) => [name, quantity, unit, kit?.items.map(part => [part.name, part.quantity])])])]),
        csv: bomCsv(), donors: bomDonorOptions().map(donor => donor.id),
        ends: ['left_end', 'right_end'].map(id => centre(slotFor('module'), id).sub(beam).toArray().map(Math.round)),
      };
      setBomDonor('old');
      const reused = bomSections().flatMap(section => section.categories).filter(([category]) => category === 'reused').flatMap(([, items]) => items.map(item => item.name));
      setBomDonor('');
      syncConfigureSizing(false);
      syncMembers();
      const baseline = ['left_end', 'right_end'].map(id => centre(slotFor('module'), id).x - centre(slotFor('carrier'), 'beam').x);
      return { ...out, reused, baseline };
    });
    const [carrier, module] = seen;
    assert.deepEqual(module, carrier);
    assert.deepEqual(must(carrier, 'carrier').ends.map(end => end[0]), [-100, 100], 'the module follows the drawn width');
    assert.deepEqual(must(carrier, 'carrier').baseline, [-50, 50], 'and the standard width once the sizes are put away');
    assert.deepEqual(must(carrier, 'carrier').sections, [
      ['Carrier', [['kit', [['Bolt kit', 1, undefined, [['Bolt', 2]]]]], ['bought', [['Beam', 1, undefined, undefined], ['Belt', 4, 'm', undefined], ['Lid', 1, undefined, undefined]]]]],
      ['Module', [['bought', [['End', 2, undefined, undefined], ['Stop', 1, undefined, undefined]]]]],
    ]);
    assert.match(must(carrier, 'carrier').csv, /Top lid,1,bought,,,https:\/\/github.com\/example\/lid/);
    assert.match(must(carrier, 'carrier').csv, /Metal shop/);
    assert.deepEqual(must(carrier, 'carrier').reused, ['Beam']);
    assert.deepEqual(planned, [['carrier', true, 'K', 'O', { x: 200, y: 200 }], ['carrier', true, 'K', 'O', { x: 200, y: 200 }]]);
    assert.equal(PROJECT_STATE.DS.id, 'module', 'the guide is itself again after the partner is sized');
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setExactBeltLength(null);
    setSizingDocument(null);
    installProjectSelectorHooks(null);
    setPartNames(null);
    setBuilderDocs('_deliv', null);
    setGuide('GUIDE', null);
    setSlots([playbackSlot()]);
  }
});

const listed = () => bomSections().map(({ label, categories }) => [label, categories.flatMap(([, items]) => items.map(item => [item.name, item.quantity]))]);
const sectioned = (ids: string[]) => {
  installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects() {}, crumbs: (_, label) => [{ label }],
    buildParts: project => ids.map(id => ({ label: id, project: id, guide: id === project })),
  });
};
const reset = () => {
  installProjectSelectorHooks(null);
  setPartNames(null);
  setBuilderDocs('_deliv', null);
  setGuide('GUIDE', null);
  setSlots([playbackSlot()]);
};

test('each project lists its own options and sizes as when it stands alone, whichever guide is open', () => {
  const carrierOnly = (_: string, project = PROJECT_STATE.projKey) => project === 'carrier';
  setDimensionSurfaceGate({ available: carrierOnly, offered: carrierOnly });
  const members = { carrier: sides.carrier, module: { ...must(sides.module, 'module'), matrix: tree({ supply: ['S', 'K'], opt: ['O'] }, ['left_end', 'right_end', 'stop']) } } as Record<string, Side>;
  const config = { 'carrier.supply': 'K', 'module.supply': 'S', opt: 'O' }, said = (project?: string) => projectChoiceRows(project).map(({ label, value }) => [label, value]);
  for (const guide of ['carrier', 'module']) {
    openWith(guide, { sides: members, pair, config });
    const together = Object.fromEntries(Object.keys(members).map(id => [id, said(id)]));
    for (const [id, own] of Object.entries({ carrier: { supply: 'K' }, module: { supply: 'S', opt: 'O' } })) {
      setMatrix('MAT', must(members[id], id).matrix);
      setConfiguration('treeCfg', own);
      setProject('projKey', id);
      assert.deepEqual(together[id], said(), `${id} beside its partner with the ${guide} guide open`);
      assert.ok(together[id]?.length, `${id} has options`);
    }
    assert.deepEqual(together, { carrier: [['Build size', '200 \u00d7 200'], ['supply', 'K']], module: [['supply', 'S'], ['opt', 'O']] });
  }
  setDimensionSurfaceGate(null);
  reset();
});

test('a build opened on its parts list is complete before anything is drawn at the chosen size', () => {
  const module: Side = { ...must(sides['module'], 'module'), matrix: tree({ opt: ['O'] }, ['bar']), boxes: { bar: [[-90, 0, 0], [90, 20, 20]] }, bom: billOf({ bar: 'Bar' }), hidden: [] };
  const world: World = {
    sides: { carrier: must(sides['carrier'], 'carrier'), module }, config: { supply: 'K', opt: 'O' },
    pair: { ...pair, align: [{ project: 'module', datum: { occurrences: ['beam'], min: [-100, 0, 0], max: [100, 20, 20], span: 'x' } }] },
  };
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  registerSizingEngine({
    plan: (_doc, size) => {
      const mesh = must(MODEL_STATE.registry.get('occ|beam')?.meshes[0], 'beam');
      return { errors: [], write: () => { mesh.scale.x = size.x / 100; return String(size.x); }, undo: () => { mesh.scale.x = 1; } };
    },
    beltLengths: () => null as never,
    datumBounds: (_doc, _occ, _path, size) => ({ min: [-size.x / 2, 0, 0], max: [size.x / 2, 20, 20] }),
  });
  sectioned(['carrier', 'module']);
  setSizingDocument(sizing, '');
  const closed = () => Object.keys(world.sides).filter(memberRefused);
  try {
    const bills = Object.keys(world.sides).map(guide => {
      openWith(guide, world);
      syncMembers();
      const direct = listed();
      assert.deepEqual(memberProblems(), [], guide);
      syncConfigureSizing(true);
      syncMembers();
      assert.deepEqual([memberProblems(), listed(), closed()], [[], direct, []], guide);
      setConfiguration('cfgSize', { build_x: 100, build_y: 100 });
      openWith(guide, { ...world, size: { build_x: 100, build_y: 100 } });
      syncMembers();
      assert.deepEqual(closed(), ['module'], `opened by its address with ${guide} open`);
      syncConfigureSizing(true);
      syncMembers();
      assert.match(must(memberProblems()[0], 'a size that does not fit is still refused'), /crosses both ends/);
      assert.deepEqual(closed(), ['module'], `in Configure with ${guide} open`);
      return direct;
    });
    assert.deepEqual(bills[1], bills[0]);
    assert.deepEqual(must(bills[0], 'bill').map(([label]) => label), ['carrier', 'module']);
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    reset();
  }
});

test('a project that stands on one that does not fit is closed with it, whichever guide is open', () => {
  const block = (part: string): Side => ({ matrix: tree({ size: ['A'] }, [part]), boxes: { [part]: [[0, 0, 0], [10, 10, 10]] }, bom: billOf({ [part]: part }), names: { version: 1, names: {} }, hidden: [], notes: {} });
  const datum = (part: string) => ({ occurrences: [part], min: [0, 0, 0] as [number, number, number], max: [10, 10, 10] as [number, number, number], span: 'x' as const });
  const on = (project: string, partner: string, part: string): PairMatrix => ({ projects: [partner, project], rows: [], align: [{ project, datum: datum(part) }] });
  const members = { base: block('foot'), middle: block('post'), top: block('cap') };
  for (const [seat, expected] of [['foot', []], ['absent', ['middle', 'top']]] as const) {
    for (const guide of Object.keys(members)) {
      openWith(guide, { sides: members, config: { size: 'A' }, pair: on('middle', 'base', seat), more: [on('top', 'middle', 'post')] });
      assert.deepEqual(Object.keys(members).filter(memberRefused), expected, `${seat} with ${guide} open`);
    }
  }
  reset();
});

test('repeated, limited, unlisted and generated parts count the same in every guide', () => {
  const plate: Side = { matrix: tree({ size: ['A', 'B'] }, ['sheet']), boxes: { sheet: [[0, 0, 0], [100, 100, 5]] }, bom: billOf({ sheet: 'Sheet' }), names: { version: 1, names: { Panel: 'Cut panel' }, categories: { bought: 'plate parts' } }, hidden: [], notes: {}, generated: 'panel-maker' };
  const foot: Side = {
    matrix: tree({ size: ['A', 'B'] }, ['pad', 'nut', 'shelf']), boxes: { pad: [[0, 0, 0], [10, 10, 5]], nut: [[2, 2, 5], [4, 4, 8]], shelf: [[20, 0, 0], [30, 10, 5]] },
    bom: billOf({ pad: 'Pad', nut: 'Nut', shelf: 'Shelf' }), names: { version: 1, names: {}, categories: { bought: 'foot parts' } }, hidden: [], notes: {}, paths: { pad: 'corner', nut: 'corner', shelf: 'middle' },
  };
  const world: World = {
    sides: { foot, plate }, config: { 'foot.size': 'A', 'plate.size': 'B' },
    pair: { projects: ['foot', 'plate'], rows: [], align: [{ project: 'foot', paths: ['corner'], points: [{ at: [0, 0, 0] }, { at: [90, 0, 0] }] }] },
  };
  registerGeneratorPlugin({
    id: 'panel-maker',
    bomLines: ({ config }) => [{ name: 'Panel', quantity: config.size === 'B' ? 3 : 1, include: '', componentId: 'panel' }],
    cutFiles: ({ config }) => [{ name: `panel-${String(config.size)}.dxf`, text: '', quantity: 1, include: '' }],
  });
  sectioned(['foot', 'plate']);
  try {
    const [byFoot, byPlate] = ['foot', 'plate'].map(guide => {
      openWith(guide, world);
      syncMembers();
      assert.deepEqual(memberProblems(), [], guide);
      const rows = bomSections().flatMap(section => section.categories).flatMap(([category, items]) => items.map(item => ({ ...item, category })));
      return { bill: listed(), csv: bomCsv(), files: generatedPackageFiles().map(file => file.name), folders: rows.map(row => packageFolder({ ...row, url: 'https://example.org/part.step' })) };
    });
    assert.deepEqual(byPlate, byFoot);
    assert.deepEqual(must(byFoot, 'foot').bill, [['foot', [['Nut', 2], ['Pad', 2]]], ['plate', [['Sheet', 1], ['Panel', 3]]]]);
    assert.deepEqual(must(byFoot, 'foot').files, ['panel-B.dxf']);
    assert.match(must(byFoot, 'foot').csv, /Cut panel,3/);
  } finally { reset(); }
});

test('a part left out of the parts list still follows its partner, and a project with nothing to list hides no other list', () => {
  const [carrier, module] = [must(sides.carrier, 'carrier'), must(sides.module, 'module')];
  sectioned(['carrier', 'module']);
  try {
    for (const unlisted of [['left_end'], ['left_end', 'right_end', 'stop']]) {
      const world: World = { sides: { carrier: { ...carrier, boxes: { ...carrier.boxes, beam: [[-100, 0, 0], [100, 20, 20]] } }, module: { ...module, unlisted } }, pair, config: { supply: 'K', opt: 'O' } };
      const [byCarrier, byModule] = ['carrier', 'module'].map(guide => {
        const slotFor = openWith(guide, world);
        syncMembers();
        assert.deepEqual(memberProblems(), [], guide);
        const beam = centre(slotFor('carrier'), 'beam').x, bill = listed();
        assert.equal(bomNativeIssue(), null, guide);
        return { bill, ends: ['left_end', 'right_end'].map(id => Math.round(centre(slotFor('module'), id).x - beam)) };
      });
      assert.deepEqual(byModule, byCarrier);
      assert.deepEqual(must(byCarrier, 'carrier').ends, [-100, 100]);
      assert.equal(must(byCarrier, 'carrier').bill.length, unlisted.length === 1 ? 2 : 1);
    }
  } finally { reset(); }
});

test('sizing data of another project never stands in when the new one does not load', async t => {
  t.mock.method(console, 'warn', () => undefined);
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  try {
    const slot = openWith('carrier')('carrier');
    setProject('DS', { ...slot.ds, base: 'data/carrier/' });
    setSizingDocument(sizing, 'data/other/');
    for (let turn = 0; turn < 2; turn++) assert.equal(await ensureSizingDocument(() => Promise.reject(new Error('offline'))), null);
    assert.equal(sizingDocument(), null);
  } finally {
    setDimensionSurfaceGate(null);
    setSizingDocument(null);
    reset();
  }
});

test('a guide shows its partner only in the steps that show the part the partner replaces', () => {
  const rules: PairMatrix = {
    ...pair, rows: [...pair.rows, { target: { project: 'module', occurrences: ['stop'] }, cells: { pair: { both: 'out' } } }],
    assemble: [{ project: 'module', partner: 'carrier' }],
  };
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  engine();
  setSizingDocument(sizing, '');
  const drawn = (slot: MemberSlot, key: string) => {
    showStageMembers(stageContext(shown => shown === key));
    return must(slot.cells[0], slot.id).group.visible;
  };
  try {
    const module = openWith('module', { ...base(), pair: rules });
    syncMembers(true);
    assert.deepEqual(memberProblems(), []);
    assert.equal(drawn(module('carrier'), 'occ|stop'), true);
    assert.equal(drawn(module('carrier'), 'occ|left_end'), false);
    assert.equal(framesStage(module('carrier')), false, 'the camera frames the work, not the partner');
    const seats = ['left_end', 'right_end'].map(id => must(must(module('module').registry.get('occ|' + id), id).meshes[0], id).userData);
    assert.deepEqual(seats.map(({ seat, placedSeat }) => must(placedSeat, 'placed').x - (seat as InstanceType<typeof THREE.Vector3>).x), [-50, 50], 'beside the drawn partner the parts sit at the chosen width');
    module('carrier').placed = false;
    assert.deepEqual({ ...stageContext(() => true) }, { partners: new Set(), replaced: new Set(), seated: false }, 'a partner that found no place seats nothing');
    module('carrier').placed = true;
    const partner = () => centre(module('carrier'), 'beam').toArray().map(Math.round);
    const still = partner(), root = must(module('module').cells[0], 'guide').group;
    root.quaternion.setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    assert.deepEqual(partner(), [-must(still[1], 'y'), must(still[0], 'x'), must(still[2], 'z')].map(Math.round), 'the partner turns with the work');
    root.quaternion.identity();
    syncMembers();
    assert.equal(must(module('carrier').cells[0], 'partner').group.parent, ST.spreadRoot, 'and leaves the guide in Configure');
    const shows = openWith('module', { ...base(), pair: { ...rules, assemble: [{ project: 'module', partner: 'carrier', shown: ['bolt_1'] }] } });
    const lit = () => ['bolt_1', 'bolt_2'].map(id => must(must(shows('carrier').registry.get('occ|' + id), id).meshes[0], id).visible);
    syncMembers(true);
    assert.deepEqual(lit(), [false, true], 'a partner part the guide shows itself is not drawn twice');
    assert.ok(must(shows('carrier').inBuild, 'build').includes('bolt_1'), 'and stays in the parts list');
    syncMembers();
    assert.deepEqual(lit(), [true, true]);
    const carrier = openWith('carrier', { ...base(), pair: rules });
    syncMembers(true);
    assert.equal(drawn(carrier('module'), 'occ|beam'), false, 'the partner is built before the project it carries');
    const plain = openWith('module');
    syncMembers(true);
    assert.equal(framesStage(plain('carrier')), true);
    assert.equal(drawn(plain('carrier'), 'occ|left_end'), true, 'a pair without a rule keeps every project in view');
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    setSlots([playbackSlot()]);
  }
});

test('only the named partner waits for its stand-in, and a failed placement is tried again', () => {
  const [carrier, module] = [must(sides.carrier, 'carrier'), must(sides.module, 'module')];
  const lamp: Side = { matrix: tree({ glow: ['G'] }, ['bulb']), boxes: { bulb: [[0, 0, 90], [5, 5, 95]] }, bom: billOf({ bulb: 'Bulb' }), names: { version: 1, names: {} }, hidden: [], notes: {} };
  const out = (occurrence: string) => ({ target: { project: 'module', occurrences: [occurrence] }, cells: { pair: { both: 'out' as const } } });
  const open = () => openWith('module', {
    sides: { carrier, module, lamp }, config: { supply: 'K', opt: 'O', glow: 'G' },
    pair: { ...pair, rows: [...pair.rows, out('stop')], assemble: [{ project: 'module', partner: 'carrier' }] },
    more: [{ projects: ['lamp', 'module'], rows: [out('left_end')], align: [] }],
  });
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  setSizingDocument(sizing, '');
  try {
    engine();
    const slotFor = open();
    syncStageMembers();
    assert.deepEqual(memberProblems(), []);
    const seen = (key: string) => {
      showStageMembers(stageContext(shown => shown === key));
      return ['carrier', 'lamp'].map(id => must(slotFor(id).cells[0], id).group.visible);
    };
    assert.deepEqual(seen('occ|right_end'), [false, true], 'a project without a rule stays in view');
    assert.deepEqual(seen('occ|left_end'), [false, true], 'a part another project replaces does not bring the partner in');
    assert.deepEqual(seen('occ|stop'), [true, true]);
    assert.deepEqual(['carrier', 'lamp'].map(id => framesStage(slotFor(id))), [false, true]);
    assert.equal(partnerMesh(must(must(slotFor('carrier').registry.get('occ|beam'), 'beam').meshes[0], 'beam')), true);
    assert.equal(partnerMesh(must(must(slotFor('module').registry.get('occ|stop'), 'stop').meshes[0], 'stop')), false);

    open();
    registerSizingEngine({ plan: () => { throw new Error('no plan'); }, beltLengths: () => { throw new Error('no belt'); } });
    assert.throws(syncStageMembers, /no plan/);
    engine();
    const before = memberRevision();
    syncStageMembers();
    const placed = memberRevision();
    assert.equal(placed, before + 1, 'the next frame places the partner after all');
    syncStageMembers();
    assert.equal(memberRevision(), placed, 'and then leaves it');
    setSizingDocument({ ...sizing }, '');
    syncStageMembers();
    assert.equal(memberRevision(), placed + 1, 'until its sizing data changes');
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    setSlots([playbackSlot()]);
  }
});

test('playing a guide never empties another project, and a pair without a partner leaves the members alone', () => {
  const module: Side = { ...must(sides.module, 'module'), matrix: tree({ opt: ['O'] }, ['bar']), boxes: { bar: [[-90, 0, 0], [90, 20, 20]] }, bom: billOf({ bar: 'Bar' }), hidden: [] };
  const world = (assemble?: PairMatrix['assemble']): World => ({
    sides: { carrier: must(sides.carrier, 'carrier'), module }, config: { supply: 'K', opt: 'O' },
    pair: { ...pair, align: [{ project: 'module', datum: { occurrences: ['beam'], min: [-100, 0, 0], max: [100, 20, 20], span: 'x' } }], ...(assemble ? { assemble } : {}) },
  });
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  sectioned(['carrier', 'module']);
  setSizingDocument(sizing, '');
  try {
    engine();
    for (const guide of ['carrier', 'module']) for (const assemble of [undefined, [{ project: 'module', partner: 'carrier' }]]) {
      openWith(guide, world(assemble));
      syncConfigureSizing(true);
      syncMembers();
      const whole = listed(), before = memberRevision(), label = guide + (assemble ? ' with a partner' : ' alone');
      syncConfigureSizing(false);
      syncStageMembers();
      assert.deepEqual([memberProblems(), listed()], [[], whole], label);
      assert.equal(memberRevision() > before, !!assemble, label);
    }
    const lost = world([{ project: 'module', partner: 'carrier' }]);
    openWith('module', { ...lost, pair: { ...lost.pair, align: [{ project: 'module', datum: { occurrences: ['beam'], min: [-100, 0, 0], max: [100, 40, 20], span: 'x' } }] } });
    syncConfigureSizing(true);
    syncMembers();
    const refused = listed(), told = memberProblems();
    assert.equal(told.length, 1);
    syncConfigureSizing(false);
    syncStageMembers();
    assert.deepEqual([listed(), memberProblems()], [refused, told], 'a project Configure could not place stays out of the parts list');
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    reset();
  }
});

test('a project opened alone plays its guide beside its partner, and nothing else learns of it', async t => {
  t.mock.method(console, 'warn', () => undefined);
  const rules: PairMatrix = { ...pair, assemble: [{ project: 'module', partner: 'carrier', alone: 'K-100-100' }], rows: [...pair.rows, { target: { project: 'module', occurrences: ['stop'] }, cells: { pair: { both: 'out' } } }] };
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  sectioned(['carrier', 'module']);
  setSizingDocument(sizing, '');
  try {
    engine();
    const at = openWith('module', { ...base(), pair: rules }), carrier = at('carrier'), scene = must(carrier.cells[0], 'partner').group;
    scene.visible = false;
    scene.removeFromParent();
    setSlots([playbackSlot()]);
    const own = must(sides.module, 'module').matrix, config = { opt: 'O' }, size = {};
    setMatrix('MAT', own);
    setConfiguration('treeCfg', config);
    setConfiguration('cfgSize', size);
    syncMembers();
    const bill = listed(), seat = centre(playbackSlot(), 'left_end').toArray();
    const unchanged = (label: string) => {
      assert.ok(MATRIX_STATE.MAT === own && CONFIGURATION_STATE.treeCfg === config && CONFIGURATION_STATE.cfgSize === size, label);
      assert.deepEqual([slots().map(slot => slot.ds.id), listed(), memberProblems()], [['module'], bill, []], label);
    };
    setBeside({ pair: rules, partner: 'carrier', code: 'K-100-100', slots: [playbackSlot(), carrier] });
    carrier.ds.base = 'data/carrier/';
    setSizingDocument(null);
    const asked: string[] = [];
    await ensureStageSizing(path => { asked.push(path); return Promise.reject(new Error('offline')); });
    assert.deepEqual(asked.map(path => path.startsWith('data/carrier/')), [true], 'the sizes of the partner load before the first frame');
    setSizingDocument(sizing, '');
    syncStageMembers();
    const context = stageContext(() => true);
    showStageMembers(context);
    assert.deepEqual([...context.replaced], ['occ|stop'], 'the partner takes the place of its stand-in');
    assert.equal(scene.visible, true, 'the partner stands beside the guide');
    assert.deepEqual(centre(carrier, 'beam').toArray().map(Math.round), [0, 10, 10], 'where the pair places it');
    assert.deepEqual(centre(playbackSlot(), 'left_end').toArray(), seat, 'and the guide stays where it was');
    assert.equal(must(must(carrier.registry.get('occ|gone'), 'gone').meshes[0], 'gone').visible, false, 'without the parts the guide replaces');
    assert.equal(slotOf('carrier'), carrier, 'its parts keep their names and finishes');
    unchanged('while the guide plays');
    syncMembers();
    assert.equal(scene.parent, null, 'Configure shows the project alone');
    unchanged('back in Configure');
  } finally {
    setBeside(null);
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    reset();
  }
});

test('playing a guide changes neither the quantities of a placed copy nor the ends a STEP file is built from', () => {
  const side = (parts: string[], boxes: Side['boxes']): Side => ({ matrix: tree({ kind: ['A'] }, parts), boxes, bom: billOf(Object.fromEntries(parts.map(id => [id, id]))), names: { version: 1, names: {} }, hidden: [], notes: {}, paths: Object.fromEntries(parts.map(id => [id, id])) });
  const world: World = {
    sides: { foot: side(['pad', 'shelf'], { pad: [[0, 0, 0], [10, 10, 10]], shelf: [[0, 0, 0], [5, 5, 5]] }), plate: side(['sheet'], { sheet: [[0, 0, 0], [100, 100, 5]] }) },
    config: { 'foot.kind': 'A', 'plate.kind': 'A' },
    pair: { projects: ['foot', 'plate'], rows: [], align: [{ project: 'foot', paths: ['pad'], points: [{ at: [0, 0, 0] }, { at: [90, 0, 0] }] }], assemble: [{ project: 'foot', partner: 'plate' }] },
  };
  sectioned(['foot', 'plate']);
  try {
    for (const guide of ['foot', 'plate']) {
      openWith(guide, world);
      syncMembers();
      const bill = listed();
      assert.deepEqual(bill, [['foot', [['pad', 2]]], ['plate', [['sheet', 1]]]], guide);
      syncStageMembers();
      assert.deepEqual(listed(), bill, guide);
    }
    setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
    setSizingDocument(sizing, '');
    registerSizingEngine({ plan: () => ({ errors: [], write: () => '', undo: () => undefined }), datumBounds: () => ({ min: [-100, 0, 0], max: [100, 20, 20] }), beltLengths: () => { throw new Error('no belt'); } });
    const module = openWith('module', { ...base(), pair: { ...pair, assemble: [{ project: 'module', partner: 'carrier' }] } })('module');
    const offsets = () => [...must(memberStepAlignments(must(MATRIX_STATE.MAT, 'tree'), CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize).get('module')?.datumSpan, 'span').offsets];
    const before = offsets();
    assert.deepEqual(before, [['left_end', -50], ['right_end', 50], ['stop', 50]]);
    module.registry.forEach(entry => entry.meshes.forEach(mesh => mesh.position.x += 100));
    assert.deepEqual(offsets(), before, 'wherever the last step left the parts');
    const open = openWith('module', { sides: { carrier: must(sides.carrier, 'carrier'), module: must(sides.module, 'module') }, config: { supply: 'K', opt: 'O' }, pair: { projects: ['carrier', 'module'], rows: [], align: [{ project: 'carrier', datum: { occurrences: ['stop'], min: must(must(sides.module, 'module').boxes.stop, 'stop')[0], max: must(must(sides.module, 'module').boxes.stop, 'stop')[1] } }], assemble: [{ project: 'module', partner: 'carrier' }] } });
    const placed = () => must(must(memberStepAlignments(must(MATRIX_STATE.MAT, 'tree'), CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize).get('carrier'), 'carrier').poses[0], 'pose').elements.slice(12, 15);
    const still = placed();
    must(must(open('module').registry.get('occ|stop'), 'stop').meshes[0], 'stop').position.x += 20;
    assert.deepEqual(placed(), still, 'nor where it left the part the partner is placed by');
    const drawn = () => must(open('carrier').cells[0], 'carrier').group.position.toArray();
    must(must(open('module').registry.get('occ|stop'), 'stop').meshes[0], 'stop').position.x -= 20;
    syncMembers(true);
    const seated = drawn();
    must(must(open('module').registry.get('occ|stop'), 'stop').meshes[0], 'stop').position.x += 20;
    syncMembers(true);
    assert.deepEqual(drawn(), seated, 'and drawing the partner again in the middle of a step does not move it');
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    reset();
  }
});

test('a partner survives a part that spans both ends, stays off the bench, and never stops a guide that cannot use it', t => {
  const failures = t.mock.method(console, 'error', () => undefined);
  const rules: PairMatrix = { ...pair, assemble: [{ project: 'module', partner: 'carrier', alone: 'K-100-100' }] };
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  setSizingDocument(sizing, '');
  sectioned(['carrier', 'module']);
  try {
    engine();
    const at = openWith('module', { ...base(), pair: rules }), carrier = at('carrier'), module = at('module'), scene = must(carrier.cells[0], 'partner').group;
    const tool = new THREE.Mesh(new THREE.BoxGeometry(200, 5, 5), new THREE.MeshBasicMaterial());
    tool.userData = { partKey: 'occ|tool', cellVi: 0, seat: tool.position.clone() };
    must(module.cells[0], 'guide').group.add(tool);
    module.registry.set('occ|tool', { meshes: [tool], name: 'tool', comp: 'tool', occId: 'tool', path: 'tool', narrationOnly: true, sceneAsset: { descriptor: 'tool' } });
    syncStageMembers();
    assert.equal(carrier.placed, true, 'a tool across both ends stays where it is');
    assert.equal(tool.userData.placedSeat, undefined);
    assert.equal(framesMesh(must(carrier.registry.get('occ|beam')?.meshes[0], 'beam')), false);
    assert.equal(framesMesh(tool), true);
    showStageMembers({ ...stageContext(() => true), partners: new Set() });
    setSizingDocument({ ...sizing }, '');
    syncStageMembers();
    assert.equal(scene.visible, false, 'a bench step stays clean when the partner is placed again');

    const own = must(sides.module, 'module').matrix, keyed = structuredClone(must(sides.carrier, 'carrier').matrix);
    keyed.axes.push({ id: 'span', label: 'span', fromDimensions: ['build_x', 'build_y'], values: ['100X100', '200X200'].map(code => ({ code, label: code })) });
    const alone = (partnerTree: MatrixDocument, code = 'K-100-100') => {
      setSlots([playbackSlot()]);
      setMatrix('MAT', own);
      carrier.MAT = partnerTree;
      setBeside({ pair: rules, partner: 'carrier', code, slots: [playbackSlot(), carrier] });
      syncMembers();
      syncStageMembers();
    };
    alone(keyed);
    assert.equal(must(carrier.config, 'build').span, '100X100', 'a build named by its size keeps the parts of that size');
    assert.equal(failures.mock.callCount(), 0);
    setBeside({ pair: { ...rules, projects: ['carrier', 'other'] }, partner: 'carrier', code: 'K-100-100', slots: [playbackSlot(), carrier] });
    syncStageMembers();
    assert.equal(failures.mock.callCount(), 1, 'a pair that does not fit is reported once');
    syncStageMembers();
    assert.equal(failures.mock.callCount(), 1);
    assert.equal(stageContext(() => true).partners.size, 0);
  } finally {
    setBeside(null);
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setSizingDocument(null);
    reset();
  }
});

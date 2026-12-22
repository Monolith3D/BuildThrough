import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { ST } = await import('./state.js');
const { setMatrix } = await import('./state-matrix.js');
const { setModel, MODEL_STATE } = await import('./state-model.js');
const { setProject, PROJECT_STATE } = await import('./state-project.js');
const { setConfiguration, CONFIGURATION_STATE } = await import('./state-configuration.js');
const { setSequence } = await import('./state-sequence.js');
const { setAuthored } = await import('./state-authored.js');
const { setBuilderDocs } = await import('./state-builder-docs.js');
const { setPartNames } = await import('./part-names.js');
const { memberSlot, playbackSlot, setSlots } = await import('./member-slots.js');
const { combineMatrices } = await import('./pairs.js');
const { memberProblems, syncMembers } = await import('./members.js');
const { bomCsv, bomDonorOptions, bomSections, setBomDonor, setExactBeltLength } = await import('./bom.js');
const { installProjectSelectorHooks } = await import('./project-selector.js');
const { setDimensionSurfaceGate } = await import('./dimensions.js');
const { gantryBeltAnswer, registerSizingEngine, setSizingDocument, syncConfigureSizing } = await import('./configure-sizing.js');
const { setBuildState } = await import('./boot.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { must } = await import('./checked.js');
import type { MatrixDocument } from './matrix-document.js';
import type { MemberSlot } from './member-slots.js';
import type { PairMatrix } from './pairs.js';
import type { PartNamesDocument } from './part-names.js';
import type { BomSource } from './bom.js';
import type { SizingDocument } from './configure-sizing.js';

type Box = [[number, number, number], [number, number, number]];
interface Side { matrix: MatrixDocument; boxes: Record<string, Box>; bom: BomSource; names: PartNamesDocument; hidden: string[]; notes: Record<string, { links: { title: string; url: string }[] }> }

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

function openWith(guide: string) {
  ST.spreadRoot = new THREE.Group();
  ST._m4 = new THREE.Matrix4();
  setModel('registry', new Map());
  setModel('cells', []);
  setModel('BUILD', null);
  setModel('OCCURRENCE_SLOTS', new Map());
  setModel('OCCURRENCE_SLOT_REP', new Map());
  const list: MemberSlot[] = Object.entries(sides).map(([id, side]) => {
    const ds = datasetRow({ id, project: id }), primary = id === guide, sequence = { groups: [{ id: 'out_of_view', cfgExclude: true, members: side.hidden.map(occ => 'occ|' + occ) }] };
    if (primary) {
      setProject('projKey', id);
      setProject('dsKey', id);
      setProject('DS', ds);
      setBuilderDocs('_deliv', { bom: side.bom });
      setPartNames(side.names);
      setAuthored('AUTHORED', { geometryMeta: side.notes } as never);
      setSequence('SEQ', sequence as never);
    }
    const slot = primary ? playbackSlot() : memberSlot(id, ds), group = new THREE.Group();
    ST.spreadRoot.add(group);
    slot.cells[0] = { group, root: group };
    if (!primary) Object.assign(slot, { MAT: side.matrix, bom: side.bom, partNames: side.names, geometryMeta: side.notes, sequence, hides: (key: string) => side.hidden.includes(key.slice(4)) });
    for (const [occId, [min, max]] of Object.entries(side.boxes)) {
      const low = new THREE.Vector3(...min), high = new THREE.Vector3(...max), size = high.clone().sub(low), seat = low.add(high).multiplyScalar(0.5);
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(size.x, size.y, size.z), new THREE.MeshBasicMaterial());
      mesh.position.copy(seat);
      mesh.userData = { partKey: 'occ|' + occId, cellVi: 0, seat: seat.clone() };
      group.add(mesh);
      slot.registry.set('occ|' + occId, { meshes: [mesh], name: occId, comp: occId, occId, path: id, vi: 0, members: new Set([0]) });
    }
    return slot;
  });
  setSlots(list);
  setMatrix('MAT', combineMatrices(Object.entries(sides).map(([id, side]) => ({ id, label: id, matrix: side.matrix })), [pair], guide));
  setConfiguration('treeCfg', { supply: 'K', opt: 'O' });
  setConfiguration('cfgSize', { build_x: 200, build_y: 200 });
  setBuildState({ config: CONFIGURATION_STATE.treeCfg, variants: new Set([0]), vars: new Set([0]), vkeys: [], rows: [], exclude: new Set(guide === 'carrier' ? ['occ|gone'] : []) });
  return (id: string) => must(list.find(slot => slot.ds.id === id), id);
}
const centre = (slot: MemberSlot, id: string) => {
  const mesh = must(must(slot.registry.get('occ|' + id), id).meshes[0], id);
  mesh.updateWorldMatrix(true, false);
  return new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld);
};

test('a combined build has the same size, parts list and placement whichever of its guides is open', () => {
  const planned: unknown[] = [];
  setDimensionSurfaceGate({ available: (_, project) => project === 'carrier', offered: (_, project) => project === 'carrier' });
  registerSizingEngine({
    plan: (_doc, size) => {
      planned.push([PROJECT_STATE.DS.id, MODEL_STATE.registry.has('occ|beam'), { ...CONFIGURATION_STATE.treeCfg }.supply, size]);
      const mesh = must(MODEL_STATE.registry.get('occ|beam')?.meshes[0], 'beam');
      return { errors: [], write: () => { mesh.scale.x = size.x / 100; return String(size.x); }, undo: () => { mesh.scale.x = 1; } };
    },
    beltLengths: (_doc, config, x) => ({ drive: 'awd', widthMm: 9, perBeltMm: x, belts: 2, totalMm: 2 * x, purchaseM: config?.supply === 'K' ? x / 50 : 0 }),
  });
  setExactBeltLength(() => { const belt = gantryBeltAnswer(); return belt && !('unavailable' in belt) ? belt.purchaseM : belt; });
  installProjectSelectorHooks({
    projectsAddress: () => '', leaveForProjects() {}, crumbs: (_, label) => [{ label }],
    buildParts: project => Object.keys(sides).map(id => ({ label: id === 'carrier' ? 'Carrier' : 'Module', project: id, guide: id === project, fields: [] })),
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
    assert.deepEqual(planned, [['carrier', true, 'K', { x: 200, y: 200 }], ['carrier', true, 'K', { x: 200, y: 200 }]]);
    assert.equal(PROJECT_STATE.DS.id, 'module', 'the guide is itself again after the partner is sized');
  } finally {
    setDimensionSurfaceGate(null);
    registerSizingEngine(null);
    setExactBeltLength(null);
    setSizingDocument(null);
    installProjectSelectorHooks(null);
    setPartNames(null);
    setBuilderDocs('_deliv', null);
    setSequence('SEQ', null as never);
    setSlots([playbackSlot()]);
  }
});

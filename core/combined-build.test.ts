import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const { bomCsv, bomDonorOptions, bomNativeIssue, bomSections, generatedPackageFiles, setBomDonor, setExactBeltLength } = await import('./bom.js');
const { arrangePages, placementProblems } = await import('./build-scene.js');
const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { ensureSizingDocument, gantryBeltAnswer, registerSizingEngine, setSizingDocument, sizingDocument } = await import('./configure-sizing.js');
const { setDimensionSurfaceGate } = await import('./dimensions.js');
const { registerGeneratorPlugin } = await import('./project-plugins.js');
const { installProjectSelectorHooks } = await import('./project-selector.js');
const { beamSizing, billOf, configure, openBuild, tree } = await import('./build-scene.support.ts');
const { projectChoiceRows } = await import('../builder/reader-stages.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setMatrix } = await import('./state-matrix.js');
const { PROJECT_STATE, setProject } = await import('./state-project.js');
import type { SizingDocument } from './configure-sizing.js';
import type { PairMatrix } from './pairs.js';
import type { Side, World } from './build-scene.support.ts';

const carrier: Side = {
  matrix: tree({ supply: ['K', 'S'] }, ['beam', 'lid', 'bolt_1', 'bolt_2', 'gone'], { dimensions: ['build_x', 'build_y'].map(id => ({ id, label: id, min: 100, max: 200, step: 50, default: 100, surface: 'builder.configure-sizing' })) }),
  boxes: { beam: [[-50, 0, 0], [50, 20, 20]], lid: [[-5, 30, 0], [5, 40, 5]], bolt_1: [[-30, 0, 30], [-20, 5, 35]], bolt_2: [[20, 0, 30], [30, 5, 35]], gone: [[0, 0, 60], [5, 5, 65]] },
  bom: billOf({ beam: 'Beam', lid: 'Lid', bolt_1: 'Bolt', bolt_2: 'Bolt', gone: 'Old clamp' }, { supplies: [{ name: 'Belt', category: 'bought', unit: 'm', quantityFrom: 'beltLength' }] }),
  partNames: {
    version: 1, names: { Lid: 'Top lid' }, supplyAxis: 'supply', shops: [{ id: 'metal', name: 'Metal shop' }], ordering: { Beam: { shop: 'metal', spec: 'Anodised' } },
    kits: [{ id: 'kit', name: { '*': 'Bolt kit' }, material: 'K', contents: { '*': { Bolt: 2 } } }], donors: [{ id: 'old', label: 'old carrier', parts: [{ name: 'Beam', quantity: 1 }] }],
  },
  hidden: ['lid'], geometryMeta: { Lid: { links: [{ label: 'STL', url: 'https://github.com/example/lid/blob/main/lid.stl' }] } },
};
const slide: Side = { matrix: tree({ opt: ['O'] }, ['left', 'right', 'stop']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]], stop: [[45, 30, 0], [50, 35, 5]] }, bom: billOf({ left: 'End', right: 'End', stop: 'Stop' }), hidden: ['stop'] };
const pair = (min: number, max: number, assemble: PairMatrix['assemble'] = []): PairMatrix => ({
  projects: ['carrier', 'slide'], rows: [{ target: { project: 'carrier', occurrences: ['gone'] }, cells: { pair: { both: 'out' } }, replaces: true }], assemble,
  align: [{ project: 'slide', datum: { occurrences: ['beam'], min: [min, 0, 0], max: [max, 20, 20], span: 'x' } }],
});
const world = (more: Partial<World> = {}): World => ({ sides: { carrier, slide }, pairs: [pair(-50, 50)], size: { build_x: 200, build_y: 200 }, ...more });

setDimensionSurfaceGate({ available: () => true, offered: () => true });
setSizingDocument({ schema: 1, baselineMm: 100, containers: {}, parts: {}, belts: {} } as unknown as SizingDocument);
setExactBeltLength(() => { const belt = gantryBeltAnswer(); return belt && !('unavailable' in belt) ? belt.purchaseM : belt; });
const planned: unknown[] = [];
registerSizingEngine({
  ...beamSizing,
  plan(doc, size, project) { planned.push([project.dataset.id, project.config.supply, size]); return beamSizing.plan(doc, size, project); },
  beltLengths: (_doc, { x }, { config }) => ({ drive: 'awd', widthMm: 9, perBeltMm: x, belts: 2, totalMm: 2 * x, purchaseM: config.supply === 'K' ? x / 50 : 0 }),
});
const named = (ids: string[]) => installProjectSelectorHooks({
  projectsAddress: () => '', leaveForProjects() {}, crumbs: (_, label) => [{ label }], buildParts: project => ids.map(id => ({ label: id, project: id, guide: id === project })),
});
const listed = () => bomSections().map(({ label, categories }) => [label, categories.flatMap(([, items]) => items.map(item => [item.name, item.quantity]))]);
const inEvery = <T>(build: World, read: (guide: string) => T): T => {
  named(Object.keys(build.sides));
  const [first, ...rest] = Object.keys(build.sides).map(guide => { openBuild(guide, build); return read(guide); });
  for (const other of rest) assert.deepEqual(other, first);
  return first as T;
};

test('the parts list names the same kits, files, shops and reused parts whichever guide is open', () => {
  const { bill, csv, reused } = inEvery(world(), () => {
    const seen = { bill: listed(), csv: bomCsv(), donors: bomDonorOptions().map(donor => donor.id) };
    setBomDonor('old');
    const found = bomSections().flatMap(section => section.categories).filter(([category]) => category === 'reused').flatMap(([, items]) => items.map(item => item.name));
    setBomDonor('');
    return { ...seen, reused: found };
  });
  assert.deepEqual(bill, [['carrier', [['Bolt kit', 1], ['Beam', 1], ['Belt', 4], ['Lid', 1]]], ['slide', [['End', 2], ['Stop', 1]]]]);
  assert.match(csv, /Top lid,1,bought,,,https:\/\/github.com\/example\/lid/);
  assert.match(csv, /Metal shop/);
  assert.deepEqual(reused, ['Beam']);
});

test('the sizing plugin gets the project it sizes, whichever guide is open', () => {
  planned.length = 0;
  inEvery(world({ sides: { carrier: { ...carrier, choices: { supply: 'S' } }, slide } }), () => { configure(); return placementProblems(); });
  assert.deepEqual(planned, [['carrier', 'S', { x: 200, y: 200 }], ['carrier', 'S', { x: 200, y: 200 }]]);
});

test('a parts list leaves out a project that finds no place, whatever is or was drawn', () => {
  const bar: Side = { matrix: tree({ opt: ['O'] }, ['bar']), boxes: { bar: [[-90, 0, 0], [90, 20, 20]] }, bom: billOf({ bar: 'Bar' }) };
  const wide = (size: number, assemble?: PairMatrix['assemble']): World => ({ sides: { carrier, slide: bar }, pairs: [pair(-100, 100, assemble)], size: { build_x: size, build_y: size } });
  const stages = () => [() => undefined, configure, () => applyCanonicalConfigureState({ baseline: true }), arrangePages].map(stage => { stage(); return listed().map(([label]) => label); });
  for (const assemble of [[{ project: 'slide', partner: 'carrier' }], undefined]) {
    assert.deepEqual(inEvery(wide(200, assemble), stages), Array(4).fill(['carrier', 'slide']));
    for (const guide of ['slide', 'carrier']) { openBuild(guide, wide(100, assemble)); assert.deepEqual(placementProblems(), ['slide: A part crosses both ends.'], `with the guide of the ${guide} open`); }
    assert.deepEqual(stages(), Array(4).fill(['carrier']));
  }
});

test('each project lists its own options and sizes as when it stands alone, whichever guide is open', () => {
  const sides = { carrier: { ...carrier, choices: { supply: 'K' } }, slide: { ...slide, matrix: tree({ supply: ['S', 'K'], opt: ['O'] }, ['left', 'right', 'stop']), choices: { supply: 'S' } } }, said = (project?: string) => projectChoiceRows(project).map(({ label, value }) => [label, value]);
  const ofCarrier = (_: string, project = PROJECT_STATE.projKey) => project === 'carrier';
  setDimensionSurfaceGate({ available: ofCarrier, offered: ofCarrier });
  try {
    const together = inEvery(world({ sides }), () => Object.fromEntries(Object.keys(sides).map(id => [id, said(id)])));
    const both = { carrier: [['Build size', '200 \u00d7 200'], ['supply', 'K']], slide: [['supply', 'S'], ['opt', 'O']] };
    assert.deepEqual(together, both);
    for (const [id, own] of Object.entries({ carrier: { supply: 'K' }, slide: { supply: 'S', opt: 'O' } })) {
      setMatrix('MAT', sides[id as keyof typeof sides].matrix);
      setConfiguration('treeCfg', own);
      setProject('projKey', id);
      assert.deepEqual(said(), both[id as keyof typeof both], `${id} alone`);
    }
  } finally { setDimensionSurfaceGate({ available: () => true, offered: () => true }); }
});

test('a project that finds no place lists nothing at all: no supply, no sheet to cut, nothing to reuse', () => {
  registerGeneratorPlugin({ id: 'strip-maker', bomLines: () => [{ name: 'Strip', quantity: 1, include: '', componentId: 'strip' }], cutFiles: () => [{ name: 'strip.dxf', text: '', quantity: 1, include: '' }] });
  const bar: Side = { matrix: tree({ opt: ['O'] }, ['bar']), boxes: { bar: [[-90, 0, 0], [90, 20, 20]] }, bom: billOf({ bar: 'Bar' }), ds: { generated: 'strip-maker', derived: { bom: true } } };
  const wide = (size: number): World => ({ sides: { carrier, slide: bar }, pairs: [pair(-100, 100)], size: { build_x: size, build_y: size } });
  const said = () => [listed().flatMap(([, items]) => (items as [string, number][]).map(([name]) => name)).sort(), generatedPackageFiles().map(({ name }) => name), bomDonorOptions().length];
  assert.deepEqual(inEvery(wide(200), said), [['Bar', 'Beam', 'Belt', 'Bolt kit', 'Lid', 'Strip'], ['strip.dxf'], 1]);
  const alone = { carrier: [['Beam', 'Belt', 'Bolt kit', 'Lid'], [], 1], slide: [['Bar', 'Strip'], ['strip.dxf'], 0] };
  for (const [guide, own] of Object.entries(alone)) { openBuild(guide, wide(100)); assert.deepEqual(said(), own, guide); }
  const foot: Side = { matrix: tree({ opt: ['O'] }, ['pad']), boxes: { pad: [[0, 0, 0], [5, 5, 5]] }, bom: billOf({ pad: 'Pad' }) }, twice: PairMatrix = { projects: ['foot', 'slide'], rows: [], align: [{ project: 'foot', points: [{ at: [0, 0, 20] }, { at: [9, 0, 20] }] }] };
  named(['carrier', 'foot', 'slide']);
  for (const [size, pads] of [[200, 2], [100, 1]] as const) {
    const { sides, pairs, ...more } = wide(size);
    openBuild('foot', { ...more, sides: { ...sides, foot }, pairs: [...pairs, twice] });
    assert.deepEqual(listed().find(([label]) => label === 'foot'), ['foot', [['Pad', pads]]], 'a guide that would stand twice on it is listed as it is drawn');
  }
});

test('repeated, limited, unlisted and generated parts count the same in every guide', () => {
  const plate: Side = { matrix: tree({ size: ['A', 'B'] }, ['sheet']), choices: { size: 'B' }, boxes: { sheet: [[0, 0, 0], [100, 100, 5]] }, bom: billOf({ sheet: 'Sheet' }), partNames: { version: 1, names: { Panel: 'Cut panel' } }, ds: { generated: 'panel-maker', derived: { bom: true } } };
  const foot: Side = {
    matrix: tree({ size: ['A', 'B'] }, ['pad', 'nut', 'shelf', 'jig']), boxes: { pad: [[0, 0, 0], [10, 10, 5]], nut: [[2, 2, 5], [4, 4, 8]], shelf: [[20, 0, 0], [30, 10, 5]], jig: [[0, 0, 0], [5, 5, 5]] },
    bom: billOf({ pad: 'Pad', nut: 'Nut', shelf: 'Shelf', jig: 'Jig' }), paths: { pad: 'corner', nut: 'corner', shelf: 'middle', jig: 'corner' }, unlisted: ['jig'],
  };
  registerGeneratorPlugin({
    id: 'panel-maker', bomLines: ({ config }) => [{ name: 'Panel', quantity: config.size === 'B' ? 3 : 1, include: '', componentId: 'panel' }],
    cutFiles: ({ config }) => [{ name: `panel-${String(config.size)}.dxf`, text: '', quantity: 1, include: '' }],
  });
  const seen = inEvery({ sides: { foot, plate }, pairs: [{ projects: ['foot', 'plate'], rows: [], align: [{ project: 'foot', paths: ['corner'], points: [{ at: [0, 0, 0] }, { at: [90, 0, 0] }] }] }] }, () => ({ bill: listed(), files: generatedPackageFiles().map(file => file.name) }));
  assert.deepEqual(seen, { bill: [['foot', [['Nut', 2], ['Pad', 2]]], ['plate', [['Sheet', 1], ['Panel', 3]]]], files: ['panel-B.dxf'] });
});

test('a project with nothing to list hides no other list', () => {
  const bill = inEvery(world({ sides: { carrier, slide: { ...slide, unlisted: ['left', 'right', 'stop'] } } }), () => { const rows = listed(); assert.equal(bomNativeIssue(), null); return rows; });
  assert.deepEqual(bill.map(([label]) => label), ['carrier']);
});

test('sizing data of another project never stands in when the new one does not load', async t => {
  t.mock.method(console, 'warn', () => undefined);
  openBuild('carrier', world());
  setSizingDocument(sizingDocument(), 'data/other/');
  for (let turn = 0; turn < 2; turn++) assert.equal(await ensureSizingDocument(() => Promise.reject(new Error('offline'))), null);
  assert.equal(sizingDocument(), null);
});

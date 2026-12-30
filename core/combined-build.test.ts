import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hash: '' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const { bomCsv, bomDonorOptions, bomNativeIssue, bomOrdering, bomSections, bomShopGroups, configuredBom, generatedPackageFiles, setBomDonor } = await import('./bom.js');
const { arrangePages } = await import('./build-scene.js');
const { applyCanonicalConfigureState } = await import('./configure-state.js');
const { registerGeneratorPlugin, registerSupplyQuantity } = await import('./project-plugins.js');
const { installProjectSelectorHooks } = await import('./project-selector.js');
const { beamLength, beamSizer, billOf, configure, openBuild, tree, unplaced } = await import('./build-scene.support.ts');
const { ambiguousSheetRows } = await import('../builder/bom-details.js');
const { choiceBlocks, projectChoiceRows } = await import('../builder/reader-stages.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setMatrix } = await import('./state-matrix.js');
const { setProject } = await import('./state-project.js');
import type { PairMatrix } from './pairs.js';
import type { Side, World } from './build-scene.support.ts';

const asked: unknown[] = [];
const carrier: Side = {
  matrix: tree({ supply: ['K', 'S'] }, ['beam', 'lid', 'bolt_1', 'bolt_2', 'gone'], { dimensions: [beamLength] }),
  sizes: { sizer: { ...beamSizer, at(doc, of) { asked.push([of.project.id, of.project.config.supply, of.build.size.length]); return beamSizer.at(doc, of); } }, doc: {} },
  boxes: { beam: [[-50, 0, 0], [50, 20, 20]], lid: [[-5, 30, 0], [5, 40, 5]], bolt_1: [[-30, 0, 30], [-20, 5, 35]], bolt_2: [[20, 0, 30], [30, 5, 35]], gone: [[0, 0, 60], [5, 5, 65]] },
  bom: billOf({ beam: 'Beam', lid: 'Lid', bolt_1: 'Bolt', bolt_2: 'Bolt', gone: 'Old clamp' }, { supplies: [{ name: 'Belt', category: 'bought', unit: 'm', quantityFrom: 'beltLength' }] }),
  partNames: {
    version: 1, names: { Lid: 'Top lid' }, supplyAxis: 'supply', shops: [{ id: 'metal', name: 'Metal shop' }], ordering: { Beam: { shop: 'metal', spec: 'Anodised' } },
    kits: [{ id: 'kit', name: { '*': 'Bolt kit' }, material: 'K', contents: { '*': { Bolt: 2 } } }], donors: [{ id: 'old', label: 'old carrier', parts: [{ name: 'Beam', quantity: 1 }] }],
  },
  background: ['lid'], partDetails: { geometryMeta: { Lid: { links: [{ label: 'STL', url: 'https://github.com/example/lid/blob/main/lid.stl' }] } } },
};
const slide: Side = { matrix: tree({ opt: ['O'] }, ['left', 'right', 'stop']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]], stop: [[45, 30, 0], [50, 35, 5]] }, bom: billOf({ left: 'End', right: 'End', stop: 'Stop' }), background: ['stop'] };
const pair = (min: number, max: number, assemble: PairMatrix['assemble'] = []): PairMatrix => ({
  projects: ['carrier', 'slide'], rows: [{ target: { project: 'carrier', occurrences: ['gone'] }, cells: { pair: { both: 'out' } }, replaces: true }], assemble,
  align: [{ project: 'slide', datum: { occurrences: ['beam'], min: [min, 0, 0], max: [max, 20, 20], span: 'x' } }],
});
const world = (more: Partial<World> = {}): World => ({ sides: { carrier, slide }, pairs: [pair(-50, 50)], size: { length: 200 }, ...more });
registerSupplyQuantity('beltLength', ({ build: { size: { length = 0 } }, project: { config } }) => ({ quantity: config.supply === 'K' ? length / 50 : 0 }));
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

test('a preview of reuse changes the same donor group as the parts list control', () => {
  const withDonors = (side: Side, group: string, name: string) => ({ ...side, partNames: { ...side.partNames, version: 1 as const, names: {}, donors: [group, 'shared'].map(id => ({ id, label: id, parts: [{ name, quantity: 1 }] })) } });
  const sides = { carrier: withDonors(carrier, 'first', 'Beam'), slide: withDonors(slide, 'second', 'End') };
  const reused = inEvery(world({ sides }), () => {
    const from = (id?: string) => bomSections(undefined, id).flatMap(s => s.categories.filter(([cat]) => cat === 'reused').flatMap(([, items]) => items.map(it => it.name)));
    const projected = from('shared');
    assert.deepEqual(from(), []);
    setBomDonor('shared');
    assert.deepEqual(from(), projected);
    setBomDonor('');
    return projected;
  });
  assert.deepEqual(reused, ['Beam']);
});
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

test('one list holds what the projects share, says how many each needs and buys nothing twice', () => {
  const nut = { shop: 'metal', seller: 'Shop', url: 'https://shop.example/nut', option: 'M5', pack: 5 }, shops = [{ id: 'metal', name: 'Metal shop' }], boxes = (...ids: string[]) => Object.fromEntries(ids.map((id, i) => [id, [[i * 10, 0, 0], [i * 10 + 5, 5, 5]]])) as NonNullable<Side['boxes']>;
  const kits = [{ id: 'kit', name: { '*': 'Bolt kit' }, contents: { '*': { Nut: 2 } } }], rules = { categories: { default: 'self-sourced', order: ['printed', 'self-sourced', 'kit'] } };
  const side = (parts: Record<string, string>, partNames: NonNullable<Side['partNames']> | null, own: object = {}): Side => ({ matrix: tree({ opt: ['O'] }, Object.keys(parts)), boxes: boxes(...Object.keys(parts)), bom: { ...billOf(parts, own), data: Object.values(parts).map(name => ({ name, componentId: name, category: partNames ? 'self-sourced' : 'Parts' })) }, partNames });
  const sides = {
    a: side({ a1: 'Nut', a2: 'Nut', a3: 'Nut', a4: 'Screw' }, { version: 1, names: { Nut: 'Drop-in nut' }, shops, kits, ordering: { Nut: nut } }, rules),
    b: side({ b1: 'Slot nut', b2: 'Slot nut', b3: 'Fan', b4: 'Bolt' }, { version: 1, names: { Bolt: 'Screw' }, shops: [...shops, { id: 'fans', name: 'Fans' }], ordering: { 'Slot nut': nut, Fan: { shop: 'fans' }, Bolt: { shop: 'metal', spec: 'Fine thread' } } }, rules),
    c: side({ c1: 'Drop-in nut', c2: 'Screw' }, null),
  };
  const told = inEvery({ sides, pairs: ['b', 'c'].map(project => ({ projects: ['a', project], rows: [], align: [{ project, points: [{ at: [0, 0, 0] }] }] })) }, () => configuredBom().map(([category, rows]) => [category, rows.map(row => [row.quantity, row.uses?.map(({ label, quantity, from }) => [label, quantity, from].filter(Boolean).join(' '))])]));
  assert.deepEqual(told, [
    ['self-sourced', [[4, ['a 1', 'b 2', 'c 1', 'a 2 Bolt kit']], [1, ['b 1']], [2, ['a 1', 'c 1']], [1, ['b 1']]]],
    ['kit', [[1, ['a 1']]]],
  ], 'a nut of one shop under two names is one line, a screw said to be another is not');
  const [, rows = []] = configuredBom()[0] ?? [];
  assert.deepEqual(bomShopGroups(rows).map(([shop, items]) => [shop, items.length]), [['', 1], ['metal', 2], ['fans', 1]], 'every shop of every project');
  assert.match(bomCsv(), /"1x a, 2x b, 1x c",Drop-in nut,4,/);
  assert.match(bomCsv(), /Order 1 pack of 5/);
  const pairs: PairMatrix[] = [{ projects: ['a', 'b'], rows: [], align: [{ project: 'b', points: [{ at: [0, 0, 0] }] }] }];
  const nutIn = inEvery({ sides: { a: side({ a1: 'Drop-in nut' }, null), b: { ...sides.b, partNames: { version: 1, names: { 'Slot nut': 'Drop-in nut' }, shops, ordering: { 'Slot nut': nut } } } }, pairs }, () => configuredBom().flatMap(([, items]) => items).filter(row => (row.uses?.length ?? 0) > 1).map(row => row.uses?.map(({ label, quantity }) => `${label} ${quantity}`)));
  assert.deepEqual(nutIn, [['a 1', 'b 2']], 'the projects of a line stand as in Configure, also when only a later one names the shop');
  const sheet = { ...nut, url: 'https://shop.example/sheet' }, cut = (parts: Record<string, string>, ...names: string[]) => side(parts, { version: 1, names: {}, shops, ordering: Object.fromEntries(names.map(name => [name, sheet])) });
  const sheets = inEvery({ sides: { a: cut({ a1: 'Lower sheet', a2: 'Upper sheet', a3: 'Upper sheet' }, 'Lower sheet', 'Upper sheet'), b: cut({ b1: 'Upper sheet' }, 'Upper sheet') }, pairs }, () => configuredBom().flatMap(([, items]) => items).map(row => [row.name, row.quantity, row.uses?.map(({ label, quantity }) => `${label} ${quantity}`)]));
  assert.deepEqual(sheets, [['Lower sheet', 1, ['a 1']], ['Upper sheet', 3, ['a 2', 'b 1']]], 'what one project keeps apart stays apart, also from one shop page');
  const unlinked = inEvery({ sides: { a: cut({ a1: 'Lower sheet', a2: 'Upper sheet', a3: 'Upper sheet' }, 'Upper sheet'), b: cut({ b1: 'Lower sheet' }, 'Lower sheet') }, pairs }, () => configuredBom().flatMap(([, items]) => items).map(row => [row.name, row.quantity]));
  assert.deepEqual(unlinked, [['Lower sheet', 2], ['Upper sheet', 2]], 'also when a project links only one of them');
  const own = cut({ a1: 'Lower sheet', a2: 'Upper sheet', a3: 'Upper sheet' }, 'Lower sheet', 'Upper sheet'), reusing = { ...own, partNames: { ...own.partNames, version: 1 as const, names: {}, donors: [{ id: 'old', label: 'old printer', parts: [{ name: 'Lower sheet', quantity: 1 }] }] } };
  const reused = inEvery({ sides: { a: reusing, b: cut({ b1: 'Lower sheet' }, 'Lower sheet') }, pairs }, () => configuredBom(undefined, 'old').map(([category, items]) => [category, items.map(row => [row.name, row.quantity])]));
  assert.deepEqual(reused, [['reused', [['Lower sheet', 1]]], ['self-sourced', [['Lower sheet', 1], ['Upper sheet', 2]]]], 'and when one of them is reused');
  const twin = { ...side({ a1: 'one', a2: 'two' }, null), partNames: { version: 1 as const, names: { one: 'Clip', two: 'Clip' } } };
  assert.deepEqual(inEvery({ sides: { a: twin, b: side({ b1: 'Clip' }, null) }, pairs }, () => configuredBom().flatMap(([, items]) => items).map(row => [row.quantity, row.uses?.map(({ label, quantity }) => `${label} ${quantity}`)])), [[3, ['a 2', 'b 1']]], 'a project is named once on a line');
});

test('one shop offer is one line, whatever each project says about ordering it', () => {
  const shops = [{ id: 'metal', name: 'Metal shop' }], bought = (id: string, count: number, name: string, ordering?: object): Side => { const ids = Array.from({ length: count }, (_, i) => id + i); return { matrix: tree({ opt: ['O'] }, ids), boxes: Object.fromEntries(ids.map((part, i) => [part, [[i * 10, 0, 0], [i * 10 + 5, 5, 5]]])), bom: billOf(Object.fromEntries(ids.map(part => [part, name]))), partNames: { version: 1, names: {}, shops, ...(ordering && { ordering: { [name]: ordering } }) } }; };
  const offer = { seller: 'Shop', url: 'https://shop.example/rail', option: 'R-300' };
  const list = (sides: Record<string, Side>) => inEvery({ sides, pairs: Object.keys(sides).slice(1).map(project => ({ projects: ['a', project], rows: [], align: [{ project, points: [{ at: [0, 0, 0] }] }] })) }, () => configuredBom().flatMap(([, rows]) => bomShopGroups(rows).flatMap(([shop, items]) => items.map(row => [shop, row.quantity, bomOrdering(row)?.spec]))));
  const plain = bought('a', 1, 'Rail', offer), told = bought('b', 2, 'Rail', { ...offer, shop: 'metal', spec: 'Hardened' }), other = bought('c', 4, 'Rail', { ...offer, shop: 'metal', spec: 'Hardened steel' }), silent = bought('d', 8, 'Rail');
  assert.deepEqual(list({ a: plain, b: told, c: other, d: silent }), [['metal', 15, 'Hardened steel']], 'and the line keeps the group and the first specification a project gives');
  assert.deepEqual(list({ a: plain, b: bought('b', 2, 'Rail', { ...offer, option: 'R-400' }) }).map(([, count]) => count), [1, 2], 'another option is another part');
});

test('a tick of an older parts list never lands on another part', () => {
  const shops = [{ id: 'metal', name: 'Metal shop' }], bolt = (project: string, spec: string, count = 1): Side => ({ matrix: tree({ opt: ['O'] }, Array.from({ length: count }, (_, i) => project + i)), boxes: { [project + 0]: [[0, 0, 0], [5, 5, 5]] }, bom: billOf(Object.fromEntries(Array.from({ length: count }, (_, i) => [project + i, project + ' bolt']))), partNames: { version: 1, names: { [project + ' bolt']: 'Bolt' }, shops, ordering: { [project + ' bolt']: { shop: 'metal', seller: 'Shop', url: 'https://shop.example/' + spec, option: 'M5' } } } });
  const shared = (...counts: number[]) => {
    const [a = 1, b = 1, c = 1] = counts, sides = { a: bolt('a', 'steel', a), b: bolt('b', 'steel', b), c: bolt('c', 'titanium', c) };
    return inEvery({ sides, pairs: ['b', 'c'].map(project => ({ projects: ['a', project], rows: [], align: [{ project, points: [{ at: [0, 0, 0] }] }] })) }, () => [...ambiguousSheetRows()].map(key => (JSON.parse(key) as string[])[2]));
  };
  assert.deepEqual(shared(1, 1, 1), ['c'], 'one steel bolt of a former line reads like the one titanium bolt');
  assert.deepEqual(shared(1, 1, 3), [], 'no line reads like another');
});

test('a sizer gets the project it sizes, whichever guide is open', () => {
  asked.length = 0;
  inEvery(world({ sides: { carrier: { ...carrier, choices: { supply: 'S' } }, slide } }), () => { configure(); return unplaced(); });
  assert.ok(asked.length > 1);
  for (const one of asked) assert.deepEqual(one, ['carrier', 'S', 200]);
});

test('a parts list leaves out a project that finds no place, whatever is or was drawn', () => {
  const bar: Side = { matrix: tree({ opt: ['O'] }, ['bar']), boxes: { bar: [[-90, 0, 0], [90, 20, 20]] }, bom: billOf({ bar: 'Bar' }) };
  const wide = (size: number, assemble?: PairMatrix['assemble']): World => ({ sides: { carrier, slide: bar }, pairs: [pair(-100, 100, assemble)], size: { length: size } });
  const stages = () => [() => undefined, configure, () => applyCanonicalConfigureState({ baseline: true }), arrangePages].map(stage => { stage(); return listed().map(([label]) => label); });
  for (const assemble of [[{ project: 'slide', partner: 'carrier' }], undefined]) {
    assert.deepEqual(inEvery(wide(200, assemble), stages), Array(4).fill(['carrier', 'slide']));
    for (const guide of ['slide', 'carrier']) { openBuild(guide, wide(100, assemble)); assert.deepEqual(unplaced(), ['slide: A part crosses both ends.'], `with the guide of the ${guide} open`); }
    assert.deepEqual(stages(), Array(4).fill(['carrier']));
  }
});

test('each project lists its own options and sizes as when it stands alone, whichever guide is open', () => {
  const sides = { carrier: { ...carrier, choices: { supply: 'K' } }, slide: { ...slide, matrix: tree({ supply: ['S', 'K'], opt: ['O'] }, ['left', 'right', 'stop']), choices: { supply: 'S' } } }, said = (project?: string) => projectChoiceRows(project).map(({ label, value }) => [label, value]);
  const together = inEvery(world({ sides }), () => Object.fromEntries(Object.keys(sides).map(id => [id, said(id)])));
  const both = { carrier: [['supply', 'K'], ['Length', '200']], slide: [['supply', 'S'], ['opt', 'O']] };
  assert.deepEqual(together, both);
  for (const [id, own] of Object.entries({ carrier: { supply: 'K' }, slide: { supply: 'S', opt: 'O' } })) {
    setMatrix('MAT', sides[id as keyof typeof sides].matrix);
    setConfiguration('treeCfg', own);
    setProject('projKey', id);
    assert.deepEqual(said(), both[id as keyof typeof both], `${id} alone`);
  }
});

test('the choices of a combined build stand once, in the order of Configure, on the project that asks for them', () => {
  const length = (id: string, more: object = {}) => ({ ...beamLength, id, label: id, ...more }), sizes = ['length', 'depth'].map(id => length(id));
  const sides = {
    door: { ...slide, matrix: tree({ colour: ['RED', 'BLUE'], kind: ['LOW', 'HIGH'], hinge: ['LEFT'] }, ['left'], { dimensions: [...sizes, length('hood'), length('vent')] }), choices: { colour: 'BLUE', kind: 'HIGH', hinge: 'LEFT' } },
    frame: { ...slide, matrix: tree({ colour: ['RED', 'BLUE'], kind: ['THICK'] }, ['left', 'right', 'stop'], { dimensions: [...sizes, length('hood', { when: { colour: ['RED'] } })] }), choices: { colour: 'BLUE', kind: 'THICK' } },
  };
  const pairs: PairMatrix[] = [{ projects: ['door', 'frame'], align: [{ project: 'door', points: [{ at: [0, 0, 0] }] }], rows: ['RED', 'BLUE'].map(colour => ({ when: { 'frame.colour': [colour] }, cells: { 'door.colour': { [colour]: 'need' }, 'door.kind': { HIGH: 'need' } }, reason: 'The frame decides it.' })) }];
  const [blocks, alone] = inEvery({ sides, pairs, size: { length: 200, depth: 100, hood: 5, vent: 5 } }, () => [choiceBlocks().map(({ label, rows }) => [label, rows.map(row => row.label)]), projectChoiceRows('door').map(({ label }) => label)]);
  assert.deepEqual(blocks, [['frame', ['Build size', 'colour', 'kind']], ['door', ['kind', 'hinge', 'hood', 'vent']]], 'the colour and the shared sizes stand on the frame, another kind and one the frame does not use now stay on the door');
  const compact = (members: typeof sides) => inEvery({ sides: members, pairs, size: { length: 200, depth: 100 } }, () =>
    choiceBlocks(true).map(({ label, rows }) => [label, rows.map(row => row.id === 'size' ? row.value : row.label)]));
  assert.deepEqual(compact(sides), [['Shared', ['200 × 100', 'colour']], ['frame', ['kind']], ['door', ['kind', 'hinge', 'hood', 'vent']]]);
  assert.deepEqual(compact({ ...sides, door: { ...sides.door, matrix: { ...sides.door.matrix, dimensions: [] } } }),
    [['Shared', ['colour']], ['frame', ['200 × 100', 'kind']], ['door', ['kind', 'hinge']]], 'a project can be the only one with a size');
  assert.deepEqual(alone, ['colour', 'kind', 'hinge', 'length', 'depth', 'hood', 'vent'], 'the stages of a project still tell all of its own');
});

const asks = (label: string, values: Record<string, string>, more: object = {}) => ({ label, values: Object.entries(values).map(([code, shown]) => ({ code, label: shown })), ...more });
const asking = (axes: Record<string, ReturnType<typeof asks>>, choices: Record<string, string>): Side => ({ ...slide, matrix: { ...slide.matrix, axes: Object.entries(axes).map(([id, axis]) => ({ id, ...axis })) }, choices });
const under = (above: string, below: string, rows: PairMatrix['rows']): PairMatrix => ({ projects: [above, below], rows, align: [{ project: below, points: [{ at: [0, 0, 0] }] }] });
const toldIn = (sides: World['sides'], pairs: PairMatrix[], compact = false) => inEvery({ sides, pairs }, () => Object.fromEntries(choiceBlocks(compact).map(({ label, rows }) => [label, rows.map(row => row.label + ': ' + row.value)])));

test('a decided choice that reads the same as one above it stands once, whatever code each project gives it', () => {
  const sides = {
    door: asking({ finish: asks('finish', { N: 'Dark', C: 'Clear' }, { labelsWhen: { hinge: { L: { N: 'black' } } } }), hinge: asks('Hinge', { L: 'Left', R: 'Right' }) }, { finish: 'N', hinge: 'L' }),
    frame: asking({ finish: asks('Finish', { BK: 'Black', CL: 'Clear' }) }, { finish: 'BK' }),
  };
  const pairs = [under('frame', 'door', [['BK', 'N'], ['CL', 'C']].map(([on = '', to = '']) => ({ when: { 'frame.finish': [on] }, cells: { 'door.finish': { [to]: 'need' } } })))];
  assert.deepEqual(toldIn(sides, pairs), { frame: ['Finish: Black'], door: ['Hinge: Left'] });
  assert.deepEqual(toldIn(sides, pairs, true), { Shared: ['Finish: Black'], door: ['Hinge: Left'] });
  const heater = asking({ finish: asks('Finish', { B: 'Black', C: 'Clear' }) }, { finish: 'B' });
  assert.deepEqual(toldIn({ ...sides, heater }, [...pairs, under('frame', 'heater', []), under('heater', 'door', [])], true),
    { Shared: ['Finish: Black'], heater: ['Finish: Black'], door: ['Hinge: Left'] }, 'the middle project chose the same finish independently');
  assert.deepEqual(toldIn({ ...sides, heater }, [...pairs, under('heater', 'frame', [])], true),
    { heater: ['Finish: Black'], Shared: ['Finish: Black'], door: ['Hinge: Left'] }, 'the first project may also have an independent answer');
  assert.deepEqual(toldIn({ ...sides, door: { ...sides.door, choices: { finish: 'N', hinge: 'R' } } }, pairs), { frame: ['Finish: Black'], door: ['finish: Dark', 'Hinge: Right'] }, 'another name for it in this build is another answer');
});

test('a decided choice stays when a project that did not decide it has the same name and code for another answer', () => {
  const sides = {
    foot: asking({ size: asks('Size', { 2: '20 mm', 4: '40 mm', 5: '50 mm' }) }, { size: '5' }),
    frame: asking({ profile: asks('Profile', { 20: '2020', 40: '4040' }) }, { profile: '40' }),
    heater: asking({ size: asks('Size', { 1: '100W', 5: '500W' }) }, { size: '5' }),
  };
  const decided = under('frame', 'foot', [['20', '4'], ['40', '5']].map(([on = '', to = '']) => ({ when: { 'frame.profile': [on] }, cells: { 'foot.size': { [to]: 'need' } } })));
  const whole = { frame: ['Profile: 4040'], heater: ['Size: 500W'], foot: ['Size: 50 mm'] };
  assert.deepEqual(toldIn(sides, [decided, under('frame', 'heater', []), under('heater', 'foot', [])]), whole);
  assert.deepEqual(toldIn(sides, [decided, under('frame', 'heater', []), under('heater', 'foot', [{ cells: { 'foot.size': { 2: 'out' } } }])]), whole, 'also when that project only limits it');
});

test('a choice decided by the same choice above it stands once under any wording, down the whole chain', () => {
  const sides = {
    door: asking({ family: asks('Platform', { FI: 'Fixed', FL: 'Flying' }) }, { family: 'FL' }),
    frame: asking({ drive: asks('Drive', { W: 'Separate worm', B: 'Shared belt' }), family: asks('Platform', { FI: 'Fixed gantry', FL: 'Flying gantry' }), printer: asks('Printer', { FL: 'Tall', FI: 'Low' }) }, { drive: 'W', family: 'FL', printer: 'FL' }),
    gantry: asking({ drive: asks('Drive', { A: 'AWD' }), type: asks('Platform', { FL: 'V2' }) }, { drive: 'A', type: 'FL' }),
  };
  const pairs = [
    under('gantry', 'frame', [{ cells: { 'frame.drive': { W: 'need' }, 'frame.family': { FL: 'need' }, 'frame.printer': { FL: 'need' } } }]),
    under('frame', 'door', ['FI', 'FL'].map(code => ({ when: { 'frame.family': [code] }, cells: { 'door.family': { [code]: 'need' } } }))),
  ];
  assert.deepEqual(toldIn(sides, pairs, true), { Shared: ['Platform: Flying gantry (Flying, V2)'], gantry: ['Drive: AWD'], frame: ['Drive: Separate worm', 'Printer: Tall'] });
  assert.deepEqual(toldIn(sides, pairs), { gantry: ['Drive: AWD', 'Platform: V2'], frame: ['Drive: Separate worm', 'Printer: Tall'] }, 'another answer or another name stays');
});

test('combined sourcing puts shared lengths in axis order and keeps independent choices with their projects', () => {
  const dimensions = ['Build Y', 'Build X', 'Build Z', 'Extra'].map(label => ({ ...beamLength, id: label.slice(-1), label, min: 0, unit: 'mm' }));
  const withLengths = (id: string) => ({ ...slide, matrix: tree({ finish: ['Clear'], [id]: ['None'] }, ['left'], { dimensions }) });
  const sides = { door: withLengths('handle'), frame: withLengths('bracket') };
  const blocks = inEvery({ sides, pairs: [under('frame', 'door', [])], size: { X: 150, Y: 200, Z: 100, a: 0 } }, () =>
    choiceBlocks(true).map(({ label, rows }) => [label, rows.map(row => [row.label, row.value])]));
  assert.deepEqual(blocks, [
    ['Shared', [['Build size', '150 × 200 × 100 mm'], ['Extra', '0 mm']]],
    ['frame', [['finish', 'Clear'], ['bracket', 'None']]],
    ['door', [['finish', 'Clear'], ['handle', 'None']]],
  ]);
});

test('a project that finds no place lists nothing at all: no supply, no sheet to cut, nothing to reuse', () => {
  registerGeneratorPlugin({ id: 'strip-maker', bomLines: () => [{ name: 'Strip', quantity: 1, include: '', componentId: 'strip' }], cutFiles: () => [{ name: 'strip.dxf', text: '', quantity: 1, include: '' }] });
  const bar: Side = { matrix: tree({ opt: ['O'] }, ['bar']), boxes: { bar: [[-90, 0, 0], [90, 20, 20]] }, bom: billOf({ bar: 'Bar' }), ds: { generated: 'strip-maker', derived: { bom: true } } };
  const wide = (size: number): World => ({ sides: { carrier, slide: bar }, pairs: [pair(-100, 100)], size: { length: size } });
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

test('repeated, limited, twice drawn and generated parts count the same in every guide', () => {
  const plate: Side = { matrix: tree({ size: ['A', 'B'] }, ['sheet']), choices: { size: 'B' }, boxes: { sheet: [[0, 0, 0], [100, 100, 5]] }, bom: billOf({ sheet: 'Sheet' }), partNames: { version: 1, names: { Panel: 'Cut panel' } }, ds: { generated: 'panel-maker', derived: { bom: true } } };
  const foot: Side = {
    matrix: tree({ size: ['A', 'B'] }, ['pad', 'nut', 'shelf', 'jig'], { rows: [{ id: 'all', section: 's', cells: {}, occurrences: ['pad', 'nut', 'shelf', 'jig'], duplicates: ['jig'] }] }), boxes: { pad: [[0, 0, 0], [10, 10, 5]], nut: [[2, 2, 5], [4, 4, 8]], shelf: [[20, 0, 0], [30, 10, 5]], jig: [[0, 0, 0], [5, 5, 5]] },
    bom: billOf({ pad: 'Pad', nut: 'Nut', shelf: 'Shelf', jig: 'Jig' }),
  };
  registerGeneratorPlugin({
    id: 'panel-maker', bomLines: ({ project: { config } }) => [{ name: 'Panel', quantity: config.size === 'B' ? 3 : 1, include: '', componentId: 'panel' }],
    cutFiles: ({ project: { config } }) => [{ name: `panel-${String(config.size)}.dxf`, text: '', quantity: 1, include: '' }],
  });
  const seen = inEvery({ sides: { foot, plate }, pairs: [{ projects: ['foot', 'plate'], rows: [{ target: { project: 'foot', occurrences: ['shelf'] }, cells: { pair: { both: 'out' } } }], align: [{ project: 'foot', points: [{ at: [0, 0, 0] }, { at: [90, 0, 0] }] }] }] }, () => ({ bill: listed(), files: generatedPackageFiles().map(file => file.name) }));
  assert.deepEqual(seen, { bill: [['foot', [['Nut', 2], ['Pad', 2]]], ['plate', [['Sheet', 1], ['Panel', 3]]]], files: ['panel-B.dxf'] });
});

test('a supply is listed when a chosen row names it, one no row names in every build', () => {
  const matrix = tree({ size: ['A', 'B'] }, ['pad']), stock = ['Thin tube', 'Thick tube', 'Glue'].map(name => ({ name, category: 'bought', quantity: 1 }));
  matrix.rows.push(...[['A', 'Thin tube'], ['B', 'Thick tube']].map(([code = '', name = '']) => ({ id: name, name, section: 'all', cells: { size: { [code]: 'need' } }, smartObjects: ['supply|' + name] })));
  const foot: Side = { matrix, choices: { size: 'B' }, boxes: { pad: [[0, 0, 0], [10, 10, 5]] }, bom: billOf({ pad: 'Pad' }, { supplies: stock }) };
  assert.deepEqual(inEvery({ sides: { foot }, pairs: [] }, listed).map(([, items]) => items), [[['Glue', 1], ['Pad', 1], ['Thick tube', 1]]]);
});

test('a project with nothing to list hides no other list', () => {
  const bill = inEvery(world({ sides: { carrier, slide: { ...slide, matrix: tree({ opt: ['O'] }, [], { rows: [{ id: 'all', section: 's', cells: {}, occurrences: ['left', 'right', 'stop'], duplicates: ['left', 'right', 'stop'] }] }) } } }), () => { const rows = listed(); assert.equal(bomNativeIssue(), null); return rows; });
  assert.deepEqual(bill.map(([label]) => label), ['carrier']);
});

test('a fastener count that follows a size merges into one line across combined projects', () => {
  registerSupplyQuantity('sizedBolts', ({ build: { size: { length = 100 } } }) => ({ quantity: Math.floor(length / 25) }));
  const first: Side = {
    ...carrier, choices: { supply: 'S' },
    bom: billOf({ beam: 'Beam', lid: 'Lid', bolt_1: 'Bolt', bolt_2: 'Bolt', gone: 'Old clamp' }, { sized: { at: { length: 100 }, counts: { Bolt: 'sizedBolts' } } }),
  };
  const second: Side = { ...slide, bom: billOf({ left: 'Bolt', right: 'End', stop: 'Stop' }) };
  const merged = inEvery(world({ sides: { carrier: first, slide: second }, size: { length: 200 } }), () => configuredBom().flatMap(([, items]) => items.filter(item => item.name === 'Bolt').map(item => [item.quantity, item.uses?.map(({ project, quantity }) => [project, quantity])])));
  assert.deepEqual(merged, [[9, [['carrier', 8], ['slide', 1]]]], '8 sized bolts from one project and 1 bolt from the other merge into one combined row');
});

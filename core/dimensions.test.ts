// The sizes a project offers: their range and steps, the limits a choice sets, and their place in the address of a build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MatrixDocument } from './matrix-document.js';
import type { PairMatrix } from './pairs.js';

globalThis.location = { search: '', pathname: '/builder.html' } as unknown as Location;
const { configCode, parseConfigCode, readCode, resolveBuildConfig, singleBuildMatrix, sizeKeyed, unstoredSizeKey } = await import('./build-lanes.js');
const { formatBuilderHash, isConfigCode, parseBuilderHash } = await import('./builder-route.js');
const { at, must } = await import('./checked.js');
const { applyCfgCode, cfgCodeHonoured } = await import('./config-resolve.js');
const { applySizeKeys, clampDimension, configurableMatrix, dimensionApplies, dimensionCode, dimensionValues, effectiveDimension, effectiveDimensionValues, matrixDimensions, stepDimension, unstoredSizeText } = await import('./dimensions.js');
const { combineMatrices } = await import('./pairs.js');
const { CONFIGURATION_STATE, setConfiguration } = await import('./state-configuration.js');
const { setMatrix } = await import('./state-matrix.js');
const { cfgCode } = await import('./util.js');

const size = (id: string, min: number, max: number, step: number, value: number, more: object = {}) => ({ id, label: id, unit: 'mm', min, max, step, default: value, ...more });
const X = size('x', 150, 1000, 50, 350), SIZES = [X, size('y', 150, 1000, 50, 350), size('z', 150, 1000, 50, 250), size('riser', 0, 300, 50, 0)], DEFAULTS = { x: 350, y: 350, z: 250, riser: 0 };
const plain = { version: 1, axes: [{ id: 'mode', values: [{ code: 'A' }, { code: 'B' }] }, { id: 'latch', values: [{ code: 'Y' }, { code: 'N' }] }], rows: [], sections: [] }, sized = { ...plain, dimensions: SIZES }, config = { mode: 'A', latch: 'Y' };
/** Opens a matrix and reads a code into it, or gives the code of what is chosen. */
function open(matrix: object, chosen: Record<string, string> = {}, sizes: Record<string, number> | null = null): void {
  setMatrix('MAT', matrix as unknown as MatrixDocument);
  setConfiguration('treeCfg', { ...chosen });
  setConfiguration('cfgSize', sizes && { ...sizes });
}
const codeOf = (...build: Parameters<typeof open>) => { open(...build); return cfgCode(); };
const read = (matrix: object, code: string) => { open(matrix); return applyCfgCode(code) && [{ ...CONFIGURATION_STATE.treeCfg }, CONFIGURATION_STATE.cfgSize && { ...CONFIGURATION_STATE.cfgSize }]; };

test('a size is a whole number inside its range, and what is no number is the default', () => {
  assert.deepEqual([337, 337.4, '  420 ', 5, 99999, 'wide', '', null].map(value => clampDimension(X, value)), [337, 337, 420, 150, 1000, 350, 350, 350]);
  assert.deepEqual(([[337, 1], [337, -1], [350, 1], [350, -1], [1000, 1], [150, -1], [170, -1], [350, 0]] as const).map(([value, way]) => stepDimension(X, value, way)), [350, 300, 400, 300, 1000, 150, 150, 350], 'plus and minus go to the next step, never past the end');
  assert.deepEqual([matrixDimensions(null), matrixDimensions(plain), matrixDimensions(sized).length], [[], [], 4]);
  assert.deepEqual([dimensionValues(sized, { x: 400 }), dimensionValues(sized, null), dimensionValues(plain, { x: 400 })], [{ ...DEFAULTS, x: 400 }, DEFAULTS, {}]);
});

test('the sizes come after the choices in the code of a build, and an older code without them still opens', () => {
  const full = 'A-Y-400-350-300-0', chosen = { ...DEFAULTS, x: 400, z: 300 };
  assert.deepEqual([configCode(plain, config), configCode(sized, config), dimensionCode(plain, chosen), dimensionCode(sized, { x: 400, z: 300 })], ['A-Y', 'A-Y', '', '400-350-300-0']);
  assert.deepEqual([full, 'A-Y', 'A-Y-400'].map(code => readCode(sized, code)?.size), [chosen, {}, { x: 400 }]);
  assert.deepEqual([parseConfigCode(sized, full), readCode(plain, 'A-Y-400')?.size], [config, {}]);
  assert.deepEqual(['A-Y-420-wide', 'A-Y-5-99999'].map(code => { const found = read(sized, code); return found && found[1]; }), [{ ...DEFAULTS, x: 420 }, { ...DEFAULTS, x: 150, y: 1000 }]);
  assert.deepEqual([codeOf(plain, config), codeOf(sized, config, { x: 400, z: 300 })], ['A-Y', full]);
  assert.deepEqual([read(sized, full), read(sized, 'A-Y'), read(plain, 'A-Y')], [[config, chosen], [config, DEFAULTS], [config, null]]);
  const one = { ...sized, axes: [] };
  assert.deepEqual([readCode(one, 'ALL-400-350-300-0')?.size, readCode(one, 'ALL')?.size, codeOf(one, {}, { x: 400, z: 300 })], [chosen, {}, 'ALL-400-350-300-0']);
  assert.deepEqual([read(one, 'ALL-400-350-300-0'), read(one, full)], [[{}, chosen], false], 'a project without choices has a code too, and takes no other');
});

test('an address keeps the sizes with the code, and the stage and the step after it', () => {
  const code = 'A-B1-2-9-0-C-D-E1-E1-Y-Y', address = `#example/${code}-350-350-250-0/stage-alpha/3`, route = must(parseBuilderHash(address), 'the address');
  assert.deepEqual([isConfigCode(code), isConfigCode(code + '-350-350-250-0'), route.code, route.stage, route.step, formatBuilderHash(route)], [true, true, code + '-350-350-250-0', 'stage-alpha', 3, address]);
});

test('a size that has no meaning beside a choice counts as its default, and comes back with the other choice', () => {
  const riser = { ...at(SIZES, 3), when: { mode: ['A'] } }, gated = { ...plain, dimensions: [...SIZES.slice(0, 3), riser] }, held = { x: 400, riser: 100 };
  assert.deepEqual([[at(SIZES, 3), { mode: 'B' }], [riser, { mode: 'A' }], [riser, { mode: 'B' }], [riser, {}], [riser, null]].map(([own, chosen]) => dimensionApplies(own as typeof riser, chosen as Record<string, string>)), [true, true, false, true, true]);
  assert.deepEqual(['A', 'B'].map(mode => effectiveDimensionValues(gated, held, { mode }).riser), [100, 0]);
  assert.equal(dimensionValues(gated, held).riser, 100);
  assert.deepEqual([{ mode: 'A' }, { mode: 'B' }, undefined].map(chosen => dimensionCode(gated, held, chosen)), ['400-350-250-100', '400-350-250-0', '400-350-250-100']);
  assert.deepEqual(['B', 'A'].map(mode => codeOf(gated, { mode, latch: 'Y' }, held)), ['B-Y-400-350-250-0', 'A-Y-400-350-250-100']);
});

test('a choice can narrow the range of a size, set its steps, or fix it', () => {
  const x = size('x', 150, 500, 10, 300, { bounds: [{ when: { latch: ['Y'] }, min: 250, max: 350, step: 50, snap: true }] }), riser = size('riser', 0, 200, 10, 0, { bounds: [{ when: { latch: ['Y'] }, min: 0, max: 0 }] }), bounded = { ...plain, dimensions: [x, riser] };
  const { min, max, step, snap } = effectiveDimension(x, { latch: 'Y' });
  assert.deepEqual([effectiveDimension(x, { latch: 'N' }), [min, max, step, snap]], [x, [250, 350, 50, true]]);
  assert.deepEqual([clampDimension(x, 280, { latch: 'N' }), ...[280, 400, 200].map(value => clampDimension(x, value, { latch: 'Y' })), clampDimension(riser, 100, { latch: 'Y' })], [280, 300, 350, 250, 0]);
  assert.deepEqual([...([[250, 1], [350, 1], [300, -1]] as const).map(([value, way]) => stepDimension(x, value, way, { latch: 'Y' })), stepDimension(riser, 0, 1, { latch: 'Y' })], [300, 350, 250, 0]);
  const offGrid = size('w', 225, 330, 50, 225, { snap: true });
  assert.deepEqual([effectiveDimension(offGrid).max, stepDimension(offGrid, 225, 1), stepDimension(offGrid, 275, 1), stepDimension(offGrid, 275, -1)], [325, 275, 325, 225], 'steps count from the smallest size');
  const held = { x: 320, riser: 100 };
  assert.deepEqual([effectiveDimensionValues(bounded, held, config), effectiveDimensionValues(bounded, held, { ...config, latch: 'N' }), dimensionCode(bounded, held, config)], [{ x: 300, riser: 0 }, held, '300-0']);
  assert.deepEqual(read(bounded, 'A-Y-320-100'), [config, { x: 300, riser: 0 }]);
  assert.deepEqual(['A-Y-320-100', 'A-Y-300-0'].map(cfgCodeHonoured), [false, true], 'a link that asked for another size says so');
});

test('a choice made by the sizes follows them, also where no parts are stored for it', () => {
  const keyed = { id: 'size', label: 'Size', fromDimensions: ['x', 'y', 'z'], values: [{ code: '250X250X250' }, { code: '300X300X300', default: true }] }, family = { id: 'family', values: [{ code: 'P1', default: true }, { code: 'P2' }] }, tree = { ...plain, axes: [family, keyed], dimensions: SIZES.slice(0, 3) };
  assert.deepEqual([sizeKeyed(keyed), sizeKeyed({ ...family, fromDimensions: undefined }), configCode(tree, { family: 'P1', size: '300X300X300' }), parseConfigCode(tree, 'P2-300-300-300'), readCode(tree, 'P2-300X300X300')?.size], [true, false, 'P1', { family: 'P2' }, { x: 300, y: 300, z: 300 }]);
  assert.deepEqual([singleBuildMatrix({ ...tree, axes: [keyed] }), configurableMatrix({ ...tree, axes: [keyed] })], [true, true]);
  const follow = (mm: number) => { const chosen: Record<string, string> = { family: 'P1', size: '300X300X300' }; return [applySizeKeys(tree, chosen, { x: mm, y: mm, z: mm }), chosen.size, unstoredSizeKey(tree, chosen)?.id, resolveBuildConfig(tree, chosen).size]; };
  assert.deepEqual([follow(250), follow(320)], [[true, '250X250X250', undefined, '250X250X250'], [true, '320X320X320', 'size', '320X320X320']]);
  assert.match(unstoredSizeText('Fixture', '320X320X320', ['250X250X250', '300X300X300']), /320 × 320 × 320 mm.*250 × 250 × 250 mm/);
  assert.deepEqual([must(read(tree, 'P1-250X250X250') || null, 'the build')[0], cfgCodeHonoured('P1-250X250X250')], [{ family: 'P1', size: '250X250X250' }, true]);
});

test('Configure has something to choose only where it shows a choice', () => {
  const one = { id: 'build', values: [{ code: 'A' }] }, two = (id: string) => ({ id, values: [{ code: 'Y' }, { code: 'N' }] }), offers: [object | null, boolean][] = [[null, false], [{ axes: [] }, false], [{ axes: [one], dimensions: [{ ...X, min: 300, max: 300 }] }, false], [{ axes: [], dimensions: [X] }, true], [{ axes: [one, two('rail')] }, true],
    [{ axes: [one, two('with_doors')] }, false], [{ axes: [one], dimensions: [{ ...X }] }, true]];
  for (const [matrix, expected] of offers) assert.equal(configurableMatrix(matrix as Parameters<typeof configurableMatrix>[0]), expected, JSON.stringify(matrix));
});

test('a link from before an option opens the same build without a notice, alone and beside another project', () => {
  const later={id:'finish', values:[{code:'B', default:true}, {code:'N'}]}, grown={...sized, axes:[...plain.axes, later]};
  const open=(matrix: object, code: string) => {
    setMatrix('MAT', matrix as unknown as MatrixDocument);
    setConfiguration('treeCfg', {mode:'B', latch:'N', finish:'N'});
    setConfiguration('cfgSize', null);
    return [applyCfgCode(code), cfgCodeHonoured(code), cfgCode()];
  };
  assert.deepEqual(open(grown, 'A-Y-400-350-300-0'), [true, true, 'A-Y-B-400-350-300-0']);
  assert.deepEqual(open(grown, 'A-Y-B-400-350-300-0'), [true, true, 'A-Y-B-400-350-300-0']);
  assert.deepEqual(open(sized, 'A-Y-B-400-350-300-0'), [true, false, 'A-Y-350-400-350-300'], 'an option this site does not offer is read as today and says so');
  const beside=(carrier: typeof plain, rows: object[] = [], sizes: PairMatrix['sizes'] = []) => combineMatrices([{id:'carrier',label:'Carrier',matrix:carrier},{id:'module',label:'Module',matrix:{...plain,axes:[{id:'opt',values:[{code:'O'}]}]}}],[{projects:['carrier','module'],rows:rows as never,sizes}],'carrier');
  const combined=beside(grown);
  assert.deepEqual(open(combined, 'A-Y-400-350-300-0+O'), [true, true, 'A-Y-B-400-350-300-0+O']);
  assert.deepEqual(open(combined, 'A-Y-400-350-300-1+O').slice(1), [true, 'A-Y-B-400-350-300-1+O']);
  assert.deepEqual(open(combined, 'A-Y-B-9000-350-300-0+O').slice(1), [false, 'A-Y-B-1000-350-300-0+O'], 'a size out of range says so');
  assert.deepEqual(open(beside(grown, [{cells:{'carrier.finish':{B:'out'}}}]), 'A-Y-400-350-300-0+O'), [true, true, 'A-Y-N-400-350-300-0+O'], 'the other project rules the default out, so the new option gives way');
  const hat={...grown, dimensions:SIZES.map(d => d.id === 'riser' ? {...d, when:{mode:['B']}} : d)};
  assert.deepEqual([open(hat, 'A-Y-B-400-350-300-100'), open(beside(hat), 'A-Y-B-400-350-300-100+O')], [[true, false, 'A-Y-B-400-350-300-0'], [true, false, 'A-Y-B-400-350-300-0+O']], 'a size that has no meaning beside a choice is shown at its default and says so');
  assert.deepEqual(open(beside(sized), 'A-Y-B-400-350-300-0+O'), [true, false, 'A-Y-350-400-350-300+O'], 'an option this site does not offer opens the nearest build and says so');
  assert.deepEqual(open(beside(grown, [], [{dim:'x', min:400, max:1000}]), 'A-Y-350-350-250-0+O'), [true, false, 'A-Y-B-400-350-250-0+O'], 'a size the pair does not allow is held at its limit and says so');
});

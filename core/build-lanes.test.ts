// The choices of a decision matrix: which go together, what gives way, how a build is named, and the code in its address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCodeFieldLetters, axisValueLabel, buildConfigAllowed, buildConfigLabel, buildConfigState, canonicalBuildConfig, codeFieldsOf, codePositions, configCode, fieldOnTab, fieldTab, hasGuide, matrixBuildConfigs, optionExclusions, parseConfigCode, readCode, resolveAxisValue, resolveBuildConfig, SINGLE_BUILD_CODE, type BuildConfig, type BuildMatrix, type MatrixAxis } from './build-lanes.js';
import { at } from './checked.js';
import type { MatrixRow } from './matrix-selection-domain.js';

/** A choice with its values. A value written `code:Label` has a name, and `*` marks the default. */
const axis = (id: string, codes: string, more: object = {}) => ({ id, values: codes.split(' ').map(text => { const [code = '', label] = text.replace('*', '').split(':'); return { code, ...(label !== undefined && { label }), ...(text.includes('*') && { default: true }) }; }), ...more });
/** What a value of a choice rules out. */
const rule = (choice: string, out: Record<string, string>, more: object = {}): MatrixRow => { const [optAxis = '', optCode = ''] = choice.split('='); return { kind: 'option', optAxis, optCode, cells: Object.fromEntries(Object.entries(out).map(([id, codes]) => [id, Object.fromEntries(codes.split(' ').map(code => [code, 'out']))])), ...more }; };

test('a build is allowed when no choice rules out another, and a choice without a value left does not count', () => {
  const plain = { axes: [axis('size', 'small:Small large:Large'), axis('mount', 'wall:Wall rail:Rail')], rows: [rule('size=large', { mount: 'rail' })] };
  assert.deepEqual([buildConfigAllowed(plain, { size: 'large', mount: 'rail' }), matrixBuildConfigs(plain).length, buildConfigLabel(plain, { size: 'small', mount: 'wall' })], [false, 3, 'Small · Wall']);
  const dependent = { axes: [axis('shape', 'round:Round* square:Square'), axis('layout', 'compact:Compact* wide:Wide'), axis('joint', 'fixed:Fixed* hinged:Hinged'), axis('cover', 'open:Open* closed:Closed')], rows: [rule('shape=square', { joint: 'fixed hinged' }), rule('layout=compact', { cover: 'open closed' })] };
  const config = { shape: 'square', layout: 'compact', joint: 'hinged', cover: 'closed' };
  assert.deepEqual([buildConfigAllowed(dependent, config), matrixBuildConfigs(dependent).length, canonicalBuildConfig(dependent, config)], [true, 9, { ...config, joint: 'fixed', cover: 'open' }]);
  assert.deepEqual([{ ...config, layout: 'wide' }, { ...config, shape: 'round' }].map(own => buildConfigLabel(dependent, own)), ['Square · Wide · Closed', 'Round · Compact · Hinged'], 'nor is it in the name of the build');
});

test('an option without a guide closes the builds that ask for it, not those where its choice does not count', () => {
  const tree = { axes: [axis('shape', 'round square'), axis('joint', 'fixed hinged')], rows: [rule('shape=square', { joint: 'fixed hinged' }), rule('joint=fixed', {}, { guide: false })] };
  assert.deepEqual(matrixBuildConfigs(tree).map(config => [config.shape, config.joint, hasGuide(tree, config)]), [['round', 'fixed', false], ['round', 'hinged', true], ['square', 'fixed', true]]);
  const some = { ...tree, rows: [rule('joint=fixed', {}, { guide: false, when: { shape: ['square'] } })] };
  assert.deepEqual(['round', 'square'].map(shape => hasGuide(some, { shape, joint: 'fixed' })), [true, false], 'a row for some builds closes only those');
  assert.equal(hasGuide(null, {}), true);
});

test('a choice that is ruled out moves to the next one, unless it was just picked, then the other one moves', () => {
  const tree = { axes: [axis('size', 'small large'), axis('mount', 'wall rail fixed floating')], rows: [rule('size=small', { mount: 'fixed floating' }), rule('size=large', { mount: 'rail' })] }, input = { size: 'small', mount: 'fixed' };
  const cases: [Record<string, string>, string | undefined, Record<string, string>][] = [[{ size: 'small', mount: 'wall' }, undefined, { size: 'small', mount: 'wall' }], [input, undefined, { size: 'small', mount: 'wall' }], [input, 'mount', { size: 'large', mount: 'fixed' }],
    [{ size: 'large', mount: 'rail' }, 'mount', { size: 'small', mount: 'rail' }], [{ size: 'large', mount: 'rail' }, 'size', { size: 'large', mount: 'wall' }]];
  for (const [config, picked, expected] of cases) assert.deepEqual(resolveBuildConfig(tree, config, picked), expected, JSON.stringify([config, picked]));
  assert.deepEqual(input, { size: 'small', mount: 'fixed' }, 'what is given stays as it is');
  const noRoom = { axes: [axis('a', 'a1 a2'), axis('b', 'b1 b2')], rows: [rule('a=a1', { b: 'b2' }), rule('a=a2', { b: 'b2' })] }, found = resolveBuildConfig(noRoom, { a: 'a1', b: 'b2' }, 'b');
  assert.deepEqual([found, buildConfigAllowed(noRoom, found)], [{ a: 'a1', b: 'b1' }, true], 'a pick nothing can make room for gives way itself');
  assert.deepEqual(resolveBuildConfig({ axes: [] }, { a: 'x' }), { a: 'x' });
});

const X = { codeFields: ['x', 'y'], values: ['X1_Y1', 'X1_Y2', 'X2_Y2'].map(code => ({ code, codeParts: code.split('_') })) };
test('a rule can depend on a third choice, says why it applies, and keeps as much of a double choice as it can', () => {
  const rules = { axes: [axis('a', 'a1 a2 a3'), axis('b', 'b1 b2'), { id: 'c', ...X }], rows: [rule('a=a1', {}, { cells: { b: { b1: 'need', b2: 'out' } } }), rule('a=a2', { b: 'b2' }), rule('b=b2', { a: 'a2' }), rule('a=a3', { c: 'X1_Y1' }, { when: { b: ['b1'] } }), rule('b=b1', { c: 'X1_Y1' })] };
  const why: string[] = [], out = optionExclusions(rules, { a: 'a1', b: 'b1', c: 'X1_Y1' }, (key, { id }) => why.push(`${id}: ${key}`));
  assert.deepEqual([[...out].sort(), why], [['b|b2', 'c|X1_Y1'], ['a: b|b2', 'b: c|X1_Y1']]);
  assert.equal(optionExclusions(rules, { a: 'a3', b: 'b2', c: 'X1_Y1' }).has('c|X1_Y1'), false);
  assert.equal(buildConfigState(rules, { a: 'unknown', b: 'b1', c: 'X1_Y2' }).valid, false);
  const picked = resolveBuildConfig(rules, { a: 'a1', b: 'b2', c: 'X1_Y2' }, 'b');
  assert.deepEqual([picked.a, picked.b, resolveBuildConfig(rules, { a: 'a3', b: 'b1', c: 'X1_Y1' }).c], ['a3', 'b2', 'X1_Y2']);
});

test('a field is on the page of a project that is in the build, and a value can have another name beside another project', () => {
  const mode = axis('mode', 'S:Single D', { tab: 'core', labelsWhen: { addon: { Y: { S: 'Single beside it' } } } }), tabbed: BuildMatrix = { tabs: [{ id: 'core', label: 'Core' }, { id: 'addon', label: 'Addon' }], axes: [mode] };
  const named = (code: number | null, config: BuildConfig) => axisValueLabel(mode, code === null ? null : mode.values[code], config);
  assert.deepEqual([['gone', 'addon'], ['core', 'addon'], ['gone']].map(tabs => fieldTab(tabbed, { tabs })), ['addon', 'core', 'gone']);
  assert.deepEqual([fieldOnTab({ tab: 'core' }, 'core'), fieldOnTab({ tab: 'core' }, 'addon'), fieldOnTab({}, 'addon')], [true, false, true]);
  assert.deepEqual([named(0, { addon: 'Y' }), named(0, { addon: 'N' }), named(null, {}), named(1, {})], ['Single beside it', 'Single', '', 'D']);
});

const PROFILE = { id: 'profile', codeFields: ['front', 'rear'], values: ['A1 A1', 'A1 B1', 'B1 B1'].map(parts => ({ code: parts.replace(' ', '_'), codeParts: parts.split(' ') })) };
const coded: BuildMatrix = { axes: [axis('material', 'M:Machined P:Printed'), PROFILE, axis('latch', 'Y N')], codeOrder: ['rear', 'material', 'ghost', 'front', 'rear'] };
test('the code of a build reads back as the same build, in any spelling, and a wrong one is refused', () => {
  const config = { material: 'M', profile: 'A1_B1', latch: 'Y' }, one = { axes: [] };
  assert.deepEqual([codeFieldsOf(PROFILE), codeFieldsOf({ id: 'x', values: [], codeFields: ['', 'a'] }), codePositions(coded)], [['front', 'rear'], ['a'], ['rear', 'material', 'front', 'latch']]);
  assert.equal(configCode(coded, config), 'B1-M-A1-Y');
  assert.deepEqual(['B1-M-A1-Y', 'b1-m-a1-y', 'B1-M'].map(code => parseConfigCode(coded, code)), [config, config, null]);
  assert.deepEqual([configCode(one, {}), configCode({}, {}), configCode(null, {})], [SINGLE_BUILD_CODE, SINGLE_BUILD_CODE, ''], 'a project without choices has one build');
  assert.deepEqual([SINGLE_BUILD_CODE, 'all-250', '', 'M'].map(code => parseConfigCode(one, code)), [{}, {}, null, null]);
  assert.equal(parseConfigCode(null, SINGLE_BUILD_CODE), null);
  assert.deepEqual([configCode(coded, { ...config, profile: 'UNKNOWN' }), configCode(coded, { material: 'M', profile: 'A1_B1' }), configCode({ axes: [axis('x', 'a')] }, { x: 'raw' })], ['', '', 'RAW']);
});

test('a choice made of two letters is changed one letter at a time', () => {
  const config = { material: 'M', profile: 'A1_A1', latch: 'Y' }, ruled = { ...coded, rows: [rule('material=P', { profile: 'B1_B1' })] }, resolve = (own: BuildConfig, letters: Record<string, string>) => resolveAxisValue(ruled, own, PROFILE, letters);
  applyCodeFieldLetters(coded, config, { rear: 'B1' });
  assert.equal(config.profile, 'A1_B1');
  assert.equal(canonicalBuildConfig(coded, { material: 'M', front: 'B1', rear: 'B1', latch: 'Y' }).profile, 'B1_B1');
  assert.deepEqual([resolve({ material: 'P', profile: 'A1_B1' }, { front: 'B1', rear: 'B1' }), resolve({ material: 'M', profile: 'A1_B1' }, { front: 'A1' }), resolve({ material: 'M' }, { front: 'ZZ', rear: 'ZZ' }), resolveAxisValue(ruled, {}, null, {})], ['A1_B1', 'A1_B1', 'A1_A1', null]);
});

/** Every build by trying all choices together, to compare the quick way with. */
function tried(matrix: BuildMatrix | null): BuildConfig[] {
  const axes = Array.isArray(matrix?.axes) ? matrix.axes : [], found = new Map<string, BuildConfig>();
  if (!axes.length) return [];
  for (const config of axes.reduce<BuildConfig[]>((all, { id, values }) => all.flatMap(own => values.map(({ code }) => ({ ...own, [id]: code }))), [{}])) {
    const canonical = canonicalBuildConfig(matrix, config), key = axes.map(({ id }) => String(canonical[id] || '')).join('|');
    if (buildConfigAllowed(matrix, canonical) && !found.has(key)) found.set(key, canonical);
  }
  return [...found.values()];
}
const same = (matrix: unknown) => { const before = structuredClone(matrix); assert.deepEqual(matrixBuildConfigs(matrix as BuildMatrix), tried(matrix as BuildMatrix)); assert.deepEqual(matrix, before); };
const bit = (id: string) => axis(id, '0 1');
test('the builds of a matrix are those all choices together give, in the same order', () => {
  for (const axes of [[], [{ id: 'empty', values: [] }, bit('b')], [bit('a'), bit('a'), bit('b')], [axis('a', 'x|y x'), bit('b')], [{ id: 'a', values: [{ code: '' }, { code: '1' }, { code: '1' }] }, bit('b')], [bit('__proto__'), bit('b')]]) same({ axes });
  for (const odd of [null, {}, { axes: [bit('a'), bit('b')], rows: {} }, { axes: [bit('1'), bit('x')], rows: [{ kind: 'option', optAxis: 1, optCode: 1, cells: { x: { 1: 'out' } } }] }]) same(odd);
  for (const when of [{}, { a: ['1'] }, { a: ['0'], d: ['1'] }]) same({ axes: ['a', 'b', 'c', 'd'].map(bit), rows: [rule('b=1', { d: '0' })], constraints: [{ cells: { c: { 0: 'out' }, b: { 1: 'out' } }, when, reason: '' }, { cells: { gone: { 1: 'out' } }, when: { gone: ['1'] }, reason: '' }] });
  same({ axes: ['a', 'b', 'c', 'd'].map(bit), rows: [rule('a=1', { c: '0 1' }), rule('b=0', { d: '0' }), rule('c=0', { a: '1' })] });
  let seed = 1234567;
  const random = (n: number) => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed % n; };
  for (let trial = 0; trial < 250; trial++) {
    // Rules that never meet, that go in circles, and that go one way.
    const axes = Array.from({ length: 2 + random(5) }, (_, i) => bit('a' + String(i))), meets = (a: string, b: string) => trial % 3 !== 0 || Number(a.slice(1)) % 2 === Number(b.slice(1)) % 2;
    const rows = axes.flatMap(({ id, values }) => values.map(({ code }) => rule(`${id}=${code}`, Object.fromEntries(axes.filter(other => meets(id, other.id)).map(other => [other.id, other.values.filter(() => random(6) === 0).map(value => value.code).join(' ')]).filter(([, codes]) => codes)) as Record<string, string>)));
    same({ axes, rows: trial % 7 ? rows : [...rows, { ...at(rows, 0), cells: {} }] });
  }
});

test('a matrix with four thousand million combinations gives its 65,536 builds at once', () => {
  const pairs = Array.from({ length: 16 }, (_, i) => String(i)), axes = pairs.flatMap(i => [bit('s' + i), bit('t' + i)]), rows = pairs.flatMap(i => ['0', '1'].map(code => rule(`s${i}=${code}`, { ['t' + i]: '0 1' })));
  const builds = matrixBuildConfigs({ axes, rows });
  assert.equal(builds.length, 65536);
  assert.ok(builds.every((build, n) => pairs.every(i => build['s' + i] === String((n >>> (15 - Number(i))) & 1) && build['t' + i] === '0')));
  at(builds, 0).s0 = 'edited';
  assert.equal(at(builds, 1).s0, '0', 'each build is its own');
  assert.deepEqual(matrixBuildConfigs({ axes: [...axes, { id: 'empty-last', values: [] }], rows }), []);
});

// A project that gets a new option gets it as the last letter of its codes, in front of the sizes.
const option = (id: string, codes: string, more: object = {}): MatrixAxis => ({ id, values: codes.split(' ').map(code => ({ code: code.replace('*', ''), ...(code.endsWith('*') && { default: true }) })), ...more });
const size = (id: string, min = 150, max = 500) => ({ id, min, max, step: 50, default: 250 });
const MATERIAL = option('material', 'M P'), SHAFT = option('shaft', '0 2'), EDITION = option('edition', '2_0 2_1*');
const GUARD = { id: 'guard', codeFields: ['front', 'rear'], values: [{ code: 'LL', codeParts: ['L', 'L'] }, { code: 'TT', codeParts: ['T', 'T'], default: true }] };
const project = (axes: MatrixAxis[], dimensions = [size('x'), size('y')], rows: MatrixRow[] = []): BuildMatrix => ({ axes, dimensions, rows });
const old = project([MATERIAL, SHAFT]), both = project([MATERIAL, SHAFT, EDITION, GUARD]);
/** The build a code opens, its sizes, and whether it was read without a doubt. */
const read = (matrix: BuildMatrix, code: string) => { const found = readCode(matrix, code); return found && [Object.values(parseConfigCode(matrix, code) ?? {}).join(' '), Object.entries(found.size).map(([id, mm]) => id + '=' + String(mm)).join(' '), found.exact]; };

test('a code without its last options, its last sizes or both opens with their defaults', () => {
  for (const [code, build, sizes] of [
    ['P-2-300-350', 'P 2 2_1 TT', 'x=300 y=350'], ['p-2', 'P 2 2_1 TT', ''], ['P-2-300', 'P 2 2_1 TT', 'x=300'], ['P-2-2_0-300-350', 'P 2 2_0 TT', 'x=300 y=350'],
    ['P-2-2_0-L-L-300-350', 'P 2 2_0 LL', 'x=300 y=350'], ['P-2-2_0-L-L-300', 'P 2 2_0 LL', 'x=300'], ['ALL-300-350', 'M 0 2_1 TT', 'x=300 y=350'], ['ALL', 'M 0 2_1 TT', ''],
  ] as const) assert.deepEqual(read(both, code), [build, sizes, true], code);
  assert.equal(configCode(both, parseConfigCode(both, 'P-2-300-350')), 'P-2-2_1-T-T');
  for (const code of ['300-350', 'X-9', 'P-X', 'P-2-9_9']) assert.equal(readCode(both, code), null, code);
});

test('an older code keeps its options and its sizes when a size lies beyond the limits of today', () => {
  for (const [code, build, sizes] of [
    ['P-2-700-350', 'P 2 2_1 TT', 'x=700 y=350'], ['P-2-700', 'P 2 2_1 TT', 'x=700'], ['P-2-100-350', 'P 2 2_1 TT', 'x=100 y=350'], ['P-2-2_0-700-350', 'P 2 2_0 TT', 'x=700 y=350'], ['P-2-2_0-L-L-700-350', 'P 2 2_0 LL', 'x=700 y=350'],
    ['P-2-2_0-100-350', 'P 2 2_0 TT', 'x=100 y=350'], ['P-2-2_0-350-100', 'P 2 2_0 TT', 'x=350 y=100'], ['P-2-2_0-100-100', 'P 2 2_0 TT', 'x=100 y=100'], ['P-2-2_0-700-100', 'P 2 2_0 TT', 'x=700 y=100'],
  ] as const) assert.deepEqual(read(both, code), [build, sizes, false], code);
  const last = [option('a', 'P X'), option('b', '2 9'), option('c', 'E F'), option('d', 'S T'), option('e', 'B N')], wide = project(last, [size('x'), size('y'), size('z')]);
  for (const missing of [1, 2, 3]) for (let mix = 0; mix < 27; mix++) {
    const front = 'P-9-F-T-N'.split('-').slice(0, 5 - missing), sizes = [0, 1, 2].map(i => at([100, 300, 700], Math.floor(mix / 3 ** i) % 3)), code = [...front, ...sizes].join('-');
    assert.deepEqual(read(wide, code)?.slice(0, 2), [[...front, ...['P', '2', 'E', 'S', 'B'].slice(5 - missing)].join(' '), sizes.map((mm, i) => at(['x', 'y', 'z'], i) + '=' + String(mm)).join(' ')], code);
  }
});

test('a code of another project is no build, and one with a single unknown option is still read', () => {
  const other = project([option('a', 'P X'), option('b', '2 9'), option('c', 'E F'), option('d', '15 20'), option('e', 'B N')]);
  for (const [matrix, code] of [[both, 'A-B-C-D-E-F-G'], [both, 'K-20-20-M-300-350'], [other, 'P-2-M-N-300-300-300'], [other, 'P-X-300-350'], [old, 'Q-9-300-350'], [project([MATERIAL]), 'P-20-20-M-N-300-350'], [project([MATERIAL]), 'Q']] as const) assert.equal(readCode(matrix, code), null, code);
  assert.deepEqual(read(other, 'P-2-E-99-B-300-350'), ['P 2 E B', 'x=300 y=350', false]);
});

const out = (optAxis: string, optCode: string, axis: string, code: string): MatrixRow => ({ kind: 'option', optAxis, optCode, cells: { [axis]: { [code]: 'out' } } });
const plate = option('plate', '250X250.5* 300X300', { fromDimensions: ['x', 'y'] }), supply = option('supply', '0* V'), LIMITED = [size('x', 150, 350), size('y', 150, 350), size('z', 150, 350)];
test('a code with a doubt says so and is read place by place, each size held at its nearest limit', () => {
  for (const [why, matrix, code, build, sizes, exact] of [
    ['nothing after ALL is an option', project([option('width', '250* 300')]), 'ALL-300-400', '250', 'x=300 y=400', true],
    ['ALL with a part nobody knows', project([option('width', '250* 300')]), 'ALL-N-300', '250', 'y=300', false],
    ['all options and a size, or the last option missing', project([MATERIAL, supply], [size('riser', 0, 300), size('span')]), 'P-0-300', 'P 0', 'riser=300', false],
    ['all options and no size, or the last option missing', project([MATERIAL, option('width', '50* 425')], [size('x', 150, 600)]), 'P-425', 'P 425', '', false],
    ['two readings that are the same build', project([MATERIAL, supply], [{ ...size('a', 0, 300), default: 0 }, { ...size('b', 0, 300), default: 0 }]), 'P-0-0', 'P 0', 'a=0', true],
    ['a default that is ruled out makes both readings one build', project([MATERIAL, option('supply', '0 V*')], [{ ...size('a', 0, 300), default: 0 }], [out('material', 'P', 'supply', 'V')]), 'P-0', 'P 0', '', true],
    ['or two different ones', project([MATERIAL, supply], [{ ...size('a', 0, 300), default: 0 }], [out('supply', '0', 'material', 'P')]), 'P-0', 'P 0', '', false],
    ['an option value this site does not offer', old, 'P-4-300-350', 'P', 'x=300 y=350', false],
    ['a number that is no option is a size', old, 'P-4-300', 'P 0', 'x=4 y=300', false],
    ['an option this site does not have, with a number for its code', project([MATERIAL, SHAFT], []), 'P-2-0', 'P 2', '', false],
    ['the same in front of the sizes', old, 'P-2-0-300-350', 'P 2', 'x=0 y=300', false],
    ['a size key this project does not have', old, 'P-2-20X20-300', 'P 2', 'y=300', false],
    ['something after the last size', old, 'P-2-300-350-FOO', 'P 2', 'x=300 y=350', false],
    ['a size key with a fraction', project([MATERIAL, plate]), 'P-250X250.5', 'P', 'x=250 y=250.5', true],
    ['a size key that is not listed', project([MATERIAL, plate]), 'P-250X250', 'P', '', false],
    ['half an option of two letters', project([MATERIAL, GUARD]), 'P-L-300', 'P LL', '', false],
    ['sizes out of their limits', project([MATERIAL], LIMITED), 'P-500-500-500', 'P', 'x=500 y=500 z=500', false],
  ] as const) assert.deepEqual(read(matrix, code), [build, sizes, exact], why);
});

test('when an older choice rules out the default of a new option, the new option gives way, whichever side the rule stands on', () => {
  const forward = out('shaft', '2', 'edition', '2_1'), backward = out('edition', '2_1', 'shaft', '2');
  for (const rows of [[forward], [backward], [forward, backward]]) assert.deepEqual(['P-2-300-350', 'P-0-300-350'].map(code => read(project([MATERIAL, SHAFT, EDITION], undefined, rows), code)), [['P 2 2_0', 'x=300 y=350', true], ['P 0 2_1', 'x=300 y=350', true]]);
});

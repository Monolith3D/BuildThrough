// The line a stack of loose parts is loaded along: which parts sit on it, in which order, and what a refusal tells its
// author about where the line went and what the parts are coaxial with.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GAP_MM } from '../../core/arrivals.ts';
import { cornersOf } from '../../core/outlines.ts';
import { placeAt } from '../../core/motion.ts';
import { must } from '../../server/checked.ts';
import { placed } from '../../server/joins/camera_check.ts';
import type { Problem } from '../../server/joins/model.ts';
import type { SampleModel } from '../../server/joins/resolve.ts';
import { dot, len, sub, unit as direction, type Vec3 } from '../../server/joins/vec.ts';
import { bare, blocking, box, boxOf, design, type Json, modelOf, type Part, pageOf, place, planOf, played, sampleOf, shapeProblems, went } from './joins_boxes.support.ts';
import { standsOf } from './opened_guide.support.ts';

type Bounds = [id: string, name: string, min: Vec3, max: Vec3];
const mid = (a: Vec3, b: Vec3): Vec3 => a.map((v, i) => (v + (b[i] ?? 0)) / 2) as Vec3;
/** Parts named by their bounds, all in one corner unit. */
function corner(bounds: Bounds[], heads: Record<string, Vec3> = {}) {
  const project = design(bounds.map(([id, name, a, b]): Part => ({ id, name, at: mid(a, b), size: b.map((v, i) => v - (a[i] ?? 0)) as Vec3, ...(heads[id] ? { head: heads[id] } : {}) })));
  for (const occ of project.occ.values()) Object.assign(occ, { path: ['Fixture', 'Corner', occ.name], scope: ['fixture', 'corner'] });
  return project;
}
const named = (name: string, more: Json = {}): Json => ({ name, in: 'Corner', ...more });
const through = (name: string, at: Json, dir: unknown = '+z'): Json => ({ axis: { dir, through: { part: named(name), ...at } } });
const CENTRE = { at: [0.5, 0.5, 0.5] }, EDGE = { at: [0, 0, 0] };
/** A given unit and the stack loaded onto it. */
const loader = (project: ReturnType<typeof corner>, stack = ['Spacer', 'Spring']) => (input: Json, given = ['Shaft', 'Bearing']): SampleModel => sampleOf(modelOf(project, [{ id: 'unit', verb: 'given', parts: given.map(name => named(name)) }, { id: 'load', base: { result: 'unit' }, inputs: [{ stack: stack.map(name => named(name)), how: { kind: 'stack', distance: 20 }, ...input }] }]));
const refusal = (sm: SampleModel, at: string): Problem => must(sm.problems.find(p => p.code === 'STACK_OFF_AXIS' && p.message.startsWith(`inputs[0].stack[${at}]`)), `stack[${at}] is refused`);
const says = ({ message }: Problem, ...words: string[]): void => { for (const word of words) assert.ok(message.includes(word), `${word}: ${message}`); };
const taken = (sm: SampleModel): string[] => { assert.deepEqual(sm.problems.filter(p => p.code.startsWith('STACK_')), []); return bare(must(sm.nodes.get('load'), 'the load').instances.flatMap(i => i.arrivals).flatMap(a => a.occ)); };

test('parts load along an authored axis one behind the other, and only a last screw spins', () => {
  const project = corner([['pin', 'Pin', [-2, -2, 0], [2, 2, 10]], ['bearing', 'Bearing', [-3, -3, 1], [3, 3, 3]], ['shim', 'Shim', [-3, -3, 4], [3, 3, 5]], ['screw', 'M3 screw', [-1, -1, 6], [1, 1, 8]]], { screw: [0, 0, 1] });
  for (const screw of [false, true]) {
    const model = modelOf(project, [{ id: 'pin', verb: 'given', parts: [{ occ: ['pin'] }] }, { id: 'load', base: { result: 'pin' }, inputs: [{ stack: [{ occ: ['bearing'] }, { occ: ['shim'] }], axis: { dir: '+z', through: { part: { occ: ['pin'] }, point: [0, 0, 5] } }, ...(screw ? { screw: { occ: ['screw'] } } : {}), how: { kind: 'stack', distance: 12 } }] }]);
    const page = pageOf(played(model), 'js_load'), ops = must(sampleOf(model).operations.get('load'), 'the load'), plan = planOf(page, project).parts, order = ['bearing', 'shim', ...(screw ? ['screw'] : [])];
    assert.deepEqual(order.map(id => [plan.get(`occ|${id}`)?.start, plan.get(`occ|${id}`)?.queue?.feed.length, plan.get(`occ|${id}`)?.screw]), order.map((id, i) => [i * 500, i, id === 'screw']));
    order.forEach((id, i) => {
      const op = must(ops[i], id), [from, to] = went(page, id), waits = (plan.get(`occ|${id}`)?.queue?.offset ?? 0) + from[2];
      assert.deepEqual([op.movers, op.start.offset[2], to], [[id], waits, [0, 0, 0]], 'checked where the reader sees it wait');
    });
  }
});

test('a stack loaded onto a unit that was turned waits and lands where that unit lies', () => {
  const project = design([box('body', 'Body', 0, 0, [40, 40, 10]), { ...box('pin', 'Pin', 10, 10, [4, 4, 10]), head: [0, 0, 1] }, box('washer', 'Washer', -10, 10, [8, 8, 2]), { ...box('screw', 'M3x12 SHCS', -10, 16, [4, 4, 10]), head: [0, 0, 1] }]), unit = ['Body', 'Pin'].map(name => ({ name }));
  const turn = (id: string, base: string, axis: string, through: string): Json => ({ id, verb: 'actuate', chapter: 'Unit', base: { result: base }, parts: unit, motion: { kind: 'hinge', axis, through: { name: through }, angle: 90 } });
  const guide = played(modelOf(project, [{ id: 'start', chapter: 'Unit', base: { part: { name: 'Body' } }, inputs: [{ part: { name: 'Pin' }, how: place('+z', 20) }] }, turn('over', 'start', '+x', 'Body'), turn('round', 'over', '+z', 'Pin'),
    { id: 'load', chapter: 'Unit', base: { result: 'round' }, inputs: [{ stack: [{ name: 'Washer' }, { name: 'M3x12 SHCS' }], how: { kind: 'stack', dir: '+z', distance: 25 } }] }, { id: 'look', verb: 'inspect', chapter: 'Unit', base: { result: 'load' }, parts: [{ name: 'Body' }] }]));
  const page = pageOf(guide, 'js_load'), { parts } = planOf(page, project), away = (id: string): [number, number] => {
    const from = page.start(`occ|${id}`), out = direction(sub(from.at, page.end(`occ|${id}`).at)), ends = cornersOf(must(boxOf(project)(`occ|${id}`, from), id)).map(([x = 0, y = 0, z = 0]) => dot([x, y, z], out) + (parts.get(`occ|${id}`)?.queue?.offset ?? 0));
    return [Math.min(...ends), Math.max(...ends)];
  };
  assert.ok(Math.abs(away('screw')[0] - away('washer')[1] - GAP_MM) < 1e-3, 'the screw waits 12 mm clear of the washer, measured where both lie');
  for (const id of ['washer', 'screw']) assert.deepEqual(standsOf(pageOf(guide, 'js_load'), `occ|${id}`)[1], standsOf(pageOf(guide, 'js_look'), `occ|${id}`)[0], id);
});

test('a turned unit that opens after another part went in waits where it is until it moves', () => {
  const project = design([box('body', 'Body', 0, 0, [40, 40, 10]), { ...box('pin', 'Pin', 15, 10, [4, 4, 10]), head: [0, 0, 1] }, box('washer', 'Washer', -15, 10, [6, 6, 2]), box('clip', 'Clip', -15, -10, [6, 6, 6]), box('arm', 'Arm', 15, 20, [10, 10, 6]), box('stud', 'Stud', 20, 20, [4, 4, 6])]);
  const turned = (id: string, part: string, onto: string): Json[] => [{ id, chapter: id, base: { part: { name: part } }, inputs: [{ part: { name: onto }, how: place('+z', 20) }] }, { id: `${id}Turn`, verb: 'actuate', chapter: id, base: { result: id }, parts: [{ name: part }, { name: onto }], motion: { kind: 'hinge', axis: '+x', through: { name: part }, angle: 90 } }];
  const page = pageOf(played(modelOf(project, [...turned('Small', 'Arm', 'Stud'), ...turned('Large', 'Body', 'Pin'), { id: 'fit', chapter: 'Large', base: { result: 'LargeTurn' }, inputs: [{ part: { name: 'Washer' }, how: place('+z', 20) }, { result: 'SmallTurn', how: place('+z', 20, { open: { axis: '+z', through: { name: 'Stud' }, angle: 90 } }) }, { part: { name: 'Clip' }, how: place('+z', 20) }] }], { fit: { teaching: { batches: [[0, 1], [2]], concurrent: [[0, 1]], magazine: false } } })), 'js_fit');
  const centre = (ms: number): Vec3 => placed([[15, 0, 20]], placeAt(page, 'occ|arm', ms))[0] as Vec3, times = Array.from({ length: Math.max(...page.moves.map(move => move.start + move.ms)) / 10 }, (_, i) => i * 10);
  assert.deepEqual(page.order.map(slot => slot.includes('occ|arm')), [false, true]);
  for (const ms of times) assert.ok(len(sub(centre(ms + 10), centre(ms))) < 3, `${ms} ms: ${centre(ms).join()} to ${centre(ms + 10).join()}`);
});

test('a stack takes the parts of a name that sit on its carrier, in turn along it, and a side keeps one end', () => {
  const project = corner([['standoff', 'Standoff', [-2.5, -2.5, 0], [2.5, 2.5, 30]], ['pin', 'Pin', [13.5, -2.5, -5], [18.5, 2.5, 35]], ['b1', 'Bearing', [-7.5, -7.5, 2], [7.5, 7.5, 6]], ['washer', 'Washer', [-6.5, -6.5, 6.5], [6.5, 6.5, 10.5]], ['b3', 'Bearing', [-7.5, -7.5, 11], [7.5, 7.5, 15]],
    ['p1', 'Bearing', [8.5, -7.5, 0], [23.5, 7.5, 4]], ['p2', 'Bearing', [8.5, -7.5, 26], [23.5, 7.5, 30]], ['s1', 'Spring', [11, -5, 5], [21, 5, 5.5]], ['s2', 'Spring', [11, -5, 24], [21, 5, 24.5]], ['loose', 'Bearing', [42.5, -7.5, 0], [57.5, 7.5, 4]]]);
  const onto = (carrier: string, stack: Json[], dir: string): Json => ({ carrier: named(carrier), stack, how: { kind: 'stack', dir, distance: 20 } }), standoff = (stack: Json[]): Json => ({ id: 'standoff', base: { part: named('Standoff') }, inputs: [onto('Standoff', stack, '+z')] });
  const model = modelOf(project, [standoff([named('Bearing'), named('Washer'), named('Bearing')]), { id: 'pin', base: { part: named('Pin') }, inputs: [onto('Pin', [named('Spring', { side: 'base:+z' })], '+z'), onto('Pin', [named('Spring', { side: 'base:-z' }), named('Bearing', { side: 'base:-z' })], '-z')] }]), sm = sampleOf(model);
  assert.deepEqual([blocking(model), ...['standoff', 'pin'].map(id => sm.operations.get(id)?.map(op => op.movers[0]))], [[], ['b1', 'washer', 'b3'], ['s2', 's1', 'p1']]);
  assert.deepEqual(['p1', 'p2', 'loose'].map(id => sm.owner.get(id)?.join), ['pin', undefined, undefined], 'a bearing no stack reaches stays unjoined');
  says(refusal(sampleOf(modelOf(project, [standoff([{ occ: ['loose'] }])])), '0'), 'stack[0]');
  assert.ok(shapeProblems({ id: 'screwed', base: { part: named('Standoff') }, inputs: [{ stack: [named('Washer', { side: 'base:+z' }), named('Bearing')], how: { kind: 'stack', distance: 20 } }] }).some(p => p.message.includes('stack[0].side') && p.message.includes('carrier')), 'a side needs a carrier');
});

// A shaft through a plate bearing, a spacer and two springs on it, and a third spring on a screw beside it.
const mount: Bounds[] = [['shaft', 'Shaft', [-2.5, -2.5, -18], [2.5, 2.5, 18]], ['bearing', 'Bearing', [-7.5, -7.5, 14], [7.5, 7.5, 18]], ['spacer', 'Spacer', [-4, -4, 1], [4, 4, 14]], ['s1', 'Spring', [-5, -5, 0.5], [5, 5, 1.05]], ['s2', 'Spring', [-5, -5, -14.05], [5, 5, -13.5]]];
const beside: Bounds[] = [['s3', 'Spring', [45, -5, -17.05], [55, 5, -16.5]], ['screw', 'Screw', [47.5, -2.5, -18.5], [52.5, 2.5, -6.8]]];

test('a stack refusal says where its line went, how far off each part is and what the parts are coaxial with', () => {
  const load = loader(corner([...mount, ...beside], { screw: [0, 0, -1] })), off = load(through('Bearing', EDGE)), spacer = refusal(off, '0'), springs = refusal(off, '1');
  says(spacer, 'authored axis "+z" through Bearing in Corner at [0,0,0]', 'the line along +z through (-7.5, -7.5, 14)', '10.61 mm across it from the centre of Bearing (0, 0, 16)', 'at is a fraction of the part\'s own bounds', 'reaching 14..18 along it (the length of Bearing', 'Spacer at (0, 0, 7.5) is 10.61 mm from the line, which misses it by 3.5 mm (tolerance 1.6 mm), its own axis 0.0 deg from it', 'coaxial with Shaft (0 mm, which spans -18..18 along +z)');
  for (const way of ['axis.through: {part: {"name":"Bearing","in":["Corner"]}, at: [0.5, 0.5, 0.5]}, the centre of Bearing', 'axis: {dir: "+z", through: {part: {"name":"Shaft","in":["Corner"]}, at: [0.5, 0.5, 0.5]}}']) assert.ok(spacer.alternatives?.includes(way), way);
  says(springs, 'inputs[0].stack[1]: 3x Spring are not on the stack\'s authored axis', 'Of the 3 Spring, 2 ((0, 0, -13.77), (0, 0, 0.78)) coaxial with Shaft, 1 ((50, 0, -16.77)) coaxial with Screw.');
  assert.ok(springs.alternatives?.every(way => !way.includes('"Screw"')), 'the line most of them share is suggested');
  const centre = load(through('Bearing', CENTRE));
  assert.ok(!centre.problems.some(p => p.message.startsWith('inputs[0].stack[0]')), 'the spacer sits within the bearing\'s reach');
  says(refusal(centre, '1'), 'Spring at (0, 0, 0.78) is 0 mm from the line, which passes through it, its own axis 0.0 deg from it, at 0.5..1.05 along it, 12.95 mm beyond the reach, coaxial with Shaft');
  assert.deepEqual(taken(load({ ...through('Shaft', CENTRE), stack: [named('Spring'), named('Spacer')] })), ['s1', 's2', 'spacer'], 'the suggested shaft takes them, and leaves the screw its spring');
});

test('a carrier that is not there yet and a pivot beside its part are named with where they are', () => {
  const load = loader(corner([...mount, ...beside], { screw: [0, 0, -1] })), problem = (sm: SampleModel, code: string): Problem => must(sm.problems.find(p => p.code === code), code);
  says(problem(load({ carrier: named('Shaft'), how: { kind: 'stack', dir: '+z', distance: 20 } }, ['Bearing']), 'STACK_CARRIER_UNRESOLVED'), 'the carrier Shaft in Corner names Shaft in this configuration, none of them present when this input plays, and Spacer at (0, 0, 7.5) is coaxial with Shaft (0 mm, which spans -18..18 along +z, and is not present before this input)');
  const off = load(through('Bearing', { point: [0, 0, 14] })), pivot = problem(off, 'PIVOT_OFF_PART');
  says(pivot, 'point [0,0,14] (mm in its own CAD frame) lands at (0, 0, 30), 12 mm outside it. Its own bounds run (-7.5, -7.5, -2)..(7.5, 7.5, 2), so its centre is at: [0.5, 0.5, 0.5] or point: [0, 0, 0]');
  assert.ok(pivot.warning && !off.problems.some(p => p.code === 'STACK_AXIS_UNRESOLVED'), 'the line runs through the point as written');
});

/** The direction a refusal suggests along the shaft. */
const suggested = (sm: SampleModel): unknown => JSON.parse(must(/dir: ("[^"]+"|\[[^\]]+\])/.exec(must(sm.problems.filter(p => p.code === 'STACK_OFF_AXIS').flatMap(p => p.alternatives ?? []).find(way => way.includes('"Shaft"')), 'the shaft is suggested'))?.[1], 'a direction'));

test('the line a refusal suggests runs along the shaft itself and takes the parts', () => {
  const flat = (v: Vec3): Vec3 => [v[2], v[1], v[0]], lying = loader(corner(mount.map(([id, name, a, b]): Bounds => [id, name, flat(a), flat(b)])));
  const refused = lying(through('Bearing', CENTRE));
  says(refusal(refused, '0'), 'coaxial with Shaft (0 mm, which spans -18..18 along +x)');
  assert.equal(suggested(refused), '+x');
  assert.deepEqual(taken(lying({ ...through('Shaft', CENTRE, '+x'), stack: [named('Spring'), named('Spacer')] })), ['s1', 's2', 'spacer']);
  // A 300 mm shaft with the axis written 4 degrees off it: along that direction the far springs would be missed.
  const long = loader(corner([['shaft', 'Shaft', [-150, -2.5, -2.5], [150, 2.5, 2.5]], ['bearing', 'Bearing', [146, -7.5, -7.5], [150, 7.5, 7.5]], ['spacer', 'Spacer', [100, -4, -4], [140, 4, 4]], ['s1', 'Spring', [120, -5, -5], [120.55, 5, 5]], ['s2', 'Spring', [-120.55, -5, -5], [-120, 5, 5]]]), ['Spring', 'Spacer']);
  assert.equal(suggested(long(through('Bearing', CENTRE, [Math.cos(4 * Math.PI / 180), Math.sin(4 * Math.PI / 180), 0]))), '+x');
  assert.deepEqual(taken(long(through('Shaft', CENTRE, '+x'))), ['s1', 's2', 'spacer']);
});

test('a near miss is reported as a miss, and a search that was cut short never claims there is nothing', () => {
  const near = refusal(loader(corner(mount))(through('Bearing', { point: [-6, 0, 0] })), '1');
  says(near, 'Spring at (0, 0, 0.78) is 6 mm from the line, which misses it by 1 mm, within the 1.6 mm tolerance');
  assert.ok(!near.message.includes('passes through'));
  // 33 clips around the upper spring, none coaxial with it: the shaft through the springs is still found.
  const crowd = [...mount, ...beside, ...Array.from({ length: 33 }, (_, i): Bounds => [`d${i}`, 'Clip', [-0.5, -0.5, -0.05], [6.5, 6.5, 1.55]])], order = ['Spring', 'Spacer'];
  says(refusal(loader(corner(crowd, { screw: [0, 0, 1] }), order)(through('Bearing', EDGE)), '0'), 'Spring at (0, 0, 0.78) is 10.61 mm from the line, which misses it by 2.5 mm (tolerance 1.6 mm)', '12.95 mm beyond the reach, coaxial with Shaft');
  const lone = refusal(loader(corner([...crowd.filter(([id]) => !['shaft', 'bearing', 'spacer', 's2'].includes(id)), ['bearing', 'Bearing', [30, -7.5, 14], [45, 7.5, 18]]], { screw: [0, 0, 1] }), order)(through('Bearing', EDGE), ['Bearing']), '0');
  says(lone, 'Spring at (0, 0, 0.78) is 30.92 mm from the line, which misses it by 25 mm', 'and no coaxial part among the nearest 32 checked.', 'Of the 2 Spring, 1 ((0, 0, 0.78)) no coaxial part among the nearest 32 checked, 1 ((50, 0, -16.77)) coaxial with Screw.');
  assert.ok(!/coaxial with (no part|nothing near)/.test(lone.message));
});

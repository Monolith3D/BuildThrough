// Fasteners put in held: they go in undriven, stand out of their thread wherever their unit goes, and a retighten
// drives them home from there.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { stillTighteningProblems } from '../../server/joins/compile_lint.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { BitBuilder, type PartSet, PartTable } from '../../server/joins/part_set.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { add, len, sub, transformDir, type Vec3 } from '../../server/joins/vec.ts';
import { turnMatrix } from '../../server/joins/working.ts';
import { blocking, box, codes, design, heaterParts, type Json, modelOf, mountE, mounts, type Part, pageOf, place, played, round, sampleOf, violations, went } from './joins_boxes.support.ts';

const stand: Part = { id: 'stand', name: 'stand', at: [0, 0, -60], size: [200, 40, 20] };
const base: Part = { id: 'base', name: 'base', at: [0, 0, -90], size: [220, 60, 20] };
const project = design([...heaterParts, stand, base], mounts.map(m => ({ ...m, parts: [...m.parts, 'stand', 'base'] })));
const onlyE = design([...heaterParts, stand], [{ ...mountE, parts: [...mountE.parts, 'stand'] }]);
const both = [{ occ: ['screw1', 'screw2'] }];
const heater = (screws: Json[] = [{ part: { occ: ['screw1', 'screw2'] }, how: place('-z', 40), together: true, held: true }]): Json =>
  ({ id: 'heater', chapter: 'Assemble', name: 'Heater', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: place('+z', 30) }, ...screws] });
const fit = (id: string, on: string, from: string, chapter = 'Assemble', how = place('+z', 40)): Json => ({ id, chapter, name: id, base: { part: { occ: [on] } }, inputs: [{ result: from, how }] });
const tighten = (from: string, chapter = 'Assemble', parts: Json[] = both): Json => ({ id: 'tighten', verb: 'retighten', chapter, base: { result: from }, parts, distance: 2.5 });
const OFF: Vec3 = [0, 0, -2.5];
/** How far a screw stands from its place in the duct, before and after a page. */
const standOff = (guide: BuildGuide, id: string, screw = 'screw1'): [Vec3, Vec3] => { const page = pageOf(guide, id), [a, b] = went(page, screw), [from, to] = went(page, 'duct'); return [round(sub(a, from)), round(sub(b, to))]; };
const drivenHome = (guide: BuildGuide, screw: string): void => {
  const page = pageOf(guide, 'js_tighten'), [from, to] = went(page, screw);
  assert.deepEqual([from, to], [add(to, OFF), went(page, 'duct')[1]], `${screw} is driven home from where it stood off`);
  assert.ok(page.movesOf(`occ|${screw}`).every(move => move.how.screw) && page.order.every(slot => slot.length === 1), 'turning, one after the other');
};
/** Every page starts each part where the page before left it, unless its carrier is brought in anew. */
const continuous = (guide: BuildGuide, carrier: string, parts: string[]): string[] => guide.pages.flatMap((page, i) => {
  const before = guide.pages[i - 1], jumps = (id: string): boolean => len(sub(went(before ?? page, id)[1], went(page, id)[0])) > 1e-6;
  if (!before || jumps(carrier)) return [];
  for (const part of parts) if (before.shows.includes(`occ|${part}`)) assert.ok(!jumps(part), `${part} jumps between ${before.id} and ${page.id}`);
  return [`${before.id}>${page.id}`];
});

test('held screws go in undriven, stand out of their thread once their unit is installed, and a retighten drives them home', () => {
  const joins = (held: boolean): Json[] => [heater([{ part: { occ: ['screw1', 'screw2'] }, how: place('-z', 40), together: true, ...(held ? { held } : {}) }]),
    { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] }, { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'heater', how: place('+z', 40) }] }];
  const model = modelOf(project, [...joins(true), tighten('mount', 'Mount')]);
  assert.deepEqual(violations(model), [], 'a held fastener moves only with its unit and along its own axis');
  const guide = played(model, 'E'), insert = pageOf(guide, 'js_heater_b2');
  assert.deepEqual(went(insert, 'screw1')[1], [0, 0, 40], 'the heater is built where its mounting begins');
  assert.ok(insert.movesOf('occ|screw1').every(move => !move.how.screw), 'no thread is engaged yet');
  assert.deepEqual(standOff(guide, 'js_mount'), [[0, 0, 0], OFF]);
  assert.deepEqual(went(pageOf(guide, 'js_mount'), 'duct')[1], [0, 0, 0]);
  for (const screw of ['screw1', 'screw2']) drivenHome(guide, screw);
  const driven = pageOf(played(modelOf(project, joins(false)), 'E'), 'js_heater_b2');
  assert.ok(driven.movesOf('occ|screw1').some(move => move.how.screw), 'a screw that is not held is driven when it goes in');
  assert.ok(blocking(modelOf(project, [...joins(false), tighten('mount', 'Mount')])).includes('NOT_LOOSE tighten'), 'a screw that is already home cannot be tightened');
});

test('held screws keep their stand-off while their unit is carried on, on the bench or installed, once or twice', () => {
  const side = fit('side', 'frame', 'heater'), reference = (id: string): Json => ({ id: `the ${id}`.replace(' ', '_'), verb: 'reference', parts: [{ occ: [id] }] });
  const bench = modelOf(project, [heater(), side, tighten('side'), reference('stand'), { id: 'install', chapter: 'Install', base: { result: 'the_stand' }, inputs: [{ result: 'tighten', how: place('+z', 40) }] }]);
  assert.equal(sampleOf(bench, 'E').frames.get('side#0')?.kind, 'bench');
  const onBench = played(bench, 'E');
  assert.deepEqual(went(pageOf(onBench, 'js_tighten'), 'screw1'), [[0, 0, 37.5], [0, 0, 40]], 'driven home on the side, which waits above its stand');
  drivenHome(onBench, 'screw2');
  const once = played(modelOf(project, [heater(), side, fit('stand', 'stand', 'side', 'Install'), tighten('stand', 'Install')]), 'E');
  assert.deepEqual(standOff(once, 'js_stand'), [OFF, OFF]);
  drivenHome(once, 'screw1');
  const twice = played(modelOf(project, [heater(), side, fit('stand', 'stand', 'side', 'Install'), reference('base'), { id: 'mount', chapter: 'Mount', base: { result: 'the_base' }, inputs: [{ result: 'stand', how: place('+z', 40) }] }, tighten('mount', 'Mount')]), 'E');
  assert.deepEqual([standOff(twice, 'js_stand'), standOff(twice, 'js_mount')], [[OFF, OFF], [OFF, OFF]]);
  drivenHome(twice, 'screw1');
});

test('the held screw of a corner that is only shown as a copy is loose too', () => {
  const corners: Part[] = [0, 100].flatMap((x, i) => [box(`corner${i}`, 'corner', x, 0, [20, 20, 10]), { id: `cs${i}`, name: 'cscrew', at: [x, 0, -2], size: [3, 3, 12], head: [0, 0, -1] }]);
  const model = modelOf(design([...corners, box('plate', 'plate', 50, -20, [200, 40, 10])]), [
    { id: 'corner', chapter: 'Prepare', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'cscrew' }, how: place('-z', 30), held: true }] },
    { id: 'plate', verb: 'reference', parts: [{ occ: ['plate'] }] },
    { id: 'fit', chapter: 'Fit', base: { result: 'plate' }, inputs: [{ result: 'corner', how: place('+z', 30) }] },
    { id: 'tighten', verb: 'retighten', chapter: 'Fit', base: { result: 'fit' }, parts: [{ name: 'cscrew' }], distance: 2 },
  ]);
  assert.equal(sampleOf(model).copies.classes.get('corner')?.[0]?.length, 2, 'the second corner is a copy');
  assert.deepEqual(blocking(model), []);
});

test('a screw that already stands off keeps its stand-off beside one that only now stands off, in the same carry', () => {
  const guide = played(modelOf(onlyE, [heater([{ part: { occ: ['screw1'] }, how: place('-z', 40), held: true }]), fit('side', 'frame', 'heater'),
    { id: 'more', chapter: 'Assemble', base: { result: 'side' }, inputs: [{ part: { occ: ['screw2'] }, how: place('-z', 40), held: true }] }, fit('stand', 'stand', 'more'), tighten('stand')]));
  assert.deepEqual(standOff(guide, 'js_stand', 'screw1'), [OFF, OFF]);
  assert.deepEqual(standOff(guide, 'js_stand', 'screw2'), [[0, 0, 0], OFF], 'seated until the side arrives');
  for (const screw of ['screw1', 'screw2']) drivenHome(guide, screw);
  const checked = continuous(guide, 'duct', ['screw1', 'screw2']);
  for (const seam of ['js_side>js_more', 'js_more>js_stand', 'js_stand>js_tighten']) assert.ok(checked.includes(seam), `${seam} in ${checked.join(' ')}`);
});

/** The duct's and the screws' operations of a turning move: turned back, the screws stand off the duct at both ends of every phase. */
function ridesTurned(ops: readonly Operation[]): { duct: Operation; screws: Operation } {
  const duct = must(ops.find(o => o.movers.includes('duct')), 'the duct turns'), screws = must(ops.find(o => o.movers.includes('screw1')), 'the screws turn');
  assert.ok(screws.phases.some(ph => Math.abs(ph.to.angle - ph.from.angle) > 1), 'a turn plays');
  screws.phases.forEach((ph, k) => { for (const end of ['from', 'to'] as const) {
    const off = sub(ph[end].offset, must(duct.phases[k], 'the same phase')[end].offset);
    assert.deepEqual(round(transformDir(turnMatrix(must(screws.hinge, 'the hinge').axis, [0, 0, 0], -ph[end].angle), off)), OFF, `phase ${k} ${end}`);
  } });
  return { duct, screws };
}

test('held screws ride a straight actuate of their unit at their stand-off, and turn with it in a turn', () => {
  const moved = (motion: Json, returns: boolean): GraphModel => modelOf(onlyE, [heater(), fit('side', 'frame', 'heater'), { id: 'move', verb: 'actuate', chapter: 'Assemble', base: { result: 'side' }, motion, returns }, tighten('move'),
    { id: 'the_stand', verb: 'reference', parts: [{ occ: ['stand'] }] }, { id: 'install', chapter: 'Install', base: { result: 'the_stand' }, inputs: [{ result: 'tighten', how: place('+z', 40) }] }]);
  for (const returns of [true, false]) {
    const guide = played(moved({ kind: 'translate', dir: '+x', distance: 20 }, returns));
    for (const screw of ['screw1', 'screw2']) { assert.deepEqual(standOff(guide, 'js_move', screw), [OFF, OFF]); drivenHome(guide, screw); }
    const checked = continuous(guide, 'duct', ['screw1', 'screw2']);
    for (const seam of ['js_side>js_move', returns ? 'js_move_b2>js_tighten' : 'js_move>js_tighten']) assert.ok(checked.includes(seam), `${seam} in ${checked.join(' ')}`);
    const sm = sampleOf(moved({ kind: 'turn', axis: '+x', pivot: { part: { occ: ['duct'] }, point: [0, 5, 0] }, angle: 90 }, returns));
    assert.deepEqual(sm.problems.filter(p => p.code === 'HELD_STANDOFF_TURN').map(p => [p.join, p.warning]), [['move', true]]);
    const { duct, screws } = ridesTurned(sm.operations.get('move') ?? []);
    assert.equal(screws.phases.length, returns ? 2 : 1);
    assert.deepEqual(round(sub(screws.end.offset, duct.end.offset)), returns ? OFF : [0, 2.5, 0], 'turned a quarter about +x where the turn does not return');
    for (const o of sm.operations.get('tighten') ?? []) assert.deepEqual(round(sub(o.end.offset, o.start.offset)), returns ? [0, 0, 2.5] : [0, -2.5, 0], 'driven home from where the turn left it');
  }
});

test('a unit whose held screws stand off arrives swung open with a warning, until they are tightened', () => {
  const open = place('+z', 40, { open: { axis: '+x', through: { occ: ['frame'] }, angle: 90 } }), side = fit('side', 'frame', 'heater');
  const found = (joins: Json[]): string[] => codes(sampleOf(modelOf(onlyE, joins)).problems.filter(p => !p.warning || p.code === 'HELD_STANDOFF_TURN'));
  const swung = [heater(), side, fit('install', 'stand', 'side', 'Assemble', open), tighten('install')];
  assert.deepEqual(found(swung), ['HELD_STANDOFF_TURN install']);
  const { duct, screws } = ridesTurned(sampleOf(modelOf(onlyE, swung)).operations.get('install') ?? []);
  assert.deepEqual(round(sub(screws.end.offset, duct.end.offset)), OFF, 'closed on the stand, they stand off as they did');
  assert.deepEqual(found([heater(), side, tighten('side'), fit('install', 'stand', 'tighten', 'Assemble', open)]), [], 'tightened before it turns');
  assert.deepEqual(found([heater(), side, fit('install', 'stand', 'side'), tighten('install')]), [], 'carried straight');
});

const sideways = design(heaterParts.map(p => p.id === 'screw2' ? { ...p, at: [25, 0, 0], size: [20, 3, 3], head: [1, 0, 0] } : p), [mountE]);
const screwByScrew = [{ part: { occ: ['screw1'] }, how: place('-z', 40), held: true }, { part: { occ: ['screw2'] }, how: place('+x', 40), held: true }];

test('held screws stand off along their own axes, each driven home along its own', () => {
  const guide = played(modelOf(sideways, [heater(screwByScrew), { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] }, { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'heater', how: place('+z', 40) }] }, tighten('mount', 'Mount')]));
  const mount = pageOf(guide, 'js_mount'), driven = pageOf(guide, 'js_tighten');
  assert.deepEqual([went(mount, 'screw1')[1], went(mount, 'screw2')[1]], [OFF, [2.5, 0, 0]]);
  assert.deepEqual([went(driven, 'screw1'), went(driven, 'screw2')], [[OFF, [0, 0, 0]], [[2.5, 0, 0], [0, 0, 0]]]);
});

test('held screws of a turned unit in a turned frame are driven home from where they stood', () => {
  const upright = (id: string): Json => ({ axis: '+y', angle: 90, pivot: { part: { occ: [id] }, at: [0.5, 0.5, 0.5] } });
  const model = modelOf(sideways, [{ ...heater(screwByScrew), workingFrame: upright('duct') }, { id: 'frame', verb: 'given', parts: [{ occ: ['frame'] }] },
    { id: 'turnframe', verb: 'actuate', base: { result: 'frame' }, motion: { kind: 'turn', ...upright('frame') } },
    { id: 'mount', chapter: 'Mount', base: { result: 'turnframe' }, inputs: [{ result: 'heater', how: place('+z', 40) }] }, tighten('mount', 'Mount')]);
  assert.deepEqual(blocking(model), []);
  const own = (join: string, part: string): Operation => must(sampleOf(model).operations.get(join)?.find(op => op.movers.includes(part)), `${join} ${part}`);
  for (const part of ['screw1', 'screw2']) {
    assert.deepEqual(round(own('mount', part).end.offset), round(own('tighten', part).start.offset));
    assert.ok(Math.abs(len(own('mount', part).end.offset) - 2.5) < 1e-9);
  }
});

test('a held screw driven home in place stands out of its thread from its own arrival, turned on its side too', () => {
  const idler = (more: Json = {}): BuildGuide => played(modelOf(onlyE, [
    { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['screw1'] }, how: place('-z', 40), held: true }], ...more }, tighten('heater', 'Assemble', [{ occ: ['screw1'] }])]));
  const straight = idler();
  assert.deepEqual([went(pageOf(straight, 'js_heater'), 'screw1')[1], went(pageOf(straight, 'js_tighten'), 'screw1')], [OFF, [OFF, [0, 0, 0]]]);
  const turned = idler({ workingFrame: { axis: '+y', angle: 90, pivot: { part: { occ: ['duct'] }, at: [0.5, 0.5, 0.5] } } });
  const [from, stood] = went(pageOf(turned, 'js_heater'), 'screw1');
  assert.deepEqual(stood, round(from.map(v => v / len(from) * 2.5)), 'on the line it came in along');
  assert.deepEqual(went(pageOf(turned, 'js_tighten'), 'screw1'), [stood, [0, 0, 0]]);
});

test('a build with nothing left to tighten is off the page, and no camera looks for its screw there', () => {
  const driven = (id: string, x: number): Part => ({ ...box(id, 'M3 screw', x, 0, [3, 3, 14]), head: [0, 0, 1] }), plate = box('plate', 'plate', 0, 0, [40, 40, 10]), extra = { part: { occ: ['extra'] } };
  const model = modelOf(design([plate, driven('screw', 0), driven('extra', 15)], [['A', 'extra'], ['B']].map(([kind = '', ...more]) => ({ params: { kind }, parts: ['plate', 'screw', ...more] }))), [
    { id: 'first', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: ['screw', 'extra'].map(id => ({ part: { occ: [id] }, how: { kind: 'screw', distance: 20 } })) },
    { id: 'back', verb: 'unscrew', chapter: 'Build', base: { result: 'first' }, parts: [{ occ: ['extra'] }], distance: 5 },
    { id: 'second', verb: 'retighten', chapter: 'Build', base: { result: 'back' }, parts: [{ occ: ['screw', 'extra'] }] },
  ], { second: { camera: { focus: [extra], reason: 'The screw that is tightened' } } });
  const made = compileGraph(model);
  assert.deepEqual([made.errors, made.steps.find(step => step.key === 'js_second')?.samples], [[], ['A']]);
});

test('an unscrew backs a fastener out along its own axis, turning, and a retighten drives it back', () => {
  const model = modelOf(onlyE, [{ id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] },
    { id: 'fit', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ part: { occ: ['duct'] }, how: place('+z', 30) }, { part: { occ: ['screw1'] }, how: { kind: 'screw', distance: 30 } }] },
    { id: 'loosen', verb: 'unscrew', chapter: 'Fit', base: { result: 'fit' }, parts: [{ occ: ['screw1'] }], distance: 4 },
    { id: 'again', verb: 'retighten', chapter: 'Fit', base: { result: 'loosen' }, parts: [{ occ: ['screw1'] }], distance: 4 }]);
  assert.deepEqual(violations(model), []);
  const guide = played(model), out = pageOf(guide, 'js_loosen'), back = pageOf(guide, 'js_again');
  assert.deepEqual([went(out, 'screw1'), went(back, 'screw1')], [[[0, 0, 0], [0, 0, -4]], [[0, 0, -4], [0, 0, 0]]]);
  assert.ok([out, back].every(page => page.movesOf('occ|screw1').every(move => move.how.screw)));
});

test('a step that says to tighten a set screw is told unless the screw turns in its last millimetre', () => {
  const parts: Part[] = [box('shaft', 'shaft', 0, 0, [8, 8, 60]), box('collar', 'collar'), { id: 'set', name: 'set screw', at: [8, 0, 0], size: [4, 3, 3], head: [1, 0, 0] }];
  const fit = (held: boolean): Json => ({ id: 'fit', chapter: 'Collars', base: { part: { occ: ['shaft'] } }, inputs: [{ part: { occ: ['collar'] }, how: place('+z', 60) }, { part: { occ: ['set'] }, how: place('+x', 20), ...(held ? { held: true } : {}) }] });
  const step = (id: string, last: Json, base = 'fit'): Json => ({ id, chapter: 'Collars', base: { result: base }, parts: [{ occ: ['set'] }], ...last }), turn: Json = { verb: 'retighten', distance: 1 };
  const told = (steps: Json[], titles: Json, held = false) => {
    const model = modelOf(design(parts), [fit(held), ...steps], { fit: { title: 'Slide on the collar' }, ...titles });
    return { model, codes: compileGraph(model).warnings.filter(({ code }) => code === 'TIGHTENING_NOT_SHOWN').map(({ join }) => join) };
  };
  const looks = (title: string): string[] => told([step('lock', { verb: 'inspect' })], { lock: { title } }).codes;
  for (const title of ['Lock the shaft collar', 'Set the gap, tighten the set screw', 'Lock both pulleys']) assert.deepEqual(looks(title), ['lock'], title);
  for (const title of ['Check rear access before tightening the set screw', 'Secure the wires with a zip tie', 'Lock the spool lever', 'Look at the lock nut', 'Set the gap, do not tighten the screw yet', 'Turn it over to tighten the screw', 'Tighten the belt around the pulley']) assert.deepEqual(looks(title), [], title);
  const { model, codes } = told([step('lock', turn)], { lock: { title: 'Lock the shaft collar' } }, true), page = pageOf(played(model), 'js_lock');
  assert.deepEqual([codes, went(page, 'set')], [[], [[1, 0, 0], [0, 0, 0]]]);
  const look = step('look', { verb: 'inspect' }), lock = step('lock', turn, 'look'), title = 'Hold the gap and tighten the set screw';
  assert.deepEqual(told([look, lock], { look: { title }, lock: { continues: 'look' } }, true).codes, [], 'the screw turns later in the same step');
  assert.deepEqual(told([look, lock], { look: { title }, lock: { title: 'Lock the shaft collar' } }, true).codes, ['look'], 'the screw turns in a step of its own');
});

test('a step that says to tighten is told when nothing moves in one of its builds', () => {
  const table = new PartTable(['set']), set = (...ids: string[]) => new BitBuilder(ids, table).freeze(), title = 'Tighten the set screw';
  const told = (...rows: [follows: boolean, moving: (PartSet | undefined)[]][]): number => stillTighteningProblems(rows.map(([follows, moving]) => ({ join: 'lock', title, follows, moving }))).length;
  assert.deepEqual([told([false, [set('set'), set('set')]]), told([false, [set('set'), set()]]), told([false, [set('set'), undefined]])], [0, 1, 0]);
  assert.deepEqual([told([false, [set(), set()]], [true, [set('set'), set('set')]]), told([false, [set(), set()]], [true, [set('set'), undefined]])], [0, 1]);
  assert.equal(told([false, [set()]], [false, [set()]]), 1, 'copies of a step are told with it');
});

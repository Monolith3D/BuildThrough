// A sheet and a gusset of the enclosure example worked on turned: laid flat on the bench, turned upright to go in, and
// turned in line with their receiver.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildPage } from '../../core/guide.ts';
import { qrotate } from '../../core/gizmo-views.ts';
import { placeAt } from '../../core/motion.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { testing } from '../../server/joins/geometry.ts';
import { checkPhases, displacedOf, type Operation, presentOf } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { invertRigid, transformDir, transformPoint, type Vec3 } from '../../server/joins/vec.ts';
import { IDENTITY, rotationAt, sameRotation, sameTransform, transformedBox, turnMatrix } from '../../server/joins/working.ts';
import { found, type Json, modelOf, opOf, pagesOf, partWhere, project, round, sample, seatOf, shapeProblems, sheet, stateOf } from './joins_enclosure.support.ts';
import { openAt } from './opened_guide.support.ts';

const gusset = partWhere((name, at) => name === '[a]_gusset_x12' && at.some(n => n.includes('_Back')));
/** A turn about the middle of a part. */
const about = (id: string, axis: string, angle: number, point = seatOf(id).center): Json => ({ axis, angle, pivot: { part: { occ: [id] }, point: transformPoint(invertRigid(seatOf(id).world), point) } });
const flatSheet: Json = { id: 'sheet', verb: 'given', parts: [{ occ: [sheet] }], chapter: 'Bench', workingFrame: about(sheet, '+x', 90) };
const actuate = (id: string, result: string, motion: Json, more: Json = {}): Json => ({ id, verb: 'actuate', chapter: 'Bench', base: { result }, motion, ...more });
const upright = (from = 'sheet'): Json => actuate('turn', from, { kind: 'turn', ...about(sheet, '+x', -90) });
const install = (from: string): Json[] => [{ id: 'fixture', verb: 'reference', parts: [{ occ: [partWhere(name => name.startsWith('HFSB5-2020-'))] }], chapter: 'Fit' }, { id: 'install', chapter: 'Fit', base: { result: 'fixture' }, inputs: [{ result: from, how: { kind: 'place', dir: '+y', distance: 50 } }] }];
const fit = (input: Json): Json => ({ id: 'fit', base: { result: 'sheet' }, inputs: [{ ...input, how: { kind: 'place', dir: '+y', distance: 30 } }], chapter: 'Bench' });
const align = (distance: number, angle = 90): Json[] => [{ id: 'receiver', verb: 'reference', parts: [{ occ: [sheet] }] }, { id: 'align', base: { result: 'receiver' }, inputs: [{ part: { occ: [gusset] }, how: { kind: 'place', dir: '-y', distance, align: about(gusset, '+x', angle) } }] }];

test('a sheet laid flat on the bench must be turned upright by the author before it goes in, and ends where it starts to go in', () => {
  assert.ok(found(modelOf(flatSheet, ...install('sheet'))).includes('WORKING_FRAME_MISMATCH'));
  const model = modelOf(flatSheet, upright(), ...install('turn')), frame = must(stateOf(model).frames.get('sheet#0'), 'the bench'), flat = transformedBox(seatOf(sheet).box, must(frame.rotation, 'its turn').matrix);
  assert.ok(flat.max[2] - flat.min[2] < 5, 'it lies on its face');
  assert.deepEqual([opOf(model, 'turn').phases.length, opOf(model, 'turn').returns, sameRotation(stateOf(model).rotationsAfter?.get('turn')?.get(sheet), undefined)], [1, false, true]);
  const key = `occ|${sheet}`, [turn] = pagesOf(model, 'turn'), [goesIn] = pagesOf(model, 'install');
  assert.deepEqual([round(must(turn, 'turn').end(key).at), round(must(goesIn, 'install').start(key).at), round(must(goesIn, 'install').end(key).at)], [[0, 50, 0], [0, 50, 0], [0, 0, 0]]);
});

test('a unit keeps its turn while it is moved, and the checks place it in that turn', () => {
  const model = modelOf(flatSheet, actuate('shift', 'sheet', { kind: 'translate', dir: '+x', distance: 10 }, { returns: true }), upright('shift'), ...install('turn')), shift = pagesOf(model, 'shift'), key = `occ|${sheet}`;
  assert.equal(shift.length, 2);
  for (const page of shift) for (const ms of [0, page.ms / 2, page.ms]) assert.deepEqual(round(must(placeAt(page, key, ms).turn, 'its turn')), round([Math.SQRT1_2, 0, 0, Math.SQRT1_2]));
  const seat = seatOf(sheet), op = opOf(model, 'turn'), catalog = { key: 'test', solids: new Map([[sheet, [{ hash: 'sheet', world: seat.world, box: seat.box }]]]), missing: new Map() };
  assert.deepEqual(testing.specOf(project, catalog as never, op).box(sheet), transformedBox(seat.box, must(op.rotations?.get(sheet), 'its turn').matrix));
  const pose = must(testing.mover({ rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0] } as never, op.hinge, op.rotations).sourcePoses(new Map([[sheet, { offset: [0, 0, 0] as Vec3, angle: 0 }]]))[sheet], 'its pose');
  assert.deepEqual(round([pose[5] ?? 9, pose[6] ?? 9]), [0, -1]);
});

test('two units turned alike fit together whatever each was turned about, and units turned differently are refused', () => {
  const fitted = (angle: number): GraphModel => modelOf({ id: 'prepared', verb: 'given', parts: [{ occ: [gusset] }], chapter: 'Prepare' }, { ...actuate('turn', 'prepared', { kind: 'turn', ...about(gusset, '+x', angle) }), chapter: 'Prepare' }, flatSheet, fit({ result: 'turn' }), actuate('raise', 'fit', { kind: 'turn', ...about(sheet, '+x', -90) }));
  const model = fitted(90), sm = stateOf(model), before = sm.rotationsBefore?.get('fit'), after = sm.rotationsAfter;
  assert.deepEqual([sameRotation(before?.get(sheet), before?.get(gusset)), sameTransform(before?.get(sheet), before?.get(gusset)), sameTransform(after?.get('fit')?.get(sheet), after?.get('fit')?.get(gusset)), sameRotation(after?.get('raise')?.get(gusset), undefined)], [true, false, true, true]);
  pagesOf(model, 'fit');
  assert.ok(found(fitted(-90)).includes('WORKING_FRAME_MISMATCH'));
  const frame = (at: Vec3, angle = Math.PI / 2) => ({ matrix: turnMatrix([1, 0, 0], at, angle), pivot: at, part: sheet, local: at });
  assert.deepEqual([1e-8, 1e-3].map(off => sameRotation(frame([0, 0, 0]), frame([100, -20, 50], Math.PI / 2 + off))), [true, false], 'numerical noise is no other turn');
});

test('a turn that is not written completely is refused', () => {
  const { pivot } = about(sheet, '+x', 90), given = { id: 'sheet', verb: 'given', parts: [{ occ: [sheet] }] };
  for (const [join, words] of [[{ ...given, workingFrame: { axis: '+x', angle: 90 } }, 'physical pivot'], [{ ...given, workingFrame: { axis: '+x', pivot, angle: 270 } }, '180'],
    [{ ...actuate('turn', 'sheet', { kind: 'turn', axis: '+x', pivot, angle: 90 }), moves: { occ: [gusset] } }, 'whole base unit'], [{ id: 'r', base: { part: { occ: [sheet] } }, inputs: [{ part: { occ: [sheet] }, how: { kind: 'place', dir: '+z', rock: { axis: '+x', pivot, angle: 0 } } }] }, '']] as [Json, string][]) assert.ok(shapeProblems(join).some(p => p.code === 'BAD_SHAPE' && p.message.includes(words)), words);
});

test('an angle of 0 puts a unit on the bench as it lies, and moves nothing more than before', () => {
  const zero = { ...flatSheet, workingFrame: about(sheet, '+x', 0) }, { workingFrame: _, ...plain } = flatSheet, frame = stateOf(modelOf(zero)).frames.get('sheet#0');
  assert.deepEqual([frame?.kind, sameRotation(frame?.rotation, undefined), stateOf(modelOf(plain)).frames.get('sheet#0')?.kind], ['bench', true, 'seat']);
  const moving = (given: Json): readonly string[] => { const model = modelOf(given, fit({ part: { occ: [gusset] } })); return must(openAt(compileGraph(model).guide, model).find('js_fit'), 'fit').moving; };
  assert.deepEqual([moving(zero), moving(plain)], [[`occ|${gusset}`], [`occ|${gusset}`]]);
});

test('a part turned in line goes in only after a clear turn, checked and shown as one move', () => {
  assert.ok(found(modelOf(...align(1))).includes('ALIGNMENT_NOT_CLEAR'));
  const model = modelOf(...align(150)), op = opOf(model, 'align'), key = `occ|${gusset}`, [turn, line] = pagesOf(model, 'align') as [BuildPage, BuildPage];
  assert.deepEqual([op.phases.map(ph => ph.kind), checkPhases(op).map(ph => ph.kind), op.phases[0]?.permits], [['turn', 'line'], ['line', 'turn'], { seat: false, thread: false, deflection: false }]);
  const waits = round(must(op.phases[1], 'the line').from.offset);
  assert.deepEqual([round(must(turn.start(key).turn, 'its turn')), round(turn.end(key).turn ?? []), turn.end(key).at.map(v => v + 0)], [round([Math.SQRT1_2, 0, 0, Math.SQRT1_2]), [0, 0, 0, 1], waits]);
  assert.deepEqual([round(line.start(key).at), round(line.end(key).at)], [waits, [0, 0, 0]]);
});

test('a page turns a part through every angle the checks swept, half turns to the side they were written for', () => {
  const probes: Vec3[] = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  /** Where three points of the part point halfway through the turn, once every quarter of it was compared. */
  const halfway = (model: GraphModel, id: string, own: string): number[] => {
    const page = must(pagesOf(model, id)[0], id), op = opOf(model, id), { from, to } = must(op.phases.find(ph => ph.kind === 'turn'), 'the turn');
    return [0, 0.25, 0.75, 1, 0.5].map(done => {
      const turn = must(placeAt(page, `occ|${own}`, done * page.ms).turn, 'its turn'), swept = rotationAt(op, own, { offset: from.offset, angle: from.angle + (to.angle - from.angle) * done })?.matrix ?? IDENTITY;
      return probes.flatMap(v => { const shown = qrotate(turn, v), wanted = transformDir(swept, v); assert.ok(Math.hypot(...shown.map((n, i) => n - (wanted[i] ?? 0))) < 1e-4, `${id} at ${done}`); return shown; });
    }).at(-1) as number[];
  };
  const opposite = (a: number[], b: number[]): boolean => Math.max(...[0, 3, 6].map(i => Math.hypot(...[0, 1, 2].map(k => (a[i + k] ?? 0) - (b[i + k] ?? 0))))) > 1.9;
  for (const axis of ['+x', '+y']) assert.ok(opposite(...[180, -180].map(angle => halfway(modelOf(flatSheet, actuate('flip', 'sheet', { kind: 'turn', ...about(sheet, axis, angle) })), 'flip', sheet)) as [number[], number[]]), axis);
  assert.ok(opposite(...[180, -180].map(angle => halfway(modelOf(...align(150, angle)), 'align', gusset)) as [number[], number[]]));
  halfway(modelOf(flatSheet, upright()), 'turn', sheet);
});

test('a line of loose parts turned with its carrier needs no screw, and each waits where it is checked', () => {
  const members = [...sample.occIds].filter(id => { const at = project.occ.get(id)?.path ?? []; return at.some(n => n.endsWith('_Lid:1')) && at.includes('Gusset_Unit_x8:1'); });
  const [carrier, nut, clip] = ['[a]_gusset_x12', 'M3 nut', 'latch_pin_x60'].map(name => must(members.find(id => project.occ.get(id)?.name === name), name)) as [string, string, string];
  const line = (stack: string[], how: Json, more: Json = { carrier: { occ: [carrier] } }): GraphModel => modelOf({ id: 'carrier', verb: 'given', parts: [{ occ: [carrier] }], chapter: 'Prepare', workingFrame: about(carrier, '+y', 90) }, { id: 'line', chapter: 'Prepare', base: { result: 'carrier' }, inputs: [{ stack: stack.map(id => ({ occ: [id] })), ...more, how: { kind: 'stack', distance: 30, ...how } }] });
  const model = line([nut, clip], { dir: 'base:+z' }), pages = pagesOf(model, 'line'), page = must(pages[0], 'one page'), ops = must(stateOf(model).operations.get('line'), 'the line');
  assert.equal(pages.length, 1);
  for (const [i, id] of [nut, clip].entries()) {
    const own = page.movesOf(`occ|${id}`), op = must(ops[i], id);
    assert.deepEqual([round(page.start(`occ|${id}`).at), round(page.end(`occ|${id}`).at), !!page.start(`occ|${id}`).turn], [round(must(op.stack?.unstaged, 'where it waits')), round(op.end.offset), true]);
    assert.deepEqual([own.some(move => move.how.queue && move.how.gap && !move.how.screw), new Set(own.map(move => move.pool ?? move.cart)).size], [true, 1], 'its turn goes with it in one line');
  }
  assert.ok(presentOf(ops[0] as Operation).includes(clip), 'the first is checked against the second');
  assert.deepEqual(new Map(displacedOf(ops[0] as Operation)).get(clip), ops[1]?.start.offset.map((v, i) => v - (ops[0]?.frame[i] ?? 0)), 'where it waits');
  assert.ok(stateOf(line([nut, clip], {})).problems.some(p => p.code === 'STACK_AXIS_UNRESOLVED' && p.message.includes('how.dir is not given')));
  const pin = { axis: { dir: '-x', through: about(carrier, '-x', 0, seatOf(nut).center)['pivot'] } };
  assert.deepEqual([found(line([nut, clip], { dir: 'base:+z' }, pin)).includes('STACK_OFF_AXIS'), found(line([nut], { dir: 'base:+z' }, pin))], [true, []], 'one axis is stricter than seats side by side');
});

// Which way a part may arrive: its wide end last, threaded parts along their axis, a nut from the tip of its screw, and
// a whole unit tilted in and levelled before its seat.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { checkCounters, checkGraph } from '../../server/joins/check.ts';
import { operationIdentity, physicalIdentity } from '../../server/joins/geometry.ts';
import { playedOperations } from '../../server/joins/guide.ts';
import { type Project, threadedNutFacts } from '../../server/joins/project.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { bare, blocking, box, codes, connect, design, graphOf, type Json, modelOf, type Part, pageOf, place, played, round, sampleOf, shapeProblems } from './joins_boxes.support.ts';
import { presentOf } from '../../server/joins/operations.ts';

const press = (base: string, input: Json): Json => ({ id: 'press', chapter: 'Mount', base: { part: { occ: [base] } }, inputs: [input] });
const stack = (carrier: string | null, dir: string, ...pieces: string[]): Json => ({ stack: pieces.map(id => ({ occ: [id] })), ...(carrier ? { carrier: { occ: [carrier] } } : {}), how: { kind: 'stack', dir, distance: 10 } });
const wideEndFirst = (project: Project, joins: Json[]): number => modelOf(project, joins).samples.flatMap(sm => sm.problems.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE' && p.warning)).length;
const found = (model: GraphModel): string[] => codes(sampleOf(model).problems);
const faces = (project: Project, id: string, trailing: Vec3, more: Json = {}): void => { must(project.occ.get(id), id).directional = { axis: [0, 0, 1], trailing, ...more }; };
// An insert pressed down into a plate: its wide end, the knurl, is up.
const plated = (): Project => { const project = design([box('plate', 'plate', 0, 0, [40, 40, 4]), box('insert', 'insert', 0, 3, [5, 5, 4]), box('frame', 'frame', 0, -20, [60, 60, 10])]); faces(project, 'insert', [0, 0, 1]); return project; };
const insert = (how: Json): Json => press('plate', { part: { occ: ['insert'] }, how });

test('a part with a wide end is warned about when that end would go in first, however it arrives', () => {
  const project = plated(), loose: Json = { id: 'loose', verb: 'given', chapter: 'Bench', parts: [{ occ: ['insert'] }] }, up = { kind: 'path', via: [[0, 0, -20], [0, 0, -10]] }, unit = (result: string, how: Json): Json => press('plate', { result, how });
  assert.deepEqual([place('+z', 10), place('-z', 10), up, place('+x', 10)].map(how => wideEndFirst(project, [insert(how)])), [0, 1, 1, 0], 'a slide across its axis has no wide end');
  assert.deepEqual([place('+z', 10), place('-z', 10), up].map(how => wideEndFirst(project, [loose, unit('loose', how)])), [0, 1, 1], 'as a unit');
  assert.equal(wideEndFirst(project, [press('plate', stack('plate', '-z', 'insert'))]), 1);
  assert.equal(wideEndFirst(project, [loose, { id: 'retain', chapter: 'Bench', base: { result: 'loose' }, inputs: [{ part: { occ: ['frame'] }, how: place('+z', 10) }] }, unit('retain', place('-z', 30))]), 1, 'worked on before it is seated');
  assert.equal(wideEndFirst(project, [{ ...insert(place('+z', 10)), id: 'seat', chapter: 'Bench' }, { ...unit('seat', place('-z', 30)), base: { part: { occ: ['frame'] } } }]), 0, 'already seated, it is carried');
  assert.deepEqual(blocking(modelOf(project, [insert(place('-z', 10))])), [], 'the guide still compiles');
});

test('a flanged part threaded onto a shaft has no wide end, in a housing it has', () => {
  const shafted = design([box('block', 'block', 0, 0, [40, 40, 4]), box('shaft', 'shaft', 0, 10, [3, 3, 20]), box('upper', 'bearing', 0, 12, [10, 10, 4]), box('lower', 'bearing', 0, 7, [10, 10, 4]), { ...box('bolt', 'bolt', 0, 14, [3, 3, 16]), head: [0, 0, 1] }]);
  faces(shafted, 'upper', [0, 0, 1]);
  faces(shafted, 'lower', [0, 0, -1]);
  assert.equal(wideEndFirst(shafted, [press('block', { ...stack(null, 'head', 'lower', 'upper', 'bolt'), how: { kind: 'stack', dir: 'head', distance: 20 } })]), 0, 'an opposed pair on one screw');
  assert.equal(wideEndFirst(shafted, [press('block', { part: { occ: ['shaft'] }, how: place('+z', 30) }), { id: 'load', chapter: 'Mount', base: { result: 'press' }, inputs: [stack('shaft', '+z', 'lower', 'upper')] }]), 0);
  const housed = (more: Json, dir: string): number => { const project = design([box('housing', 'housing', 0, 0, [11, 11, 4]), box('flanged', 'bearing', 0, 0, [15, 15, 4])]); faces(project, 'flanged', [0, 0, 1], more); return wideEndFirst(project, [press('housing', stack('housing', dir, 'flanged'))]); };
  assert.deepEqual([housed({ leadingRadius: 5 }, '-z'), housed({ leadingRadius: 5 }, '+z'), housed({}, '-z')], [1, 0, 0], 'without its body radius the narrower housing reads as a shaft');
});

test('the wide end of a part is no geometry: findings keep their identity, and a checked model is read afresh when it changes', () => {
  let project = plated();
  const graph = graphOf([insert(place('-z', 10))]);
  const catalog = { key: 'test', missing: new Map<string, string>(), solids: new Map([...project.occ.values()].map(o => [o.occId, [{ hash: o.geomId, world: o.world, box: o.box }]])) };
  const identities = (): string[] => { const model = modelOf(project, [insert(place('-z', 10))]), sm = sampleOf(model); return [physicalIdentity(model, sm, 'press', catalog), operationIdentity(project, sm, catalog, must(sm.operations.get('press')?.[0], 'the press'))]; };
  const warned = (hash: string): number => { project = { ...project, directionalHash: hash }; return checkGraph(project, graph).warnings.filter(p => p.code === 'ARRIVAL_FROM_LEADING_SIDE').length; };
  const before = identities(), sided = warned('sided'), fresh = checkCounters.fresh;
  must(project.occ.get('insert'), 'insert').directional = null;
  assert.deepEqual([identities(), sided, warned('symmetric'), checkCounters.fresh], [before, 1, 0, fresh + 1]);
});

test('a threaded part with no head side screws on along the direction its input names', () => {
  const project = design([box('lead', 'lead screw', 0, 0, [8, 8, 100]), { ...box('spacer', 'axial spacer', 0, 20, [12, 12, 6]), axis: [0, 0, 1] }]);
  const model = (how: Json): GraphModel => modelOf(project, [press('lead', { part: { occ: ['spacer'] }, how: { kind: 'screw', distance: 40, ...how } })]), page = pageOf(played(model({ dir: 'axis' })), 'js_press');
  assert.deepEqual([round(page.start('occ|spacer').at), page.movesOf('occ|spacer').map(move => move.how.screw)], [[0, 0, 40], [true]]);
  assert.deepEqual([found(model({})), found(model({ dir: '+x' }))], [['NOT_A_FASTENER press'], ['FASTENER_OFF_AXIS press']]);
});

test('a hex nut is driven on from the tip of its screw, and a part no screw goes through is not', () => {
  const project = connect(design([box('plate', 'plate', 0, 0, [40, 40, 4]), { ...box('screw', 'M3x8 SHCS', 0, 1, [3, 3, 10]), head: [0, 0, 1] }, box('nut', 'M3 hex nut', 0, -3.2, [5.5, 6.3, 2.4]), box('boss', 'boss', 0, -14, [20, 20, 20]), box('pad', 'VHB pad', 30, 3, [10, 10, 1])]),
    { kind: 'fastens', axis: [0, 0, 1], roles: { screw: 'fastener', plate: 'clamped', nut: 'threaded-into' } }, { kind: 'fastens', axis: [0, 0, 1], roles: { screw: 'fastener', boss: 'threaded-into' } });
  threadedNutFacts(project.occ, project.connections, project.connectionsOf);
  const nut = must(project.occ.get('nut'), 'nut'), own = nut.fastener;
  assert.deepEqual([round(own?.axis ?? []), own?.head, own?.threadedOnto, project.occ.get('boss')?.fastener], [[0, 0, -1], null, 'M3x8 SHCS', null], 'a part larger than its screw is structure');
  const fasten = (how: Json, part = 'nut'): Json => ({ ...press('plate', {}), inputs: [{ part: { occ: ['screw'] }, how: place('+z', 20), held: true }, { part: { occ: [part] }, how: { kind: 'screw', distance: 10, ...how } }] });
  for (const how of [{}, { dir: 'axis' }]) { const page = pageOf(played(modelOf(project, [fasten(how)])), 'js_press_b2'); assert.deepEqual([round(page.start('occ|nut').at), page.movesOf('occ|nut').map(move => move.how.screw)], [[0, 0, -10], [true]]); }
  assert.deepEqual([fasten({ dir: '+x' }), fasten({}, 'pad'), fasten({}, 'boss')].map(join => found(modelOf(project, [join]))), [['FASTENER_OFF_AXIS press'], ['NOT_A_FASTENER press'], ['NOT_A_FASTENER press']]);
  const arrived = (parts: string[], how: Json): string[] | undefined => sampleOf(modelOf(project, [press('plate', { part: { occ: parts }, how })])).nodes.get('press')?.instances[0]?.arrivals.flatMap(a => a.occ);
  assert.deepEqual([arrived(['pad', 'nut'], { kind: 'screw', distance: 10 }), arrived(['pad', 'screw'], { kind: 'path', via: [[{ dir: 'head', distance: 10 }]] })], [['nut'], ['screw']], 'a part that cannot arrive does not hold back the others');
  // A finding made before nuts were read as fasteners keeps its identity.
  const sample = sampleOf(modelOf(project, [fasten({}), { id: 'pad', chapter: 'Mount', base: { result: 'press' }, inputs: [{ part: { occ: ['pad'] }, how: place('+z', 10) }] }])), catalog = { key: 'test', missing: new Map<string, string>(), solids: new Map() };
  const identities = (): string[] => playedOperations(sample, 'pad').map(op => { assert.ok(presentOf(op).includes('nut')); return operationIdentity(project, sample, catalog, op); }), before = identities();
  nut.fastener = null;
  assert.deepEqual([before.length, identities()], [1, before]);
});

test('a whole unit rocks in: held tilted along its path, levelled at its last point, then slid flat into the seat', () => {
  const parts: Part[] = [box('frame', 'frame', 0, 0, [200, 20, 20]), { id: 'carrier', name: 'carrier', at: [0, 40, 0], size: [60, 20, 10] }, { id: 'nut', name: 'nut', at: [0, 40, 7], size: [6, 6, 4] }];
  const rock = { axis: '+x', angle: 30, pivot: { part: { occ: ['carrier'] }, at: [0.5, 0, 0.5] }, slideIn: true }, tilt = 30 * Math.PI / 180;
  const model = (chapter: string): GraphModel => modelOf(design(parts), [{ id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] }, { id: 'carrier', name: 'Carrier', chapter, base: { part: { occ: ['carrier'] } }, inputs: [{ part: { occ: ['nut'] }, how: place('+z', 10) }] },
    { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'carrier', how: { kind: 'path', via: [[0, 30, 0], [0, 5, 0]], rock } }] }]);
  const mounted = (chapter: string) => { const own = model(chapter), op = must(sampleOf(own).operations.get('mount')?.[0], 'the mount'); assert.deepEqual([blocking(own), bare(op.movers)], [[], ['carrier', 'nut']]); return op.phases.map(ph => [ph.kind, ph.label, ...round(ph.from.offset), ...round([ph.from.angle]), ...round(ph.to.offset), ...round([ph.to.angle])]); };
  const [held] = round([tilt]);
  assert.deepEqual(mounted('Prepare'), [['line', 'carried held tilted', 0, 30, 0, held, 0, 5, 0, held], ['turn', 'levelled clear of the seat', 0, 5, 0, held, 0, 5, 0, 0], ['line', 'slid flat into the seat', 0, 5, 0, 0, 0, 0, 0, 0]]);
  const [kind, label, , y, , from, , toY, , to] = mounted('Mount')[0] ?? [];
  assert.deepEqual([kind, label, from, to, y === toY], ['turn', 'tilted where it waits', 0, held, true], 'in sight in the same chapter, it is tilted there first');
  for (const page of played(model('Prepare')).pages.filter(own => own.id.startsWith('js_mount'))) assert.deepEqual([page.start('occ|nut'), page.end('occ|nut')], [page.start('occ|carrier'), page.end('occ|carrier')], `its cargo goes along on ${page.id}`);
  assert.ok(shapeProblems({ id: 'bad', base: { result: 'frame' }, inputs: [{ result: 'carrier', how: { kind: 'path', via: [[0, 30, 0]], rock: { ...rock, coupled: true } } }] }).some(p => p.message.includes('not both')));
});

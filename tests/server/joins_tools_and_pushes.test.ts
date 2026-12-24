// Parts that stop short of their seat and are pushed home later, and temporary tools that stand in for a part until it
// pushes them out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { at, must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { presentOf, type Operation } from '../../server/joins/operations.ts';
import type { Project, Sample } from '../../server/joins/project.ts';
import { PartSet } from '../../server/joins/part_set.ts';
import { copiesOf, freshCopies } from '../../server/joins/repeat.ts';
import { resolveSelector, type GraphModel } from '../../server/joins/resolve.ts';
import { sourceOf } from '../../server/joins/solidcraft.ts';
import { sub, type Vec3 } from '../../server/joins/vec.ts';
import { bare, blocking, box, codes, connect, design, graphOf, type Json, modelOf, occurrence, type Part, pageOf, place, played, round, sampleOf, shapeProblems, violations, went } from './joins_boxes.support.ts';

const HOME: Vec3 = [0, 0, 0], GUIDE = 'tmpdup|tool-pin-guide';
const block = box('block', 'block', 30, 10, [20, 20, 20]), pin = box('pin', 'pin', 0, 10, [4, 4, 20]), ring = box('ring', 'ring', 0, 30, [10, 10, 2]);
const pinned = design([block, pin, ring]);
const on = (id: string, base: Json, occ: string[], how: Json, more: Json = {}): Json => ({ id, chapter: 'Build', base, inputs: [{ part: { occ }, how, ...more }] });
const guide = (base: Json, how = place('-z', 40), more: Json = {}): Json => ({ ...on('guide', base, ['pin'], how, more), verb: 'tool' });
const push = (id: string, result: string, ...occ: string[]): Json => ({ id, verb: 'push', chapter: 'Build', base: { result }, parts: [{ occ }] });
const onBlock = { part: { occ: ['block'] } }, ringOn = (result: string): Json => on('ring', { result }, ['ring'], place('+z', 10));
const opOf = (model: GraphModel, join: string, part: string): Operation => must(sampleOf(model).operations.get(join)?.find(op => op.movers.includes(part)), `${join} ${part}`);
const meets = (op: Operation): string[] => (op.concurrent ?? []).flatMap(c => c.movers).sort();
const seated = (op: Operation): [Vec3, Vec3] => [round(sub(op.start.offset, op.frame)), round(sub(op.end.offset, op.frame))];

test('a tool stands at a part\'s seat for the work around it, and the part pushes it out as it goes in', () => {
  const model = modelOf(pinned, [guide(onBlock), ringOn('guide'), on('push', { result: 'ring' }, ['pin'], place('+z', 25))]), reader = played(model);
  assert.deepEqual(violations(model), []);
  assert.ok(presentOf(opOf(model, 'ring', 'ring')).includes('pin~guide'), 'the ring is checked against it');
  const part = opOf(model, 'push', 'pin'), leaves = opOf(model, 'push', 'pin~guide');
  assert.deepEqual([part.order, presentOf(part).includes('pin~guide'), presentOf(leaves).includes('pin'), meets(part)], [leaves.order, false, false, ['pin~guide']], 'both move at once, checked against each other');
  const [inserted, ringed, pushed] = ['js_guide', 'js_ring', 'js_push'].map(id => pageOf(reader, id)) as [ReturnType<typeof pageOf>, ReturnType<typeof pageOf>, ReturnType<typeof pageOf>];
  const stood = (page: typeof inserted): Vec3[] => [round(page.start(GUIDE).at), round(page.end(GUIDE).at)];
  assert.deepEqual([inserted, ringed, pushed].map(stood), [[[0, 0, -40], HOME], [HOME, HOME], [HOME, [0, 0, -40]]]);
  assert.deepEqual([inserted, ringed, pushed].map(page => [page.shows.includes(GUIDE), page.shows.includes('occ|pin')]), [[true, false], [true, false], [true, true]]);
  assert.deepEqual(went(pushed, 'pin'), [[0, 0, 25], HOME]);
  assert.deepEqual(reader.guide.copies.map(copy => [copy.id, bare(reader.parts(copy.of)), copy.offset]), [['tool-pin-guide', ['pin'], HOME]], 'drawn from the pin itself');
  assert.ok(shapeProblems({ id: 't', verb: 'tool', base: onBlock, inputs: [{ result: 'guide', how: place('+z', 100) }] }).some(p => p.code === 'BAD_SHAPE'), 'a tool stands in for parts only');
  assert.deepEqual([sourceOf(new Map([['pin', { file: 'a.step', path: 'root/pin' }]]), 'pin~guide'), sourceOf(new Map(), 'pin~guide')], [{ file: 'a.step', path: 'root/pin' }, undefined], 'its geometry is the pin\'s');
});

test('a part goes in short of its seat, and a push drives it home, pushing the tool there out', () => {
  const model = modelOf(pinned, [on('pin', onBlock, ['pin'], place('-z', 40), { short: 25 }), guide({ result: 'pin' }, place('+z', 40)), ringOn('guide'), push('home', 'ring', 'pin')]), reader = played(model);
  assert.deepEqual([went(pageOf(reader, 'js_pin'), 'pin'), went(pageOf(reader, 'js_ring'), 'pin'), went(pageOf(reader, 'js_home'), 'pin')], [[[0, 0, -40], [0, 0, -25]], [[0, 0, -25], [0, 0, -25]], [[0, 0, -25], HOME]]);
  assert.deepEqual(round(pageOf(reader, 'js_home').end(GUIDE).at), [0, 0, 40]);
  assert.deepEqual([opOf(model, 'home', 'pin').order, meets(opOf(model, 'home', 'pin'))], [opOf(model, 'home', 'pin~guide').order, ['pin~guide']]);
  assert.ok(blocking(modelOf(pinned, [on('pin', onBlock, ['pin'], place('-z', 40)), push('home', 'pin', 'pin')])).includes('NOT_SHORT home'));
  for (const join of [on('a', onBlock, ['pin'], place('-z', 20), { short: 25 }), on('b', onBlock, ['pin'], { kind: 'screw', dir: '-z', distance: 20 }, { short: 5 }), on('c', onBlock, ['pin'], place('-z', 20), { held: true, short: 5 }), { ...push('d', '', 'pin'), base: onBlock }]) assert.ok(shapeProblems(join).some(p => p.code === 'BAD_SHAPE'), String(join['id']));
});

test('a tool that is still there when the next stage starts is a finding, and is drawn once', () => {
  const later = (join: Json): Json => ({ ...join, chapter: 'Later' }), made = compileGraph(modelOf(pinned, [guide(onBlock), later(ringOn('guide')), later(on('push', { result: 'ring' }, ['pin'], place('+z', 25)))]));
  assert.deepEqual([made.errors.map(p => [p.code, p.join]), made.guide.copies.map(copy => [copy.id, copy.page])], [[['TOOL_ACROSS_STAGES', 'ring']], [['tool-pin-guide', 0]]]);
});

test('a tool may leave another way than it came, straight and unturned', () => {
  const model = modelOf(pinned, [guide(onBlock, place('-z', 40), { leave: { kind: 'slide', dir: '+x', distance: 18.2 } }), on('push', { result: 'guide' }, ['pin'], place('+z', 30))]), page = pageOf(played(model), 'js_push');
  assert.deepEqual([round(page.start(GUIDE).at), round(page.end(GUIDE).at)], [HOME, [18.2, 0, 0]]);
  const said = (join: Json): string => shapeProblems(join).map(p => `${p.code} ${p.message}`).join('\n');
  assert.match(said(on('part', onBlock, ['pin'], place('+z', 20), { leave: place('+x', 10) })), /BAD_SHAPE/, 'only a tool leaves');
  assert.match(said(guide(onBlock, place('+z', 20), { leave: { kind: 'screw', distance: 10 } })), /BAD_SHAPE/);
  assert.match(said(guide(onBlock, place('-z', 40), { leave: { kind: 'path', via: [[20, 0, 0], [0, 0, 10]] } })), /BAD_SHAPE.*straight departure/);
});

test('pins brought together are checked against every tool that leaves with them, equal pins one after the other', () => {
  const pair = (name: string): GraphModel => {
    const parts = [block, box('pinA', 'pin', 0, 10, [4, 4, 20]), box('pinB', name, 10, 10, [4, 4, 20]), box('cap', 'cap', 30, 25, [6, 6, 2])], occ = ['pinA', 'pinB'];
    const model = modelOf(design(parts), [{ ...guide(onBlock), inputs: [{ part: { occ }, how: place('-z', 40) }] }, { ...on('push', { result: 'guide' }, occ, place('+z', 25), { together: true }), inputs: [{ part: { occ }, how: place('+z', 25), together: true }, { part: { occ: ['cap'] }, how: place('+z', 10) }] }]);
    assert.deepEqual(blocking(model), []);
    return model;
  };
  const both = pair('dowel'), twins = pair('pin');
  for (const id of ['pinA', 'pinB']) {
    assert.deepEqual(meets(opOf(both, 'push', id)).filter(part => part.endsWith('~guide')), ['pinA~guide', 'pinB~guide']);
    assert.deepEqual([meets(opOf(twins, 'push', id)), opOf(twins, 'push', id).order], [[`${id}~guide`], opOf(twins, 'push', `${id}~guide`).order]);
  }
  assert.notEqual(opOf(twins, 'push', 'pinA').order, opOf(twins, 'push', 'pinB').order);
});

test('a unit that went in short goes home whole, and what stood in it earlier is not carried with a later push', () => {
  const low = design([block, pin, box('ring', 'ring', 0, 21, [10, 10, 2])]);
  const unit = modelOf(low, [on('sub', { part: { occ: ['pin'] } }, ['ring'], place('+z', 10)), { id: 'ins', chapter: 'Build', base: onBlock, inputs: [{ result: 'sub', how: place('-z', 40), short: 25 }] }, push('home', 'ins', 'pin')]);
  assert.deepEqual([blocking(unit), bare(opOf(unit, 'home', 'pin').movers)], [[], ['pin', 'ring']]);
  const parts = [box('frame', 'frame', 60, 0, [20, 20, 4]), box('block', 'block', 0, 0, [20, 20, 10]), box('pin', 'pin', 0, 10, [4, 4, 12]), box('cap', 'cap', 0, 18, [10, 10, 2])];
  const build = (): GraphModel => modelOf(design(parts), [on('pin', onBlock, ['pin'], place('+z', 20), { short: 5 }), push('pin_home', 'pin', 'pin'), on('cap', { result: 'pin_home' }, ['cap'], place('+z', 10)),
    { id: 'install', chapter: 'Build', base: { result: 'rest' }, inputs: [{ result: 'cap', how: place('+z', 30), short: 10 }] }, push('installed', 'install', 'block')]);
  const alone = (model: GraphModel): (string | undefined)[] => checkInvariants(model).violations.filter(v => v.code === 'PART_MOVED_ALONE').map(v => v.join), broken = build();
  assert.deepEqual(alone(build()), []);
  opOf(broken, 'installed', 'block').movers = ['block'];
  assert.ok(alone(broken).includes('installed'), 'a member of the unit left behind is still refused');
});

test('on a path a part or a tool stops short on its last leg, and a push drives it from there', () => {
  const via = (...points: Vec3[]): Json => ({ kind: 'path', via: points });
  const model = modelOf(pinned, [on('pin', onBlock, ['pin'], via([10, 0, -40], [0, 0, -30]), { short: 10 }), ringOn('pin'), push('home', 'ring', 'pin')]);
  assert.deepEqual([seated(opOf(model, 'pin', 'pin'))[1], seated(opOf(model, 'home', 'pin'))], [[0, 0, -10], [[0, 0, -10], HOME]]);
  assert.match(modelOf(pinned, [on('pin', onBlock, ['pin'], via([10, 0, -40], [0, 0, -8]), { short: 10 })]).samples.flatMap(sm => sm.problems).filter(p => p.code === 'BAD_SHAPE').map(p => p.message).join(), /short/, 'short past the start of its last leg');
  const tool = opOf(modelOf(pinned, [guide(onBlock, via([10, 0, 40], [0, 0, 20]), { short: 5 })]), 'guide', 'pin~guide');
  assert.deepEqual([seated(tool)[1], tool.phases.length], [[0, 0, 5], 2]);
  // A stop at the last point of the path leaves no empty leg to play.
  const parts: Part[] = [box('frame', 'frame', 0, 0, [80, 80, 4]), box('body', 'body', 0, 4, [20, 20, 4]), box('cap', 'cap', 0, 8, [8, 8, 4])];
  const slid = played(modelOf(design(parts), [on('prepare', { part: { occ: ['body'] } }, ['cap'], place('+z', 20)), { id: 'install', chapter: 'Build', base: { result: 'rest' }, inputs: [{ result: 'prepare', short: 5, how: via([20, 0, 5], [0, 0, 5]) }] }, push('seat', 'install', 'body')]));
  assert.deepEqual(slid.pages.map(page => [page.id, ...went(page, 'body')]), [['js_prepare', [20, 0, 5], [20, 0, 5]], ['js_install', [20, 0, 5], [0, 0, 5]], ['js_seat', [0, 0, 5], HOME]]);
  assert.deepEqual(went(pageOf(slid, 'js_seat'), 'cap'), [[0, 0, 5], HOME], 'the whole unit goes home');
});

test('loose parts loaded short in line stay there until a later push', () => {
  const load = (short: number): Json => ({ id: 'load', chapter: 'Build', base: { part: { occ: ['carrier'] } }, inputs: [{ carrier: { occ: ['carrier'] }, stack: [{ occ: ['q1'] }, { occ: ['q2'] }], short, how: { kind: 'stack', dir: '+z', distance: 30, spread: 3 } }] });
  const reader = played(modelOf(design([box('carrier', 'carrier', 5, -1.5, [30, 10, 4]), box('q1', 'cube', 0, 0, [2, 2, 2]), box('q2', 'cube', 10, 0, [2, 2, 2])]), [load(5), push('seat', 'load', 'q1', 'q2')]));
  for (const id of ['q1', 'q2']) assert.deepEqual([went(pageOf(reader, 'js_load'), id)[1], went(pageOf(reader, 'js_seat'), id)], [[0, 0, 5], [[0, 0, 5], HOME]]);
  assert.ok(pageOf(reader, 'js_load').movesOf('occ|q1').some(move => move.how.queue));
  assert.ok(shapeProblems(load(30)).some(p => p.code === 'BAD_SHAPE' && p.message.includes('must be farther out')));
});

test('a tool is there only in the builds that use it, also when another build has the same part', () => {
  const parts = [box('block', 'block', 0, 0, [20, 20, 20]), box('other', 'other block', 100, 0, [20, 20, 20]), box('pin', 'pin', 0, 30, [4, 4, 20]), box('ring', 'ring', 0, 40, [10, 10, 2]), box('cap', 'cap', 100, 40, [10, 10, 2])];
  const model = modelOf(design(parts, [{ params: { kind: 'A' }, parts: ['block', 'pin', 'ring'] }, { params: { kind: 'B' }, parts: ['other', 'pin', 'cap'] }]), [
    { ...on('guide', onBlock, ['pin'], place('-z', 40)), verb: 'tool' }, on('ring', { result: 'guide' }, ['ring'], place('+z', 10)), on('push', { result: 'ring' }, ['pin'], place('+z', 25)),
    on('fit', { part: { occ: ['other'] } }, ['cap'], place('+z', 10)), on('pin', { result: 'fit' }, ['pin'], place('+z', 25)),
  ]);
  assert.deepEqual(['A', 'B'].map(label => played(model, label).pages.filter(page => !page.follows).map(page => page.id)), [['js_guide', 'js_ring', 'js_push'], ['js_fit', 'js_pin']]);
});

test('two tools whose names read alike stay two', () => {
  const parts: Part[] = [box('block', 'block', 40, 0, [4, 4, 10]), box('pin', 'pin', 0, 0, [4, 4, 10]), box('pin-a', 'pin', 20, 0, [4, 4, 10])], tool = (id: string, base: Json, occ: string): Json => ({ ...on(id, base, [occ], place('+z', 40)), verb: 'tool' });
  const reader = played(modelOf(design(parts), [tool('a-b', onBlock, 'pin'), tool('b', { result: 'a-b' }, 'pin-a'), on('finish', { result: 'b' }, ['pin', 'pin-a'], place('-z', 25), { together: true })]));
  assert.equal(new Set(reader.guide.copies.map(copy => copy.id)).size, 2);
});

test('a tool pushed out of identical units leaves their copies for the finished unit', () => {
  const parts = [box('frame', 'frame', 0, -20, [150, 100, 4]), ...[-40, 40].flatMap((x, i) => [box(`b${i}`, 'block', x, 10, [20, 20, 20]), box(`p${i}`, 'pin', x, 10, [4, 4, 20]), box(`r${i}`, 'ring', x, 30, [10, 10, 2])])];
  const each = (id: string, base: Json, name: string, how: Json, more: Json = {}): Json => ({ id, chapter: 'Prepare', base, inputs: [{ part: { name }, how, ...more }] });
  const ids = played(modelOf(design(parts), [each('pin', { part: { name: 'block' } }, 'pin', place('-z', 40), { short: 25 }), { ...each('guide', { result: 'pin' }, 'pin', place('+z', 40)), verb: 'tool' }, each('ring', { result: 'guide' }, 'ring', place('+z', 10)),
    { id: 'home', verb: 'push', chapter: 'Prepare', base: { result: 'ring' }, parts: [{ name: 'pin' }] }, { id: 'install', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'home', how: place('+y', 60) }] }])).pages.map(page => page.id);
  assert.deepEqual([ids.includes('js_ring_copies'), ids.includes('js_home_copies')], [false, true]);
});

test('a prepared unit bolted to a frame stays with it when a sliding assembly on that frame joins something else', () => {
  const pieces = [box('frame', 'frame', 0, 0, [100, 10, 10]), box('carriage', 'carriage', 0, 20, [10, 10, 10]), box('housing', 'housing', 30, 0, [10, 10, 10]), box('bearing', 'bearing', 30, 30, [2, 2, 2]), box('beam', 'beam', 0, 40, [20, 10, 10])];
  const refused = (first: 'mounted' | 'sliding', ...extra: Parameters<typeof connect>[1][]): boolean => {
    const base = (id: string): Json => id === first ? { part: { occ: ['frame'] } } : { result: first }, last = first === 'mounted' ? 'sliding' : 'mounted';
    const mounted: Json = { id: 'mounted', chapter: 'Build', base: base('mounted'), inputs: [{ result: 'prepared', how: place('+z', 20) }] }, sliding = on('sliding', base('sliding'), ['carriage'], place('+z', 20));
    return codes(modelOf(connect(design(pieces), { kind: 'slides-on', roles: { frame: 'rail', carriage: 'carriage' }, axis: [1, 0, 0] }, ...extra), [on('prepared', { part: { occ: ['housing'] } }, ['bearing'], place('+z', 10)), ...(first === 'mounted' ? [mounted, sliding] : [sliding, mounted]),
      { id: 'joined', chapter: 'Build', base: { part: { occ: ['beam'] } }, inputs: [{ result: last, how: place('+z', 30) }] }, { id: 'move', chapter: 'Build', verb: 'actuate', base: { result: 'joined' }, parts: [{ occ: ['beam', 'carriage'] }], motion: { kind: 'translate', dir: '+x', distance: 10 } }]).samples.flatMap(sm => sm.problems)).includes('PARTIAL_MOVER move');
  };
  assert.deepEqual([refused('mounted'), refused('sliding')], [false, false]);
  assert.equal(refused('mounted', { kind: 'fastens', roles: { bearing: 'clamped', carriage: 'threaded-into' } }), true, 'fastened to what moves it is cargo');
  assert.equal(refused('mounted', { kind: 'slides-on', roles: { bearing: 'carriage', housing: 'rail' }, axis: [1, 0, 0] }), true, 'a unit with a sliding member is not rigid');
});

// Which build the compiler reads first must not decide what a pin rests on in the next one, so the second pin is a copy
// of the first in both. In the moved build it stands on another block.
for (const first of ['stock', 'moved']) test(`a pin that pushes its guide out rests on the block of its own build, the ${first} build read first`, () => {
  const parts = [box('bed', 'bed', 20, 0, [220, 40, 10]), box('blockA', 'block', -50, 10), box('blockB', 'block', 50, 10), box('blockC', 'block', 90, 10), box('pinA', 'pin', -50, 20, [4, 4, 10]), box('pinB', 'pin', 50, 20, [4, 4, 10])];
  const project = design(parts, ['stock', 'moved'].map(size => ({ params: { size }, parts: parts.map(p => p.id) }))), away = occurrence(box('pinB', 'pin', 90, 20, [4, 4, 10]));
  const [stock, given] = project.samples as [Sample, Sample], moved = { ...given, seat: (id: string) => id === 'pinB' ? away : given.seat(id) };
  const fit = (id: string, base: Json, name: string, distance: number, more: Json = {}): Json => ({ id, chapter: 'Build', base, inputs: [{ part: { name }, how: place('+z', distance) }], ...more });
  const model = modelOf({ ...project, samples: first === 'stock' ? [stock, moved] : [moved, stock] }, [fit('rest', { part: { occ: ['bed'] } }, 'block', 20), fit('guide', { result: 'rest' }, 'pin', 40, { verb: 'tool' }), fit('push', { result: 'guide' }, 'pin', 25)]);
  const second = Object.fromEntries(model.samples.map(sm => [sm.sample.label, [...sm.copies.windows].filter(([key]) => key.startsWith('push')).map(([, copy]) => Object.fromEntries(copy.mapping))]));
  assert.deepEqual(second, { stock: [{ pinA: 'pinB', 'pinA~guide': 'pinB~guide', blockA: 'blockB' }], moved: [{ pinA: 'pinB', 'pinA~guide': 'pinB~guide', blockA: 'blockC' }] });
});

test('what a build shows is remembered for its own project only', () => {
  const project = design([block, pin]), graph = graphOf([]), sample = must(project.samples[0], 'build'), named = (own: Project): string[] => resolveSelector(own, graph, sample, { name: 'pin' });
  const renamed = new Map(project.occ).set('pin', { ...must(project.occ.get('pin'), 'pin'), name: 'dowel' });
  assert.deepEqual([project, { ...project, occ: renamed }, project].map(named), [['pin'], [], ['pin']]);
});

test('whether two instances are copies is read from each build, also where the step itself is the same in both', () => {
  const parts = ['A', 'B'].flatMap((side, i) => [box('corner' + side, 'corner', 100 * i), box('insert' + side, 'insert', 100 * i, 6, [4, 4, 2]), box('cap' + side, 'cap', 100 * i, 10, [20, 20, 6])]);
  const model = modelOf(design(parts, ['one', 'two'].map(variant => ({ params: { variant }, parts: parts.map(p => p.id) }))), [
    { id: 'fit', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert' }, how: place('+z', 20) }] }, { id: 'close', base: { result: 'fit' }, inputs: [{ part: { name: 'cap' }, how: place('+z', 30) }] },
  ]);
  const one = at(model.samples, 0), given = at(model.samples, 1), fit = must(given.nodes.get('fit'), 'fit');
  const aside = { ...fit, instances: fit.instances.map((inst, i) => i ? { ...inst, arrivals: inst.arrivals.map(a => ({ ...a, dir: [1, 0, 0] as Vec3 })) } : inst) }, two = { ...given, nodes: new Map(given.nodes).set('fit', aside) };
  const known = { copies: freshCopies(), movable: PartSet.of([]), state: 1 };
  assert.equal(one.nodes.get('close'), two.nodes.get('close'), 'the caps go on by one and the same step');
  assert.deepEqual([one, two, one].map(sm => copiesOf(model.project, model.graph, sm, known).get('close')?.classes.length), [1, 2, 1]);
});

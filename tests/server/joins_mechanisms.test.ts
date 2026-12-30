// Moving parts inside a unit (a carriage on its rail, a door on its hinge) and what must move with them, and a machine
// authored by taking it apart: what no join takes is the rest it stands on.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { presentOf, type Operation } from '../../server/joins/operations.ts';
import type { Project } from '../../server/joins/project.ts';
import { forwardMemberIdentities, looseInstanceProblems, type GraphModel } from '../../server/joins/resolve.ts';
import { all, bare, blocking, box, connect, design, graphOf, type Json, modelOf, type Part, pageOf, place, played, round, sampleOf, violations, went } from './joins_boxes.support.ts';

const parts: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('carriage', 'carriage', 0, 7, [20, 14, 8]), { ...box('bolt', 'M3 bolt', 0, 13, [3, 3, 6]), head: [0, 0, 1] },
  { ...box('screw', 'M3 screw', 0, -4, [3, 3, 6]), head: [0, 0, -1] }, box('clamp', 'clamp', 12, 3, [4, 4, 4])];
const some = (...ids: string[]): Project => design(parts.filter(p => ids.includes(p.id)));
const unit = (id: string, base: string, input: Json, more: Json = {}): Json => ({ id, chapter: 'Build', base: { part: { occ: [base] } }, inputs: [input], ...more });
const slide = (result: string, moving = ['carriage'], more: Json = {}): Json => ({ id: 'slide', verb: 'actuate', chapter: 'Build', base: { result }, parts: [{ occ: moving }], motion: { kind: 'translate', dir: '+x', distance: 30 }, ...more });
const back = (result: string, moving = ['carriage']): Json => ({ ...slide(result, moving), id: 'back', motion: { kind: 'translate', dir: '-x', distance: 30 } });
const bolts = (id: string, verb: string, result: string, own = ['bolt'], more: Json = {}): Json => ({ id, verb, chapter: 'Build', base: { result }, parts: [{ occ: own }], ...(verb === 'unscrew' ? { distance: 2 } : {}), ...more });
const ontoRail = (how = place('+x', 80)): Json => unit('rail', 'rail', { result: 'car', how }), onRail = unit('rail', 'rail', { part: { occ: ['carriage'] }, how: place('+x', 80) });
const partial = (model: GraphModel): string => [...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => p.code === 'PARTIAL_MOVER').map(p => p.message).join(' ');
const opOf = (model: GraphModel, id: string): Operation => must(sampleOf(model).operations.get(id)?.[0], id);
const endsAt = (guide: BuildGuide, id: string, ...own: string[]): unknown[] => own.map(part => went(pageOf(guide, id), part)[1]);
const HOME = [0, 0, 0], ASIDE = [30, 0, 0];

test('a carriage slides along its rail and stays there while the rail is worked on, until it slides back', () => {
  const fix = { id: 'fix', chapter: 'Build', base: { result: 'slide' }, inputs: [{ part: { occ: ['screw'] }, how: { kind: 'screw', distance: 10 } }, { part: { occ: ['clamp'] }, how: place('+z', 10) }] };
  for (const continued of [false, true]) {
    const model = modelOf(some('rail', 'carriage', 'screw', 'clamp'), [onRail, slide('rail'), fix, back('fix')], continued ? { fix: { continues: 'slide' }, back: { continues: 'fix' } } : {}), guide = played(model);
    assert.deepEqual(checkInvariants(model).violations.filter(v => v.invariant === 2), [], 'a mechanism, not a split unit');
    assert.deepEqual(endsAt(guide, 'js_slide', 'rail', 'carriage'), [HOME, ASIDE]);
    assert.deepEqual(['js_fix', 'js_fix_b2'].map(id => endsAt(guide, id, 'carriage', 'screw')), [[ASIDE, HOME], [ASIDE, HOME]]);
    assert.deepEqual(endsAt(guide, 'js_back', 'rail', 'carriage', 'clamp'), [HOME, HOME, HOME]);
  }
  assert.ok(blocking(modelOf(some('rail', 'carriage', 'screw'), [onRail, slide('rail', ['screw'])])).includes('NOT_INSTALLED slide'), 'a part the unit does not hold cannot move in it');
});

test('what is joined onto a moved part moves with it, or the move is refused', () => {
  const car = unit('car', 'carriage', { part: { occ: ['bolt'] }, how: { kind: 'screw', distance: 10 } }), own = some('rail', 'carriage', 'bolt');
  const alone = modelOf(own, [car, ontoRail(), slide('rail')]), whole = modelOf(own, [car, ontoRail(), slide('rail', ['carriage', 'bolt'])]);
  assert.match(partial(alone), /M3 bolt is joined onto what slide moves/);
  assert.deepEqual(opOf(alone, 'slide').movers, ['carriage'], 'the move plays as written');
  assert.deepEqual(endsAt(played(whole), 'js_slide', 'rail', 'carriage', 'bolt'), [HOME, ASIDE, ASIDE]);
  assert.deepEqual(violations(whole), []);
  // Joined after the carriage moved, a clamp that touches both sides rides with neither until the CAD holds it to one.
  const later = [car, ontoRail(), slide('rail', ['carriage', 'bolt']), { id: 'clamp', chapter: 'Build', base: { result: 'slide' }, inputs: [{ part: { occ: ['clamp'] }, how: place('+z', 10) }] }, back('clamp', ['carriage', 'bolt'])];
  const clamped = (): Project => some('rail', 'carriage', 'bolt', 'clamp');
  assert.match(partial(modelOf(clamped(), later)), /whether clamp rides with what back moves .* is not established/);
  assert.equal(partial(modelOf(connect(clamped(), { kind: 'bolted', roles: { clamp: 'clamp', rail: 'threaded-into' } }), later)), '');
});

/** The rail, the carriage and a bolt the CAD fastens to the carriage, and with `clamped` to the rail too. */
const fastened = (clamped: boolean): Project => connect(some('rail', 'carriage', 'bolt'), { kind: 'bolted', roles: { bolt: 'bolt', carriage: 'clamp', ...(clamped ? { rail: 'threaded-into' } : {}) } });
const holds = /M3 bolt fastens? what slide moves/;

test('a part fastened to what moves is its cargo however the unit was put together, and a tight bolt into both sides holds it', () => {
  const given: Json = { id: 'car', verb: 'given', chapter: 'Build', parts: [{ occ: ['carriage', 'bolt'] }] }, boltFirst = unit('car', 'bolt', { part: { occ: ['carriage'] }, how: place('+z', 10) });
  for (const car of [given, boltFirst]) {
    assert.match(partial(modelOf(fastened(false), [car, ontoRail(), slide('rail')])), /M3 bolt is joined onto what slide moves/);
    const whole = modelOf(fastened(false), [car, ontoRail(), slide('rail', ['carriage', 'bolt'])]);
    assert.deepEqual([partial(whole), bare(opOf(whole, 'slide').movers)], ['', ['bolt', 'carriage']]);
    assert.match(partial(modelOf(fastened(true), [car, ontoRail(), slide('rail')])), holds);
    const freed = modelOf(fastened(true), [car, ontoRail(), bolts('loosen', 'unscrew', 'rail'), slide('loosen')]);
    assert.deepEqual([partial(freed), opOf(freed, 'slide').movers], ['', ['carriage']], 'loosened, the bolt stays and lets the carriage slide');
    assert.match(partial(modelOf(fastened(true), [car, ontoRail(), bolts('loosen', 'unscrew', 'rail'), bolts('tighten', 'retighten', 'loosen'), slide('tighten')])), holds, 'tightened again it holds');
  }
});

test('a bolt put in held lets the carriage slide until it is driven home', () => {
  const heldBolt = { part: { occ: ['bolt'] }, how: place('+z', 10), held: true }, carriage: Json = { id: 'car', verb: 'given', chapter: 'Build', parts: [{ occ: ['carriage'] }] }, putIn: Json = { id: 'putIn', chapter: 'Build', base: { result: 'rail' }, inputs: [heldBolt] };
  const free = modelOf(fastened(true), [carriage, ontoRail(), putIn, slide('putIn')]);
  assert.deepEqual([partial(free), opOf(free, 'slide').movers], ['', ['carriage']]);
  assert.match(partial(modelOf(fastened(true), [carriage, ontoRail(), putIn, bolts('tighten', 'retighten', 'putIn'), slide('tighten')])), /M3 bolt is joined onto what slide moves/);
  assert.equal(partial(modelOf(fastened(true), [unit('car', 'carriage', heldBolt), ontoRail(), slide('rail')])), '', 'put in on the bench it is still loose once its unit is installed');
});

test('two bolts of one pattern hold while either is tight', () => {
  const pair = connect(design([...parts.slice(0, 3), { ...box('bolt2', 'M3 bolt', 5, 13, [3, 3, 6]), head: [0, 0, 1] }]), { kind: 'bolted', roles: { bolt: 'bolt', bolt2: 'bolt', carriage: 'clamp', rail: 'threaded-into' } });
  const after = (...steps: Json[]): string => partial(modelOf(pair, [{ id: 'car', verb: 'given', chapter: 'Build', parts: [{ occ: ['carriage', 'bolt', 'bolt2'] }] }, ontoRail(), ...steps, slide(String(steps.at(-1)?.['id']))]));
  assert.match(after(bolts('a', 'unscrew', 'rail')), /fastens? what slide moves/);
  assert.equal(after(bolts('a', 'unscrew', 'rail', ['bolt', 'bolt2'])), '');
  assert.match(after(bolts('a', 'unscrew', 'rail', ['bolt', 'bolt2']), bolts('c', 'retighten', 'a')), /fastens? what slide moves/);
});

test('a loosened bolt stays with the rail it threads into: it backs out and goes home there wherever the carriage went', () => {
  const car = unit('car', 'carriage', { part: { occ: ['rail'] }, how: place('+x', 80) }), driven = { ...car, inputs: [...car['inputs'] as Json[], { part: { occ: ['bolt'] }, how: { kind: 'screw', distance: 10 } }] };
  const loosen = bolts('a', 'unscrew', 'car'), model = modelOf(fastened(true), [driven, loosen, slide('a'), bolts('c', 'retighten', 'slide'), bolts('b', 'unscrew', 'c'), { ...slide('b'), id: 'slide2' }, bolts('d', 'retighten', 'slide2')]);
  const guide = played(model), ends = (id: string): unknown => endsAt(guide, id, 'bolt')[0];
  assert.deepEqual([partial(model), opOf(model, 'slide').movers], ['', ['carriage']]);
  assert.deepEqual(['js_c', 'js_b', 'js_d'].map(ends), [HOME, ends('js_a'), HOME], 'adjusted twice, the second time as the first');
  const further = modelOf(fastened(true), [driven, loosen, slide('a'), bolts('b', 'unscrew', 'slide', ['bolt'], { distance: 4 }), bolts('d', 'retighten', 'b')]);
  assert.deepEqual([opOf(further, 'a'), opOf(further, 'b'), opOf(further, 'd')].map(op => round(op.end.offset)), [[0, 0, 2], [0, 0, 4], HOME], 'always measured from its seat');
  const short = modelOf(fastened(true), [{ ...car, inputs: [...car['inputs'] as Json[], { part: { occ: ['bolt'] }, how: place('+z', 10), short: 2 }] }, bolts('a', 'unscrew', 'car', ['bolt'], { distance: 4 }), bolts('c', 'retighten', 'a')]);
  assert.deepEqual([opOf(short, 'a'), opOf(short, 'c')].map(op => round(op.end.offset)), [[0, 0, 4], HOME]);
  assert.match(partial(modelOf(fastened(true), [driven, loosen, slide('a', ['rail'])])), /M3 bolt is joined onto what slide moves/, 'the rail takes its bolt along');
  assert.notEqual(partial(modelOf(fastened(true), [driven, loosen, slide('a', ['carriage'], { motion: { kind: 'turn', axis: '+y', angle: 90, pivot: { part: { occ: ['carriage'] }, at: [0.5, 0.5, 0.5] } } })])), '', 'only a straight move is freed');
});

test('a carriage the CAD says runs on its rail slides alone, whichever of the two the unit was built on', () => {
  const runs = { kind: 'slides-on', roles: { carriage: 'carriage', rail: 'rail' }, axis: [1, 0, 0] as [number, number, number] }, carriageFirst = [unit('rail', 'carriage', { part: { occ: ['rail'] }, how: place('+x', 80) })];
  for (const built of [[{ id: 'rail', verb: 'given', chapter: 'Build', parts: [{ occ: ['rail', 'carriage'] }] }], [{ id: 'fixed', verb: 'reference', parts: [{ occ: ['rail'] }] }, { ...onRail, base: { result: 'fixed' } }], [onRail], carriageFirst] as Json[][]) {
    const model = modelOf(connect(some('rail', 'carriage'), runs), [...built, slide('rail', ['carriage'], { returns: true })]);
    assert.deepEqual([blocking(model), partial(model), opOf(model, 'slide').movers, presentOf(opOf(model, 'slide')).includes('rail')], [[], '', ['carriage'], true]);
  }
  assert.match(partial(modelOf(connect(some('rail', 'carriage'), runs, { kind: 'bolted', roles: { carriage: 'clamp', rail: 'threaded-into' } }), [...carriageFirst, slide('rail', ['carriage'], { returns: true })])), /rail is joined onto what slide moves/);
});

test('a unit bolted to the frame stays whole while something else on the frame moves', () => {
  const frame = [box('frame', 'frame', 0, 0, [100, 10, 10]), box('carriage', 'carriage', 0, 20, [10, 10, 10]), box('housing', 'housing', 30, 0, [10, 10, 10]), box('bearing', 'bearing', 30, 30, [2, 2, 2])];
  const found = (...extra: Parameters<typeof connect>[1][]): string => partial(modelOf(connect(design(frame), { kind: 'bolted', roles: { housing: 'clamped', frame: 'threaded-into' } }, ...extra), [
    unit('motor', 'housing', { part: { occ: ['bearing'] }, how: place('+z', 10) }), unit('car', 'frame', { part: { occ: ['carriage'] }, how: place('+z', 10) }),
    { id: 'install', chapter: 'Build', base: { result: 'car' }, inputs: [{ result: 'motor', how: place('+z', 10) }] }, slide('install')]));
  assert.equal(found(), '');
  assert.notEqual(found({ kind: 'bolted', roles: { bearing: 'clamped', carriage: 'threaded-into' } }), '', 'a link to what moves');
  assert.notEqual(found({ kind: 'slides-on', roles: { bearing: 'carriage', housing: 'rail' }, axis: [1, 0, 0] }), '', 'a sliding member is not taken for rigid');
  // A rail that comes with its carriage keeps sliding on it after it is installed beside another moving part.
  const beam = [box('frame', 'frame', 0, 0, [100, 10, 10]), box('beam', 'beam', 0, 20, [20, 10, 10]), box('rail', 'rail', 30, 0, [100, 10, 10]), box('carriage', 'carriage', 30, 10, [10, 10, 10])];
  assert.equal(partial(modelOf(connect(design(beam), { kind: 'slides-on', roles: { rail: 'rail', carriage: 'carriage' }, axis: [1, 0, 0] }), [unit('car', 'frame', { part: { occ: ['beam'] }, how: place('+z', 10) }),
    { id: 'install', chapter: 'Build', base: { result: 'car' }, inputs: [{ part: { occ: ['rail'], supplied: [{ name: 'carriage' }] }, how: place('+z', 10) }] }, slide('install', ['beam', 'carriage'])])), '');
});

test('a door hinge over a fixed screw head turns on it when the CAD says it pivots there, and is clamped otherwise', () => {
  const door = [box('flexure', 'flexure', 0, 0, [20, 20, 6]), box('washer', 'M5 washer', 0, 3.5, [10, 10, 1]), { ...box('pin', 'M5x8 BHCS', 0, 6, [8, 8, 4]), head: [0, 0, 1] } as Part, box('hinge', 'door hinge', 0, 10, [12, 12, 4]), box('door', 'door', 40, 17, [60, 4, 10])];
  const opened = (kind: string, role: string, { status = 'verified', axis = [0, 0, 1], moving = ['door', 'hinge'], motion = { kind: 'hinge', axis: '+z', angle: 45, through: { occ: ['pin'] } } }: { status?: string; axis?: [number, number, number]; moving?: string[]; motion?: Json } = {}): GraphModel =>
    modelOf(connect(design(door), { kind, status, axis, roles: { pin: 'fastener', hinge: role, washer: 'clamped', flexure: 'threaded-into' } }, { kind: 'fastens', roles: { hinge: 'clamped', door: 'clamped' } }),
      [{ id: 'unit', verb: 'given', chapter: 'Build', parts: [{ occ: door.map(p => p.id) }] }, { id: 'open', verb: 'actuate', chapter: 'Build', base: { result: 'unit' }, parts: [{ occ: moving }], returns: true, motion }]);
  const free = opened('pivots-on', 'bearing'), op = opOf(free, 'open');
  assert.deepEqual([blocking(free), partial(free), bare(op.movers), presentOf(op).includes('pin')], [[], '', ['door', 'hinge'], true]);
  for (const stuck of [opened('fastens', 'clamped'), opened('pivots-on', 'bearing', { status: 'checked' }), opened('pivots-on', 'bearing', { axis: [1, 0, 0] }), opened('pivots-on', 'bearing', { motion: { kind: 'translate', dir: '+x', distance: 30 } })]) assert.notEqual(partial(stuck), '');
  assert.match(partial(opened('pivots-on', 'bearing', { moving: ['hinge'] })), /door is joined onto what open moves/);
});

test('a carriage moved in a unit shown as a copy brings that unit\'s rail into sight, and leaves the others alone', () => {
  const pair = [1, 2].flatMap(i => [box(`r${i}`, 'rail', i * 300, 0, [100, 10, 6]), box(`c${i}`, 'carriage', i * 300, 7, [20, 14, 8])]);
  const moved = (part: Json, returns = true): GraphModel => modelOf(design(pair), [{ id: 'rail', chapter: 'Build', base: { part: { name: 'rail' } }, inputs: [{ part: { name: 'carriage' }, how: place('+x', 80) }] }, { ...slide('rail'), parts: [part], returns }]);
  for (const [part, movers] of [[{ name: 'carriage' }, ['c1', 'c2']], [{ occ: ['c1'] }, ['c1']], [{ occ: ['c2'] }, ['c2']]] as [Json, string[]][]) {
    const model = moved(part), ops = sampleOf(model).operations.get('slide') ?? [];
    assert.deepEqual([blocking(model), violations(model), bare(new Set(ops.flatMap(op => op.movers)))], [[], [], movers]);
    for (const op of ops) assert.ok(presentOf(op).includes(op.movers.includes('c2') ? 'r2' : 'r1'));
    for (const page of played(model).pages.filter(own => own.id.startsWith('js_slide'))) for (const id of ['1', '2']) if (page.moving.includes(`occ|c${id}`)) assert.ok(page.shows.includes(`occ|r${id}`), `r${id} is in sight on ${page.id}`);
  }
  const [rail, carriage] = endsAt(played(moved({ occ: ['c2'] }, false)), 'js_slide', 'r2', 'c2') as [number[], number[]];
  assert.deepEqual(carriage, rail.map((v, i) => v + (ASIDE[i] ?? 0)));
});

// A base, a lid on it and the lid's screw. The base is never named: it is the rest, what no join takes.
const machine = [box('base', 'base', 0, 0, [60, 60, 10]), box('lid', 'lid', 0, 10, [60, 60, 10]), { ...box('screw', 'M3 screw', 0, 17, [3, 3, 6]), head: [0, 0, 1] } as Part];
const lid: Json = { id: 'lid', chapter: 'Prepare the lid', base: { part: { occ: ['lid'] } }, inputs: [{ part: { occ: ['screw'] }, how: place('+z', 10) }] };
const offRest = (input: Json): Json => ({ id: 'install', chapter: 'Close the machine', base: { result: 'rest' }, inputs: [{ ...input, how: place('+z', 100) }] });

for (const [name, rest] of [['written out', [{ id: 'rest', verb: 'given' }]], ['left unsaid', []]] as [string, Json[]][]) test(`a machine is taken apart from its CAD down, its rest ${name}`, () => {
  const graph = graphOf([...rest, lid, offRest({ result: 'lid' })]), model = modelOf(design(machine), [...rest, lid, offRest({ result: 'lid' })]), sm = sampleOf(model), guide = played(model);
  assert.equal(graph.joins.length, rest.length + 2, 'the authored graph is never given a rest');
  assert.deepEqual(sm.nodes.get('rest')?.instances[0]?.startParts, ['base']);
  assert.ok(model.walk.includes('rest') && model.walk.indexOf('rest') < model.walk.indexOf('install'));
  assert.deepEqual(went(pageOf(guide, 'js_lid'), 'screw'), [[0, 0, 110], [0, 0, 100]], 'the lid is prepared where its removal ends');
  assert.deepEqual([went(pageOf(guide, 'js_install'), 'lid'), pageOf(guide, 'js_install').movesOf('occ|lid').length, opOf(model, 'install').fromBench], [[[0, 0, 100], HOME], 1, undefined], 'put on, it plays its removal backwards');
  assert.deepEqual(checkInvariants(model).violations.filter(v => v.invariant === 3), [], 'the rest accounts for the base');
  assert.ok(blocking(modelOf(design(machine), [...rest, offRest({ part: { occ: ['base', 'lid', 'screw'] } })])).includes('REST_EMPTY rest'), 'something must be left to build on');
});

test('a rest nothing is taken from adds nothing, and a background part is no part of it', () => {
  const alone = modelOf(design(machine), [lid]);
  assert.deepEqual([alone.walk.includes('rest'), sampleOf(alone).owner.get('base'), checkInvariants(alone).violations.filter(v => v.invariant === 3)], [false, undefined, []]);
  const omitting = design(machine, all(machine));
  omitting.background.add('screw');
  assert.deepEqual(sampleOf(modelOf(omitting, [{ id: 'rest', verb: 'given' }, offRest({ part: { occ: ['lid'] } })])).nodes.get('rest')?.instances[0]?.startParts, ['base']);
});

test('a configuration without optional rest parts finishes cleanly on the complete unit that installs onto rest elsewhere', () => {
  const withMount = design(machine, [
    { params: { mount: 'adapter' }, parts: ['base', 'lid', 'screw'] },
    { params: { mount: 'direct' }, parts: ['lid', 'screw'] },
  ]);
  const model = modelOf(withMount, [{ id: 'rest', verb: 'given' }, lid, offRest({ result: 'lid' })]);
  assert.deepEqual(blocking(model), []);
  assert.deepEqual(looseInstanceProblems(model), []);
  const unconnected = modelOf(withMount, [{ id: 'rest', verb: 'given' }, lid]);
  assert.ok(blocking(unconnected).includes('REST_EMPTY rest'));
  assert.ok(looseInstanceProblems(unconnected).some(p => p.join === 'lid'));
  // An always-empty rest where the consuming rest-chain join exists in no configuration is still an authoring error.
  const allOnLid: Json = { id: 'lid', chapter: 'Prepare the lid', base: { part: { occ: ['lid'] } }, inputs: [{ part: { occ: ['screw'] }, how: place('+z', 10) }, { part: { occ: ['base'] }, how: place('-z', 10) }] };
  const alwaysEmpty = modelOf(design(machine), [{ id: 'rest', verb: 'given' }, allOnLid, offRest({ result: 'lid' })]);
  assert.ok(blocking(alwaysEmpty).includes('REST_EMPTY rest'));
  assert.ok(looseInstanceProblems(alwaysEmpty).some(p => p.join === 'lid'));
  // Editing the consuming rest-chain join input on the same project invalidates loose-instance memoization in both directions.
  const shared = design(machine, [
    { params: { mount: 'adapter' }, parts: ['base', 'lid', 'screw'] },
    { params: { mount: 'direct' }, parts: ['lid', 'screw'] },
  ]);
  assert.ok(looseInstanceProblems(modelOf(shared, [{ id: 'rest', verb: 'given' }, lid, offRest({ part: { occ: ['base'] } })])).some(p => p.join === 'lid'));
  assert.deepEqual(looseInstanceProblems(modelOf(shared, [{ id: 'rest', verb: 'given' }, lid, offRest({ result: 'lid' })])), []);
  const loose = modelOf(shared, [{ id: 'rest', verb: 'given' }, lid, offRest({ part: { occ: ['base'] } })]), installed = modelOf(shared, [{ id: 'rest', verb: 'given' }, lid, offRest({ result: 'lid' })]);
  assert.ok(looseInstanceProblems(loose).some(p => p.join === 'lid'));
  assert.ok(forwardMemberIdentities(loose, installed).some(f => /^the loose instance .* at .*direct/.test(f.what)), 'a unit that becomes loose is named as new');
});

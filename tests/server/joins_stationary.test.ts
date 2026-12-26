// Steps that move no part: preparing and inspecting a unit where it stands, and putting a drawn belt in a state.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { normalizeFaceHighlight } from '../../core/face-highlights.js';
import { placeAt } from '../../core/motion.ts';
import { must, numAt } from '../../server/checked.ts';
import { placed } from '../../server/joins/camera_check.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { boxCorners } from '../../server/joins/framing.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import type { Project } from '../../server/joins/project.ts';
import { transformedBox } from '../../server/joins/working.ts';
import { bare, blocking, box, design, guideOf, heaterParts, type Json, modelOf, mountE, mountP, mounts, type Part, pageOf, place, played, projectFile, sampleOf, shapeProblems, violations } from './joins_boxes.support.ts';
import { openAt } from './opened_guide.support.ts';

projectFile('face_groups.json', { format: 'monolith-face-groups-v1', groups: {
  fg_tap: { geometry: 'geo_duct', mesh: 0, ranges: [[0, 4]] }, fg_drill: { geometry: 'geo_duct', mesh: 0, ranges: [[8, 2]] }, fg_other: { geometry: 'geo_fan', mesh: 0, ranges: [[0, 1]] }, fg_tip: { geometry: 'geo_screw', mesh: 0, ranges: [[0, 2]] },
} });
projectFile('smart_objects.json', { format: 'monolith-smart-objects-v1', descriptors: { 'test/belt-v1': { kind: 'belt', model: 'test', states: { start: {}, wrapped: {}, tight: {} } } } });

// Mount P has no screws, and its matrix leaves the belt out.
const project = design(heaterParts, [{ ...mountP, without: ['belt|belt'] }, mountE]);
const onDuct = (id: string, groups: string[], more: Json = {}): Json => ({ id, faces: [{ part: { occ: ['duct'] }, groups }], ...more }), onScrew: Json = { id: 'file_tip', faces: [{ part: { occ: ['screw1'] }, groups: ['fg_tip'] }] };
const prepare = (id: string, base: Json, operations: Json[], chapter = 'Prepare'): Json => ({ id, verb: 'prepare', chapter, base, operations });
const marksOf = (guide: BuildGuide, id: string): [string, string[], string[]][] => (guide.find(id)?.marks ?? []).map(mark => [mark.id, bare(mark.parts), mark.faces.map(face => String((face as Json)['group']))]);
const fan: Json = { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: place('+z', 30) }] };

test('a prepare marks the faces to work on, in the builds that have their part, and moves nothing', () => {
  const model = modelOf(project, [
    prepare('tap', { part: { occ: ['duct'] } }, [onDuct('tap_holes', ['fg_tap', 'fg_other'])]),
    prepare('file', { part: { occ: ['screw1'] } }, [onScrew]),
    { ...fan, base: { result: 'tap' } },
  ]);
  assert.deepEqual(violations(model), []);
  const { guide } = guideOf(model), [p, e] = ['P', 'E'].map(label => openAt(guide, model, label)) as [BuildGuide, BuildGuide];
  for (const build of [p, e]) {
    assert.deepEqual(marksOf(build, 'js_tap'), [['tap_holes', ['duct'], ['fg_tap']]], 'a face group of another part is not drawn on the duct');
    assert.deepEqual([bare(pageOf(build, 'js_tap').shows), pageOf(build, 'js_tap').moves], [['duct'], []]);
  }
  assert.equal(p.find('js_file'), null, 'mount P has no screw to file');
  assert.deepEqual(marksOf(e, 'js_file'), [['file_tip', ['screw1'], ['fg_tip']]]);
  assert.equal(shapeProblems({ id: 'x', verb: 'prepare', base: { part: { occ: ['duct'] } } }).length, 1, 'a prepare names its operations');
  assert.equal(shapeProblems({ id: 'y', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: 'place' }], operations: [onDuct('a', ['fg_tap'])] }).length, 1, 'only a prepare has them');
});

test('marked faces are drawn through the part that hides them only when the author gives a reason', () => {
  const guide = played(modelOf(project, [
    prepare('look', { part: { occ: ['duct'] } }, [onDuct('shafts', ['fg_tap'], { through: { reason: 'The screw shafts sit inside the duct, drawn through it as the line art does' } })]),
    prepare('tap', { result: 'look' }, [onDuct('tap_holes', ['fg_drill'])]),
  ]));
  const faces = (id: string): unknown[] => pageOf(guide, id).marks.flatMap(mark => mark.faces);
  assert.equal(normalizeFaceHighlight(faces('js_look')[0] as never)?.through, true);
  assert.deepEqual(faces('js_tap').map(face => (face as Json)['through']), [undefined]);
  assert.ok(shapeProblems(prepare('z', { part: { occ: ['duct'] } }, [onDuct('a', ['fg_tap'], { through: {} })])).some(p => p.message.includes('through')));
});

for (const turned of [false, true]) for (const later of [false, true]) test(`preparing a unit keeps ${turned ? 'the turn it was given' : 'its working frame'} in ${later ? 'a later' : 'the same'} chapter`, () => {
  const frame = { axis: '+x', pivot: { part: { occ: ['duct'] }, point: [0, 5, 0] }, angle: 90 };
  const model = modelOf(project, [
    { id: 'unit', verb: 'given', chapter: 'Bench', parts: [{ occ: ['duct', 'fan'] }], ...(turned ? {} : { workingFrame: frame }) },
    ...(turned ? [{ id: 'turn', verb: 'actuate', chapter: 'Bench', base: { result: 'unit' }, motion: { kind: 'turn', ...frame }, returns: false }] : []),
    prepare('first', { result: turned ? 'turn' : 'unit' }, [onDuct('first', ['fg_tap'])], 'Bench'),
    prepare('second', { result: 'first' }, [onDuct('second', ['fg_tap'])], later ? 'Inspect' : 'Bench'),
  ], {}, project.samples.filter(s => s.params['mount'] === 'E'));
  const page = pageOf(played(model), 'js_second'), sm = sampleOf(model);
  for (const part of ['duct', 'fan']) {
    const seat = must(sm.sample.seat(part), part), wanted = transformedBox(seat.box, must(sm.rotationsBefore?.get('second')?.get(part), 'its turn').matrix);
    for (const ms of [0, 500]) placed(boxCorners(seat.box), placeAt(page, `occ|${part}`, ms)).forEach(corner => corner.forEach((v, i) => { assert.ok(v > numAt(wanted.min, i) - 1e-3 && v < numAt(wanted.max, i) + 1e-3, `${part} at ${ms}: ${corner.join(' ')}`); }));
  }
});

// One duct held about a pivot that each mount seats elsewhere.
const pivots: Part[] = [box('duct', 'duct', 0, 0, [40, 40, 20]), box('pin_p', 'pivot', -10, 0, [3, 3, 10]), box('pin_e', 'pivot', 10, 0, [3, 3, 10])];
const pivoted = (): Project => design(pivots, [{ params: { mount: 'P' }, parts: ['duct', 'pin_p'] }, { params: { mount: 'E' }, parts: ['duct', 'pin_e'] }]);
const held: Json[] = [{ id: 'unit', verb: 'given', parts: [{ occ: ['duct', 'pin_p', 'pin_e'] }], workingFrame: { axis: '+z', pivot: { part: { name: 'pivot' }, point: [0, 0, 0] }, angle: 90 } }, prepare('inspect', { result: 'unit' }, [onDuct('inspect', ['fg_tap'])])];

test('a part two builds hold differently stands in each as it does when that build is compiled alone', () => {
  const both = pivoted(), model = modelOf(both, held), { guide } = guideOf(model);
  const stand = both.samples.map(sample => {
    const alone = pageOf(played(modelOf(both, held, {}, [sample])), 'js_inspect'), page = pageOf(openAt(guide, model, sample.label), 'js_inspect');
    assert.deepEqual([page.start('occ|duct'), bare(page.shows)], [alone.start('occ|duct'), bare(alone.shows)], sample.label);
    return page.start('occ|duct');
  });
  assert.notDeepEqual(stand[0], stand[1]);
});

test('two sizes of one choice that hold a part differently are refused, as no reader could be given the right one', () => {
  const both = pivoted(), [first, second] = both.samples as [Project['samples'][number], Project['samples'][number]];
  both.samples = [first, { ...second, key: 'mount=P,length=200', family: first.family, params: { ...first.params } }];
  both.checkSamples = new Map(both.samples.map(s => [s.key, s]));
  const model = modelOf(both, held);
  assert.deepEqual(blocking(model), []);
  assert.ok(compileGraph(model).errors.some(p => p.code === 'BUILDS_ALIKE'));
});

test('sampled sizes never narrow a preparation', () => {
  const sized = design(heaterParts, mounts), original = must(sized.samples[0], 'mount P');
  sized.space.dimensions = [{ id: 'length', min: 100, max: 500, step: 100, default: 100 }];
  for (const s of sized.samples) s.params = { ...s.params, length: 100 };
  sized.samples.push({ ...original, key: original.key + ',length=200', params: { ...original.params, length: 200 } });
  const tap = (...operations: Json[]): Json[] => [prepare('tap', { part: { occ: ['duct', 'screw1'] } }, operations)];
  const model = modelOf(sized, tap(onDuct('all_mounts', ['fg_tap']), onScrew)), { guide } = guideOf(model);
  assert.deepEqual(['P', 'E'].map(label => marksOf(openAt(guide, model, label), 'js_tap').map(([id]) => id)), [['all_mounts'], ['all_mounts', 'file_tip']]);
});

const bench: Part[] = [box('rail', 'rail', 0, 0, [100, 10, 6]), box('mount', 'mount', 0, 8, [20, 10, 10]), box('frame', 'frame', 0, -10, [200, 40, 4])];
const railBuild: Json[] = [
  { id: 'frame', verb: 'given', chapter: 'Build', parts: [{ occ: ['frame'] }] },
  { id: 'rail', chapter: 'Build', base: { result: 'frame' }, inputs: [{ part: { occ: ['rail'] }, how: place('+z', 20) }] },
  { id: 'mount', chapter: 'Build', base: { result: 'rail' }, inputs: [{ part: { occ: ['mount'] }, how: place('+z', 20) }] },
];

test('an inspection shows parts on the bench, claims none of them, and leaves the build after it as it was', () => {
  const look: Json[] = [
    { id: 'check', verb: 'inspect', chapter: 'Before you start', parts: [{ occ: ['rail'] }, { occ: ['mount'] }], workingFrame: { axis: '+z', angle: 90, pivot: { part: { occ: ['rail'] }, at: [0.5, 0.5, 0.5] } } },
    { id: 'again', verb: 'inspect', chapter: 'Before you start', parts: [{ occ: ['rail'] }] },
  ];
  const model = modelOf(design(bench), [...look, ...railBuild]), sm = sampleOf(model);
  assert.deepEqual(violations(model), []);
  assert.equal(sm.frames.get('check#0')?.kind, 'bench');
  assert.equal(sm.owner.get('rail')?.join, 'rail', 'the join that builds the rail owns it');
  const guide = played(model), plain = played(modelOf(design(bench), railBuild));
  assert.deepEqual(guide.pages.map(page => [page.id, bare(page.shows), page.page.look ?? false]), [['js_check', ['mount', 'rail'], true], ['js_again', ['rail'], true], ['js_rail', ['frame', 'rail'], false], ['js_mount', ['frame', 'mount', 'rail'], false]]);
  assert.ok(pageOf(guide, 'js_check').start('occ|rail').turn, 'turned to look at it');
  for (const page of plain.pages) for (const part of page.shows) assert.deepEqual([pageOf(guide, page.id).start(part), pageOf(guide, page.id).end(part)], [page.start(part), page.end(part)], `${part} on ${page.id}`);
  assert.deepEqual(bare(must(sm.present.get('mount|frame#0'), 'what the mount meets')), ['frame', 'rail'], 'the build meets no part twice');
  const continued = modelOf(design(bench), [look[0] as Json, { id: 'more', chapter: 'Build', base: { result: 'check' }, inputs: [{ part: { occ: ['frame'] }, how: place('-z', 20) }] }]);
  assert.ok(continued.problems.some(p => p.code === 'INSPECTION_HAS_NO_RESULT'), 'an inspection builds nothing to go on with');
});

// Two motors whose pulleys are locked by set screws before each goes onto its plate. The right motor is the left one
// mirrored across x, so its own +x points the other way in the CAD.
const motorParts: Part[] = [
  { id: 'motorL', name: 'motor', at: [-60, 0, 0], size: [42, 42, 40] }, { id: 'motorR', name: 'motor', at: [60, 0, 0], size: [42, 42, 40] },
  { id: 'pulleyL', name: 'pulley', at: [-60, 0, 30], size: [12, 12, 16] }, { id: 'pulleyR', name: 'pulley', at: [60, 0, 30], size: [12, 12, 16] },
  { id: 'plateL', name: 'plate', at: [-60, 0, -22], size: [60, 60, 4] }, { id: 'plateR', name: 'plate', at: [60, 0, -22], size: [60, 60, 4] },
];
const setScrews: Part[] = ([['screwLa', -53, 1], ['screwLb', -67, -1], ['screwRa', 53, -1], ['screwRb', 67, 1]] as const).map(([id, x, head]) => ({ id, name: 'set screw', at: [x, 0, 30], size: [3, 3, 3], head: [head, 0, 0] }));
function mirroredMotors(): Project {
  const motors = design([...motorParts, ...setScrews]);
  must(motors.occ.get('motorR'), 'right motor').world = [[-1, 0, 0, 60], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  return motors;
}
const drive: Json = { id: 'drive', chapter: 'Motors', base: { part: { name: 'motor' } }, rests: { face: 'BOTTOM', reason: 'The motor stands on its back with the shaft up' }, inputs: [{ part: { name: 'pulley' }, how: place('+z', 30) }, { part: { name: 'set screw' }, how: { kind: 'screw', distance: 10 } }] };
const mountOn = (result: string): Json => ({ id: 'mount', chapter: 'Motors', base: { result }, inputs: [{ part: { name: 'plate' }, how: place('-z', 30) }] });
const lock = (part: Json, more: Json = { base: { result: 'drive' } }): Json => ({ id: 'lock', verb: 'inspect', parts: [part], ...more });
const plusX: Json = { name: 'set screw', side: 'base:+x' };

test('an inspection of a unit goes where its base stands, shows the whole unit, and reads a side in each mirrored unit', () => {
  const model = modelOf(mirroredMotors(), [drive, lock(plusX), mountOn('lock')]), sm = sampleOf(model), node = must(sm.nodes.get('lock'), 'lock');
  assert.deepEqual(model.walk, ['drive', 'lock', 'mount']);
  assert.deepEqual([...must(node.worked, 'worked')].sort(), [['drive#0', ['screwLa']], ['drive#1', ['screwRa']]]);
  assert.deepEqual(sm.nodes.get('mount')?.instances.map(i => bare(i.baseParts)), node.instances.map(i => bare(i.partsAfter)), 'the motor goes onto its plate as the inspection left it');
  assert.deepEqual(violations(model), []);
  const page = pageOf(played(model), 'js_lock');
  assert.deepEqual([bare(page.shows), bare(page.about), page.page.look, page.focus()], [['motorL', 'pulleyL', 'screwLa', 'screwLb'], ['screwLa'], true, null]);
  assert.ok(page.shows.every(part => JSON.stringify(page.start(part)) === JSON.stringify(page.end(part))), 'nothing moves');
});

test('loosening and tightening screws of a unit take a side in each mirrored unit too', () => {
  const turn = (id: string, verb: string, result: string): Json => ({ id, verb, base: { result }, parts: [plusX], distance: 4 });
  const model = modelOf(mirroredMotors(), [drive, turn('loosen', 'unscrew', 'drive'), turn('tighten', 'retighten', 'loosen'), mountOn('tighten')]);
  assert.deepEqual(model.walk, ['drive', 'loosen', 'tighten', 'mount']);
  for (const id of ['loosen', 'tighten']) assert.deepEqual(sampleOf(model).nodes.get(id)?.instances.map(i => i.arrivals.flatMap(a => a.occ)), [['screwLa'], ['screwRa']]);
  assert.deepEqual(violations(model), []);
  guideOf(model);
});

test('an inspection that cannot go where it is written is told where it belongs', () => {
  const said = (join: Json): string => shapeProblems(join).map(p => p.message).join('\n'), motors = mirroredMotors();
  assert.equal(said(lock(plusX)), '');
  assert.equal(said({ id: 'tight', verb: 'retighten', base: { result: 'drive' }, parts: [plusX] }), '');
  assert.match(said(lock({ name: 'set screw' }, { base: { part: { name: 'motor' } } })), /base: \{result: <join id>\}/);
  assert.match(said(lock(plusX, {})), /an inspect in a unit's chain, base: \{result: <join id>\}/);
  const onBench = lock({ name: 'set screw' }, { chapter: 'Motors' });
  const split = checkInvariants(modelOf(motors, [drive, onBench, mountOn('drive')])).violations.filter(v => v.code === 'UNIT_SPLIT' && v.join === 'lock');
  assert.ok(split.length && split.every(v => v.message.includes('move lock after that join')), 'a bench inspection of parts already joined shows part of a unit');
  const problems = (joins: Json[], code: string): string[] => { const model = modelOf(motors, joins); return [...model.problems, ...model.samples.flatMap(sm => sm.problems)].filter(p => p.code === code).map(p => [p.message, ...p.alternatives ?? []].join('\n')); };
  assert.match(problems([drive, onBench, mountOn('lock')], 'INSPECTION_HAS_NO_RESULT')[0] ?? '', /move lock after the join whose unit it works on/);
  assert.match(problems([drive, lock({ name: 'plate' }), mountOn('lock')], 'NOT_INSTALLED')[0] ?? '', /move lock after the join that brings plate/);
  assert.match(problems([drive, lock({ name: 'pulley', side: 'base:-z' }), mountOn('lock')], 'FILTER_EMPTY')[0] ?? '', /^parts\[0\]\.side: no part its selector names lies on that side of its base part/);
});

test('an inspection of identical units is taught once and its copies are shown done with the rest of the chain', () => {
  const model = modelOf(design(motorParts), [{ ...drive, inputs: [{ part: { name: 'pulley' }, how: place('+z', 30) }] }, lock({ name: 'pulley' }), mountOn('lock')]);
  assert.deepEqual(sampleOf(model).copies.classes.get('lock'), [['drive#0', 'drive#1']]);
  assert.deepEqual(violations(model), []);
  assert.deepEqual(played(model).pages.map(page => page.id), ['js_drive', 'js_lock', 'js_mount', 'js_mount_copies']);
});

for (const verb of ['prepare', 'inspect']) test(`the rest of a machine that a ${verb} works on first is a cart that already holds it`, () => {
  const closed = design([box('body', 'duct', 0, 0, [60, 60, 10]), box('lid', 'lid', 0, 10, [60, 60, 10])]);
  const guide = played(modelOf(closed, [
    { id: 'rest', verb: 'given' },
    { id: 'check', verb, name: 'Machine', chapter: 'Work', base: { result: 'rest' }, ...(verb === 'prepare' ? { operations: [{ id: 'drill', faces: [{ part: { occ: ['body'] }, groups: ['fg_drill'] }] }] } : { parts: [{ occ: ['body'] }] }) },
    { id: 'install', name: 'Machine', chapter: 'Close', base: { result: 'check' }, inputs: [{ part: { occ: ['lid'] }, how: place('+z', 30) }] },
    { id: 'finish', verb: 'inspect', name: 'Machine', chapter: 'Close', base: { result: 'install' }, parts: [{ occ: ['body', 'lid'] }] },
  ]));
  assert.deepEqual(guide.pages.map(page => guide.carts(page).map(cart => [cart.name, bare(cart.parts)])), [[['Machine', ['body']]], [['Machine', ['body', 'lid']]], [['Machine', ['body', 'lid']]]]);
  assert.deepEqual(guideOf(modelOf(closed, [{ id: 'rest', verb: 'given', name: 'Machine' }])).guide.carts, [], 'a machine nothing works on is no cart');
});

test('a drawn belt is shown in its state from the step that first sets one, in the builds that have it', () => {
  const state = (id: string, to: string): Json => ({ id, verb: 'state', sets: { belt: to }, chapter: 'Assemble' });
  const belt: Json = { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Assemble' };
  const model = modelOf(project, [fan, belt, state('wrap', 'wrapped'), state('tighten', 'tight')]), { guide } = guideOf(model);
  const statesOf = (label: string): unknown[] => openAt(guide, model, label).pages.map(page => [page.id, page.drawn.map(({ key, from, to }) => [key, from, to]), page.shows.includes('belt|belt')]);
  assert.deepEqual(statesOf('E'), [['js_fan', [], false], ['js_wrap', [['belt|belt', 'start', 'wrapped']], true], ['js_tighten', [['belt|belt', 'wrapped', 'tight']], true]]);
  assert.deepEqual(statesOf('P'), [['js_fan', [], false]]);
  assert.equal(openAt(guide, model, 'E').find('js_wrap')?.focus(), null, 'no aim its author did not name');
  assert.ok(modelOf(project, [fan, state('wrap', 'wrapped')]).problems.some(p => p.code === 'UNKNOWN_SMART'));
});

test('a belt set again in a later chapter goes on from the state it was left in, each belt its own', () => {
  const lidded = design([box('plate', 'plate', 0, 0, [100, 40, 4]), box('lid', 'lid', 0, 4, [20, 20, 4])], [{ params: { mount: 'E' }, parts: ['plate', 'lid'] }]), belts = ['belt', 'belt-2'];
  const set = (to: string): Json => Object.fromEntries(belts.map(id => [id, to]));
  const guide = played(modelOf(lidded, [...belts.map(id => ({ id, verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Wrap' })), { id: 'wrap', verb: 'state', sets: set('wrapped'), chapter: 'Wrap' },
    { id: 'lid', chapter: 'Close', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['lid'] }, how: place('+z', 10) }] }, { id: 'tighten', verb: 'state', sets: set('tight'), chapter: 'Close', walk: { after: 'lid' } }]));
  assert.deepEqual(['js_wrap', 'js_tighten'].map(id => pageOf(guide, id).drawn.map(({ key, from, to }) => [key, from, to])), [['start', 'wrapped'], ['wrapped', 'tight']].map(own => belts.map(id => [`belt|${id}`, ...own])));
});

test('a build shows only the steps it has, and goes on from the state its own steps left a belt in', () => {
  const apart = design([box('plate', 'plate', 0, 0, [100, 40, 4]), box('one', 'one', -30, 4), box('two', 'two', 30, 4), box('lid', 'lid', 0, 30)], ['one', 'two'].map(id => ({ params: { kit: id }, parts: ['plate', id, 'lid'] })));
  const fit = (id: string, part: string, base: Json, sets?: string): Json => ({ id, chapter: 'Assemble', base, inputs: [{ part: { occ: [part] }, how: place('+z', 30) }], ...(sets ? { sets: { belt: sets } } : {}) });
  const belt: Json = { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Assemble' }, plate = { part: { occ: ['plate'] } };
  const drawnIn = (joins: Json[]): unknown[] => { const model = modelOf(apart, joins), { guide } = guideOf(model); return ['one', 'two'].map(label => openAt(guide, model, label).pages.map(page => [page.id, ...page.drawn.map(({ from, to }) => `${from} ${to}`)])); };
  const same = (states: Record<string, string>): unknown[] => drawnIn([belt, fit('one', 'one', plate, states['one']), fit('two', 'two', { result: 'one' }, states['two']), fit('lid', 'lid', { result: 'two' }, 'tight')]);
  assert.deepEqual(same({ one: 'wrapped', two: 'wrapped' }), [[['js_one', 'start wrapped'], ['js_lid', 'wrapped tight']], [['js_two', 'start wrapped'], ['js_lid', 'wrapped tight']]]);
  assert.deepEqual(same({ one: 'wrapped' }), [[['js_one', 'start wrapped'], ['js_lid', 'wrapped tight']], [['js_two'], ['js_lid', 'start tight']]]);
});

test('a belt changes on the first page a build has of a step, also where that is a later batch', () => {
  const kits = design([box('plate', 'plate', 0, 0, [100, 40, 4]), box('one', 'one', -30, 4), box('two', 'two', 30, 4), box('lid', 'lid', 0, 30)], [['one'], ['two'], ['one', 'two']].map(own => ({ params: { kit: own.join('+') }, parts: ['plate', ...own, 'lid'] })));
  const model = modelOf(kits, [
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'start', chapter: 'Assemble' },
    { id: 'both', chapter: 'Assemble', base: { part: { occ: ['plate'] } }, inputs: ['one', 'two'].map(part => ({ part: { occ: [part] }, how: place('+z', 30) })), sets: { belt: 'wrapped' } },
    { id: 'lid', chapter: 'Assemble', base: { result: 'both' }, inputs: [{ part: { occ: ['lid'] }, how: place('+z', 30) }], sets: { belt: 'tight' } },
  ], { both: { teaching: { batches: [[0], [1]] } } }), { guide } = guideOf(model);
  const seen = (kit: string): unknown[] => openAt(guide, model, kit).pages.map(page => [page.id, ...page.drawn.map(({ from, to }) => `${from} ${to}`), page.moving.includes('belt|belt')]), lid = ['js_lid', 'wrapped tight', true];
  assert.deepEqual(['one', 'two', 'one+two'].map(seen), [[['js_both', 'start wrapped', true], lid], [['js_both_b2', 'start wrapped', true], lid], [['js_both', 'start wrapped', true], ['js_both_b2', 'wrapped wrapped', false], lid]]);
});

test('a belt step after a tool was pushed out no longer shows the tool, and an unknown belt is refused', () => {
  const pins = design([box('block', 'block', 30, 10, [20, 20, 20]), box('pin', 'pin', 0, 10, [4, 4, 20])], [{ params: { mount: 'E' }, parts: ['block', 'pin'] }]);
  const joins = (descriptor: string): Json[] => [{ id: 'guide', verb: 'tool', chapter: 'Assemble', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['pin'] }, how: place('-z', 40) }] }, { id: 'push', chapter: 'Assemble', base: { result: 'guide' }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 25) }] },
    { id: 'belt', verb: 'smart', descriptor, initial: 'start', chapter: 'Assemble' }, { id: 'wrap', verb: 'state', sets: { belt: 'wrapped' }, chapter: 'Assemble', walk: { after: 'push' } }];
  const guide = played(modelOf(pins, joins('test/belt-v1'))), tool = 'tmpdup|tool-pin-guide';
  assert.deepEqual([pageOf(guide, 'js_push').shows.includes(tool), pageOf(guide, 'js_wrap').shows.includes(tool), pageOf(guide, 'js_wrap').shows.includes('occ|pin')], [true, false, true]);
  assert.ok(modelOf(pins, joins('test/belt-v9')).problems.some(p => p.code === 'UNKNOWN_SMART' && p.join === 'belt'));
});

test('a push that drives a part home puts the belt it tensions in its state on the same page', () => {
  const model = modelOf(design(heaterParts, [mountE]), [
    { ...fan, inputs: [{ part: { occ: ['fan'] }, how: place('+z', 30), short: 5 }] },
    { id: 'belt', verb: 'smart', descriptor: 'test/belt-v1', initial: 'wrapped', chapter: 'Assemble' },
    { id: 'home', verb: 'push', base: { result: 'fan' }, parts: [{ occ: ['fan'] }], sets: { belt: 'tight' }, chapter: 'Assemble' },
  ]), home = pageOf(played(model), 'js_home');
  assert.deepEqual(home.drawn.map(({ key, from, to }) => [key, from, to]), [['belt|belt', 'wrapped', 'tight']]);
  assert.deepEqual([bare(home.moving).includes('fan'), bare(home.about)], [true, ['fan']], 'the page is about the fan it moves');
});

test('only a state join or work that moves parts sets a state, and each still needs its own shape', () => {
  const sets = { belt: 'tight' }, motion = { kind: 'translate', dir: '+x', distance: 2 }, base = { result: 'fan' }, parts = [{ occ: ['fan'] }];
  const said = (join: Json): string[] => shapeProblems({ id: 'on', ...join }).map(p => p.message);
  for (const join of [{ verb: 'state', base, sets }, { verb: 'actuate', base, motion, sets }, { verb: 'push', base, parts, sets }]) assert.deepEqual(said(join), []);
  assert.ok(said({ verb: 'state', base: { part: { occ: ['duct'] } }, sets }).some(m => m.includes('base: {result')), 'a part base would start a unit nothing builds');
  for (const join of [{ verb: 'smart', descriptor: 'test/belt-v1' }, { verb: 'state', chapter: 'Assemble' }, { verb: 'state', base }, { verb: 'state', base, parts, sets }, { verb: 'actuate', base, sets }, { verb: 'actuate', base, motion, sets: { belt: '' } }]) assert.equal(said(join).length, 1, JSON.stringify(join));
  assert.equal(said({ verb: 'prepare', base, operations: [{ id: 'a', faces: [] }], sets }).filter(m => m.startsWith('sets belongs')).length, 1);
});

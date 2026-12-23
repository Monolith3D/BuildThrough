// How a step plays the parts it brings: teaching batches one after another or at once, copies of one part one by one,
// loose hardware waiting in line, and the same page for the same part in every build.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BuildGuide } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { normalizeStepPresentation, normalizeTeaching, type Problem } from '../../server/joins/model.ts';
import { hardwareOf } from '../../server/joins/project.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { sub } from '../../server/joins/vec.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { all, bare, blocking, box, type Config, connect, design, type Json, modelOf, movedBy, type Part, pageOf, place, planOf, played, sampleOf, timesOf, went } from './joins_boxes.support.ts';
import { displacedOf, presentOf } from '../../server/joins/operations.ts';

// A plate with a cover, caps, screws, a washer beside them and one other part.
const parts: Part[] = [box('plate', 'plate', 0, 0, [100, 40, 4]), box('cover', 'cover', 0, 4, [40, 40, 4]), box('capA', 'cap A', -40, 4, [10, 10, 4]), box('capB', 'cap B', -40, 4, [10, 10, 4]),
  ...([['s0', -15, 10], ['s1', -10, 0], ['s2', 10, 0]] as const).map(([id, x, y]): Part => ({ id, name: 'screw', at: [x, y, 8], size: [3, 3, 6], head: [0, 0, 1] })), box('washer', 'washer', 40, 3, [8, 8, 1]), { id: 'other', name: 'other', at: [-45, 15, 4], size: [6, 6, 4] }];
const put = (occ: string, distance = 10, more: Json = {}): Json => ({ part: { occ: occ.split(' ') }, how: place('+z', distance), ...more });
const twoLegs = (occ: string): Json => ({ part: { occ: occ.split(' ') }, how: { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] } });
const tilted = (occ: string): Json => put(occ, 20, { how: place('+z', 20, { rock: { axis: '+x', angle: 30, pivot: { part: { occ: [occ] }, at: [0.5, 0.5, 0] } } }) });
const pile = (occ: string): Json => ({ carrier: { occ: ['plate'] }, stack: [{ occ: [occ] }], how: { kind: 'stack', dir: '+z', distance: 10 } });
const without = (...absent: string[]): string[] => parts.map(p => p.id).filter(id => !absent.includes(id));
const builds = (a: string[], b: string[]): Config[] => [{ params: { size: 'A' }, parts: a }, { params: { size: 'B' }, parts: b }];
const project = design(parts), load = (inputs: Json[]): Json => ({ id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs });
const taught = (inputs: Json[], teaching?: Json, configs = all(parts)): GraphModel => modelOf(design(parts, configs), [load(inputs)], teaching ? { load: { teaching } } : {});
const startOf = (guide: BuildGuide, part: string): number => must(timesOf(guide, project).get(part)?.[0], part).start;
const inLine = (guide: BuildGuide, id: string, part: string): boolean => pageOf(guide, id).movesOf(`occ|${part}`).some(move => move.how.queue);

const SCREWS = 's1 s2';
// '' is a page nothing moves on: a build whose guide starts with a part it lacks opens on the parts it has.
for (const [name, inputs, teaching, configs, a, b] of [
  ['a whole batch only one build has', [put('capA'), put('other'), put('cover'), put(SCREWS, 20)], { batches: [[0, 1], [2, 3]] }, builds(without(), without('capA', 'other')), [['capA other'], ['cover', SCREWS]], [['cover', SCREWS]]],
  ['a part and its screw only one build has', [put('capA'), put('s0', 20), put('cover'), put(SCREWS, 20)], { batches: [[0, 1], [2, 3]] }, builds(without(), without('capA', 's0')), [['capA', 's0'], ['cover', SCREWS]], [['cover', SCREWS]]],
  ['a part outside every batch before and after a shared one', [put('capA'), put('cover'), put(SCREWS, 20), put('other')], { batches: [[1, 2]] }, builds(without('other'), without('capA')), [['capA'], ['cover', SCREWS]], [['cover', SCREWS], ['other']]],
  ['the same parts in batches of their own', [put('capA'), put('cover'), put(SCREWS, 20), put('other')], { batches: [[0], [1, 2], [3]] }, builds(without('other'), without('capA')), [['capA'], ['cover', SCREWS]], [['cover', SCREWS], ['other']]],
  ['one batch with an optional screw and a cap that differs', [put('cover'), put('s0', 20), put('capA'), put('capB'), put(SCREWS, 20)], { batches: [[0, 1, 2, 3, 4]] }, builds(without('capB'), without('capA', 's0')), [['cover', 's0', 'capA', SCREWS]], [['cover', 'capB', SCREWS]]],
  ['that optional screw on two legs', [put('cover'), twoLegs('s0'), put('capA'), put('capB'), put(SCREWS, 20)], { batches: [[0, 1, 2, 3, 4]] }, builds(without('capB'), without('capA', 's0')), [['cover', 's0', 's0', 'capA', SCREWS]], [['cover', 'capB', SCREWS]]],
  ['a batch one build ends early', [put('cover'), put('s0', 20), put('other')], { batches: [[0, 1], [2]] }, builds(without(), without('s0')), [['cover', 's0'], ['other']], [['cover'], ['other']]],
  ['a batch that ends on two legs one build lacks', [put('cover'), twoLegs('capA'), put('other')], { batches: [[0, 1]] }, builds(without(), without('capA')), [['cover', 'capA', 'capA'], ['other']], [['cover'], ['other']]],
  ['an optional part on two legs that makes the others go one by one', [put('cover'), put('other'), twoLegs('capA')], { batches: [[0, 1, 2]] }, builds(without(), without('capA')), [['cover', 'other', 'capA', 'capA']], [['cover', 'other']]],
  ['parts on two legs', [twoLegs('capA'), twoLegs('other')], { batches: [[0, 1]] }, builds(without(), without('capA')), [['capA', 'capA', 'other', 'other']], [['', 'other', 'other']]],
  ['parts that are turned in', [tilted('capA'), tilted('other')], { batches: [[0, 1]] }, builds(without(), without('capA')), [['capA', 'capA', 'other', 'other']], [['', 'other', 'other']]],
  ['two batches at once after one that a build lacks', [put('capA'), put('s0', 20), put('cover'), put(SCREWS, 20), put('other')], { batches: [[0, 1], [2, 3], [4]], concurrent: [[1, 2]] }, builds(without(), without('capA', 's0')), [['capA', 's0'], ['cover other s1 s2']], [['cover other s1 s2']]],
  ['screws on two legs between a cover and a washer', [put('cover'), twoLegs('s1'), twoLegs('s2'), pile('washer')], { batches: [[0, 1, 2, 3]] }, all(parts), [['cover', 's1', 's1', 's2', 's2', 'washer']], null],
] as [string, Json[], Json, Config[], string[][], string[][] | null][]) test(`each build plays its own parts in order, a shared part on the same page: ${name}`, () => {
  const model = taught(inputs, teaching, configs), [one, two] = model.samples.map(sm => played(model, sm.sample.label)) as [BuildGuide, BuildGuide | undefined];
  assert.deepEqual([movedBy(one), two ? movedBy(two) : null], [a, b]);
  const pagesOf = (guide: BuildGuide, part: string): string[] => guide.pages.filter(page => page.moving.includes(part)).map(page => page.id);
  for (const guide of [one, two]) for (const page of guide?.pages ?? []) for (const key of page.moving) {
    const part = key.slice(4), later = guide?.pages.slice(page.index + 1).filter(next => next.shows.includes(key)) ?? [];
    if (guide === one && two?.holds(key)) assert.deepEqual(pagesOf(one, key), pagesOf(two, key), part);
    if (later[0]) assert.deepEqual(went(later[0], part)[0], went(page, part)[1], `${part} stays where ${page.id} left it`);
    assert.deepEqual(went(later.at(-1) ?? page, part)[1], [0, 0, 0], `${part} ends at its seat`);
  }
});

test('a group played at once is one run of inputs: one with another input between its batches is refused', () => {
  for (const [inputs, batches] of [[[put('cover'), put('s0', 20), put('other')], [[0], [2]]], [[put('capA'), put('cover'), put('s0', 20), put('other'), put(SCREWS, 20)], [[1], [3]]]] as [Json[], number[][]][]) {
    const teaching = { batches, concurrent: [[0, 1]] }, problems: Problem[] = [];
    assert.equal(normalizeTeaching(teaching, 'load', problems)?.concurrent, undefined);
    assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && p.message.includes('not one run')));
    assert.ok(compileGraph(taught(inputs, teaching)).errors.some(e => e.code === 'BATCH_ROW_ADMISSION' && e.message.includes('out of the order it was checked in')));
  }
  assert.deepEqual(movedBy(played(taught([put('cover'), put('other'), put('s0', 20)], { batches: [[0], [1]], concurrent: [[0, 1]] }))), [['cover other'], ['s0']]);
});

test('a batch places the part it secures, then its hardware in line, in one step the hardware waits for at its start', () => {
  const inputs = (screws: Json, cover = put('cover')): Json[] => [cover, screws, pile('washer')], batches = { batches: [[0, 1, 2]] };
  const model = taught(inputs(put(SCREWS, 20)), batches), guide = played(model), head = pageOf(guide, 'js_load');
  assert.deepEqual(movedBy(guide), [['cover', SCREWS, 'washer']]);
  assert.deepEqual([inLine(guide, 'js_load', 'cover'), inLine(guide, 'js_load_b2', 's1'), inLine(guide, 'js_load_b2', 's2')], [false, true, true]);
  for (const [part, id] of [['s1', 'js_load_b2'], ['s2', 'js_load_b2'], ['washer', 'js_load_b3']] as const) assert.deepEqual(went(head, part), [went(pageOf(guide, id), part)[0], went(pageOf(guide, id), part)[0]], `${part} waits where its own move begins`);
  assert.deepEqual(went(head, 's1')[0], [0, 0, 20]);
  const cover = must(sampleOf(model).operations.get('load')?.find(op => op.movers.includes('cover')), 'the cover\'s move');
  for (const part of ['s1', 's2', 'washer']) assert.ok(presentOf(cover).includes(part), `the cover is checked against ${part}`);
  assert.deepEqual(new Map(displacedOf(cover)).get('s1'), sub([0, 0, 20], cover.frame), 'where it waits');
  assert.deepEqual(movedBy(played(taught(inputs(put(SCREWS, 20), twoLegs('cover')), batches))), [['cover', 'cover', SCREWS, 'washer']], 'after the last leg of the part they secure');
  const driven = played(taught([put('cover'), put(SCREWS, 20, { how: { kind: 'screw', distance: 20 } })], { batches: [[0, 1]] }));
  assert.deepEqual(went(pageOf(driven, 'js_load'), 's1')[1], went(pageOf(driven, 'js_load_b2'), 's1')[0], 'screws that are driven wait too');
  assert.deepEqual(movedBy(played(taught([put('cover'), put(SCREWS, 20)], { batches: [[0, 1]], magazine: false }))), [['cover s1 s2']], 'taught without lines they are one staggered train');
});

test('a batch is a line of hardware in every build or in none', () => {
  const some = builds(without('washer'), without('cover', 'washer'));
  const model = taught([put('cover'), put(SCREWS, 20), put('other')], { batches: [[0, 1], [2]] }, some);
  assert.deepEqual(['A', 'B'].map(label => movedBy(played(model, label))), [[['cover s1 s2'], ['other']], [[SCREWS], ['other']]]);
  assert.deepEqual(['A', 'B'].map(label => inLine(played(model, label), 'js_load', 's1')), [false, false]);
  // The first input is a screw in A and a bracket in B, the second a screw in both.
  const mixed = [box('plate', 'plate', 0, 0, [100, 20, 10]), box('bracket', 'bracket', -30, 7, [10, 10, 4]), ...[-30, 30].map((x, i): Part => ({ id: `s${i}`, name: 'M3 screw', at: [x, 0, 9], size: [3, 3, 8], head: [0, 0, 1] }))];
  const secured = modelOf(design(mixed, builds(['plate', 's0', 's1'], ['plate', 'bracket', 's1'])), [load([put('s0 bracket'), put('s1', 10, { how: { kind: 'screw', distance: 10 } })])], { load: { teaching: { batches: [[0, 1]] } } });
  assert.deepEqual(['A', 'B'].map(label => movedBy(played(secured, label))), [[['s0', 's1']], [['bracket', 's1']]]);
  assert.ok(['A', 'B'].every(label => played(secured, label).pages.every(page => page.moves.every(move => !move.how.queue))));
});

test('a stack in a batch that plays as one train is refused, wherever a build mixes them', () => {
  const mixes = (model: GraphModel): boolean => [...model.problems, ...presentationProblems(model.graph)].some(p => p.code === 'BATCH_MIXES_MAGAZINE');
  const atOnce = { batches: [[0, 1], [2]], concurrent: [[0, 1]] }, one = { batches: [[0, 1, 2]] };
  assert.deepEqual([mixes(taught([put('cover'), put(SCREWS, 20), put('other')], atOnce)), mixes(taught([put('cover'), pile('washer'), put('other')], atOnce))], [false, true]);
  assert.equal(mixes(taught([put('cover'), put(SCREWS, 20), pile('washer')], one)), false);
  assert.equal(mixes(taught([put('cover'), put(SCREWS, 20), pile('washer')], one, builds(without(), without('cover')))), true, 'a build plays it without its first input');
  assert.equal(mixes(taught([put('cover'), pile('washer'), put('s0', 20)], one, builds(['plate', 'cover', 'washer'], ['plate', 's0']))), true);
  assert.equal(mixes(taught([put('cover'), pile('washer')], { batches: [[0, 1]] }, builds(['plate', 'cover'], ['plate', 'washer']))), false, 'no build plays the stack with another part');
});

test('a teaching may keep loose pieces out of a line on its own', () => {
  const read = (teaching: Json): { teaching: unknown; codes: string[] } => { const problems: Problem[] = []; return { teaching: normalizeStepPresentation({ teaching }, 'rows', problems).teaching, codes: problems.map(p => p.code) }; };
  const alone = { batches: [], magazine: false };
  for (const written of [{ magazine: false }, alone]) assert.deepEqual(read(written), { teaching: alone, codes: [] });
  for (const bad of [{ magazine: true }, {}, { batches: [], concurrent: [[0, 1]], magazine: false }]) assert.ok(read(bad).codes.includes('BAD_SHAPE'), JSON.stringify(bad));
});

test('screws of one kind go in one by one, however they are written: untaught, brought together or as a batch', () => {
  const bracket = put('other'), one = played(taught([put('s0 s1 s2', 20), bracket])), times = timesOf(one, project);
  assert.deepEqual(movedBy(one), [['s0 s1 s2'], ['other']]);
  assert.deepEqual(['s0', 's1', 's2'].map(part => [times.get(part)?.[0]?.start, inLine(one, 'js_load', part)]), [[0, true], [500, true], [1000, true]]);
  for (const other of [taught([put('s0 s1 s2', 20), bracket], { batches: [[0]] }), taught([put('s0 s1 s2', 20, { together: true }), bracket])]) assert.deepEqual([movedBy(played(other)), timesOf(played(other), project)], [movedBy(one), times]);
  const plain = played(taught([put('s0 s1 s2', 20, { together: true }), bracket], { batches: [], magazine: false }));
  assert.deepEqual(['s0', 's1', 's2'].map(part => [startOf(plain, part), inLine(plain, 'js_load', part)]), [[0, false], [500, false], [1000, false]], 'out of the line they are still one by one');
  const mixed = played(taught([put('cover s0 s1 s2', 20, { together: true }), bracket]));
  assert.deepEqual(['cover', 's0', 's1', 's2'].map(part => startOf(mixed, part)), [0, 0, 500, 1000], 'different parts brought together go in at once');
});

test('a row of driven screws waits in line in the order it is checked in, after the part it secures', () => {
  const drive = (part: string): Json => ({ part: { occ: [part] }, how: { kind: 'screw', distance: 10 } });
  const row = played(taught([drive('s1'), drive('s2')], { batches: [[0, 1]] })), mixed = played(taught([put('cover'), drive('s1'), drive('s2')], { batches: [[0, 1, 2]] }));
  assert.deepEqual(row.pages[0]?.movesOf('occ|s1').map(({ how }) => how), [{ screw: true, queue: true, stagger: 500, order: ['occ|s1', 'occ|s2'] }]);
  assert.deepEqual([startOf(row, 's1'), startOf(row, 's2')], [0, 500]);
  assert.deepEqual([movedBy(mixed), inLine(mixed, 'js_load_b2', 's1')], [[['cover', SCREWS]], true]);
  assert.equal(inLine(played(taught([drive('s1'), drive('s2')], { batches: [[0, 1]], magazine: false })), 'js_load', 's1'), false);
});

test('batches played at once start together, each its own train, identical parts too', () => {
  const same = played(taught([put('s0', 20), put(SCREWS, 20), put('other')], { batches: [[0], [1]], concurrent: [[0, 1]] })), mixed = played(taught([put('cover'), put(SCREWS, 20), put('other')], { batches: [[0], [1]], concurrent: [[0, 1]] }));
  assert.deepEqual([movedBy(same), ['s0', 's1', 's2'].map(part => startOf(same, part))], [[['s0 s1 s2'], ['other']], [0, 0, 500]]);
  assert.deepEqual([movedBy(mixed), ['cover', 's1', 's2'].map(part => startOf(mixed, part))], [[['cover s1 s2'], ['other']], [0, 0, 500]]);
  assert.deepEqual(movedBy(played(taught([put('cover'), put(SCREWS, 20)], { batches: [[0], [1]] }))), [['cover'], [SCREWS]], 'otherwise each batch is a step');
});

test('copies on two legs never move at once: each is lowered and turned in before the next starts, and waits as it will start', () => {
  const clips = [box('plate', 'plate', 0, 0, [100, 40, 4]), ...[0, 1, 2].map(i => box(`c${i}`, 'clip', i * 30 - 30, 4, [4, 4, 4])), box('cap', 'cap', 45, 4, [4, 4, 4])], board = design(clips);
  const rock = { axis: '+x', angle: 30, pivot: { part: { name: 'clip' }, at: [0.5, 0.5, 0] } }, clip = (how: Json): Json[] => [load([{ part: { name: 'clip' }, how }, put('cap')])];
  const oneByOne = (guide: BuildGuide, own: typeof project, order: string[]): void => {
    const spans = order.map(part => must(timesOf(guide, own).get(part), part));
    spans.forEach((span, i) => { assert.ok(span.length === 2 && (span[0]?.end ?? 0) <= (span[1]?.start ?? 0) && (span[1]?.end ?? 0) <= (spans[i + 1]?.[0]?.start ?? Infinity), `${order[i]}: ${JSON.stringify(spans)}`); });
  };
  for (const how of [place('+z', 20, { rock }), { kind: 'path', via: [[0, 0, 20], [0, 0, 10]] }]) for (const steps of [{}, { load: { teaching: { batches: [[0]] } } }]) {
    const guide = played(modelOf(board, clip(how), steps));
    assert.deepEqual(movedBy(guide), [['c0', 'c0', 'c1', 'c1', 'c2', 'c2'], ['cap']]);
    oneByOne(guide, board, ['c0', 'c1', 'c2']);
  }
  const rocked = played(taught(['cover', 'washer', 'other'].map(tilted), { batches: [[0, 1, 2]] })), head = must(rocked.pages[0], 'the first page');
  assert.deepEqual(movedBy(rocked), [['cover', 'cover', 'washer', 'washer', 'other', 'other']]);
  oneByOne(rocked, project, ['cover', 'washer', 'other']);
  for (const part of ['occ|washer', 'occ|other']) {
    const turns = rocked.pages.flatMap(page => page.movesOf(part)).find(move => move.turn && JSON.stringify(move.turn[0]) !== JSON.stringify(move.turn[1]));
    assert.deepEqual(head.start(part).turn, turns?.turn?.[0], `${part} waits tilted, never level`);
  }
});

test('a washer and its screw on one axis wait behind each other and go in one at a time', () => {
  const pair = [box('plate', 'plate', 0, 0, [40, 40, 4]), box('washer', 'washer', 0, 2.5, [8, 8, 1]), { ...box('screw', 'screw', 0, 5, [3, 3, 4]), head: [0, 0, 1] } as Part];
  const fit = (own: Part[], stack: Json[]): GraphModel => modelOf(design(own), [load([{ stack, how: { kind: 'stack', dir: '+z', distance: 20 } }])]);
  const plan = planOf(pageOf(played(fit(pair, [{ occ: ['washer'] }, { occ: ['screw'] }])), 'js_load'), design(pair)).parts;
  assert.deepEqual(['occ|washer', 'occ|screw'].map(part => [plan.get(part)?.start, plan.get(part)?.queue?.ahead.length]), [[0, 0], [500, 1]]);
  assert.ok((plan.get('occ|screw')?.queue?.offset ?? 0) > 0, 'the screw waits further out');
  // A shim off the axis loads with the stack as written. A stud with no head side has no direction to load along.
  const loose = fit([...pair, box('shim', 'shim', 12, 3.5, [8, 8, 1]), box('stud', 'stud', -15, 5, [3, 3, 4])], [{ occ: ['washer', 'shim'] }, { occ: ['screw', 'stud'] }]), sm = sampleOf(loose);
  assert.deepEqual(sm.problems.map(p => [p.code, !!p.warning]), [['NOT_A_FASTENER', false], ['STACK_OFF_AXIS', true]]);
  assert.deepEqual(sm.nodes.get('load')?.instances[0]?.arrivals.map(a => a.occ[0]), ['washer', 'shim', 'screw']);
});

test('two stacks on one pin load at once and are refused where their paths meet', () => {
  const pin = [box('pin', 'pin', 0, 0, [2, 2, 20]), box('w0', 'washer', 0, 4, [4, 4, 1]), box('m1', 'shim', 0, 8, [4, 4, 1])];
  const stack = (occ: string): Json => ({ carrier: { occ: ['pin'] }, stack: [{ occ: [occ] }], how: { kind: 'stack', dir: '+z', distance: 26 } });
  assert.ok(blocking(modelOf(design(pin), [{ id: 'load', base: { part: { occ: ['pin'] } }, inputs: [stack('w0'), stack('m1')] }], { load: { teaching: { batches: [[0, 1]] } } })).includes('STACK_PATHS_MEET load'));
});

test('hardware is the fasteners, the nuts they go into and the washers they clamp, never the part a screw holds', () => {
  const own = connect(design([box('plate', 'plate', 0, 0, [100, 20, 10]), box('nut', 'M3 nut', 0, -8, [6, 6, 3]), box('clip', 'clip', 40, 0, [4, 4, 4]), { id: 'screw', name: 'M3 screw', at: [0, 0, 9], size: [3, 3, 16], head: [0, 0, 1] },
    box('guide', 'guide', 20, -8, [6, 6, 3]), box('washer', 'washer', 0, 6, [7, 7, 1]), box('corner', 'corner', 0, 6, [30, 30, 30])]),
  { kind: 'bolted', roles: { screw: 'fastener', nut: 'threaded-into', plate: 'threaded-into', guide: 'threaded-into' } }, { kind: 'slide', roles: { guide: 'guide', plate: 'slider' } }, { kind: 'bolted', roles: { screw: 'fastener', washer: 'clamped', corner: 'clamped' } });
  assert.deepEqual(bare(hardwareOf(own)), ['nut', 'screw', 'washer']);
});

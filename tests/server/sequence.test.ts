// The compiler's own form of a guide (server/sequence): one timeline of every build, read in order.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import type { BuildMatrix } from '../../core/build-lanes.js';
import { at, must } from '../../server/checked.ts';
import { cartAtomsAt, cartCreatedAt, cartParentAt, validateCarts, type CartEvent } from '../../server/sequence/carts.ts';
import { writeCarriedParts } from '../../server/sequence/carry.ts';
import { screwProgress } from '../../core/motion-progress.js';
import { makeVisibilityExpander, sampleTimelineState, segmentSetMembers, timelineAdmissionTargets, timelineRecord, timelineStepMovingTargets, type TimelineSegment, type TimelineSequence, type TimelineStep, type TimelineTrack } from '../../server/sequence/stage-timeline.ts';
import { stepAdmissionInput } from '../../server/sequence/step-admission.ts';
import { chainCameraIndex, chainMemberIndexes, stepChainErrors } from '../../server/sequence/step-chain.ts';
import { sequenceDocProblems, validateStageTimelineSequence } from '../../server/sequence/validate.ts';
import { mirrorViewAcrossYZ, orientationLinkStatus, resolveCoverFocus, resolveCoverView, resolvedFocusSet, resolveStepFocus, resolveStepView, resolveStepViewDetails } from '../../server/sequence/view-link.ts';

const HALF = Math.SQRT1_2, TURNED = [0, HALF, 0, HALF];
const move = (id: string, target: string, from: number[], to: number[], more: Partial<TimelineTrack> = {}): TimelineTrack => ({ id, target, channel: 'translation', startMs: 0, durationMs: 500, from, to, ...more });
const segment = (stepKey: string, more: Partial<TimelineSegment> & { reveal?: string[]; hide?: string[] } = {}): TimelineSegment => {
  const { reveal = [], hide = [], ...rest } = more;
  return { kind: 'step', stepKey, durationMs: 500, bridgeBefore: { kind: 'bridge', durationMs: 500, visibility: { reveal, hide }, tracks: [] }, visibility: { reveal: [], hide: [] }, tracks: [], behaviors: {}, focusEffective: [], ...rest };
};
const state = (visible: string[] = [], more = {}) => ({ visible, pose: {}, rotation: {}, rotationPivot: {}, ...more });
function guide(stages: Record<string, { segments: TimelineSegment[]; initial?: ReturnType<typeof state> } & Record<string, unknown>>, more: Partial<TimelineSequence> & { step?: Record<string, Partial<TimelineStep>> } = {}): TimelineSequence {
  const { step = {}, ...rest } = more;
  return {
    timelineVersion: 1, stageOrder: Object.keys(stages), groups: [], roleGroup: {}, steps: Object.entries(stages).flatMap(([stageId, stage]) => stage.segments.map(({ stepKey }) => ({ key: stepKey, stageId, ...step[stepKey] }))),
    stageTimelines: Object.fromEntries(Object.entries(stages).map(([id, stage]) => [id, { version: 1, id, label: id, initial: state(), ...stage }])), ...rest,
  };
}
const refused = (seq: TimelineSequence, why: RegExp): void => { assert.ok(validateStageTimelineSequence(seq).some(problem => why.test(problem)), `${String(why)}: ${JSON.stringify(validateStageTimelineSequence(seq))}`); };

const groups = [{ id: 'bearing', members: ['occ|b1', 'occ|b2'] }, { id: 'standoff', members: ['occ|s1'] }, { id: 'screw', members: ['occ|f1'] }, { id: 'frame', members: ['occ|fr1'] }];
/** One unit that grows over three steps, and a screw that ends up inside it. */
const units = (more: { frame?: CartEvent[]; stack?: CartEvent[]; screw?: CartEvent[] } = {}): TimelineSequence => guide({
  st: { initial: state(['occ|fr1']), segments: [
    segment('s1', { sets: [{ id: 'stack' }], reveal: ['set|stack'], tracks: [move('t1', 'occ|b1', [0, 0, 10], [0, 0, 0], { set: 'stack' })] }),
    segment('s2', { sets: [{ id: 'stack' }], reveal: ['set|stack'], tracks: [move('t2', 'occ|s1', [0, 0, 10], [0, 0, 0], { set: 'stack' })] }),
    segment('s3', { sets: [{ id: 'screws' }], reveal: ['set|screws'], tracks: [move('t3', 'occ|f1', [0, 0, 10], [0, 0, 0], { set: 'screws' })] }),
  ] },
}, { groups: structuredClone(groups), carts: [
  { id: 'stack', label: 'Idler stack', history: [{ step: 's1', add: ['bearing'] }, { step: 's2', add: ['standoff'] }, ...more.stack ?? []] },
  { id: 'screws', history: [{ step: 's3', add: ['screw'] }, ...more.screw ?? []] },
  { id: 'whole', history: [{ step: 's1', add: ['frame'] }, ...more.frame ?? []] },
] });

test('a unit holds what its history gave it up to that step, also through the units inside it', () => {
  const plain = units(), nested = units({ frame: [{ step: 's2', nest: ['stack'] }], stack: [{ step: 's3', nest: ['screws'] }] });
  assert.deepEqual(validateStageTimelineSequence(plain), []);
  assert.deepEqual([cartAtomsAt(plain, 'stack', 's1'), cartAtomsAt(plain, 'stack', 's2'), cartAtomsAt(plain, 'screws', 's1')], [['bearing'], ['bearing', 'standoff'], []]);
  assert.equal(cartCreatedAt(plain, 'screws'), 's3');
  assert.deepEqual(makeVisibilityExpander(plain)('set|stack', 's1'), ['occ|b1', 'occ|b2']);
  assert.ok(!must(timelineRecord(plain, 0), 's1').finish.visible.includes('occ|s1') && must(timelineRecord(plain, 1), 's2').finish.visible.includes('occ|s1'));
  assert.deepEqual(validateStageTimelineSequence(nested), []);
  assert.deepEqual([cartAtomsAt(nested, 'whole', 's1'), cartAtomsAt(nested, 'whole', 's3')], [['frame'], ['frame', 'bearing', 'standoff', 'screw']]);
  assert.deepEqual([cartParentAt(nested, 'screws', 's3'), cartParentAt(nested, 'stack', 's1')], ['stack', null]);
  assert.deepEqual(cartAtomsAt(units({ frame: [{ step: 's2', nest: ['stack'] }, { step: 's3', release: ['stack'] }] }), 'whole', 's3'), ['frame']);
  assert.deepEqual(cartAtomsAt(units({ stack: [{ step: 's3', remove: ['bearing'] }] }), 'stack', 's3'), ['standoff']);
});

test('a wrong unit is refused', () => {
  const wrong = (event: CartEvent, why: RegExp): void => { assert.ok(validateCarts(units({ stack: [event] })).some(problem => why.test(problem)), String(why)); };
  wrong({ step: 'nope', add: ['screw'] }, /must identify a step/);
  wrong({ step: 's3', add: ['missing'] }, /unknown atom/);
  wrong({ step: 's1', add: ['screw'] }, /out of step order/);
  wrong({ step: 's3', nest: ['gone'] }, /nests unknown cart gone/);
  wrong({ step: 's3', release: ['screws'] }, /releases cart screws/);
  assert.ok(validateCarts(units({ frame: [{ step: 's2', nest: ['stack'] }], stack: [{ step: 's3', nest: ['whole'] }] })).some(problem => /inside itself/.test(problem)));
  const early = units();
  at(must(early.stageTimelines?.st, 'st').segments, 0).sets = [{ id: 'screws' }];
  refused(early, /holds nothing at step s1/);
});

test('a screw is sampled where the player draws it, on its own thread', () => {
  const thread = { pitchMm: 2, travelMm: 2 }, from: [number, number, number] = [0, 0, 20];
  const seq = guide({ x: { initial: state(['occ|a']), segments: [segment('x1', { tracks: [move('in', 'occ|a', from, [0, 0, 0], { behaviors: { progress: 'screw', screwIn: true, thread } })] })] } });
  for (const t of [0.2, 0.6, 0.9]) assert.ok(Math.abs(must(sampleTimelineState(seq, 0, t * 500).pose['occ|a']?.[2], 'height') - 20 * (1 - screwProgress(t, 20, thread))) < 1e-9);
  assert.notEqual(screwProgress(0.6, 20, thread), screwProgress(0.6, 20));
});

test('state adds up over a stage, and a part put in before keeps the turn it was put in with', () => {
  const turn = { id: 'turn', target: 'occ|nut', channel: 'rotation', startMs: 0, durationMs: 500, from: TURNED, to: [0, 0, 0, 1], pivot: [1, 2, 3] };
  const seq = guide({
    x: { initial: state(['occ|nut'], { rotation: { 'occ|nut': TURNED }, rotationPivot: { 'occ|nut': [0, 0, 0] } }), segments: [
      segment('x1', { reveal: ['occ|a'], tracks: [turn, move('late', 'occ|a', [0, 0, 10], [0, 0, 0], { startMs: 250, durationMs: 250 }), move('soon', 'occ|a', [0, 0, 20], [0, 0, 10], { durationMs: 250 })] }), segment('x2', { hide: ['occ|a'] })] },
    y: { initial: state(['occ|nut', 'occ|new'], { pose: { 'occ|nut': [10, 0, 0] }, rotation: { 'occ|nut': TURNED, 'occ|new': TURNED }, rotationPivot: { 'occ|nut': [0, 0, 0], 'occ|new': [0, 0, 0] } }), segments: [segment('y1')] },
  });
  const [x1, x2, y1] = [0, 1, 2].map(index => must(timelineRecord(seq, index), `step ${index}`)) as [NonNullable<ReturnType<typeof timelineRecord>>, NonNullable<ReturnType<typeof timelineRecord>>, NonNullable<ReturnType<typeof timelineRecord>>];
  assert.deepEqual([x1.start.pose['occ|a'], x1.finish.pose['occ|a'], x1.finish.rotationPivot['occ|nut']], [[0, 0, 20], [0, 0, 0], [1, 2, 3]]);
  assert.ok(x1.finish.visible.includes('occ|a') && !x2.start.visible.includes('occ|a'));
  assert.deepEqual([y1.start.rotation['occ|nut'], y1.start.rotation['occ|new'], y1.start.pose['occ|nut']], [undefined, TURNED, [10, 0, 0]]);
  assert.ok(Object.isFrozen(x1.finish) && Object.isFrozen(x1.finish.pose));
  assert.deepEqual([100, 250, 375].map(ms => sampleTimelineState(seq, 0, ms).pose['occ|a']), [[0, 0, 16], [0, 0, 10], [0, 0, 5]]);
  assert.ok(timelineAdmissionTargets(seq, 0).includes('occ|a') && !timelineAdmissionTargets(seq, 2).includes('occ|nut'), 'a part is new once in a guide');
});

test('a half turn goes over its middle', () => {
  const half = (mid: number[], channel = 'rotation'): TimelineSequence => guide({ s: { initial: state(['occ|p']), segments: [segment('turn', { tracks: [channel === 'rotation' ? { id: 'r', target: 'occ|p', channel, startMs: 0, durationMs: 500, from: [HALF, 0, 0, HALF], mid, to: [-HALF, 0, 0, HALF], pivot: [0, 0, 0] } : move('r', 'occ|p', [0, 0, 0], [1, 0, 0], { mid })] })] } });
  for (const mid of [[1, 0, 0, 0], [0, 0, 0, 1]]) assert.deepEqual(must(sampleTimelineState(half(mid), 0, 250).rotation['occ|p'], 'turn').map(v => Math.round(v)), mid);
  refused(half([2, 0, 0, 0]), /\.mid must be a unit quaternion/);
  refused(half([1, 0, 0, 0], 'translation'), /\.mid is for a rotation/);
});

test('a step plays for what it moves, else for what it shows for the first time', () => {
  const seq = guide({ st: { initial: state(['occ|fr1']), segments: [segment('s1'), segment('s2', { reveal: ['occ|a'] }), segment('s3', { tracks: [move('t', 'occ|a', [0, 0, 1], [0, 0, 0])] })] } });
  const inputs = seq.steps.map(step => stepAdmissionInput(seq, step));
  assert.deepEqual(inputs.map(input => [input.workTargets, input.introductionTargets, input.firstVisible]), [[[], [], ['occ|fr1']], [[], ['occ|a'], []], [['occ|a'], [], []]]);
  assert.deepEqual(timelineStepMovingTargets(units(), 1), ['occ|s1']);
  assert.deepEqual([...segmentSetMembers(at(must(units().stageTimelines?.st, 'st').segments, 1), units())], [['stack', ['occ|b1', 'occ|b2', 'occ|s1']]]);
});

test('a chain is one step to a reader, and keeps its camera until a member sets one', () => {
  const steps = [{ stageId: 's' }, { stageId: 's' }, { stageId: 's', continues: true }, { stageId: 's', continues: true, focus: [] }, { stageId: 's', continues: true }], all = (): boolean => true;
  assert.deepEqual([chainMemberIndexes(steps, 3), chainMemberIndexes(steps, 0)], [[1, 2, 3, 4], [0]]);
  assert.deepEqual([2, 3, 4].map(index => chainCameraIndex(steps, index, all)), [1, 3, 3]);
  assert.equal(chainCameraIndex(steps, 4, index => index !== 3), 1);
  assert.deepEqual(stepChainErrors(steps), []);
  assert.match(String(stepChainErrors([{ stageId: 's', continues: true }])), /has no step to continue/);
  assert.match(String(stepChainErrors([{ stageId: 'a' }, { stageId: 'b', continues: true }])), /cannot cross a stage boundary/);
  assert.match(String(stepChainErrors([{ stageId: 's' }, { stageId: 's', continues: true, isStageThumbnail: true }])), /only its head may be the stage cover/);
});

test('a camera is carried on inside its stage, or taken from another step', () => {
  const source = { r: [0.1, 0.2, 0.3, Math.sqrt(0.86)], f: 0, z: 1.35, ground: { face: 'LEFT' } };
  const steps = [
    { key: 'a', stageId: 'one', views: { 0: source }, focus: ['frame'] }, { key: 'b', stageId: 'one' }, { key: 'c', stageId: 'one', focus: [], cover: { views: { 0: { r: [0, 0, 0, 1], z: 2 } }, focus: ['cover'] } },
    { key: 'd', stageId: 'two' }, { key: 'e', stageId: 'two', orientationLink: { stepKey: 'a' } }, { key: 'f', stageId: 'two', orientationLink: { stepKey: 'b', transform: 'identity' } }, { key: 'g', stageId: 'two', orientationLink: { stepKey: 'g' } },
  ];
  assert.deepEqual(resolveStepViewDetails(steps, 2, '0'), { view: source, kind: 'inherited', sourceIdx: 0 });
  assert.equal(resolveStepView(steps, 3, '0'), null);
  assert.deepEqual([0, 1, 2, 3].map(index => resolveStepFocus(steps, index)), [['frame'], ['frame'], [], []]);
  assert.deepEqual([resolveCoverFocus(steps, 2), resolveCoverView(steps, 1, '0')], [['cover'], source]);
  const mirrored = must(mirrorViewAcrossYZ(source), 'mirrored');
  assert.deepEqual(resolveStepView(steps, 4, '0'), mirrored);
  assert.deepEqual([mirrored.z, mirrored.ground?.face, must(mirrorViewAcrossYZ(mirrored), 'twice').r.map(v => Math.round(v * 1e6))], [1.35, 'RIGHT', source.r.map(v => Math.round(v * 1e6))]);
  assert.deepEqual([orientationLinkStatus(steps, 5).reason, orientationLinkStatus(steps, 6).reason], ['Orientation link source has no explicit camera', 'Orientation link is circular']);
});

test('an aim at a set means its parts on that step, and an aim at a belt follows the belt that takes its place', () => {
  const belt = (id: string, descriptor = id) => ({ id, kind: 'belt', descriptor, initialState: 'start', stepStates: { s2: 'ready' } });
  const seq = units();
  Object.assign(at(seq.steps, 1), { focus: ['set|stack', 'belt|first'] });
  Object.assign(must(seq.stageTimelines?.st, 'st'), { smartObjects: [belt('first'), belt('second')] });
  const table = { descriptors: { first: { buildCells: { mode: { a: 'need' } } }, second: { focusTwinOf: 'first', buildCells: { mode: { b: 'need' } } } } };
  assert.deepEqual([...resolvedFocusSet(seq, 1)], ['occ|b1', 'occ|b2', 'occ|s1', 'belt|first']);
  assert.deepEqual([...resolvedFocusSet(seq, 2, false, table)].slice(-2), ['belt|first', 'belt|second']);
});

test('a wrong guide file is refused, each for its own reason', () => {
  const change = (edit: (segments: TimelineSegment[], seq: TimelineSequence) => void): TimelineSequence => { const seq = units(); edit(must(seq.stageTimelines?.st, 'st').segments, seq); return seq; };
  refused(change(([first]) => first?.tracks.push(move('again', 'occ|b1', [0, 0, 1], [0, 0, 0]))), /overlaps/);
  refused(change(([first, second]) => second?.tracks.push({ ...at(must(first, 's1').tracks, 0) })), /unique across the sequence/);
  refused(change((_, seq) => { seq.steps.push({ ...at(seq.steps, 0) }); }), /steps keys must be unique/);
  refused(change((_, seq) => { seq.steps.reverse(); }), /must exactly follow stageOrder/);
  refused(change(([, second]) => second?.bridgeBefore?.visibility.reveal.push('set|nowhere')), /not declared on this step/);
  refused(change(([first]) => first?.tracks.push(move('x1', 'occ|b2', [0, 0, 1], [0, 0, 0], { xf: 'pair', behaviors: { staggerMs: 100 } }), move('x2', 'occ|fr1', [0, 0, 1], [0, 0, 0], { xf: 'pair', behaviors: { staggerMs: 200 } }))), /one transform means one behavior/);
  const copy = { id: 'copy', sourceTarget: 'bearing', createdAtStepKey: 's1', copies: 2, offset: [24, 0, 0] as [number, number, number] }, copied = (more: object, hold = true) => change(([first], seq) => { Object.assign(must(seq.stageTimelines?.st, 'st'), { narrationDuplicates: [{ ...copy, ...more }] }); if (hold) first?.bridgeBefore?.visibility.reveal.push('tmpdup|copy'); });
  assert.deepEqual(validateStageTimelineSequence(copied({})), []);
  refused(copied({}, false), /revealed exactly once/);
  refused(copied({ standsFor: ['set|stack'] }), /occurrence ids only/);
  refused(copied({ standsFor: ['occ|b1'] }), /must not repeat the occurrences|already moves/);
  assert.deepEqual(sequenceDocProblems({ version: 2, _rev: 1, format: 'monolith-sequence-doc-v2', seq: units() }), []);
  assert.match(String(sequenceDocProblems({ version: 2, _rev: -1, format: 'monolith-sequence-doc-v2', extra: 1, seq: units() })), /_rev must be.*unsupported fields extra/);
});

interface Carry { manifest: unknown; sequence: { seq: TimelineSequence }; expect: { members: Record<string, Record<string, string[]>>; withoutStations: Record<string, Record<string, string[]>> }; builds: { manifest: unknown; matrix: BuildMatrix; sequence: { seq: TimelineSequence }; expect: Record<'withTree' | 'withoutTree', Record<string, string[]>> } }
test('a unit that takes stations along is written out as plain parts and plain moves', () => {
  const { manifest, sequence, expect, builds } = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/cart-carry.json'), 'utf8')) as Carry, before = JSON.stringify(sequence);
  const all = (seq: TimelineSequence, wanted: Record<string, Record<string, string[]>>): void => { for (const [cart, steps] of Object.entries(wanted)) for (const [step, atoms] of Object.entries(steps)) assert.deepEqual(cartAtomsAt(seq, cart, step), atoms, `${cart} at ${step}`); };
  all(writeCarriedParts(sequence.seq, null, null), expect.withoutStations);
  const seq = writeCarriedParts(sequence.seq, manifest, null), s3 = seq.steps.findIndex(step => step.key === 's3');
  all(seq, expect.members);
  assert.deepEqual(validateStageTimelineSequence(seq), []);
  assert.equal(JSON.stringify(sequence), before);
  const record = must(timelineRecord(seq, s3), 's3');
  assert.deepEqual([record.bridgeStart.pose['occ|o2'], record.finish.pose['occ|o2'], sampleTimelineState(seq, s3, 250).pose['occ|o8']], [[-50, 0, 0], [0, 0, 0], [-25, 0, 0]], 'a carried part waits, moves and lands with its unit');
  assert.equal(record.segment.tracks.length, 6);
  // What a unit takes along is judged build by build: only what each build had before.
  for (const [matrix, wanted] of [[builds.matrix, builds.expect.withTree], [null, builds.expect.withoutTree]] as const) {
    const own = writeCarriedParts(builds.sequence.seq, builds.manifest, matrix);
    for (const [where, atoms] of Object.entries(wanted)) { const [cart = '', step] = where.split('@'), had = new Set(cartAtomsAt(builds.sequence.seq, cart, step)); assert.deepEqual(cartAtomsAt(own, cart, step).filter(atom => !had.has(atom)), atoms, where); }
  }
});

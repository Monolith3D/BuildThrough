// The landing test's written guide (six authors): the compiler defects it showed,
// each replayed through the API in a fresh scratch store. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_landing.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import type { BuildGuide, BuildPage } from '../../core/guide.ts';
import type { GraphModel, SampleModel } from '../../server/joins/resolve.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { openAt } from './opened_guide.support.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-landing-'));
// No geometry here, whatever the environment: a check answers unchecked at once, saying why.
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
let rev = 0;
function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { readGraph } = await import('../../server/joins/store.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
/** A join, and its presentation beside it (camera, teaching, labels): written as one revision. */
const add = async (join: Json, step: Json = {}): Promise<void> => {
  const ops: Json[] = [{ op: 'add', join }];
  if (step['camera']) ops.push({ op: 'set-camera', id: join['id'], camera: step['camera'] });
  if (step['teaching']) ops.push({ op: 'set-teaching', id: join['id'], teaching: step['teaching'] });
  for (const [input, label] of Object.entries((step['labels'] ?? {}) as Record<string, string>)) ops.push({ op: 'set-label', id: join['id'], input: Number(input), label });
  const r = await write(ops.length > 1 ? { op: 'batch', ops } : { op: 'add', join });
  assert.equal(r.ok, true, why(r));
};
/** The joins a guide's steps play, in order, each once (a join with copies has more than one step). */
const joinsOf = (steps: Json[]): string[] => [...new Set(steps.map(s => String(s['join'])))];
/** A panel sheet with its prepared corners arriving into it, whole. */
const panel = (id: string, sheet: string, corners: string, dir: string, extra: Json = {}): Json => ({ id, chapter: 'Assemble', ...extra, base: { part: { name: sheet } }, inputs: [{ result: corners, how: { kind: 'place', dir, distance: 100 } }] });
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

const corners = (id: string, where: string, extra: Json = {}): Json => ({
  id, chapter: 'Prepare', ...extra,
  base: { part: { name: '[a]_gusset_x12', in: where } },
  inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', where] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }],
});

test('landing 1: the walk takes each chapter whole, so the Builder gets one stage per chapter in their order', async () => {
  scenario('chapters');
  // Written the way six authors write at once: each branch prepared, assembled and fitted before the
  // next is started, the frame first, and one late preparation the author wants right after the rear's.
  await add({ id: 'frame', verb: 'reference', chapter: 'Fit', parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add(corners('prep_rear', '*_Back'));
  await add(panel('rear', '*_back_sheet', 'prep_rear', '+y'));
  await add({ id: 'fit_rear', chapter: 'Fit', base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  await add(corners('prep_top', '*_Lid'));
  await add(panel('top', '*_lid_sheet', 'prep_top', '+z'));
  await add({ id: 'fit_top', base: { result: 'fit_rear' }, inputs: [{ result: 'top', how: { kind: 'place', dir: '-z', distance: 100 } }] });
  await add(corners('prep_left', '*_Left_Wall', { walk: { after: 'prep_rear' } }));

  const walk = await handle({ op: 'walk', dataset: 'enclosure' }) as Json;
  assert.equal(walk['ok'], true, why(walk));
  // Prepare first (the late branch right after the one it names, the rest by first write), then
  // Assemble, then Fit (fit_top has no chapter of its own: it is in the chapter of what it continues).
  assert.deepEqual(joinsOf(walk['steps']), ['prep_rear', 'prep_left', 'prep_top', 'rear', 'top', 'fit_rear', 'fit_top']);
  const stages = [...new Set((walk['steps'] as Json[]).map(s => String(s['stage'])))];
  assert.equal(walk['stats'].stages, 3, `stages ${stages.join(', ')}`);
  assert.deepEqual(stages, ['stage_prepare', 'stage_assemble', 'stage_fit']);

  // Without the hint, branches go by their first write.
  assert.equal((await write({ op: 'edit', id: 'prep_left', set: { walk: null } })).ok, true);
  const plain = await handle({ op: 'walk', dataset: 'enclosure' }) as Json;
  assert.deepEqual(joinsOf(plain['steps']).slice(0, 3), ['prep_rear', 'prep_top', 'prep_left']);

  // A hint outside its chapter, inside a branch, or naming no join is refused, and nothing changes.
  const before = rev;
  for (const [code, set, id] of [
    ['WALK_HINT', { walk: { after: 'rear' } }, 'prep_left'],
    ['UNKNOWN_RESULT', { walk: { after: 'prep_front' } }, 'prep_left'],
    ['WALK_HINT', { walk: { after: 'prep_top' } }, 'fit_top'],
    ['BAD_SHAPE', { walk: 'late' }, 'prep_left'],
  ] as [string, Json, string][]) {
    const r = await write({ op: 'edit', id, set });
    assert.equal(r.ok, false, `${JSON.stringify(set)} on ${id} should be refused`);
    assert.ok(codes(r).includes(code), `${code} expected, got ${codes(r).join(', ')}: ${why(r)}`);
  }
  assert.equal(rev, before);

  // A chapter that takes from a later chapter cannot be walked whole: refused, with both ways out.
  const back = await write({ op: 'edit', id: 'prep_top', set: { chapter: 'Fit' } });
  assert.equal(back.ok, false);
  assert.ok(codes(back).includes('CHAPTER_ORDER'), why(back));
});

test('landing 1b: an authored chapter order walks independent chapters in it, never before what they take from', async () => {
  scenario('chapter-order');
  await add(corners('prep_rear', '*_Back'));
  await add(corners('prep_top', '*_Lid', { chapter: 'Corners' }));
  await add(panel('rear', '*_back_sheet', 'prep_rear', '+y'));
  const stagesOf = async (): Promise<string[]> => {
    const walk = await handle({ op: 'walk', dataset: 'enclosure' }) as Json;
    assert.equal(walk['ok'], true, why(walk));
    return [...new Set((walk['steps'] as Json[]).map(s => String(s['stage'])))];
  };
  // By first write: Prepare, Corners, then Assemble.
  assert.deepEqual(await stagesOf(), ['stage_prepare', 'stage_corners', 'stage_assemble']);
  // Authored: Assemble first is not possible (it takes the rear's prepared corners), the others go as named.
  const set = await write({ op: 'set-presentation', presentation: { chapterOrder: ['Assemble', 'Corners', 'Prepare'] } });
  assert.equal(set.ok, true, why(set));
  assert.deepEqual(await stagesOf(), ['stage_corners', 'stage_prepare', 'stage_assemble']);
  // The graph read answers the compiled order, not the stored preference: its last chapter is the guide's last.
  const read = await handle({ op: 'graph', dataset: 'enclosure' }) as Json;
  assert.deepEqual((read['chapters'] as { chapter: string | null }[]).map(c => c.chapter), ['Corners', 'Prepare', 'Assemble']);
  assert.deepEqual(((read['graph'] as Json)['presentation'] as Json)['chapterOrder'], ['Assemble', 'Corners', 'Prepare']);
  // A chapter named twice is refused, and null removes the order.
  const twice = await write({ op: 'set-presentation', presentation: { chapterOrder: ['Corners', 'Corners'] } });
  assert.equal(twice.ok, false);
  assert.ok(codes(twice).includes('BAD_SHAPE'), why(twice));
  assert.equal((await write({ op: 'set-presentation', presentation: { chapterOrder: null } })).ok, true);
  assert.deepEqual(await stagesOf(), ['stage_prepare', 'stage_corners', 'stage_assemble']);
});

/** The graph as it is written now, as every build of it plays. */
async function builds(): Promise<{ model: GraphModel; opened: [SampleModel, BuildGuide][] }> {
  const model = buildModel(await loadProject('enclosure'), readGraph('enclosure')), { guide, errors } = compileGraph(model);
  assert.deepEqual(errors, []);
  return { model, opened: model.samples.map(sm => [sm, openAt(guide, model, sm.sample.label)]) };
}
const beatsOf = (guide: BuildGuide, join: string): BuildPage[] => guide.pages.filter(({ id }) => id === `js_${join}` || id.startsWith(`js_${join}_b`));
/** The parts a reader sees at one spot when a page ends and at another when the next page of the stage starts. */
const jumps = ({ pages }: BuildGuide): string[] => pages.flatMap((page, i) => {
  const before = pages[i - 1];
  return before?.stage === page.stage ? page.shows.filter(part => before.shows.includes(part) && r3s(before.end(part).at) !== r3s(page.start(part).at)).map(part => `${page.id} ${part}`) : [];
});
const r3s = (v: readonly number[]): string => JSON.stringify(v.map(x => Math.round(x * 1000) / 1000));

test('landing bench: every result keeps one offset, nothing shown jumps, and every move shown is checked', async () => {
  scenario('bench');
  // Four corners prepared side by side (the first taught, the rest shown done), then brought into the rear panel in
  // the same chapter (the reader has just seen them, so each is brought from where it is), then the panel installed
  // in another chapter.
  await add(corners('prep', '*_Back', { chapter: 'Bench' }));
  await add(panel('rear', '*_back_sheet', 'prep', '+y', { chapter: 'Bench' }));
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });

  const model = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  for (const sm of model.samples) {
    // One offset per result: each instance's parts where a join leaves them, and at its start each body
    // it is made from (a body set out is its own until it is moved).
    const built = new Map<string, string>();
    for (const id of model.walk) {
      const node = sm.nodes.get(id);
      if (!node?.exists) continue;
      const before = sm.posesBefore.get(id), after = sm.posesAfter.get(id);
      for (const inst of node.instances) {
        const bodies = new Map<string, Set<string>>();
        for (const p of inst.baseParts) { const b = built.get(p) ?? inst.id; bodies.set(b, (bodies.get(b) ?? new Set<string>()).add(r3s(before?.get(p) ?? sm.initialPose(p)))); }
        for (const [b, offsets] of bodies) assert.equal(offsets.size, 1, `${sm.sample.label} ${id}: the parts of ${b} start at ${[...offsets].join(', ')}`);
        const ends = new Set(inst.partsAfter.map(p => r3s(after?.get(p) ?? sm.initialPose(p))));
        assert.equal(ends.size, 1, `${sm.sample.label} ${id}: ${inst.id} ends at ${[...ends].join(', ')}`);
        for (const p of inst.partsAfter) built.set(p, inst.id);
      }
    }
    // Built in the chapter the panel takes them in, the corners are built where their move into the panel begins:
    // the taught one goes in from where the reader has just seen it done, nothing carried across the bench first.
    // Its copies were shown as render-only copies: they are taken up whole, from where their moves begin.
    const units = (sm.operations.get('rear') ?? []).filter(op => op.kind === 'unit');
    assert.equal(units.length, 4, `${sm.sample.label}: the four corners arrive`);
    assert.equal(units.filter(op => op.fromBench).length, 0, `${sm.sample.label}: no corner is carried from a bench spot`);
    for (const op of units) assert.equal(r3s(op.start.offset), r3s(sm.frames.get(op.unit ?? '')?.offset ?? [0, 0, 0]), `${sm.sample.label}: ${op.unit} goes in from where it was built`);
  }

  // The corners prepared in an earlier chapter instead: each is taken up where the panel is joined, nothing is carried
  // across the bench and nothing the reader sees jumps.
  assert.equal((await write({ op: 'edit', id: 'prep', set: { chapter: 'Prepare' } })).ok, true);
  const { model: again, opened } = await builds();
  for (const sm of again.samples) assert.equal((sm.operations.get('rear') ?? []).filter(op => op.fromBench).length, 0, sm.sample.label);
  for (const [sm, guide] of opened) assert.deepEqual([guide.guide.stages.length, jumps(guide)], [3, []], sm.sample.label);
});

test('landing bench: a unit the reader has just seen built is brought from where it is, a move the checks sweep', async () => {
  scenario('seen-unit');
  await add({ id: 'rear', chapter: 'Walls', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'fit', chapter: 'Walls', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const model = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  for (const sm of model.samples) {
    const op = (sm.operations.get('fit') ?? [])[0];
    assert.ok(op, sm.sample.label);
    // Installed in the chapter it is built in, it is built where its installation begins: it goes in from there.
    assert.equal(op.phases.length, 1, `${sm.sample.label}: ${op.phases.map(p => p.label).join(', ')}`);
    assert.equal(r3s(op.start.offset), r3s(sm.frames.get('rear#0')?.offset ?? [0, 0, 0]), 'it starts where it was built');
    assert.notEqual(r3s(op.start.offset), r3s([0, 0, 0]), 'which is its approach start, not its seat');
  }
  await builds();
  assert.equal((await write({ op: 'edit', id: 'fit', set: { chapter: 'Fit' } })).ok, true);
  for (const [sm, guide] of (await builds()).opened) assert.deepEqual(jumps(guide), [], sm.sample.label);
});

test('landing 2: continuous path legs chain, an independent input in the same join stops', async () => {
  scenario('legs');
  // A body on a path: from its start to the waypoint above the seat, then down into the seat.
  await add({ id: 'install', chapter: 'Fit', base: { result: 'rest' }, inputs: [
    { part: { name: '*_back_sheet' }, how: { kind: 'path', via: [[100, 0, 100], [0, 0, 100]] } },
    { part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } },
  ] });
  for (const [sm, guide] of (await builds()).opened) {
    const chain = beatsOf(guide, 'install'), [head, leg, tape] = chain;
    assert.deepEqual(chain.map(page => page.follows), [false, true, false], `${sm.sample.label}: the next leg continues, new hardware starts another lesson`);
    // A further leg carries the authored title of its head, the independent input has one of its own.
    assert.equal(leg?.title, head?.title);
    assert.notEqual(tape?.title, head?.title);
    assert.ok(chain.every(page => page.ms === 500 && page.moves.every(move => move.ms === 500 && move.start === 0)));
  }
});

type V3 = [number, number, number];
/** Boxes (centre and half sizes) moved along lines: exact distances, overlap depths and common volumes. */
function boxWorld(parts: Record<string, { c: V3; h: V3 }[]>) {
  const placed = (id: string, pose?: { offset: V3 }) => (parts[id] ?? []).map(q => ({ c: [0, 1, 2].map(i => (q.c[i] as number) + (pose?.offset?.[i] ?? 0)) as V3, h: q.h }));
  type B = { c: V3; h: V3 };
  const lap = (a: B, b: B, i: number): number => Math.min((a.c[i] as number) + (a.h[i] as number), (b.c[i] as number) + (b.h[i] as number)) - Math.max((a.c[i] as number) - (a.h[i] as number), (b.c[i] as number) - (b.h[i] as number));
  const gap = (a: B, b: B): number => Math.hypot(...[0, 1, 2].map(i => Math.max(0, -lap(a, b, i))));
  const vol = (id: string): number => (parts[id] ?? []).reduce((v, q) => v + 8 * q.h[0] * q.h[1] * q.h[2], 0);
  const each = <T>(poses: Map<string, { offset: V3 }>, pairs: [string, string][], f: (a: B[], b: B[], m: string, c: string) => T) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, f(placed(m, poses.get(m)), placed(c, poses.get(c)), m, c)]));
  const calls = { common: 0 };
  const probe = {
    measure: async (poses: Map<string, { offset: V3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => Math.min(...a.flatMap(x => b.map(y => gap(x, y))))),
    depth: async (poses: Map<string, { offset: V3 }>, pairs: [string, string][]) => each(poses, pairs, (a, b) => Math.max(0, ...a.flatMap(x => b.map(y => Math.min(lap(x, y, 0), lap(x, y, 1), lap(x, y, 2)))))),
    common: async (poses: Map<string, { offset: V3 }>, pairs: [string, string][]) => {
      calls.common++;
      return each(poses, pairs, (a, b, m, c) => {
        const laps = a.flatMap(x => b.map(y => [0, 1, 2].map(i => Math.max(0, lap(x, y, i))) as V3)).filter(l => l[0] * l[1] * l[2] > 0);
        return { volume: laps.reduce((s, l) => s + l[0] * l[1] * l[2], 0), area: laps.reduce((s, l) => s + 2 * (l[0] * l[1] + l[1] * l[2] + l[0] * l[2]), 0), small: Math.min(vol(m), vol(c)) };
      });
    },
  };
  const box = (id: string) => {
    const list = parts[id];
    if (!list?.length) return undefined;
    return { min: [0, 1, 2].map(i => Math.min(...list.map(q => (q.c[i] as number) - (q.h[i] as number)))) as V3, max: [0, 1, 2].map(i => Math.max(...list.map(q => (q.c[i] as number) + (q.h[i] as number)))) as V3 };
  };
  return { box, probe, calls };
}

test('landing tape (R5): a part sliding along a boundary it shares grazes, one entering material collides, by the exact witness', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  const line = (to: V3) => [{ kind: 'line' as const, from: { offset: [0, 0, 0] as V3, angle: 0 }, to: { offset: to, angle: 0 }, permits: { seat: true, deflection: false, thread: false }, label: 'out of the seat', weight: 1 }];
  const spec = (world: Json, present: string[], to: V3) => ({ movers: ['tape'], present, displaced: new Map(), phases: line(to), hinge: null, box: world.box, turnsInto: new Set<string>(), deflects: () => false });
  // A strip of tape (1 x 1 x 0.2 mm) leaves its seat along +x and, 3 mm on, slides along the top of a straight
  // whose face is level with the tape's underside: in contact, no common volume (the landing's 1.76 mm case).
  const along = boxWorld({ tape: [{ c: [0, 0, 0.1], h: [0.5, 0.5, 0.1] }], straight: [{ c: [9, 0, -1], h: [5.5, 2, 1] }] });
  const graze = await testing.sweepWith(spec(along, ['straight'], [20, 0, 0]) as never, along.probe as never);
  assert.equal(graze.status, 'clear', JSON.stringify(graze));
  assert.deepEqual(graze.findings, []);
  // The two faces meet at one exact plane, so the source bounds certify the slide (geometry.ts, exact-boundary slides).
  assert.equal(along.calls.common, 0, 'certified by the exact boundary, no common volume asked');
  // The same straight standing 0.05 mm higher: the tape enters its material where it comes into contact.
  const into = boxWorld({ tape: [{ c: [0, 0, 0.1], h: [0.5, 0.5, 0.1] }], straight: [{ c: [9, 0, -0.95], h: [5.5, 2, 1] }] });
  const entry = await testing.sweepWith(spec(into, ['straight'], [20, 0, 0]) as never, into.probe as never);
  assert.equal(entry.status, 'collision', JSON.stringify(entry));
  const at = entry.findings[0]?.at ?? -1;
  assert.ok(at >= 2.9 && at <= 3.1, `met where it comes into contact, at ${at} mm`);
  // Two faces modelled a hair into each other (0.001 mm), sliding: a sliver thinner than contact, a graze,
  // however long the slide (the landing's compound tape on its straight).
  const hair = boxWorld({ tape: [{ c: [0, 0, 0.1], h: [0.5, 0.5, 0.1] }], straight: [{ c: [9, 0, -0.999], h: [5.5, 2, 1] }] });
  const sliver = await testing.sweepWith(spec(hair, ['straight'], [20, 0, 0]) as never, hair.probe as never);
  assert.equal(sliver.status, 'clear', JSON.stringify(sliver));
  assert.ok(hair.calls.common > 0, 'a positive graze is decided by the common volume');
  // A tiny part never passes a thin ledge unseen while following a contact: the looks are bounded by the
  // parts' own extents along the motion (the third review's N4 fixture, with the witness), and a part
  // wholly inside another enters it however small.
  const ledge = boxWorld({ tape: [{ c: [0.005, 0, 0], h: [0.005, 0.005, 0.005] }], straight: [{ c: [-0.5, 0, 0], h: [0.5, 0.5, 0.5] }, { c: [0.15, 0, 0], h: [0.05, 0.5, 0.5] }] });
  const thin = await testing.sweepWith(spec(ledge, ['straight'], [20, 0, 0]) as never, ledge.probe as never);
  assert.equal(thin.status, 'collision', JSON.stringify(thin));
});

test('landing R1: one look deeper than a press fit is never cleared by a shallower next look', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  // A small cube slides along a rail it touches at its seat (its seat partner). The depth it reads into the
  // rail is given along its way: zero at the seat, a rib from 1.12 to 2.38 mm. The rail's box reaches 0.001 mm into
  // the cube's, so the slide stays on the native depth path rather than the exact-boundary certificate.
  const world = (depthAt: (x: number) => number) => ({
    box: (id: string) => id === 'cube' ? { min: [0, 0, 0], max: [1, 1, 1] } : id === 'rail' ? { min: [-5, -5, -1], max: [30, 5, 0.001] } : undefined,
    probe: {
      measure: async (_poses: Map<string, Json>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, 0])),
      depth: async (poses: Map<string, Json>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, depthAt(poses.get('cube')?.offset?.[0] ?? 0)])),
    },
  });
  const spec = (w: Json) => ({ movers: ['cube'], present: ['rail'], displaced: new Map(), phases: [{ kind: 'line', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [20, 0, 0], angle: 0 }, permits: { seat: true, deflection: false, thread: false }, label: 'out of the seat', weight: 1 }], hinge: null, box: w.box, turnsInto: new Set<string>(), deflects: () => false });
  // The fourth review's rib: 0.63 mm at the 1.75 mm look, 0.39 and 0.38 at the looks either side.
  const rib = world(x => x >= 1.12 && x <= 2.38 ? Math.max(0, 0.63 - 0.96 * Math.abs(x - 1.75)) : 0);
  const ribbed = await testing.sweepWith(spec(rib) as never, rib.probe as never);
  assert.equal(ribbed.status, 'collision', JSON.stringify(ribbed));
  const at = ribbed.findings[0]?.at ?? -1;
  assert.ok(at > 1.6 && at < 1.75, `met on the rib, at ${at} mm`);
  // A single look deeper than a fit that no look around it repeats is not resolved: unchecked, never clear.
  const spike = world(x => Math.abs(x - 1.75) < 1e-9 ? 0.63 : x >= 1.12 && x <= 2.38 ? 0.39 : 0);
  const lone = await testing.sweepWith(spec(spike) as never, spike.probe as never);
  assert.equal(lone.status, 'unchecked', JSON.stringify(lone));
  assert.match(String(lone.reason), /not resolved, so not cleared/);
});

test('a common solid of a whole part whose surface overlaps nothing is never a collision and never a clear', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  // A washer slides along the plate it stands on. The kernel says at some looks that all of it lies inside the plate.
  const sweep = (wrong: (x: number) => boolean, deep: (x: number) => number = () => 0, gap: (x: number) => number = () => 0) => testing.sweepWith({ movers: ['washer'], present: ['plate'], displaced: new Map(), phases: [{ kind: 'line', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [20, 0, 0], angle: 0 }, permits: { seat: true, deflection: false, thread: false }, label: 'out of the seat', weight: 1 }], hinge: null, box: (id: string) => id === 'washer' ? { min: [0, 0, 0], max: [7, 7, 0.5] } : { min: [-5, -5, -1], max: [40, 12, 0.001] }, turnsInto: new Set<string>(), deflects: () => false } as never, {
    measure: async (poses: Map<string, { offset: V3 }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, gap(poses.get('washer')?.offset[0] ?? 0)])),
    depth: async (poses: Map<string, { offset: V3 }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, deep(poses.get('washer')?.offset[0] ?? 0)])),
    common: async (poses: Map<string, { offset: V3 }>, pairs: [string, string][]) => new Map(pairs.map(([m, c]) => [`${m}|${c}`, wrong(poses.get('washer')?.offset[0] ?? 0) ? { volume: 15.2, small: 15.2, area: 76.9 } : { volume: 0, small: 15.2, area: 0 }])),
  });
  assert.equal((await sweep(() => false)).status, 'clear');
  for (const wrong of [(x: number) => x > 0.9 && x < 1.1, (x: number) => x === 0]) {
    const answer = await sweep(wrong);
    assert.equal(answer.status, 'unchecked', JSON.stringify(answer));
    assert.match(String(answer.reason), /not resolved, so not cleared/);
  }
  assert.equal((await sweep(x => x === 0, x => x > 0 && x < 1 ? 0.001 : 0)).status, 'unchecked', 'a graze right after the seat does not vouch for the seat');
  assert.equal((await sweep(x => x > 0.6, undefined, x => x > 0.5 ? 1 : 0)).status, 'unchecked', 'a part that lies wholly inside, away from every surface, has not left its seat');
  assert.equal((await sweep(x => x === 0, x => x > 5 ? 2 : 0)).status, 'collision', 'a depth the meshes prove is still a collision');
});

test('landing R3: the taught step writes no aim its author did not name, and a part the author names stays that part', async () => {
  scenario('focus');
  await add(corners('all', '*_Back'));
  const learnt = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  const copy = (i: number): string[] => learnt.samples.map(sm => sm.nodes.get('all')?.instances[i]?.origin[0] as string);
  await add(panel('rear', '*_back_sheet', 'all', '+y'));
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const aim = async (): Promise<(ReadonlySet<string> | null | undefined)[]> => (await builds()).opened.map(([, guide]) => guide.find('js_all')?.focus());
  assert.ok((await aim()).every(focus => focus === null), 'it frames all its stage shows');
  // The author's focus is the first corner itself, never the group of all four.
  assert.equal((await write({ op: 'set-camera', id: 'all', camera: { focus: [{ part: { occ: copy(0) } }] } })).ok, true);
  assert.deepEqual((await aim()).map(focus => focus?.size), learnt.samples.map(() => 1));
});

test('landing R4: the copies stay out of sight until a later join takes them, the copies step shows them as render-only copies', async () => {
  scenario('inventory');
  await add(corners('all', '*_Back'));
  await add(panel('rear', '*_back_sheet', 'all', '+y'));
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const { opened } = await builds();
  for (const [sm, guide] of opened) {
    const corners = (sm.nodes.get('all')?.instances ?? []).map(inst => `occ|${inst.origin[0]}`), page = (id: string) => must(guide.find(id), id), shown = (own: BuildPage) => own.shows.filter(part => corners.includes(part)).sort();
    assert.deepEqual([page('js_all'), page('js_all_copies')].map(shown), [[corners[0]], [corners[0]]], `${sm.sample.label}: a copy is never shown by its real part`);
    // The three copies stand in a grid beside the taught corner, for the real ones. The next page has no grid any more.
    const grids = page('js_all_copies').shows.filter(part => part.startsWith('tmpdup|')), [copy] = guide.guide.copies.filter(({ id }) => grids.includes(`tmpdup|${id}`));
    assert.equal(grids.length, 1);
    assert.ok(copy?.copies === 3 && copy.slot === 1 && (copy.columns ?? 0) >= 1 && copy.standsFor !== undefined, JSON.stringify(copy));
    assert.ok(guide.parts(copy.of).includes(must(corners[0], 'the taught corner')));
    assert.ok(corners.slice(1).every(part => guide.parts(copy.standsFor as number).includes(part)));
    assert.ok(!guide.pages[page('js_all_copies').index + 1]?.shows.some(part => grids.includes(part)));
    assert.deepEqual([...new Set(beatsOf(guide, 'rear').flatMap(shown))].sort(), [...corners].sort(), 'the panel join takes all four corners, real');
  }
  // The Builder draws every copy.
  (globalThis as { location?: unknown }).location ??= { search: '', pathname: '/builder.html' };
  const { bootHeadlessBuilder } = await import('../../server/frames/headless_builder.ts');
  const { syncCopies } = await import('../../core/copies.js');
  bootHeadlessBuilder('enclosure', { guide: must(opened[0], 'a build')[1].guide });
  assert.deepEqual(syncCopies(), []);
});

test('landing grid: copies lie in the bench plane of the face their unit rests on, and keep the taught view', async () => {
  const layout = async (name: string, extra: Json) => {
    scenario(name);
    // A later join takes the corners as units: they are bench work, and the copies step shows a grid.
    await add(corners('all', '*_Back', extra));
    await add(panel('rear', '*_back_sheet', 'all', '+y'));
    const model = buildModel(await loadProject('enclosure'), readGraph('enclosure')), { guide } = compileGraph(model), sm = model.samples[0];
    const boxes = (sm?.nodes.get('all')?.instances[0]?.origin ?? []).flatMap(p => sm?.sample.seat(p)?.box ?? []);
    const along = (i: number): number => Math.max(...boxes.map(b => b.max[i] as number)) - Math.min(...boxes.map(b => b.min[i] as number));
    const direction = (id: string) => guide.pages.find(page => page.id === id)?.view?.r;
    assert.deepEqual(direction('js_all_copies'), direction('js_all'), 'the copies keep the view of the taught step');
    return { patterns: guide.copies, extent: [along(0), along(1), along(2)] as [number, number, number] };
  };
  const r1 = (x: number): number => Math.round(x * 10) / 10;
  // On the floor the grid lies in X and -Y, its columns along the corner's shorter extent there, so copies lie side by side.
  const floor = await layout('grid-floor', {});
  assert.ok(floor.patterns.length >= 1, 'a grid');
  const alongX = [r1(floor.extent[0] + 10), 0, 0], alongY = [0, r1(-(floor.extent[1] + 10)), 0];
  for (const p of floor.patterns) {
    assert.deepEqual(p.offset, floor.extent[1] < floor.extent[0] ? alongY : alongX);
    assert.deepEqual(p.rowOffset, floor.extent[1] < floor.extent[0] ? alongX : alongY);
  }
  // Resting on its LEFT face the bench normal is X: the copies step along -Z and -Y, never along X.
  const side = await layout('grid-left', { rests: { face: 'LEFT', reason: 'the corners lie on their side' } });
  assert.ok(side.patterns.length >= 1, 'a grid');
  for (const p of side.patterns) {
    const alongZ = [0, 0, r1(-(side.extent[2] + 10))], alongSideY = [0, r1(-(side.extent[1] + 10)), 0];
    assert.deepEqual(p.offset, side.extent[1] < side.extent[2] ? alongSideY : alongZ, JSON.stringify(p));
    assert.deepEqual(p.rowOffset, side.extent[1] < side.extent[2] ? alongZ : alongSideY, JSON.stringify(p));
  }
});

test('landing reveal: the complete declared batch is introduced before any of its motion', async () => {
  scenario('reveal');
  // One declared operation introduces tape and foam together, then seats them in ordered windows.
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [
    { part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } },
    { part: { name: 'bond_tape_gusset', in: '*_Back' }, how: { kind: 'place', dir: '+y', distance: 20 }, together: true },
  ] }, { teaching: { batches: [[0, 1]] } });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  for (const [sm, guide] of (await builds()).opened) {
    const [batch, ...more] = beatsOf(guide, 'rear');
    assert.ok(batch && !more.length, `${sm.sample.label}: one displayed batch`);
    assert.ok(new Set(batch.moves.map(move => move.cart)).size > 1, 'its pieces go one after another');
    assert.ok(batch.moving.every(part => batch.shows.includes(part)));
  }
});

test('practice 19: a moving unit is called as it stands where it is used, or by its input\'s own label', async () => {
  scenario('callout');
  // A body started under a working name, carried on under its finished name, then installed.
  await add({ id: 'start', chapter: 'Assemble', name: 'Sheet work', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'finish', chapter: 'Assemble', name: 'Rear panel', base: { result: 'start' }, inputs: [{ part: { name: 'bond_tape_gusset', in: '*_Back' }, how: { kind: 'place', dir: '+y', distance: 20 }, together: true }] }, { labels: { 0: 'Corner tape' } });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'finish', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  for (const [, guide] of (await builds()).opened) {
    const names = (join: string) => [...new Set(beatsOf(guide, join).flatMap(page => page.moves.map(move => move.name)))];
    assert.deepEqual([names('fit'), names('finish')], [['Rear panel'], ['Corner tape']], 'the body by the name it has now, the input by its own label');
  }
  // A label is display copy: the copy guard reads it at the write.
  const bad = await write({ op: 'set-label', id: 'finish', input: 0, label: 'bond_tape_gusset' });
  assert.ok(codes(bad).includes('COPY_INVALID'), why(bad));
});

test('step teaching order can pause a branch without changing either physical unit', async () => {
  scenario('step-order');
  await add(corners('prep_rear', '*_Back'));
  await add(panel('rear', '*_back_sheet', 'prep_rear', '+y'));
  await add({ id: 'rear_finish', verb: 'actuate', chapter: 'Assemble', base: { result: 'rear' }, parts: [{ name: '*_back_sheet' }, { name: 'M3_Threaded_Insert', in: '*_Back' }, { name: '[a]_gusset_x12', in: '*_Back' }], motion: { kind: 'translate', dir: '+z', distance: 5 }, returns: true });
  await add(corners('prep_top', '*_Lid'));
  await add(panel('top', '*_lid_sheet', 'prep_top', '+z'));
  const r = await write({ op: 'batch', ops: [
    { op: 'edit', id: 'prep_rear', set: { chapter: 'Assemble' } },
    { op: 'edit', id: 'prep_top', set: { chapter: 'Assemble', walk: { after: 'rear', scope: 'step' } } },
    { op: 'edit', id: 'rear_finish', set: { walk: { after: 'prep_top', scope: 'step' } } },
    { op: 'edit', id: 'top', set: { walk: { after: 'rear_finish', scope: 'step' } } },
  ] });
  assert.equal(r.ok, true, why(r));
  const walk = await handle({ op: 'walk', dataset: 'enclosure' }) as Json;
  assert.equal(walk.ok, true, why(walk));
  assert.deepEqual(joinsOf(walk.steps as Json[]), ['prep_rear', 'rear', 'prep_top', 'rear_finish', 'top']);
  // A teaching hint cannot reverse a real material dependency, even indirectly.
  const before = rev;
  const cycle = await write({ op: 'edit', id: 'prep_rear', set: { walk: { after: 'top', scope: 'step' } } });
  assert.equal(cycle.ok, false);
  assert.ok(codes(cycle).includes('WALK_HINT'), why(cycle));
  assert.equal(rev, before);
  // Existing chapter boundaries still apply.
  const chapter = await write({ op: 'edit', id: 'prep_top', set: { chapter: 'Prepare' } });
  assert.equal(chapter.ok, false);
  assert.ok(codes(chapter).includes('WALK_HINT'), why(chapter));
});

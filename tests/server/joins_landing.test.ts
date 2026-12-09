// The landing test's written guide (six authors): the compiler defects it showed,
// each replayed through the API in a fresh scratch store. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_landing.test.ts
import { FIXTURE_BASE } from './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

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
  process.env['JOINS_DEFLECTION_FILE'] = path.join(dir, 'part_deflection.json');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');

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

// Plays a compiled sequence as the Builder does: each stage from its entry state, reveals, hides, then
// every track. Returns what a reader would see go wrong: a shown part whose move starts somewhere else,
// and any move carried by a bridge.
function play(doc: Json): { jumps: string[]; bridgeMoves: number } {
  const jumps: string[] = [];
  let bridgeMoves = 0;
  const near = (a: number[], b: number[]): boolean => Math.hypot((a[0] as number) - (b[0] as number), (a[1] as number) - (b[1] as number), (a[2] as number) - (b[2] as number)) < 1e-3;
  for (const sid of doc.seq.stageOrder) {
    const st = doc.seq.stageTimelines[sid];
    const pose = new Map<string, number[]>(Object.entries(st.initial.pose ?? {}) as [string, number[]][]);
    const shown = new Set<string>(st.initial.visible ?? []);
    for (const seg of st.segments) {
      bridgeMoves += (seg.bridgeBefore?.tracks ?? []).length;
      for (const k of seg.bridgeBefore?.visibility?.hide ?? []) shown.delete(k);
      const fresh = new Set<string>([...(seg.visibility?.reveal ?? []), ...(seg.bridgeBefore?.visibility?.reveal ?? []).filter((k: string) => !shown.has(k))]);
      for (const t of seg.tracks ?? []) {
        if (t.channel !== 'translation') continue;
        if (shown.has(t.target) && !fresh.has(t.target) && !near(pose.get(t.target) ?? [0, 0, 0], t.from)) jumps.push(`${seg.stepKey} ${t.target}`);
        pose.set(t.target, t.to);
        fresh.delete(t.target);
        shown.add(t.target);
      }
      for (const k of fresh) shown.add(k);
    }
  }
  return { jumps, bridgeMoves };
}
const r3s = (v: readonly number[]): string => JSON.stringify(v.map(x => Math.round(x * 1000) / 1000));

test('landing bench: every result keeps one offset, nothing shown jumps, and every move shown is checked', async () => {
  scenario('bench');
  // Four corners prepared side by side (the first taught, the rest shown done), then brought into the rear panel in
  // the same chapter (the reader has just seen them, so each is brought from where it is), then the panel installed
  // in another chapter.
  await add(corners('prep', '*_Back', { chapter: 'Bench' }));
  await add(panel('rear', '*_back_sheet', 'prep', '+y', { chapter: 'Bench' }));
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });

  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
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

  // Built at their seats, those moves are the same at every size of the family: it is checked once and compiles.
  const same = await handle({ op: 'compile', dataset: 'enclosure', write: false }) as Json;
  assert.equal(same['ok'], true, why(same));

  // Written that way, the corners prepared in an earlier chapter: each is taken up where the panel is
  // joined, nothing is carried across the bench, nothing the reader sees jumps, and a bridge moves nothing.
  assert.equal((await write({ op: 'edit', id: 'prep', set: { chapter: 'Prepare' } })).ok, true);
  const again = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  for (const sm of again.samples) assert.equal((sm.operations.get('rear') ?? []).filter(op => op.fromBench).length, 0, sm.sample.label);
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  const doc = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'));
  assert.equal(doc.seq.stageOrder.length, 3);
  const played = play(doc);
  assert.deepEqual(played.jumps, [], 'nothing the reader sees jumps');
  assert.equal(played.bridgeMoves, 0, 'a bridge moves nothing');
});

test('landing bench: a unit the reader has just seen built is brought from where it is, a move the checks sweep', async () => {
  scenario('seen-unit');
  await add({ id: 'rear', chapter: 'Walls', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'fit', chapter: 'Walls', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const model = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  for (const sm of model.samples) {
    const op = (sm.operations.get('fit') ?? [])[0];
    assert.ok(op, sm.sample.label);
    // Installed in the chapter it is built in, it is built where its installation begins: it goes in from there.
    assert.equal(op.phases.length, 1, `${sm.sample.label}: ${op.phases.map(p => p.label).join(', ')}`);
    assert.equal(r3s(op.start.offset), r3s(sm.frames.get('rear#0')?.offset ?? [0, 0, 0]), 'it starts where it was built');
    assert.notEqual(r3s(op.start.offset), r3s([0, 0, 0]), 'which is its approach start, not its seat');
  }
  // Built at its seat, the move from where it was built is the same at every size: it compiles in its chapter.
  const same = await handle({ op: 'compile', dataset: 'enclosure', write: false }) as Json;
  assert.equal(same['ok'], true, why(same));
  assert.equal((await write({ op: 'edit', id: 'fit', set: { chapter: 'Fit' } })).ok, true);
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  assert.deepEqual(play(JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'))).jumps, []);
});

test('landing 2: continuous path legs chain, an independent input in the same join stops', async () => {
  scenario('legs');
  // A body on a path: from its start to the waypoint above the seat, then down into the seat.
  await add({ id: 'install', chapter: 'Fit', base: { result: 'rest' }, inputs: [
    { part: { name: '*_back_sheet' }, how: { kind: 'path', via: [[100, 0, 100], [0, 0, 100]] } },
    { part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } },
  ] });
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  const doc = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'));
  const steps: Json[] = doc.seq.steps;
  const chain = steps.filter(s => s.key === 'js_install' || String(s.key).startsWith('js_install_b'));
  assert.equal(chain.length, 3, chain.map(s => s.key).join(', '));
  assert.equal(chain[0]?.continues, undefined, 'the first beat heads the chain');
  assert.equal(chain[1]?.continues, true, 'the next physical leg continues');
  assert.equal(chain[2]?.continues, undefined, 'new hardware starts another lesson');
  // Titles are authored, never generated: a further leg is part of its head and carries the head's title, and the
  // independent input starts a head with its own authored title.
  assert.equal(chain[1]?.title, chain[0]?.title, `titles ${chain.map(s => s.title).join(' | ')}`);
  assert.notEqual(chain[2]?.title, chain[0]?.title, `titles ${chain.map(s => s.title).join(' | ')}`);
  // The Builder's own chain reading shows it as one step.
  const { displayedStepIndexes } = await import('../../core/step-chain.js');
  const at = chain.map(s => steps.indexOf(s));
  assert.deepEqual(displayedStepIndexes(steps, at), [at[0], at[2]], 'two displayed operations');
  // Each beat is one 500 ms segment.
  const segments = Object.values(doc.seq.stageTimelines as Record<string, Json>).flatMap((st: Json) => st.segments).filter((g: Json) => chain.some(s => s.key === g.stepKey));
  assert.ok(segments.length === 3 && segments.every((g: Json) => g.durationMs === 500 && g.tracks.every((t: Json) => t.durationMs === 500 && t.startMs === 0)));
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

test('landing R3: the taught step writes no aim its author did not name, and a part the author names stays that part', async () => {
  scenario('focus');
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  await add(corners('all', '*_Back'));
  const learnt = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  const copy = (i: number): string[] => learnt.samples.map(sm => sm.nodes.get('all')?.instances[i]?.origin[0] as string);
  await add(panel('rear', '*_back_sheet', 'all', '+y'));
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  let compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  let doc = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'));
  const step = (k: string): Json => doc.seq.steps.find((s: Json) => s.key === k);
  // Without an authored aim the taught step writes none: it frames what its stage shows, as the stage's first step.
  assert.equal(step('js_all').focus, undefined);
  // The author's focus is the first corner itself, never the group of all four.
  assert.equal((await write({ op: 'set-camera', id: 'all', camera: { focus: [{ part: { occ: copy(0) } }] } })).ok, true);
  compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  doc = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'));
  assert.deepEqual([...step('js_all').focus].sort(), copy(0).map(o => `occ|${o}`).sort());
});

test('landing R4: the copies stay out of sight until a later join takes them, the copies step shows them as render-only copies', async () => {
  scenario('inventory');
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  await add(corners('all', '*_Back'));
  await add(panel('rear', '*_back_sheet', 'all', '+y'));
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const learnt = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
  const copy = (i: number): string[] => learnt.samples.filter(sm => sm.sample.stored).map(sm => sm.nodes.get('all')?.instances[i]?.origin[0] as string);
  const allCorners = learnt.samples.flatMap(sm => (sm.nodes.get('all')?.instances ?? []).map(inst => inst.origin[0] as string));
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  interface Segment { stepKey: string; bridgeBefore: { visibility: { reveal: string[]; hide: string[] } }; visibility: { reveal: string[] }; sets?: { id: string; members: string[] }[] }
  interface Pattern { id: string; sourceTarget: string; createdAtStepKey: string; copies: number; columns?: number; slot?: number; standsFor?: string[] }
  interface Stage { initial: { visible: string[] }; segments: Segment[]; narrationDuplicates?: Pattern[] }
  const text = fs.readFileSync(String(compiled['sequence']), 'utf8');
  const doc = JSON.parse(text) as { seq: { stageOrder: string[]; stageTimelines: Record<string, Stage> } };
  const st = doc.seq.stageTimelines[doc.seq.stageOrder[0] ?? ''] as Stage;
  const perStep = new Map<string, Set<string>>();
  for (const id of doc.seq.stageOrder) {
    const stage = doc.seq.stageTimelines[id] as Stage;
    const shown = new Set<string>(stage.initial.visible);
    for (const seg of stage.segments) {
      for (const k of seg.bridgeBefore.visibility.hide) shown.delete(k);
      for (const k of [...seg.bridgeBefore.visibility.reveal, ...seg.visibility.reveal]) shown.add(k);
      perStep.set(seg.stepKey, new Set(shown));
    }
  }
  const corner = (k: string): boolean => allCorners.includes(k.slice(4));
  const taught = [...(perStep.get('js_all') ?? [])].filter(corner).map(k => k.slice(4)).sort();
  assert.deepEqual(taught, copy(0).sort(), 'the taught step shows the one corner it plays, one per tree');
  const done = [...(perStep.get('js_all_copies') ?? [])].filter(corner).map(k => k.slice(4)).sort();
  assert.deepEqual(done, copy(0).sort(), 'the copies step shows the taught corner done, never a copy by its real parts');
  // The three copies are render-only copies of the taught corner in a grid beside it, standing for the real corners. The
  // grid's shape is the one that frames them largest in the copies step's camera (guide.ts copyGridFor), a line included.
  const patterns = st.narrationDuplicates ?? [];
  assert.ok(patterns.length >= 1 && patterns.every(p => p.createdAtStepKey === 'js_all_copies' && p.copies === 3 && (p.columns ?? 0) >= 1 && p.slot === 1), JSON.stringify(patterns).slice(0, 300));
  const tokens = patterns.map(p => `tmpdup|${p.id}`);
  assert.ok(tokens.every(t => perStep.get('js_all_copies')?.has(t)), 'the copies step reveals its grid');
  const standsFor = new Set(patterns.flatMap(p => p.standsFor ?? []));
  assert.ok([1, 2, 3].flatMap(i => copy(i)).every(id => standsFor.has('occ|' + id)), 'the grid stands for the three real copies');
  const at = st.segments.findIndex(g => g.stepKey === 'js_all_copies');
  const segment = st.segments[at];
  assert.ok(patterns.every(p => segment?.sets?.some(set => `set|${set.id}` === p.sourceTarget && copy(0).every(id => set.members.includes('occ|' + id)))), 'cloned from the taught corner as it stands');
  // The next step hides the grid, and the real copies appear only when the panel join takes them.
  const next = st.segments[at + 1];
  if (next) assert.ok(tokens.every(t => !perStep.get(next.stepKey)?.has(t)), 'the grid goes when the reader moves on');
  const rearBeats = [...perStep.keys()].filter(k => k === 'js_rear' || k.startsWith('js_rear_b'));
  const taken = [...new Set(rearBeats.flatMap(k => [...(perStep.get(k) ?? [])]))].filter(corner).map(k => k.slice(4)).sort();
  assert.deepEqual(taken, [0, 1, 2, 3].flatMap(i => copy(i)).sort(), 'the panel join takes all four corners, real');
  // The Builder's own narration runtime renders the grid: every pattern resolves, every copy stands for real parts.
  const scope = globalThis as { location?: unknown };
  scope.location ??= { search: '', pathname: '/builder.html' };
  const { bootHeadlessBuilder } = await import('../../server/frames/headless_builder.ts');
  const boot = bootHeadlessBuilder('enclosure', { sequenceDoc: doc, projectDir: FIXTURE_BASE });
  assert.deepEqual(boot.duplicates.errors, [], 'the Builder renders every copy');
  assert.equal(boot.duplicates.patterns, patterns.length);
});

test('landing grid: copies lie in the bench plane of the face their unit rests on, and keep the taught view', async () => {
  const { loadProject } = await import('../../server/joins/project.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { compileGraph } = await import('../../server/joins/compile.ts');
  interface Pattern { createdAtStepKey: string; offset: number[]; rowOffset?: number[]; columns?: number }
  const layout = async (name: string, extra: Json): Promise<{ patterns: Pattern[]; extent: [number, number, number]; follower: boolean | undefined }> => {
    scenario(name);
    // A later join takes the corners as units: they are bench work, and the copies step shows a grid.
    await add(corners('all', '*_Back', extra));
    await add(panel('rear', '*_back_sheet', 'all', '+y'));
    const model = buildModel(await loadProject('enclosure'), readGraph('enclosure'));
    const compiled = compileGraph(model);
    const sm = model.samples.find(m => m.sample.stored);
    const boxes = (sm?.nodes.get('all')?.instances[0]?.origin ?? []).flatMap(p => { const b = sm?.sample.seat(p)?.box; return b ? [b] : []; });
    const along = (i: number): number => Math.max(...boxes.map(b => b.max[i] as number)) - Math.min(...boxes.map(b => b.min[i] as number));
    const extent: [number, number, number] = [along(0), along(1), along(2)];
    const stages = (compiled.doc['seq'] as Json)['stageTimelines'] as Record<string, { narrationDuplicates?: Pattern[] }>;
    return { patterns: Object.values(stages).flatMap(st => st.narrationDuplicates ?? []), extent, follower: compiled.cameraSlots.find(c => c.key === 'js_all_copies')?.follower };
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
  // The copies step follows the taught step's camera: it has no view of its own.
  assert.equal(floor.follower, true);
  assert.equal(side.follower, true);
});

test('landing reveal: the complete declared batch is introduced before any of its motion', async () => {
  scenario('reveal');
  // One declared operation introduces tape and foam together, then seats them in ordered windows.
  await add({ id: 'rear', chapter: 'Assemble', base: { part: { name: '*_back_sheet' } }, inputs: [
    { part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } },
    { part: { name: 'bond_tape_gusset', in: '*_Back' }, how: { kind: 'place', dir: '+y', distance: 20 }, together: true },
  ] }, { teaching: { batches: [[0, 1]] } });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  const doc = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'));
  const st = doc.seq.stageTimelines[doc.seq.stageOrder.find((id: string) => /assemble/.test(id))];
  const segs = st.segments.filter((g: Json) => g.stepKey === 'js_rear' || g.stepKey.startsWith('js_rear_b'));
  assert.equal(segs.length, 1, 'one displayed batch with native stagger windows');
  const movedIn = (g: Json): Set<string> => new Set(g.tracks.map((t: Json) => t.target));
  // Every selected mover is present at bridgeFinish, before any physical track plays.
  const shown = new Set<string>(st.initial.visible);
  segs.forEach((g: Json, i: number) => {
    assert.deepEqual(g.visibility, { reveal: [], hide: [] }, 'motion segments never introduce geometry');
    for (const k of g.bridgeBefore.visibility.reveal) shown.add(k);
    for (const k of movedIn(g)) assert.ok(shown.has(k), `beat ${i + 1} moves ${k} it shows`);
  });
});

test('practice 19: a moving unit is called as it stands where it is used, or by its input\'s own label', async () => {
  scenario('callout');
  // A body started under a working name, carried on under its finished name, then installed.
  await add({ id: 'start', chapter: 'Assemble', name: 'Sheet work', base: { part: { name: '*_back_sheet' } }, inputs: [{ part: { name: '*_seal_tape_back' }, how: { kind: 'place', dir: '+y', distance: 20 } }] });
  await add({ id: 'finish', chapter: 'Assemble', name: 'Rear panel', base: { result: 'start' }, inputs: [{ part: { name: 'bond_tape_gusset', in: '*_Back' }, how: { kind: 'place', dir: '+y', distance: 20 }, together: true }] }, { labels: { 0: 'Corner tape' } });
  await add({ id: 'fit', chapter: 'Fit', base: { result: 'rest' }, inputs: [{ result: 'finish', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, why(compiled));
  const doc = JSON.parse(fs.readFileSync(compiled['sequence'], 'utf8'));
  const tracks = (stepKey: string): Json[] => Object.values(doc.seq.stageTimelines as Record<string, Json>).flatMap((st: Json) => st.segments).filter((g: Json) => g.stepKey === stepKey).flatMap((g: Json) => g.tracks);
  assert.deepEqual([...new Set(tracks('js_fit').map(t => t.setName))], ['Rear panel'], 'the installed body by the name it has now, not the one it was started under');
  assert.deepEqual([...new Set(tracks('js_finish').map(t => t.setName))], ['Corner tape'], 'the input by its own label');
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

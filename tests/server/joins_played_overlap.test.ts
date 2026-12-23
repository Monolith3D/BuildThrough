import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { must } from '../../core/checked.ts';
import { test } from 'node:test';
import { readPlayedOverlaps, PAST_SEAT_MM } from '../../server/joins/played_overlap.ts';
import type { PlayedRig } from '../../server/joins/played_overlap.ts';
import { meshTree } from '../../server/frames/mesh_visibility.ts';
import { cameraRig } from '../../server/frames/camera_path.ts';
import type { MeshPlacements, Vec3 } from '../../server/frames/camera_path.ts';
import type { Triangle } from '../../server/frames/check_camera_frames.ts';

// A 10 mm cube about its origin, as display triangles.
const corner = (i: number): Vec3 => [i & 1 ? 5 : -5, i & 2 ? 5 : -5, i & 4 ? 5 : -5];
const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]];
const triangles: Triangle[] = faces.flatMap(([a = 0, b = 0, c = 0, d = 0]) => [[corner(a), corner(b), corner(c)], [corner(a), corner(c), corner(d)]] as Triangle[]);
const tris = Float64Array.from(triangles.flat(2));
const tree = meshTree(tris);
const library = (id: string) => id === 'cube' ? { tris, min: [-5, -5, -5] as Vec3, max: [5, 5, 5] as Vec3 } : null;

/** A cube placed with its centre at p. */
function cubeAt(p: Vec3): MeshPlacements {
  const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, p[0], p[1], p[2], 1], inverse = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1];
  return { box: [[p[0] - 5, p[1] - 5, p[2] - 5], [p[0] + 5, p[1] + 5, p[2] + 5]], meshes: [{ geomId: 'cube', matrix, inverse }], solids: [] };
}
const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

/** One step moving two cubes, each from its start to its end over its own window of the step (fractions). */
function rig(a: { from: Vec3; to: Vec3; window?: [number, number] }, b: { from: Vec3; to: Vec3; window?: [number, number] }): PlayedRig {
  const at = (m: typeof a, t: number): Vec3 => { const [s, e] = m.window ?? [0, 1]; return lerp(m.from, m.to, Math.min(1, Math.max(0, (t - s) / (e - s)))); };
  return {
    steps: () => [stepAt('js_step')],
    admits: () => true,
    moving: () => ['occ|a', 'occ|b'], motionKey: () => null,
    measurable: () => true,
    placements: (_code, _index, t, keys) => new Map([['occ|a', cubeAt(at(a, t))], ['occ|b', cubeAt(at(b, t))]].filter(([k]) => !keys || keys.includes(k as string)) as [string, MeshPlacements][]),
  };
}
const read = (r: PlayedRig) => readPlayedOverlaps(r, id => id === 'cube' ? tree : null, library, ['C'], new Map([['js_step', 'join']]), key => key.slice(4));

const stepAt = (key: string) => ({ key, title: key, stage: 'st', follows: false });

test('two parts played through each other in one step are reported with their depth and instant', () => {
  // a seats from below, b crosses its path in a later slot while a is already home.
  const out = read(rig({ from: [0, -30, 0], to: [0, 0, 0], window: [0, 0.5] }, { from: [-40, 4, 0], to: [40, 4, 0], window: [0.5, 1] }));
  assert.equal(out.findings.length, 1);
  const f = must(out.findings[0], 'the finding');
  assert.equal(f.code, 'PLAYED_PASS_THROUGH');
  assert.equal(f.join, 'join');
  assert.equal(f.warning, true);
  const pair = must((f.detail?.['pairs'] as { depth: number; seat: number; at: number }[])[0], 'the pair');
  assert.ok(pair.depth > 2 && pair.depth <= 6, `b reaches millimetres inside a, within the 6 mm its path overlaps: ${pair.depth}`);
  assert.equal(pair.seat, 0);
  assert.ok(pair.at > 0.5 && pair.at < 1, 'found while b travels');
});

test('parts that clear each other, ride together or close to their seat are not reported', () => {
  // Cross paths at different times: b passes before a arrives.
  assert.equal(read(rig({ from: [0, -30, 0], to: [0, 0, 0], window: [0.5, 1] }, { from: [-40, 0, 0], to: [-40, 30, 0], window: [0, 0.5] })).findings.length, 0);
  // A screw started in its unit: both travel together and overlap 1 mm all along, as at their seat.
  const together = read(rig({ from: [0, -30, 0], to: [0, 0, 0] }, { from: [9, -30, 0], to: [9, 0, 0] }));
  assert.equal(together.findings.length, 0);
  assert.equal(together.pairs, 0, 'a pair standing as its seat stands needs no test');
  // A held screw started in its carrier backs out of it while both travel: deepest where the step starts, its CAD seat.
  assert.equal(read(rig({ from: [0, -30, 0], to: [0, 0, 0] }, { from: [9, -30, 0], to: [14.5, 0, 0] })).findings.length, 0);
  // b drives into a seat overlapping a by 1 mm: never deeper than the seat.
  assert.equal(read(rig({ from: [0, 0, 0], to: [0, 0.01, 0] }, { from: [40, 0, 0], to: [9, 0, 0] })).findings.length, 0);
  // b passes PAST_SEAT_MM and more beyond that seat before backing into it.
  const past = 9 - PAST_SEAT_MM - 1.2;
  const r = rig({ from: [0, 0, 0], to: [0, 0.01, 0] }, { from: [40, 0, 0], to: [9, 0, 0] });
  const over: PlayedRig = { ...r, placements: (c, i, t, keys) => { const m = r.placements(c, i, t, keys); if (Math.abs(t - 0.5) < 1e-9) m.set('occ|b', cubeAt([past, 0, 0])); return m; } };
  const found = read(over);
  assert.equal(found.findings.length, 1);
  const pair = must((found.findings[0]?.detail?.['pairs'] as { depth: number; seat: number }[] | undefined)?.[0], 'the pair');
  assert.ok(Math.abs(pair.seat - 1) < 0.05 && Math.abs(pair.depth - 2.5) < 0.05, JSON.stringify(pair));
});

test('a colliding configuration sharing the same movers as an earlier clear configuration is not skipped', () => {
  const clearRig = rig({ from: [0, -30, 0], to: [0, 0, 0], window: [0.5, 1] }, { from: [-40, 4, 0], to: [40, 4, 0], window: [0, 0.5] });
  const collideRig = rig({ from: [0, -30, 0], to: [0, 0, 0], window: [0, 0.5] }, { from: [-40, 4, 0], to: [40, 4, 0], window: [0.5, 1] });
  const multi: PlayedRig = {
    steps: () => [stepAt('js_step')],
    admits: () => true,
    moving: () => ['occ|a', 'occ|b'], motionKey: () => null,
    measurable: () => true,
    placements: (code, index, t, keys) => (code === 'COLLIDE' ? collideRig : clearRig).placements(code, index, t, keys),
  };
  // CLEAR_DUP plays identically to CLEAR and deduplicates; COLLIDE shares the same movers and endpoints but collides mid-step.
  const out = readPlayedOverlaps(multi, id => id === 'cube' ? tree : null, library, ['CLEAR', 'CLEAR_DUP', 'COLLIDE'], new Map([['js_step', 'join']]), key => key.slice(4));
  assert.equal(out.steps, 2, 'identical trajectory deduplicates while distinct trajectory is measured');
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0]?.code, 'PLAYED_PASS_THROUGH');
  assert.equal(out.findings[0]?.sample, 'COLLIDE');
});

test('a sub-rounding matrix difference that turns a clear configuration into a colliding one is not skipped', () => {
  // Arm tip sits 5000 mm from its local origin (x in [4995, 5005], y in [-5, 5], z in [-5, 5]).
  // A 0.0004 rad Z rotation has cos = 0.99999992 and sin = 0.0004: every entry rounds identically under Math.round(v * 1000),
  // yet the tip shifts +2.0 mm in Y, turning a 0.1 mm clearance into a ~1.9 mm pass-through collision.
  const armCorner = (i: number): Vec3 => [i & 1 ? 5005 : 4995, i & 2 ? 5 : -5, i & 4 ? 5 : -5];
  const armTriangles: Triangle[] = faces.flatMap(([a = 0, b = 0, c = 0, d = 0]) => [[armCorner(a), armCorner(b), armCorner(c)], [armCorner(a), armCorner(c), armCorner(d)]] as Triangle[]);
  const armTris = Float64Array.from(armTriangles.flat(2));
  const armTree = meshTree(armTris);
  const armLibrary = (id: string) => id === 'arm'
    ? { tris: armTris, min: [4995, -5, -5] as Vec3, max: [5005, 5, 5] as Vec3 }
    : library(id);
  const armPlaced = (z: number, theta: number): MeshPlacements => {
    const c = Math.cos(theta), s = Math.sin(theta);
    // Column-major 4x4: R_z(theta) followed by translation (0, 0, z).
    const matrix = [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, z, 1];
    const inverse = [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, -z, 1];
    const xs: number[] = [], ys: number[] = [], zs: number[] = [];
    for (let i = 0; i < 8; i++) {
      const [lx, ly, lz] = armCorner(i);
      xs.push(c * lx - s * ly);
      ys.push(s * lx + c * ly);
      zs.push(lz + z);
    }
    return {
      box: [[Math.min(...xs), Math.min(...ys), Math.min(...zs)], [Math.max(...xs), Math.max(...ys), Math.max(...zs)]],
      meshes: [{ geomId: 'arm', matrix, inverse }],
      solids: [],
    };
  };
  const win = (from: Vec3, to: Vec3, [s, e]: [number, number], t: number): Vec3 => lerp(from, to, Math.min(1, Math.max(0, (t - s) / (e - s))));
  const multi: PlayedRig = {
    steps: () => [stepAt('js_step')],
    admits: () => true,
    moving: () => ['occ|a', 'occ|b'], motionKey: () => null,
    measurable: () => true,
    placements: (code, _index, t, keys) => {
      const theta = code === 'COLLIDE' ? 0.0004 : 0;
      const aPos = win([5000, 10.1, -60], [5000, 10.1, 0], [0, 0.5], t);
      const bZ = win([0, 0, -30], [0, 0, 30], [0.5, 1], t)[2];
      return new Map([['occ|a', cubeAt(aPos)], ['occ|b', armPlaced(bZ, theta)]].filter(([k]) => !keys || keys.includes(k as string)) as [string, MeshPlacements][]);
    },
  };
  const out = readPlayedOverlaps(multi, id => id === 'arm' ? armTree : id === 'cube' ? tree : null, armLibrary, ['CLEAR', 'CLEAR_DUP', 'COLLIDE'], new Map([['js_step', 'join']]), key => key.slice(4));
  assert.equal(out.steps, 2, 'exact unrounded match deduplicates CLEAR_DUP while sub-rounding COLLIDE is measured');
  assert.equal(out.findings.length, 1);
  assert.equal(out.findings[0]?.code, 'PLAYED_PASS_THROUGH');
  assert.equal(out.findings[0]?.sample, 'COLLIDE');
});

test('readPlayedOverlaps filters by keys/admits/measurable, ranks multi-pair and multi-step findings, and respects exact seat threshold', async () => {
  const { surfacePoints } = await import('../../server/joins/played_overlap.ts');
  assert.equal(surfacePoints(undefined).tris.length, 0);

  // Three movers on step 1: a stationary after t=0.5, b grazes a by ~2 mm (y=8), c plunges ~5 mm into a (y=5), plus an unmeasurable ghost.
  // Step 2 has a milder collision (~1.5 mm) so step 1 must rank above step 2.
  const win = (from: Vec3, to: Vec3, [s, e]: [number, number], t: number): Vec3 => lerp(from, to, Math.min(1, Math.max(0, (t - s) / (e - s))));
  const multiStep: PlayedRig = {
    steps: () => ['js_mild', 'js_severe', 'js_unadmitted', 'js_single'].map(stepAt),
    admits: (_c, i) => i !== 2,
    moving: (_c, i) => i === 3 ? ['occ|a'] : i === 1 ? ['occ|a', 'occ|b', 'occ|c', 'occ|ghost'] : ['occ|a', 'occ|b'],
    motionKey: () => null,
    measurable: k => k !== 'occ|ghost',
    placements: (_c, i, t, keys) => {
      const a = cubeAt(win([0, -30, 0], [0, 0, 0], [0, 0.5], t));
      const b = cubeAt(win([-40, i === 0 ? 8.5 : 8, 0], [40, i === 0 ? 8.5 : 8, 0], [0.5, 1], t));
      const c = cubeAt(win([-40, 5, 0], [40, 5, 0], [0.5, 1], t));
      const ghost = cubeAt([0, 0, 0]);
      const all: [string, MeshPlacements][] = [['occ|a', a], ['occ|b', b], ['occ|c', c], ['occ|ghost', ghost]];
      return new Map(all.filter(([k]) => !keys || keys.includes(k)));
    },
  };
  const out = readPlayedOverlaps(multiStep, id => id === 'cube' ? tree : null, library, ['C1', 'C2'], new Map([['js_mild', 'j_mild'], ['js_severe', 'j_severe']]), k => k.slice(4));
  assert.equal(out.steps, 2, 'unadmitted, single-mover and already-found steps are skipped');
  assert.deepEqual(out.findings.map(f => f.subject), ['js_severe', 'js_mild'], 'findings sort by severity score descending');
  const severePairs = (out.findings[0]?.detail?.['pairs'] as { a: string; b: string; depth: number }[]) ?? [];
  assert.ok(severePairs.length >= 2 && (severePairs[0]?.depth ?? 0) > (severePairs[1]?.depth ?? 0), 'worst pair ranks first inside detail.pairs');
  assert.match(out.findings[0]?.message ?? '', /more moving pairs/, 'multiple colliding pairs are noted in the message');
  assert.equal(out.findings[0]?.detail?.['moversRead'], 3, 'unmeasurable ghost is excluded from movers');

  const onlyMild = readPlayedOverlaps(multiStep, id => id === 'cube' ? tree : null, library, ['C1'], new Map([['js_mild', 'j_mild']]), k => k.slice(4), new Set(['js_mild']));
  assert.deepEqual(onlyMild.findings.map(f => f.subject), ['js_mild'], 'keys filter restricts checked steps');

  // Just inside PAST_SEAT_MM beyond seat is allowed; just past it is reported.
  const base = rig({ from: [0, 0, 0], to: [0, 0.01, 0] }, { from: [40, 0, 0], to: [9, 0, 0] });
  const withinThreshold: PlayedRig = { ...base, placements: (c, i, t, keys) => { const m = base.placements(c, i, t, keys); if (Math.abs(t - 0.5) < 1e-9) m.set('occ|b', cubeAt([9 - PAST_SEAT_MM + 0.01, 0, 0])); return m; } };
  assert.equal(read(withinThreshold).findings.length, 0, 'staying within PAST_SEAT_MM beyond seat is allowed');
  const pastThreshold: PlayedRig = { ...base, placements: (c, i, t, keys) => { const m = base.placements(c, i, t, keys); if (Math.abs(t - 0.5) < 1e-9) m.set('occ|b', cubeAt([9 - PAST_SEAT_MM - 0.01, 0, 0])); return m; } };
  assert.equal(read(pastThreshold).findings.length, 1, 'passing PAST_SEAT_MM beyond seat is reported');
});

test('a slot peer listed once per build is seen in each build that shows it', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-played-peer-')), folder = path.join(root, 'variants/projects/fixture');
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(path.join(root, 'variants/_settings'), { recursive: true });
    fs.writeFileSync(path.join(root, 'variants/_settings/builder.json'), '{}');
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    fs.writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({ 'fixture:1': { parts: ['a', 'b'].map(occId => ({ occId, geomId: 'pin', m, rel: ['Corner:1', `${occId}:1`] })) } }));
    fs.writeFileSync(path.join(folder, 'decision_matrix.json'), JSON.stringify({ axes: [{ id: 'type', values: ['A', 'B', 'C'].map(code => ({ code })) }], rows: [{ id: 'all', name: 'all', section: 's', kind: 'sub', cells: { type: { A: 'need', B: 'need', C: 'need' } }, occurrences: ['a', 'b'] }] }));
    const track = { id: 't', target: 'occ|a', channel: 'translation', from: [0, 0, 20], to: [0, 0, 0], startMs: 0, durationMs: 500 };
    const document = { seq: { timelineVersion: 1, stageOrder: ['work'], steps: [{ key: 'work', id: 'work', stageId: 'work', title: 'Put the pin in' }], groups: [], roleGroup: {}, carts: [], stageTimelines: { work: { version: 1, id: 'work', label: 'Work',
      initial: { visible: ['occ|a', 'occ|b#build:A', 'occ|b#build:B'], pose: { 'occ|a': [0, 0, 20] }, rotation: {}, rotationPivot: {} }, segments: [{ kind: 'step', stepKey: 'work', durationMs: 500, tracks: [track] }] } } } };
    const rig = await cameraRig(process.cwd(), root, 'fixture', document);
    const keys = rig.codes().map(code => rig.motionKey(code, 0));
    rig.close();
    assert.equal(keys.length, 3);
    assert.notEqual(keys[0], keys[2], 'the first build shows the peer, the last does not');
    assert.notEqual(keys[1], keys[2], 'and so does the second');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

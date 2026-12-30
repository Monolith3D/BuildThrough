import { at, must } from '../../server/checked.ts';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { testing } from '../../server/joins/geometry.ts';
import { boxDistance, shiftBox } from '../../server/joins/vec.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';
import type { Pose } from '../../server/joins/operations.ts';
import type { SweepSpec } from '../../server/joins/sweep.ts';

const python = process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? process.env['JOINS_OCCT_PYTHON'];
test('native pocket read separates seated contact from a later lip of the same receiver', { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' }, () => {
  const r = spawnSync(must(python, 'python'), ['-I', '-B', path.join(import.meta.dirname, 'joins_seated_contact_check.py')], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const { clearPocket, lipPocket, drivenIntoFloor } = JSON.parse(r.stdout) as Record<'clearPocket' | 'lipPocket' | 'drivenIntoFloor', { seat: { receiver: { overlap: boolean } }; hits: { receiver?: { kind: string; travel: number } } }>;
  assert.equal(clearPocket.seat.receiver.overlap, true);
  assert.deepEqual(clearPocket.hits, {});
  assert.equal(lipPocket.seat.receiver.overlap, true);
  assert.ok(Math.abs(must(lipPocket.hits.receiver, 'the lip').travel - 3) < 0.01, r.stdout);
  assert.equal(drivenIntoFloor.hits.receiver?.kind, 'deeper-than-seated-fit');
  assert.ok(must(drivenIntoFloor.hits.receiver, 'the floor').travel > 0.3);
});

test('native pocket read answers a seated depth spike its neighbours do not share as unresolved, not cleared', { skip: python ? false : 'needs the OCCT Python (STUDIO_NATIVE_OCCT_PYTHON or JOINS_OCCT_PYTHON), not configured here' }, () => {
  const r = spawnSync(python ?? 'python3', ['-I', '-B', path.join(import.meta.dirname, 'joins_seated_contact_check.py')], { encoding: 'utf8', timeout: 120000, windowsHide: true });
  assert.equal(r.status, 0, r.stderr);
  const { depthSpike } = JSON.parse(r.stdout) as { depthSpike: { hits: Record<string, { kind: string; travel: number }> } };
  assert.equal(depthSpike.hits['receiver']?.kind, 'unresolved-seated-contact', r.stdout);
  assert.ok(Math.abs((depthSpike.hits['receiver']?.travel ?? 0) - 0.25) < 1e-6, r.stdout);
});

test('join proof agrees: seated pocket is clear, a later lip is an obstruction after leaving the seat', async () => {
  const cube: Box = { min: [0, 0, 0], max: [1, 1, 1] };
  const floor: Box = { min: [-1, -1, -1], max: [2, 2, 0.1] };
  const lip: Box = { min: [-1, -1, 4], max: [2, 2, 4.2] };
  // A wall the cube overlaps at its seat and stays in contact with up the whole leg: its seat contact never ends.
  const wall: Box = { min: [-1, -1, -1], max: [0.1, 2, 12] };
  for (const [seat, hasLip] of [[floor, false], [floor, true], [wall, true]] as const) {
    const pieces = hasLip ? [seat, lip] : [seat];
    const posed = (poses: Map<string, Pose>) => shiftBox(cube, poses.get('mover')?.offset ?? [0, 0, 0]);
    const overlap = (a: Box, b: Box): number[] => [0, 1, 2].map(i => Math.min(at(a.max, i), at(b.max, i)) - Math.max(at(a.min, i), at(b.min, i)));
    const probe = {
      measure: async (poses: Map<string, Pose>) => new Map([['mover|receiver', Math.min(...pieces.map(b => boxDistance(posed(poses), b)))]]),
      depth: async (poses: Map<string, Pose>) => { const a = posed(poses); return new Map([['mover|receiver', Math.max(0, ...pieces.map(b => Math.min(...overlap(a, b))))]]); },
      common: async (poses: Map<string, Pose>) => { const a = posed(poses); return new Map([['mover|receiver', { volume: pieces.reduce((v, b) => v + overlap(a, b).reduce((p, x) => p * Math.max(0, x), 1), 0), small: 1, area: 6 }]]); },
    };
    const spec: SweepSpec = { movers: ['mover'], present: ['receiver'], displaced: new Map(), hinge: null, box: id => id === 'mover' ? cube : { min: seat.min, max: [Math.max(seat.max[0], hasLip ? lip.max[0] : 0), Math.max(seat.max[1], hasLip ? lip.max[1] : 0), Math.max(seat.max[2], hasLip ? lip.max[2] : 0)] }, turnsInto: new Set(), deflects: () => false,
      phases: [{ kind: 'line', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [0, 0, 10] as Vec3, angle: 0 }, permits: { seat: true, deflection: false, thread: false }, label: 'out of pocket', weight: 1 }] };
    const result = await testing.sweepWith(spec, probe);
    assert.equal(result.status, hasLip ? 'collision' : 'clear', JSON.stringify(result));
    if (hasLip) assert.ok(Math.abs(at(result.findings, 0).at - 3) < 0.3, JSON.stringify(result));
  }
});

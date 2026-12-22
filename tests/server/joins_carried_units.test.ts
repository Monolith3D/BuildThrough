// Units that are moved on while they stand turned or away from their seat: each move starts where the one before it ended.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { placeAt } from '../../core/motion.ts';
import { placed } from '../../server/joins/camera_check.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { box, connect, design, type Json, modelOf, pageOf, place, played, round, went } from './joins_boxes.support.ts';

const corners: Vec3[] = [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]];
const move = (id: string, base: string, motion: Json): Json => ({ id, verb: 'actuate', chapter: 'Bench', base: { result: base }, parts: [{ occ: ['plate', 'knob'] }], motion });
const turn = (angle: number, at: Vec3): Json => ({ kind: 'turn', axis: '+x', angle, pivot: { part: { occ: ['plate'] }, at } });

/** The pages of these ids, and that each of them starts with the parts where the one before left them. */
function goesOn(guide: ReturnType<typeof played>, ids: readonly string[], parts: readonly string[]): ReturnType<typeof pageOf>[] {
  const carried = ids.map(id => pageOf(guide, id));
  carried.slice(1).forEach((page, i) => {
    for (const part of parts) placed(corners, page.start(part)).forEach((spot, k) => {
      const was = placed(corners, (carried[i] as typeof page).end(part))[k] as Vec3;
      assert.ok(spot.every((v, axis) => Math.abs(v - (was[axis] as number)) < 1e-3), `${part} is at ${round(was).join()} after ${carried[i]?.id} and at ${round(spot).join()} when ${page.id} starts`);
    });
  });
  return carried;
}

test('a unit carried in by turns and moves goes on from where it stands, whichever point each turn is about', () => {
  const project = design([box('frame', 'frame', 0, 0, [400, 400, 10]), box('plate', 'plate', 0, 50, [100, 100, 4]), box('knob', 'knob', 30, 54, [10, 10, 4])]);
  const guide = played(modelOf(project, [
    { id: 'plate', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['knob'] }, how: place('+z', 10) }] },
    { id: 'enter', chapter: 'Bench', base: { part: { occ: ['frame'] } }, inputs: [{ result: 'plate', how: { kind: 'path', via: [[0, -120, 40], [0, -80, 40]] }, short: Math.hypot(80, 40) }] },
    move('tip', 'enter', turn(20, [0.5, 0, 0.5])), move('feed', 'tip', { kind: 'translate', dir: '+y', distance: 60 }), move('rock', 'feed', turn(-15, [0.5, 1, 0])), move('level', 'rock', turn(-5, [0.5, 0.5, 1])), move('drop', 'level', { kind: 'translate', dir: '-z', distance: 25 }),
  ]));
  const carried = goesOn(guide, ['js_enter', 'js_tip', 'js_feed', 'js_rock', 'js_level', 'js_drop'], ['occ|plate', 'occ|knob']);
  assert.ok(placed([[0, 0, 0]], (carried.at(-1) as (typeof carried)[number]).end('occ|plate'))[0]?.every(v => Math.abs(v) < 200), 'and it stays with the frame');
});

test('a unit that stands turned on the bench slides in as it stands, and opens about its own pin only then', () => {
  const project = design([box('carrier', 'carrier', 0, 0, [200, 200, 20]), box('hub', 'hub', 0, 0, [20, 20, 10]), box('pin', 'pin', 80, 0, [4, 4, 12])]), quarter = (part: string): Json => ({ axis: '+z', angle: 90, pivot: { part: { occ: [part] }, at: [0.5, 0.5, 0.5] } });
  const guide = played(modelOf(project, [
    { id: 'prep', chapter: 'Bench', base: { part: { occ: ['hub'] } }, workingFrame: { offset: [15, 0, 0], ...quarter('hub') }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 15) }] },
    { id: 'install', chapter: 'Bench', base: { part: { occ: ['carrier'] } }, workingFrame: quarter('carrier'), inputs: [{ result: 'prep', how: { ...place('+z', 40), open: { axis: '+z', angle: 45, through: { occ: ['pin'] } } } }] },
  ]));
  goesOn(guide, ['js_prep', 'js_install', 'js_install_b2'], ['occ|hub', 'occ|pin']);
});

test('a unit that comes in, opens, lowers and closes on one page beside another part never jumps', () => {
  const quarter = (part: string): Json => ({ axis: '+z', angle: 90, pivot: { part: { occ: [part] }, at: [0.5, 0.5, 0.5] } });
  const guide = played(modelOf(design([box('carrier', 'carrier', 0, 0, [200, 200, 20]), box('hub', 'hub', 0, 0, [20, 20, 10]), box('pin', 'pin', 80, 0, [4, 4, 12]), box('extra', 'extra', -60, 0, [10, 10, 10])]), [
    { id: 'prep', chapter: 'Bench', base: { part: { occ: ['hub'] } }, workingFrame: { offset: [15, 0, 0], ...quarter('hub') }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 15) }] },
    { id: 'install', chapter: 'Bench', base: { part: { occ: ['carrier'] } }, workingFrame: quarter('carrier'), inputs: [{ result: 'prep', how: { ...place('+z', 40), open: { axis: '+z', angle: 45, through: { occ: ['pin'] } } } }, { part: { occ: ['extra'] }, how: place('+z', 20) }] },
  ], { install: { teaching: { batches: [[0], [1]], concurrent: [[0, 1]] } } }));
  const page = goesOn(guide, ['js_prep', 'js_install'], ['occ|hub', 'occ|pin'])[1] as ReturnType<typeof pageOf>;
  assert.deepEqual([page.movesOf('occ|hub').map(own => [own.turn ? 'turn' : 'line', own.start]), guide.pages.length], [[['line', 0], ['turn', 500], ['line', 1000], ['turn', 1500]], 2]);
  for (const part of ['occ|hub', 'occ|pin']) {
    let was = placed(corners, placeAt(page, part, 0));
    for (let ms = 1; ms <= page.ms; ms++) {
      const now = placed(corners, placeAt(page, part, ms)), most = Math.max(...now.map((spot, k) => Math.hypot(...spot.map((v, axis) => v - ((was[k] as Vec3)[axis] as number)))));
      assert.ok(most < 1, `${part} jumps ${most.toFixed(1)} mm at ${ms} ms`);
      was = now;
    }
  }
});

test('a stack goes onto the carrier its author names, also when the nut its screw reaches was moved on', () => {
  const project = connect(design([box('arm', 'arm', 0, 0, [40, 20, 10]), box('nut', 'M3 nut', 0, -12, [6, 6, 3]), box('washer', 'M3 washer', 0, 6, [7, 7, 1]), { ...box('screw', 'M3 screw', 0, 0, [3, 3, 26]), head: [0, 0, 1] }]), { kind: 'bolted', roles: { screw: 'bolt', arm: 'clamp', washer: 'clamp', nut: 'threaded-into' } });
  const guide = played(modelOf(project, [
    { id: 'pair', chapter: 'Bench', base: { part: { occ: ['arm'] } }, inputs: [{ part: { occ: ['nut'] }, how: place('-z', 10) }] },
    { id: 'slack', verb: 'actuate', chapter: 'Bench', base: { result: 'pair' }, parts: [{ occ: ['nut'] }], motion: { kind: 'translate', dir: '-z', distance: 4 } },
    { id: 'load', chapter: 'Bench', base: { result: 'slack' }, inputs: [{ carrier: { occ: ['arm'] }, stack: [{ occ: ['washer'] }], screw: { occ: ['screw'] }, how: { kind: 'stack', dir: '+z', distance: 30 } }] },
  ]));
  for (const part of ['washer', 'screw']) assert.deepEqual(went(pageOf(guide, 'js_load'), part)[1], [0, 0, 0], `the ${part} ends on the arm`);
});

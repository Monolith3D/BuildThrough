// The Z-belt's pulled-out slack loop is a SLOT, not a teardrop: an arc and two
// straights, the straights shrink away first, and then the arc flattens into
// the rest of the belt, with no peak at the end.
//
// These tests pin the three properties that make it a slot rather than a
// tapered bulge: it is tangent continuous everywhere (no apex), its straights
// go to zero BEFORE the arc starts flattening, and both its feet sit on the
// belt line heading along it. They also pin the two invariants the change must
// not disturb - the belt's material length, and the shape being a pure function
// of step progress.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve as pathResolve } from 'node:path';
import { at, must } from './checked.js';
import type { SlotLoop, ZSample } from './belt-driver/z_belt_model.js';
import type { Vec2 } from './belt-driver/path_solver.js';

const {ZBeltModel}=await import(pathToFileURL(pathResolve('core/belt-driver/z_belt_model.js')).href) as typeof import('./belt-driver/z_belt_model.js');

// A representative Z-belt pulley separation (mm).
const api = ZBeltModel.withSpec({ lowerY: -122.586887, upperY: 242.586887 });
const spec = api.spec;
const HALF_PI = Math.PI / 2;
const LINE_X = spec.outerRadius;   // the vertical run the loop lives on

const heading = (a: Vec2, b: Vec2) => Math.atan2(b[1] - a[1], b[0] - a[0]);
function turnDeg(a: Vec2, b: Vec2, c: Vec2) {
  let d = Math.abs(heading(b, c) - heading(a, b));
  if (d > Math.PI) d = 2 * Math.PI - d;
  return d * 180 / Math.PI;
}
const poseAt = (progress: number) => {
  const frame = api.frame(progress);
  return api.pose(frame.travel, 1, 0, frame.threaded, frame.closure);
};

// ── an arc and two straights, tangent continuous end to end ─────────────────
// A corner would show as a joint between consecutive sampled segments sharper
// than one sample step taken on the belt's tightest bend radius; that chord
// angle is the whole belt's floor, so the loop is held to it rather than to
// zero. The teardrop this replaced turned 90 degrees at each foot.
const MAX_JOINT_DEG = (spec.sampleSpacing / spec.outerRadius) * 180 / Math.PI + 1e-6;
function sharpestJoint(samples: ZSample[]) {
  let worst = 0, where: Vec2 | null = null;
  for (let i = 1; i < samples.length - 1; i++) {
    const deg = turnDeg(at(samples, i - 1).point, at(samples, i).point, at(samples, i + 1).point);
    if (deg > worst) { worst = deg; where = at(samples, i).point; }
  }
  return { worst, at: where };
}
test('an arc and two straights, tangent continuous end to end',()=>{
  {
    const taut = sharpestJoint(poseAt(1).samples);   // no loop at all: the belt's own wraps
    assert.ok(taut.worst <= MAX_JOINT_DEG, 'the taut belt sets the floor (' + taut.worst.toFixed(2) + ' deg)');
  }
  for (const progress of [spec.lowerPhaseEnd, 0.88, 0.90, 0.93, 0.96, 0.98, 0.99, 0.999]) {
    const { worst, at } = sharpestJoint(poseAt(progress).samples);
    assert.ok(worst <= MAX_JOINT_DEG,
      'the loop stays tangent continuous at progress ' + progress + ' (worst joint ' + worst.toFixed(2) +
      ' deg at ' + JSON.stringify(at) + ', belt floor ' + MAX_JOINT_DEG.toFixed(2) + ' deg)');
  }
});

// ── the straights reach zero before the arc flattens ────────────────────────
// Closing the loop must spend the straights first and only then open the arc
// out into the line; the two must never shrink together.
test('the straights reach zero before the arc flattens',()=>{
  let sawLegs = false, sawFlatten = false, previous: SlotLoop | null = null;
  for (let i = 0; i <= 80; i++) {
    const progress = spec.lowerPhaseEnd + (1 - spec.lowerPhaseEnd) * (i / 80);
    const loop = poseAt(progress).middleLoop;
    if (!loop) { previous = null; continue; }
    if (loop.leg > 1e-9) {
      sawLegs = true;
      assert.ok(Math.abs(loop.psi - HALF_PI) < 1e-12,
        'while a straight is left the loop is a closed slot (psi = pi/2) at progress ' + progress);
    } else {
      sawFlatten = true;
      assert.ok(loop.psi < HALF_PI + 1e-12, 'the arc only flattens once the straights are gone');
    }
    if (previous) {
      assert.ok(loop.leg <= previous.leg + 1e-9, 'the straights never grow back while the loop closes');
      assert.ok(loop.psi <= previous.psi + 1e-9, 'the arc only ever flattens further');
      if (previous.leg > 1e-9 && loop.leg > 1e-9) {
        assert.ok(Math.abs(loop.psi - previous.psi) < 1e-12, 'the arc holds its shape while the straights are being spent');
      }
    }
    previous = loop;
  }
  assert.ok(sawLegs, 'the open loop carries straights');
  assert.ok(sawFlatten, 'the closing loop reaches the flattening arc');
});

// ── both feet sit on the belt line, heading along it ────────────────────────
test('both feet sit on the belt line, heading along it',()=>{
  for (const loop of [{ psi: HALF_PI, leg: 40 }, { psi: HALF_PI, leg: 0 }, { psi: 0.6, leg: 0 }, { psi: 0.05, leg: 0 }]) {
    const rows = api.slotSamples(LINE_X, loop);
    const span = api.slotHalfSpan(loop);
    const first = at(rows, 0).point, last = must(rows.at(-1), 'last slot row').point;
    assert.ok(Math.abs(first[0] - LINE_X) < 1e-9 && Math.abs(last[0] - LINE_X) < 1e-9,
      'the loop leaves and rejoins the belt line at x = ' + LINE_X + ' (loop ' + JSON.stringify(loop) + ')');
    assert.ok(Math.abs(first[1] + span) < 1e-9 && Math.abs(last[1] - span) < 1e-9,
      'the feet are symmetric about the loop centre (loop ' + JSON.stringify(loop) + ')');
    // Leaving and rejoining along the line: the first and last sampled segments
    // run up the line, not across it.
    const outHeading = Math.abs(heading(at(rows, 0).point, at(rows, 1).point) - HALF_PI) * 180 / Math.PI;
    const inHeading = Math.abs(heading(must(rows.at(-2), 'second-last slot row').point, must(rows.at(-1), 'last slot row').point) - HALF_PI) * 180 / Math.PI;
    assert.ok(outHeading < 6 && inHeading < 6,
      'the loop leaves and rejoins along the belt line (' + outHeading.toFixed(2) + ' / ' + inHeading.toFixed(2) + ' deg off)');
    // The bulge stands off the line on the outward side only. The sampled tip can
    // miss the analytic apex by at most one chord's sagitta.
    const sagitta = spec.outerRadius * (1 - Math.cos(spec.sampleSpacing / (2 * spec.outerRadius)));
    const depth = Math.max(...rows.map(r => r.point[0])) - LINE_X;
    assert.ok(depth <= api.slotDepth(loop) + 1e-9 && depth >= api.slotDepth(loop) - sagitta - 1e-9,
      'the loop reports the depth it draws (' + depth.toFixed(6) + ' vs ' + api.slotDepth(loop).toFixed(6) + ')');
    assert.ok(Math.min(...rows.map(r => r.point[0])) >= LINE_X - 1e-9, 'the loop never crosses to the far side of the belt line');
  }
});

// ── the loop stores exactly the slack it was solved for ────────────────────
test('the loop stores exactly the slack it was solved for',()=>{
  for (const excess of [0.5, 5, 15, 20, 60, 100, 140]) {
    const loop = api.solveSlot(excess);
    assert.ok(loop, 'a positive slack produces a loop (' + excess + ' mm)');
    assert.ok(Math.abs(api.slotExcess(loop) - excess) < 1e-6,
      'the solved loop stores ' + excess + ' mm (got ' + api.slotExcess(loop).toFixed(6) + ')');
  }
  assert.equal(api.solveSlot(0), null, 'no slack, no loop');
  assert.equal(api.solveSlot(-1), null, 'negative slack, no loop');
});

// ── the belt keeps its material length, and the shape is a pure function of progress ──
test('the belt keeps its material length, and the shape is a pure function of progress',()=>{
  for (let i = 0; i <= 40; i++) {
    const progress = spec.lowerPhaseEnd + (1 - spec.lowerPhaseEnd) * (i / 40);
    const first = poseAt(progress), second = poseAt(progress);
    assert.ok(Math.abs(first.length - api.materialLength) < 1e-6,
      'the loop conserves the belt material at progress ' + progress + ' (' + first.length.toFixed(6) + ' vs ' + api.materialLength.toFixed(6) + ')');
    assert.deepEqual(second.samples.map(s => s.point), first.samples.map(s => s.point),
      'the loop is a pure function of progress at ' + progress);
  }
});

// ── the loop is gone where the belt stores nothing ──────────────────────────
test('the loop is gone where the belt stores nothing',()=>{
  for (const progress of [spec.clampPhaseEnd, 1]) {
    assert.equal(poseAt(progress).middleLoop, null, 'no loop at progress ' + progress);
    assert.equal(poseAt(progress).middleAmplitude, 0, 'no bulge at progress ' + progress);
  }
});

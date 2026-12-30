// Headless tests for the island edge-fade gate (core/edge-fade.ts).
// Run: node core/edge-fade.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { EDGE_FADE_TOLERANCE_PX, edgeFadeBottom, edgeFadeTop } = await import('./edge-fade.ts');

test('the island edge-fade gate',()=>{
  const edgeFadeState=(...at: [number,number,number])=>({top:edgeFadeTop(...at), bottom:edgeFadeBottom(...at)});
  assert.equal(EDGE_FADE_TOLERANCE_PX, 1, 'an end is reached within one pixel');

  // Content that fits fades at NEITHER end: a fixed bottom fade would lie at the end of the list.
  assert.deepEqual(edgeFadeState(0, 400, 400), {top:false, bottom:false}, 'a scroller with nothing to scroll fades at neither end');
  assert.deepEqual(edgeFadeState(0, 400, 401), {top:false, bottom:false}, 'a one-pixel overflow is inside the tolerance, so still neither');

  // At the top with more below: the bottom fades and the top does not.
  assert.deepEqual(edgeFadeState(0, 400, 900), {top:false, bottom:true}, 'drawn at scroll top, only the bottom says "more"');
  assert.deepEqual(edgeFadeState(1, 400, 900), {top:false, bottom:true}, 'one pixel of scroll still counts as the top');

  // Mid-list: both ends have more.
  assert.deepEqual(edgeFadeState(250, 400, 900), {top:true, bottom:true}, 'mid-scroll fades at both ends');
  assert.deepEqual(edgeFadeState(2, 400, 900), {top:true, bottom:true}, 'past the tolerance the top fade is on');

  // At the end: the top fades and the bottom does not.
  assert.deepEqual(edgeFadeState(500, 400, 900), {top:true, bottom:false}, 'fully scrolled, only the top says "more"');
  assert.deepEqual(edgeFadeState(499, 400, 900), {top:true, bottom:false}, 'one pixel short of the end still counts as the end');
  assert.deepEqual(edgeFadeState(498, 400, 900), {top:true, bottom:true}, 'two pixels short is not the end yet');

  // Sub-pixel and over-scroll (rubber banding) never invert the gate.
  assert.deepEqual(edgeFadeState(0.4, 400.5, 900.25), {top:false, bottom:true}, 'fractional metrics behave like the whole-pixel case');
  assert.deepEqual(edgeFadeState(560, 400, 900), {top:true, bottom:false}, 'an over-scrolled position is still the end');
  assert.deepEqual(edgeFadeState(-30, 400, 900), {top:false, bottom:true}, 'an over-scrolled top is still the top');
});

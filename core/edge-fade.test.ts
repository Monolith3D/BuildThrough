// Headless tests for the island edge-fade gate (core/edge-fade.ts).
// Run: node core/edge-fade.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { EDGE_FADE_TOLERANCE_PX, edgeFadeBottom, edgeFadeState, edgeFadeTop } = await import('./edge-fade.js');

test('the island edge-fade gate',()=>{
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

  // The two predicates the DOM path calls are the same decision, split so the scroll handler allocates nothing.
  for(const [scrollTop, clientHeight, scrollHeight] of [[0,400,400],[0,400,900],[250,400,900],[500,400,900],[1,400,900]] satisfies [number,number,number][]){
    const state = edgeFadeState(scrollTop, clientHeight, scrollHeight);
    assert.equal(edgeFadeTop(scrollTop, clientHeight, scrollHeight), state.top, 'edgeFadeTop matches the composed state');
    assert.equal(edgeFadeBottom(scrollTop, clientHeight, scrollHeight), state.bottom, 'edgeFadeBottom matches the composed state');
  }
});

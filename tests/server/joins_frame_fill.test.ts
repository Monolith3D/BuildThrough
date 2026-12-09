import assert from 'node:assert/strict';
import { test } from 'node:test';
import { frameFill, rankCameraCandidates } from '../../server/frames/propose_cameras.ts';

test('the 4:3 frame fill: a 4:3 box fills it, a square three quarters, a thin strip standing up it a sliver', () => {
  assert.equal(frameFill(4, 3), 1);
  assert.equal(frameFill(1, 1), 0.75);
  assert.ok(frameFill(1, 5) < 0.2);
});

test('strict lexicographic ranking never lets continuity beat visibility', () => {
  const ranked = rankCameraCandidates([
    { view: 'GROUND(BOTTOM):FRONT+TOP', zoom: 1, belowBench: false, hiddenMoversStart: 1, hiddenMoversFinish: 0, hiddenReceivers: 0, cutMovers: 0, cutReceivers: 0, maxHiddenShare: 0.25, onYZPlane: true, symmetric: true, previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1 },
    { view: 'GROUND(BOTTOM):BACK+RIGHT+TOP', zoom: 1.5, belowBench: false, hiddenMoversStart: 0, hiddenMoversFinish: 0, hiddenReceivers: 0, cutMovers: 0, cutReceivers: 0, maxHiddenShare: 0, onYZPlane: false, symmetric: true, previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1 },
  ]);
  assert.equal(ranked[0]?.view, 'GROUND(BOTTOM):BACK+RIGHT+TOP');
  assert.equal(ranked[0]?.tier1Pass, true);
  assert.equal(ranked[1]?.tier1Pass, false);
});

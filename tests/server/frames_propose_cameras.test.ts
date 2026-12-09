import assert from 'node:assert/strict';
import { test } from 'node:test';
import { benchUp, compareCameraCandidates, fromBelowBench, rankCameraCandidates, rankStepCells, tier1Pass, viewAngleDegrees, viewDirection } from '../../server/frames/propose_cameras.ts';
import type { CameraCandidate } from '../../server/frames/propose_cameras.ts';
import { GIZMO_CELLS, gizmoView, groundUp } from '../../core/gizmo-views.ts';
import { must } from '../../server/checked.ts';

const views = new Map(GIZMO_CELLS.map(cell => [cell.name, must(gizmoView(cell.name), cell.name)]));
const view = (name: string): number[] => must(views.get(name), name);

const candidate = (fields: Partial<CameraCandidate> = {}): CameraCandidate => ({
  view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP',
  zoom: 1,
  belowBench: false,
  hiddenMoversStart: 0,
  hiddenMoversFinish: 0,
  hiddenReceivers: 0,
  cutMovers: 0,
  cutReceivers: 0,
  maxHiddenShare: 0,
  onYZPlane: false,
  symmetric: false,
  ...fields,
});

test('the 26 level cube views, and the direction each looks from in the Z-up model', () => {
  assert.equal(views.size, 26);
  const top = viewDirection(view('TOP')), front = viewDirection(view('FRONT'));
  assert.ok(top[2] > 0.99, 'the TOP view looks down the model vertical');
  assert.ok(Math.abs(front[2]) < 1e-6, 'a face view is level');
  assert.ok(viewDirection(view('FRONT+TOP'))[2] > 0.5 && viewDirection(view('FRONT+BOTTOM'))[2] < -0.5);
});

test('benchUp and fromBelowBench judge against the resting face ground up', () => {
  assert.deepEqual(benchUp('BOTTOM'), [0, 0, 1]);
  assert.deepEqual(benchUp('RIGHT'), [-1, 0, 0]);
  for (const face of ['BOTTOM', 'TOP', 'FRONT', 'BACK', 'LEFT', 'RIGHT'] as const) {
    const up = groundUp(face);
    assert.deepEqual(benchUp(face), [up[0] + 0, -up[2] + 0, up[1] + 0], face);
  }
  const named = [...views].map(([name, r]) => ({ name, r, d: viewDirection(r) }));
  const aboveRight = named.find(v => v.d[0] < -0.5 && v.d[2] < -0.3);
  const underRight = named.find(v => v.d[0] > 0.5);
  assert.ok(aboveRight && underRight);
  assert.equal(fromBelowBench(aboveRight.r, benchUp('RIGHT')), false);
  assert.equal(fromBelowBench(aboveRight.r, benchUp('BOTTOM')), true);
  assert.equal(fromBelowBench(underRight.r, benchUp('RIGHT')), true);
});

test('Tier 1 ground orientation and START/FINISH visibility strictly outrank Tier 2 continuity and mirror symmetry', () => {
  const cleanOther = candidate({ view: 'GROUND(BOTTOM):BACK+LEFT+TOP', previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1.5, zoom: 1, symmetric: true, onYZPlane: false });
  const belowBenchPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1.5, zoom: 1.5, symmetric: true, onYZPlane: true, belowBench: true });
  const hiddenStartPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1.5, zoom: 1.5, symmetric: true, onYZPlane: true, hiddenMoversStart: 1, maxHiddenShare: 0.2 });
  const hiddenFinishPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1.5, zoom: 1.5, symmetric: true, onYZPlane: true, hiddenMoversFinish: 1, maxHiddenShare: 0.96 });
  const cutMoverPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1.5, zoom: 1.5, symmetric: true, onYZPlane: true, cutMovers: 1 });
  const hiddenReceiverPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', previousView: 'GROUND(BOTTOM):FRONT+TOP', previousZoom: 1.5, zoom: 1.5, symmetric: true, onYZPlane: true, hiddenReceivers: 1, maxHiddenShare: 0.6 });

  assert.equal(tier1Pass(cleanOther), true);
  for (const bad of [belowBenchPrev, hiddenStartPrev, hiddenFinishPrev, cutMoverPrev, hiddenReceiverPrev]) {
    assert.equal(tier1Pass(bad), false);
    assert.ok(compareCameraCandidates(cleanOther, bad) < 0, 'clean Tier 1 always beats Tier 2 match with any Tier 1 failure');
  }
});

test('Tier 2 breaks Tier 1 ties by mirror symmetry, neighbor view continuity, neighbor zoom continuity, and receiver cut lint', () => {
  const symYZ = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', symmetric: true, onYZPlane: true, previousView: 'GROUND(BOTTOM):BACK+LEFT+TOP' });
  const symCorner = candidate({ view: 'GROUND(BOTTOM):BACK+LEFT+TOP', symmetric: true, onYZPlane: false, previousView: 'GROUND(BOTTOM):BACK+LEFT+TOP' });
  assert.ok(compareCameraCandidates(symYZ, symCorner) < 0, 'symmetric work prefers YZ mirror plane among Tier 1 passes');

  const exactPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousView: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousZoom: 1.2, zoom: 1.2 });
  const nearPrev = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', previousView: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousZoom: 1.2, zoom: 1.2 });
  const farPrev = candidate({ view: 'GROUND(BOTTOM):BACK+LEFT+TOP', previousView: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousZoom: 1.2, zoom: 1.2 });
  assert.ok((viewAngleDegrees(nearPrev.view, exactPrev.view, gizmoView) ?? 999) < (viewAngleDegrees(farPrev.view, exactPrev.view, gizmoView) ?? 0));
  const ranked = rankCameraCandidates([farPrev, nearPrev, exactPrev], gizmoView);
  assert.deepEqual(ranked.map(r => r.view), [exactPrev.view, nearPrev.view, farPrev.view]);
  assert.equal(ranked[0]?.matchesPreviousView, true);

  const closeZoom = candidate({ view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousView: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousZoom: 1.25, zoom: 1.2 });
  const jumpedZoom = candidate({ view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousView: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', previousZoom: 1.25, zoom: 2.0 });
  assert.ok(compareCameraCandidates(closeZoom, jumpedZoom) < 0, 'closer zoom to neighbor wins');

  const noCutLint = candidate({ view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', cutReceivers: 0 });
  const hasCutLint = candidate({ view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', cutReceivers: 2 });
  assert.ok(compareCameraCandidates(noCutLint, hasCutLint) < 0, 'fewer receiver cut lints breaks final tie');

  const a = candidate({ view: 'GROUND(BOTTOM):FRONT+TOP', angleFromPreviousDeg: 10.0, cutReceivers: 2 });
  const b = candidate({ view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP', angleFromPreviousDeg: 10.4, cutReceivers: 1 });
  const c = candidate({ view: 'GROUND(BOTTOM):RIGHT+TOP', angleFromPreviousDeg: 10.8, cutReceivers: 0 });
  const ab = compareCameraCandidates(a, b), bc = compareCameraCandidates(b, c), ac = compareCameraCandidates(a, c);
  assert.ok(ab < 0 && bc < 0 && ac < 0, `strict weak ordering must be transitive (ab=${ab}, bc=${bc}, ac=${ac})`);
});

test('rankStepCells aggregates worst-case Tier 1 visibility across configs and requires full config coverage', () => {
  const ranked = rankStepCells([
    {
      view: 'GROUND(BOTTOM):FRONT+TOP',
      measures: [
        { zoom: 1, configs: ['A'], belowBench: false, onYZPlane: true, symmetric: false, hidden: [], cut: [] },
        { zoom: 1, configs: ['B'], belowBench: false, onYZPlane: true, symmetric: false, hidden: [{ role: 'mover', at: 'start', share: 0.3 }], cut: [] },
        { zoom: 1.5, configs: ['A'], belowBench: false, onYZPlane: true, symmetric: false, hidden: [], cut: [] },
      ],
    },
    {
      view: 'GROUND(BOTTOM):FRONT+RIGHT+TOP',
      measures: [
        { zoom: 1, configs: ['A', 'B'], belowBench: false, onYZPlane: false, symmetric: false, hidden: [], cut: [{ severity: 'lint' }] },
      ],
    },
  ], { view: 'GROUND(BOTTOM):FRONT+TOP', zoom: 1 }, { expectedConfigs: ['A', 'B'], resolveView: gizmoView });
  assert.equal(ranked[0]?.view, 'GROUND(BOTTOM):FRONT+RIGHT+TOP');
  assert.equal(ranked[0]?.zoom, 1);
  assert.equal(ranked[0]?.tier1Pass, true);
  assert.deepEqual(ranked[0]?.configs, ['A', 'B']);
  assert.equal(ranked[1]?.view, 'GROUND(BOTTOM):FRONT+TOP');
  assert.equal(ranked[1]?.tier1Pass, false);
});

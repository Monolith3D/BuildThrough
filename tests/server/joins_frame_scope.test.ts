import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  affectedCamerasOf, affectedStagesOf, cameraEditedJoins, cameraVerdict, cutSeverity,
  pruneRenderRoot, stageContinuityOf, stageDigest, staleCamerasOf, zoomWithoutFocusLint,
} from '../../server/frames/camera_contract.ts';

test('cameraVerdict fails below-bench, hidden movers/receivers, and mover cuts, while receiver cuts are non-blocking lint', () => {
  const clean = cameraVerdict([{
    key: 's1', join: 'j1',
    played: [{ configs: ['1 P'], direction: { view: 'FRONT+RIGHT+TOP' }, belowBench: false, hidden: [], cut: [] }],
  }]);
  assert.equal(clean.verdict, 'pass');
  assert.deepEqual(clean.problemCounts, {});
  assert.deepEqual(clean.lintCounts, {});

  const receiverLintOnly = cameraVerdict([{
    key: 's2', join: 'j2',
    played: [{
      configs: ['1 P'], direction: { view: 'FRONT+RIGHT+TOP' }, belowBench: false, hidden: [],
      cut: [{ part: 'frame_rail', role: 'receiver', at: 'start', share: 0.25, severity: cutSeverity('receiver') }],
    }],
  }]);
  assert.equal(receiverLintOnly.verdict, 'pass', 'receiver cut is lint, not a failing verdict');
  assert.deepEqual(receiverLintOnly.lintCounts, { 'receiver-cut': 1 });
  assert.equal(receiverLintOnly.lint.length, 1);

  const failing = cameraVerdict([{
    key: 's3', join: 'j3',
    played: [{
      configs: ['1 P'], direction: { view: 'FRONT+BOTTOM' }, belowBench: true,
      hidden: [
        { part: 'screw', role: 'mover', at: 'start', share: 0.2, by: ['plate'] },
        { part: 'screw', role: 'mover', at: 'finish', share: 0.98, by: ['plate'] },
        { part: 'bracket', role: 'receiver', at: 'start', share: 0.6, by: ['cover'] },
      ],
      cut: [{ part: 'screw', role: 'mover', at: 'start', share: 0.15, severity: cutSeverity('mover') }],
    }],
  }]);
  assert.equal(failing.verdict, 'fail');
  assert.deepEqual(failing.problemCounts, {
    'below-bench': 1,
    'mover-hidden-start': 1,
    'mover-hidden-finish': 1,
    'receiver-hidden': 1,
    'mover-cut': 1,
  });
  assert.equal(failing.examples.length, 5);
});

test('cameraVerdict fails unmeasured steps or missing configs and scopes below-bench to bench ground', () => {
  const unmeasuredEmpty = cameraVerdict([{ key: 's1', join: 'j1', configs: ['1 P'], played: [] }]);
  assert.equal(unmeasuredEmpty.verdict, 'fail');
  assert.deepEqual(unmeasuredEmpty.problemCounts, { unmeasured: 1 });

  const unmeasuredExpected = cameraVerdict([], [{ key: 's_missing', join: 'j1', configs: ['1 P'] }]);
  assert.equal(unmeasuredExpected.verdict, 'fail');
  assert.deepEqual(unmeasuredExpected.problemCounts, { unmeasured: 1 });

  const machineBelow = cameraVerdict([{
    key: 's_mach', join: 'j_mach', where: 'machine', configs: ['1 P'],
    played: [{ configs: ['1 P'], direction: { view: 'FRONT+BOTTOM' }, belowBench: true, hidden: [], cut: [] }],
  }]);
  assert.equal(machineBelow.verdict, 'pass', 'machine step without declared bench ground is not failed for below-bench');

  const benchBelow = cameraVerdict([{
    key: 's_bench', join: 'j_bench', where: 'bench', configs: ['1 P'],
    played: [{ configs: ['1 P'], direction: { view: 'FRONT+BOTTOM' }, belowBench: true, hidden: [], cut: [] }],
  }]);
  assert.equal(benchBelow.verdict, 'fail');
  assert.deepEqual(benchBelow.problemCounts, { 'below-bench': 1 });

  // Partial config coverage on a step or expected row flags only the missing configs.
  const partialStep = cameraVerdict([{
    key: 's_part', join: 'j_part', configs: ['A', 'B'],
    played: [{ configs: ['A'], direction: { view: 'FRONT' }, belowBench: false, hidden: [], cut: [] }],
  }]);
  assert.equal(partialStep.verdict, 'fail');
  assert.deepEqual(partialStep.examples[0]?.configs, ['B']);
  assert.equal(partialStep.steps[0]?.verdict, 'pass');
  assert.equal(partialStep.steps[1]?.verdict, 'fail');

  const partialExpected = cameraVerdict([{
    key: 's_exp', join: 'j_exp', configs: ['A'],
    played: [{ configs: ['A'], direction: { view: 'FRONT' }, belowBench: false, hidden: [], cut: [] }],
  }], [{ key: 's_exp', join: 'j_exp', configs: ['A', 'C'] }]);
  assert.equal(partialExpected.verdict, 'fail');
  assert.deepEqual(partialExpected.examples[0]?.configs, ['C']);
});

test('pruneRenderRoot removes only stale unpinned directories using newest child mtime', () => {
  assert.deepEqual(pruneRenderRoot(path.join(os.tmpdir(), 'nonexistent-render-root-xyz')), []);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cam-prune-'));
  try {
    const oldDir = path.join(root, 'old');
    const keptDir = path.join(root, 'kept');
    const freshChildDir = path.join(root, 'fresh-child');
    const looseFile = path.join(root, 'note.txt');
    fs.mkdirSync(oldDir);
    fs.mkdirSync(keptDir);
    fs.mkdirSync(freshChildDir);
    fs.writeFileSync(looseFile, 'keep');
    const oldChild = path.join(oldDir, 'shot.png');
    const freshChild = path.join(freshChildDir, 'shot.png');
    fs.writeFileSync(oldChild, 'a');
    fs.writeFileSync(freshChild, 'b');
    const now = Date.now();
    const oldSec = (now - 10_000) / 1000;
    const freshSec = (now - 1_000) / 1000;
    fs.utimesSync(oldChild, oldSec, oldSec);
    fs.utimesSync(oldDir, oldSec, oldSec);
    fs.utimesSync(keptDir, oldSec, oldSec);
    fs.utimesSync(freshChildDir, oldSec, oldSec);
    fs.utimesSync(freshChild, freshSec, freshSec);

    const removed = pruneRenderRoot(root, 5_000, new Set([keptDir]), now);
    assert.deepEqual(removed, [oldDir]);
    assert.equal(fs.existsSync(oldDir), false);
    assert.equal(fs.existsSync(keptDir), true);
    assert.equal(fs.existsSync(freshChildDir), true);
    assert.equal(fs.existsSync(looseFile), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('camera_contract channel propagation, zoom lint stage reset, stale reasons, affectedStagesOf signatures, and stageContinuityOf edges', () => {
  // cameraEditedJoins deduplicates ids and detects actual camera diffs.
  const pBefore = { presentation: { steps: { a: { camera: { view: 'FRONT' } }, b: { camera: { view: 'TOP' } } } } };
  const pAfter = { presentation: { steps: { a: { camera: { view: 'BACK' } }, b: { camera: { view: 'TOP' } } } } };
  assert.deepEqual(cameraEditedJoins(pBefore, pAfter, ['a', 'a', 'b']), ['a']);

  // affectedCamerasOf: empty editedIds, channel-specific deltas (neither focus nor projection crosses orientationLink).
  const chanGraph = {
    joins: [
      { id: 'a', chapter: 'C1', verb: 'join' as const },
      { id: 'b', chapter: 'C1', verb: 'join' as const },
      { id: 'c', chapter: 'C2', verb: 'join' as const },
    ],
    presentation: {
      steps: {
        a: { camera: { view: 'FRONT', zoom: 1.5, focus: [{ part: { name: 'p1' } }] } },
        b: { camera: { view: 'LEFT', zoom: 1.2 } },
        c: { camera: { orientationLink: { join: 'a', transform: 'identity' as const } } },
      },
    },
  };
  assert.deepEqual(affectedCamerasOf(chanGraph, null, []), []);
  const beforeFocus = structuredClone(chanGraph);
  beforeFocus.presentation.steps.a.camera.focus = [{ part: { name: 'p0' } }];
  assert.deepEqual(affectedCamerasOf(chanGraph, null, ['a'], beforeFocus), [{ join: 'b', relation: 'inherited', via: 'a' }], 'focus-only edit inherits aim on b but does not cross orientationLink to c');
  assert.deepEqual(affectedCamerasOf(chanGraph, null, ['a'], chanGraph), [], 'identical camera produces no affected joins');

  const afterProj = structuredClone(chanGraph);
  (afterProj.presentation.steps.a.camera as Record<string, unknown>)['projection'] = 'orthographic';
  for (const more of [{}, { continues: 'a' }]) {
    const [was, now] = [chanGraph, afterProj].map(graph => { const own = structuredClone(graph); Object.assign(own.presentation.steps.b, more); return own; }) as [typeof chanGraph, typeof chanGraph];
    assert.deepEqual(affectedCamerasOf(now, null, ['a'], was), [], 'a projection stays on its own step, a step that continues it included');
  }

  // zoomWithoutFocusLint: empty editedIds, zoom=1 allowed, stage boundary resets inherited focus.
  assert.deepEqual(zoomWithoutFocusLint(chanGraph, []), []);
  const stageReset = {
    joins: [{ id: 's1', chapter: 'C1', verb: 'join' as const }, { id: 's2', chapter: 'C2', verb: 'join' as const }, { id: 's3', chapter: 'C2', verb: 'join' as const }],
    presentation: {
      steps: {
        s1: { camera: { view: 'FRONT', zoom: 1.5, focus: [{ part: { name: 'p' } }] } },
        s2: { camera: { zoom: 1.5 } },
        s3: { camera: { zoom: 1 } },
      },
    },
  };
  assert.deepEqual(zoomWithoutFocusLint(stageReset, ['s2', 's3']).map(f => f.join), ['s2'], 'stage change clears inherited focus while zoom=1 stays clean');

  // staleCamerasOf: chapter, base, workingFrame, and model=null fallback.
  type MiniGraph = Parameters<typeof staleCamerasOf>[0];
  const g0: MiniGraph = {
    joins: [{ id: 'j1', chapter: 'C1', verb: 'join', base: { part: { name: 'p1' } }, workingFrame: { origin: [0, 0, 0] } as never }],
    positions: {},
    presentation: { steps: { j1: { camera: { view: 'FRONT' } } } },
  };
  const g1 = structuredClone(g0);
  if (g1.joins[0]) {
    g1.joins[0].chapter = 'C2';
    g1.joins[0].base = { part: { name: 'p2' } };
    g1.joins[0].workingFrame = { origin: [1, 0, 0] } as never;
  }
  assert.deepEqual(staleCamerasOf(g0, g1, null, ['j1'], []), [{ join: 'j1', chapter: 'C2', reasons: ['ground', 'parts', 'chapter'] }]);

  // affectedStagesOf: empty models, unnamed branch, removed chapter in before, and signature-changed stage.
  assert.deepEqual(affectedStagesOf(null, null, ['a']), []);
  const smBefore = {
    walk: ['old_j', 'u1', 's3_j'],
    chapterOf: new Map<string, string | null>([['old_j', 'Removed'], ['u1', null], ['s3_j', 'S3']]),
    chainStart: new Map([['old_j', 'old_j'], ['u1', 'br_u1'], ['s3_j', 's3_j']]),
    steps: [{ key: 'js_s3', join: 's3_j', stage: 'S3' }],
    samples: [{ sample: { key: 'A' }, states: new Map([['js_s3', { active: true, bench: false, start: new Set(['p1']), finish: new Set(['p1']), arrivals: [] }]]) }],
  };
  const smAfter = {
    walk: ['u1', 's3_j'],
    chapterOf: new Map<string, string | null>([['u1', null], ['s3_j', 'S3']]),
    chainStart: new Map([['u1', 'br_u1'], ['s3_j', 's3_j']]),
    steps: [{ key: 'js_s3', join: 's3_j', stage: 'S3' }],
    samples: [{ sample: { key: 'A' }, states: new Map([['js_s3', { active: true, bench: false, start: new Set(['p1', 'p2']), finish: new Set(['p1', 'p2']), arrivals: [] }]]) }],
  };
  assert.deepEqual(affectedStagesOf(stageDigest(smBefore), stageDigest(smAfter), ['old_j', 'u1']), [
    { chapter: null, branch: 'br_u1', joins: ['u1'], direct: true },
    { chapter: 'S3', joins: [], direct: false },
    { chapter: 'Removed', joins: ['old_j'], direct: true },
  ]);

  // stageContinuityOf: empty model, bench/inactive skipped, away excused, and toBranch decoded cleanly.
  assert.deepEqual(stageContinuityOf(null), []);
  const contModel = {
    steps: [
      { key: 'js_1', join: 'j1', stage: 'S1' },
      { key: 'js_bench', join: 'jb', stage: 'Bench' },
      { key: 'js_2', join: 'j2', stage: '\u0000br_target' },
    ],
    samples: [{
      sample: { key: 'A' },
      states: new Map([
        ['js_1', { active: true, bench: false, start: new Set(['p1']), finish: new Set(['p1', 'p2', 'parked']), arrivals: [] }],
        ['js_bench', { active: true, bench: true, start: new Set<string>(), finish: new Set<string>(), arrivals: [] }],
        ['js_2', { active: true, bench: false, start: new Set(['p1']), finish: new Set(['p1']), away: new Set(['parked']), arrivals: [] }],
      ]),
    }],
  };
  assert.deepEqual(stageContinuityOf(stageDigest(contModel)), [
    { fromChapter: 'S1', toChapter: null, toBranch: 'br_target', fromStep: 'js_1', toStep: 'js_2', sample: 'A', missing: ['p2'] },
  ]);
});

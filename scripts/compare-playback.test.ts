// Fail-closed regression tests for scripts/compare-playback.ts:
// disjoint samples, empty receipts, matching page errors, and differing viewports all fail.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { compare, configurationDifferences, main, SAMPLE_TIMES } from './compare-playback.ts';
import type { PlaybackIndex, PlayedConfiguration } from './compare-playback.ts';
import type { PlayedStep } from './frames/release-playback.ts';

const step = (id = 's1'): PlayedStep => ({
  id, title: 'Fit part', shown: 'Fit part', stage: 'main', moving: ['part'], durationMs: 500,
  camera: { eye: [0, -300, 300], target: [0, 0, 0], up: [0, 0, 1], projection: 'perspective', scale: 35 },
  samples: SAMPLE_TIMES.map(() => ({
    poses: { part: [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]] },
    shapes: {},
    faded: {},
  })),
});

function writeRecord(
  t: { after: (fn: () => void) => void },
  options: {
    projects?: PlaybackIndex['projects'];
    viewport?: { width: number; height: number };
    configs?: Record<string, PlayedConfiguration>;
  } = {},
): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-playback-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const index: PlaybackIndex = {
    format: 'builder-playback-v2',
    sampleTimes: SAMPLE_TIMES,
    viewport: options.viewport ?? { width: 1600, height: 900 },
    all: false,
    only: null,
    skipped: {},
    projects: options.projects ?? {},
  };
  fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
  for (const [rel, data] of Object.entries(options.configs ?? {})) {
    const file = path.join(dir, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(data)));
  }
  return dir;
}

test('disjoint sample sets fail closed and exit 1', async t => {
  const configurations = [
    { code: 'A-1', options: { a: 'A' }, released: true },
    { code: 'B-1', options: { a: 'B' }, released: true },
  ];
  const before = writeRecord(t, {
    projects: { demo: { project: 'demo', configurations, sample: ['A-1'], pairs: 0, values: 2, steps: 1, distinctSteps: 1 } },
    configs: { 'demo/A-1.json.gz': { format: 'builder-playback-v2', dataset: 'demo', code: 'A-1', errors: [], steps: [step()] } },
  });
  const after = writeRecord(t, {
    projects: { demo: { project: 'demo', configurations, sample: ['B-1'], pairs: 0, values: 2, steps: 1, distinctSteps: 1 } },
    configs: { 'demo/B-1.json.gz': { format: 'builder-playback-v2', dataset: 'demo', code: 'B-1', errors: [], steps: [step()] } },
  });
  const lines: string[] = [];
  assert.equal(compare(before, after, line => lines.push(line)), true);
  assert.ok(lines.some(line => line.includes('Nothing compared')), lines.join('\n'));
  assert.equal(await main(['compare', before, after]), 1);
});

test('empty receipts fail closed and exit 1', async t => {
  const before = writeRecord(t, { projects: {} });
  const after = writeRecord(t, { projects: {} });
  const lines: string[] = [];
  assert.equal(compare(before, after, line => lines.push(line)), true);
  assert.ok(lines.some(line => line.includes('Nothing compared')), lines.join('\n'));
  assert.equal(await main(['compare', before, after]), 1);
});

test('matching non-empty page errors in before and after fail', async t => {
  const errConfig: PlayedConfiguration = {
    format: 'builder-playback-v2', dataset: 'demo', code: 'A-1', errors: ['TypeError: cannot read x'], steps: [step()],
  };
  const diffs = configurationDifferences(errConfig, errConfig);
  assert.equal(diffs.length, 1);
  assert.match(diffs[0] ?? '', /page errors present in after/);

  const project = {
    demo: { project: 'demo', configurations: [{ code: 'A-1', options: { a: 'A' }, released: true }], sample: ['A-1'], pairs: 0, values: 1, steps: 1, distinctSteps: 1 },
  };
  const before = writeRecord(t, { projects: project, configs: { 'demo/A-1.json.gz': errConfig } });
  const after = writeRecord(t, { projects: project, configs: { 'demo/A-1.json.gz': errConfig } });
  assert.equal(compare(before, after, () => {}), true);
  assert.equal(await main(['compare', before, after]), 1);
});

test('differing recorded viewports fail comparison', t => {
  const okConfig: PlayedConfiguration = {
    format: 'builder-playback-v2', dataset: 'demo', code: 'A-1', errors: [], steps: [step()],
  };
  const project = {
    demo: { project: 'demo', configurations: [{ code: 'A-1', options: { a: 'A' }, released: true }], sample: ['A-1'], pairs: 0, values: 1, steps: 1, distinctSteps: 1 },
  };
  const before = writeRecord(t, { viewport: { width: 1600, height: 900 }, projects: project, configs: { 'demo/A-1.json.gz': okConfig } });
  const after = writeRecord(t, { viewport: { width: 1280, height: 720 }, projects: project, configs: { 'demo/A-1.json.gz': okConfig } });
  const lines: string[] = [];
  assert.equal(compare(before, after, line => lines.push(line)), true);
  assert.ok(lines.some(line => line.includes('different viewports')), lines.join('\n'));
});

// The sequence gate's context reloads a changed Builder rule before it judges the next document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { BuilderContext, GATE } from '../../server/builder_contexts.ts';
import { resolvePath } from '../../server/files.ts';
import { gateReady } from '../../server/studio_sequence_gate.ts';

const ROOT = resolvePath(path.join(import.meta.dirname, '..', '..'));
let directory = '';

before(async () => {
  await gateReady();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-gate-reload-'));
});

after(() => fs.rmSync(directory, { recursive: true, force: true }));

test('a changed transitive rule reloads before the next acceptance', async () => {
  const candidate = path.join(directory, 'candidate.json');
  fs.writeFileSync(candidate, JSON.stringify({ version: 2, _rev: 0, format: 'monolith-sequence-doc-v2', dataset: '', seq: { steps: [], groups: [], timelineVersion: 1, stageOrder: [], stageTimelines: {} } }));
  const runtime = path.join(directory, 'runtime');
  for (const source of GATE.loadedFiles()) {
    const relative = path.relative(ROOT, source);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    const target = path.join(runtime, relative);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
    const stamp = fs.statSync(source);
    fs.utimesSync(target, stamp.atime, stamp.mtime);
  }
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(runtime, 'package.json'));
  const copied = new BuilderContext({
    name: 'gate-copy',
    loadLocation: { search: '', pathname: '/studio.html' },
    callLocation: { search: '', pathname: '/studio.html' },
    entries: ['scripts/validate_sequence_doc.ts'],
    root: runtime,
  });
  type Verdict = (doc: unknown) => { problems: string[]; warnings: string[] };
  const verdict = (): [string[], string[]] => {
    const answer = copied.call(() => copied.module<{ verdict: Verdict }>('scripts/validate_sequence_doc.ts').verdict(JSON.parse(fs.readFileSync(candidate, 'utf8'))));
    return [answer.problems, answer.warnings ?? []];
  };
  try {
    await copied.load();
    assert.deepEqual(verdict(), [[], []]);
    assert.equal(await copied.refresh(), false);
    // The rule module the gate actually loaded (compiled or source).
    const loaded = copied.loadedFiles().find(file => /[\\/]core[\\/]sequence-storage\.[jt]s$/.test(file));
    assert.ok(loaded, 'the gate loads the sequence storage rules');
    const rules = loaded;
    const stamp = fs.statSync(rules);
    const source = fs.readFileSync(rules, 'utf8');
    const marker = source.match(/export function sequenceDocProblems\([^)]*\)[^{]*\{/)?.[0];
    assert.ok(marker, 'the rule entry point is where the test expects it');
    fs.writeFileSync(rules, source.replace(marker, marker + '\n  return [\'changed fixture rule\'];'));
    fs.utimesSync(rules, stamp.atime, stamp.mtime);
    assert.equal(copied.stale(), true);
    assert.equal(await copied.refresh(), true);
    assert.deepEqual(verdict()[0], ['changed fixture rule']);
  } finally {
    copied.close();
  }
});

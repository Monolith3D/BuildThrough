// Work that moves the step cursor after a wait holds the project lease (Phase 10, playback/cursor):
// the Builder's incremental stage covers wait a task between captures. Each shipped function runs with its I/O boundaries controlled, like
// builder/initial-route.test.ts. The lease is the real project lease: a project loaded in place is a new
// PROJECT_STATE.DS.
// Run: node --test core/cursor-leases.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { projectLease, setProject } from './state-project.js';
import { datasetRow } from './state-doubles.support.ts';

function shipped(file: string, name: string): string {
  const source = readFileSync(new URL(file, import.meta.url), 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let found: ts.FunctionDeclaration | undefined;
  const visit = (node: ts.Node): void => {
    if (!found && ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    else ts.forEachChild(node, visit);
  };
  visit(parsed);
  assert.ok(found, file + ' owns ' + name);
  return found.getText(parsed);
}

interface Cache { thumbs: Record<string, string>; running: boolean; complete: boolean; error: string; onCover: (stage: string) => void }

test('the incremental stage covers stop and give the live step back when the project changes', async () => {
  for (const replaceAt of ['never', 'start', 'between'] as const) {
    setProject('DS', datasetRow({ seq: 'one' }));
    const calls: string[] = [], shown: string[] = [], waits: (() => void)[] = [];
    const cache: Cache = { thumbs: {}, running: true, complete: false, error: '', onCover: stage => { shown.push(stage); } };
    const capture = runInNewContext('(' + shipped('./consumer-thumbs.js', 'captureIncrementally') + ')', {
      projectLease, Error, String, console, setTimeout,
      ST: { _thumbCache: cache },
      SURFACES_STATE: { builderOn: true, builderPreview: false, configOn: false },
      nextTask: () => new Promise<void>(resolve => { waits.push(resolve); }),
      beginCapture: () => { calls.push('begin'); return { sCur: 3 }; },
      stageJobs: () => [{ g: 'a' }, { g: 'b' }],
      captureJob: (_session: unknown, job: { g: string }) => { calls.push('capture:' + job.g); return job.g + '.jpg'; },
      endCapture: (_session: unknown, movedOn = false) => { calls.push(movedOn ? 'end, moved on' : 'end'); },
      storeCovers: () => { calls.push('kept'); },
    }) as (cache: Cache) => Promise<void>;
    const done = capture(cache);
    const release = async (): Promise<void> => { for (let i = 0; i < 6; i++) await Promise.resolve(); const next = waits.shift(); if (next) next(); for (let i = 0; i < 6; i++) await Promise.resolve(); };
    if (replaceAt === 'start') setProject('DS', datasetRow({ seq: 'two' }));
    await release();
    if (replaceAt === 'between') setProject('DS', datasetRow({ seq: 'two' }));
    await release(); await release();
    await done;
    const expected = {
      never: ['begin', 'capture:a', 'capture:b', 'kept', 'end'],
      start: [],
      between: ['begin', 'capture:a', 'end, moved on'],
    }[replaceAt];
    assert.deepEqual(calls, expected, 'project replaced: ' + replaceAt);
    assert.deepEqual(shown, expected.filter(call => call.startsWith('capture:')).map(call => call.slice(8)), 'each cover is shown as soon as it is made');
    assert.equal(cache.running, false, 'the capture never stays marked running');
    assert.equal(cache.complete, replaceAt === 'never');
  }
});

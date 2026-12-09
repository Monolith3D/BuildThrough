// Findings, not refusals: synthetic checks for graph resolution and chapter walking.
//
// Run from the repository root (after the browser build): node --test tests/server/joins_findings.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveGraph, walkChapters } from '../../server/joins/api.ts';
import { emptyGraph } from '../../server/joins/model.ts';

test('a graph the engine cannot resolve is answered as a finding, not thrown', () => {
  const broken = {} as Parameters<typeof resolveGraph>[0];
  const read = resolveGraph(broken, emptyGraph('synthetic'));
  assert.ok('unresolved' in read);
  assert.equal(read.unresolved.code, 'GRAPH_UNRESOLVED');
  assert.match(read.unresolved.message, /^the graph cannot be resolved: /);
});

test('graph chapters mark the last named chapter, and a branch in no chapter after it as unnamed', () => {
  const walk = ['frame', 'cover', 'belt_lower', 'belt_upper'];
  const chapterOf = new Map([['frame', 'Frame'], ['cover', 'Finish covers']]);
  assert.deepEqual(walkChapters({ walk, chapterOf, chainStart: new Map() }), [
    { chapter: 'Frame', joins: 1 }, { chapter: 'Finish covers', last: true, joins: 1 },
    { chapter: null, branch: 'belt_lower', unnamed: true, joins: 1 }, { chapter: null, branch: 'belt_upper', unnamed: true, joins: 1 },
  ]);
});

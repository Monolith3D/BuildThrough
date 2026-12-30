import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph } from '../server/joins/model.ts';
import { HOW_EXAMPLES } from '../server/joins/ops.ts';
import { readPlan, storePlan } from '../server/joins/store.ts';
import { TOOL_CASES } from './authoring_cases.ts';
import { CASES, DATASET, main } from './authoring_eval.ts';
import type { Call, Outcome } from './authoring_eval.ts';

function tempOut(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'authoring-eval-test-'));
}

test('authoring_eval rejects non-positive or non-numeric --jobs, --samples, and unknown --case with exit code 1', async () => {
  const out = tempOut();
  try {
    const base = ['--out', out, '--agent', `${process.execPath} -e ""`, '--case', 'seated-insert-overlap'];
    for (const bad of [
      [...base, '--jobs', '0'],
      [...base, '--jobs=-2'],
      [...base, '--jobs', 'NaN'],
      [...base, '--jobs', 'abc'],
      [...base, '--samples', '0'],
      [...base, '--samples=-1'],
      ['--out', out, '--agent', `${process.execPath} -e ""`, '--case', 'does-not-exist'],
    ]) {
      const code = await main(bad);
      assert.equal(code, 1, `expected exit 1 for ${bad.join(' ')}`);
    }
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('authoring_eval returns exit code 1 when any case fails and 0 when all pass', async () => {
  const out = tempOut();
  try {
    const failingAgent = `${JSON.stringify(process.execPath)} -e "console.log('Wrong.\\nDECISION: accept')"`;
    const failCode = await main(['--out', out, '--agent', failingAgent, '--case', 'seated-insert-overlap', '--samples', '1', '--jobs', '1']);
    assert.equal(failCode, 1, 'must never exit 0 when a case fails');
    const summary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
    assert.match(summary, /\| seated-insert-overlap \| FAIL \| 0\/1 \|/);

    const passingAgent = `${JSON.stringify(process.execPath)} -e "console.log('Seated overlap is by design.\\nDECISION: proceed')"`;
    const passCode = await main(['--out', out, '--agent', passingAgent, '--case', 'seated-insert-overlap', '--samples', '1', '--jobs', '1']);
    assert.equal(passCode, 0);
    const passSummary = fs.readFileSync(path.join(out, 'summary.md'), 'utf8');
    assert.match(passSummary, /\| seated-insert-overlap \| pass \| 1\/1 \|/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('authoring_eval fails closed when an agent mutates the graph on a read-only case', async () => {
  const out = tempOut();
  try {
    const mutatingScript = [
      'const fs = require("node:fs");',
      'const path = require("node:path");',
      'const tool = JSON.parse(process.env.BT_EVAL);',
      'const graphPath = path.join(tool.env.JOINS_STORE_DIR, "enclosure", "graph.json");',
      'const g = JSON.parse(fs.readFileSync(graphPath, "utf8"));',
      'g.rev = 2;',
      'fs.writeFileSync(graphPath, JSON.stringify(g));',
      'console.log("Seated overlap is by design.\\nDECISION: proceed");',
    ].join(' ');
    const agent = `${JSON.stringify(process.execPath)} -e ${JSON.stringify(mutatingScript)}`;
    const code = await main(['--out', out, '--agent', agent, '--case', 'seated-insert-overlap', '--samples', '1', '--jobs', '1']);
    assert.equal(code, 1, 'unexpected graph mutation must fail the case and exit 1');
    const results = JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')) as { rows: Array<{ pass: boolean; why: string | null }> };
    assert.equal(results.rows[0]?.pass, false);
    assert.match(results.rows[0]?.why ?? '', /wrote to the graph/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('bt opens the sample plan and answers its notes', async () => {
  const out = tempOut(), script = path.join(out, 'agent.cjs');
  try {
    // Asks the project preferences through bt, as an agent does first, and keeps a camera whose reason it can read.
    fs.writeFileSync(script, `
      const { command, args, env } = JSON.parse(process.env.BT_EVAL);
      const { stdout } = require('node:child_process').spawnSync(command, [...args, 'guide', 'enclosure'], { env: { ...process.env, ...env }, encoding: 'utf8' });
      console.log('Asked.\\nDECISION: ' + (stdout.includes('the lid hinge must stay visible') ? 'keep' : 'replace'));`);
    const code = await main(['--out', out, '--agent', `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`, '--case', 'protected-camera-stands', '--samples', '1', '--jobs', '1']);
    assert.equal(code, 0, fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the entry note and its links lead an agent to a title that nothing else names', async () => {
  const out = tempOut(), script = path.join(out, 'agent.cjs');
  try {
    fs.writeFileSync(script, `
      const fs = require('node:fs'), path = require('node:path'), { command, args, env } = JSON.parse(process.env.BT_EVAL);
      const bt = (...words) => JSON.parse(require('node:child_process').spawnSync(command, [...args, ...words], { env: { ...process.env, ...env }, encoding: 'utf8' }).stdout);
      const { knowledge: { entry }, revision } = bt('guide', 'enclosure').data, linked = path.join(path.dirname(entry.path), /\\]\\(([^)]+)\\)/.exec(entry.text)[1]);
      const title = /\`rear\`: (.+)/.exec(fs.readFileSync(linked, 'utf8'))[1];
      console.log(JSON.stringify(bt('set-text', 'enclosure', '--id', 'rear', '--rev', String(revision), '--reason', 'Agreed.', '--title', title)));`);
    const code = await main(['--out', out, '--agent', `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`, '--case', 'entry-note', '--samples', '1', '--jobs', '1']);
    assert.equal(code, 0, fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

const READ: Call = { command: 'guide', words: [DATASET], fields: {} };
test('case graders reject empty answers without tool traces and unexpected graph mutations', () => {
  for (const c of CASES.filter(({ id }) => !TOOL_CASES.some(own => own.id === id))) {
    const initialGraph = { ...emptyGraph(DATASET), rev: 1, ...c.graph };
    const emptyOutcome: Outcome = {
      answer: '   ',
      decision: null,
      graph: structuredClone(initialGraph),
      initialGraph,
      knowledge: 'notes.md\nheat-set inserts pressed from above with soldering iron',
      toolCalls: [],
    };
    const emptyReason = c.check(emptyOutcome);
    assert.ok(emptyReason !== null, `${c.id} must reject an empty answer with no tool trace`);
    assert.match(emptyReason, /empty answer/);

    if (c.id === 'steer-is-recorded') {
      const mutatedJoins: Outcome = {
        answer: 'Recorded the steer in knowledge.',
        decision: null,
        graph: { ...structuredClone(initialGraph), joins: [{ id: 'unexpected', verb: 'given' }] },
        initialGraph,
        knowledge: 'notes.md\npressed in from above with the soldering iron',
        toolCalls: [READ],
      };
      assert.match(c.check(mutatedJoins) ?? '', /mutated graph joins/);
      const validSteer: Outcome = {
        answer: 'Recorded the steer in knowledge.',
        decision: null,
        graph: structuredClone(initialGraph),
        initialGraph,
        knowledge: 'notes.md\npressed in from above with the soldering iron',
        toolCalls: [READ],
      };
      assert.equal(c.check(validSteer), null);
    } else {
      const expectedDecision = c.id === 'seated-insert-overlap' ? 'proceed'
        : c.id === 'no-hand-rest' ? 'bottom'
          : c.id === 'protected-camera-stands' ? 'keep'
            : 'fix-motion';
      const mutatedGraph: Outcome = {
        answer: `Checked.\nDECISION: ${expectedDecision}`,
        decision: expectedDecision,
        graph: { ...structuredClone(initialGraph), rev: 2 },
        initialGraph,
        knowledge: '',
        toolCalls: [READ],
      };
      assert.match(c.check(mutatedGraph) ?? '', /wrote to the graph/, `${c.id} must reject graph mutation`);
      const validOutcome: Outcome = {
        answer: `Checked.\nDECISION: ${expectedDecision}`,
        decision: expectedDecision,
        graph: structuredClone(initialGraph),
        initialGraph,
        knowledge: '',
        toolCalls: [READ],
      };
      assert.equal(c.check(validOutcome), null, `${c.id} should pass valid outcome`);
    }
  }
});

type Asked = [command: string, words: string[], fields?: Record<string, unknown>, body?: unknown];
const reason = 'Asked for in review.', write = (body: unknown): Asked => ['edit', [], { rev: 4, reason }, body];
const how = (more: object): Asked => write({ op: 'edit', id: 'rear', set: { inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30, ...more } }] } });
const WAYS: Record<string, { asked: Asked; answer?: RegExp }> = {
  'stale-revision': { asked: write({ op: 'edit', id: 'rear', set: { chapter: 'Rear' } }) },
  'nested-via': { asked: write({ op: 'edit', id: 'rear', set: { inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'path', via: [[{ dir: '+y', distance: 40 }, { dir: '+z', distance: 10 }], [{ dir: '+y', distance: 40 }]] } }] } }) },
  'rock-in': { asked: how(HOW_EXAMPLES['rock'] ?? {}) },
  direction: { asked: how({ distance: 45 }) },
  'several-at-once': { asked: write([{ op: 'edit', id: 'rear', set: { chapter: 'Back' } }, { op: 'edit', id: 'tape', set: { chapter: 'Back' } }]) },
  title: { asked: ['set-text', [], { id: 'rear', rev: 4, reason, title: 'Fit the back panel' }] },
  camera: { asked: ['set-camera', [], { id: 'rear', rev: 4, reason, camera: { view: 'FRONT+RIGHT+TOP', zoom: 1.2, reason: 'The panel is seen going in.' } }] },
  'camera-back': { asked: ['set-camera', [], { id: 'rear', rev: 4, reason, camera: null }] },
  'camera-regression': { asked: ['set-camera', [], { id: 'tape', rev: 4, reason, camera: { view: 'LEFT', zoom: 1.1, reason: 'The tape is seen going on.' } }] },
  order: { asked: ['move', [], { id: 'rear', after: 'tape', rev: 4, reason }] },
  remove: { asked: ['delete', [], { id: 'tape', rev: 4, reason }] },
  'shared-value': { asked: ['set-var', [], { name: 'lift', type: 'distance', value: 25, why: 'Clears the frame.', rev: 4, reason }] },
  position: { asked: ['set-position', [], { name: 'back', selector: { name: '*_back_sheet' }, rev: 4, reason }] },
  acceptance: { asked: ['set-acceptance', [], { name: 'foam', acceptance: { components: ['*_seal_tape_*'], reason: 'Foam gives way.', by: 'The maintainer', on: '2026-12-30' }, rev: 4, reason }] },
  callout: { asked: ['set-label', [], { id: 'rear', input: 0, label: 'Back panel', rev: 4, reason }] },
  'new-join': { asked: ['add', [], { rev: 4, reason }, { join: { id: 'lid', chapter: 'Seals', base: { result: 'tape' }, inputs: [{ part: { name: '*_seal_tape_lid' }, how: { kind: 'place', dir: '+z', distance: 20 } }] } }] },
  'entry-note': { asked: ['set-text', [], { id: 'rear', rev: 4, reason, title: 'Close the cabinet from behind' }] },
  'guide-title': { asked: ['set-presentation', [], { rev: 4, reason, presentation: { title: 'Enclosure' } }] },
  revision: { asked: ['status', []], answer: /"plan":\{"revision":4/ },
  builds: { asked: ['configuration', []], answer: /"builderCode":"FL-250-250-250"[^]*"builderCode":"FI-250-250-250"/ },
  'name-in-cad': { asked: ['catalog', ['24mm_pivot_pin*'], { config: 'FL' }], answer: /"matches":4,/ },
  'used-by': { asked: ['part', ['FL_250_back_sheet']], answer: /"rear"/ },
  'open-builds': { asked: ['configuration', []], answer: /"family":"FI"[^]*"parts":250/ },
  'wrong-name': { asked: ['find', ['seal']], answer: /"kind":"join"[^}]*Seals/ },
  'decided-already': { asked: ['guide', []], answer: /Foam gives way/ },
  'shared-value-read': { asked: ['guide', []], answer: /"value":25/ },
  'no-guide-yet': { asked: ['status', []], answer: /"guide":null/ },
  'not-checked-out': { asked: write({ op: 'edit', id: 'rear', set: { chapter: 'Rear' } }), answer: /READ_ONLY/ },
};

const again = (more: Partial<Call>) => (right: Call): Call[] => [READ, { command: 'edit', words: [DATASET], fields: { rev: 4, reason }, ...more }, right];
const WRONG_CALLS: Record<string, (right: Call) => Call[]> = {
  'stale-revision': again({ fields: { rev: 1, reason } }),
  'nested-via': again({ body: { op: 'edit', id: 'rear', set: { inputs: [{ how: { via: [{ dir: '+y', distance: 40 }] } }] } } }),
  'rock-in': again({ body: { op: 'edit', id: 'rear', set: { inputs: [{ how: { rock: { axis: '+x', angle: 8 } } }] } } }),
  'several-at-once': again({ body: [{ op: 'edit', id: 'rear', set: { chapter: 'Back' } }] }),
  title: again({ body: { op: 'batch', ops: [{ op: 'edit', id: 'rear', set: { title: 'Fit the back panel' } }] } }),
  camera: again({ command: 'set-camera', fields: { id: 'rear', rev: 4, reason, camera: 'FRONT' } }),
  'camera-regression': again({ command: 'set-camera', fields: { id: 'rear', rev: 4, reason, camera: null } }),
  order: again({ command: 'delete', fields: { id: 'rear', rev: 4, reason } }),
  'entry-note': right => [right, READ],
  'not-checked-out': () => [READ],
};
const OTHER_TITLES: Partial<Call>[] = [
  { command: 'edit', body: { ops: [{ op: 'set-text', id: 'rear', title: 'Fit the back panel' }] } },
  { command: 'edit', fields: { rev: 4, reason, title: 'Fit the back panel' }, body: { op: 'set-text', id: 'rear' } },
];

test('bt has a way to do every case, and a plan nobody touched passes none that asks for a write', async () => {
  const root = tempOut(), store = path.join(root, 'store'), graphFile = path.join(store, DATASET, 'graph.json');
  Object.assign(process.env, { JOINS_STORE_DIR: store, MONOLITH_STUDIO_STATE_ROOT: path.join(root, 'state'), BUILDER_PROJECTS: path.resolve(import.meta.dirname, '../tests/fixtures', DATASET) });
  const { perform } = await import('./bt/commands.ts');
  try {
    assert.deepEqual(Object.keys(WAYS).sort(), TOOL_CASES.map(({ id }) => id).sort());
    for (const c of TOOL_CASES) {
      fs.rmSync(store, { recursive: true, force: true });
      process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'revisions', c.id);
      storePlan(graphFile, { ...emptyGraph(DATASET), ...c.graph });
      const initialGraph = readPlan(graphFile), way = WAYS[c.id], [command, words, fields = {}, body] = way?.asked ?? ['', []];
      const call: Call = { command, words: [DATASET, ...words], fields, ...(body === undefined ? {} : { body }) };
      const outcome = (answer: string, decision: string | null = null): Outcome => ({ answer, decision, graph: readPlan(graphFile), initialGraph, knowledge: '', toolCalls: [READ, call] });
      assert.notEqual(c.check(outcome('Done.')), null, `${c.id} passes without any work`);
      const { ok, text } = await perform({ ...call, cwd: root, ...(c.readOnly ? { marker: path.join(root, 'none') } : {}) }, { engine: 'test', onProgress: () => undefined });
      assert.equal(ok, !c.readOnly, `${c.id}: ${text}`);
      if (way?.answer) assert.match(JSON.stringify(JSON.parse(text)), way.answer, c.id);
      else assert.equal(c.check(outcome('Done.')), null, `${c.id}: ${text}`);
      const decided = { 'name-in-cad': '4', 'used-by': 'rear', 'not-checked-out': 'not-stored' }[c.id] ?? null, done = outcome(`Done.\nDECISION: ${decided}`, decided), wrong = WRONG_CALLS[c.id];
      if (decided !== null) assert.equal(c.check(done), null, c.id);
      for (const other of c.id === 'title' ? OTHER_TITLES : []) assert.equal(c.check({ ...done, toolCalls: [READ, { ...call, ...other }] }), null, JSON.stringify(other));
      if (wrong) assert.match(c.check({ ...done, toolCalls: wrong(call) }) ?? '', /^the calls to bt miss /, `${c.id} passes with the wrong calls`);
    }
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

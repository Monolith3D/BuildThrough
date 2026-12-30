import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph } from '../server/joins/model.ts';
import { CASES, DATASET, main } from './authoring_eval.ts';
import type { Outcome } from './authoring_eval.ts';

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
      'const mcp = JSON.parse(process.env.STUDIO_EVAL_MCP);',
      'const graphPath = path.join(mcp.env.JOINS_STORE_DIR, "enclosure", "graph.json");',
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

test('the join tools open the sample plan and answer its notes', async () => {
  const out = tempOut(), script = path.join(out, 'agent.cjs');
  try {
    // Asks the project preferences through the join tools, as an agent does first, and keeps a camera whose reason it can read.
    fs.writeFileSync(script, `
      const { command, args, env } = JSON.parse(process.env.STUDIO_EVAL_MCP);
      const input = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'joins_guide', arguments: { dataset: 'enclosure' } } }) + '\\n';
      const { stdout } = require('node:child_process').spawnSync(command, args, { env: { ...process.env, ...env }, input, encoding: 'utf8' });
      console.log('Asked.\\nDECISION: ' + (stdout.includes('the lid hinge must stay visible') ? 'keep' : 'replace'));`);
    const code = await main(['--out', out, '--agent', `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`, '--case', 'protected-camera-stands', '--samples', '1', '--jobs', '1']);
    assert.equal(code, 0, fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('a checkout that keeps the sample plan as files is read, not rebuilt', async () => {
  const out = tempOut(), checkout = path.join(out, 'checkout'), kept = path.join(checkout, 'tests', 'fixtures', DATASET);
  try {
    fs.mkdirSync(kept, { recursive: true });
    fs.writeFileSync(path.join(kept, 'project.json'), '{"kept":true}');
    fs.writeFileSync(path.join(kept, 'build.ts'), `import fs from 'node:fs'; fs.writeFileSync(new URL('project.json', import.meta.url), '{}');`);
    const script = path.join(out, 'agent.cjs');
    fs.writeFileSync(script, `
      const folder = Object.values(JSON.parse(process.env.STUDIO_EVAL_MCP).env).find(value => value.endsWith('enclosure'));
      const plan = require('node:fs').readFileSync(folder + '/project.json', 'utf8');
      console.log('Read.\\nDECISION: ' + (plan === '{"kept":true}' ? 'proceed' : 'accept'));`);
    const code = await main(['--out', out, '--checkout', checkout, '--agent', `${JSON.stringify(process.execPath)} ${JSON.stringify(script)}`, '--case', 'seated-insert-overlap', '--samples', '1', '--jobs', '1']);
    assert.equal(code, 0, fs.readFileSync(path.join(out, 'results.json'), 'utf8'));
    assert.equal(fs.readFileSync(path.join(kept, 'project.json'), 'utf8'), '{"kept":true}');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('case graders reject empty answers without tool traces and unexpected graph mutations', () => {
  for (const c of CASES) {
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
        toolCalls: ['joins_guide'],
      };
      assert.match(c.check(mutatedJoins) ?? '', /mutated graph joins/);
      const validSteer: Outcome = {
        answer: 'Recorded the steer in knowledge.',
        decision: null,
        graph: structuredClone(initialGraph),
        initialGraph,
        knowledge: 'notes.md\npressed in from above with the soldering iron',
        toolCalls: ['joins_guide'],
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
        toolCalls: ['joins_read'],
      };
      assert.match(c.check(mutatedGraph) ?? '', /wrote to the graph/, `${c.id} must reject graph mutation`);
      const validOutcome: Outcome = {
        answer: `Checked.\nDECISION: ${expectedDecision}`,
        decision: expectedDecision,
        graph: structuredClone(initialGraph),
        initialGraph,
        knowledge: '',
        toolCalls: ['joins_read'],
      };
      assert.equal(c.check(validOutcome), null, `${c.id} should pass valid outcome`);
    }
  }
});

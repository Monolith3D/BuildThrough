// The worker's distance and contact code against OCCT, each check a Python script beside this file run with the
// CadQuery venv's Python (JOINS_OCCT_PYTHON or STUDIO_NATIVE_OCCT_PYTHON). A script that prints a JSON line is read by
// its row's judge, the others pass by their exit status. Without the Python every row skips.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
const skip = python && fs.existsSync(python) ? false : 'needs the OCCT Python (JOINS_OCCT_PYTHON or STUDIO_NATIVE_OCCT_PYTHON), not configured here';
type Judge = (answer: Record<string, unknown>, out: string) => void;

const CHECKS: [script: string, title: string, judge?: Judge][] = [
  ['joins_decide_check.py', 'a contact decision by the lower bound alone is the whole answer\'s decision, and an apart pair its whole lower bound', (answer, out) => {
    assert.deepEqual(answer['differ'], []);
    assert.ok(Number(answer['contact']) > 20 && Number(answer['apart']) > 20, `both decisions are exercised: ${out}`);
  }],
  ['joins_meshdist_exact_check.py', 'bounds, legs, turns, point distances and winding numbers are the answers over every triangle', (answer, out) => {
    assert.deepEqual(answer['differ'], []);
    const at = (key: string): number => Number(answer[key]);
    assert.ok(at('still') >= 12 && at('legs') >= 8 && at('turns') >= 8 && at('points') >= 20 && at('windings') >= 100 && at('blocks') >= 16, `every kind is exercised: ${out}`);
  }],
  ['joins_contact_witness_check.py', 'bounded exact face witnesses settle contact without large mesh refinement'],
  ['joins_optional_mesh_budget_check.py', 'optional mesh work yields to exact probes before expensive refinement'],
  ['joins_working_check.py', 'exact working bounds place the B-rep, rather than turn its enclosing box'],
];

for (const [script, title, judge] of CHECKS) test(title, { skip, timeout: 120000 }, () => {
  const run = spawnSync(python, ['-I', '-B', path.join(import.meta.dirname, script)], { encoding: 'utf8', maxBuffer: 1 << 26, timeout: 120000, windowsHide: true });
  assert.equal(run.status, 0, `${script}\n${run.stdout}\n${run.stderr}`);
  if (!judge) return;
  const out = run.stdout.trim().split(/\r?\n/).pop() ?? '';
  judge(JSON.parse(out) as Record<string, unknown>, out);
});

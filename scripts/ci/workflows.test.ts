// Every workflow of this repository runs on GitHub's own runners. A public repository whose workflow ran on a
// self-hosted runner would let a stranger's pull request run code on the machine that hosts it, so a job names one
// GitHub-hosted image as a plain label: no `self-hosted`, no runner group, no label list and no expression that could
// pick one. The pull request trigger names the trunk the scripts compare with (scripts/script_utils.ts). The checks job runs
// this file: node --test 'scripts/ci/*.test.ts'
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { TRUNK } from '../script_utils.ts';

const WORKFLOWS = new URL('../../.github/workflows/', import.meta.url);
// A GitHub-hosted image label: ubuntu-24.04, windows-2025, macos-15, ubuntu-latest, ubuntu-24.04-arm.
const HOSTED = /^(?:ubuntu|windows|macos)-[0-9a-z.]+(?:-arm)?$/;

/** Each job of a workflow and the runner it names: the `runs-on` value, '' when it names none on its line, or null for a
 * job that calls a reusable workflow of this repository instead (that file is checked on its own). */
function jobRunners(text: string): Map<string, string | null> {
  const lines = text.split('\n');
  const start = lines.findIndex(line => /^jobs:\s*(?:#.*)?$/.test(line));
  const jobs = new Map<string, string | null>();
  if (start < 0) return jobs;
  let job = '', jobIndent = -1, keyIndent = -1;
  for (const line of lines.slice(start + 1)) {
    if (!line.trim() || line.trimStart().startsWith('#')) continue;
    const depth = line.length - line.trimStart().length;
    if (depth === 0) break;
    if (jobIndent < 0) jobIndent = depth;
    const key = /^\s*([\w-]+):\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (depth === jobIndent) {
      job = key?.[1] ?? line.trim();
      jobs.set(job, '');
      keyIndent = -1;
      continue;
    }
    // A job's own keys sit one level in. Deeper lines (steps, a matrix) are not the job's runner.
    if (keyIndent < 0) keyIndent = depth;
    if (!key || depth !== keyIndent) continue;
    const value = (key[2] ?? '').replace(/^(['"])(.*)\1$/, '$2');
    if (key[1] === 'runs-on') jobs.set(job, value);
    if (key[1] === 'uses' && /^\.\/\.github\/workflows\/[\w.-]+\.ya?ml$/.test(value) && jobs.get(job) === '') jobs.set(job, null);
  }
  return jobs;
}

/** Why a workflow's jobs may not run as they are written, one line per job. */
function runnerFindings(file: string, text: string): string[] {
  const jobs = jobRunners(text);
  if (!jobs.size) return [`${file}: no jobs found`];
  return [...jobs].filter(([, runner]) => runner !== null && !HOSTED.test(runner))
    .map(([job, runner]) => `${file}: job ${job} runs on ${runner || 'a runner not named on its line'}, not one GitHub-hosted image`);
}

const workflows = (): [string, string][] => fs.readdirSync(WORKFLOWS).filter(name => /\.ya?ml$/.test(name)).sort()
  .map(name => [name, fs.readFileSync(new URL(name, WORKFLOWS), 'utf8')]);

test('every job of every workflow runs on a GitHub-hosted runner', () => {
  const files = workflows();
  assert.ok(files.length, 'no workflow found');
  assert.deepEqual(files.flatMap(([name, text]) => runnerFindings(name, text)), []);
});

test('a self-hosted runner, a runner group, a label list or an expression is refused', () => {
  const workflow = (runsOn: string): string => `on: push\njobs:\n  a:\n    runs-on: ubuntu-24.04\n  b:\n    runs-on:${runsOn}\n    steps:\n      - run: echo\n`;
  assert.deepEqual(runnerFindings('w.yml', workflow(' windows-2025')), []);
  for (const runsOn of [' self-hosted', ' [self-hosted, linux]', ' [ubuntu-24.04]', '\n      group: build', '\n      - self-hosted', ' ${{ matrix.os }}', ' build-box']) {
    assert.equal(runnerFindings('w.yml', workflow(runsOn)).length, 1, runsOn);
  }
  assert.equal(runnerFindings('w.yml', 'on: push\njobs:\n  a:\n    steps:\n      - run: echo\n').length, 1, 'a job that names no runner');
  assert.deepEqual(runnerFindings('w.yml', 'on: push\njobs:\n  a:\n    uses: ./.github/workflows/other.yml\n'), [], 'a reusable workflow of this repository');
  assert.equal(runnerFindings('w.yml', 'on: push\njobs:\n  a:\n    uses: someone/else/.github/workflows/x.yml@v1\n').length, 1, 'one of another repository');
});

test('pull requests into the trunk start the checks', () => {
  const text = fs.readFileSync(new URL('checks.yml', WORKFLOWS), 'utf8');
  const trigger = /^ {2}pull_request:\n((?: {4}.*\n)+)/m.exec(text)?.[1] ?? '';
  assert.deepEqual(/^ {4}branches: \[(.*)\]$/m.exec(trigger)?.[1]?.split(',').map(branch => branch.trim()), [TRUNK]);
});

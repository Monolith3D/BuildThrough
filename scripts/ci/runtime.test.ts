import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { gitText } from '../script_utils.ts'
import { baseline, check, compare, operations, readBaseline, rounds, type Samples } from './runtime.ts'

const raw = fs.readFileSync(baseline, 'utf8')
const reference = readBaseline(raw)
function runAt(factor: number) {
  const samples: Samples = { compile: [], load: [], write: [], package: [], open: [], page: [], choice: [] }
  for (const op of operations) samples[op] = rounds.map(() => reference[op] * factor)
  return samples
}

test('two scheduling spikes cannot fail a run and a sustained slowdown fails each operation', () => {
  for (const op of operations) {
    const samples = runAt(1)
    samples[op].splice(0, 2, 100000, 100000)
    assert.ok(compare(samples, reference).passed)
    samples[op][2] = reference[op] * 2
    const result = compare(samples, reference)
    assert.equal(result.passed, false)
    assert.deepEqual(result.rows.filter(row => !row.passed).map(row => row.operation), [op])
  }
})

test('incomplete or invalid runs and malformed baselines cannot pass', () => {
  for (const bad of [0, -1, NaN, Infinity]) assert.throws(() => compare(runAt(bad), reference))
  const partial = runAt(1)
  partial.load.pop()
  assert.throws(() => compare(partial, reference))
  assert.throws(() => readBaseline('{}'))
  assert.throws(() => readBaseline(JSON.stringify({ ...reference, load: -1 })))
})

test('a failed run changes nothing and lowering never follows a slower or marginal result', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'timings-'))
  try {
    const file = pathToFileURL(path.join(dir, 'reference.json'))
    fs.writeFileSync(file, raw)
    const samples = runAt(0.75)
    samples.load = runAt(2).load
    assert.equal(check(samples, true, file), false)
    assert.equal(fs.readFileSync(file, 'utf8'), raw)
    samples.load = runAt(1.1).load
    samples.page = runAt(0.99).page
    assert.ok(check(samples, false, file))
    assert.equal(fs.readFileSync(file, 'utf8'), raw)
    assert.ok(check(samples, true, file))
    const lowered = readBaseline(fs.readFileSync(file, 'utf8'))
    assert.equal(lowered.load, reference.load)
    assert.equal(lowered.page, reference.page)
    assert.equal(lowered.compile, Math.ceil(reference.compile * 0.75))
  } finally {
    fs.rmSync(dir, { recursive: true })
  }
})

test('a pull request cannot raise a committed runtime baseline', () => {
  if (process.env['GITHUB_EVENT_NAME'] !== 'pull_request') return
  const event = JSON.parse(fs.readFileSync(process.env['GITHUB_EVENT_PATH'] ?? '', 'utf8')) as {
    pull_request: { base: { sha: string } }
  }
  const base = event.pull_request.base.sha
  const file = 'scripts/runtime-baseline.json'
  if (!gitText(['ls-tree', '--name-only', base, '--', file]).trim()) return
  const previous = readBaseline(gitText(['show', base + ':' + file]))
  for (const key of operations) assert.ok(reference[key] <= previous[key], key + ' baseline increased')
})

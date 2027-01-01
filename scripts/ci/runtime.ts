import assert from 'node:assert/strict'
import fs from 'node:fs'

export const operations = ['compile', 'load', 'write', 'package', 'open', 'page', 'choice'] as const
type Operation = typeof operations[number]
export type Samples = Record<Operation, number[]>
type Baseline = Record<Operation, number>
export const baseline = new URL('../runtime-baseline.json', import.meta.url)
export const rounds = [1, 2, 3, 4, 5]

export function readBaseline(raw: string): Baseline {
  const values = JSON.parse(raw) as Baseline
  assert.deepEqual(Object.keys(values).sort(), [...operations].sort())
  for (const key of operations) assert.ok(Number.isSafeInteger(values[key]) && values[key] > 0, key)
  return values
}

export function compare(samples: Samples, reference: Baseline) {
  const next = { ...reference }
  const rows = operations.map(operation => {
    const values = samples[operation]
    assert.equal(values.length, rounds.length, operation)
    assert.ok(values.every(ms => Number.isFinite(ms) && ms > 0), operation)
    const median = [...values].sort((a, b) => a - b)[2]
    assert.ok(median !== undefined)
    const previous = reference[operation]
    const limit = previous * (['open', 'page', 'choice'].includes(operation) ? 1.75 : 1.5)
    if (median <= previous * 0.9) next[operation] = Math.ceil(median)
    return { operation, previous, median, limit, passed: median <= limit }
  })
  return { rows, next, passed: rows.every(row => row.passed) }
}

export function check(samples: Samples, lower: boolean, file = baseline): boolean {
  const previous = readBaseline(fs.readFileSync(file, 'utf8'))
  const { rows, next, passed } = compare(samples, previous)
  console.table(rows)
  if (passed && operations.some(key => previous[key] !== next[key])) {
    if (lower) fs.writeFileSync(file, JSON.stringify(next, null, 2) + '\n')
    else console.log('Faster medians in CPU ms. Confirm on a second run with --lower', next)
  }
  return passed
}

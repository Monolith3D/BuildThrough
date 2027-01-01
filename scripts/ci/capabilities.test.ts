import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'
import { jsTestFiles } from '../affected.ts'
import { gitText } from '../script_utils.ts'
import { COMMANDS } from '../bt/surface.ts'
import { OP_SPECS } from '../../server/joins/ops.ts'

const root = path.resolve(import.meta.dirname, '../..')
const file = 'docs/capabilities.tsv'

function disabled(property: ts.ObjectLiteralElementLike): boolean {
  if (!ts.isPropertyAssignment(property)) return false
  const name = property.name
  if (!ts.isIdentifier(name) && !ts.isStringLiteralLike(name)) return false
  if (name.text !== 'skip' && name.text !== 'todo') return false
  const value = property.initializer
  return value.kind === ts.SyntaxKind.TrueKeyword || (ts.isStringLiteralLike(value) && value.text.length > 0)
}

function cases(source: string): Set<string> {
  const names = new Set<string>()
  for (const statement of ts.createSourceFile('proof.ts', source, ts.ScriptTarget.Latest).statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue
    const { expression, arguments: args } = statement.expression
    if (!ts.isIdentifier(expression) || expression.text !== 'test' || !args[0] || !ts.isStringLiteral(args[0])) continue
    if (args[1] && ts.isObjectLiteralExpression(args[1]) && args[1].properties.some(disabled)) continue
    const body = args.at(-1)
    if (body && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))) names.add(args[0].text)
  }
  return names
}

function inventory(doc: string, prove?: (file: string, name: string) => void) {
  const rows = new Map<string, boolean>()
  const commands = new Set<string>()
  for (const line of doc.trimEnd().split('\n').slice(1)) {
    const cells = line.split('\t').map(s => s.trim())
    const [where, action, usage, source, proof] = cells
    assert.ok(cells.length === 5 && where && action && usage && source && proof, line)
    assert.match(usage, /^(Used|Unused|Unknown)$/)
    const key = where + ' / ' + action
    assert.ok(!rows.has(key), 'Repeated capability ' + key)
    if (where.startsWith('bt ')) {
      const command = where.slice(3)
      assert.match(command, /^[a-z][a-z-]*$/)
      assert.ok(!commands.has(command), 'Repeated command ' + command)
      commands.add(command)
    }
    const proven = source !== 'Unproven'
    if (proven) prove?.(source, proof)
    rows.set(key, proven)
  }
  assert.ok(rows.size, 'Missing capability table')
  return { rows, commands }
}

function losses(before: string, after: string) {
  const { rows } = inventory(after)
  return [...inventory(before).rows].filter(([key, proven]) => !rows.has(key) || (proven && !rows.get(key))).map(([key]) => key)
}

test('every capability names a runnable test case or a gap, and every bt command has a place', () => {
  const files = new Set(jsTestFiles(root))
  const names = new Map<string, Set<string>>()
  const doc = fs.readFileSync(path.join(root, file), 'utf8')
  const { commands } = inventory(doc, (source, name) => {
    assert.ok(files.has(source), 'Outside the test suite ' + source)
    if (!names.has(source)) names.set(source, cases(fs.readFileSync(path.join(root, source), 'utf8')))
    assert.ok(names.get(source)?.has(name), source + ' lost ' + name)
  })
  assert.deepEqual(commands, new Set([...Object.keys(COMMANDS), ...Object.keys(OP_SPECS)]))
})

test('retiring a capability or its proof requires a label from a maintainer', () => {
  if (process.env['GITHUB_EVENT_NAME'] !== 'pull_request') return
  const event = JSON.parse(fs.readFileSync(process.env['GITHUB_EVENT_PATH'] ?? '', 'utf8')) as {
    pull_request: { base: { sha: string }, labels: { name: string }[] }
  }
  const { base, labels } = event.pull_request
  const git = (...args: string[]) => gitText(args, { cwd: root })
  if (!git('ls-tree', '--name-only', base.sha, '--', file).trim()) return
  const removed = losses(git('show', base.sha + ':' + file), fs.readFileSync(path.join(root, file), 'utf8'))
  if (removed.length) {
    console.log('Removed capabilities or proofs', removed)
    assert.ok(labels.some(label => label.name === 'capability-removal-approved'), removed.join('\n'))
  }
})

test('renaming a proof is allowed, losing a proof or an unused feature is visible', () => {
  const first = 'Guide\tPlay\tUsed\tcore/guide.test.ts\tplays'
  const other = 'Guide\tReset\tUnused\tUnproven\tneeds test'
  const before = ['header', first, other].join('\n')
  assert.deepEqual(losses(before, before.replace('plays', 'playback')), [])
  assert.deepEqual(losses(before, before.replace(other, '')), ['Guide / Reset'])
  assert.deepEqual(losses(before, before.replace('core/guide.test.ts', 'Unproven')), ['Guide / Play'])
  assert.throws(() => inventory(before.replace('Unused', 'Retired')))
})

test('literal skip and todo reasons disable a proof while false keeps it runnable', () => {
  const example = [
    "test('live', {todo: false, skip: false}, () => {})",
    "test('skip reason', {skip: 'broken'}, () => {})",
    "test('todo reason', {'todo': 'pending'}, () => {})",
    "test('template', {skip: `not ready`}, () => {})",
    "test('todo', {todo: true}, () => {})",
    "test('skip', {skip: true}, () => {})",
    "test.skip('off', () => {})",
    "// test('gone', () => {})",
  ]
  assert.deepEqual([...cases(example.join('\n'))], ['live'])
})

test('adding one command proof leaves the other command intact', () => {
  const lookup = 'bt find\tSearch\tUnknown\tUnproven\tneeds proof'
  const edit = 'bt edit\tEdit\tUnknown\tUnproven\tneeds proof'
  const before = ['header', lookup, edit].join('\n')
  assert.deepEqual(losses(before, before.replace('Unproven', 'tests/server/bt.test.ts')), [])
  assert.throws(() => inventory(before.replace('bt find', 'bt find, show')))
  assert.throws(() => inventory(before.replace('bt find', 'bt edit')))
})

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Project, Sample } from '../../server/joins/project.ts'
import { knownCatalog, solidCatalog, testingWorker } from '../../server/joins/solidcraft.ts'
import { STEP_SLICE_FORMAT } from '../../server/joins/stepslice.ts'

interface FixtureOccurrence {
  station: string
  row: string
  version: number
  stepPath: string
}

interface FixtureIdentity {
  sources: unknown[]
  occurrences: Record<'a' | 'b', FixtureOccurrence>
}

const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')
const matrix = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function fixture(t: TestContext) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-cache-')))
  const env = ['JOINS_CAD_SOURCE_ROOT', 'JOINS_CAD_SOURCE_KEY_ROOT', 'MONOLITH_STUDIO_STATE_ROOT']
  const was = env.map(key => process.env[key])
  t.after(() => {
    env.forEach((key, i) => { if (was[i] === undefined) delete process.env[key]; else process.env[key] = was[i] })
    testingWorker.forgetCatalogs()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  delete process.env['JOINS_CAD_SOURCE_KEY_ROOT']
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state')
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions')
  const root = path.join(dir, 'app')
  const identityFile = path.join(root, 'variants', 'projects', 'fixture', 'fusion_identity.json')
  fs.mkdirSync(path.dirname(identityFile), { recursive: true })
  const identity: FixtureIdentity = { sources: [], occurrences: {
    a: { station: 'station', row: 'row', version: 1, stepPath: 'assembly+part:1' },
    b: { station: 'station', row: 'row', version: 1, stepPath: 'assembly+part:2' },
  } }
  fs.writeFileSync(identityFile, JSON.stringify(identity))
  const project = { root, projectId: 'fixture', dataset: 'fixture' } as Project
  const sample = { key: 'fixture', occIds: new Set(['a', 'b']), seat: () => null } as unknown as Sample
  function at(name: string, content = 'source STEP bytes') {
    const sourceRoot = path.join(dir, name)
    fs.mkdirSync(path.join(sourceRoot, 'station'), { recursive: true })
    fs.writeFileSync(path.join(sourceRoot, 'station', 'row@v1.step'), content)
    process.env['JOINS_CAD_SOURCE_ROOT'] = sourceRoot
    return sourceRoot
  }
  const currentRoot = at('first')
  // Independent construction of the pre-change key, with the originating platform's path API.
  function legacy(rootName: string, flavor = path, content = 'source STEP bytes') {
    const file = flavor.join(rootName, 'station', 'row@v1.step')
    const request = `a=${file}:assembly+part:1;b=${file}:assembly+part:2`
    const key = sha(`catalog-1|${sha(content)}|${request}`).slice(0, 32)
    return path.join(dir, 'state', 'joins', 'catalog', `fixture-${key}.json`)
  }
  function seed(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ solids: { a: [{ hash: 'original-brep-identity', matrix, box: [0, 0, 0, 1, 1, 1] }] }, why: {} }))
  }
  return { dir, project, sample, currentRoot, at, legacy, seed }
}

test('the default catalog key is unchanged', t => {
  const f = fixture(t)
  assert.equal(testingWorker.catalogFile(f.project, f.sample), f.legacy(f.currentRoot))
})

test('a relocated source reads the exact Windows catalog without a native worker', async t => {
  const f = fixture(t)
  const originalRoot = 'D:\\cad-sources'
  const originalFile = f.legacy(originalRoot, path.win32)
  f.seed(originalFile)
  process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = originalRoot
  assert.equal(testingWorker.catalogFile(f.project, f.sample), originalFile)
  assert.equal(knownCatalog(f.project, f.sample)?.solids.get('a')?.[0]?.hash, 'original-brep-identity')
  testingWorker.forgetCatalogs()
  assert.equal((await solidCatalog(f.project, f.sample)).solids.get('a')?.[0]?.hash, 'original-brep-identity')
  assert.equal(testingWorker.running(), false)
  assert.equal(fs.readdirSync(path.dirname(originalFile)).length, 1, 'no cache replacement or new namespace')
})

test('a configured key root survives relocation and still invalidates physical inputs', t => {
  const f = fixture(t)
  process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = '/original/cad'
  const originalFile = f.legacy('/original/cad', path.posix)
  f.seed(originalFile)
  const key = testingWorker.catalogFile(f.project, f.sample)
  assert.equal(key, originalFile)
  f.at('second')
  assert.equal(testingWorker.catalogFile(f.project, f.sample), key)
  assert.ok(knownCatalog(f.project, f.sample))
  f.at('third', 'changed source STEP bytes')
  assert.notEqual(testingWorker.catalogFile(f.project, f.sample), key)
  assert.equal(knownCatalog(f.project, f.sample), null)
  f.at('fourth')
  const subset = { ...f.sample, occIds: new Set(['a']) }
  assert.notEqual(testingWorker.catalogFile(f.project, subset), key)
  const identityFile = path.join(f.project.root, 'variants/projects/fixture/fusion_identity.json')
  const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8')) as FixtureIdentity
  identity.occurrences.a.stepPath = 'assembly+another-part:1'
  fs.writeFileSync(identityFile, JSON.stringify(identity))
  assert.notEqual(testingWorker.catalogFile(f.project, f.sample), key)
  assert.equal(knownCatalog(f.project, f.sample), null)
})

test('model evaluation catalog keys ignore a stored CAD key root', t => {
  const f = fixture(t)
  const step = path.join(f.dir, 'evaluation.step')
  fs.writeFileSync(step, 'evaluation bytes')
  const sample = { ...f.sample, geometry: { step, solids: new Map([['a', ['solid-a']]]), offset: [0, 0, 0] } } as unknown as Sample
  const key = testingWorker.catalogFile(f.project, sample)
  process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = 'D:\\original'
  assert.equal(testingWorker.catalogFile(f.project, sample), key)
})

test('a stored-source key root must be absolute', t => {
  const f = fixture(t)
  process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = 'relative/cad'
  assert.throws(() => testingWorker.catalogFile(f.project, f.sample), /JOINS_CAD_SOURCE_KEY_ROOT.*absolute/)
  assert.equal(knownCatalog(f.project, f.sample), null)
})


test('source hashes follow the original platform order for multiple stations', t => {
  const f = fixture(t)
  const identityFile = path.join(f.project.root, 'variants/projects/fixture/fusion_identity.json')
  const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8')) as FixtureIdentity
  const stations: { id: keyof FixtureIdentity['occurrences']; station: string; content: string }[] = [{ id: 'a', station: 's1', content: 'first station bytes' }, { id: 'b', station: 's10', content: 'second station bytes' }]
  for (const { id, station, content } of stations) {
    identity.occurrences[id].station = station
    fs.mkdirSync(path.join(f.currentRoot, station), { recursive: true })
    fs.writeFileSync(path.join(f.currentRoot, station, 'row@v1.step'), content)
  }
  fs.writeFileSync(identityFile, JSON.stringify(identity))
  function legacy(root: string, flavor: typeof path) {
    const files = stations.map(s => ({ ...s, file: flavor.join(root, s.station, 'row@v1.step') }))
    const sourceHashes = [...files].sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0).map(s => sha(s.content))
    const request = files.map(s => `${s.id}=${s.file}:${identity.occurrences[s.id].stepPath}`).join(';')
    const key = sha(`catalog-1|${sourceHashes.join('|')}|${request}`).slice(0, 32)
    return path.join(f.dir, 'state', 'joins', 'catalog', `fixture-${key}.json`)
  }
  assert.equal(testingWorker.catalogFile(f.project, f.sample), legacy(f.currentRoot, path), 'default multi-file key is unchanged')
  const originalRoot = path.sep === '/' ? 'D:\\cad-sources' : '/original/cad'
  const flavor = path.sep === '/' ? path.win32 : path.posix
  const expected = legacy(originalRoot, flavor)
  f.seed(expected)
  process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = originalRoot
  assert.equal(testingWorker.catalogFile(f.project, f.sample), expected)
  assert.equal(knownCatalog(f.project, f.sample)?.solids.get('a')?.[0]?.hash, 'original-brep-identity')
  assert.equal(testingWorker.running(), false)
})

test('a changed source-relative filename misses even when its bytes are identical', t => {
  const f = fixture(t)
  process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = '/original/cad'
  const originalFile = f.legacy('/original/cad', path.posix)
  f.seed(originalFile)
  assert.ok(knownCatalog(f.project, f.sample))
  const identityFile = path.join(f.project.root, 'variants/projects/fixture/fusion_identity.json')
  const identity = JSON.parse(fs.readFileSync(identityFile, 'utf8')) as FixtureIdentity
  for (const entry of Object.values(identity.occurrences)) entry.version = 2
  fs.copyFileSync(path.join(f.currentRoot, 'station', 'row@v1.step'), path.join(f.currentRoot, 'station', 'row@v2.step'))
  fs.writeFileSync(identityFile, JSON.stringify(identity))
  assert.notEqual(testingWorker.catalogFile(f.project, f.sample), originalFile)
  assert.equal(knownCatalog(f.project, f.sample), null)
})

test('a catalog read warm is fitted to the seats of the sample that asks', t => {
  const f = fixture(t)
  f.seed(testingWorker.catalogFile(f.project, f.sample))
  const at = (x: number, seatsHash: string) => {
    const world = [[1, 0, 0, x], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    const seat = { world, box: { min: [x, 0, 0], max: [x + 1, 1, 1] }, local: { min: [0, 0, 0], max: [1, 1, 1] }, center: [x + 0.5, 0.5, 0.5], fastener: null }
    return { ...f.sample, seatsHash, seat: (id: string) => id === 'a' ? seat : undefined } as unknown as Sample
  }
  const translationX = (sample: Sample): number | undefined => knownCatalog(f.project, sample)?.frame?.translation[0]
  assert.equal(translationX(at(0, 'here')), 0)
  assert.equal(translationX(at(100, 'moved')), 100, 'a sample whose seats moved is not given the frame fitted to another')
  testingWorker.forgetCatalogs()
  assert.equal(translationX(at(100, 'moved')), 100)
})

test('a source or identity file replaced with the same size and time is read again', t => {
  const f = fixture(t)
  const replace = (file: string, text: string) => {
    const { atime, mtime } = fs.statSync(file)
    fs.writeFileSync(`${file}.new`, text)
    fs.renameSync(`${file}.new`, file)
    fs.utimesSync(file, atime, mtime)
  }
  const key = testingWorker.catalogFile(f.project, f.sample)
  replace(path.join(f.currentRoot, 'station', 'row@v1.step'), 'source STEP BYTES')
  assert.equal(testingWorker.catalogFile(f.project, f.sample), f.legacy(f.currentRoot, path, 'source STEP BYTES'))
  replace(path.join(f.currentRoot, 'station', 'row@v1.step'), 'source STEP bytes')
  assert.equal(testingWorker.catalogFile(f.project, f.sample), key)
  const identityFile = path.join(f.project.root, 'variants/projects/fixture/fusion_identity.json')
  replace(identityFile, fs.readFileSync(identityFile, 'utf8').replace('part:2', 'part:3'))
  assert.notEqual(testingWorker.catalogFile(f.project, f.sample), key)
})

test('evaluation catalog keys follow STEP split format and invalidate when format bumps', async t => {
  const f = fixture(t)
  t.after(() => testingWorker.setEvalFormat(null))
  const step = path.join(f.dir, 'evaluation.step')
  fs.writeFileSync(step, 'evaluation bytes')
  const sample = { ...f.sample, geometry: { step, solids: new Map([['a', ['solid-a']]]), offset: [0, 0, 0] } } as unknown as Sample
  const storedKeyBefore = testingWorker.catalogFile(f.project, f.sample)
  const evalFile = testingWorker.catalogFile(f.project, sample)
  f.seed(evalFile)
  assert.equal(knownCatalog(f.project, sample)?.solids.get('a')?.[0]?.hash, 'original-brep-identity')
  testingWorker.forgetCatalogs()
  assert.equal((await solidCatalog(f.project, sample)).solids.get('a')?.[0]?.hash, 'original-brep-identity')
  assert.equal(testingWorker.running(), false)
  testingWorker.setEvalFormat(`joins-flat-step-2|${STEP_SLICE_FORMAT}-next`)
  assert.equal(testingWorker.catalogFile(f.project, f.sample), storedKeyBefore, 'stored occurrence catalog key stays unchanged')
  const bumpedFile = testingWorker.catalogFile(f.project, sample)
  assert.notEqual(bumpedFile, evalFile, 'bumping split format moves evaluation catalog to a fresh cache key')
  assert.equal(knownCatalog(f.project, sample), null, 'warm lookup misses until regenerated under bumped format')
  assert.equal(fs.existsSync(evalFile), true, 'existing derived cache file is preserved on disk')
})

// A part of a CAD source is read from it once, however many configurations' catalogs hold it, and the catalogs are
// what they would be read one by one from nothing. A stand-in OCCT worker answers each part from its source and path
// alone (as scripts/joins_flatten_step.py does) and logs every request.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Project, Sample } from '../../server/joins/project.ts'
import { agreedFrame, buildSources, solidCatalog, testingWorker } from '../../server/joins/solidcraft.ts'

const WORKER = `import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
const log = process.env['FAKE_OCCT_LOG'];
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  const entry = {
    source: path.basename(path.dirname(request.source)) + '/' + path.basename(request.source),
    paths: Object.values(request.occ ?? {}).sort(),
    ...(request.without ? { without: Object.values(request.without).sort() } : {}),
  };
  fs.appendFileSync(log, JSON.stringify(entry) + '\\n');
  const solids = {}, why = {};
  for (const [occ, where] of Object.entries(request.occ ?? {})) {
    if (String(where).includes('gone')) { why[occ] = 'no instance at ' + where; continue; }
    const identity = crypto.createHash('sha256').update(fs.readFileSync(request.source, 'utf8') + where).digest('hex').slice(0, 16);
    solids[occ] = [{ hash: identity, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], box: [0, 0, 0, 1, 1, 1] }];
  }
  process.stdout.write(JSON.stringify({ ok: true, solids, missing: [], why }) + '\\n');
}
`

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-parts-'))
  const env = ['JOINS_CAD_SOURCE_ROOT', 'JOINS_CAD_SOURCE_KEY_ROOT', 'MONOLITH_STUDIO_STATE_ROOT', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'FAKE_OCCT_LOG']
  const was = env.map(key => process.env[key])
  t.after(() => {
    testingWorker.kill()
    testingWorker.setCommand(null)
    testingWorker.forgetCatalogs()
    env.forEach((key, i) => { if (was[i] === undefined) delete process.env[key]; else process.env[key] = was[i] })
    fs.rmSync(dir, { recursive: true, force: true })
  })
  delete process.env['JOINS_CAD_SOURCE_KEY_ROOT']
  delete process.env['STUDIO_NATIVE_OCCT_PYTHON']
  const worker = path.join(dir, 'worker.mjs')
  fs.writeFileSync(worker, WORKER)
  testingWorker.setCommand(() => ({ file: process.execPath, args: [worker] }))
  process.env['FAKE_OCCT_LOG'] = path.join(dir, 'requests.jsonl')
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(dir, 'cad')
  for (const station of ['frame', 'motor']) {
    fs.mkdirSync(path.join(dir, 'cad', station), { recursive: true })
    fs.writeFileSync(path.join(dir, 'cad', station, 'row@v1.step'), `${station} source bytes`)
  }
  const root = path.join(dir, 'app')
  const identityFile = path.join(root, 'variants', 'projects', 'fixture', 'fusion_identity.json')
  fs.mkdirSync(path.dirname(identityFile), { recursive: true })
  const at = (station: string, stepPath: string) => ({ station, row: 'row', version: 1, stepPath })
  fs.writeFileSync(identityFile, JSON.stringify({ sources: [], occurrences: {
    a: at('frame', 'frame+rail:1'), b: at('frame', 'frame+rail:2'), c: at('frame', 'frame+gone:1'), d: at('motor', 'motor+stepper:1'),
    // The whole motor as one part, where its stepper is bound to d: a parent path with a separately bound child.
    e: at('motor', 'motor'),
  } }))
  const project = { root, projectId: 'fixture', dataset: 'fixture' } as Project
  const sample = (key: string, ids: string[]) => ({ key, occIds: new Set(ids), seat: () => undefined }) as unknown as Sample
  const state = (name: string) => { process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, name) }
  const requests = (): { source: string; paths: string[]; without?: string[][] }[] => {
    const file = process.env['FAKE_OCCT_LOG'] as string
    if (!fs.existsSync(file)) return []
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l) as { source: string; paths: string[]; without?: string[][] })
    fs.rmSync(file)
    return lines
  }
  const kept = (s: Sample) => fs.readFileSync(testingWorker.catalogFile(project, s), 'utf8')
  /** Each catalog read alone, from nothing: no part answer, no catalog kept, a worker started afresh. */
  const alone = async (s: Sample, name: string) => {
    testingWorker.kill(); testingWorker.forgetCatalogs(); state(name)
    const catalog = await solidCatalog(project, s)
    requests()
    return { catalog, file: kept(s) }
  }
  return { project, sample, state, requests, kept, alone }
}

test('a part already read for one configuration is not read again for the next', async t => {
  const f = fixture(t)
  const first = f.sample('first', ['a', 'b', 'd']), second = f.sample('second', ['a', 'b', 'c', 'd'])
  f.state('shared')
  const one = await solidCatalog(f.project, first), two = await solidCatalog(f.project, second)
  assert.deepEqual(f.requests(), [
    { source: 'frame/row@v1.step', paths: ['frame+rail:1', 'frame+rail:2'] }, { source: 'motor/row@v1.step', paths: ['motor+stepper:1'] },
    { source: 'frame/row@v1.step', paths: ['frame+gone:1'] },
  ], 'the second catalog asks only for the part the first did not hold')
  const files = { one: f.kept(first), two: f.kept(second) }
  const fresh = { one: await f.alone(first, 'alone-one'), two: await f.alone(second, 'alone-two') }
  assert.equal(files.one, fresh.one.file, 'the kept catalog is byte for byte the one read alone')
  assert.equal(files.two, fresh.two.file)
  assert.deepEqual(two, fresh.two.catalog)
  assert.deepEqual(one, fresh.one.catalog)
  assert.equal(two.missing.get('c'), 'no instance at frame+gone:1', 'why a part has no solid is kept with it')
})

test('catalogs asked together read each source once', async t => {
  const f = fixture(t)
  const builds = [f.sample('first', ['a', 'd']), f.sample('second', ['a', 'b']), f.sample('third', ['b', 'c', 'd'])]
  f.state('together')
  const [head, ...rest] = builds as [Sample, ...Sample[]]
  const catalogs = [await solidCatalog(f.project, head, undefined, rest)]
  for (const build of rest) catalogs.push(await solidCatalog(f.project, build))
  assert.deepEqual(f.requests(), [
    { source: 'frame/row@v1.step', paths: ['frame+gone:1', 'frame+rail:1', 'frame+rail:2'] }, { source: 'motor/row@v1.step', paths: ['motor+stepper:1'] },
  ], 'one request per source, holding every part of every catalog')
  const files = builds.map(f.kept)
  for (const [i, build] of builds.entries()) {
    const fresh = await f.alone(build, `alone-${i}`)
    assert.equal(files[i], fresh.file)
    assert.deepEqual(catalogs[i], fresh.catalog)
  }
})

test('a catalog kept on disk is not read again for the configurations asked with it', async t => {
  const f = fixture(t)
  const first = f.sample('first', ['a']), second = f.sample('second', ['b'])
  f.state('kept')
  await solidCatalog(f.project, second)
  testingWorker.forgetCatalogs(); f.requests()
  await solidCatalog(f.project, first, undefined, [second])
  assert.deepEqual(f.requests(), [{ source: 'frame/row@v1.step', paths: ['frame+rail:1'] }], 'the kept catalog of the second needs no part read')
})

test('the CAD sources of a configuration are the same however often they are asked', t => {
  const f = fixture(t)
  const all = f.sample('all', ['a', 'b', 'c', 'd'])
  const once = buildSources(f.project, all)
  assert.deepEqual(buildSources(f.project, f.sample('again', ['d', 'c', 'b', 'a'])).files, once.files)
  assert.deepEqual([...buildSources(f.project, all).source], [...once.source])
  assert.deepEqual([...once.source.keys()], ['a', 'b', 'c', 'd'])
  assert.equal(once.source.get('d')?.path, 'motor+stepper:1')
})

test('a part bound to an assembly is read without the paths the source map binds to other occurrences below it', async t => {
  const f = fixture(t)
  // The stepper is d's in every configuration, also in one that holds the motor alone.
  const motor = f.sample('motor', ['e'])
  assert.deepEqual(buildSources(f.project, motor).source.get('e')?.without, ['motor+stepper:1'])
  f.state('nested')
  // A catalog kept under the key the path alone made holds the stepper's solids as the motor's: it is not this one.
  const sha = (text: string): string => crypto.createHash('sha256').update(text).digest('hex')
  const pathOnly = sha(`catalog-1|${sha('motor source bytes')}|e=${path.join(process.env['JOINS_CAD_SOURCE_ROOT'] as string, 'motor', 'row@v1.step')}:motor`)
  assert.notEqual(path.basename(testingWorker.catalogFile(f.project, motor)), `motor-${pathOnly.slice(0, 32)}.json`)
  await solidCatalog(f.project, motor)
  assert.deepEqual(f.requests(), [{ source: 'motor/row@v1.step', paths: ['motor'], without: [['motor+stepper:1']] }])
})

test('the agreed frame of a catalog is the one every pair of its parts would pick', () => {
  // The first of the placements with the most others within 0.5 of it, worked out over every pair.
  const gap = (a: number[][], b: number[][]): number => {
    let rot = 0
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) rot = Math.max(rot, Math.abs((a[i]?.[j] ?? 0) - (b[i]?.[j] ?? 0)))
    return Math.hypot((a[0]?.[3] ?? 0) - (b[0]?.[3] ?? 0), (a[1]?.[3] ?? 0) - (b[1]?.[3] ?? 0), (a[2]?.[3] ?? 0) - (b[2]?.[3] ?? 0)) + 1000 * rot
  }
  const everyPair = (frames: number[][][]): number[][] | null => {
    let frame: number[][] | null = null, agree = 0
    for (const f of frames) { const n = frames.filter(h => gap(f, h) < 0.5).length; if (n > agree) { agree = n; frame = f } }
    return frame
  }
  let seed = 7
  const random = (): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const at = (x: number, y: number, z: number, turn = 0): number[][] => [[Math.cos(turn), -Math.sin(turn), 0, x], [Math.sin(turn), Math.cos(turn), 0, y], [0, 0, 1, z], [0, 0, 0, 1]]
  assert.equal(agreedFrame([]), null)
  for (let round = 0; round < 60; round++) {
    // Clusters of placements, some a hair inside or outside the limit of each other, some turned, some far away.
    const centres = Array.from({ length: 1 + Math.floor(random() * 4) }, () => [random() * 400, random() * 400, random() * 400])
    const frames = Array.from({ length: 1 + Math.floor(random() * 120) }, () => {
      const [x = 0, y = 0, z = 0] = centres[Math.floor(random() * centres.length)] ?? []
      const spread = [0, 1e-7, 0.2, 0.25, 0.4999, 0.5, 0.75][Math.floor(random() * 7)] as number
      return at(x + (random() - 0.5) * spread, y + (random() - 0.5) * spread, z, random() < 0.1 ? random() * 0.001 : 0)
    })
    assert.equal(agreedFrame(frames), everyPair(frames), `round ${round}`)
  }
})

test('a catalog of thousands of agreeing parts fits its frame without measuring every pair', () => {
  // Every pair of 20000 placements would be 400 million gaps: those the bounds decide are not measured.
  const frames = Array.from({ length: 20000 }, (_, i) => [[1, 0, 0, 100 + (i % 7) * 1e-6], [0, 1, 0, 50], [0, 0, 1, 25 + (i % 3) * 1e-6], [0, 0, 0, 1]])
  frames.push([[1, 0, 0, 900], [0, 1, 0, 50], [0, 0, 1, 25], [0, 0, 0, 1]])
  const t0 = performance.now()
  assert.equal(agreedFrame(frames), frames[0])
  assert.ok(performance.now() - t0 < 2000, `fitted in ${Math.round(performance.now() - t0)} ms`)
})

test('reaching the kept-answer limit never drops an answer the same request needs', async t => {
  const f = fixture(t)
  const first = f.sample('first', ['a']), second = f.sample('second', ['a', 'b'])
  f.state('limit')
  await solidCatalog(f.project, first)
  // At the limit: the next request holds a part already read and one not read yet.
  testingWorker.fillPartAnswersTo(testingWorker.partAnswersKept)
  const two = await solidCatalog(f.project, second)
  const fresh = await f.alone(second, 'limit-alone')
  assert.deepEqual(two, fresh.catalog, 'the catalog at the limit is the one read alone')
})

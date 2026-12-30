import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CDPSession } from 'playwright'
import { check, rounds, type Samples } from '../../scripts/ci/runtime.ts'
import type { Request } from '../../server/joins/api.ts'

const samples: Samples = { compile: [], load: [], write: [], package: [], open: [], page: [], choice: [] }
const dataset = 'enclosure'
const flag = process.argv[2]
assert.ok(process.argv.length <= 3 && (!flag || flag === '--cold' || flag === '--lower'), 'Usage: node tests/pipeline/runtime.support.ts [--lower]')
const cold = flag === '--cold'
const root = cold ? '' : fs.mkdtempSync(path.join(os.tmpdir(), 'runtime-'))
if (!cold) {
  Object.assign(process.env, {
    JOINS_STORE_DIR: path.join(root, 'store'),
    JOINS_SEQUENCE_DIR: path.join(root, 'sequence'),
    MONOLITH_STUDIO_STATE_ROOT: path.join(root, 'state'),
    MONOLITH_STUDIO_REVISION_DIR: path.join(root, 'revisions'),
  })
  for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key]
}

async function cpu(work: () => Promise<unknown>): Promise<number> {
  const start = process.cpuUsage()
  await work()
  const { user, system } = process.cpuUsage(start)
  return (user + system) / 1000
}

async function author() {
  if (!cold) {
    delete process.env['BUILDER_PROJECTS']
    await import('../server/enclosure_fixture.support.ts')
  }
  const { handle } = await import('../../server/joins/api.ts')
  const ask = async (request: Request) => {
    const reply = await handle({ dataset, ...request })
    assert.ok(reply.ok, reply.ok ? undefined : JSON.stringify(reply).slice(0, 900))
    return reply
  }
  if (cold) {
    const elapsed = await cpu(async () => {
      const graph = await ask({ op: 'graph' })
      assert.ok(!graph['missingStore'] && Number(graph['rev']) > 0)
    })
    console.log(elapsed)
    return
  }
  const panel = (distance: number) => [{ result: 'panel', how: { kind: 'place', dir: '+y', distance } }]
  const joins = [
    { id: 'corners', walk: 'early', chapter: 'Prepare', base: { name: '[a]_gusset_x12', in: '*_Back' },
      inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] },
    { id: 'panel', chapter: 'Bench', base: { name: '*_back_sheet' }, inputs: [
      { result: 'corners', in: '*_Back', how: { kind: 'place', dir: '+y', distance: 100 } },
      { stack: [{ name: 'gusset_cap_BHCS_x20', in: '*_Back' }, { name: 'M3X6 BHCS', in: '*_Back' }], how: { kind: 'stack', distance: 20 } },
    ] },
    { id: 'install', chapter: 'Frame', base: { result: 'rest' }, inputs: panel(100) },
  ]
  const added = await ask({ op: 'batch', expectedRev: 0, reason: 'Prepare and install the rear panel',
    ops: joins.map(join => ({ op: 'add', join })) })
  let rev = Number(added['rev'])
  for (const index of [0, ...rounds]) {
    const load = index && Number(execFileSync(process.execPath, [import.meta.filename, '--cold'], { encoding: 'utf8' }))
    const write = await cpu(async () => {
      const reply = await ask({ op: 'edit', id: 'install', set: { inputs: panel(101 + index) }, expectedRev: rev, reason: 'Change the approach distance' })
      assert.equal(reply['rev'], ++rev)
    })
    const compile = await cpu(async () => {
      const reply = await ask({ op: 'compile', write: false })
      assert.ok(Number(reply['steps']) >= joins.length)
      assert.ok(Object.hasOwn(reply.ms, 'compile'))
    })
    if (index) {
      samples.load.push(load)
      samples.write.push(write)
      samples.compile.push(compile)
      console.log(index, { load, write, compile })
    }
  }
}

async function reader() {
  const { stageWalkthroughProject, launchHeadlessBrowser, runThemeWalkthrough } = await import('./theme_walkthrough.support.ts')
  const project = stageWalkthroughProject(root)
  const file = path.join(project, 'project.json')
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as { registry: object }
  Object.assign(doc.registry, { repo: 'example/enclosure', repoLicense: 'MIT' })
  fs.writeFileSync(file, JSON.stringify(doc))
  const { configureProjects } = await import('../../server/project_files.ts')
  configureProjects([project])
  const { packageBundle, buildBrowserRuntime } = await import('../../pipeline/package_builder_deploy.ts')
  buildBrowserRuntime()
  for (const index of [0, ...rounds]) {
    const out = path.join(root, 'bundle-' + String(index))
    const elapsed = await cpu(async () => {
      const result = await packageBundle(out)
      assert.ok(result.ok, JSON.stringify(result.violations))
    })
    if (index) {
      samples.package.push(elapsed)
      console.log(index, { package: elapsed })
    }
    fs.rmSync(out, { recursive: true })
  }
  const browser = await launchHeadlessBrowser()
  try {
    for (const round of [0, ...rounds]) {
      let session: CDPSession | undefined
      let start = 0
      const result = await runThemeWalkthrough(browser, project, null, async (page, point) => {
        if (!session) {
          session = await page.context().newCDPSession(page)
          await session.send('Performance.enable', { timeDomain: 'threadTicks' })
        }
        if (point !== 'start') await page.evaluate(() => new Promise<void>(resolve => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        }))
        const { metrics } = await session.send('Performance.getMetrics')
        const now = metrics.find(metric => metric.name === 'TaskDuration')?.value
        assert.ok(now !== undefined)
        if (point === 'start') start = now
        else if (round) {
          samples[point].push((now - start) * 1000)
          console.log(round, point, samples[point].at(-1))
        }
      })
      assert.notEqual(result.configureBefore.selected['family'], result.configureAfter.selected['family'])
      assert.notEqual(result.step1.title, result.step2.title)
    }
  } finally {
    await browser.close()
  }
}
try {
  await author()
  if (!cold) {
    await reader()
    if (!check(samples, flag === '--lower')) process.exitCode = 1
  }
} finally {
  if (!cold) fs.rmSync(root, { recursive: true, force: true })
}

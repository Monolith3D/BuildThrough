import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {test} from 'node:test'
import {chromium, type Page} from 'playwright'
import {launchHeadlessBrowser, runThemeWalkthrough, stageWalkthroughProject, startPreviewServer} from './theme_walkthrough.support.ts'
import {serveFolder} from '../../scripts/frames/bundle_page.ts'
import {advanceAssemblyStep} from '../../scripts/builder-journey-navigation.ts'

const root = resolve(import.meta.dirname, '../..')
function softwareRenderingSkip(): string | false {
  if (process.platform !== 'linux') return 'The software-rendered browser tests are for Linux only (.github/CONTRIBUTING.md)'
  try { statSync('/usr/share/glvnd/egl_vendor.d/50_mesa.json') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return 'Mesa EGL software renderer is not installed (libegl-mesa0)'
  }
  return false
}
const softwareOnly = {skip: softwareRenderingSkip()}

test('only path bundles serve the index for a direct guide visit and missing files still fail', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'builder-routes-'))
  try {
    for (const enabled of [false, true]) {
      const index = enabled ? '<base href="/" data-project-paths>' : '<base href="/">'
      writeFileSync(join(dir, 'index.html'), index)
      const server = await serveFolder(dir)
      try {
        const visit = (path: string) => fetch(server.base + path, {headers: {accept: 'text/html'}})
        const route = 'sample/A-B/frame/2'
        const response = await visit(route)
        assert.equal(response.status, enabled ? 200 : 404)
        if (enabled) assert.equal(await response.text(), index)
        assert.equal((await visit('builder')).status, enabled ? 200 : 404)
        assert.equal((await visit('missing.js')).status, 404)
        assert.equal((await fetch(server.base + route)).status, 404)
      } finally { server.close() }
    }
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

// Deliberately incomplete static bundles exercise the real browser and runner's
// failure path without packaging a full project in the unit-test loop.
function stalledJourney(html: string, timeoutMs = 15000, dataset = 'demo'): Record<string, unknown> {
  const dir = mkdtempSync(join(tmpdir(), 'builder-journey-'))
  try {
    writeFileSync(join(dir, 'bundle-manifest.json'), JSON.stringify({datasets: [dataset]}))
    writeFileSync(join(dir, 'builder.html'), html)
    const report = join(dir, 'receipt.json')
    const result = spawnSync(process.execPath, ['scripts/check-builder-journey.ts',
      '--bundle', dir, '--report', report, '--artifacts', join(dir, 'artifacts'),
      '--software', '--timeout-ms', String(timeoutMs)], {cwd: root, encoding: 'utf8', timeout: timeoutMs + 15000})
    assert.equal(result.error, undefined, result.error?.message)
    assert.equal(result.status, 1, result.stdout + result.stderr)
    assert.ok(readFileSync(join(dir, 'artifacts', 'failure.png')).length > 0, 'a failed journey keeps a picture of the page')
    return JSON.parse(readFileSync(report, 'utf8')) as Record<string, unknown>
  } finally {
    rmSync(dir, {recursive: true, force: true})
  }
}

test('software journey uses real llvmpipe and fails a stalled route within its total budget', softwareOnly, () => {
  const receipt = stalledJourney('<body class="booted"><div id="buildTiles"></div></body>', 3000)
  assert.equal(receipt.ok, false)
  assert.match(String(receipt.error), /overall budget of 3000 ms/)
  const rendering = receipt.rendering as {mode: string, renderer: string}
  assert.equal(rendering.mode, 'software')
  assert.match(rendering.renderer, /llvmpipe/)
  assert.ok(Number(receipt.durationMs) < 15000, 'a hung route must not consume the 120 s action timeout')
})

async function withPlaybackPage(delayMs: number, action: (page: Page) => Promise<void>, options: {initiallyBusy?: boolean, inertNext?: boolean} = {}): Promise<void> {
  const browser = await chromium.launch({headless: true})
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    await page.setContent(`<body data-accepted="0" data-ignored="0">
      <div id="pvTitle">First step</div><span id="playLbl">Play</span><button id="next">Next</button>
      <script>
        const label = document.getElementById('playLbl')
        let playing = ${Boolean(options.initiallyBusy)}, finished = false
        if (playing) { label.textContent = 'Pause'; setTimeout(() => { playing = false; label.textContent = 'Play' }, 500) }
        document.getElementById('next').onclick = () => {
          if (playing) { document.body.dataset.ignored = String(Number(document.body.dataset.ignored) + 1); return }
          document.body.dataset.accepted = String(Number(document.body.dataset.accepted) + 1)
          if (finished) { if (!${Boolean(options.inertNext)}) document.getElementById('pvTitle').textContent = 'Second step'; return }
          playing = true; label.textContent = 'Pause'
          setTimeout(() => { playing = false; finished = true; label.textContent = 'Replay' }, ${delayMs})
        }
      </script>`)
    await action(page)
  } finally { await browser.close() }
}

for (const delayMs of [0, 1500]) {
  test('assembly advancement waits for playback even when Next stays enabled, delay ' + delayMs, async () => {
    await withPlaybackPage(delayMs, async page => {
      await advanceAssemblyStep(page, 'First step')
      assert.equal(await page.locator('#pvTitle').innerText(), 'Second step')
      assert.equal(await page.locator('body').getAttribute('data-accepted'), '2')
      assert.equal(await page.locator('body').getAttribute('data-ignored'), '0')
    })
  })
}

test('assembly advancement waits for an initial transition before pressing Next', async () => {
  await withPlaybackPage(1500, async page => {
    await advanceAssemblyStep(page, 'First step')
    assert.equal(await page.locator('#pvTitle').innerText(), 'Second step')
    assert.equal(await page.locator('body').getAttribute('data-ignored'), '0')
  }, {initiallyBusy: true})
})

test('assembly advancement still fails if a finished step does not advance', async () => {
  await withPlaybackPage(0, async page => {
    // The page's own 5 s wait: half a second ran out before the two presses when every core was busy.
    await assert.rejects(advanceAssemblyStep(page, 'First step'), /Timeout/)
    assert.equal(await page.locator('#pvTitle').innerText(), 'First step')
    assert.equal(await page.locator('body').getAttribute('data-accepted'), '2')
  }, {inertNext: true})
})

test('software journey rejects browser exceptions and retains them in failed evidence', softwareOnly, () => {
  const receipt = stalledJourney('<body class="booted builder"><script>throw Error("journey negative control")</script>'
    + '<div id="buildTiles"><div class="cfgtile">Configure</div></div></body>')
  assert.equal(receipt.ok, false)
  assert.match(String(receipt.error), /Browser exceptions/)
  assert.match(JSON.stringify(receipt.pageErrors), /journey negative control/)
})

test('software journey rejects missing resources and retains them in failed evidence', softwareOnly, () => {
  const receipt = stalledJourney('<body class="booted builder"><script src="/missing-runtime.js"></script>'
    + '<div id="buildTiles"><div class="cfgtile">Configure</div></div></body>')
  assert.equal(receipt.ok, false)
  assert.match(String(receipt.error), /Failed release resources/)
  const errors = receipt.httpErrors as {url: string, status: number}[]
  assert.ok(errors.some(error => error.status === 404 && error.url.endsWith('/missing-runtime.js')))
})

test('the picker writes the current link and an old bookmark reopens the configured build', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'project-links-'))
  const projectDir = stageWalkthroughProject(scratch)
  const file = join(projectDir, 'project.json')
  const doc = JSON.parse(readFileSync(file, 'utf8')) as { registry: Record<string, unknown> }
  Object.assign(doc.registry, { slug: 'cabinet', previousSlugs: ['box'] })
  writeFileSync(file, JSON.stringify(doc))
  const browser = await launchHeadlessBrowser()
  try {
    const trip = await runThemeWalkthrough(browser, projectDir, null)
    const configured = trip.addresses.find(address => /#cabinet\/[A-Z]/.test(address))
    assert.ok(configured, trip.addresses.join(', '))
    assert.ok(trip.addresses.every(address => !address.includes('#enclosure')))
    const server = await startPreviewServer({ projectDir })
    try {
      const page = await browser.newPage()
      await page.goto(server.base + configured.replace('#cabinet', '#box'))
      await page.locator('body.booted').waitFor({ state: 'attached' })
      assert.equal(page.url(), server.base + configured)
    } finally { await server.close(); }
  } finally {
    await browser.close()
    rmSync(scratch, { recursive: true, force: true })
  }
})

import assert from 'node:assert/strict'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, before, test} from 'node:test'
import type {Browser, Page} from 'playwright'
// The served page runs builder/main.ts, so a change of what it loads starts these tests.
import type {} from '../../builder/main.ts'
import {guideOf} from '../../core/guide.support.ts'
import {guideText} from '../../server/guide_file.ts'
import {launchHeadlessBrowser, stageWalkthroughProject, startPreviewServer} from './theme_walkthrough.support.ts'

// The served Builder in a real browser: guide progress and Configure, what a guide page says, and what a failed start shows.
type Vec = [number, number, number]
interface ManifestPart {occId: string; name: string; componentId: string; rel: string[]}

/** The walkthrough project with a guide of two stages and a parts list: a sheet, then a tape with an insert that is already there, then two pins of one kind. */
function stageGuide(folder: string): string {
  const project = stageWalkthroughProject(folder), file = (name: string) => join(project, ...name.split('/')), json = (name: string): unknown => JSON.parse(readFileSync(file(name), 'utf8'))
  const parts = (Object.values(json('model/manifest.json') as Record<string, {parts: ManifestPart[]}>)[0] as {parts: ManifestPart[]}).parts
  const backs = ['FI_250_Back:1', 'FL_250_Back:1'].map(unit => parts.filter(part => part.rel.includes(unit) && !part.name.startsWith('[a]_')))
  const each = (...names: RegExp[]) => names.flatMap(name => backs.flatMap(own => own.filter(part => name.test(part.name)).slice(0, 2).map(part => 'occ|' + part.occId)))
  const tape = each(/seal_tape/), sheet = each(/back_sheet/), gusset = each(/^bond_tape/), insert = each(/Threaded_Insert/), pins = each(/latch_pin/), caps = each(/gusset_cap/)
  const from: Vec = [0, 0, 20], to: Vec = [0, 0, 0]
  const guide = guideOf([
    {id: 's1', stage: 'Frame', title: 'Place the sheet', text: 'Set the sheet in position.', opens: tape, shows: [...tape, ...sheet], moving: sheet, ms: 500},
    {id: 's2', stage: 'Frame', title: 'Add the tape', opens: [...tape, ...sheet], shows: [...tape, ...sheet, ...gusset, ...insert], moving: gusset, ms: 500},
    {id: 'p1', stage: 'Latches', title: 'Push the pins in', opens: [...tape, ...sheet, ...gusset, ...insert], shows: [...tape, ...sheet, ...gusset, ...insert, ...pins, ...caps], moving: [...pins, ...caps], ms: 500},
  ], {dataset: 'enclosure'})
  for (const page of guide.pages) Object.assign(page, {focus: page.moving, moves: [{of: page.moving, start: 0, ms: 500, from, to}], order: [page.moving], lay: [{of: page.moving, at: from}]})
  // The last page has three moves one after the other: a pin, a pin like it, and the screws.
  const turns = [0, 1].map(turn => pins.filter((_, i) => i % 2 === turn)).concat([caps]).map(own => guide.lists.push(own.map(key => guide.parts.indexOf(key))) - 1)
  Object.assign(guide.pages[2] as object, {moves: turns.map(of => ({of, start: 0, ms: 500, from, to})), order: turns, lay: turns.map(of => ({of, at: from}))})
  writeFileSync(file('guide/sequence.json'), guideText(guide))
  const named = [...new Map(parts.map(part => [part.componentId, part])).values()]
  mkdirSync(file('model/derived'), {recursive: true})
  writeFileSync(file('model/derived/bom.json'), JSON.stringify({schemaVersion: 2, data: named.map(({componentId, name}) => ({name, componentId, geomId: '', category: 'printed', quantity: 1})),
    occurrences: Object.fromEntries(parts.map(({occId, componentId}) => [occId, {item: componentId}])), rules: {version: 1, ignoreComponents: [], aliases: {}}}))
  const doc = json('project.json') as {registry: {derived: {bom: boolean}}; settings: {stageReleases: Record<string, boolean>}}
  doc.registry.derived.bom = doc.settings.stageReleases.latches = true
  writeFileSync(file('project.json'), JSON.stringify(doc))
  const matrix = json('model/decision_matrix.json') as {dimensions?: object[]}
  matrix.dimensions = [{id: 'lid', label: 'Lid height', unit: 'mm', min: 0, max: 100, step: 50, default: 0}]
  writeFileSync(file('model/decision_matrix.json'), JSON.stringify(matrix))
  return project
}
let browser: Browser
let server: {base: string, close: () => Promise<void>}
let scratch = ''
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'progress-switch-'))
  server = await startPreviewServer({projectDir: stageGuide(scratch)})
  browser = await launchHeadlessBrowser()
})
after(async () => {
  await browser?.close()
  await server?.close()
  rmSync(scratch, {recursive: true, force: true})
})

/** A window no larger than the page needs: every pixel of the model is drawn by the processor here. */
const newPage = async (width = 900) => (await browser.newContext({viewport: {width, height: 600}})).newPage()
async function buildWithProgress(): Promise<Page> {
  const page = await newPage()
  page.setDefaultTimeout(30_000)
  await page.goto(server.base + '/builder.html')
  await page.locator('#buildTiles .projtile').first().click()
  await page.locator('#cfgDone').click()
  const stage = page.locator('#buildTiles .stagetile').first()
  await stage.click()
  if (await page.locator('.dok').isVisible()) await page.locator('.dok').click()
  await page.locator('#pvTitle').waitFor({state: 'visible'})
  await page.waitForFunction(() => ['Play', 'Replay'].includes(document.getElementById('playLbl')?.textContent?.trim() ?? ''))
  await page.waitForFunction(() => Object.keys((JSON.parse(Object.entries(localStorage).find(([key]) => key.startsWith('monolith_builder_progress_v2'))?.[1] as string || '{}') as {builds?: Record<string, unknown>}).builds || {}).length > 0)
  await page.locator('#pvExitTop').click()
  await page.locator('#buildTiles .cfgtile').waitFor({state: 'visible'})
  return page
}
async function changeInConfigure(page: Page): Promise<void> {
  await page.locator('#buildTiles .cfgtile').click()
  await page.locator('#cfgSel [data-detail-key="family"] button.on').waitFor({state: 'visible'})
  const other = page.locator('#cfgSel [data-detail-key="family"] button[data-val]:not(.on)').first()
  const value = await other.getAttribute('data-val')
  await other.click()
  await page.waitForFunction(v => document.querySelector('#cfgSel [data-detail-key="family"] button.on')?.getAttribute('data-val') === v, value)
}
const codeOf = (address: string) => decodeURIComponent(new URL(address).hash).split('/')[1] ?? ''
const switchDialog = (page: Page) => page.locator('.dlgback.show .dlg', {hasText: 'Switch build?'})

test('a refresh in Configure still asks before a changed build replaces the guide progress', async () => {
  const page = await buildWithProgress()
  try {
    const started = codeOf(page.url())
    await changeInConfigure(page)
    await page.locator('#cfgDone').click()
    await switchDialog(page).waitFor({state: 'visible'})
    await page.keyboard.press('Escape')
    await switchDialog(page).waitFor({state: 'detached'})
    await page.reload()
    await page.locator('#cfgDone').waitFor({state: 'visible'})
    await page.locator('#cfgDone').click()
    await switchDialog(page).waitFor({state: 'visible', timeout: 5_000})
    await switchDialog(page).locator('.dthird').click()
    await page.locator('#buildTiles .stagetile').first().waitFor({state: 'visible'})
    assert.equal(codeOf(page.url()), started, 'Discard changes goes back to the build with the progress')
    const kept = await page.evaluate(() => Object.keys((JSON.parse(Object.entries(localStorage).find(([key]) => key.startsWith('monolith_builder_progress_v2'))?.[1] as string || '{}') as {builds?: Record<string, unknown>}).builds || {}))
    assert.deepEqual(kept, [started], 'and its progress is kept')
  } finally { await page.context().close() }
})

test('browser Back closes the Switch build question of the configuration it left', async () => {
  const page = await buildWithProgress()
  try {
    await changeInConfigure(page)
    await page.locator('#cfgDone').click()
    await switchDialog(page).waitFor({state: 'visible'})
    await page.goBack()
    await switchDialog(page).waitFor({state: 'detached', timeout: 5_000})
  } finally { await page.context().close() }
})

test('Done without a change, and after a refresh, asks nothing', async () => {
  const page = await buildWithProgress()
  try {
    for (const refresh of [false, true]) {
      await page.locator('#buildTiles .cfgtile').click()
      await page.locator('#cfgDone').waitFor({state: 'visible'})
      if (refresh) {
        await page.reload()
        await page.locator('#cfgDone').waitFor({state: 'visible'})
      }
      await page.locator('#cfgDone').click()
      await page.locator('#buildTiles .stagetile').first().waitFor({state: 'visible'})
      assert.equal(await switchDialog(page).count(), 0)
    }
  } finally { await page.context().close() }
})

test('a project opened again after its tab was closed shows the page seen last, and its stage goes on there', async () => {
  const first = await buildWithProgress(), context = first.context()
  try {
    await first.locator('#buildTiles .stagetile').first().click()
    await first.locator('#pvTitle').waitFor({state: 'visible'})
    await first.evaluate(() => { location.hash = location.hash.replace(/\/1$/, '/2') })
    await first.waitForFunction(() => document.getElementById('pvStep')?.textContent === '2 / 2')
    const seen = new URL(first.url()).hash
    await first.close()
    const page = await context.newPage()
    page.setDefaultTimeout(30_000)
    await page.goto(server.base + '/builder.html')
    await page.locator('#buildTiles .projtile').first().click()
    await page.locator('#pvTitle').waitFor({state: 'visible'})
    assert.equal(new URL(page.url()).hash, seen)
    await page.locator('#pvExitTop').click()
    await page.locator('#buildTiles .stagetile').first().waitFor({state: 'visible'})
    assert.doesNotMatch(await page.locator('#buildTiles .stagetile').first().innerText(), /Locked/i, 'what was reached is open')
    const build = new URL(page.url()).hash, again = async (leave: () => Promise<unknown>, says: string) => {
      await leave()
      await page.locator('#buildTiles .projtile').first().click()
      await page.locator('#buildTiles .stagetile').first().waitFor({state: 'visible'})
      assert.equal(new URL(page.url()).hash, build, says)
    }
    await again(() => page.locator('#buildHd').getByText('All projects').click(), 'All projects is a way out like any other')
    await again(() => page.goBack(), 'and so is the Back of the browser')
  } finally { await context.close() }
})

test('a project with only options opens in Configure, and no Back or address brings its skipped page back', async () => {
  let page = await newPage(1440)
  page.setDefaultTimeout(30_000)
  const configure = () => page.locator('#cfgDone').waitFor({state: 'visible'}), build = () => page.locator('#buildTiles .stagetile').first().waitFor({state: 'visible'})
  const steps = () => page.locator('.journey:visible .jlbl').allTextContents()
  const address = (hash: string) => page.evaluate(to => { location.hash = to }, hash)
  try {
    await page.goto(server.base + '/builder.html')
    await page.locator('#buildTiles .projtile').first().click()
    await configure()
    const project = new URL(page.url()).hash.split('/')[0] ?? '', first = codeOf(page.url()), named = await steps()
    await page.locator('#cfgDone').click()
    await build()
    assert.deepEqual(await steps(), named, 'the steps at the top are the same before and after Done')
    await page.goBack()
    await configure()
    await page.goForward()
    await build()
    await address(project)
    await configure()
    await page.goBack()
    await build()
    assert.equal(codeOf(page.url()), first)

    await page.context().close()
    page = await newPage(1440)
    page.setDefaultTimeout(30_000)
    await page.goto(server.base + '/builder.html' + project)
    await configure()
    await page.locator('#cfgSel [data-detail-key="family"] button[data-val]:not(.on)').first().click()
    await page.waitForFunction(code => !location.hash.includes('/' + code + '/'), first)
    const picked = codeOf(page.url())
    await address(`${project}/${picked}`)
    await build()
    assert.equal(codeOf(page.url()), picked, 'the address of the picked build opens that build')
  } finally { await page.context().close() }
})

/** What the island beside the model says. */
const island = (page: Page) => page.evaluate(() => {
  const all = (selector: string) => [...document.querySelectorAll<HTMLElement>(selector)], shown = (selector: string) => all(selector).filter(el => el.offsetParent).map(el => el.textContent)
  return {
    head: all('#pvHead > div').map(el => el.textContent), says: shown('#pvDesc'), moves: shown('#pvInstalls .pvInstalls-row'), marked: shown('#pvInstalls .pvInstalls-row.named'),
    ring: getComputedStyle(all('#pvInstalls')[0] as HTMLElement).getPropertyValue('--pv-pulse') !== '0', list: shown('#pvTrackList li'), next: all('#pvNext')[0]?.textContent,
  }
})
const rests = (page: Page, step: string) => page.waitForFunction(at => document.getElementById('pvStep')?.textContent === at && ['Play', 'Replay'].includes(document.getElementById('playLbl')?.textContent?.trim() ?? ''), step)

test('a guide page names its stage and step, marks the part that moves, lists what is in, and ends on the next stage', async () => {
  const page = await buildWithProgress()
  try {
    await page.clock.install()
    await page.locator('#buildTiles .stagetile').first().click()
    await rests(page, '1 / 2')
    const first = {head: ['1', 'Frame', '1 / 2', 'Place the sheet'], says: ['Set the sheet in position.'], moves: ['1xFL 250 seal tape back', '1xFL 250 back sheet'], list: [], next: ''}
    assert.deepEqual(await island(page), {...first, marked: ['1xFL 250 back sheet'], ring: true}, 'the tape is there already, so its row comes first and is never marked')
    await page.locator('#next').click()
    await page.waitForFunction(() => document.getElementById('playLbl')?.textContent === 'Replay')
    assert.deepEqual(await island(page), {...first, marked: [], ring: false})
    await page.locator('#next').click()
    await page.locator('#pvNext .btile').waitFor({state: 'visible'})
    assert.deepEqual(await island(page), {head: ['1', 'Frame', '2 / 2', 'Add the tape'], says: [], moves: ['2xM3 Threaded Insert', '2xbond tape gusset'], marked: [], ring: false,
      list: ['1xFL 250 back sheet', '1xFL 250 seal tape back'], next: 'Next stage2Latches1 stepPush the pins in4 partsPlay'}, 'equal parts are one row, and the list holds what the pages before brought')
    assert.equal(await page.locator('#next').isDisabled(), true)
    await page.locator('#pvNext .btile').click()
    await rests(page, '1 / 1')
    assert.deepEqual((await island(page)).head, ['2', 'Latches', '1 / 1', 'Push the pins in'])
    // Its three moves take 500 ms each, on a clock that stands still until it is told to go on.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 1000))
    await page.locator('#next').click()
    const marks: (string[] | undefined)[] = []
    for (const ms of [250, 500, 500, 500]) { await page.clock.runFor(ms); marks.push((await island(page)).marked) }
    assert.deepEqual(marks, [['2xlatch pin x60'], ['2xlatch pin x60'], ['2xgusset cap BHCS x20'], []], 'the row of the pins is marked for both of them, then the row of the screws, and none at the end')
  } finally { await page.context().close() }
})

test('a link to a step that opens before the parts list is there names what stands already once the list comes', async () => {
  const page = await newPage()
  let give = (): void => undefined
  const list = new Promise<void>(resolve => { give = resolve })
  try {
    await page.route('**/derived/bom.json*', async route => { await list; await route.continue() })
    await page.goto(server.base + '/builder.html#enclosure/FL-0/frame/1')
    await rests(page, '1 / 2')
    assert.deepEqual((await island(page)).moves, ['1xFL 250 back sheet'])
    give()
    await page.waitForFunction(() => document.querySelectorAll('#pvInstalls .pvInstalls-row').length === 2)
    assert.deepEqual((await island(page)).moves, ['1xFL 250 seal tape back', '1xFL 250 back sheet'])
  } finally { give(); await page.context().close() }
})

/** What an error leaves on the screen. */
const troubles = (page: Page) => page.evaluate(() => {
  const shown = (id: string) => { const el = document.getElementById(id); return !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' }
  return {banner: [...document.querySelectorAll('.err-banner')].map(el => /This build could not load: \S+|Real trouble/.exec(el.textContent)?.[0]), model: shown('c'), header: shown('pvTop'), cover: shown('loadOverlay')}
})
test('the page of a build is uncovered with its header and its stages, and each stage gets its picture', async () => {
  const page = await newPage()
  try {
    await page.addInitScript(() => {
      new MutationObserver(() => {
        const {uncovered} = window as unknown as {uncovered?: object}
        if (!uncovered && document.querySelector('#loadOverlay.done')) Object.assign(window, {uncovered: {header: document.body.classList.contains('booted'), tiles: document.querySelectorAll('.stagetile').length}})
      }).observe(document, {subtree: true, childList: true, attributes: true, attributeFilter: ['class']})
    })
    await page.goto(server.base + '/builder.html#enclosure/FL-0')
    const uncovered = await page.waitForFunction(() => (window as unknown as {uncovered?: object}).uncovered)
    assert.deepEqual(await uncovered.jsonValue(), {header: true, tiles: 2})
    await page.locator('.stagetile .stage-thumb').nth(1).waitFor()
    assert.deepEqual(await page.locator('.stagetile').evaluateAll(tiles => tiles.map(tile => tile.querySelectorAll('.stage-thumb').length)), [1, 1])
  } finally { await page.context().close() }
})

test('a start that fails shows the reason and nothing else, and later only an error with a name is shown', async () => {
  const page = await newPage()
  try {
    await page.route('**/decision_matrix.json*', route => route.abort())
    await page.goto(server.base + '/builder.html#enclosure/FL-0/frame/1')
    await page.locator('.err-banner').waitFor()
    assert.deepEqual(await troubles(page), {banner: ['This build could not load: Failed'], model: false, header: false, cover: false})
    assert.equal(await page.locator('.weave').first().isVisible(), true, 'before the woven background')
    await page.unroute('**/decision_matrix.json*')
    await page.route('**/decision_matrix.json*', () => { /* never answered */ })
    for (const message of ['Real trouble', 'Script error.']) {
      await Promise.all([page.waitForRequest('**/decision_matrix.json*'), page.reload()])
      await page.evaluate(text => { window.dispatchEvent(new ErrorEvent('error', {message: text})) }, message)
      assert.deepEqual(await troubles(page), {banner: [`This build could not load: ${String(message.split(' ')[0])}`], model: false, header: false, cover: false}, 'also when it goes wrong while something is still on its way, whether the error has a name or not')
    }
    await page.unroute('**/decision_matrix.json*')
    await page.reload()
    await page.locator('body.booted').waitFor({state: 'attached'})
    await page.locator('#loadOverlay').waitFor({state: 'hidden'})
    // An error of another site has no name a reader could use, and a page that works goes on working.
    const goesWrong = (kind: 'error' | 'promise', message: string) => page.evaluate(([how, text]) => { if (how === 'error') window.dispatchEvent(new ErrorEvent('error', {message: text})); else if (text) void Promise.reject(new Error(text)); else window.dispatchEvent(new PromiseRejectionEvent('unhandledrejection', {promise: Promise.resolve()})) }, [kind, message] as const)
    for (const kind of ['error', 'promise'] as const) {
      for (const nameless of kind === 'error' ? ['Script error.', ''] : ['']) await goesWrong(kind, nameless)
      await page.evaluate(() => new Promise(requestAnimationFrame))
      assert.deepEqual((await troubles(page)).banner, [], kind)
      await goesWrong(kind, 'Real trouble')
      await page.locator('.err-banner').waitFor()
      assert.deepEqual(await troubles(page), {banner: ['Real trouble'], model: true, header: true, cover: false}, kind)
      await page.evaluate(() => { document.querySelectorAll('.err-banner').forEach(el => { el.remove() }) })
    }
  } finally { await page.context().close() }
})

test('a size is set with its buttons and by typing, and stays within its range', async () => {
  const page = await newPage()
  try {
    await page.goto(server.base + '/builder.html')
    await page.locator('#buildTiles .projtile').first().click()
    const field = page.locator('#cfgSel [data-dim-id="lid"]'), box = field.locator('.stepin')
    await box.waitFor({state: 'visible'})
    await field.locator('.stepup').click()
    await page.waitForFunction(() => location.hash.includes('-50/'))
    await box.fill('900')
    await box.press('Enter')
    await page.waitForFunction(() => location.hash.includes('-100/'))
    assert.deepEqual([await box.inputValue(), await field.locator('.stepup').isDisabled()], ['100', true])
  } finally { await page.context().close() }
})

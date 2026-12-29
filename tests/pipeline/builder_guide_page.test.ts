import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {Page} from 'playwright'
import {buildWithProgress, newPage, server} from './builder_progress.support.ts'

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
      list: ['1xFL 250 back sheet', '1xFL 250 seal tape back'], next: 'Next stage2Latches1 step4 partsPlay'}, 'equal parts are one row, and the list holds what the pages before brought')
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

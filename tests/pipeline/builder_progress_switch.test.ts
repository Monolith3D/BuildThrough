import assert from 'node:assert/strict'
import {test} from 'node:test'
import type {Page} from 'playwright'
import {buildWithProgress, newPage, server} from './builder_progress.support.ts'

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

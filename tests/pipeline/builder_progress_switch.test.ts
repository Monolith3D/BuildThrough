import assert from 'node:assert/strict'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, before, test} from 'node:test'
import type {Browser, Page} from 'playwright'
import {launchHeadlessBrowser, stageWalkthroughProject, startPreviewServer} from './theme_walkthrough.support.ts'

// A build with guide progress, then a change in Configure, on the served Builder with the walkthrough fixture.
let browser: Browser
let server: {base: string, close: () => Promise<void>}
let scratch = ''
before(async () => {
  scratch = mkdtempSync(join(tmpdir(), 'progress-switch-'))
  server = await startPreviewServer({projectDir: stageWalkthroughProject(scratch)})
  browser = await launchHeadlessBrowser()
})
after(async () => {
  await browser?.close()
  await server?.close()
  rmSync(scratch, {recursive: true, force: true})
})

async function buildWithProgress(): Promise<Page> {
  const page = await (await browser.newContext({viewport: {width: 1440, height: 900}})).newPage()
  page.setDefaultTimeout(30_000)
  await page.goto(server.base + '/builder.html')
  await page.locator('#buildTiles .projtile').first().click()
  await page.locator('#cfgDone').click()
  const stage = page.locator('#buildTiles .stagetile').first()
  await stage.click()
  if (await page.locator('.dok').isVisible()) await page.locator('.dok').click()
  await page.locator('#pvTitle').waitFor({state: 'visible'})
  await page.waitForFunction(() => ['Play', 'Replay'].includes(document.getElementById('playLbl')?.textContent?.trim() ?? ''))
  await page.waitForFunction(() => Object.keys((JSON.parse(sessionStorage.getItem('monolith_builder_progress_v2') || '{}') as {builds?: Record<string, unknown>}).builds || {}).length > 0)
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
    const kept = await page.evaluate(() => Object.keys((JSON.parse(sessionStorage.getItem('monolith_builder_progress_v2') || '{}') as {builds?: Record<string, unknown>}).builds || {}))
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

test('a project with only options opens in Configure, and no Back or address brings its skipped page back', async () => {
  const page = await (await browser.newContext({viewport: {width: 1440, height: 900}})).newPage()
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

    await page.goto('about:blank')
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

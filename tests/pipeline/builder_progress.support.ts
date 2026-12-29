import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {after, before} from 'node:test'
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
export let server: {base: string, close: () => Promise<void>}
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
export const newPage = async (width = 900) => (await browser.newContext({viewport: {width, height: 600}})).newPage()
export async function buildWithProgress(): Promise<Page> {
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

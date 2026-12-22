import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import type {Page} from 'playwright'
import {launchHeadlessBrowser, stageWalkthroughProject, startPreviewServer} from './theme_walkthrough.support.ts'

interface Segment { stepKey: string; bridgeBefore: {visibility: {reveal: string[]}}; tracks: {id: string}[] }
interface Timeline { id: string; label: string; initial: {visible: string[]}; segments: Segment[] }
interface Guide { seq: {stageOrder: string[]; steps: {key: string; id: string; stageId: string; group: string}[]; stageTimelines: Record<string, Timeline>} }

/** The walkthrough guide as three stages (one, two, three), withheld for both families, with stage two released for FI. */
function partlyReleasedProject(scratch: string): string {
  const dir = stageWalkthroughProject(scratch)
  const file = join(dir, 'guide', 'sequence.json'), guide = JSON.parse(readFileSync(file, 'utf8')) as Guide
  const frame = guide.seq.stageTimelines.frame as Timeline, [first, second] = guide.seq.steps, [s1, s2] = frame.segments
  assert(first && second && s1 && s2)
  const s3 = {...structuredClone(s2), stepKey: 's3', tracks: s2.tracks.map(track => ({...track, id: 't3'}))}
  s3.bridgeBefore.visibility.reveal = []
  const after = (segment: Segment, visible: string[]): string[] => [...visible, ...segment.bridgeBefore.visibility.reveal]
  const seenOne = after(s1, frame.initial.visible), seenTwo = after(s2, seenOne)
  const stage = (id: string, visible: string[], segment: Segment): Timeline => ({...frame, id, label: id, initial: {...frame.initial, visible}, segments: [segment]})
  guide.seq.stageOrder = ['one', 'two', 'three']
  guide.seq.stageTimelines = {one: stage('one', frame.initial.visible, s1), two: stage('two', seenOne, s2), three: stage('three', seenTwo, s3)}
  guide.seq.steps = [{...first, stageId: 'one', group: 'One'}, {...second, stageId: 'two', group: 'Two'}, {...second, key: 's3', id: 's3', stageId: 'three', group: 'Three'}]
  writeFileSync(file, JSON.stringify(guide))
  const document = join(dir, 'project.json'), project = JSON.parse(readFileSync(document, 'utf8')) as {settings: Record<string, unknown>}
  Object.assign(project.settings, {
    withheldSurfacePaths: {'builder.stage-preview': {family: ['FL', 'FI']}}, stageReleases: {one: true, two: {family: ['FI']}, three: true},
  })
  writeFileSync(document, JSON.stringify(project))
  return dir
}

test('a build with one released stage lists, opens and leaves only that stage', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'stage-by-choice-'))
  const server = await startPreviewServer({projectDir: partlyReleasedProject(scratch)}), browser = await launchHeadlessBrowser()
  try {
    const open = async (address: string, shown: string, query = '?allpaths=0'): Promise<Page> => {
      const page = await (await browser.newContext({viewport: {width: 1280, height: 800}})).newPage()
      page.setDefaultTimeout(30_000)
      await page.goto(`${server.base}/builder.html${query}#enclosure/${address}`)
      await page.locator(shown).first().waitFor({state: 'visible'})
      return page
    }
    const tiles = (page: Page) => page.locator('#buildTiles .stagetile .gname').allInnerTexts()
    const soon = (page: Page) => page.locator('#buildTiles .soontile').count()

    const listed = await open('FI', '#buildTiles .stagetile')
    assert.deepEqual([await tiles(listed), await soon(listed)], [['Two'], 1])
    assert.doesNotMatch(await listed.locator('#buildTiles .soontile').innerText(), /has no assembly guide/, 'the tile does not deny the stage beside it')
    assert.match(await listed.locator('#buildTiles .stagetile').innerText(), /\b1 part\b/, 'parts of the withheld first stage are not counted as added by this one')

    const played = await open('FI/two/1', '#pvTitle')
    assert.deepEqual([await played.locator('#pvStageNo').textContent(), await played.locator('#pvStep').textContent()], ['1', '1 / 1'])
    const beyond = await played.evaluate(async (moduleUrl: string) => {
      const {readerSurfaces} = await import(moduleUrl) as {readerSurfaces: {nextStageTile: () => unknown}}
      return readerSurfaces.nextStageTile()
    }, '/builder/app.js')
    assert.equal(beyond, null, 'nothing follows the only released stage')

    for (const address of ['FI/one/1', 'FI/three/1']) {
      const page = await open(address, '#buildTiles .stagetile')
      assert.deepEqual([await tiles(page), await page.locator('#pvTitle').isVisible()], [['Two'], false], `${address} lands on the stage list`)
    }
    const other = await open('FL/two/1', '#buildTiles .soontile')
    assert.deepEqual([await tiles(other), await soon(other)], [[], 1], 'a build no stage names keeps the whole guide withheld')
    assert.deepEqual(await tiles(await open('FI', '#buildTiles .stagetile', '?allpaths=1')), ['One', 'Two', 'Three'], 'a local page still shows everything')
  } finally {
    await browser.close()
    await server.close()
    rmSync(scratch, {recursive: true, force: true})
  }
})

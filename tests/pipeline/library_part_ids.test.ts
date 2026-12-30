import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { bomItemsDocument } from '../../pipeline/bom_items.ts'
import { buildManifest, writeProjectManifest } from '../../pipeline/project_manifest.ts'
import { hardwarePackSteps, hardwarePackStepFile, libraryPartNames, LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV } from '../../pipeline/standard_components.ts'
import { configuredPage } from '../../scripts/download_page.ts'
import { at } from '../../server/checked.ts'
import { manifestParts } from '../../server/json_value.ts'
import { byCadName, partKeys } from '../../core/library-parts.ts'

Object.defineProperty(globalThis, 'location', { value: new URL('https://example.org/') })
const { calloutPartName, partDescription, partOrdering, setLibraryPartNames, setPartNames, tablePartName, withLibraryParts } = await import('../../core/part-names.js')
const { manualNameForComp } = await import('../../core/callout-name.js')
const { bomItemLinks, bomOrdering, bomRowsForOccurrences } = await import('../../core/bom.js')
const { partStepLink } = await import('../../core/step-assembly/adapters/part-library.js')

test('a shared part keeps its guide, order, BOM reference and STEP across two CAD reimports', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'library-id-'))
  const env = [STANDARD_COMPONENTS_ENV, LIBRARY_PART_NAMES_ENV].map(key => [key, process.env[key]] as const)
  t.after(() => {
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    setLibraryPartNames(null)
    setPartNames(null)
    fs.rmSync(root, { recursive: true, force: true })
  })
  process.env[STANDARD_COMPONENTS_ENV] = root
  process.env[LIBRARY_PART_NAMES_ENV] = '1'
  const write = (file: string, value: unknown) => fs.writeFileSync(path.join(root, file), JSON.stringify(value))
  const id = 'a4d39e22', key = 'part:' + id, link = 'files/STEP-parts/' + id + '.step'
  const order = { spec: 'M6', file: link, fileLabel: 'STEP', seller: 'Shop', url: 'https://example.org/pin' }
  const doc = { version: 1, names: { [key]: 'Locator' }, callouts: { [key]: 'Pin' },
    texts: { [key]: { name: 'Locating pin', description: 'Press fit' } }, ordering: { [key]: order } }
  fs.mkdirSync(path.join(root, 'packs'))
  write('packs/hardware.json', { toleranceMm: 0.1, parts: { Locator: { catalogue: id,
    rotationRows: [[1,0,0],[0,1,0],[0,0,1]], translationMm: [0,0,0], placementBoxMm: [[0,0,0],[1,1,1]] } } })
  const oldManifestPath = path.join(root, 'manifest.json')
  let original: unknown
  for (const comp of ['Dowel', 'Pin', 'Guide pin']) {
    const step = comp + '.step'
    fs.writeFileSync(path.join(root, step), 'same model')
    write('catalogue.json', { parts: { [id]: { name: 'Library pin', step, boundsMm: [0,0,0,1,1,1], terms: { licence: 'MIT' } } } })
    write('occurrences.json', [{ path: 'Jig:1+' + comp + ':1', comp, c: [0,0,0] }])
    write('identities.json', { [comp]: { geomHash: '123' } })
    write('comp_obj_map.json', { [comp]: 'pin.obj' })
    write('export_meta.json', { product_materials: { [comp]: comp === 'Guide pin' ? { source: 'step' } : { source: 'library', library: id } } })
    if (comp === 'Pin') {
      write('fusion_paths.json', { 'Jig:1+Pin:1': { path: 'Pin:1', component: 'Pin' } })
      write('fusion_identity.json', { occurrences: { [String(original)]: { path: 'Dowel:1', name: 'Dowel' } } })
    }
    writeProjectManifest(root, 'demo', { oldManifestPath })
    const manifest: import('../../core/bom.js').ManifestDocument = JSON.parse(fs.readFileSync(oldManifestPath, 'utf8'))
    const parts = manifestParts(manifest), part = at(parts, 0)
    assert.equal(part.libraryId, id)
    assert.equal(part.comp, comp)
    original ??= part.occId
    assert.equal(part.occId, original)
    const bom = bomItemsDocument(parts)
    assert.deepEqual(bom.occurrences, { [String(original)]: { item: key } })
    const row = at(bomRowsForOccurrences(bom, manifest, [String(original)]).rows, 0)
    assert.equal(row.quantity, 1)
    assert.equal(row.name, comp)
    setLibraryPartNames(libraryPartNames())
    assert.equal(tablePartName(comp, withLibraryParts(null, parts)), 'Library pin')
    setPartNames(withLibraryParts(doc, parts))
    assert.equal(manualNameForComp(comp + ':2'), 'Locating pin')
    assert.equal(calloutPartName(comp), 'Pin')
    assert.equal(partDescription(comp), 'Press fit')
    assert.deepEqual(bomOrdering(row), order)
    assert.deepEqual(bomItemLinks(row), [{ title: 'STEP', url: link }])
    const file = at(hardwarePackSteps('hardware').parts, 0).file
    assert.equal(partStepLink(file), link)
    assert.equal(hardwarePackStepFile(link)?.toString(), 'same model')
    const legacy = withLibraryParts({ version: 1, names: {}, ordering: { Dowel: order } }, parts)
    assert.deepEqual(partOrdering(comp, legacy), order)
    const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix: { axes: [], rows: [] }, manifest, bom, partNames: doc })
    assert.deepEqual(page.configure?.partNames, { version: 1, names: { ...doc.names, [comp]: 'Locator' }, callouts: { ...doc.callouts, [comp]: 'Pin' },
      texts: { ...doc.texts, [comp]: doc.texts[key] }, ordering: { [key]: { spec: 'M6', seller: 'Shop', url: order.url }, [comp]: { spec: 'M6', seller: 'Shop', url: order.url } } })
  }
})

test('same shape and short name do not merge two catalogue orders or capture a reused name', () => {
  const parts = [
    { occId: 'one', comp: 'Pin__left', componentId: 'cmp_1', libraryId: 'a', previousNames: ['Peg'] },
    { occId: 'two', comp: 'Pin__right', componentId: 'cmp_1', libraryId: 'b' },
    { occId: 'three', comp: 'Peg', componentId: 'cmp_2' },
  ]
  assert.deepEqual(bomItemsDocument(parts).occurrences, { one: { item: 'part:a' }, two: { item: 'part:b' }, three: { item: 'cmp_2' } })
  const names = { 'part:a': 'Long', 'part:b': 'Short', Peg: 'Wood' }
  assert.deepEqual(byCadName(names, partKeys(parts)), { ...names, Pin__left: 'Long', Pin__right: 'Short' })
  const project = withLibraryParts({ version: 1, names: {}, ordering: { Peg: { spec: 'Wood' } } }, parts)
  setPartNames(withLibraryParts({ version: 1, names, ordering: { 'part:a': { file: 'a.step' }, 'part:b': { file: 'b.step' } } }, parts))
  for (const id of ['a', 'b']) {
    const row = { name: 'Pin', componentId: 'part:' + id }
    assert.deepEqual(bomOrdering(row), { file: id + '.step' })
    assert.deepEqual(bomItemLinks(row), [{ title: 'File', url: id + '.step' }])
  }
  setPartNames(null)
  assert.equal(partOrdering('Pin__left', project), null)
  assert.deepEqual(partOrdering('Peg', project), { spec: 'Wood' })
})

test('a different library part at the same path and shape cannot inherit an occurrence or its words', () => {
  const occurrence = { path: 'Jig:1+Pin:1', comp: 'Pin', c: [0,0,0] }
  const old = { ...occurrence, occId: 'original', libraryId: 'a', geomId: 'geo_1', previousNames: ['Peg'] }
  const [manifest] = buildManifest('jig', [occurrence], { Pin: { geomHash: '1' } }, { Pin: 'pin.obj' },
    { oldManifest: { jig: { parts: [old] } }, libraryIds: new Map([['Pin', 'b']]) })
  const part = at(manifestParts(manifest), 0)
  assert.notEqual(part.occId, 'original')
  assert.equal(part.libraryId, 'b')
  assert.equal(part.previousNames, undefined)
})

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { PartNamesDocument } from '../../core/part-names.js'
import type { ManifestDocument } from '../../core/bom.js'
import { effectiveCopyContext } from '../../server/joins/copy.ts'
import { BomRules, bomItemsDocument } from '../../pipeline/bom_items.ts'
import { buildManifest, writeProjectManifest } from '../../pipeline/project_manifest.ts'
import { hardwarePackSteps, hardwarePackStepFile, libraryPartNames, LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV } from '../../pipeline/standard_components.ts'
import { configuredPage } from '../../scripts/download_page.ts'
import { at } from '../../server/checked.ts'
import { manifestParts } from '../../server/json_value.ts'
import { byCadName, partKeys } from '../../core/library-parts.ts'

Object.defineProperty(globalThis, 'location', { value: new URL('https://example.org/') })
const { calloutPartName, partDescription, partOrdering, setLibraryPartNames, setPartNames, tablePartName, withLibraryParts } = await import('../../core/part-names.js')
const { manualNameForComp, manualPartName } = await import('../../core/callout-name.js')
const { bomItemLinks, bomOrdering, bomRowsForOccurrences, bomRowNames, bomWithKits, itemDisplayName, sizedBomRows } = await import('../../core/bom.js')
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
    const manifest = JSON.parse(fs.readFileSync(oldManifestPath, 'utf8')) as ManifestDocument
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
    assert.deepEqual(page.configure?.partNames, { ...doc, libraryAliases: { [key]: [comp, ...part.previousNames as string[] ?? []] },
      ordering: { [key]: { spec: 'M6', seller: 'Shop', url: order.url } } })
  }
  write('packs/hardware.json', { toleranceMm: 0.1, parts: { Locator: { catalogue: '../unsafe',
    rotationRows: [[1,0,0],[0,1,0],[0,0,1]], translationMm: [0,0,0], placementBoxMm: [[0,0,0],[1,1,1]] } } })
  write('catalogue.json', { parts: { '../unsafe': { step: 'pin.step', boundsMm: [0,0,0,1,1,1], terms: { licence: 'MIT' } } } })
  assert.match(hardwarePackSteps('hardware').refused[0]?.reason ?? '', /not safe/)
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
  assert.equal(manualNameForComp('Pin__left'), 'Long')
  assert.equal(manualNameForComp('Pin__right'), 'Short')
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

test('a different length or a separate part never inherits the base purchase', t => {
  t.after(() => setPartNames(null))
  const parts = [{ comp: 'Nut', libraryId: 'n', rel: ['Rear:1', 'Nut:1'], occId: 'r' }]
  setPartNames(withLibraryParts({ version: 1, names: { 'part:m': 'Short motor', 'part:n': 'Front nut', 'Motor 350': 'Long motor' },
    ordering: { 'part:m': { file: 'short.step' }, 'part:n': { file: 'front.step' }, 'Motor 350': { file: 'long.step' } } }, parts))
  const sized = { at: { length: 300 }, bought: { Motor: { mm: 'length', name: 'Motor {mm}' } } }
  const motor = at(sizedBomRows([{ componentId: 'part:m', name: 'Motor' }], sized, { length: 350 }).rows, 0)
  assert.equal(tablePartName('Motor 350', bomRowNames(motor)), 'Long motor')
  assert.deepEqual(bomOrdering(motor), { file: 'long.step' })
  assert.deepEqual(bomItemLinks(motor), [{ title: 'File', url: 'long.step' }])
  const rules = new BomRules({ separateParts: [{ component: 'Nut', container: 'Rear', name: 'Rear nut' }] })
  const nut = at(bomRowsForOccurrences(bomItemsDocument(parts, rules), { jig: { parts } }, ['r']).rows, 0)
  assert.equal(nut.componentId, 'part:n@rear')
  assert.equal(manualNameForComp('Rear nut', bomRowNames(nut)), 'Rear nut')
  assert.equal(bomOrdering(nut), null)
  assert.deepEqual(bomItemLinks(nut), [])
  setPartNames({ version: 1, names: {}, ordering: { 'part:n@rear': { file: 'rear.step' } } })
  assert.deepEqual(bomOrdering(nut), { file: 'rear.step' })
})

test('earlier full and short CAD names only work for an unambiguous owner', t => {
  t.after(() => setPartNames(null))
  const parts = [
    { libraryId: 'a', comp: 'Socket__Panel', previousNames: ['M3__Panel', 'Shared__A', ''] },
    { libraryId: 'b', comp: 'Washer', previousNames: ['Shared__B', '  '] },
  ]
  const names = { M3: 'Button head', Shared: 'Wrong', '': 'Invalid' }
  const doc = withLibraryParts({ version: 1, names, ordering: { M3: { spec: 'M3' } } }, parts)
  setPartNames(doc)
  assert.equal(tablePartName('Socket'), 'Button head')
  assert.deepEqual(partOrdering('Socket__Panel'), { spec: 'M3' })
  assert.deepEqual(bomOrdering({ componentId: 'part:a', name: 'An alias' }), { spec: 'M3' })
  assert.equal(tablePartName('Washer'), null)
  setPartNames(withLibraryParts({ version: 1, names: { ...names, Socket: 'Current socket' },
    ordering: { Socket: { spec: 'Current spec' }, M3: { spec: 'Old spec' } } }, parts))
  assert.equal(manualNameForComp('Socket__Panel'), 'Current socket')
  assert.deepEqual(partOrdering('Socket__Panel'), { spec: 'Current spec' })
  assert.deepEqual(bomOrdering({ componentId: 'part:a', name: 'An alias' }), { spec: 'Current spec' })
  const copy = effectiveCopyContext('demo', { 'part:a': 'Screw' }, { libraryKeys: partKeys(parts) })
  assert.equal(copy.partNames?.['Socket'], 'Screw')
})

test('a remeshed catalogue entry keeps its occurrence and a copied instance shares the inherited ID', () => {
  const part = { comp: 'Pin', path: 'Jig:1+Seat:1', c: [0,0,0] }
  const old = { ...part, comp: 'Dowel', libraryId: 'p', geomId: 'geo_old', occId: 'first' }
  const [changed] = buildManifest('jig', [part], { Pin: { geomHash: 'new' } }, { Pin: 'p.obj' },
    { oldManifest: { jig: { parts: [old] } }, libraryIds: new Map([['Pin', ' p ']]) })
  assert.equal(at(manifestParts(changed), 0).occId, 'first')
  const [added] = buildManifest('jig', [part, { ...part, path: 'Jig:1+Before:1' }],
    { Pin: { geomHash: 'new' } }, { Pin: 'p.obj' }, { oldManifest: changed })
  assert.deepEqual(manifestParts(added).map(row => row.libraryId), ['p', 'p'])
  const [migrated] = buildManifest('jig', [part], { Pin: { geomHash: 'new' } }, { Pin: 'p.obj' },
    { oldManifest: { jig: { parts: [{ ...old, libraryId: undefined }] } }, libraryIds: new Map([['Pin', 'p']]), confirmedRenames: new Map([[part.path, 'first']]) })
  assert.deepEqual(at(manifestParts(migrated), 0).previousNames, ['Dowel'])
})

test('kit and donor counts follow the stable reference or the earlier name without sharing stock', () => {
  const part = { componentId: 'part:a', name: 'New', quantity: 5 }
  for (const key of ['part:a', 'Old']) {
    const table = withLibraryParts({
      version: 1, names: {},
      kits: [{ id: 'k', name: { '*': 'Pack' }, contents: { '*': { [key]: 2 } } }],
      donors: [{ id: 'donor', label: 'Old set', parts: [{ name: key, quantity: 1 }] }],
    }, [{ comp: 'New', libraryId: 'a', previousNames: ['Old'] }])
    const rows = bomWithKits([['Parts', [part, { ...part, componentId: 'part:b' }]]], {}, { table, cfg: {}, project: '', source: null }, 'donor').flatMap(([, items]) => items)
    assert.equal(rows.find(row => row.kit)?.kit?.items[0]?.quantity, 2)
    assert.equal(rows.find(row => row.donor)?.quantity, 1)
    assert.equal(rows.find(row => !row.donor && row.componentId === 'part:a')?.quantity, 2)
    assert.equal(rows.find(row => row.componentId === 'part:b')?.quantity, 5)
  }
})


test('a standalone download keeps legacy kit, donor and order references for distinct IDs and aliases', t => {
  t.after(() => setPartNames(null))
  const parts = [
    { occId: 'one', comp: 'Pin__left', libraryId: 'a', previousNames: ['Left'] },
    { occId: 'two', comp: 'Pin__right', libraryId: 'b', previousNames: ['Right'] },
    { occId: 'three', comp: 'Rod', libraryId: 'c', previousNames: ['Bar'] },
    { occId: 'four', comp: 'Other', libraryId: 'd', previousNames: ['Hidden'] },
  ]
  const data = parts.map(({ libraryId }, index) => ({ componentId: 'part:' + libraryId, category: 'Parts', quantity: 5, name: index < 2 ? 'Pin' : 'Alias' }))
  const occurrences = Object.fromEntries(parts.map(({ occId, libraryId }) => [occId, { item: 'part:' + libraryId }]))
  const matrix = { axes: [], rows: [] }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix, manifest: { demo: { parts } },
    bom: { data, occurrences }, withholding: { matrix, scene: {}, occurrences: new Set(['four']) },
    partNames: { version: 1, names: { Left: 'Left pin', Right: 'Right pin', Bar: 'Locator', Hidden: 'Withheld' },
      ordering: { Left: { spec: 'L' }, Right: { spec: 'R' }, Bar: { spec: 'M6' } },
      texts: { Bar: { description: 'Round' }, 'part:c': { name: 'Round bar' } },
      kits: [{ id: 'k', name: { '*': 'Pack' }, contents: { '*': { Left: 2 } } }],
      donors: [{ id: 'd', label: 'Old set', parts: [{ name: 'Left', quantity: 1 }] }] } })
  const table = JSON.parse(JSON.stringify(page.configure?.partNames)) as PartNamesDocument
  assert.ok(!JSON.stringify(table).includes('Hidden'))
  setPartNames(table)
  const items = data.slice(0, 3)
  assert.deepEqual(items.map(row => tablePartName(row.name, bomRowNames(row))), ['Left pin', 'Right pin', 'Round bar'])
  assert.deepEqual(items.map(row => bomOrdering(row)?.spec), ['L', 'R', 'M6'])
  assert.equal(partDescription('Alias', bomRowNames(at(items, 2))), 'Round')
  const rows = bomWithKits([['Parts', items]], {}, { table, cfg: {}, project: '', source: null }, 'd').flatMap(([, group]) => group)
  assert.equal(rows.find(row => row.kit)?.kit?.items[0]?.quantity, 2)
  assert.equal(rows.find(row => row.donor)?.quantity, 1)
  assert.equal(rows.find(row => !row.donor && row.componentId === 'part:a')?.quantity, 2)
  assert.equal(rows.find(row => row.componentId === 'part:b')?.quantity, 5)
})

test('a shared short name belongs to the plain part in guides, orders, kits and donor stock', t => {
  t.after(() => setPartNames(null))
  const parts = [
    { occId: 'one', comp: 'Pin__left', libraryId: 'a', previousNames: ['Left'] },
    { occId: 'two', comp: 'Pin__right', libraryId: 'b' },
    { occId: 'three', comp: 'Pin', componentId: 'plain' },
  ]
  const manifest = { demo: { parts } }
  const doc = { version: 1, names: { Pin: 'Plain pin', Left: 'Left pin' },
    texts: { Pin: { description: 'Plain' }, Left: { description: 'Left' } },
    callouts: { 'part:b': 'Right locator' },
    ordering: { Pin: { file: 'plain.step', spec: 'P' }, Pin__left: { file: 'left.step', spec: 'L' } },
    kits: [{ id: 'k', name: { '*': 'Pack' }, contents: { '*': { Pin: 1 } } }],
    donors: [{ id: 'd', label: 'Donor', parts: [{ name: 'Pin', quantity: 1 }] }] }
  const bom = bomItemsDocument(parts)
  const rows = bomRowsForOccurrences(bom, manifest, parts.map(part => part.occId)).rows
  const row = (id: string) => {
    const found = rows.find(item => item.componentId === id)
    assert.ok(found)
    assert.equal(found.name, 'Pin')
    return { ...found, quantity: 3 }
  }
  const left = row('part:a'), right = row('part:b'), plain = row('plain')
  const project = withLibraryParts(doc, parts)
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix: { axes: [], rows: [] }, manifest, bom, partNames: doc })
  const download = JSON.parse(JSON.stringify(page.configure?.partNames)) as PartNamesDocument
  for (const table of [project, download]) {
    setPartNames(table)
    assert.equal(manualNameForComp('Pin', bomRowNames(left)), 'Left pin')
    assert.equal(manualNameForComp('Pin', bomRowNames(right)), 'Right locator')
    assert.equal(partDescription('Pin', bomRowNames(left)), 'Left')
    assert.equal(partDescription('Pin', bomRowNames(right)), '')
    assert.equal(bomOrdering(left)?.spec, 'L')
    assert.equal(bomOrdering(right), null)
    assert.equal(bomOrdering(plain)?.spec, 'P')
    const allocated = bomWithKits([['Parts', [left, right, plain]]], {}, { table, cfg: {}, project: '', source: null }, 'd').flatMap(([, group]) => group)
    assert.equal(allocated.find(item => item.kit)?.kit?.items[0]?.componentId, 'plain')
    assert.equal(allocated.find(item => item.donor)?.componentId, 'plain')
  }
  setPartNames(project)
  assert.equal(manualNameForComp('Pin__right'), 'Right locator')
  assert.equal(manualNameForComp('Pin'), 'Plain pin')
  assert.deepEqual(bomItemLinks(left), [{ title: 'File', url: 'left.step' }])
  assert.deepEqual(bomItemLinks(right), [])
  assert.deepEqual(bomItemLinks(plain), [{ title: 'File', url: 'plain.step' }])
  setPartNames(withLibraryParts({ ...doc, callouts: {} }, parts))
  assert.equal(manualNameForComp('Pin__right'), 'Pin')
})

test('withholding a variant removes its names even when another occurrence keeps the library ID', () => {
  const parts = [
    { occId: 'one', comp: 'Cover__standard', libraryId: 'c', previousNames: ['Lid'] },
    { occId: 'occ|two', comp: 'Cover__heater', libraryId: 'c', previousNames: ['HeaterCap'] },
    { occId: 'three', comp: 'ActiveCover', libraryId: 'c' },
    { occId: 'four', comp: 'ActiveCover', libraryId: 'c' },
    { occId: 'five', comp: 'ActiveCover', libraryId: 'c' },
  ]
  const names = { ActiveCover: 'Heated part', Cover__standard: 'Standard', Cover__heater: 'Heated', HeaterCap: 'Hidden', Lid: 'Previous' }
  const matrix = { axes: [], rows: [] }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix, manifest: { demo: { parts } },
    bom: bomItemsDocument(parts), withholding: { matrix, scene: {}, occurrences: new Set(['two', 'three', 'four', 'five']) },
    partNames: { version: 1, names, callouts: names, ordering: { HeaterCap: { spec: 'Hidden' } }, texts: { Cover__heater: { name: 'Hidden' } } } })
  assert.ok(!JSON.stringify(page).includes('ActiveCover'))
  assert.deepEqual(page.configure?.partNames, {
    version: 1, libraryAliases: { 'part:c': ['Cover', 'Cover__standard', 'Lid'] },
    names: { Cover__standard: 'Standard', Lid: 'Previous' }, callouts: { Cover__standard: 'Standard', Lid: 'Previous' },
    ordering: {}, texts: {},
  })
})

test('the reference length keeps its formatted name, order, kit and donor on both pages', t => {
  t.after(() => {
    setPartNames(null)
    setLibraryPartNames(null)
  })
  const parts = [{ occId: 'r1', comp: 'Linear rail 300mm__Front_Right', libraryId: 'rail' }]
  const sized = { at: { build_z: 250 }, bought: { 'Linear rail': { mm: 300, per: { build_z: 1 }, name: 'Linear rail {mm} mm' } } }
  const bom = bomItemsDocument(parts, new BomRules({ aliases: { 'Linear rail 300mm': 'Linear rail' }, sized }))
  const name = 'Linear rail 300 mm'
  const doc = { version: 1, names: { 'part:rail': 'Rail', 'Linear rail 300mm': 'Linear rail' },
    ordering: { [name]: { spec: '300 mm' }, 'Linear rail 350 mm': { spec: '350 mm' } },
    kits: [{ id: 'k', name: { '*': 'Pack' }, contents: { '*': { [name]: 1 } } }],
    donors: [{ id: 'd', label: 'Donor', parts: [{ name, quantity: 1 }] }] }
  const manifest = { demo: { parts } }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix: { axes: [], rows: [] }, manifest, bom, partNames: doc })
  const download = JSON.parse(JSON.stringify(page.configure?.partNames)) as PartNamesDocument
  const rows = bomRowsForOccurrences(bom, manifest, ['r1']).rows
  const rail = (build_z: number) => at(sizedBomRows(rows, sized, { build_z }).rows, 0)
  const base = rail(250), longer = rail(300)
  assert.equal(base.componentId, 'part:rail')
  assert.equal(longer.componentId, 'part:rail@350')
  setLibraryPartNames({ version: 1, names: { 'part:rail': 'Rail' } })
  for (const table of [withLibraryParts(doc, parts), download]) {
    setPartNames(table)
    assert.equal(itemDisplayName('', name, bomRowNames(base)), name)
    assert.equal(bomOrdering(base)?.spec, '300 mm')
    assert.equal(bomOrdering(longer)?.spec, '350 mm')
    const allocated = bomWithKits([['Parts', [{ ...base, quantity: 2 }]]], {}, { table, cfg: {}, project: '', source: null }, 'd').flatMap(([, group]) => group)
    assert.equal(allocated.find(item => item.kit)?.kit?.items[0]?.quantity, 1)
    assert.equal(allocated.find(item => item.donor)?.quantity, 1)
    setPartNames({ ...table, names: { ...table?.names, [name]: '300 mm rail' } })
    assert.equal(itemDisplayName('', name, bomRowNames(base)), '300 mm rail')
  }
})

test('merged exports resolve exact geometry and variant keys before the common CAD name', async t => {
  const { MODEL_STATE, setModel } = await import('../../core/state-model.js')
  const before = MODEL_STATE.registry
  t.after(() => {
    setPartNames(null)
    setModel('registry', before)
  })
  const parts = [
    { occId: 'a', comp: 'Nut__geo_111111111111', libraryId: 'a' },
    { occId: 'b', comp: 'Nut__geo_222222222222', libraryId: 'b' },
    { occId: 'c', comp: 'Nut__variant_square', libraryId: 'c' },
    { occId: 'd', comp: 'Nut' },
  ]
  setModel('registry', new Map(parts.map(part => ['occ|' + part.occId, { name: 'Nut', comp: part.comp, meshes: [] }])))
  const names = { Nut: 'Plain', 'part:a': 'Hex', 'part:b': 'Lock', 'part:c': 'Square' }
  const doc = { version: 1, names, callouts: names, ordering: { 'part:a': { spec: 'Hex' }, 'part:b': { spec: 'Lock' }, 'part:c': { spec: 'Square' } } }
  setPartNames(withLibraryParts(doc, parts))
  assert.deepEqual(parts.map(({ occId }) => manualPartName('occ|' + occId)), ['Hex', 'Lock', 'Square', 'Plain'])
  for (const { comp, occId } of parts.slice(0, 3)) {
    const expected = manualPartName('occ|' + occId)
    assert.equal(tablePartName(comp + ':2'), expected)
    assert.equal(calloutPartName(comp), expected)
    assert.equal(partOrdering(comp)?.spec, expected)
    assert.equal(byCadName(names, partKeys(parts))[comp], expected)
  }
})

test('a shared hidden base never becomes the label of a surviving library purchase', () => {
  const parts = [
    { occId: 'one', comp: 'Cover__geo_111', libraryId: 'c' },
    { occId: 'two', comp: 'Heater__v1', libraryId: 'c' },
    { occId: 'three', comp: 'Heater__v1', libraryId: 'c' },
    { occId: 'four', comp: 'Heater__v2', componentId: 'other' },
    { occId: 'five', comp: 'Cover__geo_222', libraryId: 'b' },
  ]
  const matrix = { axes: [], rows: [] }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix, manifest: { demo: { parts } }, bom: bomItemsDocument(parts),
    withholding: { matrix, scene: {}, occurrences: new Set(['two', 'three', 'four']) },
    partNames: { version: 1, names: { Cover__geo_111: 'Standard', Heater: 'Heated' }, ordering: { Heater: { spec: 'Hidden' } } } })
  const data = (page.configure?.bom as { data: Array<{ name: string }> }).data
  assert.deepEqual(data.map(row => row.name), ['Cover', 'Cover'])
  assert.doesNotMatch(JSON.stringify(page), /Heater|Hidden|Heated/)
})

test('derived purchases use the selected label even when another occurrence already owns it', t => {
  t.after(() => setPartNames(null))
  const parts = [
    { occId: 'short', comp: 'Rail 300mm', libraryId: 'short' },
    { occId: 'long', comp: 'Rail 350mm', libraryId: 'long' },
    { occId: 'rear', comp: 'Nut', libraryId: 'n', previousNames: ['Rear nut'], rel: ['Rear:1', 'Nut:1'] },
  ]
  const sized = { at: { z: 250 }, bought: { 'Rail 300mm': { mm: 300, per: { z: 1 }, name: 'Rail {mm}mm' } } }
  const bom = bomItemsDocument(parts, new BomRules({ sized, separateParts: [{ component: 'Nut', container: 'Rear', name: 'Rear nut' }] }))
  const manifest = { demo: { parts } }
  const doc = { version: 1, names: { 'Rail 350mm': 'Long rail', 'Rear nut': 'Square nut' },
    ordering: { 'Rail 350mm': { spec: '350 mm', file: 'rail.step' }, 'Rear nut': { spec: 'Rear' }, 'part:n': { spec: 'Front' } },
    kits: [{ id: 'k', name: { '*': 'Pack' }, contents: { '*': { 'Rail 350mm': 1 } } }],
    donors: [{ id: 'd', label: 'Old set', parts: [{ name: 'Rear nut', quantity: 1 }] }] }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix: { axes: [], rows: [] }, bom, manifest, partNames: doc })
  const download = JSON.parse(JSON.stringify(page.configure?.partNames)) as PartNamesDocument
  const rows = sizedBomRows(bomRowsForOccurrences(bom, manifest, ['short', 'rear']).rows, sized, { z: 300 }).rows
  const rail = at(rows.filter(row => row.componentId === 'part:short@350'), 0)
  const nut = at(rows.filter(row => row.componentId === 'part:n@rear'), 0)
  for (const table of [withLibraryParts(doc, parts), download]) {
    setPartNames(table)
    assert.equal(tablePartName('Rail 350mm', bomRowNames(rail)), 'Long rail')
    assert.equal(tablePartName('Rear nut', bomRowNames(nut)), 'Square nut')
    assert.equal(bomOrdering(rail)?.spec, '350 mm')
    assert.equal(bomOrdering(nut)?.spec, 'Rear')
    const allocated = bomWithKits([['Parts', rows]], {}, { table, cfg: {}, project: '', source: null }, 'd').flatMap(([, group]) => group)
    assert.equal(allocated.find(item => item.kit)?.kit?.items[0]?.componentId, rail.componentId)
    assert.equal(allocated.find(item => item.donor)?.componentId, nut.componentId)
    if (table !== download) assert.deepEqual(bomItemLinks(rail), [{ title: 'File', url: 'rail.step' }])
  }
})

test('downloads take aliases only from visible BOM occurrences and exclude shared plain keys', () => {
  const parts = [
    { occId: 'helper', comp: '_Helper', libraryId: 'c' },
    { occId: 'one', comp: 'Cover_raw__std', libraryId: 'c' },
    { occId: 'two', comp: 'Heater_raw__v1', libraryId: 'c' },
    { occId: 'three', comp: 'Heater_raw__v1', libraryId: 'c' },
    { occId: 'four', comp: 'Pin__geo_111', libraryId: 'p' },
    { occId: 'five', comp: 'Pin', componentId: 'plain' },
  ]
  const matrix = { axes: [], rows: [] }
  const names = { Cover: 'Standard', Pin__geo_111: 'Locator', Pin: 'Hidden pin', 'Heater cover': 'Hidden cover', _Helper: 'Hidden helper' }
  const bom = bomItemsDocument(parts, new BomRules({ aliases: { Cover_raw: 'Cover', Heater_raw: 'Heater cover' } }))
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix, manifest: { demo: { parts } }, bom,
    withholding: { matrix, scene: {}, occurrences: new Set(['two', 'three', 'five']) },
    partNames: { version: 1, names, callouts: names, ordering: { Pin: { spec: 'Hidden' }, 'Heater cover': { spec: 'Secret' } } } })
  const data = (page.configure?.bom as { data: Array<{ name: string }> }).data
  assert.deepEqual(data.map(row => row.name).sort(), ['Cover', 'Pin'])
  assert.doesNotMatch(JSON.stringify(page), /Helper|Heater|Hidden|Secret/)
  assert.deepEqual((page.configure?.partNames as PartNamesDocument).names, { Cover: 'Standard', Pin__geo_111: 'Locator' })
})

test('an exact library name wins over a sibling base without lending its ID to the sibling', t => {
  t.after(() => setPartNames(null))
  const exact = { occId: 'one', comp: 'Nut', libraryId: 'a', previousNames: ['Old'] }
  const variant = { occId: 'two', comp: 'Nut__geo_111', libraryId: 'b' }
  const plain = { occId: 'three', comp: 'Nut__custom', componentId: 'other' }
  const doc = { version: 1, names: { 'part:a': 'Hex nut', 'part:b': 'Lock nut' },
    callouts: { 'part:a': 'Hex', 'part:b': 'Lock' }, texts: { 'part:a': { description: 'Hexagonal' } },
    ordering: { 'part:a': { spec: 'Hex' }, 'part:b': { spec: 'Lock' } } }
  for (const parts of [[exact, variant, plain], [plain, variant, exact]]) {
    setPartNames(withLibraryParts(doc, parts))
    assert.equal(manualNameForComp('Nut'), 'Hex nut')
    assert.equal(manualNameForComp('Nut__geo_111'), 'Lock nut')
    assert.equal(manualNameForComp('Nut__custom'), 'Nut')
    assert.equal(partDescription('Nut'), 'Hexagonal')
    assert.equal(partDescription('Nut__custom'), '')
    assert.equal(calloutPartName('Nut'), 'Hex')
    assert.equal(partOrdering('Nut')?.spec, 'Hex')
    assert.equal(partOrdering('Nut__custom'), null)
    assert.equal(byCadName(doc.names, partKeys(parts))['Nut'], 'Hex nut')
  }
  const parts = [exact, { ...plain, comp: 'Nut__geo_222' }]
  setPartNames(withLibraryParts(doc, parts))
  assert.equal(manualNameForComp('Nut__geo_222'), 'Nut')
  const legacy = { version: 1, names: { Nut: 'Standard nut' }, ordering: { Nut: { spec: 'Standard' } } }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix: { axes: [], rows: [] }, manifest: { demo: { parts } },
    bom: bomItemsDocument(parts), partNames: legacy })
  for (const table of [withLibraryParts(legacy, parts), page.configure?.partNames]) {
    setPartNames(table)
    const row = { name: 'Nut', componentId: 'part:a' }
    assert.equal(tablePartName('Nut', bomRowNames(row)), 'Standard nut')
    assert.equal(bomOrdering(row)?.spec, 'Standard')
  }
})

test('ordinary rows do not inherit an unrelated library order through their display name', t => {
  t.after(() => setPartNames(null))
  const parts = [{ comp: 'Motor', libraryId: 'm', previousNames: ['Old motor'] }]
  const doc = { version: 1, names: { 'part:m': 'Library motor', Motor: 'Plain motor' },
    texts: { 'part:m': { description: 'Library description' } },
    ordering: { 'part:m': { spec: 'Library', file: 'motor.step' }, Motor: { spec: 'Plain' } } }
  setPartNames(withLibraryParts(doc, parts))
  for (const row of [{ componentId: 'asm:motor' }, { componentId: 'cmp_short@350' }, { componentId: 'plain', cadNames: ['Motor'] }, {}]) {
    const item = { ...row, name: 'Motor' }
    assert.equal(tablePartName('Motor', bomRowNames(item)), 'Plain motor')
    assert.equal(partDescription('Motor', bomRowNames(item)), '')
    assert.equal(bomOrdering(item)?.spec, 'Plain')
    assert.deepEqual(bomItemLinks(item), [])
  }
  assert.equal(tablePartName('Motor'), 'Library motor')
})

test('download pages retain stable ordering and text for only the lengths of listed purchases', t => {
  t.after(() => setPartNames(null))
  const parts = [{ occId: 'm', comp: 'Motor', libraryId: 'm' }, { occId: 'n', comp: 'Nut', libraryId: 'n' }]
  const sized = { at: { length: 300 }, bought: { Motor: { mm: 'length', name: 'Motor {mm}' } } }
  const bom = bomItemsDocument(parts, new BomRules({ sized }))
  const names = { 'part:m@350.5': 'Long motor', 'part:m@rear': 'Hidden rear', 'part:n@350': 'Hidden nut' }
  const doc = { version: 1, names, callouts: names, ordering: { 'part:m@350.5': { spec: 'Long' } },
    texts: { 'part:m@350.5': { description: '350.5 mm' } } }
  const manifest = { demo: { parts } }
  const { page } = configuredPage({ project: 'demo', label: 'Demo', matrix: { axes: [], rows: [] }, manifest, bom, partNames: doc })
  assert.doesNotMatch(JSON.stringify(page), /Hidden/)
  const row = at(sizedBomRows(bomRowsForOccurrences(bom, manifest, ['m']).rows, sized, { length: 350.5 }).rows, 0)
  for (const table of [withLibraryParts(doc, parts), page.configure?.partNames]) {
    setPartNames(table)
    assert.equal(tablePartName('Motor 350.5', bomRowNames(row)), 'Long motor')
    assert.equal(partDescription('Motor 350.5', bomRowNames(row)), '350.5 mm')
    assert.equal(bomOrdering(row)?.spec, 'Long')
  }
})

test('a plain custom part never uses the catalogue entry or order of its exact sibling', t => {
  t.after(() => {
    setPartNames(null)
    setLibraryPartNames(null)
  })
  const parts = [{ comp: 'Nut', libraryId: 'a' }, { comp: 'Nut__custom' }]
  const names = { Nut: 'Hex nut' }
  setPartNames(withLibraryParts({ version: 1, names, texts: { Nut: { description: 'Hexagonal' } },
    callouts: { Nut: 'Hex' }, ordering: { Nut: { file: 'hex.step' } } }, parts))
  setLibraryPartNames({ version: 1, names: { ...names, 'part:a': 'Hex nut' } })
  assert.equal(tablePartName('Nut'), 'Hex nut')
  assert.equal(tablePartName('Nut__custom'), null)
  assert.equal(partDescription('Nut__custom'), '')
  assert.equal(partOrdering('Nut__custom'), null)
  assert.equal(calloutPartName('Nut__custom'), null)
  assert.equal(manualNameForComp('Nut__custom'), 'Nut')
  assert.equal(byCadName(names, partKeys(parts))['Nut__custom'], undefined)
})

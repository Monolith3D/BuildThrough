import { FIXTURE_BASE, registryWithFixture } from './enclosure_fixture.support.ts';
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { emptyGraph, normalizeJoin } from '../../server/joins/model.ts'
import type { Problem } from '../../server/joins/model.ts'
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts'
import { paramsKey } from '../../server/joins/project.ts'
import { buildModel } from '../../server/joins/resolve.ts'
import { compileGraph } from '../../server/joins/compile.ts'
import { readSizeRecipe, recipeSample, sizePlayback } from '../../server/joins/sizes.ts'
import type { Vec3 } from '../../server/joins/vec.ts'
import type { SizeRecipe } from '../../core/size-recipe.ts'
import type { NarrationDuplicatePattern, TimelineSequence } from '../../core/stage-timeline.ts'

globalThis.location = { search: '?builder=1', pathname: '/builder.html' } as Location
globalThis.window = {} as Window & typeof globalThis
const { sizeMovesAt, sizePlaybackProblems } = await import('../../core/size-recipe.js')
const { setConfiguration } = await import('../../core/state-configuration.js')
const { setMatrix } = await import('../../core/state-matrix.js')
const { SEQUENCE_STATE, setSequence } = await import('../../core/state-sequence.js')
const { setModel } = await import('../../core/state-model.js')
const { setDimensionSurfaceGate } = await import('../../core/dimensions.js')
const { PARAMETRIC_SURFACE, setSizeDocuments } = await import('../../core/size-documents.js')
const { syncParametricScene } = await import('../../core/parametric-scene.js')
const THREE = await import('three')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-size-copies-'))
process.env['JOINS_STORE_DIR'] = path.join(root, 'store')
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state')
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions')
test.after(() => fs.rmSync(root, { recursive: true, force: true }))
fs.mkdirSync(path.join(root, 'core'))
for (const file of ['size-recipe.js', 'frame-model.js', 'slot-fastener.js', 'frame-placement.js', 'checked.js']) {
  fs.copyFileSync(path.resolve(import.meta.dirname, '../../core', file), path.join(root, 'core', file))
}
fs.writeFileSync(path.join(root, 'core', 'datasets.registry.json'), registryWithFixture())
const reference = { build_x: 250, build_y: 250, build_z: 250 }
const recipe: SizeRecipe = {
  format: 'monolith-size-recipe-v1', axis: 'family', families: { A: { tree: 'T', size: reference } },
  frame: { generator: 'frame', input: { tier: '2020', door: 'none', brackets: 'none' }, family: { A: 'FL' }, hold: { x: 'mid', y: 'mid', z: 'min' }, members: { A: { frame: 'bottom-x|front', frame_back: 'bottom-x|rear' } } },
  parts: { A: {} },
}
const occ = new Map<string, Occurrence>()
for (let i = 0; i < 4; i++) for (const insert of [false, true]) {
  const id = `${insert ? 'insert' : 'rail'}${i}`, center: Vec3 = [i * 1000, 0, insert ? 6 : 0]
  const half: Vec3 = insert ? [2, 2, 1] : [50, 20, 5]
  occ.set(id, { key: `occ|${id}`, occId: id, geomId: insert ? 'insert' : 'rail', name: insert ? 'Insert' : 'Rail', path: [id], scope: [],
    world: [[1, 0, 0, center[0]], [0, 1, 0, center[1]], [0, 0, 1, center[2]], [0, 0, 0, 1]],
    box: { min: center.map((v, k) => v - (half[k] ?? 0)) as Vec3, max: center.map((v, k) => v + (half[k] ?? 0)) as Vec3 },
    local: { min: half.map(v => -v) as Vec3, max: half }, center, fastener: null, deflection: null })
}
recipe.parts = { A: Object.fromEntries([...occ.keys()].map(id => [id, { x: id.startsWith('rail') ? ['min', 'max'] : 'mid', y: id.startsWith('rail') ? ['min', 'max'] : 'mid', z: 'min' }])) }
const frame = occ.get('rail0')
assert.ok(frame)
occ.set('frame', { ...frame, key: 'occ|frame', occId: 'frame', geomId: 'frame', name: 'Frame' })
occ.set('frame_back', { ...frame, key: 'occ|frame_back', occId: 'frame_back', geomId: 'frame', name: 'Frame',
  center: [0, 400, 0], world: [[1, 0, 0, 0], [0, 1, 0, 400], [0, 0, 1, 0], [0, 0, 0, 1]],
  box: { min: [-50, 380, -5], max: [50, 420, 5] } })
const recipeDir = path.join(root, FIXTURE_BASE)
fs.mkdirSync(recipeDir, { recursive: true })
fs.writeFileSync(path.join(recipeDir, 'size_recipe.json'), JSON.stringify(recipe))
const params = { family: 'A', ...reference }
const sample: Sample = { key: paramsKey(params), params, family: 'family=A', label: 'A reference', code: 'A', evaluation: 'tree=T', occIds: new Set(occ.keys()), seatsHash: 'fixture', stored: true, seat: id => occ.get(id) }
const project: Project = { dataset: 'enclosure', projectId: 'enclosure', root, occ, samples: [sample], checkSamples: new Map([[sample.family, sample]]),
  space: { axes: [{ id: 'family', values: ['A'] }], dimensions: Object.keys(reference).map(id => ({ id, min: 250, max: id === 'build_z' ? 250 : 600, step: 350, default: 250 })), source: 'declared' },
  connections: [], connectionsOf: new Map(), references: new Map(), evaluator: null, factsHash: 'fixture', contentHash: 'fixture', deflectionFile: '', omitted: new Set() }

for (const chaptered of [true, false]) for (const internalFirst of [false, true]) test(`compiler copy vectors reach size playback and the Builder ${chaptered ? 'with' : 'without'} chapters, ${internalFirst ? 'internal sample first' : 'reference only'}`, async () => {
  const internal = await recipeSample(project, recipe, 'A', { build_x: 600, build_y: 600, build_z: 250 })
  const testedProject = { ...project, samples: internalFirst ? [{ ...internal, label: 'A internal 600', evaluation: 'tree=internal600' }, sample] : [sample] }
  const graph = emptyGraph('enclosure'), problems: Problem[] = []
  const join = normalizeJoin({ id: 'prep', chapter: chaptered ? 'Prepare' : undefined, base: { part: { name: 'Rail' } }, inputs: [{ part: { name: 'Insert' }, how: { kind: 'place', dir: '+z', distance: 10 } }] }, problems)
  assert.ok(join)
  assert.deepEqual(problems, [])
  const install = normalizeJoin({ id: 'install', chapter: chaptered ? 'Assemble' : undefined, base: { part: { occ: ['frame'] } }, inputs: [{ result: 'prep', how: { kind: 'place', dir: '-y', distance: 30 } }] }, problems)
  assert.ok(install)
  assert.deepEqual(problems, [])
  graph.joins = [join, install]
  graph.presentation = { steps: { prep: { title: 'Fit the insert', copies: 'Prepare the remaining rails' }, install: { title: 'Fit the first rail', heads: ['Fit the second rail', 'Fit the third rail', 'Fit the last rail'] } } }
  const compile = (samples: Sample[], play?: Sample) => {
    const model = buildModel(testedProject, graph, samples)
    const played = play ? model.samples.filter(m => m.sample === play) : model.samples
    const compiled = compileGraph({ ...model, samples: played })
    assert.deepEqual(compiled.errors, [])
    assert.deepEqual(compiled.untitled, [])
    return compiled.doc['seq'] as TimelineSequence
  }
  const referencePattern = Object.values(compile([sample]).stageTimelines ?? {}).flatMap(s => s.narrationDuplicates ?? [])[0]
  assert.ok(referencePattern)
  const written = compile(testedProject.samples)
  Object.assign(written.authority ?? {}, { joinGraphRev: graph.rev })
  const offGrid = { build_x: 425, build_y: 425, build_z: 250 }
  const table = await sizePlayback(testedProject, graph, { offGrid: [offGrid] })
  assert.ok(table)
  assert.deepEqual(sizePlaybackProblems(table), [])
  const fam = table.families['A']
  assert.ok(fam)
  assert.deepEqual(fam.problems, [])
  assert.equal(fam.offGridMm, 0)
  const [stageId, stage] = Object.entries(written.stageTimelines ?? {}).find(([, s]) => s.narrationDuplicates?.length) ?? []
  assert.ok(stageId && stage)
  const pattern = stage.narrationDuplicates?.find(p => p.createdAtStepKey === referencePattern.createdAtStepKey && JSON.stringify(p.offset) === JSON.stringify(referencePattern.offset))
  if (internalFirst) assert.notEqual(pattern?.id, referencePattern.id, 'the stored 600 sample takes the first pattern id')
  const siblings = (stage.narrationDuplicates ?? []).filter(p => p !== pattern).map(p => ({ pattern: p, offset: [...p.offset], rowOffset: [...(p.rowOffset ?? [])] }))
  assert.ok(pattern)
  assert.ok((pattern.columns ?? 0) > 0, 'the compiler lays the bench copies in a grid')
  const baseOffset = [...pattern.offset], baseRow = [...(pattern.rowOffset ?? [])]
  // The producer uses the existing reader contract, including its zero-based move indexes.
  const copies = fam.copies?.[stageId]?.[pattern.id]
  assert.ok(copies?.offset !== undefined, 'the changing column vector is tabulated')
  assert.ok(copies.rowOffset !== undefined, 'the changing row vector is tabulated')
  const parsed = await readSizeRecipe(project)
  assert.ok(parsed)
  setDimensionSurfaceGate({ available: () => true, offered: () => true })
  setMatrix('MAT', { axes: [{ id: 'family', values: [{ code: 'A', default: true }] }], rows: [], dimensions: project.space.dimensions.map(d => ({ ...d, surface: PARAMETRIC_SURFACE })) } as never)
  setModel('registry', new Map([...occ].map(([id, part]) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...part.box.max.map((v, i) => v - (part.box.min[i] ?? 0))), new THREE.MeshBasicMaterial())
    mesh.position.set(...part.center)
    mesh.userData.seat = mesh.position.clone()
    return [part.key, { meshes: [mesh], name: part.name, occId: id }]
  })))
  setSequence('SEQ', written)
  setConfiguration('treeCfg', { family: 'A' })
  setConfiguration('cfgSize', { ...reference })
  setSizeDocuments({ recipe, playback: table, sections: new Map() })
  try {
    for (const size of [reference, { build_x: 600, build_y: 250, build_z: 250 }, { build_x: 250, build_y: 600, build_z: 250 }, { build_x: 600, build_y: 600, build_z: 250 }, offGrid]) {
      const at = await recipeSample(project, parsed, 'A', size)
      const native = compile([sample, at], at)
      const other: NarrationDuplicatePattern | undefined = Object.values(native.stageTimelines ?? {}).flatMap(s => s.narrationDuplicates ?? []).find(p => p.id === referencePattern.id)
      assert.ok(other)
      // The rails are long in X, so their copies lie side by side: columns step along Y, rows along X.
      if (size.build_x === 600) assert.notDeepEqual(other.rowOffset, baseRow)
      if (size.build_y === 600) assert.notDeepEqual(other.offset, baseOffset)
      const moves = sizeMovesAt(fam, size)
      assert.deepEqual(baseOffset.map((v, i): number => v + (moves[copies.offset ?? -1]?.[i] ?? 0)), other.offset)
      assert.deepEqual(baseRow.map((v, i): number => v + (moves[copies.rowOffset ?? -1]?.[i] ?? 0)), other.rowOffset)
      setConfiguration('cfgSize', size)
      syncParametricScene()
      assert.deepEqual(pattern.offset, other.offset, 'applyPlayback uses the generated column move')
      assert.deepEqual(pattern.rowOffset, other.rowOffset, 'applyPlayback uses the generated row move')
      for (const sibling of siblings) {
        assert.deepEqual(sibling.pattern.offset, sibling.offset, 'another stored sample keeps its column offset')
        assert.deepEqual(sibling.pattern.rowOffset, sibling.rowOffset, 'another stored sample keeps its row offset')
      }
    }
    setConfiguration('cfgSize', { ...reference })
    syncParametricScene()
    assert.deepEqual(pattern.offset, baseOffset)
    assert.deepEqual(pattern.rowOffset, baseRow)
    // A guide composed from this chapter beside retained older steps names no whole revision: the chapter's own binds
    // the table to it, and a guide that names neither keeps every point as written.
    const far = { build_x: 600, build_y: 600, build_z: 250 }, moves = sizeMovesAt(fam, far)
    const at = (authority: NonNullable<TimelineSequence['authority']>): { offset: number[]; rowOffset: number[] } => {
      setConfiguration('cfgSize', { ...reference })
      syncParametricScene()
      setSequence('SEQ', { ...written, authority })
      setConfiguration('cfgSize', far)
      syncParametricScene()
      return { offset: [...pattern.offset], rowOffset: [...(pattern.rowOffset ?? [])] }
    }
    const scoped = at({ version: 1, authoring: 'sequence', stages: { [stageId]: { joinGraphRev: graph.rev } } })
    assert.deepEqual(scoped.offset, baseOffset.map((v, i): number => v + (moves[copies.offset ?? -1]?.[i] ?? 0)), 'the chapter compiled from the table\'s revision is sized')
    assert.deepEqual(scoped.rowOffset, baseRow.map((v, i): number => v + (moves[copies.rowOffset ?? -1]?.[i] ?? 0)))
    assert.deepEqual(at({ version: 1, authoring: 'sequence' }), { offset: baseOffset, rowOffset: baseRow }, 'no revision, no table')
    assert.deepEqual(at({ version: 1, authoring: 'sequence', stages: { [stageId]: { joinGraphRev: graph.rev + 1 } } }), { offset: baseOffset, rowOffset: baseRow }, 'another revision\'s chapter')
    // The same guide rebound in place at the same size is sized again: the binding is part of what was applied.
    setConfiguration('cfgSize', { ...reference })
    syncParametricScene()
    const live = { ...written, authority: { version: 1 as const, authoring: 'sequence' as const, stages: { [stageId]: { joinGraphRev: graph.rev } } } }
    setSequence('SEQ', live)
    setConfiguration('cfgSize', far)
    syncParametricScene()
    assert.deepEqual(pattern.offset, scoped.offset, 'bound: sized')
    live.authority = { version: 1, authoring: 'sequence', stages: { [stageId]: { joinGraphRev: graph.rev + 1 } } }
    const revBefore = SEQUENCE_STATE.seqRev ?? 0
    syncParametricScene()
    assert.deepEqual([pattern.offset, pattern.rowOffset], [baseOffset, baseRow], 'rebound away in place: its points as written')
    assert.ok((SEQUENCE_STATE.seqRev ?? 0) > revBefore, 'and its playback compiled again from them')
    const revUnbound = SEQUENCE_STATE.seqRev ?? 0
    syncParametricScene()
    assert.equal(SEQUENCE_STATE.seqRev ?? 0, revUnbound, 'nothing to do the next time')
    live.authority = { version: 1, authoring: 'sequence', stages: { [stageId]: { joinGraphRev: graph.rev } } }
    syncParametricScene()
    assert.deepEqual(pattern.offset, scoped.offset, 'rebound back: sized again')
    setConfiguration('cfgSize', { ...reference })
    syncParametricScene()
  } finally { setSizeDocuments(null) }
})

test('a stage names the graph revision it was compiled from, within the sequence\'s own', async () => {
  const { validateStageTimelineSequence, sizeTableStages } = await import('../../core/stage-timeline.js')
  const seq = (authority: unknown) => ({ timelineVersion: 1, steps: [], stageOrder: ['a', 'b'], stageTimelines: { a: {}, b: {} }, groups: [], roleGroup: {}, authority }) as unknown as TimelineSequence
  const authorityProblems = (authority: unknown): string[] => validateStageTimelineSequence(seq(authority)).filter(e => e.includes('authority'))
  assert.deepEqual(authorityProblems({ version: 1, authoring: 'sequence', stages: { a: { joinGraphRev: 566 } } }), [])
  assert.deepEqual(authorityProblems({ version: 1, authoring: 'sequence', joinGraphRev: 566, stages: { a: { joinGraphRev: 566 }, b: { joinGraphRev: 566 } } }), [])
  assert.equal(authorityProblems({ version: 1, authoring: 'sequence', stages: { c: { joinGraphRev: 566 } } }).length, 1, 'not a stage of it')
  assert.equal(authorityProblems({ version: 1, authoring: 'sequence', stages: { a: { joinGraphRev: 'new' } } }).length, 1)
  assert.equal(authorityProblems({ version: 1, authoring: 'sequence', joinGraphRev: 565, stages: { a: { joinGraphRev: 566 } } }).length, 1, 'disagrees with the whole revision')
  assert.deepEqual([...sizeTableStages(seq({ version: 1, authoring: 'sequence', joinGraphRev: 566 }), 566)], ['a', 'b'])
  assert.deepEqual([...sizeTableStages(seq({ version: 1, authoring: 'sequence', stages: { b: { joinGraphRev: 566 } } }), 566)], ['b'])
  assert.deepEqual([...sizeTableStages(seq({ version: 1, authoring: 'sequence', stages: { b: { joinGraphRev: 565 } } }), 566)], [])
})

test('copy pattern anchoring refuses missing and ambiguous written matches', async () => {
  const { writtenCopyIds } = await import('../../server/joins/sizes.ts')
  const pattern = { id: 'local_1', createdAtStepKey: 'copies', copies: 3, columns: 2, offset: [110, 0, 0], rowOffset: [0, -50, 0] }
  const doc = (patterns: unknown[]) => ({ stageTimelines: { written_stage: { narrationDuplicates: patterns } } })
  const reference = { stageTimelines: { local_stage: { narrationDuplicates: [pattern] } } }
  const stages = new Map([['local_stage', 'written_stage']])
  const problems = new Set<string>()
  assert.deepEqual([...writtenCopyIds(reference, doc([{ ...pattern, id: 'written_2' }]), stages, problems)], [['written_stage\tlocal_1', 'written_2']])
  assert.deepEqual([...problems], [])
  for (const changed of [{ createdAtStepKey: 'other' }, { copies: 2 }, { columns: 3 }, { offset: [120, 0, 0] }, { rowOffset: [0, -60, 0] }]) {
    problems.clear()
    assert.equal(writtenCopyIds(reference, doc([{ ...pattern, ...changed, id: 'written_2' }]), stages, problems).size, 0)
    assert.deepEqual([...problems], ['COPY_PATTERN_MATCH written_stage/local_1: expected one written-guide pattern, found 0'])
  }
  problems.clear()
  assert.equal(writtenCopyIds(reference, doc([{ ...pattern, id: 'written_1' }, { ...pattern, id: 'written_2' }]), stages, problems).size, 0)
  assert.deepEqual([...problems], ['COPY_PATTERN_MATCH written_stage/local_1: expected one written-guide pattern, found 2'])
})

for (const toolParts of [['insert0'], ['insert0', 'insert1']]) test(`size playback accepts expanded samples with ${toolParts.length} tool stand-ins and preserves relative tracks`, async () => {
  const graph = emptyGraph('enclosure'), problems: Problem[] = []
  graph.joins = [
    { id: 'guide', verb: 'tool', base: { part: { occ: ['rail0'] } }, inputs: [{ part: { occ: toolParts }, how: { kind: 'place', dir: '-z', distance: 40 } }] },
    { id: 'push', base: { result: 'guide' }, inputs: [{ part: { occ: toolParts }, how: { kind: 'place', dir: '+z', distance: 25 } }] },
  ].map(raw => {
    const join = normalizeJoin(raw, problems)
    assert.ok(join)
    return join
  })
  assert.deepEqual(problems, [])
  graph.presentation = { steps: { guide: { title: 'Insert the temporary guide' }, push: { title: 'Push out the guide with the insert', heads: ['Push out the next guide with the insert'] } } }
  const compile = (play: Sample) => {
    const samples = play === sample ? [sample] : [sample, play]
    const model = buildModel(project, graph, samples)
    assert.deepEqual(model.problems.filter(p => !p.warning), [])
    for (const sm of model.samples) assert.deepEqual(sm.problems, [])
    const compiled = compileGraph({ ...model, samples: model.samples.filter((_, i) => i === samples.indexOf(play)) })
    assert.deepEqual(compiled.errors, [])
    assert.deepEqual(compiled.untitled, [])
    return compiled.doc['seq'] as TimelineSequence
  }
  const written = compile(sample)
  const [stageId, stage] = Object.entries(written.stageTimelines ?? {}).find(([, s]) => s.narrationDuplicates?.some(p => p.sourceTarget === 'occ|insert0')) ?? []
  assert.ok(stageId && stage, JSON.stringify(written.stageTimelines))
  const pattern = stage.narrationDuplicates?.find(p => p.sourceTarget === 'occ|insert0')
  assert.ok(pattern)
  const table = await sizePlayback(project, graph)
  assert.ok(table)
  const fam = table.families['A']
  assert.ok(fam)
  assert.deepEqual(fam.problems, [])
  const entry = fam.copies?.[stageId]?.[pattern.id]
  assert.equal(entry, undefined, 'this fixed tool approach needs no size move')
  const tokens = new Set((stage.narrationDuplicates ?? []).map(p => `tmpdup|${p.id}`))
  assert.equal(tokens.size, toolParts.length)
  const tracks = (seq: TimelineSequence) => Object.values(seq.stageTimelines ?? {}).flatMap(s => s.segments.flatMap(seg => seg.tracks ?? [])).filter(t => tokens.has(t.target))
  assert.ok(tracks(written).length)
  for (const size of [reference, { build_x: 600, build_y: 600, build_z: 250 }]) {
    const native = compile(await recipeSample(project, recipe, 'A', size))
    const other: NarrationDuplicatePattern | undefined = Object.values(native.stageTimelines ?? {}).flatMap(s => s.narrationDuplicates ?? []).find(p => p.id === pattern.id)
    assert.ok(other)
    assert.deepEqual(pattern.offset, other.offset, 'the fixed stand-in offset agrees at every size')
    assert.deepEqual(tracks(native), tracks(written), 'stand-in tracks need no size entries')
  }
})

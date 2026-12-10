// Which parts a solid catalog keeps (server/joins/solidcraft.ts catalogFrom): a part whose source geometry is at its
// Builder seat, by its placement or, when the Builder keeps the part in a frame of its own, by its geometry's box. Shaped
// on dense hardware stations, where matrix agreement alone kept 24 to 40 of 264 to 324 parts and the checks swept past
// the plates and screws they dropped. A stand-in OCCT worker answers each part's placement and box by its path.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import type { Mat } from '../../server/numeric.ts'
import type { Project, Sample, Seat } from '../../server/joins/project.ts'
import type { Vec3 } from '../../server/joins/vec.ts'
import { placementsFrame, seatGap, solidCatalog, testingWorker } from '../../server/joins/solidcraft.ts'

const WORKER = `import readline from 'node:readline';
const parts = JSON.parse(process.env['FAKE_PARTS'] ?? '{}');
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  const solids = Object.fromEntries(Object.entries(request.occ ?? {}).map(([occ, where]) => [occ, [{ hash: where, ...parts[where] }]]));
  process.stdout.write(JSON.stringify({ ok: true, solids, missing: [], why: {} }) + '\\n');
}
`

const moved = (x: number, y: number, z: number): Mat => [[1, 0, 0, x], [0, 1, 0, y], [0, 0, 1, z], [0, 0, 0, 1]]
const turnedZ = (deg: number, x: number, y: number, z: number): Mat => {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180)
  return [[c, -s, 0, x], [s, c, 0, y], [0, 0, 1, z], [0, 0, 0, 1]]
}
const box = (b: number[]) => ({ min: b.slice(0, 3) as Vec3, max: b.slice(3) as Vec3 })
/** A seat as the project makes it: its world and its own box, the seat box that box turned to the world. */
function seat(world: Mat, local: number[]): Seat {
  const corners: Vec3[] = []
  for (let k = 0; k < 8; k++) {
    const c = [k & 1 ? local[3] : local[0], k & 2 ? local[4] : local[1], k & 4 ? local[5] : local[2]].map(v => v ?? 0)
    corners.push([0, 1, 2].map(i => (world[i]?.[0] ?? 0) * (c[0] ?? 0) + (world[i]?.[1] ?? 0) * (c[1] ?? 0) + (world[i]?.[2] ?? 0) * (c[2] ?? 0) + (world[i]?.[3] ?? 0)) as Vec3)
  }
  const b = { min: [0, 1, 2].map(i => Math.min(...corners.map(c => c[i] ?? 0))) as Vec3, max: [0, 1, 2].map(i => Math.max(...corners.map(c => c[i] ?? 0))) as Vec3 }
  return { world, box: b, local: box(local), center: [0, 0, 0], fastener: null }
}

// The source: each part's first placement (row major) and its geometry's box, in the source frame.
const SOURCE: Record<string, { matrix: number[]; box: number[] }> = {
  'mount+plate:1': { matrix: moved(-91.5, 125.5, 0).flat(), box: [-205, 139, 8.5, -91.5, 203, 18.5] },
  // A screw 40 long along its source z at (100, 0, 50); the Builder keeps its axis along its own x.
  'mount+screw:1': { matrix: moved(100, 0, 50).flat(), box: [96, -4, 50, 104, 4, 90] },
  // A pulley 15 across and 20 long about z at (50, 0, 0); the Builder's frame for it is turned 30 degrees about z.
  'mount+pulley:1': { matrix: moved(50, 0, 0).flat(), box: [42.5, -7.5, 0, 57.5, 7.5, 20] },
  // A part captured at another corner: its source puts it 390 mm from its seat.
  'mount+corner:1': { matrix: moved(0, 0, 0).flat(), box: [0, 0, 0, 10, 10, 10] },
}
const SEATS: Record<string, Seat> = {
  plate: seat(moved(-91.5, 125.5, 0), [-113.5, 13.5, 8.5, 0, 77.5, 18.5]),
  screw: seat([[0, 0, -1, 100], [0, 1, 0, 0], [1, 0, 0, 50], [0, 0, 0, 1]], [0, -4, -4, 40, 4, 4]),
  pulley: seat(turnedZ(30, 50, 0, 0), [-7.5, -7.5, 0, 7.5, 7.5, 20]),
  corner: seat(moved(-390, 0, 0), [0, 0, 0, 10, 10, 10]),
}

function fixture(t: TestContext): { project: Project; sample: Sample } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'catalog-seats-'))
  const env = ['JOINS_CAD_SOURCE_ROOT', 'JOINS_CAD_SOURCE_KEY_ROOT', 'MONOLITH_STUDIO_STATE_ROOT', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'FAKE_PARTS']
  const was = env.map(key => process.env[key])
  t.after(() => {
    testingWorker.kill()
    testingWorker.setCommand(null)
    testingWorker.forgetCatalogs()
    env.forEach((key, i) => { if (was[i] === undefined) delete process.env[key]; else process.env[key] = was[i] })
    fs.rmSync(dir, { recursive: true, force: true })
  })
  delete process.env['JOINS_CAD_SOURCE_KEY_ROOT']
  delete process.env['STUDIO_NATIVE_OCCT_PYTHON']
  const worker = path.join(dir, 'worker.mjs')
  fs.writeFileSync(worker, WORKER)
  testingWorker.setCommand(() => ({ file: process.execPath, args: [worker] }))
  process.env['FAKE_PARTS'] = JSON.stringify(SOURCE)
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state')
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions')
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(dir, 'cad')
  fs.mkdirSync(path.join(dir, 'cad', 'mount'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'cad', 'mount', 'row@v1.step'), 'mount source bytes')
  const root = path.join(dir, 'app')
  const identityFile = path.join(root, 'variants', 'projects', 'fixture', 'fusion_identity.json')
  fs.mkdirSync(path.dirname(identityFile), { recursive: true })
  const at = (stepPath: string) => ({ station: 'mount', row: 'row', version: 1, path: stepPath })
  fs.writeFileSync(identityFile, JSON.stringify({ sources: [], occurrences: { plate: at('mount+plate:1'), screw: at('mount+screw:1'), pulley: at('mount+pulley:1'), corner: at('mount+corner:1') } }))
  const project = { root, projectId: 'fixture', dataset: 'fixture' } as Project
  const sample = { key: 'one', occIds: new Set(Object.keys(SEATS)), seat: (id: string) => SEATS[id] } as unknown as Sample
  return { project, sample }
}

test('a catalog keeps every part whose source geometry is at its seat, in whatever frame the Builder keeps it', async (t) => {
  const { project, sample } = fixture(t)
  const catalog = await solidCatalog(project, sample)
  assert.deepEqual([...catalog.solids.keys()].sort(), ['plate', 'pulley', 'screw'])
  assert.match(catalog.missing.get('corner') ?? '', /^its source placement is 390\.00 off the Builder seat$/)
  assert.deepEqual(catalog.frame?.translation, [0, 0, 0], 'the CAD root frame, which seats three of the four')
  // The kept solids stay where the source puts them, carried by the frame: the screw at its source placement.
  assert.deepEqual(catalog.solids.get('screw')?.[0]?.world, moved(100, 0, 50))
})

test('a part turned by another angle sits by its box centre and sides, and a part short of its seat does not', () => {
  const I = moved(0, 0, 0)
  const pulley = SOURCE['mount+pulley:1'] as { matrix: number[]; box: number[] }
  assert.equal(seatGap(I, pulley.matrix, pulley.box, SEATS['pulley'] as Seat).sits, true)
  // Only the toothed core (12 across) where the Builder shows the whole pulley (15 across): not this part.
  assert.equal(seatGap(I, pulley.matrix, [43.93, -6.07, 0, 56.07, 6.07, 20], SEATS['pulley'] as Seat).sits, false)
})

test('a preferred frame wins a tie and loses to a frame that seats more parts', () => {
  const placed = new Map([['plate', SOURCE['mount+plate:1']?.matrix as number[]], ['screw', SOURCE['mount+screw:1']?.matrix as number[]]])
  const boxes = new Map([['plate', SOURCE['mount+plate:1']?.box as number[]], ['screw', SOURCE['mount+screw:1']?.box as number[]]])
  const off = moved(0, 0, 5)
  assert.deepEqual(placementsFrame(placed, boxes, id => SEATS[id], [off])?.frame, moved(0, 0, 0), 'the frame seating both beats one seating neither')
  const plateOnly = new Map([['plate', placed.get('plate') as number[]]])
  const plateFrame = moved(0, 0, 0)
  assert.equal(placementsFrame(plateOnly, boxes, id => SEATS[id], [plateFrame])?.frame, plateFrame, 'a preferred frame that seats as many is kept as it is')
})

test('the frame fit stops early and still picks the frame weighing every candidate picks', () => {
  // placementsFrame as it was, weighing every candidate frame against every part.
  const gap = (a: Mat, b: Mat): number => {
    let rot = 0
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) rot = Math.max(rot, Math.abs((a[i]?.[j] ?? 0) - (b[i]?.[j] ?? 0)))
    return Math.hypot((a[0]?.[3] ?? 0) - (b[0]?.[3] ?? 0), (a[1]?.[3] ?? 0) - (b[1]?.[3] ?? 0), (a[2]?.[3] ?? 0) - (b[2]?.[3] ?? 0)) + 1000 * rot
  }
  const rows = (flat: number[]): Mat => [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => flat[i * 4 + j] ?? 0))
  const mul = (a: Mat, b: Mat): Mat => [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => [0, 1, 2, 3].reduce((s, k) => s + (a[i]?.[k] ?? 0) * (b[k]?.[j] ?? 0), 0)))
  const inverse = (m: Mat): Mat => { const r = (i: number, j: number) => m[j]?.[i] ?? 0, t = [m[0]?.[3] ?? 0, m[1]?.[3] ?? 0, m[2]?.[3] ?? 0]; const row = (i: number) => [r(i, 0), r(i, 1), r(i, 2), -(r(i, 0) * (t[0] ?? 0) + r(i, 1) * (t[1] ?? 0) + r(i, 2) * (t[2] ?? 0))]; return [row(0), row(1), row(2), [0, 0, 0, 1]] }
  const every = (placed: Map<string, number[]>, boxes: Map<string, number[]>, seats: Record<string, Seat>, prefer: Mat[]): Mat | null => {
    const parts = [...placed].flatMap(([id, flat]) => seats[id] ? [{ flat, box: boxes.get(id), seat: seats[id] }] : [])
    const implied = parts.map(p => mul(p.seat.world, inverse(rows(p.flat))))
    const near = (f: Mat) => gap(f, moved(0, 0, 0)) < 0.5
    const weighed: Mat[] = []
    let best: Mat | null = null, agree = 0
    for (const f of [...prefer, ...implied.filter(near), moved(0, 0, 0), ...implied.filter(f => !near(f))]) {
      if (weighed.some(h => gap(f, h) < 0.5)) continue
      weighed.push(f)
      const n = parts.filter(p => seatGap(f, p.flat, p.box, p.seat).sits).length
      if (n > agree) { agree = n; best = f }
    }
    return best
  }
  // Parts seated in a few frames of their own, some short of every seat, in seeded random scenes.
  let state = 7
  const random = (): number => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 }
  const frames = [moved(0, 0, 0), moved(40, 0, 0), turnedZ(90, 0, 25, 0), moved(0, 0, 0.3)]
  for (let scene = 0; scene < 60; scene++) {
    const placed = new Map<string, number[]>(), boxes = new Map<string, number[]>(), seats: Record<string, Seat> = {}
    for (let k = 0, n = 1 + Math.floor(random() * 9); k < n; k++) {
      const id = `p${k}`, at = moved(Math.round(random() * 200), Math.round(random() * 200), Math.round(random() * 50))
      const source = frames[Math.floor(random() * frames.length)] as Mat
      const local = [-5, -5, 0, 5, 5, 10 + Math.floor(random() * 10)]
      // The source placement: the seat carried back by the frame it is in, off by 2 mm one time in five.
      const flat = mul(inverse(source), at).flat()
      if (random() < 0.2) flat[3] = (flat[3] ?? 0) + 2
      placed.set(id, flat); boxes.set(id, local); seats[id] = seat(at, local)
    }
    const prefer = random() < 0.5 ? [frames[Math.floor(random() * frames.length)] as Mat] : []
    assert.deepEqual(placementsFrame(placed, boxes, id => seats[id], prefer)?.frame ?? null, every(placed, boxes, seats, prefer), `scene ${scene}`)
  }
})

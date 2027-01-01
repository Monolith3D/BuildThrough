// The rest lint (rest_lint.ts readRests) on a synthetic camera rig and mesh library, and the measure it rests on: the
// settled footprint of each face.
import assert from 'node:assert/strict';
import { test } from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { root } from './joins_boxes.support.ts'
import { faceFootprints, footprint, hullArea, readRests, viewJoinFacts } from '../../server/joins/rest_lint.ts';
import type { RestRig, ViewJoinFacts } from '../../server/joins/rest_lint.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import type { Join } from '../../server/joins/model.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { isPrintedPart, printPlateFaceOf } from '../../server/joins/ground.ts';
import type { MeshPlacements, Vec3 } from '../../server/frames/camera_path.ts';
import type { Mesh } from '../../server/joins/mesh_library.ts';
import { must } from '../../server/checked.ts';

/** The eight corners of a box as a flat point list (each corner once: the footprint reads only the points). */
const cornersOf = (lo: Vec3, hi: Vec3): number[] => [0, 1, 2, 3, 4, 5, 6, 7].flatMap(k => [k & 1 ? hi[0] : lo[0], k & 2 ? hi[1] : lo[1], k & 4 ? hi[2] : lo[2]]);
/** A box as a mesh whose vertices are its corners (two corners short of a closed shell is enough for the footprints). */
const boxMesh = (lo: Vec3, hi: Vec3): Mesh => { const c = cornersOf(lo, hi); return { tris: Float64Array.from([...c, (c[0] ?? 0), (c[1] ?? 0), (c[2] ?? 0)]), min: lo, max: hi }; };
const translate = ([x, y, z]: Vec3): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const placedBox = (geomId: string, lo: Vec3, hi: Vec3, at: Vec3 = [0, 0, 0]): MeshPlacements => {
  const box: [Vec3, Vec3] = [[lo[0] + at[0], lo[1] + at[1], lo[2] + at[2]], [hi[0] + at[0], hi[1] + at[1], hi[2] + at[2]]];
  const c = cornersOf(box[0], box[1]), corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map(k => [(c[3 * k] ?? 0), (c[3 * k + 1] ?? 0), (c[3 * k + 2] ?? 0)]);
  return { box, meshes: [{ geomId, matrix: translate(at), inverse: translate([-at[0], -at[1], -at[2]]) }], solids: [corners] };
};

test('the settled footprint: a phone with a camera bump lies on its back, a bar along its length', () => {
  // 150 x 75 x 8 with a 20 x 20 x 1.5 bump under one corner of its back.
  const phone = Float64Array.from([...cornersOf([0, 0, 0], [150, 75, 8]), ...cornersOf([5, 5, -1.5], [25, 25, 0])]);
  const { faces, band } = faceFootprints(phone);
  assert.equal(band, 4.5, '3 percent of its 150 mm length');
  assert.ok((faces.get('BOTTOM') ?? 0) >= 150 * 75, `on its back it settles on the whole back: ${faces.get('BOTTOM')}`);
  assert.ok((faces.get('LEFT') ?? 0) < 0.1 * (faces.get('BOTTOM') ?? 0), 'on its side it stands on a strip');
  assert.equal(footprint(phone, [0, 0, -1], 0.02), 400, 'within the contact distance alone it touches only by the bump');
  const bar = Float64Array.from(cornersOf([0, 0, 0], [300, 8, 8]));
  const barFaces = faceFootprints(bar).faces;
  assert.equal(barFaces.get('LEFT'), 64);
  assert.equal(barFaces.get('BOTTOM'), 2400);
  assert.equal(hullArea([[0, 0], [1, 0], [1, 1], [0, 1], [0.5, 0.5]]), 1);
});

/** A synthetic guide: each step its parts at its start and finish. */
interface StepSpec { key: string; parts: Map<string, MeshPlacements>; moving: string[] }
function rigOf(steps: StepSpec[]): RestRig {
  return {
    steps: () => steps.map(s => ({ key: s.key, title: s.key, stage: 'st', follows: false })), admits: () => true, measurable: () => true,
    scene: (_c, i) => { const s = must(steps[i], 'step'); return { start: [...s.parts.keys()], finish: [...s.parts.keys()], moving: s.moving }; },
    placements: (_c, i, _t, keys) => { const s = must(steps[i], 'step'); return keys ? new Map([...s.parts].filter(([k]) => keys.includes(k))) : new Map(s.parts); },
  };
}
const library = (geom: string): Mesh | null => {
  return geom === 'plate' ? boxMesh([0, 0, 0], [100, 60, 4]) : null;
};
const facts = (over: Partial<ViewJoinFacts> = {}): ViewJoinFacts => ({ hand: false, bench: true, grounds: false, restReason: '', ...over });
const run = (steps: StepSpec[], joins: Record<string, ViewJoinFacts>, joinOf: Record<string, string>) =>
  readRests(rigOf(steps), library, ['A'], new Map(Object.entries(joinOf)), new Map(Object.entries(joins)));

test('a unit resting on a small face without a reason is REST_NOT_LARGEST, with the largest face suggested', () => {
  const step = { key: 'js_rest', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] };
  const r = run([step], { j: facts({ grounds: true, face: 'LEFT' }) }, { js_rest: 'j' });
  const f = must(r.findings.find(x => x.code === 'REST_NOT_LARGEST'), JSON.stringify(r.findings));
  assert.equal(f.join, 'j');
  assert.ok(['TOP', 'BOTTOM'].includes(String(f.detail?.['largest'])));
  assert.deepEqual(run([step], { j: facts({ grounds: true, face: 'LEFT', restReason: 'the inserts go in from the left end' }) }, { js_rest: 'j' }).findings.filter(x => x.code === 'REST_NOT_LARGEST'), [], 'a written reason stands');
  assert.deepEqual(run([step], { j: facts({ grounds: true, face: 'BOTTOM' }) }, { js_rest: 'j' }).findings.filter(x => x.code === 'REST_NOT_LARGEST'), []);
  assert.deepEqual(run([step], { j: facts({ grounds: true, face: 'LEFT', hand: true }) }, { js_rest: 'j' }).findings.filter(x => x.code === 'REST_NOT_LARGEST'), [], 'a unit held in the hand rests on nothing');
});

test('hand: true on a unit with a stable resting face emits HAND_REST_HAS_STABLE_FACE, while a thin round rod stays clean', () => {
  const step = { key: 'js_hand', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] };
  const flat = run([step], { j: facts({ hand: true, face: 'BOTTOM', restReason: 'small part' }) }, { js_hand: 'j' });
  const f = must(flat.findings.find(x => x.code === 'HAND_REST_HAS_STABLE_FACE'), JSON.stringify(flat.findings));
  assert.equal(f.join, 'j');
  assert.equal(f.warning, true);
  assert.ok(['TOP', 'BOTTOM'].includes(String(f.detail?.['largest'])));
  assert.ok(Number(f.detail?.['footprintMm2']) >= 6000);
  assert.ok(Number(f.detail?.['tipDeg']) >= 10);

  const rodPts: number[] = [];
  for (let i = 0; i < 24; i++) {
    const a = (2 * Math.PI * i) / 24, x = 2.5 * Math.cos(a), y = 2.5 * Math.sin(a);
    rodPts.push(x, y, 0, x, y, 36);
  }
  const rodMesh: Mesh = { tris: Float64Array.from(rodPts), min: [-2.5, -2.5, 0], max: [2.5, 2.5, 36] };
  const rodStep = { key: 'js_rod', parts: new Map([['occ|rod', placedBox('rod', [-2.5, -2.5, 0], [2.5, 2.5, 36])]]), moving: [] };
  const rodRun = readRests(rigOf([rodStep]), g => g === 'rod' ? rodMesh : null, ['A'], new Map([['js_rod', 'j']]), new Map([['j', facts({ hand: true, face: 'BOTTOM', restReason: 'rolls on every face' })]]));
  assert.deepEqual(rodRun.findings, [], 'a thin round rod has no stable resting face so hand: true is clean');
});

test('a lone printed part resting on its print build-plate orientation is accepted (including with pre-installed hardware), while multi-part units without printFace still require largest footprint', () => {
  const lone = { key: 'js_rest', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] };
  assert.deepEqual(run([lone], { j: facts({ grounds: true, face: 'LEFT', printFace: 'LEFT' }) }, { js_rest: 'j' }).findings, [], 'lone printed part on its build-plate face needs no extra reason');
  const other = run([lone], { j: facts({ grounds: true, face: 'FRONT', printFace: 'LEFT' }) }, { js_rest: 'j' });
  const finding = must(other.findings.find(x => x.code === 'REST_NOT_LARGEST'), JSON.stringify(other.findings));
  assert.equal(finding.detail?.['printFace'], 'LEFT');
  assert.ok((finding.alternatives ?? []).some(a => a.includes('print build-plate')), JSON.stringify(finding.alternatives));

  const withInserts = { key: 'js_rest', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])], ['occ|insert', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] };
  assert.deepEqual(run([withInserts], { j: facts({ grounds: true, face: 'LEFT', printFace: 'LEFT' }) }, { js_rest: 'j' }).findings, [], 'lone printed part carrying pre-installed hardware keeps its build-plate exemption');
  assert.equal(run([withInserts], { j: facts({ grounds: true, face: 'LEFT' }) }, { js_rest: 'j' }).findings.filter(x => x.code === 'REST_NOT_LARGEST').length, 1, 'multi-part units without printFace still require largest footprint or a reason');

  assert.equal(printPlateFaceOf([[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]), 'BOTTOM');
  assert.equal(printPlateFaceOf([[0, 0, 1, 0], [0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 0, 1]]), 'LEFT');
  assert.equal(isPrintedPart({ dataset: 'synthetic', root: '/nonexistent' }, 'Printed_Corner_Bracket'), false)
  assert.equal(isPrintedPart({ dataset: 'synthetic', root: '/nonexistent' }, 'Steel_Rail_200'), false);
});

test('readRests excludes moving and unmeasurable parts, deduplicates steps and joins, enforces threshold and sorts findings by severity', () => {
  assert.equal(hullArea([[0, 0], [1, 1]]), 0, 'fewer than 3 points have zero area');
  const tiny = Float64Array.from(cornersOf([0, 0, 0], [1, 1, 1]));
  assert.equal(faceFootprints(tiny).band, 0.2, 'settle band floors at REST_SETTLE_MIN_MM');

  // A 100x60x4 plate (LEFT = 240, FRONT = 400, BOTTOM = 6000) beside a huge moving panel and an unmeasurable cover.
  const hugePanel = boxMesh([0, 0, 0], [500, 500, 500]);
  const squarePlate = boxMesh([0, 0, 0], [100, 75, 100]); // LEFT = 7500, BOTTOM = 10000 -> exact 0.75 boundary!
  const customLib = (geom: string): Mesh | null => geom === 'plate' ? boxMesh([0, 0, 0], [100, 60, 4])
    : geom === 'huge' ? hugePanel : geom === 'boundary' ? squarePlate : null;
  const steps: StepSpec[] = [
    { key: 'js_front', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])], ['occ|mover', placedBox('huge', [0, 0, 0], [500, 500, 500])], ['occ|ghost', placedBox('huge', [0, 0, 0], [500, 500, 500])]]), moving: ['occ|mover'] },
    { key: 'js_left', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] },
    { key: 'js_left_dup', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] },
    { key: 'js_boundary', parts: new Map([['occ|sq', placedBox('boundary', [0, 0, 0], [100, 75, 100])]]), moving: [] },
    { key: 'js_unadmitted', parts: new Map([['occ|plate', placedBox('plate', [0, 0, 0], [100, 60, 4])]]), moving: [] },
  ];
  const customRig: RestRig = {
    ...rigOf(steps),
    admits: (_c, i) => i !== 4,
    measurable: k => k !== 'occ|ghost',
  };
  const joinMap = new Map([['js_front', 'j_front'], ['js_left', 'j_left'], ['js_left_dup', 'j_left'], ['js_boundary', 'j_boundary'], ['js_unadmitted', 'j_unadmitted']]);
  const factMap = new Map<string, ViewJoinFacts>([
    ['j_front', facts({ grounds: true, face: 'FRONT' })],
    ['j_left', facts({ grounds: true, face: 'LEFT' })],
    ['j_boundary', facts({ grounds: true, face: 'LEFT' })],
    ['j_unadmitted', facts({ grounds: true, face: 'LEFT' })],
  ]);
  const res = readRests(customRig, customLib, ['A', 'B'], joinMap, factMap);
  assert.equal(res.steps, 4, 'unadmitted step is skipped and each admitted step is counted once across codes');
  assert.deepEqual(res.findings.map(f => f.join), ['j_left', 'j_front'], 'more severe footprint ratio sorts first, duplicate join is reported once, and exact 0.75 boundary passes');
  assert.ok((res.findings[0]?.score ?? 0) > (res.findings[1]?.score ?? 0));
  assert.equal(res.findings[0]?.warning, true);
  assert.equal(res.findings[1]?.detail?.['parts'], 1, 'moving and unmeasurable parts are excluded from the stationary unit');

  const filtered = readRests(customRig, customLib, ['A'], joinMap, factMap, new Set(['js_front']));
  assert.deepEqual(filtered.findings.map(f => f.join), ['j_front'], 'keys restricts which steps emit findings');
  assert.deepEqual(readRests(customRig, null, ['A'], joinMap, factMap).findings, [], 'null library produces no findings');

  // Default face falls back to BOTTOM, and a zero-area printFace cannot claim the build-plate exemption.
  const thinSheet = boxMesh([0, 0, 0], [100, 60, 0]);
  const thinLib = (geom: string): Mesh | null => geom === 'thin' ? thinSheet : null;
  const thinStep: StepSpec = { key: 'js_thin', parts: new Map([['occ|t', placedBox('thin', [0, 0, 0], [100, 60, 0])]]), moving: [] };
  assert.deepEqual(readRests(rigOf([thinStep]), thinLib, ['A'], new Map([['js_thin', 'j']]), new Map([['j', facts({ grounds: true })]])).findings, [], 'omitted face defaults to BOTTOM');
  assert.equal(readRests(rigOf([thinStep]), thinLib, ['A'], new Map([['js_thin', 'j']]), new Map([['j', facts({ grounds: true, face: 'LEFT', printFace: 'LEFT' })]])).findings.length, 1, 'zero-area chosen face is not exempt even when matching printFace');
});

test('viewJoinFacts computes bench chains, grounding, reasons, and lonePrintedFace across samples', () => {
  const rotLeft = [[0, 0, 1, 0], [0, 1, 0, 0], [-1, 0, 0, 0], [0, 0, 0, 1]];
  const ident = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const tilted = [[Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 1, 0, 0], [-Math.SQRT1_2, 0, Math.SQRT1_2, 0], [0, 0, 0, 1]];
  const makeOcc = (id: string, name: string, world: number[][], fastener = false): Occurrence => ({
    key: `occ|${id}`, occId: id, geomId: id, name, path: [id], scope: [],
    world, box: { min: [0, 0, 0], max: [10, 10, 10] }, local: { min: [0, 0, 0], max: [10, 10, 10] },
    center: [5, 5, 5], fastener: fastener ? ({ kind: 'screw' } as unknown as Occurrence['fastener']) : null, deflection: null,
  });
  const occ = new Map<string, Occurrence>([
    ['p1', makeOcc('p1', 'Printed_Bracket', rotLeft)],
    ['p2', makeOcc('p2', 'Printed_Cover', rotLeft)],
    ['hw', makeOcc('hw', 'M3_Insert', ident, true)],
    ['metal', makeOcc('metal', 'Steel_Rail', rotLeft)],
    ['tilt', makeOcc('tilt', 'Printed_Tilted', tilted)],
  ]);
  const sampleA = { key: 'A', seat: (id: string) => occ.get(id) } as unknown as Sample;
  const sampleB = {
    key: 'B',
    seat: (id: string) => id === 'p1' ? makeOcc('p1', 'Printed_Bracket', ident) : occ.get(id),
  } as unknown as Sample;
  const folder = path.join(root, 'variants', 'projects', 'synthetic')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'bom_rules.json'), JSON.stringify({ categories: { default: 'metal', rules: [{ cat: 'printed', namePattern: '^Printed_' }] } }))
  const project = { dataset: 'synthetic', root, occ, connections: [], connectionsOf: new Map() } as unknown as Project

  const joins = [
    { id: 'ref', verb: 'reference', chapter: 'C1' },
    { id: 'giv', verb: 'given', chapter: 'C1' },
    { id: 'lone', verb: 'install', chapter: 'C1', rests: { face: 'LEFT', reason: '  on plate  ' } },
    { id: 'cont_same', verb: 'install', chapter: 'C1', base: { result: 'lone' } },
    { id: 'cont_same_face', verb: 'install', chapter: 'C1', base: { result: 'lone' }, rests: { face: 'LEFT' } },
    { id: 'cont_flip', verb: 'install', chapter: 'C1', base: { result: 'lone' }, rests: { face: 'BACK', reason: ' flip ' } },
    { id: 'cont_null', verb: 'install', chapter: 'C2', base: { result: 'lone' }, rests: null },
    { id: 'cont_new_chap', verb: 'install', chapter: 'C2', base: { result: 'lone' } },
    { id: 'hand_join', verb: 'install', chapter: 'C1', rests: { hand: true } },
    { id: 'two_printed', verb: 'install', chapter: 'C1' },
    { id: 'metal_join', verb: 'install', chapter: 'C1' },
    { id: 'tilt_join', verb: 'install', chapter: 'C1' },
    { id: 'disagree', verb: 'install', chapter: 'C1' },
    { id: 'non_bench', verb: 'install', chapter: 'C1', rests: { face: 'LEFT' } },
    { id: 'cyc_a', verb: 'install', chapter: 'C1', base: { result: 'cyc_b' } },
    { id: 'cyc_b', verb: 'install', chapter: 'C1', base: { result: 'cyc_a' } },
    { id: 'consumer', verb: 'install', chapter: 'Fit', inputs: [
      { result: 'cont_same' }, { result: 'cont_same_face' }, { result: 'cont_flip' },
      { result: 'cont_null' }, { result: 'cont_new_chap' }, { result: 'hand_join' },
      { result: 'two_printed' }, { result: 'metal_join' }, { result: 'tilt_join' }, { result: 'disagree' },
    ] },
  ] as unknown as Join[];

  const nodeOf = (startParts: string[], baseParts: string[] = []) => ({ instances: [{ startParts, baseParts }] });
  const nodesA = new Map([
    ['lone', nodeOf(['p1', 'hw'])],
    ['cont_new_chap', nodeOf([], ['p1'])],
    ['two_printed', nodeOf(['p1', 'p2'])],
    ['metal_join', nodeOf(['metal'])],
    ['tilt_join', nodeOf(['tilt'])],
    ['disagree', nodeOf(['p1'])],
    ['non_bench', nodeOf(['p1'])],
  ]);
  const nodesB = new Map([['disagree', nodeOf(['p1'])]]);

  const model = {
    project,
    graph: { joins },
    chapterOf: new Map(joins.map(j => [j.id, j.chapter ?? null])),
    samples: [
      { sample: sampleA, nodes: nodesA },
      { sample: sampleB, nodes: nodesB },
    ],
  } as unknown as GraphModel;

  const map = viewJoinFacts(model);
  assert.equal(map.has('ref'), false, 'reference join is omitted');
  assert.equal(map.has('giv'), false, 'given join is omitted');

  assert.deepEqual(map.get('lone'), { face: 'LEFT', hand: false, bench: true, grounds: true, restReason: 'on plate', printFace: 'LEFT' }, 'lone printed part with hardware gets build-plate printFace');
  assert.deepEqual(map.get('cont_same'), { face: 'LEFT', hand: false, bench: true, grounds: false, restReason: '' }, 'same-chapter continuation inherits face without re-grounding');
  assert.deepEqual(map.get('cont_same_face'), { face: 'LEFT', hand: false, bench: true, grounds: false, restReason: '' }, 're-declaring the same face in-chain does not re-ground');
  assert.deepEqual(map.get('cont_flip'), { face: 'BACK', hand: false, bench: true, grounds: true, restReason: 'flip' }, 'changing face in-chain re-grounds and trims reason');
  assert.equal(map.get('cont_null')?.grounds, false, 'explicit rests: null does not ground across chapters');
  assert.deepEqual(map.get('cont_new_chap'), { face: undefined, hand: false, bench: true, grounds: true, restReason: '', printFace: 'LEFT' }, 'new-chapter bench continuation re-grounds and falls back to baseParts for printFace');
  assert.deepEqual(map.get('hand_join'), { face: 'BOTTOM', hand: true, bench: true, grounds: false, restReason: '' }, 'hand-held join uses handFace, never grounds, and gets no printFace');
  assert.equal(map.get('two_printed')?.printFace, undefined, 'two non-hardware printed parts do not qualify as lone printed part');
  assert.equal(map.get('metal_join')?.printFace, undefined, 'non-printed part does not get printFace');
  assert.equal(map.get('tilt_join')?.printFace, undefined, 'tilted printed part gets no printFace');
  assert.equal(map.get('disagree')?.printFace, undefined, 'disagreeing stored samples clear printFace');
  assert.equal(map.get('non_bench')?.bench, false);
  assert.equal(map.get('non_bench')?.printFace, undefined, 'non-bench join gets no printFace');
  assert.equal(map.get('cyc_a')?.bench, false, 'continuation cycles terminate cleanly');
  assert.equal(map.get('cyc_b')?.bench, false);
});

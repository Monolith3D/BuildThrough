// The shapes the Builder makes itself: extrusions, rails, panels and gaskets. Every one is checked by arithmetic: it is closed, it faces outward,
// its ends cover exactly the section, and its volume is that section times its length.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { at, must } from './checked.js';
import { DEFAULT_ARC_TOLERANCE_MM, DEFAULT_PROFILE_DIR, extrusionMesh, gasketLoops, gasketMesh, gasketStripLoops, gasketStripMesh, isSectionProfile, loopArea, meshVolumeMm3, panelLoops, panelMesh, profileFilePath, railHoles, railMesh, roundedRectLoop, sectionLoops, triangleCount, type GasketSpec, type MeshData, type PanelSpec, type RailSpec, type SectionLoop, type SectionProfile } from './profile-sweep.js';

interface ProfileFile extends SectionProfile { name: string; units: string; widthU_mm: number; widthV_mm: number; curveCount: number; lengthMm?: number; roundedCornerUV?: unknown; mountingFaceV_mm?: number }
const FOLDER = new URL('../tests/fixtures/frame/', import.meta.url), file = (name: string) => JSON.parse(readFileSync(new URL(name, FOLDER), 'utf8')) as ProfileFile, section = (id: string) => file(id + '.profile.json');
const near = (actual: number, expected: number, within: number, what: string) => { assert.ok(Math.abs(actual - expected) <= within, `${what}: ${actual}, not ${expected}`); };
const areaOf = (loops: SectionLoop[]) => loops.reduce((sum, { areaMm2 }) => sum + areaMm2, 0);

/** The outline comes first and runs one way round, the holes the other way, and none has a point twice. */
function outline(loops: SectionLoop[], holes: number, name: string): void {
  assert.deepEqual(loops.map(({ kind }) => kind), ['outer', ...Array<string>(holes).fill('hole')], name);
  for (const { points, areaMm2, kind } of loops) {
    assert.ok(points.length >= 3 && Math.min(...points.map(({ u, v }, i) => { const next = at(points, (i + 1) % points.length); return Math.hypot(next.u - u, next.v - v); })) > 1e-6, name);
    near(loopArea(points), areaMm2, 1e-9, name);
    assert.ok(kind === 'outer' ? areaMm2 > 0 : areaMm2 < 0, name);
  }
}
/** A closed solid of this size whose two ends have this area. Its volume follows from them, unless `cut` says that material is taken out. */
function solid(mesh: MeshData, name: string, { size: [width, height, length], area, ends, cut = false }: { size: [number, number, number]; area: number; ends: 'cutEnd' | 'face'; cut?: boolean }): void {
  const { positions, normals, indices, groups } = mesh, corner = (i: number) => [0, 1, 2].map(axis => at(positions, at(indices, i) * 3 + axis)) as [number, number, number], edges = new Map<string, number>();
  assert.deepEqual([normals.length, indices.length % 3, groups.map(({ material }) => material)], [positions.length, 0, [ends === 'face' ? 'edge' : 'body', ends]], name);
  assert.equal(groups.reduce((next, { start, count }) => { assert.equal(start, next, name); return next + count; }, 0), indices.length, 'every triangle has its material: ' + name);
  for (let i = 0; i < indices.length; i += 3) for (const [a, b] of [[0, 1], [1, 2], [2, 0]] as const) { const edge = [corner(i + a).join(), corner(i + b).join()].sort().join('|'); edges.set(edge, (edges.get(edge) ?? 0) + 1); }
  assert.ok([...edges.values()].every(count => count === 2), 'every edge joins two triangles: ' + name);
  const { start, count } = must(groups[1], 'the ends');
  let covered = 0;
  for (let i = start; i < start + count; i += 3) { const [a, b, c] = [corner(i), corner(i + 1), corner(i + 2)]; covered += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 4; }
  near(covered, area, area * 2e-6, 'its ends: ' + name);
  if (cut) assert.ok(meshVolumeMm3(mesh) > 0 && meshVolumeMm3(mesh) < area * length, name); else near(meshVolumeMm3(mesh), area * length, area * length * 1e-3, 'its volume: ' + name);
  const range = (axis: number) => { const values = [...positions].filter((_, i) => i % 3 === axis); return [values.reduce((a, b) => Math.min(a, b)), values.reduce((a, b) => Math.max(a, b))] as const; }, [x, y, z] = [range(0), range(1), range(2)];
  near(x[1] - x[0], width, 1e-3, 'its width: ' + name);
  near(y[1] - y[0], height, 1e-3, 'its height: ' + name);
  assert.deepEqual(z, [0, length], 'it stands on zero: ' + name);
  assert.ok(triangleCount(mesh) < (ends === 'face' ? 6000 : cut ? 8000 : 3000), `${name} is cheap to draw: ${triangleCount(mesh)}`);
}
const throws = (make: () => unknown, says: string) => { assert.throws(make, error => String((error as Error).message).includes(says), says); };

const EXTRUSIONS: [id: string, width: number, height: number, loops: number, length: number][] = [['2020', 20, 20, 2, 500], ['2040', 20, 40, 3, 370], ['4040', 40, 40, 5, 540], ['4040-rounded', 40, 40, 5, 540], ['1515', 15, 15, 2, 455]];
test('an extrusion is its section, as long as it is asked for', () => {
  const areas = EXTRUSIONS.map(([id, width, height, count, length]) => {
    const profile = section(id), loops = sectionLoops(profile), area = areaOf(loops);
    outline(loops, count - 1, id);
    assert.deepEqual([[profile.widthU_mm, profile.widthV_mm].sort(), profile.units, profile.curves.length], [[width, height].sort(), 'mm', profile.curveCount], id);
    solid(extrusionMesh(profile, length), id, { size: [profile.widthU_mm, profile.widthV_mm, length], area, ends: 'cutEnd' });
    return area;
  });
  assert.ok(at(areas, 0) > 100 && at(areas, 0) < 400 && at(areas, 1) > at(areas, 0) && at(areas, 2) > at(areas, 1));
  const triangles = [0.5, DEFAULT_ARC_TOLERANCE_MM, 0.005].map(tolerance => extrusionMesh(section('2020'), 500, tolerance)), off = triangles.map(mesh => Math.abs(meshVolumeMm3(mesh) / 500 - at(areas, 0)));
  assert.ok(triangleCount(at(triangles, 0)) < triangleCount(at(triangles, 1)) && triangleCount(at(triangles, 1)) < triangleCount(at(triangles, 2)) && at(off, 2) < at(off, 0), 'rounder shapes cost more and fit better');
});

test('a round corner stays round, and an arc of more than half a circle keeps its long way', () => {
  const round = (id: string) => at(sectionLoops(section(id)), 0).points.filter(({ u, v }) => u < 0 && v < 0 && Math.abs(Math.hypot(u, v) - 20) < 1e-3).length;
  assert.deepEqual(section('4040-rounded').roundedCornerUV, [-20, -20]);
  assert.ok(round('4040-rounded') >= 10 && round('4040') === 0);
  const line = (a: [number, number], b: [number, number]) => ({ t: 'line' as const, a, b });
  const loops = sectionLoops({ name: 'reflex', curves: [line([0, -10], [10, -10]), line([10, -10], [10, 10]), line([10, 10], [-10, 10]), line([-10, 10], [-10, -10]), line([-10, -10], [0, -10]), { t: 'arc', a: [2, 1], m: [-2.2360679775, 0], b: [2, -1] }, line([2, -1], [2, 1])] });
  assert.ok(at(loops, 1).points.length >= 12);
});

const railOf = (id: string, lengthMm: number, zMm: number[], counterboreDepthMm = 3.5): RailSpec => ({ section: section(id), lengthMm, holes: { zMm, throughDiaMm: 3.5, counterboreDiaMm: 6, counterboreDepthMm, leadInChamferMm: 0.2 } });
test('a rail is its section with one bore after the other', () => {
  for (const [id, width, height, pitch, depth] of [['rail-9', 9, 6.5, 20, 3.5], ['rail-12', 12, 8, 25, 4.5]] as const) {
    const profile = section(id), loops = sectionLoops(profile), area = areaOf(loops), of = (length: number, holes = railHoles(length, pitch)) => railMesh(railOf(id, length, holes, depth)), taken = (length: number) => area * length - meshVolumeMm3(of(length));
    outline(loops, 0, id);
    assert.deepEqual([profile.widthU_mm, profile.widthV_mm, profile.mountingFaceV_mm], [width, height, -height / 2]);
    const each = taken(300) / railHoles(300, pitch).length;
    for (const length of [120, 199, 200, 201, 300, 455, 650]) {
      solid(of(length), `${id}, ${length} mm`, { size: [width, height, length], area, ends: 'cutEnd', cut: true });
      near(taken(length), railHoles(length, pitch).length * each, area * length * 0.02, `the same for every hole of ${id}, ${length} mm`);
    }
    solid(of(pitch - 1, []), id + ' without a hole', { size: [width, height, pitch - 1], area, ends: 'cutEnd' });
  }
});

/** Holes along the four sides: `u` and `v` are how far out they are, one number or two that take turns. */
const around = (u: number[], along: number[], v: number[], across: number[]) => [-1, 1].flatMap(side => [...along.map((place, i) => ({ u: side * at(u, i % u.length), v: place })), ...across.map((place, i) => ({ u: place, v: side * at(v, i % v.length) }))]);
const plate = (widthMm: number, heightMm: number, thicknessMm: number, cornerRadiusMm: number, holes: PanelSpec['holes'] = []): PanelSpec => ({ widthMm, heightMm, thicknessMm, cornerRadiusMm, holeDiaMm: 5.5, holes });
const ring = (panel: PanelSpec, ringWidthMm: number, ringWidthVMm?: number): GasketSpec => ({ ...panel, ringWidthMm, ...(ringWidthVMm !== undefined && { ringWidthVMm }) });
const PANELS = [plate(404, 404, 3, 3, around([195], [-150, 0, 150], [195], [-120, 0, 120])), plate(554, 494, 3, 3, around([270], [-180, 0, 180], [240], [-180, 0, 180])), plate(444, 444, 5, 20, around([215, 195], [-150, -75, 0, 75, 150], [215, 195], [-120, 0, 120]))];
const GASKETS = [ring(plate(404, 404, 2, 3, around([195], [-120, 0, 120], [195], [-120, 0, 120])), 20, 20), ring(plate(444, 404, 2, 3, around([215, 195], [-120, 0, 120], [195], [-120, 0, 120])), 40, 20), ring(plate(524, 524, 2, 20, around([255, 235], [-150, 0, 150], [255, 235], [-150, 0, 150])), 40, 40)];
const STRIPS = [[370, [-120, 0, 120]], [470, [-180, -60, 60, 180]]].map(([width, places]) => plate(width as number, 20, 2, 0, (places as number[]).map(u => ({ u, v: 0 }))));
/** The area by the book: the plate without its corners, its opening and its holes. */
const byTheBook = ({ widthMm: w, heightMm: h, cornerRadiusMm: r, holeDiaMm: d, holes, ringWidthMm: a = 0, ringWidthVMm: b = a }: PanelSpec & Partial<GasketSpec>) => w * h - (4 - Math.PI) * r ** 2 - (a ? (w - 2 * a) * (h - 2 * b) : 0) - holes.length * Math.PI * (d / 2) ** 2;
const KINDS: [string, PanelSpec[], (spec: never) => SectionLoop[], (spec: never) => MeshData, number][] = [['panel', PANELS, panelLoops, panelMesh, 0], ['gasket', GASKETS, gasketLoops, gasketMesh, 1], ['strip', STRIPS, gasketStripLoops, gasketStripMesh, 0]];
for (const [kind, specs, loopsOf, meshOf, opening] of KINDS) test(`a ${kind} is cut to size, with all its holes`, () => {
  for (const spec of specs) {
    const name = `${kind} ${spec.widthMm} x ${spec.heightMm}`, loops = loopsOf(spec as never), area = areaOf(loops), arcs = 2 * Math.PI * (spec.cornerRadiusMm + spec.holes.length * spec.holeDiaMm / 2);
    outline(loops, spec.holes.length + opening, name);
    near(area, byTheBook(spec), DEFAULT_ARC_TOLERANCE_MM * arcs, name);
    solid(meshOf(spec as never), name, { size: [spec.widthMm, spec.heightMm, spec.thicknessMm], area, ends: 'face' });
  }
});

test('plates one can work out in the head', () => {
  const volumes: [MeshData, number][] = [[panelMesh(plate(100, 60, 3, 0)), 18000], [gasketMesh(ring(plate(200, 120, 2, 0), 40, 20)), 28800], [gasketMesh(ring(plate(100, 60, 2, 0), 20)), 9600], [gasketStripMesh(plate(370, 20, 2, 3)), 14800]];
  for (const [mesh, volume] of volumes) near(meshVolumeMm3(mesh), volume, 1e-3, String(volume));
  assert.equal(triangleCount(panelMesh(plate(100, 60, 3, 0))), 12, 'a box');
  assert.deepEqual(at(gasketLoops(ring(plate(200, 120, 2, 0), 40, 20)), 1).points.map(({ u, v }) => [u, v].join()).sort(), ['-60,-40', '-60,40', '60,-40', '60,40'], 'the opening leaves each side its own width');
  near(loopArea(roundedRectLoop(100, 60, 0, DEFAULT_ARC_TOLERANCE_MM)), 6000, 1e-9, 'square corners');
  assert.ok(loopArea(roundedRectLoop(100, 60, 10, DEFAULT_ARC_TOLERANCE_MM)) < 6000 - (4 - Math.PI) * 100 + 1, 'round ones');
  const inner = ring(plate(200, 120, 2, 3, [{ u: 70, v: 0 }]), 40, 20);
  near(meshVolumeMm3(gasketMesh(inner)), byTheBook(inner) * 2, DEFAULT_ARC_TOLERANCE_MM * 2 * Math.PI * (3 + 2.75) * 2, 'a hole anywhere in the ring');
});

test('the same shape is made the same, byte for byte', () => {
  const makes: (() => MeshData)[] = [() => extrusionMesh(section('4040'), 540), () => panelMesh(at(PANELS, 0)), () => gasketMesh(at(GASKETS, 0)), () => gasketStripMesh(at(STRIPS, 0)), () => railMesh(railOf('rail-9', 300, [10, 30]))];
  for (const make of makes) assert.deepEqual(make(), make());
});

test('a shape that cannot be made is refused, never made wrong', () => {
  const s2020 = section('2020'), rail = railOf('rail-9', 300, [10, 30]), bored = (holes: Partial<RailSpec['holes']>) => () => railMesh({ ...rail, holes: { ...rail.holes, ...holes } });
  throws(() => sectionLoops({ ...s2020, curves: s2020.curves.slice(1) }), 'does not close');
  throws(() => sectionLoops({ ...s2020, curves: [...s2020.curves, at(s2020.curves, 0)] }), 'does not close');
  throws(() => sectionLoops({ name: 'empty', curves: [] }), 'carries no curves');
  throws(() => extrusionMesh(s2020, 0), 'length');
  throws(() => sectionLoops(s2020, 0), 'arcToleranceMm');
  throws(() => sectionLoops({ name: 'flat', curves: [{ t: 'arc', a: [0, 0], m: [1, 0], b: [2, 0] }, { t: 'line', a: [2, 0], b: [0, 0] }] }), 'collinear');
  throws(bored({ counterboreDepthMm: 7 }), 'through-bore');
  throws(bored({ counterboreDiaMm: 3 }), 'wider');
  throws(bored({ counterboreDiaMm: 9 }), 'runs off');
  throws(bored({ zMm: [1] }), 'runs off');
  throws(() => railMesh({ ...rail, lengthMm: 0 }), 'rail length');
  throws(() => railMesh({ ...rail, section: s2020 }), 'void');
  for (const spec of [ring(plate(200, 120, 2, 3, [{ u: 50, v: 0 }]), 40, 20), ring(plate(100, 60, 2, 3, [{ u: 0, v: 0 }]), 20)]) throws(() => gasketMesh(spec), 'not in the gasket ring');
  throws(() => gasketStripMesh(plate(370, 20, 2, 0, [{ u: 184, v: 0 }])), 'not on the gasket strip');
});

test('a file is a section only when every line and arc of it is whole', () => {
  for (const name of readdirSync(FOLDER).filter(own => own.endsWith('.profile.json'))) assert.ok(isSectionProfile(file(name)), name);
  const line = { t: 'line', a: [0, 0], b: [1, 0] };
  assert.equal(isSectionProfile({ curves: [line] }), true);
  for (const wrong of [null, { curves: [] }, { curves: [{ ...line, b: [1] }] }, { curves: [{ t: 'arc', a: [0, 0], b: [1, 0] }] }, { curves: [{ t: 'circle', c: [0, 0], r: 0 }] }, { curves: [{ t: 'spline', a: [0, 0] }] }, { curves: [line], widthU_mm: '20' }]) assert.equal(isSectionProfile(wrong), false, JSON.stringify(wrong));
  assert.equal(profileFilePath('2020'), DEFAULT_PROFILE_DIR + '2020.profile.json');
});

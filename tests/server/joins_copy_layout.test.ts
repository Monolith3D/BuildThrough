// How a copies step lays out its render-only copies for the camera that shows them (server/joins/guide.ts copyGridFor,
// compile.ts layoutCopyGrids): the shape (copies per row, which bench axis the rows run along) that frames the copies
// largest in the Builder's 4:3 fit (framing.ts builderCamera), and the side each axis runs to, so that no copy flies
// in from the screen's right through the taught unit or lands left of it. Long parts lying across the screen stack
// into one line, each spanning the frame; compact parts take the grid nearest 4:3. Spacing stays as authored.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { emptyGraph, normalizeJoin, normalizeStepPresentation, normalizeChapters } from '../../server/joins/model.ts';
import type { Graph, Problem } from '../../server/joins/model.ts';
import { must, numAt } from '../../server/checked.ts';
import type { Occurrence, Project, Sample } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { compileGraph, layoutCopyGrids } from '../../server/joins/compile.ts';
import { copyGridFor, copyGridStats } from '../../server/joins/guide.ts';
import type { CopyGrid, CopyLayout } from '../../server/joins/guide.ts';
import { builderCamera, fitExtent, screenShift, translatedFitDistance, viewBasis } from '../../server/joins/framing.ts';
import type { Vec3 } from '../../server/joins/vec.ts';
import { gizmoView } from '../../core/gizmo-views.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-copy-layout-'));
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
type Json = Record<string, unknown>;

const view = (name: string): number[] => must(gizmoView(name), name);
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** Where copy n (1 to copies) of a grid stands from the unit (core/stage-timeline.ts narrationCopyOffset, slot 1). */
const copyAt = (g: CopyGrid, n: number): Vec3 => { const c = n % g.columns, r = Math.floor(n / g.columns); return [0, 1, 2].map(i => numAt(g.offset, i) * c + numAt(g.rowOffset, i) * r) as Vec3; };
/** Every copy's offset on the screen of a view: right and up. */
const onScreen = (g: CopyGrid, copies: number, q: number[]): [number, number][] => { const { right, up } = viewBasis(q); return Array.from({ length: copies }, (_, k) => { const o = copyAt(g, k + 1); return [dot(o, right), dot(o, up)]; }); };
/** The Builder fit's distance for a unit box and its copies: the smaller, the larger the copies in the 4:3 frame. */
const fitOf = (g: CopyGrid, copies: number, unit: Vec3, q: number[]): number => {
  const corners = [0, ...Array.from({ length: copies }, (_, k) => k + 1)].flatMap(n => { const o = n ? copyAt(g, n) : [0, 0, 0]; return Array.from({ length: 8 }, (_, k) => [0, 1, 2].map(i => numAt(o, i) + ((k >> i) & 1 ? 1 : -1) * numAt(unit, i) / 2) as Vec3); });
  return must(builderCamera(corners, q), 'fit').dist;
};

// A rail lying along CAD X on the floor, its copies stepping across it along -Y or along it: the default grid's axes.
const rail = (length: number, gap = 15): CopyLayout => ({ axes: [[0, -1, 0], [1, 0, 0]], steps: [20 + gap, length + gap], unit: [length, 20, 20], gap, parts: [] });

test('eight long rails seen across the frame stack into one line, each spanning it, not a three by three grid', () => {
  // From the front edge above, the rail runs across the screen.
  const q = view('FRONT+TOP');
  const chosen = must(copyGridFor(rail(283), 7, q), 'grid');
  const line = onScreen(chosen, 7, q);
  // One line: every copy steps across the rail only (along -Y or +Y), never along its length.
  for (let n = 1; n <= 7; n++) assert.equal(copyAt(chosen, n)[0], 0, JSON.stringify(chosen));
  assert.equal(chosen.rows * Math.min(chosen.columns, 8) >= 8 && (chosen.rows === 1 || chosen.columns === 1), true, JSON.stringify(chosen));
  // Down the screen, below the rail: none left of it, none above it.
  assert.ok(line.every(([x, y]) => Math.abs(x) < 1e-3 && y < 0), JSON.stringify(line));
  assert.equal(chosen.left + chosen.overlapping, 0);
  // Straight from the front, where the rails' depth does not show, no copy's rows meet the rail's at all.
  assert.equal(must(copyGridFor(rail(283), 7, view('FRONT')), 'grid').crossing, 0);
  // Each copy far larger than in the grid the compiler laid out before (3 by 3, columns across the rail).
  const before: CopyGrid = { offset: [0, -35, 0], rowOffset: [298, 0, 0], columns: 3 };
  assert.ok(chosen.dist < 0.5 * fitOf(before, 7, [283, 20, 20], q), JSON.stringify({ chosen: chosen.dist, before: fitOf(before, 7, [283, 20, 20], q) }));
  // Four side verticals the same: one line of four, not two by two.
  const four = must(copyGridFor(rail(283), 3, q), 'grid');
  assert.ok(four.rows === 1 || four.columns === 1, JSON.stringify(four));
  for (let n = 1; n <= 3; n++) assert.equal(copyAt(four, n)[0], 0, JSON.stringify(four));
  // Every size plays one layout: a longer rail chooses the same, written with its own steps.
  const longer = must(copyGridFor(rail(383), 7, q), 'grid');
  assert.deepEqual([longer.columns, longer.offset.map(Math.sign), longer.rowOffset.map(Math.sign)], [chosen.columns, chosen.offset.map(Math.sign), chosen.rowOffset.map(Math.sign)]);
});

test('a long rail standing up the screen lines its copies up side by side to its right', () => {
  // From the right edge, the rail along X runs up the screen and the default grid's -Y to the screen's left: its copies
  // go across it, to the right.
  const q = view('RIGHT+TOP');
  const chosen = must(copyGridFor(rail(283), 3, q), 'grid');
  const line = onScreen(chosen, 3, q);
  assert.ok(line.every(([x]) => x > 0), JSON.stringify({ chosen, line }));
  assert.equal(chosen.left + chosen.crossing, 0);
});

test('compact parts take the grid whose outline frames them largest, every copy to the right of the unit', () => {
  const cube: CopyLayout = { axes: [[0, -1, 0], [1, 0, 0]], steps: [80, 80], unit: [65, 65, 40], gap: 15, parts: [] };
  for (const name of ['FRONT+TOP', 'BACK+TOP', 'FRONT+RIGHT+TOP', 'BACK+LEFT+TOP']) {
    const q = view(name);
    const chosen = must(copyGridFor(cube, 7, q), name);
    // No single line of eight: the frame is 4:3.
    assert.ok(chosen.rows > 1 && chosen.columns > 1, `${name} ${JSON.stringify(chosen)}`);
    // No shape the grid could take frames the copies more than COPY_SIDE_SLACK larger.
    for (const columns of [2, 3, 4]) for (const along of [0, 1] as const) {
      const other: CopyGrid = { offset: cube.axes[along].map(v => v * 80) as Vec3, rowOffset: cube.axes[along === 0 ? 1 : 0].map(v => v * 80) as Vec3, columns };
      assert.ok(chosen.dist <= 1.25 * fitOf(other, 7, cube.unit, q) + 1e-6, `${name} ${columns}`);
    }
    // Every copy right of the unit or straight below it: the bridge flies them in from the right past nothing.
    assert.equal(chosen.left, 0, `${name} ${JSON.stringify(chosen)}`);
    assert.ok(onScreen(chosen, 7, q).every(([x]) => x > -1e-6), name);
  }
});

test('the fit of a grid read from the unit\'s extent is the Builder fit of every placed point', () => {
  let seed = 3; const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const points = Array.from({ length: 40 }, () => [rnd() * 80 - 40, rnd() * 30 - 15, rnd() * 60 - 30] as Vec3);
  for (const name of ['HOME', 'FRONT+TOP', 'BACK+LEFT+TOP', 'RIGHT+TOP']) {
    const q = view(name), extent = must(fitExtent(points, q), name);
    const offsets = Array.from({ length: 9 }, (_, k) => [(k % 3) * 95, -Math.floor(k / 3) * 45, 0] as Vec3);
    const placed = offsets.flatMap(o => points.map(p => [p[0] + o[0], p[1] + o[1], p[2] + o[2]] as Vec3));
    const want = must(builderCamera(placed, q), name).dist, got = translatedFitDistance(extent, offsets.map(o => screenShift(o, q)));
    assert.ok(Math.abs(got - want) < 1e-9 * want, `${name}: ${got} != ${want}`);
  }
});

test('a large copies step searches with bounded crossing work and every size reuses the memoized shape', () => {
  // 63 copies of a 30-part unit: the unbounded search took 11 to 18 s. Counting searches and crossing checks
  // guards that regression without timing a busy machine.
  let seed = 7; const rnd = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const parts = Array.from({ length: 30 }, () => { const c = [rnd() * 60 - 30, rnd() * 60 - 30, rnd() * 10 - 5], h = [2 + rnd() * 8, 2 + rnd() * 8, 1 + rnd() * 3]; return { min: c.map((v, i) => v - numAt(h, i)) as Vec3, max: c.map((v, i) => v + numAt(h, i)) as Vec3 }; });
  const plate = (step: number): CopyLayout => ({ axes: [[0, -1, 0], [1, 0, 0]], steps: [step, step], unit: [70, 70, 15], gap: 15, parts });
  copyGridFor(plate(85), 15, view('TOP'));
  for (const name of ['HOME', 'FRONT+TOP', 'BACK+LEFT+TOP']) {
    const before = copyGridStats();
    const chosen = must(copyGridFor(plate(85), 63, view(name)), name);
    const afterFirst = copyGridStats();
    assert.equal(afterFirst.searches, before.searches + 1, `${name} searches once`);
    assert.ok(afterFirst.crossingChecks - before.crossingChecks < 4000, `${name} pruned crossing checks (${afterFirst.crossingChecks - before.crossingChecks})`);
    const sized = must(copyGridFor(plate(120), 63, view(name)), name);
    const afterSized = copyGridStats();
    assert.equal(afterSized.searches, afterFirst.searches, `${name} reuses memoized shape without searching again`);
    assert.equal(afterSized.hits, afterFirst.hits + 1, `${name} records a memo hit`);
    assert.equal(afterSized.crossingChecks, afterFirst.crossingChecks, `${name} runs zero crossing checks on a memo hit`);
    assert.deepEqual([sized.columns, sized.offset.map(Math.sign), sized.rowOffset.map(Math.sign)], [chosen.columns, chosen.offset.map(Math.sign), chosen.rowOffset.map(Math.sign)]);
    assert.equal(Math.max(...sized.offset.map(Math.abs), ...sized.rowOffset.map(Math.abs)), 120);
  }
});

// A compiled guide: rails lying along CAD X on the floor, each drilled, taught once and shown done as copies.
interface Part { id: string; at: Vec3 }
const SIZE: Vec3 = [300, 20, 20];
function occurrence(p: Part): Occurrence {
  const half = SIZE.map(v => v / 2) as Vec3;
  return { key: `occ|${p.id}`, occId: p.id, geomId: 'geo_rail', name: 'rail', path: [p.id], scope: [], world: [[1, 0, 0, p.at[0]], [0, 1, 0, p.at[1]], [0, 0, 1, p.at[2]], [0, 0, 0, 1]],
    box: { min: p.at.map((v, i) => v - numAt(half, i)) as Vec3, max: p.at.map((v, i) => v + numAt(half, i)) as Vec3 }, local: { min: half.map(v => -v) as Vec3, max: half }, center: [...p.at] as Vec3, fastener: null, deflection: null };
}
function design(parts: Part[]): Project {
  const occ = new Map(parts.map(p => [p.id, occurrence(p)]));
  const samples: Sample[] = [{ key: 'frame=all', params: { frame: 'all' }, family: 'frame=all', label: 'all', code: 'all', evaluation: 'frame=all', occIds: new Set(parts.map(p => p.id)), seatsHash: 'all', stored: true, seat: (id: string) => occ.get(id) }];
  return { dataset: 'rails', projectId: 'rails', root, occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), references: new Map(),
    space: { axes: [{ id: 'frame', values: ['all'] }], dimensions: [], source: 'matrix' }, connections: [], connectionsOf: new Map(), evaluator: null, factsHash: 'one', contentHash: 'one', deflectionFile: '', omitted: new Set() } as unknown as Project;
}
fs.mkdirSync(path.join(root, 'variants', 'projects', 'rails'), { recursive: true });
fs.writeFileSync(path.join(root, 'variants', 'projects', 'rails', 'face_groups.json'), JSON.stringify({ format: 'monolith-face-groups-v1', groups: { fg_top: { geometry: 'geo_rail', mesh: 0, ranges: [[0, 4]] } } }));
interface Pattern { createdAtStepKey: string; copies: number; offset: Vec3; rowOffset: Vec3; columns: number }
function railGuide(count: number, viewName: string, layout?: unknown, cover?: unknown): { doc: Json; pattern: Pattern; q: number[]; layouts: ReturnType<typeof compileGraph>['copyLayouts'] } {
  const parts = Array.from({ length: count }, (_, i) => ({ id: `rail${i}`, at: [0, i * 100, 10] as Vec3 }));
  const graph: Graph = emptyGraph('rails'), problems: Problem[] = [];
  graph.joins = [must(normalizeJoin({ id: 'drill', verb: 'prepare', chapter: 'Drill the rails', base: { part: { occ: parts.map(p => p.id) } }, operations: [{ id: 'top', faces: parts.map(p => ({ part: { occ: [p.id] }, groups: ['fg_top'] })) }] }, problems), 'join')];
  assert.deepEqual(problems, []);
  graph.presentation = { steps: { drill: normalizeStepPresentation({ title: 'Drill the first rail', copies: 'Drill the other rails', camera: { view: viewName, reason: 'The rail lies across the frame' }, ...(layout ? {layout} : {}) }, 'drill', problems) } };
  assert.deepEqual(problems, []);
  if (cover !== undefined) graph.presentation.chapters = normalizeChapters({'Drill the rails':{cover}}, problems);
  assert.deepEqual(problems, []);
  const model = buildModel(design(parts), graph);
  assert.deepEqual(model.problems.filter(p => !p.warning), []);
  const out = compileGraph(model);
  assert.deepEqual(out.errors, []);
  const seq = out.doc['seq'] as { stageTimelines: Record<string, { narrationDuplicates?: Pattern[] }> };
  const pattern = must(Object.values(seq.stageTimelines).flatMap(s => s.narrationDuplicates ?? [])[0], 'copies');
  return { doc: out.doc, pattern, q: out.copyViews[pattern.createdAtStepKey] ?? [], layouts: out.copyLayouts };
}

test('the compiler lays a copies step out for the view it shows: eight rails across the frame in one line below the first', () => {
  const { pattern, q } = railGuide(8, 'FRONT+TOP');
  assert.equal(pattern.copies, 7);
  // The copies step keeps the authored view of the step before it.
  assert.deepEqual(q, view('FRONT+TOP'));
  for (let n = 1; n <= 7; n++) assert.equal(copyAt(pattern, n)[0], 0, JSON.stringify(pattern));
  assert.ok(onScreen(pattern, 7, q).every(([x, y]) => Math.abs(x) < 1e-3 && y < 0), JSON.stringify(pattern));
  // Spacing stays as authored: the rail's width and the 10 mm gap.
  assert.deepEqual([...new Set(Array.from({ length: 7 }, (_, k) => Math.abs(copyAt(pattern, k + 1)[1]) / (k + 1)))], [30]);
});

test('the compiler puts the copies to the screen right of the unit where the default grid ran them left', () => {
  // From the right edge, the default grid's columns (CAD -Y, across the rails) run to the screen's left.
  const { pattern, q } = railGuide(3, 'RIGHT+TOP');
  const line = onScreen(pattern, 2, q);
  assert.ok(line.every(([x]) => x > 0), JSON.stringify({ pattern, line }));
});

test('a copies step is laid out again for the camera finally shown, and size playback reuses those views', () => {
  const { doc, layouts, pattern } = railGuide(8, 'FRONT+TOP');
  // The camera tool or a later pass turns the step's view: the grids follow it (api.ts compileNow).
  const turned = view('RIGHT+TOP');
  const used = layoutCopyGrids(doc, layouts, { [pattern.createdAtStepKey]: turned });
  assert.deepEqual(used, { [pattern.createdAtStepKey]: turned });
  const seq = doc['seq'] as { stageTimelines: Record<string, { narrationDuplicates?: Pattern[] }> };
  const again = must(Object.values(seq.stageTimelines).flatMap(s => s.narrationDuplicates ?? [])[0], 'copies');
  assert.ok(onScreen(again, 7, turned).every(([x]) => x > 0), JSON.stringify(again));
  // Named views decide: a step they leave out keeps its grid without a camera.
  layoutCopyGrids(doc, layouts, {});
  const plain = must(Object.values(seq.stageTimelines).flatMap(s => s.narrationDuplicates ?? [])[0], 'copies');
  assert.deepEqual([plain.offset, plain.rowOffset, plain.columns], [layouts[0]?.grid.offset, layouts[0]?.grid.rowOffset, layouts[0]?.grid.columns]);
});

const authoredGrid = { offset: [0, -55, 0], rowOffset: [350, 0, 0], columns: 2 };
test('an authored completed-copy grid survives camera fitting and later layout passes', () => {
  const line = railGuide(4, 'TOP', {...authoredGrid,columns:0}).pattern;
  assert.equal(line.columns,undefined);
  assert.deepEqual(line.offset,authoredGrid.offset);
  const {doc, pattern, layouts} = railGuide(4, 'TOP', authoredGrid);
  assert.deepEqual([pattern.offset, pattern.rowOffset, pattern.columns], [authoredGrid.offset, authoredGrid.rowOffset, 2]);
  layoutCopyGrids(doc, layouts, {[pattern.createdAtStepKey]: view('RIGHT+TOP')});
  assert.deepEqual([pattern.offset, pattern.rowOffset, pattern.columns], [authoredGrid.offset, authoredGrid.rowOffset, 2]);
});
test('an authored completed-copy grid refuses overlapping copies or lifting off the bench', () => {
  for (const layout of [{...authoredGrid, offset:[0,-5,0]}, {...authoredGrid,offset:[0,-55,1]}]) {
    assert.throws(() => railGuide(4, 'TOP', layout), /COPY_LAYOUT_INVALID/);
  }
  for (const layout of [{...authoredGrid, columns:-1}, {...authoredGrid, offset:[0,0,0]}, {...authoredGrid, rowOffset:[0,0,NaN]}]) {
    const problems: Problem[]=[]; normalizeStepPresentation({layout}, 'drill', problems);
    assert.ok(problems.some(p=>p.code==='BAD_SHAPE'));
  }
});

test('a chapter can select its compiled completed-copy finish for its tile', () => {
  const {doc,pattern}=railGuide(4,'TOP',authoredGrid,{join:'drill',scene:'copies'});
  const sequence=doc['seq'] as {steps:Json[]};
  assert.deepEqual(sequence.steps.filter(s=>s['isStageThumbnail']).map(s=>s['key']), [pattern.createdAtStepKey]);
});


test('an authored single row compiles as a native line after camera relayout',async()=>{
 const {doc,pattern,layouts}=railGuide(4,'TOP',{...authoredGrid,columns:0});
 const {narrationCopyOffset}=await import('../../core/stage-timeline.ts');
 assert.equal(pattern.columns,undefined);assert.equal(pattern.rowOffset,undefined);
 for(let i=1;i<=3;i++)assert.deepEqual(narrationCopyOffset(pattern,i),[0,-55*i,0]);
 layoutCopyGrids(doc,layouts,{[pattern.createdAtStepKey]:view('RIGHT+TOP')});
 for(let i=1;i<=3;i++)assert.deepEqual(narrationCopyOffset(pattern,i),[0,-55*i,0]);
});

test('a repeated assembly whose body differs per build is copied once, with what both bodies carry', () => {
  // Two drives in each build, on a small or a large motor. The same worm goes onto either.
  const part = (id: string, name: string, at: Vec3, size: Vec3): Occurrence => ({ ...occurrence({ id, at }), geomId: name, name, local: { min: size.map(v => -v / 2) as Vec3, max: size.map(v => v / 2) as Vec3 },
    box: { min: at.map((v, i) => v - numAt(size, i) / 2) as Vec3, max: at.map((v, i) => v + numAt(size, i) / 2) as Vec3 } });
  const list = [0, 1].flatMap(i => [part(`small${i}`, 'small motor', [i * 200, 0, 0], [36, 36, 20]), part(`large${i}`, 'large motor', [i * 200, 0, 0], [42, 42, 20]), part(`worm${i}`, 'worm', [i * 200, 0, 15], [8, 8, 10])]);
  const occ = new Map(list.map(o => [o.occId, o]));
  const builds = ['a', 'b'].flatMap(cover => ['small', 'large'].map(motor => ({ motor, cover, key: `motor=${motor}|cover=${cover}` })));
  const samples = builds.map(({ motor, cover, key }): Sample => ({ key, params: { motor, cover }, family: key, label: key, code: key, evaluation: key, occIds: new Set([`${motor}0`, `${motor}1`, 'worm0', 'worm1']), seatsHash: key, stored: true, seat: (id: string) => occ.get(id) }));
  const project = { ...design([]), occ, samples, checkSamples: new Map(samples.map(s => [s.family, s])), space: { axes: [{ id: 'motor', values: ['small', 'large'] }, { id: 'cover', values: ['a', 'b'] }], dimensions: [], source: 'matrix' } } as unknown as Project;
  const graph: Graph = emptyGraph('rails'), problems: Problem[] = [];
  graph.joins = [must(normalizeJoin({ id: 'drive', name: 'Drive', chapter: 'Drives', base: { part: { occ: ['small0', 'large0', 'small1', 'large1'] } }, inputs: [{ part: { name: 'worm' }, how: { kind: 'place', dir: '-z', distance: 20 } }] }, problems), 'join')];
  graph.presentation = { steps: { drive: normalizeStepPresentation({ title: 'Mount the worm', copies: 'Repeat for the second drive' }, 'drive', problems) } };
  assert.deepEqual(problems, []);
  const out = compileGraph(buildModel(project, graph));
  assert.deepEqual(out.errors, []);
  const stage = must(Object.values((out.doc['seq'] as { stageTimelines: Record<string, { narrationDuplicates?: Pattern[]; segments: { stepKey: string; sets?: { id: string; members: string[] }[] }[] }> }).stageTimelines)[0], 'stage');
  const sets = stage.segments.flatMap(s => s.stepKey === 'js_drive_copies' ? s.sets ?? [] : []);
  assert.deepEqual(sets.map(s => s.members), [['occ|large0', 'occ|small0', 'occ|worm0']]);
  assert.equal(stage.narrationDuplicates?.length, 1);
  assert.equal(out.copyLayouts[0]?.layout.parts.length, 4, 'each body is laid out once, however many builds carry it');
  assert.equal(Math.max(...must(stage.narrationDuplicates?.[0], 'copy').offset.map(Math.abs)), 52, 'the larger body and the gap decide the distance');
});

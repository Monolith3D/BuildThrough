// Which end of a round part trails (its wide end: a knurl, a flange), read from its mesh (server/part_facts.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DIRECTIONAL_MINIMUM_MM, DIRECTIONAL_RADIUS_RATIO, leadingRadius, trailingEnd } from '../../server/studio_geometry_meshes.ts';
import { main as partFactsMain } from '../../scripts/part_facts.ts';
import { ASSEMBLY_FACTS_FORMAT, DIRECTIONAL_FACTS_FORMAT, FASTENER_FACTS_FORMAT, fastenerFact, writePartFacts } from '../../server/part_facts.ts';
import { PROJECTS_ENV, PROJECT_DOCUMENT, PROJECT_FORMAT, configureProjects } from '../../server/project_files.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { seedMatrixFromManifest } from '../../server/studio_matrix_seed.ts';
import { at, must } from '../../server/checked.ts';
import { box, writeGlb, type Mesh } from './glb.support.ts';

/** A turned profile about z: [z, radius] stations, each a ring of `segments` vertices. */
function turned(profile: [number, number][], segments: number[] | number = 24): Float64Array {
  const out: number[] = [];
  profile.forEach(([z, r], i) => {
    const n = Array.isArray(segments) ? segments[i] ?? 24 : segments;
    for (let k = 0; k < n; k++) { const a = (2 * Math.PI * k) / n; out.push(r * Math.cos(a), r * Math.sin(a), z); }
  });
  return Float64Array.from(out);
}
const axis = [0, 0, 1];

test('a flange or a knurl at one end trails, a pilot or a bare body leads', () => {
  // A flanged bearing: body radius 6.5 over 4 mm, flange 7.5 at +z.
  assert.deepEqual(trailingEnd(turned([[0, 6.5], [3, 6.5], [3, 7.5], [4, 7.5]]), axis), [0, 0, 1]);
  // The same flipped: the flange at -z.
  assert.deepEqual(trailingEnd(turned([[0, 7.5], [1, 7.5], [1, 6.5], [4, 6.5]]), axis), [0, 0, -1]);
  // A heat-set insert: a 2.15 pilot over its first quarter and more at -z, the 2.5 knurl up to +z (the measured M3xD5x4).
  assert.deepEqual(trailingEnd(turned([[0, 2.15], [1.1, 2.15], [1.3, 2.5], [4, 2.5]]), axis), [0, 0, 1]);
});

test('the leading radius is the narrow end\'s, the body a bore surrounds', () => {
  const r = leadingRadius(turned([[0, 6.5], [3, 6.5], [3, 7.5], [4, 7.5]]), axis);
  assert.ok(r !== null && Math.abs(r - 6.5) < 1e-9, String(r));
  const flipped = leadingRadius(turned([[0, 7.5], [1, 7.5], [1, 6.5], [4, 6.5]]), axis);
  assert.ok(flipped !== null && Math.abs(flipped - 6.5) < 1e-9, String(flipped));
});

test('a symmetric part has no side, whatever its chamfers or tessellation', () => {
  assert.equal(trailingEnd(turned([[0, 6.5], [5, 6.5]]), axis), null, 'a plain bearing');
  // Chamfered both ends, coarser at one end than the other.
  assert.equal(trailingEnd(turned([[0, 2.2], [0.3, 2.5], [3.7, 2.5], [4, 2.2]], [12, 12, 48, 48]), axis), null);
});

test('the ends differ by at least the ratio and the least difference in millimetres', () => {
  const r = 5, under = r * (DIRECTIONAL_RADIUS_RATIO - 0.01), over = r * (DIRECTIONAL_RADIUS_RATIO + 0.01);
  assert.equal(trailingEnd(turned([[0, r], [4, r], [4, under], [5, under]]), axis), null, 'below the ratio');
  assert.deepEqual(trailingEnd(turned([[0, r], [4, r], [4, over], [5, over]]), axis), [0, 0, 1], 'above the ratio');
  // A tiny part over the ratio but under the least difference has no side.
  const tiny = 1, wide = tiny * 1.1;
  assert.ok(wide - tiny < DIRECTIONAL_MINIMUM_MM);
  assert.equal(trailingEnd(turned([[0, tiny], [4, tiny], [4, wide], [5, wide]]), axis), null);
});

function turnedMesh(profile: [number, number][], segments = 24): Mesh {
  const vertices: number[][] = [];
  const faces: number[][] = [];
  for (const [z, r] of profile) {
    for (let k = 0; k < segments; k++) {
      const a = (2 * Math.PI * k) / segments;
      vertices.push([r * Math.cos(a), r * Math.sin(a), z]);
    }
  }
  for (let ring = 0; ring + 1 < profile.length; ring++) {
    const a0 = ring * segments, b0 = (ring + 1) * segments;
    for (let k = 0; k < segments; k++) {
      const k1 = (k + 1) % segments;
      faces.push([a0 + k, b0 + k, a0 + k1], [b0 + k, b0 + k1, a0 + k1]);
    }
  }
  return { vertices, faces };
}

test('a project says which of its parts are fasteners, and the join engine can screw them in', async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'part-facts-ext-'));
  const projectDir = path.join(scratch, 'screw-demo');
  const modelDir = path.join(projectDir, 'model');
  const derivedDir = path.join(modelDir, 'derived');
  fs.mkdirSync(derivedDir, { recursive: true });
  const savedProjects = process.env[PROJECTS_ENV];
  try {
    const screwMesh = turnedMesh([[0, 1.5], [10, 1.5], [10, 2.75], [13, 2.75]]);
    const insertMesh = turnedMesh([[0, 2.15], [1.1, 2.15], [1.3, 2.5], [4, 2.5]]);
    const bracketMesh = box([30, 20, 6]);
    const glb = writeGlb([['geo_screw', screwMesh], ['geo_insert', insertMesh], ['geo_bracket', bracketMesh]]);
    fs.writeFileSync(path.join(modelDir, 'shared.glb'), glb);
    const boundsOf = (mesh: Mesh): [number[], number[]] => [
      [0, 1, 2].map(i => Math.min(...mesh.vertices.map(v => v[i] ?? 0))),
      [0, 1, 2].map(i => Math.max(...mesh.vertices.map(v => v[i] ?? 0))),
    ];
    const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    const manifest = {
      'screw-demo:1': {
        doc: 'screw-demo', variant: 'screw-demo',
        objects: { 'M3x10 SHCS': 'geo_screw', 'M3xD5x4 threaded insert': 'geo_insert', Bracket: 'geo_bracket' },
        parts: [
          { occId: 'occ_screw', geomId: 'geo_screw', componentId: 'cmp_screw', name: 'M3x10 SHCS', comp: 'M3x10 SHCS', rel: ['Assembly:1', 'M3x10 SHCS:1'], path: 'Assembly:1+M3x10 SHCS:1', m: identity, c: [0, 0, 6.5] },
          { occId: 'occ_insert', geomId: 'geo_insert', componentId: 'cmp_insert', name: 'M3xD5x4 threaded insert', comp: 'M3xD5x4 threaded insert', rel: ['Assembly:1', 'M3xD5x4 threaded insert:1'], path: 'Assembly:1+M3xD5x4 threaded insert:1', m: identity, c: [0, 0, 2] },
          { occId: 'occ_bracket', geomId: 'geo_bracket', componentId: 'cmp_bracket', name: 'Bracket', comp: 'Bracket', rel: ['Assembly:1', 'Bracket:1'], path: 'Assembly:1+Bracket:1', m: identity, c: [0, 0, 0] },
        ],
      },
    };
    fs.writeFileSync(path.join(modelDir, 'manifest.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(derivedDir, 'bbox_index.json'), JSON.stringify({
      format: 'monolith-studio-bbox-index-v2',
      geometries: {
        geo_screw: { nodes: ['geo_screw'], bounds: boundsOf(screwMesh) },
        geo_insert: { nodes: ['geo_insert'], bounds: boundsOf(insertMesh) },
        geo_bracket: { nodes: ['geo_bracket'], bounds: boundsOf(bracketMesh) },
      },
    }));
    fs.writeFileSync(path.join(modelDir, 'decision_matrix.json'), JSON.stringify(seedMatrixFromManifest(manifest)));
    fs.writeFileSync(path.join(modelDir, 'appearances.json'), JSON.stringify({ schema: 1, materials: {}, aliases: {}, map: {} }));
    fs.writeFileSync(path.join(projectDir, PROJECT_DOCUMENT), JSON.stringify({
      format: PROJECT_FORMAT,
      id: 'screw-demo',
      registry: { label: 'Screw Demo', derived: { bom: false, provenance: false } },
      settings: {},
    }));

    let stdout = '';
    const partFacts = (...said: string[]): number => partFactsMain(['--projects', projectDir, 'screw-demo', ...said], text => { stdout += text; });
    assert.equal(partFacts(), 0);
    assert.match(stdout, /0 fasteners, 0 parts that go in one end first\nround parts the project says nothing about: M3x10 SHCS, M3xD5x4 threaded insert\n/, 'a name decides nothing');
    assert.equal(partFacts('--fastener', 'Bolt'), 1, 'a part the project does not have is refused');
    const code = partFacts('--fastener', '*SHCS', '--fastener', 'M3xD5x4 threaded insert');
    assert.equal(code, 0, stdout);
    assert.match(stdout, /2 fasteners, 1 parts that go in one end first\n$/);

    const factsPath = path.join(projectDir, 'guide', 'joins', 'facts.json');
    const dirPath = path.join(projectDir, 'guide', 'joins', 'directional.json');
    const factsDoc = JSON.parse(fs.readFileSync(factsPath, 'utf8')) as {
      format: string;
      parts: { fasteners: { format: string; geometries: Record<string, { axis: number[]; score: number; head: number[] | null }> } };
    };
    const dirDoc = JSON.parse(fs.readFileSync(dirPath, 'utf8')) as {
      format: string;
      geometries: Record<string, { axis: number[]; trailing: number[] | null; leadingRadius?: number }>;
    };
    assert.equal(factsDoc.format, ASSEMBLY_FACTS_FORMAT);
    assert.equal(factsDoc.parts.fasteners.format, FASTENER_FACTS_FORMAT);
    assert.ok(factsDoc.parts.fasteners.geometries['geo_screw']?.head, 'socket-head screw has a measured head direction');
    assert.ok(factsDoc.parts.fasteners.geometries['geo_insert'], 'threaded insert has fastener axis facts');
    assert.equal(factsDoc.parts.fasteners.geometries['geo_bracket'], undefined, 'bracket is not classified as a fastener');
    assert.equal(dirDoc.format, DIRECTIONAL_FACTS_FORMAT);
    assert.deepEqual(dirDoc.geometries['geo_insert']?.trailing, [0, 0, 1]);

    const original = fs.readFileSync(factsPath, 'utf8')
    const check = (status: number) => {
      stdout = ''
      assert.equal(partFacts('--check'), status, stdout)
      return stdout
    }
    check(0)
    assert.equal(partFacts('--check', '--neither', '*'), 2)
    assert.equal(fs.readFileSync(factsPath, 'utf8'), original)
    const geometries = { ...factsDoc.parts.fasteners.geometries, geo_lost: { axis: [0, 0, 0], head: null }, geo_screw: { axis, head: [0, 1, 0] } }
    const members = [{ occ: 'occ|occ_bracket', role: 'fastener' }, { occ: 'lost', role: 'clamped' }]
    const connections = { format: 'monolith-connections-v1', dataset: 'screw-demo', connections: [{ id: 'joint', kind: 'fastens', status: 'verified', members }] }
    const broken = { ...factsDoc, connections, parts: { fasteners: { ...factsDoc.parts.fasteners, geometries } } }
    fs.writeFileSync(factsPath, JSON.stringify(broken))
    const reported = check(1)
    for (const field of ['geo_lost names no CAD geometry', 'geo_lost.axis', 'geo_screw.head', 'needs a fastener axis for geo_bracket', 'occ names no CAD occurrence']) assert.ok(reported.includes(field), reported)
    assert.deepEqual(JSON.parse(fs.readFileSync(factsPath, 'utf8')), broken)
    fs.writeFileSync(factsPath, original)
    const sizing = path.join(modelDir, 'sizing.json'), seats = path.join(modelDir, 'step_seats.json')
    const rule = { station: 'support' }, size = { schema: 1, baselineMm: 100, containers: {}, parts: { occ_bracket: rule } }
    const matrix = path.join(modelDir, 'decision_matrix.json'), tree = fs.readFileSync(matrix, 'utf8')
    const seat = { file: 'support.step', matrix: identity, matched: 1, rowParts: 1, fileParts: 1 }
    const placements = { schema: 1, toleranceMm: 0.1, seats: { support: seat } }
    fs.writeFileSync(matrix, JSON.stringify({ rows: [{ id: 'support' }] }))
    fs.writeFileSync(sizing, JSON.stringify(size))
    fs.writeFileSync(seats, JSON.stringify(placements))
    check(0)
    fs.writeFileSync(sizing, JSON.stringify({ ...size, baselineMm: -10, parts: { missing: { member: {} } } }))
    fs.writeFileSync(seats, JSON.stringify({ ...placements, seats: { gone: { ...seat, matrix: identity.map(x => x * 2) } } }))
    const stale = check(1)
    for (const field of ['baselineMm', 'missing.member.lengthMm', 'missing names no CAD occurrence', 'gone names no decision row', 'gone.matrix']) assert.ok(stale.includes(field), stale)
    fs.unlinkSync(sizing)
    fs.unlinkSync(seats)
    fs.writeFileSync(matrix, tree)
    const recipe = path.join(modelDir, 'size_recipe.json')
    for (const id of ['occ_bracket', 'missing']) {
      fs.writeFileSync(recipe, JSON.stringify({
        format: 'monolith-size-recipe-v1', axis: 'size', families: { small: { tree: 'base', size: { x: 1 } } },
        stretch: { box: { small: { min: [0, 0, 0], max: [1, 1, 1] } }, hold: { x: 'min', y: 'mid', z: 'max' }, grow: { x: { x: 1 } } },
        parts: { small: { [id]: { x: 'min', y: 'mid', z: 'max' } } }
      }))
      if (id === 'missing') assert.match(check(1), /parts\.small\.missing names no CAD occurrence/)
      else check(0)
    }
    fs.unlinkSync(recipe)

    // Existing connections, their float formatting and what was said survive the next run.
    const priorRaw = JSON.stringify({
      ...factsDoc,
      connections: { format: 'monolith-connections-v1', dataset: 'screw-demo', rules: {}, connections: [{ id: 'c_keep', kind: 'fastens', status: 'verified', members: [], depth: '__FLOAT_38__', dir: ['__FLOAT_NEG1__', 0, 0] }] },
      parts: { ...factsDoc.parts, seats: { kept: true, z: '__FLOAT_38__' } },
    }, null, 2).replace(/"__FLOAT_38__"/g, '38.0').replace(/"__FLOAT_NEG1__"/g, '-1.0') + '\n';
    fs.writeFileSync(factsPath, priorRaw);
    assert.equal(partFacts('--neither', '*insert'), 0);
    const preservedText = fs.readFileSync(factsPath, 'utf8');
    assert.ok(preservedText.includes('"depth": 38.0'), 'whole-number floats in authored connections stay formatted with .0');
    assert.ok(preservedText.includes('-1.0'), 'negative whole-number floats stay formatted with .0');
    const preserved = JSON.parse(preservedText) as {
      connections: { connections: Array<{ id: string }> };
      parts: { seats: unknown; fasteners: { geometries: Record<string, unknown> } };
    };
    assert.equal(preserved.connections.connections[0]?.id, 'c_keep', 'existing connections are preserved');
    assert.deepEqual(preserved.parts.seats, { kept: true, z: 38 }, 'existing seats are preserved');
    assert.deepEqual(Object.keys(preserved.parts.fasteners.geometries), ['geo_screw'], 'the insert is taken out, the screw stays');
    assert.deepEqual((JSON.parse(fs.readFileSync(dirPath, 'utf8')) as { geometries: object }).geometries, {});

    // Corrupt existing facts.json aborts with a path-named error instead of wiping authored data.
    fs.writeFileSync(factsPath, '{corrupt');
    assert.throws(
      () => partFacts(),
      (error: unknown) => error instanceof Error && error.message.includes('facts.json'),
    );
    assert.equal(fs.readFileSync(factsPath, 'utf8'), '{corrupt', 'corrupt facts.json is never overwritten');

    // Without facts.json the join engine flags the screw as NOT_A_FASTENER.
    fs.rmSync(factsPath, { force: true });
    configureProjects([projectDir]);
    const withoutFacts = await loadProject('screw-demo');
    assert.equal(withoutFacts.occ.get('occ_screw')?.fastener, null);
    const screwGraph = {
      format: 'monolith-join-graph-v2' as const,
      dataset: 'screw-demo',
      rev: 1,
      positions: {},
      presentation: {},
      stages: [{ id: 's', label: 'Assembly' }],
      joins: [
        {
          id: 'fasten_screw',
          verb: 'join' as const,
          stage: 's',
          title: 'Fasten socket screw',
          base: { result: 'rest' },
          inputs: [{ part: { occ: ['occ_screw'] }, how: { kind: 'screw' as const, distance: 12 } }],
        },
      ],
    };
    const missingModel = buildModel(withoutFacts, screwGraph);
    const missingSample = missingModel.samples[0];
    assert.ok(missingSample, 'zero-axis project resolves a sample build');
    const missingProblems = [...missingModel.problems, ...missingSample.problems];
    assert.ok(missingProblems.some(p => p.code === 'NOT_A_FASTENER' && !p.warning), 'missing facts.json emits NOT_A_FASTENER');

    // Say it again and the join engine resolves the screw.
    assert.equal(partFacts('--fastener', '*SHCS', '--fastener', '*insert'), 0);
    const project = await loadProject('screw-demo');
    assert.ok(project.occ.get('occ_screw')?.fastener?.head, 'loadProject populates fastener facts on the screw');
    assert.ok(project.occ.get('occ_insert')?.directional?.trailing, 'loadProject populates directional facts on the insert');
    assert.equal(project.occ.get('occ_bracket')?.fastener, null);

    const model = buildModel(project, screwGraph);
    const sample = model.samples[0];
    assert.ok(sample, 'project resolves a sample build');
    assert.deepEqual([...model.problems, ...sample.problems], [], 'screw join resolves cleanly with generated facts.json');
    assert.ok(sample.operations.get('fasten_screw')?.[0]?.screw, 'screw join compiles as a screw operation along its measured head side');
  } finally {
    if (savedProjects === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = savedProjects;
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

const factsIn = (folder: string): { fasteners: Record<string, unknown>; directional: Record<string, unknown> } => ({
  fasteners: (JSON.parse(fs.readFileSync(path.join(folder, 'facts.json'), 'utf8')) as { parts: { fasteners: { geometries: Record<string, unknown> } } }).parts.fasteners.geometries,
  directional: (JSON.parse(fs.readFileSync(path.join(folder, 'directional.json'), 'utf8')) as { geometries: Record<string, unknown> }).geometries,
});
const project = (rows: [occId: string, geomId: string, comp: string, vertices: Float64Array][]) => ({
  parts: rows.map(([occId, geomId, comp]) => ({ occId, geomId, comp })),
  entries: new Map(rows.map(([, geomId, , vertices]) => [geomId, { geomId, objects: [], nodes: [], vertices, faces: new Int32Array(), bounds: [[0, 1, 2].map(k => Math.min(...vertices.filter((_, i) => i % 3 === k))), [0, 1, 2].map(k => Math.max(...vertices.filter((_, i) => i % 3 === k)))] as [number[], number[]] }])),
});

test('a part keeps its kind when the CAD renames it or draws it anew, and the parts library answers for a new part', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'part-facts-kept-'));
  try {
    const screw = turned([[0, 1.5], [10, 1.5], [10, 2.75], [13, 2.75]]), longer = turned([[0, 1.5], [16, 1.5], [16, 2.75], [19, 2.75]]), bearing = turned([[0, 6.5], [3, 6.5], [3, 7.5], [4, 7.5]]);
    const facts = (folder: string) => factsIn(path.join(root, folder));
    const manifestFile = path.join(root, 'manifest.json'), first = project([['occ_a', 'geo_screw', 'M3x10 SHCS', screw], ['occ_b', 'geo_bearing', 'F695', bearing]]);
    writePartFacts(first, { dataset: 'demo', factsDir: path.join(root, 'one'), known: { manifestFile, factsDir: path.join(root, 'none') }, say: names => names.includes('F695') ? 'press-in' : 'fastener' });
    assert.deepEqual([Object.keys(facts('one').fasteners), Object.keys(facts('one').directional)], [['geo_screw'], ['geo_bearing']]);
    fs.writeFileSync(manifestFile, JSON.stringify({ 'demo:1': { parts: first.parts } }));
    const next = project([['occ_a', 'geo_longer', 'Schraube', longer], ['occ_b', 'geo_bearing', 'Kugellager', bearing], ['occ_c', 'geo_library', 'Stift', screw], ['occ_d', 'geo_round', 'M3x10 SHCS__Arm', turned([[0, 2], [9, 2]])], ['occ_e', 'geo_round2', 'M3x10 SHCS__Fuss', turned([[0, 2], [8, 2]])]]);
    const written = writePartFacts(next, { dataset: 'demo', factsDir: path.join(root, 'two'), known: { manifestFile, factsDir: path.join(root, 'one') }, libraryFasteners: new Set(['Schraube', 'Kugellager', 'Stift']) });
    assert.deepEqual(Object.keys(facts('two').fasteners), ['geo_library', 'geo_longer'], 'the renamed longer screw stays one, and the library speaks only for a part the project never had');
    assert.deepEqual(facts('two').directional, facts('one').directional, 'the renamed bearing still goes in narrow end first');
    assert.deepEqual([written.unsaid, written.unmeasured], [['M3x10 SHCS__Arm', 'M3x10 SHCS__Fuss'], []], 'a familiar name alone says nothing');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('what an author said outlives a shape that shows no axis', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'part-facts-axisless-'));
  try {
    const manifestFile = path.join(root, 'manifest.json'), screw = turned([[0, 1.5], [10, 1.5], [10, 2.75], [13, 2.75]]), bearing = turned([[0, 6.5], [3, 6.5], [3, 7.5], [4, 7.5]]), cube = Float64Array.from(box([10, 10, 10]).vertices.flat());
    const importOf = (from: string, to: string, rows: Parameters<typeof project>[0], say?: (names: readonly string[]) => 'fastener' | 'press-in') => {
      const parts = project(rows), written = writePartFacts(parts, { dataset: 'demo', factsDir: path.join(root, to), known: { manifestFile, factsDir: path.join(root, from) }, ...(say ? { say } : {}) });
      fs.writeFileSync(manifestFile, JSON.stringify({ 'demo:1': { parts: parts.parts } }));
      return { ...factsIn(path.join(root, to)), unmeasured: written.unmeasured };
    };
    const said = importOf('none', 'one', [['occ_a', 'geo_a', 'Bolzen', screw], ['occ_b', 'geo_b', 'Lager', bearing]], names => names.includes('Lager') ? 'press-in' : 'fastener');
    const lost = importOf('one', 'two', [['occ_a', 'geo_a2', 'Bolzen', cube], ['occ_b', 'geo_b2', 'Lager', cube]]);
    assert.deepEqual(lost, { fasteners: { geo_a2: { axis: null, head: null } }, directional: { geo_b2: { axis: null, trailing: null } }, unmeasured: ['Bolzen', 'Lager'] }, 'the kind stays, without an axis');
    assert.deepEqual(importOf('two', 'same', [['occ_a', 'geo_a2', 'Bolzen', cube], ['occ_b', 'geo_b2', 'Lager', cube]]), lost, 'an import of the same shape changes nothing');
    assert.deepEqual(importOf('same', 'three', [['occ_a', 'geo_a', 'Bolzen', screw], ['occ_b', 'geo_b', 'Lager', bearing]]), said, 'the first shape brings the axis back');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function tilt(mesh: Float64Array, c: number, s: number): Float64Array {
  return mesh.map((value, i) => i % 3 === 0 ? value : i % 3 === 1 ? value * c - at(mesh, i + 1) * s : at(mesh, i - 1) * s + value * c);
}

test('a hex bolt gets its axis once it is said to be a fastener', () => {
  // Real meshes have more points on one side than on the other, so the middle of the points is not the axis.
  const ring = (radius: number, sides: number, z: number): number[] => Array.from({ length: sides }, (_, k) => [radius * Math.cos(2 * Math.PI * k / sides), radius * Math.sin(2 * Math.PI * k / sides), z]).flat();
  for (const [size, shank, head, across] of [[4, 12, 2.8, 7], [4, 6, 2.8, 7], [8, 20, 5.3, 13]] as const) {
    const corner = across / Math.sqrt(3), bolt = Float64Array.from([...ring(size / 2, 24, 0), ...ring(size / 2, 24, shank), ...ring(corner, 6, shank), ...ring(corner, 6, shank + head), ...Array.from({ length: 200 }, () => [corner / 2, 0, shank + head]).flat()]);
    const fact = fastenerFact(bolt);
    assert.deepEqual([fact?.axis, fact?.head], [[0, 0, 1], [0, 0, 1]], `M${size} x ${shank}`);
    for (const mesh of [bolt.slice(0, -600), bolt]) for (const degrees of [15, 30, 45, 70]) {
      const [c, s] = [Math.cos(degrees * Math.PI / 180), Math.sin(degrees * Math.PI / 180)];
      const found = fastenerFact(tilt(mesh, c, s))?.axis;
      if (mesh !== bolt || found) assert.ok(Math.abs(at(must(found, 'the axis'), 1) * -s + at(must(found, 'the axis'), 2) * c) > 0.995, `M${size} x ${shank} drawn at ${degrees} degrees`);
    }
  }
});

test('a helical spring keeps its straight axis despite its open ends', () => {
  const coil = Float64Array.from(Array.from({ length: 241 }, (_, i) => {
    const a = i * Math.PI / 24;
    return [2.5, 3].flatMap(r => [r * Math.cos(a), r * Math.sin(a), i / 20]);
  }).flat());
  assert.equal(Math.abs(at(must(fastenerFact(coil)?.axis, 'spring axis'), 2)), 1);
});

for (const [name, profile] of Object.entries<[number, number][]>({
  'cone point set screw': [[0, 0], [1.5, 2], [3.8, 2], [4, 1.8]],
  'button head screw with a conical tip': [[0, 0], [2, 2.5], [8, 2.5], [8, 4.75], [9, 4.75], [10, 4], [10.75, 2]],
  'dome head screw': [[0, 1.5], [3.5, 1.5], [3.5, 2.8], [4.5, 2.5], [5, 1.8], [5.4, 0]],
})) test('uneven tessellation leaves the axis of a ' + name + ' straight', () => {
  const mesh = turned(profile);
  // Extra vertices on one side of the shank bias the principal axes.
  const screw = Float64Array.from([...mesh, ...mesh.slice(72, 81).map((v, i) => i % 3 === 2 ? v + 0.1 : v)]);
  assert.equal(Math.abs(at(must(fastenerFact(screw)?.axis, name), 2)), 1);
});

function checkTurnedAxis(mesh: Float64Array, angle: number, azimuth = 0): void {
  const c = Math.cos(angle), s = Math.sin(angle), u = Math.cos(azimuth), v = Math.sin(azimuth);
  const tilted = tilt(mesh, c, s);
  const rotated = tilted.map((x, i) => i % 3 === 0 ? x * u - at(tilted, i + 1) * v : i % 3 === 1 ? at(tilted, i - 1) * v + x * u : x);
  const found = must(fastenerFact(rotated)?.axis, 'turned part axis');
  const alignment = at(found, 0) * s * v - at(found, 1) * s * u + at(found, 2) * c;
  assert.ok(Math.abs(alignment) > 0.999999, `axis ${String(found)} at tilt ${angle} and azimuth ${azimuth}`);
}

test('a slotted set screw turns about its shank despite the flats in the slot', () => {
  const rim = turnedMesh([[0, 2.5], [4, 2.5]]).vertices.filter(p => at(p, 2) === 0 || Math.abs(at(p, 1)) >= 0.4);
  for (const x of [-2.4, 0, 2.4]) for (const y of [-0.4, 0.4]) rim.push([x, y, 4], [x, y, 2.72]);
  checkTurnedAxis(Float64Array.from(rim.flat()), Math.PI / 4);
});

test('a twist lock turns about its bore despite its two opposing tabs', () => {
  const lock = [...turned([[-5, 9], [-3.5, 9], [5, 7.5], [5, 6], [-5, 3], [1, 3]])];
  for (const y of [-7, 7]) for (const x of [-2, 2]) for (let z = -3; z <= 3; z++) lock.push(x, y, z);
  checkTurnedAxis(Float64Array.from(lock), Math.PI / 9);
});

test('a tilted hex bore and an unevenly triangulated washer survive quantization', () => {
  const nut = turnedMesh([[0, 4.6], [3.3, 4.6], [3.3, 2.5], [0, 2.5], [0, 4.6]], 6);
  const washer = turnedMesh([[0, 5], [1, 5], [1, 2], [0, 2], [0, 5]], 32);
  const seam = washer.vertices.push([5, 0, 0.25]) - 1;
  washer.faces.splice(0, 1, [0, seam, 1], [seam, 32, 1]);
  for (const [mesh, angle] of [[nut, 45], [washer, 20]] as const) {
    const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);
    const raw = tilt(Float64Array.from(mesh.vertices.flat()), c, s), step = 2 * Math.max(...raw) / 65534;
    for (const points of [raw, raw.map(v => Math.round(v / step) * step)]) {
      const found = must(fastenerFact(points, Int32Array.from(mesh.faces.flat()))?.axis, 'bore');
      assert.ok(Math.hypot(at(found, 0), at(found, 1) * c + at(found, 2) * s) < 0.0001);
    }
  }
});

test('chamfered spacers follow their bores on a diagonal and about one axis', () => {
  for (const [radius, height, bevel] of [[4, 6.5, 0.8], [5, 8, 1]] as const) {
    const spacer = turned([[0, radius - bevel], [bevel, radius], [height - bevel, radius], [height, radius - bevel], [0, 2], [height, 2]], 32);
    checkTurnedAxis(spacer, Math.acos(1 / Math.sqrt(3)), 3 * Math.PI / 4);
    checkTurnedAxis(spacer, Math.PI / 4);
  }
});

test('a double-flanged hub follows its bore even when all three outlines look round', () => {
  const hub = turned([[0, 3.5], [2, 3.5], [2, 5], [3, 5], [3, 3.5], [5, 3.5], [5, 5], [6, 5], [6, 3.5], [8, 3.5], [0, 2], [8, 2]], 32);
  for (let i = 1; i < 12; i++) for (let j = 0; j < 12; j++) checkTurnedAxis(hub, i * Math.PI / 24, j * Math.PI / 24);
});

test('a bearing ring with a spherical rim follows its bore', () => {
  const profile: [number, number][] = Array.from({ length: 19 }, (_, i) => {
    const z = i / 2 - 4.5;
    return [z, Math.sqrt(25 - z * z)];
  });
  const bearing = turned([...profile, [-4.5, 1.5], [4.5, 1.5]], 32);
  for (let degrees = 15; degrees <= 45; degrees += 5) checkTurnedAxis(bearing, degrees * Math.PI / 180);
});

test('a bearing ball keeps its best round projection without flat ends', () => {
  const ball = turned(Array.from({ length: 9 }, (_, i) => [Math.cos(i * Math.PI / 8), Math.sin(i * Math.PI / 8)]), 12);
  assert.deepEqual(fastenerFact(ball)?.axis, [1, 0, 0]);
});

test('washers, spacers and nuts turn around their holes even when the tilted outline looks round', () => {
  const parts = {
    washer: turned([[0, 5], [1, 5], [0, 2], [1, 2]], [64, 64, 32, 32]),
    spacer: turned([[0, 4], [5, 4], [0, 2], [5, 2]], 32),
    nut: turned([[0, 4], [3.2, 4], [0, 2], [3.2, 2]], [6, 6, 32, 32]),
    flatNut: turned([[0, 5], [1, 5], [0, 2], [1, 2]], [6, 6, 32, 32]),
    thinNut: turned([[0, 2], [0.2, 2.3], [1, 2.3], [1.2, 2], [0, 1], [1.2, 1]], [24, 6, 6, 24, 24, 24]),
  };
  for (const [name, mesh] of Object.entries(parts)) {
    assert.deepEqual(fastenerFact(mesh)?.axis, [0, 0, 1]);
    for (const degrees of [0.2, 1, 3, 5, 20, 30, 40, 45, 50, 60, 70, 87, 89, 89.8]) {
      const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180);
      const found = must(fastenerFact(tilt(mesh, c, s))?.axis, 'tilted axis');
      assert.ok(Math.hypot(at(found, 0), at(found, 1) * c + at(found, 2) * s) < 1e-6, name + ' at ' + degrees + ' degrees');
    }
  }
});

test('a T-bolt says that its axis is not found, a T-nut has one', () => {
  const slab = (a: number, b: number, z: number): number[] => [a, b, z, -a, b, z, -a, -b, z, a, -b, z], hole = (r: number, z: number): number[] => Array.from({ length: 24 }, (_, k) => [r * Math.cos(Math.PI * k / 12), r * Math.sin(Math.PI * k / 12), z]).flat();
  assert.equal(fastenerFact(Float64Array.from([...hole(2.5, 0), ...hole(2.5, 16), ...slab(5, 2.9, 16), ...slab(5, 2.9, 21)])), null);
  const nut = Float64Array.from([...slab(6.5, 3.85, 0), ...slab(6.5, 3.85, 4.3), ...hole(2.5, 0), ...hole(2.5, 4.3)]);
  assert.deepEqual(fastenerFact(nut)?.axis, [0, 0, 1]);
  const angle = 0.1 * Math.PI / 180;
  assert.equal(fastenerFact(tilt(nut, Math.cos(angle), Math.sin(angle))), null, 'a tilted T-nut has no supported main axis');
});

const nutBody = Float64Array.from([...box([13, 7.7, 4.3]).vertices.flat(), ...turned([[-2.15, 2.5], [2.15, 2.5]])]);

test('a quantized T-nut and its flush clip can land on different grids', () => {
  const step = 13 / 65534;
  const body = nutBody.map(x => Math.round(x / step) * step);
  const split = Float64Array.from([...body, -1, 3, 2.15, 1, 3, 2.15]);
  assert.deepEqual(fastenerFact(split)?.axis, axis);
});

test('rounding a flat T-nut face by 1e-7 mm preserves its axis', () => {
  const jitter = nutBody.map((v, i) => i % 3 === 2 ? v + Math.sin(i) * 1e-7 : v);
  assert.deepEqual(fastenerFact(jitter)?.axis, axis);
});

test('parts that share a short name are shown and answered by their full names', () => {
  const plate = box([30, 20, 6]), screw = turnedMesh([[0, 1.5], [10, 1.5], [10, 2.75], [13, 2.75]]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'part-facts-names-')), folder = path.join(root, 'lamp'), saved = process.env[PROJECTS_ENV];
  try {
    fs.mkdirSync(path.join(folder, 'model', 'derived'), { recursive: true });
    fs.writeFileSync(path.join(folder, 'model', 'shared.glb'), writeGlb([['Lamp__SOLID', plate], ['Lamp__SOLID_2', screw]]));
    fs.writeFileSync(path.join(folder, 'model', 'manifest.json'), JSON.stringify({ 'lamp:1': { objects: { Lamp__SOLID: 'components/Lamp__SOLID.obj', Lamp__SOLID_2: 'components/Lamp__SOLID_2.obj' }, parts: [
      { occId: 'occ_plate', geomId: 'geo_plate', comp: 'Lamp__SOLID', path: 'Lamp:1+SOLID:1' }, { occId: 'occ_screw', geomId: 'geo_screw', comp: 'Lamp__SOLID_2', path: 'Lamp:1+SOLID:2' }] } }));
    fs.writeFileSync(path.join(folder, PROJECT_DOCUMENT), JSON.stringify({ format: PROJECT_FORMAT, id: 'lamp', registry: { label: 'Lamp', derived: { bom: false, provenance: false } }, settings: {} }));
    let output = '';
    const partFacts = (...said: string[]): string[] => {
      output = '';
      assert.equal(partFactsMain(['--projects', folder, 'lamp', ...said], text => { output += text; }), 0);
      return Object.keys(factsIn(path.join(folder, 'guide', 'joins')).fasteners);
    };
    assert.deepEqual(partFacts(), []);
    assert.match(output, /says nothing about: Lamp__SOLID_2\n/);
    assert.deepEqual(partFacts('--fastener', 'Lamp__SOLID_2'), ['geo_screw'], 'the plate beside it is left alone');
    for (const wide of ['Lamp', 'Lamp*', '*']) assert.deepEqual(partFacts('--fastener', wide, '--neither', 'Lamp__SOLID'), ['geo_screw'], `the full name goes before ${wide}`);
    assert.equal(partFactsMain(['--projects', folder, 'lamp', '--fastener', 'L*', '--neither', '*SOLID']), 1, 'two answers of one rank are refused');
    assert.deepEqual(Object.keys(factsIn(path.join(folder, 'guide', 'joins')).fasteners), ['geo_screw'], 'and nothing is written');
    fs.writeFileSync(path.join(folder, 'model', 'manifest.json'), fs.readFileSync(path.join(folder, 'model', 'manifest.json'), 'utf8').replaceAll('Lamp__SOLID_2', 'Lamp').replaceAll('components/Lamp.obj', 'components/Lamp__SOLID_2.obj'));
    assert.deepEqual(partFacts('--neither', '*'), []);
    assert.deepEqual(partFacts('--fastener', 'Lamp'), ['geo_screw'], 'a name that is a full name speaks for that part alone');
  } finally {
    if (saved === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = saved;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('an old empty entry is no statement, and an insert drawn anew gets its narrow end', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'part-facts-empty-'));
  try {
    const manifestFile = path.join(root, 'manifest.json'), plain = turned([[0, 2.5], [4, 2.5]]), knurled = turned([[0, 2.15], [1.1, 2.15], [1.3, 2.5], [4, 2.5]]);
    fs.writeFileSync(manifestFile, JSON.stringify({ 'demo:1': { parts: [{ occId: 'occ_a', geomId: 'geo_a' }, { occId: 'occ_b', geomId: 'geo_b' }] } }));
    fs.mkdirSync(path.join(root, 'old'));
    fs.writeFileSync(path.join(root, 'old', 'facts.json'), JSON.stringify({ parts: { fasteners: { geometries: { geo_a: null, geo_b: { axis: [0, 0, 1], score: 1, head: null } } } } }));
    writePartFacts(project([['occ_a', 'geo_a2', 'Distanzstück', plain], ['occ_b', 'geo_b2', 'Einsatz', knurled]]), { dataset: 'demo', factsDir: path.join(root, 'new'), known: { manifestFile, factsDir: path.join(root, 'old') } });
    const facts = factsIn(path.join(root, 'new'));
    assert.deepEqual([Object.keys(facts.fasteners), Object.keys(facts.directional)], [['geo_b2'], ['geo_b2']]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

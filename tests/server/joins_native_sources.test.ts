import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { buildSources, emptyBuild, GeometryUnavailable, solidCatalog, sourcePartsRequest, testingWorker, ReadsWorker, readsWorker } from '../../server/joins/solidcraft.ts';
import { STANDARD_COMPONENTS_ENV, partLibraryStepEntries } from '../../pipeline/frame_hardware_steps.ts';
import type { Project, Sample } from '../../server/joins/project.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-native-source-'));
const fingerprint = 'a'.repeat(64);
const body = { bodyIndex: 0, bodyToken: 'native-body', fingerprint };
const matrix = (x: number) => [[1, 0, 0, x], [0, 1, 0, 20], [0, 0, 1, -30], [0, 0, 0, 1]];
function fixture(name: string) {
  const dir = path.join(root, name), sources = path.join(dir, 'sources');
  const projectDir = path.join(dir, 'variants/projects/demo');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(sources, 'native_owner_component'), { recursive: true });
  const step = path.join(sources, 'native_owner_component/native-component@v7.step');
  fs.writeFileSync(step, 'exact source bytes');
  const source = { qualified: true, lineage: 'owner', version: 7, componentId: 'native', station: 'native_owner_component', row: 'native-component', sha256: crypto.createHash('sha256').update(fs.readFileSync(step)).digest('hex'), bodies: [body] };
  const identity = { components: { render: { bodies: [{ token: body.bodyToken, geomFingerprint: fingerprint }] } }, occurrences: { one: { componentId: 'render', path: 'Part:1' }, two: { componentId: 'render', path: 'Part:2' } }, sources: [{ station: 'assembly', row: 'Shared', importer: 'fusion_sync/configured-v1', parts: ['Part:1', 'Part:2'].map(nativePath => ({ source: { ...body, path: nativePath, lineage: 'owner', libraryVersion: 7, componentId: 'native' } })) }] };
  const identityFile = path.join(projectDir, 'fusion_identity.json');
  fs.writeFileSync(identityFile, JSON.stringify(identity));
  const index = path.join(sources, 'native-library-sources.json');
  fs.writeFileSync(index, JSON.stringify({ schema: 'studio-native-cad-library-sources-v1', sources: [source] }));
  process.env['JOINS_CAD_SOURCE_ROOT'] = sources;
  const project = { root: dir, dataset: 'demo', projectId: 'demo' } as Project;
  const build = { occIds: new Set(['one', 'two']), seat: (id: string) => ({ world: matrix(id === 'one' ? 10 : 80) }) } as unknown as Sample;
  return { project, build, identity, identityFile, source, index, step };
}
test.after(() => { readsWorker.kill(); testingWorker.kill(); fs.rmSync(root, { recursive: true, force: true }); });

test('joins resolves qualified native sources with each captured placement and dependency index', () => {
  const f = fixture('qualified'), result = buildSources(f.project, f.build);
  assert.equal(result.source.size, 2);
  assert.deepEqual(result.files, [f.step]);
  const one = result.source.get('one') as unknown as Record<string, unknown>;
  const two = result.source.get('two') as unknown as Record<string, unknown>;
  assert.deepEqual(one['local'], matrix(10).flat());
  assert.deepEqual(two['local'], matrix(80).flat());
  assert.deepEqual((result as unknown as Record<string, unknown>)['inputs'], [f.index]);
});

test('joins refuses a qualified source whose STEP hash changed', () => {
  const f = fixture('hash');
  fs.writeFileSync(f.step, 'changed geometry');
  assert.throws(() => buildSources(f.project, f.build), /hash|sha256/i);
});

test('a missing qualified STEP reports explicit geometry unavailability', () => {
  const f = fixture('missing-step');
  fs.unlinkSync(f.step);
  assert.throws(() => buildSources(f.project, f.build), error => error instanceof GeometryUnavailable && /CAD source .* is missing/.test(error.message));
});

test('capture-only corner placements stay unmapped while raw legacy occurrences retain priority', () => {
  const f = fixture('capture');
  const rowFile = path.join(path.dirname(path.dirname(f.step)), 'station/Shared@v3.step');
  fs.mkdirSync(path.dirname(rowFile));
  fs.writeFileSync(rowFile, 'legacy');
  fs.writeFileSync(f.identityFile, JSON.stringify({
    sources: [{ station: 'station', version: 3 }],
    occurrences: { one: { station: 'station', row: 'Shared', path: 'Part:1', version: 3 } },
    printerIdentity: { capture: { one: ['station|Shared|1|Other:1'], two: ['station|Shared|2|Part:1'] } },
  }));
  const result = buildSources(f.project, f.build);
  assert.deepEqual([...result.source], [['one', { file: rowFile, path: 'Part:1' }]]);
  assert.deepEqual(result.files, [rowFile]);
});

test('partial native body qualifications remain unmapped', () => {
  const f = fixture('partial');
  f.identity.components.render.bodies.push({ token: 'uncaptured', geomFingerprint: 'c'.repeat(64) });
  fs.writeFileSync(f.identityFile, JSON.stringify(f.identity));
  assert.equal(buildSources(f.project, f.build).source.size, 0);
});

test('legacy row-path sources retain their source path and placement contract', () => {
  const f = fixture('legacy');
  const rowFile = path.join(path.dirname(path.dirname(f.step)), 'station/Shared@v3.step');
  fs.mkdirSync(path.dirname(rowFile));
  fs.writeFileSync(rowFile, 'legacy');
  fs.writeFileSync(f.identityFile, JSON.stringify({ sources: [{ station: 'station', version: 3 }], occurrences: { one: { station: 'station', row: 'Shared', path: 'Part:1', version: 3 } } }));
  assert.deepEqual(buildSources(f.project, f.build).source.get('one'), { file: rowFile, path: 'Part:1' });
});

const python = process.env['JOINS_OCCT_PYTHON'];
test('component-local multi-body STEP reaches catalog, flatten and author reads at repeated rotated seats', { skip: !python || !fs.existsSync(python) ? 'JOINS_OCCT_PYTHON is not installed' : false }, async () => {
  const f = fixture('native-worker');
  const made = spawnSync(python as string, ['-c', `
import sys
from OCP.BRep import BRep_Builder
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox
from OCP.TopoDS import TopoDS_Compound
from OCP.gp import gp_Pnt
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
compound = TopoDS_Compound()
builder = BRep_Builder()
builder.MakeCompound(compound)
builder.Add(compound, BRepPrimAPI_MakeBox(10, 20, 30).Shape())
builder.Add(compound, BRepPrimAPI_MakeBox(gp_Pnt(15, 0, 0), 2, 3, 4).Shape())
writer = STEPControl_Writer()
writer.Transfer(compound, STEPControl_AsIs)
writer.Write(sys.argv[1])
`, f.step], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const rotated = [0, -1, 0, 80, 1, 0, 0, 20, 0, 0, 1, -30, 0, 0, 0, 1];
  const local = { one: matrix(10).flat(), two: rotated };
  const catalog = await testingWorker.request({ catalog: true, source: f.step, local: { ...local, invalid: Array(16).fill(0) } });
  assert.equal(catalog['ok'], true);
  assert.match(String((catalog['why'] as Record<string, unknown>)['invalid']), /invalid component-local placement/);
  const solids = catalog['solids'] as Record<string, { hash: string; matrix: number[]; box: number[] }[]>;
  assert.equal(solids['one']?.length, 2);
  assert.deepEqual(solids['one']?.map(s => s.hash), solids['two']?.map(s => s.hash));
  assert.deepEqual(solids['one']?.[0]?.matrix, local.one);
  assert.deepEqual(solids['two']?.[0]?.matrix, local.two);
  assert.deepEqual(solids['one']?.[0]?.box, [10, 20, -30, 20, 40, 0]);
  assert.deepEqual(solids['two']?.[0]?.box, [60, 20, -30, 80, 30, 0]);
  const flattened = await testingWorker.request({ source: f.step, local, out: path.join(path.dirname(f.step), 'placed.step') });
  assert.deepEqual(flattened['placed'], local);
  assert.deepEqual(flattened['missing'], []);
  const loaded = await readsWorker.request({ load: true, key: 'qualified-native', source: f.step, local });
  assert.deepEqual(loaded['loaded'], ['one', 'two']);
  assert.deepEqual(loaded['placed'], local);
  readsWorker.close();
});

test('a complete one-face sphere is flattened with an explicit boundary a reader can build, other solids as they are', { skip: !python || !fs.existsSync(python) ? 'JOINS_OCCT_PYTHON is not installed' : false }, async () => {
  // A bearing ball: one closed spherical face, which a STEP writer bounds only by a vertex loop. A reader that skips vertex
  // loops refuses the face and loses the ball (SolidCraft did, for all sixteen balls of a blower bearing).
  const f = fixture('native-sphere');
  const made = spawnSync(python as string, ['-c', `
import sys
from OCP.BRep import BRep_Builder
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox, BRepPrimAPI_MakeSphere
from OCP.TopoDS import TopoDS_Compound
from OCP.gp import gp_Pnt
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
compound = TopoDS_Compound()
builder = BRep_Builder()
builder.MakeCompound(compound)
builder.Add(compound, BRepPrimAPI_MakeSphere(gp_Pnt(0, 0, 0), 0.75).Shape())
builder.Add(compound, BRepPrimAPI_MakeBox(gp_Pnt(5, 0, 0), 2, 3, 4).Shape())
writer = STEPControl_Writer()
writer.Transfer(compound, STEPControl_AsIs)
writer.Write(sys.argv[1])
`, f.step], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const local = { one: matrix(10).flat(), two: [0, -1, 0, 80, 1, 0, 0, 20, 0, 0, 1, -30, 0, 0, 0, 1] };
  const before = await testingWorker.request({ catalog: true, source: f.step, local });
  const out = path.join(path.dirname(f.step), 'placed-sphere.step');
  const flattened = await testingWorker.request({ source: f.step, local, out });
  assert.deepEqual(flattened['placed'], local);
  assert.deepEqual(flattened['missing'], []);
  const text = fs.readFileSync(out, 'utf8');
  assert.match(text, /SPHERICAL_SURFACE/, 'still an exact sphere');
  assert.doesNotMatch(text, /VERTEX_LOOP/, 'no face bounded only by a vertex loop');
  assert.equal((text.match(/BLOCK|RECTANGULAR|PLANE\(/g) ?? []).length > 0, true, 'the box goes through too');
  // The source, its catalog identity and its placements are the original ones: only the written copy is split.
  const after = await testingWorker.request({ catalog: true, source: f.step, local });
  assert.deepEqual(after['solids'], before['solids']);
});

test('a missing qualification index remains a geometry gap rather than a source-signature error', () => {
  const f = fixture('missing-index');
  fs.unlinkSync(f.index);
  assert.equal(buildSources(f.project, f.build).source.size, 0);
  assert.doesNotThrow(() => emptyBuild(f.project, f.build));
});

test('a STEP import source map takes each part from its export at its path, ahead of the Fusion identity', () => {
  const f = fixture('imported');
  const sources = process.env['JOINS_CAD_SOURCE_ROOT'] as string;
  const exportFile = path.join(sources, 'demo/assembly@0123456789ab.step');
  fs.mkdirSync(path.dirname(exportFile), { recursive: true });
  fs.writeFileSync(exportFile, 'whole assembly');
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(exportFile)).digest('hex');
  fs.writeFileSync(path.join(path.dirname(f.identityFile), 'cad_sources.json'), JSON.stringify({
    schema: 'studio-cad-sources-v1',
    files: { 'demo/assembly@0123456789ab.step': { name: 'assembly.step', sha256 } },
    occurrences: { one: { file: 'demo/assembly@0123456789ab.step', path: 'Untitled:1+Part:1' } },
  }));
  const result = buildSources(f.project, f.build);
  assert.deepEqual([...result.source], [['one', { file: exportFile, path: 'Untitled:1+Part:1' }]]);
  assert.deepEqual(result.files, [exportFile]);
  fs.writeFileSync(exportFile, 'a different export');
  assert.throws(() => buildSources(f.project, f.build), error => error instanceof GeometryUnavailable && /different sha256/.test(error.message));
});

function minimalGlb(extras: Record<string, unknown>): Buffer {
  const json = Buffer.from(JSON.stringify({ asset: { version: '2.0', extras } }), 'utf8');
  const pad = (4 - (json.length % 4)) % 4;
  const padded = Buffer.concat([json, Buffer.alloc(pad, 0x20)]);
  const header = Buffer.alloc(20);
  header.write('glTF', 0, 4, 'latin1');
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(20 + padded.length, 8);
  header.writeUInt32LE(padded.length, 12);
  header.write('JSON', 16, 4, 'latin1');
  return Buffer.concat([header, padded]);
}

test('standard-component collision proxies substitute exact checks by sha256, fingerprint, and native lineage while keeping STEP downloads and bounds intact', () => {
  const prevStd = process.env[STANDARD_COMPONENTS_ENV];
  const prevKeyRoot = process.env['JOINS_CAD_SOURCE_KEY_ROOT'];
  const prevState = process.env['MONOLITH_STUDIO_STATE_ROOT'];
  const dir = path.join(root, 'collision-proxies');
  const appRoot = path.join(dir, 'app');
  const stdDir = path.join(dir, 'standard-components');
  const sources = path.join(dir, 'sources');
  const projectDir = path.join(appRoot, 'variants/projects/demo');
  fs.mkdirSync(path.join(stdDir, 'collision'), { recursive: true });
  fs.mkdirSync(path.join(sources, 'demo'), { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  try {
    process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
    process.env['JOINS_CAD_SOURCE_ROOT'] = sources;
    process.env[STANDARD_COMPONENTS_ENV] = stdDir;
    delete process.env['JOINS_CAD_SOURCE_KEY_ROOT'];

    const hashOf = (buf: Buffer | string) => crypto.createHash('sha256').update(buf).digest('hex');
    const proxyStep = path.join(stdDir, 'collision/lead-screw.step');
    fs.writeFileSync(proxyStep, 'proxy-step-bytes');
    const proxySha = hashOf(fs.readFileSync(proxyStep));

    const origNorm = path.join(sources, 'demo/norm@111111111111.step');
    const origRaw = path.join(sources, 'demo/raw@222222222222.step');
    const origFp = path.join(sources, 'demo/fp@333333333333.step');
    const origBadBox = path.join(sources, 'demo/bad@444444444444.step');
    fs.writeFileSync(origNorm, 'exact-normalized-step');
    fs.writeFileSync(origRaw, 'exact-raw-step');
    fs.writeFileSync(origFp, 'exact-fp-step');
    fs.writeFileSync(origBadBox, 'exact-bad-box-step');
    const normSha = hashOf(fs.readFileSync(origNorm));
    const rawSha = hashOf(fs.readFileSync(origRaw));
    const fpSha = hashOf(fs.readFileSync(origFp));
    const badSha = hashOf(fs.readFileSync(origBadBox));
    const partFp = 'f'.repeat(64);

    const catalogue = {
      parts: {
        'lead-screw': {
          name: 'Lead screw',
          step: 'parts/lead-screw.step',
          boundsMm: [-4, -4, 0, 4, 4, 200],
          fingerprint: partFp,
          sha256: { step: normSha },
          rawFusionSha256: { step: rawSha },
          source: { lineage: 'owner' },
          sourceComponentId: 'native',
          datum: { sourceToPartMm: [[1, 0, 0, -10], [0, 1, 0, 5], [0, 0, 1, -20]] },
        },
      },
    };
    const collisionDoc = {
      schema: 'monolith-standard-collision-v1',
      parts: {
        'lead-screw': { step: 'collision/lead-screw.step', sha256: proxySha, boundsMm: [-4, -4, 0, 4, 4, 200] },
      },
    };
    fs.writeFileSync(path.join(stdDir, 'catalogue.json'), JSON.stringify(catalogue));
    fs.writeFileSync(path.join(stdDir, 'collision.json'), JSON.stringify(collisionDoc));
    fs.writeFileSync(path.join(projectDir, 'shared.glb'), minimalGlb({ partLibrary: { parts: { 'Lead screw': partFp } } }));
    fs.writeFileSync(path.join(projectDir, 'manifest.json'), JSON.stringify({
      base: {
        parts: [
          { occId: 'occ_norm', comp: 'Lead screw' },
          { occId: 'occ_raw', comp: 'Lead screw' },
          { occId: 'occ_fp', comp: 'Lead screw' },
          { occId: 'occ_bad', comp: 'Lead screw' },
        ],
      },
    }));
    fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), JSON.stringify({
      schema: 'studio-cad-sources-v1',
      files: {
        'demo/norm@111111111111.step': { name: 'norm.step', sha256: normSha },
        'demo/raw@222222222222.step': { name: 'raw.step', sha256: rawSha },
        'demo/fp@333333333333.step': { name: 'fp.step', sha256: fpSha },
        'demo/bad@444444444444.step': { name: 'bad.step', sha256: badSha },
      },
      occurrences: {
        occ_norm: { file: 'demo/norm@111111111111.step', path: '', part: true },
        occ_raw: { file: 'demo/raw@222222222222.step', path: '', part: true },
        occ_fp: { file: 'demo/fp@333333333333.step', path: '', part: true },
        occ_bad: { file: 'demo/bad@444444444444.step', path: '', part: true },
      },
    }));

    const seatWorld = matrix(100);
    const localNorm = { min: [-4, -4, 0] as [number, number, number], max: [4, 4, 200] as [number, number, number] };
    const localRaw = { min: [6, -9, 20] as [number, number, number], max: [14, -1, 220] as [number, number, number] };
    const localWrong = { min: [-4, -4, 0] as [number, number, number], max: [4, 4, 50] as [number, number, number] };
    const seats: Record<string, { world: number[][]; local: { min: [number, number, number]; max: [number, number, number] } }> = {
      occ_norm: { world: seatWorld, local: localNorm },
      occ_raw: { world: seatWorld, local: localRaw },
      occ_fp: { world: seatWorld, local: localRaw },
      occ_bad: { world: seatWorld, local: localWrong },
    };
    const project = { root: appRoot, dataset: 'demo', projectId: 'demo' } as Project;
    const build = {
      key: 'demo',
      seatsHash: 'seats',
      occIds: new Set(['occ_norm', 'occ_raw', 'occ_fp', 'occ_bad']),
      seat: (id: string) => seats[id],
    } as unknown as Sample;

    const resolved = buildSources(project, build);
    const expectedPartFrame = [1, 0, 0, 10, 0, 1, 0, -5, 0, 0, 1, 20, 0, 0, 0, 1];
    assert.equal(resolved.source.get('occ_norm')?.file, proxyStep);
    assert.deepEqual(resolved.source.get('occ_norm')?.local, seatWorld.flat());
    assert.equal(resolved.source.get('occ_norm')?.partFrame, undefined);
    assert.equal(resolved.source.get('occ_raw')?.file, proxyStep);
    assert.deepEqual(resolved.source.get('occ_raw')?.local, seatWorld.flat());
    assert.deepEqual(resolved.source.get('occ_raw')?.partFrame, expectedPartFrame);
    assert.equal(resolved.source.get('occ_fp')?.file, proxyStep);
    assert.deepEqual(resolved.source.get('occ_fp')?.local, seatWorld.flat());
    assert.deepEqual(resolved.source.get('occ_fp')?.partFrame, expectedPartFrame);
    assert.equal(resolved.source.get('occ_bad')?.file, origBadBox);
    assert.deepEqual(resolved.files, [proxyStep, origBadBox].sort());

    const downloadEntries = partLibraryStepEntries(projectDir, true);
    assert.deepEqual(downloadEntries.map(e => e.relative), [
      'files/STEP-parts/bad.step',
      'files/STEP-parts/fp.step',
      'files/STEP-parts/norm.step',
      'files/STEP-parts/raw.step',
    ]);

    process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = 'D:\\cad-sources';
    const catFile1 = testingWorker.catalogFile(project, build);
    assert.match(catFile1, /demo-[0-9a-f]{32}\.json$/);

    fs.writeFileSync(proxyStep, 'corrupted-proxy');
    const afterCorrupt = buildSources(project, build);
    assert.equal(afterCorrupt.source.get('occ_norm')?.file, origNorm);
    assert.equal(afterCorrupt.source.get('occ_fp')?.file, origFp);
    fs.writeFileSync(proxyStep, 'proxy-step-bytes');
    const updatedSha = hashOf('proxy-step-bytes-v2');
    fs.writeFileSync(proxyStep, 'proxy-step-bytes-v2');
    fs.writeFileSync(path.join(stdDir, 'collision.json'), JSON.stringify({
      schema: 'monolith-standard-collision-v1',
      parts: { 'lead-screw': { step: 'collision/lead-screw.step', sha256: updatedSha, boundsMm: [-4, -4, 0, 4, 4, 200] } },
    }));
    const catFile2 = testingWorker.catalogFile(project, build);
    assert.notEqual(catFile2, catFile1);

    const nativeFix = fixture('collision-native');
    const nativeBuild = {
      occIds: new Set(['one']),
      seat: () => ({ world: matrix(10), local: localRaw }),
    } as unknown as Sample;
    const nativeResolved = buildSources(nativeFix.project, nativeBuild);
    assert.equal(nativeResolved.source.get('one')?.file, proxyStep);
    assert.deepEqual(nativeResolved.source.get('one')?.local, matrix(10).flat());
    assert.deepEqual(nativeResolved.source.get('one')?.partFrame, expectedPartFrame);

    const ambigDir = path.join(dir, 'standard-components-ambig');
    fs.mkdirSync(path.join(ambigDir, 'collision'), { recursive: true });
    const proxyA = path.join(ambigDir, 'collision/pulley-a.step');
    const proxyB = path.join(ambigDir, 'collision/pulley-b.step');
    fs.writeFileSync(proxyA, 'pulley-hubbed');
    fs.writeFileSync(proxyB, 'pulley-dehubbed');
    const shaA = hashOf('pulley-hubbed'), shaB = hashOf('pulley-dehubbed');
    const sharedFp = 'c'.repeat(64);
    fs.writeFileSync(path.join(ambigDir, 'catalogue.json'), JSON.stringify({
      parts: {
        'pulley-a': { name: 'Pulley A', step: 'parts/a.step', boundsMm: [-7.5, -7.5, -5, 7.5, 7.5, 11], fingerprint: sharedFp, source: { lineage: 'owner' }, sourceComponentId: 'native' },
        'pulley-b': { name: 'Pulley B', step: 'parts/b.step', boundsMm: [-7.5, -7.5, -5, 7.5, 7.5, 11], fingerprint: sharedFp, source: { lineage: 'owner' }, sourceComponentId: 'native' },
      },
    }));
    fs.writeFileSync(path.join(ambigDir, 'collision.json'), JSON.stringify({
      schema: 'monolith-standard-collision-v1',
      parts: {
        'pulley-a': { step: 'collision/pulley-a.step', sha256: shaA, boundsMm: [-7.5, -7.5, -5, 7.5, 7.5, 11] },
        'pulley-b': { step: 'collision/pulley-b.step', sha256: shaB, boundsMm: [-7.5, -7.5, -5, 7.5, 7.5, 11] },
      },
    }));
    process.env[STANDARD_COMPONENTS_ENV] = ambigDir;
    const ambigSeat = { world: matrix(10), local: { min: [-7.5, -7.5, -5] as [number, number, number], max: [7.5, 7.5, 11] as [number, number, number] } };
    const ambigNative = buildSources(nativeFix.project, { occIds: new Set(['one']), seat: () => ambigSeat } as unknown as Sample);
    assert.equal(ambigNative.source.get('one')?.file, nativeFix.step);

    const badGlb = Buffer.alloc(20);
    badGlb.write('glTF', 0, 'latin1');
    badGlb.writeUInt32LE(2, 4);
    badGlb.writeUInt32LE(20, 8);
    badGlb.writeUInt32LE(0xffffffff, 12);
    badGlb.writeUInt32LE(0x4e4f534a, 16);
    fs.writeFileSync(path.join(projectDir, 'shared.glb'), badGlb);
    process.env['JOINS_CAD_SOURCE_ROOT'] = sources;
    process.env[STANDARD_COMPONENTS_ENV] = stdDir;
    const badGlbResolved = buildSources(project, build);
    assert.equal(badGlbResolved.source.get('occ_fp')?.file, origFp);
    assert.equal(badGlbResolved.source.get('occ_norm')?.file, proxyStep);
  } finally {
    if (prevStd === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = prevStd;
    if (prevKeyRoot === undefined) delete process.env['JOINS_CAD_SOURCE_KEY_ROOT']; else process.env['JOINS_CAD_SOURCE_KEY_ROOT'] = prevKeyRoot;
    if (prevState === undefined) delete process.env['MONOLITH_STUDIO_STATE_ROOT']; else process.env['MONOLITH_STUDIO_STATE_ROOT'] = prevState;
    testingWorker.forgetCatalogs();
  }
});

test('collision proxy integrates with OCCT solidCatalog and aligns world bounds through designFromPart', { skip: !python || !fs.existsSync(python) ? 'JOINS_OCCT_PYTHON is not installed' : false }, async () => {
  const prevStd = process.env[STANDARD_COMPONENTS_ENV];
  const prevState = process.env['MONOLITH_STUDIO_STATE_ROOT'];
  const dir = path.join(root, 'collision-occt');
  const appRoot = path.join(dir, 'app');
  const stdDir = path.join(dir, 'standard-components');
  const sources = path.join(dir, 'sources');
  const projectDir = path.join(appRoot, 'variants/projects/demo');
  fs.mkdirSync(path.join(stdDir, 'collision'), { recursive: true });
  fs.mkdirSync(path.join(sources, 'demo'), { recursive: true });
  fs.mkdirSync(projectDir, { recursive: true });
  try {
    process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
    process.env['JOINS_CAD_SOURCE_ROOT'] = sources;
    process.env[STANDARD_COMPONENTS_ENV] = stdDir;
    const proxyStep = path.join(stdDir, 'collision/pin.step');
    const made = spawnSync(python as string, ['-c', `
import sys
from OCP.BRepPrimAPI import BRepPrimAPI_MakeCylinder
from OCP.gp import gp_Ax2, gp_Dir, gp_Pnt
from OCP.STEPControl import STEPControl_Writer, STEPControl_AsIs
shape = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 0), gp_Dir(0, 0, 1)), 4.0, 20.0).Shape()
w = STEPControl_Writer(); w.Transfer(shape, STEPControl_AsIs); w.Write(sys.argv[1])
`, proxyStep], { encoding: 'utf8' });
    assert.equal(made.status, 0, made.stderr);
    const proxySha = crypto.createHash('sha256').update(fs.readFileSync(proxyStep)).digest('hex');
    const fp = 'e'.repeat(64);
    fs.writeFileSync(path.join(stdDir, 'catalogue.json'), JSON.stringify({
      parts: {
        pin: {
          name: 'Pin', step: 'parts/pin.step', boundsMm: [-4, -4, 0, 4, 4, 20], fingerprint: fp,
          datum: { sourceToPartMm: [[1, 0, 0, -5], [0, 1, 0, 2], [0, 0, 1, -10]] },
        },
      },
    }));
    fs.writeFileSync(path.join(stdDir, 'collision.json'), JSON.stringify({
      schema: 'monolith-standard-collision-v1',
      parts: { pin: { step: 'collision/pin.step', sha256: proxySha, boundsMm: [-4, -4, 0, 4, 4, 20] } },
    }));
    fs.writeFileSync(path.join(projectDir, 'shared.glb'), minimalGlb({ partLibrary: { parts: { Pin: fp } } }));
    fs.writeFileSync(path.join(projectDir, 'manifest.json'), JSON.stringify({ base: { parts: [{ occId: 'p1', comp: 'Pin' }] } }));
    fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), JSON.stringify({
      schema: 'studio-cad-sources-v1',
      files: { 'demo/pin@000000000000.step': { name: 'pin.step', sha256: '0'.repeat(64) } },
      occurrences: { p1: { file: 'demo/pin@000000000000.step', path: '', part: true } },
    }));
    const project = { root: appRoot, dataset: 'demo', projectId: 'demo' } as Project;
    const seatWorld = matrix(10);
    const localRaw = { min: [1, -6, 10] as [number, number, number], max: [9, 2, 30] as [number, number, number] };
    const worldBox = { min: [11, 14, -20] as [number, number, number], max: [19, 22, 0] as [number, number, number] };
    const build = {
      key: 'demo-occt',
      seatsHash: 'seats',
      occIds: new Set(['p1']),
      seat: () => ({ world: seatWorld, local: localRaw, box: worldBox }),
    } as unknown as Sample;
    const cat = await solidCatalog(project, build);
    assert.equal(cat.missing.size, 0, JSON.stringify([...cat.missing]));
    const solids = cat.solids.get('p1');
    assert.equal(solids?.length, 1);
    const box = solids?.[0]?.box;
    assert.ok(box);
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs((box.min[i] ?? 0) - (worldBox.min[i] ?? 0)) < 1e-3);
      assert.ok(Math.abs((box.max[i] ?? 0) - (worldBox.max[i] ?? 0)) < 1e-3);
    }
    const { source } = buildSources(project, build);
    const p1 = source.get('p1');
    assert.ok(p1);
    const flat = await testingWorker.flatParts(project, p1.file, [{ id: 'p1', ...p1 }]);
    assert.deepEqual(flat.placed['p1'], seatWorld.flat());
    assert.ok(fs.existsSync(flat.step));
    const reads = new ReadsWorker();
    try {
      const loaded = await reads.request({ load: true, key: 'proxy-read', source: p1.file, ...sourcePartsRequest([{ id: 'p1', ...p1 }]) });
      assert.equal(loaded['ok'], true);
      assert.deepEqual((loaded['placed'] as Record<string, number[]>)['p1'], seatWorld.flat());
      const readBox = (loaded['boxes'] as Record<string, number[]>)['p1'];
      assert.ok(readBox);
      for (let i = 0; i < 3; i++) {
        assert.ok(Math.abs((readBox[i] ?? 0) - (worldBox.min[i] ?? 0)) < 0.01);
        assert.ok(Math.abs((readBox[i + 3] ?? 0) - (worldBox.max[i] ?? 0)) < 0.01);
      }
    } finally { reads.close(); }
  } finally {
    if (prevStd === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = prevStd;
    if (prevState === undefined) delete process.env['MONOLITH_STUDIO_STATE_ROOT']; else process.env['MONOLITH_STUDIO_STATE_ROOT'] = prevState;
    testingWorker.forgetCatalogs();
  }
});

// Frame hardware and part-library STEP packaging checks (pipeline/package_builder_deploy.ts).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import * as packager from '../../pipeline/package_builder_deploy.ts';
import { newRowPaths } from '../../server/project_files.ts';
import { encodeGlb } from '../../scripts/generated_members_cache.ts';
import { restoreAfterEach, temporary } from './package_builder_deploy.support.ts';

restoreAfterEach();

test('a frame hardware STEP ships only when its catalogue record carries cleared terms', temporary(async directory => {
  const { PART_STEP_DIR, STANDARD_COMPONENTS_ENV, catalogueFile, hardwarePackStepFile, hardwarePackSteps, partLibraryStepEntries, readCatalogue } = await import('../../pipeline/standard_components.ts');
  const { partStepLink } = await import('../../core/step-assembly/adapters/part-library.ts');
  const FRAME_HARDWARE_INDEX = PART_STEP_DIR + 'frame-hardware.json';
  assert.equal(partStepLink('frame-hardware.json'), FRAME_HARDWARE_INDEX, 'the Builder reads the index where the site serves it');
  assert.equal(typeof partLibraryStepEntries, 'function');
  // A Builder and a standard components folder named for it: a pack of two parts, one cleared, one not.
  const builder = path.join(directory, 'repo', 'builder'), standardDir = path.join(directory, 'repo', 'standard-components'), parts = path.join(standardDir, 'parts');
  fs.mkdirSync(builder, { recursive: true });fs.mkdirSync(path.join(standardDir, 'packs'), { recursive: true });fs.mkdirSync(parts, { recursive: true });
  const identity = { rotationRows: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translationMm: [0, 0, 1], placementBoxMm: [[0, 0, 1], [2, 2, 3]] };
  const packFile = path.join(standardDir, 'packs', 'frame-hardware.json');
  fs.writeFileSync(packFile, JSON.stringify({ toleranceMm: 0.15,
    parts: { 'Cleared bracket': { catalogue: 'cleared', ...identity }, 'Open screw': { catalogue: 'open', ...identity } } }));
  const record = { step: 'parts/x.step', boundsMm: [0, 0, 0, 2, 2, 2] };
  fs.writeFileSync(path.join(standardDir, 'catalogue.json'), JSON.stringify({ parts: {
    cleared: { ...record, step: 'parts/cleared.step', terms: { licence: 'Vendor model, redistributed with its source credited', credit: 'Maker' } },
    open: { ...record, step: 'parts/open.step' } } }));
  fs.writeFileSync(path.join(parts, 'cleared.step'), 'cleared');fs.writeFileSync(path.join(parts, 'open.step'), 'open');
  // Unnamed, and outside any repository that holds standard components, no part can be served, and it reports that plainly without crashing.
  const named = process.env[STANDARD_COMPONENTS_ENV];
  delete process.env[STANDARD_COMPONENTS_ENV];
  const bare = hardwarePackSteps('frame-hardware', builder);
  assert.deepEqual(bare.parts, []);
  assert.deepEqual(bare.refused, []);
  assert.match(bare.unavailable ?? '', /no standard components catalogue/);
  const none = hardwarePackSteps('frame-hardware', builder, packFile);
  assert.deepEqual(none.parts, []);
  assert.match(none.unavailable ?? '', /no standard components catalogue/);
  assert.deepEqual(none.refused.map(item => [item.part, item.reason]), [['Cleared bracket', none.unavailable], ['Open screw', none.unavailable]]);
  assert.equal(hardwarePackStepFile(PART_STEP_DIR + 'cleared.step', builder), null);
  // The CAD import (pipeline/step_obj_import.ts) reads the same catalogue: none here, and named below.
  assert.deepEqual(readCatalogue(builder), {});
  assert.equal(catalogueFile('parts/cleared.step', builder), null);
  process.env[STANDARD_COMPONENTS_ENV] = standardDir;
  try {
    assert.deepEqual(Object.keys(readCatalogue(builder)).sort(), ['cleared', 'open']);
    assert.equal(catalogueFile('parts/cleared.step', builder)?.toString(), 'cleared');
    const steps = hardwarePackSteps('frame-hardware', builder);
    assert.equal(steps.unavailable, undefined);
    assert.deepEqual(steps.parts.map(step => step.part), ['Cleared bracket']);
    assert.deepEqual(steps.refused, [{ part: 'Open screw', reason: 'open has no cleared terms in the catalogue' }]);
    assert.equal(hardwarePackStepFile(PART_STEP_DIR + 'cleared.step', builder)?.toString(), 'cleared');
    assert.equal(hardwarePackStepFile(PART_STEP_DIR + 'open.step', builder), null, 'a part without cleared terms is never served');
    assert.deepEqual(JSON.parse(String(hardwarePackStepFile(FRAME_HARDWARE_INDEX, builder))),
      { parts: { 'Cleared bracket': { file: 'cleared.step', matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 1], credit: 'Maker' } } });
    // The packager ships exactly what is served.
    const root = packager.packagerConfig.ROOT;
    try {
      packager.packagerConfig.ROOT = builder;
      const out = path.join(directory, 'out');
      assert.deepEqual(packager.copyPartSteps(out), [FRAME_HARDWARE_INDEX, PART_STEP_DIR + 'cleared.step']);
      assert.deepEqual(fs.readdirSync(path.join(out, PART_STEP_DIR)).sort(), ['cleared.step', 'frame-hardware.json']);
    } finally { packager.packagerConfig.ROOT = root; }
    // A part that lands off its placement box is refused, not drawn somewhere else.
    fs.writeFileSync(path.join(directory, 'repo', 'standard-components', 'catalogue.json'), JSON.stringify({ parts: {
      cleared: { ...record, boundsMm: [0, 0, 0, 2, 2, 3], step: 'parts/cleared.step', terms: { licence: 'GNU GPL v3' } } } }));
    assert.match(hardwarePackSteps('frame-hardware', builder).refused[0]?.reason ?? '', /cleared lands 1\.000 mm off/);
    // A checkout without its LFS content holds a pointer, which is never served as the part.
    fs.writeFileSync(path.join(directory, 'repo', 'standard-components', 'catalogue.json'), JSON.stringify({ parts: { cleared: { ...record, step: 'parts/cleared.step', terms: { licence: 'GNU GPL v3' } } } }));
    fs.writeFileSync(path.join(parts, 'cleared.step'), 'version https://git-lfs.github.com/spec/v1\n');
    assert.equal(hardwarePackStepFile(PART_STEP_DIR + 'cleared.step', builder), null);
  } finally { if (named === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = named; }
  const glb = encodeGlb([{ name: 'tri', positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), normals: null, indices: new Uint32Array([0, 1, 2]), material: 'm' }], { test: true });
  assert.equal(new DataView(glb.buffer, glb.byteOffset, glb.byteLength).getUint32(0, true), 0x46546c67);
}));

test('part-library STEPs declared by cad_sources.json are copied, sha256-verified, and fail closed when missing', temporary(async directory => {
  const { PART_STEP_DIR, partLibraryStepEntries, readPartLibraryStep } = await import('../../pipeline/standard_components.ts');
  const { CAD_SOURCES_SCHEMA } = await import('../../server/cad_sources.ts');
  const projectDir = path.join(directory, 'project'), cadRoot = path.join(directory, 'cad-root'), out = path.join(directory, 'bundle');
  const stepBytes = Buffer.from('ISO-10303-21;\nEND-ISO-10303-21;\n');
  const sha = crypto.createHash('sha256').update(stepBytes).digest('hex');
  const key = 'demo/parts/bracket@' + sha.slice(0, 12) + '.step';
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(cadRoot, 'demo', 'parts'), { recursive: true });
  fs.writeFileSync(path.join(cadRoot, ...key.split('/')), stepBytes);
  // Assembly-level cad_sources.json (no part: true, not part-library adapter) yields no part STEPs.
  fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), JSON.stringify({
    schema: CAD_SOURCES_SCHEMA, files: { [key]: { name: 'bracket.step', sha256: sha } },
    occurrences: { occ_1: { file: key, path: 'Asm:1+Bracket:1' } },
  }));
  assert.deepEqual(partLibraryStepEntries(projectDir, 'demo', false), []);
  // Part-library cad_sources.json (part: true) resolves and copies the STEP into its project folder.
  fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), JSON.stringify({
    schema: CAD_SOURCES_SCHEMA, files: { [key]: { name: 'bracket.step', sha256: sha } },
    occurrences: { occ_1: { file: key, path: '', part: true } },
  }));
  const entries = partLibraryStepEntries(projectDir, 'demo', true);
  assert.deepEqual(entries, [{ relative: PART_STEP_DIR + 'demo/bracket.step', key, sha256: sha }]);
  const first = entries[0];
  assert.ok(first);
  assert.deepEqual(readPartLibraryStep(first, cadRoot), stepBytes);
  // Missing CAD source root or missing file fails closed instead of silently dropping the STEP.
  assert.throws(() => readPartLibraryStep(first, null), /JOINS_CAD_SOURCE_ROOT/);
  assert.throws(() => packager.copyPartSteps(out, { includeFrame: false, partLibrarySteps: entries, cadSourceRoot: path.join(directory, 'empty') }), /part-library STEP missing/);
  assert.deepEqual(packager.copyPartSteps(out, { includeFrame: false, partLibrarySteps: entries, cadSourceRoot: cadRoot }), [PART_STEP_DIR + 'demo/bracket.step']);
  assert.deepEqual(fs.readFileSync(path.join(out, PART_STEP_DIR, 'demo', 'bracket.step')), stepBytes);
  // verifyLogicalBundle accepts the verified part-library STEP, rejects tampering, and rejects a missing STEP.
  const bundleProj = path.join(out, 'variants', 'projects', 'demo');
  fs.mkdirSync(bundleProj, { recursive: true });
  fs.mkdirSync(path.join(out, 'variants', '_registry'), { recursive: true });
  fs.copyFileSync(path.join(projectDir, 'cad_sources.json'), path.join(bundleProj, 'cad_sources.json'));
  fs.writeFileSync(path.join(out, 'variants', '_registry', 'datasets.json'), JSON.stringify({
    schemaVersion: 3, datasets: {
      demo: { ...newRowPaths('demo'), derived: {}, stepAdapter: 'part-library' },
    },
  }));
  const okCheck = await packager.verifyLogicalBundle(out);
  const stepViolations = (okCheck.violations as string[]).filter(v => v.includes('part STEP') || v.includes('part-library STEP'));
  assert.deepEqual(stepViolations, []);
  fs.writeFileSync(path.join(out, PART_STEP_DIR, 'demo', 'bracket.step'), 'tampered');
  const tamperedCheck = await packager.verifyLogicalBundle(out);
  assert.ok((tamperedCheck.violations as string[]).some(v => v.includes('part STEP not cleared to ship: files/STEP-parts/demo/bracket.step')));
  fs.rmSync(path.join(out, PART_STEP_DIR, 'demo', 'bracket.step'));
  const missingCheck = await packager.verifyLogicalBundle(out);
  assert.ok((missingCheck.violations as string[]).some(v => v.includes('part-library STEP missing: files/STEP-parts/demo/bracket.step')));
}));

test('two projects can serve different parts with the same file name', temporary(async directory => {
  const { partLibraryStepEntries } = await import('../../pipeline/standard_components.ts');
  const { CAD_SOURCES_SCHEMA } = await import('../../server/cad_sources.ts');
  const { partStepLink } = await import('../../core/step-assembly/adapters/part-library.ts');
  const out = path.join(directory, 'bundle'), name = 'Bracket #1.step', ids = ['left', 'right'];
  const registry = path.join(out, 'variants/_registry'), datasets: Record<string, unknown> = {};
  const entries = ids.flatMap(id => {
    const key = id + '.step', bytes = Buffer.from('ISO-10303-21;\n/*' + id + '*/\nEND-ISO-10303-21;\n');
    const paths = newRowPaths(id), project = path.join(out, paths.base);
    datasets[id] = { ...paths, derived: {}, stepAdapter: 'part-library' };
    fs.mkdirSync(project, { recursive: true });
    fs.writeFileSync(path.join(directory, key), bytes);
    fs.writeFileSync(path.join(project, 'cad_sources.json'), JSON.stringify({ schema: CAD_SOURCES_SCHEMA,
      files: { [key]: { name, sha256: crypto.createHash('sha256').update(bytes).digest('hex') } },
      occurrences: { bracket: { file: key, part: true } } }));
    return partLibraryStepEntries(project, id, true);
  });
  fs.mkdirSync(registry, { recursive: true });
  fs.writeFileSync(path.join(registry, 'datasets.json'), JSON.stringify({ schemaVersion: 3, datasets }));
  const copy = (partLibrarySteps: typeof entries) => packager.copyPartSteps(out, { includeFrame: false, partLibrarySteps, cadSourceRoot: directory });
  assert.equal(copy(entries).length, 2);
  const check = await packager.verifyLogicalBundle(out);
  assert.deepEqual((check.violations as string[]).filter(v => v.includes('part STEP') || v.includes('part-library STEP')), []);
  const server = http.createServer((request, response) => {
    const step = entries.find(entry => '/' + entry.relative === decodeURIComponent(request.url ?? ''));
    if (step) response.end(fs.readFileSync(path.join(out, step.relative)));
    else response.writeHead(404).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    assert.ok(address && typeof address === 'object');
    for (const id of ids) {
      const file: Response = await fetch('http://127.0.0.1:' + address.port + '/' + partStepLink(name, id));
      assert.equal(file.status, 200);
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), fs.readFileSync(path.join(directory, id + '.step')));
    }
  } finally { server.close(); }
  const [a, b] = entries;
  assert.ok(a && b);
  assert.throws(() => copy([a, { ...b, relative: a.relative }]), /conflicting part STEPs/);
  assert.throws(() => partStepLink(name, '../'), /invalid dataset id/);
}));

test('part-library cad_sources.json rejects invalid schema and covers mixed flagged plus legacy occurrences', temporary(async directory => {
  const { PART_STEP_DIR, partLibraryStepEntries } = await import('../../pipeline/standard_components.ts');
  const { CAD_SOURCES_SCHEMA } = await import('../../server/cad_sources.ts');
  const projectDir = path.join(directory, 'project'), cadRoot = path.join(directory, 'cad-root'), out = path.join(directory, 'bundle');
  const flaggedBytes = Buffer.from('ISO-10303-21;\n/*flagged*/\nEND-ISO-10303-21;\n');
  const legacyBytes = Buffer.from('ISO-10303-21;\n/*legacy*/\nEND-ISO-10303-21;\n');
  const flaggedSha = crypto.createHash('sha256').update(flaggedBytes).digest('hex');
  const legacySha = crypto.createHash('sha256').update(legacyBytes).digest('hex');
  const flaggedKey = 'demo/parts/flagged@' + flaggedSha.slice(0, 12) + '.step';
  const legacyKey = 'demo/parts/legacy@' + legacySha.slice(0, 12) + '.step';
  fs.mkdirSync(projectDir, { recursive: true });
  fs.mkdirSync(path.join(cadRoot, 'demo', 'parts'), { recursive: true });
  fs.writeFileSync(path.join(cadRoot, ...flaggedKey.split('/')), flaggedBytes);
  fs.writeFileSync(path.join(cadRoot, ...legacyKey.split('/')), legacyBytes);

  // Invalid cad_sources.json schema must fail closed, never silently collapse to [].
  for (const invalid of [
    JSON.stringify({ schema: 'wrong-v0', files: {}, occurrences: {} }),
    JSON.stringify({ schema: CAD_SOURCES_SCHEMA, files: [], occurrences: {} }),
    JSON.stringify({ schema: CAD_SOURCES_SCHEMA, files: {}, occurrences: { occ_bad: { path: '' } } }),
    '{not-json',
  ]) {
    fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), invalid);
    assert.throws(() => partLibraryStepEntries(projectDir, 'demo', true), /invalid cad_sources\.json/);
  }
  const bundleProj = path.join(out, 'variants', 'projects', 'demo');
  fs.mkdirSync(bundleProj, { recursive: true });
  fs.mkdirSync(path.join(out, 'variants', '_registry'), { recursive: true });
  fs.writeFileSync(path.join(out, 'variants', '_registry', 'datasets.json'), JSON.stringify({
    schemaVersion: 3, datasets: {
      demo: { ...newRowPaths('demo'), derived: {}, stepAdapter: 'part-library' },
    },
  }));
  fs.writeFileSync(path.join(bundleProj, 'cad_sources.json'), JSON.stringify({ schema: 'wrong-v0', files: {}, occurrences: {} }));
  const badSchemaCheck = await packager.verifyLogicalBundle(out);
  assert.ok((badSchemaCheck.violations as string[]).some(v => v.includes('demo: part-library STEP map invalid') && v.includes('invalid cad_sources.json schema')));

  // Empty files/occurrences on an enabled part-library project must also fail closed.
  for (const emptyDoc of [
    { schema: CAD_SOURCES_SCHEMA, files: {}, occurrences: {} },
    { schema: CAD_SOURCES_SCHEMA, files: { [flaggedKey]: { name: 'flagged.step', sha256: flaggedSha } }, occurrences: {} },
  ]) {
    fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), JSON.stringify(emptyDoc));
    assert.throws(() => partLibraryStepEntries(projectDir, 'demo', true), /declares no part-library STEPs/);
  }
  fs.writeFileSync(path.join(bundleProj, 'cad_sources.json'), JSON.stringify({ schema: CAD_SOURCES_SCHEMA, files: {}, occurrences: {} }));
  const emptyCheck = await packager.verifyLogicalBundle(out);
  assert.ok((emptyCheck.violations as string[]).some(v => v.includes('demo: part-library STEP map invalid') && v.includes('declares no part-library STEPs')));

  // Mixed map with both part: true and legacy occurrences must copy and verify both STEPs.
  const mixedDoc = {
    schema: CAD_SOURCES_SCHEMA,
    files: {
      [flaggedKey]: { name: 'flagged.step', sha256: flaggedSha },
      [legacyKey]: { name: 'legacy.step', sha256: legacySha },
    },
    occurrences: {
      occ_flagged: { file: flaggedKey, path: '', part: true },
      occ_legacy: { file: legacyKey, path: 'Asm:1+Legacy:1' },
    },
  };
  fs.writeFileSync(path.join(projectDir, 'cad_sources.json'), JSON.stringify(mixedDoc));
  fs.copyFileSync(path.join(projectDir, 'cad_sources.json'), path.join(bundleProj, 'cad_sources.json'));
  const entries = partLibraryStepEntries(projectDir, 'demo', true);
  assert.deepEqual(entries.map(e => e.relative).sort(), [PART_STEP_DIR + 'demo/flagged.step', PART_STEP_DIR + 'demo/legacy.step']);
  assert.deepEqual(partLibraryStepEntries(projectDir, 'demo', false).map(e => e.relative).sort(), [PART_STEP_DIR + 'demo/flagged.step', PART_STEP_DIR + 'demo/legacy.step']);
  assert.deepEqual(
    packager.copyPartSteps(out, { includeFrame: false, partLibrarySteps: entries, cadSourceRoot: cadRoot }).sort(),
    [PART_STEP_DIR + 'demo/flagged.step', PART_STEP_DIR + 'demo/legacy.step'],
  );
  const bothOk = await packager.verifyLogicalBundle(out);
  assert.deepEqual((bothOk.violations as string[]).filter(v => v.includes('part STEP') || v.includes('part-library STEP')), []);
  fs.rmSync(path.join(out, PART_STEP_DIR, 'demo', 'legacy.step'));
  const missingLegacy = await packager.verifyLogicalBundle(out);
  assert.ok((missingLegacy.violations as string[]).some(v => v.includes('part-library STEP missing: files/STEP-parts/demo/legacy.step')));
}));

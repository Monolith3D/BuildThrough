import { registryWithFixture } from './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { withGeometryEngine } from '../../server/joins/engine.ts';
import { memoryEngine } from './joins_memory_engine.ts';
import { loadProject } from '../../server/joins/project.ts';
import { proofInputIdentity } from '../../server/joins/inputs.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-engine-consumers-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

for (const changed of ['adapter', 'adapter#path'] as const) test(`proof input identity pins ${changed} code`, async () => {
  const project = await loadProject('enclosure'), owner = path.join(root, `code-owner-${changed}`);
  fs.mkdirSync(path.join(owner, 'core'), {recursive:true});
  fs.writeFileSync(path.join(owner, 'core/datasets.registry.json'), registryWithFixture());
  const seam = path.join(owner, 'server/joins/engine.ts'), adapter = path.join(root, changed === 'adapter#path' ? 'configured#engine.cjs' : 'configured-engine.cjs');
  fs.mkdirSync(path.dirname(seam), {recursive:true});
  fs.writeFileSync(seam, 'original seam');
  fs.writeFileSync(adapter, 'original adapter');
  const engine = memoryEngine({key:'code',solids:new Map(),missing:new Map()});
  engine.buildSources = () => ({files:[],source:new Map()});
  const old = process.env['STUDIO_GEOMETRY_ENGINE'];
  process.env['STUDIO_GEOMETRY_ENGINE'] = `${adapter}#create`;
  try {
    const identity = () => withGeometryEngine(engine, () => proofInputIdentity({...project,root:owner}));
    const original = identity();
    assert.equal(identity(), original);
    // The seam is the engine's own source, named by the checker version: changing it is no change of inputs.
    fs.writeFileSync(seam, 'changed implementation');
    assert.equal(identity(), original);
    fs.writeFileSync(adapter, 'changed implementation');
    assert.notEqual(identity(), original, `the ${changed} code is pinned`);
  } finally {
    if (old === undefined) delete process.env['STUDIO_GEOMETRY_ENGINE']; else process.env['STUDIO_GEOMETRY_ENGINE'] = old;
  }
});

test('a build with a file that is missing does not hide the files of the parts it shares with other builds', async () => {
  const project = { ...await loadProject('enclosure') }, [one, two] = [...project.checkSamples.values()], file = path.join(root, 'shared-part.step');
  assert.ok(one && two);
  // Both builds have the same parts. The first one cannot say which files they come from.
  const engine = memoryEngine({key:'gap',solids:new Map(),missing:new Map()});
  engine.buildSources = (_project, sample) => { if (sample.key === 'one') throw new Error('a CAD file is missing'); return {files:[file],source:new Map()}; };
  const identity = () => withGeometryEngine(engine, () => proofInputIdentity(project));
  // Also when the build that can say it comes first and the other one names a file of its own.
  for (const builds of [['one', 'two'], ['two', 'one']]) {
    project.checkSamples = new Map(builds.map(key => [key, { ...one, key }]));
    if (builds[0] === 'two') engine.buildSources = (_project, sample) => ({files:[sample.key === 'one' ? file : `${file}.other`],source:new Map()});
    fs.writeFileSync(file, `first source ${builds.join()}\n`);
    const was = identity();
    fs.writeFileSync(file, `second source ${builds.join()}\n`);
    assert.notEqual(identity(), was, builds.join());
  }
});

test('proof input identity pins files reported by the selected engine', async () => {
  const project = await loadProject('enclosure'), file = path.join(root, 'engine-source.step');
  const engine = memoryEngine({key:'sources',solids:new Map(),missing:new Map()});
  let calls = 0;
  engine.buildSources = () => { calls++; return {files:[file],source:new Map()}; };
  fs.writeFileSync(file, 'first source\n');
  const identity = () => withGeometryEngine(engine, () => proofInputIdentity(project));
  const before = identity();
  assert.equal(identity(), before, 'unchanged engine inputs keep their identity');
  fs.writeFileSync(file, 'changed engine source with a different length\n');
  assert.notEqual(identity(), before, 'an engine source change invalidates the proof input identity');
  assert.equal(calls, 3 * project.checkSamples.size, 'each pin enumerates selected-engine sources for every check sample');
});

import { registryWithFixture } from './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { withGeometryEngine } from '../../server/joins/engine.ts';
import { memoryEngine } from './joins_memory_engine.ts';
import { emptyGraph } from '../../server/joins/model.ts';
import { loadProject } from '../../server/joins/project.ts';
import { gateFile } from '../../server/joins/gate.ts';
import { proofInputIdentity } from '../../server/joins/api.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-engine-consumers-'));
process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'project-revisions');
for (const key of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[key];
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

test('an external guide owner is admitted through its own proof reader', async () => {
  const owner = path.join(root, 'external-owner'), modules = path.join(owner, 'server/joins');
  fs.mkdirSync(modules, { recursive: true });
  fs.mkdirSync(path.join(owner, 'core'));
  fs.writeFileSync(path.join(owner, 'core/datasets.registry.json'), JSON.stringify({datasets:{owner:{base:'variants/projects/owner'}}}));
  const project = { dataset: 'owner', root: owner, projectId: 'owner', space: {axes:[],dimensions:[]}, checkSamples: new Map() };
  const shared = `export const project=${JSON.stringify({...project,checkSamples:undefined})};project.checkSamples=new Map();\nexport const sample={label:'one'};`;
  fs.writeFileSync(path.join(modules, 'project.ts'), shared + '\nexport const loadProject=async()=>project;');
  fs.writeFileSync(path.join(modules, 'resolve.ts'), "import {project,sample} from './project.ts';export const buildModel=()=>({project,samples:[{sample}],walk:[]});");
  fs.writeFileSync(path.join(modules, 'geometry.ts'), "export const proofOf=()=>[{checkedAt:'one',joins:[{join:'install',status:'proven',identity:'proof',motionKeys:['motion']},{join:'legacy',status:'floating',identity:'old',motionKeys:[]}]}];");
  fs.writeFileSync(path.join(modules, 'proof.ts'), 'export const proofQueue=()=>({unchecked:new Map(),pending:[],running:false});');
  const doc = { format:'monolith-sequence-doc-v2', dataset:'owner', seq:{steps:[],groups:[],stageOrder:[],stageTimelines:{}} };
  const sequenceFile = path.join(owner, 'sequence.json'), graphFile = path.join(owner, 'graph.json');
  fs.writeFileSync(sequenceFile, JSON.stringify(doc));
  fs.writeFileSync(graphFile, JSON.stringify(emptyGraph('owner')));
  const report = await gateFile(sequenceFile, graphFile);
  // An owner from before the support check was removed still answers floating for a proven motion.
  assert.deepEqual(report.support.map(row => [row.join, row.status, row.identity]), [['install', 'proven', 'proof'], ['legacy', 'proven', 'old']]);
});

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

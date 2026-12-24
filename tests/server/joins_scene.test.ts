// One resizable build: the parametric scene the Builder plays any offered size from, the STEP slicing
// the checks read evaluations through, and the relative hinge pivots the compiler emits. Everything runs on
// text and the stored trees.
//
// Run from the repository root (after the browser build): node tests/server/joins_scene.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { readGuide } from '../../server/guide_file.ts';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-scene-'));
delete process.env['SOLIDCRAFT_CLI'];
let rev = 0;
function scenario(name: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  process.env['JOINS_STORE_DIR'] = dir;
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(dir, 'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(dir, 'project-revisions');
  process.env['JOINS_DEFLECTION_FILE'] = path.join(dir, 'part_deflection.json');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(dir, 'written');
  rev = 0;
  return dir;
}
scenario('boot');
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { loadProject } = await import('../../server/joins/project.ts');
const { buildModel } = await import('../../server/joins/resolve.ts');
const { readGraph } = await import('../../server/joins/store.ts');
const { parametricScene, paramsFromCode, sceneForBuilder } = await import('../../server/joins/scene.ts');
const { Refused } = await import('../../server/joins/model.ts');
const { splitStep, sliceStep } = await import('../../server/joins/stepslice.ts');
const { transformPoint } = await import('../../server/joins/vec.ts');

type Json = Record<string, any>;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const why = (answer: Json): string => String(JSON.stringify(answer?.problems ?? answer)).slice(0, 600);
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);
test.after(() => fs.rmSync(root, { recursive: true, force: true }));

// Three parts as a CAD exporter writes them: P_1 related to its product through a representation
// relationship, P_2 named straight by its definition, P_3 a different solid. P_1 and P_2 are the same
// solid written twice. A quoted name carries a ; and a # that are text, not syntax.
const STEP = `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('fixture'),'2;1');
FILE_NAME('fixture.step','',(''),(''),'','','');
FILE_SCHEMA(('AP214'));
ENDSEC;
DATA;
#1=APPLICATION_CONTEXT('fixture');
#2=GEOMETRIC_REPRESENTATION_CONTEXT(3);
#10=PRODUCT('P_1','a name with ; and #99 inside','',(#1));
#11=PRODUCT_DEFINITION_FORMATION('','',#10);
#12=PRODUCT_DEFINITION('','',#11,#1);
#13=PRODUCT_DEFINITION_SHAPE('','',#12);
#14=SHAPE_DEFINITION_REPRESENTATION(#13,#15);
#15=SHAPE_REPRESENTATION('',(#16),#2);
#16=AXIS2_PLACEMENT_3D('',#17,$,$);
#17=CARTESIAN_POINT('',(0.,0.,0.));
#18=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#19,#16),#2);
#19=MANIFOLD_SOLID_BREP('P_1_body',#20);
#20=CLOSED_SHELL('',(#21));
#21=CARTESIAN_POINT('',(1.,2.,3.));
#22=SHAPE_REPRESENTATION_RELATIONSHIP('','',#15,#18);
#30=PRODUCT('P_2','P_2','',(#1));
#31=PRODUCT_DEFINITION_FORMATION('','',#30);
#32=PRODUCT_DEFINITION('','',#31,#1);
#33=PRODUCT_DEFINITION_SHAPE('','',#32);
#34=SHAPE_DEFINITION_REPRESENTATION(#33,#38);
#38=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#39),#2);
#39=MANIFOLD_SOLID_BREP('P_2_body',#40);
#40=CLOSED_SHELL('',(#41));
#41=CARTESIAN_POINT('',(1.,2.,3.));
#50=PRODUCT('P_3','P_3','',(#1));
#51=PRODUCT_DEFINITION_FORMATION('','',#50);
#52=PRODUCT_DEFINITION('','',#51,#1);
#53=PRODUCT_DEFINITION_SHAPE('','',#52);
#54=SHAPE_DEFINITION_REPRESENTATION(#53,#58);
#58=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#59),#2);
#59=MANIFOLD_SOLID_BREP('P_3_body',#60);
#60=CLOSED_SHELL('',(#61));
#61=CARTESIAN_POINT('',(1.,2.,4.));
#70=NEXT_ASSEMBLY_USAGE_OCCURRENCE('','','',#12,#32,$);
ENDSEC;
END-ISO-10303-21;
`;
const numbers = (file: string): number[] => [...fs.readFileSync(file, 'latin1').matchAll(/^#(\d+)=/gm)].map(m => Number(m[1]));

test('an evaluation is cut into one STEP per part by its text, and a solid written twice is one identity', () => {
  const dir = scenario('split');
  const source = path.join(dir, 'evaluation.step');
  fs.writeFileSync(source, STEP, 'latin1');
  const split = path.join(dir, 'split');
  const index = splitStep(source, split);
  assert.deepEqual(Object.fromEntries(Object.entries(index.solids).map(([n, s]) => [n, s.file])), { P_1_body: 'P_1.step', P_2_body: 'P_2.step', P_3_body: 'P_3.step' });
  assert.equal(index.solids['P_1_body']?.identity, index.solids['P_2_body']?.identity, 'the same solid under other entity numbers');
  assert.notEqual(index.solids['P_1_body']?.identity, index.solids['P_3_body']?.identity, 'a different solid');
  // A part is its product's whole definition, through the relationship, and nothing of another part.
  assert.deepEqual(numbers(path.join(split, 'P_1.step')), [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22]);
  assert.deepEqual(numbers(path.join(split, 'P_2.step')), [1, 2, 30, 31, 32, 33, 34, 38, 39, 40, 41]);
  assert.match(fs.readFileSync(path.join(split, 'P_1.step'), 'latin1'), /#10=PRODUCT\('P_1','a name with ; and #99 inside','',\(#1\)\);/, 'quoted text is text');
  // Made once per source content.
  const mtime = fs.statSync(path.join(split, 'index.json')).mtimeMs;
  assert.deepEqual(splitStep(source, split), index);
  assert.equal(fs.statSync(path.join(split, 'index.json')).mtimeMs, mtime);
  // A slice merges the asked parts, each entity once, and is made once.
  const slice = sliceStep(index, split, ['P_2_body', 'P_1_body'], path.join(dir, 'slices'));
  assert.deepEqual(numbers(slice), [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 30, 31, 32, 33, 34, 38, 39, 40, 41]);
  assert.match(fs.readFileSync(slice, 'latin1'), /^ISO-10303-21;[\s\S]*DATA;[\s\S]*ENDSEC;\nEND-ISO-10303-21;\n$/);
  assert.equal(sliceStep(index, split, ['P_1_body', 'P_2_body'], path.join(dir, 'slices')), slice);
  assert.throws(() => sliceStep(index, split, ['P_9_body'], path.join(dir, 'slices')), /none of the asked solids/);
});

test('a STEP file is cut the same with a spaced or named DATA section, comments and entities in several sections', () => {
  const cut = (name: string, text: string) => {
    const dir = scenario(name), source = path.join(dir, 'evaluation.step');
    fs.writeFileSync(source, text, 'latin1');
    const index = splitStep(source, path.join(dir, 'split'));
    return Object.fromEntries(Object.entries(index.solids).map(([solid, { file, identity }]) => [solid, { identity, text: fs.readFileSync(path.join(dir, 'split', file), 'latin1') }]));
  };
  const plain = cut('data-plain', STEP), first = STEP.indexOf('\n#', STEP.indexOf('DATA;')), middle = STEP.indexOf('\n#', STEP.length / 2);
  assert.equal(Object.keys(plain).length, 3);
  assert.deepEqual(cut('data-spaced', STEP.replace('DATA;', 'DATA ;')), plain);
  assert.deepEqual(cut('data-named', STEP.replace('DATA;', "DATA('one');")), plain);
  assert.deepEqual(cut('data-comments', STEP.slice(0, first) + '\n/* #1=X(;) */' + STEP.slice(first)), plain);
  assert.deepEqual(cut('data-sections', STEP.slice(0, middle) + '\nENDSEC;\nDATA;' + STEP.slice(middle)), plain);
});
test('slices preserve whitespace and complete multiline STEP records', () => {
  const dir = scenario('split-whitespace');
  const source = path.join(dir, 'evaluation.step');
  const formatted = STEP.replace(/^(#\d+)=/gm, '$1 \t=\n  ')
    .replace("PRODUCT('P_1','a name with ; and #99 inside','',(#1));", "PRODUCT('P_1','a name with ; and #99 inside',\n  '',(#1));");
  fs.writeFileSync(source, formatted, 'latin1');
  const split = path.join(dir, 'split');
  const index = splitStep(source, split);
  assert.equal(Object.keys(index.solids).length, 3);
  const slices = path.join(dir, 'slices');
  fs.mkdirSync(slices);
  const legacyKey = crypto.createHash('sha256').update(index.stamp + '|P_1.step;P_2.step').digest('hex').slice(0, 32);
  const stale = path.join(slices, `slice-${legacyKey}.step`);
  fs.writeFileSync(stale, 'DATA;\nENDSEC;');
  const slice = sliceStep(index, split, ['P_2_body', 'P_1_body'], slices);
  assert.notEqual(slice, stale, 'an old empty slice is not reused');
  const text = fs.readFileSync(slice, 'latin1');
  const expected = [1, 2, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 30, 31, 32, 33, 34, 38, 39, 40, 41];
  assert.deepEqual([...text.matchAll(/^#(\d+)\s*=/gm)].map(m => Number(m[1])), expected);
  for (const record of formatted.slice(formatted.indexOf('DATA;') + 5, formatted.lastIndexOf('ENDSEC;')).split(/\n(?=#)/)) {
    const id = /^#(\d+)/.exec(record.trim());
    if (id && expected.includes(Number(id[1]))) assert.ok(text.includes(record.trim()), `entity ${id[1]} is complete`);
  }
  assert.equal(sliceStep(index, split, ['P_1_body', 'P_2_body'], slices), slice);
});

test('a hinge pivot is carried relative to its hinge part, and is the absolute pivot at the reference seats', async () => {
  scenario('pivot');
  // The door unit: its panel with the hinge pin put through it (no given lists them: authored in reverse).
  const door = await write({ op: 'add', join: { id: 'door', base: { part: { name: '*_flap_sheet_L', in: '*_Left_Flap' } }, inputs: [{ part: { name: '24mm_pivot_pin', in: '*_Left_Flap' }, how: { kind: 'place', dir: '+z', distance: 30 } }] } });
  assert.equal(door.ok, true, why(door));
  // Hung on the rest of the machine, the frame staying in it.
  const hung = await write({ op: 'add', join: { id: 'hang', base: { result: 'rest' }, inputs: [{ result: 'door', how: { kind: 'place', dir: '+z', distance: 40, open: { axis: '+z', through: { name: '24mm_pivot_pin' }, angle: 90 } } }] } });
  assert.equal(hung.ok, true, why(hung));
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(compiled.ok, true, why(compiled));
  const guide = readGuide(fs.readFileSync(compiled['sequence'], 'utf8'), 'the guide'), turns = guide.pages.flatMap(page => page.moves ?? []).filter(move => move.turn);
  assert.ok(turns.length, 'the door turns');
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  const seats = new Map<string, number[]>();
  for (const sm of model.samples.filter(m => m.sample.stored)) {
    const op = sm.operations.get('hang')?.[0];
    assert.ok(op?.hinge, `a hinged arrival at ${sm.sample.label}`);
    const seat = sm.sample.seat(op.hinge.part);
    assert.ok(seat, `the hinge part is seated at ${sm.sample.label}`);
    seats.set('occ|' + op.hinge.part, transformPoint(seat.world, op.hinge.local) as number[]);
  }
  for (const { about } of turns) {
    const part = guide.parts[about?.on ?? -1], key = typeof part === 'string' ? part : part?.[0] ?? '', resolved = seats.get(key);
    assert.ok(about && resolved, `${key} is a hinge part`);
    resolved.forEach((v, k) => assert.ok(Math.abs(v - (about.at[k] ?? 0)) < 1e-3, `${resolved.join()} is ${about.at.join()}`));
  }
  // Each stored tree is an internal sample keyed by its parameter values, its code the family and its sizes.
  const stored = project.samples.filter(s => s.stored).map(s => [s.code, s.evaluation, s.occIds.size]);
  assert.deepEqual(stored, [
    ['FL-250-250-250', 'tree=FL_250', 246], ['FL-300-300-300', 'tree=FL_300', 246], ['FL-350-350-350', 'tree=FL_350', 246],
    ['FI-250-250-250', 'tree=FI_250', 250], ['FI-300-300-250', 'tree=FI_300', 250], ['FI-300-300-300', 'tree=FI_300_Cube', 250], ['FI-350-350-250', 'tree=FI_350', 250],
  ]);
  // Nothing evaluated in this state root: no family has a reference, and no size is shown.
  const scene = await handle({ op: 'scene', dataset: 'enclosure', config: 'FI-300-300-250' } as never) as Json;
  assert.ok(codes(scene).includes('NO_REFERENCE'), why(scene));
  const builder = await sceneForBuilder('enclosure', 'FI-300-300-250', { evaluate: false });
  assert.equal(builder.status, 400);
  const unknown = await sceneForBuilder('enclosure', 'QQ', { evaluate: false });
  assert.equal(unknown.status, 400);
});

test('the decision matrix says which builds have a guide, which parts are drawn twice and which are background', async (t) => {
  const dir = scenario('marks'), was = await loadProject('enclosure'), [twice = '', behind = ''] = was.occ.keys(), matrixFile = path.join(dir, 'decision_matrix.json');
  const option = (code: string, more = {}) => ({ id: 'opt_' + code, kind: 'option', optAxis: 'finish', optCode: code, ...more }), values = [{ code: 'A', default: true }, { code: 'B' }];
  fs.writeFileSync(matrixFile, JSON.stringify({ version: 1, axes: [{ id: 'finish', values }], sections: [], rows: [option('A'), option('B', { guide: false }), { id: 'all', occurrences: [...was.occ.keys()], duplicates: [twice], background: [behind] }] }));
  const registryEnv = 'MONOLITH_STUDIO_LOCAL_REGISTRY', before = process.env[registryEnv], registry = JSON.parse(fs.readFileSync(String(before), 'utf8')) as { datasets: Record<string, Record<string, unknown>> };
  registry.datasets['marks'] = { ...registry.datasets['enclosure'], project: 'marks', matrix: matrixFile };
  process.env[registryEnv] = path.join(dir, 'datasets.json');
  fs.writeFileSync(String(process.env[registryEnv]), JSON.stringify(registry));
  t.after(() => { process.env[registryEnv] = before; });
  const project = await loadProject('marks');
  assert.deepEqual(project.samples.map(({ code }) => code), ['A']);
  assert.deepEqual([project.samples[0]?.occIds.has(twice), project.samples[0]?.occIds.has(behind), [...project.background]], [false, true, [behind]]);
});

// A single imported STEP: its decision matrix lists no axes, so its one build is ALL, any size numbers ride after
// ALL, and with no parametric model the scene refusal points at the reads that do answer.
test('a project with no options is read as ALL, and with no parametric model it names the reads that answer', async (t) => {
  const dir = scenario('single');
  const width = { id: 'width', min: 200, max: 400, step: 50, default: 250 };
  const matrixFile = path.join(dir, 'decision_matrix.json');
  fs.writeFileSync(matrixFile, JSON.stringify({ version: 1, axes: [], sections: [], rows: [], dimensions: [width] }));
  const registryEnv = 'MONOLITH_STUDIO_LOCAL_REGISTRY', was = process.env[registryEnv];
  const registry = JSON.parse(fs.readFileSync(String(was), 'utf8')) as { datasets: Record<string, Record<string, unknown>> };
  registry.datasets['single'] = { ...registry.datasets['enclosure'], project: 'single', matrix: matrixFile };
  process.env[registryEnv] = path.join(dir, 'datasets.json');
  fs.writeFileSync(String(process.env[registryEnv]), JSON.stringify(registry));
  t.after(() => { process.env[registryEnv] = was; });
  const refused = (code: string, message = /./) => (e: unknown): boolean => e instanceof Refused && e.problems[0]?.code === code && message.test(e.problems[0].message);
  const project = await loadProject('single');
  assert.deepEqual(project.samples.filter(s => s.stored).map(s => [s.code, s.label]), [['ALL', '250']], 'the one stored sample is addressed as ALL');
  assert.deepEqual(await paramsFromCode(project, 'ALL'), { width: 250 }, 'the bare code is the default size');
  assert.deepEqual(await paramsFromCode(project, 'ALL-300'), { width: 300 }, 'ALL is the code and 300 the size, never a size of its own');
  assert.deepEqual(await paramsFromCode(project, 'all-350'), { width: 350 });
  for (const bad of ['', 'M', 'FI-300']) await assert.rejects(paramsFromCode(project, bad), refused('UNKNOWN_CONFIG', /one build is ALL/), JSON.stringify(bad));
  for (const bad of ['ALL-275', 'ALL-300-300']) await assert.rejects(paramsFromCode(project, bad), refused('BAD_SIZE'), bad);
  await assert.rejects(parametricScene(project, { width: 300 }), (e: unknown) => refused('NO_REFERENCE', /no parametric model/)(e) && e instanceof Refused && /inventory/.test(String(e.problems[0]?.alternatives)));
  const read = await handle({ op: 'scene', dataset: 'single', config: 'ALL' });
  assert.match(JSON.stringify(read), /"code":"NO_REFERENCE"/);
  assert.equal((await sceneForBuilder('single', 'ALL-300', { evaluate: false })).status, 400);
});

test('paramsFromCode enforces conditional dimension bounds and skips size-keyed axes', async (t) => {
  const dir = scenario('bounded-scene');
  const matrixFile = path.join(dir, 'decision_matrix.json');
  fs.writeFileSync(matrixFile, JSON.stringify({
    version: 1,
    axes: [
      { id: 'family', values: [{ code: 'FI', default: true }, { code: 'FL' }] },
      { id: 'size', fromDimensions: ['build_x', 'build_y', 'build_z'], values: [{ code: '250X250X250' }, { code: '300X300X300' }] },
    ],
    dimensions: [
      { id: 'build_x', min: 150, max: 600, step: 10, default: 300, surface: 'builder.parametric-scene', bounds: [{ when: { family: ['FI'] }, min: 250, max: 350, step: 50, snap: true }] },
      { id: 'build_y', min: 150, max: 600, step: 10, default: 300, surface: 'builder.parametric-scene', bounds: [{ when: { family: ['FI'] }, min: 250, max: 350, step: 50, snap: true }] },
      { id: 'build_z', min: 150, max: 600, step: 10, default: 250, surface: 'builder.parametric-scene', bounds: [{ when: { family: ['FI'] }, min: 250, max: 250 }] },
      { id: 'top_hat', min: 0, max: 200, step: 10, default: 0, when: { family: ['FI'] } },
    ],
    sections: [],
    rows: [],
  }));
  const registryEnv = 'MONOLITH_STUDIO_LOCAL_REGISTRY', was = process.env[registryEnv];
  const registry = JSON.parse(fs.readFileSync(String(was), 'utf8')) as { datasets: Record<string, Record<string, unknown>> };
  registry.datasets['bounded'] = { ...registry.datasets['enclosure'], project: 'bounded', matrix: matrixFile };
  process.env[registryEnv] = path.join(dir, 'datasets.json');
  fs.writeFileSync(String(process.env[registryEnv]), JSON.stringify(registry));
  t.after(() => { process.env[registryEnv] = was; });
  const refused = (code: string) => (e: unknown): boolean => e instanceof Refused && e.problems[0]?.code === code;
  const project = await loadProject('bounded');
  assert.deepEqual(await paramsFromCode(project, 'FI-300-350-250'), { family: 'FI', size: '300X350X250', build_x: 300, build_y: 350, build_z: 250, top_hat: 0 });
  assert.deepEqual(await paramsFromCode(project, 'FI-250X250X250'), { family: 'FI', size: '250X250X250', build_x: 250, build_y: 250, build_z: 250, top_hat: 0 });
  assert.deepEqual(await paramsFromCode(project, 'FL-420-420-310'), { family: 'FL', size: '420X420X310', build_x: 420, build_y: 420, build_z: 310, top_hat: 0 });
  for (const bad of ['FI-400-300-250', 'FI-270-300-250', 'FI-300-300-300', 'FI--300-250']) {
    await assert.rejects(paramsFromCode(project, bad), refused('BAD_SIZE'), bad);
  }
});

test('a catalog read once is known from the state root in a later process, without the worker', async (t) => {
  const dir = scenario('known');
  const { knownCatalog, testingWorker } = await import('../../server/joins/solidcraft.ts');
  const project = await loadProject('enclosure');
  const sample = project.samples.find(s => s.stored);
  assert.ok(sample);
  // Stand-in CAD sources (their content is the catalog's key, nothing reads them here), made as the
  // source lookup names them missing.
  const was = process.env['JOINS_CAD_SOURCE_ROOT'];
  process.env['JOINS_CAD_SOURCE_ROOT'] = path.join(dir, 'cad');
  t.after(() => { if (was === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT']; else process.env['JOINS_CAD_SOURCE_ROOT'] = was; });
  let file = '';
  for (let tries = 0; tries < 200 && !file; tries++) {
    try { file = testingWorker.catalogFile(project, sample); } catch (error) {
      const missing = /the CAD source (.+) is missing/.exec(String((error as Error).message))?.[1];
      if (!missing) throw error;
      fs.mkdirSync(path.dirname(missing), { recursive: true });
      fs.writeFileSync(missing, 'stand-in');
    }
  }
  assert.ok(file, 'every source stood in');
  assert.equal(knownCatalog(project, sample), null, 'nothing read yet');
  // As a check left it: one part's solid, the frame its placement.
  const id = [...sample.occIds].sort().find(o => sample.seat(o));
  assert.ok(id);
  const seat = sample.seat(id)?.world ?? [];
  const matrix = [0, 1, 2, 3].flatMap(i => [0, 1, 2, 3].map(j => i < 3 ? (seat[i]?.[j] ?? 0) : (j === 3 ? 1 : 0)));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ solids: { [id]: [{ hash: 'h', matrix, box: [0, 0, 0, 1, 1, 1] }] }, why: {} }));
  testingWorker.forgetCatalogs();
  const known = knownCatalog(project, sample);
  assert.ok(known, 'read from the state root');
  assert.equal(known.solids.get(id)?.[0]?.hash, 'h');
  assert.equal(testingWorker.running(), false, 'no worker started');
});

test('the slice format invalidates an empty derived flat cache without deleting it', async (t) => {
  const dir = scenario('flat-format');
  const source = path.join(dir, 'evaluation.step');
  fs.writeFileSync(source, STEP, 'latin1');
  const { FlattenWorker, testingWorker } = await import('../../server/joins/solidcraft.ts');
  const parts = [{ id: 'part', path: '', names: ['P_1_body'] }];
  const digest = crypto.createHash('sha256').update(STEP).digest('hex');
  const legacyKey = crypto.createHash('sha256').update(digest + '|part=["P_1_body"]').digest('hex').slice(0, 32);
  const flatDir = path.join(dir, 'state', 'joins', 'flat');
  fs.mkdirSync(flatDir, { recursive: true });
  const stale = path.join(flatDir, legacyKey);
  const empty = JSON.stringify({ placed: {}, missing: ['part'], why: { part: 'empty old slice' } });
  fs.writeFileSync(stale + '.step', 'old empty flat STEP');
  fs.writeFileSync(stale + '.json', empty);
  const placement = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  let calls = 0;
  t.mock.method(FlattenWorker.prototype, 'request', async (body: Record<string, unknown>) => {
    calls++;
    assert.notEqual(body['source'], source, 'flattening reads the current named slice');
    assert.match(fs.readFileSync(String(body['source']), 'latin1'), /MANIFOLD_SOLID_BREP\('P_1_body'/);
    fs.writeFileSync(String(body['out']), 'fresh flat STEP');
    return { ok: true, placed: { part: placement }, missing: [], why: {} };
  });
  const project = { root: path.resolve(import.meta.dirname, '../..'), dataset: 'flat-format' } as never;
  const flat = await testingWorker.flatParts(project, source, parts);
  assert.deepEqual(flat.placed, { part: placement });
  assert.notEqual(flat.step, stale + '.step');
  assert.equal(calls, 1);
  assert.deepEqual((await testingWorker.flatParts(project, source, parts)).placed, flat.placed);
  assert.equal(calls, 1, 'the current format reuses its cached flat');
  assert.equal(fs.readFileSync(stale + '.json', 'utf8'), empty, 'old entries remain untouched');
});

// The pieces of the STEP of a whole build that need no kernel: reading the structure of a file, matching its parts to the build, what a reader is told, and the job itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { MatrixDocument } from './build-resolve.js';
import type { SectionProfile } from './profile-sweep.js';
import { at, must } from './checked.js';
import { patience } from './patient-read.js';
import type { AssemblyInput } from './step-assembly/assembler.js';

globalThis.location = { search: '', pathname: '/builder.html', hostname: 'localhost', href: 'http://localhost:8785/builder.html' } as unknown as Location;
const { setConfiguration } = await import('./state-configuration.js');
const { datasetRow } = await import('./state-doubles.support.ts');
const { setMatrix } = await import('./state-matrix.js');
const { setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');
const { registerGeneratedStepAdapter } = await import('./step-assembly/adapters/index.js');
const { sectionCurveLoops, srgbToLinear, treeName } = await import('./step-assembly/assembler.js');
const { assembleBuildStep, captureStepAssemblyContext, missingFromStats, stepFailureReason } = await import('./step-assembly/client.js');
const { instantiateKernel } = await import('./step-assembly/kernel.js');
const { fileFrame, matchParts, partKey } = await import('./step-assembly/match.js');
const { invertRigid, multiply } = await import('./matrix.js');
const { readStepStructure } = await import('./step-assembly/step-structure.js');

const near = (a: readonly number[], b: readonly number[], tol = 1e-9) => a.length === b.length && a.every((v, i) => Math.abs(v - at(b, i)) <= tol);
const moved = (x = 0, y = 0, z = 0) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

/** A file as a CAD package writes it, in millimetres: a plate, and a screw twice in an assembly that is turned a quarter about Z and stands at (100, 0, 5). */
function stepText(): string {
  const lines = ["#90=PRODUCT_CONTEXT('',#92,'mechanical')", "#91=PRODUCT_DEFINITION_CONTEXT('part definition',#92,'design')", "#92=APPLICATION_CONTEXT('automotive design')",
    "#80=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNIT_ASSIGNED_CONTEXT((#81))REPRESENTATION_CONTEXT('',''))", '#81=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.))', "#62=DIRECTION('',(0.,0.,1.))", "#63=DIRECTION('',(1.,0.,0.))", "#66=DIRECTION('',(0.,1.,0.))"];
  ['Root', 'Screws', 'Plate', 'M3 screw'].forEach((name, i) => lines.push(`#${i * 3 + 1}=PRODUCT('${name}','${name}','',(#90))`, `#${i * 3 + 2}=PRODUCT_DEFINITION_FORMATION('','',#${i * 3 + 1})`, `#${i * 3 + 3}=PRODUCT_DEFINITION('design','',#${i * 3 + 2},#91)`,
    `#${20 + i}=PRODUCT_DEFINITION_SHAPE('','',#${i * 3 + 3})`, `#${30 + i}=SHAPE_REPRESENTATION('',(#60),#80)`, `#${34 + i}=SHAPE_DEFINITION_REPRESENTATION(#${20 + i},#${30 + i})`));
  [[60, '0.,0.,0.', 63], [64, '100.,0.,5.', 66], [67, '10.,0.,0.', 63], [69, '20.,0.,0.', 63]].forEach(([id, place, along], i) => lines.push(`#${String(id)}=AXIS2_PLACEMENT_3D('',#${100 + i},#62,#${String(along)})`, `#${100 + i}=CARTESIAN_POINT('',(${String(place)}))`, `#${70 + i}=ITEM_DEFINED_TRANSFORMATION('','',#60,#${String(id)})`));
  ([['Plate:1', 0, 2], ['_Screws:1', 0, 1], ['M3 screw:1', 1, 3], ['M3 screw:2', 1, 3]] as const).forEach(([name, into, what], i) => lines.push(`#${40 + i}=NEXT_ASSEMBLY_USAGE_OCCURRENCE('${i + 1}','${name}','',#${into * 3 + 3},#${what * 3 + 3},$)`, `#${44 + i}=PRODUCT_DEFINITION_SHAPE('','',#${40 + i})`,
    `#${50 + i}=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#${55 + i},#${44 + i})`, `#${55 + i}=(REPRESENTATION_RELATIONSHIP('','',#${30 + what},#${30 + into})REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#${70 + i})SHAPE_REPRESENTATION_RELATIONSHIP())`));
  return `ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('AUTOMOTIVE_DESIGN'));\nENDSEC;\nDATA;\n${lines.sort((a, b) => parseInt(a.slice(1)) - parseInt(b.slice(1))).join(';\n')};\nENDSEC;\nEND-ISO-10303-21;\n`;
}

test('a STEP file is read as the parts it holds: their names, where they are, and in which unit', () => {
  const { unitMm, leaves } = readStepStructure(stepText()), quarter = (y: number) => [0, -1, 0, 100, 1, 0, 0, y, 0, 0, 1, 5, 0, 0, 0, 1];
  assert.equal(unitMm, 1);
  const placed = new Map([['Plate:1 9', moved()], ['_Screws:1 > M3 screw:1 12', quarter(10)], ['_Screws:1 > M3 screw:2 12', quarter(20)]]), name = ({ names, definition }: typeof leaves[number]) => `${names.join(' > ')} ${String(definition)}`;
  assert.deepEqual(leaves.map(name).sort(), [...placed.keys()]);
  for (const leaf of leaves) assert.ok(near(leaf.matrix, must(placed.get(name(leaf)), 'its place')), `${name(leaf)}: ${leaf.matrix.join()}`);
  assert.equal(must(leaves.find(({ definition }) => definition === 12), 'a screw').rank, 12, 'the twelfth thing in the file');
  const metres = readStepStructure(stepText().replace('SI_UNIT(.MILLI.,.METRE.)', 'SI_UNIT($,.METRE.)'));
  assert.deepEqual([metres.unitMm, must(metres.leaves.find(({ names }) => names.at(-1) === 'M3 screw:1'), 'a screw').matrix[3]], [1000, 100000]);
  assert.throws(() => readStepStructure('not a step file'), /no DATA section/);
  assert.ok(near(multiply(quarter(10), invertRigid(quarter(10))), moved()));
});

test('readStepStructure skips unreferenced points and directions while keeping face and solid colours', () => {
  const extra = [
    "#200=CARTESIAN_POINT('',(not-a-number,1.,2.))",
    "#201=DIRECTION('',(1.,0.,0.))",
    "#210=ADVANCED_FACE('',(),#211,.T.)",
    "#211=PLANE('',#60)",
    "#212=CLOSED_SHELL('',(#210))",
    "#213=MANIFOLD_SOLID_BREP('PlateSolid',#212)",
    "#214=COLOUR_RGB('red',1.,0.,0.)",
    "#215=FILL_AREA_STYLE_COLOUR('',#214)",
    "#216=FILL_AREA_STYLE('',(#215))",
    "#217=SURFACE_STYLE_FILL_AREA(#216)",
    "#218=SURFACE_SIDE_STYLE('',(#217))",
    "#219=SURFACE_STYLE_USAGE(.BOTH.,#218)",
    "#220=PRESENTATION_STYLE_ASSIGNMENT((#219))",
    "#221=STYLED_ITEM('face',(#220),#210)",
    "#222=COLOUR_RGB('blue',0.,0.,1.)",
    "#223=FILL_AREA_STYLE_COLOUR('',#222)",
    "#224=FILL_AREA_STYLE('',(#223))",
    "#225=SURFACE_STYLE_FILL_AREA(#224)",
    "#226=SURFACE_SIDE_STYLE('',(#225))",
    "#227=SURFACE_STYLE_USAGE(.BOTH.,#226)",
    "#228=PRESENTATION_STYLE_ASSIGNMENT((#227))",
    "#229=STYLED_ITEM('solid',(#228),#213)",
  ].join(';\n') + ';\n';
  const withColors = stepText()
    .replace("#32=SHAPE_REPRESENTATION('',(#60),#80)", "#32=SHAPE_REPRESENTATION('',(#60,#213),#80)")
    .replace('ENDSEC;\nEND-ISO-10303-21;', extra + 'ENDSEC;\nEND-ISO-10303-21;');
  const parsed = readStepStructure(withColors);
  const plateColors = parsed.colors.get(9) ?? [];
  assert.deepEqual(plateColors.map(({ kind, rgb }) => ({ kind, rgb })), [
    { kind: 'solid', rgb: [0, 0, 1] },
    { kind: 'face', rgb: [1, 0, 0] },
  ]);
  assert.ok(plateColors.every(({ rank }) => rank > 0));
});

test('a STEP file reads the same with a spaced or named DATA section, with comments, and with its parts in several sections', () => {
  const text = stepText(), plain = readStepStructure(text), first = text.indexOf('\n#'), middle = text.indexOf('\n#', text.length / 2);
  for (const [why, other] of [
    ['a space', text.replace('DATA;', 'DATA ;')], ['a name', text.replace('DATA;', "DATA('one');")], ['a comment', text.slice(0, first) + '\n/* #1=X(;) */' + text.slice(first)],
    ['two sections', text.slice(0, middle) + '\nENDSEC;\nDATA;' + text.slice(middle)], ['a comment between them', text.slice(0, middle) + '\nENDSEC; /* the second */\n/* part */ DATA;' + text.slice(middle)],
  ] as const) assert.deepEqual(readStepStructure(other), plain, why);
});

test('a file lands on the build it was drawn for, however it was exported, and each part on its own', () => {
  assert.deepEqual(['F695 flanged bearing__geo_cc0c45e9', '_M3x8 SHCS (1):4', 'GT2 20T 9mm pulley de-hubbed '].map(partKey), ['f695 flanged bearing', '_m3x8 shcs', 'gt2 20t 9mm pulley de-hubbed']);
  assert.equal(treeName('_Sheet_metal_FL_9mm_front_left_motor_mount:1'), 'Sheet metal FL 9mm front left motor mount');
  const halfTurn = [-1, 0, 0, 50, 0, -1, 0, 20, 0, 0, 1, 0, 0, 0, 0, 1], part = (key: string, x: number, y = 0) => ({ key, matrix: moved(x, y) }), exported = (parts: { key: string; matrix: number[] }[]) => parts.map(({ key, matrix }) => ({ key, matrix: multiply(halfTurn, matrix) }));
  const file = [part('plate', 0), part('screw', 10, 5), part('screw', 30, 5), part('old nut', 80), part('renamed spacer', 5, 15)];
  const build = [...exported(file.filter(({ key }) => key !== 'old nut')).map(own => own.key === 'renamed spacer' ? { ...own, key: 'spacer (8mm od)' } : own), part('screw', 500)];
  const { matrix, score } = fileFrame(file, build);
  assert.ok(near(must(matrix, 'the frame'), halfTurn));
  assert.deepEqual([score, matchParts(file, build, must(matrix, 'the frame'))], [3, [0, 1, 2, -1, 3]], 'a part the build lacks has no match, a renamed one is known by its place');
  const corners = [0, 100, 200, 300].flatMap(x => [part('joint', x), part('screw', x + 5), part('screw', x - 5)]);
  assert.equal(fileFrame(corners, corners).score, 12, 'where every part repeats, all four corners');
  const nuts = [0, 50, 100, 150].map(x => part('t-nut', x));
  assert.equal(fileFrame(nuts, [...Array.from({ length: 40 }, (_, i) => part('t-nut', 1000 + 7 * i, 300)), ...exported(nuts)]).score, 4, 'also among many of the same name');
});

test('the sections extrusions and rails are drawn from close, and colours are read as they are written', () => {
  for (const id of ['2020', 'rail-9', 'rail-12']) assert.ok(sectionCurveLoops(JSON.parse(readFileSync(`tests/fixtures/frame/${id}.profile.json`, 'utf8')) as SectionProfile).length >= 1, id);
  assert.deepEqual([0, 0.5, 1].map(value => Math.round(srgbToLinear(value) * 1e6)), [0, 214041, 1e6]);
});

test('the parts no published file holds are named and counted', () => {
  const parts = ['Mount-A', 'MGN12H', 'MGN12H', 'T-nut', 'T-nut'].map(name => ({ name })), missing = (unplaced: number[], unfitted?: number[]) => missingFromStats({ unplaced, ...(unfitted && { unfitted }) }, parts);
  assert.deepEqual(missing([0, 1, 2]).map(({ what, count }) => [what, count]), [['Mount-A', 1], ['MGN12H', 2]]);
  assert.deepEqual(missing([], [3, 4]).map(({ what, count }) => [what, count]), [['T-nut', 2]], 'a part no file fits is never drawn askew');
  assert.match(must(missing([], [3])[0], 'the nut').reason, /shape the Builder draws/);
});

test('a reader is told why there is no STEP, without file names, paths or addresses', () => {
  const said: [unknown, string][] = [[new Error('Open a build first.'), 'Open a build first.'], [new Error('The geometry kernel could not be downloaded (HTTP 503).'), 'The geometry kernel could not be downloaded (HTTP 503).'], [new Error('a rail came out as 2 solids'), 'A rail came out as 2 solids.'],
    [new Error('step_seats.json HTTP 404'), 'A file it needs could not be downloaded (HTTP 404).'], ...['sizing.json has an invalid shape', 'fetch failed for https://raw.githubusercontent.com/x/y/main/a.step', 'C:\\Users\\someone\\cache missing'].map((text): [unknown, string] => [new Error(text), 'A file it needs could not be read.']), ['', 'The STEP file could not be made.']];
  assert.deepEqual(said.map(([error]) => stepFailureReason(error)), said.map(([, text]) => text));
});

test('a kernel that cannot start says so at once', { timeout: 5000 }, async () => {
  const { instantiate } = WebAssembly;
  WebAssembly.instantiate = (): Promise<never> => Promise.reject(new Error('out of memory'));
  // The factory of the kernel never answers unless it is given an instance.
  const factory = (options: { instantiateWasm?: (imports: WebAssembly.Imports, done: () => void) => object }) => { options.instantiateWasm?.({}, () => undefined); return new Promise<never>(() => undefined); };
  try { await assert.rejects(instantiateKernel({ module: {}, factory, timings: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: false, wasmBytes: 0 } }), /out of memory/); } finally { WebAssembly.instantiate = instantiate; }
});

/** Stands in for the worker that makes a STEP file, and for what is fetched meanwhile. A test starts it anew, sees the jobs, and answers when it wants. */
class StandIn {
  static jobs: { id: number; input: AssemblyInput; of: StandIn }[] = [];
  static waiting = (): void => undefined;
  onmessage: ((event: { data: object }) => void) | null = null;
  ended = false;
  postMessage({ id, input }: { id: number; input: AssemblyInput }) { StandIn.jobs.push({ id, input, of: this }); StandIn.waiting(); }
  terminate() { this.ended = true; }
}
/** `files` answers by address: nothing for a file that is not there, a number for the status of a failed answer. */
function worker(files: (url: string) => unknown = () => null) {
  StandIn.jobs = [];
  const respond = (url: string | URL) => { const doc = files(String(url)), status = typeof doc === 'number' ? doc : doc ? 200 : 404; return Promise.resolve({ ok: status === 200, status, headers: new Headers(), json: () => Promise.resolve(doc) }); };
  Object.assign(globalThis, { Worker: StandIn, fetch: respond });
  return {
    /** The job with this number, once it is there. */
    async job(number: number) {
      while (StandIn.jobs.length < number) await new Promise<void>(resolve => { StandIn.waiting = resolve; });
      return must(StandIn.jobs[number - 1], 'the job');
    },
    answer({ id, of }: { id: number; of: StandIn }) {
      of.onmessage?.({ data: { type: 'done', id, step: new TextEncoder().encode('ISO-10303-21;'), stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [] }, kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 } } });
    },
  };
}
const row = (id: string, cells: object, url: string) => ({ id: 'row-' + id, name: 'Station ' + id, section: 'Mount', cells: { size: cells }, occurrences: ['occ-' + id], files: [{ url }] });
const STATIONS = { schema: 2, axes: [{ id: 'size', label: 'Size', values: [{ code: 'A', label: 'A', default: true }, { code: 'B', label: 'B' }] }], rows: [row('a', { A: 'need', B: 'out' }, 'files/STEP/a.step'), row('b', { A: 'out', B: 'need' }, 'files/STEP/b.step')] };
const LENGTHS = { schema: 2, axes: [{ id: 'size', label: 'Size', values: [{ code: 'A', label: 'A', default: true }] }], dimensions: [{ id: 'x', label: 'X', min: 200, max: 400, step: 50, default: 250 }], rows: [] };
function openProject(id: string, matrix: object, ds: Parameters<typeof datasetRow>[0], cfgSize: Record<string, number> = {}): void {
  setMatrix('MAT', matrix as unknown as MatrixDocument);
  setProject('DS', datasetRow({ id, base: `p/${id}/`, ...ds }));
  setProject('projKey', id);
  setConfiguration('treeCfg', { size: 'A' });
  setConfiguration('cfgSize', cfgSize);
  setModel('registry', new Map());
  setModel('smartObjectDescriptors', null);
  setModel('MANIFEST', { main: { parts: ['a', 'b'].map(name => ({ occId: 'occ-' + name, comp: name, path: `Root+${name}:1`, m: moved() })) } });
}

test('a STEP file is of the build it was asked for, whatever is opened before it starts and while it is made', async () => {
  const opened = () => { openProject('other', { ...STATIONS, rows: [row('b', {}, 'files/STEP/other.step')] }, { stepAdapter: 'station-files' }); setConfiguration('treeCfg', { size: 'B' }); };
  registerGeneratedStepAdapter('frame', { id: 'frame', manifest: ({ cfgSize, config }) => { const x = Number(cfgSize?.x); return Promise.resolve({ input: { name: 'Frame of ' + String(x), sources: [{ url: 'https://example.invalid/gen.step', folder: 'gen', label: 'Gen' }], parts: [], extrusions: [], rails: [], belts: [] }, config, size: { x, y: x }, missing: [], hidden: [] }); } });
  const work = worker(url => { if (!url.endsWith('cad_sources.json')) return null; opened(); setMatrix('MAT', null); setModel('MANIFEST', null); return { files: { a: { name: 'a.step' }, b: { name: 'b.step' } }, occurrences: { 'occ-a': { file: 'a', part: true }, 'occ-b': { file: 'b', part: true } } }; });
  let number = 0;
  const made = async () => {
    const snapshot = must(captureStepAssemblyContext(), 'the build');
    opened();
    const job = assembleBuildStep(() => undefined, { snapshot }), asked = await work.job(++number), { name, sources } = asked.input;
    work.answer(asked);
    const { fileName, size } = await job;
    return { name, sources: sources.map(({ url }) => url.split('/').slice(-2).join('/')), fileName, size };
  };
  openProject('stations', STATIONS, { stepAdapter: 'station-files' });
  const { fileName, sources } = await made();
  assert.match(fileName, /-A\.step$/);
  assert.deepEqual(sources, ['STEP/a.step']);
  openProject('sized', LENGTHS, { generated: 'frame' }, { x: 300 });
  const { name, size } = await made();
  assert.deepEqual([name, size], ['Frame of 300', { x: 300, y: 300 }]);
  openProject('library', STATIONS, { stepAdapter: 'part-library' });
  assert.deepEqual((await made()).sources, ['library/a.step'], 'also when another project opens while its list of files is read');
});

test('a STEP job that takes too long or is cancelled ends, and the next one starts afresh', { timeout: 5000 }, async () => {
  const work = worker();
  openProject('stations', STATIONS, { stepAdapter: 'station-files' });
  await assert.rejects(assembleBuildStep(() => undefined, { timeoutMs: 25 }), /took too long/);
  const stop = new AbortController(), job = assembleBuildStep(() => undefined, { signal: stop.signal, timeoutMs: 5000 }), [slow, stopped] = [await work.job(1), await work.job(2)];
  assert.deepEqual([slow.of.ended, stopped.of.ended, slow.of === stopped.of], [true, false, false]);
  stop.abort();
  await assert.rejects(job, /cancelled/);
  assert.equal(stopped.of.ended, true);
});
test('belts that could not be read are an error and not a file without belts', async () => {
  patience.wait = () => Promise.resolve();
  openProject('stations', STATIONS, { stepAdapter: 'station-files' });
  worker(url => url.endsWith('smart_objects.json') ? 500 : null);
  await assert.rejects(assembleBuildStep(() => undefined, { timeoutMs: 1000 }), /smart_objects\.json HTTP 500/);
});

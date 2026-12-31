import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { stageBuild } = await import('./build-projects.js');
const { hiddenParts } = await import('./configure-hidden.js');
const { setSettings } = await import('./state-settings.js');
const { registerGeneratedStepAdapter, registerStepAdapter } = await import('./step-assembly/adapters/index.js');
const { fetchRowRecipes } = await import('./step-assembly/adapter.js');
const { assembleBuildStep, captureStepAssemblyContext, STEP_DOWNLOAD_SURFACE, stepDownloadOffered } = await import('./step-assembly/client.js');
const { IDENTITY16 } = await import('./matrix.js');
const { patience } = await import('./patient-read.js');
const { partial } = await import('./state-doubles.support.ts');
const { beamLength, beamSizes, configure, drawnFrom, everyAlignment, matrixAt, only, openBuild, tree } = await import('./build-scene.support.ts');
const { must } = await import('./checked.js');
import type { BuilderSettingsDocument } from './builder-settings.js';
import type { AssemblyInput, Matrix16 } from './step-assembly/assembler.js';
import type { StepAdapter } from './step-assembly/adapter.js';
import type { SectionProfile } from './profile-sweep.js';
import type { Side, World } from './build-scene.support.ts';

let posted: AssemblyInput | null = null, answered: object = {};
globalThis.Worker = class {
  onmessage: ((event: unknown) => void) | null = null;
  postMessage({ id, input }: { id: number; input: AssemblyInput }) {
    posted = input;
    queueMicrotask(() => this.onmessage?.({ data: { type: 'done', id, step: new Uint8Array(), stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [], ...answered }, kernel: {} } }));
  }
  terminate() {}
} as unknown as typeof Worker;
const files: Record<string, unknown> = {};
globalThis.fetch = ((url: string | URL) => {
  const doc = files[String(url).split('/').pop() ?? ''];
  return Promise.resolve({ ok: !!doc, status: doc ? 200 : 404, headers: new Headers(), json: () => Promise.resolve(doc) });
}) as unknown as typeof fetch;

const offer = (...ids: string[]) => setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({ phaseSurfaces: Object.fromEntries(ids.map(id => [id, { [STEP_DOWNLOAD_SURFACE]: true }])) }));
const round: SectionProfile = { units: 'mm', curves: [{ t: 'circle', c: [0, 0], r: 2 }] };
const boxes: StepAdapter = {
  id: 'boxes', sourcesFromTree: false,
  manifest: ({ project, config, parts, hidden, nameOf }) => {
    const placed = parts.filter(({ occId }) => !hidden?.outOfBuild.has(occId)).map(({ occId, comp, m }) => ({ key: occId, id: occId, name: nameOf(comp, occId), shown: true, placements: [m as Matrix16], group: [project], file: 'box' })), [first] = placed, matrix = first?.placements[0] ?? IDENTITY16;
    return Promise.resolve({
      config, missing: [{ what: project + ' tape', count: 1, reason: 'not drawn' }], hidden: [], size: null,
      input: {
        name: project, sources: [{ url: 'https://build.example.org/box.step', id: 'box', folder: project, label: 'Box', seats: placed.flatMap(({ placements }) => placements) }], parts: placed,
        extrusions: [{ name: 'bar', profile: round, lengthMm: 1, matrix }], rails: [{ name: 'rail', profile: round, lengthMm: 1, matrix, holes: { zMm: [], throughDiaMm: 1, counterboreDiaMm: 1, counterboreDepthMm: 1, leadInChamferMm: 1 } }], longer: [{ name: 'screw', file: 'box', solid: 'Box', moreMm: 5, leadMm: 1, axis: [0, 0], repeats: [1, 9], end: 'max', matrix }], belts: [{ name: 'belt', primitives: [], pathLengthMm: 1, widthMm: 1, thicknessMm: 1, matrix }],
      },
    });
  },
};
registerStepAdapter('boxes', boxes);
registerGeneratedStepAdapter('chassis', boxes);
const filed = (world: World, stepAdapter = 'boxes'): World => ({
  ...world, sides: Object.fromEntries(Object.entries(world.sides).map(([id, side]): [string, Side] => [id, {
    ...side, ds: { ...side.ds, base: `p/${id}/`, stepAdapter }, partNames: { version: 1, names: { pad: 'Rubber pad' }, groups: { [id]: id + ' files' } },
    manifest: { main: { parts: Object.entries(side.boxes ?? {}).map(([occId, box]) => ({ occId, comp: occId, path: side.paths?.[occId] ?? id, m: matrixAt(box) })) } },
  }])),
});
async function stepOf(guide: string, world: World) {
  openBuild(guide, world);
  configure();
  offer(...Object.keys(world.sides));
  const made = await assembleBuildStep(() => undefined, { snapshot: captureStepAssemblyContext({ fileName: 'build.step' }) });
  return { ...must(posted, 'input'), missing: made.missing };
}
const matrixOf = (m: Matrix16) => new THREE.Matrix4().fromArray([...m]).transpose();
const placesFrom = (id: string, { parts }: AssemblyInput) => {
  const home = matrixOf(must(must(parts.find(part => part.id === id), id).placements[0], id)).invert(), short = (n: number) => Math.round(n * 1e3) / 1e3 + 0;
  return parts.flatMap(part => part.placements.map(m => ['occ|' + String(part.id), ...home.clone().multiply(matrixOf(m)).toArray().map(short)].join(' '))).sort();
};

test('a STEP file is offered when every project of the build can take part', () => {
  const both = (ds: NonNullable<Side['ds']>, shown = ['one', 'two']) => {
    openBuild('one', { sides: { one: { matrix: tree({ a: ['1'] }, ['o1']), ds: { stepAdapter: 'boxes' } }, two: { matrix: tree({ b: ['1'] }, ['o2']), ds } }, pairs: [{ projects: ['one', 'two'], rows: [] }] });
    offer(...shown);
    return [stepDownloadOffered(), !!captureStepAssemblyContext()];
  };
  assert.deepEqual(both({ stepAdapter: 'boxes' }), [true, true]);
  assert.deepEqual(both({}), [false, false], 'a project without STEP files');
  assert.equal(both({ stepAdapter: 'station-files' })[0], false, 'a project whose decision tree links none');
  assert.equal(both({ stepAdapter: 'boxes' }, ['one'])[0], false, 'a project that does not offer them');
});

test('a STEP file holds every part where Configure draws it, whichever guide is open', async () => {
  const world = filed(everyAlignment(200));
  for (const guide of Object.keys(world.sides)) {
    const made = await stepOf(guide, world);
    assert.deepEqual(placesFrom('plate', made), drawnFrom('plate'), guide);
    assert.deepEqual([made.extrusions, made.rails, made.belts, made.longer ?? []].map(list => list.length), [5, 5, 5, 5], 'with the bars, rails, belts and longer parts of a repeated project');
    assert.ok(made.longer?.every(({ file }) => made.sources.some(({ id }) => id === file)), 'each from the file of its own project');
    assert.deepEqual([made.missing.length, new Set(made.sources.map(({ id }) => id)).size, made.groupNames?.foot], [4, 4, 'foot files'], 'and the files of each project apart');
    assert.equal(made.parts.find(({ id }) => id === 'pad')?.name, 'Rubber pad');
  }
});

test('files of single parts and of whole stations move with the end their parts sit on', async () => {
  const { sides, ...rest } = filed(only(everyAlignment(200), 'chassis', 'clips')), clips = must(sides.clips, 'clips'), manifest = { main: { parts: ['left', 'right'].map(occId => ({ occId, comp: 'clip', path: 'clips', m: [...IDENTITY16] })) } };
  const moved = async (stepAdapter: string, rows: Record<string, string[]>) => {
    const matrix = { ...clips.matrix, rows: Object.entries(rows).map(([id, occurrences]) => ({ id, name: id, section: 'all', cells: {}, occurrences, files: [{ url: `files/STEP/${id}.step` }] })) };
    const { sources } = await stepOf('chassis', { ...rest, sides: { ...sides, clips: { ...clips, manifest, matrix, ds: { base: 'p/clips/', stepAdapter } } } });
    return Object.fromEntries(sources.filter(({ folder }) => folder !== 'chassis').map(({ label, seats }) => [label, must(seats, label).map(seat => seat[3])]));
  };
  files['cad_sources.json'] = { files: { clip: { name: 'clip.step' } }, occurrences: { left: { file: 'clip' }, right: { file: 'clip' } } };
  assert.deepEqual(await moved('part-library', { ends: ['left', 'right'] }), { clip: [-50, 50] });
  assert.deepEqual(await moved('station-files', { west: ['left'], east: ['right'] }), { west: [-50], east: [50] });
  await assert.rejects(moved('station-files', { both: ['left', 'right'] }), /A part crosses both ends/);
});

test('a station whose parts another project replaces is no part of the build, and nobody asks for its files', async () => {
  const { sides, pairs, ...rest } = filed(only(everyAlignment(200), 'chassis', 'clips')), clips = must(sides.clips, 'clips');
  const matrix = { ...clips.matrix, rows: ['left', 'right'].map(id => ({ id, name: id, section: 'all', cells: {}, occurrences: [id], files: [{ url: `files/STEP/${id}.step` }] })) };
  const replaced = pairs.map(pair => pair.projects.includes('clips') ? { ...pair, rows: [{ target: { project: 'clips', occurrences: ['right'] }, cells: { pair: { both: 'out' as const } } }] } : pair);
  for (const guide of ['chassis', 'clips']) {
    const { sources } = await stepOf(guide, { ...rest, pairs: replaced, sides: { ...sides, clips: { ...clips, matrix, ds: { base: 'p/clips/', stepAdapter: 'station-files' } } } });
    assert.deepEqual(captureStepAssemblyContext()?.members?.map(({ context }) => context.build?.rows), [['parts'], ['left']], guide);
    assert.deepEqual(sources.filter(({ folder }) => folder !== 'chassis').map(({ label }) => label), ['left'], guide);
  }
});

test('a STEP file is built for the chosen size, whatever was drawn before, and a part that moves with the size takes along what stands on it', () => {
  const beside: World = {
    size: { length: 200 },
    sides: {
      knob: { matrix: tree({ turn: ['T'] }, ['cap']), boxes: { cap: [[50, 20, 0], [60, 30, 10]] } }, rail: { matrix: tree({ kind: ['K'] }, ['beam'], { dimensions: [beamLength] }), sizes: beamSizes, boxes: { beam: [[-50, 100, 0], [50, 120, 20]] } },
      slider: { matrix: tree({ opt: ['O'] }, ['left', 'right']), boxes: { left: [[-60, 0, 0], [-40, 20, 20]], right: [[40, 0, 0], [60, 20, 20]] } },
    },
    pairs: [
      { projects: ['knob', 'slider'], rows: [], align: [{ project: 'knob', datum: { occurrences: ['right'], min: [40, 0, 0], max: [60, 20, 20] } }] },
      { projects: ['rail', 'slider'], rows: [], align: [{ project: 'slider', datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' } }] },
    ],
  };
  const stands = () => must(must(captureStepAssemblyContext({ fileName: 'build.step' }), 'context').members, 'members').map(({ context, poses, datumSpan }) => [context.project, poses.map(pose => [pose[3], pose[7]]), [...datumSpan?.offsets ?? []]]);
  const inEvery = (world: World) => Object.keys(world.sides).map(guide => {
    openBuild(guide, filed(world));
    offer(...Object.keys(world.sides));
    const before = stands();
    configure();
    assert.deepEqual(stands(), before, guide);
    return before;
  });
  assert.deepEqual(inEvery(beside)[1], [['knob', [[50, 200]], []], ['rail', [[0, 0]], []], ['slider', [[0, 200]], [['left', -50], ['right', 50]]]]);
  const covered: World = { ...beside, pairs: beside.pairs.map(pair => pair.projects.includes('rail') ? { ...pair, rows: [{ target: { project: 'slider', occurrences: ['right'] }, cells: { pair: { both: 'out' } } }] } : pair) };
  assert.deepEqual(inEvery(covered)[1]?.[0], ['knob', [[50, 200]], []], 'also on a part this build does not draw');
  assert.deepEqual(inEvery(only(everyAlignment(300), 'chassis', 'clips'))[0]?.[1], ['clips', [[0, -150]], [['left', -100], ['right', 100]]], 'also beside a partner that stretches by its recipe');
});

test('a belt is in a STEP file only in builds that have it', () => {
  const at = openBuild('foot', only(everyAlignment(200), 'chassis', 'foot')), belt = { key: 'belt|x', id: 'x', kind: 'belt', descriptor: '', initialState: '', stage: 0 };
  const out = (code: string) => hiddenParts(stageBuild(), { ...at('foot'), guide: { ...must(at('foot').guide, 'guide'), drawn: [belt], parts: [['belt|x', { mount: { [code]: 'need' } }]] } }, []).outOfBuild.has('belt|x');
  assert.deepEqual([out('M'), out('N')], [false, true]);
});

test('STEP retries a failed member drawing before assembly and leaves undrawn items alone', async () => {
  const { loadMemberDrawing } = await import('./generated-member-specs.js');
  const { wait } = patience;
  patience.wait = () => Promise.resolve();
  try {
    openBuild('chassis', filed(only(everyAlignment(200), 'chassis', 'clips')));
    configure();
    offer('chassis', 'clips');
    const snapshot = must(captureStepAssemblyContext(), 'the combined build');
    const partner = must(snapshot.members?.find(entry => entry.context.project === 'clips'), 'partner');
    let attempts = 0;
    const draw = async () => {
      if (++attempts < 3) throw new Error('section unavailable');
    };
    await assert.rejects(loadMemberDrawing(partner.context.dataset, draw), /section unavailable/);
    const made = await assembleBuildStep(undefined, { snapshot });
    assert.equal(attempts, 3);
    assert.ok(made.missing.some(item => item.reason === 'not drawn'), 'known omissions still allow a STEP');
    await assembleBuildStep(undefined, { snapshot });
    assert.equal(attempts, 3, 'a successful retry restores the drawing');
    await assert.rejects(loadMemberDrawing(snapshot.dataset, () => Promise.reject(new Error('fastener mesh unavailable'))));
    posted = null;
    await assert.rejects(assembleBuildStep(undefined, { snapshot }), /Some of its parts could not be loaded/);
    assert.equal(posted, null, 'the CAD worker never receives an incomplete assembly');
  } finally { patience.wait = wait; }
});

test('a single project keeps the plain names of its files', async () => {
  const { sources, missing } = await stepOf('foot', filed(only({ ...everyAlignment(200), pairs: [] }, 'foot')));
  assert.deepEqual([sources.map(({ id }) => id), missing.length], [['box'], 1]);
});

test('a STEP file of a build holds all its parts or there is none, and what could not be read is counted file by file', async () => {
  const recipes: StepAdapter = { ...boxes, id: 'recipes', manifest: async context => { await fetchRowRecipes({ ...context, matrix: { rows: [{ id: 'r', name: 'R', section: 'S', cells: {}, files: [{ url: 'CAD/Recipes/side.json' }] }] } as never }, { config: {}, rows: ['r'] }); return boxes.manifest(context); } };
  openBuild('foot', filed(only({ ...everyAlignment(200), pairs: [] }, 'foot')));
  configure();
  offer('foot');
  const make = async (stats: object, adapter = boxes) => {
    answered = stats;
    posted = null;
    const snapshot = captureStepAssemblyContext({ fileName: 'build.step' });
    try { return (await assembleBuildStep(() => undefined, { snapshot: snapshot && { ...snapshot, adapter } })).fileName; }
    catch (error) { return (error as Error).message; }
    finally { answered = {}; }
  };
  const empty = { placedFromFiles: 0 }, file = (id: string, error?: string) => ({ url: 'files/' + id, id, label: id, ...(error ? { error } : {}) }), box = file('box'), lost = file('box', 'HTTP 404');
  assert.equal(await make(empty), 'No published file carries any of its parts.');
  assert.equal(await make({ ...empty, sources: [lost] }), 'Its part files could not be read.');
  assert.equal(await make({ ...empty, placedReused: 1, sources: [box] }), 'build.step', 'a part placed again is in the file too');
  assert.equal(await make({ sources: [lost, lost, file('b')] }), '1 of its 2 part files could not be read.', 'one file is one, however often it is used');
  assert.equal(await make({ sources: [box, file('spare', 'HTTP 404')] }), 'build.step', 'a lost file that was to bring nothing is no loss');
  assert.deepEqual([await make({}, recipes), posted], ['1 of its 2 part files could not be read.', null], 'a recipe that does not arrive takes its parts with it, and nothing is put together in vain');
  const alone: StepAdapter = { ...recipes, manifest: async context => { const { input, ...rest } = await recipes.manifest(context); return { ...rest, input: { ...input, sources: [], parts: [], extrusions: [], rails: [], belts: [] } }; } };
  assert.equal(await make({}, alone), 'Its part files could not be read.', 'also when the build is made of recipes only');
  // Parts taken out of a file one by one: the first is one of the file, then a nut any file may hold, and a bracket whose file nobody named.
  const loose: StepAdapter = { ...boxes, id: 'loose', manifest: async context => { const { input, ...rest } = await boxes.manifest(context), [first] = input.parts, { file: _file, ...plain } = must(first, 'a part'); return { ...rest, input: { ...input, longer: [], sources: input.sources.map(({ seats: _seats, ...source }) => source), parts: [must(first, 'a part'), { ...plain, name: 'nut' }, { ...plain, name: 'bracket', at: IDENTITY16 }] } }; } };
  const why = async (stats: object) => (await make({ sources: [lost, file('b')], ...stats }, loose)) === 'build.step';
  assert.deepEqual([await why({}), await why({ unplaced: [1] }), await why({ unplaced: [0] }), await why({ unfitted: [0] }), await why({ unplaced: [2] })], [true, true, false, false, false], 'what counts is whether a part of the lost file has no body');
  // Only drawn parts next to the screw that is made from a solid of the file.
  const screws: StepAdapter = { ...boxes, id: 'screws', manifest: async context => { const { input, ...rest } = await boxes.manifest(context); return { ...rest, input: { ...input, parts: [], sources: input.sources.map(({ seats: _seats, ...source }) => source) } }; } };
  assert.deepEqual([await make({ sources: [box] }, screws), await make({ sources: [lost, file('b')] }, screws), await make({ sources: [file('box', 'it holds no solid Box')] }, screws), await make({ sources: [box, file('b', 'HTTP 404')] }, screws)],
    ['build.step', '1 of its 2 part files could not be read.', 'Its part files could not be read.', 'build.step'], 'a part made longer is never left out in silence');
});

test('a document that did not load is missed even by an adapter that goes on without it, and tried again first', async () => {
  const { wait, limit } = patience, answer = globalThis.fetch, swallows: StepAdapter = { ...boxes, id: 'swallows', manifest: async context => { await context.fetchJson('p/foot/section.json').catch(() => null); return boxes.manifest(context); } };
  openBuild('foot', filed(only({ ...everyAlignment(200), pairs: [] }, 'foot')));
  configure();
  offer('foot');
  let giveUp = (): void => undefined;
  patience.wait = () => Promise.resolve();
  patience.limit = (_ms, run) => { giveUp = run; return () => undefined; };
  const broken = -1, page = -2, hangs = -3, make = async (...answers: number[]) => {
    let asked = 0;
    globalThis.fetch = ((url: string | URL) => {
      if (!String(url).endsWith('section.json')) return answer(url);
      const says = answers[Math.min(asked++, answers.length - 1)] ?? 200;
      if (says === hangs) { queueMicrotask(giveUp); return new Promise<Response>(() => undefined); }
      return Promise.resolve(new Response(says === page ? '<!doctype html>' : says === broken ? '{"half' : '{}', { status: Math.max(200, says), headers: { 'Content-Type': says === page ? 'text/html' : 'application/json' } }));
    }) as typeof fetch;
    const snapshot = captureStepAssemblyContext({ fileName: 'build.step' });
    try { return [(await assembleBuildStep(() => undefined, { snapshot: snapshot && { ...snapshot, adapter: swallows } })).fileName, asked]; }
    catch (error) { return [(error as Error).message, asked]; }
  }, partly = '1 of its 2 part files could not be read.';
  try {
    assert.deepEqual([await make(200), await make(503, 500, 200), await make(hangs, 200)], [['build.step', 1], ['build.step', 3], ['build.step', 2]], 'a server that comes back');
    assert.deepEqual([await make(503), await make(403), await make(broken), await make(hangs)], [[partly, 5], [partly, 1], [partly, 1], [partly, 5]], 'lost for good, whether or not it was worth another try');
    assert.deepEqual([await make(404), await make(page)], [['build.step', 1], ['build.step', 1]], 'a document the project does not have is no loss');
  } finally { Object.assign(patience, { wait, limit }); globalThis.fetch = answer; }
});

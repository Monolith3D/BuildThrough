import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { stepStands } = await import('./build-scene.js');
const { stageBuild } = await import('./build-projects.js');
const { setSettings } = await import('./state-settings.js');
const { registerGeneratedStepAdapter, registerStepAdapter } = await import('./step-assembly/adapters/index.js');
const { assembleBuildStep, captureStepAssemblyContext, STEP_DOWNLOAD_SURFACE, stepDownloadOffered } = await import('./step-assembly/client.js');
const { IDENTITY16 } = await import('./step-assembly/step-structure.js');
const { partial } = await import('./state-doubles.support.ts');
const { configure, drawnFrom, everyAlignment, only, openBuild, partOf, tree } = await import('./build-scene.support.ts');
const { must } = await import('./checked.js');
import type { BuilderSettingsDocument } from './builder-settings.js';
import type { AssemblyInput, Matrix16 } from './step-assembly/assembler.js';
import type { StepAdapter } from './step-assembly/adapter.js';
import type { SectionProfile } from './profile-sweep.js';
import type { Side, World } from './build-scene.support.ts';

let posted: AssemblyInput | null = null;
globalThis.Worker = class {
  onmessage: ((event: unknown) => void) | null = null;
  postMessage({ id, input }: { id: number; input: AssemblyInput }) {
    posted = input;
    queueMicrotask(() => this.onmessage?.({ data: { type: 'done', id, step: new Uint8Array(), stats: { sources: [], placedFromFiles: 0, placedReused: 0, unplaced: [], generated: [] }, kernel: {} } }));
  }
  terminate() {}
} as unknown as typeof Worker;
const files: Record<string, unknown> = {};
globalThis.fetch = ((url: string | URL) => {
  const doc = files[String(url).split('/').pop() ?? ''];
  return Promise.resolve({ ok: !!doc, status: doc ? 200 : 404, json: () => Promise.resolve(doc) });
}) as unknown as typeof fetch;

const offer = (...ids: string[]) => setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({ phaseSurfaces: Object.fromEntries(ids.map(id => [id, { [STEP_DOWNLOAD_SURFACE]: true }])) }));
const round: SectionProfile = { units: 'mm', curves: [{ t: 'circle', c: [0, 0], r: 2 }] };
const boxes: StepAdapter = {
  id: 'boxes', sourcesFromTree: false, size: () => null,
  manifest: ({ project, config, parts, hidden, nameOf }) => {
    const placed = parts.filter(({ occId }) => !hidden?.outOfBuild.has(occId)).map(({ occId, comp, m }) => ({ key: occId, id: occId, name: nameOf(comp, occId), shown: true, placements: [m as Matrix16], group: [project], file: 'box' })), [first] = placed, matrix = first?.placements[0] ?? IDENTITY16;
    return Promise.resolve({
      config, missing: [{ what: project + ' tape', count: 1, reason: 'not drawn' }], hidden: [], size: null,
      input: {
        name: project, sources: [{ url: 'https://build.example.org/box.step', id: 'box', folder: project, label: 'Box', seats: placed.flatMap(({ placements }) => placements) }], parts: placed,
        extrusions: [{ name: 'bar', profile: round, lengthMm: 1, matrix }], rails: [{ name: 'rail', profile: round, lengthMm: 1, matrix, holes: { zMm: [], throughDiaMm: 1, counterboreDiaMm: 1, counterboreDepthMm: 1, leadInChamferMm: 1 } }], belts: [{ name: 'belt', primitives: [], pathLengthMm: 1, widthMm: 1, thicknessMm: 1, matrix }],
      },
    });
  },
};
registerStepAdapter('boxes', boxes);
registerGeneratedStepAdapter('chassis', () => boxes);
const filed = (world: World, stepAdapter = 'boxes'): World => ({
  ...world, sides: Object.fromEntries(Object.entries(world.sides).map(([id, side]): [string, Side] => [id, {
    ...side, ds: { ...side.ds, base: `p/${id}/`, stepAdapter }, partNames: { version: 1, names: { pad: 'Rubber pad' }, groups: { [id]: id + ' files' } },
    manifest: { main: { parts: Object.entries(side.boxes ?? {}).map(([occId, [min, max]]) => ({ occId, comp: occId, path: side.paths?.[occId] ?? id, m: [1, 0, 0, (min[0] + max[0]) / 2, 0, 1, 0, (min[1] + max[1]) / 2, 0, 0, 1, (min[2] + max[2]) / 2, 0, 0, 0, 1] })) } },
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
    assert.deepEqual([made.extrusions, made.rails, made.belts].map(list => list.length), [5, 5, 5], 'with the bars, rails and belts of a repeated project');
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

test('where a page left the parts does not change the ends a STEP file is built from', () => {
  const at = openBuild('clips', only(everyAlignment(200), 'chassis', 'clips')), offsets = () => [...must(stepStands(stageBuild()).get('clips')?.datumSpan, 'span').offsets];
  assert.deepEqual(offsets(), [['left', -50], ['right', 50]]);
  partOf(at('clips'), 'left').position.x += 100;
  assert.deepEqual(offsets(), [['left', -50], ['right', 50]]);
});

test('a single project keeps the plain names of its files', async () => {
  const { sources, missing } = await stepOf('foot', filed(only({ ...everyAlignment(200), pairs: [] }, 'foot')));
  assert.deepEqual([sources.map(({ id }) => id), missing.length], [['box'], 1]);
});

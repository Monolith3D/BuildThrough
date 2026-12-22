import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({ search: '', pathname: '/builder.html', hostname: 'build.example.org', href: 'https://build.example.org/builder.html' }) as unknown as Location;
globalThis.window = globalThis as unknown as Window & typeof globalThis;

const THREE = await import('three');
const { ST } = await import('./state.js');
const { setMatrix } = await import('./state-matrix.js');
const { setModel } = await import('./state-model.js');
const { setProject } = await import('./state-project.js');
const { setConfiguration } = await import('./state-configuration.js');
const { setGuide } = await import('./state-guide.js');
const { setSettings } = await import('./state-settings.js');
const { setPartNames } = await import('./part-names.js');
const { setSizeDocuments } = await import('./size-documents.js');
const { playbackSlot, memberSlot, setSlots } = await import('./member-slots.js');
const { syncMembers } = await import('./members.js');
const { combineMatrices } = await import('./pairs.js');
const { registerGeneratorPlugin } = await import('./project-plugins.js');
const { registerGeneratedStepAdapter, registerStepAdapter } = await import('./step-assembly/adapters/index.js');
const { assembleBuildStep, captureStepAssemblyContext, STEP_DOWNLOAD_SURFACE, stepDownloadOffered } = await import('./step-assembly/client.js');
const { IDENTITY16, multiply, toRowMajorClean } = await import('./step-assembly/step-structure.js');
const { datasetRow, listGuide, partial } = await import('./state-doubles.support.ts');
const { at, must } = await import('./checked.js');
import type { MatrixDocument } from './matrix-document.js';
import type { PairMatrix } from './pairs.js';
import type { BuilderSettingsDocument } from './builder-settings.js';
import type { AssemblyInput, Matrix16 } from './step-assembly/assembler.js';
import type { StepAdapterContext } from './step-assembly/adapter.js';
import type { SizeRecipe } from './size-recipe.js';
import type { SectionProfile } from './profile-sweep.js';

const UNIT_PROFILE: SectionProfile = {
  units: 'mm',
  curves: [{ t: 'circle', c: [0, 0], r: 2 }],
};

const trans16 = (x: number, y: number, z: number): Matrix16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

function assertMat16Near(actual: Matrix16, expected: Matrix16, label: string, tol = 1e-6) {
  assert.equal(actual.length, 16, label + ' length');
  for (let i = 0; i < 16; i++) {
    const a = at(actual, i), b = at(expected, i);
    assert.ok(Math.abs(a - b) <= tol, `${label}[${String(i)}]: got ${String(a)}, expected ${String(b)}`);
  }
}

let activePosted: AssemblyInput[] = [];
class TestWorker {
  onmessage: ((event: MessageEvent<Record<string, unknown>>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage(msg: Record<string, unknown>) {
    const input = msg.input as AssemblyInput;
    activePosted.push(input);
    queueMicrotask(() => {
      this.onmessage?.({
        data: {
          type: 'done',
          id: Number(msg.id),
          step: new Uint8Array([1, 2, 3, 4]),
          stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [] },
          kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 },
        },
      } as unknown as MessageEvent<Record<string, unknown>>);
    });
  }
  terminate() {}
}
globalThis.Worker = TestWorker as unknown as typeof Worker;

function withFakeWorker<T>(run: (posted: AssemblyInput[]) => Promise<T>): Promise<T> {
  const savedFetch = globalThis.fetch;
  const posted: AssemblyInput[] = [];
  activePosted = posted;
  globalThis.fetch = (async () => ({ ok: false, status: 404, json: async () => ({}) })) as unknown as typeof fetch;
  return run(posted).finally(() => {
    globalThis.fetch = savedFetch;
  });
}

function resetStepGlobals(primaryId: string, primaryDs: ReturnType<typeof datasetRow>) {
  ST.spreadRoot = new THREE.Group();
  const root = new THREE.Group();
  ST.spreadRoot.add(root);
  setModel('registry', new Map());
  setModel('cells', [{ group: root, root }]);
  setModel('MANIFEST', null);
  setModel('BUILD', null);
  setModel('smartObjectDescriptors', null);
  setGuide('GUIDE', null);
  setPartNames(null);
  setSizeDocuments(null);
  setProject('projKey', primaryId);
  setProject('dsKey', primaryId);
  setProject('DS', primaryDs);
}

test('stepDownloadOffered refuses combined builds when any member lacks an adapter, linked files, or offered surface', () => {
  const matWithStep: MatrixDocument = {
    version: 1,
    sections: [{ id: 's', label: 'S' }],
    axes: [{ id: 'a', label: 'A', values: [{ code: '1', label: '1', default: true }] }],
    rows: [{ id: 'r1', name: 'R1', section: 's', cells: { a: { '1': 'need' } }, occurrences: ['o1'], files: [{ url: 'files/STEP/a.step' }] }],
  };
  const matNoStep: MatrixDocument = {
    version: 1,
    sections: [{ id: 's', label: 'S' }],
    axes: [{ id: 'b', label: 'B', values: [{ code: '1', label: '1', default: true }] }],
    rows: [{ id: 'r2', name: 'R2', section: 's', cells: { b: { '1': 'need' } }, occurrences: ['o2'] }],
  };
  const pair: PairMatrix = { projects: ['alpha', 'beta'], rows: [] };
  const alphaDs = datasetRow({ id: 'alpha', project: 'alpha', base: 'p/alpha/', stepAdapter: 'station-files' });

  // 1. Secondary member has NO stepAdapter -> stepDownloadOffered() is false and captureStepAssemblyContext() returns null.
  resetStepGlobals('alpha', alphaDs);
  const betaNoAdapter = memberSlot('beta', datasetRow({ id: 'beta', project: 'beta', base: 'p/beta/' }));
  betaNoAdapter.MAT = matNoStep;
  setSlots([playbackSlot(), betaNoAdapter]);
  setMatrix('MAT', combineMatrices([{ id: 'alpha', label: 'Alpha', matrix: matWithStep }, { id: 'beta', label: 'Beta', matrix: matNoStep }], [pair], 'alpha'));
  setConfiguration('treeCfg', { a: '1', b: '1' });
  setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({ phaseSurfaces: { alpha: { [STEP_DOWNLOAD_SURFACE]: true }, beta: { [STEP_DOWNLOAD_SURFACE]: true } } }));
  assert.equal(stepDownloadOffered(), false, 'refuses combined STEP when secondary lacks stepAdapter');
  assert.equal(captureStepAssemblyContext(), null, 'captureStepAssemblyContext returns null when secondary lacks stepAdapter');

  // 2. Secondary member uses station-files (sourcesFromTree !== false) but has no STEP links -> false.
  const betaNoLinks = memberSlot('beta', datasetRow({ id: 'beta', project: 'beta', base: 'p/beta/', stepAdapter: 'station-files' }));
  betaNoLinks.MAT = matNoStep;
  setSlots([playbackSlot(), betaNoLinks]);
  assert.equal(stepDownloadOffered(), false, 'refuses combined STEP when secondary matrix links no STEP files');

  // 3. Secondary member uses part-library (sourcesFromTree === false), but builder.step-download is disabled for beta -> false.
  const betaPartLib = memberSlot('beta', datasetRow({ id: 'beta', project: 'beta', base: 'p/beta/', stepAdapter: 'part-library' }));
  betaPartLib.MAT = matNoStep;
  setSlots([playbackSlot(), betaPartLib]);
  setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({ phaseSurfaces: { alpha: { [STEP_DOWNLOAD_SURFACE]: true }, beta: { [STEP_DOWNLOAD_SURFACE]: false } } }));
  assert.equal(stepDownloadOffered(), false, 'refuses combined STEP when secondary surface is not offered');

  // 4. Both members have adapters, links where required, and offered surface -> true.
  setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({ phaseSurfaces: { alpha: { [STEP_DOWNLOAD_SURFACE]: true }, beta: { [STEP_DOWNLOAD_SURFACE]: true } } }));
  assert.equal(stepDownloadOffered(), true, 'offers combined STEP when every member can participate');
});

test('combined STEP assembly merges every member with pair alignment, multi-pose copies, unique source IDs, and orientation invariance', async () => {
  const seenContexts: StepAdapterContext[] = [];
  registerGeneratorPlugin({
    id: 'frame',
    contributorReferenceBox(ctx) {
      const shiftY = ctx.config.family === 'B' ? 40 : 10;
      return { min: [-100, shiftY, 0], max: [100, shiftY + 100, 150] };
    },
  });
  registerGeneratedStepAdapter('frame', () => ({
    id: 'frame',
    sourcesFromTree: false,
    size: () => ({ x: 200, y: 200 }),
    async manifest(ctx) {
      seenContexts.push(ctx);
      return {
        input: {
          name: 'Chassis',
          sources: [{ url: 'https://build.example.org/files/shared-bolt.step', id: 'shared-bolt', folder: 'Chassis', label: 'Bolt', seats: [trans16(10, 20, 30)], seatAt: trans16(10, 20, 30) }],
          parts: [],
          extrusions: [{ name: 'Beam', profile: UNIT_PROFILE, lengthMm: 200, matrix: trans16(5, 15, 25) }],
          rails: [{ name: 'Rail', profile: UNIT_PROFILE, lengthMm: 180, matrix: trans16(-5, 10, 50), holes: { zMm: [20], throughDiaMm: 3, counterboreDiaMm: 6, counterboreDepthMm: 3, leadInChamferMm: 0.5 } }],
          belts: [{ name: 'Belt', primitives: [], pathLengthMm: 400, widthMm: 6, thicknessMm: 1.3, matrix: trans16(0, 30, 40) }],
          groups: { frame: 'Chassis Frame', belts: 'Chassis Belts' },
        },
        config: ctx.config,
        missing: [{ what: 'Chassis tape', count: 2, reason: 'not drawn' }],
        hidden: [{ what: 'Chassis spacer', count: 1 }],
        size: { x: 200, y: 200 },
      };
    },
  }));
  registerStepAdapter('step-foot-adapter', {
    id: 'step-foot-adapter',
    sourcesFromTree: false,
    size: () => null,
    async manifest(ctx) {
      seenContexts.push(ctx);
      return {
        input: {
          name: 'Foot',
          sources: [{ url: 'https://build.example.org/files/shared-bolt.step', id: 'shared-bolt', folder: 'Foot', label: 'Bolt', seats: [trans16(0, 0, 5)] }],
          parts: [{
            key: 'pad',
            name: ctx.nameOf('foot_pad', 'f_keep'),
            shown: true,
            at: trans16(1, 2, 3),
            center: [1, 2, 3],
            placements: [trans16(1, 2, 3)],
            group: ['Foot'],
            file: 'shared-bolt',
          }],
          extrusions: [],
          rails: [],
          belts: [],
        },
        config: ctx.config,
        missing: [],
        hidden: [],
        size: null,
      };
    },
  });
  registerStepAdapter('step-shell-adapter', {
    id: 'step-shell-adapter',
    sourcesFromTree: false,
    size: () => null,
    async manifest(ctx) {
      seenContexts.push(ctx);
      return {
        input: {
          name: 'Shell',
          sources: [{ url: 'https://build.example.org/files/shell-panel.step', id: 'panel', folder: 'Shell', label: 'Panel', seats: [trans16(0, -10, 0)] }],
          parts: [{
            key: 'panel',
            name: ctx.nameOf('raw_panel', 'sh1'),
            shown: true,
            placements: [trans16(0, -10, 0)],
            group: ['Shell'],
          }],
          extrusions: [],
          rails: [],
          belts: [],
        },
        config: ctx.config,
        missing: [{ what: 'Shell gasket', count: 1, reason: 'excluded' }],
        hidden: [{ what: 'Shell context', count: 1 }],
        size: null,
      };
    },
  });

  const chassisMat: MatrixDocument = { version: 1, sections: [], axes: [{ id: 'family', label: 'Family', values: [{ code: 'A', default: true }, { code: 'B' }] }], rows: [] };
  const footMat: MatrixDocument = {
    version: 1,
    sections: [{ id: 'fs', label: 'Foot' }],
    axes: [{ id: 'mount', label: 'Mount', values: [{ code: 'M', default: true }] }],
    rows: [{ id: 'fr', name: 'Foot', section: 'fs', cells: { mount: { M: 'need' } }, occurrences: ['f_keep', 'f_hidden', 'f_offpath'] }],
  };
  const shellMat: MatrixDocument = {
    version: 1,
    sections: [{ id: 'ss', label: 'Shell' }],
    axes: [{ id: 'family', label: 'Family', values: [{ code: 'X', default: true }, { code: 'Y' }] }],
    rows: [{ id: 'sr', name: 'Shell', section: 'ss', cells: { family: { Y: 'need' } }, occurrences: ['sh1'] }],
  };
  const shellRecipe: SizeRecipe = {
    format: 'monolith-size-recipe-v1',
    axis: 'family',
    families: { X: { tree: 'X', size: { w: 200 } }, Y: { tree: 'Y', size: { w: 200 } } },
    stretch: { box: { X: { min: [-100, -50, -20], max: [100, 50, 130] }, Y: { min: [-100, -50, -20], max: [100, 50, 130] } }, hold: { x: 'mid', y: 'min', z: 'min' }, grow: { x: { w: 1 } } },
    parts: { X: {}, Y: {} },
  };
  const pairFoot: PairMatrix = {
    projects: ['chassis', 'foot'],
    rows: [{ target: { project: 'foot', occurrences: ['f_hidden'] }, cells: { pair: { both: 'out' } } }],
    align: [{
      project: 'foot',
      paths: ['Mount:1'],
      origins: [{ at: [0, 0, 10] }],
      points: [
        { at: [-100, -50, 0], rotate: [0, 0, 90] },
        { at: [100, 50, 0], rotate: [0, 0, -90] },
      ],
    }],
  };
  const pairShell: PairMatrix = {
    projects: ['chassis', 'shell'],
    rows: [],
    align: [{ project: 'shell', matchBounds: true }],
  };
  const chassisDs = { ...datasetRow({ id: 'chassis', project: 'chassis', base: 'p/chassis/', generated: 'frame' }), empty: true };
  const footDs = datasetRow({ id: 'foot', project: 'foot', base: 'p/foot/', stepAdapter: 'step-foot-adapter' });
  const shellDs = datasetRow({ id: 'shell', project: 'shell', base: 'p/shell/', stepAdapter: 'step-shell-adapter' });
  const footManifest = {
    main: {
      parts: [
        { occId: 'f_keep', comp: 'foot_pad', path: 'Mount:1+Pad:1', m: [...IDENTITY16] },
        { occId: 'f_hidden', comp: 'foot_pad', path: 'Mount:1+Hidden:1', m: [...IDENTITY16] },
        { occId: 'f_offpath', comp: 'demo_base', path: 'Demo:1+Base:1', m: [...IDENTITY16] },
      ],
    },
  };
  const shellManifest = { main: { parts: [{ occId: 'sh1', comp: 'raw_panel', path: 'Shell+Panel:1', m: [...IDENTITY16] }] } };
  const shellPartNames = { version: 1, names: { raw_panel: 'Side Panel (Custom)' }, groups: { Shell: 'Outer Shell' } };

  setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({
    phaseSurfaces: {
      chassis: { [STEP_DOWNLOAD_SURFACE]: true },
      foot: { [STEP_DOWNLOAD_SURFACE]: true },
      shell: { [STEP_DOWNLOAD_SURFACE]: true },
    },
  }));

  const assembleForPrimary = async (guide: 'chassis' | 'foot') => {
    seenContexts.length = 0;
    const primaryDs = guide === 'chassis' ? chassisDs : footDs;
    resetStepGlobals(guide, primaryDs);
    const chassisSlot = guide === 'chassis' ? playbackSlot() : memberSlot('chassis', chassisDs);
    const footSlot = guide === 'foot' ? playbackSlot() : memberSlot('foot', footDs);
    const shellSlot = memberSlot('shell', shellDs);
    chassisSlot.MAT = chassisMat;
    footSlot.MAT = footMat;
    footSlot.MANIFEST = footManifest;
    shellSlot.MAT = shellMat;
    shellSlot.MANIFEST = shellManifest;
    shellSlot.partNames = shellPartNames;
    shellSlot.sizes = { recipe: shellRecipe, playback: null };
    if (guide === 'foot') setModel('MANIFEST', footManifest);
    setSlots(guide === 'chassis' ? [chassisSlot, footSlot, shellSlot] : [footSlot, chassisSlot, shellSlot]);
    const combined = combineMatrices([
      { id: 'chassis', label: 'Chassis', matrix: chassisMat },
      { id: 'foot', label: 'Foot', matrix: footMat },
      { id: 'shell', label: 'Shell', matrix: shellMat },
    ], [pairFoot, pairShell], guide);
    setMatrix('MAT', combined);
    setConfiguration('treeCfg', guide === 'chassis'
      ? { family: 'B', mount: 'M', 'shell.family': 'Y' }
      : { mount: 'M', family: 'B', 'shell.family': 'Y' });
    setConfiguration('cfgSize', {});
    assert.equal(stepDownloadOffered(), true, `stepDownloadOffered true when ${guide} is primary`);
    const snapshot = must(captureStepAssemblyContext({ fileName: `${guide}-combined.step` }), 'captured combined context');

    // Mutate live global state after capture to prove combined snapshot isolation.
    setMatrix('MAT', null);
    setSlots([]);
    setConfiguration('treeCfg', {});

    let postedInput: AssemblyInput | undefined;
    const result = await withFakeWorker(async posted => {
      const made = await assembleBuildStep(() => {}, { snapshot });
      postedInput = posted[0];
      return made;
    });
    return { result, input: must(postedInput, 'posted AssemblyInput'), contexts: [...seenContexts] };
  };

  const partnerRun = await assembleForPrimary('chassis');
  const alignedRun = await assembleForPrimary('foot');

  for (const [label, run] of [['chassis-primary', partnerRun], ['foot-primary', alignedRun]] as const) {
    assert.equal(run.contexts.length, 3, `${label}: all 3 adapters ran`);
    assert.ok(run.contexts.every(c => c.ownGantry === true), `${label}: combined member contexts preserve ownGantry=true while local config omits sibling keys`);
    const footCtx = must(run.contexts.find(c => c.project === 'foot'), 'foot adapter context');
    assert.equal(footCtx.hidden?.outOfBuild.has('f_keep'), false, `${label}: kept foot occurrence stays in build`);
    assert.equal(footCtx.hidden?.outOfBuild.has('f_hidden'), true, `${label}: pair-hidden foot occurrence excluded`);
    assert.equal(footCtx.hidden?.outOfBuild.has('f_offpath'), true, `${label}: off-path foot occurrence excluded`);
    const shellPart = must(run.input.parts.find(p => p.key === 'panel'), 'shell part');
    assert.equal(shellPart.name, 'Side Panel (Custom)', `${label}: secondary slot partNames resolved`);
    assert.equal(run.input.groupNames?.Shell, 'Outer Shell', `${label}: secondary slot groupNames merged`);
    assert.equal(run.result.missing.length, 2, `${label}: missing entries merged from all members`);

    // Zero source-ID collisions across members sharing raw id 'shared-bolt'.
    const sourceIds = run.input.sources.map(s => must(s.id, 'namespaced source id'));
    assert.equal(new Set(sourceIds).size, sourceIds.length, `${label}: all source IDs are unique`);
    const footSource = must(run.input.sources.find(s => s.folder === 'Foot'), 'foot source');
    const footPart = must(run.input.parts.find(p => p.key === 'pad'), 'foot part');
    assert.equal(footPart.file, footSource.id, `${label}: part.file remapped to its own namespaced source ID`);
    assert.equal(footSource.seats?.length, 2, `${label}: multi-pose align.points duplicated source seats`);
    assert.equal(footPart.placements.length, 2, `${label}: multi-pose align.points duplicated part placements`);
    assert.equal(run.input.extrusions.length, 1, `${label}: chassis extrusion included`);
    assert.equal(run.input.rails.length, 1, `${label}: chassis rail included`);
    assert.equal(run.input.belts.length, 1, `${label}: chassis belt included`);
  }

  // Rigid-body invariance: pose_0 = RotZ(90deg) at (-100, -50, 0) * Trans(0, 0, -10).
  const pose0 = new THREE.Matrix4().makeRotationZ(Math.PI / 2).setPosition(-100, -50, 0)
    .multiply(new THREE.Matrix4().makeTranslation(0, 0, -10));
  const frameShift = toRowMajorClean(pose0.clone().invert());

  const byFolder = (input: AssemblyInput, folder: string) => must(input.sources.find(s => s.folder === folder), `source ${folder}`);
  for (const folder of ['Chassis', 'Foot', 'Shell']) {
    const seatsA = must(byFolder(partnerRun.input, folder).seats, `partner ${folder} seats`);
    const seatsB = must(byFolder(alignedRun.input, folder).seats, `aligned ${folder} seats`);
    assert.equal(seatsB.length, seatsA.length, `${folder} seat count matches`);
    for (let i = 0; i < seatsA.length; i++) {
      assertMat16Near(at(seatsB, i), multiply(frameShift, at(seatsA, i)), `${folder} seat[${String(i)}] invariance`);
    }
  }
  assertMat16Near(at(alignedRun.input.extrusions, 0).matrix, multiply(frameShift, at(partnerRun.input.extrusions, 0).matrix), 'extrusion invariance');
  assertMat16Near(at(alignedRun.input.rails, 0).matrix, multiply(frameShift, at(partnerRun.input.rails, 0).matrix), 'rail invariance');
  assertMat16Near(at(alignedRun.input.belts, 0).matrix, multiply(frameShift, at(partnerRun.input.belts, 0).matrix), 'belt invariance');
  const padA = must(partnerRun.input.parts.find(p => p.key === 'pad'), 'partner pad');
  const padB = must(alignedRun.input.parts.find(p => p.key === 'pad'), 'aligned pad');
  for (let i = 0; i < padA.placements.length; i++) {
    assertMat16Near(at(padB.placements, i), multiply(frameShift, at(padA.placements, i)), `pad placement[${String(i)}] invariance`);
  }
});

test('datum-spanned STEP assembly applies per-end span offsets matching scene placement for both part-library and custom adapters in both orientations', async () => {
  registerStepAdapter('step-carrier-datum', {
    id: 'step-carrier-datum',
    sourcesFromTree: false,
    size: () => null,
    async manifest(ctx) {
      return {
        input: {
          name: 'Carrier',
          sources: [{ url: 'https://build.example.org/files/beam.step', id: 'beam', folder: 'Carrier', label: 'Beam', seats: [trans16(10, 110, 40)] }],
          parts: [],
          extrusions: [],
          rails: [],
          belts: [],
        },
        config: ctx.config,
        missing: [],
        hidden: [],
        size: null,
      };
    },
  });
  registerStepAdapter('step-module-datum', {
    id: 'step-module-datum',
    sourcesFromTree: false,
    size: () => null,
    async manifest(ctx) {
      return {
        input: {
          name: 'Module',
          sources: [{
            url: 'https://build.example.org/files/ends.step',
            id: 'ends',
            folder: 'Module',
            label: 'Ends',
            seats: [trans16(-50, 0, 0), trans16(50, 0, 0)],
            seatAt: [...IDENTITY16],
          }],
          parts: [
            { key: 'left', id: 'left_end', name: 'Left End', shown: true, at: trans16(-50, 10, 10), center: [-50, 10, 10], placements: [trans16(-50, 10, 10)], group: ['Module'], file: 'ends' },
            { key: 'right', id: 'right_end', name: 'Right End', shown: true, at: trans16(50, 10, 10), center: [50, 10, 10], placements: [trans16(50, 10, 10)], group: ['Module'], file: 'ends' },
          ],
          extrusions: [],
          rails: [],
          belts: [],
        },
        config: ctx.config,
        missing: [],
        hidden: [],
        size: null,
      };
    },
  });

  const carrierMat: MatrixDocument = {
    version: 1,
    sections: [{ id: 's', label: 'S' }],
    axes: [{ id: 'ver', label: 'V', values: [{ code: 'V', default: true }] }],
    rows: [{ id: 'rc', name: 'Beam', section: 's', cells: { ver: { V: 'need' } }, occurrences: ['beam'] }],
  };
  const moduleMat: MatrixDocument = {
    version: 1,
    sections: [{ id: 's', label: 'S' }],
    axes: [{ id: 'opt', label: 'O', values: [{ code: 'O', default: true }] }],
    rows: [
      { id: 'rm_l', name: 'Left End', section: 's', cells: { opt: { O: 'need' } }, occurrences: ['left_end'], files: [{ url: 'files/STEP/left.step' }] },
      { id: 'rm_r', name: 'Right End', section: 's', cells: { opt: { O: 'need' } }, occurrences: ['right_end', 'right_stop'], files: [{ url: 'files/STEP/right.step' }] },
      { id: 'rm_h', name: 'Hidden Beam', section: 's', cells: { opt: { O: 'need' } }, occurrences: ['span_hidden'] },
    ],
  };
  const pair: PairMatrix = {
    projects: ['carrier', 'module'],
    rows: [{ target: { project: 'module', occurrences: ['span_hidden'] }, cells: { pair: { both: 'out' } } }],
    align: [{
      project: 'module',
      datum: { occurrences: ['beam'], min: [-50, 0, 0], max: [50, 20, 20], span: 'x' },
    }],
  };
  const addBox = (slot: ReturnType<typeof playbackSlot>, occId: string, min: [number, number, number], max: [number, number, number]) => {
    const sx = max[0] - min[0], sy = max[1] - min[1], sz = max[2] - min[2];
    const cx = (min[0] + max[0]) / 2, cy = (min[1] + max[1]) / 2, cz = (min[2] + max[2]) / 2;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(sx, sy, sz), new THREE.MeshBasicMaterial());
    mesh.position.set(cx, cy, cz);
    mesh.userData = { partKey: 'occ|' + occId, cellVi: 0, seat: new THREE.Vector3(cx, cy, cz) };
    must(slot.cells[0], 'slot cell').group.add(mesh);
    slot.registry.set('occ|' + occId, { meshes: [mesh], name: occId, comp: occId, occId, path: 'P+' + occId });
  };
  const makeSlot = (id: string, ds: ReturnType<typeof datasetRow>, mat: MatrixDocument, isPrimary: boolean) => {
    const slot = isPrimary ? playbackSlot() : memberSlot(id, ds);
    if (!isPrimary) {
      const group = new THREE.Group();
      ST.spreadRoot.add(group);
      slot.cells[0] = { group, root: group };
    }
    slot.MAT = mat;
    return slot;
  };
  setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({
    phaseSurfaces: {
      carrier: { [STEP_DOWNLOAD_SURFACE]: true },
      module: { [STEP_DOWNLOAD_SURFACE]: true },
    },
  }));

  // 1. Custom adapter with seats + BuildParts in BOTH orientations, AFTER syncMembers() has already applied scene span shifts, with a pair-hidden datum-crossing part present.
  const carrierDs = datasetRow({ id: 'carrier', project: 'carrier', base: 'p/carrier/', stepAdapter: 'step-carrier-datum' });
  const moduleDs = datasetRow({ id: 'module', project: 'module', base: 'p/module/', stepAdapter: 'step-module-datum' });
  const runDatum = async (guide: 'carrier' | 'module', adapterMode: 'custom' | 'part-library' | 'station-files' | 'station-files-split-error' = 'custom') => {
    const modDs = adapterMode === 'custom' ? moduleDs : datasetRow({ id: 'module', project: 'module', base: 'p/module/', stepAdapter: adapterMode === 'part-library' ? 'part-library' : 'station-files' });
    const activeModMat: MatrixDocument = adapterMode === 'station-files-split-error' ? {
      version: 1,
      sections: [{ id: 's', label: 'S' }],
      axes: [{ id: 'opt', label: 'O', values: [{ code: 'O', default: true }] }],
      rows: [{ id: 'rm_both', name: 'Both Ends', section: 's', cells: { opt: { O: 'need' } }, occurrences: ['left_end', 'right_end'], files: [{ url: 'files/STEP/both.step' }] }],
    } : moduleMat;
    resetStepGlobals(guide, guide === 'carrier' ? carrierDs : modDs);
    const cSlot = makeSlot('carrier', carrierDs, carrierMat, guide === 'carrier');
    const mSlot = makeSlot('module', modDs, activeModMat, guide === 'module');
    // Stretched 100 mm datum -> 160 mm at [-70, 90] (rigid +10, span delta +60 => -30 / +30).
    addBox(cSlot, 'beam', [-70, 100, 30], [90, 120, 50]);
    addBox(mSlot, 'left_end', [-60, 0, 0], [-40, 20, 20]);
    addBox(mSlot, 'right_end', [40, 0, 0], [60, 20, 20]);
    // Pair-hidden spanning beam crosses mid=0; must be ignored by both scene and STEP datum validation.
    addBox(mSlot, 'span_hidden', [-60, 0, 0], [60, 20, 20]);
    if (adapterMode === 'part-library') {
      const mManifest = {
        main: {
          parts: [
            { occId: 'left_end', comp: 'worm', path: 'M+L', rel: ['M', 'L'], m: [...IDENTITY16] },
            { occId: 'right_end', comp: 'worm', path: 'M+R', rel: ['M', 'R'], m: [...IDENTITY16] },
            { occId: 'right_stop', comp: 'stop', path: 'M+S', rel: ['M', 'S'], m: [...IDENTITY16] },
            { occId: 'context_rail', comp: 'rail', path: 'M+C', rel: ['M', 'C'], m: [...IDENTITY16] },
          ],
        },
      };
      mSlot.MANIFEST = mManifest;
      mSlot.bom = { data: [], occurrences: { left_end: { item: 'worm' }, right_end: { item: 'worm' }, right_stop: { item: 'stop' } } };
      // Configure leaves the stop out of the picture. It is still bought, so it is still in the file.
      addBox(mSlot, 'right_stop', [40, 0, 0], [60, 20, 20]);
      mSlot.guide = listGuide({ hidden: [{ parts: ['occ|right_stop'] }] });
      if (guide === 'module') {
        setModel('MANIFEST', mManifest);
        setGuide('GUIDE', mSlot.guide);
      }
    }
    setSlots(guide === 'carrier' ? [cSlot, mSlot] : [mSlot, cSlot]);
    setMatrix('MAT', combineMatrices([{ id: 'carrier', label: 'Carrier', matrix: carrierMat }, { id: 'module', label: 'Module', matrix: activeModMat }], [pair], guide));
    setConfiguration('treeCfg', { ver: 'V', opt: 'O' });
    setConfiguration('cfgSize', {});
    syncMembers();
    const snapshot = must(captureStepAssemblyContext({ fileName: `${guide}-datum.step` }), 'datum snapshot');
    const savedFetch = globalThis.fetch;
    let postedInput: AssemblyInput | undefined;
    activePosted = [];
    globalThis.fetch = (async (url: string | URL) => {
      if (String(url).endsWith('cad_sources.json')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            files: { w: { name: 'worm.step' }, s: { name: 'stop.step' } },
            occurrences: { left_end: { file: 'w' }, right_end: { file: 'w' }, right_stop: { file: 's' } },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }) as unknown as typeof fetch;
    try {
      const made = await assembleBuildStep(() => {}, { snapshot });
      if (adapterMode === 'part-library') assert.deepEqual(made.missing, [], 'a part the parts list does not hold is not reported missing');
      postedInput = activePosted[0];
    } finally {
      globalThis.fetch = savedFetch;
    }
    return must(postedInput, 'posted datum AssemblyInput');
  };

  const carrierPrimaryInput = await runDatum('carrier');
  const modSource1 = must(carrierPrimaryInput.sources.find(s => s.folder === 'Module'), 'carrier-primary module source');
  assert.equal(at(must(modSource1.seats, 'seats'), 0)[3], -70, 'carrier-primary seat[0] lands at -70 mm');
  assert.equal(at(must(modSource1.seats, 'seats'), 1)[3], 90, 'carrier-primary seat[1] lands at +90 mm');
  assert.equal(must(modSource1.seatAt, 'seatAt')[3], 10, 'seatAt keeps rigid pose (+10) for matching');
  const leftPart1 = must(carrierPrimaryInput.parts.find(p => p.id === 'left_end'), 'left part');
  const rightPart1 = must(carrierPrimaryInput.parts.find(p => p.id === 'right_end'), 'right part');
  assert.equal(at(leftPart1.placements, 0)[3], -70, 'carrier-primary left placement lands at -70 mm');
  assert.equal(at(rightPart1.placements, 0)[3], 90, 'carrier-primary right placement lands at +90 mm');
  assert.equal(must(leftPart1.at, 'left at')[3], -40, 'part.at keeps rigid pose (-50 + 10 = -40) for matching');
  assert.equal(must(rightPart1.at, 'right at')[3], 60, 'part.at keeps rigid pose (+50 + 10 = +60) for matching');

  const modulePrimaryInput = await runDatum('module');
  const carrierOriginX = at(at(must(must(modulePrimaryInput.sources.find(s => s.folder === 'Carrier'), 'carrier source').seats, 'carrier seats'), 0), 3) - 10;
  assert.equal(carrierOriginX, -10, 'module-primary shifts carrier frame by -10 mm');
  const leftPart2 = must(modulePrimaryInput.parts.find(p => p.id === 'left_end'), 'module-primary left part');
  const rightPart2 = must(modulePrimaryInput.parts.find(p => p.id === 'right_end'), 'module-primary right part');
  assert.equal(at(at(leftPart2.placements, 0), 3) - carrierOriginX, -70, 'module-primary left placement is -70 mm relative to carrier');
  assert.equal(at(at(rightPart2.placements, 0), 3) - carrierOriginX, 90, 'module-primary right placement is +90 mm relative to carrier');

  // 2. part-library adapter with baked geometry (part.m = IDENTITY16) uses occId lookup via seatIds (and strips seatIds before posting).
  const partLibInput = await runDatum('carrier', 'part-library');
  const wormSource = must(partLibInput.sources.find(s => s.label === 'worm'), 'part-library worm source');
  assert.equal(wormSource.seatIds, undefined, 'internal seatIds are stripped before posting to worker');
  assert.equal(at(must(wormSource.seats, 'worm seats'), 0)[3], -20, 'left baked IDENTITY16 solid gets rigid +10 and span -30 (-20 mm total)');
  assert.equal(at(must(wormSource.seats, 'worm seats'), 1)[3], 40, 'right baked IDENTITY16 solid gets rigid +10 and span +30 (+40 mm total)');

  const stopSource = must(partLibInput.sources.find(s => s.label === 'stop'), 'the hidden end part source');
  assert.equal(at(must(stopSource.seats, 'stop seats'), 0)[3], 40, 'a part Configure hides moves with its own end (+40 mm), not by its file origin');

  // 3. station-files adapter with whole-file IDENTITY16 seats resolves opposite-end offsets from row occurrences and refuses one file crossing both ends.
  const stationInput = await runDatum('carrier', 'station-files');
  const leftFile = must(stationInput.sources.find(s => s.label === 'left'), 'station-files left source');
  const rightFile = must(stationInput.sources.find(s => s.label === 'right'), 'station-files right source');
  assert.equal(leftFile.seatIds, undefined, 'station-files seatIds stripped before posting');
  assert.equal(at(must(leftFile.seats, 'left file seats'), 0)[3], -20, 'station-files left.step gets rigid +10 and span -30 (-20 mm => -50 -> -70)');
  assert.equal(at(must(rightFile.seats, 'right file seats'), 0)[3], 40, 'station-files right.step gets rigid +10 and span +30 (+40 mm => +50 -> +90)');
  await assert.rejects(() => runDatum('carrier', 'station-files-split-error'), /A part crosses both ends\./);
});

test('single-project STEP assembly stays un-namespaced and unchanged', async () => {
  const mat: MatrixDocument = {
    version: 1,
    sections: [{ id: 's', label: 'S' }],
    axes: [{ id: 'a', label: 'A', values: [{ code: '1', label: '1', default: true }] }],
    rows: [{ id: 'r1', name: 'R1', section: 's', cells: { a: { '1': 'need' } }, occurrences: ['o1'], files: [{ url: 'files/STEP/single.step' }] }],
  };
  const ds = datasetRow({ id: 'solo', project: 'solo', base: 'p/solo/', stepAdapter: 'station-files' });
  resetStepGlobals('solo', ds);
  setSlots([playbackSlot()]);
  setMatrix('MAT', mat);
  setConfiguration('treeCfg', { a: '1' });
  setConfiguration('cfgSize', {});
  setSettings('BUILDER_SETTINGS', partial<BuilderSettingsDocument>({ phaseSurfaces: { solo: { [STEP_DOWNLOAD_SURFACE]: true } } }));
  assert.equal(stepDownloadOffered(), true);
  const snapshot = must(captureStepAssemblyContext({ fileName: 'solo.step' }), 'single-project snapshot');
  assert.equal(snapshot.members, undefined, 'single-project snapshot carries no members list');
  assert.equal(snapshot.ownGantry, false);
  await withFakeWorker(async posted => {
    await assembleBuildStep(() => {}, { snapshot });
    const input = must(posted[0], 'single-project AssemblyInput');
    assert.equal(input.sources.length, 1);
    assert.equal(at(input.sources, 0).id, undefined, 'single-project source keeps un-prefixed id');
  });
});

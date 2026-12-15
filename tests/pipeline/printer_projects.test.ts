// One printer's packages (pipeline/build_printer_projects.ts) and the library pack (pipeline/build_library_pack.ts):
// pinning a tree, filtering a guide, cutting a mesh library, and checking a library part's placement.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { applyFrameCompatibility, buildPinnedPackage, buildPrinterProjects, composeBuilderCopy, filterSequence, joinFrame, pinMatrix, readGlbParts, readPrinters, subsetGlb } from '../../pipeline/build_printer_projects.ts';
import { validateGenerated } from '../../pipeline/refresh_derived_data.ts';
import { FRAME_FINISH_BY_CODE } from '../../core/frame-config.js';
import { validateOptionCopy } from '../../pipeline/check_dataset_native.ts';
import { packGlb, placedPartGroups, readPackSpec, type Group } from '../../pipeline/build_library_pack.ts';
import { must } from '../../server/checked.ts';
import { STANDARD_COMPONENTS_ENV } from '../../server/project_files.ts';
import { buildConfigState, configCode, parseConfigCode, resolveBuildConfig, type BuildMatrix } from '../../core/build-lanes.js';
import { frameTree } from '../../core/frame-tree.support.ts';

const tree = () => ({
  axes: [{ id: 'type', values: [{ code: 'FL', label: 'Flying' }, { code: 'FI', label: 'Fixed', default: true }] }, { id: 'drive', values: [{ code: '2' }, { code: 'A' }] }],
  dimensions: [{ id: 'top_hat', when: { type: ['FI'] } }, { id: 'build_x' }],
  rows: [
    { id: 'opt_type_FL', kind: 'option', optAxis: 'type', optCode: 'FL', cells: {} },
    { id: 'opt_type_FI', kind: 'option', optAxis: 'type', optCode: 'FI', cells: { drive: { '2': 'out' } } },
    { id: 'fi_only', kind: 'sub', cells: { type: { FI: 'need' } } },
    { id: 'fl_only', kind: 'sub', cells: { type: { FL: 'need' } } },
    { id: 'not_on_fl', kind: 'sub', cells: { type: { FL: 'out' } } },
    { id: 'neutral', kind: 'sub', cells: { drive: { A: 'need' } } },
  ],
});

test('a pin keeps only the printer\'s value and the rows it can select', () => {
  const pinned = pinMatrix(tree(), { type: 'FL' });
  assert.deepEqual(must(pinned.axes[0], 'pinned.axes[0]').values, [{ code: 'FL', label: 'Flying', default: true }]);
  assert.deepEqual(pinned.rows.map(row => row.id), ['opt_type_FL', 'fl_only', 'neutral'], 'rows needing or only allowing the other value go, never become unconditional');
  assert.deepEqual(pinned.dimensions.map(d => d.id), ['build_x'], 'a size that applies only to the other value is not offered');
  assert.equal(tree().rows.length, 6, 'the source tree is untouched');
  assert.throws(() => pinMatrix(tree(), { family: 'FL' }), /does not have/);
  assert.throws(() => pinMatrix(tree(), { type: 'SV' }), /not a value/);
});

test('the joined tree checks the selected enclosure against each protruding end', () => {
  const tree = frameTree();
  const add = (id: string, codes: string[]) => {
    const axis = { id, values: codes.map(code => ({ code })) };
    tree.axes.push(axis);
    must(tree.codeOrder, 'tree.codeOrder').push(id);
    for (const code of codes) tree.rows.push({ id: `opt_${id}_${code}`, kind: 'option', optAxis: id, optCode: code, section: 'OPT', cells: {} });
    return axis;
  };
  for (const part of ['gantry','frame','panels','doors']) add(`with_${part}`, ['Y','N']);
  add('drive', ['A','2']);
  add('type', ['FI','FL']);
  Object.assign(add('protrusion', ['AL','FR','RE','NO']), {
    codeFields: ['frontpr','rearpr'],
    values: [['AL','FT','FT'],['FR','FT','NP'],['RE','NP','FT'],['NO','NP','NP']].map(([code,...codeParts])=>({ code, codeParts })),
  });
  delete tree.rows.find(row=>row.optAxis==='vertical'&&row.optCode==='44R')?.cells?.coverage;
  applyFrameCompatibility(tree as Parameters<typeof applyFrameCompatibility>[0]);
  const base = { vertical:'20', horizontal:'20', door:'E', doorprofile:'15', with_gantry:'Y', with_frame:'Y', with_panels:'Y', with_doors:'Y', drive:'A', protrusion:'AL' };
  const out = (config: Record<string,string>)=>[...buildConfigState(tree,{ ...base,...config }).exclusions].filter(key=>key.startsWith('protrusion|')).sort();
  assert.deepEqual(out({}), ['protrusion|AL','protrusion|RE']);
  assert.equal(resolveBuildConfig(tree,base).protrusion, 'FR');
  assert.deepEqual(out({ with_panels:'N' }), []);
  assert.deepEqual(out({ with_gantry:'N' }), []);
  assert.equal(buildConfigState(tree,{ ...base,type:'FI' }).exclusions.has('gasket|N'), true);
  assert.equal(buildConfigState(tree,{ ...base,type:'FL' }).exclusions.has('gasket|N'), false);
  const rounded = { vertical:'44R', horizontal:'M' };
  assert.deepEqual(out(rounded), []);
  assert.equal(buildConfigState(tree,{ ...base,...rounded }).exclusions.has('coverage|F'), false, 'round verticals take full cover over their 40 mm bands');
  // Measured from the Builder's meshes, the closed flush door against the front gantry hardware, the same at 250 and
  // 350 on every vertical that takes a flush door. The 1515 always clears (6.0 2WD, 4.9 fixed NP, 6.9 flying NP,
  // 0.9 FT). The 2020 clears 2WD (1.0) and flying NP (1.9), and reaches into the motor with FT (4.1) and into the
  // fixed NP stator (0.1).
  const fits2020: Record<string, Record<string, boolean>> = { FI: { '2WD':true, NP:false, FT:false }, FL: { '2WD':true, NP:true, FT:false } };
  const flush = { ...rounded, door:'F' };
  for (const type of ['FI','FL']) for (const [drive, protrusion] of [['2','AL'],['2','FR'],['A','AL'],['A','FR'],['A','RE'],['A','NO']]) {
    const front = drive === '2' ? '2WD' : ['AL','FR'].includes(must(protrusion, 'protrusion')) ? 'FT' : 'NP';
    const config = { ...base, ...flush, type, drive: must(drive, 'drive'), protrusion: must(protrusion, 'protrusion') };
    const fits = must(fits2020[type], 'type')[front];
    assert.equal(buildConfigState(tree, { ...config, doorprofile:'15' }).exclusions.has('doorprofile|15'), false);
    assert.equal(buildConfigState(tree, { ...config, doorprofile:'15' }).exclusions.has('doorprofile|20'), !fits, `${type} ${front}`);
    // A pick of the 2020 holds where it fits. Where it does not, the gantry stays as picked and the door takes the 1515.
    assert.deepEqual(resolveBuildConfig(tree, { ...config, doorprofile:'20' }, 'doorprofile'), { ...config, doorprofile: fits ? '20' : '15' });
    assert.deepEqual(out({ ...config, doorprofile:'20' }), [], 'the door never disables a protrusion');
  }
  // The other order: a 2020 door, then AWD and the front FT. The gantry picks stand and the door moves to the 1515.
  const awdOn2020 = resolveBuildConfig(tree, { ...base, ...flush, type:'FL', drive:'A', protrusion:'AL', doorprofile:'20' }, 'drive');
  assert.deepEqual([awdOn2020.drive, awdOn2020.protrusion, awdOn2020.doorprofile], ['A','AL','15']);
  const ftOn2020 = resolveBuildConfig(tree, { ...base, ...flush, type:'FL', drive:'A', protrusion:'FR', doorprofile:'20' }, 'protrusion');
  assert.deepEqual([ftOn2020.protrusion, ftOn2020.doorprofile], ['FR','15']);
  assert.equal(buildConfigState(tree, { ...base, ...flush, type:'FI', drive:'A', protrusion:'NO', doorprofile:'20', with_doors:'N' }).valid, true);
  // A link naming AWD front FT with a 2020 door opens the gantry it names, with the 1515 (core/config-resolve.ts applyCfgCode).
  const defaults = Object.fromEntries(tree.axes.map(axis => [axis.id, must(axis.values[0], 'axis.values[0]').code]));
  for (const type of ['FI','FL']) {
    const link = configCode(tree, { ...defaults, ...base, ...flush, type, drive:'A', protrusion:'AL', doorprofile:'20' });
    const opened = resolveBuildConfig(tree, parseConfigCode(tree, link));
    assert.deepEqual([opened.drive, opened.protrusion, opened.doorprofile], ['A','AL','15'], link);
  }
});

test('a guide loses only what targets a dropped part', () => {
  const doc = { seq: { stageTimelines: { a: {
    initial: { visible: ['occ|keep', 'occ|drop'], pose: { 'occ|drop': [0, 0, 1], 'occ|keep': [0, 0, 2] } },
    segments: [{ tracks: [{ target: 'occ|drop' }, { target: 'occ|keep' }, { target: 'frame|x' }], visibility: { reveal: ['occ|drop'], hide: ['occ|keep'] } }],
  } } } };
  const { document, removed } = filterSequence(doc, new Set(['drop']));
  const timeline = document.seq.stageTimelines.a;
  assert.deepEqual(timeline.initial.visible, ['occ|keep']);
  assert.deepEqual(Object.keys(timeline.initial.pose), ['occ|keep']);
  assert.deepEqual(must(timeline.segments[0], 'timeline.segments[0]').tracks.map(t => t.target), ['occ|keep', 'frame|x']);
  assert.deepEqual(must(timeline.segments[0], 'timeline.segments[0]').visibility, { reveal: [], hide: ['occ|keep'] });
  assert.equal(removed, 4);
});

test('a mesh library subset keeps the kept meshes byte for byte', () => {
  const tri = (z: number): Group => ['Steel - Satin', [[0, 0, z], [1, 0, z], [0, 1, z]], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], [0, 1, 2]];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'glb-subset-'));
  const file = path.join(dir, 'lib.glb');
  fs.writeFileSync(file, packGlb([{ part: 'a', extras: {}, groups: [tri(0)] }, { part: 'b', extras: {}, groups: [tri(5)] }, { part: 'c', extras: {}, groups: [tri(9)] }], {}));
  const { glb, meshes } = subsetGlb(file, name => name !== 'b');
  assert.deepEqual(meshes, [3, 2]);
  fs.writeFileSync(path.join(dir, 'out.glb'), glb);
  const before = readGlbParts(file), after = readGlbParts(path.join(dir, 'out.glb'));
  const zOf = (parts: ReturnType<typeof readGlbParts>, mesh: number) => {
    const accessors = parts.gltf['accessors'] as { bufferView: number; max: number[] }[];
    const meshList = parts.gltf['meshes'] as { name: string; primitives: { attributes: { POSITION: number } }[] }[];
    return [must(meshList[mesh], 'meshList[mesh]').name, must(accessors[must(must(meshList[mesh], 'meshList[mesh]').primitives[0], 'meshList[mesh].primitives[0]').attributes.POSITION], 'accessors[meshList[mesh].primitives[0].attributes.POSITION]').max[2]];
  };
  assert.deepEqual([zOf(after, 0), zOf(after, 1)], [zOf(before, 0), zOf(before, 2)]);
  assert.deepEqual((after.gltf['nodes'] as { name: string }[]).map(n => n.name), ['a', 'c']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a library part is placed by its recorded turn and offset, and its box is checked', () => {
  const row = { libraryKey: 'Fasteners/x.sc', rotationRows: [[0, 0, -1], [0, 1, 0], [1, 0, 0]] as [[number, number, number], [number, number, number], [number, number, number]], translationMm: [2, 0, 0] as [number, number, number], placementBoxMm: [[2, 0, 0], [3, 1, 1]] as [[number, number, number], [number, number, number]] };
  const groups: Group[] = [['Steel - Satin', [[0, 0, -1], [1, 0, 0], [0, 1, 0]], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], [0, 1, 2]]];
  const { groups: placed, boxErrorMm } = placedPartGroups(groups, row);
  assert.deepEqual(must(placed[0], 'placed[0]')[1], [[3, 0, 0], [2, 0, 1], [2, 1, 0]]);
  assert.equal(boxErrorMm, 0);
});

test('the synthetic pack fixture and empty printers read', () => {
  const root = path.resolve(import.meta.dirname, '..', '..');
  const spec = readPackSpec(path.join(root, 'tests/fixtures/frame/hardware-pack.json'));
  assert.deepEqual(Object.keys(spec.parts), ['M5x8 BHCS', 'corner-single']);
  assert.equal(must(spec.parts['M5x8 BHCS'], 'spec.parts["M5x8 BHCS"]').libraryKey, 'fasteners/m5x8.sc');
  assert.equal(must(spec.parts['corner-single'], 'spec.parts["corner-single"]').libraryKey, 'brackets/corner-single.sc');
  assert.deepEqual(readPrinters().printers, {}, 'with no printers file named, no printer bases are built in');
});

test('a smart object\'s cells under a pin: never-selectable becomes never, not unconditional', async () => {
  const { pinCells } = await import('../../pipeline/build_printer_projects.ts');
  const kept = new Map([['type', ['FI']]]);
  assert.deepEqual(pinCells({ type: { FL: 'need' }, zmat: { P: 'out' } }, kept), { type: { FI: 'out' }, zmat: { P: 'out' } });
  assert.deepEqual(pinCells({ type: { FI: 'need', FL: 'need' } }, kept), { type: { FI: 'need' } });
  assert.deepEqual(pinCells({ type: { FL: 'out' } }, kept), { type: {} });
  assert.deepEqual(pinCells({ drive: { '2': 'need' } }, kept), { drive: { '2': 'need' } });
});

test('a dropped smart object leaves the guide with every track on it', () => {
  const doc = { seq: { stageTimelines: { a: { smartObjects: [{ kind: 'belt', id: 'z' }, { kind: 'belt', id: 'xy' }], segments: [{ tracks: [{ target: 'belt|z' }, { target: 'belt|xy' }] }] } } } };
  const { document } = filterSequence(doc, new Set(), new Set(['belt|z']));
  assert.deepEqual(document.seq.stageTimelines.a.smartObjects, [{ kind: 'belt', id: 'xy' }]);
  assert.deepEqual(must(document.seq.stageTimelines.a.segments[0], 'document.seq.stageTimelines.a.segments[0]').tracks.map(t => t.target), ['belt|xy']);
});

test('local Builder settings add projects and never change a tracked one', async () => {
  const { mergeLocalBuilderSettings } = await import('../../server/dataset_documents.ts');
  const merged = mergeLocalBuilderSettings(
    { version: 1, phaseSurfaces: { alpha: { a: true } }, projectsHome: { main: 'x' } },
    { phaseSurfaces: { alpha: { a: false }, 'local-motion': { a: true } }, projectsHome: { main: 'y' } });
  assert.deepEqual(merged['phaseSurfaces'], { alpha: { a: true }, 'local-motion': { a: true } });
  assert.deepEqual(merged['projectsHome'], { main: 'x' }, 'only the per-project maps are merged');
});

test('a guided form under a pin: the printer question is answered, the other printer\'s answers go', async () => {
  const { pinForm } = await import('../../pipeline/build_printer_projects.ts');
  const form = {
    route: { tree: { xend: 'N' } },
    questions: [
      { id: 'q_001', answers: [{ id: 'a_001', route: { tree: { type: 'FL' } } }, { id: 'a_002', route: { tree: { type: 'FI' } } }] },
      { id: 'q_013', answers: [{ id: 'a_030', route: { tree: { zmat: 'H' } } }, { id: 'a_031', route: { tree: { zmat: 'M' } } }] },
      { id: 'q_020', answers: [{ id: 'a_050', route: { tree: { drive: 'A' } } }] },
    ],
    questionProtocol: { q_001: {}, q_013: {}, q_020: {} },
    questionTree: { rules: [
      { id: 'r1', questionId: 'q_013', answerId: 'a_030', cells: { q_001: { a_001: 'need' } } },
      { id: 'r2', questionId: 'q_013', answerId: 'a_031', cells: { q_001: { a_001: 'need' } } },
    ] },
  };
  const flying = pinForm(form, { type: 'FL' });
  assert.deepEqual(flying.route, { tree: { xend: 'N', type: 'FL' } });
  assert.deepEqual(flying.questions.map(q => q.id), ['q_013', 'q_020']);
  assert.deepEqual(must(flying.questionTree, 'flying.questionTree').rules, [], 'a cell naming the answered question always holds');
  const fixed = pinForm(form, { type: 'FI' });
  assert.deepEqual(fixed.questions.map(q => q.id), ['q_020'], 'a question whose every answer needs the other printer goes');
  assert.deepEqual(Object.keys(must(fixed.questionProtocol, 'fixed.questionProtocol')), ['q_020']);
});

test('a base\'s frame mod carries nothing of the gantry', async () => {
  const { frameModTree } = await import('../../pipeline/build_printer_projects.ts');
  const tree = {
    tabs: [{ id: 'gantry', label: 'Gantry' }, { id: 'frame', label: 'Frame' }],
    codeOrder: ['family', 'drive', 'vertical'],
    axes: [
      { id: 'family', tab: 'gantry', label: 'Gantry', values: [{ code: 'FI', label: 'Fixed gantry' }, { code: 'FL', label: 'Flying gantry' }] },
      { id: 'drive', tab: 'gantry', values: [{ code: '2' }, { code: 'A' }] },
      { id: 'vertical', tab: 'frame', values: [{ code: '20' }, { code: '40' }] },
    ],
    dimensions: [{ id: 'build_x', tab: 'gantry' }, { id: 'build_z', tab: 'frame' }],
    rows: [
      { id: 'opt_drive_2', kind: 'option', optAxis: 'drive', optCode: '2', cells: {} },
      { id: 'opt_vertical_40', kind: 'option', optAxis: 'vertical', optCode: '40', cells: { drive: { '2': 'out' } } },
    ],
  };
  const frame = frameModTree(tree, { family: 'FI' }, 'Fixed base');
  assert.deepEqual(frame.axes.map(a => a.id), ['family', 'vertical']);
  const first = must(frame.axes[0], 'the first axis');
  assert.deepEqual([first.label, first.tab, first.values.map(v => (v as { label?: string }).label)], ['Base', 'frame', ['Fixed base']]);
  assert.deepEqual(frame.tabs, [{ id: 'frame', label: 'Frame' }]);
  assert.deepEqual(frame.codeOrder, ['family', 'vertical']);
  assert.deepEqual(frame.dimensions.map(d => d.tab), ['frame', 'frame']);
  assert.deepEqual(frame.rows.map(r => [r.id, r.cells]), [['opt_vertical_40', {}]], 'the gantry questions and their rule-outs go');
});

test('the library pack and the printer projects are told their inputs, with no default', () => {
  const run = (script: string, args: string[]): { status: number | null; stderr: string } =>
    spawnSync(process.execPath, [script, ...args], { cwd: path.resolve(import.meta.dirname, '../..'), encoding: 'utf8', env: { ...process.env, [STANDARD_COMPONENTS_ENV]: '' } });
  const pack = run('pipeline/build_library_pack.ts', ['pack.json', 'pack.glb']);
  assert.equal(pack.status, 2);
  assert.match(pack.stderr, new RegExp(`--library <dir> or set ${STANDARD_COMPONENTS_ENV}`), 'the library is the folder the caller names');
  const printers = run('pipeline/build_printer_projects.ts', []);
  assert.equal(printers.status, 2);
  assert.match(printers.stderr, /--source <frame source dataset> \[--printers <file>\] \[--frame-copy <file>\] \[--catalog <file>\] \[--stale-prefix <prefix>\]/, 'the frame source, printers file and folders to clear are the caller\'s');
});

test('derived printer copy keeps only active options and shared frame copy covers every frame option', () => {
  const pinned = pinMatrix(tree(), { type: 'FL' });
  const composed = composeBuilderCopy(pinned, [
    { version: 1, _rev: 2, records: { 'builder.page.configure': { intro: 'Frame intro' }, 'config.option.type.FI': { body: 'Fixed' }, 'config.option.type.FL': { body: 'Frame Flying' } } },
    { version: 1, _rev: 3, records: { 'builder.page.configure': { intro: 'Motion intro' }, 'config.option.type.FL': { body: 'Motion Flying' }, 'config.option.drive.2': { body: '2WD' }, 'config.option.drive.A': { body: 'AWD' } } },
  ]);
  assert.equal(composed._rev, 3);
  assert.deepEqual(composed.records, {
    'builder.page.configure': { intro: 'Motion intro' },
    'config.option.drive.2': { body: '2WD' },
    'config.option.drive.A': { body: 'AWD' },
    'config.option.type.FL': { body: 'Motion Flying' },
  }, 'pinned-away options are pruned and later sources override earlier overlapping keys');

  const root = path.resolve(import.meta.dirname, '../..');
  const copyFixture = path.join(root, 'tests/fixtures/frame/frame-copy.json');
  const frameMatrix = frameTree();
  frameMatrix.axes = frameMatrix.axes.filter(axis => axis.id !== 'family');
  frameMatrix.axes.push({ id: 'finish', values: Object.keys(FRAME_FINISH_BY_CODE).map(code => ({ code })) });
  const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-frame-copy-'));
  try {
    const matrixPath = path.join(holder, 'decision_matrix.json');
    fs.writeFileSync(matrixPath, JSON.stringify(frameMatrix));
    assert.deepEqual(validateOptionCopy('frame-copy', matrixPath, copyFixture), []);
  } finally {
    fs.rmSync(holder, { recursive: true, force: true });
  }

  const printers: { printers: Record<string, { frame?: { pin: Parameters<typeof pinMatrix>[1] } }> } = { printers: { example: { frame: { pin: { family: 'FL', door: ['E', 'F'] } } } } };
  const frameCopy = JSON.parse(fs.readFileSync(copyFixture, 'utf8')) as { version?: number; _rev?: number; records?: Record<string, unknown> };
  for (const [id, record] of Object.entries(printers.printers)) {
    const pinnedFrame = pinMatrix(frameTree() as Parameters<typeof pinMatrix>[0], must(record.frame, `${id}.frame`).pin);
    const door = must(pinnedFrame.axes.find(axis => axis.id === 'door'), `${id} door axis`);
    assert.deepEqual(door.values.map(value => value.code), ['E', 'F'], `${id}: Doors tab omits None because with_doors already omits the door`);
    assert.equal(door.values[0]?.default, true, `${id}: External is the default door`);
    assert.equal(door.values[1]?.default, false, `${id}: Flush is not the default door`);
    const composedFrame = composeBuilderCopy(pinnedFrame, [frameCopy]);
    assert.equal('config.option.door.N' in composedFrame.records, false, `${id}: pruned door.N leaves copy too`);
  }
});

function stageJoin(tmp: string): { sourceDir: string; pack: string; targetDir: string; targetProj: string; writeHost: () => void } {
  const realRoot = path.resolve(import.meta.dirname, '..', '..');
  fs.symlinkSync(path.join(realRoot, 'core'), path.join(tmp, 'core'));
  const pack = path.join(tmp, 'frame-hardware.glb');
  fs.writeFileSync(pack, 'glb');
  const sourceDir = path.join(tmp, 'variants', 'private', 'frame-src');
  const frameProj = path.join(sourceDir, 'projects', 'frame-src');
  const targetDir = path.join(tmp, 'variants', 'private', 'fi-test');
  const targetProj = path.join(targetDir, 'projects', 'fi-test');
  fs.mkdirSync(frameProj, { recursive: true });
  fs.mkdirSync(path.join(sourceDir, '_sequence'), { recursive: true });
  fs.mkdirSync(targetProj, { recursive: true });
  fs.mkdirSync(path.join(targetDir, '_sequence'), { recursive: true });
  fs.writeFileSync(path.join(frameProj, 'decision_matrix.json'), JSON.stringify(frameTree()));
  fs.writeFileSync(path.join(sourceDir, '_sequence', 'frame-src.json'), JSON.stringify({ seq: { groups: [] } }));
  const hostDoc = {
    version: 1,
    axes: [
      { id: 'type', label: 'Platform', values: [{ code: 'FI', label: 'Fixed', default: true }] },
      { id: 'drive', label: 'Drive', values: [{ code: '2', label: '2WD' }, { code: 'A', label: 'AWD', default: true }] },
      {
        id: 'protrusion', label: 'Protrusion', codeFields: ['frontpr', 'rearpr'],
        values: [['AL', 'FT', 'FT'], ['FR', 'FT', 'NP'], ['RE', 'NP', 'FT'], ['NO', 'NP', 'NP']].map(([code, ...codeParts]) => ({ code, label: code, codeParts, ...(code === 'NO' ? { default: true } : {}) })),
      },
    ],
    codeOrder: ['type', 'drive', 'frontpr', 'rearpr'],
    dimensions: [{ id: 'build_x', label: 'Build X', unit: 'mm', min: 150, max: 600, step: 50, default: 250 }],
    sections: [{ id: 'OPT', label: 'Options' }],
    rows: [
      { id: 'opt_type_FI', name: 'Platform - Fixed', section: 'OPT', kind: 'option', optAxis: 'type', optCode: 'FI', cells: {} },
      { id: 'opt_drive_2', name: 'Drive - 2WD', section: 'OPT', kind: 'option', optAxis: 'drive', optCode: '2', cells: {} },
      { id: 'opt_drive_A', name: 'Drive - AWD', section: 'OPT', kind: 'option', optAxis: 'drive', optCode: 'A', cells: {} },
      ...['AL', 'FR', 'RE', 'NO'].map(code => ({ id: `opt_protrusion_${code}`, name: `Protrusion - ${code}`, section: 'OPT', kind: 'option', optAxis: 'protrusion', optCode: code, cells: {} })),
    ],
  };
  const writeHost = () => fs.writeFileSync(path.join(targetProj, 'decision_matrix.json'), JSON.stringify(hostDoc));
  writeHost();
  fs.writeFileSync(path.join(targetProj, 'manifest.json'), JSON.stringify({}));
  fs.writeFileSync(path.join(targetDir, '_sequence', 'fi-test.json'), JSON.stringify({ seq: { groups: [] } }));
  return { sourceDir, pack, targetDir, targetProj, writeHost };
}

test('joinFrame writes address-only inclusion fields with no Included or Not included labels and round-trips saved links', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-join-frame-'));
  try {
    const { sourceDir, pack, targetProj } = stageJoin(tmp);
    await joinFrame(tmp, 'fi-test', { label: 'Fixed test', gantry: { project: 'host', pin: { type: 'FI' } }, frame: { generator: 'frame', pin: { family: 'FI', door: ['E', 'F'] } } }, sourceDir, 'frame-src', pack);
    const joined = JSON.parse(fs.readFileSync(path.join(targetProj, 'decision_matrix.json'), 'utf8')) as BuildMatrix & {
      axes: { id: string; values: { code: string; label?: string }[] }[];
      rows: { id: string; name?: string }[];
    };
    const includeAxes = joined.axes.filter(axis => axis.id.startsWith('with_'));
    assert.deepEqual(includeAxes.map(axis => axis.id).sort(), ['with_doors', 'with_frame', 'with_gantry', 'with_panels']);
    for (const axis of includeAxes) {
      assert.deepEqual(axis.values.map(value => value.code), ['Y', 'N']);
      assert.equal(axis.values.some(value => value.label !== undefined), false, `${axis.id} carries no UI choice labels`);
    }
    assert.equal(joined.rows.some(row => /included/i.test(String(row.name ?? ''))), false, 'option rows carry no Included or Not included labels');
    const defaults = Object.fromEntries(joined.axes.map(axis => [axis.id, must(axis.values[0], axis.id).code]));
    const saved = configCode(joined, { ...defaults, with_gantry: 'Y', with_frame: 'Y', with_panels: 'N', with_doors: 'N' });
    const opened = must(parseConfigCode(joined, saved), 'saved link with inclusion letters');
    assert.deepEqual([opened.with_gantry, opened.with_frame, opened.with_panels, opened.with_doors], ['Y', 'Y', 'N', 'N']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('buildPinnedPackage writes a package-owned derived directory instead of symlinking the source dataset, and buildPrinterProjects resets reports', async () => {
  const realRoot = path.resolve(import.meta.dirname, '..', '..');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-derived-isolation-'));
  try {
    fs.mkdirSync(path.join(tmp, 'core'), { recursive: true });
    for (const file of fs.readdirSync(path.join(realRoot, 'core'))) {
      if (file.endsWith('.js') || file.endsWith('.ts') || file === 'step-assembly') fs.symlinkSync(path.join(realRoot, 'core', file), path.join(tmp, 'core', file));
    }
    const srcProj = path.join(tmp, 'variants', 'projects', 'src-host');
    const srcDerived = path.join(srcProj, 'derived');
    fs.mkdirSync(srcDerived, { recursive: true });
    fs.mkdirSync(path.join(tmp, 'variants', '_sequence'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'variants', '_settings'), { recursive: true });
    fs.mkdirSync(path.join(tmp, 'variants', '_printers'), { recursive: true });
    const tri = (z: number): Group => ['Steel - Satin', [[0, 0, z], [1, 0, z], [0, 1, z]], [[0, 0, 1], [0, 0, 1], [0, 0, 1]], [0, 1, 2]];
    fs.writeFileSync(path.join(srcProj, 'shared.glb'), packGlb([{ part: 'Keep--0', extras: {}, groups: [tri(0)] }, { part: 'Drop--0', extras: {}, groups: [tri(5)] }], {}));
    const manifest = {
      src: {
        objects: { Keep: 'components/Keep.obj', Drop: 'components/Drop.obj' },
        parts: [
          { occId: 'occ_keep', geomId: 'geo_keep', componentId: 'cmp_keep', comp: 'Keep', name: 'Keep', rel: ['Asm:1', 'Keep:1'], path: 'Root:1+Asm:1+Keep:1', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], c: [0, 0, 0] },
          { occId: 'occ_drop', geomId: 'geo_drop', componentId: 'cmp_drop', comp: 'Drop', name: 'Drop', rel: ['Asm:1', 'Drop:1'], path: 'Root:1+Asm:1+Drop:1', m: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], c: [0, 0, 5] },
        ],
      },
    };
    fs.writeFileSync(path.join(srcProj, 'manifest.json'), JSON.stringify(manifest));
    const { reconcileMatrixWithManifest } = await import('../../core/matrix-seed.js') as { reconcileMatrixWithManifest: (m: unknown, manifest: unknown) => { document: { rows: { id: string; occurrences?: string[]; cells?: Record<string, Record<string, string>> }[] } } };
    const baseMatrix = {
      version: 1, codeOrder: ['type', 'drive', 'frontpr', 'rearpr'],
      axes: [
        { id: 'type', label: 'Platform', values: [{ code: 'FI', label: 'Fixed', default: true }, { code: 'FL', label: 'Flying' }] },
        { id: 'drive', label: 'Drive', values: [{ code: '2', label: '2WD' }, { code: 'A', label: 'AWD', default: true }] },
        { id: 'protrusion', label: 'Protrusion', codeFields: ['frontpr', 'rearpr'], values: [['AL', 'FT', 'FT'], ['FR', 'FT', 'NP'], ['RE', 'NP', 'FT'], ['NO', 'NP', 'NP']].map(([code, ...codeParts]) => ({ code, label: code, codeParts, ...(code === 'NO' ? { default: true } : {}) })) },
      ],
      sections: [{ id: 'OPT', label: 'Options' }],
      rows: [
        { id: 'opt_type_FI', name: 'Platform - Fixed', section: 'OPT', kind: 'option', optAxis: 'type', optCode: 'FI', cells: {} },
        { id: 'opt_type_FL', name: 'Platform - Flying', section: 'OPT', kind: 'option', optAxis: 'type', optCode: 'FL', cells: {} },
        { id: 'opt_drive_2', name: 'Drive - 2WD', section: 'OPT', kind: 'option', optAxis: 'drive', optCode: '2', cells: {} },
        { id: 'opt_drive_A', name: 'Drive - AWD', section: 'OPT', kind: 'option', optAxis: 'drive', optCode: 'A', cells: {} },
        ...['AL', 'FR', 'RE', 'NO'].map(code => ({ id: `opt_protrusion_${code}`, name: `Protrusion - ${code}`, section: 'OPT', kind: 'option', optAxis: 'protrusion', optCode: code, cells: {} })),
      ],
    };
    const matrix = reconcileMatrixWithManifest(baseMatrix, manifest).document;
    for (const row of matrix.rows) {
      if (row.occurrences?.includes('occ_keep')) row.cells = { type: { FI: 'need' } };
      if (row.occurrences?.includes('occ_drop')) row.cells = { type: { FL: 'need' } };
    }
    fs.writeFileSync(path.join(srcProj, 'decision_matrix.json'), JSON.stringify(matrix));
    fs.writeFileSync(path.join(srcProj, 'appearances.json'), JSON.stringify({ appearances: {} }));
    fs.writeFileSync(path.join(srcDerived, 'bom.json'), JSON.stringify({ sentinel: 'tracked-source-bom' }));
    fs.writeFileSync(path.join(srcDerived, 'provenance.json'), JSON.stringify({ sentinel: 'tracked-source-provenance' }));
    fs.writeFileSync(path.join(tmp, 'variants', '_sequence', 'src-host.json'), JSON.stringify({ seq: { groups: [] } }));
    fs.writeFileSync(path.join(tmp, 'variants', '_settings', 'builder.json'), JSON.stringify({ version: 1, projectPresentation: {} }));
    fs.writeFileSync(path.join(tmp, 'core', 'datasets.registry.json'), JSON.stringify({
      schemaVersion: 3,
      datasets: {
        'src-host': {
          project: 'src-host', projectLabel: 'Src', label: 'Src', seq: 'src-host',
          base: 'variants/projects/src-host/', manifest: 'variants/projects/src-host/manifest.json',
          lib: 'variants/projects/src-host/shared.glb', matrix: 'variants/projects/src-host/decision_matrix.json',
          appearances: 'variants/projects/src-host/appearances.json', derivedDir: 'variants/projects/src-host/derived/',
          derived: { bom: true, provenance: true },
        },
      },
    }));
    await buildPinnedPackage(tmp, 'src-host', 'fi-pkg', 'Fixed pkg', { type: 'FI' });
    const pkgProj = path.join(tmp, 'variants', 'private', 'fi-pkg', 'projects', 'fi-pkg');
    const pkgDerived = path.join(pkgProj, 'derived');
    assert.equal(fs.lstatSync(pkgDerived).isSymbolicLink(), false, 'derived/ must be a real directory, not a symlink to the source dataset');
    assert.equal(fs.lstatSync(pkgDerived).isDirectory(), true);
    const bomPath = path.join(pkgDerived, 'bom.json'), provPath = path.join(pkgDerived, 'provenance.json');
    assert.deepEqual(validateGenerated('fi-pkg', { manifestPath: path.join(pkgProj, 'manifest.json'), glbPath: path.join(pkgProj, 'shared.glb'), artifacts: new Map([['bom', bomPath], ['provenance', provPath]]) }), []);
    const pkgBom = JSON.parse(fs.readFileSync(bomPath, 'utf8')) as { occurrences: Record<string, unknown> };
    assert.deepEqual(Object.keys(pkgBom.occurrences), ['occ_keep'], 'package BOM carries only the kept subset');
    assert.equal(fs.readFileSync(path.join(srcDerived, 'bom.json'), 'utf8'), JSON.stringify({ sentinel: 'tracked-source-bom' }), 'source dataset derived/ is untouched');

    // Verify buildPrinterProjects resets its report list on each invocation.
    const frameSrc = path.join(tmp, 'variants', 'private', 'frame-src');
    fs.mkdirSync(path.join(frameSrc, 'projects', 'frame-src'), { recursive: true });
    fs.mkdirSync(path.join(frameSrc, '_sequence'), { recursive: true });
    fs.writeFileSync(path.join(frameSrc, 'projects', 'frame-src', 'decision_matrix.json'), JSON.stringify(frameTree()));
    fs.writeFileSync(path.join(frameSrc, '_sequence', 'frame-src.json'), JSON.stringify({ seq: { groups: [] } }));
    const pack = path.join(tmp, 'frame-hardware.glb');
    fs.writeFileSync(pack, 'glb');
    const printersFile = path.join(tmp, 'printers.json');
    fs.writeFileSync(printersFile, JSON.stringify({
      format: 'builder-printers-v1',
      printers: { 'fi-only': { label: 'FI only', gantry: { project: 'src-host', pin: { type: 'FI' } }, frame: { generator: 'frame', pin: { family: 'FI', door: ['E', 'F'] } } } },
    }));
    assert.deepEqual(await buildPrinterProjects({ root: tmp, source: 'frame-src', pack }), [], 'no printers file builds nothing and errors on nothing');
    await buildPrinterProjects({ root: tmp, source: 'frame-src', pack, printers: printersFile });
    await buildPrinterProjects({ root: tmp, source: 'frame-src', pack, printers: printersFile });
    const reportDoc = JSON.parse(fs.readFileSync(path.join(tmp, 'variants', 'private', 'printers.report.json'), 'utf8')) as { packages: { id: string }[] };
    assert.deepEqual(reportDoc.packages.map(p => p.id), ['fi-only'], 'repeated invocations do not duplicate report entries');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('applyMods wires data-driven mod tabs, allows, excludes, conditional bounds, sizes, and frame requirement', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const tree = {
    axes: [
      { id: 'with_frame', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'with_panels', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'with_doors', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'vertical', values: [{ code: '20', default: true }, { code: '40' }] },
    ],
    tabs: [{ id: 'frame', label: 'Frame' }, { id: 'panels', label: 'Structural panels' }],
    codeOrder: ['with_frame', 'with_panels', 'with_doors', 'vertical'],
    dimensions: [
      { id: 'build_x', min: 150, max: 500, step: 10, default: 300, tab: 'frame' },
      { id: 'top_hat_extra', min: 0, max: 200, step: 10, default: 0, tab: 'frame' },
    ],
    rows: [
      { id: 'opt_with_frame_N', kind: 'option', optAxis: 'with_frame', optCode: 'N', cells: { with_panels: { Y: 'out' } } },
    ],
  };
  applyMods(tree, [{
    project: 'custom-panels',
    part: 'custom_panels',
    label: 'Custom Panels',
    pin: { family: 'S2' },
    requires: ['frame'],
    excludes: ['panels', 'doors', 'later_mod'],
    allows: { vertical: ['20'] },
    bounds: {
      build_x: { min: 250, max: 350, step: 50, snap: true },
      top_hat_extra: { min: 0, max: 0 },
    },
    sizes: ['build_x'],
  }, {
    project: 'later-mod',
    part: 'later_mod',
    label: 'Later Mod',
    pin: {},
  }]);
  assert.ok(tree.axes.some(a => a.id === 'with_custom_panels'));
  assert.ok(tree.codeOrder.includes('with_custom_panels'));
  const optY = tree.rows.find(r => r.id === 'opt_with_custom_panels_Y') as { cells: Record<string, Record<string, string>> };
  assert.deepEqual(optY.cells, { vertical: { '40': 'out' }, with_panels: { Y: 'out' }, with_doors: { Y: 'out' }, with_later_mod: { Y: 'out' } });
  assert.equal((tree.rows[0]?.cells as Record<string, Record<string, string>>)?.with_custom_panels?.Y, 'out');
  assert.deepEqual((tree.dimensions[0] as { bounds?: unknown[] }).bounds, [{ when: { with_custom_panels: ['Y'] }, min: 250, max: 350, step: 50, snap: true }]);
  assert.deepEqual((tree.dimensions[1] as { bounds?: unknown[] }).bounds, [{ when: { with_custom_panels: ['Y'] }, min: 0, max: 0 }]);
  assert.deepEqual((tree.dimensions[0] as { tabs?: string[] }).tabs, ['frame', 'custom_panels']);
});

const addOnTree = () => ({
  codeOrder: ['family', 'grip', 'cover'],
  axes: [
    { id: 'family', values: [{ code: 'FI', default: true }, { code: 'FL' }] },
    { id: 'size', fromDimensions: ['build_x'], values: [{ code: '300', default: true }] },
    { id: 'grip', label: 'Grip', values: [{ code: 'A', label: 'Clamp', default: true }, { code: 'B', label: 'Screw' }] },
    { id: 'cover', label: 'Cover', values: [{ code: 'S', label: 'Solid', default: true }, { code: 'M', label: 'Mesh' }] },
  ],
  rows: [
    { id: 'opt_family_FI', kind: 'option', optAxis: 'family', optCode: 'FI', cells: {} },
    { id: 'opt_family_FL', kind: 'option', optAxis: 'family', optCode: 'FL', cells: {} },
    { id: 'opt_grip_A', name: 'Grip - Clamp', section: 'opt', kind: 'option', optAxis: 'grip', optCode: 'A', cells: {}, omitOccurrences: ['occ_switch'] },
    { id: 'opt_grip_B', name: 'Grip - Screw', section: 'opt', kind: 'option', optAxis: 'grip', optCode: 'B', cells: { cover: { M: 'out' }, family: { FI: 'need' } } },
    { id: 'opt_cover_S', name: 'Cover - Solid', section: 'opt', kind: 'option', optAxis: 'cover', optCode: 'S', cells: {} },
    { id: 'opt_cover_M', name: 'Cover - Mesh', section: 'opt', kind: 'option', optAxis: 'cover', optCode: 'M', cells: {} },
    { id: 'clamp_part', kind: 'sub', occurrences: ['occ_clamp'], cells: { grip: { A: 'need' } } },
  ],
});
const addOnCopy = () => ({ version: 1, _rev: 9, records: {
  'builder.page.configure': { intro: 'The add-on alone' }, 'config.option.family.FI': { body: 'Fixed' },
  'config.option.grip.A': { body: 'Clamps on' }, 'config.option.grip.B': { body: 'Screws on' }, 'config.option.cover.M': { body: 'Lets air through' },
} });
const addOnMod = { project: 'side-addon', part: 'side_addon', label: 'Side add-on', pin: { family: 'FI' } };

test('an included add-on brings its own questions, rules and option copy under its own tab, after the build\'s fields', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const base = () => ({
    axes: [{ id: 'with_frame', values: [{ code: 'Y', default: true }, { code: 'N' }] }, { id: 'vertical', values: [{ code: '20', default: true }, { code: '40' }] }],
    tabs: [{ id: 'frame', label: 'Frame' }],
    codeOrder: ['with_frame', 'vertical'],
    rows: [{ id: 'opt_with_frame_N', kind: 'option', optAxis: 'with_frame', optCode: 'N', cells: {} }],
  });
  const source = addOnTree();
  const tree = base();
  const copies = applyMods(tree, [addOnMod, { project: 'later', part: 'later', pin: {} }], new Map([['side-addon', { tree: source, copy: addOnCopy() }]]));
  assert.deepEqual(source, addOnTree(), 'the add-on\'s own tree is untouched');
  assert.deepEqual(tree.codeOrder, ['with_frame', 'vertical', 'with_side_addon', 'with_later', 'grip', 'cover'], 'every include field keeps its place and the add-on\'s letters follow them');
  assert.deepEqual((tree.axes as { id: string; tab?: string }[]).filter(axis => axis.tab === 'side_addon').map(axis => axis.id), ['with_side_addon', 'grip', 'cover'], 'the pinned family and the size key stay the add-on\'s own');
  const added = tree.rows.filter(row => ['grip', 'cover'].includes(String(row.optAxis)));
  assert.deepEqual(added.map(row => row.id), ['opt_grip_A', 'opt_grip_B', 'opt_cover_S', 'opt_cover_M'], 'only option rows join, the add-on\'s parts stay in its own tree');
  assert.deepEqual(added.find(row => row.id === 'opt_grip_B'), { id: 'opt_grip_B', name: 'Grip - Screw', section: 'OPT', kind: 'option', optAxis: 'grip', optCode: 'B', cells: { cover: { M: 'out' } } },
    'its rules between its own questions hold, the pinned family is answered, and its part occurrences are left behind');
  assert.deepEqual(copies, [{ records: { 'config.option.grip.A': { body: 'Clamps on' }, 'config.option.grip.B': { body: 'Screws on' }, 'config.option.cover.M': { body: 'Lets air through' } } }],
    'only the copy of the questions it adds, never its page copy or pinned options');

  const clash = base();
  clash.axes.push({ id: 'grip', values: [{ code: 'A', default: true }] });
  assert.throws(() => applyMods(clash, [addOnMod], new Map([['side-addon', { tree: addOnTree() }]])), /Side add-on: its field grip is already a field of the build/);
  const sized = addOnTree();
  must(sized.rows.find(row => row.id === 'opt_cover_M'), 'opt_cover_M').cells = { size: { '300': 'out' } } as never;
  assert.throws(() => applyMods(base(), [addOnMod], new Map([['side-addon', { tree: sized }]])), /its option opt_cover_M depends on size, which the combined build does not ask/);
});

test('a combined build with an add-on passes the joined tree checks, and an address saved before its questions opens unchanged', async () => {
  const { upgradePrinterCode } = await import('../../core/printer-config.js');
  const { dimensionTail } = await import('../../core/dimensions.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-join-addon-'));
  try {
    const { sourceDir, pack, targetDir, targetProj, writeHost } = stageJoin(tmp);
    const record = { label: 'Fixed test', gantry: { project: 'host', pin: { type: 'FI' } }, frame: { generator: 'frame', pin: { family: 'FI', door: ['E', 'F'] } }, mods: [addOnMod] };
    const read = () => JSON.parse(fs.readFileSync(path.join(targetProj, 'decision_matrix.json'), 'utf8')) as BuildMatrix & { axes: { id: string; tab?: string; values: { code: string; default?: boolean }[] }[] };
    await joinFrame(tmp, 'fi-test', record, sourceDir, 'frame-src', pack);
    const before = read();
    writeHost();
    await joinFrame(tmp, 'fi-test', record, sourceDir, 'frame-src', pack, { mods: new Map([['side-addon', { tree: addOnTree(), copy: addOnCopy() }]]) });
    const joined = read();
    assert.deepEqual(joined.codeOrder, [...must(before.codeOrder, 'codeOrder'), 'grip', 'cover']);
    assert.deepEqual(joined.axes.filter(axis => axis.tab === 'side_addon').map(axis => axis.id), ['with_side_addon', 'grip', 'cover']);
    assert.equal(joined.tabs?.find(tab => tab.id === 'side_addon')?.include, 'with_side_addon', 'its questions are asked only while it is included');
    const copy = JSON.parse(fs.readFileSync(path.join(targetDir, '_builder_copy', 'fi-test.json'), 'utf8')) as { records: Record<string, unknown> };
    assert.deepEqual(Object.keys(copy.records).sort(), ['config.option.cover.M', 'config.option.grip.A', 'config.option.grip.B']);

    const pick = (tree: typeof before) => Object.fromEntries(tree.axes.map(axis => [axis.id, must(axis.values.find(v => v.default) ?? axis.values[0], axis.id).code]));
    const config = { ...pick(before), drive: '2', with_side_addon: 'Y' };
    const old = `${configCode(before, config)}-400`;
    const opened = upgradePrinterCode(joined, old);
    assert.deepEqual(must(parseConfigCode(joined, opened), 'the older address'), { ...config, grip: 'A', cover: 'S' }, 'every field it spelled keeps its value and the add-on takes its defaults');
    assert.deepEqual(dimensionTail(joined, opened), ['400'], 'its size still reads as its size');
    const current = `${configCode(joined, { ...config, grip: 'B', cover: 'S' })}-400`;
    assert.equal(upgradePrinterCode(joined, current), current, 'an address that spells the add-on is left alone');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

const modBase = () => ({
  axes: [{ id: 'with_frame', values: [{ code: 'Y', default: true }, { code: 'N' }] }, { id: 'vertical', values: [{ code: '20', default: true }, { code: '40' }] }],
  tabs: [{ id: 'frame', label: 'Frame' }],
  codeOrder: ['with_frame', 'vertical'],
  rows: [{ id: 'opt_with_frame_N', kind: 'option', optAxis: 'with_frame', optCode: 'N', cells: {} }],
});

test('a pinned add-on option keeps excluding the same add-on values, in the combined build and on the add-on alike', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const { contributorConfig } = await import('../../core/contributors.js');
  const source = addOnTree();
  must(source.rows.find(row => row.id === 'opt_family_FI'), 'opt_family_FI').cells = { cover: { M: 'out' } } as never;
  const tree = modBase();
  applyMods(tree, [addOnMod], new Map([['side-addon', { tree: source }]]));
  assert.deepEqual(tree.rows.find(row => row.id === 'opt_family_FI_with_side_addon'), { id: 'opt_family_FI_with_side_addon', name: 'Side add-on - FI', section: 'OPT', kind: 'option', optAxis: 'with_side_addon', optCode: 'Y', cells: { cover: { M: 'out' } } },
    'the pinned family\'s rule rides on the add-on being included');
  const matrix = tree as unknown as BuildMatrix;
  const asked = { with_frame: 'Y', vertical: '20', with_side_addon: 'Y', grip: 'A', cover: 'M' };
  assert.equal(resolveBuildConfig(matrix, asked)['cover'], 'S', 'the combined build no longer offers the cover the pinned family rules out');
  assert.equal(contributorConfig(source as never, addOnMod.pin, null, { cover: 'M' })['cover'], 'S', 'the add-on is drawn with the same answer the build shows');
  assert.equal(resolveBuildConfig(matrix, { ...asked, with_side_addon: 'N' })['cover'], 'M', 'the rule waits until the add-on is included');

  const multiPinSource = {
    axes: [
      { id: 'family', values: [{ code: 'A', default: true }, { code: 'B' }] },
      { id: 'cover', values: [{ code: 'S', default: true }, { code: 'X' }] },
      { id: 'grip', values: [{ code: 'S', default: true }, { code: 'T' }] },
    ],
    codeOrder: ['family', 'cover', 'grip'],
    rows: [
      { id: 'opt_cover_X_family', kind: 'option', optAxis: 'cover', optCode: 'X', cells: { family: { A: 'out' } } },
      { id: 'opt_cover_X', kind: 'option', optAxis: 'cover', optCode: 'X', when: { family: ['B'] }, cells: { grip: { T: 'out' } } },
    ],
  };
  const multiMod = { project: 'side-addon', part: 'side_addon', label: 'Side add-on', pin: { family: ['A', 'B'] } };
  const multiTree = modBase();
  applyMods(multiTree, [multiMod], new Map([['side-addon', { tree: multiPinSource }]]));
  const multiCombined = resolveBuildConfig(multiTree, { with_frame: 'Y', vertical: '20', with_side_addon: 'Y', family: 'A', cover: 'X', grip: 'T' });
  const multiContrib = contributorConfig(multiPinSource as never, multiMod.pin, null, { family: 'A', cover: 'X', grip: 'T' });
  assert.deepEqual([multiCombined['family'], multiCombined['grip']], ['B', 'S'],
    'a multi-value fixed pin keeps its options and conditional rules in Configure when a local rule switches its value');
  assert.deepEqual([multiContrib['family'], multiContrib['grip']], ['B', 'S'],
    'Configure and contributor agree on the multi-value fixed pin');

  const blockedPinSource = {
    axes: [
      { id: 'family', values: [{ code: 'A', default: true }, { code: 'B' }, { code: 'C' }] },
      { id: 'cover', values: [{ code: 'S', default: true }, { code: 'X' }] },
    ],
    codeOrder: ['family', 'cover'],
    rows: [
      { id: 'opt_cover_X', kind: 'option', optAxis: 'cover', optCode: 'X', cells: { family: { A: 'out', C: 'out' } } },
    ],
  };
  for (const pin of [{ family: 'A' }, { family: ['A', 'C'] }] as Record<string, string | string[]>[]) {
    const blockedTree = modBase();
    const blockedMod = { project: 'side-addon', part: 'side_addon', label: 'Side add-on', pin };
    applyMods(blockedTree, [blockedMod], new Map([['side-addon', { tree: blockedPinSource }]]));
    const comb = resolveBuildConfig(blockedTree, { with_frame: 'Y', vertical: '20', with_side_addon: 'Y', family: 'A', cover: 'X' });
    const contrib = contributorConfig(blockedPinSource as never, blockedMod.pin, null, { cover: 'X' });
    assert.equal(comb['cover'], 'S', 'Configure rules out an option that excludes every allowed value of the pin');
    assert.deepEqual([contrib['family'], contrib['cover']], ['A', 'S'], 'contributor stays on the pin and agrees with Configure');
  }
});

test('an address saved before an add-on\'s questions keeps its size even when an add-on value reads like one', async () => {
  const { upgradePrinterCode } = await import('../../core/printer-config.js');
  const { dimensionTail } = await import('../../core/dimensions.js');
  const matrix = {
    axes: [
      { id: 'family', values: [{ code: 'A', default: true }] },
      { id: 'with_side_addon', values: [{ code: 'N', default: true }, { code: 'Y' }] },
      { id: 'cover', values: [{ code: 'S', default: true }, { code: '300' }] },
    ],
    codeOrder: ['family', 'with_side_addon', 'cover'],
    dimensions: [{ id: 'build_x', min: 100, max: 500, step: 50, default: 250 }],
    rows: [],
  } as unknown as BuildMatrix;
  const opened = upgradePrinterCode(matrix, 'A-Y-300');
  assert.equal(opened, 'A-Y-S-300', 'the saved size stays the size and the add-on takes its default');
  assert.deepEqual(dimensionTail(matrix, opened), ['300']);
  assert.equal(upgradePrinterCode(matrix, 'A-Y-300-300'), 'A-Y-300-300', 'an address that spells the add-on and its size is left alone');
  assert.equal(upgradePrinterCode(matrix, 'A-Y-S'), 'A-Y-S', 'an address that spells the add-on without a size is left alone');

  const twoDim = {
    ...matrix,
    dimensions: [
      { id: 'build_x', min: 100, max: 500, step: 50, default: 250 },
      { id: 'build_y', min: 100, max: 500, step: 50, default: 250 },
    ],
  } as unknown as BuildMatrix;
  assert.equal(upgradePrinterCode(twoDim, 'A-Y-300-400'), 'A-Y-S-300-400', 'a two-dimension address keeps both dimensions instead of consuming the first as a numeric add-on code');
  assert.deepEqual(dimensionTail(twoDim, 'A-Y-S-300-400'), ['300', '400']);
  assert.equal(upgradePrinterCode(twoDim, 'A-Y-300-300-400'), 'A-Y-300-300-400', 'a full two-dimension address with numeric add-on code stays unchanged');

  const partial = {
    axes: [
      { id: 'family', values: [{ code: 'A', default: true }] },
      { id: 'with_side_addon', values: [{ code: 'N', default: true }, { code: 'Y' }] },
      { id: 'grip', values: [{ code: 'P', default: true }, { code: 'Q' }] },
      { id: 'cover', values: [{ code: 'S', default: true }, { code: 'T' }] },
    ],
    codeOrder: ['family', 'with_side_addon', 'grip', 'cover'],
    dimensions: [{ id: 'build_x', min: 100, max: 500, step: 50, default: 250 }],
    rows: [],
  } as unknown as BuildMatrix;
  const upgraded = upgradePrinterCode(partial, 'A-Y-Q-300');
  assert.equal(upgraded, 'A-Y-Q-S-300', 'a saved prefix preserves earlier add-on choices and keeps the dimension tail');
  assert.deepEqual(dimensionTail(partial, upgraded), ['300']);
});

test('a base\'s mount seats follow its pin into the combined build, and an add-on may only mount at seats the build declares', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const { validateMatrixDocument } = await import('../../core/matrix-document.js');
  const seatAt = (id: string, x: number, y: number, when: Record<string, string[]>) => ({ id, at: [{ size: 'build_x', times: x, plus: 20 * x }, { size: 'build_y', times: y, plus: 20 * y }, 0], rotate: [0, 0, x * y > 0 ? 0 : 90], when });
  const seats = [seatAt('seat-a', -0.5, -0.5, { family: ['FI'] }), seatAt('seat-b', 0.5, -0.5, { family: ['FI'], vertical: ['20'] }), seatAt('seat-a', -0.6, -0.6, { family: ['FL'] })];
  const mounted = { ...addOnTree(), mount: { seats: ['seat-a', 'seat-b'], stack: ['Part:1'] } };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-join-seats-'));
  try {
    const { sourceDir, pack, targetProj } = stageJoin(tmp);
    fs.writeFileSync(path.join(sourceDir, 'projects', 'frame-src', 'decision_matrix.json'), JSON.stringify({ ...frameTree(), seats }));
    const record = { label: 'Fixed test', gantry: { project: 'host', pin: { type: 'FI' } }, frame: { generator: 'frame', pin: { family: 'FI', door: ['E', 'F'] } }, mods: [addOnMod] };
    await joinFrame(tmp, 'fi-test', record, sourceDir, 'frame-src', pack, { mods: new Map([['side-addon', { tree: mounted }]]) });
    const joined = JSON.parse(fs.readFileSync(path.join(targetProj, 'decision_matrix.json'), 'utf8')) as { seats?: { id: string; when?: Record<string, string[]> }[] };
    assert.deepEqual(joined.seats?.map(seat => [seat.id, seat.when]), [['seat-a', { type: ['FI'] }], ['seat-b', { vertical: ['20'], type: ['FI'] }]],
      'the other platform\'s seat goes with the pin, and the frame\'s platform reads as the build\'s');
    assert.deepEqual(validateMatrixDocument(joined), []);
    assert.deepEqual(mounted.mount, { seats: ['seat-a', 'seat-b'], stack: ['Part:1'] }, 'the add-on\'s own tree is untouched');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const base = { axes: [], codeOrder: [], rows: [], seats: [{ id: 'seat-a' }] };
  assert.throws(() => applyMods(base, [addOnMod], new Map([['side-addon', { tree: mounted }]])), /Side add-on: it mounts at seat seat-b, which the build does not declare/);
  assert.deepEqual(validateMatrixDocument({ version: 1, axes: [], sections: [], rows: [], seats: [{ id: 'a', at: [0, 0, { size: 'build_q' }], rotate: [0, 0, 'x'] }, { id: 'b', at: [0, 0] }], mount: { seats: [], stack: ['Part'] } }), [
    'seats[0].at[2].size: names no size the tree declares: "build_q"', 'seats[0].rotate[2]: must be a finite number, not a string', 'seats[1].at: must list x, y and z', 'mount.seats: must list at least one',
  ]);
  assert.deepEqual(validateMatrixDocument({ version: 1, axes: [], sections: [], rows: [], seats: [{ id: 'seat-a' }], mount: { seats: ['seat-a', 'seat-a'], stack: ['Part'] } }), ['mount.seats[1]: repeats seat "seat-a"'],
    'a seat listed twice would count its stack twice');
});

const reachBase = () => ({
  axes: [{ id: 'reach', values: [{ code: 'S', default: true }, { code: 'L' }] }],
  codeOrder: ['reach'],
  rows: [{ id: 'opt_reach_S', kind: 'option', optAxis: 'reach', optCode: 'S', cells: {} }, { id: 'opt_reach_L', kind: 'option', optAxis: 'reach', optCode: 'L', cells: {} }] as { id: string; kind: string; optAxis: string; optCode: string; cells: Record<string, Record<string, 'need' | 'out'>>; when?: Record<string, string[]> }[],
});
const strapTree = () => {
  const own = addOnTree();
  must(own.axes.find(axis => axis.id === 'grip'), 'grip').values.push({ code: 'C', label: 'Strap', default: false });
  own.rows.push({ id: 'opt_grip_C', name: 'Grip - Strap', section: 'opt', kind: 'option', optAxis: 'grip', optCode: 'C', cells: {} });
  return own;
};
const followsReach = (map: Record<string, string[]>) => ({ ...addOnMod, pin: { family: 'FI', grip: { from: 'reach', map } } });

test('an add-on field whose pin follows a build field keeps only the values its map allows for each build value', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const standalone = strapTree();
  const tree = reachBase();
  applyMods(tree, [followsReach({ S: ['A', 'B'], L: ['B'] })], new Map([['side-addon', { tree: standalone }]]));
  assert.deepEqual(standalone, strapTree(), 'the add-on shown alone keeps every option');
  const grip = must((tree.axes as { id: string; values: { code: string; default?: boolean }[] }[]).find(axis => axis.id === 'grip'), 'grip');
  assert.deepEqual(grip.values.map(value => [value.code, !!value.default]), [['A', true], ['B', false]], 'a value no build value maps to is hidden, and the default stays');
  const cellsOf = (id: string) => must(tree.rows.find(row => row.id === id), id).cells;
  assert.deepEqual(cellsOf('opt_reach_L_grip_with_side_addon'), { grip: { A: 'out' } }, 'the build field rules out what its value does not map to, on a row of its own');
  assert.deepEqual(cellsOf('opt_reach_L'), {}, 'the build\'s own option row is left as it was');
  assert.equal(tree.rows.some(row => row.id === 'opt_reach_S_grip_with_side_addon'), false, 'a build value that allows every kept value adds no rule');
  assert.deepEqual(cellsOf('opt_grip_A'), {}, 'the add-on\'s own options never move the build');
  assert.equal(tree.rows.some(row => row.id === 'opt_grip_C'), false);

  const matrix = tree as unknown as BuildMatrix;
  const saved = { reach: 'L', with_side_addon: 'Y', grip: 'A', cover: 'S' };
  const opened = resolveBuildConfig(matrix, must(parseConfigCode(matrix, configCode(matrix, saved)), 'the saved address'));
  assert.equal(opened['grip'], 'B', 'a saved address with a ruled-out value opens on the mapped one');
  assert.equal(resolveBuildConfig(matrix, { ...saved, reach: 'S' })['grip'], 'A', 'a value the build field allows is kept');

  const refused = (map: Record<string, unknown>, from = 'reach') => () => applyMods(reachBase(), [{ ...addOnMod, pin: { family: 'FI', grip: { from, map: map as Record<string, string[]> } } }], new Map([['side-addon', { tree: strapTree() }]]));
  assert.throws(refused({ S: ['A'] }), /Side add-on: its grip map gives no value for reach L/);
  assert.throws(refused({ S: ['A'], L: ['Z'] }), /Side add-on: its grip map names Z, which the add-on does not offer/);
  assert.throws(refused({ S: ['A'], L: ['B'], M: ['B'] }), /Side add-on: its grip map names reach M, which the build does not offer/);
  assert.throws(refused({ S: ['A'] }, 'depth'), /Side add-on: its grip follows depth, which the build does not have/);
  assert.throws(refused({ S: 'AB', L: ['B'] }), /Side add-on: its grip map gives reach S "AB", not a list of values/, 'a map entry must be a list, never a string of letters');
});

test('a mapped pin holds when the build\'s own option row is conditional and when an add-on rule would push it off', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const { contributorConfig, followPin } = await import('../../core/contributors.js');
  const conditional = reachBase();
  conditional.axes.push({ id: 'depth', values: [{ code: 'D', default: true }, { code: 'E' }] });
  conditional.codeOrder.push('depth');
  must(conditional.rows.find(row => row.id === 'opt_reach_L'), 'opt_reach_L').when = { depth: ['D'] };
  applyMods(conditional, [followsReach({ S: ['A', 'B'], L: ['B'] })], new Map([['side-addon', { tree: strapTree() }]]));
  const asked = { reach: 'L', depth: 'E', with_side_addon: 'Y', grip: 'A', cover: 'S' };
  assert.equal(resolveBuildConfig(conditional as unknown as BuildMatrix, asked)['grip'], 'B', 'the map holds even while the build row\'s own condition is false');

  const crossed = strapTree();
  must(crossed.axes.find(axis => axis.id === 'cover'), 'cover').values.push({ code: 'X', label: 'Vented', default: false });
  crossed.rows.push({ id: 'opt_cover_X', name: 'Cover - Vented', section: 'opt', kind: 'option', optAxis: 'cover', optCode: 'X', cells: { grip: { B: 'out' } } } as never);
  const tree = reachBase();
  const mod = followsReach({ S: ['A', 'B'], L: ['B'] });
  applyMods(tree, [mod], new Map([['side-addon', { tree: crossed }]]));
  assert.deepEqual(must(tree.rows.find(row => row.id === 'opt_reach_L_grip_with_side_addon'), 'the mapped row').cells, { grip: { A: 'out' }, cover: { X: 'out' } }, 'an add-on option that would leave no mapped value is ruled out with the build value');
  const opened = resolveBuildConfig(tree, { reach: 'L', with_side_addon: 'Y', grip: 'B', cover: 'X' });
  assert.deepEqual([opened['grip'], opened['cover']], ['B', 'S'], 'the combined build keeps the mapped grip and moves the cover');
  const drawn = contributorConfig(crossed as never, followPin(mod.pin, { reach: 'L' }, { grip: 'B', cover: 'X' }), null, { cover: 'X' });
  assert.deepEqual([drawn['grip'], drawn['cover']], ['B', 'S'], 'the add-on is drawn on the mapped grip, never pushed off it by its own cover rule');

  const constantMapSource = {
    axes: [
      { id: 'family', values: [{ code: 'FI', default: true }] },
      { id: 'grip', values: [{ code: 'A', default: true }, { code: 'B' }] },
      { id: 'cover', values: [{ code: 'S', default: true }, { code: 'X' }] },
      { id: 'mode', values: [{ code: 'C', default: true }, { code: 'D' }] },
    ],
    codeOrder: ['family', 'grip', 'cover', 'mode'],
    rows: [
      { id: 'opt_cover_X', kind: 'option', optAxis: 'cover', optCode: 'X', when: { mode: ['D'] }, cells: { grip: { B: 'out' } } },
    ],
  };
  const constBase = reachBase();
  const constMod = followsReach({ S: ['B'], L: ['B'] });
  applyMods(constBase, [constMod], new Map([['side-addon', { tree: constantMapSource }]]));
  const constOpened = resolveBuildConfig(constBase, { reach: 'S', with_side_addon: 'Y', grip: 'B', cover: 'X', mode: 'D' });
  const constDrawn = contributorConfig(constantMapSource as never, followPin(constMod.pin, { reach: 'S' }, constOpened), null, { cover: 'X', mode: 'D' });
  assert.deepEqual([constOpened['grip'], constOpened['cover'], constOpened['mode']], ['B', 'S', 'D'], 'narrowing a mapped field to one value keeps local option exclusions alive');
  assert.deepEqual([constDrawn['grip'], constDrawn['cover'], constDrawn['mode']], ['B', 'S', 'D'], 'Configure and contributor agree when every base value maps to the same single option');
});

test('a mapped pin picks the add-on value whose mount anchor seats the stack in the combined build', async () => {
  const { contributorConfig, followPin, seatPlacements } = await import('../../core/contributors.js');
  const { validateMatrixDocument } = await import('../../core/matrix-document.js');
  const source = addOnTree();
  must(source.axes.find(axis => axis.id === 'cover'), 'cover').values.push({ code: 'X', label: 'Vented' } as never);
  source.rows.push({ id: 'opt_cover_X', name: 'Cover - Vented', section: 'opt', kind: 'option', optAxis: 'cover', optCode: 'X', cells: { grip: { B: 'out' } } } as never);
  const mount = { seats: ['seat-a'], stack: ['Part:1'], anchors: [{ when: { grip: ['B'] }, at: [0, 0, 20] }, { when: { grip: ['A'] }, at: [0, 0, 10] }] };
  const mounted = { ...source, mount };
  const mod = { ...addOnMod, pin: { family: 'FI', grip: { from: 'drive', map: { '2': ['B'], A: ['A', 'B'] } } } };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'printer-join-anchor-'));
  try {
    const { sourceDir, pack, targetProj } = stageJoin(tmp);
    fs.writeFileSync(path.join(sourceDir, 'projects', 'frame-src', 'decision_matrix.json'), JSON.stringify({ ...frameTree(), seats: [{ id: 'seat-a', at: [100, 50, 30], when: { family: ['FI'] } }] }));
    const record = { label: 'Fixed test', gantry: { project: 'host', pin: { type: 'FI' } }, frame: { generator: 'frame', pin: { family: 'FI', door: ['E', 'F'] } }, mods: [mod] };
    await joinFrame(tmp, 'fi-test', record, sourceDir, 'frame-src', pack, { mods: new Map([['side-addon', { tree: mounted as never }]]) });
    const joined = JSON.parse(fs.readFileSync(path.join(targetProj, 'decision_matrix.json'), 'utf8')) as BuildMatrix & { axes: { id: string; values: { code: string; default?: boolean }[] }[] };
    assert.deepEqual(validateMatrixDocument(joined), [], 'the mapped rows pass the joined tree checks');
    const picked = Object.fromEntries(joined.axes.map(axis => [axis.id, must(axis.values.find(v => v.default) ?? axis.values[0], axis.id).code]));
    const build = resolveBuildConfig(joined, { ...picked, drive: '2', with_side_addon: 'Y', grip: 'A', cover: 'X' });
    assert.deepEqual([build['grip'], build['cover']], ['B', 'S'], 'the base value maps the grip and rules out the cover that would push it off');
    const drawn = contributorConfig(mounted as never, followPin(mod.pin, build, { grip: 'A', cover: 'X' }), null, { grip: 'A', cover: 'X' });
    assert.equal(drawn['grip'], 'B', 'the add-on is drawn on the mapped grip');
    const placed = seatPlacements(joined as never, mount as never, build, {}, drawn).map(matrix => matrix.elements.slice(12, 15).map(Math.round));
    assert.deepEqual(placed, [[100, 50, 10]], 'the mapped grip\'s anchor sits on the seat, not the other grip\'s');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a mapped pin falls back to whenExcluded when its source tab is excluded and validates its shape', async () => {
  const { applyMods } = await import('../../pipeline/build_printer_projects.ts');
  const { contributorConfig, followPin } = await import('../../core/contributors.js');
  const optionalBase = () => ({
    tabs: [{ id: 'frame', label: 'Frame' }, { id: 'doors', label: 'Doors' }],
    axes: [
      { id: 'with_frame', tab: 'frame', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'with_doors', tab: 'doors', values: [{ code: 'Y', default: true }, { code: 'N' }] },
      { id: 'door', tab: 'doors', values: [{ code: 'E', default: true }, { code: 'F' }] },
    ],
    codeOrder: ['with_frame', 'with_doors', 'door'],
    rows: [
      { id: 'opt_with_frame_N', kind: 'option', optAxis: 'with_frame', optCode: 'N', cells: { with_doors: { Y: 'out' } } },
      { id: 'opt_with_doors_N', kind: 'option', optAxis: 'with_doors', optCode: 'N', cells: {} },
      { id: 'opt_door_E', kind: 'option', optAxis: 'door', optCode: 'E', cells: {} },
      { id: 'opt_door_F', kind: 'option', optAxis: 'door', optCode: 'F', cells: {} },
    ] as { id: string; kind: string; optAxis: string; optCode: string; cells: Record<string, Record<string, 'need' | 'out'>>; when?: Record<string, string[]> }[],
  });

  const tree = optionalBase();
  const source = strapTree();
  const mod = { ...addOnMod, pin: { family: 'FI', grip: { from: 'door', map: { E: ['A'], F: ['B'] }, whenExcluded: ['B'] } } };
  applyMods(tree, [mod], new Map([['side-addon', { tree: source }]]));
  assert.deepEqual(must(tree.rows.find(row => row.id === 'opt_door_E_grip_with_side_addon'), 'door E row').when, { with_doors: ['Y'] });
  assert.deepEqual(must(tree.rows.find(row => row.id === 'opt_door_F_grip_with_side_addon'), 'door F row').when, { with_doors: ['Y'] });
  assert.deepEqual(must(tree.rows.find(row => row.id === 'opt_with_doors_N_grip_with_side_addon'), 'without doors row').cells, { grip: { A: 'out' } });

  const matrix = tree as unknown as BuildMatrix;
  assert.equal(resolveBuildConfig(matrix, { with_frame: 'Y', with_doors: 'Y', door: 'E', with_side_addon: 'Y', grip: 'B', cover: 'S' })['grip'], 'A');
  assert.equal(resolveBuildConfig(matrix, { with_frame: 'Y', with_doors: 'Y', door: 'F', with_side_addon: 'Y', grip: 'A', cover: 'S' })['grip'], 'B');
  const noDoors = resolveBuildConfig(matrix, { with_frame: 'Y', with_doors: 'N', door: 'E', with_side_addon: 'Y', grip: 'A', cover: 'S' });
  assert.equal(noDoors['grip'], 'B', 'excluding the doors tab maps grip to whenExcluded even while hidden door stays E');
  const drawn = contributorConfig(source as never, followPin(mod.pin, noDoors, { grip: 'A', cover: 'S' }, matrix), null, { grip: 'A', cover: 'S' });
  assert.equal(drawn['grip'], 'B', 'runtime contributor follows whenExcluded and agrees with Configure');

  const extraTree = optionalBase();
  const extraSource = strapTree();
  must(extraSource.axes.find(axis => axis.id === 'cover'), 'cover').values.push({ code: 'X', label: 'Vented', default: false });
  extraSource.rows.push({ id: 'opt_cover_X', name: 'Cover - Vented', section: 'opt', kind: 'option', optAxis: 'cover', optCode: 'X', cells: { grip: { C: 'out' } } } as never);
  const extraMod = { ...addOnMod, pin: { family: 'FI', grip: { from: 'door', map: { E: ['A'], F: ['B'] }, whenExcluded: ['C'] } } };
  applyMods(extraTree, [extraMod], new Map([['side-addon', { tree: extraSource }]]));
  const extraGrip = must((extraTree.axes as { id: string; values: { code: string }[] }[]).find(axis => axis.id === 'grip'), 'grip');
  assert.deepEqual(extraGrip.values.map(v => v.code), ['A', 'B', 'C'], 'a value used only by whenExcluded stays in the combined axis');
  const extraNoDoors = resolveBuildConfig(extraTree, { with_frame: 'Y', with_doors: 'N', door: 'E', with_side_addon: 'Y', grip: 'A', cover: 'X' });
  assert.deepEqual([extraNoDoors['grip'], extraNoDoors['cover']], ['C', 'S'], 'an add-on option incompatible with whenExcluded is ruled out when the source tab is excluded');

  assert.throws(() => applyMods(reachBase(), [{ ...addOnMod, pin: { family: 'FI', grip: { from: 'reach', map: { S: ['A'], L: ['B'] }, whenExcluded: ['B'] } } }], new Map([['side-addon', { tree: strapTree() }]])),
    /Side add-on: its grip map sets whenExcluded, but reach is not on an optional tab/);
  assert.throws(() => applyMods(optionalBase(), [{ ...addOnMod, pin: { family: 'FI', grip: { from: 'door', map: { E: ['A'], F: ['B'] }, whenExcluded: [] } } }], new Map([['side-addon', { tree: strapTree() }]])),
    /Side add-on: its grip map gives whenExcluded \[\], not a non-empty list of values/);
  assert.throws(() => applyMods(optionalBase(), [{ ...addOnMod, pin: { family: 'FI', grip: { from: 'door', map: { E: ['A'], F: ['B'] }, whenExcluded: ['Z'] } } }], new Map([['side-addon', { tree: strapTree() }]])),
    /Side add-on: its grip map names Z, which the add-on does not offer/);
  assert.throws(() => applyMods(optionalBase(), [{ ...addOnMod, openWithRequired: true }], new Map([['side-addon', { tree: strapTree() }]])),
    /Side add-on: openWithRequired needs at least one entry in requires/);
});

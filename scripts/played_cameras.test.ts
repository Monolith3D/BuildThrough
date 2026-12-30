// The played-camera comparison: a planted move is found, sized and named, noise below the tolerance is not, a declared
// step passes while it moves and fails once it does not, and the configuration cover plays every step under every value.
// The packaged playback record compares its cameras the same way, and its pairwise sample plays every pair of values.
// The full-only case plays each released guide on this checkout and compares it with its committed pin.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { at, must } from '../server/checked.ts';
import { cameraOf, compareCameras, coverOf, differenceLines, greedyCover, inTurns, playBuild, main as playedCamerasMain, pinOf, playedOf, releasedDatasets, upOf, upTurn, type Camera, type Played } from './played_cameras.ts'
import type { CameraStop } from '../server/frames/camera_path.ts'
import { LIBRARY_PART_NAMES_ENV, MATERIALS_ENV, PAIRS_ENV, PLUGINS_ENV, STANDARD_COMPONENTS_ENV, profilePluginFolders, profileProjectFolders, siteProfileEnv, withSiteProfileEnv } from './site_profile_env.ts';
import { RELEASED_ENV } from '../tests/released.support.ts';
import { PROJECTS_ENV, configureProjects, projectsRoots } from '../server/project_files.ts';
import { combinationsOf, compare as comparePlayback, configurationDifferences, coverSample, SAMPLE_TIMES } from './compare-playback.ts';
import type { PlaybackIndex, PlayedConfiguration } from './compare-playback.ts';
import type { PlayedStep, ReaderConfiguration } from './frames/release-playback.ts';

const camera = (x = 0, up: [number, number, number] = [0, 0, 1]): Camera => [x, -300, 300, x, 0, 0, ...up];
const played = (moved = 0, upAt: [number, number, number] = [0, 0, 1]): Played => ({
  'A-1': [['s1', camera()], ['s2', camera(moved)]],
  'B-1': [['s1', camera()], ['s2', camera(moved, upAt)], ['s3', camera()]],
});

test('the same cameras differ nowhere, and a move under the tolerance is noise', () => {
  assert.deepEqual(compareCameras(played(), played()), { moves: [], otherSteps: [] });
  assert.deepEqual(compareCameras(played(), played(0.004)), { moves: [], otherSteps: [] });
});

test('a moved step is named once with how many configurations it moves in and its largest move', () => {
  const difference = compareCameras(played(), played(25));
  assert.equal(difference.moves.length, 2);
  const { lines, failed } = differenceLines('demo', difference, {});
  assert.ok(failed);
  assert.deepEqual(lines, ['demo s2 MOVES in 2 configurations, most in A-1: eye 25 mm, target 25 mm, up 0.00 deg']);
  assert.equal(differenceLines('demo', difference, {}, true).lines.length, 2);
});

test('a turned up is a move even where eye and target stay', () => {
  const tilted: [number, number, number] = [0, Math.sin(Math.PI / 180), Math.cos(Math.PI / 180)];
  const { moves } = compareCameras(played(), played(0, tilted));
  assert.equal(moves.length, 1);
  assert.ok(Math.abs(at(moves, 0).up - 1) < 1e-9);
  assert.equal(upTurn(camera(), camera()), 0);
});

test('the up is the camera\'s world up seen from the turned model', () => {
  // A model turned a quarter about x sees the camera's up as its own -Z.
  const quarter = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const [x, y, z] = upOf(quarter);
  assert.ok(Math.abs(x) < 1e-12 && Math.abs(y) < 1e-12 && Math.abs(z + 1) < 1e-12);
  assert.deepEqual(upOf([0, 0, 0, 1]), [0, 1, 0]);
});

test('a configuration that plays other steps is reported and fails', () => {
  const now = played();
  now['B-1'] = must(now['B-1'], 'B-1').slice(0, 2);
  const difference = compareCameras(played(), now);
  assert.deepEqual(difference.otherSteps, ['B-1: plays 3 -> 2 steps, -[s3]']);
  assert.ok(differenceLines('demo', difference, {}).failed);
});

test('a declared step passes while it moves and fails once it plays its pin again', () => {
  const declared = { s2: 'an owner\'s decision' };
  const moving = differenceLines('demo', compareCameras(played(), played(25)), declared);
  assert.equal(moving.failed, false);
  assert.match(at(moving.lines, 0), /^demo s2 declared \(an owner's decision\) in 2 configurations/);
  const still = differenceLines('demo', compareCameras(played(), played()), declared);
  assert.equal(still.failed, true);
  assert.match(at(still.lines, 0), /declared to move .* but plays its pinned camera: remove the declaration/);
});

test('a pin keeps each step\'s distinct cameras once and plays back as it was recorded', () => {
  const pin = pinOf('demo', 'variants/_sequence/demo.json', 'head', { total: 2, sequenceSha256: 'x', played: played(3) });
  assert.equal(pin.cameras['s1']?.length, 1);
  assert.equal(pin.cameras['s2']?.length, 1);
  assert.deepEqual(playedOf(pin), played(3));
});

test('a projection-only change produces a pin diff while legacy perspective-only pins remain compatible', () => {
  const legacyPerspective: Camera = [0, -300, 300, 0, 0, 0, 0, 0, 1];
  const explicitPerspective: Camera = [0, -300, 300, 0, 0, 0, 0, 0, 1, 'perspective'];
  const orthoStop = cameraOf({ eye: [0, -300, 300], target: [0, 0, 0], world: [Math.SQRT1_2, 0, 0, -Math.SQRT1_2], projection: 'orthographic' });
  const perspStop = cameraOf({ eye: [0, -300, 300], target: [0, 0, 0], world: [Math.SQRT1_2, 0, 0, -Math.SQRT1_2], projection: 'perspective' });
  assert.equal(perspStop.length, 9);
  assert.equal(orthoStop.length, 10);
  assert.equal(orthoStop[9], 'orthographic');
  // Legacy 9-element perspective tuple matches explicit perspective with no diff.
  assert.deepEqual(compareCameras({ 'A-1': [['s1', legacyPerspective]] }, { 'A-1': [['s1', explicitPerspective]] }), { moves: [], otherSteps: [] });
  // Identical eye, target, up with perspective -> orthographic is caught as a diff.
  const orthoSamePose: Camera = [0, -300, 300, 0, 0, 0, 0, 0, 1, 'orthographic'];
  const diff = compareCameras({ 'A-1': [['s1', legacyPerspective]] }, { 'A-1': [['s1', orthoSamePose]] });
  assert.equal(diff.moves.length, 1);
  assert.deepEqual(at(diff.moves, 0).projection, ['perspective', 'orthographic']);
  const report = differenceLines('demo', diff, {});
  assert.equal(report.failed, true);
  assert.match(at(report.lines, 0), /projection perspective -> orthographic/);
  // Round-trip through pinOf and playedOf keeps orthographic distinct from perspective.
  const pin = pinOf('demo', 'variants/_sequence/demo.json', 'head', {
    total: 2, sequenceSha256: 'x', played: { 'A-1': [['s1', legacyPerspective]], 'B-1': [['s1', orthoSamePose]] },
  });
  assert.equal(pin.cameras['s1']?.length, 2);
  assert.deepEqual(playedOf(pin)['B-1'], [['s1', orthoSamePose]]);
});

test('many builds are played side by side, neighbours together, and few of them in one process', () => {
  const codes = Array.from({ length: 40 }, (_, i) => String(i));
  assert.deepEqual(inTurns(codes, 4).map(group => [group[0], group.length]), [['0', 10], ['10', 10], ['20', 10], ['30', 10]]);
  assert.deepEqual([inTurns(codes, 4).flat(), inTurns(codes.slice(0, 8), 4).length, inTurns(codes, 1).length, inTurns([], 4)], [codes, 1, 1, [[]]]);
});

test('short guides avoid extra model loads and long guides split evenly without reordering', () => {
  const codes = Array.from({ length: 41 }, (_, i) => String(i))
  assert.deepEqual(inTurns(codes, 4, 8), [codes])
  const turns = inTurns(codes, 4, 200)
  assert.deepEqual(turns.map(group => group.length), [10, 10, 10, 11])
  assert.deepEqual(turns.flat(), codes)
})

test('the sample keeps rare page transitions and alternative tile sources even when every page is covered', () => {
  const codes = Array.from({ length: 64 }, (_, i) => i.toString(2).padStart(6, '0').split('').join('-'))
  const jump = at(codes, 9), tile = at(codes, 31)
  const plays = (code: string) => code === jump ? ['a', 'c'] : ['a', 'b', 'c']
  const chosen = coverOf(codes, plays, code => [{ stage: 'frame', key: code === tile ? 'a' : 'c' }])
  assert.ok(chosen.includes(jump) && chosen.includes(tile))
  assert.ok(chosen.length < codes.length)
  assert.deepEqual(greedyCover(['aa', 'ab', 'bc', 'c'], item => item), { selected: ['ab', 'bc'], total: 3 })
})

test('a stage picture pins its own camera and page, including a fallback, independently of step cameras', () => {
  const view = (key: string, x: number): CameraStop => ({
    key, index: 0, eye: [x, -300, 300], target: [0, 0, 0], world: [0, 0, 0, 1], view: null, focus: [], distance: 400,
  })
  const build = (x: number, key = 'b'): Played => ({ A: playBuild({
    path: () => [view('a', 0), view('b', 0)],
    covers: () => [{ stage: 'frame', key, stop: () => view(key, x) }, { stage: 'feet', key: 'a', stop: () => view('a', 0) }],
  }, 'A') })
  const pin = pinOf('demo', 'guide', 'head', { total: 1, sequenceSha256: 'x', played: build(3) })
  const was = playedOf(pin)
  assert.deepEqual(was, build(3))
  assert.deepEqual(compareCameras(was, build(5)).moves.map(m => m.key), ['cover frame'])
  assert.deepEqual(compareCameras(was, build(3, 'a')).otherSteps, ['A: cover frame shows b -> a'])
  const legacy: Played = { A: at(Object.values(was), 0).map(([key, pose]) => [key, pose]) }
  assert.deepEqual(compareCameras(legacy, was), { moves: [], otherSteps: [] })
  assert.match(at(compareCameras(was, { A: at(Object.values(was), 0).slice(0, -1) }).otherSteps, 0), /cover feet/)
  assert.throws(() => playBuild({
    path: () => [], covers: () => [{ stage: 'frame', key: 'b', stop: () => ({ ...view('b', 0), distance: 0 }) }],
  }, 'A'), /A: cover frame has no camera at b/)
})

test('a small decision tree plays whole, a large one plays the cover of every step under every value', () => {
  assert.deepEqual(coverOf(['A-1', 'B-1'], () => ['s1']), ['A-1', 'B-1']);
  // 60 codes over three positions: each step plays in some of them, and the cover holds every step under every value it plays under.
  const codes: string[] = [];
  for (const a of ['P', 'S', 'M']) for (const b of ['1', '2', '3', '4']) for (const c of ['X', 'Y', 'Z', 'V', 'W']) codes.push(`${a}-${b}-${c}`);
  const plays = (code: string): string[] => ['all', ...(code.startsWith('P') ? ['printed'] : []), ...(code.endsWith('-W') ? ['w-only'] : [])];
  const chosen = coverOf(codes, plays);
  assert.ok(chosen.length < codes.length);
  for (const code of codes) for (const key of plays(code)) code.split('-').forEach((part, at) => {
    assert.ok(chosen.some(c => c.split('-')[at] === part && plays(c).includes(key)), `${key} under ${part}`);
  });
  assert.deepEqual(chosen, codes.filter(code => chosen.includes(code)), 'in the decision tree\'s order');
});

// The playback record of a packaged bundle (scripts/compare-playback.ts) compares its cameras as this check does.
const playedStep = (eye = 0, rail = 0, id = 's1'): PlayedStep => ({
  id, title: 'Seat the rail', shown: 'Seat the rail', stage: 'rails', moving: ['rail'], durationMs: 800,
  camera: { eye: [eye, -300, 300], target: [0, 0, 0], up: [0, 0, 1], projection: 'perspective', scale: 35 },
  samples: SAMPLE_TIMES.map(() => ({
    poses: { rail: [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 120 + rail, 0, 0, 1]], bolt: [[1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]] },
    shapes: { belt: [[0, 3, 0, 0, 0, 10, 0, 0, 20, 0, 0]] }, faded: { bolt: 0.4 },
  })),
});
const recorded = (...steps: PlayedStep[]): PlayedConfiguration => ({ format: 'builder-playback-v2', dataset: 'demo', code: 'A-1', errors: [], steps });

test('a playback record shows a 0.25 mm camera shift, a moved, hidden, redrawn or faded part and other steps, and passes float noise', () => {
  assert.deepEqual(configurationDifferences(recorded(playedStep()), recorded(playedStep(1e-7, 1e-7))), []);
  assert.deepEqual(configurationDifferences(recorded(playedStep()), recorded(playedStep(0.25))), ['s1 camera moves: eye 0.250 mm, target 0.000 mm, up 0.000 deg']);
  const moved = configurationDifferences(recorded(playedStep()), recorded(playedStep(0, 0.25)));
  assert.equal(moved.length, SAMPLE_TIMES.length);
  assert.equal(at(moved, 0), 's1 at 0: 1 part posed differently, most rail (0.250 mm, rotation 0.0e+0)');
  const hidden = playedStep();
  hidden.samples = hidden.samples.map(sample => ({ ...sample, poses: { ...(sample.poses['rail'] ? { rail: sample.poses['rail'] } : {}) } }));
  assert.equal(at(configurationDifferences(recorded(playedStep()), recorded(hidden)), 0), 's1 at 0: no longer shows bolt');
  assert.deepEqual(configurationDifferences(recorded(playedStep(), playedStep(0, 0, 's2')), recorded(playedStep(0, 0, 's2'), playedStep())), ['plays 2 -> 2 steps, in another order']);
  const stretched = playedStep();
  stretched.samples = stretched.samples.map((sample, at) => at === 2 ? { ...sample, shapes: { belt: [[0, 3, 0, 0, 0, 10, 0, 0, 20.25, 0, 0]] }, faded: {} } : sample);
  assert.deepEqual(configurationDifferences(recorded(playedStep()), recorded(stretched)),
    ['s1 at 0.5: 1 part drawn differently, most belt (0.250 mm)', 's1 at 0.5: 1 part faded differently, such as bolt (0.4 -> 1)']);
});

test('the pairwise sample plays every pair of option values a released configuration holds, which one value per option does not', () => {
  const configurations: ReaderConfiguration[] = [];
  for (const a of ['1', '2']) for (const b of ['x', 'y']) for (const c of ['p', 'q']) configurations.push({ code: `${a}-${b}-${c}`, options: { a, b, c }, released: true });
  configurations.push({ code: '3-x', options: { a: '3', b: 'x' }, released: true });
  const pairs = coverSample(configurations, 2), values = coverSample(configurations, 1);
  assert.equal(values.combinations, 7);
  assert.equal(pairs.combinations, 7 + 13);
  const optionsOf = (code: string): Record<string, string> => must(configurations.find(row => row.code === code), code).options;
  for (const row of configurations) for (const combination of combinationsOf(row.options, 2)) {
    assert.ok(pairs.codes.some(code => combinationsOf(optionsOf(code), 2).includes(combination)), combination);
  }
  assert.deepEqual(pairs.codes, configurations.map(row => row.code).filter(code => pairs.codes.includes(code)), 'in the decision tree\'s order');
  // A fault that only a=1 with b=y plays: the pairwise sample plays it, a sample of one value per option need not.
  assert.ok(pairs.codes.some(code => code.startsWith('1-y')));
  assert.ok(!values.codes.some(code => code.startsWith('1-y')));
});

test('two playback records compare one configuration at a time, and a changed configuration list fails', t => {
  const write = (released: boolean, eye: number): string => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'playback-record-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const configurations = [{ code: 'A-1', options: { a: 'A' }, released: true }, { code: 'B-1', options: { a: 'B' }, released }];
    const index: PlaybackIndex = { format: 'builder-playback-v2', sampleTimes: SAMPLE_TIMES, viewport: { width: 4, height: 3 }, all: false, only: null, skipped: {},
      projects: { demo: { configurations, sample: ['A-1'], pairs: 0, values: 2, steps: 1, distinctSteps: 1 } } };
    fs.mkdirSync(path.join(dir, 'demo'));
    fs.writeFileSync(path.join(dir, 'index.json'), JSON.stringify(index));
    fs.writeFileSync(path.join(dir, 'demo', 'A-1.json.gz'), zlib.gzipSync(JSON.stringify(recorded(playedStep(eye)))));
    return dir;
  };
  const lines: string[] = [], base = write(true, 0);
  assert.equal(comparePlayback(base, write(true, 0), line => lines.push(line)), false);
  assert.deepEqual(lines, ['1 configuration and 1 played step compared. Playback identical']);
  assert.equal(comparePlayback(base, write(false, 0), () => {}), true);
  assert.equal(comparePlayback(base, write(true, 0.25), () => {}), true);
});

test('releasedDatasets reads only caller-named projects and check with no projects exits 0', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'played-cam-rel-'));
  const proj = path.join(root, 'demo-proj');
  const prev = process.env[RELEASED_ENV], prevProjects = process.env[PROJECTS_ENV], prevRoots = projectsRoots();
  t.after(() => {
    if (prev === undefined) delete process.env[RELEASED_ENV]; else process.env[RELEASED_ENV] = prev;
    if (prevProjects === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = prevProjects;
    configureProjects(prevRoots);
    fs.rmSync(root, { recursive: true, force: true });
  });
  delete process.env[PROJECTS_ENV];
  delete process.env[RELEASED_ENV];
  configureProjects([]);
  fs.mkdirSync(path.join(proj, 'guide'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'model'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'demo', registry: { label: 'Demo', derived: {} }, settings: {} }));
  fs.writeFileSync(path.join(proj, 'guide', 'sequence.json'), '{}');
  assert.deepEqual(releasedDatasets(root), []);
  const lines: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => { lines.push(args.join(' ')); };
  try {
    assert.equal(await playedCamerasMain(['check']), 0);
  } finally {
    console.log = log;
  }
  assert.ok(lines.some(line => line.includes('no project folders given')));
  process.env[RELEASED_ENV] = proj;
  assert.deepEqual(releasedDatasets(root), ['demo']);
  process.env[RELEASED_ENV] = '';
  assert.deepEqual(releasedDatasets(root), []);
});

test('siteProfileEnv and withSiteProfileEnv resolve site profile settings and restore env on exit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'site-profile-env-'));
  const siteFile = path.join(dir, 'sites', 'private.json');
  const keys = [PAIRS_ENV, STANDARD_COMPONENTS_ENV, LIBRARY_PART_NAMES_ENV, MATERIALS_ENV, PLUGINS_ENV] as const;
  const saved = Object.fromEntries(keys.map(k => [k, process.env[k]]));
  try {
    assert.deepEqual(profileProjectFolders(siteFile), []);
    assert.deepEqual(profilePluginFolders(siteFile), []);
    assert.deepEqual(siteProfileEnv(siteFile), {});
    assert.equal(withSiteProfileEnv(null, () => 'plain'), 'plain');
    fs.mkdirSync(path.join(dir, 'proj'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'proj', 'project.json'), '{}');
    fs.mkdirSync(path.dirname(siteFile), { recursive: true });
    fs.writeFileSync(siteFile, JSON.stringify({
      format: 'builder-site-v1',
      pairs: '../pairs',
      standardComponents: '../standard-components',
      libraryPartNames: true,
      materials: '../materials/list.json',
      plugins: ['./plugins/demo'],
      projects: [{ path: '../proj' }],
    }));
    assert.deepEqual(profileProjectFolders(siteFile), [path.join(dir, 'proj')]);
    assert.deepEqual(profilePluginFolders(siteFile), [path.join(dir, 'sites', 'plugins', 'demo')]);
    for (const k of keys) delete process.env[k];
    assert.deepEqual(siteProfileEnv(siteFile), {
      [PAIRS_ENV]: path.join(dir, 'pairs'),
      [STANDARD_COMPONENTS_ENV]: path.join(dir, 'standard-components'),
      [LIBRARY_PART_NAMES_ENV]: '1',
      [MATERIALS_ENV]: path.join(dir, 'materials', 'list.json'),
      [PLUGINS_ENV]: path.join(dir, 'sites', 'plugins', 'demo'),
    });
    const seen = await withSiteProfileEnv(siteFile, async () => ({
      pairs: process.env[PAIRS_ENV],
      std: process.env[STANDARD_COMPONENTS_ENV],
      lib: process.env[LIBRARY_PART_NAMES_ENV],
      mat: process.env[MATERIALS_ENV],
      plug: process.env[PLUGINS_ENV],
    }));
    assert.equal(seen.std, path.join(dir, 'standard-components'));
    assert.equal(seen.pairs, path.join(dir, 'pairs'));
    assert.equal(seen.lib, '1');
    assert.equal(seen.mat, path.join(dir, 'materials', 'list.json'));
    assert.equal(seen.plug, path.join(dir, 'sites', 'plugins', 'demo'));
    for (const k of keys) assert.equal(process.env[k], undefined, `${k} restored after withSiteProfileEnv`);
    process.env[STANDARD_COMPONENTS_ENV] = '/custom/std';
    assert.equal(siteProfileEnv(siteFile)[STANDARD_COMPONENTS_ENV], undefined, 'caller env override is preserved');
    assert.equal(withSiteProfileEnv(siteFile, () => process.env[STANDARD_COMPONENTS_ENV]), '/custom/std');
    assert.equal(process.env[STANDARD_COMPONENTS_ENV], '/custom/std');
  } finally {
    for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

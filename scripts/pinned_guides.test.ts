// The pinned-guide comparison: a changed step is found and shown, approval decides whether it fails.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { approveStages, stagesAfter, comparePlayed, firstJsonDifference, main, pinsText, projectFoldersAt, readPins, type PlayedPin } from './pinned_guides.ts';
import { partsChange, type Page, type PageDetail, type Pose } from './played_cameras.ts';
import { PROJECTS_ENV, configureProjects, projectCheckFile, projectsRoots } from '../server/project_files.ts';
import { RELEASED_ENV } from '../tests/released.support.ts';

test('an anchor without a pin fails, a name nobody pinned is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-')), file = path.join(dir, 'pins.json'), log = console.log;
  fs.writeFileSync(file, JSON.stringify({ format: 'monolith-pinned-guides-v1', anchors: { kept: { dataset: 'demo', builds: [''] } } }));
  console.log = () => undefined;
  try {
    assert.equal(main(['check', '--pins', file, '--only', 'kept']), 1);
    assert.equal(main(['check', '--pins', file, '--only', 'nothing']), 2);
  } finally {
    console.log = log;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a packaged JSON file names its first differing value', () => {
  assert.equal(firstJsonDifference({ a: [1, { b: 2 }] }, { a: [1, { b: 3 }] }), '/a/1/b: 2 -> 3');
  assert.equal(firstJsonDifference({ a: 1 }, { a: 1 }), null);
});

test('projectFoldersAt reads only caller-named projects and check with no projects exits 0', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-folders-'));
  const prev = process.env[RELEASED_ENV], prevProjects = process.env[PROJECTS_ENV], prevRoots = projectsRoots();
  const log = console.log;
  try {
    delete process.env[PROJECTS_ENV];
    delete process.env[RELEASED_ENV];
    configureProjects([]);
    assert.deepEqual(projectFoldersAt(), []);
    const lines: string[] = [];
    console.log = (...args: unknown[]) => { lines.push(args.join(' ')); };
    assert.equal(main(['check']), 0);
    assert.ok(lines.some(line => line.includes('no project folders given')));
    const ext = path.join(dir, 'ext-project');
    fs.mkdirSync(ext, { recursive: true });
    fs.writeFileSync(path.join(ext, 'project.json'), JSON.stringify({ format: 'builder-project-v1', id: 'ext', registry: { project: 'ext', seq: 'ext' }, settings: {} }));
    const siteFile = path.join(dir, 'site.json');
    fs.writeFileSync(siteFile, JSON.stringify({ format: 'builder-site-v1', projects: [{ path: 'ext-project' }] }));
    assert.deepEqual(projectFoldersAt(siteFile), [ext]);
    process.env[RELEASED_ENV] = ext;
    assert.deepEqual(projectFoldersAt(), [ext]);
    const ownPins = projectCheckFile(ext, 'pinnedGuides');
    fs.mkdirSync(path.dirname(ownPins), { recursive: true });
    fs.writeFileSync(ownPins, JSON.stringify({ format: 'monolith-pinned-guides-v1', anchors: { draft: { dataset: 'ext', builds: [''] } } }));
    assert.equal(main(['check', '--projects', ext, '--only', 'draft']), 1, 'its own anchors are read, and this one has no pin');
    process.env[RELEASED_ENV] = '';
    assert.deepEqual(projectFoldersAt(), []);
  } finally {
    console.log = log;
    if (prev === undefined) delete process.env[RELEASED_ENV]; else process.env[RELEASED_ENV] = prev;
    if (prevProjects === undefined) delete process.env[PROJECTS_ENV]; else process.env[PROJECTS_ENV] = prevProjects;
    configureProjects(prevRoots);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const pose = (z: number): Pose => [0, 0, z, 1, 0, 0, 0, 1, 0];
const page = (stage: string, title: string, lift = 10, { key = title.toLowerCase(), ...more }: Partial<PageDetail> & { key?: string } = {}): Page => ({ stage, title, key, detail: { camera: [100, 0, 0, 0, 0, 0, 0, 0, 1], moves: { [`occ|${title}`]: [pose(lift), pose(lift / 2), pose(0)] }, adds: [`occ|${title}`], drops: [], ...more } });
const plays = (builds: Record<string, Page[]>): PlayedPin => {
  const pages = Object.values(builds).flat();
  let at = 0;
  return { head: 'head', sequenceSha256: 'x', filmed: Object.keys(builds), pages, builds: Object.fromEntries(Object.entries(builds).map(([code, list]) => [code, list.map(() => at++)])), names: { 'occ|Seat': 'M3x16 BHCS', 'occ|Route': 'Belt' } };
};
const kit = { dataset: 'demo', builds: ['M-'] };
const released = (): Record<string, Page[]> => ({ 'M-A': [page('Mounts', 'Seat'), page('Belts', 'Route')], 'M-B': [page('Mounts', 'Seat')] });
const text = (found: ReturnType<typeof comparePlayed>): string => found.map(f => `${f.approved ? '!' : '?'} ${f.lines.join('\n')}`).join('\n');

test('approved builds that play the same steps pass under other step keys and below the tolerances', () => {
  const now = { 'M-A': [page('Mounts', 'Seat', 10.01, { key: 'j_seat' }), page('Belts', 'Route', 10, { camera: [100.4, 0, 0, 0, 0, 0, 0, 0, 1] })], 'M-B': [page('Mounts', 'Seat', 10, { key: 'j_seat' })] };
  assert.deepEqual(comparePlayed(kit, plays(released()), plays(now)), []);
});

test('a changed step of an approved build fails and names the step, the part, the change and the builds', () => {
  const moved = released();
  moved['M-A'] = [page('Mounts', 'Seat', 12), page('Belts', 'Route')];
  moved['M-B'] = [page('Mounts', 'Seat', 12)];
  assert.equal(text(comparePlayed(kit, plays(released()), plays(moved))), '! stage "Mounts", step 1 of 1 "Seat" (seat): in 2 builds, such as M-A\n  move differently (up to 2.0 mm, 0 deg): M3x16 BHCS');
  const flipped = { ...released(), 'M-B': [page('Mounts', 'Seat', 10, { camera: [100, 0, 0, 0, 0, 0, 0, 0, -1] })] };
  assert.match(text(comparePlayed(kit, plays(released()), plays(flipped))), /^! .*in 1 build, such as M-B\n {2}camera: eye 0 mm, target 0 mm, up 180 deg$/);
  const longer = { ...released(), 'M-B': [page('Mounts', 'Press'), page('Mounts', 'Seat')] };
  assert.match(text(comparePlayed(kit, plays(released()), plays(longer))), /^! stage "Mounts": 1 -> 2 steps: in 1 build, such as M-B\n {2}now "Press"/);
  assert.match(text(comparePlayed(kit, plays(released()), plays({ 'M-A': released()['M-A'] ?? [] }))), /^! builds that are gone: in 1 build, such as M-B$/);
});

test('approval by stage: another stage is only reported, and approving one stage keeps the others pinned as they were', () => {
  const anchor = { ...kit, approvedStages: ['Mounts'] };
  const changed = { ...released(), 'M-A': [page('Mounts', 'Seat', 12), page('Belts', 'Route', 30)] };
  assert.deepEqual(comparePlayed(anchor, plays(released()), plays(changed)).map(f => f.approved), [true, false]);
  const kept = approveStages(plays(released()), plays(changed), ['Mounts']);
  assert.match(text(comparePlayed(kit, kept, plays(changed))), /^! stage "Belts", step 1 of 1 "Route"[^!]*$/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-')), file = path.join(dir, 'pins.json');
  try {
    fs.writeFileSync(file, pinsText({ format: 'monolith-pinned-guides-v1', anchors: { kit }, played: { kit: kept } }));
    assert.deepEqual(readPins(file)?.played, { kit: kept }, 'a pin reads back as it was written');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the first step of a stage holds every part it opens with, so one that goes missing there is found', () => {
  const opened = partsChange({ stage: 'Mounts', parts: new Set(['a']) }, 'Belts', new Set(['a', 'occ|Route']));
  assert.deepEqual(opened, { adds: ['a', 'occ|Route'], drops: [] });
  assert.deepEqual(partsChange({ stage: 'Belts', parts: new Set(['a', 'b']) }, 'Belts', new Set(['a', 'c'])), { adds: ['c'], drops: ['b'] });
  const was = { 'M-A': [page('Belts', 'Route', 10, opened)] }, now = { 'M-A': [page('Belts', 'Route', 10, partsChange(null, 'Belts', new Set(['occ|Route'])))] };
  assert.match(text(comparePlayed(kit, plays(was), plays(now))), /^! .*\n {2}no longer appear: a$/);
});

test('approving one stage of a guide with no pin yet approves only that stage', () => {
  assert.deepEqual(stagesAfter(kit, false, ['Mounts']), ['Mounts']);
  assert.deepEqual(stagesAfter({ ...kit, approvedStages: ['Mounts'] }, true, ['Belts']), ['Mounts', 'Belts']);
  assert.equal(stagesAfter(kit, true, ['Mounts']), undefined, 'a guide approved as a whole stays so');
  assert.equal(stagesAfter(kit, false, null), undefined);
});

test('a build pinned without detail is compared by its steps, and a pinned camera may not go missing', () => {
  const plain = (title: string): Page => ({ stage: 'Mounts', title, key: 'seat', detail: null });
  assert.deepEqual(comparePlayed(kit, plays({ 'M-A': [plain('Seat')] }), plays({ 'M-A': [page('Mounts', 'Seat', 30)] })), []);
  assert.match(text(comparePlayed(kit, plays({ 'M-A': [plain('Seat')] }), plays({ 'M-A': [plain('Press')] }))), /title "Seat" -> "Press"/);
  assert.match(text(comparePlayed(kit, plays({ 'M-A': [page('Mounts', 'Seat')] }), plays({ 'M-A': [page('Mounts', 'Seat', 10, { camera: null })] }))), /camera: none/);
});

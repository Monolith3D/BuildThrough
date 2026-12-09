// The pinned-guide comparison: a planted one-step change is found and shown, approval decides whether it fails.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compareGuide, firstJsonDifference, main, pinOf, projectFoldersAt } from './pinned_guides.ts';
import { PROJECTS_ENV, configureProjects, projectCheckFile, projectsRoots } from '../server/project_files.ts';
import { RELEASED_ENV } from '../tests/released.support.ts';

const step = (key: string, stageId: string, title: string) => ({ key, id: key, title, stageId });
const segment = (stepKey: string, to: number[]) => ({ kind: 'step', stepKey, visibility: { reveal: [`occ|${stepKey}`], hide: [] }, tracks: [{ target: `occ|${stepKey}`, channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 0], to }] });
const guide = (titles: string[], lift = 10, bStage = 'main') => Buffer.from(JSON.stringify({
  format: 'monolith-sequence-doc-v2',
  seq: {
    steps: [step('a', 'prep', titles[0] ?? ''), step('b', bStage, titles[1] ?? ''), step('c', 'main', titles[2] ?? '')],
    stageTimelines: { prep: { id: 'prep', segments: [segment('a', [0, 0, 5]), ...(bStage === 'prep' ? [segment('b', [0, 0, lift])] : [])] }, main: { id: 'main', segments: [...(bStage === 'main' ? [segment('b', [0, 0, lift])] : []), segment('c', [0, 5, 0])] } },
    groups: [],
  },
}));
const report = Buffer.from('{"verdict":"pass"}');
const reportSteps = [{ key: 'a', families: [] }, { key: 'b', families: ['X'] }, { key: 'c', families: ['X', 'Y'] }];
const pin = (doc: Buffer, bytes = report) => pinOf('head', 7, doc, bytes, reportSteps);
const anchor = { dataset: 'demo', store: '/nowhere', approved: true, unapprovedStages: ['prep'] };

test('the same compile has no finding, and each configuration lists the steps it plays', () => {
  const before = pin(guide(['Seat', 'Lift', 'Slide']));
  assert.deepEqual(before.configurations, { X: ['a', 'b', 'c'], Y: ['a', 'c'] });
  assert.deepEqual(compareGuide(anchor, before, pin(guide(['Seat', 'Lift', 'Slide']))), []);
});

test('a planted motion change in approved content fails and names the step, its parts and both moves', () => {
  const findings = compareGuide(anchor, pin(guide(['Seat', 'Lift', 'Slide'])), pin(guide(['Seat', 'Lift', 'Slide'], 12)));
  assert.ok(findings.some(f => f.approved));
  const text = findings.map(f => f.lines.join('\n')).join('\n');
  assert.match(text, /configuration X: 1 differing positions of 3 -> 3\n  step 2:/);
  assert.match(text, /was b "Lift" \(main, 1 parts, 1 moves\)/);
  assert.match(text, /motion - occ\|b translation \[0,0,0\] -> \[0,0,10\]/);
  assert.match(text, /motion \+ occ\|b translation \[0,0,0\] -> \[0,0,12\]/);
  assert.match(text, /changed fields: segment 1 tracks/);
});

test('a change in an unapproved stage or the report only is reported to look at and passes', () => {
  const before = pin(guide(['Seat', 'Lift', 'Slide']));
  const retitled = compareGuide(anchor, before, pin(guide(['Seat first', 'Lift', 'Slide'])));
  assert.ok(retitled.length && retitled.every(f => !f.approved));
  const reported = compareGuide(anchor, before, pin(guide(['Seat', 'Lift', 'Slide']), Buffer.from('{"verdict":"fail"}')));
  assert.deepEqual(reported.map(f => f.approved), [false]);
  assert.ok(compareGuide({ ...anchor, approved: false }, before, pin(guide(['Seat', 'Lift', 'Slide'], 12))).every(f => !f.approved));
});

test('an unapproved difference before an approved one never hides it, and leaving an approved stage counts', () => {
  const before = pin(guide(['Seat', 'Lift', 'Slide']));
  const both = compareGuide(anchor, before, pin(guide(['Seat first', 'Lift', 'Slide'], 12)));
  assert.ok(both.some(f => f.approved));
  assert.match(both.map(f => f.lines.join('\n')).join('\n'), /step 1:[\s\S]*approved step b:[\s\S]*-> \[0,0,12\]/);
  assert.ok(compareGuide(anchor, before, pin(guide(['Seat', 'Lift', 'Slide'], 10, 'prep'))).some(f => f.approved));
});

test('adding or removing an unapproved step before unchanged approved steps is reported to look at', () => {
  const doc = (keys: string[]) => Buffer.from(JSON.stringify({ seq: {
    steps: keys.map(k => step(k, k === 'b' || k === 'c' ? 'main' : 'prep', k)),
    stageTimelines: { prep: { id: 'prep', segments: keys.filter(k => k !== 'b' && k !== 'c').map(k => segment(k, [0, 0, 5])) }, main: { id: 'main', segments: [segment('b', [0, 0, 10]), segment('c', [0, 5, 0])] } },
  } }));
  const one = (keys: string[]) => pinOf('head', 7, doc(keys), report, keys.map(key => ({ key, families: ['X'] })));
  const before = one(['a', 'b', 'c']);
  for (const keys of [['a', 'p', 'b', 'c'], ['b', 'c']]) {
    const findings = compareGuide(anchor, before, one(keys));
    assert.ok(findings.length && findings.every(f => !f.approved), keys.join());
  }
  assert.ok(compareGuide(anchor, before, one(['a', 'c', 'b'])).some(f => f.approved));
});

test('an approved anchor that cannot be compiled fails, an unapproved one is skipped, an unknown name is refused', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pins-'));
  const file = path.join(dir, 'pins.json');
  const missing = path.join(dir, 'no-store');
  fs.writeFileSync(file, JSON.stringify({ format: 'monolith-pinned-guides-v1', anchors: { kept: { dataset: 'demo', store: missing }, draft: { dataset: 'demo', store: missing, approved: false } }, pins: {} }));
  const log = console.log;
  console.log = () => undefined;
  try {
    assert.equal(main(['check', '--pins', file, '--only', 'kept']), 1);
    assert.equal(main(['check', '--pins', file, '--only', 'draft']), 0);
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
    fs.writeFileSync(ownPins, JSON.stringify({ format: 'monolith-pinned-guides-v1', anchors: { draft: { dataset: 'ext', store: path.join(dir, 'no-store'), approved: false } }, pins: {} }));
    assert.equal(main(['check', '--projects', ext, '--only', 'draft']), 0);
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

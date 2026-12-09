import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as pr from '../../scripts/frames/pr_screenshots.ts';
import { decodePng, encodePng } from '../../server/frames/raster_image.ts';
import type { Raster } from '../../server/frames/raster_image.ts';

type Json = Record<string, unknown>;
type Rgb = [number, number, number];

const SHA = { base: 'a'.repeat(40), head: 'b'.repeat(40) };
const W = 40, H = 24;

function solid(rgb: Rgb, width = W, height = H): Raster {
  const data = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) data.set(rgb, i * 3);
  return { width, height, channels: 3, data };
}

function pixel(image: Raster, x: number, y: number): Rgb {
  const at = (y * image.width + x) * image.channels;
  return [image.data[at] as number, image.data[at + 1] as number, image.data[at + 2] as number];
}

// A distinct colour for every side and view, so a swapped side or a mismatched view shows in the pixels.
function colour(side: string, viewIndex: number): Rgb {
  return side === 'before' ? [200, 10 + viewIndex * 40, 0] : [0, 10 + viewIndex * 40, 200];
}

function fakeCapture(views: pr.View[], options: { reverse?: boolean; drop?: boolean; extra?: boolean; size?: (side: string) => [number, number] } = {}): pr.Capture {
  return async (side, requested, dir) => {
    assert.deepEqual(requested.map(v => v.key), views.map(v => v.key));
    const rows: [string, pr.Shot][] = [];
    requested.forEach((view, i) => {
      const file = path.join(dir, `raw-${i}.png`);
      const [w, h] = options.size?.(side.label) ?? [W, H];
      fs.writeFileSync(file, encodePng(solid(colour(side.label, i), w, h)));
      rows.push([view.key, { png: file }]);
    });
    if (options.reverse) rows.reverse();
    if (options.drop && side.label === 'after') rows.pop();
    if (options.extra && side.label === 'before') rows.push(['step:other/1-P/prepare/1@start', { png: (rows[0] as [string, pr.Shot])[1].png }]);
    return new Map(rows);
  };
}

function hooks(capture: pr.Capture): pr.CompareHooks {
  return { resolve: ref => (ref === 'base-ref' ? SHA.base : SHA.head), capture, print: () => {} };
}

function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pr-screenshots-test-'));
}

const VIEWS = pr.parseViews(['step:beta-module/1-p/prepare/3@end', 'step:alpha/F2_250/frame/2', 'join:sample/door-hinge']);

test('views are normalized, and malformed views are refused', () => {
  const [first, second, third] = VIEWS as [pr.View, pr.View, pr.View];
  assert.equal(first.key, 'step:beta-module/1-P/prepare/3@end');
  assert.equal(second.key, 'step:alpha/F2_250/frame/2@start');
  assert.equal(third.key, 'join:sample/door-hinge@start');
  assert.equal(pr.viewSlug(first), 'step-beta-module-1-p-prepare-3-end');
  for (const bad of ['step:alpha/FL/frame', 'step:Alpha/FL/frame/1', 'step:alpha/FL/frame/0', 'step:alpha/FL/frame/1@middle', 'join:sample', 'shot:alpha/1', '']) {
    assert.throws(() => pr.parseView(bad), pr.UsageError, bad);
  }
  assert.throws(() => pr.parseViews(['step:alpha/fl/frame/1', 'step:alpha/FL/frame/1@start']), /named twice/);
  assert.throws(() => pr.parseViews([]), /at least one/);
});

test('distinct views that would share a file name are refused before any capture', () => {
  assert.throws(() => pr.parseViews(['join:sample/door-hinge', 'join:sample/door_hinge']),
    /views join:sample\/door-hinge@start and join:sample\/door_hinge@start would share the file name join-sample-door-hinge-start\.png/);
  assert.throws(() => pr.parseViews(['step:alpha/F2_250/frame/2', 'step:alpha/F2-250/frame/2']), /would share the file name/);
  const views = pr.parseViews(['join:sample/door-hinge', 'join:sample/door-hinge@end', 'join:sample/doorhinge']);
  assert.equal(new Set(views.map(pr.viewSlug)).size, views.length, 'accepted views have distinct files');
});

test('each view is one side-by-side image: its own before on the left, its own after on the right', async () => {
  const out = tempDir();
  try {
    const index = await pr.compare({ base: 'base-ref', head: 'head-ref', views: VIEWS, out }, hooks(fakeCapture(VIEWS, { reverse: true })));
    assert.equal(index.format, pr.FORMAT);
    assert.deepEqual(index.base, { ref: 'base-ref', sha: SHA.base });
    assert.deepEqual(index.head, { ref: 'head-ref', sha: SHA.head });
    assert.deepEqual(index.views.map(row => row.view), VIEWS.map(v => v.key));
    const written = JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) as Json;
    assert.deepEqual(written.views, index.views);
    VIEWS.forEach((view, i) => {
      const row = index.views[i] as pr.IndexRow;
      assert.equal(row.file, `${pr.viewSlug(view)}.png`);
      assert.equal(row.before, `before/${pr.viewSlug(view)}.png`);
      assert.equal(row.after, `after/${pr.viewSlug(view)}.png`);
      const image = decodePng(fs.readFileSync(path.join(out, row.file)));
      assert.equal(image.width, W * 2 + pr.GAP);
      assert.equal(image.height, H + pr.HEADER);
      assert.deepEqual(pixel(image, 2, pr.HEADER + 2), colour('before', i), `${view.key}: left is its before`);
      assert.deepEqual(pixel(image, W - 1, image.height - 1), colour('before', i));
      assert.deepEqual(pixel(image, W + pr.GAP + 2, pr.HEADER + 2), colour('after', i), `${view.key}: right is its after`);
      assert.deepEqual(pixel(image, image.width - 1, image.height - 1), colour('after', i));
      assert.deepEqual(pixel(image, 1, 1), pr.BAND.before, 'the left label band is the before band');
      assert.deepEqual(pixel(image, W + pr.GAP + 1, 1), pr.BAND.after, 'the right label band is the after band');
      assert.deepEqual(pixel(decodePng(fs.readFileSync(path.join(out, row.before))), 0, 0), colour('before', i));
      assert.deepEqual(pixel(decodePng(fs.readFileSync(path.join(out, row.after))), 0, 0), colour('after', i));
    });
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('the labels name the side and its commit', () => {
  assert.equal(pr.labelText({ label: 'before', ref: 'x', sha: '5c648338e623' }), 'BEFORE 5C64833');
  assert.equal(pr.labelText({ label: 'after', ref: 'y', sha: '4c2e6e70d519' }), 'AFTER 4C2E6E7');
  const before: pr.Side = { label: 'before', ref: 'x', sha: SHA.base }, after: pr.Side = { label: 'after', ref: 'y', sha: SHA.head };
  const image = pr.sideBySide(solid([0, 0, 0], 400, 10), solid([0, 0, 0], 400, 10), [before, after]);
  const expected: Raster = { width: image.width, height: image.height, channels: 3, data: new Uint8Array(image.data.length) };
  pr.drawLabel(expected, 0, 400, before);
  pr.drawLabel(expected, 400 + pr.GAP, 400, after);
  for (let y = 0; y < pr.HEADER; y++) for (const x of [0, 30, 100, 200, 420, 500, 600]) {
    assert.deepEqual(pixel(image, x, y), pixel(expected, x, y), `label pixel ${x},${y}`);
  }
  const inked = (x0: number): number => { let n = 0; for (let y = 0; y < pr.HEADER; y++) for (let x = x0; x < x0 + 400; x++) if (pixel(image, x, y)[0] === 245) n++; return n; };
  assert.ok(inked(0) > 0 && inked(400 + pr.GAP) > 0, 'both labels are drawn');
  assert.notEqual(inked(0), inked(400 + pr.GAP), 'BEFORE and AFTER are different text');
});

test('a capture that misses a view or brings another is refused', async () => {
  for (const [options, message] of [[{ drop: true }, /after capture of head-ref does not match the views, missing join:sample\/door-hinge@start/], [{ extra: true }, /before capture of base-ref does not match the views, unexpected step:other/]] as const) {
    const out = tempDir();
    try {
      await assert.rejects(pr.compare({ base: 'base-ref', head: 'head-ref', views: VIEWS, out }, hooks(fakeCapture(VIEWS, options))), message);
    } finally { fs.rmSync(out, { recursive: true, force: true }); }
  }
});

test('before and after must be the same size and in that order', async () => {
  const before: pr.Side = { label: 'before', ref: 'x', sha: SHA.base }, after: pr.Side = { label: 'after', ref: 'y', sha: SHA.head };
  assert.throws(() => pr.sideBySide(solid([0, 0, 0]), solid([0, 0, 0], W + 1, H), [before, after]), /differ in size/);
  assert.throws(() => pr.sideBySide(solid([0, 0, 0]), solid([0, 0, 0]), [after, before]), /left image is the before/);
  const out = tempDir();
  try {
    await assert.rejects(pr.compare({ base: 'base-ref', head: 'head-ref', views: VIEWS, out },
      hooks(fakeCapture(VIEWS, { size: side => (side === 'after' ? [W, H + 2] : [W, H]) }))), /differ in size/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('step views become builder_step_shots jobs, and the shot file follows the moment', () => {
  const [end, start] = VIEWS as [Extract<pr.View, { kind: 'step' }>, Extract<pr.View, { kind: 'step' }>];
  const jobs = pr.stepJobs(VIEWS, 'http://127.0.0.1:1/', 'D', { width: 800, height: 600 });
  assert.equal(jobs.length, 2, 'join views are not step jobs');
  assert.deepEqual(jobs[0], { base: 'http://127.0.0.1:1/', project: 'beta-module', code: '1-P', stage: 'prepare', steps: '3',
    out: path.join('D', 'steps', 'step-beta-module-1-p-prepare-3-end'), width: 800, height: 600, end: true });
  assert.equal(jobs[1]?.['end'], false);
  assert.equal(pr.stepShotFile(end, 'O'), path.join('O', 'step_03_end.png'));
  assert.equal(pr.stepShotFile(start, 'O'), path.join('O', 'step_02.png'));
});

test('a join view asks the join render and shows its first sample at the moment', () => {
  const view = pr.parseView('join:sample/door-hinge@end') as Extract<pr.View, { kind: 'join' }>;
  assert.deepEqual(pr.joinRequest(view), { op: 'render', dataset: 'sample', id: 'door-hinge' });
  const frames = [
    { sample: 's1', code: 'C1', step: 'k1', moment: 'start', png: 's1-start.png' }, { sample: 's1', code: 'C1', step: 'k1', moment: 'middle-1', png: 's1-mid.png' },
    { sample: 's1', code: 'C1', step: 'k1', moment: 'end', png: 's1-end.png' }, { sample: 's2', code: 'C2', step: 'k1', moment: 'end', png: 's2-end.png' },
  ];
  assert.equal(pr.joinFrame(view, { ok: true, frames }).png, 's1-end.png');
  assert.equal(pr.joinFrame(pr.parseView('join:sample/door-hinge') as Extract<pr.View, { kind: 'join' }>, { ok: true, frames }).png, 's1-start.png');
  assert.throws(() => pr.joinFrame(view, { ok: false, refusals: [{ code: 'NO_RENDER_STEP' }] }), /refused.*NO_RENDER_STEP/);
  assert.throws(() => pr.joinFrame(view, { ok: true, frames: [] }), /no end frame/);
});

test('output goes to STUDIO_RENDER_DIR, or the system temporary folder', () => {
  assert.equal(pr.outputRoot({ STUDIO_RENDER_DIR: path.join(os.tmpdir(), 'renders') }), path.join(os.tmpdir(), 'renders', 'pr-screenshots'));
  assert.equal(pr.outputRoot({}), path.join(os.tmpdir(), 'monolith-studio', 'pr-screenshots'));
  assert.equal(pr.outputRoot({ STUDIO_RENDER_DIR: '  ' }), path.join(os.tmpdir(), 'monolith-studio', 'pr-screenshots'));
});

test('a ref is served without the settings that point at the calling checkout', () => {
  const env = pr.checkoutEnv({ PATH: 'p', MONOLITH_STUDIO_ROOT: 'r', JOINS_STORE_DIR: 's', JOINS_SEQUENCE_DIR: 'q', MONOLITH_STUDIO_EXTENSIONS: 'e', SOLIDCRAFT_CLI: 'c' });
  assert.deepEqual(env, { PATH: 'p', SOLIDCRAFT_CLI: 'c' });
});

test('the images go to a screenshots branch and are shown by commit-pinned addresses', () => {
  assert.equal(pr.shotsBranch('feat/pr-screenshots'), 'docs/screenshots/feat/pr-screenshots');
  assert.equal(pr.shotsBranch('refs/heads/fix/stage-end-sidebar'), 'docs/screenshots/fix/stage-end-sidebar');
  assert.throws(() => pr.shotsBranch('docs/screenshots/feat/x'), /already a screenshots branch/);
  assert.throws(() => pr.shotsBranch('Feat/Upper'), /not a pull-request branch/);
  assert.equal(pr.githubRepo('https://github.com/Owner/Repo.git'), 'Owner/Repo');
  assert.equal(pr.githubRepo('git@github.com:Owner/Repo.git'), 'Owner/Repo');
  assert.throws(() => pr.githubRepo('https://example.com/a/b.git'), /not a GitHub remote/);
  const sha = 'c'.repeat(40);
  assert.equal(pr.imageUrl('Owner/Repo', sha, 'docs/screenshots/a-b/x.png'), `https://github.com/Owner/Repo/blob/${sha}/docs/screenshots/a-b/x.png?raw=true`);
  const markdown = pr.screenshotsMarkdown({ base: { ref: 'origin/main', sha: SHA.base }, head: { ref: 'HEAD', sha: SHA.head }, views: [{ view: 'step:g/FL/frame/1@start', file: 'step-g-fl-frame-1-start.png' }] }, 'Owner/Repo', sha, 'docs/screenshots/aaaaaaa-bbbbbbb');
  assert.match(markdown, /^Before `aaaaaaa` \(origin\/main\), after `bbbbbbb` \(HEAD\)\./);
  assert.ok(markdown.includes(`![step:g/FL/frame/1@start](https://github.com/Owner/Repo/blob/${sha}/docs/screenshots/aaaaaaa-bbbbbbb/step-g-fl-frame-1-start.png?raw=true)`));
});

test('command-line flags', () => {
  const { values } = pr.parseFlags(['--base', 'origin/main', '--head=HEAD', '--view', 'step:g/FL/f/1', '--view=join:p/j', '--width', '800', '--keep-worktrees', '--trailer', 'A: b']);
  assert.equal(values.base, 'origin/main');
  assert.equal(values.head, 'HEAD');
  assert.deepEqual(values.view, ['step:g/FL/f/1', 'join:p/j']);
  assert.equal(values.width, 800);
  assert.equal(values.height, pr.DEFAULT_SIZE.height);
  assert.equal(values.keep_worktrees, true);
  assert.deepEqual(values.trailer, ['A: b']);
  assert.throws(() => pr.parseFlags(['--width', 'wide']), pr.UsageError);
  assert.throws(() => pr.parseFlags(['--bogus']), pr.UsageError);
  assert.throws(() => pr.parseFlags(['--base']), pr.UsageError);
});

// Two reference samples of one join, as a render lists them: every frame names its sample, configuration and step.
function joinAnswer(dir: string, side: string, samples: string[]): { ok: true; frames: Json[] } {
  const frames: Json[] = [];
  for (const sample of samples) for (const moment of ['start', 'end']) {
    const png = path.join(dir, `${side}-${sample}-${moment}.png`);
    fs.writeFileSync(png, encodePng(solid(sample === 'A' ? [side === 'before' ? 250 : 240, 0, 0] : [0, 0, side === 'before' ? 250 : 240])));
    frames.push({ sample, code: `CODE_${sample}`, step: 'hinge', moment, png });
  }
  return { ok: true, frames };
}

function joinCapture(order: Record<string, string[]>, seen: Json[]): pr.Capture {
  return async (side, views, dir, pins) => {
    seen.push({ side: side.label, pins: Object.fromEntries(pins) });
    const answer = joinAnswer(dir, side.label, order[side.label] as string[]);
    return new Map(views.map(view => [view.key, pr.joinFrame(view as Extract<pr.View, { kind: 'join' }>, answer, pins.get(view.key))]));
  };
}

test('a join view shows the same sample, configuration and step on both sides, however the after render orders them', async () => {
  const views = pr.parseViews(['join:sample/door-hinge@end']);
  const out = tempDir();
  try {
    const seen: Json[] = [];
    const index = await pr.compare({ base: 'base-ref', head: 'head-ref', views, out }, hooks(joinCapture({ before: ['A', 'B'], after: ['B', 'A'] }, seen)));
    assert.deepEqual(seen, [{ side: 'before', pins: {} }, { side: 'after', pins: { 'join:sample/door-hinge@end': 'sample A, configuration CODE_A, step hinge' } }]);
    const [row] = index.views as [pr.IndexRow];
    assert.equal(row.shows, 'sample A, configuration CODE_A, step hinge');
    const image = decodePng(fs.readFileSync(path.join(out, row.file)));
    assert.deepEqual(pixel(image, 2, pr.HEADER + 2), [250, 0, 0], 'before shows sample A');
    assert.deepEqual(pixel(image, W + pr.GAP + 2, pr.HEADER + 2), [240, 0, 0], 'after shows sample A too, not its first sample B');
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

test('a join view whose after render lacks the before sample is refused', async () => {
  const views = pr.parseViews(['join:sample/door-hinge@end']);
  const out = tempDir();
  try {
    await assert.rejects(pr.compare({ base: 'base-ref', head: 'head-ref', views, out }, hooks(joinCapture({ before: ['A', 'B'], after: ['B'] }, []))),
      /has no end frame of sample A, configuration CODE_A, step hinge, which the before side shows/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
  const view = views[0] as Extract<pr.View, { kind: 'join' }>;
  const dir = tempDir();
  try {
    const answer = joinAnswer(dir, 'after', ['A']);
    answer.frames = answer.frames.map(f => ({ ...f, code: 'CODE_OTHER' }));
    assert.throws(() => pr.joinFrame(view, answer, 'sample A, configuration CODE_A, step hinge'), /no end frame of sample A, configuration CODE_A/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a capture that shows another identity after than before is refused', async () => {
  const views = pr.parseViews(['join:sample/door-hinge@end']);
  const out = tempDir();
  try {
    const capture: pr.Capture = async (side, requested, dir) => {
      const png = path.join(dir, 'x.png');
      fs.writeFileSync(png, encodePng(solid([1, 2, 3])));
      return new Map([[(requested[0] as pr.View).key, { png, identity: side.label === 'before' ? 'sample A' : 'sample B' }]]);
    };
    await assert.rejects(pr.compare({ base: 'base-ref', head: 'head-ref', views, out }, hooks(capture)), /shows sample A before but sample B after/);
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

// A repository with two commits whose content differs: the base commit holds red, the head commit blue.
function twoCommitRepository(): { root: string; base: string; head: string } {
  const root = tempDir();
  const git = (...args: string[]): string => pr.git(root, args);
  git('init', '-q');
  const commit = (rgb: Rgb, message: string): string => {
    fs.writeFileSync(path.join(root, 'colour.json'), JSON.stringify(rgb));
    git('add', 'colour.json');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  const base = commit([210, 30, 30], 'base');
  const head = commit([30, 30, 210], 'head');
  return { root, base, head };
}

// What each view sees in its checkout: the commit's own content, tinted per view so views stay apart.
const contentCapture: pr.CheckoutCapture = async (checkout, views, dir) => {
  const rgb = JSON.parse(fs.readFileSync(path.join(checkout, 'colour.json'), 'utf8')) as Rgb;
  return new Map(views.map((view, i) => {
    const png = path.join(dir, `seen-${i}.png`);
    fs.writeFileSync(png, encodePng(solid([rgb[0], rgb[1] + i * 20, rgb[2]])));
    return [view.key, { png }];
  }));
};

test('each side is captured from its own ref: the base commit on the left, the head commit on the right', async () => {
  const repo = twoCommitRepository();
  const out = tempDir();
  const views = pr.parseViews(['step:beta-module/1-P/prepare/3@end', 'step:beta-module/1-P/prepare/2']);
  try {
    const index = await pr.compare({ base: 'HEAD~1', head: 'HEAD', views, out }, {
      resolve: ref => pr.resolveRef(ref, repo.root),
      capture: pr.worktreeCapture({ width: W, height: H }, { root: repo.root, checkout: contentCapture }),
      print: () => {},
    });
    assert.deepEqual(index.base, { ref: 'HEAD~1', sha: repo.base });
    assert.deepEqual(index.head, { ref: 'HEAD', sha: repo.head });
    views.forEach((view, i) => {
      const image = decodePng(fs.readFileSync(path.join(out, (index.views[i] as pr.IndexRow).file)));
      assert.deepEqual(pixel(image, 2, pr.HEADER + 2), [210, 30 + i * 20, 30], `${view.key}: the left shows the base commit`);
      assert.deepEqual(pixel(image, W + pr.GAP + 2, pr.HEADER + 2), [30, 30 + i * 20, 210], `${view.key}: the right shows the head commit`);
    });
    assert.equal(pr.git(repo.root, ['worktree', 'list']).split('\n').length, 1, 'the temporary worktrees are removed');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(repo.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

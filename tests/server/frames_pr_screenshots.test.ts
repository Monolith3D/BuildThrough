// The before and after pictures of a pull request: which views may be asked for, what the pictures show, and where they go.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as pr from '../../scripts/frames/pr_screenshots.ts';
import { decodePng, encodePng, type Raster } from '../../server/frames/raster_image.ts';

type Rgb = [number, number, number];
type Join = Extract<pr.View, { kind: 'join' }>;
type Step = Extract<pr.View, { kind: 'step' }>;
const SHA = { base: 'a'.repeat(40), head: 'b'.repeat(40) }, W = 40, H = 24;
let out = '', repository = '';
beforeEach(() => { [out, repository] = ['shots', 'repository'].map(name => fs.mkdtempSync(path.join(os.tmpdir(), `pr-${name}-`))) as [string, string]; });
afterEach(() => { for (const own of [out, repository]) fs.rmSync(own, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });

function plain(rgb: Rgb, width = W, height = H): Raster {
  return { width, height, channels: 3, data: Uint8Array.from({ length: width * height * 3 }, (_, i) => rgb[i % 3] as number) };
}
const pixel = ({ data, width, channels }: Raster, x: number, y: number) => [0, 1, 2].map(i => data[(y * width + x) * channels + i]);
/** A picture in a file, and one read back from the output. */
function save(dir: string, name: string, rgb: Rgb, width?: number, height?: number): string { const file = path.join(dir, name); fs.writeFileSync(file, encodePng(plain(rgb, width, height))); return file; }
const read = (file: string) => decodePng(fs.readFileSync(path.join(out, file)));
/** The two pictures of a view, as the colour a little inside each half. */
const halves = (file: string) => { const image = read(file); return [pixel(image, 2, pr.HEADER + 2), pixel(image, W + pr.GAP + 2, pr.HEADER + 2)]; };
const compare = (views: pr.View[], capture: pr.Capture) => pr.compare({ base: 'base-ref', head: 'head-ref', views, out }, { resolve: ref => ref === 'base-ref' ? SHA.base : SHA.head, capture, print() { /* quiet */ } });
const VIEWS = pr.parseViews(['step:demo-part/1-p/prepare/3@end', 'step:alpha/F2_250/frame/2', 'join:sample/door-hinge']), HINGE = pr.parseViews(['join:sample/door-hinge@end']);

test('a view is written one way, and one that is not a view, twice there, or saved under the name of another is refused', () => {
  assert.deepEqual(VIEWS.map(({ key }) => key), ['step:demo-part/1-P/prepare/3@end', 'step:alpha/F2_250/frame/2@start', 'join:sample/door-hinge@start']);
  assert.equal(pr.viewSlug(VIEWS[0] as pr.View), 'step-demo-part-1-p-prepare-3-end');
  for (const bad of ['step:alpha/FL/frame', 'step:Alpha/FL/frame/1', 'step:alpha/FL/frame/0', 'step:alpha/FL/frame/1@middle', 'join:sample', 'shot:alpha/1', '']) assert.throws(() => pr.parseView(bad), pr.UsageError, bad);
  for (const [views, says] of [[['step:alpha/fl/frame/1', 'step:alpha/FL/frame/1@start'], /named twice/], [[], /at least one/], [['step:alpha/F2_250/frame/2', 'step:alpha/F2-250/frame/2'], /would share the file name/],
    [['join:sample/door-hinge', 'join:sample/door_hinge'], /views join:sample\/door-hinge@start and join:sample\/door_hinge@start would share the file name join-sample-door-hinge-start\.png/]] as [string[], RegExp][]) assert.throws(() => pr.parseViews(views), says);
  assert.equal(new Set(pr.parseViews(['join:sample/door-hinge', 'join:sample/door-hinge@end', 'join:sample/doorhinge']).map(pr.viewSlug)).size, 3);
});
test('a view is one picture with its before on the left and its after on the right', async () => {
  const colour = (side: string, i: number): Rgb => side === 'before' ? [200, 10 + i * 40, 0] : [0, 10 + i * 40, 200];
  const capture: pr.Capture = (side, views, dir) => Promise.resolve(new Map(views.map((view, i): [string, pr.Shot] => [view.key, { png: save(dir, `${String(i)}.png`, colour(side.label, i)) }]).reverse()));
  const index = await compare(VIEWS, capture);
  assert.deepEqual([index.format, index.base, index.head], [pr.FORMAT, { ref: 'base-ref', sha: SHA.base }, { ref: 'head-ref', sha: SHA.head }]);
  assert.deepEqual(index.views.map(({ view, file, before, after }) => [view, file, before, after]), VIEWS.map(view => { const name = `${pr.viewSlug(view)}.png`; return [view.key, name, `before/${name}`, `after/${name}`]; }));
  assert.deepEqual((JSON.parse(fs.readFileSync(path.join(out, 'index.json'), 'utf8')) as typeof index).views, index.views);
  index.views.forEach(({ file, before, after }, i) => {
    const image = read(file), own = [colour('before', i), colour('after', i)];
    assert.deepEqual([image.width, image.height, halves(file), [pixel(image, W - 1, image.height - 1), pixel(image, image.width - 1, image.height - 1)], [before, after].map(one => pixel(read(one), 0, 0))], [W * 2 + pr.GAP, H + pr.HEADER, own, own, own]);
    assert.deepEqual([pixel(image, 1, 1), pixel(image, W + pr.GAP + 1, 1)], [pr.BAND.before, pr.BAND.after]);
  });
});
test('each half says which side it is and at which commit', () => {
  const before: pr.Side = { label: 'before', ref: 'x', sha: '5c648338e623' }, after: pr.Side = { label: 'after', ref: 'y', sha: '4c2e6e70d519' }, black = (width = 400) => plain([0, 0, 0], width, 10);
  assert.deepEqual([before, after].map(pr.labelText), ['BEFORE 5C64833', 'AFTER 4C2E6E7']);
  const image = pr.sideBySide(black(), black(), [before, after]), drawn = { ...image, data: new Uint8Array(image.data.length) };
  pr.drawLabel(drawn, 0, 400, before); pr.drawLabel(drawn, 400 + pr.GAP, 400, after);
  const ink = (from: number) => Array.from({ length: 400 * pr.HEADER }, (_, i) => pixel(image, from + i % 400, Math.floor(i / 400))[0]).filter(red => red === 245).length;
  assert.ok(ink(0) > 0 && ink(400 + pr.GAP) > 0 && ink(0) !== ink(400 + pr.GAP));
  for (const x of [0, 30, 100, 200, 420, 500, 600]) for (let y = 0; y < pr.HEADER; y++) assert.deepEqual(pixel(image, x, y), pixel(drawn, x, y));
  const written = (sha: string) => { const own = plain([0, 0, 0], 400, pr.HEADER); pr.drawLabel(own, 0, 400, { ...before, sha }); return own.data.join(); };
  assert.equal(new Set(Array.from('0123456789abcdef', digit => written(digit.repeat(7)))).size, 16, 'every digit of a commit can be told from the others');
  assert.throws(() => pr.sideBySide(black(), black(401), [before, after]), /differ in size/);
  assert.throws(() => pr.sideBySide(black(), black(), [after, before]), /left image is the before/);
});
test('pictures that are missing, not asked for, or of another size are refused', async () => {
  const wrong = (label: string, change: (shots: Map<string, pr.Shot>, dir: string) => void): pr.Capture => (side, views, dir) => {
    const shots = new Map<string, pr.Shot>(views.map(({ key }, i) => [key, { png: save(dir, `${String(i)}.png`, [1, 2, 3]) }]));
    if (side.label === label) change(shots, dir);
    return Promise.resolve(shots);
  };
  await assert.rejects(compare(VIEWS, wrong('after', shots => shots.delete('join:sample/door-hinge@start'))), /after capture of head-ref does not match the views, missing join:sample\/door-hinge@start/);
  await assert.rejects(compare(VIEWS, wrong('before', shots => shots.set('step:other/1-P/prepare/1@start', { png: '' }))), /before capture of base-ref does not match the views, unexpected step:other\/1-P\/prepare\/1@start/);
  await assert.rejects(compare(VIEWS, wrong('after', (shots, dir) => shots.set(VIEWS[0]?.key ?? '', { png: save(dir, 'tall.png', [1, 2, 3], W, H + 2) }))), /differ in size/);
  await assert.rejects(compare(HINGE, (side, _, dir) => Promise.resolve(new Map([[HINGE[0]?.key ?? '', { png: save(dir, 'x.png', [1, 2, 3]), identity: 'sample ' + side.label }]]))), /shows sample before before but sample after after/);
});
test('a step is asked of the Builder, and its picture is the one of the moment', () => {
  const jobs = pr.stepJobs(VIEWS, 'http://127.0.0.1:1/', 'D', { width: 800, height: 600 }), [end, start] = VIEWS as [Step, Step];
  assert.deepEqual([jobs.length, jobs[0], jobs[1]?.end], [2, { base: 'http://127.0.0.1:1/', project: 'demo-part', code: '1-P', stage: 'prepare', steps: '3', out: path.join('D', 'steps', 'step-demo-part-1-p-prepare-3-end'), width: 800, height: 600, end: true }, false]);
  assert.deepEqual([pr.stepShotFile(end, 'O'), pr.stepShotFile(start, 'O')], [path.join('O', 'step_03_end.png'), path.join('O', 'step_02.png')]);
});
test('a join shows the same sample, build and step on both sides, in whatever order they come', async () => {
  const [view] = HINGE as [Join], seen: unknown[] = [], shown = 'sample A, configuration CODE_A, step hinge';
  const answer = (dir: string, samples: string, red = 0, code = 'CODE_') => ({ ok: true, frames: [...samples].flatMap(sample => ['start', 'middle-1', 'end'].map(moment => ({ sample, code: code + sample, step: 'hinge', moment, png: save(dir, `${sample}-${moment}.png`, sample === 'A' ? [red, 0, 0] : [0, 0, red]) }))) });
  const capture = (order: Record<string, string>): pr.Capture => (side, _, dir, pins) => { seen.push([side.label, ...pins]); return Promise.resolve(new Map([[view.key, pr.joinFrame(view, answer(dir, order[side.label] ?? '', side.label === 'before' ? 250 : 240), pins.get(view.key))]])); };
  assert.deepEqual(pr.joinRequest(view), { op: 'camera', mode: 'motion', dataset: 'sample', id: 'door-hinge' });
  const { views: [row] } = await compare(HINGE, capture({ before: 'AB', after: 'BA' }));
  assert.deepEqual([seen, row?.shows, halves(row?.file ?? '')], [[['before'], ['after', [view.key, shown]]], shown, [[250, 0, 0], [240, 0, 0]]]);
  await assert.rejects(compare(HINGE, capture({ before: 'AB', after: 'B' })), /has no end frame of sample A, configuration CODE_A, step hinge, which the before side shows/);
  assert.deepEqual([view, pr.parseView('join:sample/door-hinge') as Join].map(one => path.basename(pr.joinFrame(one, answer(out, 'AB')).png)), ['A-end.png', 'A-start.png']);
  assert.throws(() => pr.joinFrame(view, answer(out, 'A', 0, 'OTHER_'), shown), /no end frame of sample A, configuration CODE_A/);
  assert.throws(() => pr.joinFrame(view, { ok: false, problems: [{ code: 'NO_RENDER_STEP' }] }), /refused.*NO_RENDER_STEP/);
  assert.throws(() => pr.joinFrame(view, { ok: true, frames: [] }), /no end frame/);
});
test('each side is taken from its own commit, in a folder that is gone afterwards', async () => {
  const git = (...args: string[]) => pr.git(repository, args), views = VIEWS.slice(0, 2);
  git('init', '-q');
  const [base, head] = ([[210, 30, 30], [30, 30, 210]] as Rgb[]).map(rgb => {
    fs.writeFileSync(path.join(repository, 'colour.json'), JSON.stringify(rgb));
    git('add', 'colour.json'); git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', 'colour');
    return git('rev-parse', 'HEAD');
  });
  const checkout: pr.CheckoutCapture = (from, asked, dir) => { const [r, g, b] = JSON.parse(fs.readFileSync(path.join(from, 'colour.json'), 'utf8')) as Rgb; return Promise.resolve(new Map(asked.map(({ key }, i) => [key, { png: save(dir, `${String(i)}.png`, [r, g + i * 20, b]) }]))); };
  const index = await pr.compare({ base: 'HEAD~1', head: 'HEAD', views, out }, { resolve: ref => pr.resolveRef(ref, repository), capture: pr.worktreeCapture({ width: W, height: H }, { root: repository, checkout }), print() { /* quiet */ } });
  assert.deepEqual([index.base, index.head, index.views.map(({ file }) => halves(file))], [{ ref: 'HEAD~1', sha: base }, { ref: 'HEAD', sha: head }, [0, 20].map(more => [[210, 30 + more, 30], [30, 30 + more, 210]])]);
  assert.equal(git('worktree', 'list').split('\n').length, 1);
  assert.deepEqual(pr.checkoutEnv({ PATH: 'p', MONOLITH_STUDIO_ROOT: 'r', JOINS_STORE_DIR: 's', JOINS_SEQUENCE_DIR: 'q', MONOLITH_STUDIO_EXTENSIONS: 'e', SOLIDCRAFT_CLI: 'c' }), { PATH: 'p', SOLIDCRAFT_CLI: 'c' }, 'and without what points at the calling folder');
});
test('the pictures go to a branch of their own and are shown from its commit', () => {
  const root = (env: Record<string, string>) => pr.outputRoot(env), temp = path.join(os.tmpdir(), 'monolith-studio', 'pr-screenshots'), sha = 'c'.repeat(40), file = 'docs/screenshots/a-b/x.png';
  assert.deepEqual([root({ STUDIO_RENDER_DIR: out }), root({}), root({ STUDIO_RENDER_DIR: '  ' })], [path.join(out, 'pr-screenshots'), temp, temp]);
  assert.deepEqual([pr.shotsBranch('feat/shots'), pr.shotsBranch('refs/heads/fix/side')], ['docs/screenshots/feat/shots', 'docs/screenshots/fix/side']);
  assert.throws(() => pr.shotsBranch('docs/screenshots/feat/x'), /already a screenshots branch/);
  assert.throws(() => pr.shotsBranch('Feat/Upper'), /not a pull-request branch/);
  assert.deepEqual(['https://github.com/Owner/Repo.git', 'git@github.com:Owner/Repo.git'].map(pr.githubRepo), ['Owner/Repo', 'Owner/Repo']);
  assert.throws(() => pr.githubRepo('https://example.com/a/b.git'), /not a GitHub remote/);
  assert.equal(pr.imageUrl('Owner/Repo', sha, file), `https://github.com/Owner/Repo/blob/${sha}/${file}?raw=true`);
  const text = pr.screenshotsMarkdown({ base: { ref: 'origin/main', sha: SHA.base }, head: { ref: 'HEAD', sha: SHA.head }, views: [{ view: 'step:g/FL/frame/1@start', file: 'x.png' }] }, 'Owner/Repo', sha, 'docs/screenshots/a-b');
  assert.match(text, /^Before `aaaaaaa` \(origin\/main\), after `bbbbbbb` \(HEAD\)\./);
  assert.ok(text.includes(`![step:g/FL/frame/1@start](${pr.imageUrl('Owner/Repo', sha, file)})`));
});
test('the command takes its flags with a space or an equals sign', () => {
  const { base, head, view, width, height, keep_worktrees, trailer } = pr.parseFlags(['--base', 'origin/main', '--head=HEAD', '--view', 'step:g/FL/f/1', '--view=join:p/j', '--width', '800', '--keep-worktrees', '--trailer', 'A: b']).values;
  assert.deepEqual([base, head, view, width, height, keep_worktrees, trailer], ['origin/main', 'HEAD', ['step:g/FL/f/1', 'join:p/j'], 800, pr.DEFAULT_SIZE.height, true, ['A: b']]);
  for (const bad of [['--width', 'wide'], ['--bogus'], ['--base']]) assert.throws(() => pr.parseFlags(bad), pr.UsageError);
});

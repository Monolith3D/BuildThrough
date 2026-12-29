import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { after, test } from 'node:test';
import { renderSamples } from '../../server/joins/render.ts';
import { cameraCells } from '../../server/joins/camera_data.ts';
import { authoredGizmoView, gizmoView, gizmoViewName, groundViews, viewLevel } from '../../core/gizmo-views.ts';
import * as render from '../../server/joins/render.ts';
import type { Project, Sample } from '../../server/joins/project.ts';

const root = path.resolve(import.meta.dirname, '../..');
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-render-test-'));
process.env['JOINS_STORE_DIR'] = store;
// The project revision high-water marks of this test, never the machine's (store.ts revisionMarkDir).
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(store, 'project-revisions');
const { handle, OPS } = await import('../../server/joins/api.ts');
after(() => fs.rmSync(store, { recursive: true, force: true }));

test('default render folders are unique, temporary and removed after use or shutdown', async () => {
  const saved = process.env['STUDIO_RENDER_DIR'];
  delete process.env['STUDIO_RENDER_DIR'];
  try {
    const first = render.renderDirectory('enclosure', 'test');
    const second = render.renderDirectory('enclosure', 'test');
    assert.notEqual(first, second);
    assert.ok(first.startsWith(os.tmpdir() + path.sep), first);
    fs.writeFileSync(path.join(first, 'frame.png'), 'picture');
    render.discardRenderOutput(first);
    assert.equal(fs.existsSync(first), false);
    assert.equal(fs.existsSync(second), true, 'another capture is untouched');
    await render.closeRender();
    assert.equal(fs.existsSync(second), false);
  } finally {
    await render.closeRender();
    if (saved === undefined) delete process.env['STUDIO_RENDER_DIR']; else process.env['STUDIO_RENDER_DIR'] = saved;
  }
});

test('pruneRenderRoot removes expired temp shot folders while keeping fresh and active ones', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-render-ttl-'));
  try {
    const stale = path.join(tmp, 'enclosure-old-1'), active = path.join(tmp, 'enclosure-active-2'), fresh = path.join(tmp, 'enclosure-fresh-3');
    for (const dir of [stale, active, fresh]) fs.mkdirSync(dir);
    const now = Date.now(), oldTime = new Date(now - render.RENDER_TTL_MS - 60_000);
    fs.utimesSync(stale, oldTime, oldTime);
    fs.utimesSync(active, oldTime, oldTime);
    const removed = render.pruneRenderRoot(tmp, render.RENDER_TTL_MS, new Set([active]), now);
    assert.deepEqual(removed, [stale]);
    assert.equal(fs.existsSync(stale), false);
    assert.equal(fs.existsSync(active), true, 'active session folder is kept');
    assert.equal(fs.existsSync(fresh), true, 'recent folder within TTL is kept');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('an explicit render folder retains its existing layout and caller-owned output', async () => {
  const saved = process.env['STUDIO_RENDER_DIR'];
  const chosen = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-render-override-'));
  process.env['STUDIO_RENDER_DIR'] = `  ${chosen}  `;
  try {
    const directory = render.renderDirectory('enclosure', 'test');
    assert.equal(directory, path.join(chosen, 'enclosure', 'test'));
    const picture = path.join(directory, 'frame.png');
    fs.writeFileSync(picture, 'picture');
    render.discardRenderOutput(directory);
    await render.closeRender();
    assert.equal(fs.readFileSync(picture, 'utf8'), 'picture');
  } finally {
    fs.rmSync(chosen, { recursive: true, force: true });
    if (saved === undefined) delete process.env['STUDIO_RENDER_DIR']; else process.env['STUDIO_RENDER_DIR'] = saved;
  }
});

test('the brief response leaves the authoring loop to AUTHORING.md, one batch per chapter', async () => {
  const answer = await handle({ op: 'brief', dataset: 'enclosure', join: { id: 'frame', verb: 'reference', parts: [{ name: '*_back_sheet' }] } });
  assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.match(String(answer['authoringLoop']), /AUTHORING\.md.*one batch.*look/);
  assert.doesNotMatch(String(answer['authoringLoop']), /then move on|only when the maintainer asks/);
});

test('CLI help names the single camera owner and where render files go, with no rule against reading pictures', () => {
  const help = spawnSync(process.execPath, ['scripts/joins.ts', '--help'], { cwd: root, encoding: 'utf8' });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stderr, /AUTHORING\.md owns the authoring loop.*"camera".*START and END/);
  assert.match(help.stderr, /joins_camera.*mode:"data".*mode:"shots".*mode:"appearance".*mode:"motion"/);
  assert.doesNotMatch(help.stderr, /only when the maintainer asks/);
  assert.match(help.stderr, /OS temp.*removed on exit/);
  assert.match(help.stderr, /--projects <project-folder> \(repeatable\)/);
});

test('a look shot counts only when the page played the compiled bytes: a static fallback or another revision is a finding', async () => {
  const expected = { sequenceSha256: 'a'.repeat(64), graphRev: 1717 }, where = { join: 'fan', sample: 'A 250x250x250', step: 'js_fan' };
  assert.equal(render.staleShots(expected, { sourceHash: 'a'.repeat(64), staticFallback: false, rev: 1717 }, where), null);
  const fallback = render.staleShots(expected, { sourceHash: 'b'.repeat(64), staticFallback: true, rev: 1715 }, where);
  assert.equal(fallback?.code, 'STALE_SHOTS');
  assert.deepEqual([fallback?.['measured'], fallback?.['expected']], [{ sourceHash: 'b'.repeat(64), rev: 1715, staticFallback: true }, expected]);
  assert.match(String(fallback?.message), /static fallback.*revision 1715.*revision 1717/);
  assert.equal(render.staleShots(expected, null, where)?.code, 'STALE_SHOTS', 'a page with no identity is not the compiled guide');
  assert.equal(render.staleShots(expected, { sourceHash: 'a'.repeat(64), staticFallback: true }, where)?.code, 'STALE_SHOTS');
  // The page read names modules and exports the Builder has.
  for (const [file, name] of [['core/state-guide.js', 'GUIDE_STATE'], ['core/data-transport.js', 'jsonSourceHash']] as const) {
    assert.ok(render.LOADED_SEQUENCE_JS.includes(`./${file}`), file);
    assert.ok(name in (await import(pathToFileURL(path.join(root, file)).href) as object), name);
  }
});

test('MCP embeds pictures before deleting default files while the server stays open', { timeout: 15000 }, async t => {
  const adapter = pathToFileURL(path.join(root, 'server', 'joins', 'render.ts')).href;
  const fakeApi = `import fs from 'node:fs';
    import { renderDirectory } from ${JSON.stringify(adapter)};
    export const OPS = { read: ['camera'], write: [] }, WRITE_OPS = new Set();
    export async function handle() {
      const directory = renderDirectory('enclosure', 'test');
      const png = directory + '/frame.png';
      fs.writeFileSync(png, 'test image bytes');
      return { ok: true, directory, frames: [{ png }] };
    }`;
  const loader = path.join(store, 'mcp-render-hook.mjs');
  fs.writeFileSync(loader, `import { registerHooks } from 'node:module';
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === '../server/joins/api.ts') return { url: ${JSON.stringify('data:text/javascript,' + encodeURIComponent(fakeApi))}, shortCircuit: true };
      return next(specifier, context);
    } });`);
  const child = spawn(process.execPath, ['--import', loader, 'scripts/joins_mcp.ts'], {
    cwd: root, env: { ...process.env, STUDIO_RENDER_DIR: '' }, stdio: ['pipe', 'pipe', 'pipe'],
  });
  t.after(() => { child.kill(); fs.rmSync(loader, { force: true }); });
  const exited = once(child, 'exit');
  let output = '', errors = '';
  child.stderr.setEncoding('utf8').on('data', (data: string) => { errors += data; });
  type Reply = { id: number; result: { isError: boolean; content: { data?: string; text?: string }[] } };
  const replies = new Promise<Reply[]>((resolve, reject) => {
    child.on('error', reject);
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      output += data;
      const lines = output.split('\n').slice(0, -1);
      if (lines.length >= 2) resolve(lines.map(line => JSON.parse(line) as Reply));
    });
    child.on('exit', code => { reject(new Error(`MCP exited ${code}: ${errors}`)); });
  });
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'joins_camera', arguments: { mode: 'motion' } } }) + '\n');
  // A later reply proves the render request's finally block has completed.
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }) + '\n');
  const [picture, ping] = await replies;
  assert.equal(ping?.id, 2);
  assert.equal(picture?.result.isError, false);
  assert.equal(picture?.result.content[1]?.data, Buffer.from('test image bytes').toString('base64'));
  const answer = JSON.parse(String(picture?.result.content[0]?.text)) as { directory: string };
  assert.equal(fs.existsSync(answer.directory), false);
  child.stdin.end();
  assert.equal((await exited)[0], 0, errors);
});

test('camera is the single read owner and invalid modes or missing joins are refused before starting a browser', async () => {
  assert.ok(OPS.read.includes('camera'));
  for (const retired of ['render', 'frame', 'camera-data', 'look']) assert.equal(OPS.read.includes(retired), false);
  const badMode = await handle({ op: 'camera', dataset: 'enclosure', mode: 'bogus', id: 'frame' });
  assert.equal(badMode.ok, false);
  assert.match(JSON.stringify(badMode), /BAD_SHAPE/);
  for (const req of [{ op: 'camera', mode: 'motion', id: '../outside' }, { op: 'camera', mode: 'data', id: '../outside' }]) {
    const answer = await handle({ ...req, dataset: 'enclosure' });
    assert.equal(answer.ok, false);
    assert.match(JSON.stringify(answer), /UNKNOWN_JOIN/);
  }
  assert.deepEqual(fs.readdirSync(store), []);
});

test('only the family reference samples are rendered, regardless of other stored sizes', () => {
  const reference = { label: 'FL 250', family: 'FL' } as Sample;
  const otherFamily = { label: 'FI 250', family: 'FI' } as Sample;
  const otherSize = { label: 'FL 350', family: 'FL' } as Sample;
  const project = { samples: [reference, otherSize, otherFamily], checkSamples: new Map([['FL', reference], ['FI', otherFamily]]) } as unknown as Project;
  const steps = [{ key: 'step', join: 'join', kind: 'taught' as const, stage: 'stage', title: 'Step', beats: 1, families: ['FL'], samples: [reference.label, otherSize.label] }];
  assert.deepEqual(renderSamples(project, steps), [reference]);
});

test('a render draws one configuration unless config names others or all, and a frame read keeps every one', () => {
  const builds = ['A', 'B', 'C'].map(family => ({ label: `${family} 250`, family }) as Sample);
  const labels = (scope: { samples: Sample[]; notShot: Sample[] }) => [scope.samples.map(s => s.label), scope.notShot.map(s => s.label)];
  assert.deepEqual(labels(render.renderScope('j', builds, 'render')), [['A 250'], ['B 250', 'C 250']], 'one picture costs one build');
  assert.deepEqual(labels(render.renderScope('j', builds, 'render', [{ label: 'C 300', family: 'C' } as Sample])), [['C 250'], ['A 250', 'B 250']], 'a named configuration is shot at its family reference size');
  assert.deepEqual(labels(render.renderScope('j', builds, 'render', 'all')), [['A 250', 'B 250', 'C 250'], []]);
  assert.deepEqual(labels(render.renderScope('j', builds, 'frame')), [['A 250', 'B 250', 'C 250'], []], 'the frame verdict reads every configuration');
  assert.throws(() => render.renderScope('j', builds, 'render', [{ label: 'D 250', family: 'D' } as Sample]), /NO_RENDER_SAMPLE|no step of j plays at D 250/);
});

test('camera-data offers each ground its corner and edge cells and the face cells on the YZ plane, every one a gizmo view set-camera takes', () => {
  for (const face of ['BOTTOM', 'RIGHT', 'LEFT', 'FRONT', 'BACK', 'TOP'] as const) {
    const cells = cameraCells(face);
    // The 8 corner and 12 edge cells, and the FRONT, BACK, TOP and BOTTOM face cells, in order by name.
    assert.equal(cells.length, 24, face);
    assert.deepEqual(cells.map(([name]) => name), cells.map(([name]) => name).sort());
    for (const [name, q] of cells) {
      assert.match(name, new RegExp(`^GROUND\\(${face}\\):[A-Z]+(\\+[A-Z]+){0,2}$`));
      assert.deepEqual(gizmoView(name), q);
      assert.ok(viewLevel(q, face).level, `${name} keeps its work standing`);
      assert.deepEqual(authoredGizmoView(name), { view: name }, `${face} ${name}`);
      assert.ok('view' in authoredGizmoView({ r: q }), `${face} ${name}: its quaternion is a gizmo view`);
    }
    for (const side of ['LEFT', 'RIGHT']) assert.ok(!cells.some(([name]) => name === `GROUND(${face}):${side}`), `${face}: no face cell off the YZ plane`);
    // No tip, spin or roll variants.
    const offered = new Set(cells.map(([, q]) => q.join(',')));
    assert.ok(groundViews(face).filter(name => / (tip|spin)-/.test(name)).some(name => !offered.has((gizmoView(name) ?? []).join(','))), `${face} has turned views left out`);
  }
  // The level edge view a person clicks for work resting on its right face is the gizmo's FRONT+TOP@R90.
  const right = new Map(cameraCells('RIGHT'));
  assert.equal(gizmoViewName(right.get('GROUND(RIGHT):FRONT+TOP') as number[]), 'FRONT+TOP@R90');
});

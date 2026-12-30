import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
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

test('default render folders are unique, and a finished picture outlives the process that drew it', async () => {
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
    assert.equal(fs.existsSync(second), true, 'the caller still reads it');
    fs.rmSync(second, { recursive: true, force: true });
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

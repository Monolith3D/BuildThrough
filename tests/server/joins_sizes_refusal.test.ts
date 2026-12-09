// A compiler error at an offered size refuses adoption and sequence replacement and changes no output
// (server/joins/sizes.ts). Set up in joins_sizes.support.ts. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_sizes_refusal.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scenario, loadProject, readGraph, buildModel, compileGraph, sizePlayback, write, why, add } from './joins_sizes.support.ts';

test('offered-size compiler errors refuse adoption and sequence replacement without changing outputs', async () => {
  const dir = scenario('size-refusal');
  await add({ id: 'horizontal', chapter: 'Prepare', base: { part: { name: '*mm_cross_rail_x8' } }, inputs: [{ part: { name: 'latch_pin_x60', in: '*Cross_Rail_Unit*' }, how: { kind: 'place', dir: 'part:+z', distance: 20 } }] });
  await add({ id: 'install_horizontal', chapter: 'Assemble', base: { result: 'rest' }, inputs: [{ result: 'horizontal', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const project = await loadProject('enclosure');
  const graph = readGraph('enclosure');
  const model = buildModel(project, graph);
  const focus = [...new Set(model.samples.map(sm => {
    const origin = sm.states.get('js_horizontal')?.played?.origin[0];
    assert.ok(origin, `${sm.sample.label}: a taught reference instance`);
    return origin;
  }))];
  const focused = await write({ op: 'set-camera', id: 'horizontal', camera: { reason: 'The view this test fixes', view: 'HOME', focus: [{ part: { occ: focus } }] } });
  assert.equal(focused.ok, true, why(focused));
  const focusedGraph = readGraph('enclosure');
  const { writeOutput, storePaths } = await import('../../server/joins/store.ts');
  const paths = storePaths('enclosure');
  assert.deepEqual(compileGraph(buildModel(project, focusedGraph)).errors, [], 'stored configurations compile');
  const playback = await sizePlayback(project, focusedGraph);
  assert.ok(playback);
  const problems = Object.entries(playback.families).flatMap(([family, row]) => row.problems.map(message => ({ family, message })));
  // At this size the horizontals make a second identity class: its step has no authored title (its focus is its own,
  // the authored one being the join's first head's).
  assert.ok(problems.some(p => /250x300x250.*TITLE_MISSING horizontal/.test(p.message)), JSON.stringify(problems));
  const output = path.join(dir, 'written');
  fs.mkdirSync(output, { recursive: true });
  const files = [paths.report, paths.sequence, path.join(output, 'enclosure.json'), path.join(output, 'enclosure.size_playback.json')];
  for (const file of files) writeOutput(file, { existing: file === files[0] ? 'report' : 'sequence' });
  const before = files.map(file => fs.readFileSync(file));
  const authority = path.join(paths.dir, 'authority.json');
  const authorityBefore = fs.existsSync(authority) ? fs.readFileSync(authority) : null;
  const refused = await write({ op: 'compile', sizes: true });
  assert.equal(refused.ok, false, why(refused));
  assert.deepEqual(refused.problems, problems.map(p => ({ code: 'SIZE_COMPILE_FAILED', message: `${p.family}: ${p.message}` })));
  files.forEach((file, i) => assert.deepEqual(fs.readFileSync(file), before[i], `compile sizes: ${file}`));
  assert.deepEqual(fs.existsSync(authority) ? fs.readFileSync(authority) : null, authorityBefore);
  const built = await write({ op: 'build' }) as unknown as { ok: boolean; sizes?: { families?: Record<string, { problems?: string[] }> } };
  assert.equal(built.ok, true, why(built as never));
  const reported = Object.entries(built.sizes?.families ?? {}).flatMap(([family, row]) => (row.problems ?? []).map(message => ({ family, message })));
  assert.deepEqual(reported, problems, 'build reports size compile problems non-blocking');
});

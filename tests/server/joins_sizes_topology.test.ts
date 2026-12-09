// A guide whose topology changes at an offered size refuses adoption and sequence replacement even when every class
// is titled (server/joins/sizes.ts). Set up in joins_sizes.support.ts. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_sizes_topology.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scenario, loadProject, readGraph, buildModel, compileGraph, sizePlayback, write, why, add } from './joins_sizes.support.ts';

test('derived guide topology changes refuse adoption and sequence replacement even when every class is titled', async () => {
  const dir = scenario('topology-refusal');
  await add({ id: 'horizontal', chapter: 'Prepare', base: { part: { name: '*mm_cross_rail_x8' } }, inputs: [{ part: { name: 'latch_pin_x60', in: '*Cross_Rail_Unit*' }, how: { kind: 'place', dir: 'part:+z', distance: 20 } }] });
  await add({ id: 'install_horizontal', chapter: 'Assemble', base: { result: 'rest' }, inputs: [{ result: 'horizontal', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const project = await loadProject('enclosure');
  // Title every class through the same validation as authoring, so missing text cannot hide the topology defect.
  const titled = await write({ op: 'set-text', id: 'horizontal', title: 'Fit the first clip', heads: ['Fit the next clip'], classes: ['Fit the other kind of clip'], copies: 'Prepare the other horizontals' });
  assert.equal(titled.ok, true, why(titled));
  const focusedGraph = readGraph('enclosure');
  const { writeOutput, storePaths } = await import('../../server/joins/store.ts');
  const paths = storePaths('enclosure');
  assert.deepEqual(compileGraph(buildModel(project, focusedGraph)).errors, [], 'stored configurations compile');
  const playback = await sizePlayback(project, focusedGraph);
  assert.ok(playback);
  const problems = Object.entries(playback.families).flatMap(([family, row]) => row.problems.map(message => ({ family, message })));
  assert.ok(problems.some(p => /GUIDE_TOPOLOGY_CHANGED/.test(p.message)), JSON.stringify(problems));
  assert.equal(problems.some(p => /TITLE_MISSING/.test(p.message)), false, JSON.stringify(problems));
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
  assert.deepEqual(reported, problems, 'build reports topology size problems non-blocking');
});

// Every offered size played from the one compiled sequence (server/joins/sizes.ts, core/size-recipe.ts): the
// size playback the write-sequence writes, which at every offered size is what the compiler itself plays there.
// The refusals are in joins_sizes_refusal.test.ts and joins_sizes_topology.test.ts. No SolidCraft is started.
//
// Run from the repository root (after the browser build): node tests/server/joins_sizes.test.ts
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { scenario, rev, isCheckedSample, loadProject, sameSample, readGraph, buildModel, compileGraph, readSizeRecipe, recipeSample, referenceSample, sizePlayback, core, write, why, add, type Json } from './joins_sizes.support.ts';

for (const chaptered of [true, false]) test(`size playback matches the compiler at every offered size ${chaptered ? 'with' : 'without'} chapters, adoption writes both`, async () => {
  const dir = scenario(chaptered ? 'playback' : 'playback-unchaptered');
  // Corners prepared on the bench (four instances of one join: the first taught, the rest its copies), arriving into
  // the rear panel, which is fitted to the frame.
  await add({ id: 'frame', verb: 'reference', chapter: chaptered ? 'Fit' : undefined, parts: [{ name: 'HFSB5-2020-*', in: '*_Frame' }] });
  await add({ id: 'prep_rear', chapter: chaptered ? 'Prepare' : undefined, base: { part: { name: '[a]_gusset_x12', in: '*_Back' } }, inputs: [{ part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true }] });
  await add({ id: 'rear', chapter: chaptered ? 'Assemble' : undefined, base: { part: { name: '*_back_sheet' } }, inputs: [{ result: 'prep_rear', how: { kind: 'place', dir: '-y', distance: 100 } }] });
  await add({ id: 'fit_rear', chapter: chaptered ? 'Fit' : undefined, base: { result: 'frame' }, inputs: [{ result: 'rear', how: { kind: 'place', dir: '+y', distance: 100 } }] });
  const project = await loadProject('enclosure');
  const graph = readGraph('enclosure');
  const writtenStages = new Map(compileGraph(buildModel(project, graph)).steps.map(s => [s.key, s.stage]));
  const doc = await sizePlayback(project, graph, { offGrid: [{ build_x: 332, build_y: 332, build_z: 332 }] });
  assert.ok(doc, 'the enclosure has a size recipe');
  assert.deepEqual(core['sizePlaybackProblems'](doc), [], 'the Builder reads it');
  assert.deepEqual(Object.keys(doc.families), ['FL', 'FI']);
  const recipe = await readSizeRecipe(project);
  assert.ok(recipe);
  for (const [family, fam] of Object.entries(doc.families)) {
    assert.deepEqual(fam.problems, [], `${family}: the compiler plays every size`);
    assert.ok([...Object.keys(fam.poses), ...Object.keys(fam.pivots)].every(id => [...writtenStages.values()].includes(id)), `${family}: tables name stages of the written guide`);
    // Built at their seats, the parts carry no bench spot to move with the size: the parametric scene re-seats them.
    assert.ok(Array.isArray(fam.moves), `${family}: the moves the size makes, none of them a bench spot`);
    assert.ok(fam.offGridMm < 0.5, `${family}: between offered sizes the interpolation is ${fam.offGridMm} mm from the compiler`);
    // At an offered size, the reference's points plus their moves are the compiler's own, everywhere.
    const ref = referenceSample(project, recipe, family);
    assert.ok(ref);
    const size = { build_x: 600, build_y: 400, build_z: 300 };
    const at = await recipeSample(project, recipe, family, size);
    // Made again from the recipe at the reference's own size, a sample is the reference's configuration. Another size is not.
    const again = await recipeSample(project, recipe, family, Object.fromEntries(Object.keys(size).map(k => [k, Number(ref.params[k])])));
    assert.deepEqual([again !== ref, sameSample(again, ref), isCheckedSample(project, again), sameSample(at, ref)], [true, true, isCheckedSample(project, ref), false]);
    const seqOf = (samples: any[], play: any): Json => {
      const model = buildModel(project, graph, samples);
      return compileGraph({ ...model, samples: [model.samples.find(m => m.sample === play) as never] }).doc['seq'] as Json;
    };
    const base = seqOf([ref], ref), there = seqOf([ref, at], at);
    const moves = core['sizeMovesAt'](fam, size) as number[][];
    let checked = 0;
    const stageIds = base['stageOrder'] as string[];
    // Unchaptered stages are named by sample-wide labels, which another size may rename: stages pair by their order.
    for (const [stageId, stage] of Object.entries(base['stageTimelines'] as Record<string, Json>)) {
      const otherStage = (there['stageOrder'] as string[])[stageIds.indexOf(stageId)];
      assert.ok(otherStage);
      const other = there['stageTimelines'][otherStage];
      const row = (base['steps'] as Json[]).find(s => s['stageId'] === stageId);
      const tableStage = writtenStages.get(String(row?.['key'])) ?? stageId;
      for (const [target, v] of Object.entries(stage['initial']['pose'] as Record<string, number[]>)) {
        const m = fam.poses[tableStage]?.[target];
        const want = other['initial']['pose'][target] as number[];
        v.forEach((x, i) => assert.ok(Math.abs(x + (m === undefined ? 0 : moves[m]![i]!) - want[i]!) < 1e-3, `${stageId} ${target}`));
        checked++;
      }
      (stage['segments'] as Json[]).forEach((segment, s) => {
        const tracks = new Map((other['segments'][s]['tracks'] as Json[]).map(t => [t['id'], t]));
        for (const t of segment['tracks'] as Json[]) {
          if (t['channel'] !== 'translation') continue;
          for (const end of ['from', 'to'] as const) {
            const m = fam.tracks[t['id']]?.[end];
            const want = tracks.get(t['id'])?.[end] as number[];
            (t[end] as number[]).forEach((x, i) => assert.ok(Math.abs(x + (m === undefined ? 0 : moves[m]![i]!) - want[i]!) < 1e-3, `${t['id']} ${end}`));
            checked++;
          }
        }
      });
    }
    assert.ok(checked > 10, `${family}: ${checked} points compared`);
  }
  // Nothing is served yet, so adoption compares nothing: it writes the guide and how it plays at every size.
  const adopted = await write({ op: 'build' });
  assert.equal(adopted.ok, true, why(adopted));
  assert.equal(doc.graphRev, rev);
  assert.equal(fs.existsSync(path.join(dir, 'written', 'enclosure.size_playback.json')), true);
  assert.equal(fs.existsSync(path.join(dir, 'written', 'enclosure.json')), true);
});

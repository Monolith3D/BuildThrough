import { at, got, must } from '../../server/checked.ts';
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { testing } from '../../server/joins/geometry.ts';
import type { Graph } from '../../server/joins/model.ts';

const graph = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, 'fixtures/joins_clip_route.json'), 'utf8')) as Graph;
const join = 'p2_flap_rail_a_first_latches';
test('R1: the latch pin permits measured snap overlap within its declared bound, never deeper pass-through', async () => {
  const project = await loadProject('enclosure'), model = buildModel(project, graph);
  const sm = must(model.samples.find(s => s.sample === project.checkSamples.get(s.sample.family) && s.sample.params['family'] === 'FL'), 'sm');
  assert.ok(sm);
  const solids = new Map([...sm.sample.occIds].map(id => [id, [{ hash: id, box: must(sm.sample.seat(id), 'the answer of seat').box, world: must(sm.sample.seat(id), 'the answer of seat').world }]]));
  const op = at(got(sm.operations, join), 0);
  const spec = testing.specOf(project, { key: 'fixture', solids, missing: new Map() }, op);
  const horizontal = must([...sm.sample.occIds].find(id => got(project.occ, id).name === '250mm_flap_rail_a_x2'), 'horizontal');
  assert.ok(horizontal);
  assert.ok(op.movers.every(m => spec.deflects(m, horizontal)));
  const clip=at(op.movers, 0);
  assert.equal(must(spec.deflectionMaxMm, 'deflectionMaxMm')(clip,horizontal),1.6);
  // A depth just within the declared 1.6 mm bound and one just beyond it exercise the real declaration adapter, preserving
  // the refusal of pass-through rather than waiving this entire pair.
  for(const depth of [1.49190,1.61]) {
    const bounded={...spec,movers:[clip],present:[horizontal],displaced:new Map(),hinge:null,
      phases:[{kind:'line' as const,from:{offset:[0,0,0] as [number,number,number],angle:0},to:{offset:[-25,0,0] as [number,number,number],angle:0},permits:{seat:true,deflection:true,thread:false},label:'approach',weight:1}],
      box:(id:string)=>id===clip?{min:[-20+depth,0,0] as [number,number,number],max:[depth,20,20] as [number,number,number]}:{min:[0,0,0] as [number,number,number],max:[20,20,20] as [number,number,number]},end:undefined};
    const answer=await testing.sweepWith(bounded as Omit<typeof bounded,'end'>,{   // end:undefined above clears the spread end, which the spec type models as absent
      measure:async()=>new Map([[`${clip}|${horizontal}`,0]]),
      depth:async(poses)=>new Map([[`${clip}|${horizontal}`,Math.max(0,depth+got(poses, clip).offset[0])]])
    });
    if(depth<1.6) {
      assert.equal(answer.status,'clear',JSON.stringify(answer));
      assert.deepEqual(answer.deflection,[[clip,horizontal]]);
    } else {
      assert.equal(answer.status,'collision',JSON.stringify(answer));
      assert.match(must(at(answer.findings, 0).reason, 'reason'),/exceeding declared deflection.*1.61 mm.*1.6 mm/);
      assert.deepEqual(answer.deflection,[]);
    }
  }
  assert.ok(op.phases.some(p => p.kind === 'line'), 'the authored arrival route remains a straight insertion');
});

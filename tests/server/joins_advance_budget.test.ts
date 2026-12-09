import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testing } from '../../server/joins/geometry.ts';
import type { AdvanceEvent, Probe, SweepSpec } from '../../server/joins/geometry.ts';
import type { Box, Vec3 } from '../../server/joins/vec.ts';

function fixture(collision: boolean, progressing = false) {
  const moving: Box = {min:[9.9,9.9,-0.1],max:[10.1,10.1,0.1]};
  const centre: Vec3 = collision ? [0,0,0] : [5,-5,0];
  const fixed: Box = {min:[centre[0]-0.3,centre[1]-0.3,-0.3],max:[centre[0]+0.3,centre[1]+0.3,0.3]};
  const spec: SweepSpec = {movers:['body'],present:['obstacle'],displaced:new Map(),hinge:null,
    phases:[{kind:'line',from:{offset:[-20,-20,0],angle:0},to:{offset:[0,0,0],angle:0},permits:{seat:false,thread:false,deflection:false},label:'diagonal entry',weight:1}],
    box:id=>id==='body'?moving:fixed,turnsInto:new Set(),deflects:()=>false};
  const stats={advances:0,measurements:0,handedBack:[] as unknown[]};
  const probe: Probe = {
    measure:async(poses)=>{
      stats.measurements++;
      const pose=poses.get('body');assert.ok(pose);
      const a=testing.poseBox(moving,null,pose);
      const gap=Math.hypot(...[0,1,2].map(k=>Math.max(0,(fixed.min[k]??0)-(a.max[k]??0),(a.min[k]??0)-(fixed.max[k]??0))));
      return new Map([['body|obstacle',gap]]);
    },
    advance:async(_from,_to,pairs,starts,continues)=>{
      if(++stats.advances>128)throw Error('Bounds keep pausing at the same point without asking the exact probe');
      stats.handedBack.push(...continues);
      return {calls:0,events:new Map(pairs.map((pair,i):[string,AdvanceEvent]=>{
        const start=starts[i]??0;
        if(progressing)return [pair.join('|'),start>=0.75?{kind:'apart' as const,at:1}:{kind:'paused' as const,at:start+0.25}];
        // A pause with no progress it can show, then the bounds decide: apart, or undecided where the obstacle is.
        return [pair.join('|'),stats.advances%2?{kind:'paused' as const,at:start,continuation:{after:stats.advances}}:collision?{kind:'undecided' as const,at:start}:{kind:'apart' as const,at:1}];
      }))};
    },
  };
  return {spec,probe,stats};
}
for(const collision of [false,true])test(`a pause is asked again, and only what the bounds leave undecided is measured: ${collision?'collision':'clear route'}`,async()=>{
  const {spec,probe,stats}=fixture(collision);
  const answer=await testing.sweepWith(spec,probe);
  assert.equal(answer.status,collision?'collision':'clear',JSON.stringify(answer));
  if(collision)assert.ok(stats.measurements>0&&stats.advances<=128&&answer.findings.length>0);
  else assert.deepEqual([stats.measurements,stats.advances,stats.handedBack],[0,2,[null,{after:1}]],'the pause goes on with its continuation and needs no exact distance');
});
test('bounds that make positive progress keep their existing conservative path',async()=>{
  const {spec,probe,stats}=fixture(false,true);
  assert.equal((await testing.sweepWith(spec,probe)).status,'clear');
  assert.ok(stats.advances>0&&stats.advances<=4);
});

test('the native advancement clears a long solid past a plate in one swept bound, meets a contact, and goes on after a pause', t=>{
  const python=process.env['JOINS_OCCT_PYTHON']??process.env['STUDIO_NATIVE_OCCT_PYTHON'];
  if(!python||!fs.existsSync(python)){t.skip('needs the configured OCCT Python for the native advancement');return;}
  const result=spawnSync(python,['-I','-B',fileURLToPath(new URL('./joins_advance_budget_check.py',import.meta.url))],{encoding:'utf8',timeout:120000});
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

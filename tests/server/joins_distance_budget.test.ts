import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testing } from '../../server/joins/geometry.ts';
import type { Probe, SweepSpec } from '../../server/joins/geometry.ts';

for(const collision of [false,true])test(`unfinished bounds still establish an exact ${collision?'collision':'clear route'}`,async()=>{
  const moving={min:[9.9,9.9,-0.1] as [number,number,number],max:[10.1,10.1,0.1] as [number,number,number]};
  const c:[number,number,number]=collision?[0,0,0]:[5,-5,0];
  const fixed={min:[c[0]-0.3,c[1]-0.3,-0.3] as [number,number,number],max:[c[0]+0.3,c[1]+0.3,0.3] as [number,number,number]};
  const spec:SweepSpec={movers:['body'],present:['receiver'],displaced:new Map(),hinge:null,
    phases:[{kind:'line',from:{offset:[-20,-20,0],angle:0},to:{offset:[0,0,0],angle:0},permits:{seat:false,thread:false,deflection:false},label:'diagonal entry',weight:1}],
    box:id=>id==='body'?moving:fixed,turnsInto:new Set(),deflects:()=>false};
  let exact=0;
  const probe:Probe={
    bound:async(_poses,pairs)=>new Map(pairs.map(p=>[p.join('|'),{lb:0,ub:Infinity,overlap:false,unresolved:true}])),
    measure:async poses=>{
      exact++;
      const pose=poses.get('body');assert.ok(pose);
      const body=testing.poseBox(moving,null,pose);
      const d=Math.hypot(...([0,1,2] as const).map(k=>Math.max(0,fixed.min[k]-body.max[k],body.min[k]-fixed.max[k])));
      return new Map([['body|receiver',d]]);
    },
  };
  const answer=await testing.sweepWith(spec,probe);
  assert.equal(answer.status,collision?'collision':'clear',JSON.stringify(answer));
  if(collision)assert.ok(exact>0);
});

test('native distance refinement returns unresolved at its budget', t=>{
  const python=process.env['JOINS_OCCT_PYTHON']??process.env['STUDIO_NATIVE_OCCT_PYTHON'];
  if(!python||!fs.existsSync(python)){t.skip('needs the configured OCCT Python for the native distance budget regression');return;}
  const r=spawnSync(python,['-I','-B',fileURLToPath(new URL('./joins_distance_budget_check.py',import.meta.url))],{encoding:'utf8',timeout:120000});
  assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
});

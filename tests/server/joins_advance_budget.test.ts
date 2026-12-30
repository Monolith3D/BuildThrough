import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { testing } from '../../server/joins/geometry.ts';
import { unanswered } from '../../server/joins/sweep.ts';
import type { AdvanceEvent, Probe, SweepSpec } from '../../server/joins/sweep.ts';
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

test('a slow advancement is shared with idle workers, with the answer one worker gives',async()=>{
  const names=Array.from({length:12},(_,i)=>`plate_${i}`);
  // Each worker answers three pairs of a request, one after another, and hands the others back.
  const sweep=async(helpers:number,hit:string|null,broken=false)=>{
    const {spec}=fixture(true),asked=Array.from({length:helpers+1},()=>0);
    const worker=(n:number):Probe=>({
      measure:(_poses,pairs)=>n?Promise.reject(Error('exact distances belong to the own worker')):Promise.resolve(new Map(pairs.map(([m,p])=>[`${m}|${p}`,p===hit?0:5]))),
      advance:async(_from,_to,pairs,starts)=>{
        asked[n]=(asked[n]??0)+1;
        if(n&&broken)throw Error('this worker is gone');
        await new Promise(resolve=>{setImmediate(resolve);});
        return {calls:1,events:new Map(pairs.map((pair,i):[string,AdvanceEvent]=>[pair.join('|'),i>=3?{kind:'paused',at:starts[i]??0}:pair[1]===hit?{kind:'undecided',at:0.5}:{kind:'apart',at:1}]))};
      },
    });
    const answer=await testing.sweepWith({...spec,present:names},{...worker(0),others:()=>asked.slice(1).map((_,i)=>worker(i+1))});
    return {status:answer.status,findings:answer.findings,asked};
  };
  for(const hit of [null,'plate_7']){
    const alone=await sweep(0,hit),shared=await sweep(3,hit),broken=await sweep(3,hit,true);
    assert.equal(alone.status,hit?'collision':'clear');
    for(const other of [shared,broken])assert.deepEqual([other.status,other.findings],[alone.status,alone.findings]);
    if(!hit)assert.deepEqual([alone.asked,shared.asked],[[4],[2,1,1,1]],'the first request stays on one worker, what it hands back is shared');
  }
});

test('of two collisions the one nearer the seat is found first, however many workers answer',async()=>{
  const hits=new Map<string,AdvanceEvent>([['plate_4',{kind:'undecided',at:0.2}],['plate_1',{kind:'within',at:0.8}]]),names=Array.from({length:6},(_,i)=>`plate_${i}`);
  const first=async(helpers:number)=>{
    const worker=(n:number):Probe=>({
      measure:(_poses,pairs)=>n?Promise.reject(Error('exact distances belong to the own worker')):Promise.resolve(new Map(pairs.map(pr=>[pr.join('|'),0]))),
      advance:async(_from,_to,pairs,_starts,continues)=>({calls:1,events:new Map(pairs.map((pair,i):[string,AdvanceEvent]=>[pair.join('|'),continues[i]?hits.get(pair[1])??{kind:'apart',at:1}:{kind:'paused',at:0,continuation:{}}]))}),
    });
    const answer=await testing.sweepWith({...fixture(true).spec,present:names},{...worker(0),others:()=>Array.from({length:helpers},(_,i)=>worker(i+1))});
    return answer.findings[0]?.partner;
  };
  assert.deepEqual([await first(0),await first(3)],['plate_4','plate_4']);
});

test('when the own worker is gone, what the others still answer is waited for, and a helper that failed is not asked again',async()=>{
  const names=Array.from({length:4},(_,i)=>`plate_${i}`),{spec}=fixture(true);let release=():void=>undefined,own=0;
  const paused=(pairs:[string,string][]):{calls:number;events:Map<string,AdvanceEvent>}=>({calls:1,events:new Map(pairs.map(pair=>[pair.join('|'),{kind:'paused',at:0,continuation:{}}]))});
  const measure:Probe['measure']=()=>Promise.reject(Error('nothing is measured'));
  const before=unanswered.size;
  const slow:Probe={measure,advance:(_from,_to,pairs)=>new Promise(resolve=>{release=()=>{resolve(paused(pairs));};})};
  await assert.rejects(testing.sweepWith({...spec,present:names},{measure,others:()=>[slow],advance:(_from,_to,pairs)=>own++?Promise.reject(Error('the own worker is gone')):Promise.resolve(paused(pairs))}),/own worker is gone/);
  assert.ok(unanswered.size>before);
  release();await Promise.all(unanswered);
  assert.equal(unanswered.size,before);

  let failed=0,rounds=0;const asked:number[]=[];
  const gone:Probe={measure,advance:()=>{failed++;return Promise.reject(Error('gone'));}};
  const answer=await testing.sweepWith({...spec,present:names},{measure,others:()=>[gone],advance:(_from,_to,pairs)=>{
    asked.push(pairs.length);
    return Promise.resolve(++rounds<5?paused(pairs):{calls:1,events:new Map(pairs.map(pair=>[pair.join('|'),{kind:'apart' as const,at:1}]))});
  }});
  assert.deepEqual([answer.status,failed,asked],['clear',1,[4,2,2,4,4]]);
});

test('the native advancement clears a long solid past a plate in one swept bound, meets a contact, and goes on after a pause', t=>{
  const python=process.env['JOINS_OCCT_PYTHON']??process.env['STUDIO_NATIVE_OCCT_PYTHON'];
  if(!python||!fs.existsSync(python)){t.skip('needs the configured OCCT Python for the native advancement');return;}
  const result=spawnSync(python,['-I','-B',fileURLToPath(new URL('./joins_advance_budget_check.py',import.meta.url))],{encoding:'utf8',timeout:120000});
  assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

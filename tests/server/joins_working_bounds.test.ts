import assert from 'node:assert/strict';
import {test} from 'node:test';
import {testing} from '../../server/joins/geometry.ts';
import type {Project} from '../../server/joins/project.ts';
import type {SampleModel} from '../../server/joins/resolve.ts';
import type {Catalog} from '../../server/joins/solidcraft.ts';
import {IDENTITY,turnMatrix} from '../../server/joins/working.ts';
import type {FrameRotation} from '../../server/joins/working.ts';
import type {Box,Vec3} from '../../server/joins/vec.ts';
const box:Box={min:[0,0,0],max:[10,20,30]};
const frame=(angle:number,axis:Vec3=[1,0,0],pivot:Vec3=[20,-10,30]):FrameRotation=>({matrix:turnMatrix(axis,pivot,angle),pivot,part:'part',local:pivot});
function fixture(before:FrameRotation[],after:FrameRotation[]=[]){
  const snapshots=(rows:FrameRotation[])=>new Map(rows.map((r,i)=>[String(i),new Map([['part',r]])]));
  const sm={rotationsBefore:snapshots(before),rotationsAfter:snapshots(after)} as unknown as SampleModel;
  const catalog:Catalog={key:'bounds',solids:new Map([['part',[{hash:'part',world:IDENTITY,box}]]]),missing:new Map()};
  return {sm,catalog};
}

test('exact quarter-turn bounds need no native geometry read, even about translated pivots',async()=>{
  const f=fixture([frame(0),frame(Math.PI/2),frame(Math.PI),frame(-Math.PI/2),frame(Math.PI/2,[0,1,0]),frame(Math.PI/2,[0,0,1])]);
  const reads:string[]=[];
  await testing.readWorkingBoxes({}as Project,f.sm,f.catalog,undefined,async p=>{reads.push(p);return box;});
  assert.deepEqual(reads,[],'axis-aligned CAD bounds already give the exact turned box');
});

test('oblique bounds still require the native read, once per distinct placement, and retain its answer',async()=>{
  const tilted=frame(Math.PI/4),f=fixture([frame(Math.PI/2),tilted],[tilted,frame(Math.PI)]),reads:FrameRotation[]=[];
  const exact:Box={min:[1,2,3],max:[5,9,12]};
  await testing.readWorkingBoxes({}as Project,f.sm,f.catalog,undefined,async(_p,r)=>{reads.push(r);return exact;});
  assert.deepEqual(reads,[tilted],'do not replace oblique CAD bounds with a rotated enclosing box');
  assert.ok([...f.catalog.workingBoxes?.values()??[]].some(value=>value===exact));
  await testing.readWorkingBoxes({}as Project,f.sm,f.catalog,undefined,async()=>{assert.fail('a completed exact placement is retained');});
});

test('numerical quarter-turn noise does not excuse a genuinely oblique orientation',async()=>{
  const oblique=frame(Math.PI/2+1e-6),f=fixture([frame(Math.PI/2+1e-10),oblique]),reads:FrameRotation[]=[];
  await testing.readWorkingBoxes({}as Project,f.sm,f.catalog,undefined,async(_p,r)=>{reads.push(r);return undefined;});
  assert.deepEqual(reads,[oblique]);
  assert.equal(f.catalog.workingBoxes?.size,0,'an unanswered oblique read does not invent support bounds');
});

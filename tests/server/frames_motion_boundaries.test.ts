import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CameraAnalyzer,CameraFrame,FOV_DEGREES,FIT_MARGIN,REFERENCE_FRAME_ASPECT,REFERENCE_TAN_HALF_H,REFERENCE_TAN_HALF_V,OCC_PREFIX,rayForFrame} from '../../server/frames/check_camera_frames.ts';
import * as boundaryScenes from '../../server/frames/check_camera_frames.ts';
import type {Triangle} from '../../server/frames/check_camera_frames.ts';
import {at} from '../../server/checked.ts';
import {parse} from '../../server/storage_json.ts';
type J=Record<string,unknown>;type Group={states:Record<'start'|'finish',{occlusion:Record<string,unknown>}>};type Rect=[number,number,number,number];type Point=[number,number,number];
const camera=new CameraFrame({target:[0,0,0],position:[0,0,200],right:[1,0,0],up:[0,1,0],outward:[0,0,1],aspect:REFERENCE_FRAME_ASPECT,fovDegrees:FOV_DEGREES,tanVertical:REFERENCE_TAN_HALF_V,tanHorizontal:REFERENCE_TAN_HALF_H,distance:200,zoom:1,margin:FIT_MARGIN});
const point=(x:number,y:number,z:number):Point=>{const[e,d]=rayForFrame(camera,x,y),t=(z-e[2])/d[2];return[e[0]+t*d[0],e[1]+t*d[1],z];};
const quad=([x0,y0,x1,y1]:Rect,z:number):Triangle[]=>{const a=point(x0,y0,z),b=point(x1,y0,z),c=point(x1,y1,z),d=point(x0,y1,z);return[[a,b,c],[a,c,d]];};
const rects:Rect[]=[[.2,.2,.8,.8],[.92,.92,.98,.98],[.1,.1,.9,.9],[0,0,1,1]];
function fixture(timed:boolean,blockedDuringOwnMotion=false,staticWall=false,missingMesh=false){
 const a=Object.create(CameraAnalyzer.prototype)as CameraAnalyzer;const raw=a as unknown as {groupRecords:(groups:J[],item:J,records:Record<string,unknown[]>,withOcclusion:boolean)=>Group[]};
 // Each native state places its own box (the corners of the quad its mesh draws) where it stands, so the frame facts read the same solids the occlusion does.
 const depths=[0,20,20,30],identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],geometries=rects.map((rect,id)=>{const corners=quad(rect,at(depths,id)).flat();return{bounds:[[0,1,2].map(axis=>Math.min(...corners.map(c=>at(c,axis)))),[0,1,2].map(axis=>Math.max(...corners.map(c=>at(c,axis))))]};});
 Object.defineProperty(a,'data',{value:{geometries,states:['liner','cover','cover','wall'].map((occurrence,id)=>({occurrence,geometry:id,matrix:identity}))}});
 const stateRecords=(ids:number[])=>ids.map(id=>({occurrence:OCC_PREFIX+(id===0?'liner':id===3?'wall':'cover'),name:id===0?'liner':id===3?'wall':'cover',screenBox:rects[id],clippedScreenBox:rects[id],inFrameFraction:1,depth:id===0?200:id===3?170:180}));
 Object.assign(a,{parts:new Map([['liner',{}],['cover',{}],['wall',{}]]),occlusionCache:new Map(),boundsCache:new Map(),geometryCache:new Map(),camera:()=>camera,stateRecords,displayTriangles:(id:string,state:number[])=>id==='liner'?(missingMesh?[]:quad(at(rects,0),0)):id==='wall'?quad(at(rects,3),30):quad(at(rects,state.includes(2)?2:1),20)});
 const item={frame:0,start:staticWall?[0,1,3]:[0,1],finish:staticWall?[0,2,3]:[0,2]};const group:J={id:'liner',name:'liner',members:[OCC_PREFIX+'liner']};
 if(timed)group.motionBoundaries={spanMs:1000,windowMs:[0,500],fractions:[0,.5],start:{remove:[],add:[]},finish:blockedDuringOwnMotion?{remove:[1],add:[2]}:{remove:[],add:[]}};
 const records={start:stateRecords(item.start),finish:stateRecords(item.finish)};
 return at(raw.groupRecords([group],item,records,true),0);
}
test('a liner is visible at its own seated boundary before the later cover closes',()=>{const row=fixture(true);assert.equal(row.states.finish.occlusion.boxTested,true);assert.equal(row.states.finish.occlusion.boxSuspect,false);assert.equal(row.states.finish.occlusion.meshConfirmed,false);});
test('a cover already blocking the liner at its own boundary still refuses',()=>{assert.equal(fixture(true,true).states.finish.occlusion.meshConfirmed,true);});
test('an old capture without a motion boundary keeps the strict whole-step endpoint',()=>{assert.equal(fixture(false).states.finish.occlusion.meshConfirmed,true);});

test('a static blocker stays in the native scene at the earlier unit boundary',()=>{assert.equal(fixture(true,false,true).states.finish.occlusion.meshConfirmed,true);});
test('a missing target mesh remains unknown at the unit boundary',()=>{const result=fixture(true,true,false,true).states.finish.occlusion;assert.equal(result.boxSuspect,true);assert.equal(result.occlusionTested,false);assert.equal(result.meshConfirmed,false);});


test('a sparse boundary retains a large unchanged scene without transporting it again',()=>{
 const base=Array.from({length:1000},(_,i)=>i),sample=[...base.filter(id=>id!==500),1000],delta=boundaryScenes.captureSceneDelta(base,sample);
 assert.equal(delta.remove.length+delta.add.length,2);
 assert.deepEqual(boundaryScenes.applySceneDelta(base,delta,1001),sample);
});
test('repeated native mesh uses are preserved by their multiplicity',()=>{
 const base=[0,0,1],sample=[0,1,1];assert.deepEqual(boundaryScenes.applySceneDelta(base,boundaryScenes.captureSceneDelta(base,sample),2),sample);
});
test('missing intermediate scene evidence cannot pass as an endpoint',()=>{
 assert.throws(()=>boundaryScenes.motionBoundaryScene({start:[0,1],finish:[0,2]},{motionBoundaries:{spanMs:1000,windowMs:[0,500],fractions:[0,.5]}},'finish',3),/evidence is missing/);
});
test('an inconsistent playback fraction refuses the capture',()=>{
 assert.throws(()=>boundaryScenes.motionBoundaryScene({start:[0,1],finish:[0,2]},{motionBoundaries:{spanMs:1000,windowMs:[0,500],fractions:[0,.75],finish:{remove:[],add:[]}}},'finish',3),/disagrees/);
});
test('a delta cannot remove absent blockers or name missing native states',()=>{
 assert.throws(()=>boundaryScenes.applySceneDelta([0,1],{remove:[2],add:[]},3),/absent/);
 assert.throws(()=>boundaryScenes.applySceneDelta([0,1],{remove:[],add:[3]},3),/state reference/);
});
test('a claimed whole-step endpoint must match its captured scene',()=>{
 assert.throws(()=>boundaryScenes.motionBoundaryScene({start:[0,1],finish:[0,2]},{motionBoundaries:{spanMs:1000,windowMs:[0,1000],fractions:[0,1],finish:{remove:[],add:[]}}},'finish',3),/disagrees with its whole-step endpoint/);
});
test('durable JSON numeric wrappers retain the same native boundary evidence',()=>{
 const item=parse('{"start":[0.0,1.0],"finish":[0.0,2.0]}') as J;
 const group=parse('{"motionBoundaries":{"spanMs":1000.0,"windowMs":[0.0,500.0],"fractions":[0.0,0.5],"finish":{"remove":[],"add":[]}}}') as J;
 assert.deepEqual(boundaryScenes.motionBoundaryScene(item,group,'finish',3),[0,1]);
});

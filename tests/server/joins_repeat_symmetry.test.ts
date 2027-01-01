import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {box,writeGlb} from './glb.support.ts';
import type {Mesh} from './glb.support.ts';
import {emptyGraph,normalizeJoin} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {arrivalsUpTo,differences,sameGeometryPlacement} from '../../server/joins/repeat.ts';
import {transformPoint,triangleSquared} from '../../server/joins/vec.ts';
import type {Vec3} from '../../server/joins/vec.ts';
import {configureProjects} from '../../server/project_files.ts';
import {writeProject} from '../project_folder.support.ts';

// A hollow prism with a deliberately displaced component origin. Opposite cap
// quads use different diagonals, so surface equivalence needs more than equal triangles.
function tube(holeOffset=0):Mesh {
  const vertices:number[][]=[],faces:number[][]=[];
  for(const z of [-4,4])for(const [radius,dx] of [[3,0],[1,holeOffset]] as const)for(const [x,y] of [[-1,-1],[1,-1],[1,1],[-1,1]] as const)vertices.push([5+x*radius+dx,y*radius,z]);
  const quad=(a:number,b:number,c:number,d:number,flip=false)=>faces.push(...(flip?[[a,b,d],[b,c,d]]:[[a,b,c],[a,c,d]]));
  for(let i=0;i<4;i++){
    const j=(i+1)%4;quad(i,j,j+8,i+8);quad(i+4,i+12,j+12,j+4);
    quad(i,i+4,j+4,j,i%2===0);quad(i+8,j+8,j+12,i+12,i%2===1);
  }
  return{vertices,faces};
}
/** A washer of so many flat pieces about the axis of the tube, `wide` across the other way when it is not round. */
function ring(sides:number,outer=3,wide=outer):Mesh {
  const vertices:number[][]=[],faces:number[][]=[],spot=(i:number)=>(i%sides)*2*Math.PI/sides;
  for(const z of [-4,4])for(const radius of [outer,1])for(let i=0;i<sides;i++)vertices.push([5+radius*Math.cos(spot(i)),(radius===outer?wide:radius)*Math.sin(spot(i)),z]);
  for(let i=0;i<sides;i++){const j=(i+1)%sides,at=(row:number,k:number)=>row*sides+k;for(const [a,b] of [[0,1],[1,3],[3,2],[2,0]] as const)faces.push([at(a,i),at(a,j),at(b,j)],[at(a,i),at(b,j),at(b,i)]);}
  return{vertices,faces};
}
function fixture(holeOffset=0,shift=0,meshPresent=true,{mesh=tube(holeOffset),degrees=180,lift=0,up=1}:{mesh?:Mesh;degrees?:number;lift?:number;up?:number}={}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'joins-shape-repeat-'));
  const [cos,sin]=[Math.cos(degrees*Math.PI/180),Math.sin(degrees*Math.PI/180)],occ=new Map<string,Occurrence>();
  for(const [id,geomId,world] of [
    ['bodyA','body',[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]],
    ['bodyB','body',[[1,0,0,100],[0,1,0,0],[0,0,1,0],[0,0,0,1]]],
    ['tubeA','tube',[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]]],
    ['tubeB','tube',[[cos,-sin,0,105-5*cos+shift],[sin,cos,0,-5*sin],[0,0,up,lift],[0,0,0,1]]],
  ] as [string,string,number[][]][]){
    const local=geomId==='tube'?{min:[2,-3,-4] as Vec3,max:[8,3,4] as Vec3}:{min:[-10,-10,-1] as Vec3,max:[10,10,1] as Vec3};
    const corners=Array.from({length:8},(_,i)=>transformPoint(world,[i&1?local.max[0]:local.min[0],i&2?local.max[1]:local.min[1],i&4?local.max[2]:local.min[2]]));
    const min=[0,1,2].map(i=>Math.min(...corners.map(p=>p[i]??0))) as Vec3,max=[0,1,2].map(i=>Math.max(...corners.map(p=>p[i]??0))) as Vec3;
    occ.set(id,{key:'occ|'+id,occId:id,geomId,name:geomId,path:[id],scope:[],world,box:{min,max},local,center:min.map((v,i)=>(v+(max[i]??0))/2) as Vec3,fastener:null,deflection:null});
  }
  configureProjects([writeProject(root,'fixture',{'model/manifest.json':{'model:1':{objects:Object.fromEntries([...occ.values()].map(p=>[p.geomId,'components/'+p.geomId+'.obj'])),parts:[...occ.values()].map(p=>({occId:p.occId,geomId:p.geomId,comp:p.geomId}))}},
    ...(meshPresent?{'model/shared.glb':Buffer.from(writeGlb([['body',box([20,20,2])],['tube',mesh]]))}:{})})]);
  const sample:Sample={key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',seat:id=>occ.get(id)};
  const project={dataset:'fixture',root,occ,samples:[sample],checkSamples:new Map([['one',sample]]),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),background:new Set(),contentHash:'one',factsHash:'one'} as unknown as Project;
  const graph=emptyGraph('fixture'),problems:Problem[]=[];
  const join=normalizeJoin({id:'fit',base:{part:{occ:['bodyA','bodyB']}},inputs:[{part:{occ:['tubeA','tubeB']},how:{kind:'place',dir:'+z',distance:20}}]},problems);assert.ok(join);assert.deepEqual(problems,[]);graph.joins=[join];graph.presentation={steps:{fit:{title:'Fit the tube',copies:'Build the other unit'}}};
  const model=buildModel(project,graph),sm=model.samples[0];assert.ok(sm);
  return{root,project,model,sm};
}

test('full mesh symmetry proves one repeated unit despite distinct imported origins and cap diagonals',()=>{
  const f=fixture();try{
    const witness=differences(f.model,part=>f.sm.sample.seat(part),['bodyA','tubeA'],['bodyB','tubeB'],'bodyA','bodyB',arrivalsUpTo(f.sm,'fit'));
    assert.deepEqual(witness.differs,[]);assert.equal(witness.mapping.get('tubeA'),'tubeB');
    assert.equal(f.sm.copies.classes.get('fit')?.length,1);
  }finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('an asymmetric through-hole with identical outside bounds is not a repeated fit',()=>{
  const f=fixture(.5);try{assert.equal(f.sm.copies.classes.get('fit')?.length,2);}finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

for(const [name,shift,mesh] of [['displaced geometry',.01,true],['unavailable geometry',0,false]] as const)test('symmetry does not admit '+name,()=>{
  const f=fixture(0,shift,mesh);try{assert.equal(f.sm.copies.classes.get('fit')?.length,2);}finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

for(const [name,mesh,degrees,shift,classes] of [['a round part turned about its own axis is the same fit',ring(31),40,0,1],['a round part turned half way round is the same fit',ring(31),180,0,1],['a round part of 80 mm across is the same fit',ring(90,40),181,0,1],['a hexagon turned a little is another fit',ring(6),40,0,2],['a part with twelve flats turned half a flat is another fit',ring(12),15,0,2],
  ['a round part turned about another line than its axis is another fit',ring(64),180,.18,2],['an oval part turned a quarter is another fit',ring(128,11,10),90,0,2],['a mesh without a face proves no fit',{vertices:[[2,0,0],[5,0,0],[8,0,0]],faces:[[0,1,2]]},40,0,2]] as [string,Mesh,number,number,number][])test(name,()=>{
  const f=fixture(0,shift,true,{mesh,degrees});try{assert.equal(f.sm.copies.classes.get('fit')?.length,classes);}finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

/** Whether a washer lies where it lay after it was turned about its axis and moved sideways. */
function turnedSame(mesh:Mesh,turns:readonly {degrees:number;shift:number}[]):boolean[] {
  const f=fixture(0,0,true,{mesh});
  try{return turns.map(({degrees,shift})=>{
    const [cos,sin]=[Math.cos(degrees*Math.PI/180),Math.sin(degrees*Math.PI/180)];
    return sameGeometryPlacement(f.project,'tube',[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],[[cos,-sin,0,5-5*cos+shift],[sin,cos,0,-5*sin],[0,0,1,0],[0,0,0,1]]);
  });}finally{fs.rmSync(f.root,{recursive:true,force:true});}
}
test('a round part turned about its axis is the same fit, and one that ends up beside it is not, whatever its size, its flats and the turn',()=>{
  for(const radius of [3,11,40])for(const sides of [24,31,64,128]){
    const round=radius*(1-Math.cos(Math.PI/sides))<.05,turns=[7,40,90,133,180].flatMap(degrees=>[...round?[0,.002]:[],.12,.18,.5].map(shift=>({degrees,shift})));
    assert.deepEqual(turnedSame(ring(sides,radius),turns),turns.map(({shift})=>shift<.1),`${String(sides)} flats, radius ${String(radius)}`);
  }
});
test('an oval part is the same fit only after half a turn',()=>{
  for(const [long,short] of [[11,10],[40.5,40],[3.3,3]] as const)assert.deepEqual(turnedSame(ring(128,long,short),[40,90,133,180].map(degrees=>({degrees,shift:0}))),[false,false,false,true],`${String(long)} by ${String(short)}`);
});

for(const [name,lift,up] of [['moved along its axis',.5,1],['mirrored',0,-1]] as const)test('a turned round part that is also '+name+' is another fit',()=>{
  const f=fixture(0,0,true,{mesh:ring(31),degrees:40,lift,up});try{assert.equal(f.sm.copies.classes.get('fit')?.length??2,2);}finally{fs.rmSync(f.root,{recursive:true,force:true});}
});

test('a point keeps its distance from a triangle, however thin and however it is turned', () => {
  for (const height of [50, 0.01, 0.001, 1e-4, 1e-13, 0]) for (const turn of [0, 0.3, 1.1, 2.4]) for (const lean of [0, 0.7, 1.9]) {
    const spun = (x: number, y: number, z: number): Vec3 => {
      const [a, b] = [x * Math.cos(turn) - y * Math.sin(turn), x * Math.sin(turn) + y * Math.cos(turn)];
      return [120 + a, -80 + b * Math.cos(lean) - z * Math.sin(lean), 7 + b * Math.sin(lean) + z * Math.cos(lean)];
    };
    for (const corners of [[spun(0, 0, 0), spun(150, 0, 0), spun(60, height, 0)], [spun(0, 0, 0), spun(60, height, 0), spun(150, 0, 0)]]) {
      const triangle = Float64Array.from(corners.flat()), distance = (x: number, y: number, z: number): number => Math.sqrt(triangleSquared(spun(x, y, z), triangle, 0));
      for (const [found, real, where] of [
        [distance(60, height / 2, 0), 0, 'inside'], [distance(60, height / 2, 2), 2, 'above the inside'], [distance(75, -3, 0), 3, 'beside an edge'],
        [distance(-4, 0, 0), 4, 'past a corner'], [distance(250, 0, 0), 100, 'past the far corner'], [distance(75, -3, 4), 5, 'above and beside an edge'],
      ] as const) assert.ok(Math.abs(found - real) < 1e-6, `${where}, height ${height}, turn ${turn}, lean ${lean}: ${found} mm, not ${real}`);
    }
  }
});

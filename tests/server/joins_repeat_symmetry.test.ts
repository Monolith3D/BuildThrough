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

const same=(mesh:Mesh,turns:readonly number[][][]):boolean[]=>{
  const f=fixture(0,0,true,{mesh});
  try{return turns.map(turn=>sameGeometryPlacement(f.project,'tube',[[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]],turn));}finally{fs.rmSync(f.root,{recursive:true,force:true});}
};
/** Whether a washer lies where it lay after it was turned about its axis and moved sideways. */
const turnedSame=(mesh:Mesh,turns:readonly {degrees:number;shift:number}[]):boolean[]=>same(mesh,turns.map(({degrees,shift})=>{
  const [cos,sin]=[Math.cos(degrees*Math.PI/180),Math.sin(degrees*Math.PI/180)];
  return[[cos,-sin,0,5-5*cos+shift],[sin,cos,0,-5*sin],[0,0,1,0],[0,0,0,1]];
}));
test('a round part turned about its axis is the same fit, and one that ends up beside it is not, whatever its size, its flats and the turn',()=>{
  for(const radius of [3,11,40])for(const sides of [24,31,64,128]){
    const round=radius*(1-Math.cos(Math.PI/sides))<.04,turns=[7,40,90,133,180].flatMap(degrees=>[...round?[0,.0005]:[],.12,.18,.5].map(shift=>({degrees,shift})));
    assert.deepEqual(turnedSame(ring(sides,radius),turns),turns.map(({shift})=>shift<.1),`${String(sides)} flats, radius ${String(radius)}`);
  }
});
test('an oval part is the same fit only after half a turn',()=>{
  for(const [long,short] of [[11,10],[40.5,40],[3.3,3]] as const)assert.deepEqual(turnedSame(ring(128,long,short),[40,90,133,180].map(degrees=>({degrees,shift:0}))),[false,false,false,true],`${String(long)} by ${String(short)}`);
});

const classesOf=(more:{mesh:Mesh;degrees:number;lift?:number}):number|undefined=>{
  const f=fixture(0,0,true,more);
  try{return f.sm.copies.classes.get('fit')?.length;}finally{fs.rmSync(f.root,{recursive:true,force:true});}
};
test('an oval part is another fit after the smallest turn too, when no wall moves far',()=>{
  assert.deepEqual([2,10,170,178].map(degrees=>classesOf({mesh:ring(128,11,10),degrees})),[2,2,2,2]);
});
test('a round part that also travels along its axis is another fit, however little',()=>{
  assert.deepEqual([0,.0001,.001,.03].map(lift=>classesOf({mesh:ring(64),degrees:40,lift})),[1,2,2,2]);
});
/** The washer with its two walls split into so many bands, straight or uneven ones, which changes nothing of its surface. */
function banded(sides:number,outer:number,bands:number,uneven=0):Mesh {
  const vertices:number[][]=[],faces:number[][]=[],at=(wall:number,band:number,i:number)=>(wall*(bands+1)+band)*sides+i%sides,quad=(a:number,b:number,c:number,d:number)=>faces.push([a,b,c],[a,c,d]);
  for(const radius of [outer,1])for(let band=0;band<=bands;band++)for(let i=0;i<sides;i++)vertices.push([5+radius*Math.cos(i*2*Math.PI/sides),radius*Math.sin(i*2*Math.PI/sides),-4+8*band/bands+(band%bands?uneven*Math.sin(i*2*Math.PI/sides):0)]);
  for(let i=0;i<sides;i++){
    for(let band=0;band<bands;band++){quad(at(0,band,i),at(0,band,i+1),at(0,band+1,i+1),at(0,band+1,i));quad(at(1,band+1,i),at(1,band+1,i+1),at(1,band,i+1),at(1,band,i));}
    quad(at(0,bands,i),at(0,bands,i+1),at(1,bands,i+1),at(1,bands,i));quad(at(1,0,i),at(1,0,i+1),at(0,0,i+1),at(0,0,i));
  }
  return{vertices,faces};
}
test('a round part is the same fit however finely its walls are split',()=>{
  const split=[1,15,40].map(bands=>banded(128,11,bands));
  assert.deepEqual(split.map(({faces})=>faces.length),[1024,8192,20992]);
  assert.deepEqual(split.map(mesh=>classesOf({mesh,degrees:40})),[1,1,1]);
  assert.deepEqual([banded(60,11,20,.2),banded(60,11,40,.1),banded(128,11,20,-.2)].map(mesh=>classesOf({mesh,degrees:40})),[1,1,1],'bands of uneven height');
});

/** How far a wall stands from the axis at each angle. `breaks` are the angles at which it jumps or bends. */
interface Wall { at:(angle:number)=>number; breaks:readonly number[]; facets:number }
const TURN=2*Math.PI,wrap=(angle:number):number=>((angle+Math.PI)%TURN+TURN)%TURN-Math.PI;
const plain=(radius:number,facets:number):Wall=>({at:()=>radius,breaks:[],facets});
const WALLS:Record<string,(radius:number,facets:number,deep:number,to:number)=>Wall>={
  'off centre':(radius,facets,deep,to)=>({at:angle=>deep*Math.cos(angle-to)+Math.sqrt(radius**2-(deep*Math.sin(angle-to))**2),breaks:[],facets}),
  'with a flat':(radius,facets,deep,to)=>{const half=Math.acos(1-deep/radius);return{at:angle=>Math.abs(wrap(angle-to))<half?(radius-deep)/Math.cos(wrap(angle-to)):radius,breaks:[to-half,to+half],facets};},
  'with a slot':(radius,facets,deep,to)=>({at:angle=>Math.abs(wrap(angle-to))<.2?radius-deep:radius,breaks:[to-.2,to+.2],facets}),
  'with a raised step':(radius,facets,deep,to)=>({at:angle=>Math.abs(wrap(angle-to))<.9?radius+deep:radius,breaks:[to-.9,to+.9],facets}),
  'oval':(radius,facets,deep,to)=>({at:angle=>radius+deep*Math.cos(2*(angle-to)),breaks:[],facets}),
};
/** A bush about Z with a wall outside and one inside on each of its floors, each wall with its own flat pieces. */
function bush(floors:readonly {outside:Wall;inside:Wall;top:number}[]):Mesh {
  const grid=(facets:number):number[]=>Array.from({length:facets},(_,i)=>i*TURN/facets),walls=floors.flatMap(({outside,inside})=>[outside,inside]);
  const angles=[...new Set(walls.flatMap(({breaks,facets})=>[...grid(facets),...breaks.flatMap(own=>[own-1e-7,own+1e-7])]).map(angle=>Math.round(((angle%TURN+TURN)%TURN)*1e9)/1e9))].sort((a,b)=>a-b);
  const point=({at:radius,breaks,facets}:Wall,angle:number):[number,number]=>{
    const step=TURN/facets,own=[...Array.from({length:facets+1},(_,i)=>i*step),...breaks.flatMap(one=>[one-1e-7,one+1e-7]).map(one=>(one%TURN+TURN)%TURN)].sort((a,b)=>a-b),low=own.filter(one=>one<=angle+2e-9).at(-1)??0,high=own.find(one=>one>angle+2e-9)??TURN;
    const [x,y,u,v]=[radius(low)*Math.cos(low),radius(low)*Math.sin(low),radius(high)*Math.cos(high),radius(high)*Math.sin(high)],across=x*Math.sin(angle)-y*Math.cos(angle),t=Math.abs(angle-low)<3e-9?0:across/(across-(u*Math.sin(angle)-v*Math.cos(angle)));
    return[x+(u-x)*t,y+(v-y)*t];
  };
  const vertices:number[][]=[],faces:number[][]=[],row=(wall:Wall,z:number):number=>{const first=vertices.length;for(const angle of angles)vertices.push([...point(wall,angle),z]);return first;};
  const strip=(a:number,b:number):void=>{angles.forEach((_,i)=>{const j=(i+1)%angles.length;faces.push([a+i,a+j,b+j],[a+i,b+j,b+i]);});};
  const rows=floors.map(({outside,inside,top},i)=>{const low=i?floors[i-1]?.top??0:0;return{out:[row(outside,low),row(outside,top)],into:[row(inside,low),row(inside,top)]};});
  rows.forEach(({out:[low=0,high=0],into:[deep=0,rise=0]},i)=>{strip(low,high);strip(rise,deep);const next=rows[i+1];if(next){strip(high,next.out[0]??0);strip(next.into[0]??0,rise);}else strip(high,rise);if(!i)strip(deep,low);});
  return{vertices,faces};
}
/** The same mesh and turn with the axis lying any way in the part, and how far the turn also travels along it. */
function leaning(mesh:Mesh,radians:number,[a,b]:readonly [number,number],lift=0):{mesh:Mesh;turn:number[][]} {
  const [ca,sa,cb,sb,c,s]=[Math.cos(a),Math.sin(a),Math.cos(b),Math.sin(b),Math.cos(radians),Math.sin(radians)],way=[[cb,-sb*ca,sb*sa],[sb,cb*ca,-cb*sa],[0,sa,ca]],off=[5,-3,2];
  const spun=(m:number[][],v:number[]):number[]=>m.map(line=>line.reduce((sum,own,i)=>sum+own*(v[i]??0),0)),back=way.map((_,i)=>way.map(line=>line[i]??0)),about=(v:number[]):number[]=>spun(way,spun([[c,-s,0],[s,c,0],[0,0,1]],spun(back,v)));
  const ends=about(off),columns=[[1,0,0],[0,1,0],[0,0,1]].map(about);
  return{mesh:{vertices:mesh.vertices.map(v=>spun(way,v).map((n,i)=>n+(off[i]??0))),faces:mesh.faces},turn:[...[0,1,2].map(i=>[...columns.map(column=>column[i]??0),(off[i]??0)-(ends[i]??0)+lift*(way[i]?.[2]??0)]),[0,0,0,1]]};
}
test('near half a turn too, a round part is the same fit and any travel along its true axis makes it another',()=>{
  const washer=bush([{outside:plain(8,64),inside:plain(3,48),top:2}]),lifts=[0,.0001,-.0001,.001,.03];
  for(const way of [[0,0],[Math.PI/6,0],[Math.PI/2,0],[.9,2.3],[2.2,4],[Math.acos(1/Math.sqrt(3)),Math.PI/4]] as const)for(const degrees of [.1,90,179,179.98,179.9999,180,180.0001,180.02,181,270])
    assert.deepEqual(same(leaning(washer,0,way).mesh,lifts.map(lift=>leaning(washer,degrees*Math.PI/180,way,lift).turn)),lifts.map(lift=>!lift),`${String(degrees)} degrees about ${JSON.stringify(way)}`);
});
const SWEEP=72;
test('every bush with a wall that the turn moves by more than 0.1 mm is another fit, and every true one is the same',()=>{
  let seed=11;const any=(low:number,high:number):number=>low+(high-low)*(seed=(seed*16807)%2147483647)/2147483647;
  const count={moved:0,round:0};
  for(let n=0;n<SWEEP;n++){
    const radius=any(2,14),bore=radius*any(.3,.7),facets=(own:number):number=>Math.ceil(Math.PI/Math.acos(1-any(.015,.035)/own)),turn=any(.15,TURN-.15),deep=Math.min(any(0,1)**2*2,bore*.3),to=any(0,TURN);
    const floors=[0,1].map(i=>({outside:plain(radius-i*.6,facets(radius)),inside:plain(bore+i*.3,facets(bore)),top:4+i*3}));
    const kind=n%6?Object.keys(WALLS)[n%6-1]??'':'',floor=floors[n%2]??floors[0],side=any(0,1)<.5?'outside' as const:'inside' as const;
    let moves=0;
    if(kind&&floor){const wall=WALLS[kind]?.(floor[side].at(0),floor[side].facets,deep,to);assert.ok(wall);floor[side]=wall;moves=Math.max(...Array.from({length:3600},(_,i)=>Math.abs(wall.at(i*TURN/3600)-wall.at(i*TURN/3600-turn))));}
    const lying=leaning(bush(floors),turn,[any(0,TURN),any(0,TURN)]),[found]=same(lying.mesh,[lying.turn]),told=`${String(n)}: ${side} ${kind||'round'}, radius ${radius.toFixed(2)}, deep ${deep.toFixed(3)}, turned ${turn.toFixed(2)}, moved ${moves.toFixed(3)}`;
    if(!kind){count.round++;assert.equal(found,true,told);}else if(moves>.1){count.moved++;assert.equal(found,false,told);}
  }
  assert.ok(count.moved>SWEEP/3&&count.round>SWEEP/7,JSON.stringify(count));
});
test('a wall with any number of lobes is another fit, also when the turn brings each lobe close to the next',()=>{
  const lobed=(lobes:number,high:number):Mesh=>bush([{outside:{at:angle=>12+high*Math.cos(lobes*angle),breaks:[],facets:Math.max(96,lobes*8)},inside:plain(5,64),top:4}]);
  for(let lobes=2;lobes<=60;lobes++){
    const high=Math.min(.5,3/lobes),{mesh}=leaning(lobed(lobes,high),0,[.4,1.1]),turns=[.03,.0101,TURN/2+.0101].map(off=>leaning(mesh,TURN/lobes+off/lobes,[.4,1.1]).turn);
    assert.deepEqual(same(mesh,turns),[false,false,false],`${String(lobes)} lobes of ${high.toFixed(2)} mm`);
  }
});
test('a bore beside the middle is refused though its turned edge lies flat on the end of the part',()=>{
  const floor=(outside:Wall,inside:Wall)=>[{outside,inside,top:2}];
  const washer=(inside:Wall)=>bush(floor(plain(8,64),inside));
  const turns=[40,90,180].map(degrees=>leaning(washer(plain(3,48)),degrees*Math.PI/180,[0,0]).turn);
  for(const [beside,told] of [[0,true],[.15,false],[.4,false],[1.8,false]] as const)assert.deepEqual(same(leaning(washer(WALLS['off centre']?.(3,48,beside,.7)??plain(3,48)),0,[0,0]).mesh,turns),turns.map(()=>told),String(beside));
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

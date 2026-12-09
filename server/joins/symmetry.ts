import type {Mat} from '../numeric.ts';
import type {Project} from './project.ts';
import {registryRow} from './project.ts';
import {geometryMeshes} from './mesh_library.ts';
import type {GeometryMeshes} from './mesh_library.ts';
import {cross,dot,invertRigid,len,mul,sub,transformPoint} from './vec.ts';
import type {Vec3} from './vec.ts';
import {at} from '../checked.ts';

type Point=[number,number];
type Polygon=Point[];
interface Triangle {points:[Vec3,Vec3,Vec3];normal:Vec3}
const PRECISION_MM=1e-5;
const MAX_WORK=8_000_000;
const MAX_PIECES=4096;
const MAX_MEMOS=2048;
const libraries=new WeakMap<Project,{mesh:GeometryMeshes|null;matches:Map<string,boolean>}>();
const cross2=(a:Point,b:Point,p:Point):number=>(b[0]-a[0])*(p[1]-a[1])-(b[1]-a[1])*(p[0]-a[0]);
function area(poly:Polygon):number {
  return Math.abs(poly.reduce((n,a,i)=>{const b=at(poly,(i+1)%poly.length);return n+a[0]*b[1]-a[1]*b[0];},0))/2;
}
function split(poly:Polygon,a:Point,b:Point,sign:number):{inside:Polygon;outside:Polygon}{
  const inside:Polygon=[],outside:Polygon=[];
  poly.forEach((p,i)=>{
    const q=at(poly,(i+1)%poly.length),d=sign*cross2(a,b,p),e=sign*cross2(a,b,q),pin=d>=0,qin=e>=0;
    (pin?inside:outside).push(p);
    if(pin!==qin){const t=d/(d-e),hit:Point=[p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t];inside.push(hit);outside.push(hit);}
  });
  return{inside,outside};
}
function subtract(poly:Polygon,triangle:Polygon):Polygon[]{
  const pieces:Polygon[]=[],sign=cross2(at(triangle,0),at(triangle,1),at(triangle,2))>=0?1:-1;
  let remaining=poly;
  for(let i=0;i<3&&remaining.length>=3;i++){
    const part=split(remaining,at(triangle,i),at(triangle,(i+1)%3),sign);
    if(part.outside.length>=3&&area(part.outside)>1e-12)pieces.push(part.outside);
    remaining=part.inside;
  }
  return pieces;
}
function triangles(raw:Float64Array,matrix:Mat):Triangle[]{
  const out:Triangle[]=[];
  for(let i=0;i<raw.length;i+=9){
    const point=(n:number):Vec3=>transformPoint(matrix,[raw[i+n*3]??NaN,raw[i+n*3+1]??NaN,raw[i+n*3+2]??NaN]);
    const points:[Vec3,Vec3,Vec3]=[point(0),point(1),point(2)];
    if(points.some(p=>p.some(v=>!Number.isFinite(v))))return[];
    const normal=cross(sub(points[1],points[0]),sub(points[2],points[0])),length=len(normal);
    if(length>1e-10)out.push({points,normal:normal.map(v=>v/length) as Vec3});
  }
  return out;
}
function pointTriangleDistance(p:Point,triangle:Polygon):number{
  const sides=triangle.map((a,i)=>cross2(a,at(triangle,(i+1)%3),p));
  if(sides.every(v=>v>=0)||sides.every(v=>v<=0))return 0;
  return Math.min(...triangle.map((a,i)=>{
    const b=at(triangle,(i+1)%3),dx=b[0]-a[0],dy=b[1]-a[1],square=dx*dx+dy*dy;
    const t=square?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/square)):0;
    return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
  }));
}
function surfaceEquivalent(raw:Float64Array,left:Mat,right:Mat):boolean{
  if(!raw.length||raw.length%9)return false;
  const a=triangles(raw,left),b=triangles(raw,right);
  if(!a.length||!b.length)return false;
  const bounds=(list:Triangle[])=>[0,1,2].flatMap(axis=>{
    let min=Infinity,max=-Infinity;for(const t of list)for(const p of t.points){min=Math.min(min,p[axis]??NaN);max=Math.max(max,p[axis]??NaN);}return[min,max];
  });
  const low=bounds(a),high=bounds(b);
  if(low.some((v,i)=>Math.abs(v-at(high,i))>PRECISION_MM))return false;
  let work=0;
  const covers=(source:Triangle[],target:Triangle[]):boolean=>source.every(s=>{
    const axis=s.normal.map(Math.abs).indexOf(Math.max(...s.normal.map(Math.abs))),project=(p:Vec3):Point=>p.filter((_,i)=>i!==axis) as Point;
    const triangle=s.points.map(project),coplanar:Polygon[]=[];
    let pieces:Polygon[]=[triangle];
    for(const t of target){
      if(++work>MAX_WORK)return false;
      if(Math.abs(Math.abs(dot(s.normal,t.normal))-1)>1e-7||t.points.some(p=>Math.abs(dot(s.normal,sub(p,s.points[0])))>PRECISION_MM))continue;
      const other=t.points.map(project);coplanar.push(other);pieces=pieces.flatMap(p=>subtract(p,other));
      if(pieces.length>MAX_PIECES)return false;
      if(!pieces.length)return true;
    }
    return pieces.every(poly=>coplanar.some(other=>poly.every(p=>++work<=MAX_WORK&&pointTriangleDistance(p,other)<=PRECISION_MM)));
  });
  return covers(a,b)&&covers(b,a);
}

export function sameGeometryPlacement(project:Project,geometry:string,left:Mat,right:Mat):boolean{
  let library=libraries.get(project);
  if(!library){
    let mesh:GeometryMeshes|null=null;
    try{const row=registryRow(project.dataset,project.root);if(row.manifest&&row.lib)mesh=geometryMeshes(project,row.manifest,row.lib);}catch{/* Unavailable geometry cannot prove a repeat. */}
    library={mesh,matches:new Map()};libraries.set(project,library);
  }
  if(!library.mesh)return false;
  const key=geometry+'|'+JSON.stringify(mul(invertRigid(left),right));
  const known=library.matches.get(key);if(known!==undefined)return known;
  const mesh=library.mesh(geometry),same=!!mesh&&surfaceEquivalent(mesh.tris,left,right);
  if(library.matches.size>=MAX_MEMOS){const first=library.matches.keys().next().value;if(first!==undefined)library.matches.delete(first);}
  library.matches.set(key,same);return same;
}

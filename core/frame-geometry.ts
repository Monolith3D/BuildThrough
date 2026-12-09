import { at } from './checked.js';
import { frameCatalog, type ExtrusionProfile, type FrameCatalog, type RailProfile } from './frame-model.js';

export interface MeshGroup { start:number;count:number;material:string }
export interface MeshData { positions:Float32Array;normals:Float32Array;indices:Uint32Array;groups:MeshGroup[] }

export const DEFAULT_PROFILE_DIR='variants/_rules/profiles/';
let activeProfileDir=DEFAULT_PROFILE_DIR;
export function frameProfileDir():string{ return activeProfileDir; }
export function setFrameProfileDir(dir:string|null):void{
  activeProfileDir=dir?dir.replace(/\/?$/,'/'):DEFAULT_PROFILE_DIR;
}
export function frameProfileFiles(catalog:FrameCatalog=frameCatalog()):Readonly<Record<ExtrusionProfile,string>>{
  return catalog.extrusions.profileFiles;
}
export function frameRailProfileFiles(catalog:FrameCatalog=frameCatalog()):Readonly<Record<RailProfile,string>>{
  return catalog.rails.profileFiles;
}
export function profileFilePath(name:string,dir:string=activeProfileDir):string{
  return dir+name+'.profile.json';
}

export type Point2=readonly [number,number];
export interface SectionLine { t:'line';a:Point2;b:Point2 }
export interface SectionArc { t:'arc';a:Point2;m:Point2;b:Point2 }
export interface SectionCircle { t:'circle';c:Point2;r:number }
export type SectionCurve=SectionLine|SectionArc|SectionCircle;
export interface SectionProfile { name?:string;profile?:string;units?:string;widthU_mm?:number;widthV_mm?:number;curves:readonly SectionCurve[] }

function isPoint2(value:unknown):value is Point2{
  return Array.isArray(value)&&value.length===2&&value.every(n=>typeof n==='number'&&Number.isFinite(n));
}

function isSectionCurve(value:unknown):value is SectionCurve{
  if(!value||typeof value!=='object'||!('t' in value)) return false;
  if(value.t==='line') return 'a' in value&&isPoint2(value.a)&&'b' in value&&isPoint2(value.b);
  if(value.t==='arc') return 'a' in value&&isPoint2(value.a)&&'m' in value&&isPoint2(value.m)&&'b' in value&&isPoint2(value.b);
  if(value.t==='circle') return 'c' in value&&isPoint2(value.c)&&'r' in value&&typeof value.r==='number'&&Number.isFinite(value.r)&&value.r>0;
  return false;
}

export function isSectionProfile(value:unknown):value is SectionProfile{
  if(!value||typeof value!=='object'||!('curves' in value)||!Array.isArray(value.curves)||!value.curves.length) return false;
  return value.curves.every(isSectionCurve)
    &&(!('widthU_mm' in value)||typeof value.widthU_mm==='number'&&Number.isFinite(value.widthU_mm))
    &&(!('widthV_mm' in value)||typeof value.widthV_mm==='number'&&Number.isFinite(value.widthV_mm));
}

export interface LoopPoint { u:number;v:number;smooth:boolean }
export interface SectionLoop { kind:'outer'|'hole';points:LoopPoint[];areaMm2:number }

export interface PanelSpec {
  widthMm:number;heightMm:number;thicknessMm:number;cornerRadiusMm:number;holeDiaMm:number;
  holes:readonly {u:number;v:number}[];
}

export const DEFAULT_ARC_TOLERANCE_MM=0.05;

const JOIN_TOLERANCE_MM=1e-4;
const AREA_EPS=1e-9;
const TOUCH_EPS=1e-7;
const TAU=Math.PI*2;

function positive(value:unknown,name:string){
  if(typeof value!=='number'||!Number.isFinite(value)||value<=0) throw new RangeError(`frame-geometry: ${name} must be a positive number, got ${String(value)}`);
  return value;
}

export function loopArea(points:readonly LoopPoint[]){
  let sum=0;
  for(let i=0,n=points.length;i<n;i++){
    const p=at(points,i), q=at(points,(i+1)%n);
    sum+=p.u*q.v-q.u*p.v;
  }
  return sum/2;
}

function pointInPoints(points:readonly LoopPoint[],u:number,v:number){
  let inside=false;
  for(let i=0,n=points.length,j=n-1;i<n;j=i++){
    const a=at(points,i), b=at(points,j);
    if((a.v>v)!==(b.v>v)&&u<(b.u-a.u)*(v-a.v)/(b.v-a.v)+a.u) inside=!inside;
  }
  return inside;
}

function circumcentre(a:Point2,m:Point2,b:Point2,label:string):[number,number]{
  const d=2*(a[0]*(m[1]-b[1])+m[0]*(b[1]-a[1])+b[0]*(a[1]-m[1]));
  if(Math.abs(d)<1e-12) throw new RangeError(`frame-geometry: ${label} is degenerate - its start, midpoint and end are collinear, so it has no arc centre`);
  const sa=a[0]*a[0]+a[1]*a[1], sm=m[0]*m[0]+m[1]*m[1], sb=b[0]*b[0]+b[1]*b[1];
  return [
    (sa*(m[1]-b[1])+sm*(b[1]-a[1])+sb*(a[1]-m[1]))/d,
    (sa*(b[0]-m[0])+sm*(a[0]-b[0])+sb*(m[0]-a[0]))/d
  ];
}

function arcSegments(radius:number,sweep:number,tolerance:number){
  const step=2*Math.acos(Math.max(-1,Math.min(1,1-tolerance/radius)));
  if(!(step>0)) return 1;
  return Math.max(1,Math.ceil(sweep/step-1e-9));
}

function arcPoints(a:Point2,m:Point2,b:Point2,tolerance:number,label:string):LoopPoint[]{
  const centre=circumcentre(a,m,b,label);
  const radius=Math.hypot(a[0]-centre[0],a[1]-centre[1]);
  if(!(radius>0)) throw new RangeError(`frame-geometry: ${label} has no radius`);
  const angle=(p:Point2)=>Math.atan2(p[1]-centre[1],p[0]-centre[0]);
  const wrap=(value:number)=>{ const x=value%TAU; return x<0?x+TAU:x; };
  const start=angle(a), toEnd=wrap(angle(b)-start), toMid=wrap(angle(m)-start);
  const ccw=toMid<toEnd, sweep=ccw?toEnd:TAU-toEnd;
  const count=arcSegments(radius,sweep,tolerance);
  const out:LoopPoint[]=[];
  for(let i=0;i<count;i++){
    const t=start+(ccw?sweep:-sweep)*(i/count);
    out.push({u:centre[0]+radius*Math.cos(t),v:centre[1]+radius*Math.sin(t),smooth:i>0});
  }
  return out;
}

function circlePoints(u0:number,v0:number,radius:number,tolerance:number,ccw:boolean):LoopPoint[]{
  const count=Math.max(3,arcSegments(radius,TAU,tolerance));
  const out:LoopPoint[]=[];
  for(let i=0;i<count;i++){
    const t=(ccw?TAU:-TAU)*i/count;
    out.push({u:u0+radius*Math.cos(t),v:v0+radius*Math.sin(t),smooth:true});
  }
  return out;
}

interface OpenCurve { index:number;curve:SectionLine|SectionArc;v0:number;v1:number }

export function sectionLoops(section:SectionProfile,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):SectionLoop[]{
  positive(arcToleranceMm,'arcToleranceMm');
  const name=(section&&section.name)||'section';
  const curves:readonly SectionCurve[]=section&&Array.isArray(section.curves)?section.curves:[];
  if(!curves.length) throw new RangeError(`frame-geometry: ${name} carries no curves`);

  const pool:LoopPoint[]=[];
  const vertexOf=(p:Point2)=>{
    for(let i=0;i<pool.length;i++){
      const q=at(pool,i);
      if(Math.hypot(q.u-p[0],q.v-p[1])<=JOIN_TOLERANCE_MM) return i;
    }
    pool.push({u:p[0],v:p[1],smooth:false});
    return pool.length-1;
  };
  const rings:LoopPoint[][]=[];
  const open:OpenCurve[]=[];
  curves.forEach((curve,index)=>{
    if(curve.t==='circle'){ rings.push(circlePoints(curve.c[0],curve.c[1],positive(curve.r,`${name} curve ${index} radius`),arcToleranceMm,true)); return; }
    const v0=vertexOf(curve.a), v1=vertexOf(curve.b);
    if(v0===v1) throw new RangeError(`frame-geometry: ${name} curve ${index} starts and ends at the same point (${curve.a[0]}, ${curve.a[1]}) - a full turn has to be traced as a circle, not an arc`);
    open.push({index,curve,v0,v1});
  });

  const ends=new Map<number,OpenCurve[]>();
  open.forEach(item=>{
    for(const vertex of [item.v0,item.v1]){
      const list=ends.get(vertex);
      if(list) list.push(item); else ends.set(vertex,[item]);
    }
  });
  for(const [vertex,list] of ends){
    if(list.length===2) continue;
    const p=at(pool,vertex);
    throw new RangeError(`frame-geometry: ${name} does not close - the point (${p.u}, ${p.v}) meets ${list.length} curve end(s) (curve ${list.map(item=>item.index).join(', ')}), and a closed loop needs exactly 2`);
  }

  const used=new Set<number>();
  for(const start of open){
    if(used.has(start.index)) continue;
    const points:LoopPoint[]=[];
    let current=start, from=start.v0, closed=false;
    for(let guard=0;guard<=open.length;guard++){
      used.add(current.index);
      const forward=current.v0===from, to=forward?current.v1:current.v0;
      const a=forward?current.curve.a:current.curve.b, b=forward?current.curve.b:current.curve.a;
      if(current.curve.t==='line') points.push({u:a[0],v:a[1],smooth:false});
      else for(const point of arcPoints(a,current.curve.m,b,arcToleranceMm,`${name} curve ${current.index}`)) points.push(point);
      if(to===start.v0){ closed=true; break; }
      const next=(ends.get(to)||[]).find(item=>!used.has(item.index));
      if(!next){
        const p=at(pool,to);
        throw new RangeError(`frame-geometry: ${name} leaves an open chain at (${p.u}, ${p.v}) - curve ${current.index} ends there and no unused curve carries on`);
      }
      current=next; from=to;
    }
    if(!closed) throw new RangeError(`frame-geometry: ${name} chain from curve ${start.index} did not close within ${open.length} curves`);
    if(points.length<3) throw new RangeError(`frame-geometry: ${name} chain from curve ${start.index} closed on ${points.length} point(s)`);
    rings.push(points);
  }
  if(used.size!==open.length) throw new RangeError(`frame-geometry: ${name} left ${open.length-used.size} curve(s) out of every loop`);

  let outerAt=0;
  const areas=rings.map(points=>loopArea(points));
  areas.forEach((area,index)=>{ if(Math.abs(area)>Math.abs(at(areas,outerAt))) outerAt=index; });
  const outer=at(rings,outerAt);
  rings.forEach((points,index)=>{
    if(index===outerAt) return;
    const stray=points.find(point=>!pointInPoints(outer,point.u,point.v));
    if(stray) throw new RangeError(`frame-geometry: ${name} loop ${index} runs outside the outer boundary at (${stray.u}, ${stray.v}) - this module models one outer profile with voids inside it, not separate islands`);
  });
  rings.forEach((points,index)=>{
    if(index===outerAt) return;
    rings.forEach((other,otherIndex)=>{
      if(otherIndex===outerAt||otherIndex===index) return;
      const first=at(points,0); if(pointInPoints(other,first.u,first.v)) throw new RangeError(`frame-geometry: ${name} loop ${index} sits inside loop ${otherIndex} - a void inside a void is not modelled`);
    });
  });

  return rings.map((points,index): SectionLoop=>{
    const wantCcw=index===outerAt;
    if((at(areas,index)>0)!==wantCcw) points.reverse();
    return {kind:wantCcw?'outer':'hole',points,areaMm2:loopArea(points)};
  }).sort((a,b)=>(a.kind==='outer'?0:1)-(b.kind==='outer'?0:1));
}

export function roundedRectLoop(widthMm:number,heightMm:number,cornerRadiusMm:number,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):LoopPoint[]{
  const halfW=positive(widthMm,'panel width')/2, halfH=positive(heightMm,'panel height')/2;
  const radius=Math.max(0,Math.min(cornerRadiusMm,halfW,halfH));
  if(!(radius>0)) return [{u:halfW,v:-halfH,smooth:false},{u:halfW,v:halfH,smooth:false},{u:-halfW,v:halfH,smooth:false},{u:-halfW,v:-halfH,smooth:false}];
  const count=arcSegments(radius,Math.PI/2,arcToleranceMm);
  const centres:readonly (readonly [number,number])[]=[[halfW-radius,radius-halfH],[halfW-radius,halfH-radius],[radius-halfW,halfH-radius],[radius-halfW,radius-halfH]];
  const points:LoopPoint[]=[];
  centres.forEach((centre,corner)=>{
    const start=-Math.PI/2+corner*Math.PI/2;
    for(let i=0;i<=count;i++){
      const t=start+(Math.PI/2)*(i/count);
      points.push({u:centre[0]+radius*Math.cos(t),v:centre[1]+radius*Math.sin(t),smooth:i>0&&i<count});
    }
  });
  return points;
}

export function panelLoops(panel:PanelSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):SectionLoop[]{
  positive(arcToleranceMm,'arcToleranceMm');
  const outer=roundedRectLoop(panel.widthMm,panel.heightMm,panel.cornerRadiusMm,arcToleranceMm);
  const radius=positive(panel.holeDiaMm,'panel hole diameter')/2;
  const loops:SectionLoop[]=[{kind:'outer',points:outer,areaMm2:loopArea(outer)}];
  (panel.holes||[]).forEach(hole=>{
    const points=circlePoints(hole.u,hole.v,radius,arcToleranceMm,false);
    loops.push({kind:'hole',points,areaMm2:loopArea(points)});
  });
  return loops;
}

export function plateSection(plate:PanelSpec&{ringWidthMm?:number;ringWidthVMm?:number}):SectionProfile{
  const rect=(hw:number,hh:number,r:number):SectionCurve[]=>{
    const k=Math.max(0,Math.min(r,hw,hh)), s=k*Math.SQRT1_2, cu=hw-k, cv=hh-k;
    const out:SectionCurve[]=[{t:'line',a:[-cu,-hh],b:[cu,-hh]},{t:'line',a:[hw,-cv],b:[hw,cv]},{t:'line',a:[cu,hh],b:[-cu,hh]},{t:'line',a:[-hw,cv],b:[-hw,-cv]}];
    if(k>0) out.push({t:'arc',a:[cu,-hh],m:[cu+s,-cv-s],b:[hw,-cv]},{t:'arc',a:[hw,cv],m:[cu+s,cv+s],b:[cu,hh]},
      {t:'arc',a:[-cu,hh],m:[-cu-s,cv+s],b:[-hw,cv]},{t:'arc',a:[-hw,-cv],m:[-cu-s,-cv-s],b:[-cu,-hh]});
    return out;
  };
  const w=plate.widthMm/2, h=plate.heightMm/2, curves=rect(w,h,plate.cornerRadiusMm);
  if(plate.ringWidthMm!==undefined){
    const ru=plate.ringWidthMm, rv=plate.ringWidthVMm??ru;
    if(w>ru&&h>rv) curves.push(...rect(w-ru,h-rv,0));
  }
  plate.holes.forEach(hole=>curves.push({t:'circle',c:[hole.u,hole.v],r:plate.holeDiaMm/2}));
  return {name:'plate',curves};
}

export interface PlateWindow { u:readonly [number,number];v:readonly [number,number] }

function clipLoop(points:readonly LoopPoint[],inside:(p:LoopPoint)=>boolean,cut:(a:LoopPoint,b:LoopPoint)=>LoopPoint):LoopPoint[]{
  const out:LoopPoint[]=[];
  points.forEach((point,i)=>{
    const previous=at(points,(i+points.length-1)%points.length);
    const now=inside(point), before=inside(previous);
    if(now!==before) out.push(cut(previous,point));
    if(now) out.push(point);
  });
  return out;
}

export function panelWindowOutline(panel:PanelSpec,window:PlateWindow,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):LoopPoint[]{
  positive(arcToleranceMm,'arcToleranceMm');
  const halfW=positive(panel.widthMm,'panel width')/2, halfH=positive(panel.heightMm,'panel height')/2;
  const [u0,u1]=window.u, [v0,v1]=window.v;
  if(!(u0<u1&&v0<v1)||u1<=-halfW||u0>=halfW||v1<=-halfH||v0>=halfH) return [];
  let outer=roundedRectLoop(panel.widthMm,panel.heightMm,panel.cornerRadiusMm,arcToleranceMm);
  const lerp=(a:LoopPoint,b:LoopPoint,t:number):LoopPoint=>({u:a.u+(b.u-a.u)*t,v:a.v+(b.v-a.v)*t,smooth:false});
  if(u0>-halfW) outer=clipLoop(outer,p=>p.u>=u0,(a,b)=>lerp(a,b,(u0-a.u)/(b.u-a.u)));
  if(u1<halfW) outer=clipLoop(outer,p=>p.u<=u1,(a,b)=>lerp(a,b,(u1-a.u)/(b.u-a.u)));
  if(v0>-halfH) outer=clipLoop(outer,p=>p.v>=v0,(a,b)=>lerp(a,b,(v0-a.v)/(b.v-a.v)));
  if(v1<halfH) outer=clipLoop(outer,p=>p.v<=v1,(a,b)=>lerp(a,b,(v1-a.v)/(b.v-a.v)));
  outer=outer.filter((p,i)=>{ const q=at(outer,(i+1)%outer.length); return Math.hypot(q.u-p.u,q.v-p.v)>JOIN_TOLERANCE_MM; });
  return outer.length>=3&&loopArea(outer)>AREA_EPS?outer:[];
}

export function panelWindowLoops(panel:PanelSpec,window:PlateWindow,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):SectionLoop[]{
  const outer=panelWindowOutline(panel,window,arcToleranceMm);
  if(!outer.length) throw new RangeError('frame-geometry: the window leaves no plate');
  const [u0,u1]=window.u, [v0,v1]=window.v;
  const loops:SectionLoop[]=[{kind:'outer',points:outer,areaMm2:loopArea(outer)}];
  const radius=positive(panel.holeDiaMm,'panel hole diameter')/2;
  (panel.holes||[]).forEach(hole=>{
    const inside=hole.u-radius>=u0&&hole.u+radius<=u1&&hole.v-radius>=v0&&hole.v+radius<=v1;
    const outside=hole.u+radius<=u0||hole.u-radius>=u1||hole.v+radius<=v0||hole.v-radius>=v1;
    if(!inside&&!outside) throw new RangeError(`frame-geometry: the window cuts through the hole at (${hole.u}, ${hole.v})`);
    if(!inside) return;
    const points=circlePoints(hole.u,hole.v,radius,arcToleranceMm,false);
    loops.push({kind:'hole',points,areaMm2:loopArea(points)});
  });
  return loops;
}

export function panelWindowMesh(panel:PanelSpec,window:PlateWindow,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):MeshData{
  return prismMesh(panelWindowLoops(panel,window,arcToleranceMm),panel.thicknessMm,'edge','face');
}

export interface GasketSpec extends PanelSpec { ringWidthMm:number;ringWidthVMm?:number }

export function gasketLoops(gasket:GasketSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):SectionLoop[]{
  const {ringV,innerW,innerH}=gasketFrame(gasket);
  const radius=positive(gasket.holeDiaMm,'gasket hole diameter')/2;
  const stray=(gasket.holes||[]).find(hole=>Math.abs(hole.u)-radius<innerW/2&&Math.abs(hole.v)-radius<innerH/2);
  if(stray) throw new RangeError(`frame-geometry: the hole at (${stray.u}, ${stray.v}) is not in the gasket ring - a hole in the opening has no material to cut`);
  const loops=panelLoops(gasket,arcToleranceMm);
  const halfW=gasket.widthMm/2, seamV=gasket.heightMm/2-ringV;
  const outer=at(loops,0).points, split:LoopPoint[]=[];
  outer.forEach((point,index)=>{
    split.push(point);
    const next=at(outer,(index+1)%outer.length);
    const onSide=(u:number)=>Math.abs(point.u-u)<1e-9&&Math.abs(next.u-u)<1e-9;
    if(onSide(halfW)&&next.v>point.v) split.push({u:halfW,v:-seamV,smooth:false},{u:halfW,v:seamV,smooth:false});
    else if(onSide(-halfW)&&next.v<point.v) split.push({u:-halfW,v:seamV,smooth:false},{u:-halfW,v:-seamV,smooth:false});
  });
  if(split.length!==outer.length+4) throw new RangeError('frame-geometry: the gasket outline has no straight side to split at the seam lines');
  loops[0]={kind:'outer',points:split,areaMm2:loopArea(split)};
  const inner=roundedRectLoop(innerW,innerH,0,arcToleranceMm).slice().reverse();
  loops.splice(1,0,{kind:'hole',points:inner,areaMm2:loopArea(inner)});
  return loops;
}

function gasketFrame(gasket:GasketSpec){
  const ringU=positive(gasket.ringWidthMm,'gasket ring width');
  const ringV=gasket.ringWidthVMm===undefined?ringU:positive(gasket.ringWidthVMm,'gasket ring width across');
  const innerW=positive(gasket.widthMm,'gasket width')-2*ringU, innerH=positive(gasket.heightMm,'gasket height')-2*ringV;
  if(!(innerW>0&&innerH>0)) throw new RangeError(`frame-geometry: a ${gasket.widthMm}x${gasket.heightMm} gasket has no opening left inside a ${ringU}/${ringV} mm ring`);
  return {ringU,ringV,innerW,innerH};
}

function gasketCap(gasket:GasketSpec,loops:readonly SectionLoop[]):{points:LoopPoint[];triangles:number[]}{
  const {ringV,innerW}=gasketFrame(gasket);
  const halfW=gasket.widthMm/2, seamV=gasket.heightMm/2-ringV, innerU=innerW/2;
  const outer=at(loops,0).points;
  const pointAt=(u:number,v:number)=>outer.findIndex(point=>Math.abs(point.u-u)<1e-9&&Math.abs(point.v-v)<1e-9);
  const arc=(from:number,to:number)=>{ const out:LoopPoint[]=[]; for(let i=from;;i=(i+1)%outer.length){ out.push(at(outer,i)); if(i===to) break; } return out; };
  const corner=(u:number,v:number):LoopPoint=>({u,v,smooth:false});
  const strips:{outline:LoopPoint[];test:(u:number,v:number)=>boolean}[]=[
    {outline:[...arc(pointAt(halfW,seamV),pointAt(-halfW,seamV)),corner(-innerU,seamV),corner(innerU,seamV)],test:(_u,v)=>v>seamV},
    {outline:[...arc(pointAt(-halfW,-seamV),pointAt(halfW,-seamV)),corner(innerU,-seamV),corner(-innerU,-seamV)],test:(_u,v)=>v< -seamV},
    {outline:[corner(innerU,-seamV),corner(halfW,-seamV),corner(halfW,seamV),corner(innerU,seamV)],test:(u,v)=>u>0&&Math.abs(v)<=seamV},
    {outline:[corner(-halfW,-seamV),corner(-innerU,-seamV),corner(-innerU,seamV),corner(-halfW,seamV)],test:(u,v)=>u<0&&Math.abs(v)<=seamV}
  ];
  const holes=loops.slice(2);
  const points:LoopPoint[]=[], triangles:number[]=[];
  const claimed=new Set<number>();
  strips.forEach(strip=>{
    const flat:LoopPoint[]=[];
    const ids=(list:readonly LoopPoint[])=>list.map(point=>{ flat.push(point); return flat.length-1; });
    const outline=ids(strip.outline);
    const voids:number[][]=[];
    holes.forEach((loop,index)=>{
      const cu=loop.points.reduce((sum,point)=>sum+point.u,0)/loop.points.length;
      const cv=loop.points.reduce((sum,point)=>sum+point.v,0)/loop.points.length;
      if(claimed.has(index)||!strip.test(cu,cv)) return;
      const outside=loop.points.find(point=>!pointInPoints(strip.outline,point.u,point.v));
      if(outside) throw new RangeError(`frame-geometry: the gasket hole at (${cu}, ${cv}) crosses a seam of the ring`);
      claimed.add(index); voids.push(ids(loop.points));
    });
    const offset=points.length;
    flat.forEach(point=>points.push(point));
    earClip(flat,bridgeHoles(flat,outline,voids)).forEach(index=>triangles.push(offset+index));
  });
  if(claimed.size!==holes.length) throw new RangeError(`frame-geometry: ${holes.length-claimed.size} gasket hole(s) fell in no strip of the ring`);
  return {points,triangles};
}

const crossAt=(points:readonly LoopPoint[],a:number,b:number,c:number)=>{
  const p=at(points,a), q=at(points,b), r=at(points,c);
  return (q.u-p.u)*(r.v-p.v)-(q.v-p.v)*(r.u-p.u);
};

const inTriangle=(points:readonly LoopPoint[],a:number,b:number,c:number,p:number)=>
  crossAt(points,a,b,p)>=0&&crossAt(points,b,c,p)>=0&&crossAt(points,c,a,p)>=0;

function segmentsCross(points:readonly LoopPoint[],a:number,b:number,c:number,d:number){
  if(a===c||a===d||b===c||b===d) return false;
  const d1=crossAt(points,a,b,c), d2=crossAt(points,a,b,d), d3=crossAt(points,c,d,a), d4=crossAt(points,c,d,b);
  return ((d1>0&&d2<0)||(d1<0&&d2>0))&&((d3>0&&d4<0)||(d3<0&&d4>0));
}

function onSegment(points:readonly LoopPoint[],a:number,b:number,p:number){
  if(p===a||p===b) return false;
  const pa=at(points,a), pb=at(points,b), pp=at(points,p);
  const du=pb.u-pa.u, dv=pb.v-pa.v, len=Math.hypot(du,dv);
  if(!(len>0)) return false;
  if(Math.abs(du*(pp.v-pa.v)-dv*(pp.u-pa.u))>TOUCH_EPS*len) return false;
  const t=((pp.u-pa.u)*du+(pp.v-pa.v)*dv)/(len*len);
  return t>0&&t<1;
}

function bridgeIsClear(points:readonly LoopPoint[],ring:readonly number[],hole:readonly number[],pending:readonly (readonly number[])[],m:number,p:number){
  const rings=[ring,hole,...pending];
  for(const loop of rings){
    for(let i=0,n=loop.length,j=n-1;i<n;j=i++){
      const vi=at(loop,i);
      if(segmentsCross(points,m,p,at(loop,j),vi)) return false;
      if(onSegment(points,m,p,vi)) return false;
    }
  }
  const pm=at(points,m), pq=at(points,p);
  const mid={u:(pm.u+pq.u)/2,v:(pm.v+pq.v)/2};
  const ringPoints=ring.map(index=>at(points,index));
  if(!pointInPoints(ringPoints,mid.u,mid.v)) return false;
  for(const loop of [hole,...pending]){
    if(pointInPoints(loop.map(index=>at(points,index)),mid.u,mid.v)) return false;
  }
  return true;
}

function spliceHole(points:readonly LoopPoint[],ring:readonly number[],hole:readonly number[],from:number,pending:readonly (readonly number[])[]){
  const m=at(hole,from), pm=at(points,m);
  const used=new Map<number,number>();
  ring.forEach(vertex=>used.set(vertex,(used.get(vertex)||0)+1));
  const candidates=ring.map((vertex,k)=>({k,vertex,d:(at(points,vertex).u-pm.u)**2+(at(points,vertex).v-pm.v)**2}))
    .sort((a,b)=>a.d-b.d||a.k-b.k);
  for(const candidate of candidates){
    if(candidate.vertex===m) continue;
    if((used.get(candidate.vertex)||0)>1) continue;
    if(!bridgeIsClear(points,ring,hole,pending,m,candidate.vertex)) continue;
    const walk=hole.slice(from).concat(hole.slice(0,from));
    return [...ring.slice(0,candidate.k+1),...walk,m,candidate.vertex,...ring.slice(candidate.k+1)];
  }
  throw new RangeError(`frame-geometry: no clear bridge from the void at (${pm.u}, ${pm.v}) back to the outline`);
}

function bridgeHoles(points:readonly LoopPoint[],outer:readonly number[],holes:readonly (readonly number[])[]){
  if(!holes.length) return outer.slice();
  const leftmost=(hole:readonly number[])=>{
    let best=0;
    for(let i=1;i<hole.length;i++){
      const p=at(points,at(hole,i)), q=at(points,at(hole,best));
      if(p.u<q.u||(p.u===q.u&&p.v<q.v)) best=i;
    }
    return best;
  };
  const order=holes.map((hole,index)=>({index,at:leftmost(hole)}))
    .sort((a,b)=>{
      const p=at(points,at(at(holes,a.index),a.at)), q=at(points,at(at(holes,b.index),b.at));
      return p.u-q.u||p.v-q.v||a.index-b.index;
    });
  let ring=outer.slice();
  order.forEach((entry,step)=>{
    ring=spliceHole(points,ring,at(holes,entry.index),entry.at,order.slice(step+1).map(rest=>at(holes,rest.index)));
  });
  return ring;
}

function isEar(points:readonly LoopPoint[],list:readonly number[],i:number){
  const n=list.length;
  const a=at(list,(i+n-1)%n), b=at(list,i), c=at(list,(i+1)%n);
  if(crossAt(points,a,b,c)<=AREA_EPS) return false;
  for(const p of list){
    if(p===a||p===b||p===c) continue;
    if(inTriangle(points,a,b,c,p)) return false;
  }
  return true;
}

function earClip(points:readonly LoopPoint[],ring:readonly number[]){
  const list=ring.slice();
  const out:number[]=[];
  let cursor=0, lap=0;
  while(list.length>3){
    const n=list.length;
    if(isEar(points,list,cursor)){
      out.push(at(list,(cursor+n-1)%n),at(list,cursor),at(list,(cursor+1)%n));
      list.splice(cursor,1);
      if(cursor>=list.length) cursor=0;
      lap=0;
      continue;
    }
    cursor=(cursor+1)%n;
    if(++lap<=n) continue;
    const flat=list.findIndex((_,k)=>Math.abs(crossAt(points,at(list,(k+list.length-1)%list.length),at(list,k),at(list,(k+1)%list.length)))<=AREA_EPS);
    if(flat<0) throw new RangeError(`frame-geometry: ear clipping stalled with ${list.length} points left - the outline is not a simple polygon`);
    list.splice(flat,1);
    cursor=0; lap=0;
  }
  if(list.length===3){ const a=at(list,0), b=at(list,1), c=at(list,2); if(crossAt(points,a,b,c)>AREA_EPS) out.push(a,b,c); }
  return out;
}

interface Wall { nu:number;nv:number }

function prismMesh(loops:readonly SectionLoop[],lengthMm:number,wallMaterial:string,capMaterial:string,cap:{points:LoopPoint[];triangles:number[]}|null=null):MeshData{
  positive(lengthMm,'length');
  const outerLoops=loops.filter(loop=>loop.kind==='outer');
  if(outerLoops.length!==1) throw new RangeError(`frame-geometry: a prism needs exactly one outer loop, got ${outerLoops.length}`);

  const flat:LoopPoint[]=[];
  const outer:number[]=[], holes:number[][]=[];
  loops.forEach(loop=>{
    const ids=loop.points.map(point=>{ flat.push(point); return flat.length-1; });
    if(loop.kind==='outer') outer.push(...ids); else holes.push(ids);
  });
  const capPoints=cap?cap.points:flat;
  const capTriangles=cap?cap.triangles:earClip(flat,bridgeHoles(flat,outer,holes));

  const positions:number[]=[], normals:number[]=[], indices:number[]=[];
  const push=(u:number,v:number,z:number,nu:number,nv:number,nz:number)=>{
    positions.push(u,v,z); normals.push(nu,nv,nz);
    return positions.length/3-1;
  };

  loops.forEach(loop=>{
    const points=loop.points, n=points.length;
    const walls:Wall[]=[];
    for(let i=0;i<n;i++){
      const p=at(points,i), q=at(points,(i+1)%n);
      const du=q.u-p.u, dv=q.v-p.v, len=Math.hypot(du,dv);
      if(!(len>0)) throw new RangeError(`frame-geometry: a loop doubles back on itself at (${p.u}, ${p.v})`);
      walls.push({nu:dv/len,nv:-du/len});
    }
    const blended=points.map((point,i)=>{
      if(!point.smooth) return null;
      const before=at(walls,(i+n-1)%n), after=at(walls,i);
      const nu=before.nu+after.nu, nv=before.nv+after.nv, len=Math.hypot(nu,nv);
      return len>0?{nu:nu/len,nv:nv/len}:after;
    });
    for(let i=0;i<n;i++){
      const next=(i+1)%n, p=at(points,i), q=at(points,next), wall=at(walls,i);
      const a=blended[i]||wall, b=blended[next]||wall;
      const v0=push(p.u,p.v,0,a.nu,a.nv,0);
      const v1=push(q.u,q.v,0,b.nu,b.nv,0);
      const v2=push(q.u,q.v,lengthMm,b.nu,b.nv,0);
      const v3=push(p.u,p.v,lengthMm,a.nu,a.nv,0);
      indices.push(v0,v1,v2,v0,v2,v3);
    }
  });
  const wallIndices=indices.length;

  const bottom=positions.length/3;
  capPoints.forEach(point=>push(point.u,point.v,0,0,0,-1));
  const top=positions.length/3;
  capPoints.forEach(point=>push(point.u,point.v,lengthMm,0,0,1));
  for(let i=0;i<capTriangles.length;i+=3){
    const a=at(capTriangles,i), b=at(capTriangles,i+1), c=at(capTriangles,i+2);
    indices.push(bottom+a,bottom+c,bottom+b);
    indices.push(top+a,top+b,top+c);
  }

  return {
    positions:Float32Array.from(positions),
    normals:Float32Array.from(normals),
    indices:Uint32Array.from(indices),
    groups:[
      {start:0,count:wallIndices,material:wallMaterial},
      {start:wallIndices,count:indices.length-wallIndices,material:capMaterial}
    ]
  };
}

export function extrusionMesh(section:SectionProfile,lengthMm:number,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):MeshData{
  return prismMesh(sectionLoops(section,arcToleranceMm),lengthMm,'body','cutEnd');
}

export interface RailHoles {
  zMm:readonly number[];
  throughDiaMm:number;counterboreDiaMm:number;
  counterboreDepthMm:number;
  leadInChamferMm:number;
}
export interface RailSpec { section:SectionProfile;lengthMm:number;holes:RailHoles }

const FACE_TOLERANCE_MM=1e-6;
const MIN_BORE_SEGMENTS=12;

export function railMesh(rail:RailSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):MeshData{
  const name=(rail.section&&rail.section.name)||'rail section';
  const lengthMm=positive(rail.lengthMm,'rail length');
  const loops=sectionLoops(rail.section,arcToleranceMm);
  const voids=loops.filter(loop=>loop.kind!=='outer');
  if(voids.length) throw new RangeError(`frame-geometry: a rail is swept from ONE solid outline, and ${name} carries ${voids.length} void(s) - a closed section with a cavity would need the cavity walls cut by the bores as well`);
  const outline=at(loops,0).points, n=outline.length;
  const topV=Math.max(...outline.map(point=>point.v)), botV=Math.min(...outline.map(point=>point.v));

  const bandAt=(v:number,label:string)=>{
    const found:number[]=[];
    for(let i=0;i<n;i++){
      const p=at(outline,i), q=at(outline,(i+1)%n);
      if(Math.abs(p.v-v)<=FACE_TOLERANCE_MM&&Math.abs(q.v-v)<=FACE_TOLERANCE_MM) found.push(i);
    }
    if(found.length!==1) throw new RangeError(`frame-geometry: ${name} has ${found.length} straight segments on its ${label} face plane (v = ${v}), and a rail needs exactly one`);
    return at(found,0);
  };
  const topBand=bandAt(topV,'top'), botBand=bandAt(botV,'mounting');
  const bandSpan=(index:number)=>{
    const p=at(outline,index), q=at(outline,(index+1)%n);
    return [Math.min(p.u,q.u),Math.max(p.u,q.u)] as const;
  };
  const [topMinU,topMaxU]=bandSpan(topBand), [botMinU,botMaxU]=bandSpan(botBand);

  const throughR=positive(rail.holes.throughDiaMm,'rail through-hole diameter')/2;
  const counterboreR=positive(rail.holes.counterboreDiaMm,'rail counterbore diameter')/2;
  if(counterboreR<=throughR) throw new RangeError(`frame-geometry: ${name}'s counterbore (${rail.holes.counterboreDiaMm} mm) has to be wider than its through-hole (${rail.holes.throughDiaMm} mm)`);
  const chamfer=rail.holes.leadInChamferMm||0;
  if(!(chamfer>=0)) throw new RangeError(`frame-geometry: ${name}'s lead-in chamfer must be zero or more, got ${String(rail.holes.leadInChamferMm)}`);
  const floorV=topV-positive(rail.holes.counterboreDepthMm,'rail counterbore depth');
  if(floorV<=botV+chamfer) throw new RangeError(`frame-geometry: ${name}'s ${rail.holes.counterboreDepthMm} mm counterbore reaches its mounting face - there is no through-bore left under it`);
  const mouthR=counterboreR+chamfer, exitR=throughR+chamfer;
  if(mouthR>=Math.min(-topMinU,topMaxU)-FACE_TOLERANCE_MM) throw new RangeError(`frame-geometry: a ${2*mouthR} mm counterbore mouth runs off ${name}'s ${topMaxU-topMinU} mm top face`);
  if(exitR>=Math.min(-botMinU,botMaxU)-FACE_TOLERANCE_MM) throw new RangeError(`frame-geometry: a ${2*exitR} mm bore exit runs off ${name}'s ${botMaxU-botMinU} mm mounting face`);
  const holesZ=(rail.holes.zMm||[]).map((value,index)=>{
    if(typeof value!=='number'||!Number.isFinite(value)) throw new RangeError(`frame-geometry: ${name} hole ${index+1} sits at ${String(value)}`);
    if(value-mouthR<0||value+mouthR>lengthMm) throw new RangeError(`frame-geometry: ${name} hole ${index+1} at ${value} mm runs off a ${lengthMm} mm rail`);
    return value;
  });

  const segments=Math.max(MIN_BORE_SEGMENTS,arcSegments(mouthR,TAU,arcToleranceMm));
  const angles=Array.from({length:segments},(_,i)=>TAU*i/segments);
  const cosines=angles.map(Math.cos), sines=angles.map(Math.sin);

  const positions:number[]=[], normals:number[]=[], body:number[]=[], caps:number[]=[];
  const push=(x:number,y:number,z:number,nx:number,ny:number,nz:number)=>{
    positions.push(x,y,z); normals.push(nx,ny,nz);
    return positions.length/3-1;
  };

  const walls:Wall[]=[];
  for(let i=0;i<n;i++){
    const p=at(outline,i), q=at(outline,(i+1)%n);
    const du=q.u-p.u, dv=q.v-p.v, len=Math.hypot(du,dv);
    if(!(len>0)) throw new RangeError(`frame-geometry: ${name} doubles back on itself at (${p.u}, ${p.v})`);
    walls.push({nu:dv/len,nv:-du/len});
  }
  const blended=outline.map((point,i)=>{
    if(!point.smooth) return null;
    const before=at(walls,(i+n-1)%n), after=at(walls,i);
    const nu=before.nu+after.nu, nv=before.nv+after.nv, len=Math.hypot(nu,nv);
    return len>0?{nu:nu/len,nv:nv/len}:after;
  });
  for(let i=0;i<n;i++){
    if(i===topBand||i===botBand) continue;
    const next=(i+1)%n, p=at(outline,i), q=at(outline,next), wall=at(walls,i);
    const a=blended[i]||wall, b=blended[next]||wall;
    const v0=push(p.u,p.v,0,a.nu,a.nv,0);
    const v1=push(q.u,q.v,0,b.nu,b.nv,0);
    const v2=push(q.u,q.v,lengthMm,b.nu,b.nv,0);
    const v3=push(p.u,p.v,lengthMm,a.nu,a.nv,0);
    body.push(v0,v1,v2,v0,v2,v3);
  }

  const ring=(radius:number,z0:number,swap:boolean)=>{
    const points:LoopPoint[]=angles.map((_,k)=>({u:z0+radius*at(sines,k),v:radius*at(cosines,k),smooth:true}));
    const turned=swap?points.map(point=>({u:point.v,v:point.u,smooth:true})).reverse():points;
    return turned;
  };
  const face=(minU:number,maxU:number,radius:number,swap:boolean,v:number,ny:number)=>{
    const outer:LoopPoint[]=swap
      ?[{u:minU,v:0,smooth:false},{u:maxU,v:0,smooth:false},{u:maxU,v:lengthMm,smooth:false},{u:minU,v:lengthMm,smooth:false}]
      :[{u:0,v:minU,smooth:false},{u:lengthMm,v:minU,smooth:false},{u:lengthMm,v:maxU,smooth:false},{u:0,v:maxU,smooth:false}];
    const flat:LoopPoint[]=[];
    const ids=(list:readonly LoopPoint[])=>list.map(point=>{ flat.push(point); return flat.length-1; });
    const outline2D=ids(outer);
    const voidIds=holesZ.map(z=>ids(ring(radius,z,swap)));
    const triangles=earClip(flat,bridgeHoles(flat,outline2D,voidIds));
    const base=positions.length/3;
    flat.forEach(point=>{ const [u,z]=swap?[point.u,point.v]:[point.v,point.u]; push(u,v,z,0,ny,0); });
    triangles.forEach(index=>body.push(base+index));
  };
  face(topMinU,topMaxU,mouthR,false,topV,1);
  face(botMinU,botMaxU,exitR,true,botV,-1);

  const ringVertices=(z:number,radius:number,v:number,normal:(k:number)=>readonly [number,number,number])=>
    angles.map((_,k)=>{ const [nx,ny,nz]=normal(k); return push(radius*at(cosines,k),v,z+radius*at(sines,k),nx,ny,nz); });
  const radial=(k:number)=>[-at(cosines,k),0,-at(sines,k)] as const;
  const SLOPE=Math.SQRT1_2;
  const sloped=(sign:number)=>(k:number)=>[-at(cosines,k)*SLOPE,sign*SLOPE,-at(sines,k)*SLOPE] as const;
  const flatUp=()=>[0,1,0] as const;
  const strip=(upper:readonly number[],lower:readonly number[])=>{
    for(let k=0;k<segments;k++){
      const next=(k+1)%segments;
      body.push(at(upper,k),at(lower,k),at(lower,next),at(upper,k),at(lower,next),at(upper,next));
    }
  };
  holesZ.forEach(z=>{
    const mouth=ringVertices(z,mouthR,topV,chamfer>0?sloped(1):radial);
    const boreTop=ringVertices(z,throughR,floorV,flatUp);
    const counterboreBottom=ringVertices(z,counterboreR,floorV,radial);
    const exit=ringVertices(z,exitR,botV,chamfer>0?sloped(-1):radial);
    if(chamfer>0){
      const counterboreTop=ringVertices(z,counterboreR,topV-chamfer,radial);
      strip(mouth,counterboreTop);
      strip(counterboreTop,counterboreBottom);
      const boreBottom=ringVertices(z,throughR,botV+chamfer,radial);
      strip(ringVertices(z,throughR,floorV,radial),boreBottom);
      strip(boreBottom,exit);
    }else{
      strip(mouth,counterboreBottom);
      strip(ringVertices(z,throughR,floorV,radial),exit);
    }
    const floorOuter=ringVertices(z,counterboreR,floorV,flatUp);
    for(let k=0;k<segments;k++){
      const next=(k+1)%segments;
      body.push(at(boreTop,k),at(floorOuter,next),at(floorOuter,k),at(boreTop,k),at(boreTop,next),at(floorOuter,next));
    }
  });

  const capFlat:LoopPoint[]=[];
  const capOutline=outline.map(point=>{ capFlat.push(point); return capFlat.length-1; });
  const capTriangles=earClip(capFlat,capOutline);
  const bottom=positions.length/3;
  capFlat.forEach(point=>push(point.u,point.v,0,0,0,-1));
  const top=positions.length/3;
  capFlat.forEach(point=>push(point.u,point.v,lengthMm,0,0,1));
  for(let i=0;i<capTriangles.length;i+=3){
    const a=at(capTriangles,i), b=at(capTriangles,i+1), c=at(capTriangles,i+2);
    caps.push(bottom+a,bottom+c,bottom+b);
    caps.push(top+a,top+b,top+c);
  }

  const indices=[...body,...caps];
  return {
    positions:Float32Array.from(positions),
    normals:Float32Array.from(normals),
    indices:Uint32Array.from(indices),
    groups:[
      {start:0,count:body.length,material:'body'},
      {start:body.length,count:caps.length,material:'cutEnd'}
    ]
  };
}

export function panelMesh(panel:PanelSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):MeshData{
  return prismMesh(panelLoops(panel,arcToleranceMm),panel.thicknessMm,'edge','face');
}

export function gasketMesh(gasket:GasketSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):MeshData{
  const loops=gasketLoops(gasket,arcToleranceMm);
  return prismMesh(loops,gasket.thicknessMm,'edge','face',gasketCap(gasket,loops));
}

export function gasketStripLoops(strip:PanelSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):SectionLoop[]{
  const halfW=positive(strip.widthMm,'gasket strip length')/2, halfH=positive(strip.heightMm,'gasket strip width')/2;
  const radius=positive(strip.holeDiaMm,'gasket strip hole diameter')/2;
  const stray=(strip.holes||[]).find(hole=>Math.abs(hole.u)+radius>halfW||Math.abs(hole.v)+radius>halfH);
  if(stray) throw new RangeError(`frame-geometry: the hole at (${stray.u}, ${stray.v}) is not on the gasket strip`);
  return panelLoops({...strip,cornerRadiusMm:0},arcToleranceMm);
}

export function gasketStripMesh(strip:PanelSpec,arcToleranceMm:number=DEFAULT_ARC_TOLERANCE_MM):MeshData{
  return prismMesh(gasketStripLoops(strip,arcToleranceMm),strip.thicknessMm,'edge','face');
}

export const triangleCount=(mesh:MeshData)=>mesh.indices.length/3;

export function meshVolumeMm3(mesh:MeshData){
  const {positions,indices}=mesh;
  let sum=0;
  for(let i=0;i<indices.length;i+=3){
    const a=at(indices,i)*3, b=at(indices,i+1)*3, c=at(indices,i+2)*3;
    const ax=at(positions,a), ay=at(positions,a+1), az=at(positions,a+2);
    const bx=at(positions,b), by=at(positions,b+1), bz=at(positions,b+2);
    const cx=at(positions,c), cy=at(positions,c+1), cz=at(positions,c+2);
    sum+=ax*(by*cz-bz*cy)-ay*(bx*cz-bz*cx)+az*(bx*cy-by*cx);
  }
  return sum/6;
}

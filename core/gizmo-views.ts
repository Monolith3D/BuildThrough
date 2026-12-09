export type Quat=[number,number,number,number];
export type CameraDirection=string|StoredRotation;
interface StoredRotation { r:Quat }
export function storedRotation(value:unknown):Quat|null {
  if(!value||typeof value!=='object'||Array.isArray(value)||!Object.hasOwn(value,'r')||Object.keys(value).some(k=>k!=='r')) return null;
  const raw=(value as {r?:unknown}).r;
  if(!Array.isArray(raw)||raw.length!==4) return null;
  const r:unknown[]=raw;
  if(!r.every((v):v is number=>typeof v==='number'&&Number.isFinite(v))||Math.abs(Math.hypot(...r)-1)>1e-6) return null;
  return [...r] as Quat;
}
export type Vec3=[number,number,number];
export type GizmoFace='TOP'|'BOTTOM'|'FRONT'|'BACK'|'LEFT'|'RIGHT';
type GizmoTurn='tip-up'|'tip-down'|'spin-left'|'spin-right'|'roll-cw'|'roll-ccw';
const GIZMO_TURNS:readonly GizmoTurn[]=['tip-up','tip-down','spin-left','spin-right','roll-cw','roll-ccw'];

const D2R=Math.PI/180, R2D=180/Math.PI;
export const GIZMO_CAMERA:Vec3=[-0.5,Math.SQRT1_2,0.5];

export const GIZMO_FACES:readonly {label:GizmoFace;n:Vec3;r:Vec3;u:Vec3}[]=[
  {label:'FRONT',n:[0,0,1],r:[1,0,0],u:[0,1,0]},
  {label:'BACK',n:[0,0,-1],r:[-1,0,0],u:[0,1,0]},
  {label:'RIGHT',n:[1,0,0],r:[0,0,-1],u:[0,1,0]},
  {label:'LEFT',n:[-1,0,0],r:[0,0,1],u:[0,1,0]},
  {label:'TOP',n:[0,1,0],r:[1,0,0],u:[0,0,-1]},
  {label:'BOTTOM',n:[0,-1,0],r:[1,0,0],u:[0,0,1]},
];
const faceNormal=(face:GizmoFace):Vec3=>[...(GIZMO_FACES.find(f=>f.label===face)?.n??[0,1,0])] as Vec3;

function gizmoOrbit(n:Vec3,r:Vec3,u:Vec3,gx:number,gy:number):[number,number]{
  const d=[n[0]+gx*r[0]+gy*u[0],n[1]+gx*r[1]+gy*u[1],n[2]+gx*r[2]+gy*u[2]];
  const L=Math.hypot(d[0] as number,d[1] as number,d[2] as number);
  const th=Math.atan2((d[0] as number)/L,(d[2] as number)/L)*R2D, ph=Math.acos(Math.max(-1,Math.min(1,(d[1] as number)/L)))*R2D;
  return [Number(th.toFixed(1)),Number(ph.toFixed(1))];
}
function directionOf(thDeg:number,phDeg:number):Vec3{
  const th=thDeg*D2R, ph=Math.max(0.5,Math.min(179.5,phDeg))*D2R;
  return [Math.sin(ph)*Math.sin(th),Math.cos(ph),Math.sin(ph)*Math.cos(th)];
}

const dot=(a:Vec3,b:Vec3)=>a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const len=(a:Vec3)=>Math.hypot(a[0],a[1],a[2]);
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit=(a:Vec3):Vec3=>{ const l=len(a)||1; return [a[0]/l,a[1]/l,a[2]/l]; };
export function qmul(a:Quat,b:Quat):Quat{
  const [ax,ay,az,aw]=a, [bx,by,bz,bw]=b;
  return [ax*bw+aw*bx+ay*bz-az*by, ay*bw+aw*by+az*bx-ax*bz, az*bw+aw*bz+ax*by-ay*bx, aw*bw-ax*bx-ay*by-az*bz];
}
const qnorm=(q:Quat):Quat=>{ const l=Math.hypot(...q)||1; return [q[0]/l,q[1]/l,q[2]/l,q[3]/l]; };
export function qaxis(axis:Vec3,angle:number):Quat{
  const a=unit(axis), s=Math.sin(angle/2);
  return [a[0]*s,a[1]*s,a[2]*s,Math.cos(angle/2)];
}
function qarc(from:Vec3,to:Vec3):Quat{
  let r=dot(from,to)+1;
  let q:Quat;
  if(r<1e-8){
    r=0;
    q=Math.abs(from[0])>Math.abs(from[2])?[-from[1],from[0],0,r]:[0,-from[2],from[1],r];
  }else{
    const c=cross(from,to);
    q=[c[0],c[1],c[2],r];
  }
  return qnorm(q);
}
export function qrotate(q:Quat,v:Vec3):Vec3{
  const [qx,qy,qz,qw]=q, [vx,vy,vz]=v;
  const tx=2*(qy*vz-qz*vy), ty=2*(qz*vx-qx*vz), tz=2*(qx*vy-qy*vx);
  return [vx+qw*tx+qy*tz-qz*ty, vy+qw*ty+qz*tx-qx*tz, vz+qw*tz+qx*ty-qy*tx];
}
export function qangle(a:Quat,b:Quat):number{
  const d=qmul([-a[0],-a[1],-a[2],a[3]],b);
  return 2*Math.atan2(Math.hypot(d[0],d[1],d[2]),Math.abs(d[3]))*R2D;
}

const CAM_BACK=unit(GIZMO_CAMERA);
const CAM_RIGHT=unit(cross([0,1,0],CAM_BACK));
const CAM_UP=cross(CAM_BACK,CAM_RIGHT);
const GIZMO_SCREEN={right:CAM_RIGHT,up:CAM_UP,back:CAM_BACK};

export function clickCell(from:Quat,thDeg:number,phDeg:number,ground:GizmoFace='BOTTOM',screen=GIZMO_SCREEN):Quat{
  const {back:CAM_BACK,right:CAM_RIGHT,up:CAM_UP}=screen;
  const w=qrotate(from,directionOf(thDeg,phDeg));
  let q=qmul(qarc(unit(w),CAM_BACK),from);
  let best:Vec3|null=null, bs=-1e9;
  const workUp=groundUp(ground);
  const verticals:Vec3[]=[workUp], sides:Vec3[]=([[1,0,0],[-1,0,0],[0,0,1],[0,0,-1],[0,1,0],[0,-1,0]] as Vec3[]).filter(ax=>dot(ax,workUp)===0);
  for(const axes of [verticals,sides]){
    for(const ax of axes){
      const v=qrotate(q,ax), along=dot(v,CAM_BACK);
      const p:Vec3=[v[0]-CAM_BACK[0]*along,v[1]-CAM_BACK[1]*along,v[2]-CAM_BACK[2]*along];
      if(dot(p,p)<0.05) continue;
      const s=dot(p,CAM_UP)/len(p);
      if(s>bs){ bs=s; best=p; }
    }
    if(best) break;
  }
  if(best) q=qmul(qaxis(CAM_BACK,Math.atan2(dot(best,CAM_RIGHT),dot(best,CAM_UP))),q);
  return q;
}
export function turn(from:Quat,t:GizmoTurn):Quat{
  const quarter=Math.PI/2;
  const by=t==='tip-up'?qaxis(CAM_RIGHT,quarter):t==='tip-down'?qaxis(CAM_RIGHT,-quarter)
    :t==='spin-left'?qaxis(CAM_UP,-quarter):t==='spin-right'?qaxis(CAM_UP,quarter)
      :t==='roll-cw'?qaxis([-CAM_BACK[0],-CAM_BACK[1],-CAM_BACK[2]],quarter):qaxis([-CAM_BACK[0],-CAM_BACK[1],-CAM_BACK[2]],-quarter);
  return qmul(by,from);
}

export const GIZMO_CELLS:readonly {name:string;th:number;ph:number;dir:Vec3;faces:GizmoFace[]}[]=(()=>{
  const out=new Map<string,{name:string;th:number;ph:number;dir:Vec3;faces:GizmoFace[]}>();
  for(const f of GIZMO_FACES) for(let gy=1;gy>=-1;gy--) for(let gx=-1;gx<=1;gx++){
    const dir:Vec3=[f.n[0]+gx*f.r[0]+gy*f.u[0],f.n[1]+gx*f.r[1]+gy*f.u[1],f.n[2]+gx*f.r[2]+gy*f.u[2]];
    const parts=[dir[2]>0?'FRONT':dir[2]<0?'BACK':'',dir[0]>0?'RIGHT':dir[0]<0?'LEFT':'',dir[1]>0?'TOP':dir[1]<0?'BOTTOM':''].filter(Boolean);
    const name=parts.join('+');
    const known=out.get(name);
    if(known){ known.faces.push(f.label); continue; }
    const [th,ph]=gizmoOrbit(f.n,f.r,f.u,gx,gy);
    out.set(name,{name,th,ph,dir,faces:[f.label]});
  }
  return [...out.values()];
})();

function clickableCells(r:Quat):string[]{
  const toward=qrotate([-r[0],-r[1],-r[2],r[3]],CAM_BACK);
  const faces=new Set(GIZMO_FACES.filter(f=>dot(f.n,toward)>0.08).map(f=>f.label));
  return GIZMO_CELLS.filter(c=>c.faces.some(f=>faces.has(f))).map(c=>c.name);
}

const IDENTITY:Quat=[0,0,0,1];
const store=(q:Quat):Quat=>{ const s=q[3]<0||(q[3]===0&&(q[0]<0||(q[0]===0&&(q[1]<0||(q[1]===0&&q[2]<0)))))?-1:1; return q.map(v=>Math.round(v*s*1e6)/1e6+0) as Quat; };

function expressionView(expression:string):Quat|null{
  let recipe=String(expression||'').trim(), ground:GizmoFace='BOTTOM';
  const qualified=/^GROUND\((TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT)\):/i.exec(recipe);
  if(qualified?.[1]){ ground=qualified[1].toUpperCase() as GizmoFace; recipe=recipe.slice(qualified[0].length); }
  const tokens=recipe.split(/\s+/).filter(Boolean);
  if(!tokens.length) return null;
  const [head='',...turns]=tokens;
  const m=/^([A-Za-z+]+)(?:@R(0|90|180|270))?$/.exec(head);
  if(!m) return null;
  const cellName=(m[1] as string).toUpperCase();
  let q:Quat;
  if(cellName==='HOME') q=IDENTITY;
  else{
    const cell=GIZMO_CELLS.find(c=>c.name===cellName);
    if(!cell) return null;
    q=clickCell(IDENTITY,cell.th,cell.ph,ground);
  }
  for(let k=0;k<Number(m[2]??0)/90;k++) q=turn(q,'roll-cw');
  for(const t of turns){
    const word=t.toLowerCase();
    if(!(GIZMO_TURNS as readonly string[]).includes(word)) return null;
    q=turn(q,word as GizmoTurn);
  }
  return q;
}

interface GizmoNamedView { name:string;r:Quat }
let SET:GizmoNamedView[]|null=null;
function viewsForGround(ground:GizmoFace):GizmoNamedView[]{
  const keyOf=(q:Quat)=>store(q).join(',');
  const named=new Map<string,string>();
  let frontier:{name:string;q:Quat}[]=[];
  for(const [name,start] of [['HOME',IDENTITY] as const,...GIZMO_CELLS.map(c=>[c.name,clickCell(IDENTITY,c.th,c.ph,ground)] as const)]){
    let q:Quat=start;
    for(const roll of [0,90,180,270]){ frontier.push({name:roll?name+'@R'+roll:name,q}); q=turn(q,'roll-cw'); }
  }
  while(frontier.length){
    const next:{name:string;q:Quat}[]=[];
    for(const item of frontier){
      const key=keyOf(item.q);
      if(named.has(key)) continue;
      named.set(key,item.name);
      for(const t of GIZMO_TURNS) next.push({name:item.name+' '+t,q:turn(item.q,t)});
    }
    frontier=next;
  }
  const reached=new Map<string,GizmoNamedView>();
  let level:{name:string;q:Quat}[]=[{name:'HOME',q:IDENTITY}];
  while(level.length){
    const next:{name:string;q:Quat}[]=[];
    for(const item of level){
      const key=keyOf(item.q);
      if(reached.has(key)) continue;
      const name=named.get(key)??item.name, q=item.q;
      reached.set(key,{name,r:store(q)});
      for(const t of GIZMO_TURNS) next.push({name:name+' '+t,q:turn(q,t)});
      for(const c of clickableCells(q)){ const cell=GIZMO_CELLS.find(x=>x.name===c); if(cell) next.push({name:name+' then '+c,q:clickCell(q,cell.th,cell.ph,ground)}); }
    }
    level=next;
  }
  const views=[...reached.values()].sort((a,b)=>a.name.split(' ').length-b.name.split(' ').length||a.name.length-b.name.length||(a.name<b.name?-1:a.name>b.name?1:0));
  const kept:GizmoNamedView[]=[];
  for(const v of views) if(!kept.some(k=>qangle(k.r,v.r)<1e-3)) kept.push(v);
  return kept;
}

export function gizmoViews():readonly GizmoNamedView[]{
  if(SET) return SET;
  const kept=viewsForGround('BOTTOM'), additions:GizmoNamedView[]=[];
  for(const face of GIZMO_FACES.map(f=>f.label).filter(f=>f!=='BOTTOM')){
    for(const v of viewsForGround(face)) additions.push({name:`GROUND(${face}):${v.name}`,r:v.r});
  }
  additions.sort((a,b)=>a.name.split(' ').length-b.name.split(' ').length||a.name.length-b.name.length||a.name.localeCompare(b.name));
  for(const v of additions) if(!kept.some(k=>qangle(k.r,v.r)<1e-3)) kept.push(v);
  SET=kept;
  return SET;
}

export function gizmoView(expression:CameraDirection):Quat|null{
  if(typeof expression!=='string') return storedRotation(expression);
  const q=expressionView(expression);
  if(!q) return null;
  const key=store(q).join(',');
  const hit=gizmoViews().find(v=>v.r.join(',')===key)??gizmoViews().find(v=>qangle(v.r,q)<1e-3);
  return hit?[...hit.r] as Quat:null;
}

export const GIZMO_NAME_TOLERANCE_DEG=0.5;
const FLIP:Quat=[0,0,1,0];
type SavedView={r:readonly number[];f?:number|boolean}|readonly number[];
export function viewTurn(view:SavedView):Quat{
  if(Array.isArray(view)) return [...(view as readonly number[])] as Quat;
  const v=view as {r:readonly number[];f?:number|boolean};
  return v.f?qmul([...v.r] as Quat,FLIP):[...v.r] as Quat;
}
export function gizmoViewName(view:SavedView,toleranceDeg=GIZMO_NAME_TOLERANCE_DEG):string|null{
  const r=Array.isArray(view)?view:(view as {r?:unknown}).r;
  if(!Array.isArray(r)||r.length!==4) return null;
  const q=viewTurn(view);
  let best:GizmoNamedView|null=null, gap=Infinity;
  for(const v of gizmoViews()){ const a=qangle(v.r,q); if(a<gap){ gap=a; best=v; } }
  return best&&gap<=toleranceDeg?best.name:null;
}

export function nearestGizmoViews(view:SavedView,count=3):{name:string;deg:number}[]{
  const q=viewTurn(view);
  return gizmoViews().map(v=>({name:v.name,deg:qangle(v.r,q)})).sort((a,b)=>a.deg-b.deg).slice(0,count).map(v=>({name:v.name,deg:Math.round(v.deg*10)/10}));
}
export function isGizmoView(view:CameraDirection):boolean{
  if(typeof view==='string') return !!gizmoView(view);
  const q=storedRotation(view);
  return !!q&&!!gizmoViewName(q);
}
export function authoredGizmoView(value:unknown):{view:string}|{refused:string;nearest:string[]}{
  if(typeof value==='string'){
    const view=value.trim().split(/\s+/).join(' ');
    if(gizmoView(view)) return {view};
    return {refused:`${JSON.stringify(value)} is not a gizmo view expression`,nearest:[]};
  }
  const q=storedRotation(value);
  if(!q) return {refused:`${JSON.stringify(value)} is neither a gizmo view expression nor a unit quaternion {r: [x,y,z,w]}`,nearest:[]};
  const name=gizmoViewName(q);
  if(name) return {view:name};
  const near=nearestGizmoViews(q);
  return {refused:`the turn ${JSON.stringify(q)} is not a view the gizmo makes (the nearest is ${near[0]?.deg ?? '?'} degrees away)`,nearest:near.map(v=>`${v.name} (${v.deg} degrees)`)};
}

export function coverCells(ground:GizmoFace='BOTTOM'):string[]{
  const up=groundUp(ground);
  return GIZMO_CELLS.filter(c=>{ const parts=c.name.split('+').length; return parts===1||(parts===2&&dot(c.dir,up)>0.5); }).map(c=>c.name);
}
let COVERS:GizmoNamedView[]|null=null;
export function coverViews():readonly GizmoNamedView[]{
  if(COVERS) return COVERS;
  const out:GizmoNamedView[]=[];
  for(const [prefix,ground] of [['','BOTTOM'] as const,...GIZMO_FACES.map(f=>[`GROUND(${f.label}):`,f.label] as const)]) for(const cell of coverCells(ground)) for(const roll of ['','@R180']){
    const name=prefix+cell+roll, q=gizmoView(name);
    if(q&&!out.some(v=>qangle(v.r,q)<1e-3)) out.push({name,r:q});
  }
  COVERS=out;
  return COVERS;
}
function turnOf(view:CameraDirection|SavedView):Quat|null{
  if(typeof view==='string') return gizmoView(view);
  if('r' in view) return storedRotation({r:view.r})?viewTurn(view):null;
  return storedRotation({r:view});
}
function isCoverExpression(expression:string):boolean{
  const m=/^(?:GROUND\((TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT)\):)?([A-Za-z+]+)(?:@R(?:0|180))?$/i.exec(expression.trim());
  if(!m||!gizmoView(expression)) return false;
  return coverCells(((m[1] ?? 'BOTTOM').toUpperCase()) as GizmoFace).includes((m[2] as string).toUpperCase());
}
export function coverViewName(view:CameraDirection|SavedView):string|null{
  if(typeof view==='string') return isCoverExpression(view)?view.trim().split(/\s+/).join(' '):null;
  const q=turnOf(view);
  if(!q) return null;
  let best:GizmoNamedView|null=null, gap=Infinity;
  for(const v of coverViews()){ const a=qangle(v.r,q); if(a<gap){ gap=a; best=v; } }
  return best&&gap<=GIZMO_NAME_TOLERANCE_DEG?best.name:null;
}
function groundOf(view:CameraDirection|SavedView):GizmoFace|null{
  if(typeof view==='string') return (/^GROUND\((TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT)\):/i.exec(view.trim())?.[1]?.toUpperCase() as GizmoFace|undefined)??null;
  const face=(view as {ground?:{face?:unknown}}).ground?.face;
  return typeof face==='string'&&GIZMO_FACES.some(f=>f.label===face)?face as GizmoFace:null;
}
export function nearestCoverViews(view:CameraDirection|SavedView,count=3):{name:string;deg:number}[]{
  const q=turnOf(view);
  if(!q) return [];
  const ground=groundOf(view);
  const pool=ground&&ground!=='BOTTOM'?coverCells(ground).flatMap(cell=>['','@R180'].map(roll=>{ const name=`GROUND(${ground}):${cell}${roll}`, r=gizmoView(name); return r?[{name,r}]:[]; }).flat()):coverViews();
  return pool.map(v=>({name:v.name,deg:qangle(v.r,q)})).sort((a,b)=>a.deg-b.deg).slice(0,count).map(v=>({name:v.name,deg:Math.round(v.deg*10)/10}));
}
export function authoredCoverView(value:unknown):{view:string}|{refused:string;nearest:string[];gizmo:boolean}{
  const gizmo=authoredGizmoView(value);
  const q='view' in gizmo?gizmoView(gizmo.view):storedRotation(value);
  const nearest=q?nearestCoverViews('view' in gizmo?gizmo.view:q).map(v=>`${v.name} (${v.deg} degrees)`):[];
  if('refused' in gizmo) return {...gizmo,nearest,gizmo:false};
  const name=coverViewName(gizmo.view);
  if(!name) return {refused:`${JSON.stringify(gizmo.view)} is a gizmo view but not a stage cover view (a face, or a face with the work's top edge on its ground, rolled 0 or 180 degrees, no quarter turn)`,nearest,gizmo:true};
  return {view:typeof value==='string'?gizmo.view:name};
}

export function groundUp(face:GizmoFace='BOTTOM'):Vec3{
  const n=faceNormal(face);
  return [-n[0],-n[1],-n[2]];
}

const ALONG_VIEW_SIN=0.05;
export function viewLevel(view:SavedView,ground:GizmoFace='BOTTOM',toleranceDeg=1):{level:boolean;exempt:boolean;tiltDeg:number}{
  const up=qrotate(viewTurn(view),groundUp(ground));
  const along=dot(up,CAM_BACK);
  const p:Vec3=[up[0]-CAM_BACK[0]*along,up[1]-CAM_BACK[1]*along,up[2]-CAM_BACK[2]*along];
  if(len(p)<ALONG_VIEW_SIN) return {level:true,exempt:true,tiltDeg:0};
  const tiltDeg=Math.abs(Math.atan2(dot(p,CAM_RIGHT),dot(p,CAM_UP))*R2D);
  return {level:tiltDeg<=toleranceDeg,exempt:false,tiltDeg};
}

export function groundViews(ground:GizmoFace='BOTTOM'):string[]{
  return gizmoViews().filter(v=>viewLevel(v.r,ground).level).map(v=>v.name);
}

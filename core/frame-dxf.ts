import { FRAME_GROUP_INCLUDE, bomName, placementGroup } from './frame-build.js';
import { plateSection } from './frame-geometry.js';
import type { SectionCurve } from './frame-geometry.js';
import type { FrameBuild } from './frame-build.js';
import type { FramePlacement, PlacementPanelRef } from './frame-placement.js';

interface FrameCutFile { name:string;text:string;quantity:number;include:string }

const PLATES:readonly FramePlacement['kind'][]=['panel','door-panel','gasket','gasket-strip'];
const n=(value:number)=>String(Math.round(value*1000)/1000);

function line(x1:number,y1:number,x2:number,y2:number){ return ['0','LINE','8','0','10',n(x1),'20',n(y1),'30','0','11',n(x2),'21',n(y2),'31','0']; }
function arc(cx:number,cy:number,r:number,start:number,end:number){ return ['0','ARC','8','0','10',n(cx),'20',n(cy),'30','0','40',n(r),'50',n(start),'51',n(end)]; }
function circle(cx:number,cy:number,r:number){ return ['0','CIRCLE','8','0','10',n(cx),'20',n(cy),'30','0','40',n(r)]; }

function entity(curve:SectionCurve,du:number,dv:number):string[]{
  if(curve.t==='line') return line(curve.a[0]+du,curve.a[1]+dv,curve.b[0]+du,curve.b[1]+dv);
  if(curve.t==='circle') return circle(curve.c[0]+du,curve.c[1]+dv,curve.r);
  const [[ax,ay],[mx,my],[bx,by]]=[curve.a,curve.m,curve.b], s=(x:number,y:number)=>x*x+y*y;
  const d=2*(ax*(my-by)+mx*(by-ay)+bx*(ay-my));
  const cx=(s(ax,ay)*(my-by)+s(mx,my)*(by-ay)+s(bx,by)*(ay-my))/d, cy=(s(ax,ay)*(bx-mx)+s(mx,my)*(ax-bx)+s(bx,by)*(mx-ax))/d;
  const angle=(x:number,y:number)=>(Math.round(Math.atan2(y-cy,x-cx)*180/Math.PI*1e6)/1e6+360)%360;
  const ccw=(mx-ax)*(by-ay)-(my-ay)*(bx-ax)>0;
  const [from,to]=ccw?[angle(ax,ay),angle(bx,by)]:[angle(bx,by),angle(ax,ay)];
  return arc(cx+du,cy+dv,Math.hypot(ax-cx,ay-cy),from,to<=from?to+360:to);
}

function plateDxf(plate:PlacementPanelRef):string{
  const entities=plateSection(plate).curves.flatMap(curve=>entity(curve,plate.widthMm/2,plate.heightMm/2));
  return ['0','SECTION','2','HEADER','9','$INSUNITS','70','4','0','ENDSEC','0','SECTION','2','ENTITIES',...entities,'0','ENDSEC','0','EOF'].join('\n')+'\n';
}

export function frameCutFiles(build:FrameBuild):FrameCutFile[]{
  const files=new Map<string,FrameCutFile>();
  for(const item of build.placements){
    if(!PLATES.includes(item.kind)||!item.panel) continue;
    const group=placementGroup(item);
    if(group==='printer-gantry') continue;
    const name=bomName(item,build.partNames);
    const found=files.get(name);
    if(found){ found.quantity++; continue; }
    files.set(name,{name:name+'.dxf',text:plateDxf(item.panel),quantity:1,include:FRAME_GROUP_INCLUDE[group]});
  }
  return [...files.values()];
}

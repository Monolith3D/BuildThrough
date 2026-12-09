import { at } from './checked.js';
import type {
  ExtrusionProfile,FrameDoor,FrameGasket,FrameGasketStrip,FrameModel,FramePanel,FrameRail,MemberRole,PanelHole,PanelRole,
  RailProfile,RailRole
} from './frame-model.js';

export type PlacementKind='member'|'panel'|'door-member'|'door-panel'|'gasket'|'gasket-strip'|'rail';
export type PlacementRole=MemberRole|PanelRole|RailRole|'door-panel';
type FramePos='front-left'|'front-right'|'rear-left'|'rear-right'
  |'front'|'rear'|'left'|'right'|'top'|'bottom'|'centre';
export interface PlacementBox { min:[number,number,number];max:[number,number,number] }
export interface PlacementPanelRef {
  key:string;
  widthMm:number;heightMm:number;thicknessMm:number;cornerRadiusMm:number;holeDiaMm:number;
  holes:readonly PanelHole[];
  marginUMm?:number;marginVMm?:number;
  ringWidthMm?:number;ringWidthVMm?:number;
}
export interface PlacementRailRef {
  key:string;profile:RailProfile;
  widthMm:number;heightMm:number;
  holes:readonly number[];
  throughDiaMm:number;counterboreDiaMm:number;counterboreDepthMm:number;leadInChamferMm:number;
}
export interface FramePlacement {
  kind:PlacementKind;role:PlacementRole;pos:FramePos;
  profile:ExtrusionProfile|null;
  panel:PlacementPanelRef|null;
  rail:PlacementRailRef|null;
  lengthMm:number;matrix:number[];bbox:PlacementBox;
}

export const PROFILE_SECTION_MM:Record<ExtrusionProfile,readonly [number,number]>={
  '1515':[15,15],'2020':[20,20],'2040':[40,20],'4040':[40,40],'4040-rounded':[40,40]
};
const SLOT_CENTRE_FROM_FACE_MM=10;
const Z_RAIL_LOWER_CLEARANCE_MM=5;

export const PLACEMENT_ASSUMPTIONS:readonly string[]=[
  'The FI rear pair grows OUTWARD from the rear inner face plane, filling y = h_len_y / 2 .. + 20. '
  +'Both its joint origins pin the plane at h_len_y / 2 and read as minimum-corner datums everywhere else they can be '
  +'checked - x centred on 0, z -10..10, a middle vertical exactly clear_under long - but neither says which side of '
  +'that plane the 20 mm section lies on. Outward sets both bars in the rear face, flush with a 2020 frame\'s outer '
  +'face; inward would stand them in the build volume.',
  'A door panel, and the slot foam behind it, are centred in the depth of the door\'s own section. The dump gives '
  +'three fixed offsets and no law - the overlap panel at -( door_gap + 13 ) in a body spanning -( door_gap + 20 ) .. '
  +'-door_gap, a flush 1515 panel at y 6 in a 15 mm section, a flush 2020 panel at y 7 with its foam at 10 in a 20 mm '
  +'one - and centring the panel-plus-slot-foam stack reproduces all three exactly. The overlap door\'s SEAL foam is '
  +'not part of that stack: it sits on the back face, against the frame.',
  'A door panel is cut square. No corner radius is on record for it, unlike the structural panels\' 3 mm, so it is '
  +'placed with none rather than with one borrowed from them.',
  'On a rounded tier the overlap door\'s 2020 verticals cover the INNER 20 mm of each frame vertical\'s front face, '
  +'x = +-( h_len_x / 2 .. h_len_x / 2 + 20 ), flush with the opening edge, leaving the R20 outer corner uncovered. '
  +'The profile is specified ("the external door on a 4040R build should only have 2020 verticals"), '
  +'the position is not, and no CAD row carries this door yet.',
  'A flying frame\'s FOUR Z RAILS follow build_z: rail_len = build_z + 50, the same law the Y rails carry. The CAD '
  +'holds them at a fixed 300, and the rails export says so in as many words - "no build-size law was '
  +'established for them". 300 is also exactly build_z + 50 at the reference 250 build, which is the only build the '
  +'design carries, so the fixed length and the law cannot be told apart from the CAD. The law is taken because the '
  +'rail carries the gantry through the build height and a 300 mm rail under a 600 mm build would leave half the '
  +'travel unsupported, and because their lower end is pinned to the bottom ring rather than centred - the one end '
  +'that is fixed is the end the law grows from. WHAT THE CAD DOES SETTLE (the rails export, all five FL rows): the '
  +'rail does NOT follow frame_h. frame_h is 430 on the 2020 and 2040-4040 tiers and 470 on the 4040 tiers, while the '
  +'Z rail stays 300 on every one of them and its container never moves off z = 75. And under the assumed law the '
  +'rail\'s top sits a CONSTANT 85 mm below z_top_inner at any build: the top lands at build_z - 25 and the top ring\'s '
  +'inner face at build_z + 60, which is also why "build_z + 50" and "z_top_inner - z_bot_inner - 90" are one '
  +'expression written two ways.'
];

const round4=(value:number)=>Math.round(value*1e4)/1e4;

export type Vec3=readonly [number,number,number];
const X:Vec3=[1,0,0], Y:Vec3=[0,1,0], Z:Vec3=[0,0,1];
const facing=(axis:Vec3,sign:number):Vec3=>sign<0?[-axis[0],-axis[1],-axis[2]]:axis;
const cross=(a:Vec3,b:Vec3):Vec3=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const along=(from:Vec3,axis:Vec3,distance:number):Vec3=>
  [from[0]+axis[0]*distance,from[1]+axis[1]*distance,from[2]+axis[2]*distance];

function rigid(u:Vec3,v:Vec3,w:Vec3,origin:Vec3):number[]{
  return [u[0],u[1],u[2],0, v[0],v[1],v[2],0, w[0],w[1],w[2],0,
    round4(origin[0]),round4(origin[1]),round4(origin[2]),1];
}

function boxOf(centre:Vec3,spans:readonly (readonly [Vec3,number])[]):PlacementBox{
  const half:[number,number,number]=[0,0,0];
  spans.forEach(([axis,size])=>{ for(let i=0;i<3;i++) half[i]=at(half,i)+Math.abs(at(axis,i))*size/2; });
  return {
    min:[round4(centre[0]-half[0]),round4(centre[1]-half[1]),round4(centre[2]-half[2])],
    max:[round4(centre[0]+half[0]),round4(centre[1]+half[1]),round4(centre[2]+half[2])]
  };
}

function bar(kind:PlacementKind,role:MemberRole,pos:FramePos,profile:ExtrusionProfile,
  lengthMm:number,centre:Vec3,u:Vec3,v:Vec3):FramePlacement{
  const section=PROFILE_SECTION_MM[profile];
  if(!section) throw new RangeError(`frame-placement: no cross-section on record for the ${String(profile)} profile`);
  const w=cross(u,v);
  return {
    kind,role,pos,profile,panel:null,rail:null,lengthMm:round4(lengthMm),
    matrix:rigid(u,v,w,along(centre,w,-lengthMm/2)),
    bbox:boxOf(centre,[[u,section[0]],[v,section[1]],[w,lengthMm]])
  };
}

function railAt(role:RailRole,pos:FramePos,ref:PlacementRailRef,lengthMm:number,centre:Vec3,u:Vec3,v:Vec3):FramePlacement{
  const w=cross(u,v);
  return {
    kind:'rail',role,pos,profile:null,panel:null,rail:ref,lengthMm:round4(lengthMm),
    matrix:rigid(u,v,w,along(centre,w,-lengthMm/2)),
    bbox:boxOf(centre,[[u,ref.widthMm],[v,ref.heightMm],[w,lengthMm]])
  };
}

function railRef(item:FrameRail):PlacementRailRef{
  return {
    key:`rail|${item.profile}|${item.lengthMm}`,profile:item.profile,
    widthMm:item.widthMm,heightMm:item.heightMm,holes:item.holes,
    throughDiaMm:item.throughDiaMm,counterboreDiaMm:item.counterboreDiaMm,
    counterboreDepthMm:item.counterboreDepthMm,leadInChamferMm:item.leadInChamferMm
  };
}

function plate(kind:PlacementKind,role:PlacementRole,pos:FramePos,panel:PlacementPanelRef,
  mountFaceCentre:Vec3,u:Vec3,v:Vec3):FramePlacement{
  const w=cross(u,v);
  return {
    kind,role,pos,profile:null,panel,rail:null,lengthMm:panel.thicknessMm,
    matrix:rigid(u,v,w,mountFaceCentre),
    bbox:boxOf(along(mountFaceCentre,w,panel.thicknessMm/2),
      [[u,panel.widthMm],[v,panel.heightMm],[w,panel.thicknessMm]])
  };
}

function panelRef(item:FramePanel):PlacementPanelRef{
  return {
    key:`plate|${item.widthMm}x${item.heightMm}x${item.thicknessMm}|r${item.cornerRadiusMm}|m${item.marginUMm}/${item.marginVMm}|${item.holes.length}`,
    widthMm:item.widthMm,heightMm:item.heightMm,thicknessMm:item.thicknessMm,
    cornerRadiusMm:item.cornerRadiusMm,holeDiaMm:item.holeDiaMm,holes:item.holes,
    marginUMm:item.marginUMm,marginVMm:item.marginVMm
  };
}

function gasketRef(item:FrameGasket):PlacementPanelRef{
  return {
    key:`gasket|${item.widthMm}x${item.heightMm}x${item.thicknessMm}|r${item.cornerRadiusMm}|w${item.ringWidthMm}/${item.ringWidthVMm}|${item.holes.length}`,
    widthMm:item.widthMm,heightMm:item.heightMm,thicknessMm:item.thicknessMm,
    cornerRadiusMm:item.cornerRadiusMm,holeDiaMm:item.holeDiaMm,holes:item.holes,
    ringWidthMm:item.ringWidthMm,ringWidthVMm:item.ringWidthVMm
  };
}

function gasketStripRef(item:FrameGasketStrip):PlacementPanelRef{
  return {
    key:`gasket-strip|${item.lengthMm}x${item.widthMm}x${item.thicknessMm}|${item.holes.length}`,
    widthMm:item.lengthMm,heightMm:item.widthMm,thicknessMm:item.thicknessMm,
    cornerRadiusMm:0,holeDiaMm:item.holeDiaMm,holes:item.holes
  };
}

function panelMountFace(role:PanelRole,params:FrameModel['params']):{pos:FramePos;centre:Vec3;u:Vec3;v:Vec3}{
  const hx=params.h_len_x/2, hy=params.h_len_y/2;
  if(role==='side-left') return {pos:'left',centre:[-(hx+params.pv),0,params.vert_zc],u:facing(Y,-1),v:Z};
  if(role==='side-right') return {pos:'right',centre:[hx+params.pv,0,params.vert_zc],u:Y,v:Z};
  if(role==='back') return {pos:'rear',centre:[0,hy+params.pv,params.vert_zc],u:facing(X,-1),v:Z};
  return {pos:'top',centre:[0,0,params.z_top_inner+params.band_h],u:X,v:Y};
}

function doorPlacements(door:FrameDoor,mount:Vec3,holeDiaMm:number):FramePlacement[]{
  const [verticalU,verticalV]=PROFILE_SECTION_MM[door.verticalProfile];
  const [horizontalU,horizontalV]=PROFILE_SECTION_MM[door.horizontalProfile];
  const at=(x:number,y:number,z:number):Vec3=>[mount[0]+x,mount[1]+y,mount[2]+z];
  const frontY=door.style==='overlap'?-(door.standoffMm+verticalV):0;
  const out:FramePlacement[]=[];
  ([[-1,'left'],[1,'right']] as const).forEach(([sx,pos])=>{
    out.push(bar('door-member','door-vertical',pos,door.verticalProfile,door.verticalLengthMm,
      at(sx*(door.outerWidthMm/2-verticalU/2),frontY+verticalV/2,0),X,Y));
  });
  ([[-1,'bottom'],[1,'top']] as const).forEach(([sz,pos])=>{
    out.push(bar('door-member','door-horizontal',pos,door.horizontalProfile,door.horizontalLengthMm,
      at(0,frontY+horizontalV/2,sz*(door.outerHeightMm/2-horizontalU/2)),Z,Y));
  });
  const slotFoam=door.style==='overlap'?1:door.foamStripCount;
  const stack=door.panelThicknessMm*(1+slotFoam);
  out.push(plate('door-panel','door-panel','centre',{
    key:`door-panel|${door.panelWidthMm}x${door.panelHeightMm}x${door.panelThicknessMm}`,
    widthMm:door.panelWidthMm,heightMm:door.panelHeightMm,thicknessMm:door.panelThicknessMm,
    cornerRadiusMm:0,holeDiaMm,holes:[]
  },at(0,frontY+(verticalV-stack)/2,0),facing(X,-1),Z));
  return out;
}

interface PlacementOptions { standoff?:Readonly<Partial<Record<PanelRole,number>>> }
export function framePlacements(model:FrameModel,options:PlacementOptions={}):FramePlacement[]{
  const params=model.params;
  const hx=params.h_len_x/2, hy=params.h_len_y/2;
  const member=(role:MemberRole)=>model.members.find(item=>item.role===role);
  const out:FramePlacement[]=[];

  const vertical=member('vertical');
  if(vertical){
    const [wu,wv]=PROFILE_SECTION_MM[vertical.profile];
    ([[-1,-1,'front-left'],[1,-1,'front-right'],[-1,1,'rear-left'],[1,1,'rear-right']] as const)
      .forEach(([sx,sy,pos])=>{
        out.push(bar('member','vertical',pos,vertical.profile,vertical.lengthMm,
          [sx*(hx+wu/2),sy*(hy+wv/2),params.vert_zc],facing(X,-sx),facing(Y,-sy)));
      });
  }

  const ring=(role:'bottom-x'|'bottom-y'|'top-x'|'top-y')=>{
    const item=member(role);
    if(!item) return;
    const [wu,wv]=PROFILE_SECTION_MM[item.profile];
    const zc=role.startsWith('bottom')?params.z_bot_inner-wv/2:params.z_top_inner+wv/2;
    if(role.endsWith('-x')){
      ([[-1,'front'],[1,'rear']] as const).forEach(([sy,pos])=>{
        out.push(bar('member',role,pos,item.profile,item.lengthMm,[0,sy*(hy+wu/2),zc],Y,Z));
      });
      return;
    }
    ([[-1,'left'],[1,'right']] as const).forEach(([sx,pos])=>{
      out.push(bar('member',role,pos,item.profile,item.lengthMm,[sx*(hx+wu/2),0,zc],X,Z));
    });
  };
  ring('bottom-x'); ring('bottom-y'); ring('top-x'); ring('top-y');

  (['gantry-y','flying-gantry-y'] as const).forEach(role=>{
    const gantry=member(role);
    if(!gantry) return;
    const [wu]=PROFILE_SECTION_MM[gantry.profile];
    ([[-1,'left'],[1,'right']] as const).forEach(([sx,pos])=>{
      out.push(bar('member',role,pos,gantry.profile,gantry.lengthMm,[sx*(hx+wu/2),0,0],X,Z));
    });
  });

  const rear=member('rear');
  if(rear){
    const [wu]=PROFILE_SECTION_MM[rear.profile];
    out.push(bar('member','rear','rear',rear.profile,rear.lengthMm,[0,hy+wu/2,0],Y,Z));
  }
  const rearVertical=member('rear-middle-vertical');
  if(rearVertical){
    const [,wv]=PROFILE_SECTION_MM[rearVertical.profile];
    out.push(bar('member','rear-middle-vertical','rear',rearVertical.profile,rearVertical.lengthMm,
      [0,hy+wv/2,params.z_bot_inner+rearVertical.lengthMm/2],X,Y));
  }

  (model.rails||[]).forEach(item=>{
    const ref=railRef(item);
    if(item.role==='y-rail'){
      ([[-1,'left'],[1,'right']] as const).forEach(([sx,pos])=>{
        out.push(railAt(item.role,pos,ref,item.lengthMm,[sx*(hx-item.heightMm/2),0,0],facing(Z,-sx),facing(X,-sx)));
      });
      return;
    }
    if(item.role!=='z-rail') return;
    const zc=params.z_bot_inner+Z_RAIL_LOWER_CLEARANCE_MM+item.lengthMm/2;
    ([[-1,'left'],[1,'right']] as const).forEach(([sx,side])=>{
      ([[-1,'front'],[1,'rear']] as const).forEach(([sy,face])=>{
        out.push(railAt(item.role,`${face}-${side}` as FramePos,ref,item.lengthMm,
          [sx*(hx+SLOT_CENTRE_FROM_FACE_MM),sy*(hy-item.heightMm/2),zc],facing(X,-sy),facing(Y,-sy)));
      });
    });
  });

  const bed=model.bedSupports;
  if(bed){
    bed.xPositionsMm.forEach(x=>{
      out.push(bar('member','bed-support',x<0?'left':'right',bed.profile,bed.lengthMm,
        [x,0,(bed.zBottomMm+bed.zTopMm)/2],X,Z));
    });
  }

  const gaskets=new Map((model.gaskets||[]).map(item=>[item.role,item]));
  const strips=new Map((model.gasketStrips||[]).map(item=>[item.role,item]));
  const gap=params.gasket||0;
  model.panels.forEach(item=>{
    if(item.count!==1) throw new RangeError(`frame-placement: the ${item.role} panel carries ${item.count} instances and only one mounting plane`);
    const ref=panelRef(item);
    const face=panelMountFace(item.role,params);
    const gasket=gaskets.get(item.role);
    const standoff=options.standoff?.[item.role]??0;
    if(!Number.isFinite(standoff)||standoff<0) throw new RangeError(`frame-placement: the ${item.role} panel's standoff must be a finite, non-negative number of mm`);
    if(standoff&&(gasket||strips.has(item.role))) throw new RangeError(`frame-placement: the ${item.role} panel has a gasket under it, so it cannot stand off its face`);
    if(gasket) out.push(plate('gasket',item.role,face.pos,gasketRef(gasket),face.centre,face.u,face.v));
    const strip=strips.get(item.role);
    if(strip) out.push(plate('gasket-strip',item.role,face.pos,gasketStripRef(strip),along(face.centre,face.v,strip.centreVMm),face.u,face.v));
    out.push(plate('panel',item.role,face.pos,ref,along(face.centre,cross(face.u,face.v),gap+standoff),face.u,face.v));
  });

  if(model.door){
    const holeDiaMm=model.panels.length?at(model.panels,0).holeDiaMm:1;
    doorPlacements(model.door,[model.doorMount.x,model.doorMount.y,model.doorMount.z],holeDiaMm)
      .forEach(item=>out.push(item));
  }
  return out;
}

export function placementsBox(placements:readonly FramePlacement[]):PlacementBox|null{
  if(!placements.length) return null;
  const min:[number,number,number]=[Infinity,Infinity,Infinity];
  const max:[number,number,number]=[-Infinity,-Infinity,-Infinity];
  placements.forEach(item=>{
    for(let i=0;i<3;i++){
      const lo=at(item.bbox.min,i), hi=at(item.bbox.max,i);
      if(lo<at(min,i)) min[i]=lo;
      if(hi>at(max,i)) max[i]=hi;
    }
  });
  return {min,max};
}
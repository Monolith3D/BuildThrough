import { at, must } from './checked.js';
import { screwLengthOf, slotM5Bhcs, slotScrewProblems } from './slot-fastener.js';

export type FrameFamily='FI'|'FL';
type BaseFrameTier='2020'|'2040-4040'|'4040';
export type FrameTier=BaseFrameTier|'2040-4040 rounded'|'4040 rounded';
export type ExtrusionProfile='1515'|'2020'|'2040'|'4040'|'4040-rounded';
export type RailProfile=string;
export type DoorStyle='none'|'overlap'|'flush-1515'|'flush-2020';
export type CornerBracketChoice='none'|'corner';
export type PanelThickness=3|5;
export type GasketThickness=0|2;
export type ScrewSpacing='standard'|'tight';
export type PanelCoverage='standard'|'full';
export type ExtrusionFinish='black'|'natural';
type PresentDoorStyle=Exclude<DoorStyle,'none'>;
export type FlushDoorStyle='flush-1515'|'flush-2020';
export type CornerBracket='corner-single'|'corner-double';
export type MemberRole='vertical'|'bottom-x'|'bottom-y'|'top-x'|'top-y'|'gantry-y'|'flying-gantry-y'|'rear'|'rear-middle-vertical'|'bed-support'|'door-vertical'|'door-horizontal';
export type RailRole='y-rail'|'z-rail'|'x-rail';
export type PanelRole='side-left'|'side-right'|'back'|'top';
type BracketRole='corner'|'rear-brace';
type HoleSite='slot'|'end';

export const FRAME_FAMILIES:readonly FrameFamily[]=['FI','FL'];
export const EXTRUSION_PROFILES:readonly ExtrusionProfile[]=['1515','2020','2040','4040','4040-rounded'];
export const FRAME_TIERS:readonly FrameTier[]=['2020','2040-4040','2040-4040 rounded','4040','4040 rounded'];
export const DOOR_STYLES:readonly DoorStyle[]=['none','overlap','flush-1515','flush-2020'];
export const CORNER_BRACKET_CHOICES:readonly CornerBracketChoice[]=['none','corner'];
export const PANEL_THICKNESSES:readonly PanelThickness[]=[3,5];
export const GASKET_THICKNESSES:readonly GasketThickness[]=[0,2];
export const SCREW_SPACINGS:readonly ScrewSpacing[]=['standard','tight'];
export const PANEL_COVERAGES:readonly PanelCoverage[]=['standard','full'];
const EXTRUSION_FINISHES:readonly ExtrusionFinish[]=['black','natural'];
export const DEFAULT_FRAME_FAMILY:FrameFamily='FI';
export const DEFAULT_DOOR_STYLE:DoorStyle='overlap';
export const DEFAULT_CORNER_BRACKETS:CornerBracketChoice='corner';
export const DEFAULT_PANEL_THICKNESS:PanelThickness=3;
export const DEFAULT_GASKET:GasketThickness=0;
export const DEFAULT_SCREW_SPACING:ScrewSpacing='standard';
export const DEFAULT_PANEL_COVERAGE:PanelCoverage='standard';
export const DEFAULT_EXTRUSION_FINISH:ExtrusionFinish='black';

export interface FrameVars { build_x:number;build_y:number;build_z:number;top_hat_extra:number }
export interface FrameInput extends FrameVars {
  tier:FrameTier;
  family?:FrameFamily;
  door?:DoorStyle;
  brackets?:CornerBracketChoice;
  panelThickness?:PanelThickness;
  gasket?:GasketThickness;
  spacing?:ScrewSpacing;
  coverage?:PanelCoverage;
  finish?:ExtrusionFinish;
}

interface FrameTierRule {
  pv:number;band_h:number;
  verticalPanelFace:number;
  band_w:number;
  baseTier:BaseFrameTier;
  verticalProfile:ExtrusionProfile;bandProfile:ExtrusionProfile;gantryProfile:ExtrusionProfile;
  cornerBracket:CornerBracket;
}
interface FrameFamilyRule {
  fixedGantry:boolean;
  z_bot_inner:number|null;
  z_top_offset:number|null;
  gantryRow:boolean;rearMembers:boolean;bedSupports:boolean;
  flyingGantryMember:boolean;
  zRails:boolean;
  bottomAlongYBrackets:boolean;
}
export interface FrameRailSectionRule {
  widthMm:number;heightMm:number;
  hole_p:number;hole_dia:number;counterbore_dia:number;counterbore_depth:number;
  lead_in_chamfer:number;
}
export const FRAME_CATALOG_FORMAT='builder-frame-catalog-v1' as const;
export const FRAME_CATALOG_FILE='frame_catalog.json';
export interface FrameCatalog {
  format:typeof FRAME_CATALOG_FORMAT;
  extrusions:{
    series:Readonly<Record<ExtrusionFinish,string>>;
    smallSeries:string;
    smallFinishNote:string;
    profileFiles:Readonly<Record<ExtrusionProfile,string>>;
  };
  rails:{
    yProfile:RailProfile;zProfile:RailProfile;xProfile:RailProfile;
    profileFiles:Readonly<Record<string,string>>;
    sections:Readonly<Record<string,FrameRailSectionRule>>;
  };
  hardware:Readonly<Record<string,string>>;
  hardwarePack?:string;
}
export const DEFAULT_FRAME_CATALOG:FrameCatalog=Object.freeze({
  format:FRAME_CATALOG_FORMAT,
  extrusions:Object.freeze({
    series:Object.freeze({black:'EXT-B',natural:'EXT-N'}),
    smallSeries:'EXT-3',
    smallFinishNote:'',
    profileFiles:Object.freeze({'1515':'1515','2020':'2020','2040':'2040','4040':'4040','4040-rounded':'4040-rounded'})
  }),
  rails:Object.freeze({
    yProfile:'rail-9',zProfile:'rail-9',xProfile:'rail-12',
    profileFiles:Object.freeze({'rail-9':'rail-9','rail-12':'rail-12'}),
    sections:Object.freeze({
      'rail-9':Object.freeze({widthMm:9,heightMm:6.5,hole_p:20,hole_dia:3.5,counterbore_dia:6,counterbore_depth:3.5,lead_in_chamfer:0.2}),
      'rail-12':Object.freeze({widthMm:12,heightMm:8,hole_p:25,hole_dia:3.5,counterbore_dia:6,counterbore_depth:4.5,lead_in_chamfer:0})
    })
  }),
  hardware:Object.freeze({'corner-single':'corner-single','corner-double':'corner-double','corner-cube':'corner-cube'})
});
let activeCatalog:FrameCatalog=DEFAULT_FRAME_CATALOG;
export function frameCatalog():FrameCatalog{ return activeCatalog; }
export function setFrameCatalog(catalog:FrameCatalog|null):void{ activeCatalog=catalog??DEFAULT_FRAME_CATALOG; }
const isPlain=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const isText=(v:unknown):v is string=>typeof v==='string'&&v.length>0;
const isNum=(v:unknown):v is number=>typeof v==='number'&&Number.isFinite(v);
function isRailSectionRule(v:unknown):v is FrameRailSectionRule{
  return isPlain(v)&&isNum(v.widthMm)&&isNum(v.heightMm)&&isNum(v.hole_p)&&isNum(v.hole_dia)
    &&isNum(v.counterbore_dia)&&isNum(v.counterbore_depth)&&isNum(v.lead_in_chamfer);
}
export function isFrameCatalog(value:unknown):value is FrameCatalog{
  if(!isPlain(value)||value.format!==FRAME_CATALOG_FORMAT) return false;
  const ext=value.extrusions, rails=value.rails, hw=value.hardware;
  if(!isPlain(ext)||!isPlain(ext.series)||!isText(ext.series.black)||!isText(ext.series.natural)||!isText(ext.smallSeries)||typeof ext.smallFinishNote!=='string'||!isPlain(ext.profileFiles)) return false;
  if(!EXTRUSION_PROFILES.every(p=>isText((ext.profileFiles as Record<string,unknown>)[p]))) return false;
  if(!isPlain(rails)||!isText(rails.yProfile)||!isText(rails.zProfile)||!isText(rails.xProfile)||!isPlain(rails.profileFiles)||!isPlain(rails.sections)) return false;
  if(!Object.values(rails.profileFiles).every(isText)||!Object.values(rails.sections).every(isRailSectionRule)) return false;
  if(!isPlain(hw)||!Object.values(hw).every(isText)) return false;
  return true;
}
export function extrusionSeries(catalog:FrameCatalog=activeCatalog):Readonly<Record<ExtrusionFinish,string>>{ return catalog.extrusions.series; }
export function hardwareLabel(part:string,catalog:FrameCatalog=activeCatalog):string{ return catalog.hardware[part]??part; }
export function resolveHardwarePart(name:string,catalog:FrameCatalog=activeCatalog):string{
  for(const [role,label] of Object.entries(catalog.hardware)) if(label===name) return role;
  return name;
}
export function railProfiles(catalog:FrameCatalog=activeCatalog):RailProfile[]{ return Object.keys(catalog.rails.sections); }
interface FrameRailRule {
  len_offset:number;
  yCount:number;zCount:number;
  screw:string;tNut:string;
  sections:Readonly<Record<RailProfile,FrameRailSectionRule>>;
  yProfile:RailProfile;zProfile:RailProfile;
  gantryRail:{role:RailRole;profile:RailProfile};
}
interface FramePanelRule {
  edge_inset:number;target_pitch:number;thickness:number;corner_radius:number;hole_dia:number;
  outer_margin:number;
  full_cover_margin:number;
  minIntervals:number;
  tight_pitch_factor:number;
}
interface FrameGasketRule {
  ring_width:number;
  ring_width_full:number;
  strip_width:number;
}
export type PanelScrew='M5x8 BHCS'|'M5x10 BHCS'|'M5x12 BHCS';
const PANEL_SCREWS:readonly PanelScrew[]=['M5x8 BHCS','M5x10 BHCS','M5x12 BHCS'];
interface FrameBracketRule {
  cornerCount:number;
  bottomAlongYCount:number;
  rearBrace:CornerBracket;rearBraceCount:number;
  screwsEach:Record<CornerBracket,number>;
  frontOpening:{bracket:CornerBracket;count:number};
}
interface FrameBedSupportRule {
  count:number;profile:ExtrusionProfile;
  centre_x:number;
  heightMm:number;
  corner:string;cornersEach:number;
  slotScrew:string;shim:string;endScrew:string;
}
interface FrameFlushDoorRule { profile:ExtrusionProfile;profile_width:number;depth:number;panel_engage:number;foamStripCount:number }
interface FrameDoorRule {
  slot_engage:number;panel_thickness:number;foamStripCount:number;
  flush_clearance:number;
  door_gap:number;
  roundedOverlapVertical:{profile:ExtrusionProfile;width:number};
  flush:Record<FlushDoorStyle,FrameFlushDoorRule>;
}
interface FrameRules {
  z_offset:number;top_hat_stock:number;gantry_h:number;member_margin:number;
  rear_len_offset:number;rear_profile:ExtrusionProfile;
  families:Record<FrameFamily,FrameFamilyRule>;
  tiers:Record<FrameTier,FrameTierRule>;
  panel:FramePanelRule;gasket:FrameGasketRule;bracket:FrameBracketRule;bedSupport:FrameBedSupportRule;door:FrameDoorRule;
  rail:FrameRailRule;
  flyingGantry:{profile:ExtrusionProfile;count:number;len_offset:number};
}

export const FASTENER_NAMES={
  panelScrew:'M5x8 BHCS',bracketScrew:'M5x10 BHCS',longPanelScrew:'M5x12 BHCS',tNut:'T-nut M5',
  bedSupportShim:'M5 shim 1mm',bedSupportEndScrew:'M5x16 BHCS',bedSupportCorner:'corner-cube',
  railScrew:'M3x8 SHCS',railTNut:'T-nut M3'
} as const;

export const DEFAULT_FRAME_RULES:FrameRules={
  z_offset:80,top_hat_stock:110,gantry_h:20,member_margin:120,
  rear_len_offset:-10,rear_profile:'2020',
  families:{
    FI:{fixedGantry:true,z_bot_inner:null,z_top_offset:null,gantryRow:true,rearMembers:true,bedSupports:false,
      flyingGantryMember:false,zRails:false,bottomAlongYBrackets:true},
    FL:{fixedGantry:false,z_bot_inner:-80,z_top_offset:60,gantryRow:false,rearMembers:false,bedSupports:true,
      flyingGantryMember:true,zRails:true,bottomAlongYBrackets:false}
  },
  tiers:{
    '2020':{pv:20,verticalPanelFace:20,band_h:20,band_w:20,baseTier:'2020',verticalProfile:'2020',bandProfile:'2020',gantryProfile:'2020',cornerBracket:'corner-single'},
    '2040-4040':{pv:40,verticalPanelFace:40,band_h:20,band_w:40,baseTier:'2040-4040',verticalProfile:'4040',bandProfile:'2040',gantryProfile:'2040',cornerBracket:'corner-double'},
    '2040-4040 rounded':{pv:40,verticalPanelFace:20,band_h:20,band_w:40,baseTier:'2040-4040',verticalProfile:'4040-rounded',bandProfile:'2040',gantryProfile:'2040',cornerBracket:'corner-double'},
    '4040':{pv:40,verticalPanelFace:40,band_h:40,band_w:40,baseTier:'4040',verticalProfile:'4040',bandProfile:'4040',gantryProfile:'2040',cornerBracket:'corner-double'},
    '4040 rounded':{pv:40,verticalPanelFace:20,band_h:40,band_w:40,baseTier:'4040',verticalProfile:'4040-rounded',bandProfile:'4040',gantryProfile:'2040',cornerBracket:'corner-double'}
  },
  panel:{
    edge_inset:10,target_pitch:100,thickness:3,corner_radius:3,hole_dia:5.5,outer_margin:20,full_cover_margin:40,minIntervals:1,
    tight_pitch_factor:2/3
  },
  gasket:{ring_width:20,ring_width_full:40,strip_width:20},
  bracket:{cornerCount:16,bottomAlongYCount:4,rearBrace:'corner-single',rearBraceCount:2,screwsEach:{'corner-single':2,'corner-double':4},frontOpening:{bracket:'corner-single',count:4}},
  rail:{
    len_offset:50,yCount:2,zCount:4,
    screw:FASTENER_NAMES.railScrew,tNut:FASTENER_NAMES.railTNut,
    sections:DEFAULT_FRAME_CATALOG.rails.sections,
    yProfile:DEFAULT_FRAME_CATALOG.rails.yProfile,zProfile:DEFAULT_FRAME_CATALOG.rails.zProfile,
    gantryRail:{role:'x-rail',profile:DEFAULT_FRAME_CATALOG.rails.xProfile}
  },
  flyingGantry:{profile:'2020',count:2,len_offset:100},
  bedSupport:{
    count:2,profile:'2020',centre_x:75,heightMm:20,
    corner:FASTENER_NAMES.bedSupportCorner,cornersEach:2,
    slotScrew:FASTENER_NAMES.bracketScrew,shim:FASTENER_NAMES.bedSupportShim,endScrew:FASTENER_NAMES.bedSupportEndScrew
  },
  door:{
    slot_engage:5.5,panel_thickness:3,foamStripCount:2,flush_clearance:5,door_gap:2,
    roundedOverlapVertical:{profile:'2020',width:20},
    flush:{
      'flush-1515':{profile:'1515',profile_width:15,depth:15,panel_engage:4,foamStripCount:0},
      'flush-2020':{profile:'2020',profile_width:20,depth:20,panel_engage:5.5,foamStripCount:1}
    }
  }
};

export function activeFrameRules(base:FrameRules=DEFAULT_FRAME_RULES,catalog:FrameCatalog=activeCatalog):FrameRules{
  if(catalog===DEFAULT_FRAME_CATALOG) return base;
  return {
    ...base,
    rail:{
      ...base.rail,
      sections:catalog.rails.sections,
      yProfile:catalog.rails.yProfile,
      zProfile:catalog.rails.zProfile,
      gantryRail:{...base.rail.gantryRail,profile:catalog.rails.xProfile}
    },
    bedSupport:{...base.bedSupport,corner:hardwareLabel(base.bedSupport.corner,catalog)}
  };
}

export const frameRowName=(family:FrameFamily,tier:FrameTier)=>`${family} ${tier}`;

export function doorRowName(family:FrameFamily,tier:FrameTier,door:DoorStyle,rules:FrameRules=DEFAULT_FRAME_RULES):string|null{
  if(door==='none') return null;
  if(door==='overlap'){
    const rule=rules.tiers[tier];
    if(!rule) throw new RangeError(`frame-model: unknown tier ${String(tier)}`);
    return `Overlap ${family} ${rule.baseTier}`;
  }
  return `${door==='flush-1515'?'Flush 1515':'Flush 2020'} ${family}`;
}

interface FrameParams extends FrameVars {
  family:FrameFamily;tier:FrameTier;baseTier:BaseFrameTier;door:DoorStyle;brackets:CornerBracketChoice;
  rowName:string;doorRowName:string|null;
  z_offset:number;top_hat_stock:number;pv:number;band_h:number;
  h_len_x:number;h_len_y:number;
  clear_under:number|null;top_hat:number|null;
  frame_h:number;z_bot_inner:number;z_top_inner:number;
  vert_zc:number;gantry_row_v:number|null;
  panelThickness:PanelThickness;gasket:GasketThickness;spacing:ScrewSpacing;coverage:PanelCoverage;finish:ExtrusionFinish;
  stack:number;
  panelScrew:PanelScrew;
  pitch:number;
}

export interface FrameMember { role:MemberRole;profile:ExtrusionProfile;lengthMm:number;partName:string;count:number }
export interface FrameRail {
  role:RailRole;profile:RailProfile;lengthMm:number;partName:string;count:number;
  widthMm:number;heightMm:number;
  holes:number[];
  throughDiaMm:number;counterboreDiaMm:number;counterboreDepthMm:number;leadInChamferMm:number;
  screwsEach:number;tNutsEach:number;
}
interface RailFasteners { 'M3x8 SHCS':number;'T-nut M3':number }
export interface PanelHole { u:number;v:number;site:HoleSite }
export interface FramePanel {
  role:PanelRole;widthMm:number;heightMm:number;thicknessMm:number;cornerRadiusMm:number;holeDiaMm:number;
  holes:PanelHole[];
  marginUMm:number;marginVMm:number;
  count:number;
}
export interface FrameGasket {
  role:PanelRole;widthMm:number;heightMm:number;thicknessMm:number;
  ringWidthMm:number;ringWidthVMm:number;
  cornerRadiusMm:number;holeDiaMm:number;
  holes:PanelHole[];openHoles:number;count:number;
}
export interface FrameGasketStrip {
  role:PanelRole;lengthMm:number;widthMm:number;thicknessMm:number;centreVMm:number;holeDiaMm:number;
  holes:PanelHole[];count:number;
}
interface FrameBracket { role:BracketRole;type:CornerBracket;count:number;screwPart:string;screwsEach:number;tNutsEach:number }
interface FramePoint { x:number;y:number;z:number }
interface BedSupportFasteners { 'M5x10 BHCS':number;'M5 shim 1mm':number;'T-nut M5':number;'M5x16 BHCS':number }
interface FrameBedSupports {
  profile:ExtrusionProfile;lengthMm:number;partName:string;count:number;
  xPositionsMm:number[];
  zBottomMm:number;zTopMm:number;
  cornerName:string;cornerCount:number;fasteners:BedSupportFasteners;
}
export interface FrameDoor {
  style:PresentDoorStyle;rowName:string;
  openWidthMm:number;openHeightMm:number;outerWidthMm:number;outerHeightMm:number;
  depthMm:number|null;
  standoffMm:number;
  verticalProfile:ExtrusionProfile;verticalLengthMm:number;
  horizontalProfile:ExtrusionProfile;horizontalLengthMm:number;
  panelWidthMm:number;panelHeightMm:number;panelThicknessMm:number;foamStripCount:number;
  mountPointMm:FramePoint;
}
export interface FrameFasteners { 'M5x8 BHCS':number;'M5x10 BHCS':number;'T-nut M5':number;'M5x12 BHCS'?:number }
type FastenerScope='core'|'added'|'total';
interface FrameBomRow { name:string;kind:'extrusion'|'panel'|'gasket'|'bracket'|'fastener'|'door'|'rail';quantity:number }
export interface FrameModel {
  input:FrameInput;params:FrameParams;members:FrameMember[];panels:FramePanel[];
  rails:FrameRail[];railFasteners:RailFasteners;
  gaskets:FrameGasket[];
  gasketStrips:FrameGasketStrip[];
  brackets:FrameBracket[];bedSupports:FrameBedSupports|null;
  door:FrameDoor|null;
  doorMount:FramePoint;
  fasteners:FrameFasteners;bom:FrameBomRow[];
}

const round4=(value:number)=>Math.round(value*1e4)/1e4;
const mmLabel=(value:number)=>String(round4(value));
export const extrusionPartName=(profile:ExtrusionProfile,lengthMm:number,finish:ExtrusionFinish=DEFAULT_EXTRUSION_FINISH,catalog:FrameCatalog=activeCatalog)=>{
  const length=mmLabel(lengthMm), ext=catalog.extrusions;
  if(profile==='1515') return `${ext.smallSeries}-1515-${length}`+(finish==='natural'?'':ext.smallFinishNote);
  const series=ext.series[finish];
  return profile==='4040-rounded'?`${series}-4040-${length} rounded`:`${series}-${profile}-${length}`;
};

export const railPartName=(profile:RailProfile,lengthMm:number)=>`${profile} rail - ${mmLabel(lengthMm)}mm`;

function positive(value:unknown,name:string){
  if(typeof value!=='number'||!Number.isFinite(value)||value<=0) throw new RangeError(`frame-model: ${name} must be a positive number, got ${String(value)}`);
  return value;
}

function familyValue(value:number|null,name:string,family:FrameFamily){
  if(value===null) throw new RangeError(`frame-model: ${name} is not a value the ${family} family carries`);
  return value;
}

export function frameSupportsFullCoverage(tier:FrameTier,rules:FrameRules=DEFAULT_FRAME_RULES):boolean{
  const {verticalPanelFace,band_h,band_w}=rules.tiers[tier];
  return Math.max(verticalPanelFace,band_h,band_w)>=rules.panel.full_cover_margin;
}

export function frameParams(input:FrameInput,rules:FrameRules=DEFAULT_FRAME_RULES):FrameParams{
  const tier=rules.tiers[input.tier];
  if(!tier) throw new RangeError(`frame-model: unknown tier ${String(input.tier)}`);
  const family=input.family===undefined?DEFAULT_FRAME_FAMILY:input.family;
  const familyRule=rules.families[family];
  if(!familyRule) throw new RangeError(`frame-model: unknown family ${String(input.family)}`);
  const door=input.door===undefined?DEFAULT_DOOR_STYLE:input.door;
  if(!DOOR_STYLES.includes(door)) throw new RangeError(`frame-model: unknown door ${String(input.door)}`);
  const brackets=input.brackets===undefined?DEFAULT_CORNER_BRACKETS:input.brackets;
  if(!CORNER_BRACKET_CHOICES.includes(brackets)) throw new RangeError(`frame-model: unknown corner bracket choice ${String(input.brackets)}`);
  const panelThickness=input.panelThickness===undefined?DEFAULT_PANEL_THICKNESS:input.panelThickness;
  if(!PANEL_THICKNESSES.includes(panelThickness)) throw new RangeError(`frame-model: unknown panel thickness ${String(input.panelThickness)}`);
  const gasket=input.gasket===undefined?DEFAULT_GASKET:input.gasket;
  if(!GASKET_THICKNESSES.includes(gasket)) throw new RangeError(`frame-model: unknown gasket ${String(input.gasket)}`);
  const spacing=input.spacing===undefined?DEFAULT_SCREW_SPACING:input.spacing;
  if(!SCREW_SPACINGS.includes(spacing)) throw new RangeError(`frame-model: unknown screw spacing ${String(input.spacing)}`);
  const requestedCoverage=input.coverage??DEFAULT_PANEL_COVERAGE;
  if(!PANEL_COVERAGES.includes(requestedCoverage)) throw new RangeError(`frame-model: unknown panel coverage ${String(input.coverage)}`);
  const coverage=frameSupportsFullCoverage(input.tier,rules)?requestedCoverage:DEFAULT_PANEL_COVERAGE;
  const finish=input.finish??DEFAULT_EXTRUSION_FINISH;
  if(!EXTRUSION_FINISHES.includes(finish)) throw new RangeError(`frame-model: unknown extrusion finish ${String(input.finish)}`);
  const stack=panelThickness+gasket;
  const panelScrew=slotM5Bhcs(stack) as PanelScrew;
  if(!(PANEL_SCREWS as readonly string[]).includes(panelScrew)) throw new RangeError(`frame-model: a ${stack} mm panel stack takes ${panelScrew} by the slot rule, which the frame hardware does not carry`);
  const slotProblems=slotScrewProblems(must(screwLengthOf(panelScrew),'panel screw length'),stack);
  if(slotProblems.length) throw new RangeError(`frame-model: ${slotProblems.join('; ')}`);
  const pitch=spacing==='tight'?rules.panel.target_pitch*rules.panel.tight_pitch_factor:rules.panel.target_pitch;
  const build_x=positive(input.build_x,'build_x'), build_y=positive(input.build_y,'build_y'), build_z=positive(input.build_z,'build_z');
  const requested=input.top_hat_extra;
  if(typeof requested!=='number'||!Number.isFinite(requested)||requested<0) throw new RangeError(`frame-model: top_hat_extra must be zero or more, got ${String(requested)}`);
  const top_hat_extra=familyRule.fixedGantry?requested:0;
  const clear_under=familyRule.fixedGantry?build_z+rules.z_offset:null;
  const top_hat=familyRule.fixedGantry?rules.top_hat_stock+top_hat_extra:null;
  const z_bot_inner=clear_under===null
    ?familyValue(familyRule.z_bot_inner,'z_bot_inner',family)
    :-(rules.gantry_h/2)-clear_under;
  const z_top_inner=top_hat===null
    ?build_z+familyValue(familyRule.z_top_offset,'z_top_offset',family)
    :rules.gantry_h/2+top_hat;
  const vert_zc=(z_bot_inner+z_top_inner)/2;
  return {
    build_x,build_y,build_z,top_hat_extra,
    family,tier:input.tier,baseTier:tier.baseTier,door,brackets,
    rowName:frameRowName(family,input.tier),doorRowName:doorRowName(family,input.tier,door,rules),
    z_offset:rules.z_offset,top_hat_stock:rules.top_hat_stock,pv:tier.pv,band_h:tier.band_h,
    h_len_x:build_x+rules.member_margin,h_len_y:build_y+rules.member_margin,
    clear_under,top_hat,
    frame_h:z_top_inner-z_bot_inner+2*tier.band_h,
    z_bot_inner,z_top_inner,
    vert_zc,gantry_row_v:familyRule.gantryRow?-vert_zc:null,
    panelThickness,gasket,spacing,coverage,finish,stack,panelScrew,pitch
  };
}

function doorMountPoint(params:FrameParams):FramePoint{
  return {x:0,y:round4(-(params.h_len_y/2+params.pv)),z:round4(params.vert_zc)};
}

export function frameMembers(params:FrameParams,rules:FrameRules=activeFrameRules(),door:FrameDoor|null=frameDoor(params,rules)):FrameMember[]{
  const tier=rules.tiers[params.tier], family=rules.families[params.family];
  const member=(role:MemberRole,profile:ExtrusionProfile,lengthMm:number,count:number):FrameMember=>
    ({role,profile,lengthMm:round4(lengthMm),partName:extrusionPartName(profile,lengthMm,params.finish),count});
  const members:FrameMember[]=[
    member('vertical',tier.verticalProfile,params.frame_h,4),
    member('bottom-x',tier.bandProfile,params.h_len_x,2),
    member('bottom-y',tier.bandProfile,params.h_len_y,2),
    member('top-x',tier.bandProfile,params.h_len_x,2),
    member('top-y',tier.bandProfile,params.h_len_y,2)
  ];
  if(family.fixedGantry) members.push(member('gantry-y',tier.gantryProfile,params.h_len_y,2));
  if(family.flyingGantryMember){
    const flying=rules.flyingGantry;
    members.push(member('flying-gantry-y',flying.profile,params.build_y+flying.len_offset,flying.count));
  }
  if(family.rearMembers){
    members.push(member('rear',rules.rear_profile,params.build_x+rules.rear_len_offset,1));
    members.push(member('rear-middle-vertical',rules.rear_profile,familyValue(params.clear_under,'clear_under',params.family),1));
  }
  if(family.bedSupports) members.push(member('bed-support',rules.bedSupport.profile,params.h_len_y,rules.bedSupport.count));
  if(door){
    members.push(member('door-vertical',door.verticalProfile,door.verticalLengthMm,2));
    members.push(member('door-horizontal',door.horizontalProfile,door.horizontalLengthMm,2));
  }
  return members;
}

interface PanelHoleGrid { nx:number;ny:number;sx:number;sy:number;us:number[];vs:number[] }

export function panelHoleGrid(widthMm:number,heightMm:number,rules:FrameRules=DEFAULT_FRAME_RULES,pitch:number=rules.panel.target_pitch):PanelHoleGrid{
  const {edge_inset,minIntervals}=rules.panel;
  const target_pitch=positive(pitch,'target pitch');
  const spanW=positive(widthMm,'panel width')-2*edge_inset, spanH=positive(heightMm,'panel height')-2*edge_inset;
  if(spanW<=0||spanH<=0) throw new RangeError(`frame-model: panel ${widthMm}x${heightMm} is too small for a ${edge_inset} mm edge inset`);
  const nx=Math.max(minIntervals,Math.round(spanW/target_pitch)), ny=Math.max(minIntervals,Math.round(spanH/target_pitch));
  const sx=spanW/nx, sy=spanH/ny;
  const axis=(span:number,n:number,step:number)=>Array.from({length:n+1},(_,i)=>round4(-span/2+i*step));
  return {nx,ny,sx:round4(sx),sy:round4(sy),us:axis(spanW,nx,sx),vs:axis(spanH,ny,sy)};
}

export function panelMargin(faceWidthMm:number,coverage:PanelCoverage,rules:FrameRules=DEFAULT_FRAME_RULES):number{
  const margin=rules.panel.outer_margin;
  if(coverage!=='full') return margin;
  return positive(faceWidthMm,'member face width')>margin?faceWidthMm:margin;
}

export function panelHoleLines(marginMm:number,rules:FrameRules=DEFAULT_FRAME_RULES):number[]{
  const inset=rules.panel.edge_inset;
  const inner=positive(marginMm,'panel margin')-inset;
  if(inner<inset) throw new RangeError(`frame-model: a ${marginMm} mm margin is too narrow for a ${inset} mm edge inset`);
  return inner-inset>1e-9?[inset,inner]:[inset];
}

export function zigzagLine(index:number,intervals:number,lines:number):number{
  if(lines<2) return 0;
  return Math.min(index,intervals-index)%2===0?0:1;
}

interface PanelEdgePlan { halfWidthMm:number;halfHeightMm:number;uLinesMm:readonly number[];vLinesMm:readonly number[] }

function perimeterHoles(grid:PanelHoleGrid,cornerSite:HoleSite,plan:PanelEdgePlan):PanelHole[]{
  const holes:PanelHole[]=[];
  grid.vs.forEach((v,j)=>{
    grid.us.forEach((u,i)=>{
      const onU=i===0||i===grid.nx, onV=j===0||j===grid.ny;
      if(!onU&&!onV) return;
      holes.push({
        u:onU?round4((i===0?-1:1)*(plan.halfWidthMm-at(plan.uLinesMm,zigzagLine(j,grid.ny,plan.uLinesMm.length)))):u,
        v:onV?round4((j===0?-1:1)*(plan.halfHeightMm-at(plan.vLinesMm,zigzagLine(i,grid.nx,plan.vLinesMm.length)))):v,
        site:onU&&onV?cornerSite:'slot'
      });
    });
  });
  return holes;
}

function gantryRowHoles(grid:PanelHoleGrid,v:number):PanelHole[]{
  return grid.us.slice(1,-1).map(u=>({u,v:round4(v),site:'slot' as const}));
}

function panel(role:PanelRole,widthMm:number,heightMm:number,holes:PanelHole[],count:number,rules:FrameRules,thicknessMm:number,
  marginUMm:number,marginVMm:number,cornerRadiusMm:number=rules.panel.corner_radius):FramePanel{
  return {
    role,widthMm:round4(widthMm),heightMm:round4(heightMm),
    thicknessMm,cornerRadiusMm,holeDiaMm:rules.panel.hole_dia,
    holes,marginUMm,marginVMm,count
  };
}

function framePanels(params:FrameParams,rules:FrameRules=DEFAULT_FRAME_RULES):FramePanel[]{
  const tier=rules.tiers[params.tier];
  const wallU=panelMargin(tier.verticalPanelFace,params.coverage,rules);
  const wallV=panelMargin(params.band_h,params.coverage,rules);
  const topM=panelMargin(tier.band_w,params.coverage,rules);
  const sideW=params.h_len_y+2*wallU, backW=params.h_len_x+2*wallU;
  const wallH=params.z_top_inner-params.z_bot_inner+2*wallV;
  const topW=params.h_len_x+2*topM, topH=params.h_len_y+2*topM;
  const pitch=params.pitch, thickness=params.panelThickness;
  const plan=(widthMm:number,heightMm:number,marginU:number,marginV:number):PanelEdgePlan=>({
    halfWidthMm:widthMm/2,halfHeightMm:heightMm/2,
    uLinesMm:panelHoleLines(marginU,rules),vLinesMm:panelHoleLines(marginV,rules)
  });
  const sideGrid=panelHoleGrid(sideW,wallH,rules,pitch);
  const sidePerimeter=perimeterHoles(sideGrid,'slot',plan(sideW,wallH,wallU,wallV));
  const sideHoles=rules.families[params.family].gantryRow
    ?[...sidePerimeter,...gantryRowHoles(sideGrid,familyValue(params.gantry_row_v,'gantry_row_v',params.family))]
    :sidePerimeter;
  const backHoles=perimeterHoles(panelHoleGrid(backW,wallH,rules,pitch),'slot',plan(backW,wallH,wallU,wallV));
  const topHoles=perimeterHoles(panelHoleGrid(topW,topH,rules,pitch),'end',plan(topW,topH,topM,topM));
  return [
    panel('side-left',sideW,wallH,sideHoles,1,rules,thickness,wallU,wallV),
    panel('side-right',sideW,wallH,sideHoles.map(hole=>({...hole})),1,rules,thickness,wallU,wallV),
    panel('back',backW,wallH,backHoles,1,rules,thickness,wallU,wallV),
    panel('top',topW,topH,topHoles,1,rules,thickness,topM,topM,topCornerRadius(params,topM,rules))
  ];
}

function topCornerRadius(params:FrameParams,topMarginMm:number,rules:FrameRules=DEFAULT_FRAME_RULES):number{
  const tier=rules.tiers[params.tier];
  return tier.verticalProfile==='4040-rounded'&&topMarginMm>rules.panel.outer_margin?tier.pv/2:rules.panel.corner_radius;
}

function frameGaskets(params:FrameParams,panels:readonly FramePanel[],rules:FrameRules=DEFAULT_FRAME_RULES):FrameGasket[]{
  if(!params.gasket) return [];
  const ringOf=(marginMm:number)=>marginMm<=rules.panel.outer_margin?rules.gasket.ring_width:rules.gasket.ring_width_full;
  return panels.map(item=>{
    const radius=item.holeDiaMm/2;
    const ringU=ringOf(item.marginUMm), ringV=ringOf(item.marginVMm);
    if(item.widthMm<=2*ringU||item.heightMm<=2*ringV) throw new RangeError(`frame-model: a ${item.widthMm}x${item.heightMm} panel is too small for a ${ringU}/${ringV} mm gasket ring`);
    const inRing=(hole:PanelHole)=>
      item.widthMm/2-Math.abs(hole.u)+radius<=ringU+1e-9||item.heightMm/2-Math.abs(hole.v)+radius<=ringV+1e-9;
    const holes=item.holes.filter(inRing).map(hole=>({...hole}));
    return {
      role:item.role,widthMm:item.widthMm,heightMm:item.heightMm,thicknessMm:params.gasket,ringWidthMm:ringU,ringWidthVMm:ringV,
      cornerRadiusMm:item.cornerRadiusMm,holeDiaMm:item.holeDiaMm,holes,openHoles:item.holes.length-holes.length,count:item.count
    };
  });
}

function frameGasketStrips(params:FrameParams,gaskets:readonly FrameGasket[],panels:readonly FramePanel[],rules:FrameRules=DEFAULT_FRAME_RULES):FrameGasketStrip[]{
  if(!params.gasket||!rules.families[params.family].gantryRow||!gaskets.length) return [];
  const rowV=round4(familyValue(params.gantry_row_v,'gantry_row_v',params.family));
  const width=positive(rules.gasket.strip_width,'gasket strip width');
  return gaskets.filter(ring=>ring.openHoles>0).map(ring=>{
    const item=panels.find(candidate=>candidate.role===ring.role);
    if(!item) throw new RangeError(`frame-model: the ${ring.role} gasket has no panel`);
    const innerH=ring.heightMm-2*ring.ringWidthVMm;
    if(Math.abs(rowV)+width/2>innerH/2) throw new RangeError(`frame-model: the ${ring.role} gantry row at v ${rowV} leaves no room for a ${width} mm strip inside the ring`);
    const lengthMm=round4(ring.widthMm-2*ring.ringWidthMm);
    const row=item.holes.filter(hole=>Math.abs(hole.v-rowV)<1e-6);
    if(row.length!==ring.openHoles) throw new RangeError(`frame-model: the ${ring.role} gasket leaves ${ring.openHoles} hole(s) open but its gantry row has ${row.length}`);
    const stray=row.find(hole=>Math.abs(hole.u)+item.holeDiaMm/2>lengthMm/2);
    if(stray) throw new RangeError(`frame-model: the gantry-row hole at u ${stray.u} runs off the ${lengthMm} mm strip`);
    return {
      role:ring.role,lengthMm,widthMm:width,thicknessMm:ring.thicknessMm,centreVMm:rowV,holeDiaMm:item.holeDiaMm,
      holes:row.map(hole=>({u:hole.u,v:0,site:hole.site})),count:ring.count
    };
  });
}

export function frontOpeningCornerBracket(params:FrameParams,rules:FrameRules=DEFAULT_FRAME_RULES):CornerBracket|null{
  if(params.brackets==='none'||params.door==='none'||params.door==='overlap') return null;
  const tier=rules.tiers[params.tier];
  if(!tier||tier.cornerBracket===rules.bracket.frontOpening.bracket) return null;
  return rules.bracket.frontOpening.bracket;
}

export function frameCornerBracketCount(family:FrameFamily,rules:FrameRules=DEFAULT_FRAME_RULES):number{
  const rule=rules.families[family];
  if(!rule) throw new RangeError(`frame-model: unknown family ${String(family)}`);
  return rules.bracket.cornerCount-(rule.bottomAlongYBrackets?0:rules.bracket.bottomAlongYCount);
}

export function frameBottomAlongYBrackets(family:FrameFamily,rules:FrameRules=DEFAULT_FRAME_RULES):boolean{
  const rule=rules.families[family];
  if(!rule) throw new RangeError(`frame-model: unknown family ${String(family)}`);
  return rule.bottomAlongYBrackets;
}

function frameBrackets(params:FrameParams,rules:FrameRules=DEFAULT_FRAME_RULES):FrameBracket[]{
  const corner=rules.tiers[params.tier].cornerBracket;
  const bracket=(role:BracketRole,type:CornerBracket,count:number):FrameBracket=>{
    const screwsEach=rules.bracket.screwsEach[type];
    return {role,type,count,screwPart:FASTENER_NAMES.bracketScrew,screwsEach,tNutsEach:screwsEach};
  };
  const swap=frontOpeningCornerBracket(params,rules);
  const swapped=swap?rules.bracket.frontOpening.count:0;
  const corners=frameCornerBracketCount(params.family,rules);
  const brackets=params.brackets==='none'?[]
    :[bracket('corner',corner,corners-swapped),...(swap?[bracket('corner',swap,swapped)]:[])];
  if(rules.families[params.family].rearMembers) brackets.push(bracket('rear-brace',rules.bracket.rearBrace,rules.bracket.rearBraceCount));
  return brackets;
}

function frameBedSupports(params:FrameParams,rules:FrameRules=DEFAULT_FRAME_RULES):FrameBedSupports|null{
  if(!rules.families[params.family].bedSupports) return null;
  const rule=rules.bedSupport;
  const x=round4(rule.centre_x), corners=rule.count*rule.cornersEach;
  return {
    profile:rule.profile,lengthMm:round4(params.h_len_y),partName:extrusionPartName(rule.profile,params.h_len_y,params.finish),count:rule.count,
    xPositionsMm:[-x,x],zBottomMm:round4(params.z_bot_inner),zTopMm:round4(params.z_bot_inner+rule.heightMm),
    cornerName:rule.corner,cornerCount:corners,
    fasteners:{'M5x10 BHCS':corners,'M5 shim 1mm':corners,'T-nut M5':corners,'M5x16 BHCS':corners}
  };
}

export function railHoles(lengthMm:number,pitchMm:number):number[]{
  const length=positive(lengthMm,'rail length'), pitch=positive(pitchMm,'rail hole pitch');
  const count=Math.floor(length/pitch);
  if(count<1) return [];
  const edge=(length-(count-1)*pitch)/2;
  return Array.from({length:count},(_,index)=>round4(edge+index*pitch));
}

function frameRails(params:FrameParams,rules:FrameRules=DEFAULT_FRAME_RULES):FrameRail[]{
  const rule=rules.rail, family=rules.families[params.family];
  const rail=(role:RailRole,profile:RailProfile,lengthMm:number,count:number):FrameRail=>{
    const section=rule.sections[profile];
    if(!section) throw new RangeError(`frame-model: no section on record for the ${String(profile)} rail`);
    const holes=railHoles(lengthMm,section.hole_p);
    return {
      role,profile,lengthMm:round4(lengthMm),partName:railPartName(profile,lengthMm),count,
      widthMm:section.widthMm,heightMm:section.heightMm,holes,
      throughDiaMm:section.hole_dia,counterboreDiaMm:section.counterbore_dia,
      counterboreDepthMm:section.counterbore_depth,leadInChamferMm:section.lead_in_chamfer,
      screwsEach:holes.length,tNutsEach:holes.length
    };
  };
  const rails=[rail('y-rail',rule.yProfile,params.build_y+rule.len_offset,rule.yCount)];
  if(family.zRails) rails.push(rail('z-rail',rule.zProfile,params.build_z+rule.len_offset,rule.zCount));
  return rails;
}

function frameRailFasteners(rails:readonly FrameRail[]):RailFasteners{
  let screws=0, nuts=0;
  rails.forEach(item=>{ screws+=item.screwsEach*item.count; nuts+=item.tNutsEach*item.count; });
  return {'M3x8 SHCS':screws,'T-nut M3':nuts};
}

function frameDoor(params:FrameParams,rules:FrameRules=DEFAULT_FRAME_RULES):FrameDoor|null{
  if(params.door==='none') return null;
  const style:PresentDoorStyle=params.door;
  const rowName=params.doorRowName;
  if(rowName===null) throw new RangeError(`frame-model: the ${style} door has no configuration row name`);
  const openWidthMm=params.h_len_x, openHeightMm=params.z_top_inner-params.z_bot_inner;
  const mountPointMm=doorMountPoint(params);
  if(style==='overlap'){
    const tier=rules.tiers[params.tier];
    const rounded=tier.verticalProfile==='4040-rounded';
    const verticalProfile:ExtrusionProfile=rounded?rules.door.roundedOverlapVertical.profile:tier.pv===20?'2020':'2040';
    const verticalReach=rounded?rules.door.roundedOverlapVertical.width:params.pv;
    return {
      style,rowName,
      openWidthMm:round4(openWidthMm),openHeightMm:round4(openHeightMm),
      outerWidthMm:round4(openWidthMm+2*verticalReach),outerHeightMm:round4(params.frame_h),
      depthMm:null,standoffMm:rules.door.door_gap,
      verticalProfile,verticalLengthMm:round4(params.frame_h),
      horizontalProfile:tier.band_h===20?'2020':'2040',horizontalLengthMm:round4(openWidthMm),
      panelWidthMm:round4(openWidthMm+2*rules.door.slot_engage),
      panelHeightMm:round4(openHeightMm+2*rules.door.slot_engage),
      panelThicknessMm:rules.door.panel_thickness,foamStripCount:rules.door.foamStripCount,
      mountPointMm
    };
  }
  const flush=rules.door.flush[style];
  const outerWidthMm=openWidthMm-rules.door.flush_clearance, outerHeightMm=openHeightMm-rules.door.flush_clearance;
  const innerWidthMm=outerWidthMm-2*flush.profile_width, innerHeightMm=outerHeightMm-2*flush.profile_width;
  return {
    style,rowName,
    openWidthMm:round4(openWidthMm),openHeightMm:round4(openHeightMm),
    outerWidthMm:round4(outerWidthMm),outerHeightMm:round4(outerHeightMm),
    depthMm:flush.depth,standoffMm:0,
    verticalProfile:flush.profile,verticalLengthMm:round4(outerHeightMm),
    horizontalProfile:flush.profile,horizontalLengthMm:round4(innerWidthMm),
    panelWidthMm:round4(innerWidthMm+2*flush.panel_engage),
    panelHeightMm:round4(innerHeightMm+2*flush.panel_engage),
    panelThicknessMm:rules.door.panel_thickness,foamStripCount:flush.foamStripCount,
    mountPointMm
  };
}

const emptyFasteners=():FrameFasteners=>({'M5x8 BHCS':0,'M5x10 BHCS':0,'T-nut M5':0});
const addFasteners=(into:FrameFasteners,from:FrameFasteners)=>{
  into['M5x8 BHCS']+=from['M5x8 BHCS'];into['M5x10 BHCS']+=from['M5x10 BHCS'];into['T-nut M5']+=from['T-nut M5'];
  if(from['M5x12 BHCS']) into['M5x12 BHCS']=(into['M5x12 BHCS']||0)+from['M5x12 BHCS'];
  return into;
};

function panelFasteners(item:FramePanel,screw:PanelScrew=FASTENER_NAMES.panelScrew):FrameFasteners{
  const screws=item.holes.length*item.count;
  const nuts=item.holes.filter(hole=>hole.site==='slot').length*item.count;
  const out:FrameFasteners={'M5x8 BHCS':0,'M5x10 BHCS':0,'T-nut M5':nuts};
  out[screw]=screws;
  return out;
}

function bracketFasteners(item:FrameBracket):FrameFasteners{
  return {'M5x8 BHCS':0,'M5x10 BHCS':item.count*item.screwsEach,'T-nut M5':item.count*item.tNutsEach};
}

export function frameFastenerCounts(model:FrameModel,scope:FastenerScope='total'):FrameFasteners{
  const total=emptyFasteners();
  if(scope!=='added') model.panels.forEach(item=>addFasteners(total,panelFasteners(item,model.params.panelScrew)));
  model.brackets.forEach(item=>{
    const isCore=item.role==='corner';
    if(scope==='total'||(scope==='core')===isCore) addFasteners(total,bracketFasteners(item));
  });
  return total;
}

const PANEL_PART_NAMES:Record<PanelRole,string>={'side-left':'Side panel','side-right':'Side panel',back:'Back panel',top:'Top panel'};
export const gasketPartName=(item:{widthMm:number;heightMm:number;ringWidthMm?:number;ringWidthVMm?:number},rules:FrameRules=DEFAULT_FRAME_RULES)=>{
  const standard=rules.gasket.ring_width;
  const ringU=item.ringWidthMm===undefined?standard:item.ringWidthMm;
  const ringV=item.ringWidthVMm===undefined?ringU:item.ringWidthVMm;
  const ring=ringU===standard&&ringV===standard?'':` ring ${mmLabel(ringU)}/${mmLabel(ringV)}`;
  return `Gasket ${mmLabel(item.widthMm)}x${mmLabel(item.heightMm)}${ring}`;
};
export const gasketStripPartName=(item:Pick<FrameGasketStrip,'lengthMm'|'widthMm'>)=>`Gasket strip ${mmLabel(item.lengthMm)}x${mmLabel(item.widthMm)}`;

function frameBom(model:FrameModel):FrameBomRow[]{
  const rows:FrameBomRow[]=[];
  const push=(name:string,kind:FrameBomRow['kind'],quantity:number)=>{
    const found=rows.find(row=>row.name===name&&row.kind===kind);
    if(found) found.quantity+=quantity; else rows.push({name,kind,quantity});
  };
  model.members.forEach(item=>push(item.partName,'extrusion',item.count));
  const thick=model.params.panelThickness===DEFAULT_PANEL_THICKNESS?'':` (${model.params.panelThickness}mm)`;
  model.panels.forEach(item=>push(PANEL_PART_NAMES[item.role]+thick,'panel',item.count));
  model.gaskets.forEach(item=>push(gasketPartName(item),'gasket',item.count));
  (model.gasketStrips||[]).forEach(item=>push(gasketStripPartName(item),'gasket',item.count));
  if(model.door){
    push('Door panel','door',1);
    if(model.door.foamStripCount) push('Foam Tape (3mm)','door',model.door.foamStripCount);
  }
  model.brackets.forEach(item=>push(hardwareLabel(item.type),'bracket',item.count));
  (model.rails||[]).forEach(item=>push(item.partName,'rail',item.count));
  const railFasteners=model.railFasteners;
  if(railFasteners){
    (Object.keys(railFasteners) as (keyof RailFasteners)[]).forEach(name=>{ if(railFasteners[name]) push(name,'fastener',railFasteners[name]); });
  }
  const bed=model.bedSupports;
  if(bed){
    push(hardwareLabel(bed.cornerName),'bracket',bed.cornerCount);
    (Object.keys(bed.fasteners) as (keyof BedSupportFasteners)[]).forEach(name=>{ if(bed.fasteners[name]) push(name,'fastener',bed.fasteners[name]); });
  }
  const fasteners=model.fasteners;
  (Object.keys(fasteners) as (keyof FrameFasteners)[]).forEach(name=>{ const quantity=fasteners[name]; if(quantity) push(name,'fastener',quantity); });
  return rows;
}

export function buildFrameModel(input:FrameInput,rules:FrameRules=activeFrameRules()):FrameModel{
  const params=frameParams(input,rules);
  const door=frameDoor(params,rules);
  const panels=framePanels(params,rules);
  const gaskets=frameGaskets(params,panels,rules);
  const rails=frameRails(params,rules);
  const model:FrameModel={
    input,params,
    members:frameMembers(params,rules,door),
    panels,
    rails,railFasteners:frameRailFasteners(rails),
    gaskets,
    gasketStrips:frameGasketStrips(params,gaskets,panels,rules),
    brackets:frameBrackets(params,rules),
    bedSupports:frameBedSupports(params,rules),
    door,doorMount:doorMountPoint(params),
    fasteners:emptyFasteners(),
    bom:[]
  };
  model.fasteners=frameFastenerCounts(model,'total');
  model.bom=frameBom(model);
  return model;
}

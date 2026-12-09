import type { HardwarePart } from './frame-hardware.js';

export type MemberRotation=readonly (readonly number[])[];

interface MemberFinish { body:string;cutEnd:string }

interface MemberHoleLaw {
  pitchMm:number;throughDiaMm:number;counterboreDiaMm:number;counterboreDepthMm:number;leadInChamferMm:number;
}

interface MemberCounterboreFace { axis:0|1|2;atMm:number }

interface MemberFastener { part:HardwarePart;library:string }

export interface MemberSpec {
  comp:string;
  kind:'extrusion'|'rail';
  profile:string;
  lengthMm:number;
  holes?:MemberHoleLaw;
  counterboreFace?:MemberCounterboreFace;
  fasteners?:readonly MemberFastener[];
  rotation:MemberRotation;
  translationMm:readonly number[];
  cadBoundsMm:{min:readonly number[];max:readonly number[]};
  finish:MemberFinish;
}

export const MEMBERS_FILE='members.json';
export const EXTRUSION_BODY_FINISH='Aluminum - Bead Blasted Black';
export const EXTRUSION_CUT_END_FINISH='Aluminum - Satin';
export const RAIL_FINISH_NAME='Steel - Satin';
export const RAIL_SCREW:MemberFastener=Object.freeze({part:'M3x8 SHCS',library:'Rail_fastener_M3x8_SHCS'});
export const RAIL_TNUT:MemberFastener=Object.freeze({part:'T-nut M3',library:'Rail_fastener_T_nut_M3'});
export const X_RAIL_TNUT:MemberFastener=Object.freeze({part:'T-nut M3',library:'Rail_fastener_X_rail_T_nut_M3'});

const membersByProject=new Map<string,readonly MemberSpec[]>();

export function parseMemberSpecs(value:unknown):readonly MemberSpec[]{
  if(!Array.isArray(value)) return [];
  return value.filter((item):item is MemberSpec=>!!item&&typeof item==='object'&&typeof (item as MemberSpec).comp==='string'
    &&((item as MemberSpec).kind==='extrusion'||(item as MemberSpec).kind==='rail')&&typeof (item as MemberSpec).profile==='string'
    &&typeof (item as MemberSpec).lengthMm==='number');
}

export function setGeneratedMembers(project:unknown,specs:readonly MemberSpec[]|null):void{
  const key=String(project||'');
  if(!key) return;
  if(specs&&specs.length) membersByProject.set(key,specs);
  else membersByProject.delete(key);
}

export function generatedMembersFor(project:unknown):readonly MemberSpec[]{
  return membersByProject.get(String(project||''))||[];
}

export function generatedMemberProjects():readonly string[]{
  return [...membersByProject.keys()];
}

export function memberProfileIds(specs:readonly MemberSpec[]):string[]{
  const seen:string[]=[];
  specs.forEach(spec=>{ if(!seen.includes(spec.profile)) seen.push(spec.profile); });
  return seen;
}

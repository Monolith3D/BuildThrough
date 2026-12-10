import { frameSizeTranslation } from './z-corner.js';
import { codePositions, codePositionsOf, configCode, parseConfigCode, type BuildMatrix, type MatrixAxis } from './build-lanes.js';
import { at, must } from './checked.js';
import { FRAME_AXES } from './frame-config.js';
import { buildFrameModel, type FrameInput, type FrameModel } from './frame-model.js';
import type { FramePlacement } from './frame-placement.js';
import { cellsSelected } from './matrix-selection-domain.js';
import { MATRIX_STATE } from './state-matrix.js';
export interface PrinterGantryConfig { [axis:string]:string|undefined }
interface StationChoice { station:string;row:string;corner?:string }
interface PrinterGantrySelection {
  choices:StationChoice[];drive:'awd'|'2wd';width:6|9;
  frontFit:number;rearFit:number;warnings:string[];
}

export function upgradePrinterCode(matrix:BuildMatrix,code:unknown):unknown{
  const parts=String(code||'').split('-');
  if(![10,14].includes(parts.length)||!matrix.axes?.some(a=>a.id==='protrusion')) return migrateDoorNone(matrix,withLateFields(matrix,code));
  const ids=['family','vertical','horizontal','door','doorprofile','brackets','panel','gasket','spacing','coverage'];
  const door=matrix.axes.find(a=>a.id===FRAME_AXES.door);
  const dropped=!!door&&!door.values?.some(v=>v.code==='N')&&parts[3]==='N';
  const legacy=dropped?[...parts.slice(0,3),(door.values?.find(v=>v.default)||door.values?.[0])?.code||'E',...parts.slice(4)]:parts;
  const parsed=parseConfigCode({...matrix,axes:matrix.axes.filter(a=>ids.includes(a.id)),codeOrder:ids},legacy.slice(0,10).join('-'));
  if(!parsed||Object.keys(parsed).length!==10) return code;
  const defaults=Object.fromEntries(matrix.axes.flatMap(a=>{ const code=(a.values?.find(v=>v.default)||a.values?.[0])?.code; return code===undefined?[]:[[a.id,code]]; }));
  return [configCode(matrix,{...defaults,...parsed,...(dropped&&matrix.axes.some(a=>a.id==='with_doors')?{with_doors:'N'}:{})}),...legacy.slice(10)].join('-');
}

function migrateDoorNone(matrix:BuildMatrix,code:unknown):unknown{
  const door=matrix.axes?.find(a=>a.id===FRAME_AXES.door), order=codePositions(matrix), atDoor=order.indexOf(FRAME_AXES.door);
  if(code==null||!door||door.values?.some(v=>v.code==='N')||atDoor<0) return code;
  const parts=String(code).split('-'), fallback=(door.values?.find(v=>v.default)||door.values?.[0])?.code;
  if(parts[atDoor]!=='N'||!fallback) return code;
  parts[atDoor]=fallback;
  const atWithDoors=order.indexOf('with_doors');
  if(atWithDoors>=0&&atWithDoors<parts.length) parts[atWithDoors]='N';
  return parts.join('-');
}

function appendedInclude(axis:MatrixAxis|undefined):boolean{
  const codes=(axis?.values||[]).map(value=>value.code).sort().join();
  return !!axis&&axis.id.startsWith('with_')&&codes==='N,Y'&&axis.values.find(value=>value.default)?.code==='N';
}

function withLateFields(matrix:BuildMatrix,code:unknown):unknown{
  if(code==null||code==='') return code;
  const parts=String(code).split('-');
  const order=codePositions(matrix);
  const axisAt=(position:string)=>matrix.axes?.find(axis=>codePositionsOf(axis).includes(position));
  let first=order.length;
  while(first>0){
    const axis=axisAt(at(order,first-1));
    if(!appendedInclude(axis)&&axis?.id!==FRAME_AXES.finish) break;
    first--;
  }
  if(first===order.length||parts.length<first) return code;
  let present=0;
  for(let index=first;index<order.length;index++){
    const token=parts[index];
    if(token==null||/^\d+$/.test(token)) break;
    const axis=must(axisAt(at(order,index)),'the late field at '+index);
    if(!axis.values.some(value=>value.code===token.toUpperCase())) return code;
    present++;
  }
  if(first+present===order.length) return code;
  const defaults=order.slice(first+present).map(position=>{
    const axis=must(axisAt(position),'the late field '+position);
    return must(axis.values.find(value=>value.default)||axis.values[0],'the default of '+axis.id).code;
  });
  return [...parts.slice(0,first+present),...defaults,...parts.slice(first+present)].join('-');
}

const STATIONS:readonly (readonly [string,string,string?])[]=[
  ['Front right mount','front_right'],['Front left mount','front_left'],['Rear right mount','rear_right'],['Rear left mount','rear_left'],
  ['Right XY joint','xy_right'],['Left XY joint','xy_left'],['','x_carriage'],['X endstop','x_endstop'],['Y endstop','y_endstop'],['','rear_brace'],
  ['Front right Z joint','z_joint','front_right'],['Front left Z joint','z_joint','front_left'],
  ['Rear left Z joint','z_joint','rear_left'],['Rear right Z joint','z_joint','rear_right']
];
const STATION_BY_CONTAINER=new Map(STATIONS.filter(([name])=>!!name).map(([name,station,corner])=>[name,{station,corner}]));

export function printerGantrySelection(config:PrinterGantryConfig,matrix:BuildMatrix|null|undefined=MATRIX_STATE.MAT):PrinterGantrySelection{
  const family=config.family||config.type||'FI',width=config.belt==='6'?6:9,drive=config.drive==='2'?'2wd':'awd',shaft=config.shortshaft||'0';
  const materialAxis=matrix?.axes?.find(a=>a.id==='material');
  if(!['FI','FL'].includes(family)||!['0','2','4'].includes(shaft)||(materialAxis&&config.material&&!materialAxis.values.some(v=>v.code===config.material))) throw new Error('Unsupported printer gantry choice');
  const offset=family==='FI'?4:6,protrusion=config.protrusion||'AL',front=drive==='2wd'||['AL','FR'].includes(protrusion)?'FT':'NP',rear=['AL','RE'].includes(protrusion)?'FT':'NP';
  const defaults=Object.fromEntries((matrix?.axes||[]).flatMap(a=>{ const c=(a.values.find(v=>v.default)||a.values[0])?.code; return c===undefined?[]:[[a.id,c]]; }));
  const cfg:Record<string,string>={...defaults,protrusion,drive:config.drive||'A',belt:config.belt||'9',shortshaft:shaft,...Object.fromEntries(Object.entries(config).filter((entry):entry is [string,string]=>typeof entry[1]==='string')),type:config.type||family,family};
  const found=new Map<string,StationChoice>([['x_carriage|',{station:'x_carriage',row:'Shared'}],...(family==='FI'?[['rear_brace|',{station:'rear_brace',row:rear}] as const]:[])]);
  for(const row of matrix?.rows||[]){
    const path=row.kind!=='option'&&row.sourcePath?row.sourcePath:'', plus=path.indexOf('+');
    const target=plus>=0?STATION_BY_CONTAINER.get(path.slice(0,plus)):undefined;
    if(!target||!cellsSelected(row.cells,cfg)) continue;
    const key=target.station+'|'+(target.corner||'');
    if(!found.has(key)) found.set(key,{station:target.station,...(target.corner?{corner:target.corner}:{}),row:path.slice(plus+1)});
  }
  const choices=STATIONS.flatMap(([,station,corner])=>{ const hit=found.get(station+'|'+(corner||'')); return hit?[hit]:[]; });
  const warnings=family==='FI'&&drive==='awd'&&shaft==='4'?['Check left-front short-shaft motor clearance against the selected Z system.']:[];
  return {choices,drive,width,frontFit:front==='NP'?offset:0,rearFit:rear==='NP'?offset:0,warnings};
}

export const SHARED_GEOMETRY_ROW='Shared';
const PLACEMENT_ONLY_SOURCES:Readonly<Record<string,readonly string[]>>=Object.freeze({y_endstop:Object.freeze([SHARED_GEOMETRY_ROW,'FT'])});

export const isPlacementOnlyStation=(station:string):boolean=>Object.hasOwn(PLACEMENT_ONLY_SOURCES,station);
export function sharedGeometryRows(station:string):readonly string[]{
  const rows=Object.hasOwn(PLACEMENT_ONLY_SOURCES,station)?PLACEMENT_ONLY_SOURCES[station]:undefined;
  if(!rows) throw new Error(station+' is not a placement-only station');
  return rows;
}
export function sharedGeometryRow(station:string,rows:Iterable<string>):string{
  const offered=new Set(rows),accepted=sharedGeometryRows(station),found=accepted.find(row=>offered.has(row));
  if(found===undefined) throw new Error('The '+station+' source has no shared geometry row ('+accepted.join(' or ')+')');
  return found;
}
export const geometryRowOf=(choice:{station:string;row:string},rows:Iterable<string>):string=>isPlacementOnlyStation(choice.station)?sharedGeometryRow(choice.station,rows):choice.row;
export const assemblyPlacementMm=(station:string,selection:Pick<PrinterGantrySelection,'rearFit'>,x:number,y:number):[number,number,number]=>(sharedGeometryRows(station),frameSizeTranslation(selection.rearFit,x,y));
export const assemblySizeDeltaMm=(station:string,x:number,y:number):[number,number,number]=>assemblyPlacementMm(station,{rearFit:0},x,y);

export { zCornerMatrix } from './z-corner.js';

export function printerRearShiftMm(selection:Pick<PrinterGantrySelection,'rearFit'>):number{ return 4-selection.rearFit; }

export function printerFrameModel(input:FrameInput):FrameModel{
  const model=buildFrameModel(input);
  if(input.family==='FL') model.members.push(must(buildFrameModel({...input,family:'FI'}).members.find(part=>part.role==='rear'),'the fixed gantry rear member'));
  return model;
}

export function shiftPrinterRear(placements:FramePlacement[],shiftMm:number):void{
  for(const part of placements) if(part.kind==='member'&&part.role==='rear'){
    part.matrix[13]=(part.matrix[13] as number)+shiftMm;part.bbox.min[1]+=shiftMm;part.bbox.max[1]+=shiftMm;
  }
}

import { DEFAULT_PANEL_THICKNESS, buildFrameModel, gasketPartName, gasketStripPartName, hardwareLabel } from './frame-model.js';
import { frameInputFromConfig, gantryIncludeField } from './frame-config.js';
import { frameHardware } from './frame-hardware.js';
import { printerFrameModel, printerGantrySelection, printerRearShiftMm, shiftPrinterRear } from './printer-config.js';
import { framePlacements } from './frame-placement.js';
import { PROJECT_STATE } from './state-project.js';
import type { BuildMatrix } from './build-lanes.js';
import type { PrinterGantryConfig } from './printer-config.js';
import type { FrameModel } from './frame-model.js';
import type { HardwareInstance } from './frame-hardware.js';
import type { FramePlacement } from './frame-placement.js';

export const FRAME_KEY_PREFIX='frame|';
export const FRAME_GENERATOR='frame';
export const FRAME_LAYER=1;
export function frameGenerated(){ return PROJECT_STATE.DS?.generated===FRAME_GENERATOR; }
export function carriesOwnGantry(){ return !!PROJECT_STATE.DS?.printer?.source; }

export type FrameGroup='printer-frame'|'printer-panels'|'printer-doors'|'printer-gantry';
export const FRAME_GROUP_INCLUDE:Readonly<Record<Exclude<FrameGroup,'printer-gantry'>,string>>=Object.freeze({
  'printer-frame':'with_frame','printer-panels':'with_panels','printer-doors':'with_doors'
});

export function placementGroup(item:FramePlacement):FrameGroup{
  if(item.kind==='door-member'||item.kind==='door-panel') return 'printer-doors';
  if(item.kind==='panel'||item.kind==='gasket'||item.kind==='gasket-strip') return 'printer-panels';
  return ['flying-gantry-y','rear','y-rail'].includes(item.role)?'printer-gantry':'printer-frame';
}
function gantryOwnedHardware(owner:string){ return owner.startsWith('rail-y-rail|')||owner.startsWith('bracket-rear|'); }
export function hardwareGroup(owner:string):FrameGroup{
  return owner.startsWith('panel-')?'printer-panels':gantryOwnedHardware(owner)?'printer-gantry':'printer-frame';
}

export function instanceName(item:FramePlacement,partNames:Map<string,string>){
  if(item.kind==='door-panel') return 'Door panel';
  if(item.kind==='gasket'&&item.panel) return gasketPartName(item.panel);
  if(item.kind==='gasket-strip'&&item.panel) return gasketStripPartName({lengthMm:item.panel.widthMm,widthMm:item.panel.heightMm});
  if(item.kind==='panel') return item.role==='back'?'Back panel':item.role==='top'?'Top panel':'Side panel';
  return partNames.get(item.role)||String(item.role);
}

export function bomName(item:FramePlacement,partNames:Map<string,string>){
  const thick=item.kind==='panel'&&item.panel&&item.panel.thicknessMm!==DEFAULT_PANEL_THICKNESS?` (${item.panel.thicknessMm}mm)`:'';
  return instanceName(item,partNames)+thick;
}

export interface FrameBuild { model:FrameModel;placements:FramePlacement[];hardware:HardwareInstance[];partNames:Map<string,string>;rearShift:number;printer:boolean }

export function frameBuild(matrix:BuildMatrix|null|undefined,config:Record<string,unknown>,size:Record<string,unknown>|null|undefined,
  {ownGantry,hardware:withHardware=true}:{ownGantry:boolean;hardware?:boolean}):FrameBuild{
  const input=frameInputFromConfig(matrix,config,size as Record<string,number>|null|undefined);
  if(config.with_doors==='N') input.door='none';
  const printer=!!matrix?.axes?.some(axis=>axis.id==='protrusion');
  const rearShift=printer?printerRearShiftMm(printerGantrySelection(config as PrinterGantryConfig,matrix)):0;
  const model=printer?printerFrameModel(input):buildFrameModel(input);
  let placements=framePlacements(model);
  let hardware=withHardware?frameHardware(model,placements):[];
  if(ownGantry){
    const gantryInclude=gantryIncludeField(matrix);
    placements=placements.filter(item=>placementGroup(item)!=='printer-gantry'&&(item.role!=='gantry-y'||config[gantryInclude]==='N'));
    hardware=hardware.filter(item=>!gantryOwnedHardware(item.owner));
  }
  const off=(group:Exclude<FrameGroup,'printer-gantry'>)=>config[FRAME_GROUP_INCLUDE[group]]==='N';
  if(off('printer-frame')){ placements=[]; hardware=[]; }
  if(off('printer-panels')){ placements=placements.filter(item=>placementGroup(item)!=='printer-panels'); hardware=hardware.filter(item=>!item.owner.startsWith('panel-')); }
  if(off('printer-doors')) placements=placements.filter(item=>placementGroup(item)!=='printer-doors');
  if(printer){
    shiftPrinterRear(placements,rearShift);
    hardware=hardware.filter(part=>!part.owner.startsWith('bracket-rear|'));
  }
  const partNames=new Map([...model.members,...model.rails].map(part=>[part.role,part.partName]));
  return {model,placements,hardware,partNames,rearShift,printer};
}

interface FrameBuildLine { name:string;quantity:number;include:string;piece:string }

export function frameBuildLines(build:FrameBuild):FrameBuildLine[]{
  const lines:FrameBuildLine[]=[];
  const add=(name:string,group:FrameGroup,quantity:number,piece:string)=>{
    if(group==='printer-gantry'||!quantity) return;
    const include=FRAME_GROUP_INCLUDE[group];
    const found=lines.find(line=>line.name===name&&line.include===include);
    if(found) found.quantity+=quantity; else lines.push({name,quantity,include,piece});
  };
  build.placements.forEach(item=>add(bomName(item,build.partNames),placementGroup(item),1,instanceName(item,build.partNames)));
  if(build.placements.length&&!build.placements.some(item=>item.role==='gantry-y')){
    const fixedY=build.model.members.find(item=>item.role==='gantry-y');
    if(fixedY) add(fixedY.partName,'printer-frame',fixedY.count,'');
  }
  build.hardware.forEach(item=>{ const label=hardwareLabel(item.part); add(label,hardwareGroup(item.owner),1,label); });
  if(build.placements.some(item=>item.kind==='door-panel')) add('Foam Tape (3mm)','printer-doors',build.model.door?.foamStripCount||0,'');
  return lines;
}

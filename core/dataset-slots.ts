import { MATRIX_STATE, setMatrix } from './state-matrix.js';
import { MODEL_STATE, setModel } from './state-model.js';
import { PROJECT_STATE, setProject } from './state-project.js';
import { at } from './checked.js';
import { NAMESPACE_JOIN } from './composition.js';
import type { DatasetRow } from './datasets.js';
import type { BuildSpec, MatrixDocument, VariantIndexRow } from './build-resolve.js';
import type { BuilderManifest, BuilderRegistryEntry, BuilderVariant } from './state.js';

export interface DatasetSlot {
  id:string;
  ds:DatasetRow;
  role:'owner'|'contributor';
  registry:Map<string,BuilderRegistryEntry>;
  variants:Array<BuilderVariant|null>;
  cells:Array<{group:import('three').Object3D;root:import('three').Object3D}>;
  MANIFEST:BuilderManifest|null;
  MAT:MatrixDocument|null;
  BUILD:BuildSpec|null;
  VARIANT_INDEX:VariantIndexRow[]|null;
  nVar:number;
  APPR:Record<string,string>;
  MATERIAL_BINDINGS:Record<string,string>;
  OCCURRENCE_SLOTS:Map<string,readonly string[]>;
  OCCURRENCE_SLOT_REP:Map<string,string>;
}

export function anchorSlot():DatasetSlot{
  return {
    get id(){ return PROJECT_STATE.dsKey||(PROJECT_STATE.DS&&PROJECT_STATE.DS.id)||''; },
    get ds(){ return PROJECT_STATE.DS; },
    role:'owner',
    get registry(){ return MODEL_STATE.registry; },
    get variants(){ return MODEL_STATE.variants; },
    get cells(){ return MODEL_STATE.cells; },
    get MANIFEST(){ return MODEL_STATE.MANIFEST; }, set MANIFEST(value){ setModel('MANIFEST', value); },
    get MAT(){ return MATRIX_STATE.MAT; }, set MAT(value){ setMatrix('MAT', value); },
    get BUILD(){ return MODEL_STATE.BUILD; }, set BUILD(value){ setModel('BUILD', value); },
    get VARIANT_INDEX(){ return MODEL_STATE.VARIANT_INDEX; }, set VARIANT_INDEX(value){ setModel('VARIANT_INDEX', value); },
    get nVar(){ return MODEL_STATE.nVar; }, set nVar(value){ setModel('nVar', value); },
    get APPR(){ return MODEL_STATE.APPR; }, set APPR(value){ setModel('APPR', value); },
    get MATERIAL_BINDINGS(){ return MODEL_STATE.MATERIAL_BINDINGS; }, set MATERIAL_BINDINGS(value){ setModel('MATERIAL_BINDINGS', value); },
    get OCCURRENCE_SLOTS(){ return MODEL_STATE.OCCURRENCE_SLOTS; }, set OCCURRENCE_SLOTS(value){ setModel('OCCURRENCE_SLOTS', value); },
    get OCCURRENCE_SLOT_REP(){ return MODEL_STATE.OCCURRENCE_SLOT_REP; }, set OCCURRENCE_SLOT_REP(value){ setModel('OCCURRENCE_SLOT_REP', value); }
  };
}

export function contributorSlot(id:string,ds:DatasetRow):DatasetSlot{
  return {
    id,ds,role:'contributor',
    registry:new Map(),variants:[],cells:[],
    MANIFEST:null,MAT:null,BUILD:null,VARIANT_INDEX:null,nVar:0,
    APPR:{},MATERIAL_BINDINGS:{},
    OCCURRENCE_SLOTS:new Map(),OCCURRENCE_SLOT_REP:new Map()
  };
}

export function setSlots(list:DatasetSlot[]){ setProject('SLOTS', list); return PROJECT_STATE.SLOTS; }

export function slots():DatasetSlot[]{
  const list=PROJECT_STATE.SLOTS;
  return Array.isArray(list)&&list.length?list:[anchorSlot()];
}

function ownerSlot():DatasetSlot{ return at(slots(),0); }

export function slotOf(id:string):DatasetSlot|null{
  return slots().find(slot=>slot.id===id)||null;
}

export function single():boolean{ const list=PROJECT_STATE.SLOTS; return !Array.isArray(list)||list.length<2; }

export function slotRegistries():Array<Map<string,BuilderRegistryEntry>>{
  return slots().map(slot=>slot.registry);
}

export function resolveSlotKey(key:string):{slot:DatasetSlot;key:string}|null{
  const raw=String(key||'');
  const at=raw.indexOf(NAMESPACE_JOIN);
  if(at<=0) return {slot:ownerSlot(),key:raw};
  const slot=slotOf(raw.slice(0,at));
  return slot?{slot,key:raw.slice(at+NAMESPACE_JOIN.length)}:null;
}

export function slotEntry(key:string):BuilderRegistryEntry|undefined{
  const found=resolveSlotKey(key);
  return found?found.slot.registry.get(found.key):undefined;
}

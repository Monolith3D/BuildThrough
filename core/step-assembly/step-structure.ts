import { at, must } from '../checked.js';

export type Matrix16=readonly number[];

export interface StepLeaf {
  names:readonly string[];
  matrix:Matrix16;
  rank:number;
  definition:number;
}
export interface StepItemColor { rank:number;kind:'solid'|'face';rgb:readonly [number,number,number] }
export interface StepStructure {
  leaves:StepLeaf[];unitMm:number;entities:number;
  colors:ReadonlyMap<number,readonly StepItemColor[]>;
}

type Arg=null|number|string|{r:number}|{e:string}|{t:string;a:Arg[]}|Arg[];
interface Entity { type:string;rank:number;args?:Arg[];parts?:Record<string,Arg[]> }

const STYLE_CHAIN=['PRESENTATION_STYLE_ASSIGNMENT','PRESENTATION_STYLE_BY_CONTEXT','SURFACE_STYLE_USAGE','SURFACE_SIDE_STYLE',
  'SURFACE_STYLE_FILL_AREA','FILL_AREA_STYLE','FILL_AREA_STYLE_COLOUR','SURFACE_STYLE_RENDERING','SURFACE_STYLE_RENDERING_WITH_PROPERTIES',
  'COLOUR_RGB','DRAUGHTING_PRE_DEFINED_COLOUR'];
const SOLIDS=['MANIFOLD_SOLID_BREP','BREP_WITH_VOIDS','FACETED_BREP','SHELL_BASED_SURFACE_MODEL'];
const SHELLS=['CLOSED_SHELL','OPEN_SHELL'];
const WANT=new Set(['PRODUCT_DEFINITION',
  'PRODUCT_DEFINITION_SHAPE','SHAPE_DEFINITION_REPRESENTATION','NEXT_ASSEMBLY_USAGE_OCCURRENCE','CONTEXT_DEPENDENT_SHAPE_REPRESENTATION',
  'ITEM_DEFINED_TRANSFORMATION','AXIS2_PLACEMENT_3D','CARTESIAN_POINT','DIRECTION',
  'STYLED_ITEM','OVER_RIDING_STYLED_ITEM',...STYLE_CHAIN,...SOLIDS,...SHELLS,'SHAPE_REPRESENTATION_RELATIONSHIP']);
const isShapeRepresentation=(type:string)=>type.endsWith('SHAPE_REPRESENTATION')&&type!=='CONTEXT_DEPENDENT_SHAPE_REPRESENTATION';
const wanted=(type:string)=>WANT.has(type)||isShapeRepresentation(type);
const COMPLEX=/REPRESENTATION_RELATIONSHIP|GLOBAL_UNIT_ASSIGNED_CONTEXT|LENGTH_UNIT/;

const SPACE=new Set([' ','\n','\r','\t']);

function entityEnd(text:string,from:number):number{
  let i=from;
  for(;;){
    const quote=text.indexOf("'",i), semi=text.indexOf(';',i);
    if(semi<0) return text.length;
    if(quote<0||semi<quote) return semi+1;
    let k=quote+1;
    for(;;){
      const close=text.indexOf("'",k);
      if(close<0) return text.length;
      if(text[close+1]==="'"){ k=close+2;continue; }
      i=close+1;break;
    }
  }
}

function parameters(text:string,open:number):[Arg[],number]{
  const out:Arg[]=[];
  let i=open+1;
  for(;;){
    while(i<text.length&&(SPACE.has(at(text,i))||text[i]===',')) i++;
    const c=text[i];
    if(c===undefined) return [out,i];
    if(c===')') return [out,i+1];
    if(c==="'"){
      let value='',k=i+1;
      for(;;){
        const close=text.indexOf("'",k);
        if(close<0){ i=text.length;break; }
        if(text[close+1]==="'"){ value+=text.slice(k,close)+"'";k=close+2;continue; }
        value+=text.slice(k,close);i=close+1;break;
      }
      out.push(value);continue;
    }
    if(c==='#'){
      let k=i+1;
      while(k<text.length&&at(text,k)>='0'&&at(text,k)<='9') k++;
      out.push({r:Number(text.slice(i+1,k))});i=k;continue;
    }
    if(c==='('){ const [list,k]=parameters(text,i);out.push(list);i=k;continue; }
    if(c==='$'||c==='*'){ out.push(null);i++;continue; }
    if(c==='.'){ const close=text.indexOf('.',i+1);out.push({e:text.slice(i+1,close)});i=close+1;continue; }
    let k=i;
    while(k<text.length&&text[k]!==','&&text[k]!=='('&&text[k]!==')') k++;
    const token=text.slice(i,k).trim();
    if(text[k]==='('){ const [list,next]=parameters(text,k);out.push({t:token,a:list});i=next;continue; }
    out.push(Number(token));i=k;
  }
}

function entityTable(text:string):Map<number,Entity>{
  const start=text.indexOf('DATA;');
  if(start<0) throw new Error('not a STEP file (no DATA section)');
  const end=text.indexOf('ENDSEC;',start);
  const table=new Map<number,Entity>();
  const head=/#(\d+)\s*=\s*/g;
  head.lastIndex=start;
  let rank=0;
  for(let match=head.exec(text);match&&match.index<end;match=head.exec(text)){
    rank++;
    const id=Number(match[1]);
    const i=head.lastIndex;
    if(text[i]==='('){
      const close=entityEnd(text,i);
      const body=text.slice(i,close);
      head.lastIndex=close;
      if(!COMPLEX.test(body)) continue;
      const parts:Record<string,Arg[]>={};
      let k=1;
      while(k<body.length){
        while(k<body.length&&SPACE.has(at(body,k))) k++;
        if(body[k]===')'||body[k]===';'||k>=body.length) break;
        let j=k;
        while(j<body.length&&body[j]!=='(') j++;
        const type=body.slice(k,j).trim();
        const [list,next]=parameters(body,j);
        parts[type]=list;k=next;
      }
      table.set(id,{type:'',rank,parts});
      continue;
    }
    let j=i;
    while(j<text.length&&text[j]!=='(') j++;
    const type=text.slice(i,j).trim();
    if(wanted(type)){
      const [args,next]=parameters(text,j);
      table.set(id,{type,rank,args});
      head.lastIndex=next;
    }else{
      table.set(id,{type,rank});
      head.lastIndex=entityEnd(text,j);
    }
  }
  return table;
}

const refOf=(value:Arg|undefined):number|null=>value&&typeof value==='object'&&!Array.isArray(value)&&'r' in value?value.r:null;
const textOf=(value:Arg|undefined):string=>typeof value==='string'?value:'';

export function multiply(a:Matrix16,b:Matrix16):number[]{
  const out=new Array<number>(16).fill(0);
  for(let r=0;r<4;r++) for(let c=0;c<4;c++){ let sum=0;for(let k=0;k<4;k++) sum+=at(a,r*4+k)*at(b,k*4+c);out[r*4+c]=sum; }
  return out;
}
export function invertRigid(m:Matrix16):number[]{
  const r:readonly [number,number,number,number,number,number,number,number,number]=[at(m,0),at(m,4),at(m,8),at(m,1),at(m,5),at(m,9),at(m,2),at(m,6),at(m,10)];
  const t:readonly [number,number,number]=[at(m,3),at(m,7),at(m,11)];
  return [r[0],r[1],r[2],-(r[0]*t[0]+r[1]*t[1]+r[2]*t[2]),
    r[3],r[4],r[5],-(r[3]*t[0]+r[4]*t[1]+r[5]*t[2]),
    r[6],r[7],r[8],-(r[6]*t[0]+r[7]*t[1]+r[8]*t[2]),0,0,0,1];
}
export const IDENTITY16:Matrix16=Object.freeze([1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]);

const SI_PREFIX:Readonly<Record<string,number>>={MILLI:1,CENTI:10,DECI:100,KILO:1e6,MICRO:1e-3};

function lengthUnitMm(table:Map<number,Entity>):number{
  const lengthUnit=(id:number|null):number|null=>{
    const unit=id!=null?table.get(id):undefined;
    const parts=unit?.parts;
    if(!parts||!('LENGTH_UNIT' in parts)) return null;
    const si=parts.SI_UNIT;
    if(si){
      const prefix=si[0]&&typeof si[0]==='object'&&!Array.isArray(si[0])&&'e' in si[0]?si[0].e:'';
      return prefix?(SI_PREFIX[prefix]??null):1000;
    }
    const converted=parts.CONVERSION_BASED_UNIT;
    if(converted&&/INCH/i.test(textOf(converted[0]))) return 25.4;
    if(converted&&/FOOT/i.test(textOf(converted[0]))) return 304.8;
    return null;
  };
  for(const entity of table.values()){
    const units=entity.parts?.GLOBAL_UNIT_ASSIGNED_CONTEXT?.[0];
    if(!Array.isArray(units)) continue;
    for(const unit of units){ const mm=lengthUnit(refOf(unit));if(mm!=null) return mm; }
  }
  return 1;
}

function placement(table:Map<number,Entity>,id:number|null,unitMm:number):number[]{
  const entity=id!=null?table.get(id):undefined;
  if(!entity||entity.type!=='AXIS2_PLACEMENT_3D'||!entity.args) throw new Error('a placement is not an AXIS2_PLACEMENT_3D (#'+id+')');
  type Vec3=[number,number,number];
  const numbers=(ref:Arg|undefined):Vec3|null=>{
    const target=table.get(refOf(ref)??-1);
    const list=target?.args?.[1];
    return Array.isArray(list)?[Number(list[0]),Number(list[1]),Number(list[2])]:null;
  };
  const p=numbers(entity.args[1])||[0,0,0];
  const unit=(v:Vec3):Vec3=>{ const l=Math.hypot(v[0],v[1],v[2]);return [v[0]/l,v[1]/l,v[2]/l]; };
  const z=unit(numbers(entity.args[2])||[0,0,1]);
  let x=numbers(entity.args[3])||(Math.abs(z[0])<0.9?[1,0,0]:[0,1,0]);
  const dot=x[0]*z[0]+x[1]*z[1]+x[2]*z[2];
  x=unit([x[0]-dot*z[0],x[1]-dot*z[1],x[2]-dot*z[2]]);
  const y:Vec3=[z[1]*x[2]-z[2]*x[1],z[2]*x[0]-z[0]*x[2],z[0]*x[1]-z[1]*x[0]];
  return [x[0],y[0],z[0],p[0]*unitMm,x[1],y[1],z[1],p[1]*unitMm,x[2],y[2],z[2],p[2]*unitMm,0,0,0,1];
}

export function readStepStructure(text:string):StepStructure{
  const table=entityTable(text);
  const unitMm=lengthUnitMm(table);
  const definitions=new Map<number,{rank:number}>(), definitionShape=new Map<number,number>(), representation=new Map<number,number>();
  for(const [id,entity] of table) if(entity.type==='PRODUCT_DEFINITION') definitions.set(id,{rank:entity.rank});
  for(const [id,entity] of table) if(entity.type==='PRODUCT_DEFINITION_SHAPE') definitionShape.set(id,refOf(entity.args?.[2])??-1);
  for(const entity of table.values()) if(entity.type==='SHAPE_DEFINITION_REPRESENTATION'){
    const defined=definitionShape.get(refOf(entity.args?.[0])??-1);
    if(defined!=null&&definitions.has(defined)) representation.set(defined,refOf(entity.args?.[1])??-1);
  }
  interface Usage { id:number;name:string;parent:number;child:number;matrix:number[] }
  const usages=new Map<number,Usage>();
  for(const [id,entity] of table) if(entity.type==='NEXT_ASSEMBLY_USAGE_OCCURRENCE'){
    usages.set(id,{id,name:textOf(entity.args?.[1])||textOf(entity.args?.[0]),parent:refOf(entity.args?.[3])??-1,child:refOf(entity.args?.[4])??-1,matrix:[...IDENTITY16]});
  }
  for(const entity of table.values()) if(entity.type==='CONTEXT_DEPENDENT_SHAPE_REPRESENTATION'){
    const usage=usages.get(definitionShape.get(refOf(entity.args?.[1])??-1)??-1);
    if(!usage) continue;
    const relation=table.get(refOf(entity.args?.[0])??-1)?.parts;
    const reps=relation?.REPRESENTATION_RELATIONSHIP, withTransform=relation?.REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION;
    if(!reps||!withTransform) continue;
    const transform=table.get(refOf(withTransform[0])??-1);
    if(!transform||transform.type!=='ITEM_DEFINED_TRANSFORMATION'||!transform.args) continue;
    let from=refOf(transform.args[2]), to=refOf(transform.args[3]);
    if(refOf(reps[2])!==representation.get(usage.child)) [from,to]=[to,from];
    usage.matrix=multiply(placement(table,to,unitMm),invertRigid(placement(table,from,unitMm)));
  }
  const children=new Map<number,Usage[]>(), used=new Set<number>();
  for(const usage of usages.values()){
    let list=children.get(usage.parent);
    if(!list){ list=[];children.set(usage.parent,list); }
    list.push(usage);
    used.add(usage.child);
  }
  children.forEach(list=>list.sort((a,b)=>a.id-b.id));
  const leaves:StepLeaf[]=[];
  const walk=(definition:number,matrix:number[],names:string[],depth:number)=>{
    if(depth>64) throw new Error('the STEP assembly nests deeper than 64 levels');
    const kids=children.get(definition);
    if(!kids||!kids.length){
      const rank=definitions.get(definition)?.rank;
      if(rank!=null) leaves.push({names,matrix,rank,definition});
      return;
    }
    kids.forEach(kid=>walk(kid.child,multiply(matrix,kid.matrix),[...names,kid.name],depth+1));
  };
  [...definitions.keys()].filter(id=>!used.has(id)).sort((a,b)=>a-b).forEach(root=>walk(root,[...IDENTITY16],[],0));
  return {leaves,unitMm,entities:table.size,colors:itemColors(table,representation)};
}

const PREDEFINED:Readonly<Record<string,readonly [number,number,number]>>={
  black:[0,0,0],white:[1,1,1],red:[1,0,0],green:[0,1,0],blue:[0,0,1],yellow:[1,1,0],magenta:[1,0,1],cyan:[0,1,1]};

function itemColors(table:Map<number,Entity>,representation:ReadonlyMap<number,number>):Map<number,StepItemColor[]>{
  const refs=(value:Arg|undefined):number[]=>Array.isArray(value)?value.flatMap(v=>{ const r=refOf(v);return r==null?[]:[r]; }):[];
  const colourOf=(id:number|null,depth=0):[number,number,number]|null=>{
    const entity=id!=null?table.get(id):undefined;
    if(!entity?.args||depth>12) return null;
    const args=entity.args;
    if(entity.type==='COLOUR_RGB'){
      const rgb=[args[1],args[2],args[3]].map(Number);
      return rgb.every(v=>Number.isFinite(v))?[at(rgb,0),at(rgb,1),at(rgb,2)]:null;
    }
    if(entity.type==='DRAUGHTING_PRE_DEFINED_COLOUR'){
      const named=PREDEFINED[textOf(args[0]).toLowerCase()];
      return named?[named[0],named[1],named[2]]:null;
    }
    for(const arg of args){
      for(const ref of Array.isArray(arg)?refs(arg):[refOf(arg)]){
        if(ref==null||!STYLE_CHAIN.includes(table.get(ref)?.type||'')) continue;
        const found=colourOf(ref,depth+1);
        if(found) return found;
      }
    }
    return null;
  };
  const holder=new Map<number,number>(), owner=new Map<number,number>(), linked=new Map<number,number[]>();
  const link=(a:number,b:number)=>{ for(const [x,y] of [[a,b],[b,a]] as const){ const list=linked.get(x);if(list) list.push(y);else linked.set(x,[y]); } };
  const solidKind=new Set<number>(), faceKind=new Set<number>();
  for(const [id,entity] of table){
    const args=entity.args;
    if(!args) continue;
    if(SHELLS.includes(entity.type)) refs(args[1]).forEach(face=>{ holder.set(face,id);faceKind.add(face); });
    else if(entity.type==='SHELL_BASED_SURFACE_MODEL'||entity.type==='BREP_WITH_VOIDS'){ [refOf(args[1]),...refs(args[1]),...refs(args[2])].forEach(shell=>{ if(shell!=null) holder.set(shell,id); });solidKind.add(id); }
    else if(SOLIDS.includes(entity.type)){ const shell=refOf(args[1]);if(shell!=null) holder.set(shell,id);solidKind.add(id); }
    else if(isShapeRepresentation(entity.type)) refs(args[1]).forEach(item=>owner.set(item,id));
    else if(entity.type==='SHAPE_REPRESENTATION_RELATIONSHIP'){ const a=refOf(args[2]),b=refOf(args[3]);if(a!=null&&b!=null) link(a,b); }
  }
  const definitionOf=new Map<number,number>();
  for(const [definition,rep] of representation){
    const queue=[rep];
    while(queue.length){
      const next=must(queue.pop(),'a representation');
      if(definitionOf.has(next)) continue;
      definitionOf.set(next,definition);
      queue.push(...(linked.get(next)||[]));
    }
  }
  const byItem=new Map<number,[number,number,number]>();
  for(const pass of ['STYLED_ITEM','OVER_RIDING_STYLED_ITEM']) for(const entity of table.values()){
    if(entity.type!==pass||!entity.args) continue;
    const item=refOf(entity.args[2]);
    if(item==null||(!solidKind.has(item)&&!faceKind.has(item))) continue;
    const colour=refs(entity.args[1]).map(style=>colourOf(style)).find(Boolean);
    if(colour) byItem.set(item,colour);
  }
  const out=new Map<number,StepItemColor[]>();
  for(const kind of ['solid','face'] as const) byItem.forEach((rgb,item)=>{
    if((kind==='solid')!==solidKind.has(item)) return;
    const solid=kind==='solid'?item:holder.get(holder.get(item)??-1);
    const definition=definitionOf.get(owner.get(solid??-1)??-1);
    const rank=table.get(item)?.rank;
    if(definition==null||rank==null) return;
    const list=out.get(definition);
    const color:StepItemColor={rank,kind,rgb};
    if(list) list.push(color);else out.set(definition,[color]);
  });
  return out;
}

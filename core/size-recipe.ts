const SIZE_RECIPE_FORMAT='monolith-size-recipe-v1';
export type Vec3=[number,number,number];
export interface Box3 { min:Vec3;max:Vec3 }
type SizeFace='min'|'mid'|'max';
type SizeAnchor=SizeFace|number;
interface SizeRegions { cuts:readonly number[];at:readonly SizeAnchor[] }
type SizeAxisRule=SizeAnchor|readonly [SizeAnchor,SizeAnchor]|SizeRegions;
interface SizeHold { dim:string;at:readonly number[];add:readonly (readonly number[])[] }
interface SizePartRule { x:SizeAxisRule;y:SizeAxisRule;z:SizeAxisRule;hold?:readonly SizeHold[] }
interface SizeFamily { tree:string;size:Readonly<Record<string,number>> }
interface SizeStretch {
  box:Readonly<Record<string,Box3>>;
  hold:{x:SizeFace;y:SizeFace;z:SizeFace};
  grow:{x?:Readonly<Record<string,number>>;y?:Readonly<Record<string,number>>;z?:Readonly<Record<string,number>>};
}
export interface SizeRecipe {
  format:string;about?:string;
  axis:string;
  families:Readonly<Record<string,SizeFamily>>;
  stretch:SizeStretch;
  parts:Readonly<Record<string,Readonly<Record<string,SizePartRule>>>>;
}

interface SizedPart { lo:Vec3;hi:Vec3;shift:Vec3;stretch:[boolean,boolean,boolean];box:Box3;regions?:[SizedRegions|null,SizedRegions|null,SizedRegions|null] }
export interface SizedRegions { cuts:readonly number[];moves:number[] }
export interface SizedScene {
  family:string;tree:string;size:Record<string,number>;
  reference:boolean;
  bounds:Box3;referenceBounds:Box3;
  parts:Map<string,SizedPart>;
}
type ReferenceBox=(occId:string)=>Box3|null|undefined;

const AXES=['x','y','z'] as const;
const isRecord=(value:unknown):value is Record<string,unknown>=>!!value&&typeof value==='object'&&!Array.isArray(value);
const finite=(value:unknown):value is number=>typeof value==='number'&&Number.isFinite(value);
const isAnchor=(value:unknown):value is SizeAnchor=>value==='min'||value==='mid'||value==='max'||finite(value);
const isRegions=(value:unknown):value is SizeRegions=>isRecord(value)&&Array.isArray(value['cuts'])&&Array.isArray(value['at']);
const regionsOk=(value:SizeRegions)=>value.cuts.every(finite)&&value.cuts.every((c,k)=>k===0||c>(value.cuts[k-1] as number))
  &&value.at.length===value.cuts.length+1&&value.at.every(isAnchor);
const isBox3=(value:unknown):value is Box3=>isRecord(value)&&Array.isArray(value['min'])&&value['min'].length===3&&value['min'].every(finite)
  &&Array.isArray(value['max'])&&value['max'].length===3&&value['max'].every(finite)
  &&[0,1,2].every(i=>((value['min'] as number[])[i] as number)<((value['max'] as number[])[i] as number));

function stretchProblems(stretch:unknown,families:Record<string,unknown>):string[]{
  if(!isRecord(stretch)||!isRecord(stretch['box'])||!isRecord(stretch['hold'])||!isRecord(stretch['grow'])) return ['stretch must give box, hold and grow'];
  const problems:string[]=[];
  for(const axis of AXES) if(!['min','mid','max'].includes(String(stretch['hold'][axis]))) problems.push(`stretch.hold.${axis} must be min, mid or max`);
  for(const id of Object.keys(families)) if(!isBox3(stretch['box'][id])) problems.push(`stretch.box.${id} must be {min: [x, y, z], max: [x, y, z]} with min below max`);
  let grows=false;
  for(const [axis,by] of Object.entries(stretch['grow'])){
    if(!(AXES as readonly string[]).includes(axis)||!isRecord(by)||!Object.values(by).every(finite)){ problems.push(`stretch.grow.${axis} must map size axes to mm per mm on x, y or z`); continue; }
    for(const dim of Object.keys(by)){
      grows=true;
      for(const [id,family] of Object.entries(families)) if(isRecord(family)&&isRecord(family['size'])&&!finite(family['size'][dim])) problems.push(`stretch.grow.${axis} names ${dim}, which families.${id}.size does not give`);
    }
  }
  if(!grows) problems.push('stretch.grow must grow at least one axis by a size axis');
  return problems;
}

export function sizeRecipeProblems(doc:unknown):string[]{
  const problems:string[]=[];
  if(!isRecord(doc)) return ['must be an object'];
  if(doc['format']!==SIZE_RECIPE_FORMAT) problems.push(`format must be ${SIZE_RECIPE_FORMAT}`);
  if(typeof doc['axis']!=='string'||!doc['axis']) problems.push('axis must name the configuration axis of the families');
  const families=isRecord(doc['families'])?doc['families']:null;
  if(!families||!Object.keys(families).length) problems.push('families must name at least one family');
  for(const [id,family] of Object.entries(families||{})){
    if(!isRecord(family)||typeof family['tree']!=='string'||!isRecord(family['size'])||!Object.values(family['size']).every(finite)) problems.push(`families.${id} needs a tree and its size`);
  }
  problems.push(...stretchProblems(doc['stretch'],families||{}));
  const parts=isRecord(doc['parts'])?doc['parts']:null;
  if(!parts) problems.push('parts must be an object per family');
  for(const [id,rules] of Object.entries(parts||{})){
    if(!isRecord(rules)){ problems.push(`parts.${id} must be an object`); continue; }
    for(const [occ,rule] of Object.entries(rules)){
      if(!isRecord(rule)){ problems.push(`parts.${id}.${occ} must be an object`); continue; }
      for(const axis of AXES){
        const value=rule[axis];
        const ok=isAnchor(value)||Array.isArray(value)&&value.length===2&&value.every(isAnchor)||isRegions(value)&&regionsOk(value);
        if(!ok){ problems.push(`parts.${id}.${occ}.${axis} must be an anchor, two, or ascending cuts with one anchor more`); break; }
      }
      const hold=rule['hold'];
      if(hold!==undefined&&!(Array.isArray(hold)&&hold.every(h=>isRecord(h)&&typeof h['dim']==='string'&&Array.isArray(h['at'])&&h['at'].length>0
        &&h['at'].every(finite)&&Array.isArray(h['add'])&&h['add'].length===h['at'].length
        &&h['add'].every(v=>Array.isArray(v)&&v.length===3&&v.every(finite))))) problems.push(`parts.${id}.${occ}.hold must be dims with matching at and add`);
      if(problems.length>20) return problems;
    }
  }
  return problems;
}

function anchorFraction(anchor:SizeAnchor):number{
  return anchor==='min'?0:anchor==='mid'?0.5:anchor==='max'?1:anchor;
}

export function holdAt(hold:SizeHold,value:number):Vec3{
  const at=hold.at, add=hold.add;
  const pick=(k:number):Vec3=>{ const v=add[k]||[0,0,0]; return [v[0]||0,v[1]||0,v[2]||0]; };
  if(!at.length) return [0,0,0];
  if(value<=(at[0] as number)) return pick(0);
  const last=at.length-1;
  if(value>=(at[last] as number)) return pick(last);
  for(let k=0;k<last;k++){
    const a=at[k] as number, b=at[k+1] as number;
    if(value>=a&&value<=b){
      const t=b>a?(value-a)/(b-a):0, p=pick(k), q=pick(k+1);
      return [p[0]+(q[0]-p[0])*t,p[1]+(q[1]-p[1])*t,p[2]+(q[2]-p[2])*t];
    }
  }
  return pick(last);
}

const round4=(value:number)=>Math.round(value*1e4)/1e4;

function stretchedBox(stretch:SizeStretch,family:string,refSize:Record<string,number>,at:Record<string,number>):Box3|null{
  const ref=stretch.box[family];
  if(!ref) return null;
  const min:Vec3=[0,0,0], max:Vec3=[0,0,0];
  for(const [i,axis] of AXES.entries()){
    const lo=ref.min[i] as number, was=(ref.max[i] as number)-lo;
    let extent=was;
    for(const [dim,per] of Object.entries(stretch.grow[axis]||{})) extent+=per*((at[dim] as number)-(refSize[dim] as number));
    if(!(extent>0)) return null;
    const held=anchorFraction(stretch.hold[axis]);
    min[i]=lo+held*(was-extent);
    max[i]=min[i]+extent;
  }
  return {min,max};
}

export function recipeFamily(recipe:SizeRecipe,config:Readonly<Record<string,unknown>>|null|undefined):string|null{
  const value=config?String(config[recipe.axis]??''):'';
  return value&&recipe.families[value]?value:null;
}

export function sizedScene(recipe:SizeRecipe,config:Readonly<Record<string,unknown>>|null|undefined,size:Readonly<Record<string,number>>,referenceBox:ReferenceBox):SizedScene|null{
  const family=recipeFamily(recipe,config);
  if(!family) return null;
  const fam=recipe.families[family] as SizeFamily;
  const refSize:Record<string,number>={...fam.size};
  const at:Record<string,number>={...refSize};
  for(const id of Object.keys(refSize)){ const v=size[id]; if(finite(v)) at[id]=v; }
  const bounds=stretchedBox(recipe.stretch,family,refSize,at), referenceBounds=recipe.stretch.box[family];
  if(!bounds||!referenceBounds) return null;
  const reference=Object.keys(refSize).every(id=>at[id]===refSize[id]);

  const anchorShift=(i:number,anchor:SizeAnchor):number=>{
    const a=anchorFraction(anchor);
    const lo=bounds.min[i] as number, ext=(bounds.max[i] as number)-lo;
    const lo0=referenceBounds.min[i] as number, ext0=(referenceBounds.max[i] as number)-lo0;
    return (lo+a*ext)-(lo0+a*ext0);
  };
  const parts=new Map<string,SizedPart>();
  for(const [occId,rule] of Object.entries(recipe.parts[family]||{})){
    const ref=referenceBox(occId);
    if(!ref) continue;
    const held:Vec3=[0,0,0];
    for(const h of rule.hold||[]){
      const v=at[h.dim], v0=refSize[h.dim];
      if(!finite(v)||!finite(v0)) continue;
      const a=holdAt(h,v), b=holdAt(h,v0);
      for(let i=0;i<3;i++) held[i]=(held[i] as number)+(a[i] as number)-(b[i] as number);
    }
    const lo:Vec3=[0,0,0], hi:Vec3=[0,0,0], stretch:[boolean,boolean,boolean]=[false,false,false];
    const regions:[SizedRegions|null,SizedRegions|null,SizedRegions|null]=[null,null,null];
    AXES.forEach((axis,i)=>{
      const r=rule[axis];
      if(isRegions(r)){
        const moves=r.at.map(a=>round4(anchorShift(i,a)+(held[i] as number)));
        regions[i]={cuts:r.cuts,moves};
        lo[i]=moves[0] as number; hi[i]=moves[moves.length-1] as number;
        stretch[i]=new Set(r.at.map(anchorFraction)).size>1;
        return;
      }
      const pair=Array.isArray(r)?r as readonly [SizeAnchor,SizeAnchor]:[r as SizeAnchor,r as SizeAnchor] as const;
      lo[i]=round4(anchorShift(i,pair[0])+(held[i] as number));
      hi[i]=round4(anchorShift(i,pair[1])+(held[i] as number));
      stretch[i]=anchorFraction(pair[0])!==anchorFraction(pair[1]);
    });
    const shift=[0,1,2].map(i=>round4(((lo[i] as number)+(hi[i] as number))/2)) as Vec3;
    const box:Box3={min:ref.min.map((v,i)=>v+(lo[i] as number)) as Vec3,max:ref.max.map((v,i)=>v+(hi[i] as number)) as Vec3};
    parts.set(occId,{lo,hi,shift,stretch,box,...(regions.some(Boolean)?{regions}:{})});
  }
  return {family,tree:fam.tree,size:at,reference,bounds,referenceBounds,parts};
}

export function regionMove(regions:SizedRegions,x:number):number{
  let k=0;
  while(k<regions.cuts.length&&x>(regions.cuts[k] as number)) k++;
  return regions.moves[k] as number;
}

export function stretchCut(values:ArrayLike<number>):number|null{
  const sorted=Float64Array.from(values).sort();
  let best=-1, cut:number|null=null;
  for(let k=1;k<sorted.length;k++){
    const gap=(sorted[k] as number)-(sorted[k-1] as number);
    if(gap>best){ best=gap; cut=((sorted[k] as number)+(sorted[k-1] as number))/2; }
  }
  return best>0?cut:null;
}

export const SIZE_PLAYBACK_FORMAT='monolith-size-playback-v1';
export interface SizeTable { dims:readonly string[];values:readonly number[] }
type SizeMove=readonly [SizeTable,SizeTable,SizeTable];
interface SizePlaybackFamily {
  size:Readonly<Record<string,number>>;
  grid:Readonly<Record<string,readonly number[]>>;
  moves:readonly SizeMove[];
  poses:Readonly<Record<string,Readonly<Record<string,number>>>>;
  pivots:Readonly<Record<string,Readonly<Record<string,number>>>>;
  tracks:Readonly<Record<string,{from?:number;to?:number;pivot?:number;pivotPoint?:number}>>;
  copies?:Readonly<Record<string,Readonly<Record<string,{offset?:number;rowOffset?:number}>>>>;
}
export interface SizePlaybackDoc { format:string;dataset:string;graphRev:number;families:Readonly<Record<string,SizePlaybackFamily>> }

export function sizePlaybackProblems(doc:unknown):string[]{
  if(!isRecord(doc)) return ['must be an object'];
  const problems:string[]=[];
  if(doc['format']!==SIZE_PLAYBACK_FORMAT) problems.push(`format must be ${SIZE_PLAYBACK_FORMAT}`);
  if(!finite(doc['graphRev'])) problems.push('graphRev must be the revision of the graph it was written from');
  if(!isRecord(doc['families'])) return [...problems,'families must be an object'];
  for(const [id,f] of Object.entries(doc['families'])){
    if(!isRecord(f)||!isRecord(f['grid'])||!Array.isArray(f['moves'])||!isRecord(f['poses'])||!isRecord(f['pivots'])||!isRecord(f['tracks'])){ problems.push(`families.${id} needs grid, moves, poses, pivots and tracks`); continue; }
    const moves=f['moves'] as unknown[];
    if(!moves.every(m=>Array.isArray(m)&&m.length===3&&m.every(t=>isRecord(t)&&Array.isArray(t['dims'])&&Array.isArray(t['values'])&&t['values'].every(finite)))) problems.push(`families.${id}.moves must be three tables each`);
  }
  return problems;
}

export function sizeTableAt(table:SizeTable,grid:Readonly<Record<string,readonly number[]>>,size:Readonly<Record<string,number>>):number{
  const pos=table.dims.map(d=>{
    const values=grid[d]||[];
    const v=finite(size[d])?size[d]:(values[0]??0);
    const last=values.length-1;
    if(last<=0||v<=(values[0] as number)) return {i:0,t:0};
    if(v>=(values[last] as number)) return {i:last,t:0};
    let i=0;
    while(i<last-1&&(values[i+1] as number)<=v) i++;
    return {i,t:(v-(values[i] as number))/((values[i+1] as number)-(values[i] as number))};
  });
  const strides=table.dims.map((_,k)=>table.dims.slice(k+1).reduce((n,d)=>n*(grid[d]?.length??1),1));
  let total=0;
  for(let corner=0;corner<1<<table.dims.length;corner++){
    let weight=1, index=0;
    pos.forEach((p,k)=>{
      const up=(corner>>k)&1;
      weight*=up?p.t:1-p.t;
      index+=(p.i+up)*(strides[k] as number);
    });
    if(weight) total+=weight*(table.values[index]??0);
  }
  return total;
}

export function sizeMovesAt(family:SizePlaybackFamily,size:Readonly<Record<string,number>>):Vec3[]{
  return family.moves.map(move=>move.map(t=>round4(sizeTableAt(t,family.grid,size))) as Vec3);
}

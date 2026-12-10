import { codeHeadLength, matrixAxes, sizeKeyed } from './build-lanes.js';
import type { BuildConfig, BuildMatrix, MatrixDimension } from './build-lanes.js';

interface DimensionSurfaceGate { available(surface:string):boolean;offered(surface:string):boolean }
let surfaceGate:DimensionSurfaceGate|null=null;
export function setDimensionSurfaceGate(gate:DimensionSurfaceGate|null):void{ surfaceGate=gate; }

function surfaceAvailable(dimension:MatrixDimension):boolean{
  return !dimension.surface||!!surfaceGate&&surfaceGate.available(dimension.surface);
}

export function matrixDimensions(matrix:BuildMatrix|null|undefined):MatrixDimension[]{
  const declared=matrix&&Array.isArray(matrix.dimensions)?matrix.dimensions:[];
  return declared.some(dimension=>dimension&&dimension.surface)?declared.filter(surfaceAvailable):declared;
}

export function offeredDimensions(matrix:BuildMatrix|null|undefined):MatrixDimension[]{
  return matrixDimensions(matrix).filter(dimension=>!dimension.surface||!!surfaceGate&&surfaceGate.offered(dimension.surface));
}

function boundsMatch(when:Record<string,string[]>|undefined,config:Record<string,unknown>|null|undefined):boolean{
  if(!when||typeof when!=='object'||!config) return false;
  const keys=Object.keys(when);
  if(!keys.length) return false;
  return keys.every(axisId=>{
    const listed=when[axisId], chosen=config[axisId];
    return Array.isArray(listed)&&chosen!=null&&listed.includes(String(chosen));
  });
}

export function effectiveDimension(dimension:MatrixDimension,config:Record<string,unknown>|null|undefined=null):MatrixDimension{
  const rules=Array.isArray(dimension.bounds)?dimension.bounds.filter(rule=>rule&&boundsMatch(rule.when,config)):[];
  if(!rules.length&&!dimension.snap) return dimension;
  let min=dimension.min, max=dimension.max, step=dimension.step, snap=!!dimension.snap;
  for(const rule of rules){
    if(typeof rule.min==='number'&&Number.isFinite(rule.min)) min=Math.max(min,rule.min);
    if(typeof rule.max==='number'&&Number.isFinite(rule.max)) max=Math.min(max,rule.max);
    if(typeof rule.step==='number'&&Number.isFinite(rule.step)&&rule.step>0) step=Math.max(step,rule.step);
    if(rule.snap) snap=true;
  }
  if(min>max) max=min;
  if(snap&&step>0) max=min+Math.floor((max-min)/step)*step;
  return { ...dimension, min, max, step, snap };
}

function snapDimension(dimension:MatrixDimension,value:number):number{
  if(!dimension.snap||!(dimension.step>0)) return value;
  const steps=Math.max(0,Math.floor((dimension.max-dimension.min)/dimension.step));
  const slot=Math.max(0,Math.min(steps,Math.round((value-dimension.min)/dimension.step)));
  return dimension.min+slot*dimension.step;
}

export function clampDimension(dimension:MatrixDimension,value:unknown,config:Record<string,unknown>|null|undefined=null):number{
  const eff=effectiveDimension(dimension,config);
  const text=typeof value==='number'?value:String(value??'').trim();
  const raw=text===''?NaN:Number(text);
  const fallback=Math.max(eff.min,Math.min(eff.max,eff.default));
  if(!Number.isFinite(raw)) return snapDimension(eff,fallback);
  return snapDimension(eff,Math.max(eff.min,Math.min(eff.max,Math.round(raw))));
}

export function stepDimension(dimension:MatrixDimension,value:unknown,direction:number,config:Record<string,unknown>|null|undefined=null):number{
  const eff=effectiveDimension(dimension,config);
  const current=clampDimension(eff,value);
  const step=eff.step;
  if(!(step>0)||!direction) return current;
  const origin=eff.snap?eff.min:0;
  const offset=current-origin;
  const grid=direction>0?Math.floor(offset/step)+1:Math.ceil(offset/step)-1;
  return clampDimension(eff,origin+grid*step);
}

export function dimensionValues(matrix:BuildMatrix|null|undefined,size:Record<string,number>|null|undefined):Record<string,number>{
  const out:Record<string,number>={};
  matrixDimensions(matrix).forEach(dimension=>{ out[dimension.id]=clampDimension(dimension,size?size[dimension.id]:undefined); });
  return out;
}

export function dimensionApplies(dimension:MatrixDimension,config:Record<string,unknown>|null|undefined):boolean{
  const when=dimension.when;
  if(!when||typeof when!=='object') return true;
  return Object.keys(when).every(axisId=>{
    const listed=when[axisId], chosen=config?config[axisId]:undefined;
    return !Array.isArray(listed)||chosen==null||listed.includes(String(chosen));
  });
}

export function effectiveDimensionValues(matrix:BuildMatrix|null|undefined,size:Record<string,number>|null|undefined,config:Record<string,unknown>|null|undefined,dimensions:readonly MatrixDimension[]=matrixDimensions(matrix)):Record<string,number>{
  const out:Record<string,number>={};
  dimensions.forEach(dimension=>{
    out[dimension.id]=dimensionApplies(dimension,config)
      ? clampDimension(dimension,size?size[dimension.id]:undefined,config)
      : clampDimension(dimension,dimension.default,config);
  });
  return out;
}

export function dimensionCode(matrix:BuildMatrix|null|undefined,size:Record<string,number>|null|undefined,config:Record<string,unknown>|null|undefined=null,dimensions:readonly MatrixDimension[]=matrixDimensions(matrix)):string{
  if(!dimensions.length) return '';
  const values=effectiveDimensionValues(matrix,size,config,dimensions);
  return dimensions.map(dimension=>String(values[dimension.id])).join('-');
}

export function parseDimensionCode(matrix:BuildMatrix|null|undefined,parts:readonly unknown[]|null|undefined,config:Record<string,unknown>|null|undefined=null):Record<string,number>{
  const list=Array.isArray(parts)?parts:[];
  const out:Record<string,number>={};
  matrixDimensions(matrix).forEach((dimension,index)=>{ out[dimension.id]=clampDimension(dimension,list[index],config); });
  return out;
}

export function dimensionTail(matrix:BuildMatrix|null|undefined,code:unknown,dimensions:readonly MatrixDimension[]=matrixDimensions(matrix)):string[]{
  if(!dimensions.length) return [];
  const tail=String(code??'').split('-').slice(codeHeadLength(matrix));
  const keyed=tail.length===1?matrixAxes(matrix).find(axis=>sizeKeyed(axis)&&axis.values.some(value=>value.code.toUpperCase()===String(tail[0]).toUpperCase())):null;
  if(!keyed) return tail;
  const numbers=String(tail[0]).toUpperCase().split('X');
  return dimensions.map(dimension=>{ const at=(keyed.fromDimensions||[]).indexOf(dimension.id); return at<0?'':String(numbers[at]??''); });
}

export function applySizeKeys(matrix:BuildMatrix|null|undefined,config:BuildConfig,size:Record<string,number>|null|undefined,dimensions:readonly MatrixDimension[]=matrixDimensions(matrix)):boolean{
  const values=effectiveDimensionValues(matrix,size,config,dimensions);
  let changed=false;
  matrixAxes(matrix).filter(sizeKeyed).forEach(axis=>{
    const code=(axis.fromDimensions||[]).map(id=>String(values[id])).join('X');
    if(config[axis.id]!==code){ config[axis.id]=code; changed=true; }
  });
  return changed;
}

export function unstoredSizeText(label:string,code:string,stored:readonly string[]):string{
  const spell=(value:string)=>value.split('X').join(' × ')+' mm';
  return `No ${label} geometry is generated at ${spell(code)}. Generated sizes: ${stored.map(spell).join(', ')}.`;
}

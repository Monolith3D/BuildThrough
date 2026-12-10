import { codePositions, matrixAxes, sizeKeyed } from './build-lanes.js';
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

export function clampDimension(dimension:MatrixDimension,value:unknown):number{
  const text=typeof value==='number'?value:String(value??'').trim();
  const raw=text===''?NaN:Number(text);
  if(!Number.isFinite(raw)) return dimension.default;
  return Math.max(dimension.min,Math.min(dimension.max,Math.round(raw)));
}

export function stepDimension(dimension:MatrixDimension,value:unknown,direction:number):number{
  const current=clampDimension(dimension,value);
  const step=dimension.step;
  if(!(step>0)||!direction) return current;
  const grid=direction>0?Math.floor(current/step)+1:Math.ceil(current/step)-1;
  return clampDimension(dimension,grid*step);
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

export function effectiveDimensionValues(matrix:BuildMatrix|null|undefined,size:Record<string,number>|null|undefined,config:Record<string,unknown>|null|undefined):Record<string,number>{
  const values=dimensionValues(matrix,size);
  matrixDimensions(matrix).forEach(dimension=>{ if(!dimensionApplies(dimension,config)) values[dimension.id]=dimension.default; });
  return values;
}

export function dimensionCode(matrix:BuildMatrix|null|undefined,size:Record<string,number>|null|undefined,config:Record<string,unknown>|null|undefined=null):string{
  const dimensions=matrixDimensions(matrix);
  if(!dimensions.length) return '';
  const values=effectiveDimensionValues(matrix,size,config);
  return dimensions.map(dimension=>String(values[dimension.id])).join('-');
}

export function parseDimensionCode(matrix:BuildMatrix|null|undefined,parts:readonly unknown[]|null|undefined):Record<string,number>{
  const list=Array.isArray(parts)?parts:[];
  const out:Record<string,number>={};
  matrixDimensions(matrix).forEach((dimension,index)=>{ out[dimension.id]=clampDimension(dimension,list[index]); });
  return out;
}

export function dimensionTail(matrix:BuildMatrix|null|undefined,code:unknown):string[]{
  if(!matrixDimensions(matrix).length||!matrixAxes(matrix).length) return [];
  const tail=String(code??'').split('-').slice(codePositions(matrix).length);
  const keyed=tail.length===1?matrixAxes(matrix).find(axis=>sizeKeyed(axis)&&axis.values.some(value=>value.code.toUpperCase()===String(tail[0]).toUpperCase())):null;
  if(!keyed) return tail;
  const numbers=String(tail[0]).toUpperCase().split('X');
  return matrixDimensions(matrix).map(dimension=>{ const at=(keyed.fromDimensions||[]).indexOf(dimension.id); return at<0?'':String(numbers[at]??''); });
}

export function applySizeKeys(matrix:BuildMatrix|null|undefined,config:BuildConfig,size:Record<string,number>|null|undefined):boolean{
  const values=effectiveDimensionValues(matrix,size,config);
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

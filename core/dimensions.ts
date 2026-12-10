import { codePositions, matrixAxes } from './build-lanes.js';
import type { BuildMatrix, MatrixDimension } from './build-lanes.js';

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
  if(heldDimension(dimension,config)!==undefined) return false;
  const when=dimension.when;
  if(!when||typeof when!=='object') return true;
  return Object.keys(when).every(axisId=>{
    const listed=when[axisId], chosen=config?config[axisId]:undefined;
    return !Array.isArray(listed)||chosen==null||listed.includes(String(chosen));
  });
}

function heldDimension(dimension:MatrixDimension,config:Record<string,unknown>|null|undefined):number|undefined{
  return dimension.held?.find(hold=>Object.entries(hold.when).every(([axis,values])=>values.includes(String(config?.[axis]))))?.value;
}

export function effectiveDimensionValues(matrix:BuildMatrix|null|undefined,size:Record<string,number>|null|undefined,config:Record<string,unknown>|null|undefined):Record<string,number>{
  const values=dimensionValues(matrix,size);
  matrixDimensions(matrix).forEach(dimension=>{ if(!dimensionApplies(dimension,config)) values[dimension.id]=heldDimension(dimension,config)??dimension.default; });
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
  return String(code??'').split('-').slice(codePositions(matrix).length);
}

import { MATRIX_STATE } from './state-matrix.js';
import { MODEL_STATE } from './state-model.js';
import { smartObjectTarget } from './stage-timeline.js';
import { assemblySmartObjects, currentAssemblySource } from './assembly-source.js';
import { rowSelected } from './matrix-selection.js';
import type { MatrixConfig } from './matrix-selection.js';
import type { AssemblySource } from './assembly-source.js';

type BuildCells = Record<string,Record<string,'need'|'out'>>;
interface DescriptorWithCells { extends?:string; buildCells?:BuildCells;role?:'build'|'narration' }

export function smartObjectDescriptorFields(id:string):DescriptorWithCells|null{
  const doc=MODEL_STATE.smartObjectDescriptors as {descriptors?:Record<string,DescriptorWithCells>}|null|undefined;
  const own=doc?.descriptors?.[id];
  if(!own) return null;
  const base=typeof own.extends==='string'&&own.extends?doc?.descriptors?.[own.extends]:undefined;
  return base?{...base,...own}:own;
}

function smartObjectBuildCells(id:string):BuildCells|null{
  const cells=smartObjectDescriptorFields(id)?.buildCells;
  return cells&&typeof cells==='object'?cells:null;
}

export function smartObjectBuildExclusions(config:MatrixConfig,seq:AssemblySource|null|undefined=currentAssemblySource()):string[]{
  if(!MATRIX_STATE.MAT) return [];
  const out:string[]=[];
  for(const {record} of assemblySmartObjects(seq)){
    const cells=smartObjectBuildCells(record.descriptor);
    if(cells&&!rowSelected({cells},config)) out.push(smartObjectTarget(record));
  }
  return out;
}

export function refreshSmartObjectExclusions(spec:{config?:MatrixConfig;exclude?:Set<string>}|null|undefined,seq:AssemblySource|null|undefined=currentAssemblySource()):void{
  if(!spec||!spec.config||!MATRIX_STATE.MAT) return;
  const excluded=new Set(smartObjectBuildExclusions(spec.config,seq));
  const targets=assemblySmartObjects(seq).map(item=>smartObjectTarget(item.record));
  if(!excluded.size&&!spec.exclude) return;
  const exclude=spec.exclude||new Set<string>();
  targets.forEach(key=>{ if(excluded.has(key)) exclude.add(key); else exclude.delete(key); });
  if(exclude.size) spec.exclude=exclude; else delete spec.exclude;
}

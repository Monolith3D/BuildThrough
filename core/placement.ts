import { rigidMatrix } from './scene-assets.js';
export { rigidMatrix } from './scene-assets.js';
import { at } from './checked.js';

export interface MeshFrame {
  schemaVersion:1; derivation:'rigid-mesh-registration-v1'; matrixMm:number[];
  geometryId:string; geometryHash:string; referenceHash:string;
}
export interface PlacementPart { m?:number[]|undefined;geomId?:string;meshFrame?:MeshFrame }
const IDENTITY=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];

export function meshFrameMatrix(part:PlacementPart):number[]{
  if(!Object.prototype.hasOwnProperty.call(part,'meshFrame')) return IDENTITY.slice();
  const frame=part.meshFrame;
  if(!frame||frame.schemaVersion!==1) throw new Error('unsupported mesh-frame version');
  if(frame.derivation!=='rigid-mesh-registration-v1') throw new Error('unsupported mesh-frame derivation');
  if(!part.geomId||frame.geometryId!==part.geomId) throw new Error('mesh frame is bound to a different geometry identity');
  if(![frame.geometryHash,frame.referenceHash].every(h=>typeof h==='string'&&/^[0-9a-f]{64}$/.test(h))) throw new Error('mesh frame requires pinned geometry/reference hashes');
  return rigidMatrix(frame.matrixMm);
}

export function effectiveMatrixMm(part:PlacementPart):number[]{
  const source=rigidMatrix(part.m);
  source[3]=at(source,3)*10; source[7]=at(source,7)*10; source[11]=at(source,11)*10;
  if(!Object.prototype.hasOwnProperty.call(part,'meshFrame')) return source.map(v=>v+0);
  const frame=meshFrameMatrix(part);
  const result=new Array<number>(16).fill(0);
  for(let i=0;i<4;i++) for(let j=0;j<4;j++) for(let k=0;k<4;k++) result[i*4+j]=at(result,i*4+j)+at(source,i*4+k)*at(frame,k*4+j);
  return result;
}

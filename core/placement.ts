import { IDENTITY16, multiply } from './matrix.js';
import { rigidMatrix, sceneOccurrenceId, type SceneAsset, type SceneAssetDescriptor, type SceneOccurrence } from './scene-assets.js';
export { rigidMatrix } from './scene-assets.js';
import { at } from './checked.js';

export interface MeshFrame {
  schemaVersion:1; derivation:'rigid-mesh-registration-v1'; matrixMm:number[];
  geometryId:string; geometryHash:string; referenceHash:string;
}
export interface PlacementPart { m?:number[]|undefined;geomId?:string;meshFrame?:MeshFrame }

export function meshFrameMatrix(part:PlacementPart):number[]{
  if(!Object.prototype.hasOwnProperty.call(part,'meshFrame')) return [...IDENTITY16];
  const frame=part.meshFrame;
  if(!frame||frame.schemaVersion!==1) throw new Error('unsupported mesh-frame version');
  if(frame.derivation!=='rigid-mesh-registration-v1') throw new Error('unsupported mesh-frame derivation');
  if(!part.geomId||frame.geometryId!==part.geomId) throw new Error('mesh frame is bound to a different geometry identity');
  if(![frame.geometryHash,frame.referenceHash].every(h=>typeof h==='string'&&/^[0-9a-f]{64}$/.test(h))) throw new Error('mesh frame requires pinned geometry/reference hashes');
  return rigidMatrix(frame.matrixMm);
}

export function effectiveMatrixMm(part:PlacementPart):number[]{
  const source=rigidMatrix(part.m), frame=meshFrameMatrix(part);
  source[3]=at(source,3)*10; source[7]=at(source,7)*10; source[11]=at(source,11)*10;
  return multiply(source,frame);
}

export function sceneOccurrences(id: string, d: SceneAssetDescriptor, asset: SceneAsset, placementMatrix?: number[]): SceneOccurrence[] {
  const registration = rigidMatrix(d.registration);
  if (d.placement && !placementMatrix) throw new Error(`${id}: its placement matrix is required`);
  const root = placementMatrix ? multiply(rigidMatrix(placementMatrix), registration) : registration;
  return asset.parts.map(p => {
    const local = rigidMatrix(p.m);
    for (const i of [3, 7, 11]) local[i] = (local[i] as number) * 10;
    const m = multiply(root, local);
    for (const i of [3, 7, 11]) m[i] = (m[i] as number) / 10;
    return { ...p, occId: sceneOccurrenceId(id, p.id), m, descriptor: id, ...(asset.credit ? { credit: asset.credit } : {}), ...(asset.source ? { assetSource: asset.source } : {}), ...(asset.project ? { project: asset.project } : {}), sourceTransform: root };
  });
}

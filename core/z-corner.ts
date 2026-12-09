export function zCornerMatrix(corner:string,x:number,y:number):number[]{
  const dx=(x-250)/2,dy=(y-250)/2;
  const spec:Record<string,[number,number,number]>={front_right:[1,dx,-dy],front_left:[1,-390-dx,-dy],rear_left:[-1,-dx,dy],rear_right:[-1,390+dx,dy]};
  const value=Object.hasOwn(spec,corner)?spec[corner]:undefined;if(!value) throw new Error('Unknown Z corner '+corner);
  const [r,tx,ty]=value;
  return [r,0,0,tx,0,r,0,ty,0,0,1,0,0,0,0,1];
}
export function frameSizeTranslation(rearFit:number,x:number,y:number):[number,number,number]{
  if(!Number.isFinite(x)||!Number.isFinite(y)||x<150||x>600||y<150||y>600) throw new RangeError('Printer build dimensions must be 150–600 mm');
  if(!Number.isFinite(rearFit)) throw new RangeError('The rear fit must be a finite number of millimetres');
  return [0,(y-250)/2-rearFit,0];
}
export function scenePlacementMatrix(placement:import('./scene-assets.js').SceneAssetDescriptor['placement'],x=250,y=250):number[]|undefined{
  if(!placement) return undefined;
  if(placement.kind==='z-corner') return zCornerMatrix(placement.corner,x,y);
  const [tx,ty,tz]=frameSizeTranslation(0,x,y);
  return [1,0,0,tx,0,1,0,ty,0,0,1,tz,0,0,0,1];
}

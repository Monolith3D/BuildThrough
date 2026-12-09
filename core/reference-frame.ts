export const REFERENCE_FOV_DEGREES=35;
export const REFERENCE_FRAME_ASPECT=4/3;
export const REFERENCE_TAN_HALF_V=Math.tan(REFERENCE_FOV_DEGREES*Math.PI/360);
export const REFERENCE_TAN_HALF_H=REFERENCE_TAN_HALF_V*REFERENCE_FRAME_ASPECT;
const MAX_REFERENCE_FOV_DEGREES=170;

function safeAspect(aspect:number){ return Number.isFinite(aspect)&&aspect>0 ? Math.min(8, Math.max(0.3, aspect)) : REFERENCE_FRAME_ASPECT; }
function safeShare(clearShare:number){ return Number.isFinite(clearShare)&&clearShare>0 ? Math.min(1, clearShare) : 1; }

function referenceFovScale(aspect:number, clearShare:number=1){
  return Math.max(1, REFERENCE_FRAME_ASPECT/safeAspect(aspect))/safeShare(clearShare);
}

function referenceTanHalfV(aspect:number, clearShare:number=1){
  return REFERENCE_TAN_HALF_V*referenceFovScale(aspect, clearShare);
}

export function referenceFovDegrees(aspect:number, clearShare:number=1){
  const fov=2*Math.atan(referenceTanHalfV(aspect, clearShare))*180/Math.PI;
  return Math.min(MAX_REFERENCE_FOV_DEGREES, fov);
}

export function referenceFrameShare(aspect:number){
  const a=safeAspect(aspect), scale=Math.max(1, REFERENCE_FRAME_ASPECT/a);
  return {x:Math.min(1, REFERENCE_FRAME_ASPECT/(a*scale)), y:1/scale};
}

export function applyReferenceFov(camera:{fov:number}|null|undefined, aspect:number, clearShare:number=1){
  if(!camera) return;
  const fov=referenceFovDegrees(aspect, clearShare);
  if(Math.abs(camera.fov-fov)>1e-9) camera.fov=fov;
}

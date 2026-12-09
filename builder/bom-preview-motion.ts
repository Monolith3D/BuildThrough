import { Quaternion, Vector3 } from 'three';

const X=new Vector3(1,0,0), Y=new Vector3(0,1,0), Z=new Vector3(0,0,1);
const tilt=new Quaternion(), roll=new Quaternion();

export function bomPreviewOrientation(elapsedMs:number, out:Quaternion):Quaternion{
  const turn=elapsedMs*Math.PI*2/10000;
  return out.setFromAxisAngle(Y, turn/Math.SQRT2)
    .multiply(tilt.setFromAxisAngle(X, turn))
    .multiply(roll.setFromAxisAngle(Z, turn/Math.sqrt(6)));
}

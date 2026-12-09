import type { Matrix16 } from './step-structure.js';
import { at } from '../checked.js';

export interface Registration {
  matrix:number[];
  deviationMm:number;
  meanMm:number;
}

type Points=Float64Array;
type Vec3=[number,number,number];
type Rot9=readonly [number,number,number,number,number,number,number,number,number];

export function samplePoints(positions:ArrayLike<number>,limit=800):Points{
  const count=Math.floor(positions.length/3);
  const step=Math.max(1,Math.ceil(count/limit));
  const out:number[]=[];
  for(let i=0;i<count;i+=step) out.push(at(positions,i*3),at(positions,i*3+1),at(positions,i*3+2));
  return Float64Array.from(out);
}

const ROTATIONS:readonly Rot9[]=(()=>{
  const out:Rot9[]=[];
  const perms=[[0,1,2],[0,2,1],[1,0,2],[1,2,0],[2,0,1],[2,1,0]];
  for(const p of perms) for(let signs=0;signs<8;signs++){
    const r:[number,number,number,number,number,number,number,number,number]=[0,0,0,0,0,0,0,0,0];
    for(const [row,col] of p.entries()) r[row*3+col]=signs&(1<<row)?-1:1;
    const [r0,r1,r2,r3,r4,r5,r6,r7,r8]=r;
    const det=r0*(r4*r8-r5*r7)-r1*(r3*r8-r5*r6)+r2*(r3*r7-r4*r6);
    if(det>0) out.push(r);
  }
  return out;
})();

function rotate(points:Points,r:Rot9):Points{
  const out=new Float64Array(points.length);
  const [r0,r1,r2,r3,r4,r5,r6,r7,r8]=r;
  for(let i=0;i<points.length;i+=3){
    const x=at(points,i),y=at(points,i+1),z=at(points,i+2);
    out[i]=r0*x+r1*y+r2*z;out[i+1]=r3*x+r4*y+r5*z;out[i+2]=r6*x+r7*y+r8*z;
  }
  return out;
}
function boxCentre(points:Points):Vec3{
  const lo:Vec3=[Infinity,Infinity,Infinity],hi:Vec3=[-Infinity,-Infinity,-Infinity];
  for(let i=0;i<points.length;i+=3){
    const x=at(points,i);if(x<lo[0]) lo[0]=x;if(x>hi[0]) hi[0]=x;
    const y=at(points,i+1);if(y<lo[1]) lo[1]=y;if(y>hi[1]) hi[1]=y;
    const z=at(points,i+2);if(z<lo[2]) lo[2]=z;if(z>hi[2]) hi[2]=z;
  }
  return [(lo[0]+hi[0])/2,(lo[1]+hi[1])/2,(lo[2]+hi[2])/2];
}
function nearest(a:Points,t:readonly [number,number,number],b:Points){
  let worst=0,sum=0;const pull:Vec3=[0,0,0];
  for(let i=0;i<a.length;i+=3){
    const x=at(a,i)+t[0],y=at(a,i+1)+t[1],z=at(a,i+2)+t[2];
    let best=Infinity,bx=0,by=0,bz=0;
    for(let j=0;j<b.length;j+=3){
      const dx=at(b,j)-x,dy=at(b,j+1)-y,dz=at(b,j+2)-z,d=dx*dx+dy*dy+dz*dz;
      if(d<best){ best=d;bx=dx;by=dy;bz=dz; }
    }
    if(best>worst) worst=best;
    sum+=Math.sqrt(best);
    pull[0]+=bx;pull[1]+=by;pull[2]+=bz;
  }
  const n=a.length/3;
  const mean:Vec3=[pull[0]/n,pull[1]/n,pull[2]/n];
  return {worst:Math.sqrt(worst),mean:sum/n,pull:mean};
}

export function registerRigid(moving:Points,fixed:Points,toleranceMm=0.75,sampleLimit=800):Registration|null{
  if(moving.length<9||fixed.length<9) return null;
  const movingSample=samplePoints(moving,sampleLimit),fixedSample=samplePoints(fixed,sampleLimit);
  const target=boxCentre(fixed);
  let best:Registration|null=null;
  for(const r of ROTATIONS){
    const turned=rotate(moving,r),turnedSample=rotate(movingSample,r);
    const centre=boxCentre(turned);
    const t:Vec3=[target[0]-centre[0],target[1]-centre[1],target[2]-centre[2]];
    const coarse=nearest(turnedSample,t,fixedSample);
    if(best&&coarse.worst>best.deviationMm*4+1) continue;
    for(let pass=0;pass<8;pass++){
      const {pull}=nearest(turnedSample,t,fixedSample);
      t[0]+=pull[0];t[1]+=pull[1];t[2]+=pull[2];
    }
    const inverse:Vec3=[-t[0],-t[1],-t[2]];
    const there=nearest(turned,t,fixed),back=nearest(fixed,inverse,turned);
    const deviationMm=Math.max(there.worst,back.worst);
    if(deviationMm>toleranceMm) continue;
    const meanMm=(there.mean+back.mean)/2;
    if(!best||meanMm<best.meanMm) best={matrix:[r[0],r[1],r[2],t[0],r[3],r[4],r[5],t[1],r[6],r[7],r[8],t[2],0,0,0,1],deviationMm,meanMm};
  }
  return best;
}

export type { Matrix16 };

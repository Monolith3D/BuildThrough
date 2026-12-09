import { test } from 'node:test';
import assert from 'node:assert/strict';

const { Quaternion, Vector3 }=await import('three');
const { bomPreviewOrientation }=await import('./bom-preview-motion.js');

test('preview starts assembled and an unchanged visible clock preserves the exact orientation',()=>{
  const target=new Quaternion();
  assert.equal(bomPreviewOrientation(0,target),target);
  assert.deepEqual(target.toArray(),[0,0,0,1]);
  const before=bomPreviewOrientation(5123,target).toArray();
  bomPreviewOrientation(9000,target);
  assert.deepEqual(bomPreviewOrientation(5123,target).toArray(),before);
});

test('preview has continuous bounded speed and a changing rotation axis',()=>{
  const previous=new Quaternion(), current=new Quaternion(), delta=new Quaternion();
  let previousVelocity=new Vector3();
  const firstAxis=new Vector3();
  let leastAlignment=1;
  const step=1000/30;
  for(let frame=0;frame<=30*60;frame++){
    bomPreviewOrientation(frame*step,current);
    assert.ok(Math.abs(current.length()-1)<1e-12,'unit quaternion at every sample');
    if(frame){
      delta.copy(previous).invert().premultiply(current);
      if(delta.w<0) delta.set(-delta.x,-delta.y,-delta.z,-delta.w);
      const angle=2*Math.acos(Math.min(1,delta.w));
      const axis=new Vector3(delta.x,delta.y,delta.z).normalize();
      const velocity=axis.clone().multiplyScalar(angle/(step/1000));
      assert.ok(velocity.length()<1.4,'less than 81 degrees per second');
      if(frame===1) firstAxis.copy(axis);
      else assert.ok(velocity.distanceTo(previousVelocity)<0.04,'no sudden velocity or axis jumps');
      leastAlignment=Math.min(leastAlignment,Math.abs(firstAxis.dot(axis)));
      previousVelocity=velocity;
    }
    previous.copy(current);
  }
  assert.ok(leastAlignment<0.1,'instantaneous axis does not remain near the starting axis');
});

test('all six faces become readable within twenty seconds from the default Builder view',()=>{
  const camera=new Vector3(-0.6124,0.5,0.6124).normalize();
  const faces=[new Vector3(1,0,0),new Vector3(-1,0,0),new Vector3(0,1,0),
    new Vector3(0,-1,0),new Vector3(0,0,1),new Vector3(0,0,-1)];
  const orientation=new Quaternion(), view=new Vector3();
  const covered=new Set<number>();
  for(let time=0;time<=20000;time+=100){
    bomPreviewOrientation(time,orientation).invert();
    view.copy(camera).applyQuaternion(orientation);
    faces.forEach((face,index)=>{
      if(face.dot(view)>Math.cos(42*Math.PI/180)) covered.add(index);
    });
  }
  assert.equal(covered.size,6,'each face comes within 42 degrees of facing the viewer');
});

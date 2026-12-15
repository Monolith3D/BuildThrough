import { must } from './checked.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {geometryWindow} from './narration-duplicates.js';
test('a local view clips the actual source triangles, attributes and groups without stretching its source',()=>{
 const source=new THREE.BoxGeometry(191.5,3,403),original=Array.from(source.getAttribute('position').array);
 const placement=new THREE.Matrix4().makeRotationZ(Math.PI/2).setPosition(195,-215,0),window={min:[190,-240,-20],max:[200,-180,20]};
 const cut=geometryWindow(source,placement,window);assert.ok(cut.getAttribute('position').count>0);assert.ok(cut.groups.length>0);
 const p=cut.getAttribute('position');for(let i=0;i<p.count;i++){
  const at=new THREE.Vector3(p.getX(i),p.getY(i),p.getZ(i)).applyMatrix4(placement);
  for(let axis=0;axis<3;axis++)assert.ok(at.getComponent(axis)>=must(window.min[axis],'required scene asset value')-1e-5&&at.getComponent(axis)<=must(window.max[axis],'required scene asset value')+1e-5);
 }
 assert.equal(cut.getAttribute('normal').count,p.count);assert.equal(cut.getAttribute('uv').count,p.count);
 assert.deepEqual(Array.from(source.getAttribute('position').array),original);
 const empty=geometryWindow(source,placement,{min:[1000,1000,1000],max:[1001,1001,1001]});assert.equal(empty.getAttribute('position').count,0);
 // A source without vertices (a mesh nothing is drawn on) holds nothing in any window.
 const bare=geometryWindow(new THREE.BufferGeometry(),placement,window);assert.equal(bare.getAttribute('position').count,0);
 source.dispose();cut.dispose();empty.dispose();bare.dispose();
});
test('a cut panel retains its real thickness in a plan view through source-derived section faces',()=>{
 const source=new THREE.BoxGeometry(100,3,400),cut=geometryWindow(source,new THREE.Matrix4(),{min:[-20,-3,-10],max:[20,3,10]}),p=cut.getAttribute('position');
 let area=0,top=0;
 for(let i=0;i<p.count;i+=3){const a=new THREE.Vector3().fromBufferAttribute(p,i),b=new THREE.Vector3().fromBufferAttribute(p,i+1),c=new THREE.Vector3().fromBufferAttribute(p,i+2),cross=b.sub(a).cross(c.sub(a));area+=cross.length()/2;if(Math.abs(a.z-10)<1e-6&&Math.abs(p.getZ(i+1)-10)<1e-6&&Math.abs(p.getZ(i+2)-10)<1e-6)top+=cross.length()/2;}
 assert.ok(Math.abs(area-1960)<1e-5,'the clipped solid keeps the full source-derived surface');assert.ok(Math.abs(top-120)<1e-5,'the 40 by 3 mm section is visible from above');
 source.dispose();cut.dispose();
});
test('source-derived section faces preserve a hollow source cross-section',()=>{
 const segments=32,source=new THREE.TorusGeometry(10,3,8,segments),cut=geometryWindow(source,new THREE.Matrix4(),{min:[-20,-20,0],max:[20,20,2]}),p=cut.getAttribute('position');let area=0;
 for(let i=0;i<p.count;i+=3){
  if([i,i+1,i+2].some(k=>Math.abs(p.getZ(k))>1e-6))continue;
  const a=new THREE.Vector3().fromBufferAttribute(p,i),b=new THREE.Vector3().fromBufferAttribute(p,i+1),c=new THREE.Vector3().fromBufferAttribute(p,i+2),centre=a.clone().add(b).add(c).divideScalar(3);
  assert.ok(Math.hypot(centre.x,centre.y)>6.9,'the source hole stays open');area+=b.sub(a).cross(c.sub(a)).length()/2;
 }
 assert.ok(Math.abs(area-segments*Math.sin(2*Math.PI/segments)*(13**2-7**2)/2)<1e-3,'the cap is the source annulus, not its convex hull');source.dispose();cut.dispose();
});

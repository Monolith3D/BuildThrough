import { test } from 'node:test';
import assert from 'node:assert/strict';
// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);
// Deliberately partial: the loader only needs `window` to exist.
globalThis.window=(({} as unknown) as Window & typeof globalThis);
const {effectiveMatrixMm,meshFrameMatrix}=await import('./placement.js');
const {occurrenceSlotSignature,occPosKey}=await import('./instance.js');
const THREE=await import('three');
const {ST}=await import('./state.js');
const {MODEL_STATE}=await import('./state-model.js');
const {buildShared}=await import('./loader.js');
const {must}=await import('./checked.js');
const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const source=[0,-1,0,10,1,0,0,20,0,0,1,30,0,0,0,1];
const part={occId:'occ_keep',geomId:'geo_fixture',comp:'Fixture',m:source,c:[100,200,300]};
test('units, composition, identity, refusal, Builder/Builder shared loader and geometry/material preservation',()=>{
const frame: import('./placement.js').MeshFrame={schemaVersion:1,derivation:'rigid-mesh-registration-v1',geometryId:'geo_fixture',geometryHash:'a'.repeat(64),referenceHash:'b'.repeat(64),matrixMm:identity.slice()};
frame.matrixMm[3]=.1;frame.matrixMm[7]=.2;frame.matrixMm[11]=.3;
assert.deepEqual(effectiveMatrixMm(part).filter((_,i)=>[3,7,11].includes(i)),[100,200,300]);
const patched={...part,meshFrame:frame};
const before=JSON.stringify(patched);
assert.deepEqual(effectiveMatrixMm(patched).filter((_,i)=>[3,7,11].includes(i)),[99.8,200.1,300.3]);
assert.equal(JSON.stringify(patched),before);
assert.equal(occurrenceSlotSignature(part),occurrenceSlotSignature(patched));
assert.equal(occPosKey(part),occPosKey(patched));
// Each of these is a deliberately invalid frame: the refusals are the subject.
for(const bad of (([null,{}, {...frame,schemaVersion:2},{...frame,geometryId:'changed'},{...frame,geometryHash:''}] as unknown) as import('./placement.js').MeshFrame[])) assert.throws(()=>meshFrameMatrix({...part,meshFrame:bad}));
for(const bad of [-1,2,NaN]){const altered={...frame,matrixMm:frame.matrixMm.slice()};altered.matrixMm[0]=bad;assert.throws(()=>meshFrameMatrix({...part,meshFrame:altered}));}
const geometry=new THREE.BoxGeometry(2,4,6),material=new THREE.MeshBasicMaterial({color:0x123456});
const originalVertices=Array.from(must(geometry.attributes.position,'the position attribute').array);
for(const builder of [false,true]){
  Object.assign(MODEL_STATE,{BUILD:builder}); Object.assign(ST,{BUILD_KEYS:builder?new Set(['occ|occ_keep']):null}); Object.assign(MODEL_STATE,{registry:new Map()}); Object.assign(ST,{spreadRoot:new THREE.Group()}); Object.assign(MODEL_STATE,{cells:[],variants:[]}); Object.assign(ST,{_m4:new THREE.Matrix4()});
  buildShared([['demo:1',{parts:[patched]}]],new Map([['Fixture',[{geom:geometry,mat:material,meshIndex:0}]]]));
  const entry=MODEL_STATE.registry.get('occ|occ_keep');assert.ok(entry);
  const mesh=entry.meshes[0];assert.ok(mesh);
  assert.deepEqual(mesh.position.toArray(),[99.8,200.1,300.3]);
  assert.deepEqual(must(mesh.userData.seat,'the mesh seat').toArray(),mesh.position.toArray());
  assert.equal(mesh.geometry,geometry);assert.equal((mesh.material as import('three').MeshBasicMaterial).color.getHex(),material.color.getHex());
  assert.deepEqual(entry.m,source);assert.equal(entry.occId,'occ_keep');
}
assert.deepEqual(Array.from(must(geometry.attributes.position,'the position attribute').array),originalVertices);
});

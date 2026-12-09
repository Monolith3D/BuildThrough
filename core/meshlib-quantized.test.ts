// A quantized project GLB must reach buildShared as the same component-local
// float geometry the unquantized one did: the manifest seats every copy from
// its own matrix and never reads the GLB's node transforms, and the rest of
// Builder reads positions as plain Float32Array.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;
globalThis.localStorage=({getItem(){return null;},setItem(){},removeItem(){}}) as unknown as Storage;

const THREE=await import('three');
const { buildMeshLib, float32Attribute, bakeLibraryGeometry }=await import('./meshlib.js');
const { at, must }=await import('./checked.js');

const POSITION_RANGE=32767, NORMAL_RANGE=127;

// One triangle of a 300 mm bar, off the origin - the worst case for a uniform
// position scale and the case an axis-aligned normal must survive exactly.
const source: [number,number,number][]=[
  [-150, -10, -10],
  [ 150, -10, -10],
  [ 150,  10,  10]
];
const normals: [number,number,number][]=[[0,-1,0],[0,-1,0],[0.5773502692,0.5773502692,0.5773502692]];

const low=[0,1,2].map(axis=>Math.min(...source.map(v=>at(v,axis))));
const high=[0,1,2].map(axis=>Math.max(...source.map(v=>at(v,axis))));
const centre=[0,1,2].map(axis=>(at(low,axis)+at(high,axis))/2);
const extent=Math.max(...[0,1,2].map(axis=>at(high,axis)-at(low,axis)));
const scale=extent/(2*POSITION_RANGE);

// POSITION: int16 VEC3 padded to an 8-byte stride, exactly as the pipeline writes it.
const positionStore=new Int16Array(source.length*4);
source.forEach((vertex,index)=>{
  for(let axis=0;axis<3;axis++) positionStore[index*4+axis]=Math.round((at(vertex,axis)-at(centre,axis))/scale);
});
const positionAttribute=new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(positionStore,4),3,0,false);

// NORMAL: int8 VEC3 padded to a 4-byte stride.
const normalStore=new Int8Array(normals.length*4);
normals.forEach((normal,index)=>{
  for(let axis=0;axis<3;axis++) normalStore[index*4+axis]=Math.round(at(normal,axis)*NORMAL_RANGE);
});
const normalAttribute=new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(normalStore,4),3,0,true);

const quantized=new THREE.BufferGeometry();
quantized.setAttribute('position',positionAttribute);
quantized.setAttribute('normal',normalAttribute);
quantized.setIndex(new THREE.BufferAttribute(new Uint16Array([0,1,2]),1));

const root=new THREE.Group();
const mesh=new THREE.Mesh(quantized,new THREE.MeshStandardMaterial());
mesh.name='Bar';
mesh.position.set(at(centre,0),at(centre,1),at(centre,2));
mesh.scale.set(scale,scale,scale);   // the dequantizing node transform
root.add(mesh);
let baked: ReturnType<typeof bakeLibraryGeometry>;

test('a quantized mesh bakes to plain float geometry', async () => {
  const library=buildMeshLib(root);
  const entry=library.get('Bar');
  assert.ok(entry&&entry.length===1,'the library keys a quantized mesh by its node name');
  baked=at(entry,0).geom;
  const libraryMaterial=at(entry,0).mat as import('three').MeshStandardMaterial;
  assert.equal(libraryMaterial.flatShading,false,'the runtime library preserves smooth shading');
  const {writeBucketValues}=await import('./appearance.js');
  writeBucketValues({cur:{color:[0.5,0.5,0.5],metal:0.8,rough:0.3,opacity:1}} as Parameters<typeof writeBucketValues>[0],libraryMaterial);
  assert.equal(libraryMaterial.flatShading,false,'applying the material look must not disable smooth shading');

  const position=baked.getAttribute('position');
  assert.ok(position.array instanceof Float32Array,'baked positions are a plain Float32Array');
  assert.ok(!position.normalized,'baked positions are not a normalized integer attribute');
  assert.equal(position.count,3);
  let worst=0;
  source.forEach((vertex,index)=>{
    worst=Math.max(worst,
      Math.abs(position.getX(index)-vertex[0]),
      Math.abs(position.getY(index)-vertex[1]),
      Math.abs(position.getZ(index)-vertex[2]));
  });
  // int16 over a 300 mm extent is a 4.6 micron step; half of it is the worst error.
  assert.ok(worst<=extent/(2*POSITION_RANGE), 'a baked vertex is further than one quantization step from its source: '+worst);

  const normal=baked.getAttribute('normal');
  assert.ok(normal.array instanceof Float32Array,'baked normals are a plain Float32Array');
  assert.equal(normal.getX(0),0,'an axis-aligned normal survives int8 exactly');
  assert.equal(normal.getY(0),-1,'an axis-aligned normal survives int8 exactly');
  for(let index=0;index<normal.count;index++){
    const length=Math.hypot(normal.getX(index),normal.getY(index),normal.getZ(index));
    assert.ok(Math.abs(length-1)<1e-5,'baked normals stay unit length');
  }
  assert.ok(baked.getIndex()&&must(baked.getIndex(),'the baked index').count===3,'the index survives the bake unchanged');
});

// An unquantized GLB still passes through untouched - no copy, no cost.
test('an unquantized GLB still passes through untouched', () => {
  const plain=new THREE.BufferGeometry();
  plain.setAttribute('position',new THREE.BufferAttribute(new Float32Array([0,0,0, 1,0,0, 0,1,0]),3));
  const plainRoot=new THREE.Group();
  const plainMesh=new THREE.Mesh(plain,new THREE.MeshStandardMaterial());
  plainMesh.name='Plain';
  plainRoot.add(plainMesh);
  assert.equal(at(must(buildMeshLib(plainRoot).get('Plain'),'the Plain library entry'),0).geom, plain, 'an identity float mesh is handed through unchanged');
});

// The same geometry under the same node transform is baked once.
test('the same geometry under the same node transform is baked once', () => {
  const second=new THREE.Mesh(quantized,new THREE.MeshStandardMaterial());
  second.name='Bar--1';
  second.position.copy(mesh.position);
  second.scale.copy(mesh.scale);
  root.add(second);
  root.updateMatrixWorld(true);
  assert.equal(bakeLibraryGeometry(second,root), baked, 'a shared geometry under the same transform is baked once');
});

// float32Attribute decodes a normalized signed minimum the way three.js does.
test('float32Attribute decodes a normalized signed minimum the way three.js does', () => {
  const clamped=float32Attribute(new THREE.BufferAttribute(new Int8Array([-128,127,0]),1,true));
  assert.equal(clamped.getX(0),-1,'a normalized int8 -128 clamps to -1');
  assert.equal(clamped.getX(1),1,'a normalized int8 127 decodes to 1');
});

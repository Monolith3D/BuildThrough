import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ShadowMaterial } from 'three';
import { must } from './checked.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as Location;
const THREE=await import('three');
const { ST }=await import('./state.js');
const { setModel }=await import('./state-model.js');
const { applyMaterials, setPartHighlight, setupLight, LIGHT0 }=await import('./appearance.js');
const { environmentTintKey, normalizeLightSettings }=await import('./environment.js');
const { meshOpacity }=await import('./util.js');
const { collectMaterials }=await import('./materials.js');
const { CLEAR_OPACITY_FLOOR, syncTransparentEdges }=await import('./transparent-material.js');
type Bucket=import('./materials.js').MaterialBucket;

function fixture(opacity:number){
  const shape=new THREE.Shape().moveTo(0,0).lineTo(10,0).lineTo(10,10).lineTo(0,10).closePath();
  const hole=new THREE.Path().absarc(5,5,1,0,Math.PI*2,true);
  shape.holes.push(hole);
  const geometry=new THREE.ExtrudeGeometry(shape,{depth:0.1,bevelEnabled:false,curveSegments:24});
  const material=new THREE.MeshStandardMaterial({side:THREE.FrontSide});
  const mesh=new THREE.Mesh(geometry,material);
  const cur={color:[1,1,1],metal:0.1,rough:0.3,opacity};
  const bucket={cur,mats:[material]} as Bucket;
  ST.scene=new THREE.Scene(); ST.pivot=new THREE.Group(); ST.pivot.add(mesh);
  setModel('matBuckets',[bucket]);
  applyMaterials();
  return {mesh,material,bucket,geometry};
}

test('the actual Builder material mapping makes a clear sheet and its hole legible without changing the look',()=>{
  const {mesh,material,bucket,geometry}=fixture(0.05);
  assert.equal(material.opacity,CLEAR_OPACITY_FLOOR);
  assert.equal(material.userData.baseOpacity,CLEAR_OPACITY_FLOOR);
  assert.equal(material.side,THREE.DoubleSide);
  assert.equal(material.transparent,true);
  assert.equal(material.depthWrite,false);
  assert.ok(material.color.b>material.color.r,'clear material receives a cool tint');
  assert.deepEqual(bucket.cur,{color:[1,1,1],metal:0.1,rough:0.3,opacity:0.05});
  assert.equal(mesh.geometry,geometry);
  const edges=mesh.children[0] as import('three').LineSegments<import('three').EdgesGeometry,import('three').LineBasicMaterial>;
  assert.ok(edges?.isLineSegments);
  assert.equal(edges.parent,mesh);
  assert.equal(edges.material.linewidth,1);
  assert.equal(edges.material.depthTest,true);
  assert.equal(edges.material.depthWrite,false);
  assert.ok(edges.material.color.b>material.color.b);
  const points=edges.geometry.getAttribute('position');
  assert.ok(Array.from({length:points.count},(_,i)=>Math.hypot(points.getX(i)-5,points.getY(i)-5)).some(r=>Math.abs(r-1)<0.001),'hole rims are included');
  const hits:import('three').Intersection[]=[];
  edges.raycast(new THREE.Raycaster(),hits);
  assert.deepEqual(hits,[],'the overlay never intercepts part picking');
  const tint=material.color.toArray();
  applyMaterials();
  assert.equal(mesh.children.length,1,'reapplying the look does not duplicate edges');
  assert.deepEqual(material.color.toArray(),tint,'reapplication does not accumulate tint');
  assert.deepEqual(material.userData.baseColor,tint,'highlight restores the displayed tint');
});

test('a clear part keeps its tint however often the materials are gathered, also after it was away and as a copy',()=>{
  const {mesh}=fixture(1),material=new THREE.MeshStandardMaterial({color:0xcce6ff,opacity:0.1});
  mesh.material=material;
  setModel('matBuckets',[]);
  const drawn=(of=material):number[]=>{ collectMaterials(); applyMaterials(); return [...of.color.toArray(),of.opacity]; }, first=drawn();
  assert.deepEqual([drawn(),drawn()],[first,first]);
  mesh.removeFromParent();
  collectMaterials();
  ST.pivot.add(mesh);
  assert.deepEqual(drawn(),first,'it was away while they were gathered');
  mesh.material=material.clone();
  assert.deepEqual(drawn(mesh.material),first,'a copy starts from the same colour');
});

test('opaque material values and sidedness are unchanged and receive no edge overlay',()=>{
  const {mesh,material}=fixture(1);
  assert.deepEqual(material.color.toArray(),[1,1,1]);
  assert.equal(material.opacity,1);
  assert.equal(material.transparent,false);
  assert.equal(material.depthWrite,true);
  assert.equal(material.side,THREE.FrontSide);
  assert.equal(material.metalness,0.1);
  assert.equal(material.roughness,0.3);
  assert.equal(mesh.children.length,0);
});

test('edges follow replacement geometry, reuse shared reference geometry and dispose with their source',()=>{
  const {mesh,geometry:reference}=fixture(0.05);
  const edges=mesh.children[0] as import('three').LineSegments;
  const referenceEdges=edges.geometry;
  const sibling=new THREE.Mesh(reference,mesh.material);
  syncTransparentEdges(sibling);
  assert.equal((sibling.children[0] as import('three').LineSegments).geometry,referenceEdges);
  const replacement=reference.clone().scale(2,3,1);
  mesh.geometry=replacement;
  syncTransparentEdges(mesh);
  const resizedEdges=edges.geometry;
  assert.notEqual(resizedEdges,referenceEdges);
  const boundsMatch=()=>{
    mesh.geometry.computeBoundingBox(); edges.geometry.computeBoundingBox();
    assert.ok(must(edges.geometry.boundingBox, 'computed edge bounds').equals(must(mesh.geometry.boundingBox, 'computed mesh bounds')));
  };
  boundsMatch();
  syncTransparentEdges(mesh);
  assert.equal(edges.geometry,resizedEdges,'unchanged geometry keeps its cache');
  let sizedDisposals=0, referenceDisposals=0;
  resizedEdges.addEventListener('dispose',()=>sizedDisposals++);
  referenceEdges.addEventListener('dispose',()=>referenceDisposals++);
  mesh.geometry=reference;
  syncTransparentEdges(mesh);
  assert.equal(edges.geometry,referenceEdges,'returning to reference reuses the original edges');
  boundsMatch();
  replacement.dispose(); replacement.dispose();
  assert.equal(sizedDisposals,1,'the temporary source releases its edges exactly once');
  assert.equal(referenceDisposals,0,'a shared reference is still alive');
  reference.dispose();
  assert.equal(referenceDisposals,1);
});

test('translucent opacity above the floor is retained and returning to opaque removes the overlay',()=>{
  const {mesh,material,bucket}=fixture(0.55);
  assert.equal(material.opacity,0.55);
  assert.equal(mesh.children.length,1);
  bucket.cur.opacity=1;
  applyMaterials();
  assert.equal(material.side,THREE.FrontSide);
  assert.equal(mesh.children.length,0);
  assert.deepEqual(material.color.toArray(),[1,1,1]);
});

test('part fading and highlighting restore the displayed transparent base without changing focus geometry',()=>{
  const {mesh,material}=fixture(0.05);
  const edges=mesh.children[0] as import('three').LineSegments<import('three').EdgesGeometry,import('three').LineBasicMaterial>;
  const base=material.color.toArray();
  const bounds=new THREE.Box3().setFromObject(mesh);
  meshOpacity(mesh,0.25);
  assert.equal(material.opacity,CLEAR_OPACITY_FLOOR*0.25);
  assert.equal(edges.material.opacity,0.15);
  meshOpacity(mesh,0);
  assert.equal(edges.material.opacity,0);
  meshOpacity(mesh,1);
  assert.equal(material.opacity,CLEAR_OPACITY_FLOOR);
  assert.equal(edges.material.opacity,0.6);
  globalThis.document=({documentElement:{}}) as Document;
  globalThis.getComputedStyle=(()=>({getPropertyValue:()=> 'rgb(169, 133, 221)'})) as unknown as typeof getComputedStyle;
  ST._selEm=new THREE.Color();
  setPartHighlight(material,1);
  assert.notDeepEqual(material.color.toArray(),base);
  setPartHighlight(material,0);
  assert.deepEqual(material.color.toArray(),base);
  assert.equal(material.opacity,CLEAR_OPACITY_FLOOR);
  assert.equal(material.side,THREE.DoubleSide);
  assert.ok(new THREE.Box3().setFromObject(mesh).equals(bounds));
});

test('the Builder shadow catcher cannot depth-occlude transparent sheets or their edges',()=>{
  fixture(0.05);
  ST.spreadRoot=ST.pivot;
  ST.camera=new THREE.PerspectiveCamera();
  ST.keyLight=new THREE.DirectionalLight();
  ST.fillLight=new THREE.DirectionalLight();
  ST.rimLight=new THREE.DirectionalLight();
  ST.L={...LIGHT0};
  normalizeLightSettings(ST.L);
  ST.environmentSource=null as never;   // no HDR loaded: the field is unset until one is, which its type does not model
  ST._environmentTintKey=environmentTintKey(ST.L,null);
  ST._envQ=new THREE.Quaternion();
  ST.envSign=1;
  ST.groundMat=null;
  setupLight();
  const groundMat=must<ShadowMaterial>(ST.groundMat, 'ground material created by setupLight');
  assert.equal(groundMat.transparent,true);
  assert.equal(groundMat.depthWrite,false);
  assert.equal(groundMat.opacity,ST.L.shadow);
});

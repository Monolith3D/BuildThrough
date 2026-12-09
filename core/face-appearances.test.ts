// A face group with an `appearance` renders that finish on every occurrence of
// its geometry, permanently, through the same overlay mechanism the step
// highlights use (the polished logo face of the tensioner key is the first
// case). The overlay material is named after the appearance so the
// material buckets and the look document reach it, and it fades with its part.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;

const THREE=await import('three');
const { mesh: asMesh, standardMaterial }=await import('./three-narrowing.support.ts');
const { SEQUENCE_STATE, setSequence }=await import('./state-sequence.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { faceAppearanceGroups, syncFaceAppearances, clearFaceHighlights }=await import('./face-highlights.js');
const { meshOpacity }=await import('./util.js');
const { at, must }=await import('./checked.js');

const check=(ok: unknown,label: string)=>assert.ok(ok,label);

test('face appearances', () => {
  // an indexed two-triangle quad (faces 0,1) plus one side triangle (face 2)
  const geometry=new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0, 1,0,0, 1,1,0, 0,1,0, 1,0,1, 1,1,1],3));
  geometry.setIndex([0,1,2, 0,2,3, 1,4,5]);
  const makeMesh=(partKey: string)=>{ const mesh=new THREE.Mesh(geometry,new THREE.MeshStandardMaterial({name:'Aluminum - Bead Blasted'})); mesh.userData.partKey=partKey; mesh.userData.geometryMeshIndex=0; return mesh; };
  const meshA=makeMesh('0|occ_a'), meshB=makeMesh('0|occ_b'), meshOther=makeMesh('0|occ_c');
  setModel('registry', new Map([
    ['0|occ_a',{meshes:[meshA],name:'VC9-RTB:1',geomId:'geo_key',comp:'VC9-RTB'}],
    ['0|occ_b',{meshes:[meshB],name:'VC9-RTB:2',geomId:'geo_key',comp:'VC9-RTB'}],
    ['0|occ_c',{meshes:[meshOther],name:'VC9-RTA:1',geomId:'geo_other',comp:'VC9-RTA'}],
  ]));
  setSequence('SEQ', {steps:[],groups:[],roleGroup:{},faceGroups:{format:'monolith-face-groups-v1',groups:{}}});
  const id='fg_face_key_01';
  setModel('FACE_GROUPS', {format:'monolith-face-groups-v1',groups:{
    [id]:{geometry:'geo_key',mesh:0,faces:[0,1],appearance:'n:mirror'},
    fg_00000001:{geometry:'geo_key',mesh:0,faces:[2]},                       // a plain highlight group: no appearance
    fg_00000002:{geometry:'geo_other',mesh:0,faces:[0],appearance:'Mirror'} // not a material sig: ignored
  }});

  const groups=faceAppearanceGroups(SEQUENCE_STATE.SEQ);
  check(groups.length===1&&at(groups,0).id===id&&at(groups,0).appearance==='n:mirror','only groups with a valid appearance sig are face appearances');

  const applied=syncFaceAppearances(MODEL_STATE.registry,SEQUENCE_STATE.SEQ);
  check(applied.length===1&&at(applied,0).meshes===2,'the appearance lands on every occurrence of the geometry');
  check(meshA.children.length===1&&meshB.children.length===1&&meshOther.children.length===0,'other geometries get no overlay');
  const overlay=asMesh(meshA.children[0]), overlayMaterial=standardMaterial(overlay.material);
  check(overlay.userData.faceAppearanceOverlay===true&&overlayMaterial.name==='Mirror','the overlay material is named after the appearance (bucket sig n:mirror)');
  check(overlayMaterial.metalness===1&&overlayMaterial.roughness<0.1,'polished-metal defaults until the look document tunes it');
  check(must(overlay.geometry.attributes.position,'the overlay position attribute').count===6,'the overlay holds exactly the group triangles');

  // idempotent
  syncFaceAppearances(MODEL_STATE.registry,SEQUENCE_STATE.SEQ);
  check(meshA.children.length===1,'re-syncing replaces instead of stacking overlays');

  // fades with its part (the re-sync above replaced the overlay: read the live one)
  const live=asMesh(meshA.children[0]), liveMaterial=standardMaterial(live.material);
  meshOpacity(meshA,0.3);
  check(Math.abs(liveMaterial.opacity-0.3)<1e-6&&liveMaterial.transparent===true,'meshOpacity reaches the face appearance overlay');
  meshOpacity(meshA,1);
  check(liveMaterial.opacity===1&&liveMaterial.transparent===false,'and restores it');

  // step highlights never clear a face appearance
  clearFaceHighlights(MODEL_STATE.registry);
  check(meshA.children.length===1,'clearFaceHighlights leaves face appearances alone');
});

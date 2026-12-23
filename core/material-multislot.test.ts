// Regression guard for intentional multi-appearance meshes.
// A single component can carry multiple named material slots; those slots must not collapse to
// the component-level appearance fallback or to one global material bucket.

import { test } from 'node:test';
import * as THREE from 'three';
import assert from 'node:assert/strict';

globalThis.location = ({search:'', pathname:'/studio.html'}) as unknown as Location;

const { ST } = await import('./state.js');
const { setAuthored } = await import('./state-authored.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { loadedProject, partial, registryEntries } = await import('./state-doubles.support.ts');
const { setPartners } = await import('./build-projects.js');
const { collectMaterials } = await import('./materials.js');
const { applyMaterialReferences, applyMaterials } = await import('./appearance.js');
const { must } = await import('./checked.js');

const ok=(value: unknown, msg: string)=>assert.ok(value, msg);
const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

function fakeColor(rgb: [number, number, number]){
  return {
    r:rgb[0],
    g:rgb[1],
    b:rgb[2],
    setRGB(r: number,g: number,b: number){ this.r=r; this.g=g; this.b=b; }
  };
}

function fakeMat(name: string, rgb: [number, number, number], metalness=0.01, roughness=0.9, opacity=1){
  return {name, color:fakeColor(rgb), metalness, roughness, opacity, transparent:opacity<1, userData:{}};
}

test('an unbound see-through appearance keeps its source opacity', () => {
  const smoky=new THREE.MeshStandardMaterial({name:'Acrylic (Smoky transparent)', color:new THREE.Color(0.52,0.52,0.52), metalness:0, roughness:0, opacity:0.25, transparent:true});
  setModel('registry', new Map(registryEntries([['cover', {name:'Cover', comp:'Cover'}]])));
  setModel('MATERIAL_BINDINGS', {});
  setAuthored('AUTHORED', partial<import('./state-authored.js').AuthoredDocument>({}));
  setModel('matBuckets', []);
  ST.scene = {} as import('three').Scene;
  ST.pivot = { traverse(fn: (object: object)=>void){ fn({isMesh:true, userData:{partKey:'cover'}, material:smoky}); } } as unknown as import('three').Group;
  collectMaterials();
  applyMaterials();
  eq(smoky.opacity, 0.25, 'the bucket writes the source opacity back');
  ok(smoky.transparent, 'the material stays transparent');
});

test('multi-appearance material slots', () => {
  const aluminumSlot=fakeMat('Aluminum_-_Satin', [0.72,0.72,0.70]);
  const plasticSlot=fakeMat('ABS_(Black)', [0.03,0.03,0.035]);

  setModel('registry', new Map(registryEntries([
    ['hybrid_part', {name:'Hybrid face part', comp:'Hybrid face part'}],
  ])));
  setModel('MATERIAL_BINDINGS', {
    'n:aluminum-satin':'n:aluminum-satin',
    'n:abs-black':'n:abs-black',
  });
  setAuthored('AUTHORED', partial<import('./state-authored.js').AuthoredDocument>({
    geometryAppearances:{
      hybrid_face_part:{
        slots:{
          'n:abs-black':'n:brass-polished'
        }
      }
    }
  }));
  setModel('matBuckets', []);
  ST.scene = {} as import('three').Scene;
  ST.envIntensity = 1;
  ST.needsRender = 0;
  ST.pivot = {
    traverse(fn: (object: object)=>void){
      fn({
        isMesh:true,
        userData:{partKey:'hybrid_part'},
        material:[aluminumSlot, plasticSlot]
      });
    }
  } as unknown as import('three').Group;

  collectMaterials();

  const bySig=new Map(MODEL_STATE.matBuckets.map(bucket=>[bucket.sig, bucket]));
  ok(bySig.has('n:aluminum-satin'), 'aluminum material slot has its own name-keyed bucket');
  ok(bySig.has('n:brass-polished'), 'part override resolves the plastic slot to its Builder material id');
  eq(MODEL_STATE.matBuckets.length, 2, 'one component with two named material groups stays split into two buckets');
  eq([...must(bySig.get('n:aluminum-satin'),'the aluminum bucket').keys], ['hybrid_part'], 'aluminum slot remains tied to the source part');
  eq([...must(bySig.get('n:brass-polished'),'the brass bucket').keys], ['hybrid_part'], 'overridden slot remains tied to the source part');

  const aluminumRef={color:[0.55,0.55,0.57],metal:0.8,rough:0.25,opacity:1};
  const brassRef={color:[0.75,0.48,0.12],metal:1,rough:0.16,opacity:1};
  applyMaterialReferences(partial<import('./appearance.js').MaterialReferenceDocument>({
    matV:7,
    mats:{
      'n:aluminum-satin':aluminumRef,
      'n:abs-black':{color:[0.02,0.02,0.02],metal:0,rough:0.55,opacity:1},
      'n:brass-polished':brassRef,
    },
    materialNames:{
      'n:aluminum-satin':'Aluminum - Satin',
      'n:abs-black':'ABS (Black)',
      'n:brass-polished':'Brass - Polished',
    },
  }));

  applyMaterials();

  eq(aluminumSlot.metalness, aluminumRef.metal, 'bound aluminum slot receives the global Builder material');
  eq(aluminumSlot.roughness, aluminumRef.rough, 'bound aluminum slot receives the global Builder roughness');
  eq(plasticSlot.metalness, brassRef.metal, 'overridden slot receives its global Builder material');
  eq(plasticSlot.roughness, brassRef.rough, 'overridden slot receives only its override roughness');
  ok(ST.needsRender > 0, 'applyMaterials invalidates the scene after slot updates');
});

test('a partner keeps the finishes its own project chose, in either project\'s guide', () => {
  const own = fakeMat('Aluminum_-_Satin', [0.72,0.72,0.70]), theirs = fakeMat('Aluminum_-_Satin', [0.72,0.72,0.70]);
  const finish = (id: string) => ({ mount: { slots: { 'n:aluminum-satin': id } } });
  setModel('registry', new Map(registryEntries([['part', { name: 'Mount', comp: 'Mount' }]])));
  setModel('MATERIAL_BINDINGS', {});
  setAuthored('AUTHORED', partial<import('./state-authored.js').AuthoredDocument>({ geometryAppearances: finish('n:brass-polished') }));
  setModel('matBuckets', []);
  setPartners([loadedProject('partner', { registry: new Map(registryEntries([['part', { name: 'Mount', comp: 'Mount' }]])), geometryAppearances: finish('n:black-anodized') })]);
  ST.pivot = { traverse(fn: (object: object) => void) {
    fn({ isMesh: true, userData: { partKey: 'part' }, material: own, parent: null });
    fn({ isMesh: true, userData: { partKey: 'part' }, material: theirs, parent: { userData: {}, parent: { userData: { project: 'partner' }, parent: null } } });
  } } as unknown as import('three').Group;
  collectMaterials();
  const bucketOf = (material: object) => MODEL_STATE.matBuckets.find(bucket => bucket.mats.includes(material as import('three').MeshStandardMaterial))?.sig;
  setPartners([]);
  eq(bucketOf(own), 'n:brass-polished', 'the guide project reads its own document');
  eq(bucketOf(theirs), 'n:black-anodized', 'the partner reads the partner\'s');
});

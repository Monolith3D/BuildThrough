// Headless tests for name-keyed material identity.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({search:'', pathname:'/studio.html'}) as unknown as Location;

const { ST } = await import('./state.js');
const { AUTHORED_STATE, setAuthored } = await import('./state-authored.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { partial, registryEntries } = await import('./state-doubles.support.ts');
type Group = import('three').Group;
type AuthoredDocument = import('./state-authored.js').AuthoredDocument;
const { canonicalMaterialKey, legacyMaterialSigs, materialSigFromName } = await import('./material-identity.js');
const { bindSlotMaterials, collectMaterials } = await import('./materials.js');
const { at, must } = await import('./checked.js');

const eq=(actual: unknown, expected: unknown, msg: string)=>assert.equal(JSON.stringify(actual), JSON.stringify(expected), msg);

function fakeMat(name: string, rgb: [number, number, number], metalness=0.01, roughness=0.9): {name:string; color:{r:number;g:number;b:number}; metalness:number; roughness:number; userData?:Record<string,string>}{
  return {name, color:{r:rgb[0], g:rgb[1], b:rgb[2]}, metalness, roughness};
}

test('canonical keys and name sigs', () => {
  eq(canonicalMaterialKey('Steel_-_Satin'), canonicalMaterialKey('Steel - Satin'), 'canonical keys collapse separators');
  eq(materialSigFromName('Steel_-_Satin'), 'n:steel-satin', 'name sig is canonical');
  assert.ok(legacyMaterialSigs('Steel_-_Satin').includes('n:Steel_-_Satin'), 'legacy sig keeps raw key');
  assert.ok(!legacyMaterialSigs('Steel_-_Satin').includes('n:steel-satin'), 'legacy sig excludes current key');
});

test('same-name materials collect into one bucket, and bindings map them', () => {
  setModel('registry', new Map(registryEntries([
    ['part_a', {name:'Screw a'}],
    ['part_b', {name:'Screw b'}],
    ['part_c', {name:'Custom a'}],
    ['part_d', {name:'Custom b'}],
  ])));
  setModel('APPR', {});
  setModel('MATERIAL_BINDINGS', {});
  setAuthored('AUTHORED', partial<AuthoredDocument>({geometryAppearances:{}}));
  setModel('matBuckets', []);
  ST.pivot = {
    traverse(fn: (object: object)=>void){
      fn({isMesh:true, userData:{partKey:'part_a'}, material:fakeMat('Steel_-_Satin', [0.3,0.3,0.3])});
      fn({isMesh:true, userData:{partKey:'part_b'}, material:fakeMat('Steel - Satin', [0.7,0.7,0.7])});
      fn({isMesh:true, userData:{partKey:'part_c'}, material:fakeMat('Custom_Finish', [0.1,0.2,0.3])});
      fn({isMesh:true, userData:{partKey:'part_d'}, material:fakeMat('Custom Finish', [0.8,0.9,1.0])});
    }
  } as unknown as Group;

  collectMaterials();
  const steel = MODEL_STATE.matBuckets.filter(b=>b.sig==='n:steel-satin');
  eq(steel.length, 1, 'same appearance name creates one steel bucket');
  eq(at(steel,0).mats.length, 2, 'steel bucket retains both material groups');
  eq(at(steel,0).cur.metal, 0.01, 'imported metallic value is preserved');
  eq(at(steel,0).cur.rough, 0.9, 'imported roughness value is preserved');

  const custom = MODEL_STATE.matBuckets.filter(b=>b.sig==='n:custom-finish');
  eq(custom.length, 1, 'unknown same-name formatting variants still merge');
  eq(at(custom,0).mats.length, 2, 'unknown merged bucket keeps both material groups');

  setModel('MATERIAL_BINDINGS', {'n:steel-satin':'n:showroom-steel'});
  collectMaterials();
  const mapped = MODEL_STATE.matBuckets.find(b=>b.sig==='n:showroom-steel');
  assert.ok(!!mapped, 'project material binding replaces the imported name with a stable Builder material id');
  eq(mapped.mats.length, 2, 'mapped source slots still merge into one Builder material bucket');
  assert.ok(mapped.sourceSigs.has('n:steel-satin'), 'mapped bucket retains its imported source identity');
});

test('one multi-material mesh resolves both source slots', () => {
  setModel('registry', new Map(registryEntries([['part_multi', {name:'Two-finish body'}]])));
  setModel('MATERIAL_BINDINGS', {
    'n:aluminum-satin':'n:showroom-aluminum',
    'n:paint-metallic-black':'n:showroom-black',
  });
  ST.pivot = {
    traverse(fn: (object: object)=>void){
      fn({
        isMesh:true,
        userData:{partKey:'part_multi'},
        material:[
          fakeMat('Aluminum - Satin', [0.8,0.8,0.8], 1, 0.25),
          fakeMat('Paint - Metallic (Black)', [0.02,0.02,0.02], 0, 0.55),
        ],
      });
    }
  } as unknown as Group;
  collectMaterials();
  const multiAluminum=MODEL_STATE.matBuckets.find(b=>b.sig==='n:showroom-aluminum');
  const multiBlack=MODEL_STATE.matBuckets.find(b=>b.sig==='n:showroom-black');
  assert.ok(!!multiAluminum&&!!multiBlack, 'one multi-material mesh resolves both source slots to Builder material ids');
  assert.ok(multiAluminum.keys.has('part_multi')&&multiBlack.keys.has('part_multi'), 'both mapped slots retain the owning geometry');
  assert.ok(!MODEL_STATE.matBuckets.some(b=>b.sig==='n:aluminum-satin'||b.sig==='n:paint-metallic-black'), 'multi-material source ids do not remain as shadow buckets');
});

test('a linked project keeps its canonical finish, and local authoring still wins', () => {
  // A linked project keeps its canonical finish even when the generated frame
  // uses the same source name for another finish. Local authoring still wins.
  setModel('registry', new Map(registryEntries([
    ['frame', {name:'Frame extrusion',geomId:'frame-geometry'}],
    ['linked', {name:'Linked bracket',geomId:'linked-geometry'}],
  ])));
  setAuthored('AUTHORED', partial<AuthoredDocument>({geometryAppearances:{}}));
  setModel('MATERIAL_BINDINGS', {'n:aluminum-bead-blasted':'n:frame-black'});
  const frameMaterial=fakeMat('Aluminum - Bead Blasted',[.01,.01,.01]);
  const linkedMaterial=fakeMat('Aluminum - Bead Blasted',[.56,.56,.56]);
  linkedMaterial.userData={materialId:'n:aluminum-bead-blasted-2'};
  ST.pivot={traverse(fn: (object: object)=>void){
    fn({isMesh:true,userData:{partKey:'frame'},material:frameMaterial});
    fn({isMesh:true,userData:{partKey:'linked'},material:linkedMaterial});
  }} as unknown as Group;
  collectMaterials();
  assert.ok(MODEL_STATE.matBuckets.find(b=>b.sig==='n:frame-black')?.keys.has('frame'),'generated frame retains its project finish');
  assert.ok(MODEL_STATE.matBuckets.find(b=>b.sig==='n:aluminum-bead-blasted-2')?.keys.has('linked'),'linked project retains its source material identity');
  must(AUTHORED_STATE.AUTHORED.geometryAppearances,'the authored geometry appearances')['linked-geometry']={slots:{'n:aluminum-bead-blasted':'n:custom-finish'}};
  collectMaterials();
  assert.ok(MODEL_STATE.matBuckets.find(b=>b.sig==='n:custom-finish')?.keys.has('linked'),'explicit authoring overrides the imported identity');
});

test('contributor slot bindings isolate add-on materials from the owner bindings and authoring', () => {
  setModel('registry', new Map(registryEntries([
    ['shared_key', {name:'Owner bracket', geomId:'owner-geometry'}],
  ])));
  setAuthored('AUTHORED', partial<AuthoredDocument>({
    geometryAppearances: {'owner-geometry': {slots: {'n:source-color-009-010-014': 'n:owner-override'}}},
  }));
  setModel('MATERIAL_BINDINGS', {
    'n:aluminum-bead-blasted': 'n:owner-black',
    'n:source-color-005-005-005': 'n:owner-coat',
  });
  const ownerMat = fakeMat('Aluminum - Bead Blasted', [0.01, 0.01, 0.01], 1, 0.6);
  const addonBound = fakeMat('Source Color 009 010 014', [0.03, 0.04, 0.05], 1, 0.42);
  const addonConflict = fakeMat('Aluminum - Bead Blasted', [0.56, 0.56, 0.56], 1, 0.7);
  const addonUnbound = fakeMat('Source Color 005 005 005', [0.02, 0.02, 0.02], 1, 0.42);
  const addonPreset = fakeMat('Source Color 009 010 014', [0.2, 0.2, 0.2], 0, 0.5);
  addonPreset.userData = {materialId: 'n:preset-finish'};
  const addonRoot = {
    traverse(fn: (object: object) => void) {
      fn({isMesh: true, userData: {partKey: 'shared_key'}, material: addonBound});
      fn({isMesh: true, userData: {partKey: 'addon_b'}, material: addonConflict});
      fn({isMesh: true, userData: {partKey: 'addon_c'}, material: addonUnbound});
      fn({isMesh: true, userData: {partKey: 'addon_d'}, material: addonPreset});
    },
  } as unknown as Group;
  bindSlotMaterials([addonRoot], {
    'n:source-color-009-010-014': 'n:matte-dark',
    'n:aluminum-bead-blasted': 'n:bare-metal',
  });
  ST.pivot = {
    traverse(fn: (object: object) => void) {
      fn({isMesh: true, userData: {partKey: 'shared_key'}, material: ownerMat});
      addonRoot.traverse(fn);
    },
  } as unknown as Group;
  collectMaterials();
  assert.ok(MODEL_STATE.matBuckets.find(b => b.sig === 'n:owner-black')?.mats.includes(ownerMat as never), 'owner keeps its own binding');
  assert.ok(MODEL_STATE.matBuckets.find(b => b.sig === 'n:matte-dark')?.mats.includes(addonBound as never), 'contributor resolves its own binding even when partKey matches an authored owner entry');
  assert.ok(MODEL_STATE.matBuckets.find(b => b.sig === 'n:bare-metal')?.mats.includes(addonConflict as never), 'contributor binding wins over a conflicting owner binding for the same source name');
  assert.ok(MODEL_STATE.matBuckets.find(b => b.sig === 'n:source-color-005-005-005')?.mats.includes(addonUnbound as never), 'unbound contributor source keeps its source sig instead of inheriting an owner binding');
  assert.ok(MODEL_STATE.matBuckets.find(b => b.sig === 'n:preset-finish')?.mats.includes(addonPreset as never), 'pre-tagged materialId on a contributor mesh is preserved');
});

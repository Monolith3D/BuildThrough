import { present } from '../../server/checked.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSceneAsset, sceneAssetDescriptors, sceneOccurrences } from '../../core/scene-assets.ts';
import type { SceneAsset, SceneAssetDescriptor } from '../../core/scene-assets.ts';
import { installSceneAssetReferences } from '../../pipeline/scene_asset_intake.ts';
import { zCornerMatrix } from '../../core/z-corner.ts';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const I=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const asset:SceneAsset={format:'monolith-scene-asset-v1',id:'donor',label:'Donor',credit:{id:'donor-frame',name:'Donor Frame',source:'https://github.com/example-org/donor-frame',licence:'GPL-3.0',licenseUrl:'https://github.com/example-org/donor-frame/blob/main/LICENSE'},source:{file:'donor.step',sha256:'a'.repeat(64)},library:'variants/library/donor/shared.'+'a'.repeat(64)+'.glb',parts:[{id:'occ_0123456789abcdefabcd',geomId:'geo_0123456789abcdef',comp:'donor__pulley',name:'Pulley',path:'Drive:1+Pulley:1',m:I.map((x,i)=>i===3?2:x),bounds:[[-1,-2,-3],[1,2,3]]}]};
const descriptor:SceneAssetDescriptor={kind:'asset',role:'narration',asset:'variants/library/donor/asset.json',label:'Stock drive',registration:I,placement:{kind:'z-corner',corner:'rear_left'},buildCells:{type:{FL:'need'}}};
test('the existing descriptor library references a credited, pinned asset without a second source document',()=>{
  assert.equal(readSceneAsset(asset),asset);
  assert.deepEqual(sceneAssetDescriptors({descriptors:{stock:descriptor,belt:{kind:'belt'}}}),{stock:descriptor});
  assert.throws(()=>readSceneAsset({...asset,credit:{}}),/credit/);
  assert.throws(()=>readSceneAsset({...asset,source:{file:'../donor.step',sha256:'a'.repeat(64)}}),/pinned STEP/);
  assert.throws(()=>readSceneAsset({...asset,parts:[asset.parts[0],asset.parts[0]]}),/repeated/);
  assert.throws(()=>sceneAssetDescriptors({descriptors:{stock:{...descriptor,registration:I.map((v,i)=>i===0?-1:v)}}}),/proper rigid/);
  assert.throws(()=>sceneAssetDescriptors({descriptors:{stock:{...descriptor,buildCells:{type:{FL:'yes'}}}}}),/buildCells/);
  assert.throws(()=>installSceneAssetReferences('/nonexistent','Bad Dataset!',{},null,'/nonexistent'),/invalid dataset/);
});
test('canonical registration composes before the existing corner placement, with cm translations applied once',()=>{
  const registration=I.map((v,i)=>i===3?10:v);
  const first=present(sceneOccurrences('stock',{...descriptor,registration},asset,zCornerMatrix('rear_left',250,250))[0],'required scene asset value');
  const large=present(sceneOccurrences('stock',{...descriptor,registration},asset,zCornerMatrix('rear_left',350,300))[0],'required scene asset value');
  assert.equal(first.m[3],-3,'20 mm source + 10 mm registration, turned at rear left');
  assert.equal(large.m[3],-8,'50 mm size delta in X');
  assert.equal(large.m[7],2.5,'25 mm size delta in Y');
  assert.equal(first.occId,large.occId,'size never changes occurrence identity');
  assert.notEqual(first.occId,present(sceneOccurrences('other',descriptor,asset,zCornerMatrix('rear_left',250,250))[0],'required scene asset value').occId);
  assert.throws(()=>sceneOccurrences('stock',descriptor,asset),/corner placement/);
});
const python=process.env['JOINS_OCCT_PYTHON']||process.env['STUDIO_NATIVE_OCCT_PYTHON'];
test('the exact CAD worker registers selected source leaves and preserves subtree identity',{skip:python?false:'requires configured OpenCascade Python'},()=>{
  const result=spawnSync(present(python,'required scene asset value'),[path.join(import.meta.dirname,'scene_assets_check.py')],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
  assert.deepEqual(JSON.parse(present(result.stdout.trim().split('\n').at(-1),'required scene asset value')),{registration:true,reflectionRefused:true,subtree:true});
});

import { present } from '../../server/checked.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sceneOccurrences } from '../../core/placement.js';
import { readSceneAsset, sceneAssetDescriptors } from '../../core/scene-assets.ts';
import type { SceneAsset, SceneAssetDescriptor } from '../../core/scene-assets.ts';
import { installSceneAssetReferences } from '../../pipeline/scene_asset_intake.ts';
import { registerScenePlacement, scenePlacementMatrix } from '../../core/project-plugins.ts';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
const I=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
// A placement a site plugin would register: half the size change along each axis, signed per placement, turned or not.
registerScenePlacement({kind:'test-size-offset',
  problems:p=>[p['turn'],p['x'],p['y']].every(v=>v===1||v===-1)?[]:['turn, x and y are 1 or -1'],
  matrix:(p,c)=>{const r=Number(p['turn']),dx=(Number(c['size_x']??250)-250)/2,dy=(Number(c['size_y']??250)-250)/2;return [r,0,0,Number(p['x'])*dx,0,r,0,Number(p['y'])*dy,0,0,1,0,0,0,0,1];}});
const turned={kind:'test-size-offset',turn:-1,x:-1,y:1};
const asset:SceneAsset={format:'monolith-scene-asset-v1',id:'donor',label:'Donor',credit:{id:'donor-frame',name:'Donor Frame',source:'https://github.com/example-org/donor-frame',licence:'GPL-3.0',licenseUrl:'https://github.com/example-org/donor-frame/blob/main/LICENSE'},source:{file:'donor.step',sha256:'a'.repeat(64)},library:'variants/library/donor/shared.'+'a'.repeat(64)+'.glb',parts:[{id:'occ_0123456789abcdefabcd',geomId:'geo_0123456789abcdef',comp:'donor__pulley',name:'Pulley',path:'Drive:1+Pulley:1',m:I.map((x,i)=>i===3?2:x),bounds:[[-1,-2,-3],[1,2,3]]}]};
const descriptor:SceneAssetDescriptor={kind:'asset',role:'narration',asset:'variants/library/donor/asset.json',label:'Stock drive',registration:I,placement:turned};
test('the existing descriptor library references a credited, pinned asset without a second source document',()=>{
  assert.equal(readSceneAsset(asset),asset);
  assert.deepEqual(sceneAssetDescriptors({descriptors:{stock:descriptor,belt:{kind:'belt'}}}),{stock:descriptor});
  assert.throws(()=>readSceneAsset({...asset,credit:{}}),/credit/);
  assert.throws(()=>readSceneAsset({...asset,source:{file:'../donor.step',sha256:'a'.repeat(64)}}),/pinned STEP/);
  assert.throws(()=>readSceneAsset({...asset,parts:[asset.parts[0],asset.parts[0]]}),/repeated/);
  assert.throws(()=>sceneAssetDescriptors({descriptors:{stock:{...descriptor,registration:I.map((v,i)=>i===0?-1:v)}}}),/proper rigid/);
  assert.throws(()=>sceneAssetDescriptors({descriptors:{stock:{...descriptor,buildCells:{type:{FL:'need'}}}}}),/unknown scene asset field/,'the decision matrix names it');
  assert.throws(()=>installSceneAssetReferences('/nonexistent','Bad Dataset!',{},null,'/nonexistent'),/invalid dataset/);
});
test('canonical registration composes before the plugin placement, with cm translations applied once',()=>{
  const registration=I.map((v,i)=>i===3?10:v);
  const first=present(sceneOccurrences('stock',{...descriptor,registration},asset,scenePlacementMatrix(turned))[0],'required scene asset value');
  const large=present(sceneOccurrences('stock',{...descriptor,registration},asset,scenePlacementMatrix(turned,{size_x:350,size_y:300}))[0],'required scene asset value');
  assert.equal(first.m[3],-3,'20 mm source + 10 mm registration, turned');
  assert.equal(large.m[3],-8,'50 mm size delta in X');
  assert.equal(large.m[7],2.5,'25 mm size delta in Y');
  assert.equal(first.occId,large.occId,'size never changes occurrence identity');
  assert.notEqual(first.occId,present(sceneOccurrences('other',descriptor,asset,scenePlacementMatrix(turned))[0],'required scene asset value').occId);
  assert.throws(()=>sceneOccurrences('stock',descriptor,asset),/placement matrix is required/);
});
test('a placement comes only from a rule a site plugin registered, and the rule checks its own fields',()=>{
  assert.equal(scenePlacementMatrix(undefined),undefined);
  assert.throws(()=>scenePlacementMatrix({kind:'not-registered'}),/no site plugin places scene assets of kind not-registered/);
  assert.throws(()=>scenePlacementMatrix({...turned,turn:2}),/turn, x and y are 1 or -1/);
  registerScenePlacement({kind:'test-broken',matrix:()=>[1,0,0]});
  assert.throws(()=>scenePlacementMatrix({kind:'test-broken'}),/no 4 by 4 matrix/);
  assert.throws(()=>sceneAssetDescriptors({descriptors:{stock:{...descriptor,placement:{corner:'a'}}}}),/names its kind/);
  assert.deepEqual(sceneAssetDescriptors({descriptors:{stock:{...descriptor,placement:{kind:'any-kind',extra:1}}}}).stock?.placement,{kind:'any-kind',extra:1},'the engine reads any kind, the plugin decides');
});
const python=process.env['JOINS_OCCT_PYTHON']||process.env['STUDIO_NATIVE_OCCT_PYTHON'];
test('the exact CAD worker registers selected source leaves and preserves subtree identity',{skip:python?false:'requires configured OpenCascade Python'},()=>{
  const result=spawnSync(present(python,'required scene asset value'),[path.join(import.meta.dirname,'scene_assets_check.py')],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
  assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
  assert.deepEqual(JSON.parse(present(result.stdout.trim().split('\n').at(-1),'required scene asset value')),{registration:true,reflectionRefused:true,subtree:true});
});

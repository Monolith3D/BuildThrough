import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { geometryFiles, geometryCacheHeaders, verifyGeometryCache, geometryFamily } from '../../pipeline/package_builder_deploy.ts';
test('referenced narration libraries share the existing geometry cache, byte verification and retention family',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'scene-assets-package-'));
  try{
    const model=(folder:string,text:string)=>{
      const bytes=Buffer.from(text),hash=crypto.createHash('sha256').update(bytes).digest('hex');
      const file=`${folder}/shared.${hash}.glb`;fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),bytes);return file;
    };
    const physical=model('variants/projects/demo','physical'),narration=model('variants/library/donor','narration');
    const row={lib:physical,sceneLibraries:[narration]};
    assert.deepEqual(geometryFiles(row),[physical,narration]);
    assert.equal(geometryFamily(narration),'variants/library/donor/shared');
    fs.mkdirSync(path.join(root,'variants/_registry'));fs.writeFileSync(path.join(root,'variants/_registry/datasets.json'),JSON.stringify({datasets:{demo:row}}));
    fs.writeFileSync(path.join(root,'_headers'),geometryCacheHeaders(geometryFiles(row)));
    const problems:string[]=[];
    assert.deepEqual(verifyGeometryCache(root,problems).libraries,[narration,physical].sort());assert.equal(problems.length,0);
    fs.writeFileSync(path.join(root,narration),'changed');verifyGeometryCache(root,problems);
    assert.ok(problems.some(p=>p.includes('content address mismatch')));
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

test('shared library and project headers stay within the host rule budget',()=>{
  const hash='a'.repeat(64),other=Array.from({length:97},(_,i)=>`variants/_area-${i}/p${i}.${hash}.json`);
  const projects=Array.from({length:50},(_,i)=>`variants/projects/p${i}/shared.${hash}.glb`);
  const libraries=Array.from({length:200},(_,i)=>[`variants/library/tool-${i}/shared.${hash}.glb`,`variants/library/tool-${i}/asset.${hash}.json`]).flat();
  const headers=geometryCacheHeaders([...other,...projects,...libraries]),rules=headers.split('\n').filter(line=>line.startsWith('/'));
  assert.equal(rules.length,100);
  assert.ok(rules.includes('/variants/projects/:project/:name.:hash.glb'));
  assert.ok(rules.includes('/variants/library/:asset/:name.:hash.glb'));
  assert.ok(rules.includes('/variants/library/:asset/:name.:hash.json'));
  assert.ok(rules.every(rule=>(rule.match(/\*/g)??[]).length<=1),'the host permits one splat per path');
  assert.ok(!rules.includes('/variants/library/*'),'mutable logical catalog aliases must not get an immutable prefix rule');
  assert.throws(()=>geometryCacheHeaders([...other,...projects,...libraries,`variants/_extra/extra.${hash}.json`]),/100 header rules/,'the host limit is still enforced');
});

test('the immutable rule count does not grow with the number of projects',()=>{
  const site=(count:number)=>Array.from({length:count},(_,i)=>{
    const hash=crypto.createHash('sha256').update(`p${i}`).digest('hex'),id=`project-${i}`;
    return [...['_builder_copy','_look','_sequence'].map(area=>`variants/${area}/${id}.${hash}.json`),
      `variants/projects/${id}/manifest.${hash}.json`,`variants/projects/${id}/derived/bom.${hash}.json`,`variants/projects/${id}/shared.${hash}.glb`,`variants/projects/${id}/thumbnail.${hash}.jpg`,`variants/_films/${id}.${hash}.mp4`,`variants/_films/${id}.${hash}.webm`];
  }).flat();
  const rules=(count:number)=>geometryCacheHeaders(site(count)).split('\n').filter(line=>line.startsWith('/'));
  assert.deepEqual(rules(30),rules(2),'thirty projects need the same rules as two');
  assert.ok(rules(30).length<=100);
});

test('a package is refused when an immutable rule matches a file without a content address',()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'scene-assets-loose-'));
  try{
    const bytes=Buffer.from('mesh'),hash=crypto.createHash('sha256').update(bytes).digest('hex'),lib=`variants/projects/demo/shared.${hash}.glb`;
    const write=(file:string,text:string|Buffer)=>{fs.mkdirSync(path.dirname(path.join(root,file)),{recursive:true});fs.writeFileSync(path.join(root,file),text);};
    write(lib,bytes);write('variants/_registry/datasets.json',JSON.stringify({datasets:{demo:{lib}}}));write('_headers',geometryCacheHeaders([lib]));
    write('variants/projects/demo/shared.glb','plain name, one dot');
    const problems:string[]=[];verifyGeometryCache(root,problems);assert.deepEqual(problems,[]);
    write('variants/projects/demo/preview.draft.glb','plain name, two dots');
    verifyGeometryCache(root,problems);
    assert.deepEqual(problems,['geometry cache: an immutable cache rule matches a file without a content address: variants/projects/demo/preview.draft.glb']);
  }finally{fs.rmSync(root,{recursive:true,force:true});}
});

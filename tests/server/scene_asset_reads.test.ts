import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { emptyBuild,withGeometry,closeSession } from '../../server/joins/solidcraft.ts';
import type { Catalog } from '../../server/joins/engine.ts';
import { geometryRead,closeReads } from '../../server/joins/reads.ts';
import { emptyGraph } from '../../server/joins/model.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import type { Occurrence,Project,Sample } from '../../server/joins/project.ts';
const python=process.env['JOINS_OCCT_PYTHON']||process.env['STUDIO_NATIVE_OCCT_PYTHON'];
test('native reads apply each referenced source registration and admit explicit source ids outside whole-build inventory',{skip:python?false:'requires configured OpenCascade Python'},async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'scene-asset-reads-')),prior=process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT'],priorCad=process.env['JOINS_CAD_SOURCE_ROOT'];
  try{
    const file=path.join(root,'source.step');
    const made=spawnSync(python as string,[path.join(import.meta.dirname,'scene_assets_check.py'),file],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
    assert.equal(made.status,0,made.stderr);
    process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT']=root;process.env['JOINS_CAD_SOURCE_ROOT']=root;
    const hash=crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const occ=new Map<string,Occurrence>();
    for(const [descriptor,x]of [['first',50],['second',80]] as const){
      const id='occ_narr_'+descriptor+'_occ_0123456789abcdefabcd',m=[1,0,0,x,0,1,0,-25,0,0,1,10,0,0,0,1];
      const box={min:[x,-25,10] as [number,number,number],max:[x+2,-22,14] as [number,number,number]};
      occ.set(id,{key:'occ|'+id,occId:id,geomId:'box',name:'Box',path:[descriptor,'Keep:1'],scope:[descriptor],world:[m.slice(0,4),m.slice(4,8),m.slice(8,12),m.slice(12)],box,local:{min:[0,0,0],max:[2,3,4]},center:[x+1,-23.5,12],fastener:null,deflection:null,narration:{descriptor,source:{file:'source.step',sha256:hash},path:'Root+Keep:1',transform:m}});
    }
    const sample:Sample={key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(),narration:occ,seatsHash:'one',stored:true,seat:id=>occ.get(id)};
    const project:Project={dataset:'scene-read',projectId:'scene-read',root,occ,samples:[sample],space:{axes:[],dimensions:[],source:'declared'},checkSamples:new Map([['one',sample]]),evaluator:null,deflectionFile:'',factsHash:'one',connections:[],connectionsOf:new Map(),contentHash:'one',references:new Map(),background:new Set()};
    const identity=path.join(root,'variants/projects/scene-read/fusion_identity.json');fs.mkdirSync(path.dirname(identity),{recursive:true});fs.writeFileSync(identity,'{}');
    const physicalHash=emptyBuild(project,sample).sourceHash;
    const ids=[...occ.keys()],first=ids[0];assert.ok(first);
    const moved:Sample={...sample,seat:id=>{
      const base=occ.get(id);if(!base||id!==first)return base;
      const world=base.world.map(row=>[...row]);world[0]=[1,0,0,51];return {...base,world};
    }};
    assert.equal(emptyBuild(project,moved).sourceHash,physicalHash,'unrequested source placement never invalidates physical geometry');
    assert.notEqual(emptyBuild(project,moved,ids).sourceHash,emptyBuild(project,sample,ids).sourceHash,'requested registrations are cache dependencies');
    const catalog:Catalog={key:'source',frame:{rotation:[[1,0,0],[0,1,0],[0,0,1]],translation:[0,0,0],residualMm:0},solids:new Map([...occ].map(([id,p])=>[id,[{hash:'box',world:p.world,box:p.box}]])),missing:new Map()};
    const selectedHash=await withGeometry(project,sample,catalog,({g})=>Promise.resolve(g.sourceHash));
    assert.equal(selectedHash,emptyBuild(project,sample,ids).sourceHash,'the geometry session scopes its cache to catalog participants');
    const graph=emptyGraph(project.dataset),model=()=>buildModel(project,graph);
    const answer=await geometryRead(project,model,{op:'distance',config:'one',a:[ids[0]],b:[ids[1]]},{});
    assert.equal(answer['distanceMm'],28,'two actual boxes keep their separate 50 and 80 mm registrations');
    assert.equal(sample.occIds.size,0,'reading a source never makes it inventory');
  }finally{closeReads();await closeSession();if(priorCad===undefined)delete process.env['JOINS_CAD_SOURCE_ROOT'];else process.env['JOINS_CAD_SOURCE_ROOT']=priorCad;if(prior===undefined)delete process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT'];else process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT']=prior;fs.rmSync(root,{recursive:true,force:true});}
});

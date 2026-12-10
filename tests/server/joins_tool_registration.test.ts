import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Project, Sample, Seat } from '../../server/joins/project.ts';
import { addParts, emptyBuild, testingWorker } from '../../server/joins/solidcraft.ts';
import type { SolidCraftProcess } from '../../server/joins/solidcraft.ts';

const WORKER = `import fs from 'node:fs';
import readline from 'node:readline';
process.stdout.write(JSON.stringify({ ready: true }) + '\\n');
for await (const line of readline.createInterface({ input: process.stdin })) {
  const r = JSON.parse(line);
  fs.writeFileSync(r.out, 'temporary STEP');
  const placed = Object.fromEntries(Object.keys(r.occ ?? {}).map(i => [i, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]]));
  process.stdout.write(JSON.stringify({ ok: true, placed, missing: [] }) + '\\n');
}
`;
const seat = (x=10, half=1): Seat => ({world:[[1,0,0,x],[0,1,0,0],[0,0,1,0],[0,0,0,1]],box:{min:[x-half,-1,-1],max:[x+half,1,1]},local:{min:[-half,-1,-1],max:[half,1,1]},center:[x,0,0],fastener:null});

test('a temporary tool reuses only its source part registration at the identical seat', async t => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'tool-registration-'));
  const keys=['JOINS_CAD_SOURCE_ROOT','JOINS_CAD_SOURCE_KEY_ROOT','MONOLITH_STUDIO_STATE_ROOT','MONOLITH_STUDIO_REVISION_DIR','JOINS_OCCT_PYTHON','STUDIO_NATIVE_OCCT_PYTHON'];
  const was=keys.map(key=>process.env[key]);
  t.after(()=>{testingWorker.kill();testingWorker.setCommand(null);testingWorker.forgetCatalogs();keys.forEach((key,i)=>{if(was[i]===undefined)delete process.env[key];else process.env[key]=was[i];});fs.rmSync(dir,{recursive:true,force:true});});
  delete process.env['JOINS_CAD_SOURCE_KEY_ROOT'];delete process.env['STUDIO_NATIVE_OCCT_PYTHON'];
  const worker=path.join(dir,'worker.mjs');fs.writeFileSync(worker,WORKER);
  testingWorker.setCommand(()=>({file:process.execPath,args:[worker]}));process.env['JOINS_CAD_SOURCE_ROOT']=path.join(dir,'cad');process.env['MONOLITH_STUDIO_STATE_ROOT']=path.join(dir,'state');process.env['MONOLITH_STUDIO_REVISION_DIR']=path.join(dir,'project-revisions');
  fs.mkdirSync(path.join(dir,'cad','fixture'),{recursive:true});fs.writeFileSync(path.join(dir,'cad','fixture','row@v1.step'),'source bytes');
  const root=path.join(dir,'app'),identity=path.join(root,'variants','projects','fixture','fusion_identity.json');fs.mkdirSync(path.dirname(identity),{recursive:true});
  fs.writeFileSync(identity,JSON.stringify({sources:[],occurrences:{part:{station:'fixture',row:'row',version:1,path:'fixture+part:1'}}}));
  const project={root,projectId:'fixture',dataset:'fixture'} as Project;
  for(const c of [{label:'same seat',alias:seat(),kept:true,valid:true},{label:'moved alias',alias:seat(11),kept:true,valid:false},{label:'different box',alias:seat(10,2),kept:true,valid:false},{label:'unqualified original',alias:seat(),kept:false,valid:false}]) {
    const id='part~preparation',sample={key:c.label,occIds:new Set(['part',id]),seat:(key:string)=>key==='part'?seat():key===id?c.alias:undefined} as unknown as Sample;
    const g=emptyBuild(project,sample,[id]);g.fitted=true;
    let inserted=false;
    const sc={workDir:dir,execute:async(command:string)=>{
      if(command==='file.insert_step'){inserted=true;return{component:1};}
      if(command==='component.list')return{components:inserted?[{id:1,name:id+'~0',occurrences:[{id:2}],bodies:['body']}]:[]};
      return{};
    }} as unknown as SolidCraftProcess;
    await addParts(sc,project,sample,g,[id],undefined,new Set(c.kept?['part']:[]));
    assert.equal(g.occurrence.has(id),c.valid,c.label);
    assert.equal(g.unmapped.includes(id),!c.valid,c.label);
    if(!c.valid)assert.match(g.unmappedWhy.get(id)??'',/source placement/);
  }
});

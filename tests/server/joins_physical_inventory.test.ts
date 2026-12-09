import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import { physicalIdentity, physicalIdentities } from '../../server/joins/geometry.ts';
import { withNarrationParticipants } from '../../server/joins/project.ts';
import type { Project, Sample } from '../../server/joins/project.ts';
import type { GraphModel, SampleModel } from '../../server/joins/resolve.ts';
import { knownCatalog, testingWorker } from '../../server/joins/solidcraft.ts';
import { checkMotion, gateContext } from '../../server/joins/gate.ts';

function fixture(t:TestContext) {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'physical-inventory-'));
  const keys=['JOINS_CAD_SOURCE_ROOT','JOINS_CAD_SOURCE_KEY_ROOT','MONOLITH_STUDIO_STATE_ROOT','MONOLITH_STUDIO_REVISION_DIR'];
  const was=keys.map(k=>process.env[k]);
  t.after(()=>{
    keys.forEach((k,i)=>{if(was[i]===undefined)delete process.env[k];else process.env[k]=was[i];});
    testingWorker.forgetCatalogs();
    fs.rmSync(dir,{recursive:true,force:true});
  });
  delete process.env['JOINS_CAD_SOURCE_KEY_ROOT'];
  process.env['JOINS_CAD_SOURCE_ROOT']=path.join(dir,'cad');
  process.env['MONOLITH_STUDIO_STATE_ROOT']=path.join(dir,'state');
  process.env['MONOLITH_STUDIO_REVISION_DIR']=path.join(dir,'revision');
  const root=path.join(dir,'app'),identity=path.join(root,'variants/projects/fixture/fusion_identity.json');
  fs.mkdirSync(path.dirname(identity),{recursive:true});
  fs.mkdirSync(path.join(dir,'cad/station'),{recursive:true});
  fs.writeFileSync(path.join(dir,'cad/station/row@v1.step'),'source identity');
  fs.writeFileSync(identity,JSON.stringify({sources:[],occurrences:{
    a:{station:'station',row:'row',version:1,stepPath:'body:1'},
    b:{station:'station',row:'row',version:1,stepPath:'source:1'},
  }}));
  const sample={key:'fixture',code:'fixture',family:'fixture',label:'fixture',params:{},
    occIds:new Set(['a']),narration:new Map([['b',{}],['unused',{}]]),seat:()=>null} as unknown as Sample;
  const join={id:'fit',verb:'join',chapter:'Build',base:{part:{occ:['a']}},
    inputs:[{part:{occ:['b']},how:{kind:'place',dir:'+z',distance:5}}]};
  const graph={format:'monolith-join-graph-v2',dataset:'fixture',rev:1,presentation:{},positions:{},joins:[join]};
  const project={root,projectId:'fixture',dataset:'fixture',checkSamples:new Map([['fixture',sample]]),
    occ:new Map([['a',{name:'Body'}],['b',{name:'Source part'}]]),space:{axes:[],dimensions:[]}} as unknown as Project;
  const sm={sample,nodes:new Map([['fit',{exists:true,join,instances:[{id:'fit#0',origin:['a'],
    startParts:['a'],baseParts:['a'],partsAfter:['a','b'],arrivals:[{occ:['b']}]}]}]]),
    operations:new Map()} as unknown as SampleModel;
  const model={project,graph,walk:['fit'],steps:[],samples:[sm]} as unknown as GraphModel;
  const expanded=withNarrationParticipants(sample,['a','b']),file=testingWorker.catalogFile(project,expanded);
  const matrix=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify({solids:{
    a:[{hash:'a-brep',matrix,box:[0,0,0,1,1,1]}],
    b:[{hash:'b-brep',matrix,box:[2,0,0,3,1,1]}],
  },why:{}}));
  const catalog=knownCatalog(project,expanded);
  assert.ok(catalog);
  const expected=physicalIdentity(model,sm,'fit',catalog);
  const doc={seq:{steps:[{key:'js_fit',id:'js_fit',title:'Fit',stageId:'build'}],stageOrder:['build'],
    stageTimelines:{build:{id:'build',label:'Build',initial:{visible:[],pose:{}},
      segments:[{kind:'step',stepKey:'js_fit',tracks:[]}]}}}};
  const context=()=>gateContext(doc,model.graph,{model,support:[{
    join:'fit',sample:'fixture',status:'proven',identity:expected,motionKeys:[],
  }]});
  return {model,sm,catalog,expected,context};
}

test('single physical identity includes only the source geometry used by the operation',t=>{
  const f=fixture(t);
  assert.equal(physicalIdentity(f.model,f.sm,'fit'),f.expected);
});

test('batched physical identities use the same inventory as the native proof',t=>{
  const f=fixture(t);
  assert.equal(physicalIdentities(f.model,f.sm)('fit'),f.expected);
});

test('motion gate accepts current source evidence and still rejects changed solids',t=>{
  const f=fixture(t);
  assert.deepEqual(checkMotion(f.context()),[]);
  const solid=f.catalog.solids.get('b')?.[0];
  assert.ok(solid);
  solid.hash='changed-brep';
  assert.ok(checkMotion(f.context()).some(r=>r.message.startsWith('No current physical identity')));
});

import assert from 'node:assert/strict';
import {test,after}from'node:test';
import fs from'node:fs';import os from'node:os';import path from'node:path';
globalThis.location=({search:'',pathname:'/builder.html'}) as Location;
const{ensureNodePluginsLoaded}=await import('../../server/plugin_runtime.ts');
await ensureNodePluginsLoaded();
const{bootHeadlessBuilder}=await import('../../server/frames/headless_builder.ts');
const{MODEL_STATE}=await import('../../core/state-model.js');
const{SEQUENCE_STATE}=await import('../../core/state-sequence.js');
const{stepAffectsVariant,consumerPreviewVariant}=await import('../../core/sequence.js');
const{must}=await import('../../core/checked.js');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'headless-generated-context-')),base=path.join(root,'variants/projects/fixture');fs.mkdirSync(base,{recursive:true});fs.mkdirSync(path.join(root,'variants/_settings'),{recursive:true});fs.writeFileSync(path.join(root,'variants/_settings/builder.json'),'{}');
const fixture=JSON.parse(fs.readFileSync(new URL('../../core/cart-carry.fixture.json',import.meta.url),'utf8')) as{builds:{manifest:Record<string,unknown>;matrix:{rows:Record<string,unknown>[]}}};
fixture.builds.matrix.rows.forEach(r=>Object.assign(r,{sourceType:'cad-subassembly',sourcePath:'Right corner+'+String(r['name'])}));
fs.writeFileSync(path.join(base,'manifest.json'),JSON.stringify(fixture.builds.manifest));fs.writeFileSync(path.join(base,'decision_matrix.json'),JSON.stringify(fixture.builds.matrix));

const { registerContextGenerator } = await import('../../core/project-plugins.js');
const specProblems = (spec: unknown): string[] => {
  if (!spec || typeof spec !== 'object') return ['context spec must be an object'];
  const doc = spec as { region?: { at?: unknown }; inputs?: unknown };
  if (doc.region?.at !== 'rear-right') return ['region.at must be rear-right'];
  if (!Array.isArray(doc.inputs) || !doc.inputs.length) return ['inputs must be non-empty'];
  return [];
};
registerContextGenerator({
  id: 'synth-context',
  smartKind: 'synth-context',
  normalizeDeclared: () => ({ problems: [] }),
  specProblems,
  resolveSample: () => ({ ok: true, input: {}, box: { min: [-20, -20, -10], max: [20, 20, 10] }, subject: false }),
  compileRecord: () => ({ initialState: 'context', context: {} }),
  clipWindow: () => ({ min: [-20, -20, -10], max: [20, 20, 10] }),
});
const context={region:{at:'rear-right',from:[-20,-20,-10],to:[20,20,10]},inputs:[{when:{type:['FL']},input:{family:'FL'}}]};
const key='synth-context|inline-view';
const record={id:'inline-view',kind:'synth-context',descriptor:'synth-context',role:'narration',initial:'context',stepStates:{},context};
const document={seq:{timelineVersion:1,stageOrder:['work'],steps:[{key:'work',id:'work',stageId:'work',title:'Prepare the corner',focus:[key],inspection:true,inspectionTargets:['occ|b1']}],groups:[],roleGroup:{},carts:[],stageTimelines:{work:{version:1,id:'work',label:'Work',smartObjects:[record],initial:{visible:[key],pose:{},rotation:{},rotationPivot:{}},segments:[{kind:'step',stepKey:'work',durationMs:500,tracks:[]}]}}}};
const boot=(doc:unknown=document)=>bootHeadlessBuilder('fixture',{root,sequenceDoc:doc,smartObjects:{format:'monolith-smart-objects-v1',descriptors:{}}});
after(()=>fs.rmSync(root,{recursive:true,force:true}));
test('a valid inline context needs no project descriptor to retain its identity',()=>{assert.deepEqual(specProblems(context),[]);const b=boot();assert.ok(MODEL_STATE.registry.has(key),'valid inline context is present');assert.deepEqual(b.manifest,fixture.builds.manifest);});
test('a generated view is shown in the builds of the part it is about',()=>{const b=boot(),step=must(SEQUENCE_STATE.SEQ,'sequence').steps[0];assert.ok(step);let applicable=0;for(const config of b.configs){b.applyCode(b.codeOf(config));const actual=stepAffectsVariant(step,consumerPreviewVariant());assert.equal(actual,config['type']==='FL');if(actual)applicable++;}assert.ok(applicable>0);});
test('invalid and missing inline context refuse registry admission',()=>{for(const context of [null,{}, {...record.context,region:{at:'invalid'}}]){const doc=structuredClone(document);Object.assign(must(doc.seq.stageTimelines.work.smartObjects[0],'record'),{context});boot(doc);assert.equal(MODEL_STATE.registry.has(key),false);}});
test('ordinary missing descriptors still refuse registry admission',()=>{const doc=structuredClone(document);Object.assign(must(doc.seq.stageTimelines.work.smartObjects[0],'record'),{kind:'belt'});boot(doc);assert.equal(MODEL_STATE.registry.has(key),false);});

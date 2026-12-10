import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;
const {bootHeadlessBuilder}=await import('../server/frames/headless_builder.ts');
const {setMatrix}=await import('./state-matrix.js');
const {SEQUENCE_STATE}=await import('./state-sequence.js');
const {MODEL_STATE}=await import('./state-model.js');
const {PROJECT_STATE}=await import('./state-project.js');
const {cartCarriedAtomsAt}=await import('./carts.js');
const {timelineRecord}=await import('./stage-timeline.js');
const {stepAffectsVariant,consumerPreviewVariant}=await import('./sequence.js');
const {must}=await import('./checked.js');
// The keys of cart-carry.fixture.json this file reads.
interface CarryBuildsFixture {
  manifest:Record<string,{parts:import('./bom.js').ManifestPart[]}>;
  matrix:import('./matrix-document.js').MatrixDocument;
  sequence:{seq:import('./stage-timeline.js').TimelineSequence};
  expect:{withTree:Record<string,unknown>;withoutTree:Record<string,unknown>};
}

const fixture=(JSON.parse(readFileSync(new URL('./cart-carry.fixture.json',import.meta.url),'utf8')) as {builds:CarryBuildsFixture}).builds;
const manifest=structuredClone(fixture.manifest), matrix=structuredClone(fixture.matrix);
// Give the imported rows their real CAD identity so reconciliation preserves
// the fixture's FL/FI choices. The shared idler is bound to both source rows.
matrix.rows.forEach(row=>Object.assign(row,{sourceType:'cad-subassembly',sourcePath:'Right corner+'+row.name}));
const shared=must(structuredClone(must(manifest['fixture:1'],'the fixture:1 manifest entry').parts.find(part=>part.occId==='b3')),'part b3');
must(shared.rel,'the rel of part b3')[1]='FI row:1';must(manifest['fixture:1'],'the fixture:1 manifest entry').parts.push(shared);
const document=structuredClone(fixture.sequence);
must(must(document.seq.stageTimelines,'the stage timelines').side,'the side stage').narrationDuplicates=[{id:'carry-copy',sourceTarget:'set|c_side',createdAtStepKey:'s3',copies:1,offset:[50,0,0]}];
const original=JSON.stringify(document), originalCwd=process.cwd();
const sources=()=>MODEL_STATE.registry.get('tmpdup|carry-copy')?.narrationSourceKeys;
const snapshot=(boot: ReturnType<typeof bootHeadlessBuilder>)=>({
  carried:cartCarriedAtomsAt(SEQUENCE_STATE.SEQ,'c_side','s3'),sources:sources(),duplicates:boot.duplicates,
  boundaries:must(SEQUENCE_STATE.SEQ,'the booted sequence').steps.map((_,index)=>{const r=must(timelineRecord(must(SEQUENCE_STATE.SEQ,'the booted sequence'),index),'the step record');return [r.start,r.finish];}),
  admission:boot.configs.map(config=>{boot.applyCode(boot.codeOf(config));try{return must(SEQUENCE_STATE.SEQ,'the booted sequence').steps.map(step=>stepAffectsVariant(step,consumerPreviewVariant()));}finally{boot.clearBuild();}}),
});
const boot=()=>bootHeadlessBuilder('fixture',{sequenceDoc:document});
let work='';

after(()=>{
  process.chdir(originalCwd);
  if(work) rmSync(work,{recursive:true,force:true});
});

test('prepare the fixture project in a temporary folder',()=>{
  work=mkdtempSync(join(tmpdir(),'monolith-headless-preparation-'));
  const project=join(work,'variants','projects','fixture');mkdirSync(project,{recursive:true});
  writeFileSync(join(project,'manifest.json'),JSON.stringify(manifest));
  writeFileSync(join(project,'decision_matrix.json'),JSON.stringify(matrix));
  const settings=join(work,'variants','_settings');mkdirSync(settings,{recursive:true});
  writeFileSync(join(settings,'builder.json'),JSON.stringify({withheldSurfacePaths:{fixture:{'builder.stage-preview':{type:['FI']}}}}));
  process.chdir(work);
});
test('cold boot prepares narration with the project matrix',()=>{
  setMatrix('MAT', null);
  const result=boot();
  assert.equal(result.configs.length,2);
  assert.deepEqual(result.settings.withheldSurfacePaths,{fixture:{'builder.stage-preview':{type:['FI']}}});
  assert.deepEqual(cartCarriedAtomsAt(SEQUENCE_STATE.SEQ,'c_side','s3'),fixture.expect.withTree['c_side@s3']);
  assert.deepEqual(sources(),['occ|b1','occ|b5'],'the carried clone must not include the FI body or shared hardware installed later in FL');
  assert.deepEqual(result.duplicates,{patterns:1,meshes:2,errors:[]});
  assert.equal(JSON.stringify(document),original,'boot does not modify the supplied authoring document');
});
test('an old project matrix is never evaluated',()=>{
  setMatrix('MAT', new Proxy({} as NonNullable<import('./state-matrix.js').MatrixFields['MAT']>, {get(){throw Error('previous project matrix accessed');}}));
  boot();
  assert.deepEqual(sources(),['occ|b1','occ|b5']);
});
test('boot results do not depend on the preceding matrix',()=>{
  setMatrix('MAT', matrix);
  const expected=snapshot(boot());
  // The empty matrix is deliberately partial: a prior with no axes and no rows is the case.
  for(const prior of [null,({axes:[],rows:[]} as unknown as import('./matrix-document.js').MatrixDocument),{...matrix,rows:[]}]){
    setMatrix('MAT', prior);
    assert.deepEqual(snapshot(boot()),expected);
  }
});
test('a zero-axis project keeps its one-path carry fallback',()=>{
  const other=join(work,'variants','projects','empty');mkdirSync(other,{recursive:true});
  writeFileSync(join(other,'manifest.json'),JSON.stringify(manifest));
  writeFileSync(join(other,'decision_matrix.json'),JSON.stringify({axes:[],rows:[]}));
  setMatrix('MAT', matrix);
  const result=bootHeadlessBuilder('empty',{sequenceDoc:document});
  assert.equal(PROJECT_STATE.projKey,'empty');
  assert.deepEqual(result.configs,[{}],'its one build is the empty selection');
  assert.deepEqual([...result.byCode.keys()],['ALL'],'its one build is addressed as ALL');
  assert.ok(result.applyCode('ALL'),'the one build has a build spec to play');
  assert.throws(()=>result.applyCode(''),/not an allowed build/,'an empty code is still no build');
  assert.deepEqual(cartCarriedAtomsAt(SEQUENCE_STATE.SEQ,'c_side','s3'),fixture.expect.withoutTree['c_side@s3']);
  assert.deepEqual(sources(),['occ|b1','occ|b2','occ|b3','occ|b5']);
});
test('a second project boot discards the previous project interpretation',()=>{
  const result=boot();
  assert.equal(PROJECT_STATE.projKey,'fixture');
  assert.equal(result.configs.length,2);
  assert.deepEqual(sources(),['occ|b1','occ|b5']);
});

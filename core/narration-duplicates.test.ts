import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { TimelineSequence } from './stage-timeline.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);
const THREE=await import('three');
const {ST}=await import('./state.js');
const {setPlayer}=await import('./state-player.js');
const {setCursor}=await import('./state-cursor.js');
const {setSurfaces}=await import('./state-surfaces.js');
const {setAuthored}=await import('./state-authored.js');
const {setMatrix}=await import('./state-matrix.js');
const {setSequence,nextSeqRev}=await import('./state-sequence.js');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const {hydrateTimelineRuntime,invalidateStageTimeline,migrateSequenceToStageTimelines,narrationDuplicateTarget}=await import('./stage-timeline.js');
const {narrationDuplicateRegistryRevision,narrationDuplicateVisibleInStage,syncNarrationDuplicateRegistry}=await import('./narration-duplicates.js');
const {indexOccurrenceSlots}=await import('./instance.js');
const {meshInBuild,stepAffectsVariant}=await import('./sequence.js');
const {applyConsumerState}=await import('./consumer-player.js');
const {markSceneForeign}=await import('./scene-epoch.js');
const {cachedRunFitSamples,captureTransitionParams,renderTransition}=await import('./consumer-fit.js');
const {at,must}=await import('./checked.js');

/** Copies of `sourceTarget` as stored, made at the second step of the first stage: the pattern, and that step's bridge reveal. */
function storedCopies(seq:TimelineSequence,sourceTarget:string,copies:number,offset:[number,number,number]){
  const stageId=at(must(seq.stageOrder,'the stage order'),0), stage=must(seq.stageTimelines?.[stageId],'the first stage'), segment=at(stage.segments,1);
  const pattern={id:'duplicate_1',sourceTarget,createdAtStepKey:segment.stepKey,copies,offset};
  stage.narrationDuplicates=[pattern];
  must(segment.bridgeBefore,'the bridge before the second step').visibility.reveal.push(narrationDuplicateTarget(pattern.id));
  invalidateStageTimeline(seq);
  return {stageId,pattern};
}

test('R6: the current stage counts the taught corner, the second and all remaining copies once',async()=>{
  const {narrationStepStandsFor}=await import('./narration-duplicates.js');
  const {stageTrackerState}=await import('./stage-tracker.js');
  const remaining=Array.from({length:10},(_,i)=>'occ|corner'+(i+2));
  const seq={steps:[{key:'first',stageId:'prepare'},{key:'second',stageId:'prepare'},{key:'remaining',stageId:'prepare'}],stageTimelines:{prepare:{narrationDuplicates:[
    {id:'second',createdAtStepKey:'second',standsFor:['occ|corner1']},
    {id:'remaining',createdAtStepKey:'remaining',standsFor:[...remaining,remaining[0]]},
    {id:'inactive',createdAtStepKey:'remaining',standsFor:['occ|other-config']},
  ]}}} as never;
  const keys=(index:number)=>index===0?['occ|corner0']:narrationStepStandsFor(seq,index,k=>k.startsWith('occ|corner'));
  assert.equal(stageTrackerState([0],keys,()=> 'Corner').rows[0]!.count,1);
  assert.equal(stageTrackerState([0,1],keys,()=> 'Corner').rows[0]!.count,2);
  const rows=stageTrackerState([0,1,2],keys,()=> 'Corner').rows;
  assert.equal(rows[0]!.count,12);
  assert.ok(rows[0]!.keys.every(k=>k.startsWith('occ|corner')));
  assert.equal(stageTrackerState([0,1,2,2],keys,()=> 'Corner').rows[0]!.count,12);
});

test('narration duplicates at runtime',()=>{
  const stageRoot=new THREE.Group(), parent=new THREE.Group(), material=new THREE.MeshStandardMaterial({color:0xabcdef}), geometry=new THREE.BoxGeometry(2,2,2);
  stageRoot.add(parent);
  const source=new THREE.Mesh(geometry,material);
  source.position.set(1,2,3);
  source.userData={partKey:'wheel',cellVi:0,seat:source.position.clone()};
  parent.add(source);
  setModel('registry', new Map([['wheel',{meshes:[source],name:'Idler wheel',members:new Set([0]),vi:0}]]));
  setModel('BUILD', null); setModel('VIEW_BUILD', null); setSequence('seqRev', 1);
  setModel('variants', [{vi:0,vkey:'idler',label:'Idler'}]);
  setCursor('previewVariant', 0);
  setMatrix('MAT', null);
  // The empty authored document, complete: an authored doc with no steps, not a
  // bare `{}` whose absent `steps`/`roleGroup` would take unread branches with it.
  setAuthored('AUTHORED', {v:1,_rev:0,steps:{},groups:{},geometryRoles:{},geometryMeta:{},geometryAppearances:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0});
  setSurfaces('configOn', false);
  ST.fitPass=false;
  setPlayer('unison', null);
  ST.spreadRoot=stageRoot;
  setModel('cells', [{group:parent,root:parent}]);
  ST.pivot=new THREE.Group();
  ST.camera=new THREE.PerspectiveCamera(35,16/9,0.1,1000);
  ST.camera.position.set(0,0,100);
  ST.cameraP=ST.camera;
  // Two deliberately partial stubs: this file reads only `controls.target` and the
  // canvas client box.
  ST.controls=(({target:new THREE.Vector3()} as unknown) as typeof ST.controls);
  ST.canvas=(({clientWidth:1920,clientHeight:1080} as unknown) as HTMLCanvasElement);
  ST._ndCache={key:'',d:0};
  setPlayer('animOn', true);
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'seat-wheel',group:'Idlers',start:{visible:['wheel'],pose:{wheel:[10,0,0]}},finish:{visible:['wheel'],pose:{wheel:[10,0,0]}}},
    {id:'show-pair',group:'Idlers',start:{visible:['wheel'],pose:{wheel:[10,0,0]}},finish:{visible:['wheel'],pose:{wheel:[10,0,0]}}}
  ]});
  setSequence('SEQ', seq);
  const created=storedCopies(seq,'wheel',2,[5,0,0]);
  hydrateTimelineRuntime(seq);
  const result=syncNarrationDuplicateRegistry(seq), target=narrationDuplicateTarget(created.pattern.id), entry=must(MODEL_STATE.registry.get(target),'the duplicate registry entry');
  indexOccurrenceSlots(MODEL_STATE.registry);
  assert.deepEqual(result,{patterns:1,meshes:2,errors:[]});
  assert.equal(entry.narrationOnly,true,'runtime entry is explicitly narration-only');
  assert.equal(entry.narrationStageId,must(seq.stageOrder,'the stage order')[0],'runtime entry records its owner stage');
  assert.equal(narrationDuplicateVisibleInStage(entry,must(seq.stageOrder,'the stage order')[0]),true,'the duplicate is eligible inside its owner stage');
  assert.equal(narrationDuplicateVisibleInStage(entry,'other-stage'),false,'the duplicate is ineligible outside its owner stage');
  assert.equal(narrationDuplicateVisibleInStage(entry,null),false,'the duplicate is ineligible on non-stage surfaces');
  assert.deepEqual(entry.narrationSourceKeys,['wheel'],'runtime entry delegates configured membership to its real source');
  assert.deepEqual(entry.meshes.map(mesh=>mesh.position.toArray()),[[16,2,3],[21,2,3]],'copies bake the source boundary pose and add the per-copy pitch');
  assert.ok(entry.meshes.every(mesh=>mesh.geometry===geometry),'duplicate meshes share source geometry');
  assert.ok(entry.meshes.every(mesh=>mesh.material!==material),'duplicate meshes clone mutable materials');
  assert.ok(entry.meshes.every(mesh=>mesh.userData.partKey===target&&mesh.userData.narrationSourceKey==='wheel'),'duplicate meshes retain generated and physical source identity');

  assert.equal(stepAffectsVariant(at(seq.steps,1),0),true,'a duplicate-only step remains applicable to its configured Builder variant');
  const excludedSource=source.clone(false);
  excludedSource.userData={...source.userData,partKey:target,narrationSourceKey:'excluded-source'};
  excludedSource.visible=false;
  parent.add(excludedSource);
  entry.meshes.unshift(excludedSource);
  MODEL_STATE.registry.set('excluded-source',{meshes:[],members:new Set([0]),vi:0});
  setModel('BUILD', {config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],keep:new Set(['wheel'])});
  setCursor('cur', 0); setCursor('t', 1);
  applyConsumerState(0,1);
  const transition=captureTransitionParams(1);
  assert.ok(transition&&!transition.fromState.has(target)&&transition.toStartState.has(target),'Builder bridge capture owns a duplicate reveal as destination-only state');
  renderTransition(transition,.85);
  assert.equal(excludedSource.visible,false,'configured transition capture keeps an excluded duplicate source hidden');
  assert.ok(entry.meshes.slice(1).every(mesh=>mesh.visible),'Builder renders every configured duplicate mesh during the final bridge phase');
  assert.ok(entry.meshes.slice(1).some(mesh=>mesh.position.x>21),'the duplicate occupies an intermediate fly-in position before the bridge lands');
  entry.meshes.shift(); parent.remove(excludedSource); MODEL_STATE.registry.delete('excluded-source'); setModel('BUILD', null);
  applyConsumerState(1,1);
  assert.ok(entry.meshes.every(mesh=>mesh.visible),'Builder playback reveals every temporary copy');

  // A second stage as stored, opening on what the first one left.
  must(seq.stageOrder,'the stage order').push('other-stage');
  must(seq.stageTimelines,'the stage timelines')['other-stage']={version:1,id:'other-stage',label:'Other stage',
    initial:{visible:['wheel',target],pose:{wheel:[10,0,0]},rotation:{},rotationPivot:{}},
    segments:[{kind:'step',stepKey:'other',durationMs:500,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[]}]};
  seq.steps.push({key:'other',id:'other',title:'New step',desc:'',stageId:'other-stage',group:'Other stage'});
  invalidateStageTimeline(seq);
  hydrateTimelineRuntime(seq);
  nextSeqRev();
  const otherIndex=seq.steps.findIndex(step=>step.key==='other');
  must(must(at(seq.steps,otherIndex).start,'the other-stage step start').visible,'its start visibility').push(target);
  must(must(at(seq.steps,otherIndex).finish,'the other-stage step finish').visible,'its finish visibility').push(target);
  setModel('BUILD', {config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],keep:new Set(['wheel'])});
  applyConsumerState(otherIndex,1);
  assert.ok(entry.meshes.every(mesh=>!mesh.visible),'Builder fails closed even if stale state references a duplicate from another stage');

  // A deliberately unmarked foreign write is a negative control for the cached
  // destination. The existing epoch contract, rather than a per-frame blanket
  // hide, repairs it when the foreign writer declares its mutation.
  for(const mesh of entry.meshes) mesh.visible=true;
  applyConsumerState(otherIndex,1);
  assert.ok(entry.meshes.every(mesh=>mesh.visible),'unmarked write survives an unchanged cached destination');
  markSceneForeign();
  applyConsumerState(otherIndex,1);
  assert.ok(entry.meshes.every(mesh=>!mesh.visible),'marked foreign write forces destination visibility restoration');

  setModel('BUILD', {config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],keep:new Set(['wheel'])});
  assert.equal(meshInBuild(target,entry.meshes[0]),true,'configured Builder includes a duplicate when its real source is included');
  setModel('BUILD', {config:{},variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],keep:new Set<string>()});
  assert.equal(meshInBuild(target,entry.meshes[0]),false,'configured Builder excludes a duplicate when its real source is excluded');
  setModel('BUILD', null);

  let disposed=0;
  entry.meshes.forEach(mesh=>{ const clonedMaterial=(mesh.material as import('three').Material); const original=clonedMaterial.dispose.bind(clonedMaterial); clonedMaterial.dispose=()=>{ disposed++; original(); }; });
  syncNarrationDuplicateRegistry(seq);
  assert.equal(disposed,2,'resync removes old cloned materials before rebuilding the ephemeral registry');
  assert.equal(parent.children.length,3,'resync leaves one physical source and one current set of temporary copies');

  // Warm both stage plans, then reproduce the in-place registry rebuild a size
  // change performs. The thumbnail restore can revisit the copy step before
  // stage entry, so both cached records and the full-hide mesh index must refresh.
  applyConsumerState(1,1);
  applyConsumerState(otherIndex,1);
  const registry=MODEL_STATE.registry, previous=must(registry.get(target),'previous copies').meshes.slice();
  const revision=narrationDuplicateRegistryRevision();
  let fitComputes=0;
  const fit=()=>{fitComputes++;return {pts:[source.position.x,0,0],box:new THREE.Box3()};};
  cachedRunFitSamples('duplicate-resync',fit);
  cachedRunFitSamples('duplicate-resync',fit);
  assert.equal(fitComputes,1,'unchanged registry contents reuse fit samples');
  source.position.x+=150;
  source.userData.seat=source.position.clone();
  syncNarrationDuplicateRegistry(seq);
  const current=must(registry.get(target),'resized copies').meshes;
  assert.equal(MODEL_STATE.registry,registry,'size resync preserves the registry Map');
  assert.ok(narrationDuplicateRegistryRevision()>revision,'replacing entries advances their content revision');
  assert.ok(previous.every(mesh=>!mesh.parent),'size resync detaches the old copies');
  // A refreshed timing (as during a thumbnail restore) sees the rebuilt entries.
  // The shared all-mesh index must also refresh before the next stage's full hide.
  nextSeqRev();
  applyConsumerState(1,1);
  assert.ok(current.every(mesh=>mesh.visible),'the rebuilt copies are visible before stage entry');
  markSceneForeign();
  const entered=must(applyConsumerState(otherIndex,1),'destination plan');
  assert.ok(current.every(mesh=>!mesh.visible),'stage entry hides every foreign-stage copy after size resync');
  assert.ok(current.every(mesh=>entered.allMeshes.includes(mesh)),'cached destination indexes current copies');
  const restored=must(applyConsumerState(1,1),'restored copy plan');
  assert.ok(current.every(mesh=>mesh.visible),'cached copy step restores the rebuilt copies');
  assert.ok(current.every(mesh=>restored.allMeshes.includes(mesh)),'mesh index includes every rebuilt copy');
  cachedRunFitSamples('duplicate-resync',fit);
  assert.equal(fitComputes,2,'size resync invalidates measured samples under the same registry Map');
  renderTransition(transition,.85);
  assert.ok(current.every(mesh=>transition._consumerRows?.some(row=>row.meshes.includes(mesh))),'transition rows refresh their retained clone meshes');
  syncNarrationDuplicateRegistry(seq);
  const replaced=must(registry.get(target),'resynced copies').meshes;
  applyConsumerState(1,1);
  assert.ok(replaced.every(mesh=>mesh.visible),'a registry resync alone invalidates the cached copy step');
  const beforeRemoval=narrationDuplicateRegistryRevision();
  syncNarrationDuplicateRegistry(null);
  assert.ok(narrationDuplicateRegistryRevision()>beforeRemoval,'removing copies also invalidates registry consumers');
});

test('a step that reveals copies calls them out with their count, laid in a compact grid beside the first',async()=>{
  const {narrationCalloutRows}=await import('./narration-duplicates.js');
  const {narrationCopyOffset}=await import('./stage-timeline.js');
  const seq={steps:[{key:'s1',stageId:'st'},{key:'s2',stageId:'st'}],stageOrder:['st'],stageTimelines:{st:{segments:[
    {stepKey:'s1'},
    {stepKey:'s2',sets:[{id:'rep_a',name:'10x Corner',members:['occ|c0']},{id:'rep_b',name:'Clip',members:['occ|k0']}]},
  ],narrationDuplicates:[
    {id:'rep_a',sourceTarget:'set|rep_a',createdAtStepKey:'s2',copies:10,offset:[30,0,0],columns:4,rowOffset:[0,-40,0],slot:2},
    {id:'rep_b',sourceTarget:'set|rep_b',createdAtStepKey:'s2',copies:2,offset:[10,0,0]},
  ]}}} as never;
  // The count is the pattern's, the name the copy set's without its count (or the whole name when it has none).
  assert.deepEqual(narrationCalloutRows(seq,1),[{count:'10x',name:'Corner',keys:['tmpdup|rep_a']},{count:'2x',name:'Clip',keys:['tmpdup|rep_b']}]);
  assert.deepEqual(narrationCalloutRows(seq,0),[]);
  // The same step overlays another configuration's pattern. Its meshes fail the configured membership gate.
  assert.deepEqual(narrationCalloutRows(seq,1,()=>'',key=>key==='tmpdup|rep_a'),[{count:'10x',name:'Corner',keys:['tmpdup|rep_a']}]);
  // A grid: slot 2 is the third place of the first row, then the rows behind it. Without columns, a line.
  const grid={offset:[30,0,0] as [number,number,number],columns:4,rowOffset:[0,-40,0] as [number,number,number],slot:2};
  assert.deepEqual(narrationCopyOffset(grid,1),[60,0,0]);
  assert.deepEqual(narrationCopyOffset(grid,2),[90,0,0]);
  assert.deepEqual(narrationCopyOffset(grid,3),[0,-40,0]);
  assert.deepEqual(narrationCopyOffset(grid,10),[90,-80,0]);
  assert.deepEqual(narrationCopyOffset({offset:[10,0,0]},3),[30,0,0]);
});


test('copy source membership and working rotation are frozen at its creation boundary',()=>{
  const parent=new THREE.Group(), geometry=new THREE.BoxGeometry(1,1,1), material=new THREE.MeshBasicMaterial();
  const source=new THREE.Mesh(geometry,material), late=new THREE.Mesh(geometry,material);
  source.position.set(1,0,0);
  source.userData={partKey:'source',cellVi:0,seat:source.position.clone()};
  late.userData={partKey:'late',cellVi:0,seat:late.position.clone()};
  parent.add(source,late);
  setModel('registry',new Map([
    ['source',{meshes:[source],members:new Set([0]),vi:0}],
    ['late',{meshes:[late],members:new Set([0]),vi:0}]
  ]));
  setModel('BUILD',null);setModel('VIEW_BUILD',null);setMatrix('MAT',null);
  const q:[number,number,number,number]=[0,0,Math.SQRT1_2,Math.SQRT1_2];
  const state={visible:['source'],pose:{source:[10,0,0]},rotation:{source:q},rotationPivot:{source:[0,0,0]}};
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'teach',group:'Prepare',start:state,finish:state},
    {id:'remaining',group:'Prepare',start:state,finish:state},
    {id:'grow',group:'Prepare',start:state,finish:state}
  ]});
  setSequence('SEQ',seq);nextSeqRev();
  const created=storedCopies(seq,'set|unit',3,[5,0,0]);
  const stage=must(seq.stageTimelines?.[created.stageId],'owning stage');
  stage.segments[1]!.sets=[{id:'unit',name:'3x Prepared unit',members:['source']}];
  stage.segments[2]!.sets=[{id:'unit',name:'Larger unit',members:['source','late']}];
  hydrateTimelineRuntime(seq);
  assert.deepEqual(syncNarrationDuplicateRegistry(seq),{patterns:1,meshes:3,errors:[]});
  const entry=must(MODEL_STATE.registry.get(narrationDuplicateTarget(created.pattern.id)),'copy entry');
  assert.deepEqual(entry.narrationSourceKeys,['source'],'later set growth cannot enter an earlier copy');
  assert.ok(entry.meshes.every(m=>Math.abs(m.position.y-1)<1e-9));
  assert.ok(entry.meshes[0]!.position.distanceTo(new THREE.Vector3(15,1,0))<1e-9,'source working pose composes before layout');
  assert.ok(entry.meshes.every(m=>m.quaternion.angleTo(new THREE.Quaternion(...q))<1e-7));
  syncNarrationDuplicateRegistry(null);
});

test('an imported narration source can produce ordinary copies without becoming build inventory',()=>{
  const key='occ|occ_narr_alignment_occ_123',parent=new THREE.Group(),geometry=new THREE.BoxGeometry(2,2,2),material=new THREE.MeshBasicMaterial();
  const source=new THREE.Mesh(geometry,material);source.userData={partKey:key,cellVi:0,seat:source.position.clone()};parent.add(source);
  setModel('registry',new Map([[key,{meshes:[source],members:new Set([0]),vi:0,narrationOnly:true,sceneAsset:{descriptor:'alignment'},name:'Alignment tool'}]]));
  setModel('BUILD',null);setModel('VIEW_BUILD',null);setMatrix('MAT',null);
  const state={visible:[key],pose:{},rotation:{},rotationPivot:{}};
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[{id:'tool',group:'Align',start:state,finish:state},{id:'compare',group:'Align',start:state,finish:state}]});
  setSequence('SEQ',seq);nextSeqRev();
  const created=storedCopies(seq,key,2,[5,0,0]);
  hydrateTimelineRuntime(seq);
  assert.deepEqual(syncNarrationDuplicateRegistry(seq),{patterns:1,meshes:2,errors:[]});
  const entry=must(MODEL_STATE.registry.get(narrationDuplicateTarget(created.pattern.id)),'source copy');
  assert.equal(entry.narrationOnly,true);assert.deepEqual(entry.narrationSourceKeys,[key]);
  assert.ok(entry.meshes.every(mesh=>mesh.geometry===geometry));
  assert.deepEqual(entry.meshes.map(mesh=>mesh.position.x),[5,10]);
  syncNarrationDuplicateRegistry(null);assert.equal(MODEL_STATE.registry.get(key)?.meshes[0],source);
});

test('a narration copy keeps the finish of the part it copies when the look is applied',async()=>{
  const {writeBucketValues}=await import('./appearance.js');
  const parent=new THREE.Group(), material=new THREE.MeshStandardMaterial({color:0xc6c6c6}), geometry=new THREE.BoxGeometry(2,2,2);
  const source=new THREE.Mesh(geometry,material);
  source.userData={partKey:'upright',cellVi:0,seat:source.position.clone()};
  parent.add(source);
  setModel('registry', new Map([['upright',{meshes:[source],name:'Upright',members:new Set([0]),vi:0}]]));
  const bucket={sig:'n:black', def:{color:[0.78,0.78,0.78],metal:1,rough:0.6,opacity:1}, cur:{color:[0.0127,0.0127,0.0127],metal:1,rough:0.6,opacity:1}, mats:[material], parts:new Map(), keys:new Set(['upright']), label:'', legacySigs:new Set(), sourceSigs:new Set(), materialNames:new Map()};
  setModel('matBuckets', [bucket] as unknown as typeof MODEL_STATE.matBuckets);
  writeBucketValues(bucket as never,material);
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'drill',group:'Drill',start:{visible:['upright'],pose:{}},finish:{visible:['upright'],pose:{}}},
    {id:'remaining',group:'Drill',start:{visible:['upright'],pose:{}},finish:{visible:['upright'],pose:{}}}
  ]});
  setSequence('SEQ', seq);
  const created=storedCopies(seq,'upright',2,[0,25,0]);
  hydrateTimelineRuntime(seq);
  syncNarrationDuplicateRegistry(seq);
  const copies=must(MODEL_STATE.registry.get(narrationDuplicateTarget(created.pattern.id)),'the copies entry').meshes;
  const hex=(m:{material:unknown}):string=>(m.material as {color:{getHexString():string}}).color.getHexString();
  assert.equal(copies.length,2);
  assert.ok(copies.every(m=>hex(m)===material.color.getHexString()),'each copy shows the finish its part shows when it is made');
  // A look applied later reaches the copies through the part's bucket.
  bucket.cur.color=[0.2,0.3,0.4];
  bucket.mats.forEach(m=>writeBucketValues(bucket as never,m));
  assert.ok(copies.every(m=>hex(m)===material.color.getHexString()),'a later look reaches the copies as it reaches the part');
  syncNarrationDuplicateRegistry(null);
  assert.deepEqual(bucket.mats,[material],'removed copies leave the bucket');
  setModel('matBuckets', []);
});

test('a narration copy of a material in two buckets ends on the finish its part shows',async()=>{
  const {writeBucketValues}=await import('./appearance.js');
  const material=new THREE.MeshStandardMaterial(), source=new THREE.Mesh(new THREE.BoxGeometry(2,2,2),material);
  source.userData={partKey:'upright',cellVi:0,seat:source.position.clone()};
  new THREE.Group().add(source);
  setModel('registry', new Map([['upright',{meshes:[source],name:'Upright',members:new Set([0]),vi:0}]]));
  const bucket=(sig:string,color:number[])=>({sig, def:{color,metal:0,rough:0.5,opacity:1}, cur:{color,metal:0,rough:0.5,opacity:1}, mats:[material], parts:new Map(), keys:new Set(['upright']), label:'', legacySigs:new Set(), sourceSigs:new Set(), materialNames:new Map()});
  const buckets=[bucket('n:blue',[0.1,0.1,0.8]),bucket('n:red',[0.8,0.1,0.1])];
  setModel('matBuckets', buckets as unknown as typeof MODEL_STATE.matBuckets);
  buckets.forEach(b=>b.mats.forEach(m=>writeBucketValues(b as never,m)));   // applyMaterials' order: the last bucket wins
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'drill',group:'Drill',start:{visible:['upright'],pose:{}},finish:{visible:['upright'],pose:{}}},
    {id:'remaining',group:'Drill',start:{visible:['upright'],pose:{}},finish:{visible:['upright'],pose:{}}}
  ]});
  setSequence('SEQ', seq);
  const created=storedCopies(seq,'upright',1,[0,25,0]);
  hydrateTimelineRuntime(seq);
  syncNarrationDuplicateRegistry(seq);
  const [copy]=must(MODEL_STATE.registry.get(narrationDuplicateTarget(created.pattern.id)),'the copies entry').meshes;
  const hex=(m:{material:unknown}):string=>(m.material as {color:{getHexString():string}}).color.getHexString();
  assert.equal(hex(must(copy,'the copy')),material.color.getHexString(),'the copy shows the red its part shows');
  assert.ok(buckets.every(b=>b.mats.length===2),'and belongs to both of its part\'s buckets');
  syncNarrationDuplicateRegistry(null);
  assert.ok(buckets.every(b=>b.mats.length===1),'removing the copy leaves both');
  setModel('matBuckets', []);
});

test('a narration copy keeps its part\'s authored appearance slot when the scene is bucketed again',async()=>{
  const {writeBucketValues}=await import('./appearance.js');
  const {collectMaterials}=await import('./materials.js');
  // A part can come as one mesh per Fusion appearance. This upright's bead-blasted faces are bound, for its geometry
  // only, to the black anodized finish, while the dataset binds the appearance name elsewhere.
  ST.pivot=new THREE.Group();
  const parent=new THREE.Group(); ST.pivot.add(parent);
  const satin=new THREE.MeshStandardMaterial({name:'Aluminum - Satin'}), blasted=new THREE.MeshStandardMaterial({name:'Aluminum - Bead Blasted'});
  const geometry=new THREE.BoxGeometry(2,2,2);
  const sources=[satin,blasted].map((material,index)=>{
    const mesh=new THREE.Mesh(geometry,material);
    mesh.userData={partKey:'occ|upright',cellVi:0,geometryMeshIndex:index,seat:mesh.position.clone()};
    parent.add(mesh);
    return mesh;
  });
  setModel('registry', new Map([['occ|upright',{meshes:sources,geomId:'geo_upright',name:'Upright',members:new Set([0]),vi:0}]]));
  setModel('MATERIAL_BINDINGS', {'n:aluminum-bead-blasted':'n:aluminum-bead-blasted-2'});
  setAuthored('AUTHORED', {v:1,_rev:0,steps:{},groups:{},geometryRoles:{},geometryMeta:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0,
    geometryAppearances:{geo_upright:{slots:{'n:aluminum-bead-blasted':'n:black-anodized'}}}});
  const finishes:Record<string,number[]>={'n:aluminum-satin':[0.6,0.6,0.6],'n:black-anodized':[0.0127,0.0127,0.0127],'n:aluminum-bead-blasted-2':[0.57,0.57,0.57]};
  // The look as boot writes it (core/boot.ts collectMaterials, then applyMaterials).
  const look=()=>{
    collectMaterials();
    MODEL_STATE.matBuckets.forEach(bucket=>{ bucket.cur={...bucket.cur,color:must(finishes[bucket.sig],'a finish for '+bucket.sig)}; bucket.mats.forEach(m=>writeBucketValues(bucket,m)); });
  };
  look();
  const seq=migrateSequenceToStageTimelines({groups:[],roleGroup:{},steps:[
    {id:'drill',group:'Drill',start:{visible:['occ|upright'],pose:{}},finish:{visible:['occ|upright'],pose:{}}},
    {id:'remaining',group:'Drill',start:{visible:['occ|upright'],pose:{}},finish:{visible:['occ|upright'],pose:{}}}
  ]});
  setSequence('SEQ', seq);
  const created=storedCopies(seq,'occ|upright',3,[0,25,0]);
  hydrateTimelineRuntime(seq);
  syncNarrationDuplicateRegistry(seq);
  const copies=must(MODEL_STATE.registry.get(narrationDuplicateTarget(created.pattern.id)),'the copies entry').meshes;
  assert.equal(copies.length,6,'three copies of both appearance meshes');
  // A material minted later (a generated frame part, core/frame-scene.ts) buckets the whole scene again, copies included.
  look();
  const hex=(m:{material:unknown}):string=>(m.material as {color:{getHexString():string}}).color.getHexString();
  const bucketOf=(m:{material:unknown})=>MODEL_STATE.matBuckets.filter(b=>b.mats.includes(m.material as never)).map(b=>b.sig);
  copies.forEach(copy=>{
    const source=must(sources[Number(copy.userData.geometryMeshIndex)],'the source mesh');
    assert.deepEqual(bucketOf(copy),bucketOf(source),'the copy is bucketed with its part');
    assert.equal(hex(copy),hex(source),'and shows the finish its part shows');
  });
  assert.ok(copies.filter(copy=>copy.userData.geometryMeshIndex===1).every(copy=>hex(copy)===new THREE.Color(0.0127,0.0127,0.0127).getHexString()),'the black anodized slot, not the dataset binding');
  syncNarrationDuplicateRegistry(null);
  setModel('matBuckets', []);
  setModel('MATERIAL_BINDINGS', {});
});

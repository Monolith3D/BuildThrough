// Headless tests for build membership helpers in core/sequence.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location = ({ search:'?builder=1', pathname:'/builder.html' }) as unknown as Location;

const { SEQUENCE_STATE, setSequence } = await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { partialBuild } = await import('./state-doubles.support.ts');
type Mesh = import('three').Mesh;
const { activeBuild, applyBuildVisibility, inBuild, meshInBuild, playbackVariant, stepAdmissionAffectsVariant, stepAffectsVariant, stepAppliesToBuild, stepInvolved, stepMotionInvolved, variantInBuild } = await import('./sequence.js');
const { stepAdmissionInput } = await import('./step-admission.js');
const { validateStageTimelineSequence } = await import('./stage-timeline.js');

// Mesh stand-ins: build membership reads only `visible` and `userData`.
const mesh0={visible:true, userData:{cellVi:0}} as unknown as Mesh;
const m1={visible:true, userData:{cellVi:1}} as unknown as Mesh;
const narrationMesh={visible:true,userData:{cellVi:1,narrationSourceKey:'shared'}} as unknown as Mesh;
test('build membership of stacked variant cells', () => {
  setModel('registry', new Map([
    ['shared', {members:new Set([0,1]), meshes:[mesh0,m1]}],
    ['tmpdup|pair', {members:new Set([1]),meshes:[narrationMesh],narrationOnly:true,narrationStageId:'stage-a',narrationSourceKeys:['shared']}]
  ]));
  setModel('BUILD', partialBuild({variants:new Set([1])}));

  assert.ok(inBuild('shared') === true, 'shared entry remains in build when any selected variant owns it');
  assert.ok(variantInBuild('shared', 0) === false, 'unselected variant cell is outside the active build');
  assert.ok(variantInBuild('shared', 1) === true, 'selected variant cell is inside the active build');
  assert.ok(meshInBuild('shared', mesh0) === false, 'mesh from unselected cell is outside the active build');
  assert.ok(meshInBuild('shared', m1) === true, 'mesh from selected cell is inside the active build');

  applyBuildVisibility();
  assert.ok(mesh0.visible === false, 'applyBuildVisibility hides unselected stacked variant mesh');
  assert.ok(m1.visible === true, 'applyBuildVisibility keeps selected stacked variant mesh');
  assert.ok(narrationMesh.visible === false, 'build-only surfaces never expose stage-local narration duplicates');
});

test('the Builder View As build', () => {
  setModel('BUILD', null);
  setModel('VIEW_BUILD', partialBuild({variants:new Set([1]),keep:new Set(['shared']),config:{platform:'flying'}}));
  assert.ok(activeBuild()===MODEL_STATE.VIEW_BUILD,'the read-only Builder view filter becomes the active visual build without narrowing authoring');
  assert.ok(MODEL_STATE.BUILD===null,'View As leaves the durable authoring build guard in full-superset mode');
  assert.ok(variantInBuild('shared',0)===false,'View As filters an unselected mesh cell even when the occurrence key is shared');
  assert.ok(variantInBuild('shared',1)===true,'View As keeps the selected mesh cell for a shared occurrence');
  setModel('variants', [{vi:0,label:'0'},{vi:1,label:'1'}]);
  setModel('VIEW_BUILD', partialBuild({variants:new Set(),keep:new Set(['shared']),config:{platform:'flying'}}));
  assert.ok(playbackVariant()===0,'an occurrence-native View As build without variant rows uses the same first runtime cell as Builder');
  assert.ok(meshInBuild('tmpdup|pair',narrationMesh)===false,'a narration duplicate mesh from another configured cell stays hidden when View As has no variant rows');
  narrationMesh.userData.cellVi=0;
  assert.ok(meshInBuild('tmpdup|pair',narrationMesh)===true,'a narration duplicate mesh from the configured fallback cell remains eligible');
  narrationMesh.userData.cellVi=1;
  setModel('VIEW_BUILD', partialBuild({variants:new Set([1]),keep:new Set(['shared']),config:{platform:'flying'}}));
  setModel('BUILD', partialBuild({variants:new Set([0]),keep:new Set(['shared']),config:{platform:'fixed'}}));
  assert.ok(activeBuild()===MODEL_STATE.VIEW_BUILD,'an explicit Builder View As selection takes precedence over the background authoring build');
  setModel('BUILD', null);
  setModel('VIEW_BUILD', null);
  assert.ok(activeBuild()===null&&variantInBuild('shared',0)===true,'disabling View As restores the full Builder superset');
});

test('the occurrence keep set', () => {
  setModel('BUILD', partialBuild({variants:new Set([0,1]), keep:new Set(['shared'])}));
  assert.ok(variantInBuild('shared', 0) === true, 'occurrence keep set includes a selected imported body');
  assert.ok(variantInBuild('missing', 0) === false, 'occurrence keep set overrides project-wide legacy variants');
});

test('static preparation, stage reviews and scoped operations', () => {
  setModel('registry', new Map([
    ['duct', {geomId:'geo_duct',members:new Set([1]),meshes:[]}]
  ]));
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct'])}));
  setSequence('SEQ', {steps:[],groups:[],roleGroup:{}});
  const staticHighlight={
    start:{visible:['duct'],pose:{}},
    finish:{visible:['duct'],pose:{}},
    faceHighlights:[{target:'duct',geometry:'geo_duct',faces:[12],color:'#ff0000'}]
  };
  loadedSeq().steps=[staticHighlight];
  assert.ok(stepMotionInvolved(staticHighlight,1).length===0,'static face preparation has no motion or part callout');
  assert.ok(JSON.stringify(stepInvolved(staticHighlight,1))===JSON.stringify(['duct']),'static face preparation remains an applicable Builder step');
  assert.ok(stepAffectsVariant(staticHighlight,1)===true,'static face preparation participates in Builder navigation and camera fitting');
  assert.ok(stepInvolved(staticHighlight,0).length===0,'static face preparation is skipped by unrelated variants');

  const staticReview: Parameters<typeof stepAffectsVariant>[0]={
    isStageThumbnail:true,
    start:{visible:['duct'],pose:{}},
    finish:{visible:['duct'],pose:{}}
  };
  loadedSeq().steps=[staticHighlight,staticReview];
  assert.ok(stepInvolved(staticReview,1).length===0,'a static stage review does not invent motion involvement');
  // Being the stage cover is a presentation role, so it never admits a step:
  // this one shows a part the step before it
  // already prepared and does no work of its own.
  assert.ok(stepAffectsVariant(staticReview,1)===false,'a stage cover with no movement or highlight of its own is locked out even where its visible geometry is in the build');
  staticReview.faceHighlights=[{target:'duct',geometry:'geo_duct',faces:[12],color:'#ff0000'}];
  setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);   // the involvement cache is keyed on the revision
  assert.ok(stepAffectsVariant(staticReview,1)===true,'the same cover plays as soon as it has a highlight to show, so the lockout is the missing work and not the cover flag');
  delete staticReview.faceHighlights;
  setSequence('seqRev', (SEQUENCE_STATE.seqRev||0)+1);
  setModel('BUILD', partialBuild({variants:new Set([0]),keep:new Set()}));
  assert.ok(stepAffectsVariant(staticReview,0)===false,'a static stage review is omitted when none of its visible geometry belongs to the configured build');

  const panelPreparation={
    ...staticHighlight,
    when:{options:{field_001:'opt_001',field_002:'opt_001'}}
  };
  loadedSeq().steps=[panelPreparation];
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct']),config:{field_001:'opt_001',field_002:'opt_001'}}));
  assert.ok(stepAppliesToBuild(panelPreparation)===true,'legacy step-level build availability no longer gates the step');
  assert.ok(JSON.stringify(stepInvolved(panelPreparation,1))===JSON.stringify(['duct']),'step involvement comes from its content rather than build-availability authoring');
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct']),config:{field_001:'opt_001',field_002:'opt_002'}}));
  assert.ok(stepAppliesToBuild(panelPreparation)===true,'legacy step-level option gates cannot veto configured occurrence content');
  assert.ok(JSON.stringify(stepInvolved(panelPreparation,1))===JSON.stringify(['duct']),'configured Builder navigation derives applicability from surviving occurrence content');
  assert.ok(stepAffectsVariant(panelPreparation,1)===true,'configured Builder camera fitting derives applicability from surviving occurrence content');
  const scopedPreparation={
    start:{visible:['duct'],pose:{}},
    finish:{visible:['duct'],pose:{}},
    scopedOperations:[{
      id:'panel-holes',
      targets:['duct'],
      when:{configs:[{field_001:'opt_001',field_002:'opt_001'}]},
      faceHighlights:[{target:'duct',geometry:'geo_duct',faces:[12],color:'#ff0000'}]
    }]
  };
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct']),config:{field_001:'opt_001',field_002:'opt_001'}}));
  assert.ok(stepAppliesToBuild(scopedPreparation)===true,'a coherent step applies when one nested occurrence operation matches');
  assert.ok(JSON.stringify(stepInvolved(scopedPreparation,1))===JSON.stringify(['duct']),'matching nested highlights keep the coherent step in Builder navigation');
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct']),config:{field_001:'opt_002',field_002:'opt_003'}}));
  assert.ok(stepAppliesToBuild(scopedPreparation)===true,'nested operation scope does not gate the public step');
  assert.ok(stepInvolved(scopedPreparation,1).length===0,'a static step is omitted when neither motion nor an operation matches');
  const movingScopedPreparation={
    ...scopedPreparation,
    start:{visible:['duct'],pose:{duct:[0,0,0]}},
    finish:{visible:['duct'],pose:{duct:[5,0,0]}}
  };
  assert.ok(JSON.stringify(stepInvolved(movingScopedPreparation,1))===JSON.stringify(['duct']),'motion keeps a step visible when its nested operation targets another build');
  const instructionOnlyOperation={
    start:{visible:['duct'],pose:{}},
    finish:{visible:['duct'],pose:{}},
    scopedOperations:[{
      id:'apply-adhesive',
      targets:['duct'],
      when:{configs:[{field_001:'opt_002',field_002:'opt_003'}]}
    }]
  };
  assert.ok(JSON.stringify(stepInvolved(instructionOnlyOperation,1))===JSON.stringify(['duct']),'a matching custom operation keeps a static step visible without requiring face highlights');
  const shim={geomId:'geo_shim',members:new Set([1]),meshes:[]};
  MODEL_STATE.registry.set('shim',shim);
  setSequence('SEQ', {steps:[],groups:[{id:'panel-stack',name:'Panel stack'}],roleGroup:{duct:'panel-stack',shim:'panel-stack'}});
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct','shim']),config:{field_001:'opt_002',field_002:'opt_003'}}));
  const groupedInstructionOperation={
    start:{visible:['duct','shim'],pose:{}},
    finish:{visible:['duct','shim'],pose:{}},
    scopedOperations:[{id:'route-contact',targets:['panel-stack']}]
  };
  assert.ok(JSON.stringify(stepInvolved(groupedInstructionOperation,1))===JSON.stringify(['duct','shim']),'a functional group operation expands to its configured occurrence members');
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct'])}));
  assert.ok(stepAppliesToBuild(panelPreparation)===true,'a legacy build without a resolved option configuration remains content-filtered');
  setModel('BUILD', null);
  assert.ok(stepAppliesToBuild(panelPreparation)===true,'full-superset Builder authoring keeps the step editable');
});

test('a stage that names its builds plays in those builds only, with the parts both of them have', () => {
  const span={visibility:{reveal:[],hide:[]},tracks:[{id:'t',target:'occ|rail',channel:'translation' as const,startMs:0,durationMs:500,from:[0,0,20],to:[0,0,0]}]};
  const stage=(id: string,covers?: Record<string,string>[])=>({version:1,id,label:'Rails',initial:{visible:['occ|rail'],pose:{},rotation:{},rotationPivot:{}},...(covers?{covers}:{}),
    segments:[{kind:'step',stepKey:'k_'+id,durationMs:500,...span,tracks:span.tracks.map(t=>({...t,id:'t_'+id}))}]});
  const steps=['printed','sheet','both'].map(id=>({key:'k_'+id,id:'k_'+id,title:id,stageId:id,group:'Rails'}));
  setModel('registry', new Map([['occ|rail',{members:new Set([0]),meshes:[]}]]));
  setSequence('SEQ', {timelineVersion:1,steps,groups:[],roleGroup:{},stageOrder:['printed','sheet','both'],
    stageTimelines:{printed:stage('printed',[{material:'P'}]),sheet:stage('sheet',[{material:'S',size:'2'},{material:'S',size:'3'}]),both:stage('both')}} as unknown as NonNullable<typeof SEQUENCE_STATE.SEQ>);
  const plays=(config: Record<string,string>)=>{
    setModel('BUILD', partialBuild({variants:new Set([0]),config}));
    setSequence('seqRev',(SEQUENCE_STATE.seqRev||0)+1);
    const seq=loadedSeq();
    const live=seq.steps.filter(s=>stepAffectsVariant(s,0)).map(s=>s.stageId);
    assert.deepEqual(seq.steps.filter(s=>stepAdmissionAffectsVariant(stepAdmissionInput(seq,s),0)).map(s=>s.stageId), live, 'a stage left out of a bundle answers the same');
    return live;
  };
  assert.deepEqual(plays({material:'P',size:'2'}),['printed','both']);
  assert.deepEqual(plays({material:'S',size:'3'}),['sheet','both']);
  assert.deepEqual(plays({material:'S',size:'4'}),['both']);
});

test('two stages share a label only when no build has both', () => {
  const seq=(a?: unknown,b?: unknown)=>({timelineVersion:1,steps:[],groups:[],roleGroup:{},stageOrder:['a','b'],stageTimelines:Object.fromEntries(([['a',a],['b',b]] as [string,unknown][]).map(([id,covers])=>
    [id,{version:1,id,label:'Rails',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[],...(covers?{covers}:{})}]))});
  const said=(a?: unknown,b?: unknown)=>validateStageTimelineSequence(seq(a,b) as never).filter(e=>/label|covers/.test(e));
  assert.deepEqual(said([{material:'P'}],[{material:'S'}]),[]);
  assert.match(said().join(),/label must be unique in every build/);
  assert.match(said([{material:'P'}]).join(),/label must be unique in every build/);
  assert.match(said([{material:'P'}],[{size:'2'}]).join(),/label must be unique in every build/);
  assert.match(said([{material:'P'}],[]).join(),/covers must be a non-empty list/);
});

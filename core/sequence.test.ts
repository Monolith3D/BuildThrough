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
const { activeBuild, applyBuildVisibility, inBuild, meshInBuild, playbackVariant, stepAffectsVariant, stepInvolved, stepMarksFaces, stepMotionInvolved, variantInBuild } = await import('./sequence.js');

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

  const scopedPreparation={
    start:{visible:['duct'],pose:{}},
    finish:{visible:['duct'],pose:{}},
    scopedOperations:[{
      id:'panel-holes',
      targets:['duct'],
      faceHighlights:[{target:'duct',geometry:'geo_duct',faces:[12],color:'#ff0000'}]
    }]
  };
  loadedSeq().steps=[scopedPreparation];
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct'])}));
  assert.deepEqual(stepInvolved(scopedPreparation,1),['duct'],'marked faces keep a static step where their part is in the build');
  assert.equal(stepMarksFaces(scopedPreparation),true,'the marks show with their part');
  MODEL_STATE.registry.set('shim',{geomId:'geo_shim',members:new Set([1]),meshes:[]});
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['shim'])}));
  assert.deepEqual(stepInvolved(scopedPreparation,1),[],'a static step is omitted in a build without its marked part');
  assert.equal(stepMarksFaces(scopedPreparation),false,'and it marks nothing there');
  const movingScopedPreparation={
    ...scopedPreparation,
    start:{visible:['duct','shim'],pose:{shim:[0,0,0]}},
    finish:{visible:['duct','shim'],pose:{shim:[5,0,0]}}
  };
  assert.deepEqual(stepInvolved(movingScopedPreparation,1),['shim'],'motion keeps a step whose marked part is not in the build');
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct'])}));
  const instructionOnlyOperation={
    start:{visible:['duct'],pose:{}},
    finish:{visible:['duct'],pose:{}},
    scopedOperations:[{
      id:'apply-adhesive',
      targets:['duct']
    }]
  };
  assert.ok(JSON.stringify(stepInvolved(instructionOnlyOperation,1))===JSON.stringify(['duct']),'stationary work keeps its step without marking a face');
  setSequence('SEQ', {steps:[],groups:[{id:'panel-stack',name:'Panel stack'}],roleGroup:{duct:'panel-stack',shim:'panel-stack'}});
  setModel('BUILD', partialBuild({variants:new Set([1]),keep:new Set(['duct','shim'])}));
  const groupedInstructionOperation={
    start:{visible:['duct','shim'],pose:{}},
    finish:{visible:['duct','shim'],pose:{}},
    scopedOperations:[{id:'route-contact',targets:['panel-stack']}]
  };
  assert.ok(JSON.stringify(stepInvolved(groupedInstructionOperation,1))===JSON.stringify(['duct','shim']),'a functional group operation expands to its configured occurrence members');
  setModel('BUILD', null);
});

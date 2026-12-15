// The composition contract: the address grammar, and which projects may be composed at all.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPOSITION_RULES_SCHEMA_VERSION, MEMBER_LIMIT, clearProjectCompositionRules, compositionFallback,
  extractMatrixCompositionRules, formatMemberCodes, formatMemberIds, isComposedSegment, parseMemberCodes, parseMemberIds,
  projectCompositionRules, qualifyId, resolveComposition, resolvePhysicalBuild,
  setProjectCompositionRules, splitQualifiedId, validateCompositionRulesDocument
} from './composition.js';
import { buildDatasets, validateDatasetRegistry } from './datasets.js';
import { datasetRow } from './state-doubles.support.ts';
import { at, must } from './checked.js';
import type { DatasetRow } from './datasets.js';
import type { CompositionInteractionRule, CompositionMemberInput, CompositionResult, CompositionRulesDocument } from './composition.js';
// A refusal names the member it refused. The test knows which calls refuse.
const refused=(result: CompositionResult)=>{ if(!('member' in result)) throw new Error('expected a refusal'); return result; };

// ── the project segment ──────────────────────────────────────────────────────
// A SINGLE PROJECT IS THE LIST OF ONE, and comes back as the very string that went in. Every address
// in the wild takes this path, so it is the first thing asserted and the last thing that may change.
test('the project segment', () => {
  assert.deepEqual(parseMemberIds('alpha'),['alpha']);
  assert.deepEqual(parseMemberIds('beta-module'),['beta-module']);
  assert.deepEqual(parseMemberIds('sample-project'),['sample-project']);
  assert.equal(formatMemberIds(['alpha']),'alpha');
  assert.equal(isComposedSegment('alpha'),false);

  assert.deepEqual(parseMemberIds('alpha+stand'),['alpha','stand']);
  assert.equal(formatMemberIds(['alpha','stand']),'alpha+stand');
  assert.equal(isComposedSegment('alpha+stand'),true);
  // Order is meaningful - the manual's owner is first - so these are two different compositions.
  assert.notDeepEqual(parseMemberIds('alpha+stand'),parseMemberIds('stand+alpha'));

  assert.equal(parseMemberIds(''),null,'an empty segment is not a place');
  assert.equal(parseMemberIds('alpha+'),null,'a trailing join leaves an empty member');
  assert.equal(parseMemberIds('alpha+alpha'),null,'a project cannot be composed with itself');
  assert.equal(parseMemberIds('Alpha+stand'),null,'a project id is lower-case');
  assert.equal(parseMemberIds(new Array(MEMBER_LIMIT+1).fill(0).map((_,i)=>'p'+i).join('+')),null,
    'more members than a reader can hold in their head is not an address');
  assert.deepEqual(must(parseMemberIds(new Array(MEMBER_LIMIT).fill(0).map((_,i)=>'p'+i).join('+')),'the member list').length,MEMBER_LIMIT);
});

// ── the code segment ─────────────────────────────────────────────────────────
// Positional: same order, same count. A count that disagrees with the project segment is refused
// outright rather than half-read, because half a composition is not a build.
test('the code segment', () => {
  assert.deepEqual(parseMemberCodes('M-FI-2-9-0-P-S-FT-FT-Y-Y',1),['M-FI-2-9-0-P-S-FT-FT-Y-Y']);
  assert.deepEqual(parseMemberCodes('M-FI-2+A-B',2),['M-FI-2','A-B']);
  assert.equal(parseMemberCodes('M-FI-2+A-B',1),null,'two codes for one project is not an address');
  assert.equal(parseMemberCodes('M-FI-2',2),null,'one code for two projects is not an address');
  assert.equal(parseMemberCodes('M-FI-2+',2),null,'an empty code is not a default');
  assert.equal(formatMemberCodes(['M-FI-2','A-B']),'M-FI-2+A-B');
});

// ── namespaced identifiers ───────────────────────────────────────────────────
// The OWNER keeps its identifiers bare: its authored documents - sequence steps, geometry roles - hold
// those very keys, so qualifying them would put a rename between the manual and the parts it names.
test('namespaced identifiers', () => {
  assert.equal(qualifyId('alpha','occ|x_rail','alpha'),'occ|x_rail');
  assert.equal(qualifyId('stand','occ|x_rail','alpha'),'stand::occ|x_rail');
  assert.deepEqual(splitQualifiedId('occ|x_rail','alpha'),{project:'alpha',id:'occ|x_rail'});
  assert.deepEqual(splitQualifiedId('stand::occ|x_rail','alpha'),{project:'stand',id:'occ|x_rail'});
  // Two projects may hold the same occurrence id and must never become the same string.
  assert.notEqual(qualifyId('stand','occ|x_rail','alpha'),qualifyId('alpha','occ|x_rail','alpha'));
});

// ── resolution ───────────────────────────────────────────────────────────────
test('resolution', () => {
  const base: import('./state-doubles.support.ts').DeepPartial<DatasetRow>={
    projectLabel:'X', label:'X', instanced:true, derived:{},
    seq:'x', manifest:'', base:'', lib:'', appearances:'', derivedDir:''
  };
  // Registry rows carrying the fields composition reads.
  const datasets: Record<string,DatasetRow>={
    alpha:datasetRow({...base,id:'alpha',project:'alpha',compose:{mounts:['example.frame-seat@1']}}),
    stand:datasetRow({...base,id:'stand',project:'stand',compose:{provides:['example.frame-seat@1']}}),
    sheets:datasetRow({...base,id:'sheets',project:'sheets'}),
    other:datasetRow({...base,id:'other',project:'other',compose:{provides:['example.frame-seat@1']}})
  };

  // A single project is never asked to declare a composition: this is the path every shipped address
  // takes, and it must not depend on a registry field no shipped row carries.
  const alone=resolveComposition(['sheets'],datasets);
  assert.equal(alone.refusal,undefined);
  assert.equal(alone.composition.owner,'sheets');
  assert.equal(alone.composition.id,'sheets');
  assert.equal(alone.composition.members.length,1);
  assert.equal(at(alone.composition.members,0).role,'owner');

  const pair=resolveComposition(['alpha','stand'],datasets);
  assert.equal(pair.refusal,undefined);
  assert.equal(pair.composition.id,'alpha+stand');
  assert.equal(pair.composition.owner,'alpha','the first member owns the manual');
  assert.deepEqual(pair.composition.members.map(m=>m.role),['owner','contributor']);
  // Hosting and ownership are independent: the owner is the one MOUNTING here.
  assert.deepEqual(at(pair.composition.members,0).mounts,['example.frame-seat@1']);
  assert.deepEqual(at(pair.composition.members,1).provides,['example.frame-seat@1']);

  assert.equal(resolveComposition(['alpha','sheets'],datasets).refusal,'cannot be composed with other projects');
  assert.equal(refused(resolveComposition(['alpha','sheets'],datasets)).member,'sheets');
  assert.match(must(resolveComposition(['alpha','alpha'],datasets).refusal,'the refusal'),/named twice/);
  assert.match(must(resolveComposition(['alpha','nope'],datasets).refusal,'the refusal'),/not a project in this build/);
  // Nothing provides what alpha mounts.
  assert.match(must(resolveComposition(['alpha','alpha2'],{...datasets,alpha2:{...must(datasets['alpha'],'the alpha row'),id:'alpha2',project:'alpha2'}}).refusal,'the refusal'),
    /nothing in this selection provides/);
  // TWO PROVIDERS IS A REFUSAL, NOT A PREFERENCE: the runtime would have to guess whose seats to mount
  // on, and a guess is how a printer gets built wrong.
  assert.match(must(resolveComposition(['alpha','stand','other'],datasets).refusal,'the refusal'),/both stand and other provide/);

  // A member that is not offered to this reader is caught BEFORE any load, because a member held out of
  // the deployment is not in the bundle and a 404 on a mesh library reads as a broken project.
  const held=resolveComposition(['alpha','stand'],datasets,{available:id=>id!=='stand',reason:()=>'is not in this deployment'});
  assert.equal(refused(held).member,'stand');
  assert.equal(held.refusal,'is not in this deployment');
  // A refused composed address degrades to the owner alone - the reader still gets the manual they came
  // for - and to the home page's projects only when the owner itself is gone.
  assert.equal(compositionFallback(['alpha','stand'],{available:id=>id!=='stand'}),'alpha');
  assert.equal(compositionFallback(['alpha','stand'],{available:()=>false}),'');
});

// ── the registry fields ──────────────────────────────────────────────────────
test('the registry fields', () => {
  const row={
    project:'sample', projectLabel:'Sample', label:'Sample',
    manifest:'variants/projects/sample/manifest.json', base:'variants/projects/sample/',
    seq:'sample', instanced:true, lib:'variants/projects/sample/shared.glb',
    appearances:'variants/projects/sample/appearances.json',
    derivedDir:'variants/projects/sample/derived/', derived:{}
  };
  const registry=(id: Record<string,unknown>)=>({schemaVersion:3,datasets:{sample:{...row,...id}}});

  assert.equal(validateDatasetRegistry(registry({})),true,'a project with no compose key is every project today');
  assert.equal(validateDatasetRegistry(registry({compose:{mounts:['example.frame-seat@1']}})),true);
  assert.equal(validateDatasetRegistry(registry({compose:{}})),true,'composable, contributing nothing, needing nothing');
  assert.equal(validateDatasetRegistry(registry({compose:{provides:['example.frame-seat@1']}, generated:'frame'})),true,
    'a generated project computes its seats');

  // A project that OFFERS seats must compute where they are, or the composition resolves onto
  // nothing and fails far from here.
  assert.throws(()=>validateDatasetRegistry(registry({compose:{provides:['example.frame-seat@1']}})),
    /needs a generator/);
  assert.throws(()=>validateDatasetRegistry(registry({compose:{provides:['frame-seat']}})),/<namespace>\.<name>@<major>/);
  assert.throws(()=>validateDatasetRegistry(registry({compose:{provides:['example.frame-seat']}})),/<namespace>\.<name>@<major>/,
    'the major is not decoration: a seat convention that changes is a new capability');
  assert.throws(()=>validateDatasetRegistry(registry({compose:{provides:['example.a@1','example.a@1'],},generated:'frame'})),/repeats/);
  assert.throws(()=>validateDatasetRegistry(registry({compose:{partners:['stand']}})),/unknown fields/,
    'a capability is declared, never a partner');
  assert.throws(()=>validateDatasetRegistry(registry({compose:{mounts:'example.a@1'}})),/must be an array/);
  assert.throws(()=>validateDatasetRegistry(registry({seats:'variants/projects/sample/seats.json'})),/unknown fields: seats/,
    'no Builder code reads a seats document, so a row cannot name one');

  // The capability lists must not be a live handle into the imported registry module.
  const built=buildDatasets(registry({compose:{mounts:['example.frame-seat@1']}}));
  must(must(must(built['sample'],'the sample row').compose,'its compose').mounts,'its mounts').push('example.something@1');
  assert.deepEqual(must(must(buildDatasets(registry({compose:{mounts:['example.frame-seat@1']}}))['sample'],'the sample row').compose,'its compose').mounts,['example.frame-seat@1']);
});

test('composition rules validation and registry storage', () => {
  const valid:CompositionRulesDocument={
    schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
    project:'mod-a',
    requires:[{project:'host',config:{kind:['A']},dimensions:{build_x:{equals:300}}}],
    unsupported:[{id:'preview-only',sourceWhen:{shell:['M']},reason:'draft shell preview is unverified'}],
    referenceOccurrences:['ctx_beam'],
    partCompatibility:{'Insert A':'Insert A long'},
    interactions:[{
      id:'replace-stock',
      sourceProject:'mod-a',
      action:'replace',
      target:{project:'host',occurrenceId:'stock_1'},
      replacementOccurrences:['swap_1']
    }]
  };
  assert.deepEqual(validateCompositionRulesDocument(valid),[]);
  assert.ok(validateCompositionRulesDocument({...valid,schemaVersion:99}).some(p=>p.includes('unsupported schemaVersion')));
  assert.ok(validateCompositionRulesDocument({...valid,interactions:[
    {id:'dup',sourceProject:'mod-a',action:'remove',target:{project:'host',occurrenceId:'a'}},
    {id:'dup',sourceProject:'mod-a',action:'remove',target:{project:'host',occurrenceId:'b'}}
  ]}).some(p=>p.includes('duplicate rule id')));

  clearProjectCompositionRules();
  setProjectCompositionRules('mod-a',valid);
  assert.deepEqual(projectCompositionRules('mod-a'),valid);
  assert.throws(()=>setProjectCompositionRules('bad',{...valid,schemaVersion:2}),/refused/);
  setProjectCompositionRules('mod-a',null);
  assert.equal(projectCompositionRules('mod-a'),null);
  clearProjectCompositionRules();
});

test('resolvePhysicalBuild resolves per-occurrence add, replace, reuse, remove, modify with provenance and standalone round-trip', () => {
  const hostMember:CompositionMemberInput={
    project:'host',
    role:'owner',
    section:'Host',
    config:{kind:'A',grade:'9'},
    size:{build_x:300,build_y:300},
    manifest:{
      v:{
        parts:[
          {occId:'beam_rear',comp:'Rail Bar',componentId:'cmp_beam',path:'Frame:1+Rear:1+Bar:1'},
          {occId:'carrier_l',comp:'Carrier A',componentId:'cmp_carrier',path:'Rear left:1+Carrier A:1'},
          {occId:'stock_l',comp:'Stock Part',componentId:'cmp_stock',path:'Rear left:1+Stock Part:1'},
          {occId:'screw_host_1',comp:'Screw A',componentId:'cmp_screw_a',path:'Mount L:1+Screw A:1'},
          {occId:'screw_host_2',comp:'Screw A',componentId:'cmp_screw_a',path:'Mount R:1+Screw A:2'},
          {occId:'ref_jig',comp:'Alignment Jig',componentId:'cmp_jig',path:'Ref:1+Jig:1'},
          {occId:'legacy_cap',comp:'Legacy Cap',componentId:'cmp_cap',path:'Rear:1+Cap:1'}
        ]
      }
    },
    sequence:{
      groups:[
        {id:'grp_stock',members:['occ|stock_l']},
        {id:'grp_ref',members:['occ|ref_jig'],bomExclude:true}
      ]
    }
  };

  const standalone=resolvePhysicalBuild({owner:'host',members:[hostMember]});
  assert.equal(standalone.ok,true);
  assert.equal(standalone.activeOccurrences.length,7);
  assert.equal(standalone.purchasableOccurrences.length,6,'reference geometry excluded from purchasable occurrences');
  assert.equal(standalone.purchasableOccurrences.filter(o=>o.componentId==='cmp_screw_a').length,2,'two identical screws at different locations count twice');

  const modRules:CompositionRulesDocument={
    schemaVersion:1,
    project:'addon',
    requires:[{project:'host',config:{kind:['A'],grade:['9']},dimensions:{build_x:{equals:300},build_y:{equals:300}}}],
    unsupported:[{id:'preview-shell',sourceWhen:{shell:['M']},reason:'draft shell is unverified'}],
    referenceOccurrences:['ctx_beam'],
    interactions:[
      {
        id:'replace-stock-part',
        sourceProject:'addon',
        action:'replace',
        target:{project:'host',occurrenceId:'stock_l'},
        replacementOccurrences:['swap_l'],
        reason:'swap unit replaces stock part'
      },
      {
        id:'reuse-carrier',
        sourceProject:'addon',
        action:'reuse',
        target:{project:'host',occurrenceId:'carrier_l'},
        sourceOccurrences:['ctx_carrier_l'],
        reason:'reuses installed host carrier'
      },
      {
        id:'remove-cap',
        sourceProject:'addon',
        action:'remove',
        target:{project:'host',occurrenceId:'legacy_cap'},
        reason:'cap does not fit with swap unit'
      },
      {
        id:'modify-slide-seat',
        sourceProject:'addon',
        action:'modify',
        target:{project:'addon',occurrenceId:'slide_l'},
        placement:{delta:[12.5,0,0],frame:'host-carrier'},
        properties:{seated:true},
        reason:'align slide block to seated carrier'
      },
      {
        id:'add-label-clip',
        sourceProject:'addon',
        action:'add',
        sourceOccurrences:['wire_clip_1'],
        location:'Rear left:1+Wire clip:1',
        installationSlot:'slot:rear-left-clip',
        properties:{material:'ABS'}
      }
    ]
  };

  const addonMember:CompositionMemberInput={
    project:'addon',
    role:'contributor',
    section:'Addon',
    config:{mode:'W',shell:'P'},
    size:{build_x:300,build_y:300},
    manifest:{
      v:{
        parts:[
          {occId:'swap_l',comp:'Swap Unit',componentId:'cmp_swap',path:'Addon:1+Swap:1'},
          {occId:'slide_l',comp:'Slide Block',componentId:'cmp_slide',path:'Addon:1+Slide:1',m:[1,0,0,10, 0,1,0,20, 0,0,1,30, 0,0,0,1]},
          {occId:'ctx_carrier_l',comp:'Carrier A',componentId:'cmp_carrier',path:'Context:1+Carrier A:1'},
          {occId:'ctx_beam',comp:'Rail Bar',componentId:'cmp_beam',path:'Context:1+Bar:1'},
          {occId:'screw_b_1',comp:'Screw B',componentId:'cmp_screw_b',path:'Addon:1+Screw B:1'},
          {occId:'screw_b_2',comp:'Screw B',componentId:'cmp_screw_b',path:'Addon:1+Screw B:2'}
        ]
      }
    },
    rules:modRules
  };

  const combined=resolvePhysicalBuild({owner:'host',members:[hostMember,addonMember]});
  assert.equal(combined.ok,true);
  assert.deepEqual(combined.conflicts,[]);
  assert.deepEqual(combined.unsupported,[]);
  assert.deepEqual(combined.changes.replaced.map(o=>o.occurrenceId),['stock_l']);
  assert.deepEqual(combined.changes.replaced[0]?.replacedBy,['addon::swap_l']);
  assert.deepEqual(combined.changes.removed.map(o=>o.occurrenceId),['legacy_cap']);
  assert.deepEqual(combined.changes.reused.map(o=>o.occurrenceId),['carrier_l']);
  assert.deepEqual(combined.changes.reused[0]?.reusedBy,['addon']);
  assert.equal(combined.activeOccurrences.some(o=>o.qualifiedId==='addon::ctx_carrier_l'),false,'reused context duplicate is excluded');
  assert.equal(combined.purchasableOccurrences.filter(o=>o.componentId==='cmp_carrier').length,1,'reused carrier appears exactly once');
  assert.equal(combined.purchasableOccurrences.some(o=>o.qualifiedId==='addon::ctx_beam'),false,'reference geometry excluded from purchases');
  const modifiedSlide=must(combined.changes.modified.find(o=>o.qualifiedId==='addon::slide_l'),'modified slide');
  assert.deepEqual(modifiedSlide.placement?.delta,[12.5,0,0]);
  assert.equal(modifiedSlide.placement?.matrix?.[3],22.5);
  assert.equal(modifiedSlide.properties['seated'],true);
  assert.ok(combined.activeOccurrences.some(o=>o.qualifiedId==='addon::wire_clip_1'),'explicitly added occurrence is active');

  const unsupportedCheck=resolvePhysicalBuild({owner:'host',members:[hostMember,{...addonMember,config:{mode:'S',shell:'M'}}]});
  assert.equal(unsupportedCheck.unsupported.length,1);
  assert.equal(unsupportedCheck.unsupported[0]?.id,'preview-shell');

  const roundTrip=resolvePhysicalBuild({owner:'host',members:[hostMember]});
  assert.deepEqual(roundTrip.purchasableOccurrences.map(o=>o.qualifiedId),standalone.purchasableOccurrences.map(o=>o.qualifiedId));
});

test('resolvePhysicalBuild catches conflicts deterministically and without order dependence', () => {
  const baseHost:CompositionMemberInput={
    project:'host',
    role:'owner',
    config:{kind:'2',grade:'9'},
    size:{build_x:250,build_y:250},
    occurrences:['shared_occ','target_a','target_b','target_c']
  };
  const modA:CompositionMemberInput={
    project:'mod-a',
    role:'contributor',
    config:{},
    occurrences:['shared_occ','rep_a','slot_a'],
    dependsOn:['mod-b'],
    seat:{valid:false,reason:'frame width mismatch'},
    rules:{
      schemaVersion:1,
      project:'mod-a',
      requires:[{project:'host',config:{kind:['A']},dimensions:{build_x:{equals:300}}}],
      interactions:[
        {id:'r-ambig',sourceProject:'mod-a',action:'remove',target:{occurrenceId:'shared_occ'}},
        {id:'r-rep-a',sourceProject:'mod-a',action:'replace',target:{project:'host',occurrenceId:'target_a'},replacementOccurrences:['rep_a']},
        {id:'r-rem-b',sourceProject:'mod-a',action:'remove',target:{project:'host',occurrenceId:'target_b'}},
        {id:'r-mod-c-a',sourceProject:'mod-a',action:'modify',target:{project:'host',occurrenceId:'target_c'},placement:{delta:[1,0,0]},properties:{finish:'oxide'}},
        {id:'r-slot-a',sourceProject:'mod-a',action:'add',sourceOccurrences:['slot_a'],installationSlot:'rear-slot'}
      ]
    }
  };
  const modB:CompositionMemberInput={
    project:'mod-b',
    role:'contributor',
    config:{},
    occurrences:['rep_b','slot_b'],
    dependsOn:['mod-a'],
    rules:{
      schemaVersion:1,
      project:'mod-b',
      interactions:[
        {id:'r-rep-b',sourceProject:'mod-b',action:'replace',target:{project:'host',occurrenceId:'target_a'},replacementOccurrences:['rep_b']},
        {id:'r-reuse-b',sourceProject:'mod-b',action:'reuse',target:{project:'host',occurrenceId:'target_b'}},
        {id:'r-mod-c-b',sourceProject:'mod-b',action:'modify',target:{project:'host',occurrenceId:'target_c'},placement:{delta:[2,0,0]},properties:{finish:'nickel'}},
        {id:'r-slot-b',sourceProject:'mod-b',action:'add',sourceOccurrences:['slot_b'],installationSlot:'rear-slot'},
        {id:'r-missing',sourceProject:'mod-b',action:'remove',target:{project:'host',occurrenceId:'nonexistent'}}
      ]
    }
  };
  const extraRules:CompositionInteractionRule[]=[];
  const forward=resolvePhysicalBuild({owner:'host',members:[baseHost,modA,modB],interactions:extraRules});
  const reversed=resolvePhysicalBuild({owner:'host',members:[baseHost,modB,modA],interactions:extraRules});

  assert.equal(forward.ok,false);
  const codes=new Set(forward.conflicts.map(c=>c.code));
  for(const expected of [
    'ambiguous-target',
    'competing-replacement',
    'incompatible-actions',
    'dependency-cycle',
    'missing-prerequisite',
    'placement-conflict',
    'competing-modification',
    'duplicate-occurrence',
    'missing-target'
  ] as const){
    assert.ok(codes.has(expected),`expected conflict ${expected}, got ${[...codes].join(', ')}`);
  }
  assert.deepEqual(forward.conflicts,reversed.conflicts,'conflict detection must never depend on input order');
});

test('sourceProject alias matching, standalone preservation, extractMatrixCompositionRules, and failed-prerequisite protection', () => {
  const rules:CompositionRulesDocument={
    schemaVersion:1,
    project:'addon',
    requires:[{project:'host',config:{kind:['A']},dimensions:{build_x:{equals:300}},reason:'requires 300 mm kind A host'}],
    unsupported:[{id:'preview-opt',sourceWhen:{shell:['M']},reason:'draft layout is preview only'}],
    referenceOccurrences:['ctx_ref'],
    interactions:[
      {id:'rep-stock',sourceProject:'addon',action:'replace',target:{project:'host',occurrenceId:'stock_1'},replacementOccurrences:['swap_1']},
      {id:'mod-slide',sourceProject:'addon',action:'modify',target:{project:'addon',occurrenceId:'slide_1'},placement:{delta:[12.5,0,0]}}
    ]
  };

  assert.equal(extractMatrixCompositionRules({version:1},'addon').rules,null);
  assert.deepEqual(extractMatrixCompositionRules({version:1,composition:rules},'addon').rules,rules);
  assert.ok(extractMatrixCompositionRules({version:1,composition:rules},'other').problems.some(p=>p.includes('does not match')));
  assert.ok(extractMatrixCompositionRules({version:1,composition:{...rules,schemaVersion:9}},'addon').problems.some(p=>p.includes('unsupported schemaVersion')));

  const standaloneAddon=resolvePhysicalBuild({
    owner:'addon',
    members:[{project:'addon',role:'owner',config:{shell:'P'},occurrences:['swap_1','slide_1','ctx_ref'],rules}]
  });
  assert.equal(standaloneAddon.ok,true,'standalone project carrying composition rules stays valid');
  assert.deepEqual(standaloneAddon.conflicts,[]);
  assert.equal(standaloneAddon.changes.modified.length,0,'cross-project placement shifts do not run standalone');
  assert.deepEqual(standaloneAddon.purchasableOccurrences.map(o=>o.occurrenceId).sort(),['slide_1','swap_1'],'reference geometry still excluded standalone');

  const standalonePreview=resolvePhysicalBuild({
    owner:'addon',
    members:[{project:'addon',role:'owner',config:{shell:'M'},occurrences:['swap_1','slide_1'],rules}]
  });
  assert.equal(standalonePreview.ok,true);
  assert.equal(standalonePreview.unsupported.length,1,'self-scoped unsupported notices still surface standalone');

  const derivedOwner:CompositionMemberInput={
    project:'derived-owner',
    sourceProject:'host',
    role:'owner',
    config:{kind:'A'},
    size:{build_x:300},
    occurrences:['stock_1','keep_1']
  };
  const addonMember:CompositionMemberInput={
    project:'addon',
    role:'contributor',
    config:{shell:'P'},
    size:{build_x:300},
    occurrences:['swap_1','slide_1'],
    rules
  };
  const composed=resolvePhysicalBuild({owner:'derived-owner',members:[derivedOwner,addonMember]});
  assert.equal(composed.ok,true,'derived owner matches host rules via sourceProject');
  assert.equal(composed.owner,'derived-owner');
  assert.deepEqual([...must(composed.byProject.get('derived-owner'),'owner projection').purchasable],['keep_1']);
  assert.deepEqual([...must(composed.byProject.get('derived-owner'),'owner projection').excluded],['stock_1']);
  assert.deepEqual(composed.byProject.get('addon')?.modified.get('slide_1')?.delta,[12.5,0,0]);

  const refusedSize=resolvePhysicalBuild({
    owner:'derived-owner',
    members:[{...derivedOwner,size:{build_x:250}},{...addonMember,size:{build_x:250}}]
  });
  assert.equal(refusedSize.ok,false);
  assert.ok(refusedSize.conflicts.some(c=>c.code==='missing-prerequisite'));
  assert.deepEqual([...must(refusedSize.byProject.get('derived-owner'),'owner projection').purchasable].sort(),['keep_1','stock_1'],
    'refused contributor must not strip occurrences from the owner');
  assert.equal(refusedSize.byProject.get('addon')?.purchasable.size,0,'refused contributor contributes no purchasable occurrences');

  const ambiguous=resolvePhysicalBuild({
    owner:'base-a',
    members:[
      {...derivedOwner,project:'base-a'},
      {...derivedOwner,project:'base-b',role:'contributor'},
      addonMember
    ]
  });
  assert.equal(ambiguous.ok,false);
  assert.ok(ambiguous.conflicts.some(c=>c.code==='ambiguous-target'));
});

test('source-backed seat rules validate, resolve active carrier targets across sourceProject, and reject missing or ambiguous seats', () => {
  const validDoc:CompositionRulesDocument={
    schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
    project:'addon',
    seats:[{
      id:'seat-beam',
      match:'active',
      targets:[
        {project:'host',occurrenceId:'beam_near'},
        {project:'host',occurrenceId:'beam_far'}
      ],
      referenceBounds:{min:[-140,210,-10],max:[140,230,10]},
      toleranceMm:0.05
    }],
    interactions:[{
      id:'replace-stock',
      sourceProject:'addon',
      action:'replace',
      target:{project:'host',occurrenceId:'stock_1'},
      replacementOccurrences:['swap_1']
    }]
  };
  assert.deepEqual(validateCompositionRulesDocument(validDoc),[]);
  assert.ok(validateCompositionRulesDocument({
    schemaVersion:1,project:'addon',
    seats:[{id:'bad',targets:[],referenceBounds:{min:[10,0,0],max:[0,1,1]},toleranceMm:-1}]
  }).length>=3,'invalid seat rule reports missing targets, inverted bounds, and negative tolerance');
  assert.ok(validateCompositionRulesDocument({
    schemaVersion:1,project:'addon',
    seats:[{id:'no-datum',target:{project:'host',occurrenceId:'beam_near'}}]
  }).some(p=>p.includes('sourceOccurrence or referenceBounds')));

  const standalone=resolvePhysicalBuild({
    owner:'addon',
    members:[{project:'addon',role:'owner',config:{},occurrences:['swap_1'],rules:validDoc}]
  });
  assert.equal(standalone.ok,true,'standalone member ignores cross-project seat rules');
  assert.equal(standalone.byProject.get('addon')?.seat,undefined);

  const nearBuild=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{layout:'NEAR'},occurrences:['beam_near','stock_1']},
      {project:'addon',role:'contributor',config:{},occurrences:['swap_1'],rules:validDoc}
    ]
  });
  assert.equal(nearBuild.ok,true);
  assert.equal(nearBuild.byProject.get('addon')?.seat?.targetProject,'base');
  assert.equal(nearBuild.byProject.get('addon')?.seat?.targetOccurrenceId,'beam_near');

  const farBuild=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{layout:'FAR'},occurrences:['beam_far','stock_1']},
      {project:'addon',role:'contributor',config:{},occurrences:['swap_1'],rules:validDoc}
    ]
  });
  assert.equal(farBuild.ok,true);
  assert.equal(farBuild.byProject.get('addon')?.seat?.targetOccurrenceId,'beam_far');

  const missingSeat=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{},occurrences:['stock_1']},
      {project:'addon',role:'contributor',config:{},occurrences:['swap_1'],rules:validDoc}
    ]
  });
  assert.equal(missingSeat.ok,false);
  assert.ok(missingSeat.conflicts.some(c=>c.code==='placement-conflict'));
  assert.equal(missingSeat.byProject.get('addon')?.purchasable.size,0);
  assert.deepEqual([...must(missingSeat.byProject.get('base'),'owner projection').purchasable],['stock_1']);

  const ambigSeat=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{},occurrences:['beam_near','beam_far','stock_1']},
      {project:'addon',role:'contributor',config:{},occurrences:['swap_1'],rules:validDoc}
    ]
  });
  assert.equal(ambigSeat.ok,false);
  assert.ok(ambigSeat.conflicts.some(c=>c.code==='ambiguous-target'));

  const conflictRules:CompositionRulesDocument={
    schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
    project:'addon',
    interactions:[
      {id:'replace-stock',sourceProject:'addon',action:'replace',target:{project:'host',occurrenceId:'stock_1'},replacementOccurrences:['swap_1']},
      {id:'bad-mod',sourceProject:'addon',action:'modify',target:{project:'host',occurrenceId:'missing_part'},placement:{delta:[2,0,0]}}
    ]
  };
  const conflictBuild=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{},occurrences:['stock_1']},
      {project:'addon',role:'contributor',config:{},occurrences:['swap_1'],rules:conflictRules}
    ]
  });
  assert.equal(conflictBuild.ok,false);
  assert.ok(conflictBuild.conflicts.some(c=>c.code==='missing-target'));
  assert.deepEqual([...must(conflictBuild.byProject.get('base'),'owner projection').purchasable],['stock_1'],
    'an add-on with an interaction conflict never strips a base occurrence it also tried to replace');
  assert.equal(conflictBuild.byProject.get('addon')?.purchasable.size,0,
    'the conflicted add-on contributes no purchasable occurrences');

  const mixedBuild=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{},occurrences:['beam_1']},
      {project:'good',role:'contributor',config:{},occurrences:['good_1'],rules:{
        schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
        project:'good',
        interactions:[{id:'reuse-beam',sourceProject:'good',action:'reuse',target:{project:'host',occurrenceId:'beam_1'}}]
      }},
      {project:'bad',role:'contributor',config:{},occurrences:['bad_1'],rules:{
        schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
        project:'bad',
        interactions:[
          {id:'mod-beam',sourceProject:'bad',action:'modify',target:{project:'host',occurrenceId:'beam_1'},placement:{delta:[3,0,0]}},
          {id:'bad-miss',sourceProject:'bad',action:'modify',target:{project:'host',occurrenceId:'missing_part'},placement:{delta:[1,0,0]}}
        ]
      }}
    ]
  });
  assert.equal(mixedBuild.ok,false);
  assert.equal(mixedBuild.byProject.get('bad')?.purchasable.size,0,'conflicted add-on contributes nothing');
  assert.equal(mixedBuild.byProject.get('base')?.modified.has('beam_1'),false,'refused modify is dropped even when another add-on validly reuses the same occurrence');
  assert.equal(mixedBuild.byProject.get('base')?.reused.has('beam_1'),true,'the valid add-on reuse still survives');

  const spanAutoDoc:CompositionRulesDocument={
    schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
    project:'end-addon',
    seats:[{
      id:'seat-auto',
      target:{project:'host',occurrenceId:'beam_near'},
      referenceBounds:{min:[-100,0,-10],max:[100,20,10]},
      toleranceMm:0.05,
      span:{axis:'x',minLengthMm:150,maxLengthMm:300}
    }]
  };
  assert.deepEqual(validateCompositionRulesDocument(spanAutoDoc),[],'valid auto-split span seat rule passes validation');

  const spanGroupsDoc:CompositionRulesDocument={
    schemaVersion:COMPOSITION_RULES_SCHEMA_VERSION,
    project:'end-addon',
    seats:[{
      id:'seat-groups',
      target:{project:'host',occurrenceId:'beam_near'},
      referenceBounds:{min:[-100,0,-10],max:[100,20,10]},
      span:{
        axis:'y',
        groups:[
          {anchor:'min',occurrences:['left_cap']},
          {anchor:'center',match:['Mid_*']},
          {anchor:'max',occurrences:['right_cap'],match:['Right_*']}
        ]
      }
    }]
  };
  assert.deepEqual(validateCompositionRulesDocument(spanGroupsDoc),[],'valid grouped span seat rule passes validation');

  const badSpanProblems=validateCompositionRulesDocument({
    schemaVersion:1,project:'end-addon',
    seats:[
      {id:'bad-axis',target:{project:'host',occurrenceId:'beam_near'},referenceBounds:{min:[0,0,0],max:[10,10,10]},span:{axis:'w',minLengthMm:0,maxLengthMm:-5}},
      {id:'bad-range',target:{project:'host',occurrenceId:'beam_near'},referenceBounds:{min:[0,0,0],max:[10,10,10]},span:{axis:'x',minLengthMm:300,maxLengthMm:200,groups:[]}},
      {id:'bad-group',target:{project:'host',occurrenceId:'beam_near'},referenceBounds:{min:[0,0,0],max:[10,10,10]},span:{axis:'z',groups:[{anchor:'left'},{anchor:'min',occurrences:[],match:[]}]}}
    ]
  });
  assert.ok(badSpanProblems.some(p=>p.includes('span.axis')),'rejects invalid span axis');
  assert.ok(badSpanProblems.some(p=>p.includes('minLengthMm')),'rejects non-positive minLengthMm');
  assert.ok(badSpanProblems.some(p=>p.includes('maxLengthMm')),'rejects non-positive maxLengthMm');
  assert.ok(badSpanProblems.some(p=>p.includes('minLengthMm exceeds maxLengthMm')),'rejects inverted span length bounds');
  assert.ok(badSpanProblems.some(p=>p.includes('groups: must not be empty')),'rejects empty span groups');
  assert.ok(badSpanProblems.some(p=>p.includes('anchor')),'rejects invalid group anchor');
  assert.ok(badSpanProblems.some(p=>p.includes('group requires occurrences or match')),'rejects group without selectors');
  assert.ok(badSpanProblems.some(p=>p.includes('occurrences: must not be empty')),'rejects empty occurrences selector');
  assert.ok(badSpanProblems.some(p=>p.includes('match: must not be empty')),'rejects empty match selector');

  const resolvedSpan=resolvePhysicalBuild({
    owner:'base',
    members:[
      {project:'base',sourceProject:'host',role:'owner',config:{},occurrences:['beam_near']},
      {project:'end-addon',role:'contributor',config:{},occurrences:['left_cap','right_cap'],rules:spanAutoDoc}
    ]
  });
  assert.equal(resolvedSpan.ok,true);
  assert.deepEqual(resolvedSpan.byProject.get('end-addon')?.seat?.span,{axis:'x',minLengthMm:150,maxLengthMm:300},'resolved seat carries span settings');
});

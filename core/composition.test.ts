// The composition contract: the address grammar, and which projects may be composed at all.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MEMBER_LIMIT, compositionFallback, formatMemberCodes, formatMemberIds, isComposedSegment,
  parseMemberCodes, parseMemberIds, qualifyId, resolveComposition, splitQualifiedId
} from './composition.js';
import { buildDatasets, validateDatasetRegistry } from './datasets.js';
import { datasetRow } from './state-doubles.support.ts';
import { at, must } from './checked.js';
import type { DatasetRow } from './datasets.js';
import type { CompositionResult } from './composition.js';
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

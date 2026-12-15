// Negative controls for every write-sequence rule. No CAD worker or live server is used.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { checkCameras, checkFocusShown, checkMotion, checkTiming, checkChapters, checkOffsets, checkVisibility, checkCopy, gateContext, gateGuide, GATE_RULES, gizmoViews, guideOwnerRoot, ratchetGate } from '../../server/joins/gate.ts';
import type { Graph } from '../../server/joins/model.ts';
import type { Operation } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { physicalIdentity } from '../../server/joins/geometry.ts';
import { checkCounters, handle, proofInputIdentity } from '../../server/joins/api.ts';
import { BitBuilder, PartSet, PartTable, sharingParts } from '../../server/joins/part_set.ts';
import { Snapshot, Timeline } from '../../server/joins/timeline.ts';
import { loadProject } from '../../server/joins/project.ts';
import { commitGraph, storePaths } from '../../server/joins/store.ts';
import { at, must } from '../../server/checked.ts';
import { narrationDuplicateTarget } from '../../core/stage-timeline.ts';
type Json = Record<string, any>;

function fixture() {
  const graph: Graph = { format: 'monolith-join-graph-v2', dataset: 'fixture', rev: 1, presentation: {}, positions: {}, joins: [{ id: 'fit', verb: 'join', name: 'Unit', chapter: 'Build', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] }] };
  const track = { id: 'arrival', channel: 'translation', target: 'occ|b', startMs: 0, durationMs: 500, from: [0,0,5], to: [0,0,0], set: 'pieces', setName: 'Insert' };
  const doc: Json = { version: 2, format: 'monolith-sequence-doc-v2', dataset: 'fixture', seq: { subassembly: 'Unit', steps: [ { key: 'js_fit', id: 'js_fit', title: 'Fit the insert', desc: '', stageId: 'stage_build', group: 'Build', views: { 0: { r: [0,0,0,1] } } }, { key: 'js_fit_b2', id: 'js_fit_b2', title: 'Check the fit', desc: '', stageId: 'stage_build', group: 'Build' } ], groups: [{ id: 'base', name: 'Body', members: ['occ|a'] }, { id: 'insert', name: 'Insert', members: ['occ|b'] }], roleGroup: { 'occ|a': 'base', 'occ|b': 'insert' }, stageOrder: ['stage_build'], stageTimelines: { stage_build: { version: 1, id: 'stage_build', label: 'Build', initial: { visible: ['occ|a'], pose: {}, rotation: {}, rotationPivot: {} }, segments: [ { kind: 'step', stepKey: 'js_fit', durationMs: 500, bridgeBefore: { kind: 'bridge', durationMs: 500, visibility: { reveal: ['occ|b'], hide: [] }, tracks: [] }, tracks: [track], visibility: { reveal: [], hide: [] } }, { kind: 'step', stepKey: 'js_fit_b2', durationMs: 500, tracks: [], visibility: { reveal: [], hide: [] } } ] } } } };
  const sample = { label: 'fixture', occIds: new Set(['a','b']) };
  // A measured, supported endpoint stand-in. Tests vary the evidence separately from playback.
  const sm = { sample, nodes: new Map([['fit', { exists: true, join: graph.joins[0], instances: [{ id: 'fit#0', index: 0, origin: ['a'], startParts: ['a'], baseParts: ['a'], arrivals: [{occ:['b']}], partsAfter: ['a','b'] }] }]]), owner: new Map(['a','b'].map(p=>[p,{join:'fit'}])), operations: new Map(), posesAfter: new Map([['fit',new Map(['a','b'].map(p=>[p,[0,0,0]]))]]), initialPose:()=>[0,0,0] };
  const model = { graph, project: { checkSamples: new Map([['fixture',sample]]), occ: new Map(), space: { axes: [], dimensions: [] } }, walk: ['fit'], steps: [], samples: [sm], chainStart: new Map([['fit','fit']]) } as unknown as GraphModel;
  const support = [{ join: 'fit', sample: 'fixture', status: 'proven', identity: physicalIdentity(model, sm as never, 'fit') }];
  return { doc, graph, model, support, track, context: () => gateContext(doc,graph,{model,support}), stage: doc.seq.stageTimelines.stage_build, steps: doc.seq.steps as Json[] };
}

test('the complete supported fixture passes every rule without mutating its inputs', () => {
  const f=fixture(), before=JSON.stringify(f.doc);
  const report=gateGuide(f.doc,f.graph,{model:f.model,support:f.support});
  assert.deepEqual(report.failures,[]);
  assert.equal(report.ok,true);
  assert.deepEqual(Object.keys(report.rules),[...GATE_RULES]);
  assert.equal(JSON.stringify(f.doc),before);
});

test('visibility: hidden movers and segment reveals cannot substitute for an incoming introduction', () => {
  const f = fixture();
  f.stage.segments[0].bridgeBefore.visibility.reveal = [];
  assert.ok(checkVisibility(f.context()).some(p => p.code === 'MOVER_NOT_INTRODUCED'));
  f.stage.segments[0].visibility.reveal = ['occ|b'];
  assert.ok(checkVisibility(f.context()).some(p => p.code === 'SEGMENT_VISIBILITY'));
});

test('visibility: a true chain follower has no incoming scene changes', () => {
  const f = fixture();
  f.steps[1]!.continues = true;
  f.stage.segments[1].bridgeBefore = {kind:'bridge',durationMs:500,tracks:[],visibility:{reveal:['occ|c'],hide:[]}};
  assert.ok(checkVisibility(f.context()).some(p => p.code === 'CHAIN_VISIBILITY'));
});

test('cameras: inherited home passes, free orbit and missing views fail', () => {
  const f=fixture(); assert.deepEqual(checkCameras(f.context()),[]);
  f.steps[0]!.views[0].r=[Math.sin(0.13),0,0,Math.cos(0.13)];
  assert.ok(checkCameras(f.context()).some(p=>p.code==='VIEW_NOT_GIZMO'));
  assert.ok(checkCameras(f.context()).some(p=>p.code==='VIEW_TILTED'));
  f.steps[0]!.views[0].r=[0,0,0,0];
  assert.equal(checkCameras(f.context()).length,2);
});

test('cameras: an aim that shows nothing is refused where written and told where the step carries it on', () => {
  const f=fixture(), [first,second]=[must(f.steps[0],'the first step'),must(f.steps[1],'the second step')] as [{focus?:string[]},{focus?:string[]}];
  // A part the stage never shows (the guide knows it as a member of no group it reveals).
  first.focus=['occ|hidden'];
  const found=checkFocusShown(f.context()).map(p=>[p.step,p.code,p.severity]);
  assert.deepEqual(found,[['js_fit','FOCUS_HIDDEN',undefined],['js_fit_b2','FOCUS_HIDDEN','info']]);
  // The second step names its own aim: only the written one stands.
  second.focus=['occ|a'];
  assert.deepEqual(checkFocusShown(f.context()).map(p=>p.step),['js_fit']);
  first.focus=['occ|b'];
  assert.deepEqual(checkFocusShown(f.context()),[]);
});

test('cameras: declared ground replaces world up, invalid faces fail and top views are exempt', () => {
  const f=fixture(); f.steps[0]!.views[0].ground={face:'BOTTOM',reason:'The body stands on its base'};
  assert.deepEqual(checkCameras(f.context()),[]);
  f.steps[0]!.views[0].ground.face='LEFT';
  assert.ok(checkCameras(f.context()).some(p=>p.code==='GROUND_VIEW_INVALID'));
  f.steps[0]!.views[0].ground.face='SIDEWAYS';
  assert.ok(checkCameras(f.context()).some(p=>p.code==='GROUND_FACE_INVALID'));
  assert.ok(gizmoViews().length>=104);
});

test('cameras: a declared bench is never seen from below it, a view without a declared ground is not judged', () => {
  // The FRONT+LEFT+BOTTOM corner cell: level for BOTTOM, the eye under the floor the work stands on.
  const f=fixture(), view: { r: number[]; ground?: { face: string; reason: string } }={r:[-0.455936,0,-0.455936,0.764359]};
  must(f.steps[0],'step').views={0:view};
  assert.deepEqual(checkCameras(f.context()),[]);
  view.ground={face:'BOTTOM',reason:'The body stands on its base'};
  assert.deepEqual(checkCameras(f.context()).map(p=>[p.code,p.step]),[['VIEW_BELOW_BENCH','js_fit'],['VIEW_BELOW_BENCH','js_fit_b2']]);
  view.r=[-0.059784,0,-0.059784,0.996419];
  assert.deepEqual(checkCameras(f.context()),[]);
});

test('a declared ground needs its reason and a large valid camera change has no smoothness gate', () => {
  const f=fixture(); f.steps[0]!.views[0].ground={face:'BOTTOM',reason:''};
  assert.ok(checkCameras(f.context()).some(p=>p.code==='GROUND_REASON_MISSING'));
  delete f.steps[0]!.views[0].ground;
  // This is a half turn around machine up from home, with a six-fold zoom change.
  f.steps[1]!.views={0:{r:[0,1,0,0],z:6}};
  assert.deepEqual(checkCameras(f.context()),[]);
});

test('timing: 500 ms at zero passes, custom durations, starts, bridge tracks and stagger fail', () => {
  const f=fixture(); assert.deepEqual(checkTiming(f.context()),[]);
  f.stage.segments[0].durationMs=1000; f.stage.segments[0].tracks[0].startMs=500;
  f.stage.segments[0].tracks[0].behaviors={staggerMs:250};
  f.stage.segments[0].bridgeBefore.tracks=[f.stage.segments[0].tracks[0]];
  assert.deepEqual(new Set(checkTiming(f.context()).map(p=>p.code)),new Set(['SEGMENT_DURATION','TRACK_TIMING','STAGGER_TIMING','BRIDGE_MOTION']));
});

// The install-preview ratchet: a candidate is refused only for failures the served guide it replaces does not have.
/** The fixture's playback, typed for the fields the ratchet tests change. */
interface Playback { stage: { segments: { durationMs: number; tracks: { startMs: number; from: number[] }[] }[] }; steps: { title: string; views: { 0: { r: number[]; ground?: unknown } } }[] }
const typed=(f:ReturnType<typeof fixture>):Playback=>f as unknown as Playback;
const gated=(f:ReturnType<typeof fixture>,support=f.support)=>({doc:f.doc,report:gateGuide(f.doc,f.graph,{model:f.model,support})});
const named=(list:{code:string;step:string|null}[])=>list.map(p=>`${p.code}@${p.step}`).sort();
const servedWithF=()=>{
  // F: the second step plays longer than the baseline. H: the first step's camera is off the gizmo.
  const f=fixture(); at(typed(f).stage.segments,1).durationMs=1000; at(typed(f).steps,0).views[0].r=[Math.sin(0.13),0,0,Math.cos(0.13)];
  return f;
};

test('ratchet: a served failure the candidate still has is carried over, and the ones it no longer has are fixed', () => {
  const served=servedWithF(), candidate=fixture();
  at(typed(candidate).stage.segments,1).durationMs=1000;
  at(typed(candidate).steps,0).title='Press the insert into the body';
  const r=ratchetGate(gated(candidate),gated(served));
  assert.deepEqual(r.added,[]);
  assert.deepEqual(named(r.carried),['SEGMENT_DURATION@js_fit_b2']);
  // The second step inherits the first one's camera, so fixing it fixes both.
  assert.deepEqual(named(r.fixed),['VIEW_NOT_GIZMO@js_fit','VIEW_NOT_GIZMO@js_fit_b2','VIEW_TILTED@js_fit','VIEW_TILTED@js_fit_b2']);
});

test('ratchet: a failure new in the candidate is named, beside the carried one', () => {
  const served=servedWithF(), candidate=fixture();
  at(typed(candidate).stage.segments,1).durationMs=1000;
  at(at(typed(candidate).stage.segments,0).tracks,0).startMs=500;
  const r=ratchetGate(gated(candidate),gated(served));
  assert.deepEqual(named(r.added),['TRACK_TIMING@js_fit']);
  assert.deepEqual(named(r.carried),['SEGMENT_DURATION@js_fit_b2']);
  // A second failure under one key is new too: each served failure is matched once.
  const twice=gated(candidate); twice.report={...twice.report,failures:[...twice.report.failures,...twice.report.failures.filter(p=>p.code==='SEGMENT_DURATION')]};
  assert.deepEqual(named(ratchetGate(twice,gated(served)).added),['SEGMENT_DURATION@js_fit_b2','TRACK_TIMING@js_fit']);
});

test('ratchet: a candidate that fixes the served failure reports it as fixed', () => {
  const served=fixture(); at(typed(served).stage.segments,1).durationMs=1000;
  const r=ratchetGate(gated(fixture()),gated(served));
  assert.deepEqual(r.added,[]); assert.deepEqual(r.carried,[]);
  assert.deepEqual(named(r.fixed),['SEGMENT_DURATION@js_fit_b2']);
});

test('ratchet: a physical failure is carried over only where its step plays the same scene', () => {
  // Both guides read one graph's evidence, so a collision reads the same in both: only an unchanged scene
  // establishes that the candidate did not make it.
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  const served=fixture(), same=fixture(), moved=fixture();
  at(typed(same).steps,0).title='Press the insert into the body';
  at(at(typed(moved).stage.segments,0).tracks,0).from=[0,0,8];
  const carried=ratchetGate(gated(same,colliding(same)),gated(served,colliding(served)),['fit']);
  assert.ok(carried.carried.some(p=>p.code==='MOTION_COLLISION')); assert.deepEqual(carried.added,[]);
  const added=ratchetGate(gated(moved,colliding(moved)),gated(served,colliding(served)),['fit']);
  assert.ok(added.added.some(p=>p.code==='MOTION_COLLISION'&&p.step==='js_fit'));
  assert.ok(!added.carried.some(p=>p.code==='MOTION_COLLISION'&&p.step==='js_fit'));
});

test('ratchet: a physical failure is new when a later beat of its join, or a camera another step inherits, changed', () => {
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  const served=fixture(), beat=fixture(), ground=fixture();
  // The join's second beat now moves the insert again, from elsewhere.
  at(typed(beat).stage.segments,1).tracks.push({...at(at(typed(beat).stage.segments,0).tracks,0),from:[0,0,8]});
  // The first step's ground changes, which the second step inherits.
  at(typed(ground).steps,0).views[0].ground={face:'LEFT',reason:'The body lies on its side'};
  for(const changed of [beat,ground]) {
    const r=ratchetGate(gated(changed,colliding(changed)),gated(served,colliding(served)),['fit']);
    assert.ok(r.added.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(r.added.map(p=>p.code)));
    assert.ok(!r.carried.some(p=>p.code==='MOTION_COLLISION'));
  }
});

test('ratchet: a physical failure is carried when only its camera turned or zoomed, the ground it rests on unchanged', () => {
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  const served=fixture(), turned=fixture();
  at(typed(turned).steps,0).views[0].r=[0,Math.sin(Math.PI/8),0,Math.cos(Math.PI/8)];
  const r=ratchetGate(gated(turned,colliding(turned)),gated(served,colliding(served)),['fit']);
  assert.ok(r.carried.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(r.added.map(p=>p.code)));
  assert.ok(!r.added.some(p=>p.code==='MOTION_COLLISION'));
});

test('ratchet: a physical failure is carried when only groups of other parts were regrouped, new when its own parts were', () => {
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  type Group={ id: string; name: string; parent?: string | null; members: string[] };
  const groupsOf=(f:ReturnType<typeof fixture>):Group[]=>(f.doc as unknown as { seq: { groups: Group[] } }).seq.groups;
  const served=fixture(), elsewhere=fixture(), own=fixture();
  // Clamp stacks of another join, regrouped: the scene of this join is the same.
  groupsOf(served).push({ id: 'clamp_1', name: 'Clamp', members: ['occ|y'] }, { id: 'clamp_2', name: 'Clamp', members: ['occ|z'] });
  groupsOf(elsewhere).push({ id: 'clamp_1', name: 'Clamp', members: ['occ|z'] }, { id: 'clamp_2', name: 'Clamp', members: ['occ|y'] });
  const carried=ratchetGate(gated(elsewhere,colliding(elsewhere)),gated(served,colliding(served)),['fit']);
  assert.ok(carried.carried.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(carried.added.map(p=>p.code)));
  assert.ok(!carried.added.some(p=>p.code==='MOTION_COLLISION'));
  // The group that places the insert now holds another part too: its scene changed.
  groupsOf(own).push(...groupsOf(served).slice(-2));
  must(groupsOf(own).find(g=>g.id==='insert'),'insert group').members.push('occ|y');
  const added=ratchetGate(gated(own,colliding(own)),gated(served,colliding(served)),['fit']);
  assert.ok(added.added.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(added.carried.map(p=>p.code)));
});

test('ratchet: what places a scene\'s parts is read through parents, roles, transfers and the copies it shows', () => {
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  type Group={ id: string; name: string; parent?: string | null; members: string[] };
  type Seq={ groups: Group[]; roleGroup: Record<string, string | null>; stageTimelines: Record<string, { narrationDuplicates?: unknown[]; segments: { bridgeBefore?: { visibility: { reveal: string[] } } }[] }> };
  const seqOf=(f:ReturnType<typeof fixture>):Seq=>(f.doc as unknown as { seq: Seq }).seq;
  const isNew=(change:(q:Seq)=>void, base:(q:Seq)=>void=()=>{}):boolean=>{
    const served=fixture(), changed=fixture();
    base(seqOf(served)); base(seqOf(changed)); change(seqOf(changed));
    const r=ratchetGate(gated(changed,colliding(changed)),gated(served,colliding(served)),['fit']);
    return r.added.some(p=>p.code==='MOTION_COLLISION');
  };
  // The insert's group sits in a parent unit: the unit gaining another part is a new scene.
  const parented=(q:Seq)=>{ q.groups.push({ id: 'unit', name: 'Unit', members: [] }); must(q.groups.find(g=>g.id==='insert'),'insert').parent='unit'; };
  assert.ok(isNew(q=>{ must(q.groups.find(g=>g.id==='unit'),'unit').members.push('occ|y'); },parented),'a parent group changed');
  // The insert now placed by another group's role, or moved to another group: a new scene.
  assert.ok(isNew(q=>{ q.groups.push({ id: 'other', name: 'Other', members: [] }); q.roleGroup['occ|b']='other'; }),'its role changed');
  assert.ok(isNew(q=>{ must(q.groups.find(g=>g.id==='insert'),'insert').members=[]; q.groups.push({ id: 'moved', name: 'Moved', members: ['occ|b'] }); }),'moved to another group');
  // A copy the step shows is placed by its source's ownership, here a part the step does not show.
  const copied=(q:Seq)=>{
    const stage=must(q.stageTimelines['stage_build'],'stage');
    stage.narrationDuplicates=[{ id: 'pin', sourceTarget: 'occ|z', createdAtStepKey: 'js_fit', copies: 1, offset: [10, 0, 0] }];
    must(at(stage.segments,0).bridgeBefore,'bridge').visibility.reveal.push(narrationDuplicateTarget('pin'));
    q.groups.push({ id: 'zg', name: 'Pin', members: ['occ|z'] });
  };
  assert.ok(!isNew(()=>{},copied),'the same copy is the same scene');
  assert.ok(isNew(q=>{ q.groups.push({ id: 'zg2', name: 'Pin', members: [] }); q.roleGroup['occ|z']='zg2'; },copied),'its source placed by another group');
  assert.ok(isNew(q=>{ const stage=must(q.stageTimelines['stage_build'],'stage'); (at(stage.narrationDuplicates ?? [],0) as { offset: number[] }).offset=[20,0,0]; },copied),'its pattern changed');
  // A copy of a step set is placed by that set's members as they stand at its creation step, shown or not.
  const fromSet=(q:Seq)=>{
    copied(q);
    const stage=must(q.stageTimelines['stage_build'],'stage');
    (at(stage.segments,0) as { sets?: unknown[] }).sets=[{ id: 'pins', name: 'Pins', members: ['occ|z'] }];
    (at(stage.narrationDuplicates ?? [],0) as { sourceTarget: string }).sourceTarget='set|pins';
  };
  assert.ok(!isNew(()=>{},fromSet),'the same set copy is the same scene');
  // A copy of a group is placed by its members' roles, shown or not.
  const fromGroup=(q:Seq)=>{ copied(q); (at(must(q.stageTimelines['stage_build'],'stage').narrationDuplicates ?? [],0) as { sourceTarget: string }).sourceTarget='zg'; q.groups.push({ id: 'zh', name: 'Pin holder', members: [] }); q.roleGroup['occ|z']='zg'; };
  assert.ok(!isNew(()=>{},fromGroup),'the same group copy is the same scene');
  assert.ok(isNew(q=>{ q.roleGroup['occ|z']='zh'; },fromGroup),'a group member placed by another existing group');
  // A member by its role alone, or any role at all (a role a slot mate or the path lends a part): a new scene.
  const roleOnly=(q:Seq)=>{ fromGroup(q); must(q.groups.find(g=>g.id==='zg'),'zg').members=[]; };
  assert.ok(!isNew(()=>{},roleOnly),'the same role-only group copy is the same scene');
  assert.ok(isNew(q=>{ q.roleGroup['occ|z']='zh'; },roleOnly),'a member by role alone placed by another group');
  // A set copy that clones other members of the same group, and any group's own placement field (a magazine spread).
  const setOf=(q:Seq)=>at((at(must(q.stageTimelines['stage_build'],'stage').segments,0) as { sets: { members: string[] }[] }).sets,0);
  const twoInGroup=(q:Seq)=>{ fromSet(q); must(q.groups.find(g=>g.id==='zg'),'zg').members.push('occ|w'); };
  assert.ok(!isNew(()=>{},twoInGroup),'the same set copy of a two-part group is the same scene');
  assert.ok(isNew(q=>{ setOf(q).members=['occ|w']; },twoInGroup),'a set copy of another member of the same group');
  // Two selections of the same parts: group ga holds z and its child gb holds w, gc holds both. A set of [ga] clones
  // ga's own members, a set of [gc] both: another copy, though both reach the same parts.
  const selections=(q:Seq)=>{ fromSet(q); q.groups.push({ id: 'ga', name: 'A', members: ['occ|z'] }, { id: 'gb', name: 'B', parent: 'ga', members: ['occ|w'] }, { id: 'gc', name: 'C', members: ['occ|z', 'occ|w'] }); setOf(q).members=['ga']; };
  assert.ok(!isNew(()=>{},selections),'the same selection is the same scene');
  assert.ok(isNew(q=>{ setOf(q).members=['gc']; },selections),'another selection of the same parts');
  // A legacy set entry names an atom's instance (ga#0): the renderer clones the atom ga, whose members hold the copy.
  const instance=(q:Seq)=>{ selections(q); setOf(q).members=['ga#0']; };
  assert.ok(!isNew(()=>{},instance),'the same atom instance is the same scene');
  assert.ok(isNew(q=>{ must(q.groups.find(g=>g.id==='ga'),'ga').members=['occ|w']; },instance),'the atom an instance names holds other parts');
  // A copy of everything its stage built clones what the stage's last step shows: a later step revealing another
  // part changes the copy, though the copy's own step does not change.
  type Seg={ kind: string; stepKey: string; durationMs: number; tracks: unknown[]; visibility: { reveal: string[]; hide: string[] } };
  const stageBuilt=(q:Seq)=>{
    copied(q);
    (at(must(q.stageTimelines['stage_build'],'stage').narrationDuplicates ?? [],0) as { sourceTarget: string }).sourceTarget='stage-built';
    // A later step of another join closes the stage.
    (q as unknown as { steps: Record<string, unknown>[] }).steps.push({ key: 'js_later', id: 'js_later', title: 'Fit the cover', desc: '', stageId: 'stage_build', group: 'Build' });
    (must(q.stageTimelines['stage_build'],'stage').segments as unknown as Seg[]).push({ kind: 'step', stepKey: 'js_later', durationMs: 500, tracks: [], visibility: { reveal: [], hide: [] } });
  };
  assert.ok(!isNew(()=>{},stageBuilt),'the same stage-built copy is the same scene');
  assert.ok(isNew(q=>{ at(must(q.stageTimelines['stage_build'],'stage').segments as unknown as Seg[],2).visibility.reveal.push('occ|q'); },stageBuilt),'a later join reveals another part the copy clones');
  // The copy reads the last step 1 ms in: a part its incoming bridge reveals and the step then hides is cloned,
  // though the step finishes without it.
  const hiddenAtEnd=(q:Seq)=>{ stageBuilt(q); at(must(q.stageTimelines['stage_build'],'stage').segments as unknown as Seg[],2).visibility.hide.push('occ|q'); };
  assert.ok(isNew(q=>{ (at(must(q.stageTimelines['stage_build'],'stage').segments as unknown as (Seg & { bridgeBefore?: unknown })[],2)).bridgeBefore={ kind: 'bridge', durationMs: 500, visibility: { reveal: ['occ|q'], hide: [] }, tracks: [] }; },hiddenAtEnd),'a part revealed by the last step\'s bridge and hidden at its end');
  assert.ok(isNew(q=>{ (must(q.groups.find(g=>g.id==='insert'),'insert') as Group & { spread?: number }).spread=12; }),'a group spread');
  assert.ok(isNew(q=>{ q.groups.push({ id: 'mate', name: 'Mate', members: [] }); q.roleGroup['occ|mate']='mate'; }),'a role anywhere');
  assert.ok(isNew(q=>{ q.groups.push({ id: 'zg2', name: 'Pin', members: [] }); q.roleGroup['occ|z']='zg2'; },fromSet),'a set member placed by another group');
});

test('ratchet: a camera failure is new when its own camera changed, even by a zoom step', () => {
  // The same camera failure in both guides, read as the gate reads it: rule, code, step, part and sample.
  const inside=(f:ReturnType<typeof fixture>)=>{ const g=gated(f); g.report={...g.report,failures:[...g.report.failures,{rule:'cameras',code:'CAMERA_INSIDE_PART',message:'inside',stage:'stage_build',step:'js_fit',part:'occ|a',sample:'fixture'}]}; return g; };
  const served=fixture(), same=fixture(), zoomed=fixture();
  at(typed(same).steps,0).title='Press the insert into the body';
  at(typed(zoomed).steps,0).views[0].r=[0,Math.sin(0.01),0,Math.cos(0.01)];
  assert.ok(ratchetGate(inside(same),inside(served),['fit']).carried.some(p=>p.code==='CAMERA_INSIDE_PART'));
  assert.ok(ratchetGate(inside(zoomed),inside(served),['fit']).added.some(p=>p.code==='CAMERA_INSIDE_PART'));
});

test('ratchet: the same poses written in another key order are the same scene', () => {
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  const served=fixture(), reordered=fixture();
  // A seated part's pose keys in another insertion order (a split teaching replays inputs in authored order).
  const initial=(reordered.stage as unknown as { initial: { pose: Record<string, number[]> } }).initial;
  initial.pose={'occ|b':[0,0,0],'occ|a':[0,0,0]};
  (served.stage as unknown as { initial: { pose: Record<string, number[]> } }).initial.pose={'occ|a':[0,0,0],'occ|b':[0,0,0]};
  const r=ratchetGate(gated(reordered,colliding(reordered)),gated(served,colliding(served)),['fit']);
  assert.ok(r.carried.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(r.added.map(p=>p.code)));
  assert.ok(!r.added.some(p=>p.code==='MOTION_COLLISION'));
});

test('ratchet: a join whose id begins another join\'s keeps its own steps, in either id order', () => {
  // Rename the fixture's join and its steps to fit_x, so a join named fit is a prefix of it.
  const renamed=(f:ReturnType<typeof fixture>)=>{
    const raw=JSON.stringify(f.doc).replaceAll('js_fit','js_fit_x');
    const doc=JSON.parse(raw) as typeof f.doc, graph={...f.graph,joins:f.graph.joins.map(j=>({...j,id:'fit_x'}))};
    // The model's own tables, keyed by join id, follow the rename.
    const rekey=<T,>(value:T):T=>value instanceof Map?new Map([...value].map(([k,v])=>[k==='fit'?'fit_x':k,v])) as T:value;
    const samples=f.model.samples.map(sm=>Object.fromEntries(Object.entries(sm).map(([k,v])=>[k,rekey(v)])) as typeof sm);
    const model={...f.model,graph,walk:['fit_x'],samples,chainStart:new Map([['fit_x','fit_x']])};
    const g={...f,doc,graph,model,support:f.support.map(p=>({...p,join:'fit_x'}))};
    return { ...g, stage: (doc as { seq: { stageTimelines: { stage_build: unknown } } }).seq.stageTimelines.stage_build, steps: (doc as { seq: { steps: unknown[] } }).seq.steps } as unknown as ReturnType<typeof fixture>;
  };
  const colliding=(f:ReturnType<typeof fixture>)=>[{...at(f.support,0),status:'collision',collisions:[{part:'b',blocker:'a',phase:'seat',at:1}]}];
  for(const ids of [['fit','fit_x'],['fit_x','fit']]) {
    const served=renamed(fixture()), same=renamed(fixture());
    const unchanged=ratchetGate(gated(same,colliding(same)),gated(served,colliding(served)),ids);
    assert.ok(unchanged.carried.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(ids));
    assert.ok(!unchanged.added.some(p=>p.code==='MOTION_COLLISION'),JSON.stringify(ids));
  }
});

test('chapters: exact declared order passes, reopening and missing segments fail', () => {
  const f=fixture(); assert.deepEqual(checkChapters(f.context()),[]);
  f.doc.seq.stageOrder.push('stage_build');
  assert.ok(checkChapters(f.context()).some(p=>p.code==='STAGE_ORDER'));
  f.doc.seq.stageOrder=['stage_build']; f.stage.segments.pop();
  assert.ok(checkChapters(f.context()).some(p=>p.code==='STEP_TIMELINE_ORDER'));
});

test('chapters: an unnamed chapter uses shared size-neutral names, explicit chapters remain exact', () => {
  const f=fixture(); delete f.graph.joins[0]!.chapter;
  for(const length of [370,430]) {
    const sm={...f.model.samples[0]!,nodes:new Map(f.model.samples[0]!.nodes)};
    sm.nodes.set('fit',{...sm.nodes.get('fit')!,label:`HFSB5-2020-${length}`});
    f.model.samples.push(sm);
  }
  f.model.project.samples=[];
  f.stage.label='HFSB5-2020';
  assert.deepEqual(checkChapters(f.context()),[]);
  f.graph.joins[0]!.chapter='Declared chapter';
  assert.ok(checkChapters(f.context()).some(p=>p.code==='DECLARED_CHAPTERS'));
});

test('file admission resolves the owner from its registry, rather than the caller checkout', () => {
  const root=path.resolve(import.meta.dirname,'../..');
  assert.equal(guideOwnerRoot(path.join(root,'variants/_sequence/fixture.json')),root);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'joins-gate-owner-'));
  try {
    fs.mkdirSync(path.join(dir,'core')); fs.writeFileSync(path.join(dir,'core/datasets.registry.json'),'{}');
    assert.equal(guideOwnerRoot(path.join(dir,'variants/_joins/fixture/graph.json')),dir);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('offsets: one result offset passes, split results and a track start teleport fail', () => {
  const f=fixture(); assert.deepEqual(checkOffsets(f.context()),[]);
  f.stage.segments[0].tracks[0].to=[0,0,8];
  assert.ok(checkOffsets(f.context()).some(p=>p.code==='RESULT_SPLIT'&&p.step==='js_fit'&&p.part==='occ|b'));
  // Unequal model offsets on an ordinary place join do not declare a mechanism.
  const poses=f.model.samples[0]?.posesAfter.get('fit'); assert.ok(poses);
  must(f.model.samples[0],'sample').posesAfter.set('fit',new Map(poses).set('b',[0,0,8]));
  assert.ok(checkOffsets(f.context()).some(p=>p.code==='RESULT_SPLIT'&&p.step==='js_fit'&&p.part==='occ|b'));
  f.stage.segments[1].tracks=[{...f.stage.segments[0].tracks[0],id:'jump',from:[0,0,20],to:[0,0,0]}];
  assert.ok(checkOffsets(f.context()).some(p=>p.code==='TRACK_START_JUMP'));
});

test('a chained arrival forms its result at the displayed finish, while intermediate track continuity still binds', () => {
  const f=fixture(); f.steps[1]!.continues=true;
  f.stage.segments[0].tracks[0].to=[0,0,8];
  f.stage.segments[1].tracks=[{...f.stage.segments[0].tracks[0],id:'final',from:[0,0,8],to:[0,0,0]}];
  assert.deepEqual(checkOffsets(f.context()),[]);
  f.stage.segments[1].tracks[0].from=[0,0,7];
  assert.ok(checkOffsets(f.context()).some(p=>p.code==='TRACK_START_JUMP'));
  f.stage.segments[1].tracks[0].from=[0,0,8]; f.stage.segments[1].tracks[0].to=[0,0,8];
  assert.ok(checkOffsets(f.context()).some(p=>p.code==='RESULT_SPLIT'));
});

test('visibility: receivers and arrivals pass, unused reveals fail', () => {
  const f=fixture(); assert.deepEqual(checkVisibility(f.context()),[]);
  f.model.samples[0]!.owner.delete('b');
  assert.ok(checkVisibility(f.context()).some(p=>p.code==='REVEALED_NEVER_USED'));
});

test('copy: useful hardware dimensions pass, identifiers, CAD suffixes, tags and process wording fail', () => {
  const f=fixture(); f.steps[0]!.title='Install the M3x8 screw';
  assert.deepEqual(checkCopy(f.context()),[]);
  for(const text of ['Fit occ_deadbeef','Install the clip x20','Fit [a] corner','Preparation in progress']) {
    f.steps[0]!.title=text;
    assert.ok(checkCopy(f.context()).some(p=>p.field?.endsWith('.title')),text);
  }
  f.steps[0]!.title='Fit the 300 mm panel';
  f.model.project.space.dimensions=[{id:'width',min:250,max:350,step:50,default:300}];
  assert.ok(checkCopy(f.context()).some(p=>p.code==='BUILD_DIMENSION'));
  f.steps[0]!.title='Fit the FAM1 panel'; f.model.project.space.axes=[{id:'family',values:['FAM1']}];
  assert.ok(checkCopy(f.context()).some(p=>p.code==='CONFIGURATION_CODE'));
});

test('R7: the guide gate refuses bad display case and plural counted names through validateCopy', () => {
  const f=fixture();
  f.doc.seq.groups[0].name='flap rail a';
  f.stage.segments[0].sets=[{id:'pieces',name:'1x Corners',members:['occ|b']}];
  f.steps[0]!.title='Fit the knuckle c pin';
  const report=gateGuide(f.doc,f.graph,{model:f.model,support:f.support});
  assert.equal(report.ok,false);
  assert.ok(report.failures.some(p=>p.code==='DISPLAY_CASE'));
  assert.ok(report.failures.some(p=>p.code==='DISPLAY_NUMBER'));
  f.doc.seq.groups[0].name='Flap rail A';
  f.stage.segments[0].sets[0].name='1x Corner';
  f.steps[0]!.title='Fit the knuckle C pin';
  assert.deepEqual(gateGuide(f.doc,f.graph,{model:f.model,support:f.support}).failures,[]);
});

test('the gate CLI returns located JSON and a failing exit code without changing the files', () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'joins-gate-'));
  try {
    const f=fixture(), file=path.join(dir,'guide.json'), before=JSON.stringify(f.doc);
    f.stage.segments[0].tracks[0].durationMs=600;
    const saved=JSON.stringify(f.doc); fs.writeFileSync(file,saved);
    const result=spawnSync(process.execPath,['scripts/joins.ts','gate',file],{cwd:path.resolve(import.meta.dirname,'../..'),encoding:'utf8'});
    assert.equal(result.status,1,result.stderr);
    const report=JSON.parse(result.stdout);
    assert.equal(report.ok,false);
    assert.ok(report.failures.some((p:Json)=>p.rule==='timing'&&p.stage==='stage_build'&&p.step==='js_fit'));
    assert.equal(fs.readFileSync(file,'utf8'),saved);
    assert.notEqual(saved,before);
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('mismatched graph revisions and malformed timelines fail rather than crash or pass', () => {
  const f=fixture(); f.doc.seq.authority={joinGraphRev:99};
  assert.ok(gateGuide(f.doc,f.graph,{model:f.model,support:f.support}).failures.some(p=>p.code==='GRAPH_REV_MISMATCH'));
  f.doc.seq.stageTimelines=null;
  assert.equal(gateGuide(f.doc).ok,false);
});

function statePatternFixture(kind: 'held' | 'backed-out' | 'short') {
  const f = fixture(), sm = must(f.model.samples[0], 'sample');
  const join = must(f.graph.joins[0], 'join'), input = must(join.inputs?.[0], 'input');
  const inst = must(sm.nodes.get('fit')?.instances[0], 'instance'), arrival = must(inst.arrivals[0], 'arrival');
  if (kind === 'short') { input.short = 1; arrival.short = 1; }
  else { input.held = true; arrival.held = true; }
  const operation: Operation = {
    key: 'fit', join: 'fit', instance: 'fit#0', input: 0, order: 0, sub: 0, kind: 'place',
    movers: ['b'], hinge: null, frame: [0, 0, 0], start: { offset: [0, 0, 5], angle: 0 }, end: { offset: [0, 0, 1], angle: 0 },
    phases: [{ kind: 'line', from: { offset: [0, 0, 5], angle: 0 }, to: { offset: [0, 0, 1], angle: 0 }, permits: { seat: true, deflection: false, thread: true }, label: 'stopped short', weight: 1 }],
    screw: false, ...(kind !== 'short' ? { fastenerState: kind } : {}), stack: null, unit: null, returns: false, present: ['a'], displaced: [],
  };
  sm.operations.set('fit', [operation]);
  sm.posesAfter.set('fit', new Map(must(sm.posesAfter.get('fit'), 'poses')).set('b', [0, 0, 1]));
  f.track.to = [0, 0, 1];
  return f;
}

for (const state of ['held', 'backed-out'] as const) test(`offsets: retained fastener ${state} uses its exact checked result pattern`, () => {
  const f = statePatternFixture(state);
  assert.deepEqual(checkOffsets(f.context()).filter(p => p.code === 'RESULT_SPLIT'), []);
  f.track.to = [0, 0, 2];
  assert.ok(checkOffsets(f.context()).some(p => p.code === 'RESULT_SPLIT'), 'declared retention is no exemption for a wrong rendered pose');
});

test('offsets: a declared short input uses its exact checked result pattern', () => {
  const f = statePatternFixture('short');
  assert.deepEqual(checkOffsets(f.context()).filter(p => p.code === 'RESULT_SPLIT'), []);
  f.track.to = [0, 0, 2];
  assert.ok(checkOffsets(f.context()).some(p => p.code === 'RESULT_SPLIT'), 'a short input still must match its checked displacement');
});

test('chapters: a render-only smart declaration introduces no reader chapter', () => {
  const f = fixture();
  f.graph.joins.push({ id: 'diagram', verb: 'smart', descriptor: 'fixture/belt', name: 'Belt diagram', chapter: 'Diagram context' });
  assert.deepEqual(checkChapters(f.context()), []);
  // Physical reader work still needs its real chapter in the compiled guide.
  f.graph.joins.push({ id: 'inspect', verb: 'inspect', base: { result: 'fit' }, parts: [{ occ: ['a'] }], chapter: 'Inspect the fit' });
  assert.ok(checkChapters(f.context()).some(p => p.code === 'DECLARED_CHAPTERS'));
});


test('configured physical checks retain wrapped samples by their evaluated configuration key', () => {
  const f = fixture();
  const original = must(f.model.samples[0], 'sample').sample;
  original.key = 'fixture=250';
  original.family = 'fixture';
  must(f.model.samples[0], 'sample').sample = { ...original };
  f.track.to = [0, 0, 2];
  assert.ok(checkOffsets(f.context()).some(p => p.code === 'RESULT_SPLIT'), 'a wrapped configured sample still gets the result-pose check');
  assert.ok(checkMotion(gateContext(f.doc, f.graph, { model: f.model, support: [] })).some(p => p.code === 'MOTION_UNPROVEN'), 'a wrapped configured operation still needs motion evidence');
});

test('a different evaluated size is not selected solely by its family or object wrapper', () => {
  const f = fixture();
  const original = must(f.model.samples[0], 'sample').sample;
  original.key = 'fixture=250';
  original.family = 'fixture';
  must(f.model.samples[0], 'sample').sample = { ...original, key: 'fixture=300' };
  f.track.to = [0, 0, 2];
  assert.ok(!checkOffsets(f.context()).some(p => p.code === 'RESULT_SPLIT'));
  assert.ok(!checkMotion(gateContext(f.doc, f.graph, { model: f.model, support: [] })).some(p => p.code === 'MOTION_UNPROVEN'));
});

test('result and visibility evidence is read only in the configurations a compiled row plays in', () => {
  const f = fixture();
  f.track.to = [0, 0, 2];
  const played = (samples: string[]) => gateContext(f.doc, f.graph, { model: f.model, support: f.support, compiledCopy: { doc: f.doc, steps: [{ key: 'js_fit', samples }, { key: 'js_fit_b2', samples }] } });
  assert.ok(checkOffsets(played(['fixture'])).some(p => p.code === 'RESULT_SPLIT'), 'a row played in the checked configuration is still checked');
  assert.ok(!checkOffsets(played(['another build'])).some(p => p.code === 'RESULT_SPLIT'), 'a row another build plays is not judged in this one');
  f.track.to = [0, 0, 0];
  (f.model.samples[0] as unknown as { owner: Map<string, unknown> }).owner.delete('b');
  assert.ok(checkVisibility(played(['fixture'])).some(p => p.code === 'REVEALED_NEVER_USED'));
  assert.ok(!checkVisibility(played(['another build'])).some(p => p.code === 'REVEALED_NEVER_USED'));
});

test('offsets do not search future arrivals for already correct stationary parts', () => {
  const f = fixture(), sm = must(f.model.samples[0], 'sample');
  const witnesses = Array.from({length: 80}, (_, i) => 'witness_' + i);
  (f.stage as { initial: { visible: string[] } }).initial.visible.push(...witnesses.map(p => 'occ|' + p));
  for (const p of witnesses) sm.sample.occIds.add(p);
  sm.posesBefore = new Map([['fit', new Map()]]);
  const context = f.context();
  let futureReads = 0;
  const later = must(context.records[1], 'later record').segment, tracks = later.tracks;
  Object.defineProperty(later, 'tracks', {get() { futureReads++; return tracks; }});
  assert.deepEqual(checkOffsets(context), []);
  assert.ok(futureReads <= 12, `already checked parts need no future search, read ${futureReads} times`);
  sm.posesBefore.set('fit', new Map([['witness_0', [0, 0, 10]]]));
  assert.ok(checkOffsets(context).some(p => p.code === 'PART_NOT_WHERE_CHECKED' && p.part === 'occ|witness_0'), 'a real stationary pose mismatch still fails');
});


interface PatchTestHarness {
  dataset: string
  servedFile: string
  sha: () => string
  rev: () => number
  run: (req: Record<string, unknown>) => Promise<{ ok: boolean; rev?: number; ms: Record<string, number>; scope?: { mode: string; impactedBuilds: number; totalBuilds: number }; problems?: { code: string; message?: string }[]; error?: string }>
  close: () => void
}

function createPatchParityHarness(): PatchTestHarness {
  const dataset = 'patch-parity';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-patch-parity-'));
  const projDir = path.join(root, 'project');
  const modelDir = path.join(projDir, 'model');
  fs.mkdirSync(path.join(modelDir, 'derived'), { recursive: true });
  fs.mkdirSync(path.join(projDir, 'guide'), { recursive: true });
  fs.writeFileSync(path.join(projDir, 'project.json'), JSON.stringify({
    format: 'builder-project-v1',
    id: dataset,
    registry: { projectLabel: 'Patch parity', label: 'Patch parity', instanced: true },
    settings: {},
  }));
  const part = (occId: string, geomId: string, name: string, group: string, x: number, y: number, z: number) => ({
    occId, geomId, componentId: `cmp_${geomId}`, name, comp: name,
    rel: [group, `${name}:1`], path: `Root:1+${group}+${name}:1`,
    m: [1, 0, 0, x / 10, 0, 1, 0, y / 10, 0, 0, 1, z / 10, 0, 0, 0, 1],
    c: [x, y, z],
  });
  const parts = [
    part('occ_base', 'geo_base', 'BasePlate', 'Main:1', 0, 0, 0),
    part('occ_opt_a', 'geo_opt_a', 'BracketA', 'OptA:1', 0, 0, 15),
    part('occ_opt_b', 'geo_opt_b', 'BracketB', 'OptB:1', 0, 0, 15),
    part('occ_cap', 'geo_cap', 'TopCap', 'Main:1', 0, 0, 26),
    part('occ_collar', 'geo_collar', 'Collar', 'Main:1', 0, 0, 34),
    part('occ_spare', 'geo_spare', 'SparePin', 'Main:1', 0, 0, 42),
    part('occ_far_base', 'geo_far_base', 'FarHousing', 'Far:1', 500, 500, 0),
    part('occ_far_x', 'geo_far_x', 'FarInsertX', 'FarX:1', 500, 500, 15),
    part('occ_far_y', 'geo_far_y', 'FarInsertY', 'FarY:1', 500, 500, 15),
  ];
  fs.writeFileSync(path.join(modelDir, 'manifest.json'), JSON.stringify({ main: { doc: dataset, variant: dataset, objects: {}, parts } }));
  fs.writeFileSync(path.join(modelDir, 'appearances.json'), '{}');
  fs.writeFileSync(path.join(modelDir, 'shared.glb'), '');
  const boxGeom = (hx: number, hy: number, hz: number) => ({ objects: [], nodes: [], bounds: [[-hx, -hy, -hz], [hx, hy, hz]], extentsMm: [hx * 2, hy * 2, hz * 2], vertices: 8, triangles: 12 });
  fs.writeFileSync(path.join(modelDir, 'derived', 'bbox_index.json'), JSON.stringify({
    format: 'monolith-studio-bbox-index-v2',
    geometries: {
      geo_base: boxGeom(10, 10, 5), geo_opt_a: boxGeom(5, 5, 5), geo_opt_b: boxGeom(5, 5, 5),
      geo_cap: boxGeom(5, 5, 3), geo_collar: boxGeom(5, 5, 2), geo_spare: boxGeom(3, 3, 4),
      geo_far_base: boxGeom(10, 10, 5), geo_far_x: boxGeom(5, 5, 5), geo_far_y: boxGeom(5, 5, 5),
    },
  }));
  fs.writeFileSync(path.join(modelDir, 'decision_matrix.json'), JSON.stringify({
    version: 1,
    axes: [
      { id: 'side', label: 'Side', values: [{ code: 'A', label: 'A', default: true }, { code: 'B', label: 'B' }] },
      { id: 'far', label: 'Far', values: [{ code: 'X', label: 'X', default: true }, { code: 'Y', label: 'Y' }] },
    ],
    dimensions: [],
    sections: [{ id: 'OPT', label: 'Options' }, { id: 'PARTS', label: 'Parts' }],
    rows: [
      { id: 'opt_side_a', name: 'option:side.A', section: 'OPT', kind: 'option', optAxis: 'side', optCode: 'A', cells: {} },
      { id: 'opt_side_b', name: 'option:side.B', section: 'OPT', kind: 'option', optAxis: 'side', optCode: 'B', cells: {} },
      { id: 'opt_far_x', name: 'option:far.X', section: 'OPT', kind: 'option', optAxis: 'far', optCode: 'X', cells: {} },
      { id: 'opt_far_y', name: 'option:far.Y', section: 'OPT', kind: 'option', optAxis: 'far', optCode: 'Y', cells: {} },
      { id: 'sub_opt_a', name: 'Opt A', section: 'PARTS', kind: 'subassembly', occurrences: ['occ_opt_a'], cells: { side: { A: 'need', B: 'out' } } },
      { id: 'sub_opt_b', name: 'Opt B', section: 'PARTS', kind: 'subassembly', occurrences: ['occ_opt_b'], cells: { side: { A: 'out', B: 'need' } } },
      { id: 'sub_far_x', name: 'Far X', section: 'PARTS', kind: 'subassembly', occurrences: ['occ_far_x'], cells: { far: { X: 'need', Y: 'out' } } },
      { id: 'sub_far_y', name: 'Far Y', section: 'PARTS', kind: 'subassembly', occurrences: ['occ_far_y'], cells: { far: { X: 'out', Y: 'need' } } },
    ],
  }));

  const envKeys = ['BUILDER_PROJECTS', 'JOINS_STORE_DIR', 'JOINS_SEQUENCE_DIR', 'MONOLITH_STUDIO_REVISION_DIR', 'MONOLITH_STUDIO_STATE_ROOT', 'JOINS_DEFLECTION_FILE'] as const;
  const savedEnv = new Map<string, string | undefined>(envKeys.map(k => [k, process.env[k]]));
  process.env['BUILDER_PROJECTS'] = projDir;
  process.env['JOINS_STORE_DIR'] = path.join(root, 'store');
  process.env['JOINS_SEQUENCE_DIR'] = path.join(root, 'served');
  process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(root, 'revs');
  process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(root, 'state');
  process.env['JOINS_DEFLECTION_FILE'] = path.join(root, 'deflection.json');
  fs.mkdirSync(path.join(root, 'served'), { recursive: true });

  const initial: Graph = {
    format: 'monolith-join-graph-v2',
    dataset,
    rev: 0,
    positions: {},
    presentation: {
      steps: {
        mount: { title: 'Fit the bracket and cap' },
        cap_lock: { title: 'Seat the collar' },
        far_mount: { title: 'Mount the far insert' },
      },
    },
    joins: [
      {
        id: 'mount', verb: 'join', chapter: 'Main Assembly',
        base: { part: { occ: ['occ_base'] } },
        inputs: [
          { part: { occ: ['occ_opt_a', 'occ_opt_b'] }, how: { kind: 'place', dir: '+z', distance: 20 } },
          { part: { occ: ['occ_cap'] }, how: { kind: 'place', dir: '+z', distance: 25 } },
        ],
      },
      {
        id: 'cap_lock', verb: 'join', chapter: 'Main Assembly',
        base: { result: 'mount' },
        inputs: [{ part: { occ: ['occ_collar'] }, how: { kind: 'place', dir: '+z', distance: 15 } }],
      },
      {
        id: 'far_mount', verb: 'join', chapter: 'Far Module',
        base: { part: { occ: ['occ_far_base'] } },
        inputs: [{ part: { occ: ['occ_far_x', 'occ_far_y'] }, how: { kind: 'place', dir: '+z', distance: 20 } }],
      },
    ],
  };
  let currentRev = commitGraph(dataset, 0, () => initial, { op: 'fixture', reason: 'Seed patch parity graph.' }).rev;
  const servedFile = path.join(root, 'served', `${dataset}.json`);

  return {
    dataset,
    servedFile,
    sha: () => crypto.createHash('sha256').update(fs.readFileSync(servedFile)).digest('hex'),
    rev: () => currentRev,
    async run(req: Record<string, unknown>) {
      const answer = await handle({ dataset, ...req } as Parameters<typeof handle>[0]);
      if (answer.ok && typeof answer['rev'] === 'number') currentRev = answer['rev'];
      return answer;
    },
    close() {
      for (const [k, v] of savedEnv) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}


test('full gate reuses checked graph without duplicate checkGraph and proofInputIdentity invalidates deterministically', async () => {
  const h = createPatchParityHarness();
  const savedCadRoot = process.env['JOINS_CAD_SOURCE_ROOT'];
  try {
    const beforeFresh = checkCounters.fresh;
    const gated = await h.run({ op: 'gate' });
    assert.equal(gated.ok, true, JSON.stringify(gated.problems ?? gated.error));
    assert.equal(checkCounters.fresh - beforeFresh, 1, 'full gate checks the graph once and reuses it in compileNow');

    const project = await loadProject(h.dataset);
    const baseId = proofInputIdentity(project);
    assert.equal(proofInputIdentity(project), baseId, 'memoized proofInputIdentity is stable when inputs are unchanged');

    const omFile = path.join(storePaths(h.dataset).dir, 'omissions.json');
    fs.writeFileSync(omFile, JSON.stringify({ rev: 1, omissions: [] }));
    const afterOmission = proofInputIdentity(project);
    assert.notEqual(afterOmission, baseId, 'omissions change invalidates proofInputIdentity');

    const cadRoot = path.dirname(path.dirname(h.servedFile));
    const stepFile = path.join(cadRoot, 'part.step');
    const stepContent = 'ISO-10303-21;\nEND-ISO-10303-21;\n';
    fs.writeFileSync(stepFile, stepContent);
    const stepSha = crypto.createHash('sha256').update(stepContent).digest('hex');
    const modelDir = path.join(cadRoot, 'project', 'model');
    fs.writeFileSync(path.join(modelDir, 'cad_sources.json'), JSON.stringify({
      schema: 'studio-cad-sources-v1',
      files: { 'part.step': { name: 'part.step', sha256: stepSha } },
      occurrences: { occ_base: { file: 'part.step', path: 'Root:1+BasePlate:1' } },
    }));
    process.env['JOINS_CAD_SOURCE_ROOT'] = cadRoot;
    const withCad = proofInputIdentity(project);
    assert.notEqual(withCad, afterOmission, 'adding cad_sources.json and CAD root invalidates memoized sources');
    assert.equal(proofInputIdentity(project), withCad, 'memoized native CAD sources stay stable');

    fs.writeFileSync(stepFile, stepContent + '/* edited */\n');
    assert.notEqual(proofInputIdentity(project), withCad, 'editing a discovered CAD STEP file invalidates proofInputIdentity');
  } finally {
    if (savedCadRoot === undefined) delete process.env['JOINS_CAD_SOURCE_ROOT'];
    else process.env['JOINS_CAD_SOURCE_ROOT'] = savedCadRoot;
    h.close();
  }
});

test('Timeline, Snapshot, PartSet and BitBuilder preserve versioned history, immutability and bitset ops', () => {
  const tl = new Timeline<number>();
  assert.equal(tl.version, 0); assert.equal(tl.size, 0); assert.equal(tl.get('a'), undefined); assert.equal(tl.has('a'), false);
  const v0 = tl.view(); assert.equal(v0.size, 0); assert.equal(v0.get('a'), undefined);
  tl.set('a', 1); tl.set('a', 1); assert.equal(tl.version, 1); assert.equal(tl.size, 1);
  const v1 = tl.view(); assert.equal(tl.view(), v1);
  tl.set('b', 2); tl.set('a', 3); tl.set('a', 4); tl.set('a', 5);
  const v5 = tl.view(); assert.equal(v5.get('a'), 5); assert.equal(tl.valueAt('a', 3), 3); assert.equal(tl.valueAt('a', 0), undefined);
  assert.equal(tl.delete('missing'), false); assert.equal(tl.delete('a'), true); assert.equal(tl.delete('a'), false);
  const vDel = tl.view(); assert.equal(vDel.has('a'), false); assert.deepEqual([...vDel.keys()], ['b']);
  tl.set('a', 9); assert.deepEqual([...tl.view().entries()], [['b', 2], ['a', 9]]);
  assert.deepEqual([...v5.keys()], ['a', 'b']); assert.deepEqual([...v5.values()], [5, 2]);
  const seen: [string, number][] = []; v5.forEach((val, key) => seen.push([key, val])); assert.deepEqual(seen, [['a', 5], ['b', 2]]);
  assert.throws(() => (v5 as Map<string, number>).set('c', 1), /read only/);
  assert.throws(() => (v5 as Map<string, number>).delete('a'), /read only/);
  assert.throws(() => (v5 as Map<string, number>).clear(), /read only/);
  const lazySnap = new Snapshot<number>(k => k === 'x' ? 7 : undefined, () => ['x']);
  assert.equal(lazySnap.size, 1); assert.equal(lazySnap.has('x'), true);
  const fnSnap = new Snapshot<number>(k => k === 'x' ? 7 : undefined, () => ['x'], () => 1);
  assert.equal(fnSnap.size, 1);
  tl.clear(); assert.equal(tl.size, 0); assert.deepEqual([...tl], []);

  const table = new PartTable(Array.from({ length: 70 }, (_, i) => `p${i}`));
  sharingParts(() => {
    const s1 = PartSet.of(['p1', 'p35', 'p66']), s2 = PartSet.of(['p35', 'p66', 'p67']);
    const b = new BitBuilder(s1, table).add('p2').delete('p1');
    assert.deepEqual([...b.freeze()], ['p2', 'p35', 'p66']);
    assert.deepEqual([...s1.without(s2)], ['p1']);
    assert.deepEqual([...s1.union(s2)], ['p1', 'p35', 'p66', 'p67']);
    const b4 = new BitBuilder(undefined, table).addIntersect4(s1, s2, s1, s2);
    assert.deepEqual([...b4.freeze()], ['p35', 'p66']);
    b4.deleteSpan(PartSet.of(['p35'])).addWhere(s1, p => p === 'p1');
    assert.deepEqual([...b4.freeze()], ['p1', 'p66']);
    const rem: string[] = [], add: string[] = [];
    s1.forEachDiff(s2, p => rem.push(p), p => add.push(p));
    assert.deepEqual(rem, ['p1']); assert.deepEqual(add, ['p67']);
  }, table);
});

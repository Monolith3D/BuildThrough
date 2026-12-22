// Negative controls for every write-sequence rule. No CAD worker or live server is used.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { checkCameras, checkFocusShown, checkMotion, checkTiming, checkChapters, checkOffsets, checkVisibility, checkCopy, gateContext, gateGuide, GATE_RULES, guideOwnerRoot, ratchetGate } from '../../server/joins/gate.ts';
import { gizmoView, gizmoViews, viewTurn } from '../../core/gizmo-views.ts';
import { cameraInside } from '../../server/joins/camera_check.ts';
import { builderCamera } from '../../server/joins/framing.ts';
import type { Graph } from '../../server/joins/model.ts';
import { SCOPE_BASELINE_FORMAT, computeSpatialScope, diffBaselineSamples, graphDiff, parseScope, readScopeBaseline, sampleSig } from '../../server/joins/scope.ts';
import { referencesOf } from '../../server/joins/vars.ts';
import { enableBackgroundProof, proofIdle, proofQueue, runProof, scheduleProof } from '../../server/joins/proof.ts';
import type { Operation } from '../../server/joins/operations.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { physicalIdentity } from '../../server/joins/geometry.ts';
import { checkCounters, handle, openFailuresOf, proofInputIdentity } from '../../server/joins/api.ts';
import { maxPatchSamples } from '../../server/joins/patch.ts';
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

test('cameras: gizmo membership and flipped views share core/gizmo-views without false passes or false positives', () => {
  // Every canonical gizmo view across all six grounds passes VIEW_NOT_GIZMO without false positives.
  for (const v of gizmoViews()) {
    const f = fixture();
    must(f.steps[0], 'step').views = { 0: { r: [...v.r] } };
    assert.deepEqual(checkCameras(f.context()).filter(p => p.code === 'VIEW_NOT_GIZMO'), [], v.name);
  }
  // A 3-decimal rounded unit view within norm slack and name tolerance passes without false positives.
  const rounded = fixture();
  must(rounded.steps[0], 'step').views = { 0: { r: [0, 0, 0, 0.9994] } };
  assert.deepEqual(checkCameras(rounded.context()), []);
  // A 2.4-degree off-axis quaternion previously accepted by the removed duplicate snap generator fails on step and cover views.
  const bogus = [-0.209114, 0.181556, 0.465873, 0.8404];
  const badStep = fixture();
  must(badStep.steps[0], 'step').views = { 0: { r: bogus } };
  assert.ok(checkCameras(badStep.context()).some(p => p.code === 'VIEW_NOT_GIZMO' && p.field === 'views.0'));
  for (const badCover of [bogus, [0, 0, 0, 0], [0, 0, 0, 2]]) {
    const coverCase = fixture();
    must(coverCase.steps[0], 'step').cover = { views: { 0: { r: badCover } } };
    assert.ok(checkCameras(coverCase.context()).some(p => p.code === 'VIEW_NOT_GIZMO' && p.field === 'cover.views.0'), JSON.stringify(badCover));
  }
  // Flipped views follow the real scene-space turn (FRONT+TOP flipped becomes FRONT+BOTTOM@R180, and FRONT+BOTTOM@R180 flipped becomes FRONT+TOP).
  const frontTop = must(gizmoView('FRONT+TOP'), 'FRONT+TOP');
  const frontBottomFlipped = must(gizmoView('FRONT+BOTTOM@R180'), 'FRONT+BOTTOM@R180');
  const upsideDown = fixture();
  must(upsideDown.steps[0], 'step').views = { 0: { r: [...frontTop], f: 1, ground: { face: 'BOTTOM', reason: 'The body stands on its base' } } };
  const upsideDownCodes = new Set(checkCameras(upsideDown.context()).map(p => p.code));
  assert.ok(upsideDownCodes.has('GROUND_VIEW_INVALID') && upsideDownCodes.has('VIEW_BELOW_BENCH'), JSON.stringify([...upsideDownCodes]));
  const uprightFlipped = fixture();
  must(uprightFlipped.steps[0], 'step').views = { 0: { r: [...frontBottomFlipped], f: 1, ground: { face: 'BOTTOM', reason: 'The body stands on its base' } } };
  assert.deepEqual(checkCameras(uprightFlipped.context()), []);
  // cameraInside uses the same scene-space flipped turn so it catches true camera-in-part hits and avoids false positives.
  const boxOf = (c: readonly [number, number, number], half: number) => ({ min: [c[0] - half, c[1] - half, c[2] - half] as [number, number, number], max: [c[0] + half, c[1] + half, c[2] + half] as [number, number, number] });
  const focusBox = boxOf([0, 0, 0], 10);
  const focusCorners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => [i & 1 ? 10 : -10, i & 2 ? 10 : -10, i & 4 ? 10 : -10] as [number, number, number]);
  const trueCam = must(builderCamera(focusCorners, viewTurn({ r: frontTop, f: 1 }), 0.2), 'true flipped camera').camera;
  const wrongCam = must(builderCamera(focusCorners, must(gizmoView('BACK+TOP'), 'BACK+TOP'), 0.2), 'wrong Y-flip camera').camera;
  const insideAt = (obstacleCenter: readonly [number, number, number]) => {
    const f = fixture();
    must(f.steps[0], 'step').views = { 0: { r: [...frontTop], f: 1, z: 0.2 } };
    must(f.steps[0], 'step').focus = ['occ|a'];
    (f.stage as { initial: { visible: string[] } }).initial.visible = ['occ|a', 'occ|obs'];
    const seats = new Map([
      ['a', { box: focusBox, world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }],
      ['b', { box: boxOf([5, 0, 0], 2), world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }],
      ['obs', { box: boxOf(obstacleCenter, 12), world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] }],
    ]);
    const sm = must(f.model.samples[0], 'sample');
    sm.sample.occIds = new Set(['a', 'b', 'obs']);
    (sm.sample as unknown as { seat: (id: string) => unknown }).seat = (id: string) => seats.get(id);
    return cameraInside(f.doc, f.model);
  };
  assert.ok(insideAt(trueCam).some(hit => hit.part === 'occ|obs'), 'catches an obstacle at the true flipped camera position');
  assert.deepEqual(insideAt(wrongCam), [], 'does not falsely flag an obstacle at the wrong Y-flip camera position');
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

test('spatial scoping selects direct, downstream, and motion-envelope overlapping joins and distinct local builds, failing closed on global edits or missing bounds', () => {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: [x0, y0, z0] as [number, number, number], max: [x1, y1, z1] as [number, number, number] });
  const occ = (id: string, name: string, b: ReturnType<typeof box>) => ({ occId: id, name, path: ['Root:1', name + ':1'], box: b, center: [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2] as [number, number, number], world: [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] });
  const occs = new Map([
    ['a', occ('a', 'BaseA', box(0, 0, 0, 20, 20, 20))],
    ['b_opt1', occ('b_opt1', 'JointB1', box(0, 0, 20, 20, 20, 40))],
    ['b_opt2', occ('b_opt2', 'JointB2', box(0, 0, 20, 20, 20, 40))],
    ['c_near', occ('c_near', 'NearPlate', box(0, 0, 55, 20, 20, 65))],
    ['d_down', occ('d_down', 'CapD', box(0, 0, 40, 20, 20, 45))],
    ['far_1', occ('far_1', 'FarX1', box(500, 500, 0, 520, 520, 20))],
    ['far_2', occ('far_2', 'FarX2', box(500, 500, 0, 520, 520, 20))],
    ['far_3', occ('far_3', 'FarY1', box(500, 600, 0, 520, 620, 20))],
    ['far_4', occ('far_4', 'FarY2', box(500, 600, 0, 520, 620, 20))],
  ]);
  const makeSample = (zOpt: 'z1' | 'z2', fx: 'x1' | 'x2', fy: 'y1' | 'y2') => {
    const ids = new Set(['a', zOpt === 'z1' ? 'b_opt1' : 'b_opt2', 'c_near', 'd_down', fx === 'x1' ? 'far_1' : 'far_2', fy === 'y1' ? 'far_3' : 'far_4']);
    const key = `fx=${fx},fy=${fy},z=${zOpt}`, label = `${zOpt} ${fx} ${fy}`;
    return { key, label, family: key, code: key, stored: true, params: { z: zOpt, fx, fy }, occIds: ids, seat: (id: string) => ids.has(id) ? occs.get(id) : undefined, seatsHash: key };
  };
  const samples = [
    makeSample('z1', 'x1', 'y1'), makeSample('z1', 'x1', 'y2'), makeSample('z1', 'x2', 'y1'), makeSample('z1', 'x2', 'y2'),
    makeSample('z2', 'x1', 'y1'), makeSample('z2', 'x1', 'y2'), makeSample('z2', 'x2', 'y1'), makeSample('z2', 'x2', 'y2'),
  ];
  const project = {
    dataset: 'scoped-fixture', root: process.cwd(), contentHash: 'c1', directionalHash: 'd1',
    space: { axes: [{ id: 'z', values: ['z1', 'z2'] }, { id: 'fx', values: ['x1', 'x2'] }, { id: 'fy', values: ['y1', 'y2'] }], dimensions: [] },
    occ: occs, samples, checkSamples: new Map(samples.map(s => [s.family, s])), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map(),
  } as unknown as Parameters<typeof computeSpatialScope>[0];
  const before: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'scoped-fixture', rev: 1, positions: {}, presentation: {},
    joins: [
      { id: 'base_a', verb: 'given', parts: [{ occ: ['a'] }] },
      { id: 'fit_b', verb: 'join', base: { result: 'base_a' }, inputs: [{ part: { occ: ['b_opt1', 'b_opt2'] }, how: { kind: 'place', dir: '+z', distance: 25 } }] },
      { id: 'fit_d', verb: 'join', base: { result: 'fit_b' }, inputs: [{ part: { occ: ['d_down'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
      { id: 'near_j', verb: 'join', base: { result: 'base_a' }, inputs: [{ part: { occ: ['c_near'] }, how: { kind: 'place', dir: '+x', distance: 10 } }] },
      { id: 'far_j', verb: 'join', base: { result: 'base_a' }, inputs: [{ part: { occ: ['far_1', 'far_2', 'far_3', 'far_4'] }, how: { kind: 'place', dir: '+z', distance: 10 } }] },
    ],
  };
  const after = structuredClone(before);
  after.rev = 2;
  must(must(after.joins[1], 'fit_b').inputs?.[0], 'input').how.distance = 30;
  const scoped = computeSpatialScope(project, before, after, { requested: null, seedJoins: ['fit_b'] });
  assert.equal(scoped.mode, 'scoped');
  assert.ok(scoped.joins.has('fit_b'), 'direct edited join is included');
  assert.ok(scoped.joins.has('fit_d'), 'downstream join using fit_b is included');
  assert.ok(scoped.joins.has('near_j'), 'non-participant join inside motion envelope (20..70 overlaps 55..65) is included spatially');
  assert.ok(scoped.spatialJoins.has('near_j'), 'near_j was brought in by spatial overlap');
  assert.ok(!scoped.joins.has('far_j'), 'far-away unrelated join is skipped');
  assert.equal(scoped.samples.length, 2, '8 builds deduplicate to 2 geometrically distinct local Z-joint neighborhoods');
  const full = computeSpatialScope(project, before, after, { requested: 'full', seedJoins: ['fit_b'] });
  assert.equal(full.mode, 'full');
  assert.equal(full.samples.length, 8);
  assert.equal(full.joins.size, 5);
  const configDiff = diffBaselineSamples(project, { format: SCOPE_BASELINE_FORMAT, rev: 1, graphSha: null, contentHash: 'c0', directionalHash: 'd1', samples: Object.fromEntries(samples.slice(0, 4).map(s => [s.key, sampleSig(project, s as never)])) }, samples as never);
  assert.equal(configDiff.newSamples.size, 4);
  assert.deepEqual([...configDiff.newParts], ['b_opt2']);
  const expanded = computeSpatialScope(project, before, before, { requested: null, seedParts: configDiff.newParts, newSampleKeys: configDiff.newSamples });
  assert.equal(expanded.mode, 'scoped');
  assert.ok(expanded.joins.has('fit_b') && expanded.joins.has('near_j') && !expanded.joins.has('far_j'));
  assert.equal(expanded.samples.length, 1, 'only the 1 distinct new z2 geometry is needed among the 4 new builds');
  const globalAfter = { ...after, covers: [{ z: 'z1' }] };
  assert.equal(computeSpatialScope(project, before, globalAfter).mode, 'full', 'global covers change fails closed to full');
  const missingBox = new Map(occs);
  missingBox.set('b_opt1', { ...must(occs.get('b_opt1'), 'b_opt1'), box: undefined as never });
  const missingSamples = samples.map(s => ({ ...s, seat: (id: string) => s.occIds.has(id) ? missingBox.get(id) : undefined }));
  assert.equal(computeSpatialScope({ ...project, occ: missingBox, samples: missingSamples } as never, before, after, { seedJoins: ['fit_b'] }).mode, 'full', 'missing bounds fail closed to full');
  assert.equal(parseScope(undefined), null);
  assert.equal(parseScope('scoped'), 'scoped');
  assert.equal(parseScope('full'), 'full');
  assert.throws(() => parseScope('invalid'));
});

test('gateGuide respects onlyJoins and onlySamples without missing in-scope failures', () => {
  const f = fixture();
  f.track.to = [0, 0, 2];
  const inScope = gateGuide(f.doc, f.graph, { model: f.model, support: f.support, onlyJoins: new Set(['fit']), onlySamples: new Set([must(f.model.samples[0], 'sample').sample.key]) });
  assert.ok(inScope.failures.some(p => p.code === 'RESULT_SPLIT'), 'in-scope failure is caught');
  const outScope = gateGuide(f.doc, f.graph, { model: f.model, support: f.support, onlyJoins: new Set(['other']), onlySamples: new Set([must(f.model.samples[0], 'sample').sample.key]) });
  assert.ok(!outScope.failures.some(p => p.code === 'RESULT_SPLIT'), 'out-of-scope join is skipped');
  // Camera checks also preserve full vs scoped join coverage for the consolidated gizmo-view rule.
  const cam = fixture();
  must(cam.steps[0], 'step').views = { 0: { r: [-0.209114, 0.181556, 0.465873, 0.8404] } };
  const camIn = gateGuide(cam.doc, cam.graph, { model: cam.model, support: cam.support, onlyJoins: new Set(['fit']) });
  const camOut = gateGuide(cam.doc, cam.graph, { model: cam.model, support: cam.support, onlyJoins: new Set(['other']) });
  const camFull = gateGuide(cam.doc, cam.graph, { model: cam.model, support: cam.support });
  assert.ok(camIn.failures.some(p => p.code === 'VIEW_NOT_GIZMO'), 'in-scope camera failure is caught');
  assert.ok(!camOut.failures.some(p => p.code === 'VIEW_NOT_GIZMO'), 'out-of-scope camera failure is skipped');
  assert.ok(camFull.failures.some(p => p.code === 'VIEW_NOT_GIZMO'), 'full gate catches the camera failure');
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

test('incremental patched build matches full build SHA-256 byte-for-byte across text, camera, label, teaching and distance edits', async () => {
  const h = createPatchParityHarness();
  try {
    const init = await h.run({ op: 'build', expectedRev: h.rev(), scope: 'full', sizes: false });
    assert.equal(init.ok, true, JSON.stringify(init.problems ?? init.error));
    assert.ok(fs.existsSync(storePaths(h.dataset).patchCache), 'full build persists patch cache');

    const edits: { name: string; req: Record<string, unknown> }[] = [
      { name: 'set-text', req: { op: 'set-text', id: 'mount', title: 'Install the bracket and cap', body: 'Seat both parts flush.' } },
      { name: 'set-camera', req: { op: 'set-camera', id: 'mount', camera: { view: 'FRONT+RIGHT+TOP', zoom: 1.2, focus: [{ part: { occ: ['occ_base', 'occ_cap'] } }], reason: 'Frame the bracket seat' } } },
      { name: 'set-label', req: { op: 'set-label', id: 'mount', input: 0, label: 'Side bracket' } },
      { name: 'set-teaching-split', req: { op: 'batch', ops: [{ op: 'set-teaching', id: 'mount', teaching: { batches: [[0], [1]] } }, { op: 'set-text', id: 'mount', heads: ['Seat the top cap'] }] } },
      { name: 'set-teaching-reorder', req: { op: 'set-teaching', id: 'mount', teaching: { batches: [[1], [0]] } } },
      { name: 'edit-distance', req: { op: 'edit', id: 'mount', set: { inputs: [{ part: { occ: ['occ_opt_a', 'occ_opt_b'] }, how: { kind: 'place', dir: '+z', distance: 35 } }, { part: { occ: ['occ_cap'] }, how: { kind: 'place', dir: '+z', distance: 25 } }] } } },
    ];

    for (const { name, req } of edits) {
      const write = await h.run({ ...req, expectedRev: h.rev(), reason: `Verify incremental patch for ${name}` });
      assert.equal(write.ok, true, `${name} write failed: ${JSON.stringify(write.problems ?? write.error)}`);
      const patched = await h.run({ op: 'build', expectedRev: h.rev(), sizes: false });
      assert.equal(patched.ok, true, `${name} patched build failed: ${JSON.stringify(patched.problems ?? patched.error)}`);
      assert.equal(patched.scope?.mode, 'scoped', `${name} should build in scoped mode`);
      const expectedBuilds = name.startsWith('set-teaching') || name === 'edit-distance' ? 4 : 2;
      assert.equal(patched.scope?.impactedBuilds, expectedBuilds, `${name} should report the number of builds checked`);
      assert.equal(dig(patched, 'coverage', 'builds'), expectedBuilds);
      assert.notEqual(patched.ms['patch'], undefined, `${name} should use incremental patch`);
      const patchedSha = h.sha();
      const full = await h.run({ op: 'build', expectedRev: h.rev(), scope: 'full', sizes: false });
      assert.equal(full.ok, true, `${name} full build failed: ${JSON.stringify(full.problems ?? full.error)}`);
      assert.equal(full.ms['patch'], undefined, `${name} full build bypasses patch`);
      assert.equal(patchedSha, h.sha(), `${name} patched sequence.json must be SHA-256 byte-identical to full build`);
    }
  } finally {
    h.close();
  }
});

test('incremental patch safety guards fall back cleanly to full compile with SHA-256 parity', async () => {
  const h = createPatchParityHarness();
  try {
    const init = await h.run({ op: 'build', expectedRev: h.rev(), scope: 'full', sizes: false });
    assert.equal(init.ok, true, JSON.stringify(init.problems ?? init.error));

    const verifyFallback = async (name: string, writeReq: Record<string, unknown>, beforeBuild?: () => void) => {
      const write = await h.run({ ...writeReq, expectedRev: h.rev(), reason: `Verify safety guard fallback for ${name}` });
      assert.equal(write.ok, true, `${name} write failed: ${JSON.stringify(write.problems ?? write.error)}`);
      beforeBuild?.();
      const scoped = await h.run({ op: 'build', expectedRev: h.rev(), sizes: false });
      assert.equal(scoped.ok, true, `${name} build failed: ${JSON.stringify(scoped.problems ?? scoped.error)}`);
      assert.equal(scoped.ms['patch'], undefined, `${name} must fall back to full compile`);
      const fallbackSha = h.sha();
      const full = await h.run({ op: 'build', expectedRev: h.rev(), scope: 'full', sizes: false });
      assert.equal(full.ok, true, `${name} full build failed: ${JSON.stringify(full.problems ?? full.error)}`);
      assert.equal(fallbackSha, h.sha(), `${name} fallback sequence.json must match full build SHA-256`);
    };

    await verifyFallback('missing-patch-cache', { op: 'set-text', id: 'mount', title: 'Fit bracket cleanly' }, () => {
      fs.rmSync(storePaths(h.dataset).patchCache, { force: true });
    });
    await verifyFallback('workingFrame-change', { op: 'edit', id: 'mount', set: { workingFrame: { offset: [0, 0, 12] } } });
    await verifyFallback('chapterOrder-change', { op: 'set-presentation', presentation: { chapterOrder: ['Far Module', 'Main Assembly'] } });
    await verifyFallback('covers-change', { op: 'set-covers', covers: [{ side: 'A' }] });
    await verifyFallback('covers-restore', { op: 'set-covers', covers: null });
    await verifyFallback('add-join', {
      op: 'batch',
      ops: [
        { op: 'add', join: { id: 'spare_fit', verb: 'join', chapter: 'Main Assembly', base: { result: 'cap_lock' }, inputs: [{ part: { occ: ['occ_spare'] }, how: { kind: 'place', dir: '+z', distance: 12 } }] } },
        { op: 'set-text', id: 'spare_fit', title: 'Fit the spare pin' },
      ],
    });
    await verifyFallback('delete-join', { op: 'delete', id: 'spare_fit' });
  } finally {
    h.close();
  }
});

test('maxPatchSamples scales patch threshold dynamically while keeping 64-build floor', () => {
  assert.equal(maxPatchSamples(384, true), 192);
  assert.equal(maxPatchSamples(384, false), 153);
  assert.equal(maxPatchSamples(100, true), 64);
  assert.equal(maxPatchSamples(100, false), 64);
  assert.equal(maxPatchSamples(4, false), 64);
});

test('full gate reuses checked graph without duplicate checkGraph and proofInputIdentity invalidates deterministically', async () => {
  const h = createPatchParityHarness();
  const savedCadRoot = process.env['JOINS_CAD_SOURCE_ROOT'];
  try {
    const beforeFresh = checkCounters.fresh;
    const gated = await h.run({ op: 'gate', scope: 'full' });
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

// Round 1 review regressions: verified gate baseline, scoped honesty, graph diff coverage, sample retention and proof coalescing.
type Obj = Record<string, unknown>;
const dig = (v: unknown, ...keys: (string | number)[]): unknown => keys.reduce<unknown>((o, k) => o !== null && typeof o === 'object' ? (o as Record<string | number, unknown>)[k] : undefined, v);
const scopeOfAnswer = (a: unknown): Obj => dig(a, 'scope') as Obj;
const editBaseline = (dataset: string, change: (b: Obj) => void): void => {
  const file = storePaths(dataset).scope, b = JSON.parse(fs.readFileSync(file, 'utf8')) as Obj;
  change(b);
  fs.writeFileSync(file, JSON.stringify(b));
};
const NO_OPEN_FAILURES = { openFailureJoins: [], openFailureFamilies: [], openFailureSamples: [], hasGlobalFailure: false };
const clearFailures = (b: Obj): void => { Object.assign(b, NO_OPEN_FAILURES); };

test('only a full gate writes the verified baseline, and open failures, inputs, matrix and samples steer the next scope', async () => {
  const h = createPatchParityHarness();
  try {
    const built = await h.run({ op: 'build', expectedRev: h.rev(), scope: 'full', sizes: false });
    assert.equal(built.ok, true, JSON.stringify(built.problems ?? built.error));
    assert.equal(fs.existsSync(storePaths(h.dataset).scope), false, 'build never writes the gate baseline');
    assert.equal((await h.run({ op: 'compile', write: true, arrivals: false })).ok, true);
    assert.equal(fs.existsSync(storePaths(h.dataset).scope), false, 'compile never writes the gate baseline');
    const noBaseline = await h.run({ op: 'gate' });
    assert.deepEqual([scopeOfAnswer(noBaseline)['mode'], scopeOfAnswer(noBaseline)['reason']], ['full', 'no-baseline'], 'a served sequence is no verified baseline');
    const written = must(readScopeBaseline(h.dataset), 'baseline');
    assert.ok(written.nonMatrixContentHash && written.proofInputIdentity && Array.isArray(written.openFailureJoins) && Array.isArray(written.openFailureSamples) && typeof written.hasGlobalFailure === 'boolean');
    const before = fs.readFileSync(storePaths(h.dataset).scope, 'utf8');
    assert.equal((await h.run({ op: 'compile', write: true, arrivals: false })).ok, true);
    assert.equal(fs.readFileSync(storePaths(h.dataset).scope, 'utf8'), before, 'a later compile leaves the baseline as the gate wrote it');

    const gateWith = async (change: (b: Obj) => void): Promise<Obj> => { editBaseline(h.dataset, change); return scopeOfAnswer(await h.run({ op: 'gate' })); };
    const clean = NO_OPEN_FAILURES;
    const open = await gateWith(b => { Object.assign(b, clean, { openFailureJoins: ['far_mount'] }); });
    assert.equal(open['mode'], 'scoped', JSON.stringify(open));
    assert.ok((open['joins'] as string[]).includes('far_mount'), 'an open failure of the baseline revision is checked again with no edit');
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: h.rev(), reason: 'Baseline regression edit' })).ok, true);
    const edited = await gateWith(b => { Object.assign(b, clean); });
    assert.equal(edited['mode'], 'scoped', JSON.stringify(edited));
    assert.ok((edited['joins'] as string[]).includes('mount') && !(edited['joins'] as string[]).includes('far_mount'), 'a clean baseline scopes to the edit');
    const cases: [string, (b: Obj) => void][] = [
      ['open-global-failure', b => { Object.assign(b, clean, { hasGlobalFailure: true }); }],
      ['project-inputs-changed', b => { Object.assign(b, clean, { nonMatrixContentHash: 'other' }); }],
      ['project-inputs-changed', b => { Object.assign(b, clean, { directionalHash: 'other' }); }],
      ['project-inputs-changed', b => { Object.assign(b, clean, { proofInputIdentity: 'other' }); }],
      ['matrix-changed', b => { Object.assign(b, clean, { contentHash: 'other' }); }],
      ['samples-removed', b => { Object.assign(b, clean); (b['samples'] as Obj)['side=Z'] = 'gone'; }],
      ['samples-changed', b => { Object.assign(b, clean); const s = b['samples'] as Obj; s[must(Object.keys(s)[0], 'sample')] = 'other'; }],
      ['new-samples-unscoped', b => { Object.assign(b, clean); const s = b['samples'] as Obj; delete s[must(Object.keys(s)[0], 'sample')]; }],
      ['no-baseline', b => { Object.assign(b, clean, { format: 'monolith-join-scope-v1' }); }],
      ['no-baseline', b => { Object.assign(b, clean); delete b['openFailureJoins']; }],
      ...['openFailureFamilies', 'openFailureSamples', 'hasGlobalFailure', 'proofInputIdentity', 'nonMatrixContentHash'].map((field): [string, (b: Obj) => void] => ['no-baseline', b => { Object.assign(b, clean); delete b[field]; }]),
    ];
    for (const [reason, change] of cases) {
      const fresh = must(readScopeBaseline(h.dataset), 'baseline');
      editBaseline(h.dataset, b => Object.assign(b, fresh, { rev: written.rev, graphSha: written.graphSha }));
      const got = await gateWith(change);
      assert.deepEqual([got['mode'], got['reason']], ['full', reason]);
    }
    fs.rmSync(storePaths(h.dataset).scope);
    assert.equal(scopeOfAnswer(await h.run({ op: 'gate' }))['reason'], 'no-baseline');
  } finally {
    h.close();
  }
});

test('a scoped compile marks out-of-scope joins unchecked, never proven, and its receipt never answers a full read', async () => {
  const h = createPatchParityHarness();
  try {
    assert.equal((await h.run({ op: 'gate' })).ok, true);
    editBaseline(h.dataset, clearFailures);
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: h.rev(), reason: 'Scoped compile edit' })).ok, true);
    const scopedRev = h.rev();
    const report = await h.run({ op: 'compile', report: 'full', arrivals: false });
    assert.equal(report.ok, true, JSON.stringify(report.problems ?? report.error));
    assert.equal(dig(report, 'scope', 'mode'), 'scoped');
    const far = (dig(report, 'steps') as Obj[]).filter(st => st['join'] === 'far_mount');
    assert.ok(far.length && far.every(st => st['check'] === 'unchecked'), 'a join outside the scope is not clear');
    assert.notEqual(dig(report, 'physical', 'status'), 'proven');
    assert.notEqual(dig(report, 'lintScope', 'model'), 'every join');
    const summary = await h.run({ op: 'compile', arrivals: false });
    assert.equal(dig(summary, 'scope', 'mode'), 'scoped');
    assert.notEqual(dig(summary, 'verdict'), 'pass');
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket again', expectedRev: h.rev(), reason: 'Move past the scoped receipt' })).ok, true);
    const past = await h.run({ op: 'compile', rev: scopedRev, write: false, arrivals: false });
    assert.equal(dig(past, 'kept'), undefined, 'a scoped receipt never satisfies a full read');
    assert.equal(dig(past, 'regenerated'), true);
  } finally {
    h.close();
  }
});

test('a scoped gate reports the same coverage whether the checked graph is warm or cold, and records no full sequence sha', async () => {
  const h = createPatchParityHarness();
  try {
    assert.equal((await h.run({ op: 'gate' })).ok, true);
    editBaseline(h.dataset, clearFailures);
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: h.rev(), reason: 'Warm cold gate edit' })).ok, true);
    const pick = (a: unknown) => ({ scope: dig(a, 'scope'), steps: dig(a, 'steps'), sha: dig(a, 'scopedSequenceSha'), full: dig(a, 'sequenceSha'), copy: dig(a, 'copy', 'offences'), failures: dig(a, 'gate', 'failures'), findings: dig(a, 'gate', 'findings'), invariants: dig(a, 'invariants', 'violations') });
    const cold = await h.run({ op: 'gate' });
    assert.equal(dig(cold, 'scope', 'mode'), 'scoped');
    assert.equal((await h.run({ op: 'report' })).ok, true, 'a report warms the full checked graph');
    const warm = await h.run({ op: 'gate' });
    assert.deepEqual(pick(warm), pick(cold));
    assert.equal(dig(cold, 'sequenceSha'), null);
    const receipts = fs.readFileSync(storePaths(h.dataset).history.replace(/\.history\.jsonl$/, '.reports.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l) as unknown);
    const last = receipts.at(-1);
    assert.equal(dig(last, 'summary', 'scope', 'mode'), 'scoped');
    assert.equal(dig(last, 'summary', 'sequenceSha'), null);
  } finally {
    h.close();
  }
});

test('check with propose and scope full measures every join, not only the touched ones', async () => {
  const h = createPatchParityHarness();
  try {
    const propose = [{ op: 'set-text', id: 'mount', title: 'Proposed title' }];
    const full = await h.run({ op: 'check', propose, scope: 'full', timeoutMs: 20000, arrivalTimeoutMs: 20000 });
    assert.equal(full.ok, true, JSON.stringify(full.problems ?? full.error));
    assert.equal(dig(full, 'scope', 'mode'), 'full');
    const joins = new Set((dig(full, 'results') as Obj[]).map(r => r['join']));
    for (const id of ['mount', 'cap_lock', 'far_mount']) assert.ok(joins.has(id), `${id} is measured`);
  } finally {
    h.close();
  }
});

test('graphDiff fails closed on guide-wide presentation, chapter and walk edits and finds every position and var reference', () => {
  const base: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'diff', rev: 1, positions: { 'p"q': { occ: ['a'] } }, vars: { v: { type: 'view', value: 'FRONT', why: 'shared chapter view' } },
    presentation: { title: 'Guide', home: 'FRONT', chapters: { Build: { camera: { view: { var: 'v' } } } }, steps: { two: { camera: { view: 'TOP', focus: [{ part: { position: 'p"q' } }] } } } },
    joins: [{ id: 'one', verb: 'join', chapter: 'Build', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] }, { id: 'two', verb: 'join', chapter: 'Build', base: { result: 'one' }, inputs: [{ part: { occ: ['c'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] }],
  } as unknown as Graph;
  const after = (change: (g: Graph) => void): Graph => { const g = structuredClone(base); change(g); return g; };
  const second = (g: Graph) => must(g.joins[1], 'second join'), chapters = (g: Graph) => must(g.presentation.chapters, 'chapters');
  for (const [reason, change] of [
    ['presentation-home-changed', (g: Graph) => { g.presentation.home = 'TOP'; }],
    ['presentation-title-changed', (g: Graph) => { g.presentation.title = 'Another'; }],
    ['presentation-chapters-changed', (g: Graph) => { chapters(g)['Build'] = { camera: { view: 'TOP' } }; }],
    ['chapter-or-walk-changed', (g: Graph) => { second(g).chapter = 'Other'; }],
    ['chapter-or-walk-changed', (g: Graph) => { second(g).walk = 'early'; }],
    ['chapter-var-changed', (g: Graph) => { must(g.vars?.['v'], 'var').value = 'TOP'; }],
  ] as [string, (g: Graph) => void][]) {
    const d = graphDiff(base, after(change));
    assert.deepEqual([d.global, d.reason], [true, reason]);
  }
  assert.ok(referencesOf(base).some(r => r.scope === 'chapter' && r.join === 'Build' && r.name === 'v'), 'a chapter camera var is a reference');
  const moved = graphDiff(base, after(g => { g.positions['p"q'] = { occ: ['c'] }; }));
  assert.equal(moved.global, false);
  assert.ok(moved.joins.has('two'), 'a step camera naming a position with escaped characters is found');
  const chapterPos = after(g => { chapters(g)['Build'] = { camera: { view: 'TOP', focus: [{ part: { position: 'p"q' } }] } }; });
  const chapterMoved = structuredClone(chapterPos);
  chapterMoved.positions['p"q'] = { occ: ['c'] };
  assert.equal(graphDiff(chapterPos, chapterMoved).reason, 'chapter-position-changed');
});

test('scoped samples keep distant movers that sweep the change apart and always keep each family check sample', () => {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: [x0, y0, z0] as [number, number, number], max: [x1, y1, z1] as [number, number, number] });
  const occ = (id: string, b: ReturnType<typeof box>, dx = 0) => ({ occId: id, name: id, path: ['Root:1', id + ':1'], box: { min: [b.min[0] + dx, b.min[1], b.min[2]], max: [b.max[0] + dx, b.max[1], b.max[2]] }, center: [0, 0, 0], world: [[1, 0, 0, dx], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] });
  const occs = new Map([['a', occ('a', box(0, 0, 0, 20, 20, 20))], ['b', occ('b', box(0, 0, 20, 20, 20, 40))], ['m', occ('m', box(200, 0, 20, 210, 10, 30))], ['p', occ('p', box(300, 0, 0, 310, 10, 10))], ['far', occ('far', box(900, 900, 0, 910, 910, 10))]]);
  const shiftedM = occ('m', box(200, 0, 20, 210, 10, 30), 15);
  const sample = (key: string, family: string, shift: boolean) => {
    const ids = new Set(occs.keys());
    return { key, label: key, family, code: key, stored: true, params: { k: key }, occIds: ids, seat: (id: string) => id === 'm' && shift ? shiftedM : occs.get(id), seatsHash: key };
  };
  const s1 = sample('s1', 'F', false), s2 = sample('s2', 'F', true), s3 = sample('s3', 'G', false), samples = [s1, s2, s3];
  const project = { dataset: 'mover', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ: occs, samples, checkSamples: new Map([['F', s1], ['G', s3]]), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  const before: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'mover', rev: 1, positions: {}, presentation: {},
    joins: [
      { id: 'fit_b', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 20 } }] },
      { id: 'sweep', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '-x', distance: 200 } }] },
      { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
    ],
  } as unknown as Graph;
  const after = structuredClone(before);
  must(must(after.joins[0], 'fit_b').inputs?.[0], 'input').how.distance = 30;
  const scoped = computeSpatialScope(project, before, after, { seedJoins: ['fit_b'] });
  assert.equal(scoped.mode, 'scoped');
  assert.ok(scoped.spatialJoins.has('sweep'), 'the distant mover sweeps the changed region');
  assert.ok(['s1', 's2'].every(k => scoped.samples.some(s => s.key === k)), 'two placements of the distant mover are two configurations');
  const expanded = computeSpatialScope(project, before, before, { seedParts: ['b'], newSampleKeys: new Set(['s2']) });
  assert.equal(expanded.mode, 'scoped');
  assert.ok(expanded.samples.some(s => s.key === 's1'), 'the family check sample stays in scope beside its new member');
  const f = fixture(), original = must(f.model.samples[0], 'sample').sample;
  original.key = 'fixture=250'; original.family = 'fixture';
  must(f.model.samples[0], 'sample').sample = { ...original, key: 'fixture=300' };
  f.track.to = [0, 0, 2];
  assert.ok(checkOffsets(gateContext(f.doc, f.graph, { model: f.model, support: f.support, onlySamples: new Set(['fixture=300']) })).some(p => p.code === 'RESULT_SPLIT'), 'a scoped family without its check sample is still judged');
});

test('the background proof queue merges joins and families of every queued request and keeps unrelated unchecked rows', async () => {
  const dataset = 'proof-coalesce';
  enableBackgroundProof(true);
  try {
    const hold = (): { release: () => void; done: Promise<void> } => { let release = (): void => {}; const gate = new Promise<void>(r => { release = r; }); return { release: () => release(), done: runProof(dataset, [], () => gate) }; };
    let blocker = hold();
    const calls: { joins: string[] | null; families: string[] | null; which: string }[] = [];
    const work = (which: string, unchecked: [string, string][]) => async (scope: { joins: string[] | null; families: string[] | null }) => { calls.push({ ...scope, which }); return { rev: 1, unchecked: new Map(unchecked) }; };
    scheduleProof(dataset, ['a'], work('full', [['F1|x', 'kept'], ['F2|a', 'stale']]));
    blocker.release(); await blocker.done; await proofIdle(dataset);
    blocker = hold();
    scheduleProof(dataset, ['a'], work('first', []), { joins: ['a'], families: ['F2'] });
    scheduleProof(dataset, ['b'], work('second', []), { joins: ['b'], families: ['F3'] });
    assert.deepEqual(proofQueue(dataset).pending.sort(), ['a', 'b']);
    blocker.release(); await blocker.done; await proofIdle(dataset);
    assert.deepEqual(calls.map(c => c.which), ['full', 'second'], 'one run, with the later callback');
    assert.deepEqual([calls[1]?.joins?.sort(), calls[1]?.families?.sort()], [['a', 'b'], ['F2', 'F3']]);
    assert.deepEqual([...proofQueue(dataset).unchecked.keys()], ['F1|x'], 'a partial run replaces only the rows it measured');
    blocker = hold();
    scheduleProof(dataset, ['a'], work('scoped', []), { joins: ['a'], families: ['F2'] });
    scheduleProof(dataset, ['c'], work('whole', []));
    blocker.release(); await blocker.done; await proofIdle(dataset);
    assert.deepEqual([calls.at(-1)?.which, calls.at(-1)?.joins, calls.at(-1)?.families], ['whole', null, null], 'a full request dominates a scoped one');
  } finally {
    enableBackgroundProof(false);
  }
});

function motionFixture() {
  const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => ({ min: [x0, y0, z0] as [number, number, number], max: [x1, y1, z1] as [number, number, number] });
  const ident = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const occ = (id: string, b: ReturnType<typeof box>) => ({ occId: id, name: id, path: ['Root:1', id + ':1'], box: b, center: [0, 0, 0], world: ident });
  const occs = new Map([['a', occ('a', box(0, 0, 0, 20, 20, 10))], ['m', occ('m', box(0, 0, 10, 10, 10, 20))], ['pin', occ('pin', box(50, 0, 10, 52, 2, 20))], ['p', occ('p', box(100, 0, 10, 110, 10, 20))], ['q', occ('q', box(100, 0, 20, 110, 10, 30))], ['far', occ('far', box(900, 900, 0, 910, 910, 10))]]);
  const sample = (key: string, family: string) => ({ key, label: key, family, code: key, stored: true, params: { k: key }, occIds: new Set(occs.keys()), seat: (id: string) => occs.get(id), seatsHash: key });
  const samples = [sample('f1', 'F'), sample('f2', 'F'), sample('g1', 'G')];
  const project = { dataset: 'motion', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ: occs, samples, checkSamples: new Map([['F', samples[0]], ['G', samples[2]]]), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  const graph = (motion: Json): Graph => ({
    format: 'monolith-join-graph-v2', dataset: 'motion', rev: 1, positions: {}, presentation: {},
    joins: [
      { id: 'fit_m', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m', 'pin'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
      { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], motion },
      { id: 'fit_q', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['q'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
      { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
    ],
  } as unknown as Graph);
  const editQ = (g: Graph): Graph => { const out = structuredClone(g); must(must(out.joins[2], 'fit_q').inputs?.[0], 'input').how.distance = 6; return out; };
  return { project, samples, graph, editQ };
}

test('an actuate sweeps the region its motion travels, a translate or a turn about its pivot, and an unbounded motion fails closed', () => {
  const { project, graph, editQ } = motionFixture();
  for (const motion of [{ kind: 'translate', dir: '+x', distance: 100 }, { kind: 'hinge', axis: '+y', through: { occ: ['pin'] }, angle: 180 }, { kind: 'turn', axis: '+y', pivot: { part: { occ: ['pin'] }, at: [0.5, 0.5, 0.5] }, angle: 180 }]) {
    const g = graph(motion), scoped = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
    assert.equal(scoped.mode, 'scoped', motion.kind);
    assert.ok(scoped.spatialJoins.has('slide'), `the ${motion.kind} actuate reaches the edited join`);
    assert.ok(!scoped.joins.has('far_j'));
  }
  const short = graph({ kind: 'translate', dir: '+x', distance: 5 });
  assert.ok(!computeSpatialScope(project, short, editQ(short), { seedJoins: ['fit_q'] }).joins.has('slide'), 'a short travel stays clear of the edit');
  const unbounded = graph({ kind: 'translate', dir: '+x' }), edited = structuredClone(unbounded);
  must(edited.joins[1], 'slide').name = 'Slide';
  assert.deepEqual([computeSpatialScope(project, unbounded, edited, { seedJoins: ['slide'] }).mode, computeSpatialScope(project, unbounded, edited, { seedJoins: ['slide'] }).reason], ['full', 'motion-bounds-missing']);
  assert.ok(computeSpatialScope(project, unbounded, editQ(unbounded), { seedJoins: ['fit_q'] }).spatialJoins.has('slide'), 'an unbounded actuate elsewhere is kept in scope');
});

test('an open failure keeps its family in scope through deduplication, and a failure outside any join or build is global', () => {
  const { project, graph, editQ } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 }), plain = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
  assert.equal(plain.samples.length, 1, 'identical builds deduplicate to one');
  const forced = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceFamilies: ['G', 'F'] });
  assert.deepEqual([...forced.families].sort(), ['F', 'G']);
  assert.ok(forced.samples.some(s => s.key === 'g1'), 'the check sample of the failing family is kept');
  assert.equal(computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceFamilies: ['gone'] }).reason, 'open-failure-family-missing');
  const open = openFailuresOf(project, g, [[{ join: 'fit_q', sample: 'g1' }, { step: 'js_slide', sample: 'f1, f2' }]], new Map([['js_slide', 'slide']]));
  assert.deepEqual([[...open.joins].sort(), [...open.families].sort(), open.global], [['fit_q', 'slide'], ['F', 'G'], false]);
  assert.equal(openFailuresOf(project, g, [[{ join: 'Build' }]], new Map()).global, true, 'a chapter name is no join');
  assert.equal(openFailuresOf(project, g, [[{ join: 'fit_q', sample: 'unknown build' }]], new Map()).global, true, 'an unknown build is global');
});

test('a sample whose signature changed or a recombination of known parts fails closed, and narration parts count as the build\'s parts', () => {
  const { project, samples } = motionFixture();
  const sig = (list: typeof samples) => Object.fromEntries(list.map(s => [s.key, sampleSig(project, s as never)]));
  const baseline: Parameters<typeof diffBaselineSamples>[1] & object = { format: SCOPE_BASELINE_FORMAT, rev: 1, graphSha: null, contentHash: 'c', directionalHash: 'd', samples: sig(samples), openFailureJoins: [] };
  assert.equal(diffBaselineSamples(project, baseline, samples as never).newSamples.size, 0);
  const relabelled = samples.map(s => s.key === 'f2' ? { ...s, label: 'renamed' } : s);
  assert.deepEqual([...diffBaselineSamples(project, baseline, relabelled as never).changedSamples], ['f2'], 'a relabel is a changed build');
  const recombined = diffBaselineSamples(project, { ...baseline, samples: sig(samples.slice(0, 2)) }, samples as never);
  assert.deepEqual([[...recombined.newSamples], recombined.newParts.size], [['g1'], 0], 'a recombination of seen parts names no new part');
  const narrated = [...samples.slice(0, 2), { ...must(samples[2], 'g1'), narration: new Map([['ghost', {}]]) }];
  assert.deepEqual([...diffBaselineSamples(project, { ...baseline, samples: sig(samples.slice(0, 2)) }, narrated as never).newParts], ['ghost']);
});

test('adding or deleting a join in a chapter that stays stays scoped, a new, emptied or reordered chapter is global', () => {
  const base: Graph = {
    format: 'monolith-join-graph-v2', dataset: 'chapters', rev: 1, positions: {}, presentation: {},
    joins: [{ id: 'one', verb: 'join', chapter: 'Build', base: { part: { occ: ['a'] } }, inputs: [] }, { id: 'two', verb: 'join', chapter: 'Build', base: { result: 'one' }, inputs: [] }, { id: 'three', verb: 'join', chapter: 'Finish', base: { result: 'two' }, inputs: [] }],
  } as unknown as Graph;
  const after = (change: (g: Graph) => void): Graph => { const g = structuredClone(base); change(g); return g; };
  const add = (chapter: string, at = 2, walk?: unknown) => after(g => { g.joins.splice(at, 0, { id: 'new', verb: 'join', chapter, base: { result: 'one' }, inputs: [], ...(walk ? { walk } : {}) } as unknown as Graph['joins'][number]); });
  const kept = graphDiff(base, add('Build'));
  assert.deepEqual([kept.global, [...kept.joins]], [false, ['new']], 'a join added to an existing chapter is a scoped seed');
  const removed = graphDiff(base, after(g => { g.joins.splice(1, 1); }));
  assert.deepEqual([removed.global, [...removed.joins]], [false, ['two']], 'deleting a join its chapter outlives is scoped');
  assert.equal(graphDiff(base, add('Finish', 0)).global, false, 'declaring a join earlier keeps the walk, so the chapters keep their order');
  const dependencyMove = after(g => {
    must(g.joins[2], 'three').base = { part: { occ: ['q'] } };
    must(g.joins[0], 'one').base = { result: 'three' };
  });
  for (const [what, g] of [['new chapter', add('Other')], ['emptied chapter', after(g => { g.joins.splice(2, 1); })], ['chapters reordered in the walk', dependencyMove], ['added walk', add('Build', 2, 'early')]] as [string, Graph][])
    assert.deepEqual([graphDiff(base, g).global, graphDiff(base, g).reason], [true, 'chapter-or-walk-changed'], what);
});

test('view var and orientation link peers of an edited join come into scope without widening its builds', () => {
  const { project, graph, editQ } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 });
  g.vars = { shared: { type: 'view', value: 'FRONT', why: 'one stack view' } };
  g.presentation = { steps: { fit_q: { camera: { view: { var: 'shared' } } }, far_j: { camera: { view: { var: 'shared' } } }, slide: { camera: { orientationLink: { join: 'far_j', transform: 'identity' } } } } } as unknown as Graph['presentation'];
  const plain = computeSpatialScope(project, graph({ kind: 'translate', dir: '+x', distance: 5 }), editQ(graph({ kind: 'translate', dir: '+x', distance: 5 })), { seedJoins: ['fit_q'] });
  const linked = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
  assert.ok(linked.joins.has('far_j') && linked.joins.has('slide'), 'the view var peer and the join linked to it follow');
  assert.equal(linked.samples.length, plain.samples.length);
  assert.ok(!linked.graphJoins.has('far_j'));
});

test('a scoped compile of every join in fewer builds is scoped, never proven or passed', async () => {
  const h = createPatchParityHarness();
  try {
    assert.equal((await h.run({ op: 'delete', id: 'far_mount', expectedRev: h.rev(), reason: 'One module only' })).ok, true);
    assert.equal((await h.run({ op: 'gate' })).ok, true);
    editBaseline(h.dataset, clearFailures);
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: h.rev(), reason: 'Partial build compile' })).ok, true);
    const report = await h.run({ op: 'compile', report: 'full', arrivals: false });
    assert.equal(report.ok, true, JSON.stringify(report.problems ?? report.error));
    assert.equal(dig(report, 'scope', 'mode'), 'scoped');
    assert.ok((dig(report, 'steps') as Obj[]).every(st => st['join'] === 'mount' || st['join'] === 'cap_lock'));
    assert.ok((dig(report, 'scope', 'impactedBuilds') as number) < (dig(report, 'scope', 'totalBuilds') as number));
    assert.ok(['scoped', 'incomplete'].includes(String(dig(report, 'physical', 'status'))), String(dig(report, 'physical', 'status')));
    assert.notEqual(dig(await h.run({ op: 'compile', arrivals: false }), 'verdict'), 'pass');
  } finally {
    h.close();
  }
});

test('a past compile receipt without a full scope never answers a full read', async () => {
  const h = createPatchParityHarness();
  try {
    const pastRev = h.rev(), history = storePaths(h.dataset).history;
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: h.rev(), reason: 'Move past the legacy receipt' })).ok, true);
    const { appendReportReceipt } = await import('../../server/joins/history.ts');
    appendReportReceipt(history, 'compile', pastRev, null, { format: 'monolith-join-compile-summary-v1', graphRev: pastRev, verdict: 'pass', steps: 1 });
    const past = await h.run({ op: 'compile', rev: pastRev, write: false, arrivals: false });
    assert.equal(past.ok, true, JSON.stringify(past.problems ?? past.error));
    assert.deepEqual([dig(past, 'kept'), dig(past, 'regenerated')], [undefined, true]);
  } finally {
    h.close();
  }
});

test('check with propose measures every join only when scope full is asked for, with or without config', async () => {
  const h = createPatchParityHarness();
  try {
    const measured = (a: unknown): string[] => [...new Set((dig(a, 'results') as Obj[]).map(r => String(r['join'])))].sort();
    const full = await h.run({ op: 'check', propose: [{ op: 'set-text', id: 'mount', title: 'Proposed title' }], scope: 'full', config: 'all', timeoutMs: 20000, arrivalTimeoutMs: 20000 });
    assert.equal(full.ok, true, JSON.stringify(full.problems ?? full.error));
    assert.deepEqual(measured(full), ['cap_lock', 'far_mount', 'mount']);
    const implicit = await h.run({ op: 'check', propose: [{ op: 'edit', id: 'mount', set: { chapter: 'Elsewhere' } }], timeoutMs: 20000, arrivalTimeoutMs: 20000 });
    assert.equal(implicit.ok, true, JSON.stringify(implicit.problems ?? implicit.error));
    assert.deepEqual([dig(implicit, 'scope', 'mode'), measured(implicit)], ['full', ['mount']], 'a fallback to full keeps the touched joins');
  } finally {
    h.close();
  }
});

test('a warm write reports the same affected stages as a cold one', async () => {
  const write = async (warm: boolean): Promise<Obj> => {
    const h = createPatchParityHarness();
    try {
      if (warm) assert.equal((await h.run({ op: 'report' })).ok, true);
      else assert.equal((await h.run({ op: 'check', propose: [{ op: 'edit', id: 'cap_lock', set: { inputs: [{ part: { occ: ['occ_collar'] }, how: { kind: 'place', dir: '+z', distance: 17 } }] } }], scope: 'full', geometry: false })).ok, true);
      const fresh = checkCounters.fresh, answer = await h.run({ op: 'edit', id: 'cap_lock', set: { inputs: [{ part: { occ: ['occ_collar'] }, how: { kind: 'place', dir: '+z', distance: 16 } }] }, expectedRev: h.rev(), reason: 'A longer collar approach' });
      assert.equal(answer.ok, true, JSON.stringify(answer.problems ?? answer.error));
      if (warm) assert.equal(checkCounters.fresh - fresh, 0, 'the write reads the warm checked graph');
      return { scope: dig(answer, 'scope'), stages: dig(answer, 'affectedStages') ?? [] };
    } finally {
      h.close();
    }
  };
  const cold = await write(false), warm = await write(true);
  assert.equal(dig(warm, 'scope', 'mode'), 'scoped');
  assert.deepEqual([warm['scope'], warm['stages']], [cold['scope'], cold['stages']]);
});

// Round 3 review regressions: warm stage parity, camera reach, chained motion, exact failing builds, moved seats, walk order and presentation proposals.
type Bounds = [number, number, number, number, number, number];
function boxProject(parts: Record<string, Bounds>, keys: string[] = ['s1', 's2', 's3']) {
  const ident = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]];
  const occs = new Map(Object.entries(parts).map(([id, [x0, y0, z0, x1, y1, z1]]) => [id, { occId: id, name: id, path: ['Root:1', id + ':1'], box: { min: [x0, y0, z0], max: [x1, y1, z1] }, center: [0, 0, 0], world: ident }]));
  const samples = keys.map(key => ({ key, label: key, family: key, code: key, stored: true, params: { k: key }, occIds: new Set(occs.keys()), seat: (id: string) => occs.get(id), seatsHash: key }));
  const project = { dataset: 'boxes', root: process.cwd(), contentHash: 'c', directionalHash: 'd', space: { axes: [], dimensions: [] }, occ: occs, samples, checkSamples: new Map(samples.map(s => [s.family, s])), connections: [], connectionsOf: new Map(), omitted: new Set(), references: new Map() } as unknown as Parameters<typeof computeSpatialScope>[0];
  return { project, samples };
}
const boxGraph = (joins: unknown[], presentation: unknown = {}): Graph => ({ format: 'monolith-join-graph-v2', dataset: 'boxes', rev: 1, positions: {}, presentation, joins } as unknown as Graph);

test('a warm presentation-only write reports the same affected stages and stage continuity as a cold one', async () => {
  const write = async (warm: boolean): Promise<Obj> => {
    const h = createPatchParityHarness();
    try {
      if (warm) assert.equal((await h.run({ op: 'report' })).ok, true);
      else assert.equal((await h.run({ op: 'check', propose: [{ op: 'edit', id: 'cap_lock', set: { inputs: [{ part: { occ: ['occ_collar'] }, how: { kind: 'place', dir: '+z', distance: 17 } }] } }], scope: 'full', geometry: false })).ok, true);
      const answer = await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: h.rev(), reason: 'A presentation-only write' });
      assert.equal(answer.ok, true, JSON.stringify(answer.problems ?? answer.error));
      return { scope: dig(answer, 'scope'), stages: dig(answer, 'affectedStages') ?? [], continuity: dig(answer, 'stageContinuity') ?? [] };
    } finally {
      h.close();
    }
  };
  const cold = await write(false), warm = await write(true);
  assert.equal(dig(warm, 'scope', 'mode'), 'scoped');
  assert.ok((dig(warm, 'scope', 'impactedBuilds') as number) < (dig(warm, 'scope', 'totalBuilds') as number), 'the write stays selective');
  assert.deepEqual(warm, cold);
});

test('a camera edit reaches chapter links, inherited followers and the join it links to, and each linked join keeps a build that activates it', () => {
  const { project, samples } = boxProject({ a: [0, 0, 0, 10, 10, 10], b: [0, 0, 10, 10, 10, 20], c: [300, 0, 0, 310, 10, 10], d: [600, 0, 0, 610, 10, 10] });
  const joins = [
    { id: 'fit_b', verb: 'join', chapter: 'Main', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['b'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'fit_c', verb: 'join', chapter: 'Main', base: { part: { occ: ['c'] } }, inputs: [] },
    { id: 'fit_d', verb: 'join', chapter: 'Side', base: { part: { occ: ['d'] } }, inputs: [] },
  ];
  const editB = (g: Graph): Graph => {
    const out = structuredClone(g);
    must(must(out.joins[0], 'fit_b').inputs?.[0], 'input').how.distance = 6;
    return out;
  };
  const chapterLinked = boxGraph(joins, { chapters: { Side: { camera: { orientationLink: { join: 'fit_b', transform: 'identity' } } } } });
  assert.ok(computeSpatialScope(project, chapterLinked, editB(chapterLinked), { seedJoins: ['fit_b'] }).joins.has('fit_d'), 'a chapter default link follows its source');

  const inherited = boxGraph(joins, { steps: { fit_b: { camera: { view: 'FRONT', reason: 'front' } } } });
  const turned = structuredClone(inherited);
  must(turned.presentation.steps?.['fit_b']?.camera, 'camera').view = 'TOP';
  const carried = computeSpatialScope(project, inherited, turned);
  assert.equal(carried.mode, 'scoped');
  assert.ok(carried.joins.has('fit_c') && !carried.joins.has('fit_d'), 'the follower that carries the camera on comes in, another chapter does not');

  const linking = boxGraph(joins, { steps: { fit_d: { camera: { orientationLink: { join: 'fit_c', transform: 'identity' } } } } });
  const mirrored = structuredClone(linking);
  must(mirrored.presentation.steps?.['fit_d']?.camera?.orientationLink, 'link').transform = 'mirror-yz';
  assert.ok(computeSpatialScope(project, linking, mirrored).joins.has('fit_c'), 'the link target of a changed linked camera stays in scope');

  for (const sample of samples) if (sample.key !== 's3') sample.occIds.delete('d');
  const guarded = boxGraph([...joins.slice(0, 2), { ...joins[2], verb: 'actuate', returns: true, motion: { kind: 'translate', dir: '+z', distance: 1 } }], { steps: { fit_d: { camera: { orientationLink: { join: 'fit_b', transform: 'identity' } } } } });
  const scoped = computeSpatialScope(project, guarded, editB(guarded), { seedJoins: ['fit_b'] });
  assert.equal(scoped.mode, 'scoped');
  assert.ok(scoped.joins.has('fit_d') && scoped.samples.some(s => s.key === 's3'), 'the linked join keeps the one build that has its part');
  assert.ok(scoped.samples.length < scoped.totalBuilds);
});

test('a motion over parts an earlier one-way motion moved fails closed, and the old graph reads its own units', () => {
  const { project } = boxProject({ a: [0, 0, 0, 10, 10, 10], m: [0, 0, 10, 10, 10, 20], p: [200, 0, 0, 210, 10, 10], q: [200, 0, 10, 210, 10, 20], det: [0, 100, 0, 10, 110, 10], far: [900, 900, 0, 910, 910, 10] });
  const joins = (returns: boolean) => [
    { id: 'fit_m', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], ...(returns ? { returns: true } : {}), motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'lift', verb: 'actuate', base: { result: 'slide' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+z', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ];
  const longer = (g: Graph): Graph => {
    const out = structuredClone(g);
    must(must(out.joins[2], 'lift').motion, 'motion').distance = 6;
    return out;
  };
  const oneWay = boxGraph(joins(false));
  assert.deepEqual([computeSpatialScope(project, oneWay, longer(oneWay)).mode, computeSpatialScope(project, oneWay, longer(oneWay)).reason], ['full', 'chained-motion']);
  const returning = boxGraph(joins(true));
  assert.equal(computeSpatialScope(project, returning, longer(returning)).mode, 'scoped', 'a motion that goes back leaves its parts where the next one finds them');

  const units = (liftBase: string) => boxGraph([
    { id: 'fit_m', verb: 'join', base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'fit_q', verb: 'join', base: { part: { occ: ['p'] } }, inputs: [{ part: { occ: ['q'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'lift', verb: 'actuate', base: { result: liftBase }, returns: true, motion: { kind: 'translate', dir: '+y', distance: 100 } },
    { id: 'det_j', verb: 'join', base: { part: { occ: ['det'] } }, inputs: [] },
  ]);
  const moved = computeSpatialScope(project, units('fit_m'), units('fit_q'));
  assert.equal(moved.mode, 'scoped');
  assert.ok(moved.joins.has('det_j'), 'the old sweep of the unit lift carried before the edit reaches the detector');
});

test('an exact failing build stays in scope through deduplication, while a family-only failure keeps its family', () => {
  const { project, graph, editQ } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 });
  const open = openFailuresOf(project, g, [[{ join: 'fit_q', sample: 'g1' }, { step: 'js_slide', sample: 'f1, f2' }, { join: 'fit_q', sample: 'F' }]], new Map([['js_slide', 'slide']]));
  assert.deepEqual([[...open.samples].sort(), [...open.families].sort()], [['f1', 'f2', 'g1'], ['F', 'G']]);
  assert.equal(openFailuresOf(project, g, [[{ join: 'fit_q', sample: 'F' }]], new Map()).samples.size, 0, 'a family name names no single build');
  const plain = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'] });
  const forced = computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceSamples: ['f2'] });
  assert.ok(!plain.samples.some(s => s.key === 'f2') && forced.samples.some(s => s.key === 'f2'), 'the failing f2 survives beside its identical f1');
  assert.equal(computeSpatialScope(project, g, editQ(g), { seedJoins: ['fit_q'], forceSamples: ['gone'] }).reason, 'open-failure-sample-missing');
});

test('a new build names the existing parts it moves, and any new build that adds nothing new fails closed', () => {
  const { project, samples } = motionFixture();
  const sig = (list: readonly { key: string }[]) => Object.fromEntries(list.map(s => [s.key, sampleSig(project, s as never)]));
  const baseline: Parameters<typeof diffBaselineSamples>[1] & object = { format: SCOPE_BASELINE_FORMAT, rev: 1, graphSha: null, contentHash: 'c', directionalHash: 'd', samples: sig(samples.slice(0, 2)), openFailureJoins: [] };
  const g1 = must(samples[2], 'g1');
  const shifted = { ...must(project.occ.get('m'), 'm'), world: [[1, 0, 0, 40], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]] };
  const movedSeat = { ...g1, seat: (id: string) => id === 'm' ? shifted : g1.seat(id) };
  const moved = diffBaselineSamples(project, baseline, [...samples.slice(0, 2), movedSeat] as never);
  assert.deepEqual([[...moved.newParts], moved.hasUnscopedNewSample], [['m'], false], 'a bracket moved in the new size seeds its joints');
  const ghost = { ...g1, narration: new Map([['ghost', {}]]) };
  const recombined = { ...g1, key: 'g2', label: 'g2', code: 'g2', seatsHash: 'g2' };
  const mixed = diffBaselineSamples(project, baseline, [...samples.slice(0, 2), ghost, recombined] as never);
  assert.deepEqual([[...mixed.newParts], mixed.hasUnscopedNewSample], [['ghost'], true], 'one recombined build fails closed beside one that adds a part');
});

test('check with a presentation-only proposal measures no join unless scope full is asked for', async () => {
  const h = createPatchParityHarness();
  try {
    const measured = (a: unknown): string[] => [...new Set(((dig(a, 'results') as Obj[] | undefined) ?? []).map(r => String(r['join'])))].sort();
    const propose = [{ op: 'set-text', id: 'mount', title: 'Proposed title' }];
    for (const extra of [{}, { config: 'all' }]) {
      const answer = await h.run({ op: 'check', propose, ...extra, timeoutMs: 20000, arrivalTimeoutMs: 20000 });
      assert.equal(answer.ok, true, JSON.stringify(answer.problems ?? answer.error));
      assert.deepEqual(measured(answer), [], JSON.stringify(extra));
    }
    const full = await h.run({ op: 'check', propose, scope: 'full', timeoutMs: 20000, arrivalTimeoutMs: 20000 });
    assert.deepEqual(measured(full), ['cap_lock', 'far_mount', 'mount']);
  } finally {
    h.close();
  }
});

test('uses resolves a chapter camera mirror plane var to its plane', async () => {
  const { usesOf } = await import('../../server/joins/uses.ts');
  const authored = boxGraph([{ id: 'one', verb: 'join', chapter: 'Frame', base: { part: { occ: ['a'] } }, inputs: [] }], { chapters: { Frame: { camera: { view: { var: 'side', mirror: { var: 'flip' } } } } } });
  authored.vars = { side: { type: 'view', value: 'FRONT', why: 'the open side' }, flip: { type: 'plane', value: 'YZ', why: 'the far side mirrors it' } };
  const resolved = structuredClone(authored);
  must(resolved.presentation.chapters?.['Frame']?.camera, 'camera').view = 'BACK';
  const model = { graph: resolved, samples: [], project: { checkSamples: new Map() } } as unknown as GraphModel;
  const users = (usesOf(model, authored, { var: 'flip' })['users'] as { items: unknown[] }).items;
  assert.deepEqual(users, [{ chapter: 'Frame', field: 'camera.view.mirror', resolves: 'YZ' }]);
});

test('presentation-only edits stay scoped even when downstream actuates are chained, and zero-angle workingFrame does not trigger chained-motion', () => {
  const { project } = boxProject({ a: [0, 0, 0, 10, 10, 10], m: [0, 0, 10, 10, 10, 20], far: [900, 900, 0, 910, 910, 10] });
  const baseJoins = (wfAngle: number) => [
    { id: 'fit_m', verb: 'join', workingFrame: { axis: [0, 0, 1], angle: wfAngle }, base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'lift', verb: 'actuate', base: { result: 'slide' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+z', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ];
  const zeroWf = boxGraph(baseJoins(0), { steps: { fit_m: { title: 'Fit M' } } });
  const titled = structuredClone(zeroWf);
  must(titled.presentation.steps?.['fit_m'], 'step').title = 'Fit M cleanly';
  const presScope = computeSpatialScope(project, zeroWf, titled, { presentationSeeds: ['fit_m'] });
  assert.deepEqual([presScope.mode, presScope.reason, [...presScope.joins]], ['scoped', 'presentation-edit', ['fit_m']]);
  const noopPres = computeSpatialScope(project, zeroWf, zeroWf, { presentationSeeds: ['fit_m'] });
  assert.deepEqual([noopPres.mode, noopPres.reason, [...noopPres.joins]], ['scoped', 'presentation-edit', ['fit_m']]);
  const openSeedScope = computeSpatialScope(project, zeroWf, titled, { seedJoins: ['lift'] });
  assert.deepEqual([openSeedScope.mode, openSeedScope.reason], ['full', 'chained-motion'], 'an open mechanical seed still fails closed on chained motion');

  const mechGraph = boxGraph([
    { id: 'fit_m', verb: 'join', workingFrame: { axis: [0, 0, 1], angle: 0 }, base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ]);
  const mechEdit = structuredClone(mechGraph);
  must(must(mechEdit.joins[1], 'slide').motion, 'motion').distance = 8;
  assert.equal(computeSpatialScope(project, mechGraph, mechEdit).mode, 'scoped', 'zero-angle workingFrame leaves parts at their CAD seats');

  const rotatedGraph = boxGraph([
    { id: 'fit_m', verb: 'join', workingFrame: { axis: [0, 0, 1], angle: 90 }, base: { part: { occ: ['a'] } }, inputs: [{ part: { occ: ['m'] }, how: { kind: 'place', dir: '+z', distance: 5 } }] },
    { id: 'slide', verb: 'actuate', base: { result: 'fit_m' }, parts: [{ occ: ['m'] }], returns: true, motion: { kind: 'translate', dir: '+x', distance: 5 } },
    { id: 'far_j', verb: 'join', base: { part: { occ: ['far'] } }, inputs: [] },
  ]);
  const rotatedEdit = structuredClone(rotatedGraph);
  must(must(rotatedEdit.joins[1], 'slide').motion, 'motion').distance = 8;
  assert.deepEqual([computeSpatialScope(project, rotatedGraph, rotatedEdit).mode, computeSpatialScope(project, rotatedGraph, rotatedEdit).reason], ['full', 'chained-motion']);
});

test('openFailuresOf maps step copy offences via where.step to their join without marking them global', () => {
  const { project, graph } = motionFixture();
  const g = graph({ kind: 'translate', dir: '+x', distance: 5 });
  const stepOffence = { code: 'COPY_INVALID', where: { path: 'seq.steps[0].title', step: 'js_fit_q_b2' } };
  const openStep = openFailuresOf(project, g, [[stepOffence]], new Map([['js_fit_q_b2', 'fit_q']]));
  assert.deepEqual([[...openStep.joins], openStep.global], [['fit_q'], false]);
  const guideOffence = { code: 'COPY_INVALID', where: { path: 'seq.title' } };
  const openGuide = openFailuresOf(project, g, [[guideOffence]], new Map([['js_fit_q_b2', 'fit_q']]));
  assert.equal(openGuide.global, true);
});

test('op gate preserves full vs scoped camera coverage for consolidated gizmo-view validation', async () => {
  const h = createPatchParityHarness();
  try {
    const bogus = [-0.209114, 0.181556, 0.465873, 0.8404] as [number, number, number, number];
    const seeded = commitGraph(h.dataset, h.rev(), g => ({
      ...g,
      presentation: {
        ...g.presentation,
        steps: {
          ...g.presentation.steps,
          far_mount: { ...g.presentation.steps?.['far_mount'], camera: { view: { r: bogus }, reason: 'Legacy stored turn' } },
        },
      },
    }), { op: 'fixture', reason: 'Seed stored off-axis view on far_mount.' });
    const fullFirst = await h.run({ op: 'gate', scope: 'full' });
    assert.equal(scopeOfAnswer(fullFirst)['mode'], 'full');
    const gateFails = (a: unknown): { code: string; step: string | null }[] => (dig(a, 'gate', 'first') as { code: string; step: string | null }[] | undefined) ?? [];
    assert.ok(gateFails(fullFirst).some(f => f.code === 'VIEW_NOT_GIZMO' && f.step === 'js_far_mount'), JSON.stringify(gateFails(fullFirst)));
    editBaseline(h.dataset, clearFailures);
    assert.equal((await h.run({ op: 'set-text', id: 'mount', title: 'Seat the bracket', expectedRev: seeded.rev, reason: 'Edit unrelated join' })).ok, true);
    const scoped = await h.run({ op: 'gate' });
    assert.equal(scopeOfAnswer(scoped)['mode'], 'scoped', JSON.stringify(scopeOfAnswer(scoped)));
    assert.ok(!(scopeOfAnswer(scoped)['joins'] as string[]).includes('far_mount'));
    assert.ok(!gateFails(scoped).some(f => f.code === 'VIEW_NOT_GIZMO' && f.step === 'js_far_mount'), 'out-of-scope join is skipped in scoped gate');
    const fullAgain = await h.run({ op: 'gate', scope: 'full' });
    assert.equal(scopeOfAnswer(fullAgain)['mode'], 'full');
    assert.ok(gateFails(fullAgain).some(f => f.code === 'VIEW_NOT_GIZMO' && f.step === 'js_far_mount'), 'full gate still catches out-of-scope VIEW_NOT_GIZMO');
  } finally {
    h.close();
  }
});

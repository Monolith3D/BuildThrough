import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Vector3 } from 'three';
import { at, must } from './checked.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);
const THREE=await import('three');
const { ISO }=await import('./constants.js');
const { focusOrigin, coverOwnsFocus, hasExplicitStepView, mirrorViewAcrossYZ, normalizeOrientationLink, orientationLinkStatus, previousStepInStage, resolveCoverFocus, resolveCoverView, resolvedFocusSet, resolveStepFocus, resolveStepView, stepLocalSets }=await import('./view-link.js');
const {resolveStepViewDetails}=await import('./view-link.js');
// view-link.ts keeps its own `ViewStep`/`ViewSequence` structural shapes internal
// (they are deliberately looser than TimelineStep: the legacy `stepId` link form
// and a rejected transform are fixtures here). Name them through the exported
// signatures so these fixtures are checked against the real parameter types.
type ViewSteps=NonNullable<Parameters<typeof import('./view-link.js').resolveStepView>[0]>;
type ViewSequence=NonNullable<Parameters<typeof import('./view-link.js').resolvedFocusSet>[0]>;
type CameraView=import('./view-link.js').CameraView;

test('mirrored linked cameras carry the reflected work ground and cover leaves remain independent', () => {
  const source: CameraView = { r: [0, 0, 0, 1], z: .8, ground: { face: 'LEFT' } };
  const mirrored = must(mirrorViewAcrossYZ(source), 'mirrored source view');
  assert.equal(mirrored.ground?.face, 'RIGHT');
  assert.equal(mirrorViewAcrossYZ(mirrored)?.ground?.face, 'LEFT');
  // A projection belongs to the view: the mirror keeps it, and two views drawn differently are two cameras.
  const flat: CameraView = { ...source, projection: 'orthographic' };
  assert.equal(mirrorViewAcrossYZ(flat)?.projection, 'orthographic');
  const rows = [
    { key: 'source', stageId: 'bench', views: { '0': source } },
    { key: 'paired', stageId: 'bench', orientationLink: { stepKey: 'source', transform: 'mirror-yz' }, cover: { views: { '0': { r: [0, 0, 0, 1] } }, focus: [] } },
  ];
  assert.deepEqual(resolveStepView(rows, 1, '0'), mirrored);
  assert.deepEqual(resolveCoverFocus(rows, 1), []);
  assert.deepEqual(resolveCoverView(rows, 1, '0'), { r: [0, 0, 0, 1] });
});

// TYPE GAP (not a fixture defect): `hasExplicitStepView` reads `views` with
// Object.keys, so the ARRAY form a legacy stored doc carries is accepted at
// runtime and is exactly what this line pins - but `ViewStep.views` is declared
// `Record<string,CameraView|number[]>`, which no array satisfies. Narrowing the
// fixture to `{0:...}` would delete the case, so the cast stays and the
// declaration is the thing to widen.
test('hydrated array-form views count as an explicit camera source', () => {
  assert.equal(hasExplicitStepView((({views:[{r:[0,0,0,1],f:0,z:1}]} as unknown) as ViewSteps[number])),true,'hydrated array-form views count as an explicit camera source');
});

function basis(dir:Vector3){
  const f=dir.clone().normalize(), r=new THREE.Vector3(0,1,0).cross(f).normalize(), u=f.clone().cross(r).normalize();
  return {r,u,f};
}
function reflectYZ(v:Vector3){ return new THREE.Vector3(-v.x,v.y,v.z); }

const sourceQ=new THREE.Quaternion()
  .setFromEuler(new THREE.Euler(0.61,-0.83,0.37,'XYZ'))
  .normalize();
const source: CameraView={r:sourceQ.toArray(),f:0,z:1.35};
test('view details, the YZ mirror, exact links and circular links', () => {
  const detailSteps: ViewSteps=[
    {key:'source',stageId:'one',views:{'0':source}},
    {key:'other-stage',stageId:'two'},
    {key:'linked',stageId:'one',orientationLink:{stepKey:'source',transform:'identity'}},
    {key:'inherited',stageId:'one'},
    {key:'inherited-again',stageId:'one'},
    {key:'mirror',stageId:'two',orientationLink:{stepKey:'source'}},
  ];
  const detailSnapshot=JSON.stringify(detailSteps);
  assert.deepEqual(resolveStepViewDetails(detailSteps,0,'0'),{view:source,kind:'explicit',sourceIdx:0});
  assert.equal(resolveStepViewDetails(detailSteps,1,'0'),null,'a different stage does not inherit');
  assert.deepEqual(resolveStepViewDetails(detailSteps,2,'0'),{view:source,kind:'link:identity',sourceIdx:0});
  assert.deepEqual(resolveStepViewDetails(detailSteps,4,'0'),{view:source,kind:'inherited',sourceIdx:2},'inheritance names the linked step that owns the resolved camera');
  assert.equal(resolveStepViewDetails(detailSteps,5,'0')?.kind,'link:mirror-yz');
  assert.equal(resolveStepViewDetails(detailSteps,5,'missing'),null);
  assert.equal(resolveStepViewDetails(detailSteps,4,'0',new Set([4])),null);
  for(let i=0;i<detailSteps.length;i++) assert.deepEqual(resolveStepView(detailSteps,i,'0'),resolveStepViewDetails(detailSteps,i,'0')?.view??null);
  assert.strictEqual(resolveStepView(detailSteps,4,'0'),source,'explicit and inherited camera values retain identity');
  assert.equal(JSON.stringify(detailSteps),detailSnapshot,'resolution does not edit authored cameras');
  const mirrored=mirrorViewAcrossYZ(source);
  assert.ok(mirrored&&mirrored.r.length===4,'a valid source view resolves to a mirrored view');
  assert.equal(mirrored.z,1.35,'mirrored view inherits source zoom');
  assert.equal(mirrored.f,0,'mirrored view preserves the independent flip flag');

  const targetQ=new THREE.Quaternion().fromArray(mirrored.r), camera=basis(ISO);
  const invSource=sourceQ.clone().invert(), invTarget=targetQ.clone().invert();
  const sourceDir=camera.f.clone().applyQuaternion(invSource);
  const targetDir=camera.f.clone().applyQuaternion(invTarget);
  const sourceUp=camera.u.clone().applyQuaternion(invSource);
  const targetUp=camera.u.clone().applyQuaternion(invTarget);
  const sourceRight=camera.r.clone().applyQuaternion(invSource);
  const targetRight=camera.r.clone().applyQuaternion(invTarget);
  assert.ok(targetDir.distanceTo(reflectYZ(sourceDir))<1e-9,'global YZ mirror maps the viewed direction exactly');
  assert.ok(targetUp.distanceTo(reflectYZ(sourceUp))<1e-9,'screen-up stays up instead of producing an upside-down mirrored view');
  assert.ok(targetRight.distanceTo(reflectYZ(sourceRight).multiplyScalar(-1))<1e-9,'screen-right receives the handedness correction');

  const steps: ViewSteps=[
    {id:'duplicate',_k:'right',views:{0:source}},
    {id:'duplicate',_k:'left',views:{0:{r:[0,0,0,1],f:0,z:3}},orientationLink:{stepKey:'right',transform:'mirror-yz'}}
  ];
  assert.deepEqual(resolveStepView(steps,1,0),mirrored,'a link wins over stale local camera data');
  must(at(steps,0).views, 'the right step views')[0]={...source,z:1.8};
  assert.equal((resolveStepView(steps,1,0) as CameraView).z,1.8,'source edits propagate without copying data onto the linked step');
  assert.deepEqual(orientationLinkStatus(steps,1),{linked:true,ok:true,sourceIdx:0,link:{stepKey:'right',transform:'mirror-yz'}},'valid link reports its source by durable key even when ids collide');

  const exactSteps: ViewSteps=[
    {id:'source',_k:'source',views:{0:source},focus:['source-only']},
    {id:'target',_k:'target',orientationLink:{stepKey:'source',transform:'identity'},focus:['target-only']}
  ];
  assert.deepEqual(resolveStepView(exactSteps,1,0),source,'an exact orientation link resolves the source camera without mirroring it');
  assert.deepEqual(resolveStepFocus(exactSteps,1),['target-only'],'a linked destination keeps its own centering exclusions');
  assert.deepEqual(normalizeOrientationLink(at(exactSteps,1).orientationLink),{stepKey:'source',transform:'identity'},'the exact orientation transform is canonical');

  at(steps,0).orientationLink={stepKey:'left',transform:'mirror-yz'};
  assert.equal(resolveStepView(steps,1,0),null,'circular links fail closed instead of recursing');
  assert.equal(orientationLinkStatus(steps,1).reason,'Orientation link is circular','circular link has an actionable status');
  assert.equal(normalizeOrientationLink({stepKey:'left',transform:'unknown'}),null,'unknown transforms are rejected');
  assert.equal(resolveStepView([{id:'left',_k:'left',orientationLink:{stepKey:'missing',transform:'mirror-yz'}}],0,0),null,'missing source resolves to the default view safely');
});

test('camera inheritance and centering exclusions stay inside the stage', () => {
  const inheritedSteps: ViewSteps=[
    {id:'a1',stageId:'stage-a',views:{0:source},focus:['frame']},
    {id:'a2',stageId:'stage-a'},
    {id:'a3',stageId:'stage-a',focus:[]},
    {id:'b1',stageId:'stage-b'}
  ];
  assert.equal(previousStepInStage(inheritedSteps,1),0,'camera inheritance stays inside the selected stage');
  assert.deepEqual(resolveStepView(inheritedSteps,1,0),source,'an unmarked step inherits the previous effective stage view');
  assert.equal(resolveStepView(inheritedSteps,3,0),null,'camera inheritance never crosses a stage boundary');
  assert.deepEqual(resolveStepFocus(inheritedSteps,1),['frame'],'centering exclusions inherit with the camera agreement');
  assert.deepEqual(resolveStepFocus(inheritedSteps,2),[],'an explicit empty centering list clears the inherited exclusions');
  // cfgExclude is Configure visibility only and
  // never enters the framing contract; only step-level exclusions do.
  const exclusionSequence: ViewSequence={steps:inheritedSteps,groups:[{id:'always-out',cfgExclude:true}]};
  const cachedExclusions=resolvedFocusSet(exclusionSequence,1,4);
  assert.deepEqual([...cachedExclusions].sort(),['frame'],'a cfgExclude group never joins the framing exclusions; step exclusions alone do');
  assert.equal(resolvedFocusSet(exclusionSequence,1,4),cachedExclusions,'repeated part checks reuse the revision-bound exclusion set');
  at(must(exclusionSequence.steps, 'the exclusion sequence steps'),1).focus=['frame','bed'];
  assert.deepEqual([...resolvedFocusSet(exclusionSequence,1,5)].sort(),['bed','frame'],'a new sequence revision invalidates the exclusion cache');
});

// Stage covers: a LEAF value tied to its step
// for visibility only. Absent -> the step's resolved playback value; present
// [] -> no exclusions; never another step's cover.
test('stage covers', () => {
  const coverSteps: ViewSteps=[
    {id:'c1',stageId:'stage-c',views:{0:source},focus:['step-frame']},
    {id:'c2',stageId:'stage-c',isStageThumbnail:true},
    {id:'c3',stageId:'stage-c',isStageThumbnail:true,cover:{views:{0:{r:[0,0,0,1],f:0,z:2}},focus:['cover-frame']}},
    {id:'c4',stageId:'stage-c',isStageThumbnail:true,cover:{focus:[]}},
  ];
  assert.deepEqual(resolveCoverView(coverSteps,1,0),source,'a cover with no own view follows the step’s resolved playback view');
  assert.deepEqual(resolveCoverFocus(coverSteps,1),['step-frame'],'a cover with no own list follows the step’s resolved exclusions');
  assert.equal((resolveCoverView(coverSteps,2,0) as CameraView).z,2,'a cover’s own view wins over the step’s playback view');
  assert.deepEqual(resolveCoverFocus(coverSteps,2),['cover-frame'],'a cover’s own exclusion list wins over the step’s');
  assert.deepEqual(resolveCoverFocus(coverSteps,3),[],'an explicit empty cover list frames everything visible');
  assert.deepEqual(resolveStepFocus(coverSteps,2),['step-frame'],'reading a cover never rewrites the step’s own playback exclusions');
  assert.deepEqual(resolveStepView(coverSteps,2,0),source,'the step’s playback view is untouched by its cover');
  assert.deepEqual(resolveCoverView(coverSteps,3,0),source,'a cover never chains to a neighbour’s cover - it falls back to the step chain');
  assert.equal(coverOwnsFocus(coverSteps[3]),true,'an explicit empty list still counts as the cover owning its framing');
  assert.equal(focusOrigin(coverSteps,3,true).kind,'own','the cover’s own framing origin is the cover itself');
  assert.equal(focusOrigin(coverSteps,1,true).kind,'inherited','a following cover reports the step chain it follows');
  const coverSequence: ViewSequence={steps:coverSteps,groups:[]};
  const coverPlayback=resolvedFocusSet(coverSequence,2,1);
  const coverFraming=resolvedFocusSet(coverSequence,2,1,true);
  assert.deepEqual([...coverPlayback],['step-frame'],'the playback exclusion set at a cover step stays the step’s list');
  assert.deepEqual([...coverFraming],['cover-frame'],'the cover exclusion set is cached apart from the step result at the same index');
  assert.equal(resolvedFocusSet(coverSequence,2,1,true),coverFraming,'cover exclusion sets are reused within one revision');
});

test('step-local centering sets', () => {
  const stepSetExclusionSequence: ViewSequence={
    steps:[
      {key:'stage-a_s01',id:'a1',stageId:'stage-a',focus:['occ|literal','set|context','set|stale']},
      {key:'stage-a_s02',id:'a2',stageId:'stage-a',focus:['set|foreign']},
    ],
    groups:[],
    stageTimelines:{
      'stage-a':{segments:[
        {stepKey:'stage-a_s01',sets:[{id:'context',name:'Immediate context',members:['occ|receiver','occ|frame']}],tracks:[]},
        {stepKey:'stage-a_s02',sets:[],tracks:[]},
      ]},
      'stage-b':{segments:[
        {stepKey:'other_s01',sets:[{id:'foreign',name:'Foreign group',members:['occ|foreign-member']}],tracks:[]},
      ]},
    },
  };
  assert.deepEqual(stepLocalSets(stepSetExclusionSequence,0),[{id:'context',name:'Immediate context',members:['occ|receiver','occ|frame']}],'the selected step exposes its own declared centering groups');
  assert.deepEqual([...resolvedFocusSet(stepSetExclusionSequence,0,1)].sort(),['occ|frame','occ|literal','occ|receiver'],'own-step set tokens expand alongside literal occurrence exclusions');
  assert.deepEqual([...resolvedFocusSet(stepSetExclusionSequence,1,1)],[],'a set declared on another step never contributes members to centering fit');
});

test('an inherited-only step is not a link source', () => {
  const inheritedLinkSteps: ViewSteps=[
    {id:'source',stageId:'stage-a',views:{0:source}},
    {id:'source-followup',stageId:'stage-a'},
    {id:'mirror',stageId:'stage-a',orientationLink:{stepKey:'source-followup',transform:'mirror-yz'}}
  ];
  assert.equal(hasExplicitStepView(inheritedLinkSteps[1]),false,'an inherited-only step does not own a camera override');
  assert.equal(resolveStepView(inheritedLinkSteps,2,0),null,'a mirrored link cannot turn an inherited-only step into a source');
  assert.equal(orientationLinkStatus(inheritedLinkSteps,2).reason,'Orientation link source has no explicit camera','invalid inherited sources report the missing camera provenance');
});

test('the retired distance lock', () => {
  const legacy: CameraView & { lockDistance?: boolean; }={r:sourceQ.toArray(),f:0,z:1.35,lockDistance:true};
  assert.equal('lockDistance' in must(mirrorViewAcrossYZ(legacy), 'the mirrored legacy view'),false,'the mirror transform does not reproduce the retired flag');
  assert.equal('lockDistance' in must(mirrorViewAcrossYZ(source), 'the mirrored source view'),false,'an ordinary source mirrors without inventing the field');
});

test('view-link boundaries, pole camera basis, stepKey precedence, focus origins, cart sets, and link chain errors', async () => {
  const { stepKey } = await import('./view-link.js');
  assert.equal(hasExplicitStepView(null), false);
  assert.equal(hasExplicitStepView({ views: {} }), false);
  assert.equal(hasExplicitStepView({ views: { '0': null as unknown as CameraView, '1': source } }), true);

  assert.equal(normalizeOrientationLink(null), null);
  assert.equal(normalizeOrientationLink([]), null);
  assert.equal(normalizeOrientationLink({ stepKey: '   ' }), null);
  assert.deepEqual(normalizeOrientationLink({ stepKey: '  s1  ' }), { stepKey: 's1', transform: 'mirror-yz' });

  assert.equal(mirrorViewAcrossYZ(null), null);
  assert.equal(mirrorViewAcrossYZ([0, 0, 1]), null);
  assert.equal(mirrorViewAcrossYZ([Number.NaN, 0, 0, 1]), null);
  assert.equal(mirrorViewAcrossYZ([0, 0, 0, 0]), null);
  const fromArray = must(mirrorViewAcrossYZ([0, 0, 0, 2]), 'array view');
  assert.equal(fromArray.f, 0);
  assert.equal(fromArray.z, 1);
  assert.ok(Math.abs(new THREE.Quaternion().fromArray(fromArray.r).length() - 1) < 1e-9);
  const flipped = must(mirrorViewAcrossYZ({ r: [0, 0, 0, 1], f: 1, z: -2, ground: { face: 'TOP' } }), 'flipped view');
  assert.equal(flipped.f, 1);
  assert.equal(flipped.z, 1);
  assert.equal(flipped.ground?.face, 'TOP');
  const poleMirrored = must(mirrorViewAcrossYZ(source, new THREE.Vector3(0, 1, 0)), 'pole camera mirror');
  assert.ok(Math.abs(new THREE.Quaternion().fromArray(poleMirrored.r).length() - 1) < 1e-9);

  assert.equal(stepKey(null), '');
  assert.equal(stepKey({ key: '  k1  ', _k: 'k2', id: 'k3' }), 'k1');
  assert.equal(stepKey({ key: '   ', _k: ' k2 ', id: 'k3' }), 'k2');
  assert.equal(stepKey({ id: ' k3 ' }), 'k3');

  const stageSteps: ViewSteps = [
    { key: 'a', group: 'g1', focus: ['p1', '', 'p1', 42 as unknown as string] },
    { key: 'b', stepGroup: 'g2' },
    { key: 'c', stepGroup: 'g1', cover: [] as unknown as NonNullable<ViewSteps[number]['cover']> },
  ];
  assert.equal(previousStepInStage(null, 0), -1);
  assert.equal(previousStepInStage(stageSteps, 0), -1);
  assert.equal(previousStepInStage(stageSteps, 1.5), -1);
  assert.equal(previousStepInStage(stageSteps, 99), -1);
  assert.equal(previousStepInStage(stageSteps, 2), 0);
  assert.deepEqual(resolveStepFocus(stageSteps, 0), ['p1']);
  assert.deepEqual(resolveStepFocus(stageSteps, 1), []);
  assert.deepEqual(resolveStepFocus(stageSteps, 99), []);
  assert.deepEqual(resolveCoverFocus(stageSteps, 99), []);
  assert.equal(resolveCoverView(stageSteps, 99, '0'), null);
  assert.equal(resolveStepViewDetails(stageSteps, -1, '0'), null);
  assert.deepEqual(focusOrigin(stageSteps, 99), { kind: 'none', sourceIdx: -1 });
  assert.deepEqual(focusOrigin(stageSteps, 1), { kind: 'none', sourceIdx: -1 });
  assert.deepEqual(focusOrigin(stageSteps, 0), { kind: 'own', sourceIdx: 0 });
  assert.deepEqual(focusOrigin(stageSteps, 2), { kind: 'inherited', sourceIdx: 0 });
  assert.equal(coverOwnsFocus(stageSteps[2]), false);

  const trackSetSeq = {
    steps: [
      { key: 's1', stageId: 'st', focus: ['set|trSet', 'set|cart_1'] },
      { key: 'dup', stageId: 'st' },
    ],
    groups: [{ id: 'grp_x' }],
    roleGroup: { 'occ|m1': 'grp_x' },
    carts: [{ id: 'cart_1', label: 'Cart 1', history: [{ step: 's1', add: ['grp_x', 'occ|m2'] }] }],
    stageTimelines: {
      st: {
        segments: [
          {
            stepKey: 's1',
            sets: [],
            tracks: [{ target: 'occ|a', set: 'trSet', setName: 'Track Set' }],
            bridgeBefore: { tracks: [{ target: 'occ|b', set: 'brSet', setName: 'Bridge Set' }] },
          },
          { stepKey: 'dup', sets: [], tracks: [] },
        ],
      },
      st2: { segments: [{ stepKey: 'dup', sets: [], tracks: [] }] },
    },
  } as unknown as ViewSequence;
  const sets = stepLocalSets(trackSetSeq, 0);
  assert.ok(sets.some(s => s.id === 'trSet' && s.name === 'Track Set'));
  assert.ok(sets.some(s => s.id === 'brSet' && s.name === 'Bridge Set'));
  assert.deepEqual(stepLocalSets(trackSetSeq, 1), []);
  assert.deepEqual([...resolvedFocusSet(null, 0)], []);
  const expanded = resolvedFocusSet(trackSetSeq, 0, Number.NaN);
  assert.ok(expanded.has('occ|a'));
  assert.ok(expanded.has('occ|m1'));
  assert.ok(expanded.has('occ|m2'));

  const chainSteps: ViewSteps = [
    { key: 'base', views: { '0': source } },
    { key: 'mid', orientationLink: { stepKey: 'base', transform: 'identity' } },
    { key: 'leaf', orientationLink: { stepKey: 'mid', transform: 'identity' } },
    { key: 'broken', orientationLink: { stepKey: 'ghost', transform: 'identity' } },
    { key: 'chainMissing', orientationLink: { stepKey: 'broken', transform: 'identity' } },
    { key: 'self', orientationLink: { stepKey: 'self', transform: 'identity' } },
    { key: 'badLink', orientationLink: { stepKey: '', transform: 'identity' } },
    { key: 'dupKey', views: { '0': source } },
    { key: 'dupKey', views: { '0': source } },
    { key: 'ambig', orientationLink: { stepKey: 'dupKey', transform: 'identity' } },
  ];
  assert.deepEqual(orientationLinkStatus(chainSteps, 0), { linked: false, ok: true, sourceIdx: -1, link: null });
  assert.equal(orientationLinkStatus(chainSteps, 2).reason, 'Orientation link source has no explicit camera');
  assert.equal(orientationLinkStatus(chainSteps, 3).reason, 'Orientation link source is missing or ambiguous');
  assert.equal(orientationLinkStatus(chainSteps, 4).reason, 'Orientation link chain has a missing step');
  assert.equal(orientationLinkStatus(chainSteps, 5).reason, 'Orientation link is circular');
  assert.equal(orientationLinkStatus(chainSteps, 6).reason, 'Invalid orientation link');
  assert.equal(orientationLinkStatus(chainSteps, 9).reason, 'Orientation link source is missing or ambiguous');
  assert.equal(resolveStepViewDetails(chainSteps, 2, '0'), null);
});

test('a shared camera follows its replacement only in the stage and state it was authored for', () => {
  const descriptor = { descriptors: {
    primary: { buildCells: { mode: { a: 'need' } } },
    base: { focusTwinOf: 'primary', buildCells: { mode: { b: 'need' } } },
    alternate: { extends: 'base' },
  } };
  const make = (id: string, key: string, name = id) => ({
    id, kind: 'belt', descriptor: name, initialState: 'start', stepStates: { [key]: 'ready' },
  });
  const sequence = {
    steps: [
      { key: 'route', stageId: 'work', focus: ['belt|primary'], cover: { focus: [] } },
      { key: 'next', stageId: 'work' },
    ],
    stageTimelines: {
      work: { smartObjects: [make('primary', 'route'), make('alternate', 'route'), make('other', 'next', 'alternate')] },
      later: { smartObjects: [make('copy', 'route', 'alternate')] },
    },
  };
  const initial = ['belt|primary'], both = [...initial, 'belt|alternate'];
  assert.deepEqual([...resolvedFocusSet(sequence, 0)], initial);
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 0, false, descriptor)], both);
  assert.deepEqual([...resolvedFocusSet(sequence, 1, 0, false, descriptor)], both);
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 0, true, descriptor)], []);
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 0, false, {})], initial);
  const excluded = { descriptors: { ...descriptor.descriptors, primary: { buildCells: { mode: { b: 'out' } } } } };
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 0, false, excluded)], both);
  const overlapping = { descriptors: { ...descriptor.descriptors, alternate: { extends: 'base', buildCells: { mode: { a: 'need', b: 'need' } } } } };
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 0, false, overlapping)], initial);
  sequence.stageTimelines.work.smartObjects.push(make('another', 'route', 'alternate'));
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 1, false, descriptor)], initial);
  sequence.stageTimelines.work.smartObjects.pop();
  sequence.stageTimelines.work.smartObjects.push(make('another', 'route', 'primary'));
  assert.deepEqual([...resolvedFocusSet(sequence, 0, 2, false, descriptor)], initial);
});

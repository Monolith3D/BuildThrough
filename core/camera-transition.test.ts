import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { BoxGeometry, Group, Mesh, MeshBasicMaterial, Object3D, Vector3 } from 'three';
import { at, must } from './checked.js';
import type { TimelineStep } from './stage-timeline.js';

// Deliberately partial: the app reads only `search` and `pathname` off it, so the
// stub is cast rather than completed with the other nine `Location` members.
globalThis.location=(({search:'?builder=1',pathname:'/builder.html'} as unknown) as Location);

const THREE=await import('three');
const { ST }=await import('./state.js');
const { PLAYER_STATE, setPlayer }=await import('./state-player.js');
const { CURSOR_STATE, setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { pivotTracksCellFrame, authoredFitSamples, cellQuatAt, fitStagePreview, motionFramingOf, renderTransition, returnToDefaultThen }=await import('./consumer-fit.js');
const { ISO }=await import('./constants.js');
const { mirrorViewAcrossYZ }=await import('./view-link.js');

// Shared by the camera fit, transition and wobble tests, built in the first one.
let root: Group, cell: Group, mesh: Mesh<BoxGeometry, MeshBasicMaterial>, sourceStep: TimelineStep;
// The sequence every test drives, read fresh on each use like the ST.SEQ it replaces.
const seq=()=>must(SEQUENCE_STATE.SEQ, 'the Builder sequence');
// The timeline types roleGroup as string-valued, but a part with no home group is null in the
// authored layer (core/state-authored.ts) and the timeline reads it through String(). The fixtures
// keep that null, so this one cast admits it until the app type does.
const roleGroupOf=(homes:Record<string,string|null>)=>homes as Record<string,string>;
const anchorOf=(center:Vector3,pose:{pos:Vector3; target:Vector3})=>{
  const forward=pose.target.clone().sub(pose.pos).normalize();
  let right=forward.clone().cross(new THREE.Vector3(0,1,0));
  if(right.lengthSq()<1e-12) right=forward.clone().cross(new THREE.Vector3(0,0,1));
  right.normalize();
  const up=right.clone().cross(forward).normalize();
  const delta=center.clone().sub(pose.pos), depth=delta.dot(forward);
  return {x:delta.dot(right)/depth,y:delta.dot(up)/depth,depth};
};

test('the Builder camera fit and transition',async()=>{
  root=new THREE.Group(); cell=new THREE.Group();
  root.add(cell);
  mesh=new THREE.Mesh(new THREE.BoxGeometry(20,10,8),new THREE.MeshBasicMaterial());
  mesh.userData.seat=new THREE.Vector3();
  mesh.userData.cellVi=0;
  cell.add(mesh);

  setModel('registry', new Map([['moving',{members:new Set([0]),meshes:[mesh],vi:0}]]));
  setModel('cells', [{group:cell,root:cell}]);
  ST.spreadRoot=root;
  ST.pivot=new THREE.Group();
  setCursor('previewVariant', 0);
  setCursor('cur', 0);
  setCursor('t', 0);
  setSequence('seqRev', 1);
  ST._ndCache={key:'',d:0};
  setModel('BUILD', null);
  setSurfaces('configOn', false);
  ST.camera=new THREE.PerspectiveCamera(35,16/9,0.1,8000);
  ST.camera.position.set(0,0,100);
  ST.cameraP=ST.camera;
  // Two deliberately partial stubs: the fit path reads `controls.target` and calls
  // `controls.update()`, and reads only the canvas client box, so neither is
  // completed to the full OrbitControls / HTMLCanvasElement surface.
  ST.controls=(({target:new THREE.Vector3(),update(){}} as unknown) as typeof ST.controls);
  ST.canvas=(({clientWidth:960,clientHeight:540} as unknown) as HTMLCanvasElement);
  setSequence('SEQ', {
    groups:[],
    roleGroup:roleGroupOf({moving:null}),
    steps:[{
      start:{visible:['moving'],pose:{moving:[600,0,0]}},
      finish:{visible:['moving'],pose:{}},
      anim:{duration:600,delay:420},
      motion:{v:1,cells:{0:{entrance:true}}},
      // Keyed by variant id, the shape TimelineStep declares and Builder writes. The
      // array literal this used to be reads the same through `views[0]`, but it is a
      // legacy shape the type does not admit and view-link's repair pass skips
      // outright (Array.isArray(step.views)).
      views:{0:{r:[0,0,0,1],f:0,z:1.5}}
    }]
  });

  // A mesh flagged userData.noFrame is scenery for every camera walk: a belt
  // ribbon draws but never frames, its end parts do.
  {
    const scenery=new THREE.Mesh(new THREE.BoxGeometry(2000,2000,2000),new THREE.MeshBasicMaterial());
    scenery.userData.seat=new THREE.Vector3(); scenery.userData.cellVi=0; scenery.userData.noFrame=true;
    scenery.position.set(5000,0,0);
    const part=new THREE.Mesh(new THREE.BoxGeometry(20,10,8),new THREE.MeshBasicMaterial());
    part.userData.seat=new THREE.Vector3(); part.userData.cellVi=0;
    const holder=new THREE.Group(); holder.add(scenery); holder.add(part);
    const { fitSamples }=await import('./consumer-fit.js');
    const savedModel={registry:MODEL_STATE.registry,cells:MODEL_STATE.cells}, savedSequence=SEQUENCE_STATE.SEQ, saved={spreadRoot:ST.spreadRoot,previewVariant:CURSOR_STATE.previewVariant};
    setModel('registry', new Map([['belt',{members:new Set([0]),meshes:[scenery,part],vi:0}]]));
    setModel('cells', [{group:holder,root:holder}]); ST.spreadRoot=holder; setSequence('SEQ', null); setCursor('previewVariant', 0);
    holder.updateMatrixWorld(true);
    const framed=fitSamples().box;
    assert.ok(framed.containsPoint(new THREE.Vector3(0,0,0)),'the ordinary part is framed');
    assert.ok(!framed.containsPoint(new THREE.Vector3(5000,0,0)),'noFrame scenery never enters the frame');
    Object.assign(MODEL_STATE,savedModel); ST.spreadRoot=saved.spreadRoot; setSequence('SEQ', savedSequence); setCursor('previewVariant', saved.previewVariant);
  }

  sourceStep=at(seq().steps,0); sourceStep.id='right-camera-step';
  must(sourceStep.views, 'the source step views')[0]={r:new THREE.Quaternion().setFromEuler(new THREE.Euler(.4,-.7,.2)).toArray(),f:0,z:1.4};
  const linkedStep: import('./stage-timeline.js').TimelineStep={id:'left-camera-step',_k:'left-camera-step',orientationLink:{stepKey:'right-camera-step',transform:'mirror-yz'},start:{visible:['moving'],pose:{}},finish:{visible:['moving'],pose:{}},anim:{duration:600,delay:420}};
  seq().steps.push(linkedStep);
  const expectedLinked=must(mirrorViewAcrossYZ(must(sourceStep.views, 'the source step views')[0]), 'the mirrored linked view');
  assert.ok(cellQuatAt(1,0).angleTo(new THREE.Quaternion().fromArray(expectedLinked.r))<1e-9,
    'Builder transition orientation resolves the linked mirrored camera instead of requiring copied views');
  const firstLinked=cellQuatAt(1,0);
  must(sourceStep.views, 'the source step views')[0]={r:new THREE.Quaternion().setFromEuler(new THREE.Euler(-.2,.55,-.35)).toArray(),f:0,z:1.1};
  assert.ok(cellQuatAt(1,0).angleTo(firstLinked)>.1,
    'Builder transition endpoint follows a later source camera edit without rewriting the linked step');
  must(sourceStep.views, 'the source step views')[0]={r:[0,0,0,1],f:0,z:1.5};
  seq().steps=[sourceStep];

  const authored=authoredFitSamples(0,()=>true);
  assert.ok(authored.pts.length>0,'authored camera fit samples visible geometry');
  assert.ok(Math.abs(authored.box.min.x+10)<1e-6&&Math.abs(authored.box.max.x-610)<1e-6,
    'camera fit includes authored offset and seated poses without the synthetic off-screen launch');
  assert.ok(mesh.position.x>600,
    'sampling restores the live synthetic launch after measuring only authored poses');

  const endpoint=motionFramingOf(authored,ISO);
  assert.ok(Math.abs(endpoint.pos.distanceTo(endpoint.target)-must(endpoint.R, 'the endpoint fit').dist/1.5)<1e-9,
    'the transition endpoint honors the saved per-step zoom');

  fitStagePreview(0);
  const cachedPosition=ST.camera.position.clone(), registryForEach=MODEL_STATE.registry.forEach.bind(MODEL_STATE.registry);
  let cachedFrameRegistryPasses=0;
  // Counting spies over the registry's own forEach: each one replaces the Map's
  // method on the instance, and the last call puts the original back.
  const spyRegistryForEach=(fn:typeof MODEL_STATE.registry.forEach)=>{ MODEL_STATE.registry.forEach=fn; };
  spyRegistryForEach(callback=>{ cachedFrameRegistryPasses++; registryForEach(callback); });
  setPlayer('animOn', true);
  ST.camera.position.x+=20;
  returnToDefaultThen(()=>{});
  assert.equal(cachedFrameRegistryPasses,0,
    'returning to an unchanged Builder step camera reuses its fitted frame without rescanning geometry');
  assert.ok(PLAYER_STATE.camTween&&PLAYER_STATE.camTween.toP.distanceTo(cachedPosition)<1e-9,
    'the cached camera frame remains the exact canonical tween destination');
  setPlayer('camTween', null);
  spyRegistryForEach(registryForEach);

  const fromPos=new THREE.Vector3(0,0,100), toPos=new THREE.Vector3(100,0,100);
  const fromTarget=new THREE.Vector3(), toTarget=new THREE.Vector3(100,0,0);
  // The pure camera-interpolation record: no shared centres, so no pivot, and the
  // cell base is its own current position so the record cannot move the model.
  // `dur`, `pivotW` and `Rw` are carried because the record IS one - the renderer
  // never reads them, and writing them down is what proves the omissions below are
  // the deliberate ones.
  const transition: import('./consumer-fit.js').ConsumerPreviewTransition={
    vi:0,
    fromStep:0,
    toStep:0,
    dur:600,
    camFrom:{pos:fromPos,target:fromTarget},
    camTo:{pos:toPos,target:toTarget},
    qFrom:new THREE.Quaternion(),
    qTo:new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2),
    fromState:new Map(),
    toStartState:new Map(),
    crossSlide:false,
    slideD:100,
    pivotW:new THREE.Vector3(),
    Rw:new THREE.Quaternion(),
    cellBasePosition:cell.position.clone(),
    sharedCenterFrom:null,
    sharedCenterTo:null,
    pivotFramingDiffers:false
  };
  renderTransition(transition,0.25);
  assert.ok(ST.camera.position.x>0&&ST.camera.position.x<100,
    'camera interpolation begins during the first transition phase instead of waiting for a compressed middle-phase zoom');
  assert.ok(cell.quaternion.angleTo(transition.qFrom)<1e-9,
    'camera smoothing does not move the existing middle-phase model turn into the first part-motion phase');
  renderTransition(transition,1);
  assert.ok(ST.camera.position.distanceTo(toPos)<1e-9,
    'camera interpolation lands exactly on the steady-fit endpoint');
  assert.ok(ST.controls.target.distanceTo(toTarget)<1e-9,
    'camera target interpolation lands exactly on the steady-fit target');

  const sharedBasePosition=new THREE.Vector3(25,0,0);
  const sharedMeshPosition=new THREE.Vector3(120,0,0);
  const sharedToMeshPosition=new THREE.Vector3(0,30,170);
  const sharedFromQuat=new THREE.Quaternion();
  const sharedToQuat=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),Math.PI/2);
  cell.position.copy(sharedBasePosition);
  cell.quaternion.copy(sharedFromQuat);
  mesh.position.copy(sharedMeshPosition);
  mesh.visible=true;
  root.updateMatrixWorld(true);
  const sharedCenterFrom=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  cell.quaternion.copy(sharedToQuat);
  mesh.position.copy(sharedToMeshPosition);
  root.updateMatrixWorld(true);
  const sharedCenterTo=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  cell.quaternion.copy(sharedFromQuat);
  mesh.position.copy(sharedMeshPosition);
  root.updateMatrixWorld(true);

  const sharedFromState=new Map([['moving',{vis:true,pos:[sharedMeshPosition.clone()]}]]);
  const sharedToState=new Map([['moving',{vis:true,pos:[sharedToMeshPosition.clone()]}]]);
  const sharedCamera={pos:new THREE.Vector3(0,0,500),target:new THREE.Vector3()};
  const centeredTurn: import('./consumer-fit.js').ConsumerPreviewTransition={
    vi:0,
    fromStep:0,
    dur:600,
    camFrom:sharedCamera,
    camTo:sharedCamera,
    qFrom:sharedFromQuat,
    qTo:sharedToQuat,
    fromState:sharedFromState,
    toStartState:sharedToState,
    crossSlide:false,
    slideD:100,
    pivotW:new THREE.Vector3(),
    Rw:new THREE.Quaternion(),
    cellBasePosition:sharedBasePosition,
    sharedCenterFrom,
    sharedCenterTo,
    // EQUAL focus on both sides: the context group is present and visible, but it does not split the
    // framing, so the pivot stays the one shared subject. Written down rather than left to an absent
    // field - the differing-focus split is pinned by `focusChange` and `wobble` below.
    toStep:0,
    pivotFramingDiffers:false
  };
  const contextMesh=new THREE.Mesh(new THREE.BoxGeometry(1000,20,20),new THREE.MeshBasicMaterial());
  contextMesh.userData.cellVi=0;
  contextMesh.position.set(1500,0,0);
  cell.add(contextMesh);
  MODEL_STATE.registry.set('context',{members:new Set([0]),meshes:[contextMesh],vi:0});
  seq().groups=[{id:'assembly'},{id:'context-group'}];
  seq().roleGroup={moving:'assembly',focusEffective:'context-group'};
  at(seq().steps,0).focus=['assembly'];
  nextSeqRev();
  centeredTurn.fromState.set('context',{vis:true,pos:[contextMesh.position.clone()]});
  centeredTurn.toStartState.set('context',{vis:true,pos:[contextMesh.position.clone()]});
  const transitionRegistryForEach=MODEL_STATE.registry.forEach.bind(MODEL_STATE.registry);
  let transitionRegistryPasses=0;
  spyRegistryForEach(callback=>{ transitionRegistryPasses++; transitionRegistryForEach(callback); });
  renderTransition(centeredTurn,0.5);
  assert.equal(transitionRegistryPasses,0,
    'transition frames reuse their visible occurrence rows instead of rescanning the complete geometry registry');
  root.updateMatrixWorld(true);
  const turnCenter=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  assert.ok(turnCenter.distanceTo(sharedCenterFrom)<1e-6,
    'the orientation phase pivots shared geometry around its actual transition-start bounds');
  assert.equal(contextMesh.visible,true,
    'context geometry stays visible while being left out of the equal-focus transition pivot');
  assert.ok(mesh.position.distanceTo(sharedMeshPosition)<1e-9,
    'next-step offsets are not applied before the current geometry finishes turning');
  assert.ok(cell.position.distanceTo(sharedBasePosition)>1,
    'the middle orientation phase applies a temporary cell translation to cancel the origin orbit');
  renderTransition(centeredTurn,5/6);
  root.updateMatrixWorld(true);
  const midpointCenter=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  const expectedMidpoint=sharedCenterFrom.clone().lerp(sharedCenterTo,0.5);
  assert.ok(midpointCenter.distanceTo(expectedMidpoint)<1e-6,
    'shared visible geometry relocates linearly only after the current-center turn');
  renderTransition(centeredTurn,1);
  assert.ok(cell.position.distanceTo(sharedBasePosition)<1e-9,
    'collective-center compensation returns exactly to the canonical cell position at the endpoint');
  assert.ok(mesh.position.distanceTo(sharedToMeshPosition)<1e-9,
    'the hand-off lands exactly on the next step start position');
  spyRegistryForEach(transitionRegistryForEach);

  MODEL_STATE.registry.delete('context');
  cell.remove(contextMesh);
  seq().groups=[];
  seq().roleGroup=roleGroupOf({moving:null});
  delete at(seq().steps,0).focus;
  nextSeqRev();
  centeredTurn.fromState.delete('context');
  centeredTurn.toStartState.delete('context');

  cell.position.copy(sharedBasePosition);
  cell.quaternion.copy(sharedFromQuat);
  mesh.position.copy(sharedMeshPosition);
  root.updateMatrixWorld(true);
  const movingCameraTurn={
    ...centeredTurn,
    camFrom:{pos:sharedCenterFrom.clone().add(new THREE.Vector3(0,0,500)),target:sharedCenterFrom.clone()},
    camTo:{pos:sharedCenterTo.clone().add(new THREE.Vector3(300,200,400)),target:sharedCenterTo.clone()}
  };
  renderTransition(movingCameraTurn,0.5);
  root.updateMatrixWorld(true);
  const cameraAnchoredCenter=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  const cameraForward=ST.controls.target.clone().sub(ST.camera.position).normalize();
  const cameraDelta=cameraAnchoredCenter.clone().sub(ST.camera.position);
  const cameraLateral=cameraDelta.clone().addScaledVector(cameraForward,-cameraDelta.dot(cameraForward));
  assert.ok(cameraLateral.length()<1e-6,
    'the current-center turn stays at its starting screen anchor while the hand-off camera changes');

  // A destination step that carries its OWN focus frames a different subject than
  // the blanket source step, so the pivot has to end on that subject and migrate
  // across the beat.
  cell.add(contextMesh);
  MODEL_STATE.registry.set('context',{members:new Set([0]),meshes:[contextMesh],vi:0});
  seq().groups=[{id:'assembly'},{id:'context-group'}];
  seq().roleGroup={moving:'assembly',focusEffective:'context-group'};
  const destinationStep: TimelineStep={id:'destination-step',_k:'destination-step',start:{visible:['moving','context']},finish:{visible:['moving','context']},anim:{duration:600,delay:420},focus:['assembly']};
  seq().steps=[sourceStep,destinationStep];
  nextSeqRev();
  cell.position.copy(sharedBasePosition);
  cell.quaternion.copy(sharedFromQuat);
  mesh.position.copy(sharedMeshPosition);
  mesh.visible=true;
  contextMesh.visible=true;
  root.updateMatrixWorld(true);
  const originSubject=new THREE.Box3().setFromObject(mesh).union(new THREE.Box3().setFromObject(contextMesh)).getCenter(new THREE.Vector3());
  cell.quaternion.copy(sharedToQuat);
  mesh.position.copy(sharedToMeshPosition);
  root.updateMatrixWorld(true);
  const destinationSubject=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  cell.quaternion.copy(sharedFromQuat);
  mesh.position.copy(sharedMeshPosition);
  root.updateMatrixWorld(true);
  const liveAnchor=(object:Object3D)=>anchorOf(new THREE.Box3().setFromObject(object).getCenter(new THREE.Vector3()),{pos:ST.camera.position,target:ST.controls.target});
  const focusChange: import('./consumer-fit.js').ConsumerPreviewTransition={
    vi:0,
    fromStep:0,
    toStep:1,
    dur:600,
    pivotW:new THREE.Vector3(),
    Rw:new THREE.Quaternion(),
    camFrom:{pos:originSubject.clone().add(new THREE.Vector3(0,0,500)),target:originSubject.clone()},
    camTo:{pos:destinationSubject.clone().add(new THREE.Vector3(140,110,430)),target:destinationSubject.clone()},
    qFrom:sharedFromQuat,
    qTo:sharedToQuat,
    fromState:new Map([['moving',{vis:true,pos:[sharedMeshPosition.clone()]}],['context',{vis:true,pos:[contextMesh.position.clone()]}]]),
    toStartState:new Map([['moving',{vis:true,pos:[sharedToMeshPosition.clone()]}],['context',{vis:true,pos:[contextMesh.position.clone()]}]]),
    crossSlide:false,
    slideD:100,
    cellBasePosition:sharedBasePosition,
    sharedCenterFrom:originSubject,
    sharedCenterTo:destinationSubject,
    pivotFramingDiffers:true
  };
  const destinationTarget=anchorOf(destinationSubject,focusChange.camTo);
  const anchorGap=(fp:number)=>{
    renderTransition(focusChange,fp);
    root.updateMatrixWorld(true);
    const live=liveAnchor(mesh);
    return Math.hypot(live.x-destinationTarget.x,live.y-destinationTarget.y);
  };
  const gapAtStart=anchorGap(0), gapAtThird=anchorGap(1/3), gapAtTwoThirds=anchorGap(2/3), gapAtEnd=anchorGap(1);
  assert.ok(gapAtThird<gapAtStart&&gapAtTwoThirds<gapAtThird&&gapAtEnd<gapAtTwoThirds,
    'a focus-changing transition closes on the destination framing monotonically instead of dumping the move into the last third');
  assert.ok(gapAtStart-gapAtThird>0.2*(gapAtStart-gapAtEnd),
    'the settle rides the whole beat, so the destination subject is already migrating during the first third');
  renderTransition(focusChange,1);
  root.updateMatrixWorld(true);
  const settledSubject=new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  assert.ok(settledSubject.distanceTo(destinationSubject)<1e-6,
    'the pivot ends on the destination step\'s own framed subject, not the departing step\'s');
  assert.ok(cell.position.distanceTo(sharedBasePosition)<1e-6,
    'the focus-changing hand-off still returns the cell to its canonical position');

  // The same record with matching focus keeps the established motion: the
  // departing step's subject holds its screen anchor through the first two thirds.
  const matchedFocus={...focusChange,pivotFramingDiffers:false};
  const originAtStart=anchorOf(originSubject,focusChange.camFrom);
  renderTransition(matchedFocus,0.5);
  root.updateMatrixWorld(true);
  // The tracked point is the framed subject's box centre under the pivot's own
  // definition: in the cell's frame when pivotTracksCellFrame() (a material point
  // of the model, mapped back to world), world axis-aligned otherwise.
  const pinnedCenter=(()=>{
    const meshes=[mesh,contextMesh] as const;
    if(!pivotTracksCellFrame()) return new THREE.Box3().setFromObject(meshes[0]).union(new THREE.Box3().setFromObject(meshes[1])).getCenter(new THREE.Vector3());
    const toCell=new THREE.Matrix4().copy(cell.matrixWorld).invert(), box=new THREE.Box3(), scratch=new THREE.Box3();
    meshes.forEach(m=>{ m.geometry.computeBoundingBox(); scratch.copy(must(m.geometry.boundingBox, 'the mesh bounding box')).applyMatrix4(new THREE.Matrix4().multiplyMatrices(toCell,m.matrixWorld)); box.union(scratch); });
    return box.getCenter(new THREE.Vector3()).applyMatrix4(cell.matrixWorld);
  })();
  const pinnedAnchor=anchorOf(pinnedCenter,{pos:ST.camera.position,target:ST.controls.target});
  assert.ok(Math.hypot(pinnedAnchor.x-originAtStart.x,pinnedAnchor.y-originAtStart.y)<1e-6,
    'matching focus keeps the departing subject pinned at its start anchor through the middle phase');
  renderTransition(matchedFocus,0.5);
  root.updateMatrixWorld(true);
  const matchedGap=Math.hypot(liveAnchor(mesh).x-destinationTarget.x,liveAnchor(mesh).y-destinationTarget.y);
  assert.ok(matchedGap>gapAtTwoThirds,
    'the matched-focus profile never performs the focus-changing migration');

  MODEL_STATE.registry.delete('context');
  cell.remove(contextMesh);
  seq().groups=[];
  seq().roleGroup=roleGroupOf({moving:null});
  seq().steps=[sourceStep];
  nextSeqRev();
});

test('the wobble case',()=>{
  // ── the wobble case ───────────────────────────────────────────────────────────
  // Proportioned like the belt pairs that exposed it: two framed subjects about
  // 60 mm apart, a camera 300 units out and a 98 degree turn, with a framed part
  // (the witness) 150 mm from the pivot. The pivot itself is monotone either way;
  // the witness is what swings when the model turns around a pivot that is still
  // out at the departing subject, so the depth of a REAL framed part is what this
  // case measures.
  mesh.visible=false;
  const wobbleCell=cell;
  const boxMesh=(size:number,at:Vector3)=>{
    const made=new THREE.Mesh(new THREE.BoxGeometry(size,size,size),new THREE.MeshBasicMaterial());
    made.userData.cellVi=0; made.position.copy(at); made.visible=true; wobbleCell.add(made); return made;
  };
  const spine=boxMesh(40,new THREE.Vector3(0,0,0));
  const departing=boxMesh(40,new THREE.Vector3(-120,0,0));
  const witness=boxMesh(30,new THREE.Vector3(164,0,44));
  MODEL_STATE.registry.set('spine',{members:new Set([0]),meshes:[spine],vi:0});
  MODEL_STATE.registry.set('departing',{members:new Set([0]),meshes:[departing],vi:0});
  MODEL_STATE.registry.set('witness',{members:new Set([0]),meshes:[witness],vi:0});
  seq().groups=[{id:'spine-group'},{id:'departing-group'},{id:'witness-group'}];
  seq().roleGroup=roleGroupOf({spine:'spine-group',departing:'departing-group',witness:'witness-group',moving:null});
  const wobbleFrom: TimelineStep={id:'wobble-from',_k:'wobble-from',start:{visible:['spine','departing','witness']},finish:{visible:['spine','departing','witness']},anim:{duration:600,delay:500}};
  const wobbleTo: TimelineStep={id:'wobble-to',_k:'wobble-to',start:{visible:['spine','departing','witness']},finish:{visible:['spine','departing','witness']},anim:{duration:600,delay:500},focus:['departing-group']};
  seq().steps=[wobbleFrom,wobbleTo];
  nextSeqRev();
  const wobbleBase=new THREE.Vector3();
  const wobbleFromQuat=new THREE.Quaternion();
  const wobbleToQuat=new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,1,0),98*Math.PI/180);
  const wobbleBoxOf=(...objects:Object3D[])=>objects.reduce((box,object)=>box.union(new THREE.Box3().setFromObject(object)),new THREE.Box3());
  wobbleCell.position.copy(wobbleBase);
  wobbleCell.quaternion.copy(wobbleFromQuat);
  root.updateMatrixWorld(true);
  const wobbleStartSubject=wobbleBoxOf(spine,departing,witness).getCenter(new THREE.Vector3());
  wobbleCell.quaternion.copy(wobbleToQuat);
  root.updateMatrixWorld(true);
  const wobbleEndSubject=wobbleBoxOf(spine,witness).getCenter(new THREE.Vector3());
  wobbleCell.quaternion.copy(wobbleFromQuat);
  root.updateMatrixWorld(true);
  const wobbleState=()=>new Map([
    ['spine',{vis:true,pos:[spine.position.clone()]}],
    ['departing',{vis:true,pos:[departing.position.clone()]}],
    ['witness',{vis:true,pos:[witness.position.clone()]}]]);
  const wobbleCamFrom={pos:wobbleStartSubject.clone().add(new THREE.Vector3(210,90,180)),target:wobbleStartSubject.clone()};
  const wobbleCamTo={pos:wobbleEndSubject.clone().add(new THREE.Vector3(-60,120,270)),target:wobbleEndSubject.clone()};
  const wobble: import('./consumer-fit.js').ConsumerPreviewTransition={
    vi:0,
    fromStep:0,
    toStep:1,
    dur:600,
    pivotW:new THREE.Vector3(),
    Rw:new THREE.Quaternion(),
    camFrom:wobbleCamFrom,
    camTo:wobbleCamTo,
    qFrom:wobbleFromQuat,
    qTo:wobbleToQuat,
    fromState:wobbleState(),
    toStartState:wobbleState(),
    crossSlide:false,
    slideD:100,
    cellBasePosition:wobbleBase,
    sharedCenterFrom:wobbleStartSubject,
    sharedCenterTo:wobbleEndSubject,
    pivotFramingDiffers:true
  };
  const smoothstep=(t:number)=>t*t*(3-2*t);
  const wobbleSamples: {fp:number; x:number; y:number; depth:number; turn:number}[]=[];
  for(let sample=0;sample<=20;sample++){
    const fp=sample/20;
    renderTransition(wobble,fp);
    root.updateMatrixWorld(true);
    const live=anchorOf(new THREE.Box3().setFromObject(witness).getCenter(new THREE.Vector3()),{pos:ST.camera.position,target:ST.controls.target});
    wobbleSamples.push({fp,x:live.x,y:live.y,depth:live.depth,
      turn:wobbleCell.quaternion.angleTo(wobbleFromQuat)/wobbleFromQuat.angleTo(wobbleToQuat)});
  }
  const wobbleCameraDistance=wobbleCamTo.pos.distanceTo(wobbleCamTo.target);
  const wobbleDepths=wobbleSamples.map(sample=>sample.depth);
  const wobbleLow=Math.min(at(wobbleDepths,0),at(wobbleDepths,wobbleDepths.length-1));
  const wobbleHigh=Math.max(at(wobbleDepths,0),at(wobbleDepths,wobbleDepths.length-1));
  const wobbleExcursion=Math.max(...wobbleDepths.map(depth=>Math.max(depth-wobbleHigh,wobbleLow-depth)));
  assert.ok(wobbleExcursion<0.015*wobbleCameraDistance,
    'a framed part of the destination subject holds a monotone depth across a focus-changing beat instead of diving and returning while the model turns');
  const wobbleSteps=wobbleSamples.slice(1).map((sample,index)=>{
    const previous=at(wobbleSamples,index);
    return Math.hypot(sample.x-previous.x,sample.y-previous.y,(sample.depth-previous.depth)/wobbleCameraDistance);
  });
  const wobbleMeanStep=wobbleSteps.reduce((total,step)=>total+step,0)/wobbleSteps.length;
  assert.ok(Math.max(...wobbleSteps)<2.5*wobbleMeanStep,
    'the focus-changing beat carries the destination framing at an even rate instead of lurching through the turn');
  assert.ok(wobbleSamples.every(sample=>sample.turn<=smoothstep(Math.min(1,Math.max(0,sample.fp)))+1e-9),
    'the turn never runs ahead of the pivot migration it shares its progress with');
  assert.ok(Math.abs(at(wobbleSamples,wobbleSamples.length-1).turn-1)<1e-9&&at(wobbleSamples,0).turn<1e-9,
    'the focus-changing turn still starts at the departing orientation and completes exactly on the destination one');
  const wobbleMatched={...wobble,pivotFramingDiffers:false};
  renderTransition(wobbleMatched,0.5);
  assert.ok(Math.abs(wobbleCell.quaternion.angleTo(wobbleFromQuat)/wobbleFromQuat.angleTo(wobbleToQuat)-0.5)<1e-9,
    'matching focus keeps the established middle-third turn, half done at the middle of the beat');
  renderTransition(wobbleMatched,0.25);
  assert.ok(wobbleCell.quaternion.angleTo(wobbleFromQuat)<1e-9,
    'matching focus still holds the model still through the first part-motion phase');

  ['spine','departing','witness'].forEach(key=>MODEL_STATE.registry.delete(key));
  [spine,departing,witness].forEach(object=>wobbleCell.remove(object));
  mesh.visible=true;
  seq().groups=[];
  seq().roleGroup=roleGroupOf({moving:null});
  seq().steps=[sourceStep];
  nextSeqRev();
});

test('an orthographic step plays in the orthographic camera from the perspective pose, and the next step is perspective again',()=>{
  const perspective=ST.cameraP; ST.cameraO=new THREE.OrthographicCamera();
  const row=(key:string, projection?:'orthographic'):TimelineStep=>({...sourceStep,id:key,_k:key,views:{0:{r:[0,0,0,1],f:0,z:1,...(projection?{projection}:{})}}});
  seq().steps=[row('before'),row('flat','orthographic'),row('after')]; nextSeqRev();
  const play=(i:number)=>{ setCursor('cur',i); fitStagePreview(0); return {camera:ST.camera,distance:ST.camera.position.distanceTo(ST.controls.target)}; };
  const before=play(0), flat=play(1), o=flat.camera;
  assert.ok(before.camera===perspective&&o instanceof THREE.OrthographicCamera);
  // The plane through the target is drawn as the perspective camera draws it from the same pose, and the subject is
  // fitted face-on, with no depth kept in front of the camera.
  assert.ok(Math.abs(o.top-flat.distance*Math.tan(THREE.MathUtils.degToRad(perspective.fov)/2))<1e-9&&Math.abs(o.right/o.top-perspective.aspect)<1e-9);
  assert.ok(flat.distance<before.distance);
  assert.equal(play(2).camera,perspective,'the next perspective step plays in perspective');
  // A bridge that changes projection plays in perspective and cuts to the orthographic camera where it meets that step.
  const bridge=(fromStep:number,toStep:number):import('./consumer-fit.js').ConsumerPreviewTransition=>({vi:0,fromStep,toStep,dur:600,
    camFrom:{pos:new THREE.Vector3(0,0,100),target:new THREE.Vector3()},camTo:{pos:new THREE.Vector3(0,0,60),target:new THREE.Vector3()},
    qFrom:new THREE.Quaternion(),qTo:new THREE.Quaternion(),fromState:new Map(),toStartState:new Map(),crossSlide:false,slideD:100,
    pivotW:new THREE.Vector3(),Rw:new THREE.Quaternion(),cellBasePosition:cell.position.clone(),sharedCenterFrom:null,sharedCenterTo:null,pivotFramingDiffers:false});
  const seen=(T:import('./consumer-fit.js').ConsumerPreviewTransition)=>[0,.5,1].map(fp=>{ renderTransition(T,fp); return ST.camera===perspective?'P':'O'; }).join('');
  assert.deepEqual([seen(bridge(0,1)),seen(bridge(1,2)),seen(bridge(1,1))],['PPO','OPP','OOO']);
  ST.camera=perspective; seq().steps=[sourceStep]; nextSeqRev();
});

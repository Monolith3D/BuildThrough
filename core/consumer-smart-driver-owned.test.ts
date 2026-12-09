// A smart object's non-primary meshes are placed by its DRIVER, not by a
// playback row.
//
// Only the primary mesh carries the smart row, and that row drives the whole
// instance: the seat re-assertion, the kickoff entrance, and the geometry. The
// other meshes of the instance - a belt's end markers - sit wherever the pose
// puts them, which is not "seat plus offset". They are still in the render plan,
// because the plan owns visibility and the camera walk reads what is visible;
// they just must not be re-derived from a seat.
//
// Plan activation applies EVERY record in mesh order, so before the driverOwned
// guard the primary row placed the markers and the marker rows immediately put
// them back on the smart object's origin. authoredFitSamples() flips ST.fitPass
// and therefore ALWAYS activates at t=0, which is how the belt's start pose was
// being measured at the belt origin while its finish pose was measured correctly:
// the camera framed a small box on the toolhead clamp instead of the shot that
// holds the belt end's start and finish together.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setPlayer }=await import('./state-player.js');
const { setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const { AUTHORED_STATE }=await import('./state-authored.js');
const { setMatrix }=await import('./state-matrix.js');
const {setSequence,nextSeqRev}=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { applyConsumerState }=await import('./consumer-player.js');

const POSE=(progress: number): [number,number,number]=>[140-130*progress,-1,0];
const at=(mesh:import('three').Mesh)=>mesh.position.toArray().map(n=>+n.toFixed(6));
// The belt instance, built by the first test and driven by the ones after it.
let ribbon:import('three').Mesh, marker:import('three').Mesh, applied:number[];

test('the camera-fit sequence: t=0 then t=1, with fitPass flipped',()=>{
  const cell=new THREE.Group();
  cell.updateMatrixWorld(true);

  function seatedMesh(seat:[number,number,number]){
    const mesh=new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
    mesh.userData={cellVi:0,seat:new THREE.Vector3(seat[0],seat[1],seat[2])};
    mesh.position.set(seat[0],seat[1],seat[2]);
    cell.add(mesh);
    return mesh;
  }

  // One belt instance: the ribbon (scenery, and the primary mesh that carries the
  // row) plus one end marker the driver places on the belt's leading end.
  ribbon=seatedMesh([0,0,0]);
  ribbon.userData.noFrame=true;
  marker=seatedMesh([0,0,0]);
  marker.userData.beltEnd='front';

  // A stand-in driver with the real contract: the marker's position is a pure
  // function of progress, exactly as the belt driver derives it from the pose.
  applied=[];
  const instance={
    meshes:[ribbon,marker],
    apply(_startState:string,_endState:string,progress:number){
      applied.push(progress);
      marker.position.set(...POSE(progress));
    }
  };
  const beltEntry={
    members:new Set([0]), meshes:[ribbon,marker], name:'XY belt',
    smartObject:{
      stageId:'stage-belt',
      record:{id:'xy',kind:'belt',descriptor:'d',initialState:'left_out',stepStates:{step:'clamp_end'}},
      instances:new Map([[0,instance]])
    }
  };

  const step={
    id:'step', key:'step', stageId:'stage-belt', group:'stage-belt',
    start:{visible:['belt|xy'],pose:{}},
    finish:{visible:['belt|xy'],pose:{}},
    anim:{duration:500,stagger:0},
    motion:{v:1,cells:{0:{span:500,dur:500,stag:0,delay:0,entrance:false,parts:{}}}}
  };

  // A real stage timeline, so the smart window is a TRANSITION (left_out ->
  // clamp_end) exactly like the belt step this fixes. A static window would make
  // the record non-dynamic and the second boundary would never re-apply.
  const timeline={
    version:1, id:'stage-belt', label:'Belt path and tensioners',
    initial:{visible:['belt|xy']},
    segments:[{kind:'step',stepKey:'step',durationMs:500,
               bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},
               visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},sets:[]}],
    smartObjects:[beltEntry.smartObject.record]
  };

  setModel('registry', new Map([['belt|xy',beltEntry]]));
  // A partial stage (initial visibility only, no focus list) the consumer reads defensively.
  setSequence('SEQ', {steps:[step],groups:[],roleGroup:{},stageOrder:['stage-belt'],stageTimelines:{'stage-belt':timeline}} as unknown as import('./state-sequence.js').SequenceFields['SEQ']);
  // No authored overlay at all, a state ST's type does not describe, so it is set outside the type.
  setModel('BUILD', null); setModel('VIEW_BUILD', null); Reflect.set(AUTHORED_STATE,'AUTHORED',null); setMatrix('MAT', null);
  setCursor('previewVariant', 0); setSurfaces('configOn', false); ST.fitPass=false; setSequence('seqRev', 1);
  setModel('OCCURRENCE_SLOTS', new Map()); setModel('OCCURRENCE_SLOT_REP', new Map());
  setPlayer('unison', null);
  ST.camera=new THREE.PerspectiveCamera(35,1.6,1,10000);
  ST.camera.position.set(0,0,1000);
  ST.camera.updateMatrixWorld(true);
  ST.controls={target:new THREE.Vector3(0,0,0)} as unknown as typeof ST.controls;
  ST.canvas={clientWidth:1600,clientHeight:1000} as unknown as typeof ST.canvas;

  // ── the camera-fit sequence: t=0 then t=1, with fitPass flipped ──────────────
  // This is authoredFitSamples() verbatim. The flip forces a plan activation on
  // the FIRST boundary, which is the case that used to reseat the marker.
  ST.fitPass=true;
  applyConsumerState(0,0);
  assert.deepEqual(at(marker),POSE(0),'t=0 of the fit pass leaves the marker where the driver put it');
  assert.notDeepEqual(at(marker),[0,0,0],'the marker is not reseated onto the smart object origin');
  applyConsumerState(0,1);
  assert.deepEqual(at(marker),POSE(1),'t=1 of the fit pass leaves the marker where the driver put it');
  ST.fitPass=false;

  // The two boundaries must be different places, or the camera has nothing to hold.
  assert.ok(Math.abs(POSE(0)[0]-POSE(1)[0])>100,'the fixture moves the marker between the boundaries');
});

test('ordinary playback',()=>{
  // ── ordinary playback ───────────────────────────────────────────────────────
  applyConsumerState(0,0);
  assert.deepEqual(at(marker),POSE(0),'playback start: the driver owns the marker');
  applyConsumerState(0,0.5);
  assert.deepEqual(at(marker),POSE(0.5),'mid step: the driver owns the marker');
  applyConsumerState(0,1);
  assert.deepEqual(at(marker),POSE(1),'playback finish: the driver owns the marker');
});

test('the primary mesh is untouched by this rule',()=>{
  // ── the primary mesh is untouched by this rule ──────────────────────────────
  assert.deepEqual(at(ribbon),[0,0,0],'the primary mesh still lands on its registered seat');
  ribbon.position.set(0,1526,0);
  nextSeqRev();
  applyConsumerState(0,0.25);
  assert.deepEqual(at(ribbon),[0,0,0],'a displaced primary mesh is still snapped back to its seat');
  assert.equal(ribbon.userData.noFrame,true,'the ribbon stays scenery: it opts out of every camera walk');
  assert.equal(marker.userData.noFrame,undefined,'an end marker is an ordinary framed part');
});

test('the markers stay in the plan, so the camera walk can see them',()=>{
  // ── the markers stay in the plan, so the camera walk can see them ───────────
  assert.equal(marker.visible,true,'the marker is a live member of the render plan');
  assert.equal(ribbon.visible,true,'the ribbon is a live member of the render plan');
  assert.ok(applied.length>=5,'the driver was asked to pose the belt at every boundary');
});

test('a displaced marker is not healed by the row: the driver heals it',()=>{
  // ── a displaced marker is not healed by the row: the driver heals it ────────
  // (the driver is called on every apply, so the next apply puts it back)
  marker.position.set(9999,9999,9999);
  nextSeqRev();
  applyConsumerState(0,1);
  assert.deepEqual(at(marker),POSE(1),'the next apply lets the driver re-place its own marker');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';

globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;

const THREE=await import('three');
const { ST }=await import('./state.js');
const { setCursor }=await import('./state-cursor.js');
const { setSurfaces }=await import('./state-surfaces.js');
const { setAuthored }=await import('./state-authored.js');
const { setMatrix }=await import('./state-matrix.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
const { setModel }=await import('./state-model.js');
const { partial, partialBuild, registryEntries }=await import('./state-doubles.support.ts');
const { emptyState, segment, stage }=await import('./timeline-fixtures.support.ts');
type BuilderRegistryEntry=import('./state.js').BuilderRegistryEntry;
const { applyConsumerState }=await import('./consumer-player.js');

class CountingRegistry extends Map<string,BuilderRegistryEntry>{
  scans=0;
  override forEach(callback:(value:BuilderRegistryEntry,key:string,map:Map<string,BuilderRegistryEntry>)=>void,thisArg?:unknown){
    this.scans++;
    super.forEach(callback,thisArg);
  }
}

const mesh={
  visible:false,
  userData:{cellVi:0,seat:new THREE.Vector3()},
  position:new THREE.Vector3(),
  quaternion:new THREE.Quaternion(),
  scale:new THREE.Vector3(1,1,1),
  parent:{getWorldQuaternion(target:import('three').Quaternion){ return target.identity(); }},
  material:{userData:{baseOpacity:1},transparent:false,opacity:1,depthWrite:true}
} as unknown as import('three').Mesh;   // a mesh stand-in: the player writes only these fields
const registry=new CountingRegistry(registryEntries([
  ['part',{members:new Set([0]),meshes:[mesh],geomId:'part'}]
]));
const step: import('./state.js').BuilderSequenceStep={
  id:'move-part',
  start:emptyState({visible:['part'],pose:{part:[10,0,0]}}),
  finish:emptyState({visible:['part'],pose:{part:[0,0,0]}}),
  anim:{duration:500,stagger:0},
  motion:{v:1,cells:{0:{span:500,dur:500,stag:0,delay:0,entrance:false,parts:{part:{slot:0,start:0}}}}}
};

test('the first frame builds one configured render plan', () => {
  setModel('registry', registry);
  setSequence('SEQ', {steps:[step],groups:[{id:'legacy-fasteners',screws:true}],roleGroup:{part:'legacy-fasteners'}});
  setModel('BUILD', partialBuild({variants:new Set([0]),keep:new Set(['part']),config:{drive:'2wd'}}));
  setModel('VIEW_BUILD', null);
  setAuthored('AUTHORED', partial<import('./state-authored.js').AuthoredDocument>({geometryRoles:{part:{screws:true}}}));
  setMatrix('MAT', null);
  setCursor('previewVariant', 0);
  setSurfaces('configOn', false);
  ST.fitPass=false;
  setSequence('seqRev', 1);
  setModel('OCCURRENCE_SLOTS', new Map());
  setModel('OCCURRENCE_SLOT_REP', new Map());

  applyConsumerState(0,0.5);
  assert.equal(registry.scans,1,'the first frame builds one configured render plan');
  assert.equal(mesh.visible,true,'the configured occurrence becomes visible');
  assert.equal(mesh.position.x,5,'the first frame applies the requested motion progress');
});

test('later frames reuse the render plan', () => {
  applyConsumerState(0,0.75);
  assert.equal(registry.scans,1,'later frames reuse the render plan instead of rescanning the complete registry');
  assert.equal(mesh.position.x,1.5625,'the cached plan still advances the moving occurrence with the native easing curve');
  assert.notEqual(mesh.userData.spun,true,'legacy group and Part Library metadata cannot make a transform spin');
});

test('an explicit fastener-spin behavior on this transform enables right-hand spin', () => {
  step.key='move-part';
  step.stageId='stage-motion';
  setSequence('SEQ', {...must(SEQUENCE_STATE.SEQ,'sequence'),timelineVersion:1,stageOrder:['stage-motion'],stageTimelines:{'stage-motion':{version:1,id:'stage-motion',label:'Motion',initial:{visible:['part'],pose:{part:[10,0,0]},rotation:{},rotationPivot:{}},segments:[{
    kind:'step',stepKey:'move-part',durationMs:500,bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},visibility:{reveal:[],hide:[]},behaviors:{staggerMs:0,order:[],manualOrder:false,staggerInside:[]},focusEffective:[],
    tracks:[{id:'move-part-track',target:'part',channel:'translation',startMs:0,durationMs:500,from:[10,0,0],to:[0,0,0],behaviors:{screwIn:true}}]
  }]}}});
  nextSeqRev();
  applyConsumerState(0,0.75);
  assert.equal(mesh.userData.spun,true,'an explicit fastener-spin behavior on this transform enables right-hand spin');
});

// A step whose parts all turn in place, in a build with one build-scoped pose override and one build cell.
const finishPose:Record<string,number[]>={'p0#build:P':[2,0,0]}, cells:Record<string,0|1>={'p1#build:P':0}; let meshes:import('three').Mesh[]=[];
const scene=(count:number)=>{
  const parts=Array.from({length:count},(_,index)=>'p'+String(index));
  meshes=parts.map(()=>({...(mesh as object),userData:{cellVi:0,seat:new THREE.Vector3()},position:new THREE.Vector3(),quaternion:new THREE.Quaternion()}) as unknown as import('three').Mesh);
  setModel('registry', new Map(registryEntries(parts.map((part,index)=>[part,{members:new Set([0]),meshes:[must(meshes[index],'mesh')],geomId:part}]))));
  setSequence('SEQ', {steps:[{key:'turn',stageId:'stage',anim:{duration:500,stagger:0},bCell:cells,start:emptyState({visible:parts,pose:Object.fromEntries(parts.map(part=>[part,[0,0,0]]))}),finish:emptyState({visible:parts,pose:finishPose}),motion:{v:1,cells:{0:{span:500,dur:500,stag:0,delay:0,entrance:false,parts:{}}}}}],groups:[],roleGroup:{},timelineVersion:1,stageOrder:['stage'],
    stageTimelines:{stage:stage([segment({stepKey:'turn',durationMs:500,tracks:parts.map(part=>({id:part,target:part,channel:'rotation',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,0,0,1],pivot:[0,0,0]}))})],{initial:emptyState({visible:parts})})}});
  setMatrix('MAT', {axes:[{id:'material',values:[{code:'P'},{code:'M'}]}],rows:[],sections:[]} as never);
  return parts;
};
const pose=(parts:string[],material:string,at=1)=>{ setModel('BUILD', partialBuild({variants:new Set([0]),keep:new Set(parts),config:{material}})); nextSeqRev(); applyConsumerState(0,at); };

test('posing and playing a scene list each map once, not once per part', () => {
  // Keys Object.keys lists while a step whose parts all turn is posed and played: linear in the parts, not quadratic.
  const listed=(count:number)=>{
    const parts=scene(count), keys=Object.keys; let total=0;
    Object.keys=(value:object)=>{ const out=keys(value); total+=out.length; return out; };
    try{ pose(parts,'P',0); applyConsumerState(0,0.5); }finally{ Object.keys=keys; } return total;
  };
  const six=listed(6), twelve=listed(12); assert.ok(six>0&&twelve<=2*six,`twelve turning parts list ${String(twelve)} keys, six list ${String(six)}`);
});

test('posing again follows a build change and an edit to the scene maps', () => {
  // A lookup lives inside one posing call, so the next call reads the build and the maps as they are then.
  const parts=scene(3), at=(...indexes:number[])=>indexes.map(index=>[meshes[index]?.position.x,meshes[index]?.visible]);
  pose(parts,'P');
  assert.deepEqual(at(0,1,2),[[2,true],[0,false],[0,true]],'the build override poses its part and the build cell hides its part');
  pose(parts,'M');
  assert.deepEqual(at(0,1),[[0,true],[0,true]],'another build drops the override and the cell');
  finishPose['p2#build:P']=[3,0,0]; delete cells['p1#build:P'];
  pose(parts,'P');
  assert.deepEqual(at(0,1,2),[[2,true],[0,true],[3,true]],'an added override and a removed cell apply at once');
});

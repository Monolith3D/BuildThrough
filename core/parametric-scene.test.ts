// A tree with sizes in the Builder (core/parametric-scene.ts): a size moves the reference tree's parts
// where the size recipe puts them, in place of the seat a playback plan already holds, stretches the
// parts that span the recipe's box, moves the sequence's bench points by
// the write-sequence's tables, resolves a rotation pivot against its hinge part where the size seats it, and
// puts everything back for the reference size. Nothing is fetched or evaluated when a size is chosen.
import { test } from 'node:test';
import assert from 'node:assert/strict';
globalThis.location=(({search:'?builder=1',pathname:'/builder.html'} as unknown) as Location);
globalThis.window=(({} as unknown) as Window & typeof globalThis);

const THREE=await import('three');
const { MODEL_STATE }=await import('./state-model.js');
const { setDimensionSurfaceGate }=await import('./dimensions.js');
const { setConfiguration }=await import('./state-configuration.js');
const { setMatrix }=await import('./state-matrix.js');
const { setSequence }=await import('./state-sequence.js');
const { parametricSceneTesting, setParametricHooks, syncParametricScene, SIZE_UNAVAILABLE_NOTICE }=await import('./parametric-scene.js');
const { PARAMETRIC_SURFACE, setSizeDocuments }=await import('./size-documents.js');
const { syncTransparentEdges }=await import('./transparent-material.js');
const { migrateSequenceToStageTimelines, sampleTimelineState, validateStageTimelineSequence }=await import('./stage-timeline.js');

setDimensionSurfaceGate({available:()=>true,offered:()=>true});
type Mesh=InstanceType<typeof THREE.Mesh>;
const REFERENCE={build_x:250,build_y:250,build_z:250};
const GRID={build_x:[250,300,350,400,450,500,550,600],build_y:[250,300,350,400,450,500,550,600],build_z:[250,300,350,400,450,500,550,600]};

// A box at 250 with a post on its low x and y corner, a rail along its low y floor edge, a straight across it and a
// nut at its high x, a tree that declares the three sizes, and a sequence whose one track ends at a bench point.
function fixture(){
  const registry=new Map<string,any>();
  const add=(id:string,geometry:ConstructorParameters<typeof THREE.Mesh>[0],at:[number,number,number])=>{
    const mesh=new THREE.Mesh(geometry,new THREE.MeshBasicMaterial());
    mesh.position.set(...at); mesh.userData.seat=mesh.position.clone();
    // The manifest's placement: centimetre translation, as the loader has it.
    registry.set('occ|'+id,{meshes:[mesh],name:id,occId:id,m:[1,0,0,at[0]/10, 0,1,0,at[1]/10, 0,0,1,at[2]/10, 0,0,0,1]});
    return mesh;
  };
  const meshes={
    post:add('post',new THREE.BoxGeometry(20,20,430),[-195,-195,215]),
    rail:add('rail',new THREE.BoxGeometry(370,20,20),[0,-195,10]),
    beam:add('beam',new THREE.BoxGeometry(300,10,10),[0,0,100]),
    nut:add('nut',new THREE.BoxGeometry(6,6,6),[150,0,50]),
  };
  (MODEL_STATE as {registry:Map<string,unknown>}).registry=registry;
  const recipe={
    format:'monolith-size-recipe-v1',axis:'family',
    families:{A:{tree:'T',size:REFERENCE}},
    stretch:{box:{A:{min:[-205,-205,0],max:[205,205,430]}},hold:{x:'mid',y:'mid',z:'min'},grow:{x:{build_x:1},y:{build_y:1},z:{build_z:1}}},
    parts:{A:{post:{x:'min',y:'min',z:['min','max']},rail:{x:['min','max'],y:'min',z:'min'},beam:{x:['min','max'],y:'mid',z:'min'},nut:{x:'max',y:'min',z:'min'}}}
  };
  const playback={format:'monolith-size-playback-v1',dataset:'fixture',graphRev:7,families:{A:{size:REFERENCE,grid:GRID,
    moves:[[{dims:['build_x'],values:[0,10,20,30,40,50,60,70]},{dims:[],values:[0]},{dims:[],values:[0]}]],
    poses:{},pivots:{},tracks:{t1:{to:0}}}}};
  setMatrix('MAT',{axes:[{id:'family',values:[{code:'A',default:true}]}],rows:[],dimensions:['build_x','build_y','build_z'].map(id=>({id,min:250,max:600,step:50,default:250,surface:PARAMETRIC_SURFACE}))} as never);
  const seq=migrateSequenceToStageTimelines({subassembly:'Fixture',unit:'mm',groups:[],roleGroup:{},steps:[
    {id:'a',group:'Bench',start:{visible:['occ|nut'],pose:{}},finish:{visible:['occ|nut'],pose:{}},anim:{duration:500,delay:0}},
  ]});
  (seq as {authority?:unknown}).authority={version:1,authoring:'sequence',joinGraphRev:7};
  const segment=Object.values(seq.stageTimelines??{})[0]?.segments.find(s=>s.kind==='step');
  assert.ok(segment);
  segment.tracks.push({id:'t1',target:'occ|nut',channel:'translation',startMs:0,durationMs:500,from:[0,0,5],to:[0,0,0]});
  setSequence('SEQ',seq as never);
  setConfiguration('treeCfg',{family:'A'});
  setConfiguration('cfgSize',{...REFERENCE});
  return {meshes,recipe,playback,seq,segment};
}
const worldBox=(mesh:Mesh)=>{ mesh.updateMatrixWorld(true); const b=new THREE.Box3().setFromObject(mesh); return [...b.min.toArray(),...b.max.toArray()].map(v=>Math.round(v*1000)/1000); };
const at=(size:Partial<typeof REFERENCE>)=>{ setConfiguration('cfgSize',{...REFERENCE,...size}); return syncParametricScene(); };

test('transparent edges follow parametric stretching, then restore their cached reference bounds',()=>{
  const {meshes:{beam,post,nut},recipe,playback}=fixture();
  const parts=[beam,post];
  for(const mesh of parts){ mesh.material.opacity=0.3; syncTransparentEdges(mesh); }
  const overlays=parts.map(mesh=>mesh.children[0] as import('three').LineSegments);
  const referenceEdges=overlays.map(edge=>edge.geometry);
  const referenceGeometry=parts.map(mesh=>mesh.geometry);
  const matchingBounds=()=>parts.forEach((mesh,i)=>{
    mesh.geometry.computeBoundingBox(); overlays[i]!.geometry.computeBoundingBox();
    assert.ok(overlays[i]!.geometry.boundingBox!.equals(mesh.geometry.boundingBox!),`${i}: edges match the current part`);
  });
  setSizeDocuments({recipe:recipe as never,playback:playback as never});
  matchingBounds();
  for(const build_x of [350,600]){
    assert.equal(at({build_x}),true);
    matchingBounds();
    const sizedEdges=overlays.map(edge=>edge.geometry);
    let disposals=0;
    sizedEdges.forEach(edge=>edge.addEventListener('dispose',()=>disposals++));
    assert.equal(syncParametricScene(),false);
    assert.deepEqual(overlays.map(edge=>edge.geometry),sizedEdges);
    assert.equal(at({}),true);
    matchingBounds();
    assert.deepEqual(parts.map(mesh=>mesh.geometry),referenceGeometry);
    overlays.forEach((edge,i)=>assert.equal(edge.geometry,referenceEdges[i]));
    assert.equal(disposals,2,'both temporary edge geometries were released on restore');
  }
  assert.equal(nut.children.length,0,'resizing does not create rendering aids on other meshes');
  setSizeDocuments(null);
});

test('R4: a rigid repeated attachment follows its destination on a receiver that changes size',async()=>{
  const {meshes:{nut},recipe,playback,seq,segment}=fixture();
  segment.tracks=[];
  const target=new THREE.Mesh(nut.geometry,new THREE.MeshBasicMaterial());
  target.position.set(-150,0,50);
  target.quaternion.setFromAxisAngle(new THREE.Vector3(0,0,1),Math.PI/2);
  target.userData.seat=target.position.clone();
  MODEL_STATE.registry.set('occ|other',{meshes:[target],name:'Nut',occId:'other',m:[1,0,0,-15,0,1,0,0,0,0,1,5,0,0,0,1]});
  (recipe.parts.A as Record<string,unknown>)['other']={x:'min',y:'min',z:'min'};
  const stage=Object.values(seq.stageTimelines!)[0]!, key=stage.segments[0]!.stepKey;
  stage.narrationDuplicates=[{id:'attachment',sourceTarget:'occ|nut',createdAtStepKey:key,copies:1,offset:[20,0,0],standsFor:['occ|other'],destinations:[{source:'occ|nut',target:'occ|other'}]}];
  setSizeDocuments({recipe:recipe as never,playback:playback as never});
  const {syncNarrationDuplicateRegistry}=await import('./narration-duplicates.js');
  syncNarrationDuplicateRegistry(seq);
  const copy=()=>MODEL_STATE.registry.get('tmpdup|attachment')!.meshes[0]!;
  assert.deepEqual(copy().position.toArray(),[-150,0,50]);
  assert.ok(copy().quaternion.angleTo(target.quaternion)<1e-9);
  at({build_x:350});
  assert.deepEqual(copy().position.toArray(),[-200,0,50]);
  assert.equal(copy().geometry,nut.geometry,'the attachment remains rigid');
  assert.ok(copy().quaternion.angleTo(target.quaternion)<1e-9);
  at({});
  assert.deepEqual(copy().position.toArray(),[-150,0,50]);
  setSizeDocuments(null);
});

test('a size recipe plays a size at once: seats moved, straights stretched, bench points moved, all put back',()=>{
  const {meshes:{post,rail,beam,nut},recipe,playback,segment}=fixture();
  const beamGeometry=beam.geometry, postGeometry=post.geometry, nutSeat=nut.userData.seat as InstanceType<typeof THREE.Vector3>;
  setSizeDocuments({recipe:recipe as never,playback:playback as never});
  assert.equal(syncParametricScene(),false,'the reference size is the tree as it is');

  assert.equal(at({build_x:350}),true);
  // The box is 100 mm wider about its middle: the post rides its low x face, the rail runs its 470 mm floor edge.
  assert.deepEqual(worldBox(post),[-255,-205,0,-235,-185,430]);
  assert.deepEqual(worldBox(rail),[-235,-205,0,235,-185,20]);
  // The straight spans the box's growth: 100 mm longer, its ends 50 mm further out each.
  assert.deepEqual(worldBox(beam),[-200,-5,95,200,5,105]);
  assert.notEqual(beam.geometry,beamGeometry);
  // The nut keeps its distance from the box's high x face: 50 mm out, in its own seat vector.
  assert.equal(nut.userData.seat,nutSeat);
  assert.deepEqual(nutSeat.toArray(),[200,0,50]);
  // The bench point the write-sequence tabulated moves by its table at 350.
  assert.deepEqual((segment.tracks[0] as {to:number[]}).to,[20,0,0]);
  assert.deepEqual((segment.tracks[0] as {from:number[]}).from,[0,0,5],'an end that follows its seat is left as it is');
  assert.equal(syncParametricScene(),false,'the same size is left as it is');

  assert.equal(at({}),true);
  assert.equal(beam.geometry,beamGeometry);
  assert.equal(post.geometry,postGeometry);
  assert.deepEqual(nutSeat.toArray(),[150,0,50]);
  assert.deepEqual((segment.tracks[0] as {to:number[]}).to,[0,0,0]);
  setSizeDocuments(null);
});

test('a recipe that names some parts moves them on every grown axis, keeps the others, and puts everything back',()=>{
  const {meshes:{post,rail,beam,nut},playback}=fixture();
  const recipe={format:'monolith-size-recipe-v1',axis:'family',families:{A:{tree:'T',size:REFERENCE}},
    stretch:{box:{A:{min:[-205,-205,0],max:[205,205,430]}},hold:{x:'mid',y:'mid',z:'min'},grow:{x:{build_x:1},y:{build_y:1},z:{build_z:1}}},
    parts:{A:{beam:{x:['min','max'],y:'mid',z:'min'},nut:{x:'max',y:'min',z:'min'}}}};
  const geometries=[post,rail,beam,nut].map(mesh=>mesh.geometry), before=[post,rail,beam,nut].map(worldBox);
  setSizeDocuments({recipe:recipe as never,playback:playback as never});
  assert.equal(syncParametricScene(),false,'the reference size is the tree as it is');
  assert.equal(at({build_x:350,build_y:300}),true);
  // The box grows 100 on x about its middle and 50 on y from its middle: the beam spans it, the nut rides its high x and low y.
  assert.deepEqual(worldBox(beam),[-200,-5,95,200,5,105]);
  assert.deepEqual(worldBox(nut),[197,-28,47,203,-22,53]);
  assert.deepEqual([worldBox(post),worldBox(rail)],before.slice(0,2),'parts the recipe does not name keep their seats');
  assert.equal(at({}),true);
  assert.deepEqual([post,rail,beam,nut].map(worldBox),before);
  assert.deepEqual([post,rail,beam,nut].map(mesh=>mesh.geometry),geometries);
  setSizeDocuments(null);
});

test('a size arriving while a part is posed off its seat moves the seat and keeps the pose',()=>{
  const {meshes:{nut},recipe,playback}=fixture();
  setSizeDocuments({recipe:recipe as never,playback:playback as never});
  // The step on screen has the nut staged 30 mm out.
  nut.position.set(150,30,50);
  at({build_x:350});
  assert.deepEqual((nut.userData.seat as InstanceType<typeof THREE.Vector3>).toArray(),[200,0,50],'the seat is the reference seat moved, not the staged position');
  assert.deepEqual(nut.position.toArray(),[200,30,50],'and the nut keeps its 30 mm pose');
  at({});
  assert.deepEqual(nut.position.toArray(),[150,30,50],'the pose survives the way back too');
  setSizeDocuments(null);
});

test('a rotation pivot is its point on the hinge part, wherever the size seats that part',()=>{
  const {recipe,playback,segment,seq}=fixture();
  setSizeDocuments({recipe:recipe as never,playback:playback as never});
  const frame={target:'occ|nut',point:[3,0,0]};
  assert.deepEqual(parametricSceneTesting.resolvePivot(frame)?.map(x=>Math.round(x*1e6)/1e6),[153,0,50]);
  // A rotation track about it plays there at the reference seats, and follows the nut at a size.
  const s=Math.SQRT1_2;
  segment.tracks.push({id:'turn',target:'occ|nut',channel:'rotation',startMs:0,durationMs:500,from:[0,0,0,1],to:[0,0,s,s],pivot:[153,0,50],pivotFrame:frame});
  assert.deepEqual(validateStageTimelineSequence(seq),[]);
  const pivot=()=>(sampleTimelineState(seq,0,250).rotationPivot?.['occ|nut']??[]).map(x=>Math.round(x*1e6)/1e6);
  assert.deepEqual(pivot(),[153,0,50],'at the reference seats the relative pivot is the absolute one');
  at({build_x:350});
  assert.deepEqual(parametricSceneTesting.resolvePivot(frame)?.map(x=>Math.round(x*1e6)/1e6),[203,0,50],'the pivot follows the nut by its shift');
  assert.deepEqual(pivot(),[203,0,50],'and the track turns about it');
  at({});
  assert.equal(parametricSceneTesting.resolvePivot({target:'occ|nowhere',point:[0,0,0]}),null,'a part not in the tree resolves nothing');
  // A relative pivot belongs to a rotation, and names its part.
  segment.tracks.push({id:'slide',target:'occ|nut',channel:'translation',startMs:0,durationMs:500,from:[0,0,0],to:[0,0,1],pivotFrame:frame});
  assert.ok(validateStageTimelineSequence(seq).some(e=>e.includes('pivotFrame is for a rotation')));
  segment.tracks.pop();
  (segment.tracks.find(t=>t.id==='turn') as {pivotFrame:{target:string}}).pivotFrame.target='';
  assert.ok(validateStageTimelineSequence(seq).some(e=>e.includes('pivotFrame.target must be non-empty')));
  setSizeDocuments(null);
});

test('a tree with sizes and no recipe keeps its standard size, asks nothing of a server, and says so in plain words',()=>{
  const {meshes:{nut}}=fixture();
  const said:(string|null)[]=[];
  setParametricHooks({notice:text=>{ said.push(text); }});
  const fetched:string[]=[];
  const was=globalThis.fetch;
  globalThis.fetch=((url:string)=>{ fetched.push(String(url)); return Promise.reject(new Error('no fetch')); }) as typeof fetch;
  try{
    setSizeDocuments(null);
    assert.equal(at({build_x:350}),false);
    assert.deepEqual((nut.userData.seat as InstanceType<typeof THREE.Vector3>).toArray(),[150,0,50],'nothing moves');
    assert.deepEqual(said,[SIZE_UNAVAILABLE_NOTICE]);
    assert.ok(!/[A-Z]{3,}|_/.test(SIZE_UNAVAILABLE_NOTICE)&&!/evaluat|model|server|scene|recipe/i.test(SIZE_UNAVAILABLE_NOTICE),'no code and no system wording');
    at({});
    assert.deepEqual(said,[SIZE_UNAVAILABLE_NOTICE,null],'the line goes with the standard size');
    assert.deepEqual(fetched,[],'no scene is asked for');
  }finally{ globalThis.fetch=was; }
});

test('a narration copy goes through the size recipe with its first copy: its shape, its seat and its offset',async()=>{
  const {meshes:{beam},recipe,playback,seq}=fixture();
  const stage=Object.values(seq.stageTimelines??{})[0] as {narrationDuplicates?:unknown[];segments:{stepKey:string}[]}, key=stage.segments[0]?.stepKey as string;
  stage.narrationDuplicates=[{id:'beam_copy',sourceTarget:'occ|beam',createdAtStepKey:key,copies:1,offset:[0,20,0]}];
  // The write-sequence says the copy's offset moves with build_x (the first copy grows wider at a size).
  const sized={...playback,families:{A:{...playback.families.A,moves:[...playback.families.A.moves,[{dims:[],values:[0]},{dims:['build_x'],values:[0,5,10,15,20,25,30,35]},{dims:[],values:[0]}]],copies:{[Object.keys(seq.stageTimelines??{})[0] as string]:{beam_copy:{offset:1}}}}}};
  setSizeDocuments({recipe:recipe as never,playback:sized as never});
  const {syncNarrationDuplicateRegistry}=await import('./narration-duplicates.js');
  syncNarrationDuplicateRegistry(seq);
  const copy=()=>MODEL_STATE.registry.get('tmpdup|beam_copy') as {meshes:Mesh[]};
  const box=()=>{ const m=copy().meshes[0] as Mesh; m.geometry.computeBoundingBox(); const b=m.geometry.boundingBox as InstanceType<typeof THREE.Box3>; return [Math.round(b.max.x-b.min.x),Math.round(m.position.x),Math.round(m.position.y)]; };
  assert.deepEqual(box(),[300,0,20],'at the reference size: the 300 mm beam, 20 mm beside it');
  at({build_x:350});
  // The copy is made again from the stretched beam at its new seat, and stands where the size lays it.
  assert.deepEqual(box(),[400,0,30]);
  assert.equal((copy().meshes[0] as Mesh).geometry===beam.geometry,true,'cloned from the first copy as the size draws it');
  at({});
  assert.deepEqual(box(),[300,0,20],'and back at the reference size');
  setSizeDocuments(null);
});

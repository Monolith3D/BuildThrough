import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);

const THREE=await import('three');
const {ST}=await import('./state.js');
const {setCursor}=await import('./state-cursor.js');
const {setSurfaces}=await import('./state-surfaces.js');
const {setAuthored}=await import('./state-authored.js');
const {setMatrix}=await import('./state-matrix.js');
const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
// The loaded sequence, read where the test expects it present (the owner types it nullable).
const loadedSeq=()=>must(SEQUENCE_STATE.SEQ,'the loaded sequence');
const {MODEL_STATE,setModel}=await import('./state-model.js');
const {indexOccurrenceSlots}=await import('./instance.js');
const {compilePlaybackStep}=await import('./playback-plan.js');
const {playbackMagazinePeerKeys,playbackSubstepUnits}=await import('./playback-units.js');
const {hydrateTimelineRuntime,migrateSequenceToStageTimelines}=await import('./stage-timeline.js');

const root=new THREE.Group(),keys=['stack-a','stack-b','parallel-a','parallel-b'];
function entry(key: string,index: number){
  const meshes=[0,1].map(vi=>{
    const mesh=new THREE.Mesh(new THREE.BoxGeometry(4,4,6),new THREE.MeshBasicMaterial());
    // A real Vector3, the way every other fixture and the exporter seat a mesh:
    // `userData.seat` is declared one, and a bare {x,y,z} only happened to work
    // because nothing on this path calls a Vector3 method on it.
    mesh.userData.seat=new THREE.Vector3(index*12,0,0);
    mesh.userData.cellVi=vi;
    root.add(mesh);
    return mesh;
  });
  return {geomId:key,meshes,members:new Set([0,1])};
}

test('sub-step units and magazine peers come from the compiled plan',()=>{
  setModel('registry', new Map(keys.map((key,index)=>[key,entry(key,index)])));
  setModel('variants', [{vi:0,vkey:'other',label:'Other'},{vi:1,vkey:'selected',label:'Selected'}]);
  setCursor('previewVariant', null);
  setModel('BUILD', null);
  // Shaped like the spec build-resolve.ts produces over an empty matrix.
  setModel('VIEW_BUILD', {variants:new Set([1]),vars:new Set([1]),vkeys:[],rows:[],keep:new Set(keys),config:{mode:'selected'}});
  setMatrix('MAT', null);
  setSequence('seqRev', 1);
  // The state type declares the cache as always present, but playback creates it on first use, so it is cleared through Reflect.
  Reflect.set(ST,'_aoCache',undefined);
  ST._logicalBuildPaths=null;
  ST.spreadRoot=root;
  ST._ucM4=new THREE.Matrix4();
  // The empty authored document, complete: an authored doc with no steps, not a
  // bare `{}` whose absent `steps`/`roleGroup` would take unread branches with it.
  setAuthored('AUTHORED', {v:1,_rev:0,steps:{},groups:{},geometryRoles:{},geometryMeta:{},geometryAppearances:{},roleGroup:{},deletedKeys:{},inserts:[],_insSeq:0});
  setSurfaces('configOn', false);
  ST.fitPass=false;

  setSequence('SEQ', migrateSequenceToStageTimelines({
    groups:[{id:'stack',spread:5},{id:'parallel'}],
    roleGroup:{'stack-a':'stack','stack-b':'stack','parallel-a':'parallel','parallel-b':'parallel'},
    steps:[{
      id:'install',group:'Parity',
      start:{visible:keys,pose:{stack:[0,0,24],parallel:[0,12,0]}},
      finish:{visible:keys,pose:{}},
      anim:{duration:600,stagger:0},staggerIn:['stack'],
    }],
  }));
  const stage=must(must(loadedSeq().stageTimelines,'the stage timelines')[at(must(loadedSeq().stageOrder,'the stage order'),0)],'the first stage timeline'),tracks=at(stage.segments,0).tracks;
  const stackTracks=tracks.filter(track=>track.target==='stack');
  const parallelTracks=tracks.filter(track=>track.target==='parallel');
  assert.ok(stackTracks.length&&parallelTracks.length,'fixture exposes both transform-owned groups');
  stackTracks.forEach(track=>{ track.startMs=100; track.durationMs=400; track.behaviors={...(track.behaviors||{}),magazine:true,staggerMs:400,spreadMm:5}; });
  parallelTracks.forEach(track=>{ track.startMs=100; track.durationMs=250; track.behaviors={...(track.behaviors||{}),staggerMs:0}; });
  hydrateTimelineRuntime(loadedSeq());
  indexOccurrenceSlots(MODEL_STATE.registry);

  const compiled=compilePlaybackStep(0);
  assert.deepEqual(Object.keys(compiled.motion.cells),['1'],'Builder View As compiles only the same configured variant cell as Builder');
  const parts=must(compiled.motion.cells['1'],'the compiled cell 1').parts, partOf=(key: string)=>must(parts[key],'the compiled part '+key);
  const units=playbackSubstepUnits(0,1,[...keys].reverse());
  const flattened=units.flatMap(unit=>unit.keys);
  const expectedOrder=Object.keys(parts).sort((a,b)=>partOf(a).start-partOf(b).start||(partOf(a).start+partOf(a).duration)-(partOf(b).start+partOf(b).duration));
  assert.deepEqual(flattened,expectedOrder,'unit membership and ordering come from compiled windows, not caller ordering');
  units.forEach(unit=>unit.keys.forEach(key=>{
    const part=partOf(key);
    assert.deepEqual(unit.win,[part.start,part.start+part.duration],`${key} keeps its exact compiled start and duration`);
  }));
  assert.ok(units.some(unit=>unit.win[0]===100&&unit.win[1]===350),'a transform-local 250 ms window is preserved');
  assert.ok(units.some(unit=>unit.win[0]===100&&unit.win[1]===500),'a simultaneous transform-local 400 ms window stays a distinct unit');

  const magazineSeed=Object.keys(parts).find(key=>partOf(key).spreadGroup==='stack');
  assert.ok(magazineSeed,'fixture compiles magazine participants');
  const peers=playbackMagazinePeerKeys(0,1,[magazineSeed]);
  assert.deepEqual(peers,Object.keys(parts).filter(key=>partOf(key).spreadGroup==='stack'),'manual playback selects every and only compiled peers in the same magazine group');
  assert.deepEqual(playbackMagazinePeerKeys(0,1,['parallel-a']),['parallel-a'],'ordinary manual units do not absorb unrelated transforms');

  setModel('VIEW_BUILD', {variants:new Set([0]),vars:new Set([0]),vkeys:[],rows:[],keep:new Set(keys),config:{mode:'other'}});
  assert.deepEqual(Object.keys(compilePlaybackStep(0).motion.cells),['0'],'changing View As invalidates the compiled cell selection without preview mode');
});

test('static operation participants share the full compiled step window',()=>{
  setSequence('SEQ', migrateSequenceToStageTimelines({
    groups:[{id:'stack'}],
    roleGroup:{'stack-a':'stack','stack-b':'stack'},
    steps:[{
      id:'inspect',group:'Parity',
      start:{visible:['stack-a','stack-b'],pose:{}},
      finish:{visible:['stack-a','stack-b'],pose:{}},
      anim:{duration:500,stagger:0},
      scopedOperations:[{id:'belt-contact',targets:['stack']}],
    }],
  }));
  hydrateTimelineRuntime(loadedSeq());
  nextSeqRev();
  const staticUnits=playbackSubstepUnits(0,0,['stack-a','stack-b']);
  assert.deepEqual(staticUnits,[{keys:['stack-a','stack-b'],win:[0,500]}],'static operation participants share the full compiled step window so authoring and the Builder can visibly highlight them');
});

// A timed smart state on the step is its own sub-step unit: the compiled plan gives the smart object a window and the units
// keep it distinct from the hardware that follows.
test('a timed smart state is its own sub-step unit',()=>{
  const liveSeq=must(SEQUENCE_STATE.SEQ,'the sequence'), liveStage=must(must(liveSeq.stageTimelines,'the stage timelines')[at(must(liveSeq.stageOrder,'the stage order'),0)],'the first stage timeline'), liveStep=at(liveStage.segments,0).stepKey;
  liveStage.smartObjects=[{id:'z_belt',kind:'belt',descriptor:'example/z-belt-v1',initialState:'slack',stepStates:{[liveStep]:{state:'tensioned',startMs:0,durationMs:100}}}];
  nextSeqRev();
  const compiledSmart=compilePlaybackStep(0), cellKey=at(Object.keys(compiledSmart.motion.cells),0), cell=must(compiledSmart.motion.cells[cellKey],'the compiled cell '+cellKey);
  const smartPart=cell.parts['belt|z_belt'];
  assert.deepEqual(smartPart&&[smartPart.start,smartPart.duration],[0,100],'the timed smart state compiles to its own per-part window');
  const smartUnits=playbackSubstepUnits(0,Number(cellKey),[...Object.keys(cell.parts)]);
  assert.ok(smartUnits.some(unit=>unit.win[0]===0&&unit.win[1]===100&&unit.keys.includes('belt|z_belt')),'the smart window is a distinct sub-step unit');
  assert.ok(smartUnits.every(unit=>!(unit.keys.includes('belt|z_belt')&&unit.keys.some(key=>!key.startsWith('belt|')))),'the smart unit does not absorb hardware with other windows');
});

// A rider - a procedural smart object or a render-only narration duplicate -
// belongs to no cart by construction. Counting it as a member used to make the
// covering-set test fail and threw away the authored name the step already
// carried. Naming looks past riders; a unit of riders
// alone still names itself, and a real part outside the set still defeats it.
test('naming looks past riders',async()=>{
  const {stepSetUnitName}=await import('./playback-units.js');
  const riderSeq={
    groups:[],
    steps:[{key:'s1',id:'s1',stageId:'st'}],
    stageOrder:['st'],
    stageTimelines:{st:{
      smartObjects:[{kind:'belt',id:'xy_lower'}],
      segments:[{kind:'step',stepKey:'s1',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[],
        sets:[{id:'cart_right_tensioner',name:'Right tensioner',members:['occ|r1','occ|r2']}]}]
    }}
  };
  const riderName=(key: string)=>key==='occ|r1'?'VC9-RTA':key==='occ|r2'?'M3x8 FHCS':key==='occ|x'?'F695 Bearing':'XY belt · lower plane';
  assert.equal(stepSetUnitName(riderSeq,0,['occ|r1','occ|r2'],riderName),'Right tensioner','the authored cart names its own mixed unit');
  assert.equal(stepSetUnitName(riderSeq,0,['occ|r1','occ|r2','belt|xy_lower'],riderName),'Right tensioner','a belt riding with the cart does not cost the unit its authored name');
  assert.equal(stepSetUnitName(riderSeq,0,['occ|r1','occ|r2','tmpdup|duplicate_1'],riderName),'Right tensioner','a narration duplicate is a rider on the same terms');
  assert.equal(stepSetUnitName(riderSeq,0,['occ|r1','occ|x','belt|xy_lower'],riderName),null,'a real part outside the cart still defeats the name');
  assert.equal(stepSetUnitName(riderSeq,0,['belt|xy_lower'],riderName),'XY belt · lower plane','a unit of riders alone still names itself');
});

// ── THE HIGHLIGHT HOLDS ACROSS A SAME-CART BOUNDARY: a selection set that continues from one step to
// the next stays highlighted, in the selector wording too. Working on the rear extrusion, for example,
// keeps it highlighted because the same selection set carries across the steps. The rule is a pure function of the two steps' units and of who owns their parts there.
test('the highlight holds across a same-cart boundary',async()=>{
  const {heldHighlightUnit,unitCartOwner}=await import('./playback-units.js');
  const owner=(table: Record<string,string>)=>(key: string)=>table[key]||null;
  const extrusion=owner({'occ|rear_extrusion':'cart_rear_extrusion','occ|context_part':'cart_printer_context'});
  const tnuts=owner({'occ|tnut_a':'cart_tnut','occ|tnut_b':'cart_tnut'});

  assert.equal(unitCartOwner(['occ|rear_extrusion'],extrusion),'cart_rear_extrusion','a unit belongs to the cart holding its part');
  assert.equal(unitCartOwner(['occ|rear_extrusion','belt|xy_lower'],extrusion),'cart_rear_extrusion','a rider with no cart is a passenger, not a vote');
  assert.equal(unitCartOwner(['occ|rear_extrusion','occ|context_part'],extrusion),null,'a unit split across two carts belongs to neither');
  assert.equal(unitCartOwner([],extrusion),null,'an empty unit owns nothing');
  assert.equal(unitCartOwner(['occ|rear_extrusion#2'],extrusion),'cart_rear_extrusion','a slot suffix still finds the cart membership');

  const shift=[{keys:['occ|rear_extrusion'],name:'Rear extrusion'}];
  const push=[{keys:['occ|rear_extrusion']}];
  const screws=[{keys:['occ|tnut_a','occ|tnut_b']}];

  // SAME CART HOLDS: "Insert one end of the rear extrusion" into "Shift the rear extrusion to the side".
  assert.equal(heldHighlightUnit(shift,extrusion,push,extrusion),shift[0],'the same cart across the boundary holds the unit that just landed');
  // DIFFERENT CART CLEARS: the T-nut step before it hands over to the extrusion - today's behaviour.
  assert.equal(heldHighlightUnit(screws,tnuts,push,extrusion),null,'a different cart next clears the highlight with the step');
  // SYMMETRIC BACKWARDS: the same pair read from the other side - Previous lands on the earlier step's
  // END, and the rule (this step, its progress, the step after it) answers there identically.
  assert.equal(heldHighlightUnit(push,extrusion,shift,extrusion),push[0],'arriving at a step end backwards holds on the same cart');
  assert.equal(heldHighlightUnit(push,extrusion,screws,tnuts),null,'arriving backwards at a boundary between carts still clears');

  // The stage's last step has nothing after it, and a unit belonging to no single cart cannot hold.
  assert.equal(heldHighlightUnit(shift,extrusion,[],extrusion),null,'the end of the stage holds nothing');
  assert.equal(heldHighlightUnit(shift,extrusion,null,extrusion),null,'no next step holds nothing');
  assert.equal(heldHighlightUnit([],extrusion,push,extrusion),null,'a step with no units holds nothing');
  assert.equal(heldHighlightUnit([{keys:['occ|rear_extrusion','occ|context_part']}],extrusion,push,extrusion),null,'a unit split across carts never holds');
  // Only the LAST unit of a step can hold: an earlier unit has already been handed over inside the step.
  assert.equal(heldHighlightUnit([{keys:['occ|rear_extrusion']},{keys:['occ|tnut_a']}],key=>({...{'occ|rear_extrusion':'cart_rear_extrusion','occ|tnut_a':'cart_tnut'}})[key]||null,push,extrusion),null,'a step ending on another cart clears even when an earlier unit shared the next one');
});

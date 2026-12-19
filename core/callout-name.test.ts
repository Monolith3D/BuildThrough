// Callout vocabulary: count as a `Nx ` prefix, none for one. Part names come
// from the project's part_names.json (`names` then `callouts`), else the CAD
// name without catalogue noise.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

const { manualNameForComp, calloutMultiplier, manualPartName, builderCalloutName }=await import('./callout-name.js');
const { setPartNames }=await import('./part-names.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');

const SAMPLE_CALLOUTS={
  version:1,
  names:{},
  callouts:{
    'F695 flanged bearing':'F695 Bearing',
    'Custom M3x24mm standoff (5mm OD, F-F threads)':'Custom 24mm standoff',
    'Custom M3x30 standoff (5mm OD, F-F threads)':'Custom standoff',
    'GT2 20T 9mm live shaft pulley assembly':'Live-shaft pulley',
    'M5x0.5mm shim':'0.5mm M5 shim',
    'Standard_9mm_belt_clamp':'Z-belt clamp',
    '_stepper':'NEMA17 S45R stepper',
    'NEMA17 S45R':'NEMA17 with 45mm long shaft',
    'Hybrid_Z_joint_a':'Hybrid Z-joint A',
    'Kit_FT_spacer':'Kit FT spacer',
    'Printed_Hybrid_Z_joint_spacer_NP':'Z-joint spacer',
    'Rail12_300mm':'X rail',
  }
};

// project callout overrides and neutral fallback
test('project callout map overrides CAD names while absent map falls back neutrally', ()=>{
  setPartNames(null);
  assert.equal(manualNameForComp('F695 flanged bearing__geo_cc0c45e9'),'F695 flanged bearing','neutral fallback strips export suffix only');
  setPartNames(SAMPLE_CALLOUTS);
  try{
    assert.ok(manualNameForComp('F695 flanged bearing__geo_cc0c45e9')==='F695 Bearing','export suffix stripped, project callout used');
    assert.ok(manualNameForComp('Custom M3x30 standoff (5mm OD, F-F threads)')==='Custom standoff','custom standoff callout');
    assert.ok(manualNameForComp('GT2 20T 9mm live shaft pulley assembly')==='Live-shaft pulley','live-shaft pulley callout');
    assert.ok(manualNameForComp('M5x0.5mm shim')==='0.5mm M5 shim','shim: thickness first');
    assert.ok(manualNameForComp('Standard_9mm_belt_clamp')==='Z-belt clamp','belt clamp callout');
    assert.ok(manualNameForComp('_stepper')==='NEMA17 S45R stepper','stepper callout');
    assert.ok(manualNameForComp('NEMA17 S45R')==='NEMA17 with 45mm long shaft','stepper container reads as the one BOM item it is');
    assert.ok(manualNameForComp('NEMA17 with 45mm long shaft')==='NEMA17 with 45mm long shaft','a motor without an override keeps its catalog name');
    assert.ok(manualNameForComp('Hybrid_Z_joint_a')==='Hybrid Z-joint A'&&manualNameForComp('Kit_FT_spacer')==='Kit FT spacer'&&manualNameForComp('Printed_Hybrid_Z_joint_spacer_NP')==='Z-joint spacer','raw print-file names read as callout words');
    assert.ok(manualNameForComp('M5x8 BHCS__NP_rear_extrusion_brace')==='M5x8 BHCS','variant suffix stripped');
  }finally{ setPartNames(null); }
});
// restyle fallback for parts without a pill
test('restyle fallback for parts without a pill', ()=>{
  assert.ok(manualNameForComp('M5x30mm spacer (8mm OD, no threads)')==='M5x30 spacer','parenthetical and glued mm dropped');
  assert.ok(manualNameForComp('M3x30mm standoff (5mm OD, F-F threads)')==='M3x30 standoff','standoff restyled');
  assert.ok(manualNameForComp('M5x10 LP SHCS')==='M5x10 LP SHCS','fastener notation untouched');
  assert.ok(manualNameForComp('V29-FRA')==='V29-FRA','engraved codes untouched');
  assert.ok(manualNameForComp('KW10 microswitch')==='KW10 microswitch','unknown parts pass through');
});
// count grammar
test('count grammar', ()=>{
  assert.ok(calloutMultiplier('M3x8 FHCS',4)==='4x M3x8 FHCS','count is a prefix');
  assert.ok(calloutMultiplier('M3x8 FHCS',1)==='M3x8 FHCS','no count for one');
});
// through the registry
test('through the registry', ()=>{
  setPartNames(SAMPLE_CALLOUTS);
  try{
    setModel('registry', new Map([
      ['occ|a',{name:'M3x8 FHCS:12',comp:'M3x8 FHCS',meshes:[]}],
      ['occ|b',{name:'M3x8 FHCS:13',comp:'M3x8 FHCS',meshes:[]}],
      ['occ|c',{name:'F695 flanged bearing:3',comp:'F695 flanged bearing__geo_cc0c45e9',meshes:[]}],
    ]));
    assert.ok(manualPartName('occ|c')==='F695 Bearing','occurrence resolves through its component');
    assert.ok(builderCalloutName(null,0,['occ|a','occ|b'])==='2x M3x8 FHCS','homogeneous unit reads count first');
    assert.ok(builderCalloutName(null,0,['occ|a'])==='M3x8 FHCS','single part carries no count');
  }finally{ setPartNames(null); }
});

// Riders and the last-resort count. A rider is a part
// of the picture, not of the kit: a procedural belt or a render-only narration
// duplicate. It leaves the type list and the count, and a duplicate answers
// with the part it copies. A unit with no name left says how many parts it is,
// never two arbitrary names and a remainder.
test('riders and the last-resort count', ()=>{
  setPartNames(SAMPLE_CALLOUTS);
  try{
    MODEL_STATE.registry.set('occ|d',{name:'Custom M3x24 standoff:8',comp:'Custom M3x24mm standoff (5mm OD, F-F threads)',meshes:[]});
    MODEL_STATE.registry.set('tmpdup|duplicate_1',{name:'Temporary duplicate · Custom M3x24 standoff:8 ×1',narrationSourceKeys:['occ|d'],meshes:[]});
    MODEL_STATE.registry.set('belt|xy_lower',{name:'XY belt · lower plane',meshes:[]});
    MODEL_STATE.registry.set('belt|xy_upper',{name:'XY belt · upper plane',meshes:[]});
    const RIDER_SEQ: import('./stage-timeline.js').TimelineSequence={groups:[],roleGroup:{},steps:[{}],stageOrder:['st'],
      stageTimelines:{st:{version:1,id:'st',label:'Stage',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[],
        smartObjects:[
          {kind:'belt',id:'xy_lower',descriptor:'sample/xy-belt-v1',initialState:'staged',stepStates:{}},
          {kind:'belt',id:'xy_upper',descriptor:'sample/xy-belt-v1',initialState:'staged',stepStates:{}}
        ]}}};
    assert.ok(manualPartName('tmpdup|duplicate_1')==='Custom 24mm standoff','a narration duplicate reads as the part it copies, never as its authoring label');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['tmpdup|duplicate_1'])==='Custom 24mm standoff','the duplicate alone paints the real part identity');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['occ|a','occ|c'])==='2 parts','a mixed unit with no owning name reads as a plain count');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['occ|a','occ|c','belt|xy_lower'])==='2 parts','the belt rides along and is not counted as a part to pick up');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['occ|a','occ|b','belt|xy_lower'])==='2x M3x8 FHCS','a rider never breaks a homogeneous unit into a mixed one');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['occ|a','occ|c','tmpdup|duplicate_1'])==='2 parts','a narration duplicate is a rider too');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['belt|xy_lower'])==='XY belt · lower plane','a unit of riders alone still names itself');
    assert.ok(builderCalloutName(RIDER_SEQ,0,['belt|xy_lower','belt|xy_upper'])==='XY belt · lower plane + XY belt · upper plane','two belts moving together keep both belt names');
  }finally{ setPartNames(null); }
});

// the surviving Frame-category X rail reads as the X rail, never as its SOLID component name
test('the surviving Frame X rail reads as X rail', ()=>{
  setPartNames(SAMPLE_CALLOUTS);
  try{
    assert.equal(manualNameForComp('Rail12_300mm__SOLID'),'X rail','SOLID X rail component maps to the callout name');
  }finally{ setPartNames(null); }
});

test('input move labels win in every homogeneous callout row, including a single part',()=>{
  const labels=['Pivot pin','Flap rail A latch','Flap rail B latch','Tape strip'];
  for(const label of labels) {
    setModel('registry',new Map([
      ['occ|label_a',{name:'24mm pivot pin:1',comp:'24mm pivot pin',meshes:[]}],
      ['occ|label_b',{name:'24mm pivot pin:2',comp:'24mm pivot pin',meshes:[]}],
    ]));
    const seq:import('./stage-timeline.js').TimelineSequence={steps:[{key:'install',stageId:'stage'}],groups:[],roleGroup:{},stageOrder:['stage'],stageTimelines:{stage:{version:1,id:'stage',label:'Install',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[{kind:'step',stepKey:'install',durationMs:500,tracks:['a','b'].map(id=>({id,target:'occ|label_'+id,channel:'translation' as const,startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0],set:'input',setName:label}))} as import('./stage-timeline.js').TimelineSegment]}}};
    assert.equal(builderCalloutName(seq,0,['occ|label_a']),label);
    assert.equal(builderCalloutName(seq,0,['occ|label_b']),label);
    assert.equal(builderCalloutName(seq,0,['occ|label_a','occ|label_b']),'2x '+label);
  }
});

// A left flap's rails: the head moves the flap rail, while the fourth continuation
// seats the upright and its cargo, in each family.
const flapUnits:Array<{family:string;parts:Array<[string,string]>}>=[
  {family:'FL',parts:[
    ['occ|occ_fl_tape','bond_tape_rails'],
    ['occ|occ_fl_upright','FL_250mm_upright_x6'],
  ]},
  {family:'FI',parts:[
    ['occ|occ_fi_tape','bond_tape_rails'],
    ['occ|occ_fi_nut','M3 nut'],
    ['occ|occ_fi_upright_b','FI_250mm_upright_b_x6'],
    ['occ|occ_fi_upright_a','FI_250mm_upright_a_x6'],
    ['occ|occ_fi_screw','M3X16 SHCS'],
  ]},
];
for(const {family,parts} of flapUnits) test(family+' chain finish uses the seated continuation unit name',()=>{
  const keys=parts.map(([key])=>key);
  setModel('registry',new Map(parts.map(([key,comp])=>[key,{name:comp,comp,meshes:[]}])));
  const tracks:import('./stage-timeline.js').TimelineTrack[]=keys.map(target=>({
    id:'t_js_b3_left_sheet_b4_'+target.slice(4),target,channel:'translation',
    startMs:0,durationMs:500,from:[-30,0,0],to:[0,0,0],
    set:'mv_js_b3_left_sheet_b4_0',setName:'Flap upright',
  }));
  const headTracks:import('./stage-timeline.js').TimelineTrack[]=[];
  const seq:import('./stage-timeline.js').TimelineSequence={groups:[],roleGroup:{},steps:[
    {key:'js_b3_left_sheet',stageId:'left'},
    {key:'js_b3_left_sheet_b4',stageId:'left',continues:true},
  ],stageOrder:['left'],stageTimelines:{left:{version:1,id:'left',label:'Left flap',
    initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[
      {kind:'step',stepKey:'js_b3_left_sheet',durationMs:500,tracks:headTracks,behaviors:{},focusEffective:[],visibility:{reveal:[],hide:[]}},
      {kind:'step',stepKey:'js_b3_left_sheet_b4',durationMs:500,tracks,behaviors:{},focusEffective:[],visibility:{reveal:[],hide:[]}},
    ]}}};
  assert.equal(builderCalloutName(seq,0,keys),keys.length+' parts','the head has no label for these members');
  assert.equal(builderCalloutName(seq,1,keys),'Flap upright','the compiler already emitted the unit name');
  assert.equal(builderCalloutName(seq,0,keys,1),'Flap upright','the finish uses that name before the generic fallback');
  headTracks.push(...tracks.map(track=>({...track,setName:'Held flap unit'})));
  assert.equal(builderCalloutName(seq,0,keys,1),'Held flap unit','a head that owns the unit keeps its authored name');
  assert.equal(builderCalloutName(null,0,keys,1),keys.length+' parts','unnamed mixed units retain the count fallback');
});

test('a copy of a whole built stage is named after its stage, never as a count of its parts', async ()=>{
  const { SEQUENCE_STATE, setSequence }=await import('./state-sequence.js');
  const prior=SEQUENCE_STATE.SEQ;
  const parts=['occ|i1','occ|i2','occ|i3'];
  try{
    parts.forEach((key,i)=>MODEL_STATE.registry.set(key,{name:'Idler part '+i+':1',comp:'Idler part '+i,meshes:[]}));
    MODEL_STATE.registry.set('tmpdup|built_copy',{name:'Temporary duplicate · built stage',narrationSourceKeys:parts,narrationStageId:'idlers',narrationPatternId:'built_copy',meshes:[]});
    setSequence('SEQ',{groups:[],roleGroup:{},steps:[{}],stageOrder:['idlers'],
      stageTimelines:{idlers:{version:1,id:'idlers',label:'Front idlers',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[],
        narrationDuplicates:[{id:'built_copy',sourceTarget:'stage-built',createdAtStepKey:'s2',copies:1,offset:[0,0,0],standsFor:[...parts,'occ|other_variant']}]}}} as never);
    assert.equal(manualPartName('tmpdup|built_copy'),'Front idlers');
  }finally{
    setSequence('SEQ',prior);
    ['occ|i1','occ|i2','occ|i3','tmpdup|built_copy'].forEach(key=>MODEL_STATE.registry.delete(key));
  }
});

// Callout vocabulary: count as a `Nx ` prefix, none for one. Part names come
// from the project's part_names.json (`names` then `callouts`), else the CAD
// name without catalogue noise.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

const { manualNameForComp, calloutMultiplier, manualPartName, builderCalloutName }=await import('./callout-name.js');
const { setPartNames }=await import('./part-names.js');
const { pages }=await import('./state-guide.js');
const { guideOf, openTestGuide }=await import('./guide.support.ts');
const { at }=await import('./checked.js');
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
    openTestGuide(guideOf([{id:'install',stage:'S',shows:['occ|a','occ|b']}]));
    assert.ok(builderCalloutName(at(pages(),0),['occ|a','occ|b'])==='2x M3x8 FHCS','homogeneous unit reads count first');
    assert.ok(builderCalloutName(at(pages(),0),['occ|a'])==='M3x8 FHCS','single part carries no count');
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
    MODEL_STATE.registry.set('belt|xy_lower',{name:'XY belt · lower plane',meshes:[]});
    MODEL_STATE.registry.set('belt|xy_upper',{name:'XY belt · upper plane',meshes:[]});
    const belt=(id: string)=>({key:'belt|'+id,id,kind:'belt',descriptor:'sample/xy-belt-v1',initialState:'staged'});
    const guide=guideOf([{id:'install',stage:'S',shows:['occ|a','occ|d','tmpdup|duplicate_1']}],{drawn:[belt('xy_lower'),belt('xy_upper')]});
    guide.copies.push({id:'duplicate_1',of:guide.lists.push([guide.parts.indexOf('occ|d')])-1,page:0,copies:1,offset:[0,0,0]});
    openTestGuide(guide);
    const page=at(pages(),0);
    assert.ok(manualPartName('tmpdup|duplicate_1')==='Custom 24mm standoff','a narration duplicate reads as the part it copies, never as its authoring label');
    assert.ok(builderCalloutName(page,['tmpdup|duplicate_1'])==='Custom 24mm standoff','the duplicate alone paints the real part identity');
    assert.ok(builderCalloutName(page,['occ|a','occ|c'])==='2 parts','a mixed unit with no owning name reads as a plain count');
    assert.ok(builderCalloutName(page,['occ|a','occ|c','belt|xy_lower'])==='2 parts','the belt rides along and is not counted as a part to pick up');
    assert.ok(builderCalloutName(page,['occ|a','occ|b','belt|xy_lower'])==='2x M3x8 FHCS','a rider never breaks a homogeneous unit into a mixed one');
    assert.ok(builderCalloutName(page,['occ|a','occ|c','tmpdup|duplicate_1'])==='2 parts','a narration duplicate is a rider too');
    assert.ok(builderCalloutName(page,['belt|xy_lower'])==='XY belt · lower plane','a unit of riders alone still names itself');
    assert.ok(builderCalloutName(page,['belt|xy_lower','belt|xy_upper'])==='XY belt · lower plane + XY belt · upper plane','two belts moving together keep both belt names');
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
    openTestGuide(guideOf([{id:'install',stage:'S',shows:['occ|label_a','occ|label_b'],moves:[{of:1,start:0,ms:500,from:[0,0,10],to:[0,0,0],cart:'input',name:label}]}]));
    const page=at(pages(),0);
    assert.equal(builderCalloutName(page,['occ|label_a']),label);
    assert.equal(builderCalloutName(page,['occ|label_b']),label);
    assert.equal(builderCalloutName(page,['occ|label_a','occ|label_b']),'2x '+label);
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
  const guide=guideOf([
    {id:'left_sheet',stage:'Left',shows:keys},
    {id:'left_sheet_b4',stage:'Left',follows:true,shows:keys,moves:[{of:4,start:0,ms:500,from:[-30,0,0],to:[0,0,0],cart:'mv_left_sheet_b4_0',name:'Flap upright'}]},
  ]);
  const names=()=>{ openTestGuide(guide); const head=at(pages(),0), next=at(pages(),1); return [builderCalloutName(head,keys),builderCalloutName(next,keys),builderCalloutName(next,keys,head)]; };
  assert.deepEqual(names(),[keys.length+' parts','Flap upright','Flap upright'],'the head has no label, so the finish uses the name the compiler gave its own page');
  at(guide.pages,0).moves=[{of:1,start:0,ms:500,from:[-30,0,0],to:[0,0,0],cart:'held',name:'Held flap unit'}];
  assert.equal(at(names(),2),'Held flap unit','a head that owns the unit keeps its authored name');
});

test('a copy of a whole built stage is named after its stage, never as a count of its parts',()=>{
  const parts=['occ|i1','occ|i2','occ|i3'], registry=new Map<string,unknown>(parts.map((key,i)=>[key,{name:'Idler part '+i+':1',comp:'Idler part '+i,meshes:[]}]));
  registry.set('tmpdup|built_copy',{name:'built_copy',narrationSourceKeys:parts,meshes:[]});
  setModel('registry',registry as never);
  const copy={id:'built_copy',of:1,standsFor:1,page:0,copies:1,offset:[0,0,0] as [number,number,number]}, page={id:'s2',stage:'Front idlers',shows:parts};
  openTestGuide(guideOf([page],{copies:[{...copy,title:'Front idlers'}]}));
  assert.equal(manualPartName('tmpdup|built_copy'),'Front idlers');
  openTestGuide(guideOf([page],{copies:[copy]}));
  assert.equal(manualPartName('tmpdup|built_copy'),'3 parts','without a title it says how many parts it stands for');
});

test('a unit of different parts is called by the smallest set of its page that holds it, and a belt riding along changes nothing',()=>{
  const names={a1:'Bracket',a2:'Screw',b1:'Bracket',b2:'Screw',x:'Nut'}, all=['occ|a1','occ|a2','occ|b1','occ|b2'];
  setModel('registry', new Map(Object.entries(names).map(([id,comp])=>['occ|'+id,{name:comp,comp,meshes:[]}])));
  const called=(keys: string[], sets: Record<string,string[]>)=>{
    const guide=guideOf([{id:'fit',stage:'S',shows:['occ|x',...all,'belt|xy']}],{drawn:[{key:'belt|xy',id:'xy',kind:'belt',descriptor:'belt',initialState:'on'}]});
    at(guide.pages,0).sets=Object.entries(sets).map(([id,parts])=>({id,name:id.replace(/ \d$/,''),of:guide.lists.push(parts.map(key=>guide.parts.indexOf(key)))-1}));
    openTestGuide(guide);
    return builderCalloutName(at(pages(),0),keys);
  };
  const left=['occ|a1','occ|a2'], right=['occ|b1','occ|b2'], nested={'Both sides':all,'Left side':left};
  assert.deepEqual([called(left,nested),called([...left,'belt|xy'],nested),called(all,nested),called(['occ|a1','occ|x'],nested)],['Left side','Left side','Both sides','2 parts']);
  assert.equal(called(['occ|a1','occ|b1'],nested),'2x Bracket','parts of one kind are counted');
  assert.deepEqual([called(all,{'Side 1':left,'Side 2':right}),called(all,{'Left side':left,'Right side':right})],['Side','4 parts'],'two sets with one name are that name');
});

test('an unnamed copy counts the parts it represents at this size', async () => {
  setModel('registry', new Map(['nut', 'bolt', 'pin'].map(name => ['occ|' + name, { name, meshes: [] }])));
  const { BuildGuide } = await import('./guide.js'), { setGuide } = await import('./state-guide.js');
  const guide = guideOf([{ stage: 'Assembly', id: 'one', shows: ['occ|nut', 'occ|bolt', 'occ|pin', 'tmpdup|unit'] }]);
  guide.copies.push({ id: 'unit', of: guide.lists.push([0, 1, 2]) - 1, standsFor: guide.lists.push([1, 2]) - 1, page: 0, copies: 1, offset: [1, 0, 0] });
  setGuide('OPEN', new BuildGuide(guide, { config: {}, has: () => true, quantities: new Map([['occ|bolt', 3], ['occ|pin', 0]]) }));
  try { assert.equal(manualPartName('tmpdup|unit'), '3 parts'); } finally { openTestGuide(null); }
});

test('a step counts a bought unit once, whatever its bodies are called', async () => {
  const [{ setBuilderDocs }, { setConfiguration }, { currentBomRows }, { setMatrix }] = await Promise.all([import('./state-builder-docs.js'), import('./state-configuration.js'), import('./bom.js'), import('./state-matrix.js')]);
  const bodies: Record<string, [comp: string, item: string, unit: string]> = {
    body: ['Lift motor 200mm', 'lift', 'lift:1'], screw: ['Lift motor 200mm', 'lift', 'lift:1'], body2: ['Lift motor 200mm', 'lift', 'lift:2'],
    housing: ['Fan housing', 'fan', 'fan:1'], rotor: ['Fan rotor', 'fan', 'fan:1'], housing2: ['Fan housing', 'fan', 'fan:2'], rotor2: ['Fan rotor', 'fan', 'fan:2'],
    railX: ['Rail body', 'railX', 'railX:1'], endX: ['Rail end', 'railX', 'railX:1'], railY: ['Rail body', 'railY', 'railY:1'], endY: ['Rail end', 'railY', 'railY:1'],
    leadA: ['Drive body', 'drive', ''], leadB: ['Drive nut', 'drive', 'leadA'], pinA: ['Pin', 'pin', '1'], capA: ['Cap', 'cap', '1'],
    jig: ['Drill jig', '', ''], plate: ['Test plate', '', ''], jig2: ['Drill jig', '', ''],
    tapeA: ['Tape 40mm', 'tape', ''], tapeB: ['Tape 90mm', 'tape', ''], bolt: ['M3x8 SHCS', 'bolt', ''],
  };
  const ids = Object.keys(bodies), keys = ids.map(id => 'occ|' + id), entries = Object.entries(bodies), of = (...own: string[]) => own.map(id => 'occ|' + id);
  setModel('registry', new Map(entries.map(([id, [comp]]) => ['occ|' + id, { name: comp, comp, occId: id, meshes: [] }])));
  setModel('MANIFEST', { main: { parts: entries.map(([occId, [name, componentId]]) => ({ occId, name, componentId })) } });
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [{ id: 'all', name: 'All', section: 'all', cells: {}, occurrences: keys }] });
  setConfiguration('treeCfg', {});
  const guide = guideOf([{ id: 'fit', stage: 'S', shows: keys }]), listOf = (parts: string[]) => guide.lists.push(parts.map(key => guide.parts.indexOf(key))) - 1, named = (...parts: string[]) => builderCalloutName(at(pages(), 0), of(...parts));
  const copyOf = (own: string[], more: object = {}) => {
    openTestGuide({ ...guide, copies: [{ id: 'copy', of: listOf(of(...own)), page: 0, copies: 1, offset: [0, 0, 9], ...more }] });
    return manualPartName('tmpdup|copy');
  };
  const fan = ['housing', 'rotor'], fans = [...fan, 'housing2', 'rotor2'], rails = ['railX', 'endX', 'railY', 'endY'];
  try {
    openTestGuide(guide);
    assert.deepEqual([named('body', 'screw'), named(...fan), named(...rails)], ['2x Lift motor 200mm', '2 parts', '4 parts'], 'without a parts list every body is a part');
    setBuilderDocs('_deliv', { bom: {
      schemaVersion: 2, data: Object.entries({ lift: 'Lift motor', fan: 'Cooling fan', railX: 'Rail X', railY: 'Rail Y', tape: 'Tape roll', bolt: 'M3x8 SHCS', drive: 'Z drive', pin: 'Pin', cap: 'Cap' }).map(([componentId, name]) => ({ name, componentId, category: 'Parts' })),
      occurrences: Object.fromEntries(entries.flatMap(([id, [, item, unit]]) => item ? [[id, { item, ...(unit ? { unit } : {}) }]] : [])),
    } });
    openTestGuide(guide);
    assert.deepEqual(currentBomRows().map(row => [row.name, row.quantity]), [['Lift motor', 2], ['Cooling fan', 2], ['Rail X', 1], ['Rail Y', 1], ['Z drive', 1], ['Pin', 1], ['Cap', 1], ['Tape roll', 2], ['M3x8 SHCS', 1]]);
    assert.deepEqual([named('body', 'screw'), named('body', 'screw', 'body2')], ['Lift motor 200mm', '2x Lift motor 200mm'], 'the motor and its screw are one bought motor');
    assert.deepEqual([named(...fan), named(...fans), named('railX', 'endX')], ['Cooling fan', '2x Cooling fan', 'Rail X'], 'different bodies of one bought part are that part');
    assert.deepEqual([named(...rails), named(...fan, 'bolt'), named('tapeA', 'tapeB'), named('bolt')], ['2 parts', '2 parts', '2 parts', 'M3x8 SHCS'], 'a mixed group counts what is bought');
    assert.deepEqual([copyOf(fan), copyOf(['body', 'screw']), copyOf(rails), copyOf(fans), copyOf([...fan, 'bolt'])], ['Cooling fan', 'Lift motor 200mm', '2 parts', '2 parts', '2 parts'], 'and so does a copy without a title');
    assert.deepEqual([named('body', 'screw', 'bolt', 'jig'), named('body', 'screw', 'jig'), named(...fan, 'jig'), named('bolt', 'jig')], ['2 parts', 'Lift motor 200mm', 'Cooling fan', 'M3x8 SHCS'], 'a body the list leaves out is not counted beside parts to buy');
    assert.deepEqual([named('jig'), named('jig', 'jig2'), named('jig', 'plate')], ['Drill jig', '2x Drill jig', '2 parts'], 'on its own it is named and counted as it is drawn');
    assert.deepEqual([copyOf(['body', 'screw', 'bolt', 'jig']), copyOf(['body', 'screw', 'jig']), copyOf([...fan, 'jig']), copyOf(['jig', 'plate'])], ['2 parts', 'Lift motor 200mm', 'Cooling fan', '2 parts'], 'in a copy too');
    assert.deepEqual([named('leadA', 'leadB'), copyOf(['leadA', 'leadB'])], ['Z drive', 'Z drive'], 'a unit may carry the name of its first body');
    assert.deepEqual([named('pinA', 'capA'), copyOf(['pinA', 'capA'])], ['2 parts', '2 parts'], 'two items may both call their unit 1');
    assert.deepEqual([copyOf(fan, { title: 'Second fan' }), copyOf(['bolt', ...fan], { standsFor: listOf(of(...fan)) })], ['Second fan', 'Cooling fan']);
    at(guide.pages, 0).moves = [{ of: listOf(of(...rails)), start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], cart: 'rails', name: 'Side rails' }, { of: listOf(of('body', 'screw')), start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], cart: 'lift', name: 'Left motor' }];
    at(guide.pages, 0).sets = [{ id: 'fan', name: 'Loaded fan', of: listOf(of(...fan)) }];
    openTestGuide(guide);
    assert.deepEqual([named(...rails), named('body', 'screw'), named(...fan)], ['Side rails', 'Left motor', 'Loaded fan'], 'a name the guide wrote stays');
  } finally {
    setBuilderDocs('_deliv', null);
    openTestGuide(null);
  }
});

test('a generated name carries the size the parts list resolved, and a name the guide wrote stays', async () => {
  const [{ setBuilderDocs }, { setConfiguration }, { currentBomRows }, { setMatrix }] = await Promise.all([import('./state-builder-docs.js'), import('./state-configuration.js'), import('./bom.js'), import('./state-matrix.js')]);
  const bodies: Record<string, [comp: string, item: string, unit: string]> = {
    body: ['200mm lift motor', 'lift', 'lift:1'], screw: ['200mm lift motor', 'lift', 'lift:1'], body2: ['200mm lift motor', 'lift', 'lift:2'],
    stage: ['Slide body', 'slide', 'slide:1'], block: ['Slide block', 'slide', 'slide:1'], rail: ['Rail12_300mm__SOLID', 'rail', ''],
    railX: ['Rail_300mm__X', 'railX', 'railX:1'], endX: ['Rail_300mm__X2', 'railX', 'railX:1'], railY: ['Rail_300mm__Y', 'railY', 'railY:1'], endY: ['Rail_300mm__Y2', 'railY', 'railY:1'],
  };
  const ids = Object.keys(bodies), keys = ids.map(id => 'occ|' + id), entries = Object.entries(bodies), of = (...own: string[]) => own.map(id => 'occ|' + id);
  setModel('registry', new Map(entries.map(([id, [comp]]) => ['occ|' + id, { name: comp, comp, occId: id, meshes: [] }])));
  setModel('MANIFEST', { main: { parts: entries.map(([occId, [name, componentId]]) => ({ occId, name, componentId })) } });
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [{ id: 'all', name: 'All', section: 'all', cells: {}, occurrences: keys }] });
  setConfiguration('treeCfg', {});
  const longer = (name: string) => ({ mm: 'height + 50', name: '{mm}mm ' + name }), list = (more: object = {}) => {
    setBuilderDocs('_deliv', { bom: {
      schemaVersion: 2, data: Object.entries({ lift: 'Lift motor', slide: 'Slide', rail: 'Rail', railX: 'Rail X', railY: 'Rail Y' }).map(([componentId, name]) => ({ name, componentId, category: 'Parts' })),
      occurrences: Object.fromEntries(entries.map(([id, [, item, unit]]) => [id, { item, ...(unit ? { unit } : {}) }])),
      rules: { sized: { at: { height: 200 }, bought: { 'Lift motor': longer('lift motor'), Slide: longer('slide'), Rail: longer('rail'), 'Rail X': longer('rail'), 'Rail Y': { mm: 'height + 150', name: '{mm}mm rail' } }, ...more } },
    } });
  };
  const guide = guideOf([{ id: 'fit', stage: 'S', shows: keys }]), listOf = (parts: string[]) => guide.lists.push(parts.map(key => guide.parts.indexOf(key))) - 1, named = (...parts: string[]) => builderCalloutName(at(pages(), 0), of(...parts));
  const copyOf = (own: string[], more: object = {}) => {
    openTestGuide({ ...guide, copies: [{ id: 'copy', of: listOf(of(...own)), page: 0, copies: 1, offset: [0, 0, 9], ...more }] });
    return manualPartName('tmpdup|copy');
  };
  const rails = ['railX', 'endX', 'railY', 'endY'];
  try {
    for (const [height, name] of [[200, '250mm lift motor'], [387, '437mm lift motor']] as const) {
      list();
      setConfiguration('cfgSize', { height });
      openTestGuide(guide);
      assert.deepEqual([named('body', 'screw'), named('body', 'screw', 'body2')], [name, '2x ' + name]);
      assert.deepEqual(currentBomRows().filter(row => row.name?.includes('lift')).map(row => [row.name, row.quantity]), [[name, 2]]);
    }
    assert.deepEqual([named('rail'), named('stage', 'block'), named('railX', 'endX'), named('railY')], ['437mm rail', '437mm slide', '437mm rail', '537mm rail']);
    assert.deepEqual([named(...rails), named('railX', 'railY')], ['2 parts', '2 parts'], 'one CAD name that became two bought sizes is no count of either');
    assert.deepEqual([copyOf(rails), copyOf(['stage', 'block']), copyOf(['stage', 'block'], { title: 'Second slide' })], ['2 parts', '437mm slide', 'Second slide']);
    at(guide.pages, 0).moves = [{ of: listOf(of(...rails)), start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], cart: 'rails', name: 'Side rail' }];
    at(guide.pages, 0).sets = [{ id: 'slide', name: 'Loaded slide', of: listOf(of('stage', 'block')) }];
    openTestGuide(guide);
    assert.deepEqual([named(...rails), named('stage', 'block')], ['2x Side rail', 'Loaded slide'], 'a callout and the name of a set stay');
    setPartNames(SAMPLE_CALLOUTS);
    assert.equal(named('rail'), 'X rail', 'and so does a name the project wrote');
    setPartNames(null);
    list({ counts: { 'Lift motor': 'an unknown supply' } });
    openTestGuide(guide);
    assert.deepEqual([named('body', 'screw'), currentBomRows().find(row => row.componentId === 'lift')?.name], ['200mm lift motor', 'Lift motor'], 'a row the parts list does not size is not sized here');
  } finally {
    setPartNames(null);
    setBuilderDocs('_deliv', null);
    setConfiguration('cfgSize', null);
    openTestGuide(null);
  }
});

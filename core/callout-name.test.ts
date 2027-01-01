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

test('in every move the made-up name counts a bought unit once at its size, and a name the guide or the project wrote stays as it was', async () => {
  const [{ setBuilderDocs }, { setConfiguration }, { setMatrix }, { trackerLegendRows }] = await Promise.all([import('./state-builder-docs.js'), import('./state-configuration.js'), import('./state-matrix.js'), import('./stage-tracker.js')]);
  const bodies: Record<string, [comp: string, item: string, unit: string]> = {
    motor: ['200mm lift motor', 'lift', 'lift:1'], screw: ['200mm lift motor', 'lift', 'lift:1'], motor2: ['200mm lift motor', 'lift', 'lift:2'],
    ballA: ['Thrust bearing', 'bearing', 'b'], ballB: ['Thrust bearing', 'bearing', 'b'], ballC: ['Thrust bearing', 'bearing', 'b'],
    pinA: ['Pin', 'pin', '1'], pinB: ['Pin', 'dowel', '1'], railX: ['Rail', 'railX', ''], railY: ['Rail', 'railY', ''],
    housing: ['Fan housing', 'fan', 'fan:1'], rotor: ['Fan rotor', 'fan', 'fan:1'], jig: ['Drill jig', '', ''], jig2: ['Drill jig', '', ''],
  };
  const ids = Object.keys(bodies), keys = ids.map(id => 'occ|' + id), entries = Object.entries(bodies), rule = (more: number, name: string) => ({ mm: `height + ${String(more)}`, name });
  setModel('registry', new Map(entries.map(([id, [comp]]) => ['occ|' + id, { name: comp, comp, occId: id, meshes: [] }])));
  setModel('MANIFEST', { main: { parts: entries.map(([occId, [name, componentId]]) => ({ occId, name, componentId })) } });
  setMatrix('MAT', { version: 1, sections: [], axes: [], rows: [{ id: 'all', name: 'All', section: 'all', cells: {}, occurrences: keys }] });
  setConfiguration('treeCfg', {});
  setConfiguration('cfgSize', { height: 437 });
  const list = (more: object = {}) => { setBuilderDocs('_deliv', { bom: {
    schemaVersion: 2, data: Object.entries({ lift: 'Lift motor', bearing: 'Bearing', pin: 'Pin', dowel: 'Dowel', railX: 'Rail X', railY: 'Rail Y', fan: 'Cooling fan' }).map(([componentId, name]) => ({ name, componentId, category: 'Parts' })),
    occurrences: Object.fromEntries(entries.flatMap(([id, [, item, unit]]) => item ? [[id, { item, ...(unit ? { unit } : {}) }]] : [])),
    rules: { sized: { at: { height: 200 }, bought: { 'Lift motor': rule(50, '{mm}mm lift motor'), 'Rail X': rule(0, 'Rail {mm} mm'), 'Rail Y': rule(100, 'Rail {mm} mm') }, ...more } },
  } }); };
  const moves = Array.from({ length: 2 ** ids.length - 1 }, (_, i) => ids.filter((_id, bit) => (i + 1) >> bit & 1)), guide = guideOf([{ id: 'fit', stage: 'S', shows: keys }]);
  const listOf = (own: string[]) => guide.lists.push(own.map(id => ids.indexOf(id))) - 1, named = (own: string[]) => builderCalloutName(at(pages(), 0), own.map(id => 'occ|' + id)), parts = (label: string) => { const [, n, name] = /^(\d+)x (.+)$/.exec(label) ?? []; return { count: Number(n ?? 1), name: name ?? label }; };
  const unitsIn = (own: string[]): number => new Set(own.map(id => { const [, item, unit] = at(entries, ids.indexOf(id))[1]; return item ? item + '/' + (unit || id) : id; })).size;
  const sizes: Record<string, string> = { motor: '487mm lift motor', screw: '487mm lift motor', motor2: '487mm lift motor', railX: 'Rail 437 mm', railY: 'Rail 537 mm' };
  const wrong = (written: (own: string[]) => boolean): string[] => {
    setBuilderDocs('_deliv', null);
    const before = moves.map(named);
    list();
    return moves.flatMap((own, i) => {
      const main = at(before, i), now = named(own), was = parts(main), is = parts(now), [size, ...others] = new Set(own.map(id => sizes[id]));
      const right = written(own) || / parts$/.test(main) ? now === main : is.count === unitsIn(own) && is.count <= was.count && is.name === (size && !others.length ? size : was.name);
      return right ? [] : [`${own.join()}: ${main} -> ${now}`];
    });
  };
  try {
    openTestGuide(guide);
    assert.deepEqual([moves.length, wrong(() => false)], [16383, []]);
    assert.deepEqual([named(['motor', 'screw']), named(['motor', 'screw', 'motor2']), named(['ballA', 'ballB', 'ballC']), named(['pinA', 'pinB']), named(['railX', 'railY']), named(['jig', 'jig2']), named(['housing', 'rotor'])], ['487mm lift motor', '2x 487mm lift motor', 'Thrust bearing', '2x Pin', '2x Rail', '2x Drill jig', '2 parts']);
    const rows = trackerLegendRows([['motor'], ['screw']].map(own => ({ ...parts(named(own)), keys: own, assembly: false })));
    assert.deepEqual(rows.map(row => [row.count, row.name]), [[2, '487mm lift motor']], 'two moves with a body of one unit each still add up');
    const kit = ['ballA', 'ballB', 'jig'], lift = ['motor', 'screw', 'motor2'], within = (set: string[]) => (own: string[]) => own.every(id => set.includes(id));
    at(guide.pages, 0).moves = [{ of: listOf(lift), start: 0, ms: 500, from: [0, 0, 9], to: [0, 0, 0], cart: 'lift', name: 'Left motor' }];
    at(guide.pages, 0).sets = [{ id: 'kit', name: 'Bearing kit', of: listOf(kit) }];
    openTestGuide(guide);
    assert.deepEqual(wrong(own => within(lift)(own) || (within(kit)(own) && own.includes('jig') && own.length > 1)), [], 'with names of the guide');
    assert.deepEqual([named(['motor', 'screw']), named(kit)], ['2x Left motor', 'Bearing kit']);
    at(guide.pages, 0).moves = [];
    openTestGuide(guide);
    for (const [source, table] of Object.entries({ names: { names: { '200mm lift motor': 'Z motor' } }, texts: { names: {}, texts: { '200mm lift motor': { name: 'Z motor' } } }, callouts: { names: {}, callouts: { '200mm lift motor': 'Z motor' } } })) {
      setPartNames({ version: 1, ...table });
      assert.deepEqual(wrong(own => own.some(id => lift.includes(id)) || (within(kit)(own) && own.includes('jig') && own.length > 1)), [], `with a name of the project in its ${source}`);
      assert.deepEqual([named(['motor', 'screw']), named(['motor2'])], ['2x Z motor', 'Z motor']);
    }
    setPartNames(null);
    list({ counts: { 'Lift motor': 'an unknown supply' } });
    assert.equal(named(['motor', 'screw']), '200mm lift motor', 'nor has a row the parts list could not size');
    list();
    setModel('registry', new Map(entries.map(([id, [comp]]) => ['occ|' + id, { name: comp, comp: id === 'screw' ? 'Lead screw' : comp, occId: id, meshes: [] }])));
    assert.deepEqual([named(['motor']), named(['screw'])], ['200mm lift motor', 'Lead screw'], 'two differently drawn bodies of one unit keep their own names, so their rows do not add up');
    setPartNames({ version: 1, names: { 'Lead screw': 'Front screw' } });
    assert.deepEqual([named(['motor']), named(['screw'])], ['487mm lift motor', 'Front screw'], 'unless the project named one of them');
  } finally {
    setPartNames(null);
    setBuilderDocs('_deliv', null);
    setConfiguration('cfgSize', null);
    openTestGuide(null);
  }
});

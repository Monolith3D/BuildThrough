// The legend of a tensioner stage, as the audit found it: "Insert a temporary
// guide" printed "1x Custom 24mm standoff" twice for its one guide, once as the copy the step reveals and once as the
// unit it moves, and "Build the second tensioner" named its copy "Temporary duplicate · Tensioners ×1". The real
// copy rows (core/narration-duplicates.ts narrationCalloutRows), the real names (core/callout-name.ts) and the real
// legend rows (core/stage-tracker.ts) run here on a stage shaped like that one: four configurations' guides of which
// this build admits one, and a whole-tensioner copy standing for the left tensioner's own parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { must } from '../core/checked.js';
import type { TimelineSequence } from '../core/stage-timeline.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const { MODEL_STATE, setModel }=await import('../core/state-model.js');
const { SEQUENCE_STATE, setSequence, nextSeqRev }=await import('../core/state-sequence.js');
const { narrationCalloutRows }=await import('../core/narration-duplicates.js');
const { builderCalloutName, manualPartName }=await import('../core/callout-name.js');
const { partNamesDocument, setPartNames }=await import('../core/part-names.js');
const { trackerLegendCopies, trackerLegendRows }=await import('../core/stage-tracker.js');

const FIRST=['occ|t1_body','occ|t1_bearing','occ|t1_screw'];   // the tensioner the stage builds
const TWIN=['occ|t2_body','occ|t2_bearing','occ|t2_screw'];    // the left tensioner the copy stands for
const GUIDES=['occ|guide_a','occ|guide_b','occ|guide_c','occ|guide_d'];

function stage(carts: unknown[]): TimelineSequence{
  return {timelineVersion:1,groups:[{id:'grp_left_tensioner',name:'Left tensioner parts',members:TWIN}],roleGroup:{},carts,
    steps:[{key:'tensa_s03',stageId:'tensioners',title:'Insert a temporary guide'},{key:'tensa_s11',stageId:'tensioners',title:'Build the second tensioner'},{key:'xytl_s01b',stageId:'belts'}],
    stageOrder:['tensioners','belts'],
    stageTimelines:{
      tensioners:{segments:[{stepKey:'tensa_s03'},{stepKey:'tensa_s11'}],narrationDuplicates:[
        ...GUIDES.map((source,i)=>({id:'duplicate_'+String(i+2),sourceTarget:source,createdAtStepKey:'tensa_s03',copies:1,offset:[0,0,29]})),
        {id:'duplicate_6',sourceTarget:'stage-built',createdAtStepKey:'tensa_s11',copies:1,offset:[0,0,-50],standsFor:TWIN},
      ]},
      belts:{segments:[{stepKey:'xytl_s01b'}]},
    }} as unknown as TimelineSequence;
}

function registry(){
  const part=(comp: string)=>({meshes:[],members:new Set([0]),comp});
  const copy=(id: string,sources: string[],label: string)=>({meshes:[],members:new Set([0]),narrationOnly:true,name:label,narrationPatternId:id,narrationStageId:'tensioners',narrationSourceKeys:sources});
  return new Map<string,unknown>([
    ...[...FIRST,...TWIN].map((key):[string,unknown]=>[key,part(key.endsWith('body')?'9mm Tensioner A':key.endsWith('bearing')?'F695 flanged bearing':'M3x8 FHCS')]),
    ...GUIDES.map((key):[string,unknown]=>[key,part('Custom M3x24mm standoff (5mm OD, F-F threads)')]),
    ...GUIDES.map((source,i):[string,unknown]=>['tmpdup|duplicate_'+String(i+2),copy('duplicate_'+String(i+2),[source],'Temporary duplicate · Custom M3x24 standoff ×1')]),
    ['tmpdup|duplicate_6',copy('duplicate_6',FIRST,'Temporary duplicate · Tensioners ×1')],
  ]);
}

/** The legend renderInstalls draws (builder/app-highlight.ts): the copy rows it keeps, then the motion rows. */
function legendFor(seq: TimelineSequence,index: number,admitted: (key: string)=>boolean,moving: string[]){
  const units=moving.length?[{name:builderCalloutName(seq,index,moving),count:1,keys:moving,assembly:false}]:[];
  const legend=trackerLegendRows(units);
  const copies=trackerLegendCopies(narrationCalloutRows(seq,index,manualPartName,admitted),legend);
  return [...copies.map(row=>row.count+' '+row.name),...legend.map(row=>String(row.count)+'x '+row.name)];
}

test('the temporary guide is one legend row, and the second tensioner is named as the tensioner it is', ()=>{
  const previous={sequence:SEQUENCE_STATE.SEQ,registry:MODEL_STATE.registry,build:MODEL_STATE.BUILD,view:MODEL_STATE.VIEW_BUILD,partNames:partNamesDocument()};
  try{
    setPartNames({version:1,names:{},callouts:{'Custom M3x24mm standoff (5mm OD, F-F threads)':'Custom 24mm standoff'}});
    setModel('registry',registry() as never);
    setModel('BUILD',null); setModel('VIEW_BUILD',null);
    const seq=stage([{id:'cart_left_tensioner',label:'Left tensioner',history:[{step:'xytl_s01b',add:['grp_left_tensioner']}]}]);
    setSequence('SEQ',seq); nextSeqRev();

    // Insert a temporary guide: this build admits one of the four guides, and the step moves it.
    assert.deepEqual(legendFor(seq,0,key=>key==='tmpdup|duplicate_4',['tmpdup|duplicate_4']),['1x Custom 24mm standoff'],'one guide, one row');

    // Build the second tensioner: nothing moves, and its copy reads as the unit its twin becomes.
    assert.deepEqual(legendFor(seq,1,()=>true,[]),['1x Left tensioner'],'the stage list names the twin "Left tensioner" once it is installed, and so does its copy');

    // With no cart that is that unit, the copy reads as how many real parts it stands for here, as a mixed unit does.
    const uncarted=stage([]);
    setSequence('SEQ',uncarted); nextSeqRev();
    assert.deepEqual(legendFor(uncarted,1,()=>true,[]),['1x 3 parts']);
    // Never the editor's own label.
    assert.ok(![...legendFor(uncarted,1,()=>true,[]),...legendFor(uncarted,0,()=>true,['tmpdup|duplicate_4'])].some(row=>row.includes('Temporary duplicate')));
    assert.equal(MODEL_STATE.registry.get('tmpdup|duplicate_6')?.name,'Temporary duplicate · Tensioners ×1','the editor keeps its own label');
  }finally{
    setSequence('SEQ',previous.sequence); nextSeqRev(); setModel('registry',previous.registry);
    setModel('BUILD',previous.build); setModel('VIEW_BUILD',previous.view); setPartNames(previous.partNames);
  }
});

test('the Builder legend keeps the copy rows its motion rows do not already hold', ()=>{
  const source=readFileSync(new URL('./app-highlight.ts',import.meta.url),'utf8');
  const render=must(source.match(/function renderInstalls\(host: HTMLElement, units: readonly HighlightUnit\[\]\): number \{[\s\S]*?\n\}/)?.[0],'renderInstalls');
  assert.match(render,/const legend\s*=\s*trackerLegendRows\(units\.map\(/,'the motion rows come from trackerLegendRows');
  assert.match(render,/trackerLegendCopies\(narrationCalloutRows\(SEQUENCE_STATE\.SEQ,\s*CURSOR_STATE\.cur,\s*manualPartName,\s*[^\n]*\),\s*legend\)\.forEach\(/,'the copy rows are filtered against them');
  assert.ok(render.indexOf('trackerIntroducedRows(')<render.indexOf('trackerLegendCopies(')&&render.indexOf('trackerLegendCopies(')<render.indexOf('legend.forEach('),'introduced parts, then copies, then what moves, as before');
});

// A FI build, "Fit the flap's split upright": the flap brings a split upright a copy taught into sight whole, so its
// pieces were the step's introduced parts and the legend listed them one by one ("1x M3 nut | 1x Upright B |
// 1x Upright A | 1x M3X16 SHCS | 1x Bond tape rail"). The compiler names that unit on the step's cart entry
// (tests/server/joins_manuals.test.ts), and the legend reads it there.
test('the Builder legend names an introduced whole unit by its result and opens it to its parts', ()=>{
  const tracker=readFileSync(new URL('./app-tracker.ts',import.meta.url),'utf8');
  const rows=must(tracker.match(/export function trackerIntroducedRows\(index: number\): TrackerIntroducedRow\[\] \{[\s\S]*?\n\}/)?.[0],'trackerIntroducedRows');
  assert.match(rows,/trackerAppearingUnits\(introduced,\s*trackerUnitsBefore\(index\)\)/,'whole units come from the graph units as they stood before the step');
  assert.match(rows,/trackerStepCartName\(index,\s*unit\.id\)\s*\|\|\s*trackerCartLabel\(unit\.id\)/,'named as the step names its cart, else by the cart');
  assert.ok(rows.indexOf('whole.units.forEach(')<rows.indexOf('whole.rest.forEach('),'the units first, then every other part by its BOM item, as before');
  const source=readFileSync(new URL('./app-highlight.ts',import.meta.url),'utf8');
  assert.match(source,/if\s*\(row\.assembly\)\s*trackerAttachContents\(el,\s*\(\)\s*=>\s*trackerKeysContents\(row\.keys\),\s*'intro:'/,'the unit row opens to what it is made of');
});

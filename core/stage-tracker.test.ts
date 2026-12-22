// The island's stage tracker: what the reader has picked up in THIS stage.
// Counts collect into one row per part type, a type the stage has not listed yet lands on top, the
// list resets with the stage, and jumping to a step shows the list as of that step. The step being
// read lands UNIT BY UNIT - nothing highlighted is listed yet - and a single part prints 1x.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { at, must } from './checked.js';
import { calloutMultiplier } from './callout-name.js';
import { cartIndex, isStableSetEntry } from './carts.js';
import type { TrackerLanding, TrackerRow } from './stage-tracker.js';
import { canonicalSequence, hydrateTimelineRuntime, timelineRecord, smartObjectTargets } from './stage-timeline.js';
import { stepHasResolvedFaceHighlights } from './scoped-operations.js';
import type { TimelineSequence, TimelineStep } from './stage-timeline.js';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const { TRACKER_SINGLE_COUNT, applyTrackerDelta, isTrackerCartKey, stageTrackerState, trackerAppearingUnits, trackerAssembledBefore, trackerIntroductions, trackerCartId, trackerCartKey, trackerInSightKeys, trackerLegendCopies, trackerLegendRows, trackerRowsSame, trackerOutermostOwners, trackerRowParts, trackerSplitKeys, trackerStepDeltas, trackerTintAfter, trackerUnitOrder }=await import('./stage-tracker.js');

const stageTrackerRows=(steps: readonly number[], keysForStep: (index: number)=>readonly string[], nameForKey: (key: string)=>string, landing?: TrackerLanding|null)=>stageTrackerState(steps,keysForStep,nameForKey,landing).rows;
const trackerRowLabel=(row: TrackerRow)=>calloutMultiplier(row.name,row.count);
const trackerDeltaLabel=(delta: {name:string;added:number})=>calloutMultiplier(delta.name,delta.added);
const check=(ok: unknown,label: string)=>assert.ok(ok,label);
const labels=(rows: readonly TrackerRow[])=>rows.map(trackerRowLabel);

// A stage shaped like Installing the mounts: T-nuts first, then the mount bodies, then the screws
// that hold them, then more of the same T-nuts and screws on the other side.
const STAGE: Record<number,string[]>={
  10:['nut|a','nut|b','nut|c','nut|d'],
  11:['mount|l'],
  12:['screw|a','screw|b'],
  13:['mount|r'],
  14:['screw|c','screw|d','nut|e','nut|f'],
};
const NAMES: Record<string,string>={nut:'M5 T-nut',mount:'Y-extrusion mount',screw:'M5x10 LP SHCS'};
const keysForStep=(index: number)=>STAGE[index]||[];
const nameForKey=(key: string)=>NAMES[at(String(key).split('|'),0)]||'';
const upTo=(n: number)=>[10,11,12,13,14].filter(index=>index<=n);
const REPEAT: Record<number,string[]>={1:['nut|a','nut|b'],2:['nut|a','nut|b'],3:['nut|c']};

test('counts collect into one row per part type',()=>{
  // counts collect into ONE row per part type
  check(labels(stageTrackerRows(upTo(10),keysForStep,nameForKey)).join('|')==='4x M5 T-nut','four T-nuts read as one counted row');
  check(labels(stageTrackerRows(upTo(12),keysForStep,nameForKey)).join('|')==='2x M5x10 LP SHCS|Y-extrusion mount|4x M5 T-nut','a single part carries no count in the callout grammar');
  check(labels(stageTrackerRows(upTo(14),keysForStep,nameForKey)).join('|')==='4x M5x10 LP SHCS|2x Y-extrusion mount|6x M5 T-nut','later parts of a listed type merge into that row and tick its count');
});

test('newest first, by the step a type first appears',()=>{
  // NEWEST FIRST, by the step a type first appears - a merge never moves its row
  check(stageTrackerRows(upTo(13),keysForStep,nameForKey).map(row=>row.name).join('|')==='M5x10 LP SHCS|Y-extrusion mount|M5 T-nut','a type first seen later sits above the ones before it, and a merge leaves its row where it was');
  check(stageTrackerRows(upTo(14),keysForStep,nameForKey).map(row=>row.name).join('|')==='M5x10 LP SHCS|Y-extrusion mount|M5 T-nut','step 14 merges into existing rows and leaves the order alone');
});

test('jumping to a step',()=>{
  // JUMPING: the list is the same fold over a shorter prefix, in both directions
  check(labels(stageTrackerRows(upTo(11),keysForStep,nameForKey)).join('|')==='Y-extrusion mount|4x M5 T-nut','jumping to a step shows the list as of that step');
  check(JSON.stringify(stageTrackerRows(upTo(12),keysForStep,nameForKey))===JSON.stringify(stageTrackerRows(upTo(12),keysForStep,nameForKey)),'the same prefix always folds to the same list');
  check(labels(stageTrackerRows(upTo(13),keysForStep,nameForKey)).join('|')===labels(stageTrackerRows(upTo(13),keysForStep,nameForKey)).join('|'),'Previous is just the shorter prefix - what step 14 added is gone');
});

test('per-stage reset',()=>{
  // PER-STAGE RESET: the caller hands over one stage's steps, so a new stage starts empty
  check(stageTrackerRows([],keysForStep,nameForKey).length===0,'a stage with nothing read yet has no rows');
  check(labels(stageTrackerRows([14],keysForStep,nameForKey)).join('|')==='2x M5 T-nut|2x M5x10 LP SHCS','a stage that starts at step 14 counts only step 14');
});

test('an occurrence counts once',()=>{
  // AN OCCURRENCE COUNTS ONCE: a chain leg or a bridge that moves a part it already installed adds
  // nothing, but a different instance of the same type always does.
  check(labels(stageTrackerRows([1,2,3],index=>REPEAT[index]||[],nameForKey)).join('|')==='3x M5 T-nut','re-moving the same parts does not re-count them, a new one does');
  check(labels(stageTrackerRows([1,2],index=>REPEAT[index]||[],nameForKey)).join('|')==='2x M5 T-nut','a step that lands nothing new leaves the list unchanged');
});

test('the row remembers its occurrences',()=>{
  // THE ROW REMEMBERS ITS OCCURRENCES - the keys a type was folded from, so the Builder can ask the
  // BOM about them (the link glyph) without a second inventory.
  check(must(stageTrackerRows(upTo(14),keysForStep,nameForKey).find(row=>row.name==='M5 T-nut'),'the M5 T-nut row').keys.join(',')==='nut|a,nut|b,nut|c,nut|d,nut|e,nut|f','a row carries every key that landed in it, in landing order');
  check(must(stageTrackerRows(upTo(12),keysForStep,nameForKey).find(row=>row.name==='M5x10 LP SHCS'),'the M5x10 LP SHCS row').keys.join(',')==='screw|a,screw|b','a merge appends the new keys to the row');
});

test('the fall\'s own data',()=>{
  // THE FALL's own data: what the last step added, in the order its parts land
  const flight=stageTrackerState(upTo(14),keysForStep,nameForKey);
  check(labels(flight.before).join('|')==='2x M5x10 LP SHCS|2x Y-extrusion mount|4x M5 T-nut','the state before the step is what the fall animates away from');
  check(flight.deltas.map(trackerDeltaLabel).join('|')==='2x M5x10 LP SHCS|2x M5 T-nut','the falling names carry only what THIS step added');
  check(flight.deltas.every(delta=>!delta.isNew),'a type already listed merges rather than landing on top');
  check(at(flight.deltas,0).keys.join(',')==='screw|c,screw|d','a delta carries the keys it lands');
  const fresh=stageTrackerState(upTo(11),keysForStep,nameForKey);
  check(fresh.deltas.length===1&&at(fresh.deltas,0).isNew&&at(fresh.deltas,0).added===1,'a type the stage has not listed yet is flagged new');
  check(flight.deltas.reduce((rows,delta)=>applyTrackerDelta(rows,delta),flight.before).map(trackerRowLabel).join('|')===labels(flight.rows).join('|'),'flying the deltas in lands exactly on the folded rows');
});

test('nothing highlighted is listed yet',()=>{
  // ── NOTHING HIGHLIGHTED IS LISTED YET: the step being read lands unit by unit.
  // Step 14 plays as three units: the two screws, then one T-nut, then the other T-nut.
  const UNITS14=[['screw|c','screw|d'],['nut|e'],['nut|f']];
  const asOf13=labels(stageTrackerRows(upTo(13),keysForStep,nameForKey)).join('|');
  check(labels(stageTrackerRows(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:0})).join('|')===asOf13,'on arrival (nothing landed) the list is the fold over the steps BEFORE this one');
  check(labels(stageTrackerRows(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:1})).join('|')==='4x M5x10 LP SHCS|2x Y-extrusion mount|4x M5 T-nut','the first unit landing adds its parts and nothing of the units still ahead');
  check(labels(stageTrackerRows(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:2})).join('|')==='4x M5x10 LP SHCS|2x Y-extrusion mount|5x M5 T-nut','the second unit lands one more T-nut');
  check(labels(stageTrackerRows(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:3})).join('|')===labels(stageTrackerRows(upTo(14),keysForStep,nameForKey)).join('|'),'every unit landed is exactly the fully-landed fold - a jump to progress 1 and playing through agree');
  check(labels(stageTrackerRows(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:9})).join('|')===labels(stageTrackerRows(upTo(14),keysForStep,nameForKey)).join('|'),'landing past the last unit is the whole step');
  const unit2=stageTrackerState(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:2});
  check(labels(unit2.before).join('|')==='4x M5x10 LP SHCS|2x Y-extrusion mount|4x M5 T-nut','before/deltas describe the unit that landed last, not the whole step');
  check(unit2.deltas.map(trackerDeltaLabel).join('|')==='M5 T-nut'&&at(unit2.deltas,0).keys.join(',')==='nut|e','the falling name is that one unit\'s part');
  const arrival=stageTrackerState(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:0});
  check(arrival.deltas.length===0&&labels(arrival.before).join('|')===asOf13,'an arrival has nothing in flight');
  // a part is never both a row and the name in flight: the landed prefix and the units ahead are disjoint
  const landedKeys=new Set(stageTrackerRows(upTo(14),keysForStep,nameForKey,{units:UNITS14,landed:1}).flatMap(row=>row.keys));
  check(UNITS14.slice(1).flat().every(key=>!landedKeys.has(key)),'the units still ahead are not on the list');
  // a unit that only re-moves already-landed parts lands nothing
  check(stageTrackerState([1,2],index=>REPEAT[index]||[],nameForKey,{units:[['nut|a','nut|b']],landed:1}).deltas.length===0,'a unit re-moving landed parts has nothing to add');
  // a step being read whose units are still ahead does not hide the steps before it when it is the ONLY step
  check(labels(stageTrackerRows([14],keysForStep,nameForKey,{units:UNITS14,landed:0})).join('|')==='','a stage starting on the step being read is empty until something lands');
});

test('top insertion',()=>{
  // TOP INSERTION: the newest type is the topmost row through the landings too
  {
    const names: Record<string,string>={...NAMES,pin:'36mm pin'};
    const nameWithPin=(key: string)=>names[at(String(key).split('|'),0)]||'';
    const rows=stageTrackerRows(upTo(14),keysForStep,nameWithPin,{units:[['nut|e'],['pin|p']],landed:2});
    check(at(rows,0).name==='36mm pin'&&at(rows,0).count===1,'a type first landed in the read step becomes the TOP row');
    check(rows.map(row=>row.name).join('|')==='36mm pin|M5x10 LP SHCS|Y-extrusion mount|M5 T-nut','the rows below keep their order under it');
    const landing=stageTrackerState(upTo(14),keysForStep,nameWithPin,{units:[['nut|e'],['pin|p']],landed:2});
    check(landing.deltas.length===1&&at(landing.deltas,0).isNew&&at(landing.before,0).name==='M5x10 LP SHCS','the new type\'s fall starts above a list whose top is the previous newest');
  }
});

test('unit landing order',()=>{
  // landing order is by END: a later-starting unit that finishes first lands first
  check(trackerUnitOrder([{win:[0,1000],id:'long'},{win:[200,600],id:'short'}]).map(unit=>unit.id).join(',')==='short,long','units are ordered by the time they finish');
  check(trackerUnitOrder([{win:[300,800],id:'b'},{win:[0,800],id:'a'}]).map(unit=>unit.id).join(',')==='a,b','ties on the end break by the start');
});

test('the fold ignores empty names and empty keys',()=>{
  // the fold ignores empty names and empty keys rather than growing blank rows
  check(stageTrackerRows([1],()=>['','ghost|1'],key=>key==='ghost|1'?'':'x').length===0,'a key with no part-type name adds no row');
  check(trackerStepDeltas([],[{key:'1',name:'a'},{key:'2',name:'a'},{key:'3',name:'b'}]).map(d=>d.name+':'+d.added).join('|')==='a:2|b:1','deltas group by name in first-landing order');
  check(at(applyTrackerDelta([{name:'b',count:1,keys:['b1']}],{name:'a',added:2,isNew:true,keys:['a1','a2']}),0).name==='a','a new type is prepended - the fall ends at the top');
});

test('a single part prints 1x',()=>{
  // A SINGLE PART PRINTS "1x" - in the tracker's cells only; the label (the callout grammar) keeps no count
  check(TRACKER_SINGLE_COUNT==='1x','the tracker\'s single-part marker is 1x');
  check(JSON.stringify(trackerRowParts({name:'Y-extrusion mount',count:1,keys:[]}))==='{"count":"1x","name":"Y-extrusion mount"}','a row without a count prints 1x');
  check(JSON.stringify(trackerRowParts({name:'M5 T-nut',count:4,keys:[]}))==='{"count":"4x","name":"M5 T-nut"}','a counted row keeps its count');
  check(trackerRowLabel({name:'Y-extrusion mount',count:1,keys:[]})==='Y-extrusion mount','the manuals\' grammar itself is untouched: no count for one');
});

test('sub-assembly rows',()=>{
  // ── SUB-ASSEMBLY ROWS: a part the build already picked up in an EARLIER stage folds
  // under the cart holding it now, named by the cart's durable label; a part new to the build stays an item.
  {
    check(trackerCartKey('cart_x')==='cart|cart_x'&&isTrackerCartKey('cart|cart_x')&&!isTrackerCartKey('bom|u1')&&trackerCartId('cart|cart_x')==='cart_x'&&trackerCartId('bom|u1')==='','cart keys live in their own namespace beside the BOM units');
    // EARLIER STAGES: a Tensioners stage that lands the standoff, shim and bearing
    // step by step and ends with "Build the second tensioner" - a hologram (its own key never lands) whose
    // sources are the first tensioner's parts plus the body that never moved - then a Z-joints stage.
    const EARLIER: Record<number,string[]>={1:['standoff|r','screw|r1'],2:['shim|r1'],3:['bearing|r1'],4:[],10:['zj|a1','zj|a2'],11:['zj|a3']};
    const STANDS: Record<number,string[]>={4:['standoff|r','screw|r1','shim|r1','bearing|r1','body|r'],10:['zj|a1','zj|a2','zjbody|a']};
    const assembled=trackerAssembledBefore([1,2,3,4,10,11],index=>EARLIER[index]||[],index=>STANDS[index]||[]);
    check(['standoff|r','screw|r1','shim|r1','bearing|r1','zj|a1','zj|a2','zj|a3'].every(key=>assembled.has(key)),'every key an earlier stage landed is assembled');
    check(assembled.has('body|r')&&assembled.has('zjbody|a'),'the real occurrences a hologram stands for count as assembled - the body that never moved included');
    check(!assembled.has('body|l')&&!assembled.has('nut|1'),'a key no earlier stage touched is not');
    check(trackerAssembledBefore([],index=>EARLIER[index]||[],index=>STANDS[index]||[]).size===0,'the first stage has nothing before it');
    check(trackerAssembledBefore([1],()=>['','x'],()=>[]).size===1,'blank keys are ignored');
    // THE SPLIT at a later step: the carts holding parts there, and the BOM item each part is.
    const CARTS: Record<string,string>={'standoff|r':'cart_right','screw|r1':'cart_right','shim|r1':'cart_right','bearing|r1':'cart_right','body|r':'cart_right','zj|a1':'cart_zj_a','zj|a2':'cart_zj_a','zjbody|a':'cart_zj_a','zj|a3':'cart_zj_b'};
    const ITEMS: Record<string,string>={'standoff|r':'bom|standoff','screw|r1':'bom|screw','shim|r1':'bom|shim','bearing|r1':'bom|bearing','body|r':'bom|body','body|l':'bom|body2','shim|l1':'bom|shim2','nut|1':'bom|nut','nut|2':'bom|nut','screw|9':'bom|screw9','zj|a1':'bom|zjins','zj|a2':'bom|zjins','zjbody|a':'bom|zjbody','zj|a3':'bom|zjins2'};
    const cartFor=(key: string)=>CARTS[key]||null, itemFor=(key: string)=>ITEMS[key]||null;
    check(trackerSplitKeys(['standoff|r','screw|r1','shim|r1','bearing|r1','body|r'],assembled,cartFor,itemFor).join(',')==='cart|cart_right','a sub-assembly already built folds into ONE cart key however many of its parts move - the never-moved body included');
    check(trackerSplitKeys(['body|l','shim|l1'],assembled,cartFor,itemFor).join(',')==='bom|body2,bom|shim2','parts new to the build stay the items they are');
    check(trackerSplitKeys(['nut|1','zj|a1','zj|a2','zjbody|a','screw|9','nut|2'],assembled,cartFor,itemFor).join(',')==='bom|nut,cart|cart_zj_a,bom|screw9','a mixed unit lists the new T-nuts and screws as items and the old joint as its cart, in first-appearance order, one entry each');
    check(trackerSplitKeys(['zj|a3'],assembled,()=>null,itemFor).join(',')==='bom|zjins2','an old key no cart holds at this step stays an item');
    check(trackerSplitKeys(['belt|1','standoff|r'],assembled,cartFor,itemFor).join(',')==='cart|cart_right','a key that is no item drops out as it always did');
    check(trackerSplitKeys(['standoff|r'],new Set(),cartFor,itemFor).join(',')==='bom|standoff','with nothing assembled before, a cart member is still an item - the first stage lists parts');
    check(trackerSplitKeys(['','standoff|r'],assembled,cartFor,itemFor).length===1,'blank keys are ignored');
    // THROUGH THE FOLD: cart rows are named by the label the Builder answers for the cart key, and two
    // carts with the same label merge like any two rows of one part type.
    const LABELS: Record<string,string>={'cart|cart_right':'Right tensioner','cart|cart_zj_a':'Hybrid Z-joint','cart|cart_zj_b':'Hybrid Z-joint','bom|nut':'M5 T-nut','bom|screw9':'M3x16 LP SHCS'};
    const labelFor=(key: string)=>LABELS[key]||'';
    const keysAt=(index: number)=>index===20?['bom|nut','cart|cart_zj_a']:index===21?['cart|cart_zj_b','bom|screw9']:['cart|cart_zj_a'];
    const rows=stageTrackerRows([20,21],keysAt,labelFor);
    check(labels(rows).join('|')==='M3x16 LP SHCS|2x Hybrid Z-joint|M5 T-nut','two carts with the same durable label merge into one counted row; the items around them list as today');
    check(must(rows.find(row=>row.name==='Hybrid Z-joint'),'the Hybrid Z-joint row').keys.join(',')==='cart|cart_zj_a,cart|cart_zj_b','the merged row remembers both carts');
    check(labels(stageTrackerRows([20,21,22],keysAt,labelFor)).join('|')===labels(rows).join('|'),'a later step moving the same cart again adds nothing - a cart counts once per stage like an occurrence');
    const landing=stageTrackerState([20],()=>[],labelFor,{units:[['bom|nut'],['cart|cart_zj_a']],landed:2});
    check(landing.deltas.length===1&&at(landing.deltas,0).name==='Hybrid Z-joint'&&at(landing.deltas,0).added===1&&at(landing.deltas,0).isNew,'the falling name for a sub-assembly row is the cart\'s label');
  }
});

test('the twin the hologram teaches',()=>{
  // THE TWIN THE HOLOGRAM TEACHES: "Build the second tensioner" moves nothing
  // and reveals a copy, so the LEFT tensioner's own occurrences never appear in that stage. The pattern's
  // authored standsFor is what the caller adds to the hologram's sources, and only then does the twin's
  // later install ("Lower the left tensioner onto the belt") fold into one row instead of six parts.
  {
    const TENSIONERS: Record<number,string[]>={70:[]};                                   // tensa_s11: a duplicate step lands nothing
    const SOURCES=['standoff|r','shim|r1','shim|r2','bearing|r1','bearing|r2','body|r'];   // what the copy is rendered from
    const TWIN=['standoff|l','shim|l1','shim|l2','bearing|l1','bearing|l2','body|l'];      // what it stands for
    const withoutList=trackerAssembledBefore([70],index=>TENSIONERS[index]||[],()=>SOURCES);
    const withList=trackerAssembledBefore([70],index=>TENSIONERS[index]||[],()=>[...SOURCES,...TWIN]);
    check(TWIN.every(key=>!withoutList.has(key)),'without standsFor the twin is unknown to the build - the hologram only reports its sources');
    check(TWIN.every(key=>withList.has(key)),'standsFor makes the twin assembled: a reader who finished the duplicate step has built it');
    const CART=Object.fromEntries(TWIN.map(key=>[key,'cart_left_tensioner']));
    const ITEM: Record<string,string>={'standoff|l':'bom|standoff','shim|l1':'bom|shim','shim|l2':'bom|shim','bearing|l1':'bom|bearing','bearing|l2':'bom|bearing','body|l':'bom|body'};
    const cartFor=(key: string)=>CART[key]||null, itemFor=(key: string)=>ITEM[key]||null;
    check(trackerSplitKeys(TWIN,withoutList,cartFor,itemFor).join(',')==='bom|standoff,bom|shim,bom|bearing,bom|body','without it the install still lists every part type of the twin');
    check(trackerSplitKeys(TWIN,withList,cartFor,itemFor).join(',')==='cart|cart_left_tensioner','with it the whole twin folds into its cart, once');
    const label=(key: string)=>key==='cart|cart_left_tensioner'?'Left tensioner':'';
    check(labels(stageTrackerRows([80],()=>trackerSplitKeys(TWIN,withList,cartFor,itemFor),label)).join('|')==='Left tensioner','the twin reads as one sub-assembly row, printed 1x by the tracker grammar');
  }
});

test('a sub-assembly takes in the rows it is made of',()=>{
  // MERGE INTO ONE ROW (carts are clickable and expandable in the list, so a pulley with its stepper
  // does not split into several items, and the chosen behaviour is to merge). A rear mount:
  // the drive pulley goes onto the stepper as two parts, then the stepper with its pulley goes in as one cart.
  const STEPS: Record<number,string[]>={1:['bom|stepper','bom|pulley'],2:[],3:['bom|screw1','bom|screw2'],4:['bom|bearing','bom|body'],5:[]};
  const ASM: Record<number,{key:string;members:string[]}[]>={
    2:[{key:'cart|swp',members:['bom|stepper','bom|pulley']}],
    4:[{key:'cart|top',members:['bom|bearing','bom|body']}],
    5:[{key:'cart|mount',members:['bom|stepper','bom|pulley','bom|screw1','bom|bearing','bom|body']}],
  };
  const NAME: Record<string,string>={'bom|stepper':'NEMA17','bom|pulley':'Pulley','bom|screw1':'M3x8','bom|screw2':'M3x8','bom|bearing':'F695','bom|body':'VT9-RRA','cart|swp':'Stepper with pulley','cart|top':'Top part','cart|mount':'Rear right mount'};
  const keys=(index: number)=>STEPS[index]||[], name=(key: string)=>NAME[key]||'', asm=(index: number)=>ASM[index]||[];
  const rowsAt=(n: number)=>labels(stageTrackerRows([1,2,3,4,5].filter(index=>index<=n),keys,name,null));
  check(rowsAt(1).join('|')==='Pulley|NEMA17','without an assembly the parts are rows of their own');
  const at2=stageTrackerState([1,2],keys,name,null,asm);
  check(labels(at2.rows).join('|')==='Stepper with pulley','the cart lands as ONE row in place of the parts it is made of');
  check(labels(at2.before).join('|')==='Pulley|NEMA17'&&at2.base.length===0,'before it the parts were rows; the base it falls onto has them taken out');
  check(at2.deltas.length===1&&at(at2.deltas,0).name==='Stepper with pulley'&&at(at2.deltas,0).isNew,'and the one thing that falls in is the sub-assembly');
  check(must(at2.contents.get('cart|swp'),'contents').join(',')==='bom|stepper,bom|pulley','its parts are kept so the row can open');
  // A part type only partly taken in keeps the rest of its count.
  const at4=stageTrackerState([1,2,3,4],keys,name,null,asm);
  check(labels(at4.rows).join('|')==='Top part|2x M3x8|Stepper with pulley','a sub-assembly that arrives whole is one row too, and unrelated rows stay');
  const at5=stageTrackerState([1,2,3,4,5],keys,name,null,asm);
  check(labels(at5.rows).join('|')==='Rear right mount|M3x8','a bigger sub-assembly swallows the smaller ones whole, and takes one M3x8 out of the row of two');
  check(must(at5.contents.get('cart|mount'),'mount contents').slice().sort().join(',')==='bom|bearing,bom|body,bom|pulley,bom|screw1,bom|stepper','its contents are flattened through every sub-assembly it absorbed');
  check(at5.base.map(row=>row.name+':'+row.count).join('|')==='M3x8:1','the base drops the swallowed rows and keeps the leftover screw');
  // Moving the same cart again adds nothing.
  const again=stageTrackerState([1,2,2],keys,name,null,asm);
  check(labels(again.rows).join('|')==='Stepper with pulley'&&again.deltas.length===0,'a cart moved a second time is still one row and lands nothing new');
  // The step being read lands its sub-assemblies with its last unit.
  const landing=stageTrackerState([1,2],keys,name,{units:[[]],landed:1},asm);
  check(labels(landing.rows).join('|')==='Stepper with pulley','a landing step folds its sub-assembly when its last unit lands');
  check(labels(stageTrackerState([1,2],keys,name,{units:[[]],landed:0},asm).rows).join('|')==='Pulley|NEMA17','and not before');
  // A one-part "assembly" is no sub-assembly.
  check(labels(stageTrackerState([3],keys,name,null,()=>[{key:'cart|x',members:['bom|screw1']}]).rows).join('|')==='2x M3x8','a cart of one part never replaces its row');
});

test('a bench step lists the unit worked on and its arrivals, not the units set aside before it', ()=>{
  // Four rear corners built and set aside, then a panel corner on the bench with its insert and nuts.
  const steps: Record<number,string[]>={1:['corner|r1','clip|a','insert|a'],2:['corner|r2','clip|b','insert|b'],3:['corner|p'],4:['insert|p'],5:['nut|p']};
  const names: Record<string,string>={corner:'Corner',clip:'Clip',insert:'M3 Threaded Insert',nut:'M3 Nut'};
  const name=(key: string)=>names[at(key.split('|'),0)]||'';
  const groups: Record<string,string[]>={'grp|panel':['corner|p','insert|p']};
  const expand=(target: string)=>groups[target]||[target];
  // The step loading the nuts shows the panel corner (as its group) and the arriving nuts, nothing set aside.
  const bench=trackerInSightKeys(['grp|panel','nut|p'],expand,()=>null);
  const benchRows=stageTrackerState([1,2,3,4,5],index=>(steps[index]||[]).filter(key=>bench.has(key)),name,{units:[],landed:0}).rows;
  assert.deepEqual(benchRows.map(row=>row.name),['M3 Threaded Insert','Corner'],'only the unit on the bench, the step being read landing nothing yet');
  // Installed in place every part picked up stays in sight, so the whole stage stays listed.
  const placed=trackerInSightKeys(Object.values(steps).flat(),expand,()=>null);
  const placedRows=stageTrackerState([1,2,3,4,5],index=>(steps[index]||[]).filter(key=>placed.has(key)),name).rows;
  assert.deepEqual(labels(placedRows),labels(stageTrackerState([1,2,3,4,5],index=>steps[index]||[],name).rows),'in place nothing leaves the list');
  // A render-only copy in sight stands for its real parts: those stay listed though their meshes are hidden.
  const copies=trackerInSightKeys(['dup|r'],expand,target=>target==='dup|r'?['corner|r1','clip|a','insert|a','corner|r2','clip|b','insert|b']:null);
  const copyRows=stageTrackerState([1,2,3],index=>(steps[index]||[]).filter(key=>copies.has(key)),name).rows;
  assert.deepEqual(copyRows.map(row=>[row.name,row.count]),[['M3 Threaded Insert',2],['Clip',2],['Corner',2]]);
});

test('preparation context is inspected before its real structural introduction',()=>{
  const introductions=trackerIntroductions([
    {index:0,movers:[],step:{inspection:true},boundaries:[{visible:['body','rail','screw']}]},
    {index:1,movers:['screw'],boundaries:[{visible:['body','screw']}]},
    {index:2,movers:[],step:{inspection:true},boundaries:[{visible:['rail','body','screw']}]},
    {index:3,movers:['rail'],boundaries:[{visible:['body','screw','rail','bracket']}]},
  ],()=>true,new Set());
  assert.deepEqual([...introductions],[[1,['body']],[3,['bracket']]],'inspection is neither inventory nor its first structural appearance');
  const before=trackerAssembledBefore([0],index=>introductions.get(index)||[],()=>[]);
  assert.deepEqual([...before],[],'a preflight leaves no assembled inventory for the next stage');
  const built=trackerAssembledBefore([0,1,2,3],index=>[...(introductions.get(index)||[]),...(index===1?['screw']:index===3?['rail']:[])],()=>[]);
  assert.deepEqual([...built].sort(),['body','bracket','rail','screw'],'the later real assembly still accounts for every physical item once');
});

test('ordinary static introductions and moving work keep their first-appearance fold',()=>{
  const introductions=trackerIntroductions([
    {index:0,movers:['screw'],boundaries:[{visible:['base']},{visible:['base','rider','excluded','screw']}]},
    {index:1,movers:[],boundaries:[{visible:['base','screw','pin','rider','excluded']}]},
    {index:2,movers:[],boundaries:[{visible:['base','pin','screw']}]},
  ],key=>key!=='excluded',new Set(['rider']));
  assert.deepEqual([...introductions],[[0,['base']],[1,['pin']]],'the opening base and later revealed pin still count, movers, riders and excluded parts do not duplicate');
});

test('inspection is explicit and cannot suppress a moving installation',()=>{
  const work={index:0,movers:[],boundaries:[{visible:['heater','bracket']}]};
  assert.deepEqual([...trackerIntroductions([work],()=>true,new Set())],[[0,['heater','bracket']]],'unmarked stationary preparation still introduces its bench parts');
  assert.deepEqual([...trackerIntroductions([{...work,step:{inspection:true}}],()=>true,new Set())],[],'only explicit read-only inspection leaves the inventory untouched');
  assert.deepEqual([...trackerIntroductions([{...work,step:{inspection:true},movers:['bracket']}],()=>true,new Set())],[[0,['heater']]],'actual moving work keeps its receiver introduction even if mislabelled inspection');
  const scene=trackerIntroductions([{...work,step:{inspection:true,borrowed:true},movers:['bracket']},{...work,index:1}],()=>true,new Set());
  assert.deepEqual([...scene],[[1,['heater','bracket']]],'a move in a scene on the bench picks nothing up: the parts are introduced where the guide first takes them');
});

test('the first structural opening is retained after read-only inspections',()=>{
  const result=trackerIntroductions([
    {index:0,step:{inspection:true},movers:[],opening:{visible:['inspection-only']},boundaries:[{visible:['body']}]},
    {index:1,movers:['screw'],opening:{visible:['waiting']},boundaries:[{visible:['body','screw']}]},
    {index:2,movers:[],opening:{visible:['future']},boundaries:[{visible:['body','pin']}]},
  ],()=>true,new Set());
  assert.deepEqual([...result],[[1,['waiting','body']],[2,['pin']]],'the new prefix cannot steal the original first opening, and later openings remain context');
});

function appTrackerFunctions(names:ReadonlySet<string>):string{
  const parsed=ts.createSourceFile('app-tracker.ts',fs.readFileSync(new URL('../builder/app-tracker.ts',import.meta.url),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TS);
  return parsed.statements.filter(node=>ts.isFunctionDeclaration(node)&&node.name!==undefined&&names.has(node.name.text)).map(node=>node.getText(parsed)).join('\n');
}

// Execute the actual Builder adapter functions against the real hydrated timeline and involvement
// predicates. Only the picker is supplied by the fixture, so changing the adapter's step metadata
// or its mover fallback changes these assertions, rather than a second copy of that wiring.
async function builderTrackerFixture(first:Partial<TimelineStep>,moving=false){
  const {SEQUENCE_STATE,setSequence,nextSeqRev}=await import('./state-sequence.js');
  const {MODEL_STATE,setModel}=await import('./state-model.js');
  const {CURSOR_STATE,setCursor}=await import('./state-cursor.js');
  const {MATRIX_STATE,setMatrix}=await import('./state-matrix.js');
  const {inBuild,stepInvolved,stepMotionInvolved}=await import('./sequence.js');
  const {isNarrationDuplicateTarget}=await import('./stage-timeline.js');
  const previous={sequence:SEQUENCE_STATE.SEQ,registry:MODEL_STATE.registry,build:MODEL_STATE.BUILD,
    view:MODEL_STATE.VIEW_BUILD,variant:CURSOR_STATE.previewVariant,matrix:MATRIX_STATE.MAT};
  const sequence:TimelineSequence={timelineVersion:1,stageOrder:['inspect','build'],groups:[],roleGroup:{},
    steps:[{key:'check',stageId:'inspect',...first},{key:'assemble',stageId:'build'}],
    stageTimelines:{
      inspect:{version:1,id:'inspect',label:'Before you start',initial:{visible:['occ|body'],pose:{},rotation:{},rotationPivot:{}},segments:[
        {kind:'step',stepKey:'check',durationMs:500,visibility:{reveal:[],hide:[]},tracks:moving?[
          {id:'move',target:'occ|body',channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0]}
        ]:[],behaviors:{},focusEffective:[]}
      ]},
      build:{version:1,id:'build',label:'Assembly',initial:{visible:['occ|body','occ|pin'],pose:{},rotation:{},rotationPivot:{}},segments:[
        {kind:'step',stepKey:'assemble',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[]}
      ]}
    }};
  try{
    setModel('registry',new Map(['body','pin'].map(id=>['occ|'+id,{meshes:[],members:new Set([0]),geomId:id}])));
    setModel('BUILD',null);setModel('VIEW_BUILD',null);setCursor('previewVariant',0);setMatrix('MAT',null);
    setSequence('SEQ',hydrateTimelineRuntime(canonicalSequence(sequence)));nextSeqRev();
    const names=new Set(['trackerStepRawKeys','trackerLivePart','trackerIntroducedIndex']);
    const functions=appTrackerFunctions(names);
    assert.equal(functions.match(/function /g)?.length,names.size,'all production adapter functions are exercised');
    const api=runInNewContext(stripTypeScriptTypes(functions)+'\n({raw:trackerStepRawKeys,introductions:()=>trackerIntroducedIndex({introduced:null})})',{
      SEQUENCE_STATE,MODEL_STATE,CURSOR_STATE,stepMotionInvolved,stepInvolved,stepHasResolvedFaceHighlights,
      inBuild,isNarrationDuplicateTarget,timelineRecord,trackerIntroductions,smartObjectTargets,
      readerSurfaces:{buildMembers:()=>[0,1]}
    }) as {raw:(index:number)=>string[];introductions:()=>Map<number,string[]>};
    const step=at(must(SEQUENCE_STATE.SEQ,'the fixture sequence').steps,0);
    return {raw:[...api.raw(0)],introduced:Array.from(api.introductions(),([index,keys]):[number,string[]]=>[index,[...keys]]),involved:stepInvolved(step,0),
      highlighted:stepHasResolvedFaceHighlights(step,MODEL_STATE.BUILD)};
  }finally{
    setSequence('SEQ',previous.sequence);nextSeqRev();setModel('registry',previous.registry);
    setModel('BUILD',previous.build);setModel('VIEW_BUILD',previous.view);
    setCursor('previewVariant',previous.variant);setMatrix('MAT',previous.matrix);
  }
}

test('Builder tracker leaves a face-free first inspection for the later structural introduction',async()=>{
  const inspections:Partial<TimelineStep>[]=[{inspection:true},{inspection:true,scopedOperations:[{targets:['occ|body']}]}];
  for(const first of inspections){
    const result=await builderTrackerFixture(first);
    assert.deepEqual(result.involved,['occ|body'],'the native first-visible or operation-target context still exists for other consumers');
    assert.deepEqual(result.raw,[],'a marked inspection never lands context as a mover');
    assert.deepEqual(result.introduced,[[1,['occ|body','occ|pin']]],'the actual Builder adapter preserves its later structural introduction');
  }
});

test('Builder tracker passes explicit step intent and preserves material preparation and real motion',async()=>{
  const faceHighlights=[{target:'occ|body',geometry:'body',faces:[0]}];
  const preparation=await builderTrackerFixture({faceHighlights});
  assert.equal(preparation.highlighted,true,'the material preparation resolves a face highlight');
  assert.deepEqual(preparation.introduced,[[0,['occ|body']],[1,['occ|pin']]],'unmarked face work stays material preparation through the actual Builder wiring');
  const inspection=await builderTrackerFixture({inspection:true,faceHighlights});
  assert.deepEqual(inspection.introduced,[[1,['occ|body','occ|pin']]],'the actual step marker reaches the core fold');
  const moving=await builderTrackerFixture({inspection:true},true);
  assert.deepEqual(moving.raw,['occ|body'],'marking a step cannot hide its actual movement');
  assert.deepEqual(moving.introduced,[[1,['occ|pin']]],'an actual mover remains accounted for before the next structural step');
});

test('a magazine of identical hardware is one counted legend row, and a part between starts a new one', ()=>{
  const unit=(name: string, count=1, assembly=false)=>({name,count,keys:[name+count],assembly});
  // A base, then six square nuts loaded one after another into one slot.
  const rows=trackerLegendRows([unit('Upright'),...Array.from({length:6},()=>unit('M3 square nut'))]);
  assert.deepEqual(rows.map(row=>[row.name,row.count,row.units]),[['Upright',1,[0]],['M3 square nut',6,[1,2,3,4,5,6]]]);
  // Play order stays: a washer between two screws keeps three rows, and a counted label adds its count.
  assert.deepEqual(trackerLegendRows([unit('Screw',2),unit('Washer'),unit('Screw'),unit('Screw')]).map(row=>[row.name,row.count]),[['Screw',2],['Washer',1],['Screw',2]]);
  // Sub-assemblies never merge: each opens to its own contents.
  assert.equal(trackerLegendRows([unit('Tensioner',1,true),unit('Tensioner',1,true)]).length,2);
});

test('a copy the step also moves is its motion row once, and a still repeat keeps its own row', ()=>{
  const copy=(target: string, count='1x', name='Custom 24mm standoff')=>({count,name,keys:['tmpdup|'+target]});
  const moving=(targets: string[], name='Custom 24mm standoff')=>targets.map(target=>({name,count:1,keys:['tmpdup|'+target],assembly:false}));
  // The temporary guide slid into the tensioner: one copy row and one motion row for the same copy. One row stays.
  assert.deepEqual(trackerLegendCopies([copy('duplicate_4')],trackerLegendRows(moving(['duplicate_4']))),[]);
  // Two guides played one after another are one counted motion row (trackerLegendRows), which holds both copies.
  assert.deepEqual(trackerLegendCopies([copy('duplicate_4'),copy('duplicate_5')],trackerLegendRows(moving(['duplicate_4','duplicate_5']))),[]);
  // "Build the second tensioner" moves nothing: its copy row is the only row for the copy.
  const repeat=copy('duplicate_6','1x','Left tensioner');
  assert.deepEqual(trackerLegendCopies([repeat],[]),[repeat]);
  // A still copy beside a moving one keeps its row, and a motion row that would count the copy short leaves it.
  const corners=copy('corners','10x','Corner');
  assert.deepEqual(trackerLegendCopies([corners,copy('duplicate_4')],trackerLegendRows(moving(['duplicate_4']))),[corners]);
  assert.deepEqual(trackerLegendCopies([corners],trackerLegendRows(moving(['corners'],'Corner'))),[corners]);
});

test('a row standing for a different cart under the same label is a different row', ()=>{
  // Cart A, then cart B beside it, both labelled "Corner unit". The next step sets A aside and keeps B in sight.
  const steps: Record<number,string[]>={1:['cart|a'],2:['cart|b']};
  const name=()=>'Corner unit';
  const fold=(inSight: Set<string>)=>stageTrackerState([1,2,3],index=>(steps[index]||[]).filter(key=>inSight.has(key)),name,{units:[],landed:0}).rows;
  const bothShown=fold(new Set(['cart|a','cart|b'])), onlyA=fold(new Set(['cart|a'])), onlyB=fold(new Set(['cart|b']));
  assert.deepEqual(onlyA.map(row=>[row.name,row.count]),onlyB.map(row=>[row.name,row.count]),'they read alike');
  assert.equal(trackerRowsSame(onlyA,onlyB),false,'yet B replacing A repaints the row, so it opens to B');
  assert.equal(trackerRowsSame(onlyB,fold(new Set(['cart|b']))),true);
  assert.equal(trackerRowsSame(bothShown,onlyB),false);
});

test('a part is named by the outermost unit holding it', ()=>{
  // The door holds its straights and the hinge installed whole into it: all read as the door.
  const owners=trackerOutermostOwners([{id:'door',keys:['straight|a','straight|b','hinge|body','hinge|pin']},{id:'hinge',keys:['hinge|body','hinge|pin'],parent:'door'}]);
  assert.deepEqual([...owners].sort(),[['hinge|body','door'],['hinge|pin','door'],['straight|a','door'],['straight|b','door']]);
  const reversed=trackerOutermostOwners([{id:'hinge',keys:['hinge|body','hinge|pin'],parent:'door'},{id:'door',keys:['straight|a','straight|b','hinge|body','hinge|pin']}]);
  assert.deepEqual([...reversed].sort(),[...owners].sort());
  // A unit not yet installed keeps its own name.
  assert.equal(trackerOutermostOwners([{id:'door',keys:['straight|a']},{id:'hinge',keys:['hinge|body']}]).get('hinge|body'),'hinge');
  // Outermost by nesting, not size: a frame with no parts of its own (on a fixture) holds the child nested in it.
  const child={id:'child',keys:['body','pin'],parent:'frame'}, frame={id:'frame',keys:['body','pin'],parent:null};
  assert.deepEqual([...trackerOutermostOwners([child,frame])].sort(),[['body','frame'],['pin','frame']]);
  assert.deepEqual([...trackerOutermostOwners([frame,child])].sort(),[['body','frame'],['pin','frame']]);
});

test('a unit already put together is one row, with what arrives listed beside it', ()=>{
  // A door built on the bench: its straight, VHB, clips and inserts in earlier steps, then the hinge lesson.
  const steps: Record<number,string[]>={1:['straight|a'],2:['vhb|a'],3:['clip|a','clip|b'],4:['insert|a','insert|b','insert|c','insert|d'],5:['screw|a','screw|b']};
  const door=new Map(['straight|a','vhb|a','clip|a','clip|b','insert|a','insert|b','insert|c','insert|d'].map(key=>[key,'cart|door']));
  const names: Record<string,string>={straight:'Straight',vhb:'VHB strip',clip:'Clip',insert:'Insert',screw:'M3x16 SHCS',cart:'Left door'};
  const name=(key: string)=>names[at(key.split('|'),0)]||'';
  // The fold the Builder makes: a key a unit holds becomes that unit's row key, once.
  const fold=(index: number)=>[...new Set((steps[index]||[]).map(key=>door.get(key)??key))];
  const rows=stageTrackerState([1,2,3,4,5],fold,name,{units:[],landed:0}).rows;
  assert.deepEqual(rows.map(row=>[row.name,row.count]),[['Left door',1]],'the hinge lesson lists the door once, its screws land as the step plays');
  const after=stageTrackerState([1,2,3,4,5],fold,name).rows;
  assert.deepEqual(after.map(row=>[row.name,row.count]),[['M3x16 SHCS',2],['Left door',1]]);
});

test('a unit put together before a step that comes into sight whole is that unit, not its pieces', ()=>{
  // The door takes a split vertical a copy taught: its nut, halves and screw are first shown real here.
  const split={id:'split_door',keys:['nut|d','side_b|d','side_a|d','screw|d']};
  const whole=trackerAppearingUnits(['nut|d','side_b|d','side_a|d','screw|d'],[split,{id:'split_side',keys:['nut|s','side_b|s']}]);
  assert.deepEqual(whole.units.map(unit=>unit.id),['split_door']);
  assert.deepEqual(whole.rest,[]);
  // A part that starts a unit at this step: the unit held nothing before it, so the part stays a part.
  assert.deepEqual(trackerAppearingUnits(['side_b|s'],[{id:'split_side',keys:[]}]),{units:[],rest:['side_b|s']});
  // Only some of a unit in sight is no whole unit: its pieces stay pieces.
  assert.deepEqual(trackerAppearingUnits(['nut|d','side_b|d'],[split]),{units:[],rest:['nut|d','side_b|d']});
  // The larger unit wins, a key is in one unit only, units read in the order they come into sight, other parts stay.
  const inner={id:'inner',keys:['a','b']}, outer={id:'outer',keys:['a','b','c']}, later={id:'later',keys:['x']};
  const nested=trackerAppearingUnits(['x','a','b','c','loose'],[inner,later,outer]);
  assert.deepEqual(nested.units.map(unit=>unit.id),['later','outer']);
  assert.deepEqual(nested.rest,['loose']);
});

test('the landed rows\' tint lives inside the step that landed them', () => {
  const life=1600;
  const landed=trackerTintAfter(null,['M3x8 screw'],false,1000,life);
  assert.deepEqual(landed,{names:['M3x8 screw'],at:1000},'a forward arrival marks what it landed, from now');
  assert.equal(trackerTintAfter(landed,[],true,1500,life),landed,'a repaint inside the same step - a landing within it, the BOM arriving - keeps the tint and its start, so the fade resumes');
  assert.equal(trackerTintAfter(landed,[],true,2700,life),null,'until the fade has run out');
  assert.equal(trackerTintAfter(landed,[],false,1100,life),null,'a jump, Previous or another stage reads plainly, however soon after the arrival');
  assert.deepEqual(trackerTintAfter(landed,['Spacer'],false,1200,life),{names:['Spacer'],at:1200},'the next arrival replaces the last one');
});

// An assembled cart folds to one row only when it holds more than one kind of part. A cart of two
// identical spacers keeps both spacers counted, and a real subassembly still counts once.
test('an assembled cart of one part type never folds its copies into one',()=>{
  const fold=appTrackerFunctions(new Set(['trackerFoldKeys']));
  assert.match(fold,/^function trackerFoldKeys\(/,'the Builder adapter folds keys');
  const bom: Record<string,{unit:string;item:string}>={
    'occ|s1':{unit:'bom|s1',item:'spacer'},'occ|s2':{unit:'bom|s2',item:'spacer'},
    'occ|p':{unit:'bom|p',item:'plate'},'occ|w':{unit:'bom|w',item:'screw'}};
  const owners=new Map([['occ|s1','spacers'],['occ|s2','spacers'],['occ|p','sub'],['occ|w','sub']]);
  const api=runInNewContext(stripTypeScriptTypes(fold)+'\ntrackerFoldKeys',{
    trackerAssembled:()=>new Set(owners.keys()),trackerCartOwners:()=>owners,trackerCache:()=>null,
    trackerBomUnit:(key:string)=>bom[key]||null,trackerCartKey,trackerSplitKeys,Map,Set
  }) as (index:number,keys:readonly string[])=>string[];
  assert.deepEqual(api(0,['occ|s1','occ|s2']),['bom|s1','bom|s2'],'two identical spacers stay two');
  assert.deepEqual(api(0,['occ|p','occ|w']),[trackerCartKey('sub')],'a plate and its screw stay one subassembly');
});

test('a step that names an assembly of the guide does not make it a row, only a hand-made cart it names is one',()=>{
  const seq={steps:[{key:'s1'}],groups:[],carts:[{id:'unit_upright',label:'Upright',unit:true,history:[{step:'s1',add:['a']}]},{id:'kit',label:'Idler kit',history:[{step:'s1',add:['b']}]}]};
  const owners=runInNewContext(stripTypeScriptTypes(appTrackerFunctions(new Set(['trackerCartOwners'])))+'\ntrackerCartOwners',{
    trackerCache:()=>null,SEQUENCE_STATE:{SEQ:seq},timelineRec:()=>({segment:{sets:[{id:'unit_upright',name:'Upright'},{id:'kit',name:'Idler kit'}]}}),
    segmentSetMembers:()=>new Map([['unit_upright',['occ|a']],['kit',['occ|b']]]),cartIndex,isStableSetEntry,Map,String
  }) as (index:number)=>Map<string,string>;
  assert.deepEqual([...owners(0)],[['occ|b','kit']]);
});

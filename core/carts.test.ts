// Stable carts with history. A cart keeps one id
// for its whole life; its membership at a step is the fold of its events up to
// that step. Segment set entries without `members` refer to carts, and every
// resolver (segmentSetMembers, the visibility expander, the unit name) reads
// the cart AT THE REFERENCING STEP. A legacy doc and its stable-cart twin must
// compile to identical states.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at, must } from './checked.js';
import type { TimelineSequence } from './stage-timeline.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);

const { cartAtomsAt, cartCreatedAt, cartIndex, invalidateCarts, isStableSetEntry, setEntryAtoms, validateCarts }=await import('./carts.js');
const { canonicalSequence, hydrateTimelineRuntime, invalidateStageTimeline, makeVisibilityExpander, segmentSetMembers, timelineRecord, validateStageTimelineSequence }=await import('./stage-timeline.js');
const { stepSetUnitName }=await import('./playback-units.js');

const check=(ok:unknown,label:string)=>assert.ok(ok,label);
const clone=<T,>(o:T)=>JSON.parse(JSON.stringify(o)) as T;
// The fixture's one stage, and one of its carts, both of which every document here carries.
const segmentsOf=(doc:TimelineSequence)=>must(must(doc.stageTimelines,'stage timelines').st,'stage st').segments;
const cartOf=(doc:TimelineSequence,index:number)=>at(must(doc.carts,'carts'),index);

const seg=(stepKey:string,extra:Partial<import('./stage-timeline.js').TimelineSegment>={}): import('./stage-timeline.js').TimelineSegment=>({
  kind:'step',stepKey,durationMs:500,
  bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},
  visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[],...extra
});
const groups=[
  {id:'grp_bearing',name:'F695 Bearing',parent:null,members:['occ|b1','occ|b2']},
  {id:'grp_standoff',name:'Custom standoff',parent:null,members:['occ|s1']},
  {id:'grp_screw',name:'M3x8 FHCS',parent:null,members:['occ|f1']},
  {id:'grp_frame',name:'Frame',parent:null,members:['occ|fr1']}
];
const track=(id:string,target:string,set:string,setName:string): import('./stage-timeline.js').TimelineTrack=>({id,target,channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0],set,setName});

// The legacy doc: three step-local sets that are really one unit growing.
const legacy=(): import('./stage-timeline.js').TimelineSequence=>({
  timelineVersion:1,stageOrder:['st'],
  steps:[{key:'s1',stageId:'st'},{key:'s2',stageId:'st'},{key:'s3',stageId:'st'}],
  groups:clone(groups),roleGroup:{},
  stageTimelines:{st:{version:1,id:'st',label:'Stage',initial:{visible:['occ|fr1'],pose:{},rotation:{},rotationPivot:{}},segments:[
    seg('s1',{sets:[{id:'tset_s1',name:'Smooth bearing stack',members:['grp_bearing']}],
      bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['set|tset_s1'],hide:[]},tracks:[]},
      tracks:[track('t1','occ|b1','tset_s1','Smooth bearing stack'),track('t2','occ|b2','tset_s1','Smooth bearing stack')]}),
    seg('s2',{sets:[{id:'tset_s2',name:'Idler stack',members:['grp_bearing','grp_standoff']}],
      bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['set|tset_s2'],hide:[]},tracks:[]},
      tracks:[track('t3','occ|s1','tset_s2','Idler stack')]}),
    seg('s3',{sets:[{id:'tset_s3',name:'Idler stack',members:['grp_bearing','grp_standoff']},{id:'tset_s3f',name:'M3x8 FHCS',members:['grp_screw']}],
      bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['set|tset_s3f'],hide:[]},tracks:[]},
      tracks:[track('t4','occ|b1','tset_s3','Idler stack'),track('t5','occ|b2','tset_s3','Idler stack'),track('t6','occ|s1','tset_s3','Idler stack'),track('t7','occ|f1','tset_s3f','M3x8 FHCS')]})
  ]}}
});
// The stable twin: ONE cart with a history, referenced at every step.
const stable=()=>{
  const doc=legacy();
  doc.carts=[
    {id:'cart_idler_stack',label:'Idler stack',history:[{step:'s1',add:['grp_bearing']},{step:'s2',add:['grp_standoff']}]},
    {id:'cart_screw',history:[{step:'s3',add:['grp_screw']}]}
  ];
  const segs=segmentsOf(doc);
  at(segs,0).sets=[{id:'cart_idler_stack',name:'Smooth bearing stack'}];
  must(at(segs,0).bridgeBefore,'s1 bridge').visibility.reveal=['set|cart_idler_stack'];
  at(segs,0).tracks.forEach(t=>{ t.set='cart_idler_stack'; });
  at(segs,1).sets=[{id:'cart_idler_stack',name:'Idler stack'}];
  must(at(segs,1).bridgeBefore,'s2 bridge').visibility.reveal=['set|cart_idler_stack'];
  at(segs,1).tracks.forEach(t=>{ t.set='cart_idler_stack'; });
  at(segs,2).sets=[{id:'cart_idler_stack',name:'Idler stack'},{id:'cart_screw',name:'M3x8 FHCS'}];
  must(at(segs,2).bridgeBefore,'s3 bridge').visibility.reveal=['set|cart_screw'];
  at(segs,2).tracks.forEach(t=>{ if(t.set==='tset_s3') t.set='cart_idler_stack'; else t.set='cart_screw'; });
  return doc;
};

test('history fold', () => {
  // --- 1. history fold ---------------------------------------------------------
  const s=stable();
  check(JSON.stringify(cartAtomsAt(s,'cart_idler_stack','s1'))==='["grp_bearing"]','at s1 the cart holds the bearings only');
  check(JSON.stringify(cartAtomsAt(s,'cart_idler_stack','s2'))==='["grp_bearing","grp_standoff"]','at s2 the standoff has joined');
  check(JSON.stringify(cartAtomsAt(s,'cart_idler_stack','s3'))==='["grp_bearing","grp_standoff"]','s3 adds nothing');
  check(JSON.stringify(cartAtomsAt(s,'cart_idler_stack'))==='["grp_bearing","grp_standoff"]','no step = the whole life');
  check(cartAtomsAt(s,'cart_screw','s1').length===0,'a cart created later holds nothing earlier');
  check(cartCreatedAt(s,'cart_idler_stack')==='s1'&&cartCreatedAt(s,'cart_screw')==='s3','created-at is the first adding event');
  check(isStableSetEntry({id:'cart_x',name:'n'})&&!isStableSetEntry({id:'t',members:['grp_bearing']}),'a set entry without members is a cart reference');
  check(JSON.stringify(setEntryAtoms(s,{id:'cart_idler_stack',name:'x'},'s1'))==='["grp_bearing"]','setEntryAtoms reads the cart at the step');
  const removed=stable(); cartOf(removed,0).history.push({step:'s3',remove:['grp_bearing'],into:'cart_screw'}); must(at(cartOf(removed,1).history,0).add,'s3 add list').push('grp_bearing');
  check(JSON.stringify(cartAtomsAt(removed,'cart_idler_stack','s3'))==='["grp_standoff"]','a remove event takes atoms out at its step');
});

test('validation', () => {
  // --- 2. validation -----------------------------------------------------------
  check(validateCarts(stable()).length===0,'the stable twin validates');
  check(validateStageTimelineSequence(stable()).length===0,'the whole document validates with carts');
  const dup=stable(); must(dup.carts,'carts').push({id:'cart_screw',history:[{step:'s1',add:['grp_frame']}]});
  check(validateCarts(dup).some(m=>/duplicates cart/.test(m)),'duplicate cart ids are rejected');
  const badStep=stable(); at(cartOf(badStep,0).history,0).step='nope';
  check(validateCarts(badStep).some(m=>/must identify a step/.test(m)),'an event at an unknown step is rejected');
  const badAtom=stable(); at(cartOf(badAtom,0).history,0).add=['grp_missing'];
  check(validateCarts(badAtom).some(m=>/unknown atom/.test(m)),'an unknown atom is rejected');
  const carrying=stable(); Object.assign(at(cartOf(carrying,0).history,0),{carry:['Left corner']});
  check(validateCarts(carrying).some(m=>/history\[0\]\.carry is no longer supported: list the atoms/.test(m)),'a cart lists its atoms, station names are refused');
  const empty=stable(); at(segmentsOf(empty),0).sets=[{id:'cart_screw',name:'too early'}];
  check(validateCarts(empty).some(m=>/holds nothing at step s1/.test(m)),'a cart referenced before it holds anything is rejected');
  const orphan=stable(); at(segmentsOf(orphan),0).sets=[{id:'cart_ghost',name:'x'}];
  check(validateCarts(orphan).some(m=>/names no cart/.test(m)),'a member-less entry must name a cart');
  const outOfOrder=stable(); cartOf(outOfOrder,0).history=[{step:'s2',add:['grp_standoff']},{step:'s1',add:['grp_bearing']}];
  check(validateCarts(outOfOrder).some(m=>/out of step order/.test(m)),'history must follow step order');
});

test('step-aware resolution', () => {
  // --- 3. step-aware resolution ----------------------------------------------------
  const hydrated=hydrateTimelineRuntime(canonicalSequence(stable()));
  const segs=segmentsOf(hydrated);
  check(JSON.stringify(segmentSetMembers(at(segs,0),hydrated).get('cart_idler_stack'))==='["occ|b1","occ|b2"]','segmentSetMembers folds the cart to step 1');
  check(JSON.stringify(segmentSetMembers(at(segs,1),hydrated).get('cart_idler_stack'))==='["occ|b1","occ|b2","occ|s1"]','and to step 2');
  const expand=makeVisibilityExpander(hydrated);
  check(JSON.stringify(expand('set|cart_idler_stack','s1'))==='["occ|b1","occ|b2"]','a set token expands at the referencing step');
  check(JSON.stringify(expand('set|cart_idler_stack'))==='["occ|b1","occ|b2","occ|s1"]','without a step it expands to the whole life');
  check(JSON.stringify(expand('set|cart_screw','s1'))==='[]','a cart not yet created expands to nothing at an earlier step');
});

test('identity and callouts: legacy doc and stable twin compile to the same states, callouts read the cart at the step', () => {
  // --- 4. identity: legacy doc and stable twin compile to the same states ----------
  const L=hydrateTimelineRuntime(canonicalSequence(legacy())), S2=hydrateTimelineRuntime(canonicalSequence(stable()));
  const states=(doc:TimelineSequence)=>[0,1,2].map(i=>{ const r=must(timelineRecord(doc,i),'timeline record '+i); return {bs:[...r.bridgeStart.visible].sort(),bf:[...r.bridgeFinish.visible].sort(),st:[...r.start.visible].sort(),fi:[...r.finish.visible].sort(),pose:r.finish.pose}; });
  check(JSON.stringify(states(L))===JSON.stringify(states(S2)),'legacy sets and stable carts compile to identical visibility and pose states');
  const r1=must(timelineRecord(S2,0),'timeline record 0'), r2=must(timelineRecord(S2,1),'timeline record 1');
  check(r1.bridgeFinish.visible.includes('occ|b1')&&!r1.bridgeFinish.visible.includes('occ|s1'),'the step-1 reveal of the cart does not carry the standoff added at step 2');
  check(r2.bridgeFinish.visible.includes('occ|s1'),'the step-2 reveal brings the standoff');

  // --- 5. callouts read the cart at the step -----------------------------------------
  const partName=(key:string)=>key==='occ|s1'?'Custom standoff':key==='occ|f1'?'M3x8 FHCS':'F695 Bearing';
  check(stepSetUnitName(S2,1,['occ|b1','occ|s1'],partName)==='Idler stack','a mixed unit reads as the cart entry label of that step');
  check(stepSetUnitName(S2,0,['occ|b1','occ|b2'],partName)==='2x F695 Bearing','a homogeneous unit still reads as a multiplier');
});

test('structural edits invalidate warmed cart caches', () => {
  // Warm caches before structural edits, as selector resolution does in the API.
  const retired=stable();
  cartAtomsAt(retired,'cart_screw','s3');
  must(retired.carts,'carts').pop();
  invalidateStageTimeline(retired);
  check(cartAtomsAt(retired,'cart_screw','s3').length===0,'retiring a cart cannot retain its indexed history');
  const replaced=stable();
  cartAtomsAt(replaced,'cart_idler_stack','s2');
  must(replaced.carts,'carts')[0]={id:'cart_idler_stack',history:[{step:'s1',add:['grp_screw']}]};
  invalidateStageTimeline(replaced);
  check(JSON.stringify(cartAtomsAt(replaced,'cart_idler_stack','s2'))==='["grp_screw"]','replacing a cart reads the replacement after invalidation');
  const reordered=stable();
  cartAtomsAt(reordered,'cart_idler_stack','s3');
  reordered.steps.unshift(must(reordered.steps.pop(),'last step'));
  invalidateStageTimeline(reordered);
  check(cartAtomsAt(reordered,'cart_idler_stack','s3').length===0,'moving a step before cart creation cannot expose its future membership');
  const deletedStep=stable();
  validateCarts(deletedStep);
  deletedStep.steps.shift();
  invalidateStageTimeline(deletedStep);
  check(validateCarts(deletedStep).some(message=>message.includes('history[0].step must identify a step')),'deleting a step exposes dangling history even after validation warmed the step index');
});

// Carts nest. The screw cart joins the idler
// stack at s3 by reference and stays alive inside it: what it holds is part of
// the stack from then on, it keeps its own history, and it can be released.
test('nested carts', async () => {
  const { cartOwnAtomsAt, cartParentAt }=await import('./carts.js');
  const nested=()=>{
    const doc=stable();
    must(doc.carts,'carts').push({id:'cart_frame',label:'Frame',history:[{step:'s1',add:['grp_frame']},{step:'s2',nest:['cart_idler_stack']}]});
    cartOf(doc,0).history.push({step:'s3',nest:['cart_screw']});
    return doc;
  };
  const d=nested();
  check(JSON.stringify(cartOwnAtomsAt(d,'cart_idler_stack','s3'))==='["grp_bearing","grp_standoff"]','own atoms stay the stack\'s own');
  check(JSON.stringify(cartAtomsAt(d,'cart_idler_stack','s3'))==='["grp_bearing","grp_standoff","grp_screw"]','the nested screw cart is part of the stack at s3');
  check(JSON.stringify(cartAtomsAt(d,'cart_idler_stack','s2'))==='["grp_bearing","grp_standoff"]','not before it is nested');
  check(JSON.stringify(cartAtomsAt(d,'cart_frame','s1'))==='["grp_frame"]','the frame holds only itself before the stack joins');
  check(JSON.stringify(cartAtomsAt(d,'cart_frame','s3'))==='["grp_frame","grp_bearing","grp_standoff","grp_screw"]','nesting goes all the way down');
  check(cartParentAt(d,'cart_screw','s3')==='cart_idler_stack'&&cartParentAt(d,'cart_idler_stack','s3')==='cart_frame'&&cartParentAt(d,'cart_frame','s3')===null,'one parent each');
  check(validateCarts(d).length===0,'a valid nesting: '+validateCarts(d).join('; '));
  // A set entry naming the frame reads the whole tree at the step, and a scene calls the frame back by set|.
  check(JSON.stringify(setEntryAtoms(d,{id:'cart_frame',name:'Frame'},'s3'))==='["grp_frame","grp_bearing","grp_standoff","grp_screw"]','set entries read nested membership');
  const expand=makeVisibilityExpander(d);
  check(JSON.stringify(expand('set|cart_frame','s3').sort())==='["occ|b1","occ|b2","occ|f1","occ|fr1","occ|s1"]','a cart no step names is called back by set| with its nested parts');
  // Release takes the screw cart back out; the stack keeps its own atoms.
  const r=nested(); must(r.carts,'carts')[2]?.history.push({step:'s3',release:['cart_idler_stack']});
  check(JSON.stringify(cartAtomsAt(r,'cart_frame','s3'))==='["grp_frame"]','a released cart leaves the frame');
  check(cartParentAt(r,'cart_idler_stack','s3')===null&&cartParentAt(r,'cart_idler_stack','s2')==='cart_frame','the stack was in the frame until s3');
  // Moving: nesting the screw cart into the frame takes it out of the stack.
  const moved=nested(); must(moved.carts,'carts')[2]?.history.push({step:'s3',nest:['cart_screw']});
  check(cartParentAt(moved,'cart_screw','s3')==='cart_frame','nesting elsewhere moves the cart (later cart in document order wins at one step)');
  // Invalid: a cycle, a release of a cart that is not inside, an unknown cart.
  const cycle=nested(); cartOf(cycle,0).history.push({step:'s3',nest:['cart_frame']});
  check(validateCarts(cycle).some(e=>e.includes('would put a cart inside itself')),'a cycle is refused');
  const stray=nested(); cartOf(stray,1).history.push({step:'s3',release:['cart_frame']});
  check(validateCarts(stray).some(e=>e.includes('releases cart cart_frame')),'a release of a cart that is not inside is refused');
  const unknown=nested(); cartOf(unknown,0).history.push({step:'s3',nest:['cart_missing']});
  check(validateCarts(unknown).some(e=>e.includes('nests unknown cart cart_missing')),'an unknown cart is refused');
  // A document without nesting folds exactly as before.
  const plain=stable();
  check(JSON.stringify(cartAtomsAt(plain,'cart_idler_stack','s3'))==='["grp_bearing","grp_standoff"]','no nesting, no change');
});

test('a cart registered after the visibility expander was built is still called back',()=>{
  // Registration rebuilds the cart index (invalidateCarts), so an expander
  // cached before the cart existed must not keep answering set| with [].
  const seq={steps:[{key:'s'}],groups:['a','b','c'].map(x=>({id:'grp_'+x,members:['occ|'+x]})),carts:[] as {id:string;history:{step:string;add:string[]}[]}[],stageTimelines:{}} as unknown as TimelineSequence;
  const carts=(seq as unknown as {carts:{id:string;history:{step:string;add:string[]}[]}[]}).carts;
  const register=(id:string,atom:string)=>{
    const index=cartIndex(seq);
    const cart={id,history:[{step:'s',add:[atom]}]};
    carts.push(cart); index.set(id,cart); invalidateCarts(seq); cartAtomsAt(seq,id,'s');
  };
  register('cart_a','grp_a');
  check(JSON.stringify(makeVisibilityExpander(seq)('set|cart_a','s'))==='["occ|a"]','the first cart expands');
  register('cart_b','grp_b'); register('cart_c','grp_c');
  check(JSON.stringify(makeVisibilityExpander(seq)('set|cart_c','s'))==='["occ|c"]','a cart registered later expands too');
  check(JSON.stringify(makeVisibilityExpander(seq)('set|cart_a','s'))==='["occ|a"]','earlier carts still expand');
});

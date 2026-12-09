// Permanent functional atoms (grouping cutover). The durable layer is
// seq.groups[].members: fine-grained, OVERLAPPING, configuration-aware. There
// is no authoritative hierarchy - `parent` is a browsing aid and a composite
// handle, never the resolver of membership. Selection sets compose WHOLE atoms
// (the LOCKED LAW that kills the stale-copy bug class), linked transforms carry
// a human name, and subtractive centering is the sole camera-framing authority.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);

const { groupMemberIndex, makeVisibilityExpander, segmentSetMembers, validateStageTimelineSequence }=await import('./stage-timeline.js');
const { stepSetUnitName }=await import('./playback-units.js');
const { setSequence }=await import('./state-sequence.js');
const { MODEL_STATE, setModel }=await import('./state-model.js');
const { groupsOf, descendantParts }=await import('./instance.js');
const { resolvedFocusSet }=await import('./view-link.js');
const { at, must }=await import('./checked.js');

const check=(ok: unknown,label: string)=>assert.ok(ok,label);

const seg=(stepKey: string,extra: Partial<import('./stage-timeline.js').TimelineSegment>={}): import('./stage-timeline.js').TimelineSegment=>({
  kind:'step',stepKey,durationMs:500,
  bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},
  visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[],...extra
});

// grp_live_shaft and grp_idler_trio are two atoms; occ|shaft belongs to BOTH
// the shaft atom and the belt-plane atom, which is the overlap the old
// single-valued roleGroup could not express.
const doc=(): import('./stage-timeline.js').TimelineSequence=>({
  timelineVersion:1,
  stageOrder:['st'],
  steps:[{key:'s1',stageId:'st'},{key:'s2',stageId:'st'}],
  groups:[
    {id:'grp_live_shaft',name:'Live shaft',members:['occ|shaft','occ|shaft_nut']},
    {id:'grp_idler_trio',name:'Idler trio',members:['occ|idler_a','occ|idler_b','occ|idler_c']},
    {id:'grp_belt_plane',name:'Belt plane',members:['occ|shaft','occ|idler_a']},
    {id:'grp_printer_context',name:'Printer context',cfgExclude:true,members:['occ|bench','occ|frame']}
  ],
  roleGroup:{},
  xforms:{xf_stack:'Configured pulley stack'},
  stageTimelines:{st:{version:1,id:'st',label:'Stage',initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},segments:[
    seg('s1',{
      // A selection set composing two whole atoms - the cross-family
      // composition the prototype stage is built from.
      sets:[{id:'tset_stack',name:'Prepared pulley stack',members:['grp_live_shaft','grp_idler_trio']}],
      tracks:[
        {id:'t1',target:'occ|shaft',channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0],set:'tset_stack',setName:'Prepared pulley stack',xf:'xf_stack'},
        {id:'t2',target:'occ|idler_a',channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0],set:'tset_stack',setName:'Prepared pulley stack',xf:'xf_stack'}
      ],
      bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['set|tset_stack'],hide:[]},tracks:[]}
    }),
    seg('s2',{ bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['grp_printer_context'],hide:[]},tracks:[]} })
  ]}}
});

let seq: import('./stage-timeline.js').TimelineSequence;
// The one stage every document here has.
const stageOf=(sequence: import('./stage-timeline.js').TimelineSequence)=>must(must(sequence.stageTimelines,'the stage timelines')['st'],'stage st');

test('overlapping membership resolution', () => {
  // --- 1. overlapping membership resolution -----------------------------------
  seq=doc();
  const atoms=groupMemberIndex(seq);
  check(JSON.stringify(atoms.get('grp_live_shaft'))===JSON.stringify(['occ|shaft','occ|shaft_nut']),'an atom answers its own membership');
  check((atoms.get('grp_belt_plane')||[]).includes('occ|shaft')&&(atoms.get('grp_live_shaft')||[]).includes('occ|shaft'),'one occurrence belongs to several atoms at once (membership is many-to-many)');

  setSequence('SEQ', seq); setSequence('seqRev', 1); setModel('registry', new Map([['occ|shaft',{meshes:[]}],['occ|shaft_nut',{meshes:[]}],['occ|idler_a',{meshes:[]}],['occ|idler_b',{meshes:[]}],['occ|idler_c',{meshes:[]}],['occ|bench',{meshes:[]}],['occ|frame',{meshes:[]}]]));
  // Deliberately absent, which the state type does not allow: instance.ts reads the slot index defensively.
  Reflect.set(MODEL_STATE,'OCCURRENCE_SLOTS',null);
  const shaftGroups=groupsOf('occ|shaft');
  check(shaftGroups.includes('grp_live_shaft')&&shaftGroups.includes('grp_belt_plane'),'groupsOf returns EVERY atom an occurrence belongs to, not one home chain');
  check(descendantParts('grp_belt_plane').sort().join(',')==='occ|idler_a,occ|shaft','descendantParts inverts the many-to-many membership');
});

test('selection sets compose whole atoms, resolved live', () => {
  // --- 2. selection sets compose whole atoms, resolved LIVE -------------------
  const members=segmentSetMembers(at(stageOf(seq).segments,0),seq).get('tset_stack');
  check(JSON.stringify([...must(members,'the tset_stack members')].sort())===JSON.stringify(['occ|idler_a','occ|idler_b','occ|idler_c','occ|shaft','occ|shaft_nut']),'a selection set expands to the union of the whole atoms it composes');
  const corrected=doc();
  at(corrected.groups,0).members=['occ|shaft','occ|shaft_nut','occ|shaft_shim'];
  check(must(segmentSetMembers(at(stageOf(corrected).segments,0),corrected).get('tset_stack'),'the corrected tset_stack members').includes('occ|shaft_shim'),'correcting an atom propagates to every selection set that composes it (live reference resolution)');
  check(makeVisibilityExpander(corrected)('set|tset_stack').includes('occ|shaft_shim'),'the visibility expander sees the corrected atom too');
  check(makeVisibilityExpander(seq)('grp_printer_context').sort().join(',')==='occ|bench,occ|frame','a bare atom id is a legal visibility target and expands to its members');
});

test('the whole-atom locked law', () => {
  // --- 3. the whole-atom LOCKED LAW ------------------------------------------
  check(validateStageTimelineSequence(doc()).length===0,'a whole-atom selection set validates clean');
  const mixed=doc();
  at(must(at(stageOf(mixed).segments,0).sets,'the segment sets'),0).members=['grp_live_shaft','occ|idler_a'];
  check(validateStageTimelineSequence(mixed).some(m=>/whole atoms only/.test(m)),'mixing an atom with a loose occurrence is rejected: split the atom instead of listing part of it');
  const nested=doc();
  at(nested.groups,0).members=['grp_idler_trio'];
  check(validateStageTimelineSequence(nested).some(m=>/not other atoms/.test(m)),'an atom lists occurrences, never other atoms (composites nest through parent)');
  const badXf=doc();
  badXf.xforms={xf_stack:'  '};
  check(validateStageTimelineSequence(badXf).some(m=>/non-empty name/.test(m)),'a named linked transform must carry a real name');
});

test('builder callouts are the owning set authored name', () => {
  // --- 4. builder callouts are the owning set's authored name -----------------
  // (Linked-transform names are inspect-surface identity only and never name a
  // builder callout.)
  const partName=(key: string)=>key==='occ|shaft'?'Live shaft':'Idler bearing';
  check(stepSetUnitName(seq,0,['occ|shaft','occ|idler_a'],partName)==='Prepared pulley stack','a mixed unit reads as its owning set name even when its xf is named');
  const unnamed=doc(); delete unnamed.xforms;
  check(stepSetUnitName(unnamed,0,['occ|shaft','occ|idler_a'],partName)==='Prepared pulley stack','without an xf name the unit reads as its owning set name');
  check(stepSetUnitName(seq,0,['occ|idler_a','occ|idler_b'],()=>'Idler bearing')==='2x Idler bearing','a homogeneous unit still reads as a part-type multiplier, count first as the manuals write it');
  // A unit spanning two sets (the idler-only set listed first, the stack set
  // holding everything) reads as the smallest set that holds every part of the
  // unit, not as a bare part list.
  const spanning=doc(); must(at(stageOf(spanning).segments,0).sets,'the segment sets').unshift({id:'tset_idlers',name:'Idler bearings',members:['grp_idler_trio']});
  check(stepSetUnitName(spanning,0,['occ|shaft','occ|idler_a'],partName)==='Prepared pulley stack','a unit spanning two sets reads as the smallest set covering all its parts');
  check(stepSetUnitName(spanning,0,['occ|idler_a','occ|idler_b'],()=>'Idler bearing')==='2x Idler bearing','the homogeneous multiplier still wins over any covering set');
});

test('framing comes only from the step-level focus', () => {
  // --- 5. framing comes ONLY from the step-level focus ------------------------
  // (Carried over to focus as well: cfgExclude is
  // Configure-view visibility and must never silently reshape the camera; the
  // Sets panel exposes the state that controls framing.)
  const silent=resolvedFocusSet(seq,0,1);
  check(!silent.size,'a cfgExclude atom does NOT seed the camera focus set');
  at(seq.steps,0).focus=['grp_live_shaft'];
  const focused=resolvedFocusSet(seq,0,2);
  check(focused.has('grp_live_shaft'),'a step-level focus naming an atom frames it');
  check(!focused.has('grp_printer_context'),'an unnamed atom is not in focus');
  // inFocus asks groupsOf, so naming the live-shaft atom frames every member of
  // it - and only those - in the framing samples.
  const inStack=groupsOf('occ|shaft').some(id=>focused.has(id));
  const inContext=groupsOf('occ|bench').some(id=>focused.has(id));
  check(inStack&&!inContext,'focus reaches an occurrence through ANY atom it belongs to, and leaves the context out of frame');
});

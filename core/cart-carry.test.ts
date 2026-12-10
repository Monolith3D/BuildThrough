// Carrier carts: a cart event may `carry`
// stations, and at that step the cart also holds every atom lying wholly in
// those stations that was installed before it. The expectations live in
// core/cart-carry.fixture.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { must } from './checked.js';
import type { CartEvent } from './carts.js';
import type { MatrixDocument } from './matrix-document.js';
import type { TimelineSequence } from './stage-timeline.js';

// The keys of cart-carry.fixture.json this file reads. Atom lists are keyed cart, then step.
type AtomsByCartStep=Record<string,Record<string,string[]>>;
interface CartCarryFixture {
  manifest:Record<string,{parts:{occId:string}[]}>;
  sequence:{seq:TimelineSequence};
  expect:{
    stations:Record<string,string|null>; rows:Record<string,unknown>;
    withoutStations:AtomsByCartStep; members:AtomsByCartStep; carried:AtomsByCartStep;
    invalidEvents:{event:CartEvent;message:string}[];
    carrierTracks:Record<string,string[]>; carrierTrackShape:{id:string};
  };
  builds:{
    manifest:unknown; matrix:MatrixDocument; sequence:{seq:TimelineSequence};
    expect:{buildCount:number;occurrenceBuilds:Record<string,string[]>;withTree:Record<string,string[]>;withoutTree:Record<string,string[]>};
  };
}

globalThis.location=(({search:'',pathname:'/studio.html'} as unknown) as Location);

const carts=await import('./carts.js');
const { cartAtomsAt, cartCarriedAtomsAt, cartStationResolverFromManifest, setCartStationResolver, validateCarts, stationOfContainer, cartBuildModelFromMatrix, setCartBuildModel, setCartMatrixSource }=carts;
const lanes=await import('./build-lanes.js');
const { matrixBuildConfigs }=lanes;
const { canonicalSequence, carrierTracks, timelineBoundary, timelineRecord, timelineRecordTracks, sampleTimelineState, validateStageTimelineSequence }=await import('./stage-timeline.js');

const check=(ok:unknown,label:string)=>assert.ok(ok,label);
const same=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const clone=<T,>(o:T)=>JSON.parse(JSON.stringify(o)) as T;
const fixture=JSON.parse(readFileSync(new URL('./cart-carry.fixture.json',import.meta.url),'utf8')) as CartCarryFixture;
const expect=fixture.expect;

// ---- stations and rows off the manifest
const resolver=cartStationResolverFromManifest(fixture.manifest);
let seq: import('./stage-timeline.js').TimelineSequence;
test('stations and rows off the manifest', () => {
  Object.entries(expect.stations).forEach(([occ,station])=>check(resolver(occ)===station,'station of '+occ+' is '+station+' (got '+resolver(occ)+')'));
  Object.entries(expect.rows).forEach(([occ,row])=>check(resolver.row&&resolver.row(occ)===row,'row of '+occ+' is '+JSON.stringify(row)));
  check(stationOfContainer('Front right corner:12')==='Front right corner','the :N suffix goes');
  check(stationOfContainer('Hinge: left')==='Hinge: left','a colon that is not a count stays');
});

// ---- no resolver: a carry event holds nothing
test('no resolver: a carry event holds nothing', () => {
  setCartStationResolver(null);
  seq=clone(fixture.sequence.seq);
  Object.entries(expect.withoutStations).forEach(([cart,steps])=>Object.entries(steps).forEach(([step,atoms])=>{
    check(same(cartAtomsAt(seq,cart,step),atoms),'without stations '+cart+'@'+step+' holds only its explicit atoms');
  }));
  check(validateStageTimelineSequence(seq).some(error=>error.includes('cart c_later holds nothing at step s5')),'and the Builder refuses a carrier-only cart it cannot resolve');
});

// ---- with the resolver: membership, carried atoms
test('with the resolver: membership, carried atoms', () => {
  setCartStationResolver(resolver);
  seq=clone(fixture.sequence.seq);
  Object.entries(expect.members).forEach(([cart,steps])=>Object.entries(steps).forEach(([step,atoms])=>{
    const got=cartAtomsAt(seq,cart,step);
    check(same(got,atoms),cart+'@'+step+' = '+JSON.stringify(atoms)+' (got '+JSON.stringify(got)+')');
  }));
  Object.entries(expect.carried).forEach(([cart,steps])=>Object.entries(steps).forEach(([step,atoms])=>{
    const got=cartCarriedAtomsAt(seq,cart,step);
    check(same(got,atoms),cart+'@'+step+' carries '+JSON.stringify(atoms)+' (got '+JSON.stringify(got)+')');
  }));
  check(same(validateStageTimelineSequence(seq),[]),'the fixture validates: '+JSON.stringify(validateStageTimelineSequence(seq).slice(0,3)));
});

// ---- validation messages (the Python port uses the same words)
test('validation messages', () => {
  expect.invalidEvents.forEach(({event,message})=>{
    const bad=clone(fixture.sequence.seq); bad.carts=[{id:'c_bad',history:[event]}];
    const errors=validateCarts(bad);
    check(errors.includes(message),'refuses '+JSON.stringify(event)+' with "'+message+'" (got '+JSON.stringify(errors.slice(0,3))+')');
  });
});

// ---- compiled carrier motion
test('compiled carrier motion', () => {
  const segmentOf=(key:string)=>Object.values(must(seq.stageTimelines,'stage timelines')).flatMap(stage=>stage.segments).find(segment=>segment.stepKey===key);
  Object.entries(expect.carrierTracks).forEach(([where,ids])=>{
    const [step,phase]=where.split(':');
    const got=carrierTracks(seq,must(segmentOf(must(step,'step of '+where)),'segment '+where),must(phase,'phase of '+where) as 'step'|'bridge').map(track=>track.id);
    check(same(got,ids),'carrier tracks at '+where+' = '+JSON.stringify(ids)+' (got '+JSON.stringify(got)+')');
  });
  const shape=carrierTracks(seq,must(segmentOf('s3'),'segment s3'),'step').find(track=>track.id===expect.carrierTrackShape.id);
  check(same(shape,expect.carrierTrackShape),'a carrier track copies the blanket move and nothing else: '+JSON.stringify(shape));

  const canonical=canonicalSequence(clone(fixture.sequence.seq));
  const index=(key:string)=>canonical.steps.findIndex(step=>step.key===key);
  const s3=index('s3');
  check(same(timelineBoundary(canonical,s3,'bridge-start').pose['occ|o2'],[-50,0,0]),'the carried SLM body waits at the blanket source from the stage start, like the Milled one');
  check(same(timelineBoundary(canonical,s3,'start').pose['occ|o2'],[-50,0,0]),'and starts the step there');
  check(same(timelineBoundary(canonical,s3,'finish').pose['occ|o2'],[0,0,0]),'and lands with its cart');
  check(same(sampleTimelineState(canonical,s3,250).pose['occ|o8'],[-25,0,0]),'halfway through it is halfway, like every other member');
  check(timelineBoundary(canonical,s3,'finish').visible.includes('occ|o8'),'the bridge reveal of the cart shows it');
  check(timelineRecordTracks(timelineRecord(canonical,s3)).length===6,'playback reads 3 authored + 3 carrier tracks');
  check(must(timelineRecord(canonical,s3),'s3 timeline record').segment.tracks.length===3,'and the segment itself still holds only the 3 authored ones');
  check(!JSON.stringify(canonical).includes('carry|c_side'),'no carrier track reaches the document');
  const s6=index('s6');
  const finish6=timelineBoundary(canonical,s6,'finish').visible;
  check(finish6.includes('occ|o2')&&!finish6.includes('occ|o7'),'a remove after a carry takes the atom out of the hide, and a late install rides the later carrier into it');
});

// ---- the resolver is swapped: derived membership follows it
test('the resolver is swapped: derived membership follows it', () => {
  setCartStationResolver(cartStationResolverFromManifest({fixture:{parts:must(fixture.manifest['fixture:1'],'fixture:1 manifest entry').parts.filter(part=>part.occId!=='o8')}}));
  check(!cartAtomsAt(seq,'c_side','s3').includes('a_rear'),'an occurrence the manifest no longer has keeps its atom out');
  setCartStationResolver(null);
});

// ---- per-build "installed before": a
// carrier judges installs build by build, over the logical builds of the
// decision tree (fixture.builds.about says who is who).
test('per-build installed before', () => {
  const builds=fixture.builds, perBuild=builds.expect;
  const carriedAt=(sequence:TimelineSequence,where:string)=>{ const [cart,step]=where.split('@'); return cartCarriedAtomsAt(sequence,must(cart,'cart of '+where),step); };
  setCartStationResolver(cartStationResolverFromManifest(builds.manifest));
  const model=cartBuildModelFromMatrix(builds.matrix);
  check(!!model&&model.count===perBuild.buildCount,'the tree has '+perBuild.buildCount+' logical builds');
  const typeOf=matrixBuildConfigs(builds.matrix).map(config=>config.type);
  Object.entries(perBuild.occurrenceBuilds).forEach(([occurrence,want])=>{
    const bits=model?model.occurrence('occ|'+occurrence):new Uint32Array(1);
    const got=typeOf.filter((_type,index)=>((bits[index>>>5]||0)&(1<<(index&31)))!==0);
    check(same(got,want),occurrence+' is in '+JSON.stringify(want)+' (got '+JSON.stringify(got)+')');
  });
  setCartBuildModel(model);
  let built=clone(builds.sequence.seq);
  Object.entries(perBuild.withTree).forEach(([where,atoms])=>check(same(carriedAt(built,where),atoms),'with the tree '+where+' carries '+JSON.stringify(atoms)+' (got '+JSON.stringify(carriedAt(built,where))+')'));
  check(same(validateStageTimelineSequence(built),[]),'the builds fixture validates: '+JSON.stringify(validateStageTimelineSequence(built).slice(0,3)));
  setCartBuildModel(null);
  built=clone(builds.sequence.seq);
  Object.entries(perBuild.withoutTree).forEach(([where,atoms])=>check(same(carriedAt(built,where),atoms),'without a tree '+where+' carries '+JSON.stringify(atoms)+' (got '+JSON.stringify(carriedAt(built,where))+')'));
  // The Builder names its live tree instead (core/build-resolve.ts); a new tree object re-derives.
  let liveTree:MatrixDocument|null=null;
  setCartMatrixSource(()=>liveTree);
  built=clone(builds.sequence.seq);
  check(same(carriedAt(built,'c_side@s3'),perBuild.withoutTree['c_side@s3']),'before the live tree arrives there is one build');
  liveTree=clone(builds.matrix);
  Object.entries(perBuild.withTree).forEach(([where,atoms])=>check(same(carriedAt(built,where),atoms),'once the live tree arrives '+where+' carries '+JSON.stringify(atoms)));
  setCartMatrixSource(null);
  setCartStationResolver(null);
});

// ---- build-scoped installs: a track scoped to some builds
// (`occ|<id>#build:...`, core/util.ts filterBuildScopedTargets) plays its step
// only in the builds its scope matches, so an install there is "installed
// before" only in those builds, never in every build that has the occurrence.
const SCOPE_TREE={axes:[{id:'material',values:[{code:'P'},{code:'S'}]},{id:'type',values:[{code:'FL'},{code:'FI'}]}],rows:[]} as unknown as MatrixDocument;
const SCOPE_MANIFEST={station:{parts:[{occId:'p0',rel:['Station:1','Base:1']},{occId:'p1',rel:['Station:1','Part:1']}]}};
function scopedInstallSeq(installTarget:string,carrierTarget:string):TimelineSequence{
  const segment=(stepKey:string,target:string,set:string)=>({kind:'step',stepKey,durationMs:500,
    bridgeBefore:{kind:'bridge',durationMs:0,visibility:{reveal:[],hide:[]},tracks:[]},visibility:{reveal:[],hide:[]},
    tracks:[{id:'t_'+stepKey,target,channel:'translation',startMs:0,durationMs:500,from:[0,0,-30],to:[0,0,0]}],
    behaviors:{},focusEffective:[],sets:[{id:set,name:set}]});
  const stage=(id:string,segments:unknown[])=>({version:1,id,label:id,initial:{visible:[],pose:{},rotation:{},rotationPivot:{}},motionModel:'source-inherited-v1',segments});
  return {timelineVersion:1,stageOrder:['bench','join'],
    steps:[{key:'s1',id:'s1',stageId:'bench',title:'Install the part'},{key:'s2',id:'s2',stageId:'join',title:'Carry the station'}],
    groups:[{id:'a_base',name:'Base',parent:null,members:['occ|p0']},{id:'a_part',name:'Part',parent:null,members:['occ|p1']}],
    roleGroup:{},
    carts:[{id:'c_part',history:[{step:'s1',add:['a_part']}]},{id:'c_carrier',history:[{step:'s2',add:['a_base'],carry:['Station']}]}],
    stageTimelines:{bench:stage('bench',[segment('s1',installTarget,'c_part')]),join:stage('join',[segment('s2',carrierTarget,'c_carrier')])},
  } as unknown as TimelineSequence;
}

test('build-scope masks match the Builder token rule', () => {
  const model=must(cartBuildModelFromMatrix(SCOPE_TREE),'scope tree model');
  const configs=matrixBuildConfigs(SCOPE_TREE);
  const { buildOverrideTokenMatches }=lanes;
  for(const token of ['build:P|','build:S|FI','build:|FL','build:|','build:X|FL']){
    const bits=must(model.scope,'model scope')(token);
    configs.forEach((config,index)=>check((((bits[index>>>5]||0)>>>(index&31))&1)===(buildOverrideTokenMatches(SCOPE_TREE,token,config)?1:0),token+' on '+JSON.stringify(config)));
  }
});

test('a build-scoped install counts only in the builds its scope matches', () => {
  setCartStationResolver(cartStationResolverFromManifest(SCOPE_MANIFEST));
  setCartBuildModel(cartBuildModelFromMatrix(SCOPE_TREE));
  try {
    // The carrier plays only in sheet-metal builds; the part is installed only in printed ones.
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:P|','occ|p0#build:S|'),'c_carrier','s2'),[]),'a printed-only install is not installed before a sheet-metal-only carry');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:S|','occ|p0#build:S|'),'c_carrier','s2'),['a_part']),'a sheet-metal install is installed before a sheet-metal carry');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:S|FI','occ|p0#build:|FI'),'c_carrier','s2'),['a_part']),'a narrower scope still counts in the builds it shares with the carrier');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:S|FL','occ|p0#build:|FI'),'c_carrier','s2'),[]),'disjoint scopes share no build');
    // Unscoped and per-variant targets are unchanged: every build that has the occurrence.
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1','occ|p0#build:S|'),'c_carrier','s2'),['a_part']),'an unscoped install counts in every build');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#2','occ|p0#build:S|'),'c_carrier','s2'),['a_part']),'a per-variant cell is not a build scope');
    // Without a tree there is one build and scopes are not read.
    setCartBuildModel(null);
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:P|','occ|p0#build:S|'),'c_carrier','s2'),['a_part']),'without a tree the one build plays every step');
  } finally {
    setCartBuildModel(null);
    setCartStationResolver(null);
  }
});

test('the live tree keeps every field the sequence scopes by, and only those no part needs drop out', () => {
  // No row binds a part here, so material and type matter only through the scopes; a third field matters to nothing.
  const tree={...SCOPE_TREE,axes:[...SCOPE_TREE.axes,{id:'finish',values:[{code:'B'},{code:'G'},{code:'R'}]}]};
  setCartStationResolver(cartStationResolverFromManifest(SCOPE_MANIFEST));
  setCartMatrixSource(()=>tree);
  try {
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:P|','occ|p0#build:S|'),'c_carrier','s2'),[]),'a printed-only install is not installed before a sheet-metal-only carry');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:S|FL','occ|p0#build:|FI'),'c_carrier','s2'),[]),'disjoint scopes share no build');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:S|FI','occ|p0#build:|FI'),'c_carrier','s2'),['a_part']),'shared builds still count');
    check(same(cartCarriedAtomsAt(scopedInstallSeq('occ|p1#build:||G','occ|p0#build:||R'),'c_carrier','s2'),[]),'a field named only by a scope stays in');
    check(must(cartBuildModelFromMatrix(tree,['build:P|']),'scoped model').count===2,'the type and finish no scope names drop out');
  } finally {
    setCartMatrixSource(null);
    setCartStationResolver(null);
  }
});

test('cart membership respects conditional option omissions even without scoped tracks',()=>{
  const tree={
    axes:[{id:'homing',values:[{code:'W'},{code:'S'}]},{id:'housing',values:[{code:'P'},{code:'M'}]}],
    rows:[
      {kind:'option',optAxis:'homing',optCode:'S',when:{housing:['P']},omitOccurrences:['holder']},
      {cells:{},occurrences:['holder','drive']},
    ],
  };
  const model=must(cartBuildModelFromMatrix(tree,[]),'cart model');
  const present=(id:string,a:string,b:string)=>!!((model.occurrence(id)[0]??0)&(model.scope?.(`build:${a}|${b}`)[0]??0));
  assert.equal(model.count,4);
  assert.equal(present('holder','W','P'),true);
  assert.equal(present('holder','S','P'),false);
  assert.equal(present('holder','S','M'),true);
  assert.equal(present('drive','S','P'),true);
});

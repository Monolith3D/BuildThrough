import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {test} from 'node:test';
import {must} from '../../server/checked.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {checkInvariants} from '../../server/joins/invariants.ts';
import {guideScenes} from '../../server/joins/guide.ts';
import {sampleTimelineState} from '../../core/stage-timeline.js';
import type {TimelineSequence} from '../../core/stage-timeline.js';
import {sceneFixture,sceneGuideJoins} from './narration_scene.support.ts';
import {localView} from '../../server/joins/vars.ts';
import {normalizeJoin,type Problem} from '../../server/joins/model.ts';
import {isCheckedSample,modelsAt} from '../../server/joins/project.ts';
import {usesOf} from '../../server/joins/uses.ts';
import {familyCheck} from '../../server/joins/geometry.ts';
function fixture(){const root=fs.mkdtempSync(path.join(os.tmpdir(),'narration-scene-'));return {...sceneFixture(root),close:()=>fs.rmSync(root,{recursive:true,force:true})};}
test('source results have scene membership without claiming build ownership, and physical givens stay single-owner',()=>{
  const f=fixture();try{
    const graph=f.graph([{id:'source',verb:'given',parts:[{occ:['donor']}]},{id:'show',verb:'actuate',base:{result:'source'},motion:{kind:'translate',dir:'+x',distance:5},returns:true},{id:'again',verb:'reference',parts:[{occ:['donor']}]},{id:'compare',verb:'actuate',base:{result:'again'},motion:{kind:'translate',dir:'+x',distance:5},returns:true},{id:'build',chapter:'Build',base:{part:{occ:['block']}},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}}]}]);
    graph.presentation.steps={...graph.presentation.steps,show:{title:'Show the source',camera:{focus:[{result:'source'}]}}};
    const model=buildModel(f.project,graph),sm=must(model.samples[0],'sample');
    assert.deepEqual([...model.problems,...sm.problems],[]);assert.deepEqual(compileGraph(model).errors,[],'an admitted narration source can be explicitly focused');assert.ok(!sm.owner.has('donor'));
    assert.deepEqual(checkInvariants(model,graph).violations.filter(v=>v.invariant!==3&&v.invariant!==4),[],'source naming and scene lifetime do not require physical ownership');
    assert.ok(!must(guideScenes(model).states.get(sm)?.get('js_build'),'physical scene').start.has('occ|donor'),'source fixtures never leak into unrelated physical work');
    assert.ok([...guideScenes(model).states.get(sm)?.values()??[]].some(scene=>scene.start.has('occ|donor')));
    const physical=buildModel(f.project,f.graph([{id:'first',verb:'given',parts:[{occ:['block']}]},{id:'second',verb:'given',parts:[{occ:['block']}]}]));
    assert.ok(physical.samples.some(s=>s.problems.some(p=>p.code==='JOINED_TWICE')));
    const moving=buildModel(f.project,f.graph([{id:'source',verb:'reference',parts:[{occ:['donor']}]},{id:'base',verb:'given',parts:[{occ:['block']}]},{id:'bring',base:{result:'base'},inputs:[{result:'source',how:{kind:'place',dir:'+z',distance:20}}]}]));
    assert.ok(![...moving.problems,...moving.samples.flatMap(s=>s.problems)].some(p=>p.code==='REFERENCE_MOVES'));
    assert.deepEqual(checkInvariants(moving,moving.graph).violations.filter(v=>v.invariant!==3&&v.invariant!==4),[],'a source arrival is named by its resolved unit');
    {const s=must(sm.states.get('js_build'),'build');s.start=new Set([...s.start,'donor']);}
    assert.ok(checkInvariants(model,graph).violations.some(v=>v.code==='SHOWN_BEFORE_NAMED'&&v.part==='donor'),'a source still cannot leak into unrelated work');
  }finally{f.close();}
});
test('the guide owns smart, borrowed and copy membership and the adapter serializes those same scenes',()=>{
  const f=fixture();try{
    const model=buildModel(f.project,f.graph(sceneGuideJoins)),sm=must(model.samples[0],'sample'),scenes=must(guideScenes(model).states.get(sm),'resolved scenes');
    assert.deepEqual([...model.problems,...sm.problems],[]);
    assert.ok(must(scenes.get('js_wrap'),'wrap').start.has('belt|belt'));
    assert.ok(!must(scenes.get('js_inspect_pin'),'inspect').start.has('belt|belt'),'a borrowed inspection isolates the activated smart object');
    assert.ok(must(scenes.get('js_guide'),'build').entry.has('belt|belt'),'in-place work restores admitted smart context');
    assert.equal(must(scenes.get('js_guide'),'tool').finish.get('tmpdup|tool-pin-guide')?.kind,'copy');
    assert.ok([...must(scenes.get('js_pads_copies'),'copies').start.values()].some(member=>member.kind==='copy'&&member.pattern),'teaching copies use the same representation type');
    const result=compileGraph(model);assert.deepEqual(result.errors,[]);
    const seq=result.doc['seq'] as TimelineSequence;
    for(const [index,step]of seq.steps.entries()){
      const scene=scenes.get(String(step['key']));if(!scene)continue;
      const timeline=seq.stageTimelines?.[String(step['stageId'])];
      const expected=[...scene.finish.keys()].map(target=>{
        if(!target.startsWith('belt|'))return target;
        const record=timeline?.smartObjects?.find(record=>record.descriptor==='belt');return record?`belt|${record.id}`:target;
      }).sort();
      assert.deepEqual([...sampleTimelineState(seq,index,1).visible].sort(),expected,String(step['key']));
    }
    const hash=crypto.createHash('sha256').update(JSON.stringify(result.doc)).digest('hex');
    // Filled from the independently compiled pre-fold fixture, not from the changed adapter. Repinned when the copies
    // step laid its grid out for its camera (guide.ts copyGridFor): only the pads copy's columns changed, 2 to 1, its
    // one copy below-right of the pad on the row axis instead of up-right on the column axis. Repinned when camera
    // containment began measuring a sample its narration participants wrap (project.ts isCheckedSample): the cameras
    // of js_inspect_pin and js_guide stood inside a shown part and are pulled back to zoom 0.595, and js_ring writes its
    // own home view where it inherited the step before it. Repinned when the compile stopped pulling cameras back
    // (an authored zoom plays as written, a camera inside a part stays a gate finding): js_inspect_pin and js_guide keep
    // zoom 1 and js_ring inherits again, nothing else changed. Repinned when the compile stopped writing an aim the author
    // did not name: js_wrap, js_inspect_pin, js_guide, js_ring, js_push, js_pads and js_tighten write no focus and carry
    // on their stage's (everything shown here), and only their focus and focusEffective changed.
    assert.equal(hash,'6296e90758fa9c3a24c5b597fab0c9c558afd6cd9994437c12113393e8956d37');
  }finally{f.close();}
});

test('configured smart existence and selected state feed the shared scene without claiming CAD ownership',()=>{
  const f=fixture();try{
    const base=must(f.project.samples[0],'sample'),other={...base,key:'two',family:'two',label:'two',params:{size:'two'}};
    f.project.samples.push(other);f.project.checkSamples.set('two',other);f.project.space.axes[0]?.values.push('two');
    other.undrawn=new Set(['belt']);
    fs.writeFileSync(path.join(f.project.root,'variants/projects/narration-test/smart_objects.json'),JSON.stringify({format:'monolith-smart-objects-v1',descriptors:{belt:{kind:'belt',states:{loose:{},wrapped:{},tight:{}}}}}));
    const model=buildModel(f.project,f.graph(sceneGuideJoins)),scenes=guideScenes(model);
    for(const sm of model.samples){
      const scene=must(scenes.states.get(sm)?.get('js_guide'),'configured scene');
      assert.equal(scene.start.has('belt|belt'),sm.sample.params['size']==='one');
      assert.ok(!sm.owner.has('belt'),'smart existence is not physical ownership');
    }
    assert.deepEqual(scenes.smart.get('js_wrap')?.[0]?.stepStates,{js_wrap:'wrapped'});
    assert.deepEqual(scenes.smart.get('js_tighten')?.[0]?.initialState,'wrapped');
  }finally{f.close();}
});

test('authored focus uses resolved smart membership in stationary and moving scenes',()=>{
  const f=fixture();try{
    const graph=f.graph(sceneGuideJoins);
    graph.presentation.steps={...graph.presentation.steps,wrap:{title:'Wrap',camera:{focus:[{result:'belt'}]}},guide:{title:'Guide',camera:{focus:[{result:'belt'}]}}};
    const model=buildModel(f.project,graph);assert.deepEqual(compileGraph(model).errors,[]);
  }finally{f.close();}
});

test('one read-only context admits a selected native smart view and imported geometry on the bench, without ownership',()=>{
  const f=fixture();try{
    const graph=f.graph([
      {id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'Check'},
      {id:'wrap',verb:'state',sets:{belt:'wrapped'},chapter:'Check'},
      {id:'see',verb:'inspect',chapter:'Check',context:{participants:[{id:'belt',source:{result:'belt'}},{id:'stock',source:{part:{occ:['donor']}},offset:[0,-6,0]}],reason:'the selected belt beside the stock part'}},
      {id:'after',verb:'inspect',chapter:'Check',parts:[{occ:['pin']}]},
    ]);
    graph.presentation.steps={...graph.presentation.steps,see:{title:'See the source',camera:{focus:[{result:'belt'},{part:{occ:['donor']}}]}}};
    const model=buildModel(f.project,graph),sm=must(model.samples[0],'sample');
    assert.deepEqual([...model.problems,...sm.problems],[]);
    const scenes=must(guideScenes(model).states.get(sm),'scenes'),scene=must(scenes.get('js_see'),'context-only scene');
    assert.equal(sm.states.get('js_see')?.bench,true);assert.ok(sm.states.get('js_see')?.active);
    assert.equal(sm.states.get('js_see')?.start.size,0,'no sacrificial physical base');
    assert.ok(scene.start.has('belt|ctx~see~belt'));assert.ok(!scene.start.has('belt|belt'),'unrelated activated objects remain isolated');
    assert.ok(scene.start.has('tmpdup|ctx~see~stock'));assert.ok(!sm.owner.has('donor'));
    assert.ok(!must(scenes.get('js_after'),'next').start.has('belt|ctx~see~belt'),'the view has step lifetime');
    const result=compileGraph(model);assert.deepEqual(result.errors,[]);
    const seq=result.doc['seq'] as TimelineSequence;
    const records=Object.values(seq.stageTimelines??{}).flatMap(s=>s.smartObjects??[]);
    const view=must(records.find(r=>r.id==='ctx~see~belt'),'native view');
    assert.equal(view.descriptor,'belt');assert.equal(view.initialState,'wrapped');assert.equal(view.role,'narration');assert.deepEqual(view.stepStates,{});
    assert.deepEqual([...sampleTimelineState(seq,seq.steps.findIndex(s=>s.key==='js_see'),1).visible].sort(),[...scene.finish.keys()].sort());
  }finally{f.close();}
});

test('borrowed context dependencies are read-only, reject cycles and never widen selected sources',()=>{
 const f=fixture();try{
  const graph=f.graph([{id:'base',verb:'given',parts:[{occ:['block']}]},{id:'see',verb:'inspect',context:{participants:[{id:'base',source:{result:'base'}}],reason:'look at an existing unit'}},{id:'build',base:{result:'base'},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}}]}]);
  const model=buildModel(f.project,graph);assert.deepEqual([...model.problems,...model.samples.flatMap(s=>s.problems)],[],'borrowing does not consume the result');
  const cycle=f.graph([{id:'a',verb:'inspect',context:{participants:[{id:'b',source:{result:'b'}}],reason:'cycle'}},{id:'b',verb:'inspect',context:{participants:[{id:'a',source:{result:'a'}}],reason:'cycle'}}]);
  assert.ok(buildModel(f.project,cycle).problems.some(p=>p.code==='CYCLE'));
  const ruled:Problem[]=[];normalizeJoin({id:'a',verb:'inspect',context:{participants:[{id:'base',source:{part:{occ:['block']}}}],buildCells:{size:{one:'out'}},reason:'a build rule'}},ruled);
  assert.ok(ruled.some(p=>p.message.includes('buildCells')),'a view carries no build rule');
  const own=must(f.project.samples[0],'sample');own.occIds=new Set([...own.occIds].filter(id=>id!=='pin'));
  const elsewhere=f.graph([{id:'a',verb:'inspect',parts:[{occ:['pin']}],context:{participants:[{id:'base',source:{part:{occ:['block']}}}],reason:'the block beside a pin of another build'}}]);
  assert.equal(buildModel(f.project,elsewhere).steps.length,0,'a view is in the builds of its own parts, whatever it borrows');
 }finally{f.close();}
});

for(const part of ['donor','pin']){
 test(`a ${part} carried through same-stage state steps stays named without changing ownership`,()=>{
  const f=fixture();try{
   const graph=f.graph([{id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},{id:'source',verb:'given',parts:[{occ:[part]}],chapter:'A'},{id:'show',verb:'actuate',base:{result:'source'},motion:{kind:'translate',dir:'+x',distance:5},returns:true,chapter:'A'},{id:'wrap',verb:'state',sets:{belt:'wrapped'},chapter:'A'},{id:'tighten',verb:'state',sets:{belt:'tight'},chapter:'A'}]);
   const model=buildModel(f.project,graph),sm=must(model.samples[0],'sample');
   for(const step of ['js_wrap','js_tighten'])assert.ok(must(sm.states.get(step),'carried state').finish.has(part));
   assert.deepEqual(checkInvariants(model,graph).violations.filter(v=>v.code==='SHOWN_BEFORE_NAMED'),[]);
   assert.equal(sm.owner.has(part),part==='pin','scene carry never grants a source physical ownership');
  }finally{f.close();}
 });
 test(`a ${part} carried through an inactive configured step stays named`,()=>{
  const f=fixture();try{
   const base=must(f.project.samples[0],'sample'),other={...base,key:'two',family:'two',label:'two',params:{size:'two'},occIds:new Set([...base.occIds].filter(id=>id!=='ring'))};
   f.project.samples.push(other);f.project.checkSamples.set('two',other);f.project.space.axes[0]?.values.push('two');
   const graph=f.graph([{id:'source',verb:'given',parts:[{occ:[part]}],chapter:'A'},{id:'show',verb:'actuate',base:{result:'source'},motion:{kind:'translate',dir:'+x',distance:5},returns:true,chapter:'A'},{id:'addring',chapter:'A',base:{part:{occ:['block']}},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}}]}]);
   const model=buildModel(f.project,graph),sm=must(model.samples.find(s=>s.sample===other),'inactive sample'),carried=must(sm.states.get('js_addring'),'inactive step');
   assert.equal(carried.active,false);assert.ok(carried.finish.has(part));
   assert.deepEqual(checkInvariants(model,graph).violations.filter(v=>v.code==='SHOWN_BEFORE_NAMED'),[]);
  }finally{f.close();}
 });
}

for(const part of ['donor','pin'])test(`an inspected ${part} can carry into a state step, while an unrelated new stage cannot acquire it`,()=>{
 const f=fixture();try{
  const graph=f.graph([{id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},{id:'source',verb:'given',parts:[{occ:[part]}],chapter:'A'},{id:'look',verb:'inspect',parts:[{occ:[part]}],chapter:'A'},{id:'wrap',verb:'state',sets:{belt:'wrapped'},chapter:'A'},{id:'tighten',verb:'state',sets:{belt:'tight'},chapter:'B'}]);
  const model=buildModel(f.project,graph),sm=must(model.samples[0],'sample');
  assert.ok(must(sm.states.get('js_wrap'),'inspection carry').finish.has(part));
  assert.deepEqual(checkInvariants(model,graph).violations.filter(v=>v.code==='SHOWN_BEFORE_NAMED'),[]);
  if(part==='donor'){
   const outside=must(sm.states.get('js_tighten'),'new stage');assert.ok(!outside.finish.has(part));outside.start=new Set([...outside.start,part]);outside.finish=new Set([...outside.finish,part]);
   assert.ok(checkInvariants(model,graph).violations.some(v=>v.code==='SHOWN_BEFORE_NAMED'&&v.step==='js_tighten'),'an earlier scene does not globally name unrelated source visibility');
  }
 }finally{f.close();}
});

// A frame on the bench, two belts threaded on it as it stands (state joins in its chain), a clamp relieved and tensioned
// against them (actuates that set them), then the frame installed beside an unrelated bench unit.
const carriedBelts=(side:Record<string,unknown>[]=[]):Record<string,unknown>[]=>[
  {id:'lower',verb:'smart',descriptor:'belt',initial:'loose',chapter:'Thread'},
  {id:'upper',verb:'smart',descriptor:'belt',initial:'loose',chapter:'Thread'},
  {id:'frame',chapter:'Frame',base:{part:{occ:['block']}},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}}]},
  {id:'thread_lower',verb:'state',base:{result:'frame'},sets:{lower:'wrapped'},chapter:'Thread'},
  {id:'thread_upper',verb:'state',base:{result:'thread_lower'},sets:{upper:'wrapped'},chapter:'Thread'},
  {id:'relieve',verb:'actuate',base:{result:'thread_upper'},parts:[{occ:['ring']}],motion:{kind:'translate',dir:'+x',distance:2},sets:{lower:'loose'},chapter:'Thread'},
  {id:'tension',verb:'actuate',base:{result:'relieve'},parts:[{occ:['ring']}],motion:{kind:'translate',dir:'-x',distance:2},sets:{lower:'tight'},chapter:'Thread'},
  {id:'look',verb:'inspect',base:{result:'tension'},parts:[{occ:['block']}],chapter:'Thread'},
  {id:'side',chapter:'Side',base:{part:{occ:['pin']}},inputs:[{part:{occ:['washer2']},how:{kind:'place',dir:'+z',distance:10}}]},
  {id:'mount',chapter:'Mount',base:{part:{occ:['pad1']}},inputs:[{result:'look',how:{kind:'place',dir:'+z',distance:30}},{result:'side',how:{kind:'place',dir:'+z',distance:30}}]},
  {id:'finish',verb:'inspect',base:{result:'mount'},parts:[{occ:['pad1']}],chapter:'Mount'},
  ...side,
];
const belts=(scene:{start:ReadonlyMap<string,unknown>}|undefined):string[]=>[...scene?.start.keys()??[]].filter(t=>t.startsWith('belt|')).sort();

test('a state join in a unit\'s chain keeps the whole unit in sight, and the belts it sets stay with that unit',()=>{
  const f=fixture();try{
    const graph=f.graph(carriedBelts()),model=buildModel(f.project,graph),sm=must(model.samples[0],'sample');
    assert.deepEqual([...model.problems,...sm.problems],[]);
    assert.deepEqual(checkInvariants(model,graph).violations.filter(v=>v.code==='UNIT_SPLIT'),[],'the threading steps show the unit whole');
    const frame=must(sm.nodes.get('frame')?.instances[0],'frame unit');
    for(const id of ['thread_lower','thread_upper']){
      const node=must(sm.nodes.get(id),id),state=must(sm.states.get(`js_${id}`),id);
      assert.deepEqual(node.instances.map(i=>[i.id,i.partsAfter]),[[frame.id,frame.partsAfter]],'the unit passes through unchanged');
      assert.equal(state.played?.id,frame.id);assert.deepEqual(state.arrivals,[]);
      assert.deepEqual([...state.start].sort(),['block','ring'],'the whole unit, as its base left it');
      assert.ok(state.bench&&state.active);
    }
    const scenes=must(guideScenes(model).states.get(sm),'scenes');
    assert.deepEqual(belts(scenes.get('js_thread_lower')),['belt|lower']);
    for(const key of ['js_thread_upper','js_relieve','js_tension','js_look'])assert.deepEqual(belts(scenes.get(key)),['belt|lower','belt|upper'],`${key} keeps both belts with the bench unit`);
    assert.deepEqual(belts(scenes.get('js_side')),[],'an unrelated bench unit sees neither belt');
    for(const key of ['js_mount','js_finish'])assert.deepEqual(belts(scenes.get(key)),['belt|lower','belt|upper'],`${key}: in place, activated belts stay in sight as before`);
    assert.ok([...scenes.values()].every(scene=>[...scene.start.keys()].every(t=>!t.startsWith('belt|')||!t.includes('~'))),'the same native targets, never a reference view');
    // The clamp moves and the belt changes in the same step: one track, one smart window.
    assert.deepEqual(sm.states.get('js_relieve')?.smart,{lower:'loose'});assert.deepEqual(sm.states.get('js_tension')?.smart,{lower:'tight'});
    assert.deepEqual(must(sm.states.get('js_relieve'),'relieve').arrivals.map(a=>[a.kind,a.occ]),[['actuate',['ring']]]);
    assert.deepEqual(guideScenes(model).smart.get('js_thread_lower')?.find(r=>r.id==='lower')?.stepStates,{js_thread_lower:'wrapped',js_relieve:'loose',js_tension:'tight'});
    const result=compileGraph(model);assert.deepEqual(result.errors,[]);
    const seq=result.doc['seq'] as TimelineSequence;
    for(const [index,step]of seq.steps.entries()){
      // A step's last beat row finishes its scene.
      const key=String(step['key']).replace(/_b\d+$/,''),scene=scenes.get(key);if(!scene||String(seq.steps[index+1]?.['key']??'').startsWith(`${key}_b`))continue;
      const records=seq.stageTimelines?.[String(step['stageId'])]?.smartObjects??[];
      const expected=[...scene.finish.keys()].map(target=>{if(!target.startsWith('belt|'))return target;const id=target.slice(5),record=records.find(r=>r.id===id||r.id.startsWith(`${id}-`));return record?`belt|${record.id}`:target;}).sort();
      assert.deepEqual([...sampleTimelineState(seq,index,1).visible].sort(),expected,String(step['key']));
    }
    const mount=Object.values(seq.stageTimelines??{}).find(t=>(t.smartObjects??[]).some(r=>r.id.startsWith('lower-')));
    assert.deepEqual(mount?.smartObjects?.map(r=>[r.initialState,r.stepStates]),[['tight',{}],['wrapped',{}]],'a later stage holds the states they were left in');
  }finally{f.close();}
});

test('a state join in a chain passes its unit on where its belts are absent, and a clamp there changes no belt',()=>{
  const f=fixture();try{
    const base=must(f.project.samples[0],'sample'),other={...base,key:'two',family:'two',label:'two',params:{size:'two'}};
    f.project.samples.push(other);f.project.checkSamples.set('two',other);f.project.space.axes[0]?.values.push('two');
    other.undrawn=new Set(['belt']);
    fs.writeFileSync(path.join(f.project.root,'variants/projects/narration-test/smart_objects.json'),JSON.stringify({format:'monolith-smart-objects-v1',descriptors:{belt:{kind:'belt',states:{loose:{},wrapped:{},tight:{}}}}}));
    const model=buildModel(f.project,f.graph(carriedBelts())),two=must(model.samples.find(sm=>sm.sample.key==='two'),'two');
    assert.deepEqual([...model.problems,...two.problems],[]);
    assert.ok(two.nodes.get('thread_upper')?.exists,'the unit goes on');
    assert.deepEqual(two.nodes.get('mount')?.instances[0]?.arrivals.filter(a=>a.kind==='unit').flatMap(a=>a.occ).sort(),['block','pin','ring','washer2']);
    for(const id of ['thread_lower','thread_upper'])assert.ok(!two.states.get(`js_${id}`)?.active,'no belt work is shown where no belt is');
    assert.equal(two.states.get('js_relieve')?.played?.id,'frame#0','the clamp still moves');
    assert.equal(two.states.get('js_relieve')?.smart,undefined,'and sets no belt there');
    assert.ok([...must(guideScenes(model).states.get(two),'scenes').values()].every(scene=>!belts(scene).length));
    const compiled=compileGraph(model);assert.deepEqual(compiled.errors,[]);
    assert.deepEqual(compiled.steps.find(s=>s.key==='js_thread_lower')?.samples,['one']);
  }finally{f.close();}
});

test('a state join in a chain consumes its base once and closes no cycle',()=>{
  const f=fixture();try{
    const twice=buildModel(f.project,f.graph([...carriedBelts(),{id:'again',verb:'state',base:{result:'frame'},sets:{upper:'tight'},chapter:'Thread'}]));
    assert.ok(twice.samples.every(s=>s.problems.some(p=>p.code==='RESULT_CONSUMED'&&p.join==='again')),'two continuations of one result are refused');
    const cycle=buildModel(f.project,f.graph([{id:'lower',verb:'smart',descriptor:'belt',initial:'loose'},{id:'a',verb:'state',base:{result:'b'},sets:{lower:'wrapped'}},{id:'b',verb:'state',base:{result:'a'},sets:{lower:'tight'}}]));
    assert.ok(cycle.problems.length>0,'a result cycle is refused');
  }finally{f.close();}
});

test('a state join without a base keeps the belts of the bench unit it shows, and the one it changes',()=>{
  const f=fixture();try{
    const joins=carriedBelts().filter(j=>!['relieve','tension','look','side','mount','finish'].includes(String(j['id'])));
    const model=buildModel(f.project,f.graph([...joins,{id:'pull',verb:'state',sets:{lower:'tight'},chapter:'Thread'},{id:'mount',chapter:'Mount',base:{part:{occ:['pad1']}},inputs:[{result:'thread_upper',how:{kind:'place',dir:'+z',distance:30}}]}])),sm=must(model.samples[0],'sample');
    assert.deepEqual([...model.problems,...sm.problems],[]);
    assert.ok(sm.states.get('js_pull')?.bench,'the frame is on the bench: a later join installs it');
    const scenes=must(guideScenes(model).states.get(sm),'scenes'),pull=must(scenes.get('js_pull'),'pull');
    assert.deepEqual(belts(pull),['belt|lower','belt|upper'],'the kept bench scene keeps its belts, the changed one included');
    assert.ok(pull.start.has('occ|block')&&pull.start.has('occ|ring'));
    const result=compileGraph(model);assert.deepEqual(result.errors,[]);
    const seq=result.doc['seq'] as TimelineSequence,index=seq.steps.findIndex(s=>s['key']==='js_pull');
    for(const at of [0,1])assert.ok([...sampleTimelineState(seq,index,at).visible].some(t=>t.startsWith('belt|lower')),'the belt is in sight while it changes');
  }finally{f.close();}
});

test('a state join without a base binds nothing to a bench unit the scene before it no longer shows',()=>{
  const f=fixture();try{
    // The second configuration has no pads: their copies step shows the in-place pool, not the frame before it.
    const base=must(f.project.samples[0],'sample'),other={...base,key:'two',family:'two',label:'two',params:{size:'two'},occIds:new Set([...base.occIds].filter(id=>!/^(pad|washer)/.test(id)))};
    f.project.samples.push(other);f.project.checkSamples.set('two',other);f.project.space.axes[0]?.values.push('two');
    const model=buildModel(f.project,f.graph([
      {id:'lower',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},
      {id:'upper',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},
      {id:'frame',chapter:'A',base:{part:{occ:['block']}},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}}]},
      {id:'thread_lower',verb:'state',base:{result:'frame'},sets:{lower:'wrapped'},chapter:'A'},
      {id:'pads',chapter:'A',base:{part:{name:'pad'}},inputs:[{part:{name:'washer'},how:{kind:'place',dir:'+z',distance:20}}]},
      {id:'thread_upper',verb:'state',sets:{upper:'wrapped'},chapter:'A'},
      {id:'look',verb:'inspect',base:{result:'thread_lower'},parts:[{occ:['block']}],chapter:'B'},
      {id:'mount',chapter:'C',base:{part:{occ:['pin']}},inputs:[{result:'look',how:{kind:'place',dir:'+z',distance:30}}]},
    ]));
    assert.deepEqual([...model.problems,...model.samples.flatMap(sm=>sm.problems)],[]);
    const two=must(model.samples.find(sm=>sm.sample.key==='two'),'two'),scenes=must(guideScenes(model).states.get(two),'scenes');
    assert.ok(two.states.get('js_look')?.bench,'the frame is inspected on the bench');
    assert.deepEqual(belts(scenes.get('js_look')),['belt|lower'],'the frame keeps only the belt set on it');
    assert.deepEqual(compileGraph(model).errors,[]);
  }finally{f.close();}
});

// Nuts on the washers: two identical washer and nut units.
const withNuts=(f:ReturnType<typeof fixture>):void=>{
  for(const n of [1,2]){const o=must(f.project.occ.get(`washer${n}`),'washer'),id=`nut${n}`,x=o.box.min[0];f.project.occ.set(id,{...o,key:'occ|'+id,occId:id,geomId:'geo_nut',name:'nut',path:[id],world:[[1,0,0,x],[0,1,0,0],[0,0,1,20],[0,0,0,1]],box:{min:[x,0,20],max:[x+10,10,30]},center:[x+5,5,25]});for(const sample of f.project.samples)sample.occIds.add(id);}
};
const beltAt=(model:ReturnType<typeof buildModel>,sample:string,key:string):{scene:boolean;playback:boolean}=>{
  const sm=must(model.samples.find(m=>m.sample.key===sample),sample),scene=must(guideScenes(model).states.get(sm)?.get(key),key);
  const result=compileGraph(model);assert.deepEqual(result.errors,[]);
  const seq=result.doc['seq'] as TimelineSequence,index=seq.steps.findIndex(s=>s['key']===key);
  // Playback is one timeline for every configuration: a belt it reveals here is revealed in all of them.
  const visible=[...sampleTimelineState(seq,index,1).visible];
  return {scene:belts(scene).length>0,playback:visible.some(t=>t.startsWith('belt|'))};
};

test('bench carry leaves in-place smart visibility as it was',()=>{
  const f=fixture();try{
    // A standalone state after an inspection on the bench: its belt is in place later.
    let model=buildModel(f.project,f.graph([{id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},
      {id:'see',verb:'inspect',parts:[{occ:['pin']}],chapter:'A'},{id:'set',verb:'state',sets:{belt:'wrapped'},chapter:'A'},
      {id:'build',base:{part:{occ:['block']}},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}}],chapter:'B'},
      {id:'look',verb:'inspect',base:{result:'build'},parts:[{occ:['block']}],chapter:'B'}]));
    assert.deepEqual(model.problems,[]);assert.deepEqual(beltAt(model,'one','js_look'),{scene:true,playback:true});
    // A join that sets the belt teaches one unit and represents the other; only the copy is installed: in place it shows.
    withNuts(f);
    model=buildModel(f.project,f.graph([{id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},
      {id:'washers',base:{part:{name:'washer'}},inputs:[{part:{name:'nut'},how:{kind:'place',dir:'+z',distance:10}}],sets:{belt:'wrapped'},rests:{face:'BOTTOM',reason:'built on the bench'},chapter:'A'},
      {id:'mount',base:{part:{occ:['block']}},inputs:[{result:'washers',origin:{occ:['washer2']},how:{kind:'place',dir:'+z',distance:30}}],chapter:'B'},
      {id:'look',verb:'inspect',base:{result:'mount'},parts:[{occ:['block']}],chapter:'B'}]));
    assert.deepEqual(model.problems,[]);assert.deepEqual(beltAt(model,'one','js_look'),{scene:true,playback:true});
  }finally{f.close();}
});

test('a bare bench receiver shows no belt in any configuration',()=>{
  const f=fixture();try{
    withNuts(f);
    const base=must(f.project.samples[0],'sample'),other={...base,key:'two',family:'two',label:'two',params:{size:'two'},occIds:new Set([...base.occIds].filter(id=>!/^(washer|nut)/.test(id)))};
    f.project.samples.push(other);f.project.checkSamples.set('two',other);f.project.space.axes[0]?.values.push('two');
    // The second configuration has no carrier: its bare pad on the bench never shows the belt, in its scene or playback.
    const model=buildModel(f.project,f.graph([{id:'intro',verb:'inspect',parts:[{occ:['block']}],chapter:'Intro'},
      {id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},
      {id:'carrier',base:{part:{occ:['washer1']}},inputs:[{part:{occ:['nut1']},how:{kind:'place',dir:'+z',distance:10}}],chapter:'A'},
      {id:'set',verb:'state',sets:{belt:'wrapped'},chapter:'A'},
      {id:'receiver',base:{part:{occ:['pad1']}},inputs:[{result:'carrier',how:{kind:'place',dir:'+z',distance:20}}],chapter:'B'},
      {id:'look',verb:'inspect',base:{result:'receiver'},parts:[{occ:['pad1']}],chapter:'Look'},
      {id:'outer',base:{part:{occ:['block']}},inputs:[{result:'look',how:{kind:'place',dir:'+z',distance:40}}],chapter:'Outer'}]));
    assert.deepEqual(model.problems,[]);
    assert.deepEqual(beltAt(model,'two','js_look'),{scene:false,playback:false});
  }finally{f.close();}
});

test('a belt carried on the bench in one configuration and not another is shown in neither',()=>{
  const f=fixture();try{
    const base=must(f.project.samples[0],'sample'),other={...base,key:'two',family:'two',label:'two',params:{size:'two'},occIds:new Set([...base.occIds].filter(id=>id!=='pin'&&id!=='washer1'))};
    f.project.samples.push(other);f.project.checkSamples.set('two',other);f.project.space.axes[0]?.values.push('two');
    // With the pin, the state keeps the scene of its inspection; without it, the frame's. Only the second binds the belt
    // to the frame, so the frame's next bench steps would show it in one configuration and not the other: its inspection,
    // and a move of the washer only the first configuration has, inactive in the second but still writing its scene.
    const model=buildModel(f.project,f.graph([{id:'belt',verb:'smart',descriptor:'belt',initial:'loose',chapter:'A'},
      {id:'frame',chapter:'A',base:{part:{occ:['block']}},inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'+z',distance:10}},{part:{occ:['washer1']},how:{kind:'place',dir:'+z',distance:10}}]},
      {id:'see',verb:'inspect',parts:[{occ:['pin']}],chapter:'A'},
      {id:'set',verb:'state',sets:{belt:'wrapped'},chapter:'A'},
      {id:'look',verb:'inspect',base:{result:'frame'},parts:[{occ:['block']}],chapter:'C'},
      {id:'move',verb:'actuate',base:{result:'look'},parts:[{occ:['washer1']}],motion:{kind:'translate',dir:'+x',distance:2},returns:true,chapter:'C'},
      {id:'mount',chapter:'B',base:{part:{occ:['pad1']}},inputs:[{result:'move',how:{kind:'place',dir:'+z',distance:30}}]}]));
    assert.deepEqual([...model.problems,...model.samples.flatMap(sm=>sm.problems)],[]);
    for(const sm of model.samples)assert.ok(sm.states.get('js_look')?.bench&&sm.states.get('js_look')?.active,`${sm.sample.key} shows the frame on the bench`);
    assert.ok(!model.samples.find(sm=>sm.sample.key==='two')?.states.get('js_move')?.active,'the move is inactive without the washer');
    for(const key of ['one','two'])assert.deepEqual(beltAt(model,key,'js_look'),{scene:false,playback:false},key);
    assert.deepEqual(beltAt(model,'one','js_move'),{scene:false,playback:false},'an inactive scene reveals no belt for the configuration that plays the step');
  }finally{f.close();}
});
test('with a tool join each configuration is still the one the reads, the camera frame, the work groups, the check and the family motion use',()=>{
  const f=fixture();try{
    // Two sizes of one family, checked at the second. The first has its block a degree off. A project with one
    // configuration has an empty key, and a key need not tell two configurations apart: both have the same empty one here.
    const base=must(f.project.samples[0],'sample'),checked={...base,key:''},c=Math.cos(Math.PI/180),s=Math.sin(Math.PI/180);
    const turned=(id:string)=>{const o=base.seat(id);return o&&id==='block'?{...o,world:[[c,-s,0,o.world[0]?.[3]??0],[s,c,0,0],[0,0,1,0],[0,0,0,1]]}:o;};
    const project={...f.project,samples:[{...checked,params:{size:'two'},label:'two',code:'two',seat:turned},checked],checkSamples:new Map([['one',checked]])};
    // The ring arrives along the block's own x, read per size: the family plays the direction its check sample reads.
    const graph=f.graph(sceneGuideJoins.map(j=>j['id']==='ring'?{...j,inputs:[{part:{occ:['ring']},how:{kind:'place',dir:'base:+x',distance:10}}]}:j));
    const ringStarts=(p:typeof project)=>buildModel(p,graph).samples.map(sm=>{const op=must(sm.operations.get('ring')?.[0],'ring');return op.start.offset.map((v,i)=>v-(op.frame[i]??0));});
    const model=buildModel(project,graph),[alone]=ringStarts({...project,samples:[checked]});
    assert.ok(model.samples.every(sm=>!project.samples.includes(sm.sample)),'the tool join copies every sample to seat its stand-in');
    assert.deepEqual(modelsAt(model.samples,[checked]).map(sm=>sm.sample.label),['one'],'a configuration asked is that one alone');
    // Made again at the same values (a size from its recipe, a sample given its library seats) it is the checked one.
    assert.deepEqual([{...checked,params:{...checked.params}},{...checked,params:{size:'two'}}].map(s=>isCheckedSample(project,s)),[true,false]);
    // With a key, the key decides a check: two sets of values one key holds both keep their family's checks, as before,
    // while a read by configuration answers the one asked.
    const keyed={...checked,key:'k'},other={...keyed,params:{size:'two'}};
    assert.deepEqual([isCheckedSample({checkSamples:new Map([['one',keyed]])},other),modelsAt([{sample:keyed},{sample:other}],[other]).length],[true,1]);
    assert.deepEqual(localView(model,'ring','FRONT'),{value:'FRONT',exact:true},'the receiving frame is read at the check sample');
    assert.equal(usesOf(model,graph,{join:'ring'})['sample'],'one');
    assert.equal(familyCheck(project,model,'one')?.sample.label,'one');
    assert.deepEqual(ringStarts(project),[alone,alone],'both sizes play the check sample\'s direction, not the first size\'s');
  }finally{f.close();}
});

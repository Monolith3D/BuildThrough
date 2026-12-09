// scripts/validate_sequence_doc.ts is the Builder's own durable-sequence gate
// made runnable: it refuses exactly what the Builder refuses. A document the
// Builder refuses takes every Builder down with "Builder sequence unavailable:
// invalid durable sequence".
//
// The exit code is the contract:
//   0  the Builder would load this document
//   1  the Builder would refuse it; `problems` says why, in its own words
//   2  the script could not decide
//
// The same run carries authoring WARNINGS (the stands-for lint). They are a
// separate channel with no vote: a document that only earns warnings still
// exits 0, and a document that earns none prints no `warnings` key at all, so
// every reader that predates the lint keeps working byte for byte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { at, must } from './checked.js';

// The JSON line the gate prints: its verdict.
interface Envelope { ok:boolean; problems:string[]; warnings?:string[] }

const ROOT=fileURLToPath(new URL('..',import.meta.url));
const SCRIPT=path.join(ROOT,'scripts','validate_sequence_doc.ts');
// A step-local group the step does not declare is refused. A cart in seq.carts is not: it is called back
// at that step, so the refused document names a step-local group.
const UNDECLARED_CART='bridge visibility references group set|tset_context that is not declared on this step (bridge and step form one unit)';

function track(id:string,target:string,set:string,setName:string): import('./stage-timeline.js').TimelineTrack{
  return {id,target,channel:'translation',startMs:0,durationMs:500,from:[0,0,10],to:[0,0,0],set,setName};
}
function segment(stepKey:string,sets:import('./stage-timeline.js').StepSet[],reveal:string[],tracks:import('./stage-timeline.js').TimelineTrack[]): import('./stage-timeline.js').TimelineSegment{
  return {kind:'step',stepKey,durationMs:500,
    bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal,hide:[]},tracks:[]},
    visibility:{reveal:[],hide:[]},tracks,behaviors:{},focusEffective:[],sets};
}
function validDoc(): import('./sequence-storage.js').SequenceDocument{
  return {version:2,_rev:3,format:'monolith-sequence-doc-v2',dataset:'gate',seq:{
    subassembly:'Manual',unit:'mm',timelineVersion:1,roleGroup:{},
    faceGroups:{format:'monolith-face-groups-v1',groups:{}},
    steps:[{id:'s1',key:'s1',stageId:'st'},{id:'s2',key:'s2',stageId:'st'}],
    groups:[
      {id:'grp_extrusion',name:'Rear extrusion',parent:null,members:['occ|e1']},
      {id:'grp_bracket',name:'Corner bracket',parent:null,members:['occ|k1']},
      {id:'grp_frame',name:'Frame',parent:null,members:['occ|fr1']}
    ],
    carts:[
      {id:'cart_context',label:'Rear extrusion',history:[{step:'s1',add:['grp_extrusion']}]},
      {id:'cart_bracket',label:'Corner bracket',history:[{step:'s2',add:['grp_bracket']}]}
    ],
    stageOrder:['st'],
    stageTimelines:{st:{version:1,id:'st',label:'Rear crossmember',
      initial:{visible:['occ|fr1'],pose:{},rotation:{},rotationPivot:{}},
      segments:[
        segment('s1',[{id:'cart_context',name:'Rear extrusion'}],['set|cart_context'],[track('t1','occ|e1','cart_context','Rear extrusion')]),
        segment('s2',[{id:'cart_bracket',name:'Corner bracket'}],['set|cart_bracket'],[track('t2','occ|k1','cart_bracket','Corner bracket')])
      ]}}
  }};
}
// The second step's bridge names a cart that step never
// declares. Bridge and step are one unit, so the Builder refuses the document.
function undeclaredBridgeDoc(){
  const doc=validDoc();
  must(at(must(must(doc.seq.stageTimelines,'stage timelines').st,'stage st').segments,1).bridgeBefore,'s2 bridge').visibility.reveal=['set|cart_bracket','set|tset_context'];
  return doc;
}

// Step chains. A three-member chain that runs
// +100, -200 back past the seat, then +100 home, and a two-member there-and-back
// beside it. Every member is an ordinary step - one 500 ms beat, startMs 0, one
// transform per part - and the ONLY new data is `continues: true`.
function leg(id:string,from:number[],to:number[]): import('./stage-timeline.js').TimelineTrack{
  return {id,target:'occ|e1',channel:'translation',startMs:0,durationMs:500,from,to,set:'cart_context',setName:'Rear extrusion'};
}
function chainDoc(): import('./sequence-storage.js').SequenceDocument{
  const sets: import('./stage-timeline.js').StepSet[]=[{id:'cart_context',name:'Rear extrusion'}];
  const step=(key:string,extra:Partial<import('./stage-timeline.js').TimelineStep>={}): import('./stage-timeline.js').TimelineStep=>({id:key,key,stageId:'st',title:key,...extra});
  return {version:2,_rev:4,format:'monolith-sequence-doc-v2',dataset:'gate',seq:{
    subassembly:'Manual',unit:'mm',timelineVersion:1,roleGroup:{},
    faceGroups:{format:'monolith-face-groups-v1',groups:{}},
    steps:[
      step('c1',{title:'Install the rear extrusion'}),
      step('c2',{title:'Check the alignment'}),
      step('c3',{title:'Push it back',continues:true}),
      step('c4',{title:'Return it to the middle',continues:true}),
      step('c5',{title:'Check it again'}),
      step('c6',{title:'Push it back',continues:true})
    ],
    groups:[{id:'grp_extrusion',name:'Rear extrusion',parent:null,members:['occ|e1']},
            {id:'grp_frame',name:'Frame',parent:null,members:['occ|fr1']}],
    carts:[{id:'cart_context',label:'Rear extrusion',history:[{step:'c1',add:['grp_extrusion']}]}],
    stageOrder:['st'],
    stageTimelines:{st:{version:1,id:'st',label:'Rear crossmember',
      initial:{visible:['occ|fr1'],pose:{},rotation:{},rotationPivot:{}},
      segments:[
        segment('c1',sets,['set|cart_context'],[leg('t1',[0,0,10],[0,0,0])]),
        segment('c2',sets,[],[leg('t2',[0,0,0],[0,100,0])]),       // +100
        segment('c3',sets,[],[leg('t3',[0,100,0],[0,-100,0])]),    // -200, past the seat
        segment('c4',sets,[],[leg('t4',[0,-100,0],[0,0,0])]),      // +100, home
        segment('c5',sets,[],[leg('t5',[0,0,0],[0,-100,0])]),      // -100
        segment('c6',sets,[],[leg('t6',[0,-100,0],[0,0,0])])       // +100, home
      ]}}
  }};
}

// A document the Builder loads happily that an AUTHOR should still hear about:
// stage_t builds the right tensioner in a cart and then shows a copy of it, and
// stage_x installs the left twin the copy was teaching. Without `standsFor` the
// stage tracker cannot fold that twin under one row (core/stands-for-lint.ts).
function standsForDoc(): import('./sequence-storage.js').SequenceDocument{
  const step=(key:string,stageId:string): import('./stage-timeline.js').TimelineStep=>({key,id:key,stageId,group:stageId});
  const seg=(stepKey:string,extra:Partial<import('./stage-timeline.js').TimelineSegment>={}): import('./stage-timeline.js').TimelineSegment=>({kind:'step',stepKey,durationMs:500,visibility:{reveal:[],hide:[]},tracks:[],behaviors:{},focusEffective:[],
    bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:[],hide:[]},tracks:[]},...extra});
  const empty=(): import('./stage-timeline.js').TimelineState=>({visible:[],pose:{},rotation:{},rotationPivot:{}});
  return {version:2,_rev:1,format:'monolith-sequence-doc-v2',dataset:'gate',seq:{
    subassembly:'Fixture',unit:'mm',timelineVersion:1,roleGroup:{},
    faceGroups:{format:'monolith-face-groups-v1',groups:{}},
    steps:[step('t_s01','stage_t'),step('t_s02','stage_t'),step('x_s01','stage_x')],
    groups:[
      {id:'grp_right_body',name:'Tensioner body',members:['occ|right_body']},
      {id:'grp_right_screw',name:'Tensioner screw',members:['occ|right_screw']},
      {id:'grp_left_body',name:'Tensioner body',members:['occ|left_body']},
      {id:'grp_left_screw',name:'Tensioner screw',members:['occ|left_screw']}
    ],
    carts:[
      {id:'cart_right',label:'Right tensioner',history:[{step:'t_s01',add:['grp_right_body','grp_right_screw']}]},
      {id:'cart_left',label:'Left tensioner',history:[{step:'x_s01',add:['grp_left_body','grp_left_screw']}]}
    ],
    stageOrder:['stage_t','stage_x'],
    stageTimelines:{
      stage_t:{version:1,id:'stage_t',label:'Tensioners',initial:empty(),
        narrationDuplicates:[{id:'duplicate_1',sourceTarget:'set|cart_right',createdAtStepKey:'t_s02',copies:1,offset:[0,0,-50]}],
        segments:[
          seg('t_s01',{sets:[{id:'cart_right'}],visibility:{reveal:['set|cart_right'],hide:[]}}),
          seg('t_s02',{sets:[{id:'cart_right'}],bridgeBefore:{kind:'bridge',durationMs:500,visibility:{reveal:['tmpdup|duplicate_1'],hide:[]},tracks:[]}})
        ]},
      stage_x:{version:1,id:'stage_x',label:'XY joints',initial:empty(),
        segments:[seg('x_s01',{sets:[{id:'cart_left'}],visibility:{reveal:['set|cart_left'],hide:[]}})]}
    }
  }};
}

let dir: string, validFile: string, undeclaredFile: string, malformedFile: string;
const write=(name:string,value:unknown)=>{ const file=path.join(dir,name); fs.writeFileSync(file,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n','utf8'); return file; };

const run=(args:string[],input?:string)=>{
  const result=spawnSync(process.execPath,['--no-warnings',SCRIPT,...args],{cwd:ROOT,encoding:'utf8',input});
  return {status:result.status,envelope:JSON.parse(must(result.stdout.trim().split('\n').pop(),'last output line')) as Envelope};
};

test('the exit code is the contract', () => {
  dir=fs.mkdtempSync(path.join(os.tmpdir(),'builder-gate-'));
  validFile=write('valid.json',validDoc());
  undeclaredFile=write('undeclared.json',undeclaredBridgeDoc());
  malformedFile=write('malformed.json','{not json');

  {
    const {status,envelope}=run([validFile]);
    assert.equal(status,0,'a document the Builder would load exits 0');
    assert.deepEqual(envelope,{ok:true,problems:[]},'a valid document reports no problem');
  }
  {
    const {status,envelope}=run([undeclaredFile]);
    assert.equal(status,1,'a document the Builder would refuse exits 1');
    assert.ok(envelope.problems.some(problem=>problem.includes(UNDECLARED_CART)),
      'the refusal carries the Builder\'s own message: '+JSON.stringify(envelope.problems));
  }
  {
    const {status,envelope}=run(['-'],JSON.stringify(undeclaredBridgeDoc()));
    assert.equal(status,1,'stdin mode judges the same document the same way');
    assert.ok(envelope.problems.some(problem=>problem.includes(UNDECLARED_CART)),'stdin mode reports the same problem');
  }
  {
    // Undecidable is not a pass: the server refuses the write on a non-zero exit
    // whatever the reason, so malformed input must never leave through exit 0.
    const {status,envelope}=run([malformedFile]);
    assert.equal(status,2,'a document the script cannot parse exits 2');
    assert.equal(envelope.ok,false,'an undecidable run says so instead of reporting an empty problem list');
    const missing=run([path.join(dir,'no-such-file.json')]);
    assert.equal(missing.status,2,'an unreadable path exits 2');
    const noArgs=spawnSync(process.execPath,['--no-warnings',SCRIPT],{cwd:ROOT,encoding:'utf8'});
    assert.equal(noArgs.status,2,'no document named exits 2');
  }
});

// ── step chains ─────────────────────────────────────────────────────────────
test('step chains', () => {
  {
    const chainFile=write('chain.json',chainDoc());
    const {status,envelope}=run([chainFile]);
    assert.equal(status,0,'a three-member and a two-member chain load: '+JSON.stringify(envelope.problems));
    assert.deepEqual(envelope,{ok:true,problems:[]},'a well-formed chain raises nothing');
  }
  {
    // `false` is not a way to say "plain step": the field is true or absent.
    // `continues` is declared `true|undefined`, so the refused value cannot be
    // written through the type - which is the rule this case pins.
    const doc=chainDoc(); (at(doc.seq.steps,2) as Record<string,unknown>).continues=false;
    const {status,envelope}=run(['-'],JSON.stringify(doc));
    assert.equal(status,1,'continues:false is refused');
    assert.ok(envelope.problems.some(p=>p.includes('continues must be true when present')),JSON.stringify(envelope.problems));
  }
  {
    // A chain has a step to continue, and never crosses a stage boundary.
    const doc=chainDoc(); at(doc.seq.steps,0).continues=true;
    const {status,envelope}=run(['-'],JSON.stringify(doc));
    assert.equal(status,1,'the first step of a stage cannot continue anything');
    assert.ok(envelope.problems.some(p=>p.includes('no step to continue')),JSON.stringify(envelope.problems));
  }
  {
    // A chain is ONE displayed step, so only its head may be the stage cover.
    const doc=chainDoc(); at(doc.seq.steps,3).isStageThumbnail=true;
    const {status,envelope}=run(['-'],JSON.stringify(doc));
    assert.equal(status,1,'a follower cannot be the stage cover');
    assert.ok(envelope.problems.some(p=>p.includes('only its head may be the stage cover')),JSON.stringify(envelope.problems));
    const head=chainDoc(); at(head.seq.steps,1).isStageThumbnail=true;
    assert.equal(run(['-'],JSON.stringify(head)).status,0,'the HEAD of a chain may be the stage cover');
  }
});

// ── the warning channel ───────────────────────────────────────────────
test('the warning channel', () => {
  {
    const doc=standsForDoc();
    const {status,envelope}=run(['-'],JSON.stringify(doc));
    assert.equal(status,0,'a document that only earns a warning is still one the Builder loads');
    assert.deepEqual(envelope.problems,[],'a warning is not a problem');
    assert.equal(must(envelope.warnings,'warnings').length,1,'the unannotated narration duplicate is reported once');
    assert.match(at(must(envelope.warnings,'warnings'),0),/duplicate_1/,'the warning names the pattern: '+JSON.stringify(envelope.warnings));
    assert.match(at(must(envelope.warnings,'warnings'),0),/standsFor/,'and says what is missing from it');
    assert.match(at(must(envelope.warnings,'warnings'),0),/Left tensioner/,'and offers the candidate cart to vet');
  }
  {
    const annotated=standsForDoc();
    at(must(must(must(annotated.seq.stageTimelines,'stage timelines').stage_t,'stage_t').narrationDuplicates,'narration duplicates'),0).standsFor=['occ|left_body','occ|left_screw'];
    const {status,envelope}=run(['-'],JSON.stringify(annotated));
    assert.equal(status,0,'an annotated duplicate still loads');
    assert.deepEqual(envelope,{ok:true,problems:[]},'and prints no warnings key at all');
  }
  {
    // A cart holding an atom with no parts (core/empty-atom-lint.ts) loads and is named.
    const emptied=standsForDoc();
    at(must(must(must(emptied.seq.stageTimelines,'stage timelines').stage_t,'stage_t').narrationDuplicates,'narration duplicates'),0).standsFor=['occ|left_body','occ|left_screw'];
    emptied.seq.groups=[...must(emptied.seq.groups,'groups'),{id:'grp_old_plate',name:'Old pooled plate',members:[]}];
    must(at(must(emptied.seq.carts,'carts'),0).history[0],'first event').add=['grp_right_body','grp_right_screw','grp_old_plate'];
    const {status,envelope}=run(['-'],JSON.stringify(emptied));
    assert.equal(status,0,'a cart holding an empty atom is still one the Builder loads');
    assert.deepEqual(envelope.problems,[],'and it is not a problem');
    assert.equal(must(envelope.warnings,'warnings').length,1,'the empty atom is reported once: '+JSON.stringify(envelope.warnings));
    assert.match(at(must(envelope.warnings,'warnings'),0),/^cart cart_right: .*grp_old_plate.*no parts, at t_s01 to x_s01\./,'naming the cart, the atom and the steps it is held');
  }

  fs.rmSync(dir,{recursive:true,force:true});
});

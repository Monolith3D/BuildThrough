// Free camera turns an older graph stores ({r: [x,y,z,w]} that no gizmo click makes): they read and play as written,
// so a released guide keeps playing, and they stand as VIEW_NOT_GIZMO findings naming the nearest gizmo views. No
// write stores one (server/joins/views.ts writtenCamera), and the guide gate holds every effective view to the gizmo.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeCamera,normalizeJoin,normalizeVar} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {applyStepViews,coverTileProblems,presentationProblems,storedRuleBreakingViews,writtenCamera} from '../../server/joins/views.ts';
import {checkCameras,gateContext} from '../../server/joins/gate.ts';
import {clickCell,gizmoView,gizmoViewName,nearestCoverViews,nearestGizmoViews,qaxis,qmul,viewLevel} from '../../core/gizmo-views.ts';
import type {Quat} from '../../core/gizmo-views.ts';
import type {Vec3} from '../../server/joins/vec.ts';

/** A turn between the cube's cells: a drag on the cube, upright, which no click makes. */
const saved=clickCell([0,0,0,1],23,67);
function fixture(view:unknown={r:saved},reason:string|undefined='Look along the seating opening between preset directions') {
  const problems:Problem[]=[],g=emptyGraph('saved-view');
  const occ=new Map<string,Occurrence>(['body','insert'].map((id,i)=>{const at:Vec3=[0,0,i*4],box={min:[-2,-2,i*4-2] as Vec3,max:[2,2,i*4+2] as Vec3};return [id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,0],[0,1,0,0],[0,0,1,at[2]],[0,0,0,1]],box,local:{min:[-2,-2,-2],max:[2,2,2]},center:at,fastener:null,deflection:null}];}));
  const samples:Sample[]=[{key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)}];
  const project={dataset:g.dataset,projectId:g.dataset,root:process.cwd(),occ,samples,checkSamples:new Map(samples.map(s=>[s.key,s])),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),references:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',omitted:new Set()} as unknown as Project;
  const join=normalizeJoin({id:'fit',chapter:'Fit',base:{part:{occ:['body']}},inputs:[{part:{occ:['insert']},how:{kind:'place',dir:'+z',distance:20}}]},problems);assert.ok(join);g.joins=[join];
  // As an older graph stores it: read, never written (normalizeCamera is the read of a stored camera).
  const camera=normalizeCamera({view,...(reason?{reason}:{})},'fit',problems);g.presentation={steps:{fit:{title:'Fit the insert',camera}}};
  return {problems,g,project,camera};
}

test('a stored free turn reads and plays as written, and stands as a finding naming the nearest gizmo views',()=>{
  assert.equal(gizmoViewName(saved),null);assert.equal(viewLevel(saved).level,true);
  const {problems,g,project}=fixture();assert.deepEqual(problems,[]);
  const model=buildModel(project,g),out=compileGraph(model);
  const seq=out.doc['seq'] as {steps:{views?:Record<string,{r:number[]}>}[]};assert.deepEqual(seq.steps[0]?.views?.['0']?.r,saved,'played as written: a released guide is unchanged');
  const found=presentationProblems(g).filter(p=>p.code==='VIEW_NOT_GIZMO');
  assert.equal(found.length,1);assert.equal(found[0]?.join,'fit');assert.equal(found[0]?.warning,undefined,'a standing finding, not a warning');
  const nearest=nearestGizmoViews(saved).map(v=>v.name);
  assert.deepEqual(found[0]?.alternatives,nearest);assert.match(String(found[0]?.message),new RegExp(`Nearest: ${String(nearest[0]).replace(/[+()]/g,'\\$&')}`));
  assert.deepEqual([...storedRuleBreakingViews(g).keys()],['presentation.steps.fit.camera.view']);
  // The gate holds every effective view to the gizmo: an authored free turn is no exception.
  assert.ok(checkCameras(gateContext(out.doc,g,{model})).some(p=>p.code==='VIEW_NOT_GIZMO'));
});

test('a stored turn that is a gizmo view stands no finding, a leaning free turn also warns, and covers and heads are judged too',()=>{
  const front=gizmoView('FRONT') as Quat;
  const near=fixture({r:qmul(qaxis([0,1,0],0.2*Math.PI/180),front)});
  assert.ok(!presentationProblems(near.g).some(p=>p.code==='VIEW_NOT_GIZMO'),'within the name tolerance it is a gizmo view');
  assert.ok(!storedRuleBreakingViews(near.g).size);
  const tilted=fixture({r:qmul(qaxis([0,0,1],0.4),saved)});assert.deepEqual(tilted.problems,[]);
  const codes=presentationProblems(tilted.g).map(p=>p.code);assert.ok(codes.includes('VIEW_NOT_LEVEL')&&codes.includes('VIEW_NOT_GIZMO'));
  const cover=fixture('FRONT'),coverStep=cover.g.presentation.steps?.fit;assert.ok(coverStep);
  coverStep.camera=normalizeCamera({view:'FRONT',reason:'r',cover:{view:{r:saved}},heads:{'1':{view:{r:saved},reason:'r'}}},'fit',cover.problems);
  assert.ok(!presentationProblems(cover.g).some(p=>p.code==='COVER_NOT_SQUARE'),'a free cover turn is reported once, as not a gizmo view');
  assert.deepEqual(presentationProblems(cover.g).filter(p=>p.code==='VIEW_NOT_GIZMO').map(p=>p.message.split(' is ')[0]),['camera.cover.view of fit','camera.heads.1.view of fit']);
  for(const r of [[0,0,0,0],[0,0,0,2],[NaN,0,0,1],[0,0,1]])assert.ok(fixture({r}).problems.length>0);
});

test('a write stores only gizmo views: a quaternion that is one by its name, a free turn refused with the nearest views',()=>{
  const problems:Problem[]=[];
  const corner=gizmoView('FRONT+RIGHT+TOP') as Quat;
  const square=gizmoView('FRONT+TOP') as Quat;
  const camera=normalizeCamera({view:{r:qmul(qaxis([1,0,0],0.3*Math.PI/180),corner)},reason:'r',cover:{view:{r:square.map(v=>-v)}},heads:{'1':{view:'BACK+TOP',reason:'r'}}},'fit',problems);
  const written=writtenCamera(camera,'fit',problems);
  assert.deepEqual(problems,[]);
  assert.equal(written.view,'FRONT+RIGHT+TOP');assert.equal(written.cover?.view,'FRONT+TOP');assert.equal(written.heads?.['1']?.view,'BACK+TOP');
  assert.equal(typeof camera.view,'object','the camera given is left as it was');
  for(const leaf of [{view:{r:saved}},{cover:{view:{r:saved}}},{heads:{'2':{view:{r:saved},reason:'r'}}}]){
    const refused:Problem[]=[];
    writtenCamera(normalizeCamera({reason:'r',...leaf},'fit',refused),'fit',refused);
    assert.equal(refused.length,1,JSON.stringify(leaf));assert.equal(refused[0]?.code,'VIEW_NOT_GIZMO');
    // A cover names the nearest views a cover may take.
    assert.deepEqual(refused[0]?.alternatives,('cover' in leaf?nearestCoverViews(saved):nearestGizmoViews(saved)).map(v=>v.name));
    assert.match(String(refused[0]?.message),/a write stores only gizmo views\. Nearest: /);
  }
  // A shared view value too: a gizmo quaternion is stored by its name, a free turn is refused with the nearest views.
  const vars:Problem[]=[];
  assert.equal(normalizeVar({type:'view',value:{r:corner},why:'one corner view'},'corner',vars)?.value,'FRONT+RIGHT+TOP');
  assert.equal(normalizeVar({type:'view',value:{r:saved},why:'one corner view'},'corner',vars),null);
  assert.match(String(vars[0]?.message),/Nearest gizmo views: /);
});

test('links land on gizmo views: a mirrored gizmo source names the mirrored gizmo view, a free source carries its finding',()=>{
  const entry=(key:string,camera?:Record<string,unknown>)=>({step:{key,stageId:'bench'} as Record<string,unknown>,join:{id:key},follower:false,camera});
  for(const view of ['FRONT+RIGHT+TOP','FRONT+LEFT','BACK+RIGHT+TOP','TOP@R90']){
    const entries=[entry('source',{view}),entry('mirror',{orientationLink:{join:'source',transform:'mirror-yz'},zoom:1.2})];
    const problems=applyStepViews(entries);
    assert.deepEqual(problems.filter(p=>p.code==='VIEW_NOT_GIZMO'),[],view);
    const r=(entries[1]?.step['views'] as Record<string,{r:Quat}>|undefined)?.['0']?.r;
    assert.ok(r&&gizmoViewName(r),`${view}: the mirrored view is a gizmo view`);
  }
  const entries=[entry('source',{view:{r:saved}}),entry('exact',{orientationLink:{join:'source',transform:'identity'},zoom:1.1})];
  const problems=applyStepViews(entries);
  assert.ok(problems.some(p=>p.code==='VIEW_NOT_GIZMO'&&p.join==='exact'&&/follows the view of source/.test(p.message)));
  assert.deepEqual((entries[1]?.step['views'] as Record<string,{r:Quat}>|undefined)?.['0']?.r,saved,'played as written');
});

test('direction, zoom and a failed link: each value carries on by itself in its stage',()=>{
  type View={r:Quat;z:number};
  const entry=(key:string,stageId:string,camera?:Record<string,unknown>)=>({step:{key,stageId} as Record<string,unknown>,join:{id:key},follower:false,camera});
  const entries=[entry('close','one',{view:'FRONT+RIGHT+TOP',zoom:1.75}),entry('turned','one',{view:'FRONT+LEFT'}),entry('blank','one'),entry('nearer','one',{zoom:0.6}),entry('again','one',{view:'FRONT+TOP'}),
    entry('opens','two',{view:'FRONT+TOP'}),entry('linked','two',{orientationLink:{join:'close',transform:'identity'}}),
    entry('lost','three',{orientationLink:{join:'nowhere',transform:'identity'},cover:{zoom:0.65}})];
  const problems=applyStepViews(entries);
  const view=(key:string)=>(entries.find(e=>e.step['key']===key)?.step['views'] as Record<string,View>|undefined)?.['0'];
  // A direction written without a zoom keeps the zoom before it in its stage, a zoom written alone keeps the direction.
  assert.deepEqual([view('close')?.z,view('turned')?.z,view('blank'),view('nearer')?.z,view('again')?.z],[1.75,1.75,undefined,0.6,0.6]);
  assert.deepEqual(view('nearer')?.r,view('turned')?.r);
  // A stage starts over: a direction alone opens at zoom 1. A link plays its source's direction and zoom.
  assert.equal(view('opens')?.z,1);
  assert.deepEqual(entries[6]?.step['orientationLink'],{stepKey:'close',transform:'identity'});
  // A link plays the zoom its source plays, a carried one too, and the step after it carries that zoom on.
  const carried=[entry('close','one',{view:'FRONT+RIGHT+TOP',zoom:1.75}),entry('turned','one',{view:'FRONT+LEFT'}),entry('same','two',{orientationLink:{join:'turned',transform:'identity'},heads:{}}),entry('after','two',{view:'FRONT+TOP'})];
  assert.deepEqual(applyStepViews(carried),[]);
  assert.equal((carried[3]?.step['views'] as Record<string,View>|undefined)?.['0']?.z,1.75);
  // The same where the link comes first in play order and its source later.
  const ahead=[entry('same','one',{orientationLink:{join:'turned',transform:'identity'},heads:{}}),entry('after','one',{view:'FRONT+TOP'}),entry('close','two',{view:'FRONT+RIGHT+TOP',zoom:1.75}),entry('turned','two',{view:'FRONT+LEFT'})];
  assert.deepEqual(applyStepViews(ahead),[]);
  assert.equal((ahead[1]?.step['views'] as Record<string,View>|undefined)?.['0']?.z,1.75);
  // A mirror the gizmo does not make is no link: its step carries on, and its source keeps the zoom it carries on itself.
  const odd=[entry('close','one',{view:'FRONT',zoom:1.75}),entry('bent','one',{orientationLink:{join:'level',transform:'mirror-yz'},heads:{}}),entry('level','one',{view:'HOME'})];
  assert.deepEqual(applyStepViews(odd).map(p=>[p.code,p.join]),[['CAMERA_LINK_INVALID','bent']]);
  assert.deepEqual([odd[1]?.step['views'],(odd[2]?.step['views'] as Record<string,View>|undefined)?.['0']?.z],[undefined,1.75]);
  // A link that cannot be followed is told, and its step is one without a direction: it opens its stage from home, so
  // its zoom-only cover has a direction to be seen from.
  assert.deepEqual(problems.map(p=>[p.code,p.join]),[['CAMERA_LINK_INVALID','lost']]);
  assert.deepEqual(view('lost'),{r:gizmoView('HOME'),f:0,z:1} as unknown as View);
  assert.equal((entries[7]?.step['cover'] as {views?:Record<string,View>}|undefined)?.views?.['0']?.z,0.65);
});

test('a stage cover is seen square: a write refuses any other, a stored one and a played tile stand as COVER_NOT_SQUARE',()=>{
  const reason='The tile this test fixes';
  // A write: a cover view that is a gizmo view but not square is refused with the nearest cover views. Step views keep the whole gizmo set.
  for(const view of ['FRONT+RIGHT+TOP','FRONT+LEFT','FRONT@R90','TOP spin-left',{r:gizmoView('BACK+LEFT+TOP')}]){
    const problems:Problem[]=[];
    writtenCamera(normalizeCamera({view:'FRONT+RIGHT+TOP',reason,cover:{view}},'fit',problems),'fit',problems);
    assert.deepEqual(problems.map(p=>p.code),['COVER_NOT_SQUARE'],JSON.stringify(view));
    assert.deepEqual(problems[0]?.alternatives,nearestCoverViews(typeof view==='string'?view:view.r as Quat).map(v=>v.name));
    assert.match(String(problems[0]?.message),/horizontal edges stay horizontal in the rectangular tile\. Nearest: /);
  }
  const ok:Problem[]=[];
  const written=writtenCamera(normalizeCamera({view:'FRONT+RIGHT+TOP',reason,cover:{view:{r:gizmoView('LEFT+TOP')}}},'fit',ok),'fit',ok);
  assert.deepEqual(ok,[]);assert.equal(written.cover?.view,'LEFT+TOP');assert.equal(written.view,'FRONT+RIGHT+TOP');
  const freeCover:Problem[]=[];
  writtenCamera(normalizeCamera({reason,cover:{view:{r:saved}}},'fit',freeCover),'fit',freeCover);
  assert.deepEqual(freeCover.map(p=>p.code),['VIEW_NOT_GIZMO']);assert.deepEqual(freeCover[0]?.alternatives,nearestCoverViews(saved).map(v=>v.name),'a free cover turn names the nearest cover views');
  // A stored corner cover (an older graph's) reads, stands as COVER_NOT_SQUARE and is one a write must not add.
  const stored=fixture('FRONT'),step=stored.g.presentation.steps?.fit;assert.ok(step);
  step.camera=normalizeCamera({view:'FRONT',reason,cover:{view:'FRONT+RIGHT+TOP'}},'fit',stored.problems);assert.deepEqual(stored.problems,[]);
  const found=presentationProblems(stored.g).filter(p=>p.code==='COVER_NOT_SQUARE');
  assert.equal(found.length,1);assert.equal(found[0]?.join,'fit');assert.equal(found[0]?.warning,undefined);
  assert.deepEqual([...storedRuleBreakingViews(stored.g).keys()],['presentation.steps.fit.camera.cover.view']);
  // The tile a compiled guide plays: its cover's view, else the step's view, home where it has none.
  const tile=(cover:unknown,views:unknown)=>({seq:{stageTimelines:{s:{label:'Stage'}},steps:[{key:'js_fit',stageId:'s',isStageThumbnail:true,...(views?{views}:{}),...(cover?{cover:{views:cover}}:{})}]}});
  const joinOf=new Map([['js_fit','fit']]);
  const at=(name:string)=>({'0':{r:gizmoView(name),f:0,z:1}});
  assert.deepEqual(coverTileProblems(tile(at('FRONT+TOP'),at('FRONT+RIGHT+TOP')),joinOf,new Set()),[]);
  assert.deepEqual(coverTileProblems(tile(null,at('RIGHT')),joinOf,new Set()),[]);
  const played=coverTileProblems(tile(null,at('FRONT+RIGHT+TOP')),joinOf,new Set());
  assert.deepEqual(played.map(p=>[p.code,p.join]),[['COVER_NOT_SQUARE','fit']]);assert.match(played[0]?.message??'',/the stage tile of "Stage" \(js_fit\) shows "FRONT\+RIGHT\+TOP"/);
  assert.equal(coverTileProblems(tile(null,null),joinOf,new Set()).length,1,'home is a corner view');
  assert.deepEqual(coverTileProblems(tile(at('FRONT+LEFT'),null),joinOf,new Set(['fit'])),[],'an authored cover view is judged on the graph, once');
  // The guide gate holds every stage tile to the cover rule.
  const model=buildModel(stored.project,stored.g),out=compileGraph(model);
  assert.ok(checkCameras(gateContext(out.doc,stored.g,{model})).some(p=>p.code==='COVER_NOT_SQUARE'));
});

// Free camera turns an older graph stores ({r: [x,y,z,w]} that no gizmo click makes): they read and play as written,
// so a released guide keeps playing, and they stand as VIEW_NOT_GIZMO findings naming the nearest gizmo views. No
// write stores one (server/joins/views.ts writtenCamera).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {emptyGraph,normalizeCamera,normalizeJoin,normalizeVar} from '../../server/joins/model.ts';
import type {Problem} from '../../server/joins/model.ts';
import type {Occurrence,Project,Sample} from '../../server/joins/project.ts';
import {buildModel} from '../../server/joins/resolve.ts';
import {compileGraph} from '../../server/joins/compile.ts';
import {coverTileProblems,presentationProblems,rowLooks,storedRuleBreakingViews,writtenCamera} from '../../server/joins/views.ts';
import type {ViewRow} from '../../server/joins/views.ts';
import {clickCell,gizmoView,gizmoViewName,nearestCoverViews,nearestGizmoViews,qaxis,qmul,viewLevel} from '../../core/gizmo-views.ts';
import type {Quat} from '../../core/gizmo-views.ts';
import type {Vec3} from '../../server/joins/vec.ts';

/** A turn between the cube's cells: a drag on the cube, upright, which no click makes. */
const saved=clickCell([0,0,0,1],23,67);
function fixture(view:unknown={r:saved},reason:string|undefined='Look along the seating opening between preset directions') {
  const problems:Problem[]=[],g=emptyGraph('saved-view');
  const occ=new Map<string,Occurrence>(['body','insert'].map((id,i)=>{const at:Vec3=[0,0,i*4],box={min:[-2,-2,i*4-2] as Vec3,max:[2,2,i*4+2] as Vec3};return [id,{key:'occ|'+id,occId:id,geomId:id,name:id,path:[id],scope:[],world:[[1,0,0,0],[0,1,0,0],[0,0,1,at[2]],[0,0,0,1]],box,local:{min:[-2,-2,-2],max:[2,2,2]},center:at,fastener:null,deflection:null}];}));
  const samples:Sample[]=[{key:'one',params:{},family:'one',label:'one',code:'one',evaluation:'one',occIds:new Set(occ.keys()),seatsHash:'one',stored:true,seat:id=>occ.get(id)}];
  const project={dataset:g.dataset,projectId:g.dataset,root:process.cwd(),occ,samples,checkSamples:new Map(samples.map(s=>[s.key,s])),space:{axes:[],dimensions:[]},connections:[],connectionsOf:new Map(),references:new Map(),evaluator:null,factsHash:'one',contentHash:'one',deflectionFile:'',background:new Set()} as unknown as Project;
  const join=normalizeJoin({id:'fit',chapter:'Fit',base:{part:{occ:['body']}},inputs:[{part:{occ:['insert']},how:{kind:'place',dir:'+z',distance:20}}]},problems);assert.ok(join);g.joins=[join];
  // As an older graph stores it: read, never written (normalizeCamera is the read of a stored camera).
  const camera=normalizeCamera({view,...(reason?{reason}:{})},'fit',problems);g.presentation={steps:{fit:{title:'Fit the insert',camera}}};
  return {problems,g,project,camera};
}

test('a stored free turn reads and plays as written, and stands as a finding naming the nearest gizmo views',()=>{
  assert.equal(gizmoViewName(saved),null);assert.equal(viewLevel(saved).level,true);
  const {problems,g,project}=fixture();assert.deepEqual(problems,[]);
  assert.deepEqual(compileGraph(buildModel(project,g)).guide.pages[0]?.view?.r,saved,'played as written: a released guide is unchanged');
  const found=presentationProblems(g).filter(p=>p.code==='VIEW_NOT_GIZMO');
  assert.equal(found.length,1);assert.equal(found[0]?.join,'fit');assert.equal(found[0]?.warning,undefined,'a standing finding, not a warning');
  const nearest=nearestGizmoViews(saved).map(v=>v.name);
  assert.deepEqual(found[0]?.alternatives,nearest);assert.match(String(found[0]?.message),new RegExp(`Nearest: ${String(nearest[0]).replace(/[+()]/g,'\\$&')}`));
  assert.deepEqual([...storedRuleBreakingViews(g).keys()],['presentation.steps.fit.camera.view']);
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

const row=(id:string,camera?:Record<string,unknown>,stage='one'):ViewRow=>({id,stage,label:stage,join:{id},follower:false,camera});
const looked=(...rows:ViewRow[])=>{const {looks,problems}=rowLooks(rows);return {problems,view:(id:string)=>{const at=rows.findIndex(own=>own.id===id),view=looks[at]?.view;assert.ok(view,id);return {...view,z:view.z??1};}};};

test('links land on gizmo views: a mirrored gizmo source names the mirrored gizmo view, a free source carries its finding',()=>{
  for(const view of ['FRONT+RIGHT+TOP','FRONT+LEFT','BACK+RIGHT+TOP','TOP@R90']){
    const {problems,view:seen}=looked(row('source',{view}),row('mirror',{orientationLink:{join:'source',transform:'mirror-yz'},zoom:1.2}));
    assert.deepEqual(problems.filter(p=>p.code==='VIEW_NOT_GIZMO'),[],view);
    assert.ok(gizmoViewName(seen('mirror')),`${view}: the mirrored view is a gizmo view`);
  }
  const {problems,view}=looked(row('source',{view:{r:saved}}),row('exact',{orientationLink:{join:'source',transform:'identity'},zoom:1.1}));
  assert.ok(problems.some(p=>p.code==='VIEW_NOT_GIZMO'&&p.join==='exact'&&/follows the view of source/.test(p.message)));
  assert.deepEqual(view('exact').r,saved,'played as written');
});

test('direction, zoom and a failed link: each value carries on by itself in its stage',()=>{
  const link=(join:string,transform='identity')=>({orientationLink:{join,transform}}),r=(name:string)=>gizmoView(name);
  const {problems,view}=looked(row('close',{view:'FRONT+RIGHT+TOP',zoom:1.75}),row('turned',{view:'FRONT+LEFT'}),row('blank'),row('nearer',{zoom:0.6}),row('again',{view:'FRONT+TOP'}),
    row('opens',{view:'FRONT+TOP'},'two'),row('linked',link('close'),'two'),row('lost',{...link('nowhere'),cover:{zoom:0.65}},'three'));
  // A direction written without a zoom keeps the zoom before it in its stage, a zoom written alone keeps the direction.
  assert.deepEqual(['close','turned','blank','nearer','again'].map(id=>view(id).z),[1.75,1.75,1.75,0.6,0.6]);
  assert.deepEqual([view('blank').r,view('nearer').r],[r('FRONT+LEFT'),r('FRONT+LEFT')]);
  // A stage starts over: a direction alone opens at zoom 1. A link plays its source's direction and zoom.
  assert.equal(view('opens').z,1);
  assert.deepEqual(view('linked'),view('close'));
  // A link plays the zoom its source plays, a carried one too, and the step after it carries that zoom on.
  const source=(stage:string)=>[row('close',{view:'FRONT+RIGHT+TOP',zoom:1.75},stage),row('turned',{view:'FRONT+LEFT'},stage)],same=(stage:string)=>[row('same',link('turned'),stage),row('after',{view:'FRONT+TOP'},stage)];
  // The same where the link comes first in play order and its source later.
  for(const rows of [[...source('one'),...same('two')],[...same('one'),...source('two')]]){
    const linked=looked(...rows);
    assert.deepEqual([linked.problems,linked.view('after').z],[[],1.75]);
  }
  // A mirror the gizmo does not make is no link: its step carries on, and its source keeps the zoom it carries on itself.
  const odd=looked(row('close',{view:'FRONT',zoom:1.75}),row('bent',link('level','mirror-yz')),row('level',{view:'HOME'}));
  assert.deepEqual(odd.problems.map(p=>[p.code,p.join]),[['CAMERA_LINK_INVALID','bent']]);
  assert.deepEqual([odd.view('bent'),odd.view('level').z],[odd.view('close'),1.75]);
  // A link that cannot be followed is told, and its step is one without a direction: it opens its stage from home.
  assert.deepEqual(problems.map(p=>[p.code,p.join]),[['CAMERA_LINK_INVALID','lost']]);
  assert.deepEqual(view('lost'),{r:r('HOME'),z:1});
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
  const tile=(name:string|undefined,authored:string[]=[])=>coverTileProblems([{id:'js_fit',join:'fit',stage:'Stage',view:name===undefined?undefined:{r:gizmoView(name) as Quat}}],new Set(authored));
  assert.deepEqual([tile('FRONT+TOP'),tile('RIGHT')],[[],[]]);
  const [played]=tile('FRONT+RIGHT+TOP');
  assert.deepEqual([played?.code,played?.join],['COVER_NOT_SQUARE','fit']);assert.match(played?.message??'',/the stage tile of "Stage" \(js_fit\) shows "FRONT\+RIGHT\+TOP"/);
  assert.deepEqual(tile('FRONT+LEFT',['fit']),[],'an authored cover view is judged on the graph, once');
  // Every stage tile of a guide is held to the rule, one seen from its step's own corner view too.
  step.camera=normalizeCamera({view:'FRONT+RIGHT+TOP',reason,cover:{}},'fit',stored.problems);
  assert.ok(compileGraph(buildModel(stored.project,stored.g)).errors.some(p=>p.code==='COVER_NOT_SQUARE'));
});

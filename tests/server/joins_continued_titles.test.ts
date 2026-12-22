import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertAuthoredCopy,validateCopy} from '../../server/joins/copy.ts';
import {guideOf} from '../../core/guide.support.ts';
import {emptyGraph,Refused} from '../../server/joins/model.ts';
import type {Project} from '../../server/joins/project.ts';
const project={dataset:'example',projectId:'example',space:{axes:[],dimensions:[]},samples:[],occ:new Map()} as unknown as Project;
function graph(){
 const g=emptyGraph('example');
 g.joins=[{id:'first',verb:'actuate',chapter:'Work',base:{result:'rest'},motion:{kind:'translate',dir:'+x',distance:10}},{id:'second',verb:'actuate',chapter:'Work',base:{result:'first'},motion:{kind:'translate',dir:'-x',distance:10}}];
 g.presentation={steps:{first:{title:'Move the carriage'},second:{title:'Return the carriage',continues:'first'}}};
 return g;
}
test('a continued instruction may retain its existing head title',()=>{const g=graph();assert.doesNotThrow(()=>assertAuthoredCopy({op:'set-text',id:'second',title:'Move the carriage'},project,g));});
test('editing the head may match the title already carried by its follower',()=>{const g=graph();g.presentation.steps={...g.presentation.steps,second:{title:'Move the carriage',continues:'first'}};assert.doesNotThrow(()=>assertAuthoredCopy({op:'set-text',id:'first',title:'Move the carriage'},project,g));});
test('independent neighboring actions still require distinct titles',()=>{const g=graph();g.presentation.steps={...g.presentation.steps,second:{title:'Return the carriage'}};assert.throws(()=>assertAuthoredCopy({op:'set-text',id:'second',title:'Move the carriage'},project,g),Refused);});
test('a continuation naming an unrelated instruction cannot excuse duplication',()=>{const g=graph();g.presentation.steps={...g.presentation.steps,second:{title:'Return the carriage',continues:'unrelated'}};assert.throws(()=>assertAuthoredCopy({op:'set-text',id:'second',title:'Move the carriage'},project,g),Refused);});
test('the compiled title law still distinguishes a continuation from a new action',()=>{
 const repeats=(follows:boolean)=>validateCopy(guideOf(['a','b'].map(id=>({id,title:'Move the carriage',stage:'Work',shows:[id],...(follows&&id==='b'?{follows:true as const}:{})})))).filter(p=>p.rule==='REPEATED_TITLE').length;
 assert.deepEqual([repeats(true),repeats(false)],[0,1]);
});

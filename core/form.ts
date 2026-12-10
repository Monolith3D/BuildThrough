import { BUILDER_DOCS_STATE, beginFormLoad, setBuilderDocs } from './state-builder-docs.js';
import { PROJECT_STATE } from './state-project.js';
import { bundleLacksData, fetchData, staticBundleId } from './data-transport.js';
import { loadResponse } from './save-response.js';

export type TreeRoute=Record<string,string>;
export interface FormRoute { tree?:TreeRoute }
export type GuideAnswerValue=string|{answer?:string;answers?:string[];id?:string;values?:Record<string,string>};
export type GuideAnswers=Record<string,GuideAnswerValue>;

function stringRecord(value:unknown):value is Record<string,string>{
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.values(value).every(entry=>typeof entry==='string');
}

export function isGuideAnswerValue(value:unknown):value is GuideAnswerValue{
  if(typeof value==='string') return true;
  if(!value||typeof value!=='object'||Array.isArray(value)) return false;
  return (!('answer' in value)||value.answer===undefined||typeof value.answer==='string')
    &&(!('answers' in value)||value.answers===undefined||Array.isArray(value.answers)&&value.answers.every(entry=>typeof entry==='string'))
    &&(!('id' in value)||value.id===undefined||typeof value.id==='string')
    &&(!('values' in value)||value.values===undefined||stringRecord(value.values));
}
type GuideConditionExpected=unknown;
export interface GuideCondition { all?:GuideCondition[];allOf?:GuideCondition[];any?:GuideCondition[];anyOf?:GuideCondition[];not?:GuideCondition;[questionId:string]:GuideConditionExpected }
type FormQuestionTreeCellState='need'|'out';
type FormQuestionTreeCells=Record<string,Record<string,FormQuestionTreeCellState>>;
export interface FormQuestionTreeRule { id:string;questionId:string;answerId?:string;cells:FormQuestionTreeCells }
interface FormQuestionTree { version:1;rules:FormQuestionTreeRule[] }
export interface FormAnswer {
  id:string;label?:string;note?:string;impact?:string;tags?:string[];showWhen?:GuideCondition;route?:FormRoute;set?:unknown;cardIds?:string[];
  rail?:number;default?:boolean;initial?:boolean;selected?:boolean;
}
export interface FormField { id:string;label?:string;suffix?:string;placeholder?:string;maxLength?:number;format?:'digits'|'text';required?:boolean }
interface FormRailBinding { x?:string;y?:string;offset?:number }
export interface FormQuestion {
  id:string;type?:string;label?:string;short?:string;body?:string;required?:boolean;answerPool?:string;
  answerIds?:string[];answers?:FormAnswer[];showWhen?:GuideCondition;
  fields?:FormField[];unit?:string;rail?:FormRailBinding;
  phase?:string;
  answerTagsAll?:string[];answerTagsAny?:string[];answerTagsNotAny?:string[];
  answerOverrides?:Record<string,Partial<FormAnswer>>;
}
interface FormQuestionProtocol { use?:string;explains?:string }
export interface RecommendationCase { approved?:boolean;answers?:Record<string,unknown>;route?:FormRoute;cardIds?:string[] }
interface RecommendationCard { id:string;title?:string;body?:string;kind?:string;note?:string }
export interface FormRecommendationModel { strategy?:string;exportedAt?:string;status?:string;caseIds?:string[] }
export interface FormRecommendation { cases?:RecommendationCase[];cards?:RecommendationCard[];fallbackRoute?:FormRoute;fallbackCardIds?:string[];model?:FormRecommendationModel }
export interface FormDocument {
  version:number;_rev:number;title:string;intro:string;questions:FormQuestion[];route?:FormRoute;
  answerPools?:Record<string,FormAnswer[]>;questionTree?:FormQuestionTree;recommendation?:FormRecommendation;
  questionProtocol?:Record<string,FormQuestionProtocol>;
}
export interface FormLoadStatus { reason:string;detail:string;source:string;loaded:boolean;blocksSave:boolean }

function formSkeleton(){
  return {version:1, _rev:0, title:'', intro:'', questions:[]};
}

function formDoc(doc:unknown):FormDocument{
  return formDocValid(doc)
    ? doc
    : formSkeleton();
}

function formDocValid(doc:unknown):doc is FormDocument{
  return !!(doc && typeof doc === 'object' && Array.isArray((doc as {questions?:unknown}).questions));
}

function loadMessage(e:unknown){
  return e instanceof Error?e.message:String(e||'unknown error');
}

function setFormLoadStatus(status:FormLoadStatus|null|undefined){
  setBuilderDocs('_formLoadStatus', status||{reason:'loaded', detail:'', source:'api', loaded:true, blocksSave:false});
}

function blockedStatus(reason:string, detail:string, source='skeleton'):FormLoadStatus{
  return {reason, detail:detail||'', source, loaded:false, blocksSave:true};
}

function formDataset(){
  return PROJECT_STATE.DS && PROJECT_STATE.DS.seq ? PROJECT_STATE.DS.seq : '';
}

function formPath(){
  if(PROJECT_STATE.DS && PROJECT_STATE.DS.form) return PROJECT_STATE.DS.form;
  const ds=formDataset();
  return ds ? 'variants/_forms/'+encodeURIComponent(ds)+'.json' : null;
}

export async function loadForm(){
  const load=beginFormLoad(),dataset=PROJECT_STATE.DS,ds=formDataset(),fp=formPath();
  const prior=JSON.stringify(BUILDER_DOCS_STATE.FORM);
  const owns=()=>load.current()&&dataset===PROJECT_STATE.DS&&ds===formDataset()&&fp===formPath()&&prior===JSON.stringify(BUILDER_DOCS_STATE.FORM);
  let doc:unknown=null;
  let failure='';
  let source='';
  if(ds&&!staticBundleId()){
    try{
      const r=await fetch('/load-form?dataset='+encodeURIComponent(ds), {cache:'no-store'});
      if(r.ok){
        const j=loadResponse(await r.json());
        if(j.ok){ doc=j.doc; source='api'; }
        else failure=j.error||'load-form returned not ok';
      } else {
        failure='load-form HTTP '+r.status;
      }
    }catch(e){ if(owns()) setBuilderDocs('formLoadError', e); failure=loadMessage(e); }
  }
  if(!owns()) return BUILDER_DOCS_STATE.FORM;
  if(!doc && fp && (failure||staticBundleId()) && !bundleLacksData(fp)){
    try{
      const r=await fetchData(fp);
      if(r.ok){ doc=await r.json(); source='static'; }
      else if(!failure&&staticBundleId()) failure='form file HTTP '+r.status;
    }catch(e){ if(!failure) failure=loadMessage(e); }
  }
  if(!owns()) return BUILDER_DOCS_STATE.FORM;
  if(doc && !formDocValid(doc)){
    setBuilderDocs('FORM', formSkeleton());
    setFormLoadStatus(blockedStatus('invalid-doc', 'guided form data had an invalid shape', source||'unknown'));
    return BUILDER_DOCS_STATE.FORM;
  }
  setBuilderDocs('FORM', formDoc(doc));
  if(doc && source==='api') setFormLoadStatus({reason:'loaded', detail:'', source:'api', loaded:true, blocksSave:false});
  else if(doc && source==='static') setFormLoadStatus({reason:failure?'static-fallback':'loaded-static', detail:failure, source:'static', loaded:true, blocksSave:false});
  else if(failure) setFormLoadStatus(blockedStatus('load-error', failure));
  else setFormLoadStatus({reason:'missing-durable', detail:'', source:'skeleton', loaded:false, blocksSave:false});
  return BUILDER_DOCS_STATE.FORM;
}

export function activeForm(){
  return BUILDER_DOCS_STATE.FORM && typeof BUILDER_DOCS_STATE.FORM === 'object' && Array.isArray(BUILDER_DOCS_STATE.FORM.questions) ? BUILDER_DOCS_STATE.FORM : null;
}

export function formQuestionAnswers(form:FormDocument|null|undefined,question:FormQuestion|null|undefined):FormAnswer[]{
  if(!question) return [];
  const pools=form&&form.answerPools&&typeof form.answerPools==='object'?form.answerPools:{};
  const poolId=question.answerPool;
  const source=poolId&&Array.isArray(pools[poolId])?pools[poolId]:Array.isArray(question.answers)?question.answers:[];
  const answerIds=question.answerIds;
  const wanted=Array.isArray(answerIds)&&answerIds.length?new Set(answerIds):null;
  return source.filter(answer=>answer&&(!wanted||wanted.has(answer.id)));
}

export function formDefaultTreeRoute(){
  const doc=activeForm();
  const route = doc && doc.route && typeof doc.route === 'object' ? doc.route : null;
  const tree = route && route.tree && typeof route.tree === 'object' ? route.tree : null;
  return tree || {};
}

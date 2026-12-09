import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { formQuestionAnswers } from './form.js';
import type {
  FormAnswer,FormDocument,FormQuestion,FormRecommendation,FormRoute,GuideAnswers,GuideAnswerValue,
  GuideCondition,RecommendationCase,TreeRoute
} from './form.js';
import { questionTreeAnswerVisible, questionTreeEffectiveAnswers, questionTreeQuestionVisible } from './question-tree.js';

interface GuideQuestionOptions { phase?:string;onlyUnanswered?:boolean }
interface ValidateRouteOptions { requireComplete?:boolean }
interface RecommendationOptions { form?:FormDocument|null;guideAnswers?:GuideAnswers }
interface GuideAxisValue { code:string;label?:string }
interface GuideAxis { id:string;values?:GuideAxisValue[] }
interface GuideRecommendationResult {
  status:'needs_review'|'matched'|'fallback';route:{tree:TreeRoute};routeLabel:string;cardIds:string[];variables:Record<string,string>;
}
const EMPTY_FORM:FormDocument={version:1,_rev:0,title:'',intro:'',questions:[]};

const formDoc=(form:FormDocument|null|undefined):FormDocument=>form&&typeof form==='object'?form:EMPTY_FORM;
const questions=(form:FormDocument|null|undefined):FormQuestion[]=>formDoc(form).questions;
const recommendation=(form:FormDocument|null|undefined):FormRecommendation=>formDoc(form).recommendation||{};

function answerIds(value:GuideAnswerValue|null|undefined):string[]{
  if(value==null) return [];
  if(Array.isArray(value)) return value.map(String);
  if(typeof value==='object'){
    const raw:unknown[]=[];
    if(Array.isArray(value.answers)) raw.push(...value.answers);
    if(value.answer!=null) raw.push(value.answer);
    if(value.id!=null) raw.push(value.id);
    return [...new Set(raw.map(String))];
  }
  return [String(value)];
}

function conditionValues(value:unknown):string[]{
  if(Array.isArray(value)) return value.map(String);
  return value==null||value===''?[]:[String(value)];
}

function conditionMatches(condition:GuideCondition|null|undefined,answers:GuideAnswers):boolean{
  if(!condition) return true;
  if(Array.isArray(condition)) return condition.every((item:GuideCondition)=>conditionMatches(item,answers));
  if(typeof condition!=='object') return true;
  const all=Array.isArray(condition.all)?condition.all:Array.isArray(condition.allOf)?condition.allOf:null;
  const any=Array.isArray(condition.any)?condition.any:Array.isArray(condition.anyOf)?condition.anyOf:null;
  if(all&&!all.every(item=>conditionMatches(item,answers))) return false;
  if(any&&!any.some(item=>conditionMatches(item,answers))) return false;
  if(condition.not&&conditionMatches(condition.not,answers)) return false;
  return Object.entries(condition).filter(([questionId])=>!['all','allOf','any','anyOf','not'].includes(questionId)).every(([questionId,expected])=>{
    const selected=new Set(answerIds(answers&&answers[questionId]));
    if(Array.isArray(expected)) return expected.some(value=>selected.has(String(value)));
    if(expected&&typeof expected==='object'){
      const record=expected as Record<string,unknown>;
      const included=[...conditionValues(record.in),...conditionValues(record.answers),...conditionValues(record.answer),...conditionValues(record.id)];
      const excluded=conditionValues(record.notIn);
      if(included.length&&!included.some(value=>selected.has(value))) return false;
      if(excluded.some(value=>selected.has(value))) return false;
      return true;
    }
    return selected.has(String(expected));
  });
}

const GUIDE_DEFAULT_PHASE='direction';

export function guideQuestionPhase(question:FormQuestion|null|undefined){
  const phase=question&&typeof question.phase==='string'?question.phase.trim():'';
  return phase||GUIDE_DEFAULT_PHASE;
}

export function visibleGuideAnswers(question:FormQuestion|null|undefined,form:FormDocument|null|undefined,guideAnswers:GuideAnswers):FormAnswer[]{
  const doc=formDoc(form),answers=guideAnswers||{};
  if(!question) return [];
  return formQuestionAnswers(doc,question).filter(answer=>{
    if(!answer) return false;
    const routed=questionTreeAnswerVisible(doc,question.id,answer.id,answers);
    return routed==null?conditionMatches(answer.showWhen,answers):routed;
  });
}

export function activeGuideQuestions(form:FormDocument|null|undefined,guideAnswers:GuideAnswers,opts:GuideQuestionOptions={}):FormQuestion[]{
  const doc=formDoc(form);
  const answers=questionTreeEffectiveAnswers(doc,guideAnswers||{});
  const phase=opts.phase&&opts.phase!=='all'?opts.phase:'';
  return questions(doc).filter(question=>{
    if(!question) return false;
    if(phase&&guideQuestionPhase(question)!==phase) return false;
    const routed=questionTreeQuestionVisible(doc,question.id,answers);
    return routed==null?conditionMatches(question.showWhen,answers):routed;
  }).filter(question=>{
    if(!opts.onlyUnanswered) return true;
    return answerIds(answers[question.id]).length===0;
  });
}

function routeTree(route:FormRoute|TreeRoute|null|undefined):TreeRoute{
  if(!route||typeof route!=='object') return {};
  return 'tree' in route&&route.tree&&typeof route.tree==='object'?{...route.tree}:{...route} as TreeRoute;
}

export function validateGuideRoute(route:FormRoute|TreeRoute|null|undefined,opts:ValidateRouteOptions={}){
  const tree=routeTree(route),errors:string[]=[],clean:TreeRoute={};
  const matrix=MATRIX_STATE.MAT;
  const axes:GuideAxis[]=matrix&&Array.isArray(matrix.axes)?matrix.axes:[];
  for(const [axisId,code] of Object.entries(tree)){
    const axis=axes.find(item=>item&&item.id===axisId);
    if(!axis){ errors.push(`unknown axis ${axisId}`); continue; }
    if(!(axis.values||[]).some(value=>value&&value.code===String(code))){ errors.push(`invalid value ${axisId}=${code}`); continue; }
    clean[axisId]=String(code);
  }
  if(opts.requireComplete) axes.forEach(axis=>{ if(clean[axis.id]==null) errors.push(`missing axis ${axis.id}`); });
  return {tree:clean,errors};
}

function selectedAnswerRecords(form:FormDocument|null|undefined,guideAnswers:GuideAnswers){
  const doc=formDoc(form),answers=questionTreeEffectiveAnswers(doc,guideAnswers||{});
  const out:Array<{question:FormQuestion;answer:FormAnswer}>=[];
  questions(doc).forEach(question=>{
    const selected=new Set(answerIds(answers[question.id]));
    visibleGuideAnswers(question,doc,answers).forEach(answer=>{ if(selected.has(String(answer.id))) out.push({question,answer}); });
  });
  return out;
}

export function guideAnswerRoutes(form:FormDocument|null|undefined,guideAnswers:GuideAnswers):TreeRoute[]{
  return selectedAnswerRecords(form,guideAnswers)
    .map(({answer})=>answer.route&&typeof answer.route==='object'&&answer.route.tree&&typeof answer.route.tree==='object'?answer.route.tree:null)
    .filter((tree):tree is TreeRoute=>!!tree&&!!Object.keys(tree).length);
}

function caseMatches(candidate:RecommendationCase|null|undefined,guideAnswers:GuideAnswers){
  if(!candidate||candidate.approved===false||!candidate.answers||typeof candidate.answers!=='object') return false;
  return Object.entries(candidate.answers).every(([questionId,expected])=>{
    const selected=new Set(answerIds(guideAnswers&&guideAnswers[questionId]));
    const wanted=Array.isArray(expected)?expected:[expected];
    return wanted.every(value=>selected.has(String(value)));
  });
}

function cfgSummary(tree:TreeRoute){
  const matrix=MATRIX_STATE.MAT;
  const axes:GuideAxis[]=matrix&&Array.isArray(matrix.axes)?matrix.axes:[];
  return axes.map(axis=>{ const value=(axis.values||[]).find(item=>item&&item.code===tree[axis.id]); return value?(value.label||value.code):''; }).filter(Boolean).join(' / ');
}

function guideCardVariables(form:FormDocument|null|undefined,guideAnswers:GuideAnswers){
  const vars:Record<string,string>={buildLabel:cfgSummary(CONFIGURATION_STATE.treeCfg||{}),configSummary:cfgSummary(CONFIGURATION_STATE.treeCfg||{})};
  selectedAnswerRecords(form,guideAnswers||{}).forEach(({question,answer})=>{ vars['answer.'+question.id]=answer.label||answer.id||''; });
  return vars;
}

export function resolveGuideRecommendation(opts:RecommendationOptions={}):GuideRecommendationResult{
  const form=formDoc(opts.form),answers=opts.guideAnswers||CONFIGURATION_STATE.guideAnswers||{},rec=recommendation(form);
  const cases=(Array.isArray(rec.cases)?rec.cases:[]).filter(candidate=>caseMatches(candidate,answers));
  const match=cases[0]||null;
  const fallback=rec.fallbackRoute&&typeof rec.fallbackRoute==='object'?rec.fallbackRoute:form.route;
  const checked=validateGuideRoute(match&&match.route?match.route:fallback||{}, {requireComplete:true});
  const answerCards=selectedAnswerRecords(form,answers).flatMap(({answer})=>Array.isArray(answer.cardIds)?answer.cardIds:[]);
  const baseCards=match&&Array.isArray(match.cardIds)?match.cardIds:Array.isArray(rec.fallbackCardIds)?rec.fallbackCardIds:[];
  const cardIds=[...new Set([...answerCards,...baseCards])];
  const summary=cfgSummary(checked.tree);
  return {
    status:checked.errors.length?'needs_review':match?'matched':Object.keys(checked.tree).length?'fallback':'needs_review',
    route:{tree:checked.tree},
    routeLabel:checked.errors.length?'Needs review':summary||'Recommended starting point',
    cardIds,
    variables:{...guideCardVariables(form,answers),buildLabel:summary,configSummary:summary}
  };
}

import { formQuestionAnswers, type FormAnswer, type FormDocument, type FormQuestion, type FormQuestionTreeRule, type GuideAnswers, type GuideAnswerValue } from './form.js';
import { at } from './checked.js';

function selectedAnswerIds(value:GuideAnswerValue|null|undefined):string[]{
  if(value==null) return [];
  if(Array.isArray(value)) return value.map(String);
  if(typeof value==='object'){
    const out:string[]=[];
    if(Array.isArray(value.answers)) value.answers.forEach(answer=>out.push(String(answer)));
    for(const field of ['answer','id'] as const) if(value[field]!=null&&value[field]!=='') out.push(String(value[field]));
    return [...new Set(out)];
  }
  return [String(value)];
}

export function questionTreeRulesFor(form:FormDocument|null|undefined,questionId:string,answerId?:string):FormQuestionTreeRule[]{
  const rules=form?.questionTree?.rules;
  if(!Array.isArray(rules)) return [];
  return rules.filter(rule=>rule&&rule.questionId===questionId&&(answerId?rule.answerId===answerId:!rule.answerId));
}

function questionTreeAnswerRuleCount(form:FormDocument|null|undefined,questionId:string):number{
  const rules=form?.questionTree?.rules;
  return Array.isArray(rules)?rules.filter(rule=>rule&&rule.questionId===questionId&&!!rule.answerId).length:0;
}

export function questionTreeRuleMatches(rule:FormQuestionTreeRule,answers:GuideAnswers):boolean{
  return Object.entries(rule.cells||{}).every(([sourceQuestionId,states])=>{
    const selected=new Set(selectedAnswerIds(answers?.[sourceQuestionId])),required=Object.keys(states||{}).filter(id=>states[id]==='need'),excluded=Object.keys(states||{}).filter(id=>states[id]==='out');
    if(required.length&&!required.some(id=>selected.has(id))) return false;
    return !excluded.some(id=>selected.has(id));
  });
}

export function questionTreeAnswerVisible(form:FormDocument|null|undefined,questionId:string,answerId:string,answers:GuideAnswers):boolean|null{
  const rules=questionTreeRulesFor(form,questionId,answerId);
  return rules.length?rules.some(rule=>questionTreeRuleMatches(rule,answers||{})):null;
}

function formQuestion(form:FormDocument|null|undefined,questionId:string):FormQuestion|null{
  const listed=form?.questions, questions=Array.isArray(listed)?listed:[];
  return questions.find(question=>question&&question.id===questionId)||null;
}

interface QuestionTreeRetirement { routed:boolean;surviving:FormAnswer[];retired:boolean;implied:FormAnswer|null }

export function questionTreeRetirement(form:FormDocument|null|undefined,questionId:string,answers:GuideAnswers):QuestionTreeRetirement{
  const question=formQuestion(form,questionId);
  const pool=question?formQuestionAnswers(form,question):[];
  const routed=questionTreeAnswerRuleCount(form,questionId)>0;
  if(!question||!pool.length||!routed) return {routed,surviving:pool,retired:false,implied:null};
  const surviving=pool.filter(answer=>questionTreeAnswerVisible(form,questionId,answer.id,answers)!==false);
  if(!surviving.length) return {routed,surviving,retired:true,implied:null};
  const forced=surviving.length===1&&(question.type||'single')!=='multi';
  return {routed,surviving,retired:forced,implied:forced?at(surviving,0):null};
}

export function questionTreeQuestionVisible(form:FormDocument|null|undefined,questionId:string,answers:GuideAnswers):boolean|null{
  const state=answers||{};
  const rules=questionTreeRulesFor(form,questionId);
  if(rules.length&&!rules.some(rule=>questionTreeRuleMatches(rule,state))) return false;
  const retirement=questionTreeRetirement(form,questionId,state);
  if(retirement.retired) return false;
  return rules.length||retirement.routed?true:null;
}

export function questionTreeImpliedAnswers(form:FormDocument|null|undefined,answers:GuideAnswers):Record<string,string>{
  const listed=form?.questions, questions=Array.isArray(listed)?listed:[];
  const state:GuideAnswers={...(answers||{})},implied:Record<string,string>={};
  questions.forEach(question=>{
    if(!question||!question.id||selectedAnswerIds(state[question.id]).length) return;
    const rules=questionTreeRulesFor(form,question.id);
    if(rules.length&&!rules.some(rule=>questionTreeRuleMatches(rule,state))) return;
    const retirement=questionTreeRetirement(form,question.id,state);
    if(!retirement.implied) return;
    implied[question.id]=retirement.implied.id;
    state[question.id]=retirement.implied.id;
  });
  return implied;
}

export function questionTreeEffectiveAnswers(form:FormDocument|null|undefined,answers:GuideAnswers):GuideAnswers{
  const implied=questionTreeImpliedAnswers(form,answers);
  return Object.keys(implied).length?{...(answers||{}),...implied}:(answers||{});
}

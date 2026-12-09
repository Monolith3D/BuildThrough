import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { at } from './checked.js';
import { applyCodeFieldLetters, codeFieldsOf, matrixAxes } from './build-lanes.js';
import { defCfg, normalizeCfg } from './config-resolve.js';
import { activeForm, formDefaultTreeRoute } from './form.js';
import { activeGuideQuestions, guideAnswerRoutes, resolveGuideRecommendation, visibleGuideAnswers } from './guide-router.js';
import { esc } from './util.js';
import { setChromeQuestionSurface } from './primitives.js';
import { restoreGuideProgress, saveGuideProgress } from './guide-progress.js';
import type { FormAnswer,FormDocument,FormField,FormQuestion,GuideAnswerValue,TreeRoute } from './form.js';
import type { DialogButtonType } from './chrome.js';
import {
  DIALOG_BUTTON_TYPES,
  chromeChoiceGroupHTML,
  chromeChoiceHTML,
  chromeInputSuffixHTML,
  chromeQuestionHTML,
  dialogButtonClass
} from './chrome.js';

export { resetGuideProgress, restoreGuideProgress, saveGuideProgress } from './guide-progress.js';

interface ConfigAxisValue { code:string;label?:string }
interface ConfigAxis { id:string;label?:string;values:ConfigAxisValue[] }
type GuideState=Exclude<GuideAnswerValue,string>;
interface RailValues { x:number;y:number }
interface ValidationItem { id:string;label:string }
interface GuideCrumb { label:string;onClick?:(()=>void)|undefined }
interface GuideSurfaceOptions {
  $:(id:string)=>HTMLElement|null;projectLabel?:()=>string;setPageIntro?:(id:string,section:string,intro:string)=>void;
  setCrumbs?:(id:string,crumbs:GuideCrumb[])=>void;gotoProjects?:()=>void;goBuilder?:()=>void;setJourney?:(label:string)=>void;goConfig?:()=>void;
}

function closestHTMLElement(target:EventTarget|null,selector:string){
  if(!(target instanceof Element)) return null;
  const match=target.closest(selector);
  return match instanceof HTMLElement?match:null;
}

function closestInput(target:EventTarget|null,selector:string){
  if(!(target instanceof Element)) return null;
  const match=target.closest(selector);
  return match instanceof HTMLInputElement?match:null;
}

export function questionnaire(){
  const qn = activeForm();
  if(!qn || !Array.isArray(qn.questions)) return null;
  return qn;
}

export function hasQuestionnaire(){
  const qn = questionnaire();
  return !!(qn && qn.questions.some(q=>q && visibleGuideAnswers(q, qn, {}).length >= 2));
}

export function guideCoverInner(){
  return '<span class="qline q1"></span><span class="qline q2"></span><span class="qline q3"></span><span class="choice c1"></span><span class="choice c2"></span><span class="choice c3"></span><span class="route"></span>';
}

function axes():ConfigAxis[]{
  const matrix=MATRIX_STATE.MAT;
  return matrix&&Array.isArray(matrix.axes) ? matrix.axes : [];
}

function axisById(id:string){
  return axes().find(a=>a && a.id === id) || null;
}

function valueByCode(axis:ConfigAxis|null, code:string){
  return axis && Array.isArray(axis.values) ? axis.values.find(v=>v && v.code === code) || null : null;
}

function ensureGuideState(){
  setConfiguration('guideAnswers', CONFIGURATION_STATE.guideAnswers || {});
  setConfiguration('guideStep', Number.isFinite(CONFIGURATION_STATE.guideStep) ? CONFIGURATION_STATE.guideStep : 0);
  setConfiguration('guidePhase', CONFIGURATION_STATE.guidePhase === 'package' ? 'package' : 'direction');
  if(!CONFIGURATION_STATE.treeCfg || !Object.keys(CONFIGURATION_STATE.treeCfg).length) setConfiguration('treeCfg', defCfg());
  normalizeCfg();
}

function codePositionOwners(){
  const owners:Record<string,string>={};
  matrixAxes(MATRIX_STATE.MAT).forEach(axis=>codeFieldsOf(axis).forEach(field=>{ owners[field]=axis.id; }));
  return owners;
}

function applyAnswerSet(set:TreeRoute){
  const owners = codePositionOwners();
  const letters:Record<string,string> = {};
  Object.keys(set || {}).forEach(axisId=>{
    const axis = axisById(axisId);
    const code = String(set[axisId]);
    if(axis && valueByCode(axis, code)) CONFIGURATION_STATE.treeCfg[axisId] = code;
    else if(owners[axisId]) letters[axisId] = code;
  });
  if(Object.keys(letters).length) applyCodeFieldLetters(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, letters);
}

function answerKey(value:GuideAnswerValue|null|undefined):string{
  if(value && typeof value === 'object') return value.answer || value.id || '';
  return value || '';
}

function isMultiQuestion(question:FormQuestion|null|undefined){
  return question && question.type === 'multi';
}

function multiAnswerIds(question:FormQuestion):string[]{
  const state = guideQuestionState(question);
  const raw = Array.isArray(state.answers) ? state.answers : Array.isArray(state.answer) ? state.answer : [];
  const valid = new Set(visibleGuideAnswers(question, questionnaire(), CONFIGURATION_STATE.guideAnswers || {}).map(a=>a && a.id).filter(Boolean));
  return raw.map(id=>String(id)).filter(id=>valid.has(id));
}

function guideQuestionState(question:FormQuestion):GuideState{
  ensureGuideState();
  const raw = CONFIGURATION_STATE.guideAnswers[question.id];
  if(raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  return typeof raw==='string' ? {answer:raw} : {};
}

function isTextQuestion(question:FormQuestion|null|undefined){
  return !!(question && question.type === 'text');
}

function questionFields(question:FormQuestion|null|undefined):FormField[]{
  return question && Array.isArray(question.fields) ? question.fields.filter(f=>f && f.id) : [];
}

function guideDeckQuestions(qn:FormDocument|null, phase?:string){
  return activeGuideQuestions(qn, CONFIGURATION_STATE.guideAnswers || {}, {phase:phase || CONFIGURATION_STATE.guidePhase || 'direction'});
}

function allGuideQuestions(qn:FormDocument|null){
  return activeGuideQuestions(qn, CONFIGURATION_STATE.guideAnswers || {}, {phase:'all'});
}

function pruneHiddenGuideAnswers(qn:FormDocument|null, deck:FormQuestion[]){
  const active = new Set((deck || []).map(q=>q && q.id).filter(Boolean));
  const byId = new Map<string,FormQuestion>();
  deck.forEach(question=>{ if(question.id) byId.set(question.id,question); });
  Object.keys(CONFIGURATION_STATE.guideAnswers || {}).forEach(qid=>{
    if(!active.has(qid)){
      delete CONFIGURATION_STATE.guideAnswers[qid];
      return;
    }
    const q = byId.get(qid);
    if(!q) return;
    const visible = new Set(visibleGuideAnswers(q, qn, CONFIGURATION_STATE.guideAnswers || {}).map(a=>a && a.id).filter(Boolean));
    if(isMultiQuestion(q)){
      const kept = multiAnswerIds(q).filter(id=>visible.has(id));
      if(kept.length) CONFIGURATION_STATE.guideAnswers[qid] = {answers: kept};
      else delete CONFIGURATION_STATE.guideAnswers[qid];
      return;
    }
    const key = answerKey(guideQuestionState(q));
    if(key && !visible.has(key)) delete CONFIGURATION_STATE.guideAnswers[qid];
  });
}

function cleanFieldValue(field:FormField|null|undefined, value:unknown){
  const raw = String(value ?? '');
  const maxLength = Number(field && field.maxLength), max = maxLength > 0 ? maxLength : 24;
  if(field && field.format === 'text') return raw.slice(0, max);
  const digits = raw.replace(/\D/g, '').slice(0, max);
  return /^0+$/.test(digits) ? '' : digits;
}

function fieldValues(question:FormQuestion, state:GuideState|null|undefined):Record<string,string>{
  const stored = state && typeof state === 'object' && state.values && typeof state.values === 'object' ? state.values : {};
  const out:Record<string,string> = {};
  questionFields(question).forEach(field=>{ out[field.id] = cleanFieldValue(field, stored[field.id]); });
  return out;
}

function railFromField(question:FormQuestion, value:string){
  const n = Number(value);
  if(!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n + (Number(question.rail && question.rail.offset) || 0));
}

function questionRailValues(question:FormQuestion, state:GuideState|null|undefined):RailValues|null{
  if(isTextQuestion(question)){
    const binding = question.rail;
    if(!binding || !binding.x || !binding.y) return null;
    const values = fieldValues(question, state);
    const x = railFromField(question, values[binding.x] || '');
    const y = railFromField(question, values[binding.y] || '');
    return x && y ? {x, y} : null;
  }
  const answer = answerById(question, state);
  const rail = Number(answer && answer.rail) || 0;
  return rail ? {x:rail, y:rail} : null;
}

function applyQuestionRails(question:FormQuestion, state:GuideState|null|undefined){
  const rails = questionRailValues(question, state);
  if(!rails) return;
  const size = CONFIGURATION_STATE.cfgSize || {};
  setConfiguration('cfgSize', size);
  size.xRail = rails.x;
  size.yRail = rails.y;
}

function recomputeGuideConfig(){
  const qn = questionnaire();
  setConfiguration('guideAnswers', CONFIGURATION_STATE.guideAnswers || {});
  const deck = allGuideQuestions(qn);
  pruneHiddenGuideAnswers(qn, deck);
  setConfiguration('treeCfg', defCfg());
  applyAnswerSet(formDefaultTreeRoute());
  const rec = resolveGuideRecommendation({form:qn, guideAnswers:CONFIGURATION_STATE.guideAnswers});
  applyAnswerSet(rec.route && rec.route.tree);
  guideAnswerRoutes(qn, CONFIGURATION_STATE.guideAnswers).forEach(applyAnswerSet);
  setConfiguration('guideRecommendation', rec);
  deck.forEach(q=>{ applyQuestionRails(q, guideQuestionState(q)); });
  normalizeCfg();
}

function answerById(question:FormQuestion|null|undefined, answerId:GuideAnswerValue|null|undefined){
  const id = answerKey(answerId);
  return visibleGuideAnswers(question, questionnaire(), CONFIGURATION_STATE.guideAnswers || {}).find(a=>a && a.id === id) || null;
}

function applyGuideAnswer(questionId:string, answerId:string){
  const qn = questionnaire();
  const question = qn && qn.questions.find(q=>q && q.id === questionId);
  const answer = answerById(question, answerId);
  if(!question || !answer || isMultiQuestion(question)) return false;
  ensureGuideState();
  CONFIGURATION_STATE.guideAnswers[question.id] = answer.id;
  recomputeGuideConfig();
  saveGuideProgress();
  return true;
}

function toggleGuideMultiAnswer(questionId:string, answerId:string){
  const qn = questionnaire();
  const question = qn && qn.questions.find(q=>q && q.id === questionId);
  const answer = answerById(question, answerId);
  if(!question || !answer || !isMultiQuestion(question)) return false;
  ensureGuideState();
  const prev = new Set(multiAnswerIds(question));
  if(prev.has(answer.id)) prev.delete(answer.id);
  else prev.add(answer.id);
  const next = Array.from(prev);
  if(next.length) CONFIGURATION_STATE.guideAnswers[question.id] = {answers: next};
  else delete CONFIGURATION_STATE.guideAnswers[question.id];
  recomputeGuideConfig();
  saveGuideProgress();
  return true;
}

function applyGuideTextValue(questionId:string, fieldId:string, value:unknown){
  const qn = questionnaire();
  const question = qn && qn.questions.find(q=>q && q.id === questionId);
  if(!question || !isTextQuestion(question)) return false;
  const field = questionFields(question).find(f=>f.id === fieldId);
  if(!field) return false;
  ensureGuideState();
  const values = fieldValues(question, guideQuestionState(question));
  values[field.id] = cleanFieldValue(field, value);
  CONFIGURATION_STATE.guideAnswers[question.id] = {values};
  recomputeGuideConfig();
  saveGuideProgress();
  return true;
}

function selectedAnswer(question:FormQuestion){
  ensureGuideState();
  if(isMultiQuestion(question)) return null;
  return answerById(question, guideQuestionState(question));
}

function questionAnswered(question:FormQuestion){
  if(isTextQuestion(question)){
    const values = fieldValues(question, guideQuestionState(question));
    const fields = questionFields(question);
    if(!fields.length) return false;
    return fields.every(field=>field.required === false || !!values[field.id]);
  }
  if(isMultiQuestion(question)) return multiAnswerIds(question).length > 0;
  return !!selectedAnswer(question);
}

function canAdvanceQuestion(question:FormQuestion){
  if(question && question.required === false) return true;
  return questionAnswered(question);
}

function guideValidationSummary(qn:FormDocument|null=questionnaire(), questions:FormQuestion[]|null=null):ValidationItem[]{
  ensureGuideState();
  const deck=Array.isArray(questions) ? questions : allGuideQuestions(qn);
  return (deck||[])
    .filter(q=>q && q.required !== false && !questionAnswered(q))
    .map(q=>({
      id:q.id || '',
      label:q.short || q.label || q.id || 'Required answer'
    }));
}

function guideValidationHTML(items:ValidationItem[]){
  if(!items || !items.length) return '';
  return '<div class="guide-validation-summary" role="alert">'
    + '<b>Finish these required answers</b>'
    + '<ul>'+items.map(item=>'<li>'+esc(item.label || item.id || 'Required answer')+'</li>').join('')+'</ul>'
  + '</div>';
}

function directionLabel(question:FormQuestion){
  return (question && (question.short || question.label || question.id)) || 'Choice';
}

function normalAnswersHTML(question:FormQuestion, sel:FormAnswer|null){
  const multi = isMultiQuestion(question);
  const selected = multi ? new Set(multiAnswerIds(question)) : null;
  const answers = visibleGuideAnswers(question, questionnaire(), CONFIGURATION_STATE.guideAnswers || {});
  if(!multi){
    const key = 'guide-single-' + (question.id || 'question');
    const rows = answers.map(a=>{
      const on = !!(sel && sel.id === a.id);
      const detail = a.impact || '';
      return chromeChoiceHTML({
        tag:'label', mode:'single', selected:on,
        title:a.label || a.id, note:a.note || '', noteLabel:'', detail:on ? detail : '',
        className:'guide-single-choice',
        extraHTML:'<input class="chrome-choice-native" type="radio" name="'+esc(key)+'" value="'+esc(a.id)+'" data-question="'+esc(question.id)+'" data-answer="'+esc(a.id)+'"'+(on?' checked':'')+'>'
      });
    }).join('');
    return '<fieldset class="guide-native-choices"><legend>'+esc(directionLabel(question))+'</legend>'+rows+'</fieldset>';
  }
  return chromeChoiceGroupHTML(answers.map(a=>{
    const on = selected?.has(a.id)||false;
    return chromeChoiceHTML({
      selected:on,
      multi,
      mode:'multi',
      title:a.label || a.id,
      note:a.note || '',
      noteLabel:'',
      detail:on ? (a.impact || '') : '',
      attrs:{
        'data-question': question.id,
        'data-answer': a.id,
        'aria-pressed': on ? 'true' : 'false'
      }
    });
  }).join(''), 'multi');
}

function textQuestionHTML(question:FormQuestion){
  const values = fieldValues(question, guideQuestionState(question));
  const fields = questionFields(question);
  const unit = question.unit || '';
  const inputs = fields.map(field=>{
    const inputId = 'guide-field-' + question.id + '-' + field.id;
    return '<span class="guide-text-field">'
      + '<label for="'+esc(inputId)+'">'+esc(field.label || field.id)+'</label>'
      + chromeInputSuffixHTML({
        value:values[field.id] || '',
        attrs:{
          id:inputId,
          class:'guide-text-input',
          type:'text',
          inputmode:field.format === 'text' ? 'text' : 'numeric',
          ...(field.format === 'text' ? {} : {pattern:'[0-9]*'}),
          maxlength:String(Number(field.maxLength) > 0 ? Number(field.maxLength) : 24),
          placeholder:field.placeholder || '',
          'data-text-question':question.id,
          'data-text-field':field.id
        }
      })
    + '</span>';
  }).join('');
  return '<div class="guide-text-fields">'+inputs+(unit?'<em>'+esc(unit)+'</em>':'')+'</div>';
}

function guideNavButton(label:string, act:string, type:DialogButtonType, disabled:boolean){
  const cls = dialogButtonClass({type});
  return '<button type="button" class="'+esc(cls)+'" data-guide-act="'+esc(act)+'"'+(disabled?' disabled':'')+'>'+esc(label)+'</button>';
}

function nextGuideLabel(_questions:FormQuestion[]){
  return 'Continue';
}

function dormantNextGuideLabel(_qn:FormDocument|null, _current:FormQuestion){
  return 'Continue';
}

function guidePrimaryLabel(qn:FormDocument|null, questions:FormQuestion[], current:FormQuestion, atLast:boolean, canAdvance:boolean){
  if(atLast && CONFIGURATION_STATE.guidePhase !== 'package' && guideDeckQuestions(qn, 'package').length) return nextGuideLabel(questions);
  if(!atLast) return nextGuideLabel(questions);
  if(canAdvance) return 'Apply to Configure';
  return dormantNextGuideLabel(qn, current);
}

function syncGuideActionState(qHost:HTMLElement, questions:FormQuestion[]){
  if(!qHost || !Array.isArray(questions)) return;
  const current = at(questions, CONFIGURATION_STATE.guideStep);
  const action = qHost.querySelector<HTMLButtonElement>('[data-guide-act="next"], [data-guide-act="package"], [data-guide-act="configure"]');
  if(action) action.disabled = !canAdvanceQuestion(current);
}

export function renderGuideSurface(opts:GuideSurfaceOptions){
  const $ = opts.$;
  const qHost = $('guideQuestions');
  if(!qHost) return;
  ensureGuideState();
  restoreGuideProgress();
  recomputeGuideConfig();
  const qn = questionnaire();
  let questions = qn ? guideDeckQuestions(qn) : [];
  if(CONFIGURATION_STATE.guidePhase === 'package' && !questions.length){
    setConfiguration('guidePhase', 'direction');
    setConfiguration('guideStep', 0);
    questions = qn ? guideDeckQuestions(qn) : [];
  }
  if(CONFIGURATION_STATE.guideStep >= questions.length) setConfiguration('guideStep', Math.max(questions.length - 1, 0));
  if(CONFIGURATION_STATE.guideStep < 0) setConfiguration('guideStep', 0);
  const title = qn && qn.title ? qn.title : 'Choose a starting point';
  const intro = qn && qn.intro ? qn.intro : 'Start from the printer and parts you already have. The guide only builds a recommendation from answers you choose.';
  const guideName = $('guideName');
  if(guideName) guideName.textContent = (opts.projectLabel && opts.projectLabel()) || '';
  if(opts.setPageIntro) opts.setPageIntro('guideHd', 'Plan', intro);
  if(opts.setCrumbs) opts.setCrumbs('guideHd', [
    {label:'Projects', onClick:opts.gotoProjects},
    {label:(opts.projectLabel && opts.projectLabel()) || 'Project', onClick:opts.goBuilder},
    {label:'Guided setup'}
  ]);
  if(opts.setJourney) opts.setJourney('Plan');
  if(!questions.length){
    setChromeQuestionSurface(qHost, chromeQuestionHTML({
      title,
      body:'No intake form is defined for this project yet.'
    }));
  } else {
    const q = at(questions, CONFIGURATION_STATE.guideStep), sel = selectedAnswer(q);
    const atLast = CONFIGURATION_STATE.guideStep >= questions.length - 1;
    const canAdvance = canAdvanceQuestion(q);
    const atDirectionHandoff = CONFIGURATION_STATE.guidePhase !== 'package' && atLast && guideDeckQuestions(qn, 'package').length;
    const missing = atLast && !atDirectionHandoff ? guideValidationSummary(qn) : [];
    const exactReady = true;
    setChromeQuestionSurface(qHost, chromeQuestionHTML({
        title:q.label || q.id,
        body:q.body || '',
        contentHTML:(isTextQuestion(q) ? textQuestionHTML(q) : normalAnswersHTML(q, sel)) + guideValidationHTML(missing),
        actionsHTML:guideNavButton('Back', 'prev', DIALOG_BUTTON_TYPES.cancel, CONFIGURATION_STATE.guideStep <= 0 && CONFIGURATION_STATE.guidePhase !== 'package')
          + guideNavButton(guidePrimaryLabel(qn, questions, q, atLast, canAdvance && exactReady), atDirectionHandoff ? 'package' : atLast ? 'configure' : 'next', DIALOG_BUTTON_TYPES.primary, !canAdvance || !exactReady)
      }), {flow:true});
  }
  qHost.onclick = e=>{
    if(closestHTMLElement(e.target,'.guide-text-input')) return;
    const btn = closestHTMLElement(e.target,'.chrome-choice[data-question]');
    if(btn){
      const question = questions.find(q=>q && q.id === btn.dataset.question);
      if(!question) return;
      if(isMultiQuestion(question)) toggleGuideMultiAnswer(btn.dataset.question||'', btn.dataset.answer||'');
      else applyGuideAnswer(btn.dataset.question||'', btn.dataset.answer||'');
      renderGuideSurface(opts);
      return;
    }
    const nav = closestHTMLElement(e.target,'[data-guide-act]');
    if(!nav) return;
    if(nav.dataset.guideAct === 'prev'){
      if(CONFIGURATION_STATE.guidePhase === 'package' && CONFIGURATION_STATE.guideStep <= 0){
        setConfiguration('guidePhase', 'direction');
        setConfiguration('guideStep', Math.max(guideDeckQuestions(qn, 'direction').length - 1, 0));
      } else {
        setConfiguration('guideStep', Math.max(0, CONFIGURATION_STATE.guideStep - 1));
      }
    }
    else if(nav.dataset.guideAct === 'next') setConfiguration('guideStep', Math.min(questions.length - 1, CONFIGURATION_STATE.guideStep + 1));
    else if(nav.dataset.guideAct === 'package'){ setConfiguration('guidePhase', 'package'); setConfiguration('guideStep', 0); }
    else if(nav.dataset.guideAct === 'configure' && opts.goConfig){ opts.goConfig(); return; }
    saveGuideProgress();
    renderGuideSurface(opts);
  };
  qHost.onchange = e=>{
    const answer = closestInput(e.target,'input[type="radio"][data-question][data-answer]');
    if(!answer) return;
    applyGuideAnswer(answer.dataset.question||'', answer.dataset.answer||'');
    renderGuideSurface(opts);
  };
  qHost.oninput = e=>{
    const inp = closestInput(e.target,'.guide-text-input');
    if(!inp) return;
    const question = questions.find(q=>q && q.id === inp.dataset.textQuestion);
    const field = questionFields(question).find(f=>f.id === inp.dataset.textField);
    if(!question || !field) return;
    inp.value = cleanFieldValue(field, inp.value);
    applyGuideTextValue(question.id, field.id, inp.value);
    syncGuideActionState(qHost, questions);
  };
}

import { CONFIGURATION_STATE } from '../core/state-configuration.js';
import { SURFACES_STATE, setSurfaces, supersedeRoute } from '../core/state-surfaces.js';
import { MATRIX_STATE } from '../core/state-matrix.js';
import { at } from '../core/checked.js';
import { setPageIntro } from '../core/primitives.js';
import { questionnaire, renderGuideSurface, resetGuideProgress, restoreGuideProgress } from '../core/questionnaire.js';
import { activeGuideQuestions, resolveGuideRecommendation, visibleGuideAnswers } from '../core/guide-router.js';
import { projectSurfacePhase } from '../core/phase-surfaces.js';
import type { FormDocument } from '../core/form.js';
import type { GuideQuestion, GuideAnswerState, GuideAnswerOption, ModeKeyResult } from './reader-surfaces.js';
import type { ReaderContext } from './reader-context.js';

export function createGuideScreen(R: ReaderContext): () => void {
  let $: ReaderContext['$'], enterSurface: ReaderContext['enterSurface'], exitSurface: ReaderContext['exitSurface'],
    loadMatrix: ReaderContext['loadMatrix'], enterConfig: ReaderContext['enterConfig'], setDocTitle: ReaderContext['setDocTitle'],
    ensureGuidePanel: ReaderContext['ensureGuidePanel'], showError: ReaderContext['showError'], projectLabel: ReaderContext['projectLabel'],
    onGuideEscape: ReaderContext['onGuideEscape'], guidedSetup: ReaderContext['guidedSetup'], api: ReaderContext['api'],
    setCrumbs: ReaderContext['setCrumbs'], setProjectJourney: ReaderContext['setProjectJourney'], phaseIntro: ReaderContext['phaseIntro'],
    enterBuilder: ReaderContext['enterBuilder'], exitBuilder: ReaderContext['exitBuilder'],
    histPush: ReaderContext['histPush'], gotoProjects: ReaderContext['gotoProjects'];

  function guideAnswerKey(value: unknown): unknown {
    if(value&&typeof value==='object'){
      const candidate=value as {answer?: unknown; id?: unknown};
      return candidate.answer || candidate.id || '';
    }
    return value || '';
  }

  function guideQuestionState(question: GuideQuestion): GuideAnswerState {
    const raw=CONFIGURATION_STATE.guideAnswers&&question ? CONFIGURATION_STATE.guideAnswers[question.id] : null;
    if(raw&&typeof raw==='object'&&!Array.isArray(raw)) return raw;
    return raw ? {answer:raw} : {};
  }

  function guideSelectedLabels(question: GuideQuestion, qn: FormDocument): string[] {
    const state=guideQuestionState(question);
    if(question&&question.type==='multi'){
      const selected=Array.isArray(state.answers) ? state.answers : Array.isArray(state.answer) ? state.answer : [];
      const visibleAnswers=visibleGuideAnswers(question, qn, CONFIGURATION_STATE.guideAnswers||{});
      const visible=new Map(visibleAnswers.map(a=>[a.id, a]));
      return selected.map(id=>visible.get(String(id))).filter((answer): answer is GuideAnswerOption=>Boolean(answer)).map(a=>a.label||a.id);
    }
    if(question&&question.type==='text'){
      const values=state.values&&typeof state.values==='object' ? state.values : {};
      const unit=question.unit ? ' '+question.unit : '';
      const filled=(Array.isArray(question.fields)?question.fields:[])
        .filter(field=>field&&field.id&&values[field.id])
        .map(field=>values[field.id]);
      return filled.length ? [filled.join(' x ')+unit] : [];
    }
    const answerId=guideAnswerKey(state);
    const answer=(visibleGuideAnswers(question, qn, CONFIGURATION_STATE.guideAnswers||{})).find(a=>a.id===answerId);
    return answer ? [answer.label||answer.id] : [];
  }

  function guideTileState(): {rows: Array<{label: string; value: string}>; meta: string; facts: string; pv: string} | null {
    const qn=questionnaire();
    if(CONFIGURATION_STATE.configured) return null;
    restoreGuideProgress();
    const answers=CONFIGURATION_STATE.guideAnswers||{};
    if(!qn||!Object.keys(answers).length) return null;
    const rows: Array<{label: string; value: string}>=[];
    (activeGuideQuestions(qn, answers, {phase:'all'})).forEach(q=>{
      const value=guideSelectedLabels(q, qn).join(' / ');
      if(value) rows.push({label:q.short||q.label||q.id, value});
    });
    if(!rows.length) return null;
    const rec=CONFIGURATION_STATE.guideRecommendation || resolveGuideRecommendation({form:qn, guideAnswers:answers});
    const title=(rec&&rec.routeLabel) || at(rows,0).value || 'Answers saved';
    const needsReview=!!(rec&&rec.status==='needs_review');
    return {
      rows,
      meta:needsReview?'Needs review':title,
      facts:rows.length+' answer'+(rows.length===1?'':'s')+' saved',
      pv:'Review'
    };
  }

  function guideModeKey(e: KeyboardEvent): ModeKeyResult {
    if(e.key==='Escape'){
      onGuideEscape(api);
      return true;
    }
    return 'handled';
  }

  function enterGuide(): void {
    if(!guidedSetup()){
      if(!SURFACES_STATE.builderOn) enterBuilder();
      return;
    }
    const navigation=supersedeRoute();
    const go2=()=>{
      if(!navigation.current()) return;
      ensureGuidePanel();
      exitBuilder();
      setSurfaces('guideOn', true);
      setSurfaces('configOn', false);
      setSurfaces('delivOn', false);
      setSurfaces('builderPreview', false);
      if(CONFIGURATION_STATE.configured) resetGuideProgress();
      enterSurface('guide', guideModeKey);
      const guidePhase=projectSurfacePhase('builder.guide');
      setProjectJourney(guidePhase);
      renderGuideSurface({
        $,
        setCrumbs,
        setPageIntro:(id: string,_phase: string,intro: string)=>setPageIntro(id, guidePhase||'Plan', phaseIntro(guidePhase, intro)),
        setJourney:()=>setProjectJourney(guidePhase),
        projectLabel,
        gotoProjects,
        goBuilder:()=>{ exitGuide(); histPush('builder'); },
        goConfig:()=>{ enterConfig(); histPush('config'); }
      });
      setDocTitle();
    };
    if(!MATRIX_STATE.MAT) loadMatrix().then(go2).catch(showError);
    else go2();
  }

  function exitGuide(): void {
    if(!SURFACES_STATE.guideOn) return;
    exitSurface('guide');
    enterBuilder();
  }
  Object.assign(R, { guideTileState, enterGuide, exitGuide });
  return () => { ({ $, enterSurface, exitSurface, loadMatrix, enterConfig, setDocTitle, ensureGuidePanel, showError, projectLabel, onGuideEscape,
    guidedSetup, api, setCrumbs, setProjectJourney, phaseIntro, enterBuilder, exitBuilder, histPush, gotoProjects } = R); };
}

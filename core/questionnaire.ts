import { projectId, projectRecords, storedDatasetId } from './project-links.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { at } from './checked.js';
import { isRecord } from './doc-check.js';
import { applyCodeFieldLetters, codeFieldsOf, matrixAxes } from './build-lanes.js';
import { defCfg, normalizeCfg } from './config-resolve.js';
import { activeForm, formDefaultTreeRoute, isGuideAnswerValue } from './form.js';
import { activeGuideQuestions, guideAnswerRoutes, resolveGuideRecommendation, visibleGuideAnswers } from './guide-router.js';
import { esc } from './util.js';
import { setChromeQuestionSurface } from './primitives.js';
import type { FormAnswer, FormDocument, FormField, FormQuestion, GuideAnswers, GuideAnswerValue, TreeRoute } from './form.js';
import { DIALOG_BUTTON_TYPES, chromeChoiceGroupHTML, chromeChoiceHTML, chromeInputSuffixHTML, chromeQuestionHTML, dialogButtonClass, type DialogButtonType } from './chrome.js';

export const LSGUIDE_PROGRESS = 'monolith_builder_guide_progress_v1';
interface GuideProgressStore {
  v: 1;
  scopes: Record<string, { ts?: unknown; answers?: unknown; step?: unknown; phase?: unknown }>
}
function guideProgressScope(qn: { id?: string; slug?: string; title?: string; _rev?: number | string } | null | undefined = activeForm()) {
  if (!qn) return '';
  return [PROJECT_STATE.projKey || PROJECT_STATE.dsKey || 'project', PROJECT_STATE.dsKey || '', qn.id || qn.slug || qn.title || 'form', Number.isFinite(Number(qn._rev)) ? Number(qn._rev) : 0].map(v => String(v).replace(/\|/g, '/')).join('|');
}
function cleanGuideAnswers(answers: unknown): GuideAnswers {
  try {
    const clean = structuredClone(answers || {});
    if (!isRecord(clean)) return {};
    const out: GuideAnswers = {};
    for (const [k, v] of Object.entries(clean)) if (isGuideAnswerValue(v)) out[k] = v;
    return out;
  } catch (_) { return {}; }
}
function readGuideProgressStore(): GuideProgressStore {
  try {
    if (typeof localStorage === 'undefined') return { v: 1, scopes: {} };
    const raw: unknown = JSON.parse(localStorage.getItem(LSGUIDE_PROGRESS) || 'null');
    if (!isRecord(raw) || raw.v !== 1 || !isRecord(raw.scopes)) return { v: 1, scopes: {} };
    const scopes: GuideProgressStore['scopes'] = {};
    for (const [scope, entry] of Object.entries(raw.scopes)) if (isRecord(entry)) scopes[scope] = entry;
    return { v: 1, scopes: projectRecords(scopes, key => {
      const [project, dataset, ...form] = key.split('|');
      return project && dataset ? [projectId(project), storedDatasetId(dataset), ...form].join('|') : key;
    }) };
  } catch (_) { return { v: 1, scopes: {} }; }
}
function writeGuideProgressStore(store: GuideProgressStore) {
  try {
    if (typeof localStorage === 'undefined') return false;
    localStorage.setItem(LSGUIDE_PROGRESS, JSON.stringify(store));
    return true;
  } catch (_) {
    return false;
  }
}
export function restoreGuideProgress() {
  const scope = guideProgressScope();
  if (!scope || CONFIGURATION_STATE._guideProgressRestoredScope === scope) return false;
  setConfiguration('_guideProgressRestoredScope', scope);
  const entry = readGuideProgressStore().scopes[scope], answers = entry ? cleanGuideAnswers(entry.answers) : {};
  if (!Object.keys(answers).length) return false;
  setConfiguration('guideAnswers', answers);
  setConfiguration('guideStep', Math.max(0, Math.floor(Number(entry?.step) || 0)));
  setConfiguration('guidePhase', entry?.phase === 'package' ? 'package' : 'direction');
  return true;
}
export function saveGuideProgress() {
  const scope = guideProgressScope();
  if (!scope) return false;
  const store = readGuideProgressStore();
  const answers = cleanGuideAnswers(CONFIGURATION_STATE.guideAnswers);
  if (!Object.keys(answers).length) {
    delete store.scopes[scope];
    return writeGuideProgressStore(store);
  }
  store.scopes[scope] = { ts: Date.now(), answers, step: Math.max(0, Math.floor(Number(CONFIGURATION_STATE.guideStep) || 0)), phase: CONFIGURATION_STATE.guidePhase === 'package' ? 'package' : 'direction' };
  const scopes = Object.keys(store.scopes);
  if (scopes.length > 8) scopes.sort((a, b) => (Number(store.scopes[b]?.ts) || 0) - (Number(store.scopes[a]?.ts) || 0)).slice(8).forEach(k => delete store.scopes[k]);
  return writeGuideProgressStore(store);
}
export function resetGuideProgress() {
  const scope = guideProgressScope();
  setConfiguration('guideAnswers', {});
  setConfiguration('guideStep', 0);
  setConfiguration('guidePhase', 'direction');
  setConfiguration('guideRecommendation', null);
  setConfiguration('_guideProgressRestoredScope', scope);
  if (!scope) return false;
  const store = readGuideProgressStore();
  delete store.scopes[scope];
  return writeGuideProgressStore(store);
}

type GuideState = Exclude<GuideAnswerValue, string>;
interface GuideCrumb { label: string; onClick?: (() => void) | undefined }
interface GuideSurfaceOptions {
  $: (id: string) => HTMLElement | null;
  projectLabel?: () => string;
  setPageIntro?: (id: string, section: string, intro: string) => void;
  setCrumbs?: (id: string, crumbs: GuideCrumb[]) => void;
  gotoProjects?: () => void;
  goBuilder?: () => void;
  setJourney?: (label: string) => void;
  goConfig?: () => void;
}

function closestEl<T extends Element>(target: EventTarget | null, selector: string, ctor: { new(): T }): T | null {
  const match = target instanceof Element ? target.closest(selector) : null;
  return match instanceof ctor ? match : null;
}

export function questionnaire() {
  const qn = activeForm();
  return qn && Array.isArray(qn.questions) ? qn : null;
}

export function hasQuestionnaire() {
  const qn = questionnaire();
  return !!(qn && qn.questions.some(q => q && visibleGuideAnswers(q, qn, {}).length >= 2));
}

function ensureGuideState() {
  setConfiguration('guideAnswers', CONFIGURATION_STATE.guideAnswers || {});
  setConfiguration('guideStep', Number.isFinite(CONFIGURATION_STATE.guideStep) ? CONFIGURATION_STATE.guideStep : 0);
  setConfiguration('guidePhase', CONFIGURATION_STATE.guidePhase === 'package' ? 'package' : 'direction');
  if (!CONFIGURATION_STATE.treeCfg || !Object.keys(CONFIGURATION_STATE.treeCfg).length) setConfiguration('treeCfg', defCfg());
  normalizeCfg();
}

function applyAnswerSet(set: TreeRoute) {
  const axes = matrixAxes(MATRIX_STATE.MAT);
  const owners: Record<string, string> = {};
  const letters: Record<string, string> = {};
  axes.forEach(axis => codeFieldsOf(axis).forEach(field => { owners[field] = axis.id; }));
  for (const axisId of Object.keys(set || {})) {
    const axis = axes.find(a => a && a.id === axisId), code = String(set[axisId]);
    if (axis && Array.isArray(axis.values) && axis.values.some(v => v && v.code === code)) CONFIGURATION_STATE.treeCfg[axisId] = code;
    else if (owners[axisId]) letters[axisId] = code;
  }
  if (Object.keys(letters).length) applyCodeFieldLetters(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg, letters);
}

const answerKey = (value: GuideAnswerValue | null | undefined): string => value && typeof value === 'object' ? value.answer || value.id || '' : value || '';
const isMulti = (q: FormQuestion | null | undefined) => q?.type === 'multi';
const isText = (q: FormQuestion | null | undefined) => q?.type === 'text';
const questionFields = (q: FormQuestion | null | undefined): FormField[] => q && Array.isArray(q.fields) ? q.fields.filter(f => f && f.id) : [];
const visibleAnswers = (q: FormQuestion | null | undefined, qn = questionnaire()) => visibleGuideAnswers(q, qn, CONFIGURATION_STATE.guideAnswers || {});
const guideDeckQuestions = (qn: FormDocument | null, phase?: string) => activeGuideQuestions(qn, CONFIGURATION_STATE.guideAnswers || {}, { phase: phase || CONFIGURATION_STATE.guidePhase || 'direction' });

function guideQuestionState(question: FormQuestion): GuideState {
  ensureGuideState();
  const raw = CONFIGURATION_STATE.guideAnswers[question.id];
  return isRecord(raw) ? raw : typeof raw === 'string' ? { answer: raw } : {};
}

function multiAnswerIds(question: FormQuestion): string[] {
  const state = guideQuestionState(question);
  const raw = Array.isArray(state.answers) ? state.answers : Array.isArray(state.answer) ? state.answer : [];
  const valid = new Set(visibleAnswers(question).map(a => a && a.id).filter(Boolean));
  return raw.map(String).filter(id => valid.has(id));
}

function pruneHiddenGuideAnswers(qn: FormDocument | null, deck: FormQuestion[]) {
  const byId = new Map<string, FormQuestion>();
  for (const q of deck || []) if (q?.id) byId.set(q.id, q);
  for (const qid of Object.keys(CONFIGURATION_STATE.guideAnswers || {})) {
    const q = byId.get(qid);
    if (!q) {
      delete CONFIGURATION_STATE.guideAnswers[qid];
      continue;
    }
    const visible = new Set(visibleAnswers(q, qn).map(a => a && a.id).filter(Boolean));
    if (isMulti(q)) {
      const kept = multiAnswerIds(q).filter(id => visible.has(id));
      if (kept.length) CONFIGURATION_STATE.guideAnswers[qid] = { answers: kept };
      else delete CONFIGURATION_STATE.guideAnswers[qid];
    } else {
      const key = answerKey(guideQuestionState(q));
      if (key && !visible.has(key)) delete CONFIGURATION_STATE.guideAnswers[qid];
    }
  }
}

function cleanFieldValue(field: FormField | null | undefined, value: unknown) {
  const raw = String(value ?? '');
  const maxLength = Number(field?.maxLength);
  const max = maxLength > 0 ? maxLength : 24;
  if (field?.format === 'text') return raw.slice(0, max);
  const digits = raw.replace(/\D/g, '').slice(0, max);
  return /^0+$/.test(digits) ? '' : digits;
}

function fieldValues(question: FormQuestion, state: GuideState | null | undefined): Record<string, string> {
  const stored = state && typeof state === 'object' && state.values && typeof state.values === 'object' ? state.values : {};
  const out: Record<string, string> = {};
  questionFields(question).forEach(field => { out[field.id] = cleanFieldValue(field, stored[field.id]); });
  return out;
}

function answerById(question: FormQuestion | null | undefined, answerId: GuideAnswerValue | null | undefined) {
  const id = answerKey(answerId);
  return visibleAnswers(question).find(a => a && a.id === id) || null;
}

function questionRailValues(question: FormQuestion, state: GuideState | null | undefined): { x: number; y: number } | null {
  if (isText(question)) {
    const binding = question.rail;
    if (!binding?.x || !binding.y) return null;
    const values = fieldValues(question, state), offset = Number(binding.offset) || 0;
    const toRail = (v: string) => {
      const n = Number(v);
      return Number.isFinite(n) && n > 0 ? Math.round(n + offset) : 0;
    };
    const x = toRail(values[binding.x] || ''), y = toRail(values[binding.y] || '');
    return x && y ? { x, y } : null;
  }
  const rail = Number(answerById(question, state)?.rail) || 0;
  return rail ? { x: rail, y: rail } : null;
}

function recomputeGuideConfig() {
  const qn = questionnaire();
  setConfiguration('guideAnswers', CONFIGURATION_STATE.guideAnswers || {});
  const deck = activeGuideQuestions(qn, CONFIGURATION_STATE.guideAnswers || {}, { phase: 'all' });
  pruneHiddenGuideAnswers(qn, deck);
  setConfiguration('treeCfg', defCfg());
  applyAnswerSet(formDefaultTreeRoute());
  const rec = resolveGuideRecommendation({ form: qn, guideAnswers: CONFIGURATION_STATE.guideAnswers });
  applyAnswerSet(rec.route?.tree);
  guideAnswerRoutes(qn, CONFIGURATION_STATE.guideAnswers).forEach(applyAnswerSet);
  setConfiguration('guideRecommendation', rec);
  for (const q of deck) {
    const rails = questionRailValues(q, guideQuestionState(q));
    if (!rails) continue;
    const size = CONFIGURATION_STATE.cfgSize || {};
    setConfiguration('cfgSize', size);
    size.xRail = rails.x;
    size.yRail = rails.y;
  }
  normalizeCfg();
}

function commitGuideAnswer(questionId: string, mutate: (question: FormQuestion) => boolean) {
  const question = questionnaire()?.questions.find(q => q && q.id === questionId);
  if (!question) return false;
  ensureGuideState();
  if (!mutate(question)) return false;
  recomputeGuideConfig();
  saveGuideProgress();
  return true;
}

const applyGuideAnswer = (questionId: string, answerId: string) => commitGuideAnswer(questionId, q => {
  const answer = answerById(q, answerId);
  if (!answer || isMulti(q)) return false;
  CONFIGURATION_STATE.guideAnswers[q.id] = answer.id;
  return true;
});

const toggleGuideMultiAnswer = (questionId: string, answerId: string) => commitGuideAnswer(questionId, q => {
  const answer = answerById(q, answerId);
  if (!answer || !isMulti(q)) return false;
  const prev = new Set(multiAnswerIds(q));
  if (prev.has(answer.id)) prev.delete(answer.id); else prev.add(answer.id);
  const next = [...prev];
  if (next.length) CONFIGURATION_STATE.guideAnswers[q.id] = { answers: next };
  else delete CONFIGURATION_STATE.guideAnswers[q.id];
  return true;
});

const applyGuideTextValue = (questionId: string, fieldId: string, value: unknown) => commitGuideAnswer(questionId, q => {
  const field = isText(q) ? questionFields(q).find(f => f.id === fieldId) : null;
  if (!field) return false;
  const values = fieldValues(q, guideQuestionState(q));
  values[field.id] = cleanFieldValue(field, value);
  CONFIGURATION_STATE.guideAnswers[q.id] = { values };
  return true;
});

function selectedAnswer(question: FormQuestion) {
  ensureGuideState();
  return isMulti(question) ? null : answerById(question, guideQuestionState(question));
}

function questionAnswered(question: FormQuestion) {
  if (isText(question)) {
    const values = fieldValues(question, guideQuestionState(question));
    const fields = questionFields(question);
    return fields.length > 0 && fields.every(field => field.required === false || !!values[field.id]);
  }
  return isMulti(question) ? multiAnswerIds(question).length > 0 : !!selectedAnswer(question);
}
const canAdvanceQuestion = (question: FormQuestion) => question?.required === false || questionAnswered(question);

function guideValidationHTML(qn: FormDocument | null) {
  ensureGuideState();
  const items = activeGuideQuestions(qn, CONFIGURATION_STATE.guideAnswers || {}, { phase: 'all' })
    .filter(q => q && q.required !== false && !questionAnswered(q))
    .map(q => q.short || q.label || q.id || 'Required answer');
  if (!items.length) return '';
  return '<div class="guide-validation-summary" role="alert"><b>Finish these required answers</b><ul>' + items.map(label => '<li>' + esc(label) + '</li>').join('') + '</ul></div>';
}

function normalAnswersHTML(question: FormQuestion, sel: FormAnswer | null) {
  const multi = isMulti(question);
  const selected = multi ? new Set(multiAnswerIds(question)) : null;
  const key = 'guide-single-' + (question.id || 'question');
  const rows = visibleAnswers(question).map(a => {
    const on = multi ? (selected?.has(a.id) || false) : sel?.id === a.id;
    const common = { selected: on, title: a.label || a.id, note: a.note || '', noteLabel: '', detail: on ? a.impact || '' : '' };
    return multi
      ? chromeChoiceHTML({ ...common, multi, mode: 'multi', attrs: { 'data-question': question.id, 'data-answer': a.id, 'aria-pressed': on ? 'true' : 'false' } })
      : chromeChoiceHTML({
...common, tag: 'label', mode: 'single', className: 'guide-single-choice',
        extraHTML: '<input class="chrome-choice-native" type="radio" name="' + esc(key) + '" value="' + esc(a.id) + '" data-question="' + esc(question.id) + '" data-answer="' + esc(a.id) + '"' + (on ? ' checked' : '') + '>'
});
  }).join('');
  return multi ? chromeChoiceGroupHTML(rows, 'multi')
    : '<fieldset class="guide-native-choices"><legend>' + esc(question.short || question.label || question.id || 'Choice') + '</legend>' + rows + '</fieldset>';
}

function textQuestionHTML(question: FormQuestion) {
  const values = fieldValues(question, guideQuestionState(question));
  const unit = question.unit || '';
  const inputs = questionFields(question).map(field => {
    const inputId = 'guide-field-' + question.id + '-' + field.id;
    return '<span class="guide-text-field"><label for="' + esc(inputId) + '">' + esc(field.label || field.id) + '</label>'
      + chromeInputSuffixHTML({
value: values[field.id] || '', attrs: {
          id: inputId, class: 'guide-text-input', type: 'text', inputmode: field.format === 'text' ? 'text' : 'numeric',
          ...(field.format === 'text' ? {} : { pattern: '[0-9]*' }), maxlength: String(Number(field.maxLength) > 0 ? Number(field.maxLength) : 24),
          placeholder: field.placeholder || '', 'data-text-question': question.id, 'data-text-field': field.id
        }
}) + '</span>';
  }).join('');
  return '<div class="guide-text-fields">' + inputs + (unit ? '<em>' + esc(unit) + '</em>' : '') + '</div>';
}

const guideNavButton = (label: string, act: string, type: DialogButtonType, disabled: boolean) =>
  '<button type="button" class="' + esc(dialogButtonClass({ type })) + '" data-guide-act="' + esc(act) + '"' + (disabled ? ' disabled' : '') + '>' + esc(label) + '</button>';

export function renderGuideSurface(opts: GuideSurfaceOptions) {
  const qHost = opts.$('guideQuestions');
  if (!qHost) return;
  ensureGuideState();
  restoreGuideProgress();
  recomputeGuideConfig();
  const qn = questionnaire();
  let questions = qn ? guideDeckQuestions(qn) : [];
  if (CONFIGURATION_STATE.guidePhase === 'package' && !questions.length) {
    setConfiguration('guidePhase', 'direction');
    setConfiguration('guideStep', 0);
    questions = qn ? guideDeckQuestions(qn) : [];
  }
  setConfiguration('guideStep', Math.max(0, Math.min(CONFIGURATION_STATE.guideStep, Math.max(questions.length - 1, 0))));
  const projectLabel = opts.projectLabel?.() || '';
  const guideName = opts.$('guideName');
  if (guideName) guideName.textContent = projectLabel;
  opts.setPageIntro?.('guideHd', 'Plan', qn?.intro || 'Start from the hardware and parts you already have. The guide only builds a recommendation from answers you choose.');
  if (opts.setCrumbs) opts.setCrumbs('guideHd', [{ label: 'Projects', onClick: opts.gotoProjects }, { label: (opts.projectLabel && opts.projectLabel()) || 'Project', onClick: opts.goBuilder }, { label: 'Guided setup' }]);
  opts.setJourney?.('Plan');
  if (!questions.length) {
    setChromeQuestionSurface(qHost, chromeQuestionHTML({ title: qn?.title || 'Choose a starting point', body: 'No intake form is defined for this project yet.' }));
  } else {
    const q = at(questions, CONFIGURATION_STATE.guideStep);
    const atLast = CONFIGURATION_STATE.guideStep >= questions.length - 1;
    const canAdvance = canAdvanceQuestion(q);
    const atDirectionHandoff = CONFIGURATION_STATE.guidePhase !== 'package' && atLast && guideDeckQuestions(qn, 'package').length > 0;
    const primaryLabel = !atLast || atDirectionHandoff || !canAdvance ? 'Continue' : 'Apply to Configure';
    setChromeQuestionSurface(qHost, chromeQuestionHTML({
      title: q.label || q.id, body: q.body || '',
      contentHTML: (isText(q) ? textQuestionHTML(q) : normalAnswersHTML(q, selectedAnswer(q))) + (atLast && !atDirectionHandoff ? guideValidationHTML(qn) : ''),
      actionsHTML: guideNavButton('Back', 'prev', DIALOG_BUTTON_TYPES.cancel, CONFIGURATION_STATE.guideStep <= 0 && CONFIGURATION_STATE.guidePhase !== 'package')
        + guideNavButton(primaryLabel, atDirectionHandoff ? 'package' : atLast ? 'configure' : 'next', DIALOG_BUTTON_TYPES.primary, !canAdvance)
    }), { flow: true });
  }
  qHost.onclick = e => {
    if (closestEl(e.target, '.guide-text-input', HTMLElement)) return;
    const btn = closestEl(e.target, '.chrome-choice[data-question]', HTMLElement);
    if (btn) {
      const question = questions.find(q => q && q.id === btn.dataset.question);
      if (!question) return;
      (isMulti(question) ? toggleGuideMultiAnswer : applyGuideAnswer)(btn.dataset.question || '', btn.dataset.answer || '');
      renderGuideSurface(opts);
      return;
    }
    const act = closestEl(e.target, '[data-guide-act]', HTMLElement)?.dataset.guideAct;
    if (!act) return;
    if (act === 'prev') {
      if (CONFIGURATION_STATE.guidePhase === 'package' && CONFIGURATION_STATE.guideStep <= 0) {
        setConfiguration('guidePhase', 'direction');
        setConfiguration('guideStep', Math.max(guideDeckQuestions(qn, 'direction').length - 1, 0));
      } else setConfiguration('guideStep', Math.max(0, CONFIGURATION_STATE.guideStep - 1));
    } else if (act === 'next') setConfiguration('guideStep', Math.min(questions.length - 1, CONFIGURATION_STATE.guideStep + 1));
    else if (act === 'package') {
      setConfiguration('guidePhase', 'package');
      setConfiguration('guideStep', 0);
    }
    else if (act === 'configure' && opts.goConfig) {
      opts.goConfig();
      return;
    }
    saveGuideProgress();
    renderGuideSurface(opts);
  };
  qHost.onchange = e => {
    const answer = closestEl(e.target, 'input[type="radio"][data-question][data-answer]', HTMLInputElement);
    if (!answer) return;
    applyGuideAnswer(answer.dataset.question || '', answer.dataset.answer || '');
    renderGuideSurface(opts);
  };
  qHost.oninput = e => {
    const inp = closestEl(e.target, '.guide-text-input', HTMLInputElement);
    if (!inp) return;
    const question = questions.find(q => q && q.id === inp.dataset.textQuestion);
    const field = questionFields(question).find(f => f.id === inp.dataset.textField);
    if (!question || !field) return;
    inp.value = cleanFieldValue(field, inp.value);
    applyGuideTextValue(question.id, field.id, inp.value);
    const action = qHost.querySelector<HTMLButtonElement>('[data-guide-act="next"], [data-guide-act="package"], [data-guide-act="configure"]');
    if (action) action.disabled = !canAdvanceQuestion(at(questions, CONFIGURATION_STATE.guideStep));
  };
}

import { CONFIGURATION_STATE } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { at } from './checked.js';
import { formQuestionAnswers, type FormAnswer, type FormDocument, type FormQuestion, type FormQuestionTreeRule, type FormRoute, type GuideAnswers, type GuideAnswerValue, type GuideCondition, type RecommendationCase, type TreeRoute } from './form.js';

const EMPTY_FORM: FormDocument = { version: 1, _rev: 0, title: '', intro: '', questions: [] };
const formDoc = (form: FormDocument | null | undefined): FormDocument => form && typeof form === 'object' ? form : EMPTY_FORM;

function answerIds(value: GuideAnswerValue | null | undefined, skipEmpty = false): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.map(String);
  if (typeof value === 'object') {
    const out: string[] = [];
    if (Array.isArray(value.answers)) value.answers.forEach(a => out.push(String(a)));
    for (const f of ['answer', 'id'] as const) if (value[f] != null && (!skipEmpty || value[f] !== '')) out.push(String(value[f]));
    return [...new Set(out)];
  }
  return [String(value)];
}

export function questionTreeRulesFor(form: FormDocument | null | undefined, questionId: string, answerId?: string): FormQuestionTreeRule[] {
  const rules = form?.questionTree?.rules;
  return Array.isArray(rules) ? rules.filter(r => r && r.questionId === questionId && (answerId ? r.answerId === answerId : !r.answerId)) : [];
}

export function questionTreeRuleMatches(rule: FormQuestionTreeRule, answers: GuideAnswers): boolean {
  return Object.entries(rule.cells || {}).every(([srcId, states]) => {
    const selected = new Set(answerIds(answers?.[srcId], true));
    const req = Object.keys(states || {}).filter(id => states[id] === 'need');
    const exc = Object.keys(states || {}).filter(id => states[id] === 'out');
    return (!req.length || req.some(id => selected.has(id))) && !exc.some(id => selected.has(id));
  });
}

export function questionTreeAnswerVisible(form: FormDocument | null | undefined, questionId: string, answerId: string, answers: GuideAnswers): boolean | null {
  const rules = questionTreeRulesFor(form, questionId, answerId);
  return rules.length ? rules.some(r => questionTreeRuleMatches(r, answers || {})) : null;
}

export function questionTreeRetirement(form: FormDocument | null | undefined, questionId: string, answers: GuideAnswers): { routed: boolean; surviving: FormAnswer[]; retired: boolean; implied: FormAnswer | null } {
  const question = (Array.isArray(form?.questions) ? form.questions : []).find(q => q && q.id === questionId) || null;
  const pool = question ? formQuestionAnswers(form, question) : [];
  const rules = form?.questionTree?.rules;
  const routed = Array.isArray(rules) && rules.some(r => r && r.questionId === questionId && !!r.answerId);
  if (!question || !pool.length || !routed) return { routed, surviving: pool, retired: false, implied: null };
  const surviving = pool.filter(a => questionTreeAnswerVisible(form, questionId, a.id, answers) !== false);
  if (!surviving.length) return { routed, surviving, retired: true, implied: null };
  const forced = surviving.length === 1 && (question.type || 'single') !== 'multi';
  return { routed, surviving, retired: forced, implied: forced ? at(surviving, 0) : null };
}

export function questionTreeQuestionVisible(form: FormDocument | null | undefined, questionId: string, answers: GuideAnswers): boolean | null {
  const state = answers || {}, rules = questionTreeRulesFor(form, questionId);
  if (rules.length && !rules.some(r => questionTreeRuleMatches(r, state))) return false;
  const retirement = questionTreeRetirement(form, questionId, state);
  return retirement.retired ? false : (rules.length || retirement.routed ? true : null);
}

export function questionTreeImpliedAnswers(form: FormDocument | null | undefined, answers: GuideAnswers): Record<string, string> {
  const state: GuideAnswers = { ...(answers || {}) }, implied: Record<string, string> = {};
  for (const q of Array.isArray(form?.questions) ? form.questions : []) {
    if (!q?.id || answerIds(state[q.id], true).length) continue;
    const rules = questionTreeRulesFor(form, q.id);
    if (rules.length && !rules.some(r => questionTreeRuleMatches(r, state))) continue;
    const retirement = questionTreeRetirement(form, q.id, state);
    if (retirement.implied) {
      implied[q.id] = retirement.implied.id;
      state[q.id] = retirement.implied.id;
    }
  }
  return implied;
}

export function questionTreeEffectiveAnswers(form: FormDocument | null | undefined, answers: GuideAnswers): GuideAnswers {
  const implied = questionTreeImpliedAnswers(form, answers);
  return Object.keys(implied).length ? { ...(answers || {}), ...implied } : (answers || {});
}

const conditionValues = (v: unknown): string[] => Array.isArray(v) ? v.map(String) : v == null || v === '' ? [] : [String(v)];

function conditionMatches(condition: GuideCondition | null | undefined, answers: GuideAnswers): boolean {
  if (!condition || typeof condition !== 'object') return true;
  if (Array.isArray(condition)) return (condition as GuideCondition[]).every(item => conditionMatches(item, answers));
  const all = Array.isArray(condition.all) ? condition.all : Array.isArray(condition.allOf) ? condition.allOf : null;
  const any = Array.isArray(condition.any) ? condition.any : Array.isArray(condition.anyOf) ? condition.anyOf : null;
  if ((all && !all.every(i => conditionMatches(i, answers))) || (any && !any.some(i => conditionMatches(i, answers))) || (condition.not && conditionMatches(condition.not, answers))) return false;
  return Object.entries(condition).filter(([k]) => !['all', 'allOf', 'any', 'anyOf', 'not'].includes(k)).every(([qId, expected]) => {
    const selected = new Set(answerIds(answers?.[qId]));
    if (Array.isArray(expected)) return expected.some(v => selected.has(String(v)));
    if (expected && typeof expected === 'object') {
      const r = expected as Record<string, unknown>;
      const inc = [...conditionValues(r.in), ...conditionValues(r.answers), ...conditionValues(r.answer), ...conditionValues(r.id)];
      const exc = conditionValues(r.notIn);
      return (!inc.length || inc.some(v => selected.has(v))) && !exc.some(v => selected.has(v));
    }
    return selected.has(String(expected));
  });
}

export const guideQuestionPhase = (question: FormQuestion | null | undefined) => (question && typeof question.phase === 'string' ? question.phase.trim() : '') || 'direction';

export function visibleGuideAnswers(question: FormQuestion | null | undefined, form: FormDocument | null | undefined, guideAnswers: GuideAnswers): FormAnswer[] {
  const doc = formDoc(form), answers = guideAnswers || {};
  if (!question) return [];
  return formQuestionAnswers(doc, question).filter(a => {
    if (!a) return false;
    const routed = questionTreeAnswerVisible(doc, question.id, a.id, answers);
    return routed == null ? conditionMatches(a.showWhen, answers) : routed;
  });
}

export function activeGuideQuestions(form: FormDocument | null | undefined, guideAnswers: GuideAnswers, opts: { phase?: string; onlyUnanswered?: boolean } = {}): FormQuestion[] {
  const doc = formDoc(form);
  const answers = questionTreeEffectiveAnswers(doc, guideAnswers || {});
  const phase = opts.phase && opts.phase !== 'all' ? opts.phase : '';
  return doc.questions.filter(q => {
    if (!q || (phase && guideQuestionPhase(q) !== phase)) return false;
    const routed = questionTreeQuestionVisible(doc, q.id, answers);
    if (!(routed == null ? conditionMatches(q.showWhen, answers) : routed)) return false;
    return !opts.onlyUnanswered || answerIds(answers[q.id]).length === 0;
  });
}

export function validateGuideRoute(route: FormRoute | TreeRoute | null | undefined, opts: { requireComplete?: boolean } = {}) {
  const tree = !route || typeof route !== 'object' ? {} : 'tree' in route && route.tree && typeof route.tree === 'object' ? { ...route.tree } : { ...route } as TreeRoute;
  const errors: string[] = [];
  const clean: TreeRoute = {};
  const axes = Array.isArray(MATRIX_STATE.MAT?.axes) ? MATRIX_STATE.MAT.axes : [];
  for (const [axisId, code] of Object.entries(tree)) {
    const axis = axes.find(i => i && i.id === axisId);
    if (!axis) {
      errors.push(`unknown axis ${axisId}`);
      continue;
    }
    if (!(axis.values || []).some(v => v && v.code === String(code))) {
      errors.push(`invalid value ${axisId}=${code}`);
      continue;
    }
    clean[axisId] = String(code);
  }
  if (opts.requireComplete) axes.forEach(a => { if (clean[a.id] == null) errors.push(`missing axis ${a.id}`); });
  return { tree: clean, errors };
}

function selectedAnswerRecords(form: FormDocument | null | undefined, guideAnswers: GuideAnswers) {
  const doc = formDoc(form);
  const answers = questionTreeEffectiveAnswers(doc, guideAnswers || {});
  const out: { question: FormQuestion; answer: FormAnswer }[] = [];
  doc.questions.forEach(question => {
    const selected = new Set(answerIds(answers[question.id]));
    visibleGuideAnswers(question, doc, answers).forEach(answer => {
      if (selected.has(String(answer.id))) out.push({ question, answer });
    });
  });
  return out;
}

export const guideAnswerRoutes = (form: FormDocument | null | undefined, guideAnswers: GuideAnswers): TreeRoute[] =>
  selectedAnswerRecords(form, guideAnswers).map(({ answer }) => answer.route?.tree && typeof answer.route.tree === 'object' ? answer.route.tree : null).filter((t): t is TreeRoute => !!t && !!Object.keys(t).length);

const caseMatches = (c: RecommendationCase | null | undefined, answers: GuideAnswers) =>
  !!c && c.approved !== false && !!c.answers && typeof c.answers === 'object' && Object.entries(c.answers).every(([qId, exp]) => {
    const sel = new Set(answerIds(answers?.[qId]));
    return (Array.isArray(exp) ? exp : [exp]).every(v => sel.has(String(v)));
  });

const cfgSummary = (tree: TreeRoute) => (Array.isArray(MATRIX_STATE.MAT?.axes) ? MATRIX_STATE.MAT.axes : []).map(a => {
  const v = (a.values || []).find(i => i && i.code === tree[a.id]);
  return v ? (v.label || v.code) : '';
}).filter(Boolean).join(' / ');

export function resolveGuideRecommendation(opts: { form?: FormDocument | null; guideAnswers?: GuideAnswers } = {}) {
  const form = formDoc(opts.form);
  const answers = opts.guideAnswers || CONFIGURATION_STATE.guideAnswers || {};
  const rec = form.recommendation || {};
  const match = (Array.isArray(rec.cases) ? rec.cases : []).find(c => caseMatches(c, answers)) || null;
  const fallback = rec.fallbackRoute && typeof rec.fallbackRoute === 'object' ? rec.fallbackRoute : form.route;
  const checked = validateGuideRoute(match?.route || fallback || {}, { requireComplete: true });
  const selected = selectedAnswerRecords(form, answers);
  const answerCards = selected.flatMap(({ answer }) => Array.isArray(answer.cardIds) ? answer.cardIds : []);
  const baseCards = Array.isArray(match?.cardIds) ? match.cardIds : Array.isArray(rec.fallbackCardIds) ? rec.fallbackCardIds : [];
  const summary = cfgSummary(checked.tree);
  const variables: Record<string, string> = { buildLabel: summary, configSummary: summary };
  selected.forEach(({ question, answer }) => { variables['answer.' + question.id] = answer.label || answer.id || ''; });
  const status: 'needs_review' | 'matched' | 'fallback' = checked.errors.length ? 'needs_review' : match ? 'matched' : Object.keys(checked.tree).length ? 'fallback' : 'needs_review';
  return {
    status,
    route: { tree: checked.tree }, routeLabel: checked.errors.length ? 'Needs review' : summary || 'Recommended starting point',
    cardIds: [...new Set([...answerCards, ...baseCards])], variables,
  };
}

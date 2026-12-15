import { BUILDER_DOCS_STATE, beginFormLoad, setBuilderDocs } from './state-builder-docs.js';
import { PROJECT_STATE } from './state-project.js';
import { isRecord } from './doc-check.js';
import { loadManagedBuilderDoc, type ManagedDocLoadStatus } from './doc-loader.js';

export type TreeRoute = Record<string, string>;
export interface FormRoute { tree?: TreeRoute }
export type GuideAnswerValue = string | { answer?: string; answers?: string[]; id?: string; values?: Record<string, string> };
export type GuideAnswers = Record<string, GuideAnswerValue>;
export interface GuideCondition {
  all?: GuideCondition[];
  allOf?: GuideCondition[];
  any?: GuideCondition[];
  anyOf?: GuideCondition[];
  not?: GuideCondition;
  [questionId: string]: unknown
}
export interface FormQuestionTreeRule {
  id: string;
  questionId: string;
  answerId?: string;
  cells: Record<string, Record<string, 'need' | 'out'>>
}
export interface FormAnswer {
  id: string;
  label?: string;
  note?: string;
  impact?: string;
  tags?: string[];
  showWhen?: GuideCondition;
  route?: FormRoute;
  set?: unknown;
  cardIds?: string[];
  rail?: number;
  default?: boolean;
  initial?: boolean;
  selected?: boolean;
}
export interface FormField {
  id: string;
  label?: string;
  suffix?: string;
  placeholder?: string;
  maxLength?: number;
  format?: 'digits' | 'text';
  required?: boolean
}
export interface FormQuestion {
  id: string;
  type?: string;
  label?: string;
  short?: string;
  body?: string;
  required?: boolean;
  answerPool?: string;
  answerIds?: string[];
  answers?: FormAnswer[];
  showWhen?: GuideCondition;
  fields?: FormField[];
  unit?: string;
  rail?: { x?: string; y?: string; offset?: number };
  phase?: string;
  answerTagsAll?: string[];
  answerTagsAny?: string[];
  answerTagsNotAny?: string[];
  answerOverrides?: Record<string, Partial<FormAnswer>>;
}
export interface RecommendationCase {
  approved?: boolean;
  answers?: Record<string, unknown>;
  route?: FormRoute;
  cardIds?: string[]
}
export interface FormRecommendationModel {
  strategy?: string;
  exportedAt?: string;
  status?: string;
  caseIds?: string[]
}
export interface FormRecommendation {
  cases?: RecommendationCase[];
  cards?: { id: string; title?: string; body?: string; kind?: string; note?: string }[];
  fallbackRoute?: FormRoute;
  fallbackCardIds?: string[];
  model?: FormRecommendationModel;
}
export interface FormDocument {
  version: number;
  _rev: number;
  title: string;
  intro: string;
  questions: FormQuestion[];
  route?: FormRoute;
  answerPools?: Record<string, FormAnswer[]>;
  questionTree?: { version: 1; rules: FormQuestionTreeRule[] };
  recommendation?: FormRecommendation;
  questionProtocol?: Record<string, { use?: string; explains?: string }>;
}
export type FormLoadStatus = ManagedDocLoadStatus;

export function isGuideAnswerValue(value: unknown): value is GuideAnswerValue {
  if (typeof value === 'string') return true;
  if (!isRecord(value)) return false;
  return (value.answer === undefined || typeof value.answer === 'string')
    && (value.answers === undefined || (Array.isArray(value.answers) && value.answers.every(entry => typeof entry === 'string')))
    && (value.id === undefined || typeof value.id === 'string')
    && (value.values === undefined || (isRecord(value.values) && Object.values(value.values).every(entry => typeof entry === 'string')));
}

const formDocValid = (doc: unknown): doc is FormDocument => Boolean(doc && typeof doc === 'object' && Array.isArray((doc as { questions?: unknown }).questions));
const formDataset = () => PROJECT_STATE.DS?.seq || '';
const formPath = () => PROJECT_STATE.DS?.form || (formDataset() ? 'variants/_forms/' + encodeURIComponent(formDataset()) + '.json' : null);

export async function loadForm() {
  const load = beginFormLoad();
  const dataset = PROJECT_STATE.DS;
  const ds = formDataset();
  const fp = formPath();
  const prior = JSON.stringify(BUILDER_DOCS_STATE.FORM);
  const owns = () => load.current() && dataset === PROJECT_STATE.DS && ds === formDataset() && fp === formPath() && prior === JSON.stringify(BUILDER_DOCS_STATE.FORM);
  return loadManagedBuilderDoc({
    apiUrl: ds ? '/load-form?dataset=' + encodeURIComponent(ds) : null, staticPath: fp, apiLabel: 'load-form', staticLabel: 'form file',
    invalidDetail: 'guided form data had an invalid shape', owns, valid: formDocValid,
    skeleton: () => ({ version: 1, _rev: 0, title: '', intro: '', questions: [] }),
    current: () => BUILDER_DOCS_STATE.FORM, setDoc: doc => setBuilderDocs('FORM', doc),
    setStatus: status => setBuilderDocs('_formLoadStatus', status), onApiError: e => {
      if (owns()) setBuilderDocs('formLoadError', e);
    }
  });
}

export const activeForm = () => formDocValid(BUILDER_DOCS_STATE.FORM) ? BUILDER_DOCS_STATE.FORM : null;

export function formQuestionAnswers(form: FormDocument | null | undefined, question: FormQuestion | null | undefined): FormAnswer[] {
  if (!question) return [];
  const pools = form?.answerPools && typeof form.answerPools === 'object' ? form.answerPools : {};
  const pool = question.answerPool ? pools[question.answerPool] : undefined;
  const source = Array.isArray(pool) ? pool : Array.isArray(question.answers) ? question.answers : [];
  const wanted = Array.isArray(question.answerIds) && question.answerIds.length ? new Set(question.answerIds) : null;
  return source.filter(answer => answer && (!wanted || wanted.has(answer.id)));
}

export function formDefaultTreeRoute() {
  const tree = activeForm()?.route?.tree;
  return tree && typeof tree === 'object' ? tree : {};
}

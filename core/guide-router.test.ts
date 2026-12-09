import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setConfiguration } from './state-configuration.js';
import { setMatrix } from './state-matrix.js';
import { at } from './checked.js';
import {
  activeGuideQuestions,
  guideAnswerRoutes,
  guideQuestionPhase,
  resolveGuideRecommendation,
  validateGuideRoute,
  visibleGuideAnswers
} from './guide-router.js';

// TYPE GAP (not a fixture defect): `FormRecommendationModel.caseIds` says a
// recommendation case has a stable id, but `RecommendationCase` declares no
// `id`. The fixture carries one, so the type is widened here rather than the
// evidence deleted.
const recommendationCases: Array<import('./form.js').RecommendationCase & { id?: string; }>=[{id:'case-small',approved:true,answers:{'finish-choice':'quiet',scale:'small'},route:{tree:{finish:'matte',scale:'small'}},cardIds:['matched']}];
const form: import('./form.js').FormDocument={
  version:1,_rev:0,title:'',intro:'',
  answerPools:{finish:[
    {id:'quiet',label:'Low reflection',route:{tree:{finish:'matte'}}},
    {id:'bright',label:'High reflection',route:{tree:{finish:'gloss'}},showWhen:{allOf:[{scale:{answers:['large']}}]}},
    {id:'retired',label:'Retired'}
  ]},
  questions:[
    {id:'finish-choice',answerPool:'finish',answerIds:['quiet','bright']},
    {id:'scale',answers:[{id:'small',label:'Small'},{id:'large',label:'Large'}]},
    {id:'detail',answers:[{id:'yes',label:'Yes'},{id:'no',label:'No'}]}
  ],
  questionTree:{version:1,rules:[{id:'detail-large',questionId:'detail',cells:{scale:{large:'need'}}}]},
  recommendation:{
    cards:[{id:'matched',title:'Matched',body:'Use {{buildLabel}}'}],
    cases:recommendationCases,
    fallbackRoute:{tree:{finish:'gloss',scale:'large'}},
    fallbackCardIds:[]
  }
};
test('visible answers, active questions and route validation', () => {
  setMatrix('MAT', {version:1,sections:[],rows:[],axes:[
    {id:'finish', label:'Finish', values:[{code:'matte',label:'Matte'},{code:'gloss',label:'Gloss'}]},
    {id:'scale', label:'Scale', values:[{code:'small',label:'Small'},{code:'large',label:'Large'}]}
  ]});
  setConfiguration('treeCfg', {finish:'matte',scale:'small'});

  assert.equal(visibleGuideAnswers(form.questions[0], form, {scale:'small'}).length, 1);
  assert.deepEqual(visibleGuideAnswers(form.questions[0], form, {scale:'large'}).map(item=>item.id), ['quiet','bright']);
  assert.equal(activeGuideQuestions(form, {}, {onlyUnanswered:true}).length, 2);
  assert.equal(activeGuideQuestions(form, {scale:'large'}).some(question=>question.id==='detail'), true);
  assert.equal(activeGuideQuestions(form, {scale:'small'}).some(question=>question.id==='detail'), false);
  assert.deepEqual(validateGuideRoute({tree:{finish:'matte',scale:'small'}}, {requireComplete:true}).errors, []);
  assert.match(at(validateGuideRoute({tree:{unknown:'x'}}).errors,0), /unknown axis/);
});

test('matched and fallback recommendations', () => {
  const matched=resolveGuideRecommendation({form,guideAnswers:{'finish-choice':'quiet',scale:'small'}});
  assert.equal(matched.status, 'matched');
  assert.equal(matched.routeLabel, 'Matte / Small');
  assert.deepEqual(matched.cardIds, ['matched']);
  assert.equal(matched.variables.buildLabel, 'Matte / Small');

  const fallback=resolveGuideRecommendation({form,guideAnswers:{}});
  assert.equal(fallback.status, 'fallback');
  assert.deepEqual(fallback.route.tree, {finish:'gloss',scale:'large'});
});

// -- the mapping index ----------------------------------------------------------------
// Every selected answer's route is collected, in question order, so an axis can be pinned
// by an answer instead of by a form default or a matched case.
test('the mapping index', () => {
  assert.deepEqual(guideAnswerRoutes(form,{'finish-choice':'quiet'}),[{finish:'matte'}]);
  assert.deepEqual(guideAnswerRoutes(form,{}),[]);
  assert.deepEqual(guideAnswerRoutes(form,{'finish-choice':'bright',scale:'large'}),[{finish:'gloss'}],
    'an answer hidden by its own condition contributes nothing until it is available');

  const mapped: import('./form.js').FormDocument={
    version:1,_rev:0,title:'',intro:'',
    questions:[
      {id:'platform',answers:[{id:'alpha',route:{tree:{finish:'matte'}}},{id:'beta',route:{tree:{finish:'gloss'}}}]},
      {id:'size',answers:[{id:'small',route:{tree:{scale:'small'}}},{id:'large',route:{tree:{scale:'large'}}}]},
    ],
    questionTree:{version:1,rules:[
      {id:'size_small',questionId:'size',answerId:'small',cells:{platform:{alpha:'need'}}},
      {id:'size_large',questionId:'size',answerId:'large',cells:{platform:{alpha:'need',beta:'need'}}},
    ]},
  };
  assert.deepEqual(visibleGuideAnswers(mapped.questions[1],mapped,{platform:'beta'}).map(a=>a.id),['large'],
    'answer rows decide which answers are offered');
  assert.equal(activeGuideQuestions(mapped,{platform:'beta'}).some(q=>q.id==='size'),false,
    'one surviving answer on a single-select retires the question');
  assert.deepEqual(guideAnswerRoutes(mapped,{platform:'beta'}),[{finish:'gloss'},{scale:'large'}],
    'the surviving answer of a retired question still pins its axis');
  assert.deepEqual(guideAnswerRoutes(mapped,{platform:'alpha',size:'small'}),[{finish:'matte'},{scale:'small'}]);
});

// -- decks ------------------------------------------------------------------------------
test('decks', () => {
  const phased: import('./form.js').FormDocument={
    version:1,_rev:0,title:'',intro:'',
    questions:[
      {id:'direction-a',answers:[{id:'x'},{id:'y'}]},
      {id:'direction-b',phase:'direction',answers:[{id:'x'},{id:'y'}]},
      {id:'package-a',phase:'package',answers:[{id:'x'},{id:'y'}]},
    ],
  };
  assert.equal(guideQuestionPhase(phased.questions[0]),'direction','an unset phase is the direction deck');
  assert.equal(guideQuestionPhase(phased.questions[2]),'package');
  assert.deepEqual(activeGuideQuestions(phased,{},{phase:'direction'}).map(q=>q.id),['direction-a','direction-b']);
  assert.deepEqual(activeGuideQuestions(phased,{},{phase:'package'}).map(q=>q.id),['package-a']);
  assert.equal(activeGuideQuestions(phased,{},{phase:'all'}).length,3);
  assert.equal(activeGuideQuestions(phased,{}).length,3,'no phase means every deck');
  assert.deepEqual(activeGuideQuestions(phased,{'package-a':'x'},{phase:'package',onlyUnanswered:true}).map(q=>q.id),[]);
});

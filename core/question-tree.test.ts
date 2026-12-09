import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  questionTreeAnswerVisible,
  questionTreeEffectiveAnswers,
  questionTreeImpliedAnswers,
  questionTreeQuestionVisible,
  questionTreeRetirement,
  questionTreeRuleMatches,
  questionTreeRulesFor,
} from './question-tree.js';

import { must } from './checked.js';
type FormDocument=import('./form.js').FormDocument;
const rule: import('./form.js').FormQuestionTreeRule={
  id:'target_path',
  questionId:'target',
  cells:{
    source:{a:'need',b:'need',blocked:'out'},
    second:{yes:'need'},
  },
};
test('a rule matches only when every cell accepts the answers',()=>{
  assert.equal(questionTreeRuleMatches(rule,{source:'a',second:'yes'}),true);
  assert.equal(questionTreeRuleMatches(rule,{source:'b',second:'yes'}),true);
  assert.equal(questionTreeRuleMatches(rule,{source:'a',second:'no'}),false);
  assert.equal(questionTreeRuleMatches(rule,{source:{answers:['a','blocked']},second:'yes'}),false);
});

const form: FormDocument={
  version:1,_rev:0,title:'',intro:'',
  questions:[
    {id:'source',answers:[{id:'a'},{id:'b'},{id:'blocked'}]},
    {id:'second',answers:[{id:'yes'},{id:'no'}]},
    {id:'target',answers:[{id:'x'},{id:'y'}]},
  ],
  questionTree:{version:1,rules:[
    rule,
    {id:'target_alternate',questionId:'target',cells:{source:{blocked:'need'}}},
  ]},
};
test('question visibility follows the tree rules',()=>{
  assert.equal(questionTreeQuestionVisible(form,'source',{}),null);
  assert.equal(questionTreeQuestionVisible(form,'target',{source:'a',second:'yes'}),true);
  assert.equal(questionTreeQuestionVisible(form,'target',{source:'blocked',second:'no'}),true);
  assert.equal(questionTreeQuestionVisible(form,'target',{source:'a',second:'no'}),false);
});

// -- rows on answers ------------------------------------------------------------------
// The routing matrix rows on answers, not on questions. Cells inside one row AND together;
// a second row for the same answer is an OR path. Question visibility is not authored: it
// falls out of how many answers survive.
const answerRouted: FormDocument={
  version:1,_rev:0,title:'',intro:'',
  questions:[
    {id:'scope',answers:[{id:'small'},{id:'mid'},{id:'all_in'}]},
    {id:'toolhead',answers:[{id:'t1'},{id:'t2'},{id:'t3'}]},
    {id:'mods',type:'multi',answers:[{id:'sheets'},{id:'verticals'},{id:'brackets'}]},
    {id:'drive',answers:[
      {id:'two_wd',route:{tree:{drive:'2'}}},
      {id:'awd',route:{tree:{drive:'A'}}},
    ]},
    {id:'front',answers:[{id:'stock'},{id:'spaced'}]},
  ],
  questionTree:{version:1,rules:[
    // AWD needs a toolhead that can use it AND one of two support changes; the two support
    // changes are alternatives, so they are two rows rather than two cells in one row.
    {id:'awd_sheets',questionId:'drive',answerId:'awd',cells:{scope:{small:'out'},toolhead:{t2:'need',t3:'need'},mods:{sheets:'need'}}},
    {id:'awd_verticals',questionId:'drive',answerId:'awd',cells:{scope:{small:'out'},toolhead:{t2:'need',t3:'need'},mods:{verticals:'need'}}},
    // Front fit only exists on the two-motor-pair build.
    {id:'front_stock',questionId:'front',answerId:'stock',cells:{drive:{awd:'need'}}},
    {id:'front_spaced',questionId:'front',answerId:'spaced',cells:{drive:{awd:'need'}}},
  ]},
};
const awdReady={scope:'all_in',toolhead:'t2',mods:{answers:['sheets']}};

test('rows on answers',()=>{
  assert.deepEqual(questionTreeRulesFor(answerRouted,'drive','awd').map(rule=>rule.id),['awd_sheets','awd_verticals']);
  assert.deepEqual(questionTreeRulesFor(answerRouted,'drive').map(rule=>rule.id),[],'answer rows are not question rows');

  assert.equal(questionTreeAnswerVisible(answerRouted,'drive','awd',awdReady),true);
  assert.equal(questionTreeAnswerVisible(answerRouted,'drive','awd',{scope:'all_in',toolhead:'t2',mods:{answers:['verticals']}}),true,'the second row is an OR path');
  assert.equal(questionTreeAnswerVisible(answerRouted,'drive','awd',{scope:'all_in',toolhead:'t2',mods:{answers:['brackets']}}),false,'cells inside one row AND together');
  assert.equal(questionTreeAnswerVisible(answerRouted,'drive','awd',{scope:'small',toolhead:'t2',mods:{answers:['sheets']}}),false);
  assert.equal(questionTreeAnswerVisible(answerRouted,'drive','two_wd',awdReady),null,'an unrouted answer stays available');
});

test('retirement: every answer out',()=>{
  // Retirement: every answer out, and the forced single survivor.
  assert.equal(questionTreeQuestionVisible(answerRouted,'front',{}),false,'no surviving answer retires the question');
  assert.equal(questionTreeQuestionVisible(answerRouted,'front',{drive:'awd'}),true);
  assert.equal(questionTreeQuestionVisible(answerRouted,'drive',awdReady),true,'answer rows make the question routed, so a legacy showWhen no longer decides it');
  assert.equal(questionTreeQuestionVisible(answerRouted,'scope',{}),null,'a question with no rules anywhere stays unrouted');

  const forced: FormDocument={
    version:1,_rev:0,title:'',intro:'',
    questions:[
      {id:'platform',answers:[{id:'flying'},{id:'fixed'}]},
      {id:'zjoint',answers:[{id:'single',route:{tree:{ztype:'S'}}},{id:'double',route:{tree:{ztype:'D'}}}]},
      {id:'endstops',type:'multi',answers:[{id:'x'},{id:'y'}]},
    ],
    questionTree:{version:1,rules:[
      {id:'z_single',questionId:'zjoint',answerId:'single',cells:{platform:{flying:'need'}}},
      {id:'z_double',questionId:'zjoint',answerId:'double',cells:{platform:{flying:'need'}}},
      {id:'end_x',questionId:'endstops',answerId:'x',cells:{platform:{flying:'need'}}},
      {id:'end_y',questionId:'endstops',answerId:'y',cells:{platform:{flying:'need',fixed:'need'}}},
    ]},
  };
  assert.equal(questionTreeQuestionVisible(forced,'zjoint',{platform:'fixed'}),false,'fixed rules out both Z-joint answers');
  assert.equal(questionTreeQuestionVisible(forced,'zjoint',{platform:'flying'}),true);
  const zRetired=questionTreeRetirement(forced,'zjoint',{platform:'fixed'});
  assert.equal(zRetired.retired,true);
  assert.equal(zRetired.implied,null,'nothing survives, so nothing is implied');
  // One surviving answer on a multi-select is still an opt-in, so the question stays.
  assert.equal(questionTreeQuestionVisible(forced,'endstops',{platform:'fixed'}),true);
  assert.deepEqual(questionTreeRetirement(forced,'endstops',{platform:'fixed'}).surviving.map(a=>a.id),['y']);
});

test('the forced single survivor is implied',()=>{
  const survivor: FormDocument={
    version:1,_rev:0,title:'',intro:'',
    questions:[
      {id:'parts',answers:[{id:'printed'},{id:'kit'}]},
      {id:'belt',answers:[{id:'six',route:{tree:{belt:'6'}}},{id:'nine',route:{tree:{belt:'9'}}}]},
      {id:'shaft',answers:[{id:'long'},{id:'short'}]},
    ],
    questionTree:{version:1,rules:[
      {id:'belt_six',questionId:'belt',answerId:'six',cells:{parts:{printed:'need'}}},
      {id:'belt_nine',questionId:'belt',answerId:'nine',cells:{parts:{printed:'need',kit:'need'}}},
      {id:'shaft_long',questionId:'shaft',answerId:'long',cells:{belt:{nine:'need'}}},
      {id:'shaft_short',questionId:'shaft',answerId:'short',cells:{belt:{six:'need'}}},
    ]},
  };
  const forcedNine=questionTreeRetirement(survivor,'belt',{parts:'kit'});
  assert.equal(forcedNine.retired,true,'a single-select with one survivor is a dead click');
  assert.equal(must(forcedNine.implied,'the implied answer').id,'nine');
  assert.equal(questionTreeQuestionVisible(survivor,'belt',{parts:'kit'}),false);
  assert.equal(questionTreeQuestionVisible(survivor,'belt',{parts:'printed'}),true);
  // The forced answer still applies, so a later row is decided by it and can retire in turn.
  assert.deepEqual(questionTreeImpliedAnswers(survivor,{parts:'kit'}),{belt:'nine',shaft:'long'});
  assert.deepEqual(questionTreeEffectiveAnswers(survivor,{parts:'kit'}),{parts:'kit',belt:'nine',shaft:'long'});
  assert.equal(questionTreeQuestionVisible(survivor,'shaft',questionTreeEffectiveAnswers(survivor,{parts:'kit'})),false,
    'the implied answer retires the next question in turn');
  assert.deepEqual(questionTreeImpliedAnswers(survivor,{parts:'kit',belt:'six'}),{shaft:'short'},'an answered question is never overridden');
  assert.deepEqual(questionTreeImpliedAnswers(survivor,{}),{},'nothing is implied before the source is answered');
});

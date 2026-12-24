// The questions of the guided setup: which are asked, which answers are left, and the build the answers lead to.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FormDocument, FormQuestionTreeRule, RecommendationCase } from './form.js';
import { activeGuideQuestions, guideAnswerRoutes, guideQuestionPhase, questionTreeAnswerVisible, questionTreeEffectiveAnswers, questionTreeImpliedAnswers, questionTreeQuestionVisible, questionTreeRetirement, questionTreeRuleMatches, questionTreeRulesFor, resolveGuideRecommendation, validateGuideRoute, visibleGuideAnswers } from './guide-router.js';
import { at } from './checked.js';
import { setConfiguration } from './state-configuration.js';
import { setMatrix } from './state-matrix.js';

/** A question with its answers. An answer written `id=code` chooses that value of the axis `sets`. */
const ask = (id: string, answers: string, { sets = id, ...more }: { sets?: string; type?: 'multi'; phase?: 'direction' | 'package' } = {}) => ({ id, ...more, answers: answers.split(' ').map(text => { const [own = '', code] = text.split('='); return { id: own, ...(code && { route: { tree: { [sets]: code } } }) }; }) });
/** What a question, or one answer of it (`question.answer`), needs or refuses (`!`). */
const rule = (what: string, needs: Record<string, string>, id = what): FormQuestionTreeRule => { const [questionId = '', answerId] = what.split('.'); return { id, questionId, ...(answerId && { answerId }), cells: Object.fromEntries(Object.entries(needs).map(([question, answers]) => [question, Object.fromEntries(answers.split(' ').map(answer => answer.startsWith('!') ? [answer.slice(1), 'out'] : [answer, 'need']))])) }; };
const formOf = (questions: FormDocument['questions'], rules: FormQuestionTreeRule[] = [], more: Partial<FormDocument> = {}): FormDocument => ({ version: 1, _rev: 0, title: '', intro: '', questions, questionTree: { version: 1, rules }, ...more });
const ids = (list: { id: string }[]) => list.map(({ id }) => id);

test('a question is asked when one of its rules accepts the answers so far', () => {
  const target = rule('target', { source: 'a b !blocked', second: 'yes' }), form = formOf([ask('source', 'a b blocked'), ask('second', 'yes no'), ask('target', 'x y')], [target, rule('target', { source: 'blocked' }, 'other')]);
  assert.deepEqual([{ source: 'a', second: 'yes' }, { source: 'b', second: 'yes' }, { source: 'a', second: 'no' }, { source: { answers: ['a', 'blocked'] }, second: 'yes' }].map(answers => questionTreeRuleMatches(target, answers)), [true, true, false, false]);
  assert.deepEqual([questionTreeQuestionVisible(form, 'source', {}), ...[{ source: 'a', second: 'yes' }, { source: 'blocked', second: 'no' }, { source: 'a', second: 'no' }].map(answers => questionTreeQuestionVisible(form, 'target', answers))], [null, true, true, false]);
});

test('an answer has rules of its own, each one a way to it', () => {
  const way = (mods: string) => ({ scope: '!small', toolhead: 't2 t3', mods }), form = formOf([ask('scope', 'small mid all'), ask('toolhead', 't1 t2 t3'), ask('mods', 'sheets verticals brackets', { type: 'multi' }), ask('drive', 'two=2 awd=A'), ask('front', 'stock spaced')],
    [rule('drive.awd', way('sheets'), 'sheets'), rule('drive.awd', way('verticals'), 'verticals'), rule('front.stock', { drive: 'awd' }), rule('front.spaced', { drive: 'awd' })]);
  const ready = (mod: string, scope = 'all') => ({ scope, toolhead: 't2', mods: { answers: [mod] } });
  assert.deepEqual([ids(questionTreeRulesFor(form, 'drive', 'awd')), questionTreeRulesFor(form, 'drive')], [['sheets', 'verticals'], []]);
  assert.deepEqual([ready('sheets'), ready('verticals'), ready('brackets'), ready('sheets', 'small')].map(answers => questionTreeAnswerVisible(form, 'drive', 'awd', answers)), [true, true, false, false]);
  assert.equal(questionTreeAnswerVisible(form, 'drive', 'two', ready('sheets')), null, 'an answer without rules is always there');
  assert.deepEqual([questionTreeQuestionVisible(form, 'front', {}), questionTreeQuestionVisible(form, 'front', { drive: 'awd' }), questionTreeQuestionVisible(form, 'drive', ready('sheets')), questionTreeQuestionVisible(form, 'scope', {})], [false, true, true, null]);
});

test('a question with one answer left is not asked, its answer counts, and that can settle the next one', () => {
  const form = formOf([ask('parts', 'printed kit'), ask('belt', 'six=6 nine=9'), ask('shaft', 'long short'), ask('ends', 'x y', { type: 'multi' }), ask('joint', 'single double')],
    [rule('belt.six', { parts: 'printed' }), rule('belt.nine', { parts: 'printed kit' }), rule('shaft.long', { belt: 'nine' }), rule('shaft.short', { belt: 'six' }), rule('ends.x', { parts: 'printed' }), rule('ends.y', { parts: 'printed kit' }), rule('joint.single', { parts: 'printed' }), rule('joint.double', { parts: 'printed' })]);
  const kit = { parts: 'kit' }, of = (question: string) => { const { retired, implied, surviving } = questionTreeRetirement(form, question, kit); return [retired, implied?.id, ids(surviving)]; };
  assert.deepEqual([of('belt'), of('joint'), of('ends')], [[true, 'nine', ['nine']], [true, undefined, []], [false, undefined, ['y']]], 'where several can be picked, the last one is still a choice');
  assert.deepEqual([questionTreeQuestionVisible(form, 'belt', kit), questionTreeQuestionVisible(form, 'belt', { parts: 'printed' }), questionTreeQuestionVisible(form, 'joint', { parts: 'printed' }), questionTreeQuestionVisible(form, 'ends', kit)], [false, true, true, true]);
  assert.deepEqual([kit, { ...kit, belt: 'six' }, {}].map(answers => questionTreeImpliedAnswers(form, answers)), [{ belt: 'nine', shaft: 'long' }, { shaft: 'short' }, {}], 'what was answered is never changed');
  assert.deepEqual(questionTreeEffectiveAnswers(form, kit), { ...kit, belt: 'nine', shaft: 'long' });
  assert.equal(questionTreeQuestionVisible(form, 'shaft', questionTreeEffectiveAnswers(form, kit)), false);
  assert.deepEqual([ids(visibleGuideAnswers(form.questions[1], form, kit)), activeGuideQuestions(form, kit).some(({ id }) => id === 'belt'), guideAnswerRoutes(form, kit), guideAnswerRoutes(form, { parts: 'printed', belt: 'six' })], [['nine'], false, [{ belt: '9' }], [{ belt: '6' }]]);
});

const cases: (RecommendationCase & { id: string })[] = [{ id: 'small', approved: true, answers: { finish: 'quiet', scale: 'small' }, route: { tree: { finish: 'matte', scale: 'small' } }, cardIds: ['matched'] }];
const advice = formOf([{ id: 'finish', answerPool: 'finish', answerIds: ['quiet', 'bright'] }, ask('scale', 'small large'), ask('detail', 'yes no')], [rule('detail', { scale: 'large' })], {
  answerPools: { finish: [{ id: 'quiet', label: 'Low reflection', route: { tree: { finish: 'matte' } } }, { id: 'bright', label: 'High reflection', route: { tree: { finish: 'gloss' } }, showWhen: { allOf: [{ scale: { answers: ['large'] } }] } }, { id: 'retired', label: 'Retired' }] },
  recommendation: { cards: [{ id: 'matched', title: 'Matched', body: 'Use {{buildLabel}}' }], cases, fallbackRoute: { tree: { finish: 'gloss', scale: 'large' } }, fallbackCardIds: [] },
});
test('the answers lead to the build a case describes, or to the one for everybody', () => {
  setMatrix('MAT', { version: 1, sections: [], rows: [], axes: [['finish', 'Matte', 'Gloss'], ['scale', 'Small', 'Large']].map(([id = '', ...labels]) => ({ id, label: id, values: labels.map(label => ({ code: label.toLowerCase(), label })) })) });
  setConfiguration('treeCfg', { finish: 'matte', scale: 'small' });
  assert.deepEqual([{ scale: 'small' }, { scale: 'large' }].map(answers => [ids(visibleGuideAnswers(advice.questions[0], advice, answers)), activeGuideQuestions(advice, answers).some(({ id }) => id === 'detail')]), [[['quiet'], false], [['quiet', 'bright'], true]]);
  assert.equal(activeGuideQuestions(advice, {}, { onlyUnanswered: true }).length, 2);
  assert.deepEqual(guideAnswerRoutes(formOf([ask('first', 'x=1 y'), ask('second', 'x=2 y')]), { second: 'x', first: 'x' }), [{ first: '1' }, { second: '2' }], 'each answer sets its own choice, in the order of the questions');
  assert.deepEqual([{ finish: 'quiet' }, {}, { finish: 'bright', scale: 'large' }].map(answers => guideAnswerRoutes(advice, answers)), [[{ finish: 'matte' }], [], [{ finish: 'gloss' }]]);
  assert.deepEqual(validateGuideRoute({ tree: { finish: 'matte', scale: 'small' } }, { requireComplete: true }).errors, []);
  assert.match(at(validateGuideRoute({ tree: { unknown: 'x' } }).errors, 0), /unknown axis/);
  const { status, routeLabel, cardIds, variables } = resolveGuideRecommendation({ form: advice, guideAnswers: { finish: 'quiet', scale: 'small' } }), other = resolveGuideRecommendation({ form: advice, guideAnswers: {} });
  assert.deepEqual([status, routeLabel, cardIds, variables.buildLabel, other.status, other.route.tree], ['matched', 'Matte / Small', ['matched'], 'Matte / Small', 'fallback', { finish: 'gloss', scale: 'large' }]);
});

test('the questions come in two parts, and a question that names none is in the first', () => {
  const form = formOf([ask('a', 'x y'), ask('b', 'x y', { phase: 'direction' }), ask('c', 'x y', { phase: 'package' })]), of = (answers: object, options?: Parameters<typeof activeGuideQuestions>[2]) => ids(activeGuideQuestions(form, answers as Record<string, string>, options));
  assert.deepEqual([guideQuestionPhase(form.questions[0]), guideQuestionPhase(form.questions[2])], ['direction', 'package']);
  assert.deepEqual([of({}, { phase: 'direction' }), of({}, { phase: 'package' }), of({}, { phase: 'all' }), of({}), of({ c: 'x' }, { phase: 'package', onlyUnanswered: true })], [['a', 'b'], ['c'], ['a', 'b', 'c'], ['a', 'b', 'c'], []]);
});

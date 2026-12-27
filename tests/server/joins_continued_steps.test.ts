// Joins folded into the step before them, the step that shows the remaining copies, and which builds each plays in.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { normalizeStepPresentation, type Problem } from '../../server/joins/model.ts';
import type { GraphModel } from '../../server/joins/resolve.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { bare, blocking, box, codes, type Config, design, graphOf, guideOf, heaterParts, type Json, modelOf, mounts, type Part, pageOf, place, played, round, sampleOf, violations, went } from './joins_boxes.support.ts';
import { openAt } from './opened_guide.support.ts';

const project = design(heaterParts, mounts);
const join = (id: string, base: Json, part: Json, how: Json = place('+z', 10), more: Json = {}): Json => ({ id, chapter: 'Bench', base, inputs: [{ part, how }], ...more });
const fan = join('fan', { part: { occ: ['duct'] } }, { occ: ['fan'] }, place('+z', 30)), bracket = join('bracket', { result: 'fan' }, { occ: ['bracket'] }, place('+y', 20));
const goesOn = { bracket: { title: 'Fit the bracket', phase: 'Prepare', continues: 'fan' } };
/** The builds each displayed step or copies step plays in. */
const playsIn = (model: GraphModel, id: string): string[] | undefined => compileGraph(model).steps.find(step => step.key === id)?.samples;
const mountsOf = (parts: readonly Part[], ...absent: string[]): Config[] => [{ params: { mount: 'P' }, parts: parts.map(p => p.id) }, { params: { mount: 'E' }, parts: parts.map(p => p.id).filter(p => !absent.includes(p)) }];

test('a continued join is one displayed step with the join before it, its part in sight and waiting from the start', () => {
  const model = modelOf(project, [fan, bracket], { fan: { title: 'Place the fan', phase: 'Prepare' }, ...goesOn }), made = guideOf(model), guide = played(model, 'P');
  assert.deepEqual(guide.pages.map(page => [page.title, page.stage.phase, page.follows]), [['Place the fan', 'Prepare', false], ['Fit the bracket', 'Prepare', true]]);
  const [head, member] = [pageOf(guide, 'js_fan'), pageOf(guide, 'js_bracket')];
  assert.ok(head.shows.includes('occ|bracket') && !head.moving.includes('occ|bracket'));
  assert.deepEqual(went(head, 'bracket')[1], went(member, 'bracket')[0]);
  assert.deepEqual([bare(member.moving), member.focus()], [['bracket'], null]);
  assert.deepEqual(played(model, 'E').pages.map(page => page.id), ['js_fan']);
  assert.equal(made.stats.steps, 2);
  const apart = played(modelOf(project, [fan, bracket]), 'P');
  assert.deepEqual([apart.pages.map(page => page.follows), pageOf(apart, 'js_fan').shows.includes('occ|bracket')], [[false, false], false], 'a step of its own brings its bracket into sight itself');
});

test('only the join just before a step can be continued, by a step that is no picture of its chapter', () => {
  assert.deepEqual(codes(compileGraph(modelOf(project, [fan, bracket], { fan: { continues: 'bracket' } })).errors), ['NARRATION_CONTINUATION_INVALID fan']);
  const graph = graphOf([fan, bracket, { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] }], { bracket: { continues: 'frame' } });
  graph.presentation.chapters = { Bench: { cover: 'bracket' } };
  assert.equal(presentationProblems(graph).filter(p => p.code === 'NARRATION_CONTINUATION_INVALID').length, 2);
  const problems: Problem[] = [];
  normalizeStepPresentation({ phase: 'preparation' }, 'fan', problems);
  normalizeStepPresentation({ continues: '' }, 'fan', problems);
  assert.deepEqual(problems.map(p => p.code), ['BAD_SHAPE', 'BAD_SHAPE']);
});

test('a part that could not wait still from the start comes into sight with its own page', () => {
  const look = (id: string, part: string): Json => ({ id, verb: 'inspect', chapter: 'Bench', parts: [{ occ: [part] }] });
  const seen = played(modelOf(project, [look('look', 'bracket'), look('look2', 'frame'), fan, bracket], goesOn), 'P');
  assert.deepEqual([pageOf(seen, 'js_fan').shows.includes('occ|bracket'), pageOf(seen, 'js_bracket').shows.includes('occ|bracket')], [false, true], 'shown and put away before');
  const rock = { axis: '+x', angle: 30, pivot: { part: { occ: ['bracket'] }, at: [0, 0, 0] } };
  const tilted = played(modelOf(project, [fan, { ...bracket, inputs: [{ part: { occ: ['bracket'] }, how: place('+y', 20, { rock }) }] }], goesOn), 'P');
  assert.ok(pageOf(tilted, 'js_bracket').start('occ|bracket').turn, 'it arrives turned');
  assert.deepEqual([pageOf(tilted, 'js_fan').shows.includes('occ|bracket'), pageOf(tilted, 'js_bracket').shows.includes('occ|bracket')], [false, true]);
});

const plate: Part[] = [box('plate', 'plate'), box('pin', 'pin', 0, 6, [4, 4, 2])], leads: Part[] = [box('leadBase', 'leadBase', -100), box('leadPin', 'leadPin', -100, 6, [4, 4, 2])];
const cornerPair = (alt = false, nuts = false): Part[] => [0, 1].flatMap(i => [box(`corner${i}`, 'corner', 100 + i * 100), alt && i ? box('insert1', 'insertAlt', 200, 6, [5, 4, 2]) : box(`insert${i}`, 'insert', 100 + i * 100, 6, [4, 4, 2]), ...(nuts ? [box(`nut${i}`, 'nut', 100 + i * 100, 8, [3, 3, 2])] : [])]);
const lead = join('lead', { part: { occ: ['leadBase'] } }, { occ: ['leadPin'] }), first = join('first', { part: { occ: ['plate'] } }, { occ: ['pin'] }), prep = join('prep', { part: { name: 'corner' } }, { name: 'insert*' });
const second = ['corner1', 'insert1', 'nut1'], frame = box('frame', 'frame', 150, -20, [300, 40, 20]);
const install = (result: string): Json => ({ id: 'install', chapter: 'Install', base: { part: { occ: ['frame'] } }, inputs: [{ result, how: place('+z', 10) }] });

test('a continuation folds every page of the join into the step before it: its other kinds and its copies too', () => {
  const pages = (alt: boolean): [string, boolean][] => played(modelOf(design([...plate, ...cornerPair(alt)]), [first, prep], { prep: { continues: 'first' } })).pages.map(page => [page.id, page.follows]);
  assert.deepEqual(pages(false), [['js_first', false], ['js_prep', true], ['js_prep_copies', true]]);
  assert.deepEqual(pages(true), [['js_first', false], ['js_prep', true], ['js_prep_2', true]]);
});

test('a continued step is a step of its own in a build that skips the step before it', () => {
  const pages = (model: GraphModel, label: string): string[] => { const { guide, errors } = compileGraph(model); assert.deepEqual(errors, []); return openAt(guide, model, label).pages.map(page => page.id + (page.follows ? '+' : '')); };
  const nut = modelOf(design(heaterParts, mounts), [join('bracket', { part: { occ: ['duct'] } }, { occ: ['bracket'] }, place('+y', 20)), { ...join('screws', { result: 'bracket' }, { occ: ['screw1', 'screw2'] }, place('-z', 40)) }], { screws: { continues: 'bracket' } });
  assert.deepEqual([pages(nut, 'P'), pages(nut, 'E')], [['js_bracket'], ['js_screws']]);
  // The pin and the first corner kind are only in P, the other kind only in E.
  const kinds: Config[] = [{ params: { mount: 'P' }, parts: ['plate', 'pin', 'corner0', 'insert0', 'leadBase', 'leadPin'] }, { params: { mount: 'E' }, parts: ['plate', 'corner0', 'corner1', 'insert1', 'leadBase', 'leadPin'] }];
  const corners = modelOf(design([...plate, ...cornerPair(true), ...leads], kinds), [lead, first, prep], { prep: { continues: 'first' } });
  assert.deepEqual([pages(corners, 'P'), pages(corners, 'E')], [['js_lead', 'js_first', 'js_prep+'], ['js_lead', 'js_prep_2']]);
});

test('the remaining copies are shown once the unit\'s work is done, and never in a build that has only the taught unit', () => {
  const nuts = join('nuts', { result: 'prep' }, { name: 'nut' }), parts = cornerPair(false, true);
  for (const [name, model] of [
    ['in place', modelOf(design(parts, mountsOf(parts, ...second)), [prep, nuts], { nuts: { continues: 'prep' } })],
    ['on the bench', modelOf(design([...parts, frame], mountsOf([...parts, frame], ...second)), [prep, nuts, install('nuts')], { nuts: { continues: 'prep' } })],
  ] as const) {
    assert.deepEqual([playsIn(model, 'js_nuts_copies'), playsIn(model, 'js_prep_copies')], [['P'], undefined], name);
  }
});

test('a build without the copies goes straight on to the step after them', () => {
  // P and Q fit two screws into the body, E one.
  const body = [box('body', 'body', 50, 0, [200, 40, 4]), ...[0, 1].flatMap(i => [box(`insert${i}`, 'screw', i * 100, 9, [3, 3, 6]), box(`receiver${i}`, 'receiver', i * 100, 4, [8, 8, 4])]), box('nut', 'tail', 50, 10, [3, 3, 2]), box('frame', 'frame', 50, -30, [250, 20, 10])];
  const [p, e] = mountsOf(body, 'insert1', 'receiver1') as [Config, Config];
  const seated = modelOf(design(body, [p, { ...p, params: { mount: 'Q' } }, e]), [
    { ...join('receive', { part: { occ: ['body'] } }, {}), inputs: [{ part: { name: 'receiver' }, how: place('+z', 10), together: true }] },
    join('prep', { result: 'receive' }, { name: 'screw' }, place('+z', 20)), join('nuts', { result: 'prep' }, { occ: ['nut'] }), install('nuts'),
  ], { nuts: { continues: 'prep' } });
  assert.deepEqual(playsIn(seated, 'js_prep_copies'), ['P', 'Q']);
});

test('while its copies are shown the taught unit stays as it was left, turned on the bench', () => {
  const parts = [...cornerPair(), frame], turned = { ...prep, workingFrame: { axis: '+x', angle: 90, pivot: { part: { name: 'corner' }, at: [0.5, 0.5, 0.5] } } };
  const model = modelOf(design(parts, mountsOf(parts, ...second)), [turned, install('prep')]);
  const guide = openAt(compileGraph(model).guide, model, 'P'), taught = pageOf(guide, 'js_prep'), copies = pageOf(guide, 'js_prep_copies');
  for (const part of ['occ|corner0', 'occ|insert0']) {
    assert.ok(copies.start(part).turn);
    for (const own of [copies.start(part), copies.end(part)]) assert.deepEqual([round(own.at), own.turn, round(own.about)], [round(taught.end(part).at), taught.end(part).turn, round(taught.end(part).about)]);
  }
});

const stack = (i: number, kind = 'shaft', length = 60): Part[] => [box(`shaft${i}`, kind, i * 100, 0, [8, 8, length]), box(`spacer${i}`, 'spacer', i * 100, -35, [12, 12, 10])];
/** Every copy a guide draws, with the parts it is drawn from, the parts it stands for and the page it first shows on. */
const copiesOf = (model: GraphModel): [string, string[], string[], string | undefined][] => {
  const guide = played(model);
  return guide.guide.copies.map(copy => [copy.id, bare(guide.parts(copy.of)), copy.standsFor === undefined ? [] : bare(guide.parts(copy.standsFor)), guide.pages.find(page => page.shows.includes(`tmpdup|${copy.id}`))?.id]);
};

test('one drawn copy stands for a whole second unit, whose own parts are never shown where they lie', () => {
  const parts = [0, 1].flatMap(i => [...stack(i), box(`pulley${i}`, 'pulley', i * 100, -45, [16, 16, 10])]);
  const model = modelOf(design(parts), [join('spacers', { part: { name: 'shaft' } }, { name: 'spacer' }, place('-z', 20)), join('pulleys', { result: 'spacers' }, { name: 'pulley' }, place('-z', 20))]);
  const twin = ['pulley1', 'shaft1', 'spacer1'];
  assert.deepEqual(copiesOf(model).map(([, , standsFor, page]) => [standsFor, page]), [[twin, 'js_pulleys_copies']]);
  assert.ok(played(model).pages.every(page => twin.every(part => !page.shows.includes(`occ|${part}`))));
});

test('each kind of repeated unit has its own copy, standing for its own parts', () => {
  const parts = [...stack(0), ...stack(1), ...stack(2, 'longshaft', 80), ...stack(3, 'longshaft', 80)];
  const model = modelOf(design(parts), [join('spacers', { part: { occ: ['shaft0', 'shaft1', 'shaft2', 'shaft3'] } }, { occ: ['spacer0', 'spacer1', 'spacer2', 'spacer3'] }, place('-z', 20))]);
  assert.deepEqual(copiesOf(model), [['rep_spacers_1', ['shaft0', 'spacer0'], ['shaft1', 'spacer1'], 'js_spacers_copies'], ['rep_spacers_2', ['shaft2', 'spacer2'], ['shaft3', 'spacer3'], 'js_spacers_copies']]);
});

test('copies are called by the name of the unit they stand for', () => {
  const titles = (more?: Json): (string | undefined)[] => played(modelOf(design([...stack(0), ...stack(1)]), [join('spacers', { part: { name: 'shaft' } }, { name: 'spacer' }, place('-z', 20), more)])).guide.copies.map(copy => copy.title);
  assert.deepEqual([titles({ name: 'Shaft with its spacer' }), titles()], [['Shaft with its spacer'], [undefined]]);
});

test('a copy has the name of its unit also once more was put into it, and where each option has parts of its own', () => {
  const made = (option: string, x: number): Part[] => [0, 1].flatMap(i => [box(`corner${option}${i}`, 'corner', x + i * 100), box(`insert${option}${i}`, 'insert', x + i * 100, 6, [4, 4, 2]), box(`nut${option}${i}`, 'nut', x + i * 100, 10, [3, 3, 2])]);
  const p = made('P', 0), e = made('E', 1000), builds = [['P', p], ['E', e]] as const, steps = [{ ...prep, name: 'Corner with its insert' }, join('nuts', { result: 'prep' }, { name: 'nut' })];
  const { guide } = compileGraph(modelOf(design([...p, ...e], builds.map(([mount, parts]) => ({ params: { mount }, parts: parts.map(({ id }) => id) }))), steps));
  assert.deepEqual(guide.copies.map(({ title }) => title), ['Corner with its insert']);
});

test('a copy a later step works on as real parts stands for none of them: that step shows them', () => {
  const parts = [1, 2].flatMap(i => [box(`r${i}`, 'rail', i * 300, 0, [100, 10, 6]), box(`c${i}`, 'carriage', i * 300, 7, [20, 14, 8])]);
  const model = modelOf(design(parts), [join('rail', { part: { name: 'rail' } }, { name: 'carriage' }, place('+x', 80)),
    { id: 'slide', verb: 'actuate', chapter: 'Bench', base: { result: 'rail' }, parts: [{ occ: ['c2'] }], returns: false, motion: { kind: 'translate', dir: '+x', distance: 30 } }]);
  assert.deepEqual(copiesOf(model).map(([, , standsFor]) => standsFor), [[]]);
  assert.deepEqual(['occ|r2', 'occ|c2'].map(part => pageOf(played(model), 'js_slide').shows.includes(part)), [true, true]);
});

// Four split verticals: two go on into side verticals (a clip each) and two into door verticals (a strip each).
const verticals = [0, 1, 2, 3].flatMap(i => [box(`halfB${i}`, 'half_b', i * 100, 0), box(`halfA${i}`, 'half_a', i * 100, 10), box(i < 2 ? `clip${i}` : `tape${i}`, i < 2 ? 'clip' : 'tape', i * 100, 16, [4, 4, 2])]);
const split = join('split', { part: { name: 'half_b' } }, { name: 'half_a' }, place('+z', 20), { name: 'Split vertical' });
const side = join('side', { result: 'split', in: ['Side'] }, { name: 'clip', in: ['Side'] }, place('+z', 10), { name: 'Side split vertical' }), door = join('door', { result: 'split', in: ['Door'] }, { name: 'tape', in: ['Door'] }, place('+z', 10), { name: 'Door split vertical' });
const divided = (): GraphModel => {
  const own = design(verticals);
  for (const occ of own.occ.values()) occ.scope = [Number(occ.occId.slice(-1)) < 2 ? 'Side' : 'Door'];
  return modelOf(own, [split, side, door]);
};

test('a result two joins divide between them shows its remaining copies before they are taken', () => {
  const model = divided(), guide = played(model);
  assert.deepEqual(violations(model), []);
  assert.deepEqual(guide.pages.map(page => page.id), ['js_split', 'js_split_copies', 'js_side', 'js_side_copies', 'js_door', 'js_door_copies']);
  assert.deepEqual(['occ|halfB2', 'occ|halfA2'].map(part => pageOf(guide, 'js_door').shows.includes(part)), [true, true], 'the door works on the real unit');
  const copies = must(sampleOf(model).states.get('js_split_copies')?.represented?.[0], 'the copies of the split vertical');
  assert.deepEqual([copies.copies.length, [...copies.standsFor].sort()], [3, ['halfA1', 'halfA3', 'halfB1', 'halfB3']], 'the door\'s unit is introduced by the step that takes it');
  const whole = modelOf(design(verticals.filter(p => Number(p.id.slice(-1)) < 2)), [split, join('side', { result: 'split' }, { name: 'clip' })]);
  assert.deepEqual(played(whole).pages.map(page => page.id), ['js_split', 'js_side', 'js_side_copies'], 'one join taking every unit shows the copies itself');
});

test('a unit that comes into sight whole is named there by what it is at that moment', () => {
  const guide = played(divided());
  assert.deepEqual(guide.pages.flatMap(page => page.sets.filter(set => set.cart).map(set => [page.id, set.name, bare(set.parts.filter(part => !page.moving.includes(part)))])), [['js_door', 'Split vertical', ['halfA2', 'halfB2']]]);
  assert.equal(guide.carts(pageOf(guide, 'js_door')).find(cart => cart.parts.includes('occ|halfB2'))?.name, 'Door split vertical', 'the cart keeps the name the unit ends with');
});

test('a step a build plays nothing in is no page of it, and its kept scene is judged by no reader', () => {
  const model = (): GraphModel => modelOf({ ...project }, [fan, bracket, { id: 'frame', verb: 'reference', parts: [{ occ: ['frame'] }] }, { id: 'mount', chapter: 'Mount', base: { result: 'frame' }, inputs: [{ result: 'bracket', how: place('+z', 40) }] }]);
  const good = model();
  assert.deepEqual(blocking(good), []);
  for (const sm of good.samples) assert.deepEqual([sm.frames.get('fan#0')?.kind, sm.frames.get('fan#0')?.offset], ['bench', [0, 0, 40]], 'built where its mounting begins');
  assert.deepEqual(played(good, 'E').pages.map(page => [page.id, bare(page.shows)]), [['js_fan', ['duct', 'fan']], ['js_mount', ['duct', 'fan', 'frame']]]);
  assert.deepEqual(playsIn(good, 'js_bracket'), ['P']);
  const splits = (label?: string): string[] => {
    const own = model();
    if (label) { const state = must(sampleOf(own, label).states.get('js_bracket'), label); state.start = new Set([...state.start].filter(p => p !== 'fan')); }
    return checkInvariants(own).violations.filter(v => v.code === 'UNIT_SPLIT').map(v => `${v.sample}|${v.step}`);
  };
  assert.deepEqual([splits(), splits('E'), splits('P')], [[], [], ['P|js_bracket']]);
});

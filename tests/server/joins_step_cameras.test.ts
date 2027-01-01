// Which camera a step gets: written on its join, on one of its later steps, on one kind of repeated unit, or linked to
// another join's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { groundViews, viewTurn } from '../../core/gizmo-views.ts';
import { must } from '../../server/checked.ts';
import { compileGraph, type CompileResult } from '../../server/joins/compile.ts';
import { MISSING_NOTE, normalizeCamera, presentationReferences, type Problem } from '../../server/joins/model.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import { usesOf } from '../../server/joins/uses.ts';
import { presentationProblems } from '../../server/joins/views.ts';
import { bare, box, codes, design, graphOf, guideOf, heaterParts, type Json, modelOf, mountE, type Part, pageOf, place, played } from './joins_boxes.support.ts';
import { openAt } from './opened_guide.support.ts';

const [view, other] = [must(groundViews('BOTTOM')[3], 'a standing view'), must(groundViews('BOTTOM')[5], 'another one')];
const reason = 'It seats in a pocket the default view looks at from behind';
/** The displayed steps of a join, each with whether it takes its direction from what its author wrote. */
const written = (made: CompileResult, join: string): boolean[] => made.steps.filter(step => step.join === join).map(step => made.cameras.get(step.key)?.direction.from === 'written');
const turnOf = (model: GraphModel, id: string): readonly number[] => viewTurn(must(pageOf(played(model), id).view(), id));
const UNKNOWN = ['CAMERA_HEAD_UNKNOWN'];
const refused = (model: GraphModel): string[] => compileGraph(model).errors.map(p => p.code);

// Two corners, each taking an insert: the same insert, or one of another kind in the second corner.
const corners = (kinds: 1 | 2): Part[] => [box('plate', 'plate'), box('pin', 'pin', 0, 6, [4, 4, 2]), box('corner0', 'corner', 100), box('insert0', 'insert', 100, 6, [4, 4, 2]), box('corner1', 'corner', 200), kinds === 1 ? box('insert1', 'insert', 200, 6, [4, 4, 2]) : box('insert1', 'insertAlt', 200, 6, [5, 4, 2])];
const prep: Json = { id: 'prep', chapter: 'Bench', base: { part: { name: 'corner' } }, inputs: [{ part: { name: 'insert*' }, how: place('+z', 10) }] };
const prepared = (kinds: 1 | 2, camera?: Json): GraphModel => modelOf(design(corners(kinds)), [prep], { prep: { title: 'Install the insert', ...(camera ? { camera } : {}) } });
const refusedShape = (camera: Json): number => { const found: Problem[] = []; normalizeCamera(camera, 'prep', found); return found.length; };

test('a written focus aims a join\'s first step, another kind of unit carries it on, and the copies frame what they show', () => {
  const focus = { focus: [{ part: { occ: ['insert0'] } }] }, two = guideOf(prepared(2, focus));
  assert.deepEqual(['js_prep', 'js_prep_2'].map(id => two.cameras.get(id)?.aim), [{ from: 'written', step: 'js_prep' }, { from: 'carried', step: 'js_prep' }]);
  assert.equal(pageOf(played(prepared(1, focus)), 'js_prep_copies').focus(), null);
  assert.deepEqual(bare(pageOf(played(prepared(1, focus)), 'js_prep').focus() ?? []), ['insert0']);
});

test('a step whose author names no aim frames everything it shows, its later beats too', () => {
  const parts = [box('halfB', 'half_b', 0, 0, [100, 20, 10]), box('halfA', 'half_a', 100, 0, [100, 20, 10]), box('pin', 'pin', 50, 6, [4, 4, 2])];
  const guide = played(modelOf(design(parts), [{ id: 'split', chapter: 'Prepare', base: { part: { occ: ['halfB'] } }, inputs: [{ part: { occ: ['halfA'] }, how: place('+x', 30) }, { part: { occ: ['pin'] }, how: place('+z', 10) }] }]));
  assert.deepEqual(guide.pages.map(page => [page.id, page.focus()]), [['js_split', null], ['js_split_b2', null]]);
});

test('a focus that names a part of every build keeps the one each build has', () => {
  const plates = Array.from({ length: 12 }, (_, i) => box(`p${i}`, `plate ${i}`, i * 30, 0, [10, 10, 10]));
  const model = modelOf(design(plates, [0, 1, 2, 3].map(c => ({ params: { size: String(c) }, parts: plates.filter((_, i) => i % 4 === c).map(p => p.id) }))),
    [{ id: 'look', verb: 'inspect', chapter: 'Inspect', parts: [{ name: 'plate *' }] }], { look: { camera: { view: 'FRONT', focus: [{ part: { name: 'plate *' } }], reason } } }), { guide } = guideOf(model);
  for (const c of [0, 1, 2, 3]) assert.deepEqual(bare(pageOf(openAt(guide, model, String(c)), 'js_look').focus() ?? []), [`p${c}`, `p${c + 4}`, `p${c + 8}`].sort());
});

test('a step whose view is linked keeps it after the page that shows the copies of the step before', () => {
  const lone = [box('cap', 'cap', 300), box('knob', 'knob', 300, 6, [4, 4, 2]), box('lid', 'lid', 400), box('grip', 'grip', 400, 6, [4, 4, 2])], fit = (id: string, base: string, part: string): Json => ({ id, chapter: 'Bench', base: { part: { name: base } }, inputs: [{ part: { name: part }, how: place('+z', 10) }] });
  const model = modelOf(design([...corners(1), ...lone]), [fit('source', 'cap', 'knob'), prep, fit('linked', 'lid', 'grip')], { source: { camera: { view: other, reason } }, prep: { camera: { view, zoom: 1.5, reason } }, linked: { camera: { orientationLink: { join: 'source', transform: 'identity' }, reason } } });
  assert.deepEqual(played(model).pages.map(page => page.id), ['js_source', 'js_prep', 'js_prep_copies', 'js_linked']);
  assert.deepEqual([turnOf(model, 'js_linked'), turnOf(model, 'js_prep_copies')], [turnOf(model, 'js_source'), turnOf(model, 'js_prep')]);
  assert.notDeepEqual(turnOf(model, 'js_linked'), turnOf(model, 'js_prep'));
});

test('one kind of repeated unit carries its own camera, by class<k>:<n>', () => {
  assert.deepEqual(written(guideOf(prepared(2, { heads: { 'class2:0': { view, reason } } })), 'prep'), [false, true]);
  assert.deepEqual(written(guideOf(prepared(2)), 'prep'), [false, false]);
  const unknown = compileGraph(prepared(2, { heads: { 'class3:0': { view, reason } } })).errors;
  assert.ok(unknown.some(e => e.code === 'CAMERA_HEAD_UNKNOWN' && e.message.includes('class2:0')), 'the refusal names the kinds it does show');
  assert.equal(refusedShape({ heads: { 'class1:0': { view, reason } } }), 1, 'the first step is the join\'s camera itself');
  assert.equal(refusedShape({ heads: { copies: { view, reason } } }), 1, 'a copies step keeps the view before it');
});

test('a later step of one kind takes its own camera before the one written for that step of every kind', () => {
  const project = design([...corners(2), box('cap0', 'cap', 100, 12, [6, 6, 1]), box('cap1', 'cap', 200, 12, [6, 6, 1])]);
  const graph = (heads: Json) => graphOf([{ ...prep, inputs: [...prep['inputs'] as Json[], { part: { name: 'cap' }, how: place('+z', 20) }] }], { prep: { heads: ['Cap the insert'], camera: { heads } } });
  const both = buildModel(project, graph({ 1: { view, reason } })), own = buildModel(project, graph({ 1: { view, reason }, 'class2:1': { view: other, reason } }));
  assert.deepEqual(written(guideOf(both), 'prep'), [false, true, false, true]);
  assert.deepEqual(turnOf(both, 'js_prep_b2'), turnOf(both, 'js_prep_2_b2'));
  assert.deepEqual(turnOf(own, 'js_prep_b2'), turnOf(both, 'js_prep_b2'));
  assert.notDeepEqual(turnOf(own, 'js_prep_2_b2'), turnOf(both, 'js_prep_2_b2'));
  assert.deepEqual(refused(buildModel(project, graph({ 'class3:1': { view, reason } }))), UNKNOWN);
  const shared = graph({ 'class2:1': { zoom: { var: 'cap.zoom' } } });
  shared.vars = { 'cap.zoom': { type: 'zoom', value: 0.5, why: 'Cap close-ups share one scale' } };
  const model = buildModel(project, shared);
  assert.equal(pageOf(played(model), 'js_prep_2_b2').view()?.z, 0.5);
  assert.ok(JSON.stringify(usesOf(model, shared, { var: 'cap.zoom' })).includes('camera.heads.class2:1.zoom'));
});

const sideways = design(heaterParts.map(p => p.id === 'screw2' ? { ...p, at: [25, 0, 0], size: [20, 3, 3], head: [1, 0, 0] } : p), [mountE]);
const lead: Json = { id: 'lead', chapter: 'Assemble', base: { part: { occ: ['frame'] } }, inputs: [{ part: { occ: ['fan'] }, how: place('+z', 30) }] };
const heater: Json = { id: 'heater', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['screw1'] }, how: place('-z', 40) }, { part: { occ: ['screw2'] }, how: place('+x', 40) }] };
const heated = (camera: Json, more: Json = {}, joins: Json[] = [heater], steps: Json = {}): GraphModel => modelOf(sideways, joins, { heater: { heads: ['Insert the side screw'], camera, ...more }, ...steps });

test('a later step carries its own reasoned view and focus while the first carries on the camera before it', () => {
  const model = heated({ heads: { 1: { view, focus: [{ part: { occ: ['screw2'] } }], reason } } });
  assert.deepEqual(written(guideOf(model), 'heater'), [false, true]);
  assert.deepEqual(played(model).pages.map(page => page.focus() && bare(page.focus() ?? [])), [null, ['screw2']]);
  for (const heads of [{ 1: { view } }, { 0: { view, reason } }, { 1: { reason } }]) assert.equal(refusedShape({ heads }), 1, JSON.stringify(heads));
  assert.deepEqual(refused(heated({ heads: { 2: { view, reason } } })), UNKNOWN);
  assert.ok(refused(heated({ heads: { 1: { view, reason } } }, { continues: 'lead' }, [lead, heater])).includes('CAMERA_HEAD_UNKNOWN'), 'a join folded into the step before it shows no step of its own');
  assert.ok(heated({ heads: { 1: { focus: [{ part: { occ: ['screw2'] } }, { result: 'missing' }], reason } } }).problems.some(p => p.code === 'UNKNOWN_RESULT'));
  assert.ok(presentationReferences(heated({ heads: { 1: { focus: [{ result: 'lead' }], reason } } }, {}, [lead, heater]).graph).some(r => r.join === 'lead'), 'a join a focus names cannot be deleted');
});

test('a later step\'s own zoom on a linked camera is kept exactly as written', () => {
  const model = heated({ orientationLink: { join: 'lead', transform: 'identity' }, heads: { 1: { zoom: 0.65, reason } } }, {}, [lead, heater], { lead: { camera: { view, zoom: 0.8, reason } } });
  assert.equal(pageOf(played(model), 'js_heater_b2').view()?.z, 0.65);
  assert.deepEqual(turnOf(model, 'js_heater_b2'), turnOf(model, 'js_lead'));
});

test('a later-step camera of a join only one build has is judged where that join is shown', () => {
  const project = design([box('duct', 'duct', 0, 0, [40, 40, 20]), box('fan', 'fan', 0, 15, [40, 40, 10]), { id: 'block', name: 'block', at: [0, 60, 0], size: [20, 20, 10] },
    { id: 'screwA', name: 'screw', at: [0, 60, -5], size: [3, 3, 20], head: [0, 0, -1] }, { id: 'screwB', name: 'screw', at: [25, 60, 0], size: [20, 3, 3], head: [1, 0, 0] }],
  [{ params: { mount: 'P' }, parts: ['duct', 'fan'] }, { params: { mount: 'E' }, parts: ['duct', 'fan', 'block', 'screwA', 'screwB'] }]);
  const model = (head: number, mount?: string): GraphModel => modelOf(project, [
    { id: 'fan', chapter: 'Assemble', base: { part: { occ: ['duct'] } }, inputs: [{ part: { occ: ['fan'] }, how: place('+z', 30) }] },
    { id: 'block', chapter: 'Assemble', base: { part: { occ: ['block'] } }, inputs: [{ part: { occ: ['screwA'] }, how: place('-z', 40) }, { part: { occ: ['screwB'] }, how: place('+x', 40) }] },
  ], { block: { heads: ['Insert the side screw'], camera: { heads: { [head]: { view, focus: [{ part: { occ: ['screwB'] } }], reason } } } } }, mount ? project.samples.filter(s => s.params['mount'] === mount) : undefined);
  assert.deepEqual(written(guideOf(model(1)), 'block'), [false, true]);
  assert.deepEqual([undefined, 'E', 'P'].map(mount => refused(model(1, mount))), [[], [], []]);
  assert.deepEqual([undefined, 'E', 'P'].map(mount => refused(model(2, mount))), [UNKNOWN, UNKNOWN, []], 'mount P shows no block to judge');
});

// A plate taking three equal screws and then a bracket: the screws go in staggered in one step.
const row: Part[] = [box('plate', 'plate', 0, 0, [100, 40, 4]), ...[-15, -10, 10].map((x, i): Part => ({ id: `s${i}`, name: 'screw', at: [x, i ? 0 : 10, 8], size: [3, 3, 6], head: [0, 0, 1] })), { id: 'bracket', name: 'bracket', at: [-45, 15, 4], size: [6, 6, 4] }];
const load: Json = { id: 'load', chapter: 'Build', base: { part: { occ: ['plate'] } }, inputs: [{ part: { name: 'screw' }, how: place('+z', 20) }, { part: { occ: ['bracket'] }, how: place('+z', 10) }] };
const perScrew = ['Fit the second screw', 'Fit the third screw', 'Fit the bracket'];

test('titles and cameras written for every screw\'s own step keep naming their steps once the screws go in together', () => {
  const shown = (steps: Json) => {
    const model = modelOf(design(row), [load], { load: { title: 'Fit the first screw', ...steps } }), made = guideOf(model), moved = new Map(played(model).pages.map(page => [page.id, bare(page.moving).join()]));
    return { made, steps: made.steps.map((step, i) => [step.title, moved.get(step.key), written(made, 'load')[i]]), folded: made.warnings.filter(w => w.code === 'HEAD_FOLDED').map(w => w.message) };
  };
  const wanted = [['Fit the first screw', 's0,s1,s2', false], ['Fit the bracket', 'bracket', true]], old = shown({ heads: perScrew, camera: { heads: { 3: { view, reason } } } });
  assert.deepEqual([old.steps, old.made.untitled], [wanted, []]);
  assert.deepEqual([old.folded.length, old.folded[0]?.includes('heads[0]'), old.folded[1]?.includes('heads[1]')], [2, true, true], 'the titles of the folded screws are named, never given to another step');
  const screwCamera = shown({ heads: perScrew, camera: { heads: { 2: { view, reason }, 3: { view, reason } } } });
  assert.deepEqual(screwCamera.steps, wanted);
  assert.ok(screwCamera.folded.some(message => message.includes('camera.heads.2')));
  const now = shown({ heads: ['Fit the bracket'], camera: { heads: { 1: { view, reason } } } });
  assert.deepEqual([now.steps, now.folded], [wanted, []]);
  assert.match(shown({}).made.untitled[0]?.message ?? '', /step heads\[0\]/, 'a missing title is asked for the step as it is shown');
});

/** Left and right joins that each fit three screws and a bracket to a corner, and with `kinds` one screw and a bracket to another kind of corner. */
function linkedSides(left: Json, right: Json, kinds = true): [string, string, string | null][] {
  const side = (s: string, x: number): Part[] => [
    box(`${s}c0`, `corner${s}`, x), ...[0, 1, 2].map((i): Part => ({ id: `${s}a${i}`, name: `screw${s}`, at: [x - 6 + i * 6, 0, 8], size: [3, 3, 6], head: [0, 0, 1] })), box(`${s}b0`, `bracket${s}`, x + 8, 7, [4, 4, 4]),
    ...(kinds ? [box(`${s}c1`, `corner${s}`, x + 100, 0, [24, 20, 10]), { id: `${s}a3`, name: `screw${s}`, at: [x + 100, 0, 8], size: [3, 3, 6], head: [0, 0, 1] } as Part, box(`${s}b1`, `bracket${s}`, x + 108, 7, [4, 4, 4])] : []),
  ];
  const join = (id: string, s: string): Json => ({ id, chapter: 'Bench', base: { part: { name: `corner${s}` } }, inputs: [{ part: { name: `screw${s}` }, how: place('+z', 20) }, { part: { name: `bracket${s}` }, how: place('+z', 10) }] });
  const made = guideOf(modelOf(design([...side('L', 100), ...side('R', 500)]), [join('left', 'L'), join('right', 'R')],
    { left: { title: 'Fit the first screw', ...left, camera: { view, reason } }, right: { title: 'Fit the first screw', ...right, camera: { orientationLink: { join: 'left', transform: 'identity' } } } }));
  assert.deepEqual(made.untitled, []);
  return made.steps.map(step => { const { from, step: source } = must(made.cameras.get(step.key), step.key).direction; return [step.key, step.title, from === 'linked' ? source : null]; });
}

test('a camera link pairs the shown steps kind by kind, whatever numbering each join was written in', () => {
  const written = { heads: perScrew, classes: ['Fit the other corner screw'] };
  const titles = [['', 'Fit the first screw'], ['_b2', 'Fit the bracket'], ['_2', 'Fit the other corner screw'], ['_2_b2', 'Fit the second screw']] as const;
  assert.deepEqual(linkedSides(written, written), [...titles.map(([step, title]) => [`js_left${step}`, title, null]), ...titles.map(([step, title]) => [`js_right${step}`, title, `js_left${step}`])]);
  assert.deepEqual(linkedSides({ heads: perScrew }, { heads: ['Fit the bracket'] }, false).slice(2), [['js_right', 'Fit the first screw', 'js_left'], ['js_right_b2', 'Fit the bracket', 'js_left_b2']]);
  const taught = { heads: ['Fit the bracket'], classes: ['Fit the other corner screw'], teaching: { batches: [[0], [1]] } };
  assert.deepEqual(linkedSides(taught, taught).slice(4).map(([step, , source]) => [step, source]), titles.map(([step]) => [`js_right${step}`, `js_left${step}`]), 'taught in batches, nothing folds');
});

test('a join that goes on in the step before it is no picture of its chapter', () => {
  const first: Json = { id: 'first', chapter: 'Bench', base: { part: { occ: ['plate'] } }, inputs: [{ part: { occ: ['pin'] }, how: place('+z', 10) }] };
  const second: Json = { id: 'second', chapter: 'Bench', base: { result: 'first' }, inputs: [{ part: { occ: ['corner0'] }, how: place('+z', 10) }] };
  assert.deepEqual(codes(presentationProblems(graphOf([first, second], { second: { continues: 'first', camera: { cover: { view: 'FRONT+TOP', focus: [] } } } })).filter(p => p.code === 'NARRATION_CONTINUATION_INVALID')), ['NARRATION_CONTINUATION_INVALID second']);
});

const approved = { said: 'Show this gap flat', on: '2026-12-31' }, flat = { projection: 'orthographic', approved }, own = { view, reason, ...flat };
/** The steps of a guide that play flat, and the joins told that they asked for it without an approval. */
const flatIn = (model: GraphModel): [string[], string[]] => [played(model).pages.filter(page => page.view()?.projection).map(page => page.id), presentationProblems(model.graph).filter(p => p.code === 'ORTHOGRAPHIC_NOT_APPROVED').map(p => String(p.join))];

test('a step plays flat on a valid approval of its own, its copies with it, and no other step does, whatever gives it its camera', () => {
  const identity = { orientationLink: { join: 'lead', transform: 'identity' } }, after = (camera: Json, more: Json = {}): GraphModel => heated(camera, more, [lead, heater], { lead: { camera: own } }), stage = (camera: Json, model: GraphModel): GraphModel => { const graph = structuredClone(model.graph); Object.assign(graph.presentation, { chapters: { Assemble: { camera } } }); return buildModel(model.project, graph); };
  const ways: [string, GraphModel, string[], string[]?][] = [
    ['its own camera', heated(own), ['js_heater']],
    ['its own approval on the view its stage gives', stage({ view, reason }, heated(flat)), ['js_heater']],
    ['its own approval on a linked view', heated({ ...identity, ...flat }, {}, [lead, heater], { lead: { camera: { view, reason } } }), ['js_heater']],
    ['a stage that is flat', stage(own, heated({})), [], ['undefined']],
    ['carried on', after({}), ['js_lead']],
    ['the same view written again', after({ view, reason }), ['js_lead']],
    ['linked', after(identity), ['js_lead']],
    ['continued', after({}, { continues: 'lead' }), ['js_lead']],
    ['continued, with an approval on a camera that is not played', after(own, { continues: 'lead' }), ['js_lead']],
    ['a second head with a zoom', heated({ ...own, heads: { 1: { zoom: 0.65, reason } } }), ['js_heater']],
    ['a second head with the same view', heated({ ...own, heads: { 1: { view, reason } } }), ['js_heater']],
    ['copies', prepared(1, own), ['js_prep', 'js_prep_copies']],
    ['copies of a step that is not flat', prepared(1, { view, reason }), []],
    ['another kind of unit', prepared(2, own), ['js_prep']],
    ['asked for without an approval', heated({ view, reason, projection: 'orthographic' }), [], ['heater']],
  ];
  for (const [way, model, steps, told = []] of ways) assert.deepEqual(flatIn(model), [steps, told], way);
  assert.deepEqual(played(prepared(1, own)).pages.filter(page => page.view(true)?.projection), [], 'a stage picture is never flat');
});

test('what is no approval when it is written is none in a stored graph either', () => {
  for (const bad of [undefined, null, 'yes', {}, { said: approved.said }, { on: approved.on }, { ...approved, said: ' ' }, { ...approved, said: MISSING_NOTE }, { ...approved, on: 'bad' }, { ...approved, on: '2026-02-30' }, { ...approved, on: '' }, { ...approved, by: 'an agent' }]) {
    const camera = { ...own, approved: bad };
    assert.deepEqual(flatIn(heated(camera)), [[], ['heater']], JSON.stringify(bad));
    if (bad !== undefined) assert.equal(refusedShape(camera), 1, JSON.stringify(bad));
  }
  assert.equal(refusedShape({ ...own, projection: 'perspective' }), 1, 'an approval of nothing');
  assert.equal(refusedShape(own), 0);
});

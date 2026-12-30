import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { assertAuthoredCopy, cleanDisplayName, effectiveCopyContext, validateAuthoredCopy, validateCopy, validateCopyString } from '../../server/joins/copy.ts';
import type { CopyOffence } from '../../server/joins/copy.ts';
import type { Answer } from '../../server/joins/api.ts';
import { emptyGraph, Refused } from '../../server/joins/model.ts';
import { readerName, sizeNeutralNames } from '../../server/joins/names.ts';
import { guideOf } from '../../core/guide.support.ts';
import type { Guide, GuidePage } from '../../core/guide.ts';
import { storePlan } from './stored_plan.support.ts';

const store = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-copy-'));
process.env['JOINS_STORE_DIR'] = store;
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(store, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(store, 'project-revisions');
process.env['JOINS_SEQUENCE_DIR'] = path.join(store, 'written');
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { readGraph, storePaths } = await import('../../server/joins/store.ts');
test.after(() => fs.rmSync(store, { recursive: true, force: true }));

const problems = (answer: Answer): CopyOffence[] => answer['problems'] as CopyOffence[];
/** A full compile report's findings (build.ts compileNow): the copy guard's offences among them. */
const findings = (answer: Answer): CopyOffence[] => answer['findings'] as CopyOffence[];
interface Counted { count: number; byCode: Record<string, number> }
/** A build's answer: what it found, as information. */
const installed = (answer: Answer): { changes: { new: Counted } | null; invariants: Counted; findings: { compiled: Counted } } => answer as never;
const rules = (offences: { rule: string }[]): string[] => offences.map(o => o.rule);
const string = (value: string) => validateCopyString(value, { path: 'title', stage: 'Bench', step: 'Fit the corner' });
const context = { datasetNames: ['sample-project'], configurationWords: ['FAMILY9'], dimensionValues: [250, 300] };
/** A guide of pages with these titles, each showing its parts. */
const guide = (titles = ['Fit the corner'], more: Partial<Pick<GuidePage, 'text' | 'moves' | 'sets' | 'follows'>> = {}, shows: string[] = []): Guide => guideOf(titles.map((title, i) => ({ id: `s${i}`, title, stage: 'Bench', shows, ...more })));

test('CAD decoration cleanup preserves exact hardware designations and half letters', () => {
  assert.equal(cleanDisplayName('[a]_knuckle_b_x2'), 'knuckle b');
  assert.equal(cleanDisplayName('gusset_cap_BHCS_x20'), 'gusset cap BHCS');
  for (const name of ['M3X16 SHCS', '24mm pivot pin', 'M3xD5x4 threaded heat set insert', 'GT2 20T 9mm pulley', 'HFSB5-2020']) assert.equal(cleanDisplayName(name), name);
  assert.equal(cleanDisplayName('M3X16 SHCS x20:2'), 'M3X16 SHCS');
});

test('compiler uses the cleaner for generated names and retains hardware case', () => {
  const names = sizeNeutralNames({ axes: [], dimensions: [] }, ['[a]_knuckle_b_x2', 'M3X16 SHCS', '24mm pivot pin']);
  const knuckle = names.get('[a]_knuckle_b_x2'); assert.ok(knuckle);
  assert.equal(readerName(knuckle), 'Knuckle B');
  assert.equal(names.get('M3X16 SHCS'), 'M3X16 SHCS');
  assert.equal(names.get('24mm pivot pin'), '24mm pivot pin');
});

for (const [rule, value] of [
  ['INTERNAL_ID', 'Fit occ_deadbeef'], ['INTERNAL_ID', 'grp_corner'], ['INTERNAL_ID', 'js_install'], ['INTERNAL_ID', 'flap_rail_a'],
  ['CAD_MULTIPLICITY', 'Flap rail a x2'], ['BRACKET_TAG', '[a] knuckle b'],
  ...['in progress', 'preparation', 'pending', 'prepared', 'temp', 'test', 'draft'].map(s => ['PROCESS_STATUS', `Gusset ${s}`]),
  // Served descriptions that were an author's verification notes, not builder instructions.
  ...['Insert fit, support and plate insert identities remain unverified.', 'Some insert seats still need reconciliation.', 'Known CAD issue: the standoff overlaps the joint pocket near its seat.',
    'The bed carrier is not attached to the frame in this preview.', 'Preview omits thread rotation and verified engagement.', 'Top cover retention remains unqualified.', 'The skirt fit remains open.',
    'Capture, support and driver access have not been verified for every configuration.', 'The blower hose-clamp fit and handling remain unresolved.', 'Belt relief and final tension remain undemonstrated.',
    'Threading and final tension are not demonstrated.', 'That later transfer is not fully represented.', 'The screw and its member are reference-only.', 'Heater attachment is not defined in the current source.',
    'Admitted contact at the seat', 'Native check of the hinge', 'Proof of the route', 'LOOK of the door', 'Placeholder bracket'].map(s => ['VERIFICATION_NOTE', s]),
] as const) test(`${rule}: ${value}`, () => {
  const offence = string(value).find(o => o.rule === rule);
  assert.ok(offence);
  assert.equal(offence.code, 'COPY_INVALID'); assert.equal(offence.value, value);
  assert.equal(offence.where.stage, 'Bench'); assert.equal(offence.where.step, 'Fit the corner');
  assert.ok(offence.suggestion); assert.ok(offence.alternatives?.length);
});

test('a physical adjective is not status language: "prepared" before its noun passes, a trailing or lone one does not', () => {
  for (const value of ['Fit the prepared skirt to the rear frame.', 'Set the prepared logo skirt on its posts.', 'Prepared skirt']) assert.ok(!rules(string(value)).includes('PROCESS_STATUS'), value);
  for (const value of ['Skirt prepared', 'Skirt prepared and fitted', 'prepared', 'Skirt (prepared)']) assert.ok(rules(string(value)).includes('PROCESS_STATUS'), value);
});

test('builder instructions keep their shop words, and an authored body with a verification note is refused', () => {
  for (const value of ['Keep the carriage retained on its supplied rail.', 'Look for the arrow on the pulley.', 'Leave the ten clearance holes untapped.', 'Hold the plate and keep the attachment screw in place.']) {
    assert.ok(!rules(string(value)).includes('VERIFICATION_NOTE'), value);
  }
  // A part's own name is its identity, not authored prose.
  assert.ok(!rules(validateCopyString('Splash proof cover', { path: 'partNames' }, {}, true, 'callout', true)).includes('VERIFICATION_NOTE'));
  assert.ok(rules(validateAuthoredCopy({ op: 'set-text', id: 'leg', title: 'Fit the leg', body: 'Leg support remains unverified.' })).includes('VERIFICATION_NOTE'));
});

test('configuration and dataset checks use caller-owned facts, not project names', () => {
  for (const [value, rule] of [['250mm vertical', 'BUILD_DIMENSION'], ['300x300x250 enclosure', 'BUILD_DIMENSION'], ['FAMILY9 side', 'CONFIGURATION_CODE'], ['sample-project side', 'DATASET_NAME']] as const) {
    assert.ok(rules(validateCopyString(value, { path: 'name' }, context)).includes(rule));
  }
  assert.deepEqual(string('24mm pivot pin'), []);
  assert.deepEqual(string('M3X16 SHCS'), []);
  assert.deepEqual(string('2x Knuckle B'), []);
  assert.deepEqual(validateCopyString('Mount on the carriage', { path: 'title' }, { datasetNames: ['carriage'] }), []);
});

test('physical lower-case words are distinct from machine configuration codes', () => {
  const ctx = { configurationWords: ['no', 'FL', 'family9', 'Cube'] };
  assert.deepEqual(validateCopyString('Spacer (no threads)', { path: 'name' }, ctx, true, 'name'), []);
  assert.deepEqual(validateCopyString('Fit the spacer with no threads', { path: 'title' }, ctx), []);
  for (const code of ['NO spacer', 'FL spacer', 'family9 spacer', 'FAMILY9 spacer', 'Cube panel', 'Fit the Cube top panel', 'CUBE panel']) {
    assert.ok(rules(validateCopyString(code, { path: 'name' }, ctx)).includes('CONFIGURATION_CODE'), code);
  }
});

test('scoped inventory checks every included alias and fallback while leaving unrelated names alone', () => {
  const ctx = { partNames: { included: 'Bracket', unrelated: 'pending x20' }, occurrenceNames: { a: 'included', b: 'unrelated' }, partNameScope: ['included'] };
  assert.deepEqual(validateCopy(guide(), ctx), []);
  assert.ok(validateCopy(guide(), { ...ctx, partNameScope: ['unrelated'] }).some(o => o.rule === 'PROCESS_STATUS'));
  assert.ok(validateCopy(guide(), { ...ctx, partNames: {}, occurrenceNames: { a: 'part_name' }, partNameScope: ['part_name'] }).some(o => o.rule === 'INTERNAL_ID'));
  const whole = { partNames: ctx.partNames, occurrenceNames: ctx.occurrenceNames };
  assert.ok(validateCopy(guide(), whole).some(o => o.rule === 'PROCESS_STATUS'));
  assert.ok(validateCopy(guide(['Fit occ_deadbeef']), { ...ctx, partNameScope: [] }).some(o => o.rule === 'INTERNAL_ID'));
});

test('all fields are visited and every violation is returned', () => {
  const own = guide([''], { text: 'pending', moves: [{ of: 0, start: 0, ms: 500, cart: 'm0', name: 'preparation in progress' }], sets: [{ id: 'internal_id_is_allowed', of: 0, name: 'set_name' }] });
  const offences = validateCopy({ ...own, atoms: [[0, '[b] Knuckle x2']], stages: [{ id: 'bench', label: 'draft' }], carts: [{ id: 'unit', name: 'unit_name', at: [] }] }, { partNames: { raw: 'Part x20' } });
  assert.ok(rules(offences).includes('EMPTY_TITLE'));
  for (const field of ['pages[0].text', 'pages[0].moves[0].name', 'pages[0].sets[0].name', 'atoms[0].name', 'stages["bench"].label', 'carts[0].name', 'partNames["raw"]']) assert.ok(offences.some(o => o.where.path === field), field);
});

test('consecutive titles require one operation', () => {
  assert.ok(rules(validateCopy(guide(['Fit the corner', 'Fit the corner']))).includes('REPEATED_TITLE'));
  assert.deepEqual(validateCopy(guide(['Fit the corner', 'Fit the corner'], { follows: true })), []);
  assert.deepEqual(validateCopy(guide(['Fit the corner', 'Seat the nut', 'Fit the corner'])), []);
});

test('a callout names the held unit and allows hardware on one part type', () => {
  const ctx = { occurrenceNames: { h: 'Knuckle B', a: 'Flap rail A', v: 'Upright' } }, held = (name: string) => validateCopy(guide(['Hang the right flap'], { moves: [{ of: 1, start: 0, ms: 500, cart: 'm0', name }] }, ['occ|h', 'occ|a', 'occ|v']), ctx);
  const offence = held('Knuckle B').find(o => o.rule === 'UNIT_LABEL');
  assert.ok(offence); assert.equal(offence.where.callout, 'Knuckle B'); assert.match(offence.suggestion, /Flap rail A/);
  assert.deepEqual(held('Right flap'), []);
});

test('write validation catches nested copy without rejecting CAD selectors or result references', () => {
  const request = { op: 'batch', ops: [{ op: 'add', join: { id: 'internal_id', name: 'knuckle_b preparation in progress', chapter: 'draft', base: { result: 'internal_id' }, inputs: [{ part: { name: '[a]_gusset_x12' } }] } }, { op: 'set-text', id: 'internal_id', title: '', body: 'pending' }] };
  const offences = validateAuthoredCopy(request);
  assert.ok(rules(offences).includes('EMPTY_TITLE')); assert.equal(offences.length, 5);
  assert.deepEqual(validateAuthoredCopy({ op: 'add', join: { name: 'Gusset', base: '[a]_gusset_x12' } }), []);
});

test('an explicit native-parts motion caption passes the authored-copy guard directly and in batches', () => {
  const request = { op: 'set-label', id: 'adjust', input: 'motion', label: '' };
  assert.deepEqual(validateAuthoredCopy(request), []);
  assert.deepEqual(validateAuthoredCopy({ op: 'batch', ops: [request] }), []);
  for (const input of [0, 'batch:0', 'concurrent:0']) assert.ok(rules(validateAuthoredCopy({ ...request, input })).includes('EMPTY_TITLE'));
  assert.ok(rules(validateAuthoredCopy({ ...request, label: ' ' })).includes('EMPTY_TITLE'));
  assert.ok(rules(validateAuthoredCopy({ ...request, label: 'pending' })).includes('PROCESS_STATUS'));
});

test('the API reaches ordinary join validation for a native-parts motion caption', async () => {
  const answer = await handle({ dataset: 'enclosure', expectedRev: 0, op: 'set-label', id: 'missing', input: 'motion', label: '' });
  assert.equal(answer.ok, false);
  assert.ok(problems(answer).length);
  assert.ok(!problems(answer).some(p => p.code === 'COPY_INVALID'), JSON.stringify(answer));
  assert.equal(readGraph('enclosure').rev, 0);
});

test('API rejects writes and batches atomically with COPY_INVALID before normalization', async () => {
  for (const request of [
    { op: 'set-presentation', presentation: { title: '' } },
    { op: 'add', join: { name: 'corner_preparation in progress' } },
    { op: 'batch', ops: [{ op: 'set-presentation', presentation: { title: 'Enclosure' } }, { op: 'set-text', id: 'missing', title: 'pending' }] },
  ]) {
    const a = await handle({ dataset: 'enclosure', expectedRev: 0, ...request });
    assert.equal(a.ok, false, JSON.stringify(a)); assert.ok(problems(a).every(p => p.code === 'COPY_INVALID'));
    assert.equal(readGraph('enclosure').rev, 0); assert.equal(readGraph('enclosure').presentation.title, undefined);
  }
});

test('authored adjacent titles and misleading result names are refused immediately', async () => {
  const { loadProject } = await import('../../server/joins/project.ts');
  const project = await loadProject('enclosure');
  const graph = emptyGraph('enclosure'); graph.joins = [{ id: 'first', verb: 'given', chapter: 'Bench' }, { id: 'second', verb: 'given', chapter: 'Bench' }];
  graph.presentation = { steps: { first: { title: 'Fit the corner' }, second: { title: 'Seat the nut' } } };
  assert.throws(() => assertAuthoredCopy({ op: 'set-text', id: 'second', title: 'Fit the corner' }, project, graph), (e: unknown) => e instanceof Refused && e.problems.some(p => p.code === 'COPY_INVALID' && p.message.includes('adjacent')));
  const a = await handle({ op: 'batch', dataset: 'enclosure', expectedRev: 0, reason: 'A flap named after one of its parts.', ops: [{ op: 'add', join: { id: 'flap', verb: 'given', name: 'Knuckle B', parts: [{ name: '[a]_knuckle_b_x2' }, { name: '*_flap_rail_a_x2' }, { name: '*_upright_x6' }] } }, { op: 'set-text', id: 'flap', title: 'Hang the right flap' }] });
  assert.equal(a.ok, false, JSON.stringify(a).slice(0, 400));
  assert.ok(problems(a).some(p => p.rule === 'UNIT_LABEL'), JSON.stringify(a).slice(0, 400));
  assert.equal(readGraph('enclosure').rev, 0);
});

test('graph compile ignores unrelated retained aliases but checks aliases for its resolved parts', async () => {
  const paths = storePaths('enclosure'); fs.mkdirSync(paths.dir, { recursive: true });
  storePlan(paths.graph, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 0, presentation: {}, positions: {}, joins: [] });
  fs.mkdirSync(path.join(store, 'written'), { recursive: true });
  const table = path.join(store, 'written', 'enclosure.part_names.json');
  fs.writeFileSync(table, JSON.stringify({ version: 1, names: { hardware: 'pending x20' } }));
  const a = await handle({ op: 'compile', dataset: 'enclosure', write: false });
  assert.equal(a.ok, true, JSON.stringify(a).slice(0, 500));
  const { loadProject } = await import('../../server/joins/project.ts');
  const project = await loadProject('enclosure');
  const part = [...project.occ.values()].find(o => o.name === '[a]_knuckle_b_x2'); assert.ok(part);
  storePlan(paths.graph, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 0, presentation: {}, positions: {}, joins: [{ id: 'seed', verb: 'reference', name: 'Knuckle B', parts: [{ occ: [part.occId] }] }] });
  fs.writeFileSync(table, JSON.stringify({ version: 1, names: { [part.name]: 'pending x20' } }));
  const selected = await handle({ op: 'compile', dataset: 'enclosure', write: false, report: 'full' });
  assert.equal(selected.ok, true, JSON.stringify(selected).slice(0, 500)); assert.ok(findings(selected).some(p => p.rule === 'PROCESS_STATUS' && p.where.path.includes('partNames')));
  fs.rmSync(table);
});

test('generated alias tables remain fully checked, retained tables use the resolved scope', () => {
  const table = path.join(store, 'written', 'enclosure.part_names.json');
  const generated = { included: 'Bracket', unrelated: 'Pending' };
  const scoped = { occurrenceNames: { a: 'included' }, partNameScope: ['included'] };
  fs.mkdirSync(path.dirname(table), { recursive: true });
  for (const doc of [null, { generated: 'written by the join graph on write-sequence', names: { unrelated: 'Old alias' } }]) {
    fs.rmSync(table, { force: true });
    if (doc) fs.writeFileSync(table, JSON.stringify(doc));
    const ctx = effectiveCopyContext('enclosure', generated, scoped);
    assert.equal(ctx.partNames, generated);
    assert.equal(Object.hasOwn(ctx, 'partNameScope'), false);
    assert.ok(validateCopy(guide(), ctx).some(o => o.rule === 'PROCESS_STATUS'));
  }
  fs.writeFileSync(table, JSON.stringify({ version: 1, names: generated }));
  assert.deepEqual(validateCopy(guide(), effectiveCopyContext('enclosure', generated, scoped)), []);
  fs.rmSync(table);
});

test('compile and write-sequence share retained alias admission and leave that table untouched', async () => {
  const paths = storePaths('enclosure'), table = path.join(store, 'written', 'enclosure.part_names.json');
  fs.mkdirSync(paths.dir, { recursive: true }); fs.mkdirSync(path.dirname(table), { recursive: true });
  storePlan(paths.graph, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 0, presentation: {}, positions: {}, joins: [] });
  const { loadProject } = await import('../../server/joins/project.ts');
  const project = await loadProject('enclosure');
  const part = [...project.occ.values()].find(o => o.name === '[a]_knuckle_b_x2'); assert.ok(part);
  const text = JSON.stringify({ version: 1, names: { unrelated: 'pending x20', [part.name]: 'Knuckle B' } });
  fs.writeFileSync(table, text);
  const compiled = await handle({ op: 'compile', dataset: 'enclosure', write: false });
  assert.equal(compiled.ok, true, JSON.stringify(compiled).slice(0, 1500));
  // A graph that breaks an invariant is written where nothing is served yet, with the violation in its answer, and
  // the table stays. Every part of an empty graph is in the rest of the machine, so here a join names a part that no
  // step shows.
  storePlan(paths.graph, { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 0, presentation: {}, positions: {}, joins: [{ id: 'seed', verb: 'reference', name: 'Knuckle B', parts: [{ occ: [part.occId] }] }] });
  const written = await handle({ op: 'build', dataset: 'enclosure', expectedRev: 0 });
  assert.equal(written.ok, true, JSON.stringify(written).slice(0, 500));
  assert.ok(installed(written).invariants.byCode['INVARIANT_3_NEVER_SHOWN'], JSON.stringify(written).slice(0, 500));
  assert.equal(fs.readFileSync(table, 'utf8'), text);
  const output = path.join(store, 'written', 'enclosure.json');
  assert.equal(fs.existsSync(output), true);
  fs.writeFileSync(table, JSON.stringify({ version: 1, names: { [part.name]: 'Pending' } }));
  // Compile and build find the same offence in the table the guide keeps, and neither is refused for it.
  for (const op of ['compile', 'build']) {
    const result = await handle({ op, dataset: 'enclosure', expectedRev: 0, write: false, report: 'full' });
    assert.equal(result.ok, true, JSON.stringify(result).slice(0, 500));
    if (op === 'compile') assert.ok(findings(result).some(p => p.rule === 'PROCESS_STATUS' && p.where.path.includes('partNames')));
    else assert.ok(installed(result).findings.compiled.byCode['COPY_INVALID'], JSON.stringify(result).slice(0, 500));
  }
  for (const file of [table, output, paths.report]) fs.rmSync(file);
});

test('compile finds every copy offence, and build writes the guide with them in the answer', async () => {
  const graph = { format: 'monolith-join-graph-v2', dataset: 'enclosure', rev: 7, presentation: {}, positions: {}, joins: [{ id: 'seed', verb: 'reference', name: 'knuckle_b preparation in progress', parts: [{ name: '[a]_knuckle_b_x2' }] }] };
  const paths = storePaths('enclosure'); fs.mkdirSync(paths.dir, { recursive: true }); storePlan(paths.graph, graph);
  const compiled = await handle({ op: 'compile', dataset: 'enclosure', expectedRev: 7, write: false, report: 'full' });
  assert.equal(compiled.ok, true, JSON.stringify(compiled).slice(0, 500));
  assert.ok(findings(compiled).some(p => p.code === 'COPY_INVALID'), JSON.stringify(compiled).slice(0, 500));
  // The first build has no report to compare with, the second finds nothing new.
  for (const pass of ['first', 'second'] as const) {
    const a = await handle({ op: 'build', dataset: 'enclosure', expectedRev: 7 });
    assert.equal(a.ok, true, JSON.stringify(a).slice(0, 500));
    assert.ok(installed(a).findings.compiled.byCode['COPY_INVALID'], JSON.stringify(a).slice(0, 500));
    assert.equal(installed(a).changes?.new.count, pass === 'first' ? undefined : 0);
  }
  for (const file of [paths.report, path.join(store, 'written', 'enclosure.json')]) fs.rmSync(file);
});

test('imported part identities keep their physical specification, authored copy does not', () => {
  const ctx = { configurationWords: ['mgn7h', 'mgn9c', 'awd'], dimensionValues: [250, 300] };
  // A part name says what the part is: its size and its rail type are the part, not a build qualifier.
  for (const name of ['100x100mm silicone bed heater', '120x120mm MIC6', 'Spool 200x78 reference', 'MGN7H Carriage', 'MGN9C rail']) {
    assert.deepEqual(validateCopyString(name, { path: 'partNames' }, ctx, true, 'callout', true), [], name);
    assert.deepEqual(validateCopyString(name, { path: 'parts.displayName' }, ctx, true, 'text', true), [], name);
  }
  // The other rules still hold for imported names.
  assert.ok(rules(validateCopyString('Back_sheet_holder', { path: 'partNames' }, ctx, true, 'callout', true)).includes('INTERNAL_ID'));
  assert.ok(rules(validateCopyString('Gusset x20', { path: 'partNames' }, ctx, true, 'callout', true)).includes('CAD_MULTIPLICITY'));
  assert.ok(rules(validateCopyString('Knuckle [a]', { path: 'partNames' }, ctx, true, 'callout', true)).includes('BRACKET_TAG'));
  // Authored titles and callouts are still refused for build sizes and configuration codes.
  assert.ok(rules(validateCopyString('Fit the 300 enclosure top', { path: 'title' }, ctx)).includes('BUILD_DIMENSION'));
  assert.ok(rules(validateCopyString('Fit the MGN7H rail clamp', { path: 'title' }, ctx)).includes('CONFIGURATION_CODE'));
  // In a compiled guide the part names and the names of parts are imported, the steps are authored.
  const own = { ...guide(['Fit the MGN7H carriage plate'], {}, ['occ|c']), atoms: [[1, 'MGN7H Carriage']] as Guide['atoms'] };
  const found = validateCopy(own, { ...ctx, partNames: { 'MGN7H Carriage': 'MGN7H Carriage', '100x100mm_silicone_bed_heater': '100x100mm silicone bed heater' }, occurrenceNames: { c: 'MGN7H Carriage' } });
  assert.deepEqual(found.map(o => `${o.rule} ${o.where.path}`), ['CONFIGURATION_CODE pages[0].title']);
});

test('DISPLAY_CASE allows dimension separators and prepositional articles while still catching part letters', () => {
  for (const ok of ['M5 shim, 8 x 1 mm', '5 x 3 mm latex (3050)', 'O-ring 29.6 x 3.55 mm (36.7 mm OD)', '100W PTC heater core (98 x 32 mm)', 'Daylight on a Matchstick']) {
    assert.deepEqual(validateCopyString(ok, { path: 'partNames' }, {}, true, 'callout', true), [], ok);
  }
  for (const bad of ['flap rail a', 'Knuckle c', 'Printed 6mm AWD XY joint right a', 'Printed 6mm AWD XY joint left a no live shaft', 'Bracket a left', 'Bracket a (left)', 'Housing x', 'a bolt']) {
    assert.ok(rules(validateCopyString(bad, { path: 'partNames' }, {}, true, 'callout', true)).includes('DISPLAY_CASE'), bad);
  }
  assert.equal(readerName('bracket_a_left'), 'Bracket A left');
  assert.equal(readerName('knuckle_c_left'), 'Knuckle C left');
});

test('REPEATED_TITLE allows consecutive steps moving disjoint parts of the same type without explicit move labels', () => {
  const sameParts = guideOf([
    { id: 'r_nuts', title: 'Insert the homing switch T-nuts', stage: 'Switches', shows: ['occ|n1'], moves: [{ of: 1, start: 0, ms: 500, from: [0, 0, 10], to: [0, 0, 0], cart: 'm0' }] },
    { id: 'l_nuts', title: 'Insert the homing switch T-nuts', stage: 'Switches', shows: ['occ|n2'], moves: [{ of: 4, start: 0, ms: 500, from: [0, 0, 10], to: [0, 0, 0], cart: 'm0' }] },
  ]);
  assert.deepEqual(validateCopy(sameParts, { occurrenceNames: { n1: 'M3 drop-in T-nut', n2: 'M3 drop-in T-nut' } }), []);
  assert.ok(rules(validateCopy(sameParts, { occurrenceNames: { n1: 'Left bracket', n2: 'Right bracket' } })).includes('REPEATED_TITLE'));
});

test('copy validation keeps both library names in scope after STEP disambiguation', async () => {
  const { copyContext } = await import('../../server/joins/copy.ts')
  const { partKeys } = await import('../../core/library-parts.ts')
  const parts = [{ occId: 'a', comp: 'Metal_nut__geo_111', libraryId: 'a' }, { occId: 'b', comp: 'Metal_nut__geo_222', libraryId: 'b' }]
  const occ = new Map(parts.map(part => [part.occId, { name: 'Metal_nut', copyName: part.comp }]))
  const project = { occ, libraryKeys: partKeys(parts), dataset: 'demo', samples: [], space: { dimensions: [], axes: [] } } as unknown as Parameters<typeof copyContext>[0]
  const model = { samples: [{ owner: occ }] } as unknown as Parameters<typeof copyContext>[1]
  const context = copyContext(project, model)
  assert.deepEqual(context.partNameScope, parts.map(part => part.comp))
  const effective = effectiveCopyContext('missing', { 'part:a': 'Hex nut', 'part:b': 'Lock nut' }, context)
  assert.deepEqual(validateCopy(guide(), { ...effective, partNameScope: context.partNameScope }), [])
})

test('unaliased components validate their readable name and keep legacy copy after a STEP merge', async () => {
  const { partKeys } = await import('../../core/library-parts.ts')
  const parts = [
    { occId: 'one', comp: 'Nut', libraryId: 'n' },
    { occId: 'two', comp: 'Nut__geo_111' },
    { occId: 'three', comp: 'Metal_nut__geo_222', libraryId: 'a' },
    { occId: 'four', comp: 'Metal_nut__geo_333', libraryId: 'b' },
    { occId: 'five', comp: 'M3x8 SHCS__geo_444', libraryId: 's' },
  ]
  const occurrenceNames = Object.fromEntries(parts.map(({ occId, comp }) => [occId, comp]))
  const context = { libraryKeys: partKeys(parts), occurrenceNames, partNameScope: Object.values(occurrenceNames) }
  const names = { 'part:n': 'Hex nut', Metal_nut: 'Metal nut' }
  const scoped = effectiveCopyContext('missing', names, context)
  assert.equal(scoped.partNames?.['Nut__geo_111'], undefined)
  assert.equal(scoped.partNames?.['Metal_nut__geo_222'], 'Metal nut')
  assert.deepEqual(validateCopy(guide(), scoped), [])
  assert.deepEqual(validateCopy(guide(), { ...scoped, partNameScope: context.partNameScope }), [])
  const bad = effectiveCopyContext('missing', { ...names, 'part:a': 'Bad_label' }, context)
  assert.ok(validateCopy(guide(), { ...bad, partNameScope: context.partNameScope }).some(item => item.rule === 'INTERNAL_ID' && item.value === 'Bad_label'))
})

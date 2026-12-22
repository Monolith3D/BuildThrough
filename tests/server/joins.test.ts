// The join graph system on the enclosure fixture (tests/fixtures/enclosure): writes through the one API into a temporary
// store, the instant checks and their refusals, the expansion at every evaluated configuration,
// and the one compiled guide of every build, the same at every size of a family.
// No geometry: SolidCraft is never started here.
//
// Run from the repository root (after the browser build): node tests/server/joins.test.ts
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { must } from '../../server/checked.ts';
import { readGuide } from '../../server/guide_file.ts';
import { openGuide, standsOf } from './opened_guide.support.ts';

const store = fs.mkdtempSync(path.join(os.tmpdir(), 'joins-test-'));
process.env['JOINS_STORE_DIR'] = store;
// Local state (geometry caches, model evaluations) in the scratch folder too: no evaluation is seen.
process.env['MONOLITH_STUDIO_STATE_ROOT'] = path.join(store, 'state');
process.env['MONOLITH_STUDIO_REVISION_DIR'] = path.join(store, 'project-revisions');
// Deflection facts written through the API land in the scratch folder, never in the dataset.
process.env['JOINS_DEFLECTION_FILE'] = path.join(store, 'part_deflection.json');
// Writing the Builder sequence lands in the scratch folder too, and no geometry process is ever started.
process.env['JOINS_SEQUENCE_DIR'] = path.join(store, 'written');
// No geometry here, whatever the environment: a check answers unchecked at once, saying why.
for (const name of ['SOLIDCRAFT_CLI', 'JOINS_OCCT_PYTHON', 'STUDIO_NATIVE_OCCT_PYTHON', 'JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT']) delete process.env[name];
const { fixtureHandle: handle } = await import('./joins_fixture.ts');
const { normalizeJoin } = await import('../../server/joins/model.ts');

type Json = Record<string, any>;
let rev = 0;
async function write(op: Json): Promise<Json> {
  const answer = await handle({ dataset: 'enclosure', expectedRev: rev, ...op } as Json as { op: string });
  if (answer.ok) rev = answer['rev'] as number;
  return answer as Json;
}
const codes = (answer: Json): string[] => (answer['problems'] ?? []).map((p: Json) => p.code);

test.after(() => fs.rmSync(store, { recursive: true, force: true }));

test('a malformed join is refused before anything resolves', () => {
  const problems: Json[] = [];
  normalizeJoin({ base: { name: 'x' }, inputs: [{ part: 'y' }] }, problems as never);
  assert.ok(problems.some(p => p.code === 'BAD_SHAPE' && /how is required/.test(p.message)));
  const more: Json[] = [];
  normalizeJoin({ verb: 'reference', parts: ['a'], walk: 'early' }, more as never);
  assert.ok(more.some(p => /has no walk/.test(p.message)));
  const retired: Json[] = [];
  normalizeJoin({ verb: 'reference', parts: ['a'], each: 'steps' }, retired as never);
  assert.ok(retired.some(p => /each is not part of a join/.test(p.message)), 'each is retired: copies are instances');
});

test('the enclosure is one parametric design: families and sizes, seven stored samples, one check sample per family', async () => {
  const answer = await handle({ op: 'configuration', dataset: 'enclosure' }) as Json;
  assert.equal(answer['ok'], true, JSON.stringify(answer).slice(0, 300));
  assert.deepEqual(answer['space'].axes, [{ id: 'family', values: ['FL', 'FI'] }]);
  assert.deepEqual(answer['space'].dimensions.map((d: Json) => [d.id, d.min, d.max, d.step]), [['build_x', 250, 600, 50], ['build_y', 250, 600, 50], ['build_z', 250, 600, 50]]);
  assert.equal(answer['samples'].filter((x: Json) => x.stored).length, 7);
  // A family's sizes differ by their straights, never by their joins: each family is checked at one sample.
  assert.deepEqual(answer['checkedAt'], { FL: 'FL 250x250x250', FI: 'FI 250x250x250' });
  assert.equal(answer['coverage'], undefined, 'no coverage points: nothing is checked per size');
  // A configuration is parameter values. A point nothing has evaluated is refused, naming the nearest samples.
  const far = await handle({ op: 'catalog', dataset: 'enclosure', config: { family: 'FI', build_x: 600, build_y: 600, build_z: 600 }, name: '*back_sheet' }) as Json;
  assert.equal(far['ok'], false);
  assert.ok(codes(far).includes('UNEVALUATED'));
  assert.ok(far['problems'][0].alternatives.includes('config: "FI 350x350x250"'));
  const near = await handle({ op: 'catalog', dataset: 'enclosure', config: { family: 'FI', build_x: 300, build_y: 300, build_z: 250 }, name: '*back_sheet' }) as Json;
  assert.equal(near['ok'], true);
  assert.equal(near['sample'], 'FI 300x300x250');
});

test('the enclosure authors through the API, refuses bad writes, and compiles one sequence for every configuration', async () => {
  assert.equal((await write({ op: 'set-position', name: 'rear sheet', selector: { name: '*_back_sheet' } })).ok, true);
  assert.equal((await write({ op: 'set-position', name: 'printer frame', selector: { name: 'HFSB5-2020-*', in: '*_Frame' } })).ok, true);
  const prep = await write({ op: 'add', join: {
    // The rear corners: every one of them goes into the rear panel, and so back into the machine (authored in reverse).
    id: 'corner_prep', walk: 'early', chapter: 'Prepare', name: 'Corner', base: { name: '[a]_gusset_x12', in: '*_Back' },
    inputs: [
      { part: { name: 'M3_Threaded_Insert', in: ['*Gusset_Unit*', '*_Back'] }, how: { kind: 'place', dir: 'axis', distance: 20 }, together: true },
      { part: { name: 'latch_pin_x60', in: ['*Gusset_Unit*', '*_Back'] }, how: { kind: 'place', dir: 'base:+z', distance: 20 }, together: true },
    ] } });
  assert.equal(prep.ok, true, JSON.stringify(prep['problems']));
  const vertical = await write({ op: 'add', join: {
    id: 'vertical_prep', walk: 'early', chapter: 'Prepare', base: { name: 'FI_*_upright_a_x6' },
    inputs: [
      { part: { name: 'FI_*_upright_b_x6' }, how: { kind: 'place', dir: 'outward', distance: 20 } },
      { part: { name: 'M3 nut', parent: 'FI_*' }, how: { kind: 'place', dir: 'outward', distance: 20 } },
      { part: { name: 'M3X16 SHCS', parent: 'FI_*' }, how: { kind: 'screw', distance: 20 } },
    ] } });
  assert.equal(vertical.ok, true, JSON.stringify(vertical['problems']));
  const panel = await write({ op: 'add', join: {
    id: 'back_sheet', name: 'Rear panel', chapter: 'Bench', base: '@rear sheet',
    inputs: [
      // The four prepared rear corners, whole units, chosen by where they sit in the CAD.
      { result: 'corner_prep', in: '*_Back', how: { kind: 'place', dir: '+y', distance: 100 } },
      { stack: [{ name: 'gusset_cap_BHCS_x20', in: '*_Back' }, { name: 'M3X6 BHCS', in: '*_Back' }], how: { kind: 'stack', distance: 20 } },
    ] } });
  assert.equal(panel.ok, true, JSON.stringify(panel['problems']));
  // Each bench unit goes into the rest of the machine, the printer frame staying in it: authored in reverse, the rear
  // panel comes off it first, then the verticals.
  const verticals = await write({ op: 'add', join: { id: 'vertical_install', chapter: 'Frame', base: { result: 'rest' }, inputs: [{ result: 'vertical_prep', how: { kind: 'place', dir: 'outward', distance: 100 } }] } });
  assert.equal(verticals.ok, true, JSON.stringify(verticals['problems']));
  const install = await write({ op: 'add', join: { id: 'rear_install', chapter: 'Frame', base: { result: 'vertical_install' }, inputs: [{ result: 'back_sheet', how: { kind: 'place', dir: '+y', distance: 100 } }] } });
  assert.equal(install.ok, true, JSON.stringify(install['problems']));
  // The callout names the unit by its authored name, and the step's own title names the action on it.
  assert.equal((await write({ op: 'set-text', id: 'rear_install', title: 'Install the rear panel' })).ok, true);

  // One deliberate bad write per check, each refused with its code and nothing changed.
  const before = rev;
  const refused: [string, Json][] = [
    ['UNKNOWN_PART', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ part: { name: 'M3_Threaded_Inset' }, how: { kind: 'place', dir: '+z', distance: 20 } }] } }],
    ['JOINED_TWICE', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ part: { name: 'latch_pin_x60', in: '*_Back' }, how: { kind: 'place', dir: '+z', distance: 20 } }] } }],
    ['RESULT_CONSUMED', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ result: 'corner_prep', in: '*_Back', how: { kind: 'place', dir: '+z', distance: 100 } }] } }],
    ['CYCLE', { op: 'edit', id: 'corner_prep', set: { base: { result: 'back_sheet' }, walk: null } }],
    ['NOT_A_FASTENER', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ part: { name: 'bond_tape_gusset' }, how: { kind: 'screw', distance: 20 } }] } }],
    ['STACK_ORDER', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ stack: [{ name: 'gusset_cap_BHCS_x20', in: '*_Lid' }, { name: 'M3_Threaded_Insert', in: '*_Lid' }, { name: 'M3X6 BHCS', in: '*_Lid' }] }] } }],
    ['ZERO_MOVE', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ part: { name: 'bond_tape_gusset' }, how: { kind: 'place', dir: '+y', distance: 0 } }] } }],
    // A distance left out is a finding that names it: the tooling supplies no approach of its own.
    ['ZERO_MOVE', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ part: { name: 'bond_tape_gusset' }, how: { kind: 'place', dir: '+y' } }] } }],
    ['BAD_DIRECTION', { op: 'add', join: { base: { result: 'rear_install' }, inputs: [{ part: { name: 'bond_tape_gusset' }, how: { kind: 'place', dir: 'up', distance: 20 } }] } }],
    ['AMBIGUOUS_BINDING', { op: 'add', join: { base: { name: '[a]_knuckle_*', in: '*Left_Wall*' }, inputs: [{ part: { name: '*_wall_sheet_L' }, how: { kind: 'place', dir: '+x', distance: 20 } }] } }],
    ['UNKNOWN_RESULT', { op: 'add', join: { base: { result: 'front_panel' }, inputs: [{ part: { name: 'bond_tape_gusset' }, how: { kind: 'place', dir: '+y', distance: 20 } }] } }],
    ['RESULT_IN_USE', { op: 'delete', id: 'corner_prep' }],
  ];
  for (const [code, op] of refused) {
    const answer = await write(op);
    assert.equal(answer['ok'], false, `${code} should be refused`);
    assert.ok(codes(answer).includes(code), `${code} expected, got ${codes(answer).join(', ')}: ${JSON.stringify(answer['problems']).slice(0, 300)}`);
  }
  const stale = await handle({ op: 'set-text', dataset: 'enclosure', expectedRev: rev - 1, id: 'rear_install', title: 'x' });
  assert.ok(codes(stale as Json).includes('STALE_REVISION'));
  assert.equal(rev, before, 'no refused write changed the revision');

  // A part only one stored size has is not a refusal at the write (no check is per size), and the
  // compile finds the configuration that would play a step its family's check sample does not.
  const only = await write({ op: 'add', join: { id: 'only_fi350', base: { result: 'rear_install' }, inputs: [{ part: { name: 'FI_350_wall_sheet_L' }, how: { kind: 'place', dir: '-x', distance: 20 } }] } });
  assert.equal(only.ok, true, String(JSON.stringify(only['problems'])).slice(0, 300));
  const unchecked = await handle({ op: 'compile', dataset: 'enclosure', write: false, report: 'full' }) as Json;
  assert.equal(unchecked['ok'], true, JSON.stringify(unchecked).slice(0, 600));
  assert.ok((unchecked['findings'] as Json[]).some(p => p.code === 'UNCHECKED_PLAYBACK' && p.kind === 'compile' && p.sample === 'FI 350x350x250' && /checked at FI 250x250x250/.test(p.message)), JSON.stringify(unchecked['findings']).slice(0, 400));
  assert.equal((await write({ op: 'delete', id: 'only_fi350' })).ok, true);

  // A screw before the parts it clamps (verified connection) is refused.
  const order = await write({ op: 'edit', id: 'vertical_prep', set: { inputs: [
    { part: { name: 'M3 nut', parent: 'FI_*' }, how: { kind: 'place', dir: 'outward', distance: 20 } },
    { part: { name: 'M3X16 SHCS', parent: 'FI_*' }, how: { kind: 'screw', distance: 20 } },
    { part: { name: 'FI_*_upright_b_x6' }, how: { kind: 'place', dir: 'outward', distance: 20 } },
  ] } });
  assert.ok(codes(order).includes('CONNECTION_ORDER'), JSON.stringify(order['problems']).slice(0, 300));
  // Its alternatives name moving the screw to the join where the clamped part is present, first.
  const orderProblem = (order['problems'] as Json[]).find(p => p.code === 'CONNECTION_ORDER') as Json;
  assert.match(String((orderProblem['alternatives'] as string[])[0]), /^if M3X16 SHCS fastens .+ leave it out of vertical_prep and install it in /, JSON.stringify(orderProblem));

  // The walk: prep branches first (early), the bench, then the frame.
  const walk = await handle({ op: 'walk', dataset: 'enclosure' }) as Json;
  assert.deepEqual([...new Set(walk['steps'].map((s: Json) => s.join))], ['corner_prep', 'vertical_prep', 'back_sheet', 'vertical_install', 'rear_install']);
  assert.ok(walk['steps'].length > 4, 'independent installations expose their own displayed operation heads');
  const fixed = walk['steps'].find((s: Json) => s.join === 'vertical_prep');
  // Split verticals: every fixed-frame size (the 300 Cube's are the longer FI_300mm halves), no FL.
  assert.deepEqual(fixed.families, ['FI'], 'the split verticals are a fixed-frame step');
  assert.deepEqual(fixed.samples, ['FI 250x250x250', 'FI 300x300x250', 'FI 300x300x300', 'FI 350x350x250']);
  for (const step of walk['steps'].filter((s: Json) => !String(s.join).startsWith('vertical_'))) assert.deepEqual(step.families, ['FL', 'FI'], `${step.join} plays in both families`);

  // One guide for every configuration.
  const compiled = await handle({ op: 'compile', dataset: 'enclosure' }) as Json;
  assert.equal(compiled['ok'], true, JSON.stringify(compiled).slice(0, 1200));
  const guide = readGuide(fs.readFileSync(compiled['sequence'], 'utf8'), 'the compiled guide'), { loadProject } = await import('../../server/joins/project.ts'), project = await loadProject('enclosure');
  const nameOf = (part: string): string => project.occ.get(part.slice(4))?.name ?? '', installs = new Map<string, Set<string>>();
  for (const { label, occIds, params } of project.samples.filter(sample => sample.stored)) {
    const pages = openGuide(guide, { has: part => occIds.has(part.slice(4)) }).pages, of = (join: string) => pages.filter(({ id }) => id === `js_${join}` || id.startsWith(`js_${join}_b`));
    // Each rear clamp waits with its screw in a row, the screw last.
    const waits = of('back_sheet').flatMap(page => page.moves.filter(move => move.how.queue)), screws = waits.filter(move => move.how.screw);
    assert.equal(waits.flatMap(move => move.parts).length, 8, label);
    assert.ok(screws.length && screws.every(({ parts, how: { order } }) => order?.length === 2 && order[1] === parts[0]), label);
    // The rear sheet is the base: it stays where it is, and the four corners arrive into it whole.
    const moved = [...new Set(of('back_sheet').flatMap(page => page.moving))].map(nameOf);
    assert.ok(!moved.some(name => name.endsWith('_back_sheet')), label);
    assert.equal(moved.filter(name => name === '[a]_gusset_x12').length, 4, label);
    // The rear panel waits on the bench beyond the frame and goes into its seat.
    const [install] = of('rear_install'), family = String(params['family']);
    for (const part of must(install, 'the install').moving) {
      const [from, to] = standsOf(must(install, 'the install'), part);
      assert.ok(from.at[1] > 30, `${label}: it comes from the rear`);
      assert.deepEqual(to.at, [0, 0, 0]);
      installs.set(family, (installs.get(family) ?? new Set()).add(JSON.stringify(from.at)));
    }
  }
  assert.deepEqual([...installs].map(([family, starts]) => [family, starts.size]), [['FL', 1], ['FI', 1]], 'one bench spot at every size of a family');
  guide.pages.forEach((page, i) => { assert.deepEqual([page.ms, page.lead], [500, guide.pages[i - 1]?.stage === page.stage ? 500 : 0], `${page.id} lasts one beat`); });
  // Names and titles carry no size and no family: one guide serves every configuration.
  const sized = /(^|[_ ])(1[5-9]0|[2-5][05]0|600)(mm)?($|[_ ])|_Cube_|(^|\s)(FL|FI)(\s|$)/, moves = guide.pages.flatMap(page => (page.moves ?? []).flatMap(({ name }) => name ?? []));
  assert.ok(moves.length);
  for (const name of [...guide.pages.map(page => page.title), ...guide.atoms.map(([, name]) => name), ...moves]) assert.ok(!sized.test(name), name);
  const names = guide.atoms.map(([, name]) => name);
  assert.ok(names.includes('Upright A') && names.includes('Upright B'), `the two halves keep their names, without the CAD quantity suffix: ${names.join(', ')}`);
});

test('the Builder beat: a path and a hinged arrival play their legs as consecutive 500 ms moves', async () => {
  const { beatsOf } = await import('../../server/joins/operations.ts');
  const pose = (offset: number[], angle = 0) => ({ offset, angle });
  const none = { seat: false, deflection: false, thread: false };
  const op = (id: string, order: number, phases: [string, number[], number[], number?, number?][], extra: Json = {}): Json => ({
    key: id, join: 'j', instance: 'j#0', input: order, order, sub: 0, kind: 'place', movers: [id], hinge: null, frame: [0, 0, 0], start: pose(phases[0]?.[1] ?? [0, 0, 0]), end: pose([0, 0, 0]),
    phases: phases.map(([kind, from, to, a0, a1]) => ({ kind, from: pose(from, a0 ?? 0), to: pose(to, a1 ?? 0), permits: none, label: kind, weight: 1 })),
    screw: false, stack: null, returns: false, present: [], displaced: [], ...extra,
  });
  // Independent installations keep their own stops unless a coherent batch is declared.
  const one = beatsOf([op('a', 0, [['line', [0, 0, 10], [0, 0, 0]]]), op('b', 1, [['line', [0, 0, 10], [0, 0, 0]]]), op('c', 2, [['line', [0, 0, 10], [0, 0, 0]]])] as never);
  assert.deepEqual(one.map((b: Json) => b.moves.length), [1, 1, 1]);
  // Merely being already shown does not make two actuates one operation.
  const shown = beatsOf([op('a', 0, [['line', [0, 0, 0], [0, 0, 10]]], { kind: 'actuate' }), op('b', 1, [['line', [0, 0, 0], [0, 0, 10]]], { kind: 'actuate' })] as never);
  assert.deepEqual(shown.map((b: Json) => b.moves.length), [1, 1]);
  assert.ok(shown.every(beat => !beat.continues));
  // A dogleg of one part: its second leg is the next beat, and the part arriving after it a beat of its own.
  const dogleg = beatsOf([op('a', 0, [['line', [100, 0, 100], [0, 0, 100]], ['line', [0, 0, 100], [0, 0, 0]]]), op('b', 1, [['line', [0, 0, 10], [0, 0, 0]]])] as never);
  assert.deepEqual(dogleg.map((b: Json) => b.moves.map((m: Json) => m.ops[0].key)), [['a'], ['a'], ['b']]);
  // A hinged arrival: every turn a beat of its own, each leg held open a beat.
  const door = beatsOf([op('d', 0, [['turn', [0, 0, 50], [0, 0, 50], 0, 1.57], ['line', [0, 0, 50], [0, 0, 5], 1.57, 1.57], ['line', [0, 0, 5], [0, 0, 0], 1.57, 1.57], ['turn', [0, 0, 0], [0, 0, 0], 1.57, 0]])] as never);
  assert.deepEqual(door.map((b: Json) => b.kind), ['turn', 'line', 'line', 'turn']);
});

test('deflection facts are declared through the API by name pattern, refused when a pattern names nothing', async () => {
  // Every deflection write names the facts revision, and names the partners the part deflects into.
  const stale = await handle({ op: 'declare-deflection', dataset: 'enclosure', component: '*_seal_tape_*', deflects: 'spring', into: ['*_back_sheet'], reason: 'x' } as never) as Json;
  assert.ok(codes(stale).includes('STALE_REVISION'));
  const noInto = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: '*_seal_tape_*', deflects: 'spring', reason: 'x' } as never) as Json;
  assert.ok(codes(noInto).includes('BAD_SHAPE'), 'an excuse applies to declared partners only');
  const everything = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: '*', deflects: 'spring', into: ['*'], reason: 'x' } as never) as Json;
  assert.ok(codes(everything).includes('BROAD_DECLARATION'), 'one declaration cannot excuse the whole design');
  const declared = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 0, component: '*_seal_tape_*', deflects: 'spring', into: ['*_back_sheet', 'HFSB5-2020-*'], reason: 'Seal tape is compressed by the sheet and the frame at its seat.' } as never) as Json;
  assert.equal(declared['ok'], true, JSON.stringify(declared).slice(0, 400));
  // One declaration covers the tape of every size and family.
  assert.ok(declared['declaration'].components.includes('FI_300_seal_tape_back') && declared['declaration'].components.includes('FL_250_seal_tape_back'));
  const file = JSON.parse(fs.readFileSync(process.env['JOINS_DEFLECTION_FILE'] as string, 'utf8'));
  assert.equal(file.format, 'monolith-part-deflection-v1');
  assert.ok(file.parts.every((p: Json) => p.declaredAs.component === '*_seal_tape_*' && !p.component.includes('*')), 'the file names components, as every reader expects');
  assert.equal(declared['rev'], 1);
  const nothing = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 1, component: 'latch_pin_x60', deflects: 'flexure', into: ['*_rear_pannel'], reason: 'A clip.' } as never) as Json;
  assert.ok(codes(nothing).includes('UNKNOWN_PART'), JSON.stringify(nothing).slice(0, 300));
  const conflict = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: 1, component: 'FI_300_seal_tape_*', deflects: 'flexure', into: ['*_back_sheet'], reason: 'Again.' } as never) as Json;
  assert.ok(codes(conflict).includes('DEFLECTION_CONFLICT'));
  // The project reads it: the tape deflects into the sheet and the frame.
  const { loadProject } = await import('../../server/joins/project.ts');
  const project = await loadProject('enclosure');
  const tape = [...project.occ.values()].find(o => o.name === 'FI_300_seal_tape_back');
  assert.equal(tape?.deflection?.kind, 'spring');
  assert.ok(tape?.deflection?.into?.includes('FI_300_back_sheet'));
  const listed = await handle({ op: 'facts', dataset: 'enclosure' } as never) as Json;
  assert.deepEqual(listed['deflections'].map((d: Json) => d.component), ['*_seal_tape_*']);
  const removed = await handle({ op: 'remove-deflection', dataset: 'enclosure', expectedRev: 1, component: '*_seal_tape_*' } as never) as Json;
  assert.ok(removed['removed'].length > 7);
  assert.ok(codes(await handle({ op: 'remove-deflection', dataset: 'enclosure', expectedRev: 2, component: '*_seal_tape_*' } as never) as Json).includes('UNKNOWN_DEFLECTION'));
});

test('a path waypoint can be moves along relative directions, resolved for each copy of a template', async () => {
  const brief = await handle({ op: 'brief', dataset: 'enclosure', config: 'FI 300x300x250', join: {
    base: { name: 'FI_*_upright_a_x6', in: '*Left_Flap*' },
    inputs: [{ part: { name: 'M3X16 SHCS', parent: 'FI_*' }, how: { kind: 'path', via: [[{ dir: 'head', distance: 13 }, { dir: 'base:+x', distance: 20 }], [{ dir: 'head', distance: 13 }]] } }],
  } } as never) as Json;
  assert.equal(brief['ok'], true, JSON.stringify(brief).slice(0, 400));
  const arrivals = brief['samples'][0].instances.flatMap((i: Json) => i.arrivals);
  assert.ok(arrivals.length >= 1);
  for (const a of arrivals) {
    assert.equal(a.kind, 'path');
    assert.equal(a.screw, true, 'a fastener whose last leg runs along its axis is screwed in');
  }
  const bad = await handle({ op: 'brief', dataset: 'enclosure', join: { base: { name: 'FI_*_upright_a_x6' }, inputs: [{ part: { name: 'FI_*_upright_b_x6' }, how: { kind: 'path', via: [[{ dir: 'head', distance: 5 }]] } }] } } as never) as Json;
  assert.ok((bad['problems'] as Json[]).some(p => p.code === 'BAD_DIRECTION'), 'head needs a fastener');
});

test('review fixes: refusals that used to be accepted, a stale write-sequence, a hinge that played nothing, coverage over unchecked joins', async () => {
  const rev0 = (await handle({ op: 'graph', dataset: 'enclosure' } as never) as Json)['rev'] as number;
  rev = rev0;
  // A part named twice in one join arrives once: refused, naming both.
  const twice = await write({ op: 'add', join: { base: { result: 'rear_install' }, inputs: [
    { part: { name: '*_lid_sheet' }, how: { kind: 'place', dir: '+z', distance: 20 } },
    { part: { name: '*_lid_sheet' }, how: { kind: 'place', dir: '-z', distance: 20 } },
  ] } });
  assert.ok(codes(twice).includes('JOINED_TWICE') && /named twice/.test(JSON.stringify(twice['problems'])), JSON.stringify(twice['problems']).slice(0, 300));
  // A result arrives whole: it is not screwed.
  assert.ok(codes(await write({ op: 'add', join: { base: { result: 'frame' }, inputs: [{ result: 'back_sheet', how: { kind: 'screw', distance: 100 } }] } })).includes('BAD_SHAPE'));
  // The presentation is checked when written, not when compiled. Timing is not presentation.
  assert.ok(codes(await write({ op: 'set-presentation', presentation: { stepMs: 'abc' } })).includes('BAD_SHAPE'));
  assert.ok(codes(await write({ op: 'set-presentation', presentation: { home: 'SIDEWAYS' } })).includes('VIEW_NOT_GIZMO'));
  // A focus names a join that exists, and keeps it from being deleted.
  assert.ok(codes(await write({ op: 'set-camera', id: 'rear_install', camera: { focus: [{ result: 'no_such_join' }] } })).includes('UNKNOWN_RESULT'));
  assert.equal((await write({ op: 'set-camera', id: 'rear_install', camera: { focus: [{ result: 'back_sheet' }] } }))['ok'], true);
  // A hinge turns about a named part, and returns.
  assert.ok(codes(await write({ op: 'add', join: { verb: 'actuate', base: { result: 'rear_install' }, motion: { kind: 'hinge', axis: '+z', origin: [0, 0, 0], angle: 90 }, returns: true } })).includes('BAD_SHAPE'));
  const swing = await write({ op: 'add', join: { id: 'swing', verb: 'actuate', base: { result: 'rear_install' }, motion: { kind: 'hinge', axis: '+x', through: { name: 'HFSB5-2020-*', in: '*_Frame' }, angle: 30 }, returns: true } });
  // The frame members are not on one line: the hinge is refused rather than turned about a midpoint.
  assert.ok(codes(swing).includes('HINGE_UNRESOLVED'), JSON.stringify(swing['problems']).slice(0, 300));
  // An actuate moves what it names, never a reference: the frame claimed for the scene as one is shown, never moved.
  assert.equal((await write({ op: 'add', join: { id: 'frame', verb: 'reference', name: 'Printer frame', parts: ['@printer frame'] } })).ok, true);
  const frameTurn = await write({ op: 'add', join: { id: 'frame_turn', verb: 'actuate', base: { result: 'frame' }, motion: { kind: 'translate', dir: '+x', distance: 30 }, returns: true } });
  assert.ok(codes(frameTurn).includes('REFERENCE_MOVES'), JSON.stringify(frameTurn['problems']).slice(0, 300));
  assert.equal((await write({ op: 'delete', id: 'frame' })).ok, true);
  // Turning the rear panel alone inside the unit it was installed into would split that unit: refused.
  const turn = await write({ op: 'add', join: { id: 'turn', verb: 'actuate', base: { result: 'rear_install' }, moves: { result: 'back_sheet' }, motion: { kind: 'hinge', axis: '+z', through: '@rear sheet', angle: 30 }, returns: true } });
  assert.ok(codes(turn).includes('BAD_SHAPE'), String(JSON.stringify(turn['problems'])).slice(0, 300));
  // Write the Builder sequence compiles the graph as it is now: an edit after the last compile is shipped, and the revision stamped.
  await handle({ op: 'compile', dataset: 'enclosure' } as never);
  const titled = await write({ op: 'set-text', id: 'rear_install', title: 'Clip the rear panel on' });
  assert.equal(titled['ok'], true);
  // The guide teaches the first corner and the first vertical, and shows the other copies done: derived.
  const walked = await handle({ op: 'walk', dataset: 'enclosure' } as never) as Json;
  assert.ok(walked['steps'].some((x: Json) => x.key === 'js_corner_prep_copies' && x.kind === 'copies'), 'the copies of the corner are one copies step');
  // Retired legacy sync ops redirect to build, and build requires a matching expectedRev.
  for (const retired of ['write-sequence', 'adopt', 'install-preview']) {
    const redirected = await handle({ op: retired, dataset: 'enclosure', expectedRev: rev } as never) as Json;
    assert.ok(codes(redirected).includes('RENAMED_OP'), `${retired}: ${JSON.stringify(redirected).slice(0, 300)}`);
  }
  assert.ok(codes(await handle({ op: 'build', dataset: 'enclosure', expectedRev: rev - 1 } as never) as Json).includes('STALE_REVISION'), 'build names the revision it ships');
  const preview = await handle({ op: 'compile', dataset: 'enclosure' } as never) as Json;
  assert.equal(preview.ok, true);
  const shipped = readGuide(fs.readFileSync(preview['sequence'], 'utf8'), 'the compiled guide');
  assert.ok(shipped.pages.some(page => page.title === 'Clip the rear panel on'));
  assert.equal(shipped.rev, rev);
  // With no CAD source, a check answers unchecked, and its family is not called checked. A stored size
  // names its family, which is checked once, at its check sample.
  const checked = await handle({ op: 'check', dataset: 'enclosure', config: 'FI 300x300x250', joins: ['rear_install'] } as never) as Json;
  assert.equal(checked['ok'], true, JSON.stringify(checked).slice(0, 300));
  const families = checked['families'] as Json[];
  assert.deepEqual(families.map(f => [f.family, f.checkedAt]), [['FI', 'FI 250x250x250']]);
  assert.ok(/partly checked/.test(families[0]?.status) && families[0]?.notChecked.includes('rear_install'), JSON.stringify(families[0]));
  assert.equal((checked['results'] as Json[]).filter(r => r.join === 'rear_install').length, 1, 'one check of the join for the family');
});

/** A stand-in for a configuration's solid catalog: each part one solid, its identity its geometry id, at its seat. */
function seatCatalog(sm: { sample: { occIds: Set<string>; seat(id: string): { world: number[][]; box: { min: number[]; max: number[] } } | undefined } }, project: { occ: Map<string, { geomId: string }> }, hash: (id: string) => string = id => project.occ.get(id)?.geomId ?? id) {
  const solids = new Map<string, { hash: string; world: number[][]; box: { min: number[]; max: number[] } }[]>();
  for (const id of sm.sample.occIds) { const at = sm.sample.seat(id); if (at) solids.set(id, [{ hash: hash(id), world: at.world, box: at.box }]); }
  return { key: 'test', solids, missing: new Map<string, string>() };
}

test('a sweep is keyed by the identity of the solids it can meet, never by their boxes or outlines', async () => {
  const { loadProject } = await import('../../server/joins/project.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { testing } = await import('../../server/joins/geometry.ts');
  const project = await loadProject('enclosure');
  const model = buildModel(project, readGraph('enclosure'));
  const sm = model.samples.find(m => m.sample.label === 'FI 250x250x250');
  const op = sm?.operations.get('rear_install')?.[0];
  assert.ok(sm && op, 'rear install has an operation at FI 250');
  // The rear panel's first corner, swept on its own as a unit part is.
  const corner = op.movers.find(id => project.occ.get(id)?.name === '[a]_gusset_x12') as string;
  const base = testing.keyOf(project, sm as never, seatCatalog(sm as never, project) as never, op, [corner]);
  assert.ok(base && base.partners.length, 'the corner can meet frame members');
  // A partner with the same box and another solid (a hollow member where a filled one was) is another situation.
  const member = base.partners.find(id => /HFSB5/.test(project.occ.get(id)?.name ?? '')) as string;
  const hollow = testing.keyOf(project, sm as never, seatCatalog(sm as never, project, id => id === member ? 'hollow' : project.occ.get(id)?.geomId ?? id) as never, op, [corner]);
  assert.notEqual(hollow?.key, base.key, 'another solid at the same box: another key');
  // Re-evaluated geometry keeping its geometry id but not its solid: another key too.
  const moved = testing.keyOf(project, sm as never, seatCatalog(sm as never, project, id => id === corner ? 'corner-with-a-new-slot' : project.occ.get(id)?.geomId ?? id) as never, op, [corner]);
  assert.notEqual(moved?.key, base.key, 'the mover\'s own solid identity is in the key');
});

test('a pair SolidCraft did not measure is an error, never a distance', async () => {
  const { testing } = await import('../../server/joins/geometry.ts');
  const g = { occurrence: new Map([['a', { occ: 1, bodies: ['A'] }], ['b', { occ: 2, bodies: ['B'] }], ['c', { occ: 3, bodies: ['C'] }]]) };
  // The second measure answers no distance (an error entry).
  const sc = { batch: async () => [{ distance_mm: 1.5 }, { error: 'no answer' }] };
  await assert.rejects(testing.distances(sc as never, g as never, [], [['a', 'b'], ['a', 'c']]), /no distance for a and c/);
});

test('a sweep key holds the facts its pairs touch, not the whole facts file', async () => {
  const { loadProject } = await import('../../server/joins/project.ts');
  const { buildModel } = await import('../../server/joins/resolve.ts');
  const { readGraph } = await import('../../server/joins/store.ts');
  const { testing } = await import('../../server/joins/geometry.ts');
  const keys = async (): Promise<string[]> => {
    const project = await loadProject('enclosure');
    const model = buildModel(project, readGraph('enclosure'));
    const sm = model.samples.find(m => m.sample.label === 'FL 250x250x250');
    const catalog = seatCatalog(sm as never, project);
    return (sm?.operations.get('corner_prep') ?? []).map(op => testing.keyOf(project, sm as never, catalog as never, op, op.movers)?.key ?? '');
  };
  const before = await keys();
  assert.ok(before.length);
  const factsRev = (await handle({ op: 'facts', dataset: 'enclosure' } as never) as Json)['rev'];
  // A declaration about a part corner prep never meets (the FL 250 side sheet).
  const declared = await handle({ op: 'declare-deflection', dataset: 'enclosure', expectedRev: factsRev, component: 'FL_250_wall_sheet_L', deflects: 'flexure', into: ['HFSB5-2020-*'], reason: 'test' } as never) as Json;
  assert.equal(declared['ok'], true, String(JSON.stringify(declared['problems'])));
  assert.deepEqual(await keys(), before, 'corner prep at FL 250 stays answered');
  await handle({ op: 'remove-deflection', dataset: 'enclosure', expectedRev: declared['rev'], component: 'FL_250_wall_sheet_L' } as never);
});

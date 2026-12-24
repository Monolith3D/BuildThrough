// What the engine carries from one state of a guide to the next is what it works out from nothing, whatever is edited.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changesBetween } from '../../server/joins/changes.ts';
import { checkGraph } from '../../server/joins/check.ts';
import type { Graph } from '../../server/joins/model.ts';
import type { Project } from '../../server/joins/project.ts';
import { buildModel, type GraphModel } from '../../server/joins/resolve.ts';
import { checkInvariants } from '../../server/joins/invariants.ts';
import { type Choices, dice, edited, firstChoices, guideFrom, playedDifferently, playedFacts, randomProject, sameTelling, tells } from './joins_random_guides.support.ts';

const edits = Number(process.env['RANDOM_EDITS'] ?? 90), seeds = (process.env['RANDOM_SEEDS'] ?? '3,12,18').split(',').map(Number);
const graphOrNull = (choices: Choices): Graph | null => { try { return guideFrom(choices); } catch { return null; } };
const fresh = (project: Project, graph: Graph): GraphModel => buildModel({ ...project }, structuredClone(graph));
interface Seen { model: GraphModel; told: unknown; facts: ReturnType<typeof playedFacts> }
const what = (was: Choices, now: Choices): string => Object.entries(now).filter(([name, value]) => was[name as keyof Choices] !== value).map(([name, value]) => `${name}: ${String(was[name as keyof Choices])} -> ${String(value)}`).join(', ');

for (const seed of seeds) test(`${edits} random edits, each like the guide worked out from nothing (seed ${seed})`, () => {
  const project = randomProject(), luck = dice(seed), before: Choices[] = [firstChoices];
  let choices = firstChoices, last: Seen | null = null;
  for (let n = 0; n < edits; n++) {
    const next = n ? edited(choices, before, luck) : choices, graph = graphOrNull(next);
    if (!graph) continue;
    const name = `edit ${n}, ${what(choices, next)}`, checked = checkGraph(project, graph), { model } = checked, told = tells(model, checkInvariants(model, model.graph, {}, checked.invariants));
    sameTelling(told, tells(fresh(project, graph)), name);
    const facts = playedFacts(model);
    if (last) {
      sameTelling(tells(last.model), last.told, `${name}: the state before was changed`);
      const { joins: named } = changesBetween(last.model, model), missed: [string, string][] = [...playedDifferently(last.facts, facts)].filter(([join]) => !named.has(join));
      assert.deepEqual(missed, [], `${name}: changes names ${[...named].join(', ')}`);
    }
    last = { model, told, facts };
    choices = next;
    before.push(next);
  }
});

const pair = (was: Partial<Choices>, now: Partial<Choices>): [Project, GraphModel, GraphModel] => { const project = randomProject(), [before, after] = [was, now].map(some => buildModel(project, guideFrom({ ...firstChoices, ...some }))) as [GraphModel, GraphModel]; return [project, before, after]; };
const windowsOf = (model: GraphModel): number[] => model.samples.map(sm => sm.copies.windows.size);

test('copies are shown one by one when the author asks for it, and no longer when that is taken back', () => {
  for (const [was, now] of [[undefined, false], [false, undefined]] as const) {
    const [project, , after] = pair({ nuts: 'loose', nutCopies: was }, { nuts: 'loose', nutCopies: now });
    assert.deepEqual(windowsOf(after), windowsOf(fresh(project, after.graph)));
    assert.equal(windowsOf(after)[0], now === false ? 0 : 3);
  }
});

test('two builds that differ in what lies beside a copy each decide for themselves', () => {
  // The stop lies beside the third nut in B, beside the second one in D, and nowhere in A and C.
  const project = randomProject(), graph = guideFrom({ ...firstChoices, nuts: 'loose', stop: 'before' }), together = windowsOf(buildModel(project, graph));
  assert.deepEqual(together, project.samples.flatMap(sample => windowsOf(buildModel({ ...project }, graph, [sample]))));
  assert.deepEqual(together, [3, 1, 3, 2]);
});

test('changes names a join that only shows what was changed: a copy that was put away, a tilted part, a borrowed part', () => {
  const named = (was: Partial<Choices>, now: Partial<Choices>): string[] => { const [, before, after] = pair(was, now); return [...changesBetween(before, after).joins]; };
  assert.ok(named({ pegs: 'short 4', home: 'first' }, { pegs: 'short 4', home: 'both' }).includes('plug'), 'the second peg stands elsewhere, and stands for a copy on this page');
  assert.ok(named({ side: 'waits 20' }, { side: 'rocks 35' }).includes('plug'), 'the block beside it is tilted');
  assert.ok(named({ side: 'waits 20', slide: 'at once' }, { side: 'waits 20', slide: 'after plug' }).includes('plug'), 'the lever is not pushed aside yet when the plug goes in');
  assert.ok(named({ donor: 'given 20' }, { donor: 'given 30' }).includes('show'), 'the borrowed part waits farther away');
});

test('an own part and a borrowed one that go in at once are checked against each other', () => {
  const { samples } = buildModel(randomProject(), guideFrom({ ...firstChoices, donor: 'with cup' }));
  for (const sm of samples) assert.deepEqual((sm.operations.get('cup') ?? []).map(op => [op.movers, (op.concurrent ?? []).map(one => one.movers)]), [[['cup'], [['donor']]], [['donor'], []]], sm.sample.label);
});

test('which builds were worked out before says nothing about the copies of the others', () => {
  const graph = guideFrom({ ...firstChoices, nuts: 'loose', stop: 'before' }), project = randomProject(), of = (own: Project, builds: string): number[] => windowsOf(buildModel(own, graph, own.samples.filter(({ params }) => builds.includes(String(params['v'])))));
  for (const builds of ['C', 'D', 'CD', 'A', 'D']) assert.deepEqual(of(project, builds), of({ ...project }, builds), builds);
});

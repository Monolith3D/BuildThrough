// The enclosure example (tests/fixtures/enclosure) for tests that need real CAD placements: one build of it, its parts by
// name, and models of joins written on it.
import './enclosure_fixture.support.ts';
import assert from 'node:assert/strict';
import type { BuildPage, GuideBuild } from '../../core/guide.ts';
import { must } from '../../server/checked.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { emptyGraph, normalizeJoin, type Problem } from '../../server/joins/model.ts';
import type { Operation } from '../../server/joins/operations.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel, type GraphModel, type SampleModel } from '../../server/joins/resolve.ts';
import { openAt, openGuide } from './opened_guide.support.ts';

export type Json = Record<string, unknown>;
export const project = await loadProject('enclosure');
export const sample = must([...project.checkSamples.values()][0], 'a build');
export const partsWhere = (fits: (name: string, path: readonly string[]) => boolean): string[] => [...sample.occIds].filter(id => { const occ = project.occ.get(id); return occ && fits(occ.name, occ.path); });
export const partWhere = (fits: Parameters<typeof partsWhere>[0]): string => must(partsWhere(fits)[0], 'the part');
export const sheet = partWhere(name => name.endsWith('_back_sheet'));
export const clips = partsWhere(name => name === 'latch_pin_x60').slice(0, 2);
export const seatOf = (id: string) => must(sample.seat(id), id);
export const shapeProblems = (join: Json): Problem[] => { const found: Problem[] = []; normalizeJoin(join, found); return found; };
export function modelOf(...joins: Json[]): GraphModel {
  const graph = emptyGraph('enclosure'), problems: Problem[] = [];
  graph.joins = joins.map(join => must(normalizeJoin(join, problems), 'join'));
  assert.deepEqual(problems, []);
  return buildModel(project, graph, [sample]);
}
export const stateOf = (model: GraphModel): SampleModel => must(model.samples[0], 'the build');
export const found = (model: GraphModel): string[] => [...model.problems, ...stateOf(model).problems].map(p => p.code);
export const opOf = (model: GraphModel, id: string): Operation => must(stateOf(model).operations.get(id)?.[0], id);
/** The pages of one join of a model nothing is wrong with. */
export function pagesOf(model: GraphModel, id: string, spot?: GuideBuild['spot']): BuildPage[] {
  assert.deepEqual(found(model), []);
  const { guide, errors } = compileGraph(model);
  assert.deepEqual(errors, []);
  return openGuide(guide, { ...openAt(guide, model).build, spot }).pages.filter(page => page.id.startsWith(`js_${id}`));
}
export const round = (v: readonly number[], places = 4): number[] => v.map(n => Math.round(n * 10 ** places) / 10 ** places + 0);

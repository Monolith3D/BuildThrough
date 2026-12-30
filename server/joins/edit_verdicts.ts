import { readList } from '../../core/guide-lists.ts';
import type { CameraVerdict } from '../frames/camera_contract.ts';
import { arrivalFindings, compileNow, type LastReport, PLAYED_CODES, type Report, storeGuide } from './build.ts';
import { cameraData } from './camera_data.ts';
import { compileGraph, type CompileResult } from './compile.ts';
import { openKey } from './findings.ts';
import { type Problem, Refused } from './model.ts';
import type { Project } from './project.ts';
import { renderSamples } from './render.ts';
import type { GraphModel } from './resolve.ts';
import { readGraphState, StaleRevision } from './store.ts';
import { errMsg } from './util.ts';

const sayWhy = (error: unknown): Problem[] => error instanceof Refused ? error.problems : [{ code: 'VERDICTS_FAILED', message: errMsg(error) }];

function looksOf({ guide, pages }: CompileResult): Map<string, { join: string; look: string }> {
  const parts = (list: number | undefined): unknown => list === undefined ? null : readList(guide.lists[list] ?? []).map(at => { const part = guide.parts[at]; return typeof part === 'string' ? part : part?.[0]; }).sort();
  return new Map(guide.pages.map(({ id, view, focus, tile, rests, cover }) => [id, { join: pages.get(id)?.join ?? id, look: JSON.stringify([view, parts(focus), tile, rests, cover && [cover.view, parts(cover.focus)]]) }]));
}
export function seenAnew(before: CompileResult | null, after: CompileResult, changed: Iterable<string>): Set<string> {
  const seen = new Set(changed), was = before && looksOf(before);
  for (const [page, { join, look }] of looksOf(after)) if (was?.get(page)?.look !== look) seen.add(join);
  return seen;
}
const compiledBefore = (model: GraphModel | null): CompileResult | null => { try { return model && compileGraph(model); } catch { return null; } };

export async function editVerdicts(project: Project, rev: number, last: LastReport | null, before: GraphModel | null, touched: readonly string[], timings: Record<string, number>): Promise<Record<string, unknown>> {
  const had = new Set(last?.open), changed = new Set(touched), out: Record<string, unknown> = { comparedWith: last?.open ? last.graphRev : null };
  try {
    const { graph, sha256 } = readGraphState(project.dataset);
    if (graph.rev !== rev) throw new StaleRevision(graph.rev, rev);
    const report = await storeGuide(project, graph, sha256, { report: 'full' }, timings) as Report, built = compileNow(project, graph, timings, { keep: true, sizes: true });
    const all: Problem[] = [...report.findings, ...report.warnings, ...report.lint], now = new Set(all.map(openKey)), arrivals = new Set<Problem>(arrivalFindings(built)), seen = seenAnew(compiledBefore(before), built.made, changed);
    const at = (joins: ReadonlySet<string>) => ({ join }: Problem): boolean => join === undefined || joins.has(join), here = at(changed), late = (p: Problem): boolean => !!last?.open && !last.measured && !here(p) && (PLAYED_CODES.includes(p.code) || arrivals.has(p));
    const fresh = all.filter(p => !had.has(openKey(p))), firstMeasured = fresh.filter(late);
    Object.assign(out, { new: fresh.filter(p => !late(p)), fixed: [...had].filter(key => !now.has(key)), carried: all.filter(p => had.has(openKey(p)) && at(seen)(p)), ...(firstMeasured.length ? { firstMeasured } : {}) });
    const t = performance.now(), steps = built.made.steps.filter(({ join }) => seen.has(join));
    out['cameras'] = { steps: 0 };
    if (steps.length) try {
      const { steps: rows, ...verdict } = (await cameraData(built, [...seen], renderSamples(project, steps), { playedOnly: true }))['verdict'] as CameraVerdict;
      out['cameras'] = { ...verdict, steps: steps.length, failing: [...new Set(rows.flatMap(row => row.verdict === 'fail' ? [row.step] : []))] };
    } catch (error) { out['cameras'] = { unread: sayWhy(error) }; }
    timings['cameras'] = Math.round(performance.now() - t);
  } catch (error) { out['unread'] = sayWhy(error); }
  return out;
}

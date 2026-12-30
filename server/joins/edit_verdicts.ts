import type { CameraVerdict } from '../frames/camera_contract.ts';
import { arrivalFindings, compileNow, type LastReport, PLAYED_CODES, type Report, storeGuide } from './build.ts';
import { cameraData } from './camera_data.ts';
import { openKey } from './findings.ts';
import { cameraOf, type Problem, Refused } from './model.ts';
import type { Project } from './project.ts';
import { renderSamples } from './render.ts';
import type { GraphModel } from './resolve.ts';
import { readGraphState, StaleRevision } from './store.ts';
import { errMsg, into } from './util.ts';

const sayWhy = (error: unknown): Problem[] => error instanceof Refused ? error.problems : [{ code: 'VERDICTS_FAILED', message: errMsg(error) }];

function camerasUpTo({ graph, walk }: GraphModel): Map<string, string> {
  const joins = new Map(graph.joins.map(join => [join.id, join])), stages = new Map<string, unknown[]>();
  return new Map(walk.map(id => {
    const join = joins.get(id), trail = into(stages, join?.chapter ?? '', () => []), { reason: _reason, ...camera } = cameraOf(graph, join ?? { id }) ?? {};
    if (Object.keys(camera).length) trail.push(camera);
    return [id, JSON.stringify([graph.presentation.home, trail])];
  }));
}

export function seenAnew({ before, after }: { before: GraphModel | null; after: GraphModel }, changed: Iterable<string>): Set<string> {
  const seen = new Set(changed), was = before ? camerasUpTo(before) : null, steps = after.graph.presentation.steps ?? {};
  for (const [id, cameras] of camerasUpTo(after)) if (was?.get(id) !== cameras) seen.add(id);
  for (let size = -1; size !== seen.size;) {
    size = seen.size;
    for (const [id, { camera, continues }] of Object.entries(steps)) if ([camera?.orientationLink?.join, continues].some(from => from !== undefined && seen.has(from))) seen.add(id);
  }
  return seen;
}

export async function editVerdicts(project: Project, rev: number, last: LastReport | null, models: { before: GraphModel | null; after: GraphModel }, touched: readonly string[], timings: Record<string, number>): Promise<Record<string, unknown>> {
  const had = new Set(last?.open), changed = new Set(touched), out: Record<string, unknown> = { comparedWith: last?.open ? last.graphRev : null };
  try {
    const { graph, sha256 } = readGraphState(project.dataset);
    if (graph.rev !== rev) throw new StaleRevision(graph.rev, rev);
    const report = await storeGuide(project, graph, sha256, { report: 'full' }, timings) as Report, built = compileNow(project, graph, timings, { keep: true, sizes: true });
    const all: Problem[] = [...report.findings, ...report.warnings, ...report.lint], now = new Set(all.map(openKey)), arrivals = new Set<Problem>(arrivalFindings(built));
    const here = ({ join }: Problem): boolean => join === undefined || changed.has(join), late = (p: Problem): boolean => !!last?.open && !last.measured && !here(p) && (PLAYED_CODES.includes(p.code) || arrivals.has(p));
    const fresh = all.filter(p => !had.has(openKey(p))), firstMeasured = fresh.filter(late);
    Object.assign(out, { new: fresh.filter(p => !late(p)), fixed: [...had].filter(key => !now.has(key)), carried: all.filter(p => had.has(openKey(p)) && here(p)), ...(firstMeasured.length ? { firstMeasured } : {}) });
    const t = performance.now(), seen = seenAnew(models, changed), steps = built.made.steps.filter(({ join }) => seen.has(join));
    out['cameras'] = { steps: 0 };
    if (steps.length) try {
      const { steps: rows, ...verdict } = (await cameraData(built, [...seen], renderSamples(project, steps), { playedOnly: true }))['verdict'] as CameraVerdict;
      out['cameras'] = { ...verdict, steps: steps.length, failing: [...new Set(rows.flatMap(row => row.verdict === 'fail' ? [row.step] : []))] };
    } catch (error) { out['cameras'] = { unread: sayWhy(error) }; }
    timings['cameras'] = Math.round(performance.now() - t);
  } catch (error) { out['unread'] = sayWhy(error); }
  return out;
}

import type { CameraVerdict } from '../frames/camera_contract.ts';
import { compileNow, lastReport, type Report, storeGuide } from './build.ts';
import { cameraData } from './camera_data.ts';
import { openKey } from './findings.ts';
import { type Problem, Refused } from './model.ts';
import type { Project } from './project.ts';
import { renderSamples } from './render.ts';
import { readGraphState, StaleRevision, storePaths } from './store.ts';
import { errMsg } from './util.ts';

const sayWhy = (error: unknown): Problem[] => error instanceof Refused ? error.problems : [{ code: 'VERDICTS_FAILED', message: errMsg(error) }];
export async function editVerdicts(project: Project, rev: number, changed: ReadonlySet<string>, timings: Record<string, number>): Promise<Record<string, unknown>> {
  const { graph, sha256 } = readGraphState(project.dataset), last = lastReport(storePaths(graph.dataset).report), had = new Set(last?.open), out: Record<string, unknown> = { comparedWith: last?.open ? last.graphRev ?? null : null };
  try {
    if (graph.rev !== rev) throw new StaleRevision(graph.rev, rev);
    const report = await storeGuide(project, graph, sha256, { report: 'full' }, timings) as Report, all = new Map([...report.findings, ...report.warnings, ...report.lint].map(p => [openKey(p), p]));
    const fresh = [...all].filter(([key]) => !had.has(key)), carried = [...all].filter(([key, { join }]) => had.has(key) && join !== undefined && changed.has(join));
    Object.assign(out, { new: fresh.map(([, p]) => p), fixed: [...had].filter(key => !all.has(key)), carried: carried.map(([, p]) => p) });
  } catch (error) { return { ...out, unread: sayWhy(error) }; }
  const t = performance.now();
  try {
    const built = compileNow(project, graph, timings, { keep: true, sizes: true }), steps = built.made.steps.filter(({ join }) => changed.has(join)), { verdict } = await cameraData(built, [...changed], renderSamples(project, steps), { playedOnly: true });
    const { steps: rows, ...seen } = verdict as CameraVerdict;
    out['cameras'] = { ...seen, steps: steps.length, failing: [...new Set(rows.flatMap(row => row.verdict === 'fail' ? [row.step] : []))] };
  } catch (error) { out['cameras'] = { unread: sayWhy(error) }; }
  timings['cameras'] = Math.round(performance.now() - t);
  return out;
}

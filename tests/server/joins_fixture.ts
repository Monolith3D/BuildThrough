// Structural and compiler tests stage deliberately unmeasured documents as fixtures.
// They use the real read-only proposal path, then the store's fixture setup. They do
// not assert physical acceptance. Production refusal is exercised with the real
// handle in joins_port_proof.test.ts, without this fixture adapter.
import { handle as apiHandle } from '../../server/joins/api.ts';
import type { Request, Answer } from '../../server/joins/api.ts';
import { checkGraph } from '../../server/joins/check.ts';
import { compileGraph } from '../../server/joins/compile.ts';
import { loadProject } from '../../server/joins/project.ts';
import { buildModel } from '../../server/joins/resolve.ts';
import { guideText, readGuide } from '../../server/guide_file.ts';
import type { Guide } from '../../core/guide.ts';
import { commitGraph, readGraph } from '../../server/joins/store.ts';
import type { Graph, StepPresentation } from '../../server/joins/model.ts';

/**
 * A structural fixture is compiled like any graph, and a compile refuses a step without its authored title. The
 * fixture authors a plain title for every displayed step its test left untitled; a title a test sets is kept.
 */
const ONES = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const spelled = (n: number): string => n < 20 ? ONES[n] ?? String(n) : n < 100 ? `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + ONES[n % 10] : ''}` : String(n);
export async function withFixtureTitles(graph: Graph): Promise<Graph> {
  const out: Graph = structuredClone(graph);
  // Distinct plain titles: the copy guard refuses a title repeating the step before it.
  let n = Object.values(out.presentation.steps ?? {}).reduce((k, s) => k + (s.title ? 1 : 0) + (s.copies ? 1 : 0) + (s.heads?.length ?? 0) + (s.classes?.length ?? 0), 0);
  const next = (what: string): string => `${what}, lesson ${spelled(++n)}`;
  for (let round = 0; round < 4; round++) {
    let checked;
    try { checked = checkGraph(await loadProject(out.dataset), out); } catch { return out; }
    if (checked.errors.length) return out;
    const { untitled } = compileGraph(checked.model);
    if (!untitled.length) return out;
    const steps = { ...(out.presentation.steps ?? {}) };
    for (const problem of untitled) {
      const id = problem.join ?? '', step: StepPresentation = { ...(steps[id] ?? {}) };
      const field = /for its (first step|remaining copies step|step (heads|classes)\[(\d+)\])/.exec(problem.message);
      if (field?.[1] === 'first step') step.title ??= next('Fit the parts');
      else if (field?.[1] === 'remaining copies step') step.copies ??= next('Show the remaining copies');
      else if (field?.[2]) {
        const key = field[2] as 'heads' | 'classes', index = Number(field[3]);
        const list = [...(step[key] ?? [])];
        for (let i = 0; i <= index; i++) list[i] ??= next(key === 'heads' ? 'Fit the next parts' : 'Fit the parts again');
        step[key] = list;
      }
      steps[id] = step;
    }
    out.presentation = { ...out.presentation, steps };
  }
  return out;
}

const edits = new Set(['add', 'edit', 'delete', 'move', 'set-position', 'set-var', 'set-text', 'set-camera', 'set-teaching', 'set-label', 'set-narration', 'set-presentation', 'batch']);
export async function fixtureHandle(req: Request, hooks: Parameters<typeof apiHandle>[1] = {}): Promise<Answer> {
  if (!edits.has(req.op)) return apiHandle(req, hooks);
  const dataset = String(req.dataset), current = readGraph(dataset);
  if (req['expectedRev'] !== current.rev) return apiHandle({ reason: 'Stage a structural fixture.', ...req }, hooks);
  const result = await apiHandle({ op: 'check', dataset, propose: [req], geometry: false });
  if (!result.ok) return result;
  const graph = await withFixtureTitles(result['proposedGraph'] as Graph);
  const committed = commitGraph(dataset, current.rev, () => graph, { op: 'fixture', reason: 'Stage deliberately unmeasured data for structural and compiler tests.', replaceIntent: req['replaceIntent'] === true, decisions: [] });
  const read = await apiHandle({ op: 'graph', dataset });
  return { ...read, op: req.op, rev: committed.rev, touched: result['touched'], fixture: true, warnings: (read['problems'] as { warning?: boolean }[]).filter(p => p.warning), standing: (read['problems'] as { warning?: boolean }[]).filter(p => !p.warning), physical: { status: 'incomplete', measured: [], standing: [] } };
}

/** The guide the graph in the store compiles to, as a file of it reads. */
export async function compiledGuide(dataset = 'enclosure'): Promise<Guide> {
  return readGuide(guideText(compileGraph(buildModel(await loadProject(dataset), readGraph(dataset))).guide), 'the compiled guide');
}

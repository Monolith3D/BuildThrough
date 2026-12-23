import type { CopyOffence } from './copy.ts';
import type { LintFinding } from './hardware_lint.ts';
import type { Problem } from './model.ts';
import type { GraphModel } from './resolve.ts';

type FindingKind = 'forward' | 'graph' | 'reference' | 'invariant' | 'unresolved' | 'copy' | 'acceptance' | 'title' | 'camera' | 'compile' | 'lint';
export interface Finding extends Problem {
  kind: FindingKind;
  steps: string[];
  measured: string;
  expected: string;
  verify: string
}

const sameWords = (message: string): string => message.replace(/ \(occ_[0-9a-f]+\)/g, '').replace(/ (in|at) [A-Z][\w]* \d+x\d+x\d+/g, '');
export const problemKey = (p: Problem): string => `${p.code}|${p.join ?? ''}|${p.sample ?? ''}|${p.subject ?? sameWords(p.message)}`;
export const openKey = (p: Problem): string => `${p.code}|${p.join ?? ''}|${p.subject ?? sameWords(p.message)}`;

export function overBuilds<T extends Problem>(problems: Iterable<T>): T[] {
  const out = new Map<string, { problem: T; samples: Set<string> }>();
  for (const problem of problems) {
    const key = `${problem.code}|${problem.join ?? ''}|${sameWords(problem.message)}`, known = out.get(key);
    if (!known) out.set(key, { problem, samples: new Set(problem.sample === undefined ? [] : [problem.sample]) }); else if (problem.sample !== undefined) known.samples.add(problem.sample);
  }
  return [...out.values()].map(({ problem, samples }) => samples.size > 1 ? { ...problem, sample: [...samples].join(', ') } : { ...problem });
}

export function findingOf(problem: Problem, kind: FindingKind, model: GraphModel | null): Finding {
  const offence = problem as Partial<CopyOffence>;
  const field = offence.where?.path ?? '';
  const named = /^joins\["([^"]+)"\]/.exec(field)?.[1] ?? offence.where?.step ?? '';
  const join = model?.graph.joins.some(j => j.id === named) ? named : model?.steps.find(st => st.key === named || named.startsWith(st.key + '_b'))?.join;
  const p = !problem.join && kind === 'copy' && join ? { ...problem, join } : problem;
  const steps = p.join ? [...new Set((model?.steps ?? []).filter(st => st.join === p.join).map(st => st.key))] : [];
  const on = `${p.join ? ` on ${p.join}` : ''}${p.sample ? ` at ${p.sample.split(', ')[0]}` : ''}`;
  const detail: Record<FindingKind, () => [string, string, string]> = {
    forward: () => ['built from loose parts', 'comes off the rest of the machine', 'report: migration.todo no longer names it, and compile reads the graph'],
    reference: () => [p.code === 'VAR_TYPE' ? 'a shared value of another type' : 'a shared value graph.vars does not define', "a shared value of the field's type", 'graph: the reference resolves'],
    invariant: () => ['violated', `invariant ${/^INVARIANT_(\d)_/.exec(p.code)?.[1] ?? '?'} holds`, `invariants: no ${p.code.replace(/^INVARIANT_\d_/, '')} violation${p.join ? ` on ${p.join}` : ''}`],
    unresolved: () => ['no model', 'the graph resolves', 'graph: the read answers without an error'],
    copy: () => [`${offence.rule ?? p.code}: ${JSON.stringify(offence.value ?? '')}`, offence.suggestion ?? 'copy the copy guard admits', `compile: findings no longer lists ${offence.rule ?? p.code} at ${field || 'this field'}`],
    acceptance: () => [/other than its finding/.test(p.message) ? 'readable fields other than its finding' : 'names no current finding of the join', 'the exact current finding it accepts', `check ${p.join ?? 'the join'}: its findings include the accepted identity, then write again`],
    title: () => ['no authored title', 'an authored step title', `compile: findings no longer lists TITLE_MISSING${on}`],
    camera: () => ['the camera stands inside a part', 'a camera clear of every part it shows', `compile: findings no longer lists ${p.code}${on}`],
    compile: () => [p.code, 'no compile error', `compile: findings no longer lists ${p.code}${on}`],
    lint: () => {
      const l = p as LintFinding;
      const target = l.code === 'SCREW_APPROACH_LONG' && l.subject ? `${l.join ?? ''} ${l.subject}` : l.code === 'FLOATING_STACK' || l.code === 'PLAYED_PASS_THROUGH' ? String(l.detail?.['step'] ?? l.subject ?? l.join ?? '') : l.join ?? l.subject ?? '';
      return [l.measured, l.expected, l.verify ?? `compile: lint no longer lists ${l.code} on ${target}`];
    },
    graph: () => [p.code, 'no graph error', `graph: problems no longer lists ${p.code}${on}`],
  };
  const [measured, expected, verify] = detail[kind]();
  return { ...p, kind, steps, measured, expected, verify };
}

export const lintFindings = (found: readonly LintFinding[], model: GraphModel): Finding[] => found.map(f => {
  const finding = findingOf(f, 'lint', model), step = f.detail?.['step'];
  return typeof step === 'string' ? { ...finding, steps: [step] } : finding;
});

export const findingCollector = () => {
  const items: { problem: Problem; kind: FindingKind }[] = [];
  return {
    add(kind: FindingKind, problems: readonly Problem[]): void { for (const problem of problems) items.push({ problem, kind }); },
    finish: (model: GraphModel | null): Finding[] => items.map(f => findingOf(f.problem, f.kind, model)),
  };
};

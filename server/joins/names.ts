import { cleanDisplayName, displayCase, singularName } from './copy.ts';
import type { GuideStep } from './guide.ts';
import { dimensionValues, presentationOf, type Graph } from './model.ts';
import type { ConfigSpace } from './project.ts';
import type { GraphModel } from './resolve.ts';
import { addTo, memoWeak } from './util.ts';

const configWordsMemo = new WeakMap<object, string[]>();
export function configurationWords(project: { space: ConfigSpace; samples: readonly { stored: boolean; evaluation: string }[] }): string[] {
  return memoWeak(configWordsMemo, project, () => {
    const out = new Set(project.space.axes.flatMap(a => a.values.map(v => v.toLowerCase())));
    for (const s of project.samples) if (s.stored) for (const kv of s.evaluation.split(',')) {
      for (const t of (kv.includes('=') ? kv.slice(kv.indexOf('=') + 1) : '').split(/[_-]/)) if (t) out.add(t.toLowerCase());
    }
    return [...out];
  });
}

export function sizeNeutralNames(space: ConfigSpace, names: Iterable<string>, words: Iterable<string> = space.axes.flatMap(a => a.values)): Map<string, string> {
  const drop = new Set([...words].map(w => w.toLowerCase())), sizes = new Set(dimensionValues(space));
  const isSize = (t: string): boolean => {
    const m = /^(\d+)(mm)?$/i.exec(t);
    return !!m && sizes.has(Number(m[1]));
  };
  const norm = (name: string): string => {
    const tokens = name.split('_');
    const kept = tokens.filter(t => !isSize(t) && !drop.has(t.toLowerCase()));
    return kept.length && kept.length < tokens.length ? kept.join('_') : name;
  };
  const out = new Map<string, string>([...new Set(names)].map(n => [n, norm(n)]));
  const bySignature = new Map<string, Set<string>>();
  const shared = new Map<string, string>();
  for (const v of out.values()) addTo(bySignature, v.split(/[_-]/).map(t => t.replace(/\d+/g, '#')).join('|'), v);
  for (const group of bySignature.values()) {
    if (group.size < 2) continue;
    const split = [...group].map(v => v.split(/[_-]/));
    const kept = (split[0] ?? []).filter((t, i) => split.every(tokens => tokens[i] === t));
    if (!kept.length) continue;
    const sep = [...group][0]?.includes('_') ? '_' : '-';
    for (const v of group) shared.set(v, kept.join(sep));
  }
  for (const [n, v] of out) out.set(n, cleanDisplayName(shared.get(v) ?? v));
  return out;
}

export const readerName = (neutral: string): string => {
  const text = neutral.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
  return text ? displayCase(text) : neutral;
};

export function partNamesOf(model: GraphModel): Record<string, string> {
  const neutral = sizeNeutralNames(model.project.space, [...model.project.occ.values()].map(o => o.name), configurationWords(model.project));
  const out: [string, string][] = [];
  for (const [raw, n] of neutral) if (n !== raw) {
    const text = singularName(readerName(n));
    if (text) out.push([raw, text]);
  }
  return Object.fromEntries(out.sort(([x], [y]) => x < y ? -1 : x > y ? 1 : 0));
}

export function neutralLabel(model: GraphModel, labels: Iterable<string>, read = false): string {
  const neutral = [...new Set([...sizeNeutralNames(model.project.space, [...new Set(labels)].filter(Boolean), configurationWords(model.project)).values()])].map(n => read ? readerName(n) : n);
  return neutral.length > 2 ? `${neutral.slice(0, 2).join(', ')} and more` : neutral.join(' and ');
}

const titled = (title: string | undefined, missing: string): { title: string; missing?: string } => title ? { title } : { title: '', missing };
export function authoredTitle(graph: Graph, step: GuideStep, head: number): { title: string; missing?: string } {
  const own = presentationOf(graph, step.join);
  if (step.kind === 'copies') return titled(own.copies, 'copies');
  if (head > 0) return titled(own.heads?.[head - 1], `heads[${head - 1}]`);
  if (step.cls > 0) return titled(own.classes?.[step.cls - 1], `classes[${step.cls - 1}]`);
  return titled(own.title, 'title');
}

export function branchLabel(model: GraphModel | undefined, id: string, graph?: Graph, samples = model?.samples): string {
  return (model && samples ? neutralLabel(model, samples.map(s => s.nodes.get(id)?.label ?? '')) : '') || graph?.joins.find(j => j.id === id)?.name || id;
}

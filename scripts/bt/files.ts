import fs from 'node:fs';
import path from 'node:path';
import type { Guide } from '../../core/guide.ts';
import { publishedParts } from '../../core/guide-lists.ts';
import { readGuide } from '../../server/guide_file.ts';
import { graphAt, projectRevisionFloor, readGraphState, storePaths } from '../../server/joins/store.ts';
import type { Graph } from '../../server/joins/model.ts';
import { loadProject, matrixFileOf, registryRow, type Project } from '../../server/joins/project.ts';
import { refuse } from '../../server/joins/model.ts';
import { folderFile, projectFolders } from '../../server/project_files.ts';
import type { Json } from './surface.ts';

interface Choice extends Json { id: string; label?: string; values?: ({ code: string; label?: string } & Json)[] }
interface Matrix extends Json { axes?: Choice[]; dimensions?: Choice[]; rows?: (Json & { id: string; name?: string })[] }
export interface Row { kind: string; id: string; text: string; in?: string }

export function folderOf(dataset: string): string {
  const all = projectFolders(), found = all.find(({ id }) => id === dataset);
  if (!found) refuse('UNKNOWN_PROJECT', `no project ${dataset} in the given folders`, { alternatives: all.map(({ id }) => id) });
  return found.folder;
}
export const guideFile = (dataset: string): string => path.join(folderOf(dataset), folderFile('sequence') as string);
export function guideOf(dataset: string): Guide | null {
  const file = guideFile(dataset);
  return fs.existsSync(file) ? readGuide(fs.readFileSync(file, 'utf8'), file) : null;
}
const matrixOf = (dataset: string): Matrix => {
  const file = matrixFileOf(registryRow(dataset));
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as Matrix : {};
};
const options = (dataset: string): Choice[] => { const { axes = [], dimensions = [] } = matrixOf(dataset); return [...axes, ...dimensions]; };
const pages = (guide: Guide | null): Row[] => (guide?.pages ?? []).map(({ id, title, stage }) => ({ kind: 'step', id, text: title ?? '', in: guide?.stages[stage]?.label ?? '' }));
const partsNamed = (project: Project): Row[] => {
  const seen = new Map<string, Row>();
  for (const [id, occ] of project.occ) if (!seen.has(occ.name)) seen.set(occ.name, { kind: 'part', id, text: occ.name, in: occ.path.slice(1, -1).join(' > ') });
  return [...seen.values()];
};

export function statusOf(dataset: string): Json {
  const folder = folderOf(dataset), state = readGraphState(dataset), { graph } = state, guide = guideOf(dataset), floor = projectRevisionFloor(dataset), stages = new Map<string, number>();
  for (const { chapter } of graph.joins) if (chapter) stages.set(chapter, (stages.get(chapter) ?? 0) + 1);
  return {
    folder, plan: state.missingStore ? null : { revision: graph.rev, joins: graph.joins.length, stages: Object.fromEntries(stages), file: storePaths(dataset).graph },
    ...(state.warning ? { warning: state.warning } : {}),
    guide: guide && { revision: guide.rev, steps: guide.pages.length, stages: guide.stages.map(({ label }) => label), file: guideFile(dataset) },
    revisionFloor: floor.rev, ...(state.missingStore ? { note: 'No plan is stored, so its steps are read from the guide file: bt show <project> step' } : {}),
  };
}

export async function find(dataset: string, words: readonly string[]): Promise<Json> {
  if (!words.length) refuse('BAD_SHAPE', 'find needs words', { alternatives: ['bt find <project> tension screw'] });
  const { graph } = readGraphState(dataset), project = await loadProject(dataset);
  const rows: Row[] = [
    ...graph.joins.map(join => ({ kind: 'join', id: join.id, text: [join.name, graph.presentation.steps?.[join.id]?.title].filter(Boolean).join(', '), in: join.chapter ?? '' })),
    ...pages(guideOf(dataset)),
    ...options(dataset).flatMap(({ id, label, values = [] }) => [{ kind: 'option', id, text: label ?? '' }, ...values.map(value => ({ kind: 'option', id: `${id}=${value.code}`, text: value.label ?? '', in: label ?? '' }))]),
    ...partsNamed(project),
  ];
  const wanted = words.map(word => word.toLowerCase()), found = rows.filter(row => { const text = `${row.id} ${row.text} ${row.in ?? ''}`.toLowerCase(); return wanted.every(word => text.includes(word)); });
  const counts: Record<string, number> = {};
  for (const { kind } of found) counts[kind] = (counts[kind] ?? 0) + 1;
  return { counts, found };
}

const KINDS = ['join', 'step', 'stage', 'option', 'part', 'build'] as const;
export async function show(dataset: string, kind: string | undefined, ids: readonly string[]): Promise<unknown> {
  if (!kind || !(KINDS as readonly string[]).includes(kind)) refuse('BAD_SHAPE', `show takes one of ${KINDS.join(', ')}`, { alternatives: KINDS.map(k => `bt show ${dataset} ${k}`) });
  const pick = <T>(all: readonly T[], idOf: (item: T) => string, full: (item: T) => unknown, brief: (item: T) => unknown, named = (id: string): string => id): unknown => {
    if (!ids.length) return all.map(brief);
    return ids.map(named).map(id => {
      const found = all.find(item => idOf(item) === id) ?? all.find(item => idOf(item).toLowerCase() === id.toLowerCase());
      if (found === undefined) refuse('UNKNOWN_ID', `no ${kind} ${id} in ${dataset}`, { alternatives: all.map(idOf).filter(known => known.toLowerCase().includes(id.toLowerCase().slice(0, 6))).slice(0, 8) });
      return full(found);
    });
  };
  if (kind === 'option') return pick(options(dataset), ({ id }) => id, item => ({ ...item, rows: (matrixOf(dataset).rows ?? []).filter(row => row['optAxis'] === item.id) }), ({ id, label, values }) => ({ id, label, ...(values ? { values: values.map(({ code, label: name }) => `${code}: ${name ?? ''}`) } : {}) }));
  if (kind === 'part' || kind === 'build') {
    const project = await loadProject(dataset);
    if (kind === 'build') return pick(project.samples, ({ code }) => code, ({ label, key, code, params, evaluation, occIds }) => ({ label, config: key, code, params, evaluation, parts: occIds.size }), ({ code, label }) => ({ code, label }));
    const byId = (id: string): string => project.occ.get(id.replace(/^occ\|/, ''))?.name ?? id;
    return pick(partsNamed(project), ({ text }) => text, ({ text }) => [...project.occ].filter(([, occ]) => occ.name === text).map(([id, occ]) => ({ id, name: occ.name, path: occ.path.join(' > ') })), ({ text }) => text, byId);
  }
  const { graph } = readGraphState(dataset);
  if (kind === 'join') return pick(graph.joins, ({ id }) => id, join => ({ ...join, presentation: graph.presentation.steps?.[join.id] ?? {} }), ({ id, chapter }) => ({ id, stage: chapter, title: graph.presentation.steps?.[id]?.title }));
  const guide = guideOf(dataset);
  if (!guide) refuse('NO_GUIDE', `${dataset} has no guide file yet`, { alternatives: [`bt build ${dataset} --rev ${graph.rev}`] });
  const named = (list: number | undefined): string[] => {
    const parts = list === undefined ? [] : publishedParts(guide, list);
    return parts.length > 40 ? [...parts.slice(0, 40), `… ${parts.length - 40} more`] : parts;
  };
  if (kind === 'stage') return pick(guide.stages, ({ label }) => label, stage => ({ ...stage, steps: guide.pages.filter(page => guide.stages[page.stage] === stage).map(({ id, title }) => ({ id, title })) }), stage => ({ id: stage.id, label: stage.label, steps: guide.pages.filter(page => guide.stages[page.stage] === stage).length }));
  return pick(guide.pages, ({ id }) => id, page => ({ ...page, stage: guide.stages[page.stage]?.label, shows: named(page.shows), lay: page.lay?.map(lay => ({ ...lay, of: named(lay.of) })), moves: (page.moves ?? []).map(move => ({ ...move, of: named(move.of) })) }), ({ id, title, stage }) => ({ id, title, stage: guide.stages[stage]?.label }));
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
function changed(before: unknown, after: unknown): Json {
  const a = (before ?? {}) as Json, b = (after ?? {}) as Json;
  return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].filter(key => !same(a[key], b[key])).map(key => [key, { from: a[key] ?? null, to: b[key] ?? null }]));
}
function listsDiffer(before: readonly unknown[], after: readonly unknown[]): Json {
  const key = (item: unknown): string => String((item as { id?: unknown } | null)?.id ?? JSON.stringify(item)), a = new Map(before.map(item => [key(item), item])), b = new Map(after.map(item => [key(item), item]));
  const orderA = [...a.keys()].filter(id => b.has(id)), orderB = [...b.keys()].filter(id => a.has(id));
  return {
    added: [...b.keys()].filter(id => !a.has(id)), removed: [...a.keys()].filter(id => !b.has(id)), ...(same(orderA, orderB) ? {} : { order: orderB }),
    changed: Object.fromEntries(orderB.filter(id => !same(a.get(id), b.get(id))).map(id => [id, changed(a.get(id), b.get(id))])),
  };
}
const readable = (doc: Json): Json => {
  if (!Array.isArray(doc['pages'])) return doc;
  const guide = doc as unknown as Guide, named = (of: number): string[] => publishedParts(guide, of);
  return {
    rev: guide.rev, stages: guide.stages, parts: guide.parts.map(part => typeof part === 'string' ? part : JSON.stringify(part)),
    pages: guide.pages.map(page => ({ ...page, stage: guide.stages[page.stage]?.label, shows: named(page.shows), work: undefined, moving: undefined, order: undefined, focus: undefined, moves: (page.moves ?? []).map(move => ({ ...move, of: named(move.of), about: undefined })) })),
  };
};

export function diff(dataset: string, from: string | undefined, to: string | undefined, cwd: string): Json {
  if (from === undefined) refuse('BAD_SHAPE', 'diff names what to compare from: a plan revision or a file', { alternatives: [`bt diff ${dataset} 41 42`, `bt diff ${dataset} old/sequence.json`] });
  const { graph } = readGraphState(dataset), kinds: string[] = [];
  const side = (value: string | undefined): Json => {
    if (value === undefined && kinds[0] === 'guide') return readable(JSON.parse(fs.readFileSync(guideFile(dataset), 'utf8')) as Json);
    if (value === undefined || /^\d+$/.test(value)) {
      const at: { graph: Graph } | null = value === undefined ? { graph } : graphAt(dataset, graph, Number(value));
      if (!at) refuse('UNKNOWN_REVISION', `revision ${value} is not in the history kept here`, { alternatives: [`the plan is at ${graph.rev}`] });
      kinds.push('plan');
      return at.graph as unknown as Json;
    }
    const doc = JSON.parse(fs.readFileSync(path.resolve(cwd, value), 'utf8')) as Json;
    kinds.push(Array.isArray(doc['pages']) ? 'guide' : 'plan');
    return readable(doc);
  };
  const before = side(from), after = side(to), out: Json = {};
  if (kinds[1] !== undefined && kinds[0] !== kinds[1]) refuse('BAD_SHAPE', `${from} is a ${kinds[0]} and ${to} a ${kinds[1]}: compare two of one kind`);
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const a = before[key], b = after[key];
    if (same(a, b)) continue;
    out[key] = Array.isArray(a) && Array.isArray(b) ? listsDiffer(a, b) : key === 'presentation' ? { ...changed({ ...(a as Json | undefined), steps: undefined }, { ...(b as Json | undefined), steps: undefined }), steps: changed((a as Json | undefined)?.['steps'], (b as Json | undefined)?.['steps']) } : { from: a ?? null, to: b ?? null };
  }
  return { of: kinds[0], changes: out };
}

import fs from 'node:fs';
import path from 'node:path';
import { Refused, dimensionValues, presentationOf, type Graph, type Problem } from './model.ts';
import type { Guide, GuidePage } from '../../core/guide.ts';
import { readList } from '../../core/guide-lists.ts';
import { into, isRecord, occName } from './util.ts';
import { hardwareOf, registryRow, rowFolder, rulesForProject, type Project } from './project.ts'
import { folderName } from '../project_files.ts';
import type { GraphModel } from './resolve.ts';

type Json = Record<string, unknown>;
const object = (v: unknown): Json => isRecord(v) ? v : {};
const list = (v: unknown): Json[] => Array.isArray(v) ? v.map(object) : [];

export interface CopyContext {
  datasetNames?: readonly string[];
  configurationWords?: readonly string[];
  dimensionValues?: readonly number[]
  partNames?: Record<string, string>;
  hardware?: ReadonlySet<string>
  supplies?: ReadonlySet<string>
  occurrenceNames?: Record<string, string>;
  partNameScope?: readonly string[]
}
export type CopyRule = 'INTERNAL_ID' | 'CAD_MULTIPLICITY' | 'BRACKET_TAG' | 'PROCESS_STATUS' | 'VERIFICATION_NOTE' | 'BUILD_DIMENSION' | 'CONFIGURATION_CODE' | 'DATASET_NAME' | 'EMPTY_TITLE' | 'REPEATED_TITLE' | 'UNIT_LABEL' | 'DISPLAY_CASE' | 'DISPLAY_NUMBER';
export interface CopyOffence extends Problem {
  code: 'COPY_INVALID';
  rule: CopyRule;
  value: string;
  where: { path: string; stage?: string; step?: string; callout?: string };
  suggestion: string
}

const quantity = /(?:^|[\s_])x\d+\s*$/i, tags = /\[[a-z0-9]{1,8}\]/gi;
const status = /\b(?:in[\s_-]+progress|preparation|pending|prepared(?!\s+(?!(?:and|or|but|in|on|at|to|by|for|from|with|as|then|before|after|is|are|was|were)\b)[a-z])|temp|test|draft)\b/i;
const verification = (s: string): boolean => /\b(?:unqualified|unverified|not\s+(?:been\s+)?verified|unresolved|remains?\s+open|preview|known\s+cad\s+issues?|current\s+source|reconciliation|admitted|native|proof|placeholder|reference[\s-]+only|unrepresented|not\s+(?:fully\s+)?represented|undemonstrated|not\s+demonstrated)\b/i.test(s) || /\bLOOK\b/.test(s);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s: string): RegExp => new RegExp(`(^|[^a-z0-9])${escape(s)}(?=$|[^a-z0-9])`, 'i');
const normalized = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();
const offence = (rule: CopyRule, value: string, where: CopyOffence['where'], suggestion: string, message = `${where.path}: ${JSON.stringify(value)} (${rule}). ${suggestion}`): CopyOffence => ({
  code: 'COPY_INVALID', rule, value, where, suggestion, message, alternatives: [suggestion],
});

const accessory = (ctx: CopyContext, id: string): boolean => !!(ctx.hardware?.has(id) || ctx.supplies?.has(id))

function partTypeMismatch(label: string, parts: string[], action: string): boolean {
  const core = (s: string): string => normalized(cleanDisplayName(s).replace(new RegExp(status.source, 'gi'), '').replace(/^\d+x\s*/i, ''));
  const named = core(label);
  const structural = parts.map(core)
  const type = (s: string): string => s.split(' ').filter(t => !/^[a-z]$|^\d/.test(t)).at(-1) ?? s;
  return !!named && !normalized(action).includes(named) && structural.includes(named) && structural.some(n => type(n) !== type(named));
}

const ARTICLE_BEFORE = /\b(?:on|in|of|to|for|with|as|at|by|from|into|onto|over|under|near|like)\s+$/i;

function isLowerPartLetter(text: string, letter: string, offset: number): boolean {
  if (letter === 'x' && /\d\s+$/.test(text.slice(0, offset)) && /^\s+\d/.test(text.slice(offset + 1))) return false;
  if (letter === 'a' && ARTICLE_BEFORE.test(text.slice(0, offset)) && /^\s+[A-Za-z]{2,}/.test(text.slice(offset + 1))) return false;
  return true;
}

export function displayCase(name: string): string {
  const text = name.replace(/\b([a-z])\b/g, (m: string, _g: string, offset: number, whole: string) => (isLowerPartLetter(whole, m, offset) ? m.toUpperCase() : m));
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}
export const singularName = (name: string): string => name.replace(/([A-Za-z]{3,})s$/, (whole, stem: string) => /(?:s|u|i)$/i.test(stem) || whole === whole.toUpperCase() ? whole : stem);
export const cleanDisplayName = (name: string): string => name.replace(/:\d+$/, '').replace(tags, ' ').replace(/_+/g, ' ').replace(quantity, '').replace(/\s+/g, ' ').trim();

export const PART_NAMES_MARKER = 'written by the join graph on write-sequence (server/joins/compile.ts partNamesOf): do not edit, it is written again';
export const partNamesFile = (dataset: string): string => process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.${folderName('partNames')}`) : path.join(rowFolder(registryRow(dataset)), folderName('partNames'));

export function effectivePartNames(dataset: string, generated: Record<string, string>): Record<string, string> {
  try {
    const doc = JSON.parse(fs.readFileSync(partNamesFile(dataset), 'utf8')) as Json;
    if (!(typeof doc['generated'] === 'string' && doc['generated'].startsWith('written by the join graph ')) && doc['names'] && typeof doc['names'] === 'object') return doc['names'] as Record<string, string>;
  } catch {}
  return generated;
}

export function effectiveCopyContext(dataset: string, generated: Record<string, string>, context: CopyContext): CopyContext {
  const partNames = effectivePartNames(dataset, generated);
  const effective = { ...context, partNames };
  if (partNames === generated) delete effective.partNameScope;
  return effective;
}

export function copyContext(project: Project, model?: GraphModel): CopyContext {
  // The same hardware can occur in several builds with only one measured seat.
  const hardware = hardwareOf(project)
  const geometries = new Set([...project.occ.values()].filter(o => o.fastener).map(o => o.geomId))
  const lengths = object(rulesForProject(project)?.sized?.['lengths'])
  const supplies = new Set<string>()
  for (const [id, part] of project.occ) {
    if (geometries.has(part.geomId) || object(lengths[part.name])['supply']) supplies.add(id)
  }
  const words = new Set(project.space.axes.flatMap(a => a.values));
  for (const sample of project.samples) for (const kv of sample.evaluation.split(',')) {
    for (const token of (kv.split('=')[1] ?? '').split(/[_-]/)) if (token && !/^\d+$/.test(token)) words.add(token);
  }
  return {
    datasetNames: [project.dataset], configurationWords: [...words], dimensionValues: dimensionValues(project.space),
    hardware, supplies,
    occurrenceNames: Object.fromEntries([...project.occ].map(([id, o]) => [id, o.name])),
    ...(model ? { partNameScope: [...new Set(model.samples.flatMap(sm => [...sm.owner.keys()]).map(id => project.occ.get(id)?.name).filter((name): name is string => name !== undefined))] } : {})
  };
}

function ambiguousCode(value: string, code: string): boolean {
  const token = code.toUpperCase();
  const cue = '(?:builds?|configurations?|configs?|codes?|variants?|options?|famil(?:y|ies))';
  if (value.trim() === token) return true;
  for (const match of value.matchAll(new RegExp(`\\b${escape(token)}\\b`, 'g'))) {
    if (new RegExp(`\\b${cue}\\b\\s*[:=]?\\s*$`, 'i').test(value.slice(0, match.index)) || new RegExp(`^\\s+${cue}\\b`, 'i').test(value.slice(match.index + token.length))) return true;
  }
  return [...value.matchAll(/\b[A-Z0-9]+(?:[-_/][A-Z0-9]+)+\b/g)].some(m => m[0].split(/[-_/]/).includes(token));
}

export function validateCopyString(value: string, where: CopyOffence['where'], context: CopyContext = {}, required = false, kind: 'text' | 'name' | 'callout' = 'text', imported = false): CopyOffence[] {
  const out: CopyOffence[] = [];
  const add = (rule: CopyRule, suggestion: string): void => {
    out.push(offence(rule, value, where, suggestion));
  };
  const trimmed = value.trim();
  if (kind !== 'text' && trimmed && displayCase(trimmed) !== trimmed) add('DISPLAY_CASE', `Write it ${JSON.stringify(displayCase(trimmed))}: a display name starts upper case, and a letter that tells like parts apart is upper case.`);
  if (kind === 'text' && /(?:^|\s)[b-wyz](?=$|[\s,.)])/.test(value)) add('DISPLAY_CASE', 'A letter that tells like parts apart is upper case ("hinge C"), as its part name is.');
  if (kind === 'callout') {
    const named = trimmed.replace(/^\d+x\s+/, '');
    if (named && singularName(named) !== named) add('DISPLAY_NUMBER', `Write ${JSON.stringify(trimmed.replace(named, singularName(named)))}: a callout names one of what it counts, the Builder supplies the count.`);
  }
  if (required && !trimmed) add('EMPTY_TITLE', 'Name the physical action or unit.');
  if (/(?:\b(?:occ|grp|js)[_|][a-z0-9]|[a-z0-9]_[a-z0-9])/i.test(value)) add('INTERNAL_ID', 'Replace internal identifiers and underscore separators with readable part or unit names.');
  if (/(?:^|[\s_])x\d+(?=\s*(?:$|[,.)]|\band\b))/i.test(value)) add('CAD_MULTIPLICITY', `Remove the CAD count suffix, for example ${JSON.stringify(cleanDisplayName(value))}. The Builder supplies the count.`);
  if (/\[[a-z0-9]{1,8}\]/i.test(value)) add('BRACKET_TAG', `Remove the CAD bracket tag, for example ${JSON.stringify(cleanDisplayName(value))}.`);
  if (status.test(value.replace(/_/g, ' '))) add('PROCESS_STATUS', 'Name the part or completed unit, without authoring status words.');
  if (kind === 'text' && !imported && verification(value)) add('VERIFICATION_NOTE', 'Write the physical instruction only, or leave the body empty. Verification and qualification status stays in the compile report.');
  const dimensions = /\b\d{2,4}\s*(?:x|×)\s*\d{2,4}(?:\s*(?:x|×)\s*\d{2,4})?\s*(?:mm)?\b/i.test(value)
    || /\b(?:build[\s_-]*[xyz]|build\s+(?:size|width|depth|height))\s*[:=]?\s*\d+/i.test(value)
    || (context.dimensionValues ?? []).some(n => new RegExp(`(^|[\\s_])${n}(?:mm)?(?=$|[\\s_])`, 'i').test(value));
  if (dimensions && !imported) add('BUILD_DIMENSION', 'Describe the size-independent part or action. Keep build dimensions in Configure.');
  if (!imported && (context.configurationWords ?? []).filter(Boolean).some(w => /^(?:[a-z]|\d+)$/i.test(w) ? ambiguousCode(value, w) : /[0-9_-]/.test(w) ? word(w).test(value) : [...new Set([w, w.toUpperCase()])].filter(f => f !== f.toLowerCase()).some(f => new RegExp(`(^|[^a-zA-Z0-9])${escape(f)}(?=$|[^a-zA-Z0-9])`).test(value)))) add('CONFIGURATION_CODE', 'Replace configuration codes with the physical part or action shared by the builds.');
  if ((context.datasetNames ?? []).filter(Boolean).some(n => /[_-]/.test(n) ? word(n).test(value) : new RegExp(`\\bdataset[\\s:/]+${escape(n)}\\b`, 'i').test(value))) add('DATASET_NAME', 'Describe the physical part or action without the dataset name.');
  return out;
}

export function validateAuthoredCopy(request: unknown, context: CopyContext = {}): CopyOffence[] {
  const out: CopyOffence[] = [];
  const visit = (raw: unknown, p: string): void => {
    const r = object(raw);
    const field = (o: Json, k: string, at: string, required = true): void => {
      if (typeof o[k] === 'string') out.push(...validateCopyString(o[k], { path: `${at}.${k}`, ...(typeof r['id'] === 'string' ? { step: r['id'] } : {}) }, context, required));
    };
    if (r['op'] === 'batch') {
      list(r['ops']).forEach((op, i) => visit(op, `${p}.ops[${i}]`));
      return;
    }
    if (r['op'] === 'set-text') {
      field(r, 'title', p);
      field(r, 'body', p, false);
    }
    if (r['op'] === 'set-presentation') field(object(r['presentation']), 'title', `${p}.presentation`);
    if (r['op'] === 'set-label' && !(r['input'] === 'motion' && r['label'] === '')) field(r, 'label', p);
    if (r['op'] === 'add' || r['op'] === 'edit') {
      const key = r['op'] === 'add' ? 'join' : 'set', j = object(r[key]);
      for (const f of ['name', 'chapter']) field(j, f, `${p}.${key}`);
    }
  };
  visit(request, 'request');
  return out;
}

export function validateCopy(guide: Guide, context: CopyContext = {}, builds: readonly { pages: readonly number[] }[] = [{ pages: guide.pages.map((_, at) => at) }]): CopyOffence[] {
  const out: CopyOffence[] = [], ctx = { ...context, datasetNames: context.datasetNames ?? (guide.dataset ? [guide.dataset] : []) };
  const check = (value: string | undefined, where: CopyOffence['where'], required = false, kind: 'text' | 'name' | 'callout' = 'text', imported = false): void => {
    if (value !== undefined || required) out.push(...validateCopyString(value ?? '', where, ctx, required, kind, imported));
  };
  const keysOf = (list: number): string[] => readList(guide.lists[list] ?? []).map(at => { const part = guide.parts[at]; return typeof part === 'string' ? part : part?.[0] ?? ''; });
  const scope = ctx.partNameScope === undefined ? null : new Set(ctx.partNameScope), names = new Map(Object.entries(ctx.occurrenceNames ?? {}).map(([id, name]) => ['occ|' + id.replace(/^occ\|/, ''), ctx.partNames?.[name] ?? name]));
  const hardware = (key: string): boolean => key.startsWith('occ|') && !!ctx.hardware?.has(key.slice(4))
  guide.atoms.forEach(([, name], i) => { check(name, { path: `atoms[${i}].name` }, true, 'name', true); });
  for (const [raw, name] of Object.entries(ctx.partNames ?? {})) if (!scope || scope.has(raw)) check(name, { path: `partNames[${JSON.stringify(raw)}]` }, true, 'callout', true);
  for (const name of new Set(Object.values(ctx.occurrenceNames ?? {}))) if ((!scope || scope.has(name)) && !Object.hasOwn(ctx.partNames ?? {}, name)) check(name, { path: `parts[${JSON.stringify(name)}].displayName` }, true, 'text', true);
  for (const { id, label } of guide.stages) check(label, { path: `stages[${JSON.stringify(id)}].label`, stage: label }, true);
  guide.pages.forEach((page, i) => {
    const where = { stage: guide.stages[page.stage]?.label ?? '', step: page.id }, path = `pages[${i}]`, carts = new Map<string, { label: string; cart: string; parts: string[] }>();
    check(page.title, { ...where, path: `${path}.title` }, true);
    check(page.text, { ...where, path: `${path}.text` });
    page.sets?.forEach((set, k) => { check(set.name, { ...where, path: `${path}.sets[${k}].name`, callout: set.id }, false, 'callout'); });
    page.moves?.forEach((move, k) => {
      check(move.name, { ...where, path: `${path}.moves[${k}].name`, callout: move.cart ?? '' }, false, 'callout');
      if (move.name !== undefined) into(carts, `${move.cart ?? ''}|${move.name}`, () => ({ label: move.name as string, cart: move.cart ?? '', parts: [] })).parts.push(...keysOf(move.of));
    });
    for (const { label, cart, parts } of carts.values()) {
      const named = [...new Set(parts.flatMap(part => accessory(ctx, part.slice(4)) ? [] : names.get(part) ?? []))]
      if (!parts.every(part => part.startsWith('occ|')) || !partTypeMismatch(label, named, normalized(page.title))) continue;
      const at = { ...where, path: `${path}.carts[${JSON.stringify(cart)}]`, callout: label }, suggestion = `Name the whole unit held in this step. Its members include ${named.join(', ')}.`;
      out.push(offence('UNIT_LABEL', label, at, suggestion, `${at.path}: ${JSON.stringify(label)} names one part of a mixed unit. ${suggestion}`));
    }
  });
  const movesOf = (page: GuidePage, other: GuidePage) => {
    const named = other.moves?.some(m => m.name)
    const parts = (page.moves ?? []).flatMap(move => keysOf(move.of));
    const labels = (page.moves ?? []).flatMap(move => {
      const keys = keysOf(move.of)
      // A drive can have a callout in just one build. Compare explicit names when both steps have them.
      if (move.name && (named || !move.how?.screw || !keys.length || !keys.every(hardware))) return ['name:' + move.name]
      return keys.flatMap(key => {
        const name = names.get(key)
        return hardware(key) ? ['hardware'] : name ? ['name:' + name] : []
      })
    })
    return { names: [...new Set(labels)].sort().join('|'), parts };
  };
  const repeated = new Set<number>(), seen = new Set<string>();
  for (const { pages } of builds) pages.forEach((at, i) => {
    const page = guide.pages[at], before = guide.pages[pages[i - 1] ?? -1], pair = `${pages[i - 1]} ${at}`;
    if (!page || !before || seen.has(pair)) return;
    seen.add(pair);
    if (repeated.has(at) || !normalized(page.title) || normalized(page.title) !== normalized(before.title) || (page.follows && page.stage === before.stage)) return;
    const now = movesOf(page, before), was = movesOf(before, page)
    if (now.names && now.names === was.names && !now.parts.some(part => was.parts.includes(part))) return;
    repeated.add(at);
    const where = { path: `pages[${at}].title`, stage: guide.stages[page.stage]?.label ?? '', step: page.id }, suggestion = 'Give the next physical action a distinct title, or mark a further leg of this operation with continues: true.';
    out.push(offence('REPEATED_TITLE', page.title, where, suggestion, `${where.path}: ${JSON.stringify(page.title)} repeats the previous step. ${suggestion}`));
  });
  guide.carts.forEach((cart, i) => { check(cart.name, { path: `carts[${i}].name`, callout: cart.id }); });
  return out;
}

export function assertAuthoredCopy(request: unknown, project: Project, graph?: Graph, model?: GraphModel, touched: readonly string[] = []): void {
  const offences = authoredCopyOffences(request, project, graph, model, touched);
  if (offences.length) throw new Refused(offences);
}

export function authoredCopyOffences(request: unknown, project: Project, graph?: Graph, model?: GraphModel, touched: readonly string[] = []): CopyOffence[] {
  const ctx = copyContext(project);
  const offences = validateAuthoredCopy(request, ctx);
  const r = object(request);
  const title = r['op'] === 'set-text' ? r['title'] : undefined;
  if (typeof title === 'string' && title.trim() && graph) {
    const id = String(r['id'] ?? '');
    const index = graph.joins.findIndex(j => j.id === id);
    const at = index < 0 ? graph.joins.length : index;
    const chapter = String(graph.joins[at]?.chapter ?? '');
    const current = graph.joins[at];
    for (const neighbour of [graph.joins[at - 1], ...(index < 0 ? [] : [graph.joins[at + 1]])]) {
      const theirs = neighbour ? presentationOf(graph, neighbour.id).title : undefined;
      if (!theirs || normalized(theirs) !== normalized(title) || (neighbour?.chapter ?? '') !== chapter) continue;
      if (current && neighbour && (presentationOf(graph, current.id).continues === neighbour.id || presentationOf(graph, neighbour.id).continues === current.id)) continue;
      if (model) {
        const ownKeys = model.steps.filter(s => s.join === id).map(s => s.key);
        const neighbourKeys = model.steps.filter(s => s.join === neighbour?.id).map(s => s.key);
        if (!model.samples.some(sm => ownKeys.some(k => sm.states.get(k)?.active) && neighbourKeys.some(k => sm.states.get(k)?.active))) continue;
      }
      const suggestion = 'Give this operation its own action title. Further legs of one operation are generated by the compiler.';
      const where = { path: 'request.title', step: id, stage: chapter };
      offences.push(offence('REPEATED_TITLE', title, where, suggestion, `${where.path}: ${JSON.stringify(title)} repeats an adjacent operation. ${suggestion}`));
      break;
    }
  }
  if (model) {
    const nameOf = (id: string): string => cleanDisplayName(occName(project, id)).split(' ').filter(t => !(ctx.configurationWords ?? []).some(w => normalized(w) === normalized(t)) && !(ctx.dimensionValues ?? []).some(n => new RegExp(`^${n}(?:mm)?$`, 'i').test(t))).join(' ');
    for (const id of new Set(touched)) {
      const join = model.graph.joins.find(j => j.id === id);
      const stepTitle = presentationOf(model.graph, id).title;
      if (!join?.name || !stepTitle) continue;
      const prior = graph?.joins.find(j => j.id === id);
      const relevant = (g: Graph, j: typeof join): unknown[] => [j.name, presentationOf(g, j.id).title, j.base, j.parts, j.inputs];
      if (prior && graph && JSON.stringify(relevant(graph, prior)) === JSON.stringify(relevant(model.graph, join))) continue;
      for (const sample of model.samples) {
        const node = sample.nodes.get(id);
        const parts = [...new Set((node?.instances ?? []).flatMap(i => i.partsAfter).filter(p => !accessory(ctx, p)).map(nameOf))]
        if (!partTypeMismatch(join.name, parts, stepTitle)) continue;
        const where = { path: `joins[${JSON.stringify(id)}].name`, step: stepTitle, stage: node?.chapter ?? '' };
        const suggestion = `Name the complete unit held in this operation. Its members include ${parts.join(', ')}.`;
        offences.push(offence('UNIT_LABEL', join.name, where, suggestion, `${where.path}: ${JSON.stringify(join.name)} names one part of a mixed unit. ${suggestion}`));
        break;
      }
    }
  }
  return offences;
}

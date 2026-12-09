import fs from 'node:fs';
import path from 'node:path';
import type { Graph, Problem } from './model.ts';
import { Refused, presentationOf } from './model.ts';
import type { Project } from './project.ts';
import { registryRow, rowFolder } from './project.ts';
import { folderName } from '../project_files.ts';
import type { GraphModel } from './resolve.ts';

type Json = Record<string, unknown>;
const object = (v: unknown): Json => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {};
const list = (v: unknown): Json[] => Array.isArray(v) ? v.map(object) : [];
export interface CopyContext {
  datasetNames?: readonly string[]
  configurationWords?: readonly string[]
  dimensionValues?: readonly number[]
  partNames?: Record<string, string>
  occurrenceNames?: Record<string, string>
  partNameScope?: readonly string[]
  playbackSamples?: readonly { sample: string; steps: readonly string[] }[]
  playbackSteps?: readonly string[]
}
export type CopyRule = 'INTERNAL_ID' | 'CAD_MULTIPLICITY' | 'BRACKET_TAG' | 'PROCESS_STATUS' | 'VERIFICATION_NOTE' | 'BUILD_DIMENSION' | 'CONFIGURATION_CODE' | 'DATASET_NAME' | 'EMPTY_TITLE' | 'REPEATED_TITLE' | 'UNIT_LABEL' | 'DISPLAY_CASE' | 'DISPLAY_NUMBER';
export interface CopyOffence extends Problem {
  code: 'COPY_INVALID'
  rule: CopyRule
  value: string
  where: { path: string; stage?: string; step?: string; callout?: string }
  suggestion: string
}
const quantity = /(?:^|[\s_])x\d+\s*$/i;
const tags = /\[[a-z0-9]{1,8}\]/gi;
const status = /\b(?:in[\s_-]+progress|preparation|pending|prepared(?!\s+(?!(?:and|or|but|in|on|at|to|by|for|from|with|as|then|before|after|is|are|was|were)\b)[a-z])|temp|test|draft)\b/i;
const verification = (s: string): boolean => /\b(?:unqualified|unverified|not\s+(?:been\s+)?verified|unresolved|remains?\s+open|preview|known\s+cad\s+issues?|current\s+source|reconciliation|admitted|native|proof|placeholder|reference[\s-]+only|unrepresented|not\s+(?:fully\s+)?represented|undemonstrated|not\s+demonstrated)\b/i.test(s) || /\bLOOK\b/.test(s);
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s: string): RegExp => new RegExp(`(^|[^a-z0-9])${escape(s)}(?=$|[^a-z0-9])`, 'i');
const normalized = (s: string): string => s.trim().replace(/\s+/g, ' ').toLowerCase();

function partTypeMismatch(label: string, parts: string[], action: string): boolean {
  const core = (s: string): string => normalized(cleanDisplayName(s).replace(new RegExp(status.source, 'gi'), '').replace(/^\d+x\s*/i, ''));
  const named = core(label);
  const structural = parts.map(core).filter(n => !/\b(?:m\d|screw|bolt|nut|washer|insert|shim|pin|clip|tape|vhb|ptfe)\b/i.test(n));
  const type = (s: string): string => s.split(' ').filter(t => !/^[a-z]$|^\d/.test(t)).at(-1) ?? s;
  return !!named && !normalized(action).includes(named) && structural.some(n => n === named) && structural.some(n => type(n) !== type(named));
}

export function displayCase(name: string): string {
  const text = name.replace(/\b([a-z])\b/g, (m: string) => m.toUpperCase());
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

export function singularName(name: string): string {
  return name.replace(/([A-Za-z]{3,})s$/, (whole, stem: string) => /(?:s|u|i)$/i.test(stem) || whole === whole.toUpperCase() ? whole : stem);
}

export function cleanDisplayName(name: string): string {
  return name.replace(/:\d+$/, '').replace(tags, ' ').replace(/_+/g, ' ').replace(quantity, '').replace(/\s+/g, ' ').trim();
}
const legacyDisplayName = (name: string): string => /\b(?:occ|grp|js)[_|]/i.test(name) ? name : cleanDisplayName(name);

export const PART_NAMES_MARKER = 'written by the join graph on write-sequence (server/joins/compile.ts partNamesOf): do not edit, it is written again';
export function partNamesFile(dataset: string): string {
  return process.env['JOINS_SEQUENCE_DIR'] ? path.join(process.env['JOINS_SEQUENCE_DIR'], `${dataset}.${folderName('partNames')}`) : path.join(rowFolder(registryRow(dataset)), folderName('partNames'));
}

export function effectivePartNames(dataset: string, generated: Record<string, string>): Record<string, string> {
  try {
    const doc = JSON.parse(fs.readFileSync(partNamesFile(dataset), 'utf8')) as Json;
    if (!(typeof doc['generated'] === 'string' && doc['generated'].startsWith('written by the join graph ')) && doc['names'] && typeof doc['names'] === 'object') return doc['names'] as Record<string, string>;
  } catch { /* no existing table */ }
  return generated;
}

export function effectiveCopyContext(dataset: string, generated: Record<string, string>, context: CopyContext): CopyContext {
  const partNames = effectivePartNames(dataset, generated);
  const effective = { ...context, partNames };
  if (partNames === generated) delete effective.partNameScope;
  return effective;
}

export interface CopyCompilation { doc: unknown; steps: readonly { key: string; samples: readonly string[] }[] }
export function configuredCopyPlayback(compiled: CopyCompilation): Pick<CopyContext, 'playbackSamples' | 'playbackSteps'> {
  const heads = new Map(compiled.steps.map(step => [step.key, new Set(step.samples)]));
  const bySample = new Map<string, Set<string>>();
  const known = new Set<string>();
  const doc = object(compiled.doc), seq = object(doc['seq'] ?? compiled.doc);
  let previous: { stage: string; samples: ReadonlySet<string> } | undefined;
  for (const row of list(seq['steps'])) {
    const key = String(row['key'] ?? row['id']), stage = String(row['stageId'] ?? row['group'] ?? '');
    const samples = heads.get(key) ?? (row['continues'] === true && previous?.stage === stage ? previous.samples : undefined);
    if (samples === undefined) { previous = undefined; continue; }
    known.add(key);
    for (const sample of samples) {
      let keys = bySample.get(sample);
      if (!keys) bySample.set(sample, keys = new Set());
      keys.add(key);
    }
    previous = { stage, samples };
  }
  if (!bySample.size) return {};
  return { playbackSamples: [...bySample].map(([sample, keys]) => ({ sample, steps: [...keys] })), playbackSteps: [...known] };
}

export function copyContext(project: Project, model?: GraphModel, compiled?: CopyCompilation): CopyContext {
  const words = new Set(project.space.axes.flatMap(a => a.values));
  for (const sample of project.samples) if (sample.stored) for (const kv of sample.evaluation.split(',')) {
    for (const token of (kv.split('=')[1] ?? '').split(/[_-]/)) if (token && !/^\d+$/.test(token)) words.add(token);
  }
  const sizes = new Set<number>();
  for (const d of project.space.dimensions) for (let n = d.min; d.step > 0 && n <= d.max; n += d.step) sizes.add(n);
  return { datasetNames: [project.dataset, project.projectId], configurationWords: [...words], dimensionValues: [...sizes], occurrenceNames: Object.fromEntries([...project.occ].map(([id, o]) => [id, o.name])),
    ...(compiled ? configuredCopyPlayback(compiled) : {}),
    ...(model ? { partNameScope: [...new Set(model.samples.flatMap(sm => [...sm.owner.keys()]).map(id => project.occ.get(id)?.name).filter((name): name is string => name !== undefined))] } : {}) };
}

function ambiguousCode(value: string, code: string): boolean {
  const token = code.toUpperCase();
  if (value.trim() === token) return true;
  const cue = '(?:builds?|configurations?|configs?|codes?|variants?|options?|famil(?:y|ies))';
  for (const match of value.matchAll(new RegExp(`\\b${escape(token)}\\b`, 'g'))) {
    const before = value.slice(0, match.index), after = value.slice(match.index + token.length);
    if (new RegExp(`\\b${cue}\\b\\s*[:=]?\\s*$`, 'i').test(before)
      || new RegExp(`^\\s+${cue}\\b`, 'i').test(after)) return true;
  }
  return [...value.matchAll(/\b[A-Z0-9]+(?:[-_/][A-Z0-9]+)+\b/g)]
    .some(match => match[0].split(/[-_/]/).includes(token));
}

export function validateCopyString(value: string, where: CopyOffence['where'], context: CopyContext = {}, required = false, kind: 'text' | 'name' | 'callout' | 'legacy' = 'text', imported = false): CopyOffence[] {
  const out: CopyOffence[] = [];
  const add = (rule: CopyRule, suggestion: string): void => {
    out.push({ code: 'COPY_INVALID', rule, value, where, suggestion, message: `${where.path}: ${JSON.stringify(value)} (${rule}). ${suggestion}`, alternatives: [suggestion] });
  };
  if (kind !== 'text' && kind !== 'legacy' && value.trim() && (/^[a-z]/.test(value.trim()) || /\b[a-z]\b/.test(value))) add('DISPLAY_CASE', `Write it ${JSON.stringify(displayCase(value.trim()))}: a display name starts upper case, and a letter that tells like parts apart is upper case.`);
  if (kind === 'text' && /(?:^|\s)[b-wyz](?=$|[\s,.)])/.test(value)) add('DISPLAY_CASE', 'A letter that tells like parts apart is upper case ("hinge C"), as its part name is.');
  if (kind === 'callout') {
    const named = value.trim().replace(/^\d+x\s+/, '');
    if (named && singularName(named) !== named) add('DISPLAY_NUMBER', `Write ${JSON.stringify(value.trim().replace(named, singularName(named)))}: a callout names one of what it counts, the Builder supplies the count.`);
  }
  if (required && !value.trim()) add('EMPTY_TITLE', 'Name the physical action or unit.');
  if (/(?:\b(?:occ|grp|js)[_|][a-z0-9]|[a-z0-9]_[a-z0-9])/i.test(value)) add('INTERNAL_ID', 'Replace internal identifiers and underscore separators with readable part or unit names.');
  if (/(?:^|[\s_])x\d+(?=\s*(?:$|[,.)]|\band\b))/i.test(value)) add('CAD_MULTIPLICITY', `Remove the CAD count suffix, for example ${JSON.stringify(cleanDisplayName(value))}. The Builder supplies the count.`);
  if (/\[[a-z0-9]{1,8}\]/i.test(value)) add('BRACKET_TAG', `Remove the CAD bracket tag, for example ${JSON.stringify(cleanDisplayName(value))}.`);
  if (status.test(value.replace(/_/g, ' '))) add('PROCESS_STATUS', 'Name the part or completed unit, without authoring status words.');
  if ((kind === 'text' || kind === 'legacy') && !imported && verification(value)) add('VERIFICATION_NOTE', 'Write the physical instruction only, or leave the body empty. Verification and qualification status stays in the compile report.');
  const dimensions = /\b\d{2,4}\s*(?:x|×)\s*\d{2,4}(?:\s*(?:x|×)\s*\d{2,4})?\s*(?:mm)?\b/i.test(value)
    || /\b(?:build[\s_-]*[xyz]|build\s+(?:size|width|depth|height))\s*[:=]?\s*\d+/i.test(value)
    || (context.dimensionValues ?? []).some(n => new RegExp(`(^|[\\s_])${n}(?:mm)?(?=$|[\\s_])`, 'i').test(value));
  if (dimensions && !imported) add('BUILD_DIMENSION', 'Describe the size-independent part or action. Keep build dimensions in Configure.');
  if (!imported && (context.configurationWords ?? []).filter(Boolean).some(w => /^(?:[a-z]|\d+)$/i.test(w) ? ambiguousCode(value, w) : /[0-9_-]/.test(w) ? word(w).test(value) : [...new Set([w, w.toUpperCase()])].filter(form => form !== form.toLowerCase()).some(form => new RegExp(`(^|[^a-zA-Z0-9])${escape(form)}(?=$|[^a-zA-Z0-9])`).test(value)))) add('CONFIGURATION_CODE', 'Replace configuration codes with the physical part or action shared by the builds.');
  if ((context.datasetNames ?? []).filter(Boolean).some(n => /[_-]/.test(n) ? word(n).test(value) : new RegExp(`\\bdataset[\\s:/]+${escape(n)}\\b`, 'i').test(value))) add('DATASET_NAME', 'Describe the physical part or action without the dataset name.');
  return out;
}

export function validateAuthoredCopy(request: unknown, context: CopyContext = {}): CopyOffence[] {
  const out: CopyOffence[] = [];
  const visit = (raw: unknown, path: string): void => {
    const r = object(raw);
    const field = (o: Json, k: string, at: string, required = true): void => {
      if (typeof o[k] === 'string') out.push(...validateCopyString(o[k], { path: `${at}.${k}`, ...(typeof r['id'] === 'string' ? { step: r['id'] } : {}) }, context, required));
    };
    if (r['op'] === 'batch') { list(r['ops']).forEach((op, i) => visit(op, `${path}.ops[${i}]`)); return; }
    if (r['op'] === 'set-text') { field(r, 'title', path); field(r, 'body', path, false); }
    if (r['op'] === 'set-presentation') field(object(r['presentation']), 'title', `${path}.presentation`);
    if (r['op'] === 'set-label' && !(r['input'] === 'motion' && r['label'] === '')) field(r, 'label', path);
    if (r['op'] === 'add' || r['op'] === 'edit') {
      const at = `${path}.${r['op'] === 'add' ? 'join' : 'set'}`;
      const j = object(r[r['op'] === 'add' ? 'join' : 'set']);
      for (const key of ['name', 'chapter']) field(j, key, at);
    }
  };
  visit(request, 'request');
  return out;
}

export function validateCopy(document: unknown, context: CopyContext = {}): CopyOffence[] {
  const doc = object(document), seq = object(doc['seq'] ?? document);
  const ctx = { ...context, datasetNames: context.datasetNames ?? (typeof doc['dataset'] === 'string' ? [doc['dataset']] : []) };
  const out: CopyOffence[] = [];
  const legacy = typeof object(seq['authority'])['migratedFrom'] === 'string';
  const check = (value: unknown, where: CopyOffence['where'], required = false, kind: 'text' | 'name' | 'callout' = 'text', imported = false): void => {
    if (typeof value === 'string' || required) out.push(...validateCopyString(typeof value === 'string' ? value : '', where, ctx, required, legacy ? 'legacy' : kind, imported));
  };
  const steps = list(seq['steps']), groups = list(seq['groups']), timelines = object(seq['stageTimelines']);
  const byGroup = new Map(groups.map(g => [String(g['id']), g]));
  const role = object(seq['roleGroup']);
  const occurrence = new Map<string, string>();
  for (const [id, name] of Object.entries(ctx.occurrenceNames ?? {})) occurrence.set(id.replace(/^occ\|/, ''), ctx.partNames?.[name] ?? name);
  for (const g of groups) if (Array.isArray(g['members'])) for (const id of g['members'] as unknown[]) {
    const key = String(id).replace(/^occ\|/, '');
    if (!occurrence.has(key)) occurrence.set(key, String(g['name'] ?? ''));
  }
  const membersOf = (target: string, seen = new Set<string>()): string[] => {
    if (target.startsWith('occ|')) return [target.slice(4)];
    if (seen.has(target)) return [];
    seen.add(target);
    const g = byGroup.get(target.replace(/^(?:group|grp)\|/, ''));
    if (!g) return [];
    return [...(Array.isArray(g['members']) ? (g['members'] as unknown[]).flatMap(m => membersOf(String(m), seen)) : []), ...Object.entries(role).filter(([, group]) => group === g['id']).map(([id]) => id.replace(/^occ\|/, ''))];
  };
  groups.forEach((g, i) => {
    const value = legacy ? legacyDisplayName(String(g['name'] ?? '')).replace(/^Prepared (.+) put aside$/i, '$1') : g['name'];
    check(value, { path: `seq.groups[${i}].name` }, true, 'name', true);
  });
  const scope = ctx.partNameScope === undefined ? null : new Set(ctx.partNameScope);
  for (const [raw, name] of Object.entries(ctx.partNames ?? {})) if (!scope || scope.has(raw)) check(name, { path: `partNames[${JSON.stringify(raw)}]` }, true, 'callout', true);
  for (const name of new Set(Object.values(ctx.occurrenceNames ?? {}))) if ((!scope || scope.has(name)) && !Object.hasOwn(ctx.partNames ?? {}, name)) check(name, { path: `parts[${JSON.stringify(name)}].displayName` }, true, 'text', true);
  const segmentByStep = new Map<string, Json>();
  for (const [id, t] of Object.entries(timelines)) {
    const timeline = object(t), stage = String(timeline['label'] ?? id);
    check(timeline['label'], { path: `seq.stageTimelines[${JSON.stringify(id)}].label`, stage }, true);
    list(timeline['segments']).forEach((segment, i) => {
      const step = String(segment['stepKey'] ?? '');
      if (segment['kind'] === 'step') segmentByStep.set(step, segment);
      const scan = (tracks: Json[], suffix: string): void => {
        const sets = new Map<string, Json[]>();
        tracks.forEach((track, k) => {
          for (const key of ['setName', 'name', 'label', 'displayName']) check(legacy && typeof track[key] === 'string' ? legacyDisplayName(track[key]) : track[key], { path: `seq.stageTimelines[${JSON.stringify(id)}].segments[${i}]${suffix}.tracks[${k}].${key}`, stage, step, callout: String(track['set'] ?? '') }, false, 'callout');
          if (typeof track['setName'] === 'string') {
            const key = `${String(track['set'] ?? '')}|${track['setName']}`;
            const set = sets.get(key) ?? []; set.push(track); sets.set(key, set);
          }
        });
        for (const set of sets.values()) {
          const label = String(set[0]?.['setName']);
          const parts = [...new Set(set.flatMap(t => membersOf(String(t['target']))).map(p => occurrence.get(p)).filter((n): n is string => !!n))];
          const direct = set.every(t => String(t['target']).startsWith('occ|'));
          const action = normalized(String(steps.find(s => s['key'] === step)?.['title'] ?? ''));
          if (direct && partTypeMismatch(label, parts, action)) {
            const where = { path: `seq.stageTimelines[${JSON.stringify(id)}].segments[${i}]${suffix}.sets[${JSON.stringify(String(set[0]?.['set']))}]`, stage, step, callout: label };
            const suggestion = `Name the whole unit held in this step. Its members include ${parts.join(', ')}.`;
            out.push({ code: 'COPY_INVALID', rule: 'UNIT_LABEL', value: label, where, suggestion, message: `${where.path}: ${JSON.stringify(label)} names one part of a mixed unit. ${suggestion}`, alternatives: [suggestion] });
          }
        }
      };
      list(segment['sets']).forEach((set, k) => check(legacy && typeof set['name'] === 'string' ? legacyDisplayName(set['name']) : set['name'], { path: `seq.stageTimelines[${JSON.stringify(id)}].segments[${i}].sets[${k}].name`, stage, step, callout: String(set['id'] ?? '') }, false, 'callout'));
      scan(list(segment['tracks']), '');
      scan(list(object(segment['bridgeBefore'])['tracks']), '.bridgeBefore');
    });
  }
  steps.forEach((step, i) => {
    const where = { path: `seq.steps[${i}]`, stage: String(step['group'] ?? step['stageId'] ?? ''), step: String(step['key'] ?? step['id'] ?? '') };
    check(step['title'], { ...where, path: `${where.path}.title` }, true);
    for (const key of ['desc', 'description', 'text', 'group', 'label']) check(step[key], { ...where, path: `${where.path}.${key}` });
  });
  const byStep = new Map(steps.map(s => [String(s['key'] ?? s['id']), s]));
  const order = Array.isArray(seq['stageOrder']) ? seq['stageOrder'].map(String) : Object.keys(timelines);
  const playback = order.flatMap(id => list(object(timelines[id])['segments']).filter(s => s['kind'] === 'step').map(s => byStep.get(String(s['stepKey']))).filter((s): s is Json => !!s));
  const ordered = playback.length ? playback : steps;
  const known = new Set(context.playbackSteps ?? context.playbackSamples?.flatMap(sample => [...sample.steps]) ?? []);
  const playbacks = context.playbackSamples === undefined ? [ordered] : context.playbackSamples.map(sample => {
    const active = new Set(sample.steps);
    return ordered.filter(step => { const key = String(step['key'] ?? step['id']); return !known.has(key) || active.has(key); });
  });
  const repeated = new Set<number>();
  for (const configured of playbacks) configured.forEach((step, i) => {
    const prev = configured[i - 1];
    if (!prev || !normalized(String(step['title'] ?? '')) || normalized(String(step['title'])) !== normalized(String(prev['title'])) || (step['continues'] === true && prev['stageId'] === step['stageId'])) return;
    const current = segmentByStep.get(String(step['key'])), prior = segmentByStep.get(String(prev['key']));
    const a = list(current?.['tracks']), b = list(prior?.['tracks']);
    const types = (ts: Json[]): string => [...new Set(ts.map(t => t['setName']).filter(Boolean).map(n => /^M\d.*\b(?:SHCS|BHCS|FHCS)\b/i.test(String(n)) ? 'fastener' : n))].sort().join('|');
    if (a.length && b.length && types(a) && types(a) === types(b) && !a.some(t => b.some(u => u['target'] === t['target']))) return;
    if (legacy && current && prior && !a.length && !b.length) return;
    const index = steps.indexOf(step);
    if (repeated.has(index)) return;
    repeated.add(index);
    const where = { path: `seq.steps[${index}].title`, stage: String(step['group'] ?? ''), step: String(step['key'] ?? '') };
    const suggestion = 'Give the next physical action a distinct title, or mark a further leg of this operation with continues: true.';
    out.push({ code: 'COPY_INVALID', rule: 'REPEATED_TITLE', value: String(step['title']), where, suggestion, message: `${where.path}: ${JSON.stringify(step['title'])} repeats the previous step. ${suggestion}`, alternatives: [suggestion] });
  });
  for (const [i, cart] of list(seq['carts']).entries()) for (const key of ['name', 'label']) check(legacy && typeof cart[key] === 'string' ? legacyDisplayName(cart[key]) : cart[key], { path: `seq.carts[${i}].${key}`, callout: String(cart['id'] ?? '') });
  return out;
}

export function assertAuthoredCopy(request: unknown, project: Project, graph?: Graph, model?: GraphModel, touched: readonly string[] = []): void {
  const offences = authoredCopyOffences(request, project, graph, model, touched);
  if (offences.length) throw new Refused(offences);
}
export function authoredCopyOffences(request: unknown, project: Project, graph?: Graph, model?: GraphModel, touched: readonly string[] = []): CopyOffence[] {
  const offences = validateAuthoredCopy(request, copyContext(project));
  const check = (raw: unknown): void => {
    const r = object(raw);
    if (r['op'] === 'batch') return;
    if (r['op'] !== 'set-text') return;
    const title = r['title'];
    if (typeof title !== 'string' || !title.trim() || !graph) return;
    const id = String(r['id'] ?? '');
    const index = graph.joins.findIndex(j => j.id === id);
    const at = index < 0 ? graph.joins.length : index;
    const chapter = String(graph.joins[at]?.chapter ?? '');
    for (const neighbour of [graph.joins[at - 1], ...(index < 0 ? [] : [graph.joins[at + 1]])]) {
      const theirs = neighbour ? presentationOf(graph, neighbour.id).title : undefined;
      if (theirs && normalized(theirs) === normalized(title) && (neighbour?.chapter ?? '') === chapter) {
        const current = graph.joins[at];
        if (current && neighbour && (presentationOf(graph, current.id).continues === neighbour.id
          || presentationOf(graph, neighbour.id).continues === current.id)) continue;
        if (model) {
          const ownKeys = model.steps.filter(step => step.join === id).map(step => step.key);
          const neighbourKeys = model.steps.filter(step => step.join === neighbour?.id).map(step => step.key);
          if (!model.samples.some(sm => sm.sample.stored && ownKeys.some(key => sm.states.get(key)?.active) && neighbourKeys.some(key => sm.states.get(key)?.active))) continue;
        }
        const suggestion = 'Give this operation its own action title. Further legs of one operation are generated by the compiler.';
        const where = { path: 'request.title', step: id, stage: chapter };
        offences.push({ code: 'COPY_INVALID', rule: 'REPEATED_TITLE', value: title, where, suggestion, message: `${where.path}: ${JSON.stringify(title)} repeats an adjacent operation. ${suggestion}`, alternatives: [suggestion] });
        break;
      }
    }
  };
  check(request);
  if (model) {
    const ctx = copyContext(project);
    const nameOf = (id: string): string => cleanDisplayName(project.occ.get(id)?.name ?? id).split(' ').filter(t => !(ctx.configurationWords ?? []).some(w => normalized(w) === normalized(t)) && !(ctx.dimensionValues ?? []).some(n => new RegExp(`^${n}(?:mm)?$`, 'i').test(t))).join(' ');
    for (const id of new Set(touched)) {
      const join = model.graph.joins.find(j => j.id === id);
      const title = presentationOf(model.graph, id).title;
      if (!join?.name || !title) continue;
      const prior = graph?.joins.find(j => j.id === id);
      const relevant = (g: Graph, j: typeof join): unknown[] => [j.name, presentationOf(g, j.id).title, j.base, j.parts, j.inputs];
      if (prior && graph && JSON.stringify(relevant(graph, prior)) === JSON.stringify(relevant(model.graph, join))) continue;
      for (const sample of model.samples) {
        const node = sample.nodes.get(id);
        const parts = [...new Set((node?.instances ?? []).flatMap(i => i.partsAfter).map(nameOf))];
        if (!partTypeMismatch(join.name, parts, title)) continue;
        const where = { path: `joins[${JSON.stringify(id)}].name`, step: title, stage: node?.chapter ?? '' };
        const suggestion = `Name the complete unit held in this operation. Its members include ${parts.join(', ')}.`;
        offences.push({ code: 'COPY_INVALID', rule: 'UNIT_LABEL', value: join.name, where, suggestion, message: `${where.path}: ${JSON.stringify(join.name)} names one part of a mixed unit. ${suggestion}`, alternatives: [suggestion] });
        break;
      }
    }
  }
  return offences;
}

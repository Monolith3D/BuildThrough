import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../files.ts';
import { DEFLECTION_FORMAT, deflectionPattern, readDeflections, type DeflectionDeclaration, type DeflectionPartner } from '../part_facts.ts';
import { Refused, globMatch, refuse, type Problem } from './model.ts';
import type { Project } from './project.ts';
import { closeNames } from './resolve.ts';
import { storePaths } from './store.ts';
import { atomicWriteFile, isRecord } from './util.ts';

type Json = Record<string, unknown>;
export const DECLARATIONS_FORMAT = 'monolith-join-deflections-v1';
export const OMISSIONS_FORMAT = 'monolith-join-omissions-v1';
export const MIN_LITERAL_CHARS = 3;
export const SMART_PREFIX = 'smart:';
const BROAD_SHARE = 0.3;

export type Deflects = 'flexure' | 'spring';
export interface Authored {
  component: string;
  deflects: Deflects;
  into: DeflectionPartner[];
  reason: string;
  maxMm?: number
}
export interface Declaration extends Authored { components: string[]; intoComponents: string[] }
export interface Omission {
  component: string;
  duplicates: string[];
  reason: string;
  kind?: 'parked';
  in?: string[]
}
interface OmissionPart { occId: string; name: string; path?: string[] }
export interface OmissionCover extends Omission {
  components: string[];
  duplicateComponents: string[];
  occurrences: number
}
interface ProjectLike { dataset: string; occ: Map<string, OmissionPart> }

export const componentNames = (names: Iterable<string>): string[] => [...new Set(names)].sort();
export const declarationsFile = (dataset: string): string => path.join(storePaths(dataset).dir, 'deflections.json');
export const omissionsFile = (dataset: string, root?: string): string => path.join(storePaths(dataset, root).dir, 'omissions.json');
const lockOf = (dataset: string, kind: 'facts' | 'omissions'): string => storePaths(dataset).lock.replace(/\.lock$/, `.${kind}.lock`);
const trimStr = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const checkRev = (raw: Json, current: number, noun: string, revLabel: string): void => {
  if (raw['expectedRev'] !== current) refuse('STALE_REVISION', `every ${noun} write names expectedRev, the ${revLabel} revision it was made against (now ${current})`, { alternatives: [`read the facts (${noun === 'omission' ? 'omissions ' : ''}rev ${current}) and resend with expectedRev ${current}`] });
};

export function broadPatternProblem(dataset: string, component: string, matched: number, total: number, raw: Json, detail: { why: string; narrow: string; confirm: string; checkLiteral?: boolean }): Problem | null {
  if (!matched || (!((detail.checkLiteral ?? true) && component.replace(/[*?]/g, '').length < MIN_LITERAL_CHARS) && matched <= BROAD_SHARE * total) || (raw['broad'] === true && raw['count'] === matched)) return null;
  return { code: 'BROAD_DECLARATION', message: `component ${component} names ${matched} of the ${total} components of ${dataset}: ${detail.why}`, alternatives: [detail.narrow, `broad: true with count: ${matched}, ${detail.confirm}`] };
}

export function readDeclarations(file: string, projection: string): { rev: number; declarations: Authored[]; authored: boolean } {
  if (fs.existsSync(file)) {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
    if (doc['format'] !== DECLARATIONS_FORMAT || !Array.isArray(doc['declarations'])) throw new Error(`${file} is not a ${DECLARATIONS_FORMAT} document`);
    const declarations = (doc['declarations'] as unknown[]).filter(isRecord).map(d => ({ component: String(d['component']), deflects: d['deflects'] as Deflects, into: (Array.isArray(d['into']) ? d['into'] : []) as DeflectionPartner[], reason: String(d['reason'] ?? ''), ...(d['maxMm'] !== undefined ? { maxMm: Number(d['maxMm']) } : {}) }));
    return { rev: typeof doc['rev'] === 'number' ? doc['rev'] : 0, declarations, authored: true };
  }
  if (!fs.existsSync(projection)) return { rev: 0, declarations: [], authored: false };
  const bytes = fs.readFileSync(projection);
  readDeflections(bytes);
  const doc = JSON.parse(bytes.toString('utf8')) as Json, seen = new Map<string, Authored>();
  for (const entry of (Array.isArray(doc['parts']) ? doc['parts'] as unknown[] : []).filter(isRecord)) {
    const as = isRecord(entry['declaredAs']) ? entry['declaredAs'] : null;
    const component = String(as?.['component'] ?? entry['component']);
    const into = (Array.isArray(as?.['into']) ? as['into'] : Array.isArray(entry['into']) ? entry['into'] : []) as DeflectionPartner[];
    if (!seen.has(component)) seen.set(component, { component, deflects: entry['deflects'] as Deflects, into, reason: String(entry['reason'] ?? ''), ...(entry['maxMm'] !== undefined ? { maxMm: Number(entry['maxMm']) } : {}) });
  }
  return { rev: typeof doc['rev'] === 'number' ? doc['rev'] : 0, declarations: [...seen.values()], authored: false };
}

export function expandDeclarations(declarations: readonly Authored[], names: readonly string[]): { facts: Map<string, DeflectionDeclaration>; overlaps: string[] } {
  const facts = new Map<string, DeflectionDeclaration>();
  const by = new Map<string, string>();
  const overlaps: string[] = [];
  for (const d of declarations) {
    const partners = new Set<string>(), bounds = new Map<string, number>();
    for (const entry of d.into) for (const name of names.filter(n => globMatch(deflectionPattern(entry), n))) {
      partners.add(name);
      if (typeof entry !== 'string') bounds.set(name, Math.min(bounds.get(name) ?? Infinity, entry.maxMm));
    }
    const into: DeflectionPartner[] = [...partners].sort().map(pattern => {
      const maxMm = bounds.get(pattern);
      return maxMm !== undefined ? { pattern, maxMm } : pattern;
    });
    for (const component of names.filter(n => globMatch(d.component, n))) {
      if (facts.has(component)) {
        overlaps.push(`${component} is declared by ${by.get(component)} and by ${d.component}: the first holds`);
        continue;
      }
      facts.set(component, { component, deflects: d.deflects, into: into.length ? into : null, reason: d.reason, ...(d.maxMm !== undefined ? { maxMm: d.maxMm } : {}) });
      by.set(component, d.component);
    }
  }
  return { facts, overlaps };
}

const readDeflectionStore = (dataset: string, projection: string) => readDeclarations(declarationsFile(dataset), projection);
export const deflectionRev = (project: Project): number => readDeflectionStore(project.dataset, project.deflectionFile).rev;

function writeDeclarations(project: Project, declarations: Authored[], rev: number): void {
  const file = declarationsFile(project.dataset);
  const sorted = [...declarations].sort((a, b) => a.component < b.component ? -1 : a.component > b.component ? 1 : 0);
  atomicWriteFile(file, JSON.stringify({ format: DECLARATIONS_FORMAT, dataset: project.dataset, rev, declarations: sorted }, null, 2) + '\n');
  const { facts } = expandDeclarations(sorted, componentNames([...project.occ.values()].map(o => o.name)));
  const parts = [...facts.values()].map(f => {
    const d = sorted.find(x => globMatch(x.component, f.component));
    return { component: f.component, deflects: f.deflects, ...(f.maxMm !== undefined ? { maxMm: f.maxMm } : {}), ...(f.into ? { into: f.into } : {}), reason: f.reason, ...(d ? { declaredAs: { component: d.component, into: d.into, ...(d.maxMm !== undefined ? { maxMm: d.maxMm } : {}) } } : {}) };
  }).sort((a, b) => a.component < b.component ? -1 : 1);
  const text = JSON.stringify({ format: DEFLECTION_FORMAT, rev, generated: `from the join graph's ${path.basename(file)} by the join API: do not edit`, parts }, null, 2) + '\n';
  readDeflections(Buffer.from(text));
  atomicWriteFile(project.deflectionFile, text);
}

export function listDeflections(project: Project): Declaration[] {
  const names = componentNames([...project.occ.values()].map(o => o.name));
  return readDeflectionStore(project.dataset, project.deflectionFile).declarations.map(d => ({
    ...d, components: names.filter(n => globMatch(d.component, n)),
    intoComponents: [...new Set(d.into.flatMap(p => names.filter(n => globMatch(deflectionPattern(p), n))))].sort(),
  }));
}

export function declareDeflection(project: Project, raw: Json): { declaration: Declaration; replaced: string[]; rev: number } {
  const problems: Problem[] = [];
  const component = trimStr(raw['component']);
  const deflects = raw['deflects'];
  const reason = trimStr(raw['reason']);
  const intoRaw = raw['into'];
  const maxMm = raw['maxMm'];
  if (maxMm !== undefined && (typeof maxMm !== 'number' || !Number.isFinite(maxMm) || maxMm <= 0)) problems.push({ code: 'BAD_SHAPE', message: 'maxMm must be a finite positive overlap depth in millimetres' });
  const into: DeflectionPartner[] = [];
  for (const [index, entry] of (intoRaw === undefined || intoRaw === null ? [] : Array.isArray(intoRaw) ? intoRaw : [intoRaw]).entries()) {
    if (typeof entry === 'string') {
      if (entry.trim()) into.push(entry.trim());
      continue;
    }
    const obj = isRecord(entry) ? entry : null;
    if (!obj || typeof obj['pattern'] !== 'string' || !obj['pattern'].trim() || typeof obj['maxMm'] !== 'number' || !Number.isFinite(obj['maxMm']) || obj['maxMm'] <= 0) {
      problems.push({ code: 'BAD_SHAPE', message: `into[${index}] must be a pattern string or {pattern, maxMm} with a nonempty pattern and finite positive maxMm in millimetres` });
    }
    else into.push({ pattern: obj['pattern'].trim(), maxMm: obj['maxMm'] });
  }
  if (!component) problems.push({ code: 'BAD_SHAPE', message: 'component is the CAD name (or name pattern, * and ?) of the parts that deflect' });
  if (deflects !== 'flexure' && deflects !== 'spring') problems.push({ code: 'BAD_SHAPE', message: 'deflects is "flexure" (a snap, a barb, a clip that flexes past) or "spring" (modelled free, compressed at its seat)' });
  if (!reason) problems.push({ code: 'BAD_SHAPE', message: 'reason says why the part deflects, in a sentence' });
  if (!into.length) problems.push({ code: 'BAD_SHAPE', message: 'into lists the CAD names (or patterns) of the parts it deflects into: an excuse applies to declared partners only, never to whatever it touches' });
  if (problems.length) throw new Refused(problems);
  const names = componentNames([...project.occ.values()].map(o => o.name));
  const components = names.filter(n => globMatch(component, n));
  if (!components.length) problems.push({ code: 'UNKNOWN_PART', message: `component ${component} names no part of ${project.dataset}`, alternatives: closeNames(project, { name: component }) });
  const broad = broadPatternProblem(project.dataset, component, components.length, names.length, raw, { why: 'a declaration excuses every pair it names along the approach, so it names the parts that deflect', narrow: 'narrow the pattern to the parts that deflect', confirm: 'if every one of them deflects' });
  if (broad) problems.push(broad);
  const intoComponents: string[] = [];
  for (const entry of into) {
    const pattern = deflectionPattern(entry);
    const found = names.filter(n => globMatch(pattern, n));
    if (!found.length) problems.push({ code: 'UNKNOWN_PART', message: `into: ${pattern} names no part of ${project.dataset}`, alternatives: closeNames(project, { name: pattern }) });
    intoComponents.push(...found);
  }
  if (problems.length) throw new Refused(problems);
  let replaced: string[] = [], rev = 0;
  withFileLock(lockOf(project.dataset, 'facts'), () => {
    const doc = readDeflectionStore(project.dataset, project.deflectionFile);
    checkRev(raw, doc.rev, 'deflection', 'facts');
    const covers = (d: Authored): string[] => names.filter(n => globMatch(d.component, n));
    const others = doc.declarations.filter(d => d.component !== component && covers(d).some(n => components.includes(n)));
    if (others.length && raw['replace'] !== true) refuse('DEFLECTION_CONFLICT', `${[...new Set(others.flatMap(covers).filter(n => components.includes(n)))].join(', ')} ${others.length > 1 ? 'are' : 'is'} already declared by ${others.map(d => d.component).join(', ')}`, { alternatives: ['replace: true (the earlier declaration gives these components up)', 'narrow the pattern'] });
    replaced = [...new Set([...doc.declarations.filter(d => d.component === component), ...others].map(d => d.component))];
    const kept = doc.declarations.filter(d => d.component !== component && !others.includes(d));
    const remains = others.filter(d => covers(d).some(n => !components.includes(n)));
    if (remains.length) refuse('DEFLECTION_CONFLICT', `${remains.map(d => d.component).join(', ')} also cover components this declaration does not: narrow this pattern, or remove and re-declare them`, { alternatives: remains.map(d => `remove-deflection ${d.component}, then declare both`) });
    writeDeclarations(project, [...kept, { component, deflects: deflects as Deflects, into, reason, ...(maxMm !== undefined ? { maxMm: maxMm as number } : {}) }], rev = doc.rev + 1);
  });
  return { declaration: { component, deflects: deflects as Deflects, into, reason, ...(maxMm !== undefined ? { maxMm: maxMm as number } : {}), components, intoComponents: [...new Set(intoComponents)].sort() }, replaced, rev };
}

export function removeDeflection(project: Project, raw: Json): { removed: string[]; rev: number } {
  const component = trimStr(raw['component']);
  const names = componentNames([...project.occ.values()].map(o => o.name));
  if (!component) refuse('BAD_SHAPE', 'component is the pattern the declaration was made with, or a component it covers');
  let removed: string[] = [], rev = 0;
  withFileLock(lockOf(project.dataset, 'facts'), () => {
    const doc = readDeflectionStore(project.dataset, project.deflectionFile);
    checkRev(raw, doc.rev, 'deflection', 'facts');
    const gone = doc.declarations.filter(d => d.component === component || names.filter(n => globMatch(d.component, n)).includes(component));
    if (!gone.length) refuse('UNKNOWN_DEFLECTION', `no deflection is declared as ${component}`, { alternatives: doc.declarations.map(d => d.component).slice(0, 10) });
    removed = gone.flatMap(d => names.filter(n => globMatch(d.component, n)));
    writeDeclarations(project, doc.declarations.filter(d => !gone.includes(d)), rev = doc.rev + 1);
  });
  return { removed, rev };
}

const omissionId = (o: Omission): string => JSON.stringify([o.kind ?? 'duplicate', o.component, [...(o.in ?? [])].sort()]);
const omissionMatches = (o: Omission, p: OmissionPart): boolean => globMatch(o.component, p.name) && (!o.in?.length || o.in.every(scope => p.path?.slice(0, -1).some(segment => globMatch(scope, segment))));

export function readOmissions(file: string): { rev: number; omissions: Omission[] } {
  if (!fs.existsSync(file)) return { rev: 0, omissions: [] };
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  if (doc['format'] !== OMISSIONS_FORMAT || !Array.isArray(doc['omissions'])) throw new Error(`${file} is not a ${OMISSIONS_FORMAT} document`);
  const omissions = (doc['omissions'] as unknown[]).filter(isRecord).map(o => ({ component: String(o['component']), duplicates: (Array.isArray(o['duplicates']) ? o['duplicates'] : []).map(String), reason: String(o['reason'] ?? ''), ...(o['kind'] === 'parked' ? { kind: 'parked' as const, in: (Array.isArray(o['in']) ? o['in'] : []).map(String) } : {}) }));
  return { rev: typeof doc['rev'] === 'number' ? doc['rev'] : 0, omissions };
}

export function omittedOccurrences(omissions: readonly Omission[], parts: Iterable<OmissionPart>): Set<string> {
  const out = new Set<string>();
  for (const p of parts) if (omissions.some(o => omissionMatches(o, p))) out.add(p.occId);
  return out;
}

export function listOmissions(project: ProjectLike): { rev: number; omissions: OmissionCover[] } {
  const doc = readOmissions(omissionsFile(project.dataset));
  const parts = [...project.occ.values()];
  const names = componentNames(parts.map(p => p.name));
  return {
    rev: doc.rev,
    omissions: doc.omissions.map(o => {
      const matched = parts.filter(p => omissionMatches(o, p));
      return { ...o, components: componentNames(matched.map(p => p.name)), duplicateComponents: componentNames(o.duplicates.flatMap(d => names.filter(n => globMatch(d, n)))), occurrences: matched.length };
    }),
  };
}

function writeOmissions(dataset: string, omissions: Omission[], rev: number): void {
  const sorted = [...omissions].sort((a, b) => a.component < b.component ? -1 : a.component > b.component ? 1 : omissionId(a) < omissionId(b) ? -1 : omissionId(a) > omissionId(b) ? 1 : 0);
  atomicWriteFile(omissionsFile(dataset), JSON.stringify({ format: OMISSIONS_FORMAT, dataset, rev, omissions: sorted }, null, 2) + '\n');
}

export function declareOmission(project: ProjectLike, raw: Json, inUse: (occId: string) => string | null, closeNamesOf: (pattern: string) => string[] = () => [], smartIds: readonly string[] = []): { omission: OmissionCover; rev: number } {
  const problems: Problem[] = [];
  const component = trimStr(raw['component']);
  const reason = trimStr(raw['reason']);
  const parked = raw['kind'] === 'parked';
  const scope = Array.isArray(raw['in']) ? raw['in'].map(s => String(s).trim()).filter(Boolean) : [];
  const dupRaw = raw['duplicates'];
  const duplicates = Array.isArray(dupRaw) ? dupRaw.map(s => String(s).trim()).filter(Boolean) : trimStr(dupRaw) ? [trimStr(dupRaw)] : [];
  if (raw['kind'] !== undefined && !parked) problems.push({ code: 'BAD_SHAPE', message: 'kind is parked, or absent for a duplicate representation' });
  if (parked && (!scope.length || scope.some(s => s.replace(/[*?]/g, '').length < MIN_LITERAL_CHARS))) problems.push({ code: 'BAD_SHAPE', message: 'a parked omission requires in: [CAD parent name patterns] with at least three literal characters per pattern' });
  if (!parked && raw['in'] !== undefined) problems.push({ code: 'BAD_SHAPE', message: 'in scopes a parked omission only' });
  if (!component) problems.push({ code: 'BAD_SHAPE', message: 'component is the CAD name (or name pattern, * and ?) of the representation the guide leaves out' });
  if (!parked && !duplicates.length) problems.push({ code: 'BAD_SHAPE', message: `duplicates lists the CAD names (or patterns) of the parts it duplicates, or ${SMART_PREFIX}<descriptor id> of a registered smart object it draws: the representation the guide joins` });
  if (parked && duplicates.length) problems.push({ code: 'BAD_SHAPE', message: 'a parked omission does not claim duplicate representations' });
  if (!reason) problems.push({ code: 'BAD_SHAPE', message: 'reason explains why the guide leaves these parts out' });
  if (problems.length) throw new Refused(problems);
  const declaration: Omission = { component, duplicates, reason, ...(parked ? { kind: 'parked', in: scope } : {}) };
  const parts = [...project.occ.values()];
  const names = componentNames(parts.map(p => p.name));
  const selected = parts.filter(p => omissionMatches(declaration, p));
  const components = componentNames(selected.map(p => p.name));
  if (!components.length) problems.push({ code: 'UNKNOWN_PART', message: `component ${component} names no part of ${project.dataset}`, alternatives: closeNamesOf(component) });
  const broad = broadPatternProblem(project.dataset, component, components.length, names.length, raw, { why: 'an omission leaves parts out of the guide, so it names the duplicates only', narrow: 'narrow the pattern to the duplicate representation', confirm: 'if every one of them is a duplicate', checkLiteral: !parked });
  if (broad) problems.push(broad);
  const duplicateComponents: string[] = [];
  for (const pattern of duplicates) {
    if (pattern.startsWith(SMART_PREFIX)) {
      if (!smartIds.includes(pattern.slice(SMART_PREFIX.length))) problems.push({ code: 'UNKNOWN_SMART', message: `duplicates: ${pattern} names no smart object ${project.dataset} registers`, alternatives: smartIds.map(id => SMART_PREFIX + id) });
      continue;
    }
    const found = names.filter(n => globMatch(pattern, n));
    const both = found.filter(n => components.includes(n));
    if (!found.length) problems.push({ code: 'UNKNOWN_PART', message: `duplicates: ${pattern} names no part of ${project.dataset}`, alternatives: closeNamesOf(pattern) });
    if (both.length) problems.push({ code: 'OMISSION_SELF', message: `duplicates: ${pattern} names ${both.join(', ')}, which the omission itself leaves out: what is omitted and what it duplicates are two representations`, alternatives: ['narrow the component pattern or the duplicates pattern'] });
    duplicateComponents.push(...found);
  }
  if (problems.length) throw new Refused(problems);
  const used = selected.map(p => ({ p, join: inUse(p.occId) })).filter(x => x.join);
  if (used.length) {
    const first = used[0] as { p: { occId: string; name: string }; join: string | null };
    refuse('OMITTED_IN_USE', `${used.length} of the parts ${component} names are joined (${first.p.name}, ${first.p.occId}, by ${first.join}): a part the guide joins is not a duplicate it leaves out`, { ...(first.join ? { join: first.join } : {}), alternatives: [`take ${first.p.name} out of ${first.join} first`, 'narrow the pattern'] });
  }
  let rev = 0;
  withFileLock(lockOf(project.dataset, 'omissions'), () => {
    const doc = readOmissions(omissionsFile(project.dataset));
    const kept = parts.filter(p => duplicateComponents.includes(p.name));
    checkRev(raw, doc.rev, 'omission', 'omissions');
    const clash = doc.omissions.filter(o => omissionId(o) !== omissionId(declaration) && (o.duplicates.some(d => components.some(n => globMatch(d, n))) || kept.some(p => omissionMatches(o, p))));
    if (clash.length) refuse('OMISSION_SELF', `${clash.map(o => o.component).join(', ')} and ${component} would each leave out what the other keeps`, { alternatives: ['remove one of them first'] });
    writeOmissions(project.dataset, [...doc.omissions.filter(o => omissionId(o) !== omissionId(declaration)), declaration], rev = doc.rev + 1);
  });
  return { omission: { ...declaration, components, duplicateComponents: componentNames(duplicateComponents), occurrences: selected.length }, rev };
}

export function removeOmission(project: ProjectLike, raw: Json): { removed: string[]; rev: number } {
  const component = trimStr(raw['component']), parts = [...project.occ.values()];
  if (!component) refuse('BAD_SHAPE', 'component is the pattern the omission was made with, or a component it covers');
  const coveredOf = (o: Omission): string[] => componentNames(parts.filter(p => omissionMatches(o, p)).map(p => p.name));
  let removed: string[] = [], rev = 0;
  withFileLock(lockOf(project.dataset, 'omissions'), () => {
    const doc = readOmissions(omissionsFile(project.dataset));
    checkRev(raw, doc.rev, 'omission', 'omissions');
    const scope = Array.isArray(raw['in']) ? raw['in'].map(s => String(s).trim()).filter(Boolean).sort() : null;
    const gone = doc.omissions.filter(o => (!scope || JSON.stringify([...(o.in ?? [])].sort()) === JSON.stringify(scope)) && (o.component === component || coveredOf(o).includes(component)));
    if (!gone.length) refuse('UNKNOWN_OMISSION', `no omission is declared as ${component}`, { alternatives: doc.omissions.map(o => o.component).slice(0, 10) });
    removed = gone.flatMap(coveredOf);
    writeOmissions(project.dataset, doc.omissions.filter(o => !gone.includes(o)), rev = doc.rev + 1);
  });
  return { removed, rev };
}

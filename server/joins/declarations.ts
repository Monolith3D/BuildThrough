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
export const MIN_LITERAL_CHARS = 3;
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
export const componentNames = (names: Iterable<string>): string[] => [...new Set(names)].sort();
export const declarationsFile = (dataset: string): string => path.join(storePaths(dataset).dir, 'deflections.json');
const lockOf = (dataset: string): string => storePaths(dataset).lock.replace(/\.lock$/, '.facts.lock');
const trimStr = (value: unknown): string => typeof value === 'string' ? value.trim() : '';
const checkRev = (raw: Json, current: number): void => {
  if (raw['expectedRev'] !== current) refuse('STALE_REVISION', `every deflection write names expectedRev, the facts revision it was made against (now ${current})`, { alternatives: [`read the facts (rev ${current}) and resend with expectedRev ${current}`] });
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
  withFileLock(lockOf(project.dataset), () => {
    const doc = readDeflectionStore(project.dataset, project.deflectionFile);
    checkRev(raw, doc.rev);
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
  withFileLock(lockOf(project.dataset), () => {
    const doc = readDeflectionStore(project.dataset, project.deflectionFile);
    checkRev(raw, doc.rev);
    const gone = doc.declarations.filter(d => d.component === component || names.filter(n => globMatch(d.component, n)).includes(component));
    if (!gone.length) refuse('UNKNOWN_DEFLECTION', `no deflection is declared as ${component}`, { alternatives: doc.declarations.map(d => d.component).slice(0, 10) });
    removed = gone.flatMap(d => names.filter(n => globMatch(d.component, n)));
    writeDeclarations(project, doc.declarations.filter(d => !gone.includes(d)), rev = doc.rev + 1);
  });
  return { removed, rev };
}

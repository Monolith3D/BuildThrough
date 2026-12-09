import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../files.ts';
import { DEFLECTION_FORMAT, deflectionPattern, readDeflections } from '../part_facts.ts';
import type { DeflectionPartner } from '../part_facts.ts';
import type { Authored, Deflects } from './declarations.ts';
import { DECLARATIONS_FORMAT, componentNames, expandDeclarations, readDeclarations as readFrom } from './declarations.ts';
import type { Problem } from './model.ts';
import { Refused, globMatch } from './model.ts';
import type { Project } from './project.ts';
import { closeNames } from './resolve.ts';
import { storePaths } from './store.ts';

const lockOf = (dataset: string): string => storePaths(dataset).lock.replace(/\.lock$/, '.facts.lock');

type Json = Record<string, unknown>;
export type { Authored, Deflects };
export interface Declaration extends Authored { components: string[]; intoComponents: string[] }

export const declarationsFile = (dataset: string): string => path.join(storePaths(dataset).dir, 'deflections.json');

const readDeclarations = (dataset: string, projection: string) => readFrom(declarationsFile(dataset), projection);
export const deflectionRev = (project: Project): number => readDeclarations(project.dataset, project.deflectionFile).rev;

function checkRev(raw: Json, current: number): void {
  if (raw['expectedRev'] !== current) {
    throw new Refused([{ code: 'STALE_REVISION', message: `every deflection write names expectedRev, the facts revision it was made against (now ${current})`, alternatives: [`read the facts (rev ${current}) and resend with expectedRev ${current}`] }]);
  }
}

function writeDeclarations(project: Project, declarations: Authored[], rev: number): void {
  const file = declarationsFile(project.dataset);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const atomic = (target: string, text: string): void => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, text);
    fs.renameSync(tmp, target);
  };
  const sorted = [...declarations].sort((a, b) => (a.component < b.component ? -1 : a.component > b.component ? 1 : 0));
  atomic(file, JSON.stringify({ format: DECLARATIONS_FORMAT, dataset: project.dataset, rev, declarations: sorted }, null, 2) + '\n');
  const { facts } = expandDeclarations(sorted, componentNames([...project.occ.values()].map(o => o.name)));
  const parts = [...facts.values()].map(f => {
    const d = sorted.find(x => globMatch(x.component, f.component));
    return { component: f.component, deflects: f.deflects, ...(f.maxMm !== undefined ? { maxMm: f.maxMm } : {}), ...(f.into ? { into: f.into } : {}), reason: f.reason, ...(d ? { declaredAs: { component: d.component, into: d.into, ...(d.maxMm !== undefined ? { maxMm: d.maxMm } : {}) } } : {}) };
  }).sort((a, b) => (a.component < b.component ? -1 : 1));
  const text = JSON.stringify({ format: DEFLECTION_FORMAT, rev, generated: `from the join graph's ${path.basename(file)} by the join API: do not edit`, parts }, null, 2) + '\n';
  readDeflections(Buffer.from(text));
  atomic(project.deflectionFile, text);
}

const BROAD_SHARE = 0.3;
const MIN_LITERAL_CHARS = 3;

export function listDeflections(project: Project): Declaration[] {
  const names = componentNames([...project.occ.values()].map(o => o.name));
  return readDeclarations(project.dataset, project.deflectionFile).declarations.map(d => ({
    ...d, components: names.filter(n => globMatch(d.component, n)),
    intoComponents: [...new Set(d.into.flatMap(p => names.filter(n => globMatch(deflectionPattern(p), n))))].sort(),
  }));
}

export function declareDeflection(project: Project, raw: Json): { declaration: Declaration; replaced: string[]; rev: number } {
  const problems: Problem[] = [];
  const component = typeof raw['component'] === 'string' ? raw['component'].trim() : '';
  const deflects = raw['deflects'];
  const reason = typeof raw['reason'] === 'string' ? raw['reason'].trim() : '';
  const intoRaw = raw['into'];
  const maxMm = raw['maxMm'];
  if (maxMm !== undefined && (typeof maxMm !== 'number' || !Number.isFinite(maxMm) || maxMm <= 0)) problems.push({ code: 'BAD_SHAPE', message: 'maxMm must be a finite positive overlap depth in millimetres' });
  const into: DeflectionPartner[] = [];
  for (const [index, entry] of (intoRaw === undefined || intoRaw === null ? [] : Array.isArray(intoRaw) ? intoRaw : [intoRaw]).entries()) {
    if (typeof entry === 'string') { if (entry.trim()) into.push(entry.trim()); continue; }
    const obj = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry as Json : null;
    if (!obj || typeof obj['pattern'] !== 'string' || !obj['pattern'].trim()
      || typeof obj['maxMm'] !== 'number' || !Number.isFinite(obj['maxMm']) || obj['maxMm'] <= 0) {
      problems.push({ code: 'BAD_SHAPE', message: `into[${index}] must be a pattern string or {pattern, maxMm} with a nonempty pattern and finite positive maxMm in millimetres` });
    } else into.push({ pattern: obj['pattern'].trim(), maxMm: obj['maxMm'] });
  }
  if (!component) problems.push({ code: 'BAD_SHAPE', message: 'component is the CAD name (or name pattern, * and ?) of the parts that deflect' });
  if (deflects !== 'flexure' && deflects !== 'spring') problems.push({ code: 'BAD_SHAPE', message: 'deflects is "flexure" (a snap, a barb, a clip that flexes past) or "spring" (modelled free, compressed at its seat)' });
  if (!reason) problems.push({ code: 'BAD_SHAPE', message: 'reason says why the part deflects, in a sentence' });
  if (!into || !into.length) problems.push({ code: 'BAD_SHAPE', message: 'into lists the CAD names (or patterns) of the parts it deflects into: an excuse applies to declared partners only, never to whatever it touches' });
  if (problems.length) throw new Refused(problems);
  const names = componentNames([...project.occ.values()].map(o => o.name));
  const components = names.filter(n => globMatch(component, n));
  if (!components.length) problems.push({ code: 'UNKNOWN_PART', message: `component ${component} names no part of ${project.dataset}`, alternatives: closeNames(project, { name: component }) });
  const literal = component.replace(/[*?]/g, '').length;
  if (components.length && (literal < MIN_LITERAL_CHARS || components.length > BROAD_SHARE * names.length) && !(raw['broad'] === true && raw['count'] === components.length)) {
    problems.push({
      code: 'BROAD_DECLARATION', message: `component ${component} names ${components.length} of the ${names.length} components of ${project.dataset}: a declaration excuses every pair it names along the approach, so it names the parts that deflect`,
      alternatives: ['narrow the pattern to the parts that deflect', `broad: true with count: ${components.length}, if every one of them deflects`],
    });
  }
  const intoComponents: string[] = [];
  for (const entry of into) {
    const pattern = deflectionPattern(entry);
    const found = names.filter(n => globMatch(pattern, n));
    if (!found.length) problems.push({ code: 'UNKNOWN_PART', message: `into: ${pattern} names no part of ${project.dataset}`, alternatives: closeNames(project, { name: pattern }) });
    intoComponents.push(...found);
  }
  if (problems.length) throw new Refused(problems);
  let replaced: string[] = [];
  let rev = 0;
  withFileLock(lockOf(project.dataset), () => {
    const doc = readDeclarations(project.dataset, project.deflectionFile);
    checkRev(raw, doc.rev);
    const covers = (d: Authored): string[] => names.filter(n => globMatch(d.component, n));
    const others = doc.declarations.filter(d => d.component !== component && covers(d).some(n => components.includes(n)));
    if (others.length && raw['replace'] !== true) {
      throw new Refused([{
        code: 'DEFLECTION_CONFLICT', message: `${[...new Set(others.flatMap(covers).filter(n => components.includes(n)))].join(', ')} ${others.length > 1 ? 'are' : 'is'} already declared by ${others.map(d => d.component).join(', ')}`,
        alternatives: ['replace: true (the earlier declaration gives these components up)', 'narrow the pattern'],
      }]);
    }
    replaced = [...new Set([...doc.declarations.filter(d => d.component === component), ...others].map(d => d.component))];
    const kept = doc.declarations.filter(d => d.component !== component && !others.includes(d));
    const remains = others.filter(d => covers(d).some(n => !components.includes(n)));
    if (remains.length) throw new Refused([{ code: 'DEFLECTION_CONFLICT', message: `${remains.map(d => d.component).join(', ')} also cover components this declaration does not: narrow this pattern, or remove and re-declare them`, alternatives: remains.map(d => `remove-deflection ${d.component}, then declare both`) }]);
    rev = doc.rev + 1;
    writeDeclarations(project, [...kept, { component, deflects: deflects as Deflects, into: into ?? [], reason, ...(maxMm !== undefined ? { maxMm: maxMm as number } : {}) }], rev);
  });
  return { declaration: { component, deflects: deflects as Deflects, into: into ?? [], reason, ...(maxMm !== undefined ? { maxMm: maxMm as number } : {}), components, intoComponents: [...new Set(intoComponents)].sort() }, replaced, rev };
}

export function removeDeflection(project: Project, raw: Json): { removed: string[]; rev: number } {
  const component = typeof raw['component'] === 'string' ? raw['component'].trim() : '';
  if (!component) throw new Refused([{ code: 'BAD_SHAPE', message: 'component is the pattern the declaration was made with, or a component it covers' }]);
  let removed: string[] = [];
  let rev = 0;
  const names = componentNames([...project.occ.values()].map(o => o.name));
  withFileLock(lockOf(project.dataset), () => {
    const doc = readDeclarations(project.dataset, project.deflectionFile);
    checkRev(raw, doc.rev);
    const gone = doc.declarations.filter(d => d.component === component || names.filter(n => globMatch(d.component, n)).includes(component));
    if (!gone.length) {
      throw new Refused([{ code: 'UNKNOWN_DEFLECTION', message: `no deflection is declared as ${component}`, alternatives: doc.declarations.map(d => d.component).slice(0, 10) }]);
    }
    removed = gone.flatMap(d => names.filter(n => globMatch(d.component, n)));
    rev = doc.rev + 1;
    writeDeclarations(project, doc.declarations.filter(d => !gone.includes(d)), rev);
  });
  return { removed, rev };
}

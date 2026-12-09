import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock } from '../files.ts';
import type { Problem } from './model.ts';
import { Refused, globMatch } from './model.ts';
import { storePaths } from './store.ts';

export const OMISSIONS_FORMAT = 'monolith-join-omissions-v1';
export interface Omission { component: string; duplicates: string[]; reason: string; kind?: 'parked'; in?: string[] }
const identity = (o: Omission): string => JSON.stringify([o.kind ?? 'duplicate', o.component, [...(o.in ?? [])].sort()]);
interface OmissionPart { occId: string; name: string; path?: string[] }
const matches = (o: Omission, p: OmissionPart): boolean => globMatch(o.component, p.name) && (!o.in?.length || o.in.every(scope => p.path?.slice(0, -1).some(segment => globMatch(scope, segment))));
export interface OmissionCover extends Omission { components: string[]; duplicateComponents: string[]; occurrences: number }

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);
const BROAD_SHARE = 0.3;
const MIN_LITERAL_CHARS = 3;

export const omissionsFile = (dataset: string, root?: string): string => path.join(storePaths(dataset, root).dir, 'omissions.json');
const lockOf = (dataset: string): string => storePaths(dataset).lock.replace(/\.lock$/, '.omissions.lock');

export function readOmissions(file: string): { rev: number; omissions: Omission[] } {
  if (!fs.existsSync(file)) return { rev: 0, omissions: [] };
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  if (doc['format'] !== OMISSIONS_FORMAT || !Array.isArray(doc['omissions'])) throw new Error(`${file} is not a ${OMISSIONS_FORMAT} document`);
  const omissions = (doc['omissions'] as unknown[]).filter(isRecord).map(o => ({ component: String(o['component']), duplicates: (Array.isArray(o['duplicates']) ? o['duplicates'] : []).map(String), reason: String(o['reason'] ?? ''), ...(o['kind'] === 'parked' ? {kind: 'parked' as const, in: (Array.isArray(o['in']) ? o['in'] : []).map(String)} : {}) }));
  return { rev: typeof doc['rev'] === 'number' ? doc['rev'] : 0, omissions };
}

export function omittedOccurrences(omissions: readonly Omission[], parts: Iterable<OmissionPart>): Set<string> {
  const out = new Set<string>();
  for (const p of parts) if (omissions.some(o => matches(o, p))) out.add(p.occId);
  return out;
}

interface ProjectLike { dataset: string; occ: Map<string, OmissionPart> }
export const SMART_PREFIX = 'smart:';

export function listOmissions(project: ProjectLike): { rev: number; omissions: OmissionCover[] } {
  const doc = readOmissions(omissionsFile(project.dataset));
  const parts = [...project.occ.values()];
  const names = [...new Set(parts.map(p => p.name))].sort();
  return {
    rev: doc.rev,
    omissions: doc.omissions.map(o => ({
      ...o, components: [...new Set(parts.filter(p => matches(o,p)).map(p => p.name))].sort(),
      duplicateComponents: [...new Set(o.duplicates.flatMap(d => names.filter(n => globMatch(d, n))))].sort(),
      occurrences: parts.filter(p => matches(o,p)).length,
    })),
  };
}

function checkRev(raw: Json, current: number): void {
  if (raw['expectedRev'] !== current) {
    throw new Refused([{ code: 'STALE_REVISION', message: `every omission write names expectedRev, the omissions revision it was made against (now ${current})`, alternatives: [`read the facts (omissions rev ${current}) and resend with expectedRev ${current}`] }]);
  }
}

function write(dataset: string, omissions: Omission[], rev: number): void {
  const file = omissionsFile(dataset);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const sorted = [...omissions].sort((a, b) => (a.component < b.component ? -1 : a.component > b.component ? 1 : identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ format: OMISSIONS_FORMAT, dataset, rev, omissions: sorted }, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

export function declareOmission(project: ProjectLike, raw: Json, inUse: (occId: string) => string | null, closeNames: (pattern: string) => string[] = () => [], smartIds: readonly string[] = []): { omission: OmissionCover; rev: number } {
  const problems: Problem[] = [];
  const component = typeof raw['component'] === 'string' ? raw['component'].trim() : '';
  const reason = typeof raw['reason'] === 'string' ? raw['reason'].trim() : '';
  const parked = raw['kind'] === 'parked';
  const scope = Array.isArray(raw['in']) ? raw['in'].map(String).map(s=>s.trim()).filter(Boolean) : [];
  if (raw['kind'] !== undefined && !parked) problems.push({code:'BAD_SHAPE',message:'kind is parked, or absent for a duplicate representation'});
  if (parked && (!scope.length || scope.some(s=>s.replace(/[*?]/g,'').length < MIN_LITERAL_CHARS))) problems.push({code:'BAD_SHAPE',message:'a parked omission requires in: [CAD parent name patterns] with at least three literal characters per pattern'});
  if (!parked && raw['in'] !== undefined) problems.push({code:'BAD_SHAPE',message:'in scopes a parked omission only'});
  const dupRaw = raw['duplicates'];
  const duplicates = Array.isArray(dupRaw) ? dupRaw.map(String).map(s => s.trim()).filter(Boolean) : typeof dupRaw === 'string' && dupRaw.trim() ? [dupRaw.trim()] : [];
  if (!component) problems.push({ code: 'BAD_SHAPE', message: 'component is the CAD name (or name pattern, * and ?) of the representation the guide leaves out' });
  if (!parked && !duplicates.length) problems.push({ code: 'BAD_SHAPE', message: `duplicates lists the CAD names (or patterns) of the parts it duplicates, or ${SMART_PREFIX}<descriptor id> of a registered smart object it draws: the representation the guide joins` });
  if (parked && duplicates.length) problems.push({code:'BAD_SHAPE',message:'a parked omission does not claim duplicate representations'});
  const declaration: Omission = {component, duplicates, reason, ...(parked ? {kind:'parked',in:scope} : {})};
  if (!reason) problems.push({ code: 'BAD_SHAPE', message: 'reason explains why the guide leaves these parts out' });
  if (problems.length) throw new Refused(problems);
  const parts = [...project.occ.values()];
  const names = [...new Set(parts.map(p => p.name))].sort();
  const selected = parts.filter(p => matches(declaration,p));
  const components = [...new Set(selected.map(p=>p.name))].sort();
  if (!components.length) problems.push({ code: 'UNKNOWN_PART', message: `component ${component} names no part of ${project.dataset}`, alternatives: closeNames(component) });
  const literal = component.replace(/[*?]/g, '').length;
  if (components.length && ((!parked && literal < MIN_LITERAL_CHARS) || components.length > BROAD_SHARE * names.length) && !(raw['broad'] === true && raw['count'] === components.length)) {
    problems.push({ code: 'BROAD_DECLARATION', message: `component ${component} names ${components.length} of the ${names.length} components of ${project.dataset}: an omission leaves parts out of the guide, so it names the duplicates only`, alternatives: ['narrow the pattern to the duplicate representation', `broad: true with count: ${components.length}, if every one of them is a duplicate`] });
  }
  const duplicateComponents: string[] = [];
  for (const pattern of duplicates) {
    if (pattern.startsWith(SMART_PREFIX)) {
      if (!smartIds.includes(pattern.slice(SMART_PREFIX.length))) problems.push({ code: 'UNKNOWN_SMART', message: `duplicates: ${pattern} names no smart object ${project.dataset} registers`, alternatives: smartIds.map(id => SMART_PREFIX + id) });
      continue;
    }
    const found = names.filter(n => globMatch(pattern, n));
    if (!found.length) problems.push({ code: 'UNKNOWN_PART', message: `duplicates: ${pattern} names no part of ${project.dataset}`, alternatives: closeNames(pattern) });
    const both = found.filter(n => components.includes(n));
    if (both.length) problems.push({ code: 'OMISSION_SELF', message: `duplicates: ${pattern} names ${both.join(', ')}, which the omission itself leaves out: what is omitted and what it duplicates are two representations`, alternatives: ['narrow the component pattern or the duplicates pattern'] });
    duplicateComponents.push(...found);
  }
  if (problems.length) throw new Refused(problems);
  const omitted = selected;
  const used = omitted.map(p => ({ p, join: inUse(p.occId) })).filter(x => x.join);
  if (used.length) {
    const first = used[0] as { p: { occId: string; name: string }; join: string | null };
    throw new Refused([{ code: 'OMITTED_IN_USE', join: first.join ?? undefined, message: `${used.length} of the parts ${component} names are joined (${first.p.name}, ${first.p.occId}, by ${first.join}): a part the guide joins is not a duplicate it leaves out`, alternatives: [`take ${first.p.name} out of ${first.join} first`, 'narrow the pattern'] } as Problem]);
  }
  let rev = 0;
  withFileLock(lockOf(project.dataset), () => {
    const doc = readOmissions(omissionsFile(project.dataset));
    checkRev(raw, doc.rev);
    const kept = parts.filter(p => duplicateComponents.includes(p.name));
    const clash = doc.omissions.filter(o => identity(o) !== identity(declaration) && (o.duplicates.some(d => components.some(n => globMatch(d, n))) || kept.some(p => matches(o, p))));
    if (clash.length) throw new Refused([{ code: 'OMISSION_SELF', message: `${clash.map(o => o.component).join(', ')} and ${component} would each leave out what the other keeps`, alternatives: ['remove one of them first'] }]);
    rev = doc.rev + 1;
    write(project.dataset, [...doc.omissions.filter(o => identity(o) !== identity(declaration)), declaration], rev);
  });
  return { omission: { ...declaration, components, duplicateComponents: [...new Set(duplicateComponents)].sort(), occurrences: omitted.length }, rev };
}

export function removeOmission(project: ProjectLike, raw: Json): { removed: string[]; rev: number } {
  const component = typeof raw['component'] === 'string' ? raw['component'].trim() : '';
  if (!component) throw new Refused([{ code: 'BAD_SHAPE', message: 'component is the pattern the omission was made with, or a component it covers' }]);
  const parts = [...project.occ.values()];
  const coveredOf = (o: Omission): string[] => [...new Set(parts.filter(p => matches(o, p)).map(p => p.name))].sort();
  let removed: string[] = [];
  let rev = 0;
  withFileLock(lockOf(project.dataset), () => {
    const doc = readOmissions(omissionsFile(project.dataset));
    checkRev(raw, doc.rev);
    const scope = Array.isArray(raw['in']) ? raw['in'].map(String).map(s => s.trim()).filter(Boolean).sort() : null;
    const gone = doc.omissions.filter(o => (!scope || JSON.stringify([...(o.in ?? [])].sort()) === JSON.stringify(scope)) && (o.component === component || coveredOf(o).includes(component)));
    if (!gone.length) throw new Refused([{ code: 'UNKNOWN_OMISSION', message: `no omission is declared as ${component}`, alternatives: doc.omissions.map(o => o.component).slice(0, 10) }]);
    removed = gone.flatMap(coveredOf);
    rev = doc.rev + 1;
    write(project.dataset, doc.omissions.filter(o => !gone.includes(o)), rev);
  });
  return { removed, rev };
}

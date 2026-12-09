import fs from 'node:fs';
import { deflectionPattern, readDeflections } from '../part_facts.ts';
import type { DeflectionDeclaration, DeflectionPartner } from '../part_facts.ts';
import { globMatch } from './model.ts';

export const DECLARATIONS_FORMAT = 'monolith-join-deflections-v1';
export type Deflects = 'flexure' | 'spring';
export interface Authored { component: string; deflects: Deflects; into: DeflectionPartner[]; reason: string; maxMm?: number }

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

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
  const doc = JSON.parse(bytes.toString('utf8')) as Json;
  const seen = new Map<string, Authored>();
  for (const entry of (Array.isArray(doc['parts']) ? doc['parts'] as unknown[] : []).filter(isRecord)) {
    const as = isRecord(entry['declaredAs']) ? entry['declaredAs'] : null;
    const component = String(as?.['component'] ?? entry['component']);
    const into = (Array.isArray(as?.['into']) ? as['into'] : Array.isArray(entry['into']) ? entry['into'] : []) as DeflectionPartner[];
    if (!seen.has(component)) seen.set(component, { component, deflects: entry['deflects'] as Deflects, into, reason: String(entry['reason'] ?? ''), ...(entry['maxMm'] !== undefined ? { maxMm: Number(entry['maxMm']) } : {}) });
  }
  return { rev: typeof doc['rev'] === 'number' ? doc['rev'] : 0, declarations: [...seen.values()], authored: false };
}

export const componentNames = (names: Iterable<string>): string[] => [...new Set(names)].sort();

export function expandDeclarations(declarations: readonly Authored[], names: readonly string[]): { facts: Map<string, DeflectionDeclaration>; overlaps: string[] } {
  const facts = new Map<string, DeflectionDeclaration>();
  const by = new Map<string, string>();
  const overlaps: string[] = [];
  for (const d of declarations) {
    const partners = new Set<string>();
    const bounds = new Map<string, number>();
    for (const entry of d.into) for (const name of names.filter(n => globMatch(deflectionPattern(entry), n))) {
      partners.add(name);
      if (typeof entry !== 'string') bounds.set(name, Math.min(bounds.get(name) ?? Infinity, entry.maxMm));
    }
    const into: DeflectionPartner[] = [...partners].sort().map(pattern => { const maxMm = bounds.get(pattern); return maxMm !== undefined ? { pattern, maxMm } : pattern; });
    for (const component of names.filter(n => globMatch(d.component, n))) {
      if (facts.has(component)) { overlaps.push(`${component} is declared by ${by.get(component)} and by ${d.component}: the first holds`); continue; }
      facts.set(component, { component, deflects: d.deflects, into: into.length ? into : null, reason: d.reason, ...(d.maxMm !== undefined ? { maxMm: d.maxMm } : {}) });
      by.set(component, d.component);
    }
  }
  return { facts, overlaps };
}

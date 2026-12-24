import { isRecord, requireRecord } from './doc-check.js';

export interface PartDetails {
  geometryMeta?: Record<string, { description?: string; note?: string; links?: { label?: string; url?: string }[] }>;
  geometryAppearances?: Record<string, { slots?: Record<string, string> }>;
}

export const partDetailsProblems = (doc: unknown): string[] =>
  isRecord(doc) ? (['geometryMeta', 'geometryAppearances'] as const).flatMap(field => doc[field] === undefined ? [] : requireRecord(doc[field], field)) : requireRecord(doc, '');

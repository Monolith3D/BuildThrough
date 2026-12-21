import { SEQUENCE_FORMAT, SEQUENCE_VERSION, validateStageTimelineSequence, type TimelineSequence } from './stage-timeline.js';
import { copyJsonSourceHash } from './data-transport.js';
import { isRecord } from './doc-check.js';
import { errorMessage, fetchApiOrStaticDoc } from './doc-loader.js';
import { isPackedSequenceDoc, unpackSequenceDoc } from './sequence-pack.js';

export interface SequenceDocument {
  version: number;
  _rev: number;
  graphRev?: number;
  format: string;
  dataset?: string;
  seq: TimelineSequence
}

export function defaultSEQ({ authoritative = false }: { authoritative?: boolean } = {}): TimelineSequence {
  return {
    subassembly: 'Manual', unit: 'mm',
    ...(authoritative ? { authority: { version: 1 as const, authoring: 'sequence' as const } } : {}),
    steps: [], groups: [], roleGroup: {}, faceGroups: { format: 'monolith-face-groups-v1', groups: {} }
  };
}

export function migrateGroups(s: TimelineSequence) {
  if (!Array.isArray(s.groups)) s.groups = [];
  if (!s.roleGroup || typeof s.roleGroup !== 'object') s.roleGroup = {};
}

const SEQUENCE_ROOT_FIELDS = new Set(['version', '_rev', 'graphRev', 'format', 'dataset', 'seq']);
const nonNegInt = (v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function sequenceDocProblems(doc: unknown): string[] {
  if (!isRecord(doc)) return ['sequence doc must be an object'];
  if (!(isRecord(doc.seq) && Array.isArray(doc.seq.steps))) return ['sequence doc seq must be an object with a steps array'];
  if (doc.version !== SEQUENCE_VERSION && doc.format !== SEQUENCE_FORMAT) return [];
  const problems: string[] = [];
  if (doc.version !== SEQUENCE_VERSION) problems.push('sequence doc version must be ' + SEQUENCE_VERSION);
  if (doc.format !== SEQUENCE_FORMAT) problems.push('sequence doc format must be ' + SEQUENCE_FORMAT);
  if (!nonNegInt(doc._rev)) problems.push('sequence doc _rev must be a non-negative integer');
  if ('dataset' in doc && typeof doc.dataset !== 'string') problems.push('sequence doc dataset must be a string');
  if ('graphRev' in doc && !nonNegInt(doc.graphRev)) problems.push('sequence doc graphRev must be a non-negative integer');
  const unknown = Object.keys(doc).filter(field => !SEQUENCE_ROOT_FIELDS.has(field)).sort();
  if (unknown.length) problems.push('sequence doc has unsupported fields ' + unknown.join(', '));
  try { problems.push(...validateStageTimelineSequence(doc.seq)); }
  catch (error) { problems.push('sequence doc timeline validation could not complete: ' + errorMessage(error)); }
  return problems;
}

export const sequenceDocValid = (doc: unknown): doc is SequenceDocument => sequenceDocProblems(doc).length === 0;

export async function fetchSequenceDoc(dataset: unknown, options: { signal?: AbortSignal; captureIdentity?: boolean; surface?: 'builder' } = {}) {
  const ds = String(dataset || '');
  const surface = options.surface === 'builder' ? '&surface=builder' : '';
  const { doc, failure, source } = await fetchApiOrStaticDoc({
    apiUrl: '/load-sequence?dataset=' + encodeURIComponent(ds) + surface,
    staticPath: ds ? 'variants/_sequence/' + encodeURIComponent(ds) + '.json' : null,
    apiLabel: 'load-sequence', staticLabel: 'sequence file', apiFallbackError: 'load-sequence failed',
    signal: options.signal, captureIdentity: options.captureIdentity, acceptStatic: Boolean, clearFailureOnStatic: true
  });
  if (isPackedSequenceDoc(doc)) {
    try {
      const unpacked = unpackSequenceDoc(doc);
      if (unpacked && typeof unpacked === 'object') copyJsonSourceHash(doc, unpacked);
      return { doc: unpacked, failure, staticFallback: source === 'static' };
    } catch (error) {
      return { doc: null, failure: errorMessage(error, 'invalid packaged sequence'), staticFallback: source === 'static' };
    }
  }
  return { doc, failure, staticFallback: source === 'static' };
}

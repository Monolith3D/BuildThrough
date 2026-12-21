import crypto from 'node:crypto';
import { unpackSequenceDoc } from '../core/sequence-pack.js';
import { sequenceDocProblems } from '../core/sequence-storage.js';
import { canonicalSequence, hydrateTimelineRuntime } from '../core/stage-timeline.js';
import type { TimelineSequence } from '../core/stage-timeline.js';
import { cartStationResolverFromManifest, setCartStationResolver, setCartMatrixSource } from '../core/carts.js';
import { configureSceneFromSequence, configureSceneDocValid } from '../core/configure-document.js';
import type { ConfigureSceneDocument } from '../core/configure-document.js';

const hash = (value: string): string => crypto.createHash('sha256').update(value, 'utf8').digest('hex');
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export interface ConfigureSceneResponse {
  ok: true;
  doc?: ConfigureSceneDocument;
}

export function buildConfigureScene(request: unknown): ConfigureSceneResponse {
  if (!object(request) || !['project', 'verify'].includes(request.operation as string)) throw new Error('unknown Configure operation');
  const {dataset, sequenceDataset = dataset, sources} = request;
  if (typeof dataset !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(dataset)) throw new Error('invalid Configure dataset');
  if (!object(sources) || !['sequence', 'matrix', 'manifest'].every(key => typeof sources[key] === 'string'))
    throw new Error('Configure requires exact sequence, matrix and manifest snapshots');
  const sourceHashes = Object.fromEntries(['sequence', 'matrix', 'manifest'].map(key => [key, hash(sources[key] as string)]));
  if (request.operation === 'verify') {
    const doc: unknown = JSON.parse(request.scene as string);
    if (!configureSceneDocValid(doc)) throw new Error('invalid Configure scene document');
    if (doc.dataset !== dataset) throw new Error('Configure dataset mismatch');
    for (const key of Object.keys(sourceHashes)) {
      if ((doc.sourceHashes as unknown as Record<string, string>)[key] !== sourceHashes[key]) throw new Error('Configure ' + key + ' dependency changed');
    }
    return {ok: true};
  }
  const document = unpackSequenceDoc(JSON.parse(sources.sequence as string));
  const matrix: unknown = JSON.parse(sources.matrix as string);
  const manifest: unknown = JSON.parse(sources.manifest as string);
  if (!object(document) || document.dataset !== undefined && document.dataset !== sequenceDataset)
    throw new Error('Configure sequence dataset mismatch');
  if (!Number.isInteger(document._rev) || (document._rev as number) < 0) throw new Error('Configure requires a sequence revision');
  if (matrix !== null && !object(matrix)) throw new Error('Configure matrix must be an object or null');
  if (!object(manifest)) throw new Error('Configure manifest must be an object');
  try {
    setCartMatrixSource(() => matrix);
    setCartStationResolver(cartStationResolverFromManifest(manifest));
    const problems = sequenceDocProblems(document);
    if (problems.length) throw new Error('Invalid Configure source: ' + problems.join('; '));
    const sequence = hydrateTimelineRuntime(canonicalSequence(document.seq as Partial<TimelineSequence>), {mode: 'reader'});
    return {ok: true, doc: configureSceneFromSequence(sequence, {dataset, revision: document._rev as number,
      sourceHashes: sourceHashes as unknown as Parameters<typeof configureSceneFromSequence>[1]['sourceHashes']})};
  } finally {
    setCartMatrixSource(null);
    setCartStationResolver(null);
  }
}

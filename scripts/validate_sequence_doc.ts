import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { TimelineSequence } from '../core/stage-timeline.js';
import { installCartStationsForDataset } from './cart_stations_node.ts';

const { sequenceDocProblems } = await import('../core/sequence-storage.js');
export { sequenceDocProblems };
const { narrationDuplicateStandsForFindings } = await import('../core/stands-for-lint.js');
const { carrierCandidateFindings } = await import('../core/carrier-lint.js');
const { emptyAtomCartFindings } = await import('../core/empty-atom-lint.js');

export function sequenceDocWarnings(doc: unknown): string[] {
  if (!(doc && typeof doc === 'object' && !Array.isArray(doc))) return [];
  const seq = (doc as Record<string, unknown>).seq;
  if (!(seq && typeof seq === 'object' && !Array.isArray(seq) && Array.isArray((seq as {steps?: unknown}).steps))) return [];
  const warnings: string[] = [];
  try {
    warnings.push(...narrationDuplicateStandsForFindings(seq as TimelineSequence)
      .map(finding => finding.stageId + ' / ' + finding.stepKey + ': ' + finding.message));
  } catch (error) {
    warnings.push('the stands-for lint could not run over this document: ' + errorText(error));
  }
  try {
    warnings.push(...carrierCandidateFindings(seq as TimelineSequence)
      .map(finding => 'cart ' + finding.cartId + ' at ' + finding.stepKey + ': ' + finding.message));
  } catch (error) {
    warnings.push('the carrier lint could not run over this document: ' + errorText(error));
  }
  try {
    warnings.push(...emptyAtomCartFindings(seq as TimelineSequence)
      .map(finding => 'cart ' + finding.cartId + ': ' + finding.message));
  } catch (error) {
    warnings.push('the empty-atom lint could not run over this document: ' + errorText(error));
  }
  return warnings;
}

export interface SequenceVerdict {
  ok: true;
  problems: string[];
  warnings?: string[];
}

export function verdict(doc: unknown): SequenceVerdict {
  const dataset = doc && typeof doc === 'object' && !Array.isArray(doc) ? (doc as Record<string, unknown>).dataset : '';
  installCartStationsForDataset(typeof dataset === 'string' ? dataset : '');
  const problems = sequenceDocProblems(doc);
  const warnings = sequenceDocWarnings(doc);
  return warnings.length ? {ok: true, problems, warnings} : {ok: true, problems};
}

function encode(value: unknown): string { return JSON.stringify(value); }

function errorText(error: unknown): string {
  const carrier = error as {message?: unknown} | null | undefined;
  return String((carrier && carrier.message) || error || 'sequence validation failed');
}

function main(args: string[]): void {
  const source = args.find(arg => !arg.startsWith('--'));
  if (!source) {
    process.stderr.write('usage: node scripts/validate_sequence_doc.ts <doc.json|->\n');
    process.exit(2);
  }
  let envelope: SequenceVerdict;
  try {
    envelope = verdict(JSON.parse(fs.readFileSync(source === '-' ? 0 : source, 'utf8')));
  } catch (error) {
    process.stdout.write(encode({ok: false, error: errorText(error)}) + '\n');
    process.exit(2);
  }
  process.stdout.write(encode(envelope) + '\n');
  process.exit(envelope.problems.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));

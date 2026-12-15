import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import type { TimelineSequence } from '../core/stage-timeline.js';
import { errorText } from '../server/errors.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { takeProjectsOption } from '../server/project_files.ts';
import { installCartStationsForDataset } from './cart_stations_node.ts';

const isMain = Boolean(process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url));
const builderRoot = resolve(import.meta.dirname, '..');
const graphTag = new URL(import.meta.url).searchParams.get('builderctx') ?? '';
if (!isMain) await ensureNodePluginsLoaded({ builderRoot, ...(graphTag ? { graphTag } : {}) });

const { sequenceDocProblems } = await import('../core/sequence-storage.js');
export { sequenceDocProblems };
const { narrationDuplicateStandsForFindings } = await import('../core/stands-for-lint.js');
const { carrierCandidateFindings } = await import('../core/carrier-lint.js');
const { emptyAtomCartFindings } = await import('../core/empty-atom-lint.js');

function runLint<T>(warnings: string[], label: string, run: () => T[], format: (finding: T) => string): void {
  try { warnings.push(...run().map(format)); }
  catch (error) {
    warnings.push(`the ${label} lint could not run over this document: ${errorText(error) || 'sequence validation failed'}`);
  }
}

export function sequenceDocWarnings(doc: unknown): string[] {
  if (!(doc && typeof doc === 'object' && !Array.isArray(doc))) return [];
  const seq = (doc as Record<string, unknown>).seq;
  if (!(seq && typeof seq === 'object' && !Array.isArray(seq) && Array.isArray((seq as { steps?: unknown }).steps))) return [];
  const warnings: string[] = [], timeline = seq as TimelineSequence;
  runLint(warnings, 'stands-for', () => narrationDuplicateStandsForFindings(timeline), f => `${f.stageId} / ${f.stepKey}: ${f.message}`);
  runLint(warnings, 'carrier', () => carrierCandidateFindings(timeline), f => `cart ${f.cartId} at ${f.stepKey}: ${f.message}`);
  runLint(warnings, 'empty-atom', () => emptyAtomCartFindings(timeline), f => `cart ${f.cartId}: ${f.message}`);
  return warnings;
}

export interface SequenceVerdict { ok: true; problems: string[]; warnings?: string[] }

export function verdict(doc: unknown): SequenceVerdict {
  const dataset = doc && typeof doc === 'object' && !Array.isArray(doc) ? (doc as Record<string, unknown>).dataset : '';
  installCartStationsForDataset(typeof dataset === 'string' ? dataset : '');
  const problems = sequenceDocProblems(doc), warnings = sequenceDocWarnings(doc);
  return warnings.length ? { ok: true, problems, warnings } : { ok: true, problems };
}

async function main(args: string[]): Promise<void> {
  const rest = takePluginsOption(takeProjectsOption(args));
  const source = rest.find(a => !a.startsWith('--'));
  if (!source) {
    process.stderr.write('usage: node scripts/validate_sequence_doc.ts [--projects <folder>...] [--plugins <folder>...] <doc.json|->\n');
    process.exit(2);
  }
  await ensureNodePluginsLoaded({ builderRoot });
  let envelope: SequenceVerdict;
  try { envelope = verdict(JSON.parse(fs.readFileSync(source === '-' ? 0 : source, 'utf8'))); }
  catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: errorText(error) || 'sequence validation failed' }) + '\n');
    process.exit(2);
  }
  process.stdout.write(JSON.stringify(envelope) + '\n');
  process.exit(envelope.problems.length ? 1 : 0);
}

if (isMain) await main(process.argv.slice(2));

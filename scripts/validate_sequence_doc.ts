import fs from 'node:fs';
import path from 'node:path';
import type { BuildMatrix } from '../core/build-lanes.js';
import { safeDatasetFile } from '../server/dataset_documents.ts';
import { errorText } from '../server/errors.ts';
import { isObject } from '../server/json_value.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { takeProjectsOption } from '../server/project_files.ts';
import { sequenceDocProblems } from '../server/sequence/validate.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

async function main(args: string[]): Promise<number> {
  const source = takePluginsOption(takeProjectsOption(args)).find(arg => !arg.startsWith('--'));
  if (!source) {
    process.stderr.write('usage: node scripts/validate_sequence_doc.ts [--projects <folder>...] [--plugins <folder>...] <doc.json|->\n');
    return 2;
  }
  const answer = (envelope: unknown): void => { process.stdout.write(JSON.stringify(envelope) + '\n'); };
  await ensureNodePluginsLoaded({ builderRoot: ROOT });
  try {
    const doc: unknown = JSON.parse(fs.readFileSync(source === '-' ? 0 : source, 'utf8')), dataset = isObject(doc) && typeof doc.dataset === 'string' ? doc.dataset : '';
    const own = (kind: 'manifest' | 'decisionTree'): unknown => { const file = safeDatasetFile(ROOT, dataset, kind, { declaredOnly: true }); return file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; };
    const problems = sequenceDocProblems(doc, own('manifest'), own('decisionTree') as BuildMatrix | null);
    answer({ ok: true, problems });
    return problems.length ? 1 : 0;
  } catch (error) {
    answer({ ok: false, error: errorText(error) || 'sequence validation failed' });
    return 2;
  }
}

process.exitCode = await main(process.argv.slice(2));

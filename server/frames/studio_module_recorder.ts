import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const manifestPath = String(process.env.STUDIO_AUTHORING_MODULE_MANIFEST || '');
const recorded = new Set<string>();

function record(url: string, source: unknown): void {
  if (!manifestPath || !url.startsWith('file:')) return;
  const file = fileURLToPath(url);
  if (recorded.has(file)) return;
  recorded.add(file);
  const bytes = source === null || source === undefined ? fs.readFileSync(file)
    : typeof source === 'string' ? Buffer.from(source, 'utf8') : Buffer.from(source as Uint8Array);
  const sha256 = crypto.createHash('sha256').update(bytes).digest('hex');
  fs.appendFileSync(manifestPath, JSON.stringify({ path: file, sha256 }) + '\n', 'utf8');
}

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    record(url, result.source);
    return result;
  },
});

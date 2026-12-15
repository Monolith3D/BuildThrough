import crypto from 'node:crypto';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const manifestPath = String(process.env.STUDIO_AUTHORING_MODULE_MANIFEST || '');
const recorded = new Set<string>();
registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (manifestPath && url.startsWith('file:')) {
      const file = fileURLToPath(url);
      if (!recorded.has(file)) {
        recorded.add(file);
        const bytes = result.source == null ? fs.readFileSync(file) : typeof result.source === 'string' ? Buffer.from(result.source, 'utf8') : Buffer.from(result.source as Uint8Array);
        fs.appendFileSync(manifestPath, JSON.stringify({ path: file, sha256: crypto.createHash('sha256').update(bytes).digest('hex') }) + '\n', 'utf8');
      }
    }
    return result;
  },
});

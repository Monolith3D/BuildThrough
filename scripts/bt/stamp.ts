import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(import.meta.dirname, '..', '..');
const SKIPPED = new Set(['node_modules', '.git', 'dist', 'tests', '.tmp']);
const ENGINE = ['assets', 'bin', 'builder', 'core', 'docs', 'pipeline', 'scripts', 'server', 'types'];
const ENGINE_FILE = /(?<!\.test|\.support)\.(ts|js|mjs|py|css|html|json|md)$/;

export function stampsOf(folder: string, wanted: RegExp = /(?:)/): Map<string, string> {
  const found = new Map<string, string>(), walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) walk(file); continue; }
      const stat = wanted.test(entry.name) ? fs.statSync(file, { throwIfNoEntry: false }) : undefined;
      if (stat) found.set(file, `${stat.mtimeMs}:${stat.size}:${stat.ino}`);
    }
  };
  if (fs.existsSync(folder)) walk(folder);
  return found;
}
export const digest = (stamps: Iterable<readonly [string, string]>): string => crypto.createHash('sha256').update(JSON.stringify([...stamps].sort(([a], [b]) => a < b ? -1 : 1))).digest('hex').slice(0, 12);
export const engineStamp = (plugins: readonly string[] = []): string => digest([...ENGINE.map(dir => path.join(ROOT, dir)), ...plugins].flatMap(dir => [...stampsOf(dir, ENGINE_FILE)]));

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const THREE_PACKAGE_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.resolve('three'))));

export const THREE_URL_PREFIX = 'vendor/three/';

export const THREE_SERVED: Readonly<Record<string, string>> = {
  [THREE_URL_PREFIX + 'three.module.js']: path.join(THREE_PACKAGE_DIR, 'build', 'three.module.js'),
  [THREE_URL_PREFIX + 'three.core.js']: path.join(THREE_PACKAGE_DIR, 'build', 'three.core.js'),
  [THREE_URL_PREFIX + 'addons/']: path.join(THREE_PACKAGE_DIR, 'examples', 'jsm'),
  [THREE_URL_PREFIX + 'LICENSE.txt']: path.join(THREE_PACKAGE_DIR, 'LICENSE'),
};

export function threePackageFile(served: string): string | null {
  for (const [name, file] of Object.entries(THREE_SERVED)) {
    if (!name.endsWith('/')) {
      if (served === name) return file;
      continue;
    }
    if (!served.startsWith(name)) continue;
    const parts = served.slice(name.length).split('/');
    if (parts.some(part => part === '' || part === '.' || part === '..')) return null;
    return path.join(file, ...parts);
  }
  return null;
}

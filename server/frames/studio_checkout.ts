import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUILDER_ROOT = path.resolve(import.meta.dirname, '../..');
export function commandLineBuilderRoot(argv: readonly string[] = process.argv.slice(2)): string {
  for (const flag of ['--builder-root', '--builder']) for (const [index, value] of argv.entries()) {
    const next = argv[index + 1];
    if (value === flag && next) return path.resolve(next);
    if (value.startsWith(flag + '=') && value.length > flag.length + 1) return path.resolve(value.slice(flag.length + 1));
  }
  return process.env.MONOLITH_STUDIO_ROOT ? path.resolve(process.env.MONOLITH_STUDIO_ROOT) : BUILDER_ROOT;
}
export function builderImport<T = Record<string, unknown>>(relative: string, root = commandLineBuilderRoot()): Promise<T> {
  return import(pathToFileURL(path.join(root, relative)).href) as Promise<T>;
}
export function builderThreeUrl(root: string, file = 'build/three.module.js'): string {
  return pathToFileURL(fs.realpathSync(path.join(root, 'node_modules', 'three', ...file.split('/')))).href;
}
export function useBuilderEnv(root: string = BUILDER_ROOT): void {
  process.env.MONOLITH_STUDIO_ROOT = path.resolve(root);
}

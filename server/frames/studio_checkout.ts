import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface CoreModules {
  'belt-driver/index.ts': typeof import('../../core/belt-driver/index.ts');
  'build-lanes.ts': typeof import('../../core/build-lanes.ts');
  'build-resolve.ts': typeof import('../../core/build-resolve.ts');
  'callout-name.ts': typeof import('../../core/callout-name.ts');
  'camera-fit.ts': typeof import('../../core/camera-fit.ts');
  'constants.ts': typeof import('../../core/constants.ts');
  'consumer-fit.ts': typeof import('../../core/consumer-fit.ts');
  'copies.ts': typeof import('../../core/copies.ts');
  'generated-members.ts': typeof import('../../core/generated-members.ts');
  'guide.ts': typeof import('../../core/guide.ts');
  'guide-lists.ts': typeof import('../../core/guide-lists.ts');
  'in-build.ts': typeof import('../../core/in-build.ts');
  'loader.ts': typeof import('../../core/loader.ts');
  'matrix-selection-domain.ts': typeof import('../../core/matrix-selection-domain.ts');
  'meshlib.ts': typeof import('../../core/meshlib.ts');
  'open-guide.ts': typeof import('../../core/open-guide.ts');
  'orient-apply.ts': typeof import('../../core/orient-apply.ts');
  'page-player.ts': typeof import('../../core/page-player.ts');
  'phase-surfaces.ts': typeof import('../../core/phase-surfaces.ts');
  'placement.ts': typeof import('../../core/placement.ts');
  'project-plugins.ts': typeof import('../../core/project-plugins.ts');
  'reference-frame.ts': typeof import('../../core/reference-frame.ts');
  'scene-asset-runtime.ts': typeof import('../../core/scene-asset-runtime.ts');
  'smart-objects.ts': typeof import('../../core/smart-objects.ts');
  'state-configuration.ts': typeof import('../../core/state-configuration.ts');
  'state-cursor.ts': typeof import('../../core/state-cursor.ts');
  'state-guide.ts': typeof import('../../core/state-guide.ts');
  'state-matrix.ts': typeof import('../../core/state-matrix.ts');
  'state-model.ts': typeof import('../../core/state-model.ts');
  'state-player.ts': typeof import('../../core/state-player.ts');
  'state-surfaces.ts': typeof import('../../core/state-surfaces.ts');
  'state.ts': typeof import('../../core/state.ts');
  'util.ts': typeof import('../../core/util.ts');
}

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
export function loadCore<const K extends readonly (keyof CoreModules)[]>(root: string, names: K): Promise<{ [I in keyof K]: CoreModules[K[I] & keyof CoreModules] }> {
  const base = pathToFileURL(path.join(root, 'core') + path.sep);
  return Promise.all(names.map(name => import(new URL(name, base).href))) as Promise<{ [I in keyof K]: CoreModules[K[I] & keyof CoreModules] }>;
}
export function builderThreeUrl(root: string, file = 'build/three.module.js'): string {
  return pathToFileURL(fs.realpathSync(path.join(root, 'node_modules', 'three', ...file.split('/')))).href;
}
export function useBuilderEnv(root: string = BUILDER_ROOT): void {
  process.env.MONOLITH_STUDIO_ROOT = path.resolve(root);
}

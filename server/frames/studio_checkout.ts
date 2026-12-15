import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export interface CoreModules {
  'belt-driver/index.js': typeof import('../../core/belt-driver/index.ts');
  'belt-driver/xy_belt_model.js': Record<string, unknown>;
  'belt-driver/z_belt_model.js': Record<string, unknown>;
  'build-lanes.js': typeof import('../../core/build-lanes.ts');
  'build-resolve.js': typeof import('../../core/build-resolve.ts');
  'callout-name.js': typeof import('../../core/callout-name.ts');
  'camera-fit.js': typeof import('../../core/camera-fit.ts');
  'carts.js': typeof import('../../core/carts.ts');
  'constants.js': typeof import('../../core/constants.ts');
  'consumer-fit.js': typeof import('../../core/consumer-fit.ts');
  'consumer-player.js': typeof import('../../core/consumer-player.ts');
  'frame-context-driver.js': Record<string, unknown>;
  'frame-model.js': typeof import('../../core/frame-model.ts');
  'frame-scene.js': typeof import('../../core/frame-scene.ts');
  'generated-members.js': typeof import('../../core/generated-members.ts');
  'loader.js': typeof import('../../core/loader.ts');
  'matrix-selection-domain.js': typeof import('../../core/matrix-selection-domain.ts');
  'meshlib.js': typeof import('../../core/meshlib.ts');
  'narration-duplicates.js': typeof import('../../core/narration-duplicates.ts');
  'orient-apply.js': typeof import('../../core/orient-apply.ts');
  'phase-surfaces.js': typeof import('../../core/phase-surfaces.ts');
  'placement.js': typeof import('../../core/placement.ts');
  'playback-plan.js': typeof import('../../core/playback-plan.ts');
  'playback-units.js': typeof import('../../core/playback-units.ts');
  'reference-frame.js': typeof import('../../core/reference-frame.ts');
  'scene-asset-runtime.js': typeof import('../../core/scene-asset-runtime.ts');
  'scoped-operations.js': typeof import('../../core/scoped-operations.ts');
  'sequence.js': typeof import('../../core/sequence.ts');
  'smart-objects.js': typeof import('../../core/smart-objects.ts');
  'stage-timeline.js': typeof import('../../core/stage-timeline.ts');
  'state-configuration.js': typeof import('../../core/state-configuration.ts');
  'state-cursor.js': typeof import('../../core/state-cursor.ts');
  'state-matrix.js': typeof import('../../core/state-matrix.ts');
  'state-model.js': typeof import('../../core/state-model.ts');
  'state-player.js': typeof import('../../core/state-player.ts');
  'state-sequence.js': typeof import('../../core/state-sequence.ts');
  'state-surfaces.js': typeof import('../../core/state-surfaces.ts');
  'state.js': typeof import('../../core/state.ts');
  'step-chain.js': typeof import('../../core/step-chain.ts');
  'util.js': typeof import('../../core/util.ts');
  'view-link.js': typeof import('../../core/view-link.ts');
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

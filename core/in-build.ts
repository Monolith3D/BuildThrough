import { isLeftOut } from './build-projects.js';
import { sceneOf } from './scene-assets.js';
import type { BuildSpec } from './build-resolve.js';
import type { BuilderRegistryEntry } from './state.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';

export const partsOf = (registry: ReadonlyMap<string, BuilderRegistryEntry>, has: (key: string) => boolean) => (key: string): boolean => (!key.startsWith('occ|') || registry.has(key) || !!sceneOf(key)) && has(key);
export const buildHas = (build: Pick<BuildSpec, 'out'> | null, key: string): boolean => !build || !isLeftOut(build.out, key);
export const inBuild = (key: string): boolean => MODEL_STATE.registry.get(key)?.smartObject ? GUIDE_STATE.OPEN?.holds(key) === true : buildHas(MODEL_STATE.BUILD, key);

import { isLeftOut } from './build-projects.ts';
import { sceneOf } from './scene-assets.ts';
import type { BuildSpec } from './build-resolve.ts';
import type { BuilderRegistryEntry } from './state.ts';
import { GUIDE_STATE } from './state-guide.ts';
import { MODEL_STATE } from './state-model.ts';

export const partsOf = (registry: ReadonlyMap<string, BuilderRegistryEntry>, has: (key: string) => boolean) => (key: string): boolean => (!key.startsWith('occ|') || registry.has(key) || !!sceneOf(key)) && has(key);
export const buildHas = (build: Pick<BuildSpec, 'out'> | null, key: string): boolean => !build || !isLeftOut(build.out, key);
export const inBuild = (key: string): boolean => MODEL_STATE.registry.get(key)?.smartObject ? GUIDE_STATE.OPEN?.holds(key) === true : buildHas(MODEL_STATE.BUILD, key);

import { isLeftOut } from './build-projects.js';
import type { BuildSpec } from './build-resolve.js';
import type { BuilderRegistryEntry } from './state.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';

export const partsOf = (registry: ReadonlyMap<string, BuilderRegistryEntry>, has: (key: string, entry: BuilderRegistryEntry | undefined) => boolean) => (key: string): boolean => (!key.startsWith('occ|') || registry.has(key)) && has(key, registry.get(key));
export const buildHas = (build: Pick<BuildSpec, 'out'> | null, key: string): boolean => !build || !isLeftOut(build.out, key, MODEL_STATE.registry.get(key));
export const inBuild = (key: string): boolean => MODEL_STATE.registry.get(key)?.smartObject ? GUIDE_STATE.OPEN?.holds(key) === true : buildHas(MODEL_STATE.BUILD, key);

let listed: { of: readonly unknown[]; parts: [string, BuilderRegistryEntry][] } | null = null;
export function partsInBuild(): readonly [string, BuilderRegistryEntry][] {
  const { registry, BUILD: build } = MODEL_STATE, of = [registry, registry.size, build, GUIDE_STATE.OPEN];
  if (!listed || !of.every((value, i) => value === listed?.of[i])) listed = { of, parts: [...registry].filter(([key]) => inBuild(key)) };
  return listed.parts;
}

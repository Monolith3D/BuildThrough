import type { BuildSpec } from './build-resolve.js';
import type { BuilderRegistryEntry } from './state.js';
import { GUIDE_STATE } from './state-guide.js';
import { MODEL_STATE } from './state-model.js';

export function buildHas(build: Pick<BuildSpec, 'keep' | 'exclude'> | null, key: string): boolean {
  if (!build) return true;
  if (build.exclude) return !build.exclude.has(key);
  return !build.keep || !!MODEL_STATE.registry.get(key)?.narrationOnly || build.keep.has(key);
}
export const inBuild = (key: string): boolean => MODEL_STATE.registry.get(key)?.smartObject ? GUIDE_STATE.OPEN?.holds(key) === true : buildHas(MODEL_STATE.BUILD, key);

let listed: { of: readonly unknown[]; parts: [string, BuilderRegistryEntry][] } | null = null;
export function partsInBuild(): readonly [string, BuilderRegistryEntry][] {
  const { registry, BUILD: build } = MODEL_STATE, of = [registry, registry.size, build, GUIDE_STATE.OPEN];
  if (!listed || !of.every((value, i) => value === listed?.of[i])) listed = { of, parts: [...registry].filter(([key]) => inBuild(key)) };
  return listed.parts;
}

export function applyBuildVisibility(): void {
  MODEL_STATE.registry?.forEach((entry, key) => {
    const visible = !entry.narrationOnly && inBuild(key);
    for (const mesh of entry.meshes) mesh.visible = visible;
  });
}

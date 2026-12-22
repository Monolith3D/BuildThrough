import type { BuildSpec } from './build-resolve.js';
import type { BuilderRegistryEntry } from './state.js';
import { MODEL_STATE } from './state-model.js';

export function inBuild(key: string, build: Pick<BuildSpec, 'keep' | 'exclude'> | null = MODEL_STATE.BUILD): boolean {
  if (!build) return true;
  if (build.exclude) return !build.exclude.has(key);
  return !build.keep || !!MODEL_STATE.registry.get(key)?.narrationOnly || build.keep.has(key);
}

let listed: { registry: unknown; size: number; build: unknown; parts: [string, BuilderRegistryEntry][] } | null = null;
export function partsInBuild(): readonly [string, BuilderRegistryEntry][] {
  const { registry, BUILD: build } = MODEL_STATE;
  if (listed?.registry !== registry || listed.size !== registry.size || listed.build !== build) listed = { registry, size: registry.size, build, parts: [...registry].filter(([key]) => inBuild(key)) };
  return listed.parts;
}

export function applyBuildVisibility(): void {
  MODEL_STATE.registry?.forEach((entry, key) => {
    const visible = !entry.narrationOnly && inBuild(key);
    for (const mesh of entry.meshes) mesh.visible = visible;
  });
}

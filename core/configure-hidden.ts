import { matrixTabs } from './build-lanes.js';
import { pairKeeps, type Build, type BuildProject } from './build-projects.js';
import { BuildGuide, type Guide } from './guide.js';
import { publishedParts } from './guide-load.js';
import { matrixExclusion } from './matrix-selection-domain.js';
import type { BuilderRegistryEntry } from './state.js';
import { occurrenceRegistryKey } from './util.js';

export interface ConfigureHidden { outOfBuild: Set<string>; hidden: Set<string> }

export function configureHides({ guide, registry }: { guide: Guide | null | undefined; registry: ReadonlyMap<string, BuilderRegistryEntry> }, tab = ''): (key: string) => boolean {
  const entries = guide?.hidden.filter(({ tabs }) => !tabs || tabs.includes(tab)) ?? [], hidden = new Set(guide && entries.flatMap(({ of }) => publishedParts(guide, of))), groups = new Set<string | undefined>(entries.map(({ group }) => group));
  return key => hidden.has(key) || groups.has(registry.get(key)?.generatedGroup);
}

export function hiddenParts(build: Build, project: BuildProject, parts: readonly { occId?: string; path?: string }[]): ConfigureHidden {
  const { id, matrix, config, guide } = project, keeps = pairKeeps(build, id), { excludedOccurrenceIds: excluded } = matrixExclusion(matrix, config), tabs = matrixTabs(matrix), hides = configureHides(project, tabs.length > 1 ? String(tabs.at(-1)?.id || '') : ''), outOfBuild = new Set<string>(), hidden = new Set<string>();
  const judge = (name: string, key: string, out: boolean) => {
    if (out) outOfBuild.add(name);
    if (out || hides(key)) hidden.add(name);
  };
  for (const part of parts) if (part.occId) judge(part.occId, occurrenceRegistryKey(part.occId), !keeps(part.occId, part) || excluded.has(part.occId));
  if (guide) {
    const open = new BuildGuide(guide, { config, has: () => true });
    for (const { key } of guide.drawn) judge(key, key, !open.holds(key));
  }
  return { outOfBuild, hidden };
}

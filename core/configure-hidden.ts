import { matrixTabs } from './build-lanes.js';
import { isLeftOut, leftOut, type Build, type BuildProject } from './build-projects.js';
import { BuildGuide, type Guide } from './guide.js';
import { publishedParts } from './guide-lists.js';
import type { BuilderRegistryEntry } from './state.js';
import { occurrenceRegistryKey } from './util.js';

export interface ConfigureHidden { outOfBuild: Set<string>; hidden: Set<string> }

export function configureHides({ guide, registry }: { guide: Guide | null | undefined; registry: ReadonlyMap<string, BuilderRegistryEntry> }, tab = ''): (key: string) => boolean {
  const entries = guide?.hidden.filter(({ tabs }) => !tabs || tabs.includes(tab)) ?? [], hidden = new Set(guide && entries.flatMap(({ of }) => publishedParts(guide, of))), groups = new Set<string | undefined>(entries.map(({ group }) => group));
  return key => hidden.has(key) || groups.has(registry.get(key)?.generatedGroup);
}

export function hiddenParts(build: Build, project: BuildProject, parts: readonly { occId?: string }[]): ConfigureHidden {
  const { matrix, config, guide } = project, left = leftOut(build, project), tabs = matrixTabs(matrix), hides = configureHides(project, tabs.length > 1 ? String(tabs.at(-1)?.id || '') : ''), outOfBuild = new Set<string>(), hidden = new Set<string>();
  const judge = (name: string, key: string, out: boolean) => {
    if (out) outOfBuild.add(name);
    if (out || hides(key)) hidden.add(name);
  };
  for (const part of parts) if (part.occId) { const key = occurrenceRegistryKey(part.occId); judge(part.occId, key, left.has(key)); }
  if (guide) {
    const open = new BuildGuide(guide, { config, has: key => !isLeftOut(left, key) });
    for (const { key } of guide.drawn) judge(key, key, !open.holds(key));
  }
  return { outOfBuild, hidden };
}

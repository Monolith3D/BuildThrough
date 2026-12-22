import { buildSpecFromMatrix } from './build-resolve.js';
import { BuildGuide, type Guide } from './guide.js';
import { publishedParts } from './guide-load.js';
import { buildHas } from './in-build.js';
import { MODEL_STATE } from './state-model.js';
import type { BuilderRegistryEntry } from './state.js';
import { occurrenceRegistryKey } from './util.js';
import type { MatrixConfig } from './matrix-selection.js';

export interface ConfigureHidden { outOfBuild: Set<string>; hidden: Set<string> }

export function configureHides({ guide, registry }: { guide: Guide | null | undefined; registry: ReadonlyMap<string, BuilderRegistryEntry> }, tab = ''): (key: string) => boolean {
  const entries = guide?.hidden.filter(({ tabs }) => !tabs || tabs.includes(tab)) ?? [], hidden = new Set(guide && entries.flatMap(({ of }) => publishedParts(guide, of))), groups = new Set<string | undefined>(entries.map(({ group }) => group));
  return key => hidden.has(key) || groups.has(registry.get(key)?.generatedGroup);
}

export const wholeBuildTab = (tabs: readonly { id: string }[] | null | undefined): string => tabs && tabs.length > 1 ? String(tabs[tabs.length - 1]?.id || '') : '';

export function configureHiddenOccurrences(config: MatrixConfig, guide: Guide | null | undefined, tab: string, occurrenceIds: Iterable<string>): ConfigureHidden {
  const build = buildSpecFromMatrix(config), hides = configureHides({ guide, registry: MODEL_STATE.registry }, tab), outOfBuild = new Set<string>(), hidden = new Set<string>();
  const judge = (name: string, key: string, out: boolean) => {
    if (out) outOfBuild.add(name);
    if (out || hides(key)) hidden.add(name);
  };
  for (const id of occurrenceIds) judge(id, occurrenceRegistryKey(id), !buildHas(build, occurrenceRegistryKey(id)));
  if (guide) {
    const open = new BuildGuide(guide, { config: build?.config ?? {}, has: key => buildHas(build, key) });
    for (const { key } of guide.drawn) judge(key, key, !!build && !open.holds(key));
  }
  return { outOfBuild, hidden };
}

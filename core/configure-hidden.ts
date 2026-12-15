import { buildSpecFromMatrix } from './build-resolve.js';
import { inBuildFor } from './sequence.js';
import { occurrenceRegistryKey } from './util.js';
import type { MatrixConfig } from './matrix-selection.js';

export interface ConfigureHideGroup {
  id: string;
  parent?: string | null;
  members?: readonly string[];
  cfgExclude?: boolean;
  cfgExcludeTabs?: readonly string[]
}
export interface ConfigureHideSequence {
  groups?: readonly ConfigureHideGroup[];
  roleGroup?: Readonly<Record<string, string | null | undefined>>
}
export interface ConfigureHidden { outOfBuild: Set<string>; hidden: Set<string> }

export function configureHiddenGroups(sequence: ConfigureHideSequence | null | undefined, tab = ''): Set<string> {
  const groups = new Map((sequence?.groups || []).filter(group => group?.id).map(group => [group.id, group]));
  const hidden = new Set<string>();
  for (const group of groups.values()) {
    const seen = new Set<string>();
    for (let current: ConfigureHideGroup | undefined = group; current && !seen.has(current.id); current = current.parent ? groups.get(current.parent) : undefined) {
      if (current.cfgExclude || (tab && current.cfgExcludeTabs?.includes(tab))) {
        hidden.add(group.id);
        break;
      }
      seen.add(current.id);
    }
  }
  return hidden;
}

function sequenceMemberGroups(sequence: ConfigureHideSequence | null | undefined): (key: string) => readonly string[] {
  const index = new Map<string, string[]>();
  for (const group of sequence?.groups || []) for (const member of group?.members || []) {
    let list = index.get(member);
    if (!list) index.set(member, list = []);
    list.push(group.id);
  }
  return key => index.get(key) || [];
}

export function configureGroupHides(sequence: ConfigureHideSequence | null | undefined, tab = '',
  groupsOf: (key: string) => readonly string[] = sequenceMemberGroups(sequence)): (key: string) => boolean {
  const hidden = configureHiddenGroups(sequence, tab);
  if (!hidden.size) return () => false;
  const roleGroup = sequence?.roleGroup || {};
  return key => Boolean(roleGroup[key] && hidden.has(roleGroup[key])) || groupsOf(key).some(id => hidden.has(id));
}

export const wholeBuildTab = (tabs: readonly { id: string }[] | null | undefined): string => tabs && tabs.length > 1 ? String(tabs[tabs.length - 1]?.id || '') : '';

export function configureHiddenOccurrences(config: MatrixConfig, sequence: ConfigureHideSequence | null | undefined, tab: string, occurrenceIds: Iterable<string>): ConfigureHidden {
  const build = buildSpecFromMatrix(config), hides = configureGroupHides(sequence, tab);
  const outOfBuild = new Set<string>(), hidden = new Set<string>();
  const judge = (name: string, key: string) => {
    const out = !inBuildFor(key, build);
    if (out) outOfBuild.add(name);
    if (out || hides(key)) hidden.add(name);
  };
  for (const id of occurrenceIds) judge(id, occurrenceRegistryKey(id));
  const others = new Set<string>(Object.keys(sequence?.roleGroup || {}));
  for (const group of sequence?.groups || []) for (const member of group?.members || []) others.add(member);
  for (const key of others) if (!key.startsWith('occ|')) judge(key, key);
  return { outOfBuild, hidden };
}

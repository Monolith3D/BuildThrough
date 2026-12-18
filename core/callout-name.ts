import { MODEL_STATE } from './state-model.js';
import { SEQUENCE_STATE } from './state-sequence.js';
import { at } from './checked.js';
import { calloutPartName, tablePartName } from './part-names.js';
import { partTypeName } from './util.js';
import { ancestorsOf } from './instance.js';
import { stepSetUnitName } from './playback-units.js';
import { cartAtomsAt, cartCreatedAt, cartIndex } from './carts.js';
import { inBuild } from './sequence.js';
import { groupMemberIndex, isNarrationDuplicateTarget, smartObjectTargets } from './stage-timeline.js';
import type { TimelineGroup, TimelineSequence } from './stage-timeline.js';
import type { BuilderRegistryEntry } from './state.js';

const usefulGroupName = (group: TimelineGroup | undefined) => {
  const name = String(group?.name || '').replace(/\s+/g, ' ').trim();
  return /^group\s+\d+$/i.test(name) ? '' : name;
};

export function functionalGroupLabel(keys: Iterable<string>, groups: TimelineGroup[], ancestorsFor: (key: string) => Iterable<string>): string {
  const unique = [...new Set([...keys].map(key => at(String(key).split('#'), 0)).filter(Boolean))];
  if (!unique.length) return '';
  const byId = new Map(groups.map(group => [group.id, group]));
  const chains = unique.map(key => [...ancestorsFor(key)].filter(groupId => byId.has(groupId)));
  if (chains.some(chain => !chain.length)) return '';
  const shared = at(chains, 0).find(groupId => chains.every(chain => chain.includes(groupId)) && !!usefulGroupName(byId.get(groupId)));
  return shared ? usefulGroupName(byId.get(shared)) : '';
}

export function manualNameForComp(comp: string): string {
  const base = String(comp || '').replace(/__.*$/, '').trim();
  return tablePartName(base) || calloutPartName(base) || base.replace(/\s*\([^)]*\)/g, '').replace(/^_+/, '').replace(/_/g, ' ').replace(/\b(M\d+x\d+(?:\.\d+)?)mm\b/g, '$1').replace(/\s+/g, ' ').trim();
}

export function manualPartName(key: string): string {
  const entry = MODEL_STATE.registry.get(key), sources = entry?.narrationSourceKeys || [];
  if (entry && sources.length) {
    const copied = [...new Set(sources.filter(source => source !== key).map(manualPartName).filter(Boolean))];
    return copied.length === 1 ? at(copied, 0) : copiedUnitName(entry, sources);
  }
  const comp = entry?.sceneAsset ? String(entry.name || '') : (entry?.comp ? String(entry.comp) : '');
  return manualNameForComp(comp || String(partTypeName(key) || entry?.name || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim());
}

function copiedUnitName(entry: BuilderRegistryEntry, sources: readonly string[]): string {
  const seq = SEQUENCE_STATE.SEQ, stage = seq?.stageTimelines?.[String(entry.narrationStageId)];
  const pattern = stage?.narrationDuplicates?.find(item => item.id === entry.narrationPatternId), standsFor = pattern?.standsFor || [];
  if (seq && standsFor.length) {
    const want = new Set(standsFor);
    const members = groupMemberIndex(seq);
    const labels = new Set<string>();
    cartIndex(seq).forEach(cart => {
      const created = cartCreatedAt(seq, cart.id);
      if (!created || !cart.label) return;
      const keys = new Set(cartAtomsAt(seq, cart.id, created).flatMap(atom => members.get(atom) || [atom]));
      if (keys.size === want.size && [...want].every(key => keys.has(key))) labels.add(String(cart.label));
    });
    if (labels.size === 1) return at([...labels], 0);
  }
  if (pattern?.sourceTarget === 'stage-built' && stage?.label) return String(stage.label);
  const real = (standsFor.length ? standsFor : sources).filter(inBuild);
  return real.length === 1 ? manualPartName(at(real, 0)) : real.length ? real.length + ' parts' : '';
}

export function calloutMultiplier(name: string, count: number): string {
  return count > 1 ? count + 'x ' + name : name;
}

export function builderCalloutName(seq: TimelineSequence | null | undefined, index: number, keys: string[], fallbackIndex?: number): string {
  if (!keys.length) return '';
  const grouped = seq ? (stepSetUnitName(seq, index, keys, manualPartName) ?? (fallbackIndex != null && fallbackIndex !== index ? stepSetUnitName(seq, fallbackIndex, keys, manualPartName) : null)) : null;
  if (grouped) return grouped;
  if (grouped === null) {
    const functional = functionalGroupLabel(keys, seq?.groups || [], ancestorsOf);
    if (functional) return functional;
  }
  const riders = smartObjectTargets(seq);
  const carried = keys.filter(key => !riders.has(key) && !isNarrationDuplicateTarget(key));
  const parts = carried.length ? carried : keys;
  const types = [...new Set(parts.map(manualPartName).filter(Boolean))];
  if (types.length === 1) return calloutMultiplier(at(types, 0), parts.length);
  if (!carried.length) return types.length <= 2 ? types.join(' + ') : types.slice(0, 2).join(' + ') + ' + ' + (types.length - 2) + ' more';
  return parts.length + ' parts';
}

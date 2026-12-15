import { cartAtomsAt, stepOrderIndex } from './carts.js';
import { groupMemberIndex, isNarrationDuplicateTarget, makeVisibilityExpander, segmentSetMembers, timelineBoundary, type NarrationDuplicatePattern, type TimelineSequence } from './stage-timeline.js';
import { at } from './checked.js';

interface StandsForFinding {
  code: 'duplicate-stands-for-missing';
  stageId: string;
  stepKey: string;
  patternId: string;
  copies: number;
  sourceCount: number;
  candidates: { cartId: string; label: string; stepKey: string; occurrences: string[] }[];
  message: string
}

const baseKey = (key: unknown) => at(String(key || '').split('#'), 0);

export function narrationDuplicateSourceOccurrences(seq: TimelineSequence | null | undefined, stageId: string, pattern: NarrationDuplicatePattern): string[] {
  const stage = seq?.stageTimelines?.[stageId];
  if (!seq || !stage) return [];
  const source = String(pattern.sourceTarget || '');
  if (source === 'stage-built') {
    let last = -1;
    (seq.steps || []).forEach((s, i) => { if (String(s.stageId || '') === stageId) last = i; });
    if (last < 0) return [];
    const expand = makeVisibilityExpander(seq), out = new Set<string>();
    for (const target of timelineBoundary(seq, last, 'finish').visible || []) {
      const key = baseKey(target);
      if (!key || isNarrationDuplicateTarget(key)) continue;
      const members = expand(target);
      (members.length ? members : [key]).forEach(m => {
        const id = baseKey(m);
        if (id && !isNarrationDuplicateTarget(id)) out.add(id);
      });
    }
    return [...out].sort();
  }
  if (source.startsWith('set|')) {
    const creation = (stage.segments || []).find(s => s?.stepKey === pattern.createdAtStepKey);
    return creation ? [...new Set((segmentSetMembers(creation, seq).get(source.slice(4)) || []).map(baseKey).filter(Boolean))].sort() : [];
  }
  const atoms = groupMemberIndex(seq);
  return atoms.has(source) ? [...new Set((atoms.get(source) || []).map(baseKey).filter(Boolean))].sort() : source.startsWith('occ|') ? [source] : [];
}

export function narrationDuplicateStandsForFindings(seq: TimelineSequence | null | undefined): StandsForFinding[] {
  const findings: StandsForFinding[] = [];
  if (!seq) return findings;
  const order = stepOrderIndex(seq);
  const carts = Array.isArray(seq.carts) ? seq.carts : [];
  const atoms = groupMemberIndex(seq);
  for (const stageId of seq.stageOrder || Object.keys(seq.stageTimelines || {})) {
    for (const pattern of seq.stageTimelines?.[stageId]?.narrationDuplicates || []) {
      if (Array.isArray(pattern.standsFor) && pattern.standsFor.length) continue;
      const sources = narrationDuplicateSourceOccurrences(seq, stageId, pattern);
      if (sources.length < 2) continue;
      const createdAt = order.get(pattern.createdAtStepKey) ?? Number.POSITIVE_INFINITY;
      const sourceSet = new Set(sources);
      const candidates = carts.flatMap(cart => {
        const id = String(cart?.id || '');
        const firstStep = String(cart?.history?.[0]?.step || '');
        if (!id || !firstStep || !((order.get(firstStep) ?? -1) > createdAt)) return [];
        const occurrences = [...new Set(cartAtomsAt(seq, id, firstStep).flatMap(a => (atoms.get(a) || [a]).map(m => String(m || '').split('#')[0]).filter((x): x is string => !!x)))].sort();
        return occurrences.length === sources.length && !occurrences.some(k => sourceSet.has(k)) ? [{ cartId: id, label: String(cart?.label || ''), stepKey: firstStep, occurrences }] : [];
      });
      findings.push({
        code: 'duplicate-stands-for-missing', stageId, stepKey: pattern.createdAtStepKey, patternId: pattern.id, copies: pattern.copies, sourceCount: sources.length, candidates,
        message: `narration duplicate ${pattern.id} teaches a twin the tracker cannot fold: without standsFor the twin's later install lists its ${sources.length} parts again instead of one sub-assembly row`
          + (candidates.length ? '; candidate carts: ' + candidates.map(e => `${e.label} (${e.cartId}, first at ${e.stepKey})`).join(', ') : '; no later cart of that size to offer - name the twin\'s occurrences from the manifest'),
      });
    }
  }
  return findings;
}

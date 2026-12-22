import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MatrixDocument } from '../../core/matrix-document.ts';
import { BuildGuide } from '../../core/guide.ts';
import { publishGuide } from '../../server/publish_guide.ts';
import type { TimelineSequence } from '../../server/sequence/stage-timeline.ts';

const still = { reveal: [], hide: [] };
const matrix = { version: 1, sections: [], axes: [{ id: 'side', label: 'Side', values: [{ code: 'L', label: 'Left' }, { code: 'R', label: 'Right' }] }], rows: [{ id: 'parts', name: 'Parts', section: '', cells: {}, occurrences: ['arm', 'base'] }] } as unknown as MatrixDocument;

test('the copies of a part that lies somewhere else in one build lie there in that build only', () => {
  const sequence = {
    timelineVersion: 1, stageOrder: ['a'], steps: [{ key: 's1', id: 's1', stageId: 'a', title: 'Arm' }], groups: [], roleGroup: {}, carts: [],
    stageTimelines: { a: {
      version: 1, id: 'a', label: 'A', initial: { visible: ['occ|arm', 'occ|base'], pose: { 'occ|arm#build:L': [0, 0, 30], 'occ|base': [5, 0, 0] }, rotation: {}, rotationPivot: {} },
      narrationDuplicates: [{ id: 'again', sourceTarget: 'occ|arm', createdAtStepKey: 's1', copies: 1, offset: [100, 0, 0], columns: 0, rowOffset: [0, 0, 0], slot: 1 }],
      segments: [{ kind: 'step', stepKey: 's1', durationMs: 500, visibility: still, focusEffective: [], behaviors: {}, bridgeBefore: { kind: 'bridge', durationMs: 0, visibility: still, tracks: [] }, tracks: [] }],
    } },
  } as unknown as TimelineSequence;
  const guide = publishGuide({ sequence, matrix }), [copy] = guide.copies;
  const lies = (side: string): (readonly number[])[] => { const at = new BuildGuide(guide, { config: { side }, has: () => true }).lays(copy?.lay); return ['occ|arm', 'occ|base'].map(part => at(part).at); };
  assert.deepEqual([lies('L'), lies('R')], [[[0, 0, 30], [0, 0, 0]], [[0, 0, 0], [0, 0, 0]]]);
});

// A step that puts a smart object in a state beside other participants (parts it moves in its step or its bridge,
// or parts it reveals) is admitted where those participants are: the state it sets admits nothing in a build without
// them. A step that only sets a state is admitted by what it sets (core/sequence.ts admissionInvolved).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import { hydrateTimelineRuntime, validateStageTimelineSequence } from './stage-timeline.js';
import type { TimelineSegment, TimelineSequence } from './stage-timeline.js';
import type { StepAdmissionInput } from './step-admission.js';
import type { ConfigureSceneDocument } from './configure-document.js';

const { stepAdmissionInput } = await import('./step-admission.js');
const { stepAffectsVariant, stepAdmissionAffectsVariant } = await import('./sequence.js');
const { setSequence } = await import('./state-sequence.js');
const { setModel } = await import('./state-model.js');
const { configureSceneDocValid, configureSceneFromSequence } = await import('./configure-document.js');

type Participant = 'state-only' | 'bridge-track' | 'reveal' | 'bridge-reveal' | 'face-highlight' | 'scoped-operation' | 'aliased-hold' | 'aliased-reveal' | 'grouped-reveal';
const idle = (stepKey: string): TimelineSegment => ({ kind: 'step', stepKey, durationMs: 500, bridgeBefore: { kind: 'bridge', durationMs: 0, visibility: { reveal: [], hide: [] }, tracks: [] }, visibility: { reveal: [], hide: [] }, tracks: [], behaviors: {}, focusEffective: [] });

/** Whether the step setting the belt is admitted in each build (0: no part p, 1: with it), every way the Builder reads it. */
function admitted(participant: Participant, first = false): { full: boolean; compact: boolean; configure: boolean }[] {
  const home = idle('home');
  const bridge = must(home.bridgeBefore, 'the bridge');
  if (participant === 'bridge-track') bridge.durationMs = 500;
  if (participant === 'bridge-track') bridge.tracks = [{ id: 'p-home', target: 'occ|p', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 5], to: [0, 0, 0] }];
  if (participant === 'reveal') home.visibility.reveal = ['occ|p'];
  if (participant === 'bridge-reveal') bridge.visibility.reveal = ['occ|p'];
  // The part moves, and the object it sets is held where it is under an instance name.
  if (participant === 'aliased-hold') home.tracks = [{ id: 'p-home', target: 'occ|p', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 5], to: [0, 0, 0] }, { id: 'belt-hold', target: 'belt|belt#0', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 0], to: [0, 0, 0] }];
  // The bridge brings the part in while the object it sets is held where it is, under an instance name or as a group.
  const hold = (target: string) => [{ id: 'belt-hold', target, channel: 'translation' as const, startMs: 0, durationMs: 500, from: [0, 0, 0], to: [0, 0, 0] }];
  if (participant === 'aliased-reveal') { bridge.visibility.reveal = ['occ|p']; home.tracks = hold('belt|belt#0'); }
  if (participant === 'grouped-reveal') { bridge.visibility.reveal = ['occ|p']; home.tracks = hold('grp_belt'); }
  const seq: TimelineSequence = { timelineVersion: 1, stageOrder: ['st'], groups: [{ id: 'grp_belt', name: 'Belt', members: ['belt|belt'] }], roleGroup: {},
    steps: [...(first ? [] : [{ key: 'before', stageId: 'st' }]), { key: 'home', stageId: 'st', stateTargets: ['belt|belt'],
      ...(participant === 'face-highlight' ? { faceHighlights: [{ target: 'occ|p', geometry: 'part', faces: [0] }] } : {}),
      ...(participant === 'scoped-operation' ? { scopedOperations: [{ targets: ['occ|p'], when: { configs: [{ drive: 'A' }] } }] } : {}) }],
    // Face highlights and scoped work act on a part already in sight.
    stageTimelines: { st: { version: 1, id: 'st', label: 'Fixture', initial: { visible: ['belt|belt', ...(participant === 'face-highlight' || participant === 'scoped-operation' ? ['occ|p'] : [])], pose: {}, rotation: {}, rotationPivot: {} },
      smartObjects: [{ id: 'belt', kind: 'belt', descriptor: 'fixture/belt', initialState: 'loose', stepStates: { home: 'tight' } }],
      segments: [...(first ? [] : [idle('before')]), home] } } };
  assert.deepEqual(validateStageTimelineSequence(seq), []);
  const runtime = hydrateTimelineRuntime(seq);
  setSequence('SEQ', runtime); setSequence('seqRev', Math.random());
  setModel('registry', new Map([['occ|p', { meshes: [], members: new Set([1]), geomId: 'part' }], ['belt|belt', { meshes: [], members: new Set([0, 1]) }]]) as never);
  // The scoped operation is active in this build (drive A): only the part decides.
  setModel('BUILD', participant === 'scoped-operation' ? { config: { drive: 'A' }, variants: new Set([0, 1]), vars: new Set([0, 1]), vkeys: [], rows: [], exclude: new Set() } as never : null); setModel('VIEW_BUILD', null);
  const step = must(runtime.steps.find(s => s.key === 'home'), 'the step');
  const compact = JSON.parse(JSON.stringify(stepAdmissionInput(runtime, step))) as StepAdmissionInput;
  const doc = JSON.parse(JSON.stringify(configureSceneFromSequence(runtime, { dataset: 'fixture', revision: 1, sourceHashes: { sequence: '1'.repeat(64), matrix: '2'.repeat(64), manifest: '3'.repeat(64) } }))) as ConfigureSceneDocument;
  assert.equal(configureSceneDocValid(doc), true);
  const configured = must(doc.admission['home'], 'the projected admission');
  return [0, 1].map(vi => ({ full: stepAffectsVariant(step, vi), compact: stepAdmissionAffectsVariant(compact, vi), configure: stepAdmissionAffectsVariant(configured, vi) }));
}

for (const participant of ['bridge-track', 'reveal', 'bridge-reveal', 'face-highlight', 'scoped-operation', 'aliased-hold', 'aliased-reveal', 'grouped-reveal'] as const) test(`a state set beside a ${participant} admits nothing where its part is absent`, () => {
  const everywhere = { full: true, compact: true, configure: true }, nowhere = { full: false, compact: false, configure: false };
  assert.deepEqual(admitted(participant), [nowhere, everywhere]);
  // As the guide's first step too, where what is in sight would otherwise admit it.
  assert.deepEqual(admitted(participant, true), [nowhere, everywhere]);
});

test('a step of a sequence without stage timelines is admitted by its moved part, not the state it sets', () => {
  const legacy = { groups: [], roleGroup: {}, steps: [{ key: 'start' }, { key: 'home', stateTargets: ['belt|belt'],
    start: { visible: ['belt|belt', 'occ|p'], pose: { 'occ|p': [0, 0, 5], 'belt|belt': [0, 0, 5] } },
    finish: { visible: ['belt|belt', 'occ|p'], pose: { 'occ|p': [0, 0, 0], 'belt|belt': [0, 0, 0] } } }] };
  setSequence('SEQ', legacy as never); setSequence('seqRev', Math.random());
  setModel('registry', new Map([['occ|p', { meshes: [], members: new Set([1]) }], ['belt|belt', { meshes: [], members: new Set([0, 1]) }]]) as never);
  setModel('BUILD', null); setModel('VIEW_BUILD', null);
  const step = must(legacy.steps[1], 'the step') as never;
  assert.deepEqual([stepAffectsVariant(step, 0), stepAffectsVariant(step, 1)], [false, true]);
  // With a build that leaves the part out, its absence is not read as a step that only sets the state.
  setModel('BUILD', { config: {}, variants: new Set([0]), vars: new Set([0]), vkeys: [], rows: [], exclude: new Set(['occ|p']) }); setSequence('seqRev', Math.random());
  assert.equal(stepAffectsVariant(step, 0), false);
});

test('a step that only sets a state is admitted by what it sets', () => {
  const everywhere = { full: true, compact: true, configure: true };
  assert.deepEqual(admitted('state-only'), [everywhere, everywhere]);
});

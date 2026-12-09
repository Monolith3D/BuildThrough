type Json = Record<string, any>;

export function fixture(): [Json, Json, Json] {
  const state = (visible: string[] = []): Json => ({ visible, pose: {}, rotation: {}, rotationPivot: {} });
  const segment = (key: string, reveal: string[] = [], hide: string[] = [], sets: Json[] = []): Json => ({
    kind: 'step', stepKey: key, durationMs: 500, tracks: [], sets,
    bridgeBefore: { kind: 'bridge', durationMs: 500, tracks: [], visibility: { reveal, hide } },
    visibility: { reveal: [], hide: [] },
  });
  const matrix = {
    axes: [{ id: 'kind', values: [{ code: 'A', default: true }, { code: 'B' }] }],
    rows: [
      { id: 'base', section: 'base', occurrences: ['carrier', 'loose'], cells: {} },
      { id: 'optional', section: 'optional', occurrences: ['late'], cells: { kind: { B: 'out' } } },
    ],
  };
  const manifest = { assembly: { parts: ['carrier', 'late', 'loose'].map(key => ({ occId: key, name: key, comp: key, path: 'Assembly+' + key, sec: 'assembly' })) } };
  const steps = [
    { key: 's1', stageId: 'one', title: 'Prepare carrier', focus: ['set|cart'], views: { 0: { r: [0, 0, 0, 1], f: 0, z: 1 } }, internalWorkflow: 'Prepare the carrier before adding the late part.' },
    { key: 's2', stageId: 'one', title: 'Add late part' },
    { key: 's3', stageId: 'one', title: 'Put aside' },
    { key: 's4', stageId: 'two', title: 'Return carrier', focus: ['set|cart'], orientationLink: { stepKey: 's1', transform: 'identity' } },
  ];
  const stages: Json = {
    one: {
      version: 1, id: 'one', label: 'First stage', initial: state(['occ|carrier']), segments: [
        segment('s1', [], [], [{ id: 'cart', name: 'Carrier' }]),
        segment('s2', ['set|cart'], [], [{ id: 'cart', name: 'Assembly' }]),
        segment('s3', [], ['set|cart'], [{ id: 'cart', name: 'Assembly' }]),
      ],
    },
    two: { version: 1, id: 'two', label: 'Second stage', initial: state(), segments: [segment('s4', ['set|cart'], [], [{ id: 'cart', name: 'Assembly' }])] },
  };
  stages.one.initial.pose['occ|carrier'] = [0, 0, 5];
  stages.one.segments[0].tracks = [{ id: 'move', target: 'occ|carrier', set: 'cart', channel: 'translation', startMs: 0, durationMs: 500, from: [0, 0, 5], to: [0, 0, 0] }];
  const seq = {
    timelineVersion: 1, steps, stageOrder: ['one', 'two'], stageTimelines: stages,
    groups: ['carrier', 'late', 'loose'].map(key => ({ id: 'grp_' + key, name: key, members: ['occ|' + key] })),
    roleGroup: Object.fromEntries(['carrier', 'late', 'loose'].map(key => ['occ|' + key, 'grp_' + key])),
    carts: [{ id: 'cart', label: 'Carrier', history: [{ step: 's1', add: ['grp_carrier'] }, { step: 's2', add: ['grp_late'] }] }],
  };
  return [{ version: 2, _rev: 1, seq }, matrix, manifest];
}

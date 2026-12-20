import { test } from 'node:test';
import assert from 'node:assert/strict';
import { must } from './checked.js';
import {
  PAIR_CYCLE_TOLERANCE_MM,
  PAIR_DIR,
  PAIR_MATRIX_FORMAT,
  pairFileName,
  pairFilePath,
  pairKey,
  parsePairFileName,
  summarizePairMatrix,
  validatePairMatrixAgainstProjects,
  validatePairMatrixDocument,
  type PairMatrixDocument,
  type PairProjectMetadata,
} from './pair-matrix.js';
import { resolveMatrixPlace, validateMatrixDocument, type MatrixDocument } from './matrix-document.js';

const PROJECTS: Record<string, PairProjectMetadata> = {
  alpha: {
    axes: [
      { id: 'grade', values: [{ code: 'S' }, { code: 'L' }] },
      { id: 'edge', values: [{ code: 'R' }, { code: 'S' }, { code: 'N' }] },
      { id: 'cap', values: [{ code: 'Y' }, { code: 'N' }] },
    ],
    dimensions: [{ id: 'span_x' }, { id: 'span_y' }, { id: 'span_z' }],
    rows: [
      { id: 'row_a', kind: 'part', occurrences: ['occ_a1', 'occ_a2'] },
      { id: 'row_clip', kind: 'part', occurrences: ['occ_a3'] },
    ],
    partGroups: {
      'group-k': ['occ_a1', 'occ_a3'],
    },
    places: [
      { id: 'anchor-1' },
      { id: 'anchor-2' },
      { id: 'span-ref' },
    ],
    seats: [{ id: 'legacy-seat' }],
    occurrences: ['occ_a1', 'occ_a2', 'occ_a3'],
    datums: ['datum_upper', 'datum_lower'],
  },
  beta: {
    axes: [
      { id: 'trim', values: [{ code: 'W' }, { code: 'T' }] },
      { id: 'shell', values: [{ code: 'C' }, { code: 'A' }] },
    ],
    dimensions: [{ id: 'span_x' }, { id: 'span_y' }],
    rows: [
      { id: 'row_spacer', kind: 'part', occurrences: ['occ_b1'] },
    ],
    places: [
      { id: 'mount-a' },
      { id: 'span-ref' },
    ],
    occurrences: ['occ_b1', 'occ_b2'],
  },
};

const VALID_PAIR: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'beta'],
  rules: [
    {
      cells: { 'alpha.grade': { L: 'need' }, 'alpha.cap': { N: 'need' } },
      reason: 'Beta requires the L grade and omits the cap.',
    },
    {
      when: { 'alpha.edge': ['R'] },
      cells: { 'beta.trim': { W: 'need' } },
      reason: 'Raised edges require wide trim.',
    },
    {
      when: { 'alpha.edge': ['S', 'N'] },
      cells: { 'beta.trim': { T: 'need' } },
      reason: 'Straight or open edges require tight trim.',
    },
    {
      target: { project: 'alpha', group: 'group-k' },
      cells: { pair: { both: 'out' } },
      replaces: true,
      reason: 'Replaced by beta assembly.',
    },
    {
      target: { project: 'beta', row: 'row_spacer' },
      cells: { pair: { both: 'out' } },
      reason: 'Reuses alpha part when paired.',
    },
    {
      target: { project: 'alpha', occurrences: ['occ_a2'] },
      cells: { 'beta.shell': { A: 'out' } },
      reason: 'Hidden with alloy shell.',
    },
  ],
  follow: [
    {
      target: 'beta.trim',
      from: 'alpha.edge',
      exhaustive: true,
      label: 'Follows Alpha Edge',
    },
  ],
  sizes: [
    { equal: ['alpha.span_x', 'beta.span_x'], min: 120, max: 480, step: 40, snap: true },
    { equal: ['alpha.span_y', 'beta.span_y'], min: 120, max: 480, step: 40, snap: true },
    { dim: 'alpha.span_z', min: 160, max: 320, reason: 'Vertical travel range.' },
  ],
  align: [
    {
      when: { 'beta.shell': ['C'] },
      a: { project: 'alpha', place: 'span-ref' },
      b: { project: 'beta', place: 'span-ref' },
      span: { axis: 'x', minLengthMm: 180 },
      toleranceMm: 0.05,
    },
    {
      a: { project: 'alpha', datum: { z: 'datum_upper' } },
      b: { project: 'beta', at: [0, 0, 80], rotate: [0, 0, 90] },
    },
    {
      a: { project: 'alpha', places: ['anchor-1', 'anchor-2'] },
      b: { project: 'beta', place: 'mount-a', repeat: true },
    },
  ],
  extra: [
    {
      id: 'longer-bolt',
      name: 'M4x18 fastener',
      catalogueId: 'std-m4x18',
      quantity: 4,
      cells: { pair: { both: 'need' } },
      reason: 'Longer fastener through both flanges.',
    },
    {
      id: 'bridge-plate',
      name: 'Bridge plate',
      asset: 'parts/bridge.glb',
      quantity: 1,
      when: { 'beta.shell': ['A'] },
    },
  ],
  assembleContext: [
    {
      viewer: 'beta',
      partner: 'alpha',
      defaultWhenAlone: true,
      reusedSubassemblies: [
        { id: 'shared-sub', project: 'alpha', group: 'group-k' },
      ],
    },
  ],
  note: 'Authoring note removed on packaging.',
};

test('pair naming helpers sort permanent ids and reject invalid names', () => {
  assert.equal(PAIR_MATRIX_FORMAT, 'builder-pair-matrix-v1');
  assert.equal(PAIR_DIR, 'variants/_pairs/');
  assert.equal(PAIR_CYCLE_TOLERANCE_MM, 0.05);
  assert.equal(pairKey('beta', 'alpha'), 'alpha+beta');
  assert.equal(pairKey('alpha', 'beta'), 'alpha+beta');
  assert.equal(pairFileName('beta', 'alpha'), 'alpha+beta.json');
  assert.equal(pairFilePath('beta', 'alpha'), 'variants/_pairs/alpha+beta.json');
  assert.deepEqual(parsePairFileName('alpha+beta.json'), ['alpha', 'beta']);
  assert.equal(parsePairFileName('beta+alpha.json'), null, 'unsorted filename is rejected');
  assert.equal(parsePairFileName('alpha+alpha.json'), null, 'self-pair is rejected');
  assert.equal(parsePairFileName('Alpha+beta.json'), null, 'uppercase id is rejected');
  assert.throws(() => pairKey('alpha', 'alpha'), /distinct/);
});

test('validatePairMatrixDocument accepts a complete valid document and rejects structural faults', () => {
  assert.deepEqual(validatePairMatrixDocument(VALID_PAIR, { fileName: 'alpha+beta.json' }), []);

  const wrongFile = validatePairMatrixDocument(VALID_PAIR, { fileName: 'alpha+gamma.json' });
  assert.ok(wrongFile.some(p => p.includes('alpha+beta.json')));

  const unsorted = { ...VALID_PAIR, projects: ['beta', 'alpha'] };
  assert.ok(validatePairMatrixDocument(unsorted).some(p => p.includes('sorted')));

  const badFormat = { ...VALID_PAIR, format: 'other-v1' };
  assert.ok(validatePairMatrixDocument(badFormat).some(p => p.includes(PAIR_MATRIX_FORMAT)));

  const unknownTop = { ...VALID_PAIR, bogus: 1 };
  assert.ok(validatePairMatrixDocument(unknownTop).some(p => p.includes('unknown')));

  const foreignProject = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { 'gamma.grade': { S: 'need' } } }],
  };
  assert.ok(validatePairMatrixDocument(foreignProject).some(p => p.includes('gamma')));

  const badCellMark = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { 'alpha.grade': { S: 'maybe' } } }],
  };
  assert.ok(validatePairMatrixDocument(badCellMark).some(p => p.includes('need') || p.includes('out')));

  const replacesWithoutTarget = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { pair: { both: 'out' } }, replaces: true }],
  };
  assert.ok(validatePairMatrixDocument(replacesWithoutTarget).some(p => p.includes('target')));

  const dualTarget = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ target: { project: 'alpha', row: 'row_a', group: 'group-k' }, cells: { pair: { both: 'out' } } }],
  };
  assert.ok(validatePairMatrixDocument(dualTarget).some(p => p.includes('one of')));

  const badRange = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    sizes: [{ dim: 'span_x', min: 280, max: 240 }],
  };
  assert.ok(validatePairMatrixDocument(badRange).some(p => p.includes('min')));

  const pinnedRange = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    sizes: [{ dim: 'span_x', min: 240, max: 240 }],
  };
  assert.deepEqual(validatePairMatrixDocument(pinnedRange), [], 'equal min and max pins a fixed dimension');

  const bothRepeat = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{
      a: { project: 'alpha', place: 'anchor-1', repeat: true },
      b: { project: 'beta', place: 'mount-a', repeat: true },
    }],
  };
  assert.ok(validatePairMatrixDocument(bothRepeat).some(p => p.includes('repeat')));

  const rigidMultiPlace = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{
      a: { project: 'alpha', places: ['anchor-1', 'anchor-2'] },
      b: { project: 'beta', place: 'mount-a' },
    }],
  };
  assert.ok(validatePairMatrixDocument(rigidMultiPlace).some(p => p.includes('repeat')), 'multiple places without opposing repeat must fail validation');

  const mixedLocator = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{
      a: { project: 'alpha', place: 'anchor-1', at: [10, 0, 0] },
      b: { project: 'beta', place: 'mount-a' },
    }],
  };
  assert.ok(validatePairMatrixDocument(mixedLocator).some(p => p.includes('only one')), 'combining place with at must fail validation');

  const unsafeAsset = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    extra: [{ id: 'x', name: 'X', asset: '../escape.glb' }],
  };
  assert.ok(validatePairMatrixDocument(unsafeAsset).some(p => p.includes('parts/')));

  const badContext = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    assembleContext: [{ viewer: 'alpha', partner: 'alpha' }],
  };
  assert.ok(validatePairMatrixDocument(badContext).some(p => p.includes('distinct')));

  const nestedNoteInBoundsAndSpan = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{
      a: {
        project: 'alpha',
        at: [0, 0, 0],
        referenceBounds: { min: [0, 0, 0], max: [100, 10, 10], note: 'internal bounds note' },
      },
      b: { project: 'beta', at: [0, 0, 0] },
      span: { axis: 'x', minLengthMm: 50, note: 'internal span note' },
    }],
  };
  const nestedNoteProblems = validatePairMatrixDocument(nestedNoteInBoundsAndSpan);
  assert.ok(nestedNoteProblems.some(p => p.includes('referenceBounds') && p.includes('unknown fields') && p.includes('note')));
  assert.ok(nestedNoteProblems.some(p => p.includes('span') && p.includes('unknown fields') && p.includes('note')));
});

test('validatePairMatrixAgainstProjects catches stale references and non-exhaustive follow rules', () => {
  assert.deepEqual(validatePairMatrixAgainstProjects(VALID_PAIR, PROJECTS), []);

  const missingProject = validatePairMatrixAgainstProjects(VALID_PAIR, { alpha: must(PROJECTS.alpha, 'alpha metadata') });
  assert.ok(missingProject.some(p => p.includes('beta')));

  const staleCode: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { 'alpha.edge': { Z: 'need' } } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(staleCode, PROJECTS).some(p => p.includes('Z')));

  const staleGroup: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ target: { project: 'alpha', group: 'missing-group' }, cells: { pair: { both: 'out' } } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(staleGroup, PROJECTS).some(p => p.includes('missing-group')));

  const staleRow: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ target: { project: 'beta', row: 'row_gone' }, cells: { pair: { both: 'out' } } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(staleRow, PROJECTS).some(p => p.includes('row_gone')));

  const staleRowOccProjects: Record<string, PairProjectMetadata> = {
    alpha: {
      ...PROJECTS.alpha,
      rows: [{ id: 'row_stale_occ', kind: 'part', occurrences: ['occ_missing'] }],
      occurrences: ['occ_a1'],
    },
    beta: must(PROJECTS.beta, 'beta metadata'),
  };
  const staleRowOcc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ target: { project: 'alpha', row: 'row_stale_occ' }, cells: { pair: { both: 'out' } }, replaces: true }],
  };
  assert.ok(
    validatePairMatrixAgainstProjects(staleRowOcc, staleRowOccProjects).some(p => p.includes('row_stale_occ') && p.includes('occ_missing')),
    'named replacement row referencing a nonexistent occurrence must fail cross-project validation',
  );

  const stalePlace: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', place: 'no-such-place' }, b: { project: 'beta', place: 'mount-a' } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(stalePlace, PROJECTS).some(p => p.includes('no-such-place')));

  const legacySeatOk: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', place: 'legacy-seat' }, b: { project: 'beta', place: 'mount-a' } }],
  };
  assert.deepEqual(validatePairMatrixAgainstProjects(legacySeatOk, PROJECTS), [], 'legacy seats remain valid places during migration');

  const staleDatum: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', datum: { z: 'datum_missing' } }, b: { project: 'beta', at: [0, 0, 0] } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(staleDatum, PROJECTS).some(p => p.includes('datum_missing')));

  const stalePlaceOccProjects: Record<string, PairProjectMetadata> = {
    alpha: {
      ...PROJECTS.alpha,
      places: [{ id: 'broken-place', occurrence: 'occ_missing' }],
      occurrences: ['occ_a1'],
    },
    beta: must(PROJECTS.beta, 'beta metadata'),
  };
  const stalePlaceOcc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', place: 'broken-place' }, b: { project: 'beta', place: 'mount-a' } }],
  };
  assert.ok(
    validatePairMatrixAgainstProjects(stalePlaceOcc, stalePlaceOccProjects).some(p => p.includes('occ_missing')),
    'align place referencing a nonexistent occurrence must fail cross-project validation',
  );

  const missingFollowBranch: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [
      { when: { 'alpha.edge': ['R'] }, cells: { 'beta.trim': { W: 'need' } } },
      { when: { 'alpha.edge': ['S'] }, cells: { 'beta.trim': { T: 'need' } } },
    ],
    follow: [{ target: 'beta.trim', from: 'alpha.edge', exhaustive: true }],
  };
  const followProblems = validatePairMatrixAgainstProjects(missingFollowBranch, PROJECTS);
  assert.ok(followProblems.some(p => p.includes('alpha.edge') && p.includes('N')), 'unmapped N must fail exhaustive follow validation');

  const ruledOutSourceBranch: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [
      { cells: { 'alpha.edge': { N: 'out' } } },
      { when: { 'alpha.edge': ['R'] }, cells: { 'beta.trim': { W: 'need' } } },
      { when: { 'alpha.edge': ['S'] }, cells: { 'beta.trim': { T: 'need' } } },
    ],
    follow: [{ target: 'beta.trim', from: 'alpha.edge', exhaustive: true }],
  };
  assert.deepEqual(validatePairMatrixAgainstProjects(ruledOutSourceBranch, PROJECTS), [], 'unconditionally ruled-out source values need no follow branch');

  const reverseExclusionFollow: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [
      { when: { 'alpha.edge': ['R'] }, cells: { 'beta.trim': { W: 'need' } } },
      { when: { 'alpha.edge': ['S', 'N'] }, cells: { 'beta.trim': { T: 'need' } } },
      { when: { 'beta.trim': ['T'] }, cells: { 'alpha.edge': { S: 'out' } } },
    ],
    follow: [{ target: 'beta.trim', from: 'alpha.edge', exhaustive: true }],
  };
  const reverseProblems = validatePairMatrixAgainstProjects(reverseExclusionFollow, PROJECTS);
  assert.ok(reverseProblems.some(p => p.includes('alpha.edge=S') && p.includes('no valid value')), 'exhaustive follow must reject source values invalidated by reverse pair rules');

  const threeAxisFollow: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [
      { cells: { 'alpha.edge': { N: 'out' } } },
      { when: { 'alpha.edge': ['R'] }, cells: { 'beta.trim': { W: 'need' } } },
      { when: { 'alpha.edge': ['S'] }, cells: { 'beta.trim': { T: 'need' } } },
      { when: { 'alpha.edge': ['S'] }, cells: { 'alpha.grade': { S: 'need' } } },
      { when: { 'beta.trim': ['T'] }, cells: { 'alpha.grade': { S: 'out' } } },
    ],
    follow: [{ target: 'beta.trim', from: 'alpha.edge', exhaustive: true }],
  };
  const threeAxisProblems = validatePairMatrixAgainstProjects(threeAxisFollow, PROJECTS);
  assert.ok(threeAxisProblems.some(p => p.includes('alpha.edge=S') && p.includes('no valid value')), 'exhaustive follow must catch three-axis joint unsatisfiability');

  const extraAxes = Array.from({ length: 13 }, (_, i) => ({ id: `d${i}`, values: [{ code: 'X' }, { code: 'Y' }] }));
  const wideFollowProjects: Record<string, PairProjectMetadata> = {
    a: { axes: [{ id: 'm', values: [{ code: 'X' }, { code: 'Y' }] }, { id: 'k', values: [{ code: 'X' }, { code: 'Y' }] }, ...extraAxes] },
    b: { axes: [{ id: 'm', values: [{ code: 'X' }, { code: 'Y' }] }] },
  };
  const wideFollowDoc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.m': ['X'] }, cells: { 'b.m': { X: 'need' } } },
      { when: { 'a.m': ['Y'] }, cells: { 'b.m': { Y: 'need' } } },
      { when: { 'a.m': ['Y'] }, cells: { 'a.k': { X: 'need' } } },
      { when: { 'b.m': ['Y'] }, cells: { 'a.k': { X: 'out' } } },
      ...extraAxes.map(ax => ({ when: { 'a.m': ['X'] }, cells: { [`a.${ax.id}`]: { X: 'need' as const } } })),
    ],
    follow: [{ target: 'b.m', from: 'a.m', exhaustive: true }],
  };
  const wideFollowProblems = validatePairMatrixAgainstProjects(wideFollowDoc, wideFollowProjects);
  assert.ok(wideFollowProblems.some(p => p.includes('a.m=Y') && p.includes('no valid value')), 'exhaustive follow must catch contradictions even with 13 conditional axes');

  const nonCanonicalSizeProjects: Record<string, PairProjectMetadata> = {
    a: {
      axes: [
        { id: 'size', fromDimensions: ['width'], values: [{ code: '-0' }, { code: '0' }, { code: '020' }, { code: '20.0' }, { code: '20' }, { code: '30' }] },
        { id: 'box', fromDimensions: ['width', 'depth'], values: [{ code: '0X-0' }, { code: '-0X20' }, { code: '0X20' }] },
      ],
      dimensions: [{ id: 'width' }, { id: 'depth' }],
    },
    b: { axes: [] },
  };
  const reqLeadingZero: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '020': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const reqDecimalZero: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '20.0': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const reqNegZero: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '-0': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const reqMultiNegZero: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.box': { '0X-0': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const reqCanonicalSize: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '0': 'need' }, 'a.box': { '0X20': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.ok(
    validatePairMatrixAgainstProjects(reqLeadingZero, nonCanonicalSizeProjects).some(p => p.includes('020') && p.includes('canonical')),
    'cross-project validation must reject unreachable leading-zero derived size codes',
  );
  assert.ok(
    validatePairMatrixAgainstProjects(reqDecimalZero, nonCanonicalSizeProjects).some(p => p.includes('20.0') && p.includes('canonical')),
    'cross-project validation must reject unreachable decimal derived size codes',
  );
  assert.ok(
    validatePairMatrixAgainstProjects(reqNegZero, nonCanonicalSizeProjects).some(p => p.includes('-0') && p.includes('canonical')),
    'cross-project validation must reject unreachable -0 derived size codes',
  );
  assert.ok(
    validatePairMatrixAgainstProjects(reqMultiNegZero, nonCanonicalSizeProjects).some(p => p.includes('0X-0') && p.includes('canonical')),
    'cross-project validation must reject unreachable multidimensional -0 derived size codes',
  );
  assert.deepEqual(
    validatePairMatrixAgainstProjects(reqCanonicalSize, nonCanonicalSizeProjects),
    [],
    'canonical derived size codes including 0 and 0X20 must pass cross-project validation',
  );

  // Exhaustive follow validation must account for reachable unlisted derived sizes when the dimension grid admits values outside axis.values.
  const unlistedFollowProjects: Record<string, PairProjectMetadata> = {
    a: {
      axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '20' }, { code: '30' }] }],
      dimensions: [{ id: 'width', min: 20, max: 30, step: 1, default: 20, snap: true }],
    },
    b: {
      axes: [{ id: 'color', values: [{ code: 'R' }, { code: 'G' }] }],
    },
  };
  const unlistedFollowDoc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.size': ['20'] }, cells: { 'b.color': { R: 'need' } } },
      { when: { 'a.size': ['30'] }, cells: { 'b.color': { G: 'need' } } },
    ],
    follow: [{ target: 'b.color', from: 'a.size', exhaustive: true }],
  };
  const unlistedFollowProblems = validatePairMatrixAgainstProjects(unlistedFollowDoc, unlistedFollowProjects);
  assert.ok(
    unlistedFollowProblems.some(p => p.includes('unlisted derived size') && p.includes('b.color')),
    'exhaustive follow must fail when reachable unlisted derived sizes leave multiple target values',
  );

  const snappedPairDoc: PairMatrixDocument = {
    ...unlistedFollowDoc,
    sizes: [{ dim: 'a.width', step: 10, snap: true }],
  };
  assert.deepEqual(
    validatePairMatrixAgainstProjects(snappedPairDoc, unlistedFollowProjects),
    [],
    'snapping a.width to step 10 eliminates unlisted derived sizes so exhaustive follow passes',
  );

  const restrictedPairDoc: PairMatrixDocument = {
    ...unlistedFollowDoc,
    rules: [
      { cells: { 'a.size': { '20': 'need', '30': 'need' } } },
      ...(unlistedFollowDoc.rules ?? []),
    ],
  };
  assert.deepEqual(
    validatePairMatrixAgainstProjects(restrictedPairDoc, unlistedFollowProjects),
    [],
    'explicitly restricting a.size to listed codes via need eliminates unlisted derived sizes',
  );

  const multiUnlistedProjects: Record<string, PairProjectMetadata> = {
    a: {
      axes: [{ id: 'box', fromDimensions: ['width', 'depth'], values: [{ code: '20X20' }, { code: '30X30' }] }],
      dimensions: [
        { id: 'width', min: 20, max: 30, step: 10, default: 20, snap: true },
        { id: 'depth', min: 20, max: 30, step: 10, default: 20, snap: true },
      ],
    },
    b: { axes: [{ id: 'color', values: [{ code: 'R' }, { code: 'G' }] }] },
  };
  const multiUnlistedDoc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.box': ['20X20'] }, cells: { 'b.color': { R: 'need' } } },
      { when: { 'a.box': ['30X30'] }, cells: { 'b.color': { G: 'need' } } },
    ],
    follow: [{ target: 'b.color', from: 'a.box', exhaustive: true }],
  };
  assert.ok(
    validatePairMatrixAgainstProjects(multiUnlistedDoc, multiUnlistedProjects).some(p => p.includes('20X30') && p.includes('unlisted derived size')),
    'exhaustive follow must catch unlisted multidimensional derived combinations like 20X30',
  );

  // Exhaustive follow into a size-derived target must reject when multiple unlisted target sizes remain valid.
  const unlistedTargetProjects: Record<string, PairProjectMetadata> = {
    a: { axes: [{ id: 'color', values: [{ code: 'R' }, { code: 'G' }] }] },
    b: {
      axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '20' }, { code: '30' }] }],
      dimensions: [{ id: 'width', min: 20, max: 30, step: 1, default: 20, snap: true }],
    },
  };
  const unlistedTargetDoc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'b.size': { '20': 'out', '30': 'out' } } }],
    follow: [{ target: 'b.size', from: 'a.color', exhaustive: true }],
  };
  const unlistedTargetProblems = validatePairMatrixAgainstProjects(unlistedTargetDoc, unlistedTargetProjects);
  assert.ok(
    unlistedTargetProblems.some(p => p.includes('a.color=R') && p.includes('21 (unlisted)') && p.includes('22 (unlisted)')),
    'exhaustive follow into b.size must report multiple reachable unlisted target values',
  );
  const pinnedUnlistedTargetDoc: PairMatrixDocument = {
    ...unlistedTargetDoc,
    sizes: [
      { when: { 'a.color': ['R'] }, dim: 'b.width', min: 22, max: 22 },
      { when: { 'a.color': ['G'] }, dim: 'b.width', min: 25, max: 25 },
    ],
  };
  assert.deepEqual(
    validatePairMatrixAgainstProjects(pinnedUnlistedTargetDoc, unlistedTargetProjects),
    [],
    'exhaustive follow into b.size passes when each source value pins a unique unlisted target size',
  );

  // Conditional snapping covering all valid assignments must eliminate unlisted source sizes instead of producing false failures.
  const condSnapCoveringDoc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'b.size': ['20'] }, cells: { 'a.color': { R: 'need' } } },
      { when: { 'b.size': ['30'] }, cells: { 'a.color': { G: 'need' } } },
    ],
    sizes: [{ when: { 'a.color': ['R', 'G'] }, dim: 'b.width', step: 10, snap: true }],
    follow: [{ target: 'a.color', from: 'b.size', exhaustive: true }],
  };
  assert.deepEqual(
    validatePairMatrixAgainstProjects(condSnapCoveringDoc, unlistedTargetProjects),
    [],
    'conditional step-10 snap covering every valid a.color value must not report unlisted width 21',
  );

  // Equal dimensions linking a.width and b.width guarantee one target size per source size even when B lists an intermediate code (25).
  const equalFollowProjects: Record<string, PairProjectMetadata> = {
    a: {
      axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '20' }, { code: '30' }] }],
      dimensions: [{ id: 'width', min: 20, max: 30, step: 1, default: 20, snap: true }],
    },
    b: {
      axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '20' }, { code: '25' }, { code: '30' }] }],
      dimensions: [{ id: 'width', min: 20, max: 30, step: 1, default: 20, snap: true }],
    },
  };
  const equalFollowDoc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ equal: ['a.width', 'b.width'] }],
    follow: [{ target: 'b.size', from: 'a.size', exhaustive: true }],
  };
  assert.deepEqual(
    validatePairMatrixAgainstProjects(equalFollowDoc, equalFollowProjects),
    [],
    'equal width link must allow exhaustive a.size -> b.size even when B lists 25 and A lists only 20 and 30',
  );

  // Exhaustive follow into unlisted targets must never falsely pass when many conditional axes either hit redundant rules or exhaust the search limit.
  const condAxes17 = Array.from({ length: 17 }, (_, i) => ({ id: `k${String(i).padStart(2, '0')}`, values: [{ code: '0' }, { code: '1' }] }));
  const wideTargetProjects: Record<string, PairProjectMetadata> = {
    a: { axes: [{ id: 'color', values: [{ code: 'R' }] }, ...condAxes17] },
    b: {
      axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '20' }, { code: '30' }] }],
      dimensions: [{ id: 'width', min: 20, max: 30, step: 1, default: 20, snap: true }],
    },
  };
  const makeWideTargetDoc = (extraMin: number): PairMatrixDocument => ({
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'b.size': { '20': 'out', '30': 'out' } } }],
    sizes: [
      { when: { 'a.k00': ['0'] }, dim: 'b.width', min: 21, max: 21 },
      { when: { 'a.k00': ['1'] }, dim: 'b.width', min: 22, max: 22 },
      ...condAxes17.slice(1).map(ax => ({ when: { [`a.${ax.id}`]: ['1'] }, dim: 'b.width', min: extraMin })),
    ],
    follow: [{ target: 'b.size', from: 'a.color', exhaustive: true }],
  });
  assert.ok(
    validatePairMatrixAgainstProjects(makeWideTargetDoc(20), wideTargetProjects).length > 0,
    '17 conditional axes with redundant min=20 must reject ambiguous unlisted targets 21 and 22',
  );
  assert.ok(
    validatePairMatrixAgainstProjects(makeWideTargetDoc(21), wideTargetProjects).length > 0,
    '17 conditional axes with tightening min=21 must not pass when search budget is exhausted before confirming uniqueness',
  );

  // Above 64 values, exact critical-boundary partitioning over equal-linked partner dimensions must catch conditional overlaps (40..50).
  for (const maxWidth of [65, 100]) {
    const partnerOverlapProjects: Record<string, PairProjectMetadata> = {
      a: {
        axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '1' }, { code: String(maxWidth) }] }],
        dimensions: [{ id: 'width', min: 1, max: maxWidth, step: 1, default: 1, snap: true }],
      },
      b: {
        axes: [{ id: 'mode', values: [{ code: 'X' }, { code: 'Y' }] }],
        dimensions: [{ id: 'width', min: 1, max: maxWidth, step: 1, default: 1, snap: true }],
      },
    };
    const partnerOverlapDoc: PairMatrixDocument = {
      format: PAIR_MATRIX_FORMAT,
      projects: ['a', 'b'],
      sizes: [
        { equal: ['a.width', 'b.width'] },
        { when: { 'b.mode': ['Y'] }, dim: 'b.width', min: 40, max: 50 },
      ],
      follow: [{ target: 'b.mode', from: 'a.size', exhaustive: true }],
    };
    const overlapProblems = validatePairMatrixAgainstProjects(partnerOverlapDoc, partnerOverlapProjects);
    assert.ok(
      overlapProblems.some(p => p.includes('a.size=40') && p.includes('X, Y')),
      `maxWidth=${maxWidth} must catch ambiguous unlisted width 40 on equal-linked partner b.width`,
    );
  }
});

test('summarizePairMatrix produces a compact picker summary for compatible and incompatible pairs', () => {
  const summary = summarizePairMatrix(VALID_PAIR);
  assert.equal(summary.file, 'variants/_pairs/alpha+beta.json');
  assert.deepEqual(summary.projects, ['alpha', 'beta']);
  assert.equal(summary.connects, true);
  assert.equal(summary.incompatible, undefined);
  assert.equal(summary.rules?.length, 3);
  assert.deepEqual(summary.replaces, [
    {
      target: 'alpha:group:group-k',
      cells: { pair: { both: 'out' } },
      reason: 'Replaced by beta assembly.',
    },
  ]);
  assert.equal(summary.sizes?.length, 3);
  assert.deepEqual(summary.aligns, [
    {
      when: { 'beta.shell': ['C'] },
      places: [
        { project: 'alpha', id: 'span-ref' },
        { project: 'beta', id: 'span-ref' },
      ],
    },
    {},
    {
      places: [
        { project: 'alpha', id: 'anchor-1' },
        { project: 'alpha', id: 'anchor-2' },
        { project: 'beta', id: 'mount-a' },
      ],
      repeat: 'beta',
    },
  ]);
  assert.deepEqual(summary.assembleContext, [{ viewer: 'beta', partner: 'alpha', defaultWhenAlone: true }]);

  const blocked = summarizePairMatrix({
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { pair: { both: 'out' } }, reason: 'Alpha and Beta occupy the same exterior space.' }],
  });
  assert.equal(blocked.connects, false);
  assert.equal(blocked.incompatible, 'Alpha and Beta occupy the same exterior space.');
  assert.equal(blocked.rules, undefined);
});

test('matrix-document validates places and partGroups and resolves places with seats fallback', () => {
  const doc: MatrixDocument = {
    version: 1,
    axes: [{ id: 'grade', values: [{ code: 'S' }, { code: 'L' }] }],
    dimensions: [{ id: 'span_x', min: 120, max: 480, step: 40, default: 240 }],
    sections: [],
    rows: [],
    places: [
      { id: 'anchor-1', at: [{ size: 'span_x', times: -0.5, plus: -15 }, -120, 0], when: { grade: ['S'] } },
      { id: 'anchor-1', at: [{ size: 'span_x', times: -0.5, plus: -25 }, -120, 0], when: { grade: ['L'] } },
      { id: 'span-ref', occurrence: 'occ_ref', referenceBounds: { min: [-120, 80, -8], max: [120, 96, 8] } },
    ],
    seats: [
      { id: 'legacy-seat', at: [10, 20, 30] },
    ],
    partGroups: {
      'group-k': ['occ_1', 'occ_2'],
    },
  };
  assert.deepEqual(validateMatrixDocument(doc), []);
  assert.deepEqual(resolveMatrixPlace(doc, 'anchor-1', { grade: 'L' })?.at?.[0], { size: 'span_x', times: -0.5, plus: -25 });
  assert.deepEqual(resolveMatrixPlace(doc, 'legacy-seat', { grade: 'S' })?.at, [10, 20, 30]);
  assert.equal(resolveMatrixPlace(doc, 'missing', { grade: 'S' }), null);

  const dupGroup = { ...doc, partGroups: { bad: ['occ_1', 'occ_1'] } };
  assert.ok(validateMatrixDocument(dupGroup).some(p => p.includes('partGroups')));

  const badPlace = { ...doc, places: [{ id: 'empty-place' }] };
  assert.ok(validateMatrixDocument(badPlace).some(p => p.includes('places')));

  const badPlaceBounds = { ...doc, places: [{ id: 'ref', referenceBounds: { min: [0, 0, 0], max: [10, 10, 10], note: 'private' } }] };
  assert.ok(validateMatrixDocument(badPlaceBounds).some(p => p.includes('referenceBounds') && p.includes('note')));
});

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
      { id: 'tier', values: [{ code: '20' }, { code: '44' }] },
      { id: 'door', values: [{ code: 'E' }, { code: 'F' }, { code: 'N' }] },
      { id: 'lid', values: [{ code: 'Y' }, { code: 'N' }] },
    ],
    dimensions: [{ id: 'build_x' }, { id: 'build_y' }, { id: 'build_z' }],
    rows: [
      { id: 'row_beam', kind: 'part', occurrences: ['occ_a1', 'occ_a2'] },
      { id: 'row_clip', kind: 'part', occurrences: ['occ_a3'] },
    ],
    partGroups: {
      'rear-adjusters': ['occ_a1', 'occ_a3'],
    },
    places: [
      { id: 'corner-fl' },
      { id: 'corner-fr' },
      { id: 'rear-beam' },
    ],
    seats: [{ id: 'legacy-seat' }],
    occurrences: ['occ_a1', 'occ_a2', 'occ_a3'],
    datums: ['z_top_outer', 'z_bot_inner'],
  },
  beta: {
    axes: [
      { id: 'front', values: [{ code: 'O' }, { code: 'F' }] },
      { id: 'housing', values: [{ code: 'P' }, { code: 'M' }] },
    ],
    dimensions: [{ id: 'build_x' }, { id: 'build_y' }],
    rows: [
      { id: 'row_standin', kind: 'part', occurrences: ['occ_b1'] },
    ],
    places: [
      { id: 'mating-face' },
      { id: 'rear-beam' },
    ],
    occurrences: ['occ_b1', 'occ_b2'],
  },
};

const VALID_PAIR: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'beta'],
  rules: [
    {
      cells: { 'alpha.tier': { '44': 'need' }, 'alpha.lid': { N: 'need' } },
      reason: 'Beta requires the 44 tier and omits the lid.',
    },
    {
      when: { 'alpha.door': ['E'] },
      cells: { 'beta.front': { O: 'need' } },
      reason: 'Overlap doors require the overhang front.',
    },
    {
      when: { 'alpha.door': ['F', 'N'] },
      cells: { 'beta.front': { F: 'need' } },
      reason: 'Flush doors and open fronts require the flush front.',
    },
    {
      target: { project: 'alpha', group: 'rear-adjusters' },
      cells: { pair: { both: 'out' } },
      replaces: true,
      reason: 'Replaced by beta hardware.',
    },
    {
      target: { project: 'beta', row: 'row_standin' },
      cells: { pair: { both: 'out' } },
      reason: 'Reuses alpha beam when paired.',
    },
    {
      target: { project: 'alpha', occurrences: ['occ_a2'] },
      cells: { 'beta.housing': { M: 'out' } },
      reason: 'Hidden with metal housing.',
    },
  ],
  follow: [
    {
      target: 'beta.front',
      from: 'alpha.door',
      exhaustive: true,
      label: 'Follows Alpha Door',
    },
  ],
  sizes: [
    { equal: ['alpha.build_x', 'beta.build_x'], min: 150, max: 600, step: 50, snap: true },
    { equal: ['alpha.build_y', 'beta.build_y'], min: 150, max: 600, step: 50, snap: true },
    { dim: 'alpha.build_z', min: 250, max: 350, reason: 'Vertical travel range.' },
  ],
  align: [
    {
      when: { 'beta.housing': ['P'] },
      a: { project: 'alpha', place: 'rear-beam' },
      b: { project: 'beta', place: 'rear-beam' },
      span: { axis: 'x', minLengthMm: 240 },
      toleranceMm: 0.05,
    },
    {
      a: { project: 'alpha', datum: { z: 'z_top_outer' } },
      b: { project: 'beta', at: [0, 0, 140], rotate: [0, 0, 90] },
    },
    {
      a: { project: 'alpha', places: ['corner-fl', 'corner-fr'] },
      b: { project: 'beta', place: 'mating-face', repeat: true },
    },
  ],
  extra: [
    {
      id: 'longer-screw',
      name: 'M5x20 fastener',
      catalogueId: 'std-m5x20',
      quantity: 4,
      cells: { pair: { both: 'need' } },
      reason: 'Longer fastener through both plates.',
    },
    {
      id: 'bridge-plate',
      name: 'Bridge plate',
      asset: 'parts/bridge.glb',
      quantity: 1,
      when: { 'beta.housing': ['M'] },
    },
  ],
  assembleContext: [
    {
      viewer: 'beta',
      partner: 'alpha',
      defaultWhenAlone: true,
      reusedSubassemblies: [
        { id: 'rear-carriers', project: 'alpha', group: 'rear-adjusters' },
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
    rules: [{ cells: { 'gamma.tier': { '20': 'need' } } }],
  };
  assert.ok(validatePairMatrixDocument(foreignProject).some(p => p.includes('gamma')));

  const badCellMark = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { 'alpha.tier': { '20': 'maybe' } } }],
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
    rules: [{ target: { project: 'alpha', row: 'row_beam', group: 'rear-adjusters' }, cells: { pair: { both: 'out' } } }],
  };
  assert.ok(validatePairMatrixDocument(dualTarget).some(p => p.includes('one of')));

  const badRange = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    sizes: [{ dim: 'build_x', min: 350, max: 300 }],
  };
  assert.ok(validatePairMatrixDocument(badRange).some(p => p.includes('min')));

  const pinnedRange = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    sizes: [{ dim: 'build_x', min: 300, max: 300 }],
  };
  assert.deepEqual(validatePairMatrixDocument(pinnedRange), [], 'equal min and max pins a fixed dimension');

  const bothRepeat = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{
      a: { project: 'alpha', place: 'corner-fl', repeat: true },
      b: { project: 'beta', place: 'mating-face', repeat: true },
    }],
  };
  assert.ok(validatePairMatrixDocument(bothRepeat).some(p => p.includes('repeat')));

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
});

test('validatePairMatrixAgainstProjects catches stale references and non-exhaustive follow rules', () => {
  assert.deepEqual(validatePairMatrixAgainstProjects(VALID_PAIR, PROJECTS), []);

  const missingProject = validatePairMatrixAgainstProjects(VALID_PAIR, { alpha: must(PROJECTS.alpha, 'alpha metadata') });
  assert.ok(missingProject.some(p => p.includes('beta')));

  const staleCode: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [{ cells: { 'alpha.door': { Z: 'need' } } }],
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

  const stalePlace: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', place: 'no-such-place' }, b: { project: 'beta', place: 'mating-face' } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(stalePlace, PROJECTS).some(p => p.includes('no-such-place')));

  const legacySeatOk: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', place: 'legacy-seat' }, b: { project: 'beta', place: 'mating-face' } }],
  };
  assert.deepEqual(validatePairMatrixAgainstProjects(legacySeatOk, PROJECTS), [], 'legacy seats remain valid places during migration');

  const staleDatum: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    align: [{ a: { project: 'alpha', datum: { z: 'z_missing' } }, b: { project: 'beta', at: [0, 0, 0] } }],
  };
  assert.ok(validatePairMatrixAgainstProjects(staleDatum, PROJECTS).some(p => p.includes('z_missing')));

  const missingFollowBranch: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [
      { when: { 'alpha.door': ['E'] }, cells: { 'beta.front': { O: 'need' } } },
      { when: { 'alpha.door': ['F'] }, cells: { 'beta.front': { F: 'need' } } },
    ],
    follow: [{ target: 'beta.front', from: 'alpha.door', exhaustive: true }],
  };
  const followProblems = validatePairMatrixAgainstProjects(missingFollowBranch, PROJECTS);
  assert.ok(followProblems.some(p => p.includes('alpha.door') && p.includes('N')), 'unmapped N must fail exhaustive follow validation');

  const ruledOutSourceBranch: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'beta'],
    rules: [
      { cells: { 'alpha.door': { N: 'out' } } },
      { when: { 'alpha.door': ['E'] }, cells: { 'beta.front': { O: 'need' } } },
      { when: { 'alpha.door': ['F'] }, cells: { 'beta.front': { F: 'need' } } },
    ],
    follow: [{ target: 'beta.front', from: 'alpha.door', exhaustive: true }],
  };
  assert.deepEqual(validatePairMatrixAgainstProjects(ruledOutSourceBranch, PROJECTS), [], 'unconditionally ruled-out source values need no follow branch');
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
      target: 'alpha:group:rear-adjusters',
      cells: { pair: { both: 'out' } },
      reason: 'Replaced by beta hardware.',
    },
  ]);
  assert.equal(summary.sizes?.length, 3);
  assert.deepEqual(summary.aligns, [
    { when: { 'beta.housing': ['P'] } },
    {},
    {},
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
    axes: [{ id: 'tier', values: [{ code: '20' }, { code: '44' }] }],
    dimensions: [{ id: 'build_x', min: 150, max: 600, step: 50, default: 300 }],
    sections: [],
    rows: [],
    places: [
      { id: 'corner-fl', at: [{ size: 'build_x', times: -0.5, plus: -20 }, -150, 0], when: { tier: ['20'] } },
      { id: 'corner-fl', at: [{ size: 'build_x', times: -0.5, plus: -30 }, -150, 0], when: { tier: ['44'] } },
      { id: 'rear-beam', occurrence: 'occ_beam', referenceBounds: { min: [-150, 100, -10], max: [150, 120, 10] } },
    ],
    seats: [
      { id: 'legacy-corner', at: [10, 20, 30] },
    ],
    partGroups: {
      'rear-adjusters': ['occ_1', 'occ_2'],
    },
  };
  assert.deepEqual(validateMatrixDocument(doc), []);
  assert.deepEqual(resolveMatrixPlace(doc, 'corner-fl', { tier: '44' })?.at?.[0], { size: 'build_x', times: -0.5, plus: -30 });
  assert.deepEqual(resolveMatrixPlace(doc, 'legacy-corner', { tier: '20' })?.at, [10, 20, 30]);
  assert.equal(resolveMatrixPlace(doc, 'missing', { tier: '20' }), null);

  const dupGroup = { ...doc, partGroups: { bad: ['occ_1', 'occ_1'] } };
  assert.ok(validateMatrixDocument(dupGroup).some(p => p.includes('partGroups')));

  const badBounds = {
    ...doc,
    places: [{ id: 'bad', referenceBounds: { min: [10, 0, 0], max: [5, 0, 0] } }],
  };
  assert.ok(validateMatrixDocument(badBounds).some(p => p.includes('referenceBounds')));
});

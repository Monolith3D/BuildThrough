import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.js';
import {
  PAIR_MATRIX_FORMAT,
  summarizePairMatrix,
  type PairMatrixDocument,
} from './pair-matrix.js';
import type { MatrixDocument } from './matrix-document.js';
import {
  canUntickMember,
  evaluateSelection,
  solveAlignGraph,
  solvePairOptions,
  type SelectionProjectInfo,
} from './pair-solver.js';

const ALPHA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [
    { id: 'family', values: [{ code: 'FI', default: true }, { code: 'FL' }] },
    { id: 'tier', values: [{ code: '20', default: true }, { code: '44' }] },
    { id: 'door', values: [{ code: 'E', default: true }, { code: 'F' }, { code: 'N' }] },
  ],
  dimensions: [
    { id: 'build_x', min: 150, max: 600, step: 50, default: 300 },
    { id: 'build_y', min: 150, max: 600, step: 50, default: 300 },
    { id: 'build_z', min: 200, max: 500, step: 50, default: 250 },
  ],
  sections: [],
  rows: [
    { id: 'row_beam', kind: 'part', occurrences: ['occ_a_beam_1', 'occ_a_beam_2'] },
    { id: 'row_keep', kind: 'part', occurrences: ['occ_a_keep'] },
  ],
  partGroups: {
    'rear-adjusters': ['occ_a_adj_1', 'occ_a_adj_2'],
  },
  places: [
    { id: 'corner-1', at: [-100, -100, 0] },
    { id: 'corner-2', at: [100, -100, 0] },
    { id: 'corner-3', at: [-100, 100, 0] },
    { id: 'corner-4', at: [100, 100, 0] },
    { id: 'rear-rail', occurrence: 'occ_a_rail', referenceBounds: { min: [-150, 140, -10], max: [150, 160, 10] } },
  ],
  seats: [
    { id: 'legacy-mount', at: [0, 0, 50] },
  ],
};

const BETA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [
    { id: 'front', values: [{ code: 'O', default: true }, { code: 'F' }] },
    { id: 'handles', values: [{ code: 'N', default: true }, { code: 'S' }] },
  ],
  dimensions: [
    { id: 'build_x', min: 150, max: 600, step: 50, default: 300 },
    { id: 'build_y', min: 150, max: 600, step: 50, default: 300 },
  ],
  sections: [],
  rows: [{ id: 'row_beta_1', kind: 'part', occurrences: ['occ_b1'] }],
  places: [{ id: 'top-face', at: [0, 0, 140] }],
};

const GAMMA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [
    { id: 'mode', values: [{ code: 'FI', default: true }, { code: 'FL' }] },
  ],
  dimensions: [
    { id: 'build_x', min: 250, max: 400, step: 50, default: 300 },
  ],
  sections: [],
  rows: [{ id: 'row_gamma_1', kind: 'part', occurrences: ['occ_g1'] }],
  places: [{ id: 'rear-rail', occurrence: 'occ_g_rail', referenceBounds: { min: [-140, 0, -10], max: [140, 20, 10] } }],
};

const DELTA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [{ id: 'style', values: [{ code: 'S', default: true }] }],
  sections: [],
  rows: [{ id: 'row_delta_1', kind: 'part', occurrences: ['occ_d1'] }],
  places: [{ id: 'pad-top', at: [0, 0, 20] }],
};

const EPSILON_MATRIX: MatrixDocument = {
  version: 1,
  axes: [{ id: 'build', values: [{ code: 'STD', default: true }] }],
  sections: [],
  rows: [{ id: 'row_eps_1', kind: 'part', occurrences: ['occ_e1'] }],
  places: [{ id: 'plate-top', at: [0, 0, -227] }],
};

const PAIR_ALPHA_BETA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'beta'],
  rules: [
    { cells: { 'alpha.tier': { '44': 'need' } }, reason: 'Beta fits the 44 tier only.' },
    { when: { 'alpha.door': ['E'] }, cells: { 'beta.front': { O: 'need' } }, reason: 'Overlap door requires overhang front.' },
    { when: { 'alpha.door': ['F', 'N'] }, cells: { 'beta.front': { F: 'need' } }, reason: 'Flush door or open front requires flush front.' },
    { target: { project: 'alpha', group: 'rear-adjusters' }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'Beta replaces rear adjusters.' },
  ],
  follow: [{ target: 'beta.front', from: 'alpha.door', exhaustive: true, label: 'Follows Alpha Door' }],
  sizes: [
    { equal: ['alpha.build_x', 'beta.build_x'], min: 150, max: 600, step: 50, snap: true },
    { equal: ['alpha.build_y', 'beta.build_y'], min: 150, max: 600, step: 50, snap: true },
  ],
  align: [{ a: { project: 'alpha', datum: { z: 'z_top_outer' } }, b: { project: 'beta', place: 'top-face' } }],
};

const PAIR_ALPHA_GAMMA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'gamma'],
  rules: [
    { when: { 'alpha.family': ['FI'] }, cells: { 'gamma.mode': { FI: 'need' } }, reason: 'Gamma mode matches alpha family.' },
    { when: { 'alpha.family': ['FL'] }, cells: { 'gamma.mode': { FL: 'need' } }, reason: 'Gamma mode matches alpha family.' },
  ],
  sizes: [
    { equal: ['alpha.build_x', 'gamma.build_x'], min: 250, max: 400, step: 50, snap: true },
  ],
  align: [{ a: { project: 'alpha', place: 'rear-rail' }, b: { project: 'gamma', place: 'rear-rail' }, span: { axis: 'x', minLengthMm: 240 } }],
};

const PAIR_ALPHA_DELTA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'delta'],
  rules: [
    { cells: { 'alpha.tier': { '20': 'need' } }, reason: 'Delta fits the 20 tier only.' },
  ],
  align: [{ a: { project: 'alpha', places: ['corner-1', 'corner-2', 'corner-3', 'corner-4'] }, b: { project: 'delta', place: 'pad-top', repeat: true } }],
};

const PAIR_BETA_DELTA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['beta', 'delta'],
  rules: [
    { cells: { pair: { both: 'out' } }, reason: 'Beta and Delta occupy the same exterior faces.' },
  ],
};

const PAIR_ALPHA_EPSILON: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'epsilon'],
  rules: [
    { cells: { 'alpha.family': { FI: 'need' } }, reason: 'Epsilon requires FI family.' },
    { target: { project: 'alpha', group: 'rear-adjusters' }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'Epsilon also replaces rear adjusters.' },
  ],
  sizes: [
    { dim: 'alpha.build_x', min: 300, max: 300, reason: 'Epsilon is fixed at 300 mm.' },
  ],
  align: [{ a: { project: 'alpha', datum: { z: 'z_bot_inner' } }, b: { project: 'epsilon', place: 'plate-top' } }],
};

const SELECTION_PROJECTS: Record<string, SelectionProjectInfo> = {
  alpha: { label: 'Alpha', matrix: ALPHA_MATRIX },
  beta: { label: 'Beta', standalone: false, matrix: BETA_MATRIX },
  gamma: { label: 'Gamma', matrix: GAMMA_MATRIX },
  delta: { label: 'Delta', matrix: DELTA_MATRIX },
  epsilon: { label: 'Epsilon', matrix: EPSILON_MATRIX },
};

const PAIR_INDEX = Object.fromEntries(
  [PAIR_ALPHA_BETA, PAIR_ALPHA_GAMMA, PAIR_ALPHA_DELTA, PAIR_BETA_DELTA, PAIR_ALPHA_EPSILON]
    .map(doc => [`${doc.projects[0]}+${doc.projects[1]}`, summarizePairMatrix(doc)]),
);

test('evaluateSelection is completely order-independent across all pairs and triples', () => {
  const ids = Object.keys(SELECTION_PROJECTS);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = at(ids, i), b = at(ids, j);
      assert.deepEqual(
        evaluateSelection([a, b], PAIR_INDEX, SELECTION_PROJECTS),
        evaluateSelection([b, a], PAIR_INDEX, SELECTION_PROJECTS),
        `pair order symmetry failed for ${a} and ${b}`,
      );
    }
  }
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      for (let k = j + 1; k < ids.length; k++) {
        const a = at(ids, i), b = at(ids, j), c = at(ids, k);
        const ref = evaluateSelection([a, b, c], PAIR_INDEX, SELECTION_PROJECTS);
        for (const perm of [[a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]) {
          assert.deepEqual(evaluateSelection(perm, PAIR_INDEX, SELECTION_PROJECTS), ref, `triple order symmetry failed for ${perm.join(',')}`);
        }
      }
    }
  }
});

test('evaluateSelection enforces standalone, explicit lockout, bridge connectivity, option/size intersection, and competing replacements', () => {
  const aloneAlpha = evaluateSelection(['alpha'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(aloneAlpha.ok, true);

  const aloneBeta = evaluateSelection(['beta'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(aloneBeta.ok, false);
  assert.equal(aloneBeta.code, 'standalone');
  assert.deepEqual(aloneBeta.partnerIds, ['alpha']);
  assert.match(aloneBeta.reason, /Alpha/);

  const incompatible = evaluateSelection(['beta', 'delta'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(incompatible.ok, false);
  assert.equal(incompatible.code, 'incompatible');
  assert.match(incompatible.reason, /same exterior faces/);

  const disconnected = evaluateSelection(['gamma', 'delta'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(disconnected.ok, false);
  assert.equal(disconnected.code, 'disconnected');
  assert.deepEqual(disconnected.bridgeIds, ['alpha']);
  assert.match(disconnected.reason, /Alpha/);

  const bridged = evaluateSelection(['alpha', 'gamma', 'delta'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(bridged.ok, true);

  const optionConflictPairs = {
    'alpha+beta': summarizePairMatrix(PAIR_ALPHA_BETA),
    'alpha+delta': summarizePairMatrix(PAIR_ALPHA_DELTA),
  };
  const emptyOptions = evaluateSelection(['alpha', 'beta', 'delta'], optionConflictPairs, SELECTION_PROJECTS);
  assert.equal(emptyOptions.ok, false);
  assert.equal(emptyOptions.code, 'options');
  assert.match(emptyOptions.reason, /44 tier/);
  assert.match(emptyOptions.reason, /20 tier/);

  const competing = evaluateSelection(['alpha', 'beta', 'epsilon'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(competing.ok, false);
  assert.equal(competing.code, 'competing-replacement');
  assert.match(competing.reason, /Alpha/);
  assert.match(competing.reason, /Beta/);
  assert.match(competing.reason, /Epsilon/);

  const tightPair: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'delta'],
    sizes: [{ dim: 'alpha.build_x', min: 400, max: 500, reason: 'Delta needs at least 400 mm.' }],
    align: [{ a: { project: 'alpha', place: 'corner-1' }, b: { project: 'delta', place: 'pad-top' } }],
  };
  const sizeConflict = evaluateSelection(
    ['alpha', 'delta', 'epsilon'],
    { 'alpha+delta': summarizePairMatrix(tightPair), 'alpha+epsilon': summarizePairMatrix(PAIR_ALPHA_EPSILON) },
    SELECTION_PROJECTS,
  );
  assert.equal(sizeConflict.ok, false);
  assert.equal(sizeConflict.code, 'sizes');
  assert.match(sizeConflict.reason, /300 mm/);
  assert.match(sizeConflict.reason, /400 mm/);

  const tooMany = Array.from({ length: 17 }, (_, i) => `p${i}`);
  const manyProjects = Object.fromEntries(tooMany.map(id => [id, { label: id }]));
  assert.equal(evaluateSelection(tooMany, {}, manyProjects).code, 'limit');
});

test('canUntickMember refuses removing a required or connecting project with a plain reason', () => {
  const dropRequired = canUntickMember(['alpha', 'beta'], 'alpha', PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(dropRequired.ok, false);
  assert.match(dropRequired.reason, /Beta/);
  assert.match(dropRequired.reason, /Alpha/);

  const dropBridge = canUntickMember(['alpha', 'gamma', 'delta'], 'alpha', PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(dropBridge.ok, false);
  assert.match(dropBridge.reason, /Gamma/);
  assert.match(dropBridge.reason, /Delta/);

  const dropLeaf = canUntickMember(['alpha', 'gamma', 'delta'], 'delta', PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(dropLeaf.ok, true);
  assert.deepEqual(dropLeaf.remaining, ['alpha', 'gamma']);

  const dropLast = canUntickMember(['beta'], 'beta', PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(dropLast.ok, true);
  assert.deepEqual(dropLast.remaining, []);
});

test('solvePairOptions handles follow without deadlock, equal size links, initial narrowing, saved-link clashes, and part rules', () => {
  const initial = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { family: 'FI', tier: '20', door: 'E' }, size: { build_x: 300, build_y: 300, build_z: 250 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { front: 'F', handles: 'N' }, size: { build_x: 300, build_y: 300 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
  });
  assert.equal(initial.ok, true);
  assert.equal(initial.configs.alpha?.tier, '44', 'default tier narrows to 44');
  assert.equal(initial.configs.beta?.front, 'O', 'beta.front follows alpha.door = E');
  assert.ok(initial.notices.some(n => n.project === 'alpha' && n.field === 'tier' && n.to === '44'));
  assert.ok(initial.optionLocks.has('alpha.tier|20'));
  assert.match(initial.optionLocks.get('alpha.tier|20')?.reasons[0] ?? '', /44 tier/);
  assert.equal(initial.optionLocks.has('alpha.door|F'), false, 'follow prevents deadlocking alpha.door = F');
  assert.equal(initial.optionLocks.has('alpha.door|N'), false, 'follow prevents deadlocking alpha.door = N');
  assert.equal(initial.optionLocks.has('beta.front|F'), true, 'target side stays locked while alpha.door = E');
  assert.equal(initial.followCaptions.get('beta.front')?.label, 'Follows Alpha Door');
  assert.ok(initial.partEffects.alpha?.excludedGroups.has('rear-adjusters'));
  assert.ok(initial.partEffects.alpha?.excludedOccurrences.has('occ_a_adj_1'));

  const switched = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { family: 'FI', tier: '44', door: 'N' }, size: { build_x: 300, build_y: 300, build_z: 250 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { front: 'O', handles: 'N' }, size: { build_x: 350, build_y: 300 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
    changed: { project: 'beta', dim: 'build_x', value: 350 },
  });
  assert.equal(switched.ok, true);
  assert.equal(switched.configs.beta?.front, 'F', 'changing alpha.door to N moves beta.front to F');
  assert.equal(switched.sizes.alpha?.build_x, 350, 'equal size link propagates from beta back to alpha symmetrically');
  assert.equal(switched.sizes.beta?.build_x, 350);
  assert.deepEqual(switched.sizeConstraints.get('alpha.build_x')?.linkedTo, ['beta.build_x']);

  const savedLinkClash = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { family: 'FI', tier: '20', door: 'E' }, size: { build_x: 300, build_y: 300, build_z: 250 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { front: 'F', handles: 'N' }, size: { build_x: 350, build_y: 300 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
    preserveExplicit: true,
  });
  assert.equal(savedLinkClash.ok, false);
  assert.equal(savedLinkClash.configs.alpha?.tier, '20', 'saved-link clash never silently rewrites explicit option');
  assert.equal(savedLinkClash.configs.beta?.front, 'F');
  assert.ok(savedLinkClash.clashes.some(c => c.kind === 'option'));
  assert.ok(savedLinkClash.clashes.some(c => c.kind === 'size'));

  const occOverlapPair: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'gamma'],
    rules: [
      { target: { project: 'alpha', occurrences: ['occ_a_adj_2'] }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'Gamma replaces adjuster 2.' },
    ],
    extra: [
      { id: 'bridge-kit', name: 'Bridge kit', catalogueId: 'std-kit', quantity: 2, cells: { pair: { both: 'need' } } },
    ],
  };
  const overlapSolve = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { family: 'FI', tier: '44', door: 'E' }, size: { build_x: 300, build_y: 300, build_z: 250 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { front: 'O', handles: 'N' }, size: { build_x: 300, build_y: 300 } },
      { id: 'gamma', label: 'Gamma', matrix: GAMMA_MATRIX, config: { mode: 'FI' }, size: { build_x: 300 } },
    ],
    pairs: [PAIR_ALPHA_BETA, occOverlapPair],
  });
  assert.equal(overlapSolve.ok, false);
  assert.ok(overlapSolve.clashes.some(c => c.kind === 'competing-replacement'));
  assert.equal(overlapSolve.extraParts.length, 1);
  assert.equal(overlapSolve.extraParts[0]?.id, 'bridge-kit');
});

test('solveAlignGraph is order-independent, handles datums, spans, repeat stacks, 0.05 mm cycles, and floor centering', () => {
  const forward = solveAlignGraph({
    members: [
      { id: 'alpha', matrix: ALPHA_MATRIX, config: { family: 'FI' }, size: { build_z: 300 }, resolveDatum: (name, axis) => axis === 'z' && name === 'z_bot_inner' ? -390 : null },
      { id: 'epsilon', matrix: EPSILON_MATRIX, config: { build: 'STD' } },
    ],
    pairs: [PAIR_ALPHA_EPSILON],
    centerOnFloor: false,
  });
  const reverse = solveAlignGraph({
    members: [
      { id: 'epsilon', matrix: EPSILON_MATRIX, config: { build: 'STD' } },
      { id: 'alpha', matrix: ALPHA_MATRIX, config: { family: 'FI' }, size: { build_z: 300 }, resolveDatum: (name, axis) => axis === 'z' && name === 'z_bot_inner' ? -390 : null },
    ],
    pairs: [PAIR_ALPHA_EPSILON],
    centerOnFloor: false,
  });
  assert.equal(forward.ok, true);
  assert.deepEqual(forward, reverse, 'order of members must produce identical transforms');
  assert.equal(forward.placements.epsilon?.[0]?.[14], -163, 'dz = -390 - (-227) = -163 mm');

  const repeatBeforePartner: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['aa-pad', 'zz-chassis'],
    align: [{
      a: { project: 'zz-chassis', places: ['corner-1', 'corner-2', 'corner-3', 'corner-4'] },
      b: { project: 'aa-pad', place: 'pad-top', repeat: true },
    }],
  };
  const repeated = solveAlignGraph({
    members: [
      { id: 'aa-pad', matrix: DELTA_MATRIX, bounds: { min: [-10, -10, 0], max: [10, 10, 20] } },
      { id: 'zz-chassis', matrix: ALPHA_MATRIX, bounds: { min: [-100, -100, 0], max: [100, 100, 200] } },
    ],
    pairs: [repeatBeforePartner],
    centerOnFloor: true,
  });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.placements['aa-pad']?.length, 4, 'repeat: true gets 4 transforms even when its id sorts first');
  assert.equal(repeated.placements['zz-chassis']?.length, 1);
  assert.equal(repeated.repeatCounts['aa-pad'], 4);
  assert.ok(Math.abs((repeated.bounds?.min[2] ?? 99)) < 1e-6, 'combined bounding box sits on Z = 0');
  assert.ok(Math.abs(((repeated.bounds?.min[0] ?? 0) + (repeated.bounds?.max[0] ?? 0))) < 1e-6, 'combined bounding box is centered on X = 0');
  assert.ok(Math.abs(((repeated.bounds?.min[1] ?? 0) + (repeated.bounds?.max[1] ?? 0))) < 1e-6, 'combined bounding box is centered on Y = 0');

  const spanTooShort = solveAlignGraph({
    members: [
      { id: 'alpha', matrix: ALPHA_MATRIX, resolveOccurrenceBounds: () => ({ min: [-100, 140, -10], max: [100, 160, 10] }) },
      { id: 'gamma', matrix: GAMMA_MATRIX },
    ],
    pairs: [PAIR_ALPHA_GAMMA],
    centerOnFloor: false,
  });
  assert.equal(spanTooShort.ok, false);
  assert.match(spanTooShort.reason, /span|240/i);

  const cyclePairAB: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', at: [10, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const cyclePairBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    align: [{ a: { project: 'b', at: [0, 20, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const cycleWithinTol: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'c'],
    align: [{ a: { project: 'a', at: [10.03, 20, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const cycleOutsideTol: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'c'],
    align: [{ a: { project: 'a', at: [10.08, 20, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  assert.equal(solveAlignGraph({
    members: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    pairs: [cyclePairAB, cyclePairBC, cycleWithinTol],
    centerOnFloor: false,
  }).ok, true, 'cycle error of 0.03 mm passes within 0.05 mm tolerance');

  const badCycle = solveAlignGraph({
    members: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    pairs: [cyclePairAB, cyclePairBC, cycleOutsideTol],
    centerOnFloor: false,
  });
  assert.equal(badCycle.ok, false, 'cycle error of 0.08 mm exceeds 0.05 mm tolerance');
  assert.match(badCycle.reason, /0\.08|cycle|tolerance/i);

  const disconnected = solveAlignGraph({
    members: [{ id: 'a' }, { id: 'b' }],
    pairs: [],
    centerOnFloor: false,
  });
  assert.equal(disconnected.ok, false);
  assert.match(disconnected.reason, /a|b|align/i);
});

test('multi-column default narrowing adjusts all axes constrained by a single rule', () => {
  const matA: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'tier', values: [{ code: '20', default: true }, { code: '44' }] },
      { id: 'lid', values: [{ code: 'Y', default: true }, { code: 'N' }] },
    ],
    sections: [],
    rows: [],
  };
  const matB: MatrixDocument = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'S', default: true }] }],
    sections: [],
    rows: [],
  };
  const pair: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { cells: { 'a.tier': { '44': 'need' }, 'a.lid': { N: 'need' } }, reason: 'Requires 44 tier and lid omitted.' },
    ],
  };
  const res = solvePairOptions({
    members: [
      { id: 'a', matrix: matA, config: { tier: '20', lid: 'Y' } },
      { id: 'b', matrix: matB, config: { mode: 'S' } },
    ],
    pairs: [pair],
  });
  assert.equal(res.ok, true, 'single rule constraining two axes must narrow both defaults');
  assert.equal(res.configs.a?.tier, '44');
  assert.equal(res.configs.a?.lid, 'N');
});

test('evaluateSelection checks conditional options, conditional replacements, conditional aligns, and disjoint snap grids', () => {
  const matA: MatrixDocument = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'X' }, { code: 'Y' }] }],
    dimensions: [{ id: 'len', min: 100, max: 400, step: 50, default: 200, snap: true }],
    sections: [],
    rows: [{ id: 'row_shared', kind: 'part', occurrences: ['occ_1'] }],
  };
  const matB: MatrixDocument = {
    version: 1,
    axes: [{ id: 'style', values: [{ code: 'P' }, { code: 'M' }] }],
    dimensions: [{ id: 'len', min: 125, max: 425, step: 50, default: 225, snap: true }],
    sections: [],
    rows: [],
  };
  const matC: MatrixDocument = {
    version: 1,
    axes: [{ id: 'trim', values: [{ code: '1' }, { code: '2' }] }],
    sections: [],
    rows: [],
  };
  const projs: Record<string, SelectionProjectInfo> = {
    a: { label: 'A', matrix: matA },
    b: { label: 'B', matrix: matB },
    c: { label: 'C', matrix: matC },
  };

  const pABCond: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.mode': ['X'] }, cells: { 'b.style': { P: 'need' } }, reason: 'X needs P.' },
      { when: { 'a.mode': ['Y'] }, cells: { 'b.style': { M: 'need' } }, reason: 'Y needs M.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pACCond: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'c'],
    rules: [{ cells: { 'a.mode': { X: 'need' } }, reason: 'C needs X.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const pBCCond: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    rules: [{ cells: { 'b.style': { M: 'need' } }, reason: 'C needs M.' }],
    align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const noLegalConfig = evaluateSelection(
    ['a', 'b', 'c'],
    {
      'a+b': summarizePairMatrix(pABCond),
      'a+c': summarizePairMatrix(pACCond),
      'b+c': summarizePairMatrix(pBCCond),
    },
    projs,
  );
  assert.equal(noLegalConfig.ok, false, 'conditional option contradiction across three projects must be refused');
  assert.equal(noLegalConfig.code, 'options');

  const pABMutExRep: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { target: { project: 'a', row: 'row_shared' }, cells: { 'a.mode': { X: 'out' } }, replaces: true, reason: 'B replaces row_shared on X.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pACMutExRep: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'c'],
    rules: [
      { target: { project: 'a', row: 'row_shared' }, cells: { 'a.mode': { Y: 'out' } }, replaces: true, reason: 'C replaces row_shared on Y.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const mutExRep = evaluateSelection(
    ['a', 'b', 'c'],
    { 'a+b': summarizePairMatrix(pABMutExRep), 'a+c': summarizePairMatrix(pACMutExRep) },
    projs,
  );
  assert.equal(mutExRep.ok, true, 'mutually exclusive conditional replacements on the same row remain valid');

  const pABCondAlign: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.mode': { Y: 'need' } }, reason: 'Only Y is legal.' }],
    align: [{ when: { 'a.mode': ['X'] }, a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const deadAlign = evaluateSelection(['a', 'b'], { 'a+b': summarizePairMatrix(pABCondAlign) }, projs);
  assert.equal(deadAlign.ok, false, 'align rule whose when condition cannot be satisfied must not count as connected');
  assert.equal(deadAlign.code, 'disconnected');

  const pABDisjointSnap: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ equal: ['a.len', 'b.len'], reason: 'Shared length.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.equal(
    evaluateSelection(['a', 'b'], { 'a+b': summarizePairMatrix(pABDisjointSnap) }, projs).code,
    'sizes',
    'disjoint snap grids (100 step 50 vs 125 step 50) must be refused in picker',
  );
  const solvedDisjoint = solvePairOptions({
    members: [
      { id: 'a', matrix: matA, config: { mode: 'X' }, size: { len: 200 } },
      { id: 'b', matrix: matB, config: { style: 'P' }, size: { len: 225 } },
    ],
    pairs: [pABDisjointSnap],
  });
  assert.equal(solvedDisjoint.ok, false, 'disjoint snap grids must clash in solver');
  assert.ok(solvedDisjoint.clashes.some(c => c.kind === 'size'));

  const matA2: MatrixDocument = {
    ...matA,
    dimensions: [{ id: 'len', min: 100, max: 400, step: 50, default: 200, snap: true }],
  };
  const offGridLink = solvePairOptions({
    members: [{ id: 'a', matrix: matA2, config: { mode: 'X' }, size: { len: 225 } }],
    pairs: [],
    preserveExplicit: true,
  });
  assert.equal(offGridLink.ok, false, 'saved-link validation must catch off-grid snapped dimension values');
  assert.ok(offGridLink.clashes.some(c => c.kind === 'size'));
});

test('solveAlignGraph caps cycle tolerance at 0.05 mm and supports chained repeated placements', () => {
  const pairAB: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', at: [10, 0, 0] }, b: { project: 'b', at: [0, 0, 0] }, toleranceMm: 1 }],
  };
  const pairBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    align: [{ a: { project: 'b', at: [0, 20, 0] }, b: { project: 'c', at: [0, 0, 0] }, toleranceMm: 1 }],
  };
  const pairACLoose: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'c'],
    align: [{ a: { project: 'a', at: [10.5, 20, 0] }, b: { project: 'c', at: [0, 0, 0] }, toleranceMm: 1 }],
  };
  const cycleRes = solveAlignGraph({
    members: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    pairs: [pairAB, pairBC, pairACLoose],
    centerOnFloor: false,
  });
  assert.equal(cycleRes.ok, false, 'authored toleranceMm cannot loosen the 0.05 mm cycle limit');

  const matPad: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [
      { id: 'top', at: [0, 0, 20] },
      { id: 'bottom', at: [0, 0, 0] },
    ],
  };
  const matCap: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [{ id: 'seat', at: [0, 0, 5] }],
  };
  const pChassisPad: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'pad'],
    align: [{
      a: { project: 'alpha', places: ['corner-1', 'corner-2', 'corner-3', 'corner-4'] },
      b: { project: 'pad', place: 'top', repeat: true },
    }],
  };
  const pPadCap: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['cap', 'pad'],
    align: [{
      a: { project: 'pad', place: 'bottom' },
      b: { project: 'cap', place: 'seat', repeat: true },
    }],
  };
  const chained = solveAlignGraph({
    members: [
      { id: 'alpha', matrix: ALPHA_MATRIX },
      { id: 'pad', matrix: matPad },
      { id: 'cap', matrix: matCap },
    ],
    pairs: [pChassisPad, pPadCap],
    centerOnFloor: false,
  });
  assert.equal(chained.ok, true, 'chained repeated members must resolve from their repeated partner placements');
  assert.equal(chained.placements.pad?.length, 4);
  assert.equal(chained.placements.cap?.length, 4);
  assert.equal(chained.repeatCounts.cap, 4);
  assert.equal(chained.placements.cap?.[0]?.[12], -100);
  assert.equal(chained.placements.cap?.[0]?.[14], -25);
});

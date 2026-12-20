import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.js';
import { dimensionCode } from './dimensions.js';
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
  type ResolvedPairExtraPart,
  type SelectionProjectInfo,
} from './pair-solver.js';

const ALPHA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [
    { id: 'layout', values: [{ code: 'A', default: true }, { code: 'B' }] },
    { id: 'grade', values: [{ code: 'S', default: true }, { code: 'L' }] },
    { id: 'edge', values: [{ code: 'R', default: true }, { code: 'S' }, { code: 'N' }] },
  ],
  dimensions: [
    { id: 'span_x', min: 120, max: 480, step: 40, default: 240 },
    { id: 'span_y', min: 120, max: 480, step: 40, default: 240 },
    { id: 'span_z', min: 160, max: 400, step: 40, default: 200 },
  ],
  sections: [],
  rows: [
    { id: 'row_a', kind: 'part', occurrences: ['occ_a_1', 'occ_a_2'] },
    { id: 'row_keep', kind: 'part', occurrences: ['occ_a_keep'] },
  ],
  partGroups: {
    'group-k': ['occ_a_k1', 'occ_a_k2'],
  },
  places: [
    { id: 'slot-a', at: [15, -35, 10] },
    { id: 'slot-b', at: [95, 20, 40] },
    { id: 'slot-c', at: [-45, 70, 5] },
    { id: 'span-ref', occurrence: 'occ_a_ref', referenceBounds: { min: [-120, 100, -8], max: [120, 116, 8] } },
  ],
  seats: [
    { id: 'legacy-mount', at: [0, 0, 50] },
  ],
};

const BETA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [
    { id: 'trim', values: [{ code: 'W', default: true }, { code: 'T' }] },
    { id: 'grips', values: [{ code: 'N', default: true }, { code: 'S' }] },
  ],
  dimensions: [
    { id: 'span_x', min: 120, max: 480, step: 40, default: 240 },
    { id: 'span_y', min: 120, max: 480, step: 40, default: 240 },
  ],
  sections: [],
  rows: [{ id: 'row_beta_1', kind: 'part', occurrences: ['occ_b1'] }],
  places: [{ id: 'upper-face', at: [0, 0, 90] }],
};

const GAMMA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [
    { id: 'mode', values: [{ code: 'A', default: true }, { code: 'B' }] },
  ],
  dimensions: [
    { id: 'span_x', min: 200, max: 360, step: 40, default: 240 },
  ],
  sections: [],
  rows: [{ id: 'row_gamma_1', kind: 'part', occurrences: ['occ_g1'] }],
  places: [{ id: 'span-ref', occurrence: 'occ_g_ref', referenceBounds: { min: [-110, 0, -8], max: [110, 16, 8] } }],
};

const DELTA_MATRIX: MatrixDocument = {
  version: 1,
  axes: [{ id: 'style', values: [{ code: 'S', default: true }] }],
  sections: [],
  rows: [{ id: 'row_delta_1', kind: 'part', occurrences: ['occ_d1'] }],
  places: [{ id: 'mount-a', at: [0, 0, 16] }],
};

const EPSILON_MATRIX: MatrixDocument = {
  version: 1,
  axes: [{ id: 'edition', values: [{ code: 'STD', default: true }] }],
  sections: [],
  rows: [{ id: 'row_eps_1', kind: 'part', occurrences: ['occ_e1'] }],
  places: [{ id: 'deck-top', at: [0, 0, -145] }],
};

const PAIR_ALPHA_BETA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'beta'],
  rules: [
    { cells: { 'alpha.grade': { L: 'need' } }, reason: 'Beta fits the L grade only.' },
    { when: { 'alpha.edge': ['R'] }, cells: { 'beta.trim': { W: 'need' } }, reason: 'Raised edge requires wide trim.' },
    { when: { 'alpha.edge': ['S', 'N'] }, cells: { 'beta.trim': { T: 'need' } }, reason: 'Straight or open edge requires tight trim.' },
    { target: { project: 'alpha', group: 'group-k' }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'Beta replaces group K.' },
  ],
  follow: [{ target: 'beta.trim', from: 'alpha.edge', exhaustive: true, label: 'Follows Alpha Edge' }],
  sizes: [
    { equal: ['alpha.span_x', 'beta.span_x'], min: 120, max: 480, step: 40, snap: true },
    { equal: ['alpha.span_y', 'beta.span_y'], min: 120, max: 480, step: 40, snap: true },
  ],
  align: [{ a: { project: 'alpha', datum: { z: 'datum_upper' } }, b: { project: 'beta', place: 'upper-face' } }],
};

const PAIR_ALPHA_GAMMA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'gamma'],
  rules: [
    { when: { 'alpha.layout': ['A'] }, cells: { 'gamma.mode': { A: 'need' } }, reason: 'Gamma mode matches alpha layout.' },
    { when: { 'alpha.layout': ['B'] }, cells: { 'gamma.mode': { B: 'need' } }, reason: 'Gamma mode matches alpha layout.' },
  ],
  sizes: [
    { equal: ['alpha.span_x', 'gamma.span_x'], min: 200, max: 360, step: 40, snap: true },
  ],
  align: [{ a: { project: 'alpha', place: 'span-ref' }, b: { project: 'gamma', place: 'span-ref' }, span: { axis: 'x', minLengthMm: 180 } }],
};

const PAIR_ALPHA_DELTA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'delta'],
  rules: [
    { cells: { 'alpha.grade': { S: 'need' } }, reason: 'Delta fits the S grade only.' },
  ],
  align: [{ a: { project: 'alpha', places: ['slot-a', 'slot-b', 'slot-c'] }, b: { project: 'delta', place: 'mount-a', repeat: true } }],
};

const PAIR_BETA_DELTA: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['beta', 'delta'],
  rules: [
    { cells: { pair: { both: 'out' } }, reason: 'Beta and Delta occupy the same region.' },
  ],
};

const PAIR_ALPHA_EPSILON: PairMatrixDocument = {
  format: PAIR_MATRIX_FORMAT,
  projects: ['alpha', 'epsilon'],
  rules: [
    { cells: { 'alpha.layout': { A: 'need' } }, reason: 'Epsilon requires layout A.' },
    { target: { project: 'alpha', group: 'group-k' }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'Epsilon also replaces group K.' },
  ],
  sizes: [
    { dim: 'alpha.span_x', min: 240, max: 240, reason: 'Epsilon is fixed at 240 mm.' },
  ],
  align: [{ a: { project: 'alpha', datum: { z: 'datum_lower' } }, b: { project: 'epsilon', place: 'deck-top' } }],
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
  assert.match(incompatible.reason, /same region/);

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
  assert.match(emptyOptions.reason, /L grade/);
  assert.match(emptyOptions.reason, /S grade/);

  const competing = evaluateSelection(['alpha', 'beta', 'epsilon'], PAIR_INDEX, SELECTION_PROJECTS);
  assert.equal(competing.ok, false);
  assert.equal(competing.code, 'competing-replacement');
  assert.match(competing.reason, /Alpha/);
  assert.match(competing.reason, /Beta/);
  assert.match(competing.reason, /Epsilon/);

  const tightPair: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'delta'],
    sizes: [{ dim: 'alpha.span_x', min: 320, max: 400, reason: 'Delta needs at least 320 mm.' }],
    align: [{ a: { project: 'alpha', place: 'slot-a' }, b: { project: 'delta', place: 'mount-a' } }],
  };
  const sizeConflict = evaluateSelection(
    ['alpha', 'delta', 'epsilon'],
    { 'alpha+delta': summarizePairMatrix(tightPair), 'alpha+epsilon': summarizePairMatrix(PAIR_ALPHA_EPSILON) },
    SELECTION_PROJECTS,
  );
  assert.equal(sizeConflict.ok, false);
  assert.equal(sizeConflict.code, 'sizes');
  assert.match(sizeConflict.reason, /240 mm/);
  assert.match(sizeConflict.reason, /320 mm/);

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
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { layout: 'A', grade: 'S', edge: 'R' }, size: { span_x: 240, span_y: 240, span_z: 200 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { trim: 'T', grips: 'N' }, size: { span_x: 240, span_y: 240 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
  });
  assert.equal(initial.ok, true);
  assert.equal(initial.configs.alpha?.grade, 'L', 'default grade narrows to L');
  assert.equal(initial.configs.beta?.trim, 'W', 'beta.trim follows alpha.edge = R');
  assert.ok(initial.notices.some(n => n.project === 'alpha' && n.field === 'grade' && n.to === 'L'));
  assert.ok(initial.optionLocks.has('alpha.grade|S'));
  assert.match(initial.optionLocks.get('alpha.grade|S')?.reasons[0] ?? '', /L grade/);
  assert.equal(initial.optionLocks.has('alpha.edge|S'), false, 'follow prevents deadlocking alpha.edge = S');
  assert.equal(initial.optionLocks.has('alpha.edge|N'), false, 'follow prevents deadlocking alpha.edge = N');
  assert.equal(initial.optionLocks.has('beta.trim|T'), true, 'target side stays locked while alpha.edge = R');
  assert.equal(initial.followCaptions.get('beta.trim')?.label, 'Follows Alpha Edge');
  assert.ok(initial.partEffects.alpha?.excludedGroups.has('group-k'));
  assert.ok(initial.partEffects.alpha?.excludedOccurrences.has('occ_a_k1'));

  const edgeSwitched = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { layout: 'A', grade: 'L', edge: 'R' }, size: { span_x: 240, span_y: 240, span_z: 200 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { trim: 'W', grips: 'N' }, size: { span_x: 240, span_y: 240 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
    changed: { project: 'alpha', axis: 'edge', value: 'N' },
  });
  assert.equal(edgeSwitched.ok, true);
  assert.equal(edgeSwitched.configs.beta?.trim, 'T', 'changing alpha.edge to N moves beta.trim to T');

  const switched = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { layout: 'A', grade: 'L', edge: 'N' }, size: { span_x: 240, span_y: 240, span_z: 200 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { trim: 'T', grips: 'N' }, size: { span_x: 240, span_y: 240 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
    changed: { project: 'beta', dim: 'span_x', value: 280 },
  });
  assert.equal(switched.ok, true);
  assert.equal(switched.configs.beta?.trim, 'T');
  assert.equal(switched.sizes.alpha?.span_x, 280, 'equal size link propagates from beta back to alpha symmetrically');
  assert.equal(switched.sizes.beta?.span_x, 280);
  assert.deepEqual(switched.sizeConstraints.get('alpha.span_x')?.linkedTo, ['beta.span_x']);

  const savedLinkClash = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { layout: 'A', grade: 'S', edge: 'R' }, size: { span_x: 240, span_y: 240, span_z: 200 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { trim: 'T', grips: 'N' }, size: { span_x: 280, span_y: 240 } },
    ],
    pairs: [PAIR_ALPHA_BETA],
    preserveExplicit: true,
  });
  assert.equal(savedLinkClash.ok, false);
  assert.equal(savedLinkClash.configs.alpha?.grade, 'S', 'saved-link clash never silently rewrites explicit option');
  assert.equal(savedLinkClash.configs.beta?.trim, 'T');
  assert.ok(savedLinkClash.clashes.some(c => c.kind === 'option'));
  assert.ok(savedLinkClash.clashes.some(c => c.kind === 'size'));

  const occOverlapPair: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'gamma'],
    rules: [
      { target: { project: 'alpha', occurrences: ['occ_a_k2'] }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'Gamma replaces k2.' },
    ],
    extra: [
      { id: 'bridge-kit', name: 'Bridge kit', catalogueId: 'std-kit', quantity: 2, cells: { pair: { both: 'need' } } },
    ],
  };
  const overlapSolve = solvePairOptions({
    members: [
      { id: 'alpha', label: 'Alpha', matrix: ALPHA_MATRIX, config: { layout: 'A', grade: 'L', edge: 'R' }, size: { span_x: 240, span_y: 240, span_z: 200 } },
      { id: 'beta', label: 'Beta', matrix: BETA_MATRIX, config: { trim: 'W', grips: 'N' }, size: { span_x: 240, span_y: 240 } },
      { id: 'gamma', label: 'Gamma', matrix: GAMMA_MATRIX, config: { mode: 'A' }, size: { span_x: 240 } },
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
      { id: 'alpha', matrix: ALPHA_MATRIX, config: { layout: 'A' }, size: { span_z: 240 }, resolveDatum: (name, axis) => axis === 'z' && name === 'datum_lower' ? -260 : null },
      { id: 'epsilon', matrix: EPSILON_MATRIX, config: { edition: 'STD' } },
    ],
    pairs: [PAIR_ALPHA_EPSILON],
    centerOnFloor: false,
  });
  const reverse = solveAlignGraph({
    members: [
      { id: 'epsilon', matrix: EPSILON_MATRIX, config: { edition: 'STD' } },
      { id: 'alpha', matrix: ALPHA_MATRIX, config: { layout: 'A' }, size: { span_z: 240 }, resolveDatum: (name, axis) => axis === 'z' && name === 'datum_lower' ? -260 : null },
    ],
    pairs: [PAIR_ALPHA_EPSILON],
    centerOnFloor: false,
  });
  assert.equal(forward.ok, true);
  assert.deepEqual(forward, reverse, 'order of members must produce identical transforms');
  assert.equal(forward.placements.epsilon?.[0]?.[14], -115, 'dz = -260 - (-145) = -115 mm');

  const repeatBeforePartner: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['aa-item', 'zz-item'],
    align: [{
      a: { project: 'zz-item', places: ['slot-a', 'slot-b', 'slot-c'] },
      b: { project: 'aa-item', place: 'mount-a', repeat: true },
    }],
  };
  const repeated = solveAlignGraph({
    members: [
      { id: 'aa-item', matrix: DELTA_MATRIX, bounds: { min: [-7, -5, 0], max: [9, 11, 16] } },
      { id: 'zz-item', matrix: ALPHA_MATRIX, bounds: { min: [-50, -40, 0], max: [100, 75, 130] } },
    ],
    pairs: [repeatBeforePartner],
    centerOnFloor: true,
  });
  assert.equal(repeated.ok, true);
  assert.equal(repeated.placements['aa-item']?.length, 3, 'repeat: true gets 3 transforms even when its id sorts first');
  assert.equal(repeated.placements['zz-item']?.length, 1);
  assert.equal(repeated.repeatCounts['aa-item'], 3);
  assert.ok(Math.abs((repeated.bounds?.min[2] ?? 99)) < 1e-6, 'combined bounding box sits on Z = 0');
  assert.ok(Math.abs(((repeated.bounds?.min[0] ?? 0) + (repeated.bounds?.max[0] ?? 0))) < 1e-6, 'combined bounding box is centered on X = 0');
  assert.ok(Math.abs(((repeated.bounds?.min[1] ?? 0) + (repeated.bounds?.max[1] ?? 0))) < 1e-6, 'combined bounding box is centered on Y = 0');

  const spanTooShort = solveAlignGraph({
    members: [
      { id: 'alpha', matrix: ALPHA_MATRIX, resolveOccurrenceBounds: () => ({ min: [-70, 100, -8], max: [70, 116, 8] }) },
      { id: 'gamma', matrix: GAMMA_MATRIX },
    ],
    pairs: [PAIR_ALPHA_GAMMA],
    centerOnFloor: false,
  });
  assert.equal(spanTooShort.ok, false);
  assert.match(spanTooShort.reason, /span|180/i);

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
      { id: 'grade', values: [{ code: 'S', default: true }, { code: 'L' }] },
      { id: 'cap', values: [{ code: 'Y', default: true }, { code: 'N' }] },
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
      { cells: { 'a.grade': { L: 'need' }, 'a.cap': { N: 'need' } }, reason: 'Requires L grade and cap omitted.' },
    ],
  };
  const res = solvePairOptions({
    members: [
      { id: 'a', matrix: matA, config: { grade: 'S', cap: 'Y' } },
      { id: 'b', matrix: matB, config: { mode: 'S' } },
    ],
    pairs: [pair],
  });
  assert.equal(res.ok, true, 'single rule constraining two axes must narrow both defaults');
  assert.equal(res.configs.a?.grade, 'L');
  assert.equal(res.configs.a?.cap, 'N');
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

  const matMid: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [
      { id: 'in-port', at: [0, 0, 20] },
      { id: 'out-port', at: [0, 0, 0] },
    ],
  };
  const matLeaf: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [{ id: 'join', at: [0, 0, 5] }],
  };
  const pAlphaMid: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['alpha', 'mid'],
    align: [{
      a: { project: 'alpha', places: ['slot-a', 'slot-b', 'slot-c'] },
      b: { project: 'mid', place: 'in-port', repeat: true },
    }],
  };
  const pMidLeaf: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['leaf', 'mid'],
    align: [{
      a: { project: 'mid', place: 'out-port' },
      b: { project: 'leaf', place: 'join', repeat: true },
    }],
  };
  const chained = solveAlignGraph({
    members: [
      { id: 'alpha', matrix: ALPHA_MATRIX },
      { id: 'mid', matrix: matMid },
      { id: 'leaf', matrix: matLeaf },
    ],
    pairs: [pAlphaMid, pMidLeaf],
    centerOnFloor: false,
  });
  assert.equal(chained.ok, true, 'chained repeated members must resolve from their repeated partner placements');
  assert.equal(chained.placements.mid?.length, 3);
  assert.equal(chained.placements.leaf?.length, 3);
  assert.equal(chained.repeatCounts.leaf, 3);
  assert.equal(chained.placements.leaf?.[0]?.[12], 15);
  assert.equal(chained.placements.leaf?.[0]?.[14], -15);
});

test('edge cases: 13-axis align pruning, conditional size narrowing, group-vs-occ picker clash, missing occ bounds, snap origin parity, and multi-supplier repeats', () => {
  const axes13 = Array.from({ length: 13 }, (_, i) => ({ id: `x${i}`, values: [{ code: '0' }, { code: '1' }] }));
  const mat13: MatrixDocument = { version: 1, axes: axes13, sections: [], rows: [] };
  const matSimple: MatrixDocument = { version: 1, axes: [], sections: [], rows: [] };
  const when13 = Object.fromEntries(axes13.map(a => [`a.${a.id}`, ['1']]));
  const pair13: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ when: when13, a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const eval13 = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pair13) },
    { a: { label: 'A', matrix: mat13 }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(eval13.ok, true, 'valid alignment requiring the second value of 13 binary axes must not hit search cap');

  const matCondSz: MatrixDocument = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'X', default: true }, { code: 'Y' }] }],
    dimensions: [{ id: 'len', min: 5, max: 9, step: 1, default: 7 }],
    sections: [],
    rows: [],
  };
  const pairCondSz: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'a.len', when: { 'a.mode': ['X'] }, min: 10, reason: 'X needs at least 10 mm.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.equal(
    evaluateSelection(
      ['a', 'b'],
      { 'a+b': summarizePairMatrix(pairCondSz) },
      { a: { label: 'A', matrix: matCondSz }, b: { label: 'B', matrix: matSimple } },
    ).ok,
    true,
  );
  const narrowedSz = solvePairOptions({
    members: [
      { id: 'a', matrix: matCondSz, config: { mode: 'X' }, size: { len: 7 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pairCondSz],
  });
  assert.equal(narrowedSz.ok, true, 'default narrowing must switch option X to Y when X causes a conditional size clash');
  assert.equal(narrowedSz.configs.a?.mode, 'Y');
  assert.ok(narrowedSz.optionLocks.has('a.mode|X'), 'option X must remain locked out when it triggers an impossible size clash');

  const matGroup: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    partGroups: { g: ['occ_one'] },
  };
  const pGroupRep: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ target: { project: 'a', group: 'g' }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'B replaces group g.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pOccRep: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'c'],
    rules: [{ target: { project: 'a', occurrences: ['occ_one'] }, cells: { pair: { both: 'out' } }, replaces: true, reason: 'C replaces occ_one.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const groupVsOcc = evaluateSelection(
    ['a', 'b', 'c'],
    { 'a+b': summarizePairMatrix(pGroupRep), 'a+c': summarizePairMatrix(pOccRep) },
    { a: { label: 'A', matrix: matGroup }, b: { label: 'B', matrix: matSimple }, c: { label: 'C', matrix: matSimple } },
  );
  assert.equal(groupVsOcc.ok, false, 'picker must detect competing replacement between group g and occ_one');
  assert.equal(groupVsOcc.code, 'competing-replacement');

  const matMissingOcc: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [{ id: 'bar', occurrence: 'occ_missing' }],
  };
  const pairMissingOcc: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{
      a: { project: 'a', place: 'bar' },
      b: { project: 'b', at: [0, 0, 0] },
      span: { axis: 'x', minLengthMm: 180 },
    }],
  };
  const missingOccRes = solveAlignGraph({
    members: [
      { id: 'a', matrix: matMissingOcc, resolveOccurrenceBounds: () => null },
      { id: 'b', matrix: matSimple },
    ],
    pairs: [pairMissingOcc],
    centerOnFloor: false,
  });
  assert.equal(missingOccRes.ok, false, 'missing occurrence bounds on a place must refuse alignment instead of falling back to origin');

  const pairSnapNoMin: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'a.len', step: 10, snap: true }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pickerSnap = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pairSnapNoMin) },
    { a: { label: 'A', matrix: matCondSz }, b: { label: 'B', matrix: matSimple } },
  );
  const solverSnap = solvePairOptions({
    members: [
      { id: 'a', matrix: matCondSz, config: { mode: 'Y' }, size: { len: 7 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pairSnapNoMin],
  });
  assert.equal(pickerSnap.ok, solverSnap.ok, 'picker and solver must agree on snap origin when pair rule omits min');
  assert.equal(pickerSnap.ok, true);
  assert.equal(solverSnap.sizes.a?.len, 5);

  const matSupA: MatrixDocument = { version: 1, axes: [], sections: [], rows: [], places: [{ id: 'p', at: [0, 0, 0] }] };
  const matSupD: MatrixDocument = { version: 1, axes: [], sections: [], rows: [], places: [{ id: 'p', at: [100, 0, 0] }] };
  const matMidB: MatrixDocument = { version: 1, axes: [], sections: [], rows: [], places: [{ id: 'top', at: [0, 0, 10] }, { id: 'bot', at: [0, 0, 0] }] };
  const matLeafC: MatrixDocument = { version: 1, axes: [], sections: [], rows: [], places: [{ id: 'seat', at: [0, 0, 2] }] };
  const pAD: PairMatrixDocument = { format: PAIR_MATRIX_FORMAT, projects: ['a', 'd'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] };
  const pAB: PairMatrixDocument = { format: PAIR_MATRIX_FORMAT, projects: ['a', 'b'], align: [{ a: { project: 'a', place: 'p' }, b: { project: 'b', place: 'top', repeat: true } }] };
  const pBC: PairMatrixDocument = { format: PAIR_MATRIX_FORMAT, projects: ['b', 'c'], align: [{ a: { project: 'b', place: 'bot' }, b: { project: 'c', place: 'seat', repeat: true } }] };
  const pBD: PairMatrixDocument = { format: PAIR_MATRIX_FORMAT, projects: ['b', 'd'], align: [{ a: { project: 'd', place: 'p' }, b: { project: 'b', place: 'top', repeat: true } }] };
  const multiSup = solveAlignGraph({
    members: [
      { id: 'a', matrix: matSupA },
      { id: 'b', matrix: matMidB },
      { id: 'c', matrix: matLeafC },
      { id: 'd', matrix: matSupD },
    ],
    pairs: [pAD, pAB, pBC, pBD],
    centerOnFloor: false,
  });
  assert.equal(multiSup.ok, true);
  assert.equal(multiSup.placements.b?.length, 2);
  assert.equal(multiSup.placements.c?.length, 2, 'downstream repeated member C must receive copies from all suppliers of B');
  assert.equal(multiSup.repeatCounts.c, 2);
});

test('edge cases: 17-axis conditional size backjumping, conditional places narrowing, multi-place bounds, snap-origin shift, mixed aligns, and rigid multi-place refusal', () => {
  const axes17 = Array.from({ length: 17 }, (_, i) => ({
    id: `x${String(i).padStart(2, '0')}`,
    values: [{ code: '0', default: true }, { code: '1' }],
  }));
  const mat17: MatrixDocument = {
    version: 1,
    axes: axes17,
    dimensions: [{
      id: 'len',
      min: 5,
      max: 9,
      step: 1,
      default: 7,
      bounds: [{ when: { x16: ['1'] }, min: 6 }],
    }],
    sections: [],
    rows: [],
  };
  const matSimple: MatrixDocument = { version: 1, axes: [], sections: [], rows: [] };
  const sizeRules17: PairMatrixDocument['sizes'] = [
    { dim: 'a.len', when: { 'a.x00': ['0'], 'a.x16': ['0'] }, min: 10, reason: 'x00=0 and x16=0 needs 10 mm.' },
    { dim: 'a.len', when: { 'a.x00': ['0'], 'a.x16': ['1'] }, min: 10, reason: 'x00=0 and x16=1 needs 10 mm.' },
    ...axes17.slice(1, 16).flatMap(a => [
      { dim: 'a.len', when: { [`a.${a.id}`]: ['0'] }, max: 9 },
      { dim: 'a.len', when: { [`a.${a.id}`]: ['1'] }, max: 9 },
      { dim: 'a.len', when: { [`a.${a.id}`]: ['0', '1'] }, min: 5 },
    ]),
  ];
  const pair17: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: sizeRules17,
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const eval17 = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pair17) },
    { a: { label: 'A', matrix: mat17 }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(eval17.ok, true, '17-binary-axis conditional size problem must not exhaust picker search');

  const cfg17 = Object.fromEntries(axes17.map(a => [a.id, '0']));
  const solved17 = solvePairOptions({
    members: [
      { id: 'a', matrix: mat17, config: cfg17, size: { len: 7 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pair17],
  });
  assert.equal(solved17.ok, true, '17-binary-axis conditional size problem must narrow x00 to 1 without size clash');
  assert.equal(solved17.configs.a?.x00, '1');
  assert.equal(solved17.configs.a?.x01, '0', 'minimal narrowing must change only the first axis');

  const matSnapShiftA: MatrixDocument = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'A', default: true }, { code: 'B' }] }],
    dimensions: [{
      id: 'len',
      min: 1,
      max: 10,
      step: 2,
      default: 5,
      snap: true,
      bounds: [{ when: { mode: ['B'] }, min: 2 }],
    }],
    sections: [],
    rows: [],
  };
  const matSnapShiftB: MatrixDocument = {
    version: 1,
    axes: [],
    dimensions: [{ id: 'len', min: 2, max: 10, step: 2, default: 6, snap: true }],
    sections: [],
    rows: [],
  };
  const pairSnapShift: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ equal: ['a.len', 'b.len'] }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const snapShiftEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pairSnapShift) },
    { a: { label: 'A', matrix: matSnapShiftA }, b: { label: 'B', matrix: matSnapShiftB } },
  );
  assert.equal(snapShiftEval.ok, true, 'switching mode to shift snap-grid minimum from 1 to 2 must be accepted by picker');
  const snapShiftSolved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSnapShiftA, config: { mode: 'A' }, size: { len: 5 } },
      { id: 'b', matrix: matSnapShiftB, config: {}, size: { len: 6 } },
    ],
    pairs: [pairSnapShift],
  });
  assert.equal(snapShiftSolved.ok, true, 'default narrowing must switch mode A to B to align equal snap grids');
  assert.equal(snapShiftSolved.configs.a?.mode, 'B');
  assert.equal(snapShiftSolved.sizes.a?.len, 6);
  assert.equal(snapShiftSolved.sizes.b?.len, 6);

  const matCondPlace: MatrixDocument = {
    version: 1,
    axes: [{ id: 'mode', values: [{ code: 'X', default: true }, { code: 'Y' }] }],
    sections: [],
    rows: [],
    places: [{ id: 'slot-y', at: [0, 0, 10], when: { mode: ['Y'] } }],
  };
  const pairCondPlace: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', place: 'slot-y' }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const narrowedPlace = solvePairOptions({
    members: [
      { id: 'a', matrix: matCondPlace, config: { mode: 'X' } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pairCondPlace],
  });
  assert.equal(narrowedPlace.ok, true, 'default narrowing must switch X to Y so conditional place slot-y is active');
  assert.equal(narrowedPlace.configs.a?.mode, 'Y');
  assert.ok(narrowedPlace.optionLocks.has('a.mode|X'), 'option X must be locked when it deactivates the only align place');
  const alignedPlace = solveAlignGraph({
    members: [
      { id: 'a', matrix: matCondPlace, config: narrowedPlace.configs.a ?? {} },
      { id: 'b', matrix: matSimple, config: narrowedPlace.configs.b ?? {} },
    ],
    pairs: [pairCondPlace],
    centerOnFloor: false,
  });
  assert.equal(alignedPlace.ok, true, 'solveAlignGraph must succeed on the narrowed config');

  const pairMixedAligns: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [
      { a: { project: 'a', at: [0, 0, 10] }, b: { project: 'b', at: [0, 0, 0] } },
      { a: { project: 'a', place: 'slot-y' }, b: { project: 'b', at: [0, 0, 0] } },
    ],
  };
  const narrowedMixed = solvePairOptions({
    members: [
      { id: 'a', matrix: matCondPlace, config: { mode: 'X' } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pairMixedAligns],
  });
  assert.equal(narrowedMixed.ok, true, 'second unconditional align using conditional place must still trigger narrowing to Y');
  assert.equal(narrowedMixed.configs.a?.mode, 'Y');
  assert.ok(narrowedMixed.optionLocks.has('a.mode|X'), 'option X must be locked when any matching align place is inactive');
  assert.equal(
    solveAlignGraph({
      members: [
        { id: 'a', matrix: matCondPlace, config: narrowedMixed.configs.a ?? {} },
        { id: 'b', matrix: matSimple, config: narrowedMixed.configs.b ?? {} },
      ],
      pairs: [pairMixedAligns],
      centerOnFloor: false,
    }).ok,
    true,
  );

  const savedPlaceClash = solvePairOptions({
    members: [
      { id: 'a', matrix: matCondPlace, config: { mode: 'X' } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pairCondPlace],
    preserveExplicit: true,
  });
  assert.equal(savedPlaceClash.ok, false, 'preserveExplicit must report clash when conditional align place is inactive');

  const pairLockedOutPlace: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.mode': { X: 'need' } }, reason: 'Requires X.' }],
    align: [{ a: { project: 'a', place: 'slot-y' }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const deadPlaceEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pairLockedOutPlace) },
    { a: { label: 'A', matrix: matCondPlace }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(deadPlaceEval.ok, false, 'picker must reject combination when only align place is inactive under all legal options');
  assert.equal(deadPlaceEval.code, 'disconnected');

  const matMultiPlace: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [
      { id: 'p1', at: [-120, 0, 0] },
      { id: 'p2', at: [120, 0, 0] },
    ],
  };
  const pairMultiPlaceOk: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{
      a: { project: 'a', places: ['p1', 'p2'], referenceBounds: { min: [-120, 0, 0], max: [120, 10, 10] } },
      b: { project: 'b', at: [0, 0, 0], repeat: true },
      span: { axis: 'x', minLengthMm: 180 },
    }],
  };
  const multiSpanOk = solveAlignGraph({
    members: [{ id: 'a', matrix: matMultiPlace }, { id: 'b', matrix: matSimple }],
    pairs: [pairMultiPlaceOk],
    centerOnFloor: false,
  });
  assert.equal(multiSpanOk.ok, true, 'places endpoint with 240 mm referenceBounds must satisfy 180 mm span check');
  assert.equal(multiSpanOk.placements.b?.length, 2);

  const pairMultiPlaceShort: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{
      a: { project: 'a', places: ['p1', 'p2'], referenceBounds: { min: [-70, 0, 0], max: [70, 10, 10] } },
      b: { project: 'b', at: [0, 0, 0], repeat: true },
      span: { axis: 'x', minLengthMm: 180 },
    }],
  };
  const multiSpanShort = solveAlignGraph({
    members: [{ id: 'a', matrix: matMultiPlace }, { id: 'b', matrix: matSimple }],
    pairs: [pairMultiPlaceShort],
    centerOnFloor: false,
  });
  assert.equal(multiSpanShort.ok, false, 'places endpoint with 140 mm referenceBounds must fail 180 mm span check');

  const pairRigidMultiPlace: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{
      a: { project: 'a', places: ['p1', 'p2'] },
      b: { project: 'b', at: [0, 0, 0] },
    }],
  };
  const rigidMultiRes = solveAlignGraph({
    members: [{ id: 'a', matrix: matMultiPlace }, { id: 'b', matrix: matSimple }],
    pairs: [pairRigidMultiPlace],
    centerOnFloor: false,
  });
  assert.equal(rigidMultiRes.ok, false, 'rigid align with multiple places must be refused instead of ignoring extra poses');

  const matPinA: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'p', values: [{ code: '0', default: true }, { code: '1' }] },
      { id: 'q', values: [{ code: '0', default: true }, { code: '1' }] },
    ],
    sections: [],
    rows: [],
  };
  const matPinB: MatrixDocument = {
    version: 1,
    axes: [{ id: 'r', values: [{ code: '0', default: true }, { code: '1' }] }],
    sections: [],
    rows: [],
  };
  const pairPin: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.p': ['1'], 'b.r': ['0'] }, cells: { 'a.q': { '1': 'need' } }, reason: 'p=1 with r=0 needs q=1.' },
      { when: { 'a.q': ['1'], 'b.r': ['0'] }, cells: { 'a.p': { '0': 'need' } }, reason: 'q=1 with r=0 needs p=0.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pinnedRes = solvePairOptions({
    members: [
      { id: 'a', matrix: matPinA, config: { p: '1', q: '0' } },
      { id: 'b', matrix: matPinB, config: { r: '0' } },
    ],
    pairs: [pairPin],
  });
  assert.equal(pinnedRes.ok, true);
  assert.equal(pinnedRes.configs.a?.p, '1', 'initial default narrowing must prefer minimal single-axis change');
  assert.equal(pinnedRes.configs.a?.q, '0', 'minimal narrowing must change only b.r instead of flipping two defaults');
  assert.equal(pinnedRes.configs.b?.r, '1');

  const pairMixedRigidRepeat: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [
      { a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } },
      { a: { project: 'a', at: [15, 0, 0] }, b: { project: 'b', at: [0, 0, 0], repeat: true } },
    ],
  };
  const mixedRigidRepeatRes = solveAlignGraph({
    members: [{ id: 'a', matrix: matSimple }, { id: 'b', matrix: matSimple }],
    pairs: [pairMixedRigidRepeat],
    centerOnFloor: false,
  });
  assert.equal(mixedRigidRepeatRes.ok, false, 'combining rigid and repeated alignments on the same member must be refused');

  const malformedSel = evaluateSelection(
    ['a', 'bad.id'],
    {},
    { a: { label: 'A', matrix: matSimple } },
  );
  assert.equal(malformedSel.ok, false, 'malformed project id must be refused instead of silently dropped');
  assert.equal(malformedSel.code, 'unknown');
  assert.match(malformedSel.reason, /bad\.id/);

  const malformedUntick = canUntickMember(
    ['a', 'bad.id'],
    'bad.id',
    {},
    { a: { label: 'A', matrix: matSimple } },
  );
  assert.equal(malformedUntick.ok, false, 'malformed removal id must be refused instead of succeeding');
  assert.equal(malformedUntick.code, 'unknown');

  const revAxes = Array.from({ length: 16 }, (_, i) => ({
    id: `x${String(i).padStart(2, '0')}`,
    values: [{ code: '0', default: true }, { code: '1' }],
  }));
  const matRevA: MatrixDocument = { version: 1, axes: revAxes, sections: [], rows: [] };
  const matRevZ: MatrixDocument = { version: 1, axes: [{ id: 'p', values: [{ code: '0', default: true }, { code: '1' }] }], sections: [], rows: [] };
  const revRules: NonNullable<PairMatrixDocument['rules']> = [
    { when: { 'z.p': ['1'] }, cells: { 'a.x15': { '1': 'need' } } },
    ...Array.from({ length: 15 }, (_, i) => ({
      when: { [`a.x${String(i + 1).padStart(2, '0')}`]: ['1'] },
      cells: { [`a.x${String(i).padStart(2, '0')}`]: { '1': 'need' as const } },
    })),
  ];
  const revFollows: NonNullable<PairMatrixDocument['follow']> = [
    { from: 'z.p', target: 'a.x15' },
    ...Array.from({ length: 15 }, (_, i) => ({
      from: `a.x${String(i + 1).padStart(2, '0')}`,
      target: `a.x${String(i).padStart(2, '0')}`,
    })),
  ];
  const pairRevPin: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'z'],
    rules: revRules,
    follow: revFollows,
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'z', at: [0, 0, 0] } }],
  };
  const revPinRes = solvePairOptions({
    members: [
      { id: 'a', matrix: matRevA, config: Object.fromEntries(revAxes.map(a => [a.id, '0'])) },
      { id: 'z', matrix: matRevZ, config: { p: '1' } },
    ],
    pairs: [pairRevPin],
    changed: { project: 'z', axis: 'p', value: '1' },
  });
  assert.equal(revPinRes.ok, true, 'reverse-lexical 16-axis follow chain must solve without exhausting search');
  assert.equal(revPinRes.configs.z?.p, '1', 'pinned z.p=1 must never be overwritten');
  assert.equal(revPinRes.configs.a?.x00, '1');
  assert.equal(revPinRes.configs.a?.x15, '1');

  const matRotPlace: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [{ id: 'origin', at: [0, 0, 0] }],
  };
  const pairPlaceRot: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{
      a: { project: 'a', place: 'origin', rotate: [0, 0, 90] },
      b: { project: 'b', at: [0, 0, 0] },
    }],
  };
  const rotRes = solveAlignGraph({
    members: [{ id: 'a', matrix: matRotPlace }, { id: 'b', matrix: matSimple }],
    pairs: [pairPlaceRot],
    centerOnFloor: false,
  });
  assert.equal(rotRes.ok, true);
  const bMat = rotRes.placements.b?.[0];
  assert.ok(bMat && Math.abs((bMat[0] ?? 1)) < 1e-6 && Math.abs((bMat[1] ?? 0) - 1) < 1e-6, 'place endpoint rotate: [0,0,90] must rotate placement by 90 degrees around Z');

  const matSrc: MatrixDocument = {
    version: 1,
    axes: [{ id: 'src', values: [{ code: '0', default: true }, { code: '1' }] }],
    sections: [],
    rows: [],
  };
  const matCoupledFollowers: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'f1', values: [{ code: '0', default: true }, { code: '1' }] },
      { id: 'f2', values: [{ code: '0', default: true }, { code: '1' }] },
    ],
    sections: [],
    rows: [
      { id: 'opt_f1_0', kind: 'option', optAxis: 'f1', optCode: '0', cells: { f2: { '1': 'out' } } },
      { id: 'opt_f1_1', kind: 'option', optAxis: 'f1', optCode: '1', cells: { f2: { '0': 'out' } } },
    ],
  };
  const pairCoupledFollow: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.src': ['0'] }, cells: { 'b.f1': { '0': 'need' }, 'b.f2': { '0': 'need' } } },
      { when: { 'a.src': ['1'] }, cells: { 'b.f1': { '1': 'need' }, 'b.f2': { '1': 'need' } } },
    ],
    follow: [
      { target: 'b.f1', from: 'a.src', exhaustive: true },
      { target: 'b.f2', from: 'a.src', exhaustive: true },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const coupledFollowRes = solvePairOptions({
    members: [
      { id: 'a', matrix: matSrc, config: { src: '0' } },
      { id: 'b', matrix: matCoupledFollowers, config: { f1: '0', f2: '0' } },
    ],
    pairs: [pairCoupledFollow],
  });
  assert.equal(coupledFollowRes.ok, true);
  assert.equal(coupledFollowRes.optionLocks.has('a.src|1'), false, 'source option must not be deadlocked when two coupled followers can move together from 00 to 11');

  const invalidOwnSaved = solvePairOptions({
    members: [
      { id: 'b', label: 'B', matrix: matCoupledFollowers, config: { f1: '0', f2: '1' } },
    ],
    pairs: [],
    preserveExplicit: true,
  });
  assert.equal(invalidOwnSaved.ok, false, 'preserveExplicit must report own-matrix invalid option combinations');
  assert.equal(invalidOwnSaved.configs.b?.f1, '0');
  assert.equal(invalidOwnSaved.configs.b?.f2, '1');
  assert.ok(invalidOwnSaved.clashes.some(c => c.kind === 'option' && c.project === 'b'));

  const pRepAB: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0], repeat: true } }],
  };
  const pRigidBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const repRigidEval = evaluateSelection(
    ['a', 'b', 'c'],
    { 'a+b': summarizePairMatrix(pRepAB), 'b+c': summarizePairMatrix(pRigidBC) },
    { a: { label: 'A', matrix: matSimple }, b: { label: 'B', matrix: matSimple }, c: { label: 'C', matrix: matSimple } },
  );
  assert.equal(repRigidEval.ok, false, 'repeated B rigidly connected to C must be rejected in picker');
  assert.equal(repRigidEval.code, 'disconnected');
  const repRigidSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matSimple, config: {} },
      { id: 'b', matrix: matSimple, config: {} },
      { id: 'c', matrix: matSimple, config: {} },
    ],
    pairs: [pRepAB, pRigidBC],
  });
  assert.equal(repRigidSolve.ok, false, 'repeated B rigidly connected to C must be rejected in solvePairOptions');

  const pUnqualAB: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'width', min: 100, max: 100 }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pUnqualBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const pUnqualCD: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['c', 'd'],
    sizes: [{ dim: 'width', min: 200, max: 200 }],
    align: [{ a: { project: 'c', at: [0, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }],
  };
  const noMatEval = evaluateSelection(
    ['a', 'b', 'c', 'd'],
    {
      'a+b': summarizePairMatrix(pUnqualAB),
      'b+c': summarizePairMatrix(pUnqualBC),
      'c+d': summarizePairMatrix(pUnqualCD),
    },
    { a: { label: 'A' }, b: { label: 'B' }, c: { label: 'C' }, d: { label: 'D' } },
  );
  assert.equal(noMatEval.ok, true, 'unqualified dimensions on disjoint pairs must not collide when project matrices are omitted');

  const pUnqualEqAB: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'width', min: 100, max: 100 }, { equal: ['a.width', 'b.width'] }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pUnqualEqBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    sizes: [{ dim: 'width', min: 200, max: 200 }, { equal: ['b.width', 'c.width'] }],
    align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const noMatEqClash = evaluateSelection(
    ['a', 'b', 'c'],
    {
      'a+b': summarizePairMatrix(pUnqualEqAB),
      'b+c': summarizePairMatrix(pUnqualEqBC),
    },
    { a: { label: 'A' }, b: { label: 'B' }, c: { label: 'C' } },
  );
  assert.equal(noMatEqClash.ok, false, 'unqualified dim before equal rule must still link to qualified dimensions without matrices');

  const matInactive: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'mode', values: [{ code: 'on', default: true }, { code: 'off' }] },
      { id: 'trim', values: [{ code: 'X', default: true }, { code: 'Y' }] },
    ],
    sections: [],
    rows: [
      { kind: 'option', optAxis: 'mode', optCode: 'off', cells: { trim: { X: 'out', Y: 'out' } } },
    ],
  };
  const pImpossibleInactive: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { cells: { 'a.mode': { off: 'need' }, 'a.trim': { Y: 'need' } }, reason: 'Needs off and Y.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const inactiveEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pImpossibleInactive) },
    { a: { label: 'A', matrix: matInactive }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(inactiveEval.ok, false, 'picker must reject pair requirements satisfied only by non-canonical inactive options');
  const inactiveNormal = solvePairOptions({
    members: [
      { id: 'a', matrix: matInactive, config: { mode: 'off', trim: 'Y' } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pImpossibleInactive],
  });
  assert.equal(inactiveNormal.ok, false, 'normal solve must evaluate canonical config and reject impossible inactive option requirements');
  const inactiveSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matInactive, config: { mode: 'off', trim: 'Y' } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pImpossibleInactive],
    preserveExplicit: true,
  });
  assert.equal(inactiveSaved.ok, false, 'saved-link solve must evaluate canonical config and reject impossible inactive option requirements');

  const pNeedTrimY: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.trim': { Y: 'need' } }, reason: 'Needs trim Y.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const trimLockSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matInactive, config: { mode: 'on', trim: 'Y' } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pNeedTrimY],
  });
  assert.equal(trimLockSolve.ok, true);
  assert.ok(trimLockSolve.optionLocks.has('a.mode|off'), 'mode=off must be locked because it resets inactive trim to X');

  const pExtraAB: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    extra: [{ id: 'kit', name: 'Kit', asset: 'parts/kit.glb' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pExtraBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    extra: [{ id: 'kit', name: 'Kit', asset: 'parts/kit.glb' }],
    align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const extraSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matSimple, config: {} },
      { id: 'b', matrix: matSimple, config: {} },
      { id: 'c', matrix: matSimple, config: {} },
    ],
    pairs: [pExtraAB, pExtraBC],
  });
  assert.equal(extraSolve.ok, true);
  const extras: ResolvedPairExtraPart[] = extraSolve.extraParts;
  assert.equal(extras.length, 2);
  assert.deepEqual(
    extras.map(e => ({ pair: e.pair, assetPath: e.assetPath })),
    [
      { pair: 'a+b', assetPath: 'variants/_pairs/a+b/parts/kit.glb' },
      { pair: 'b+c', assetPath: 'variants/_pairs/b+c/parts/kit.glb' },
    ],
  );

  const matSwitchA: MatrixDocument = {
    version: 1,
    axes: [{ id: 'switch', values: [{ code: 'on', default: true }, { code: 'off' }] }],
    sections: [],
    rows: [],
  };
  const pFollowDeactivate: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.switch': ['on'] }, cells: { 'b.mode': { on: 'need' } } },
      { when: { 'a.switch': ['off'] }, cells: { 'b.mode': { off: 'need' } } },
    ],
    follow: [{ from: 'a.switch', target: 'b.mode', exhaustive: true }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const followDeactLock = solvePairOptions({
    members: [
      { id: 'a', matrix: matSwitchA, config: { switch: 'on' } },
      { id: 'b', matrix: matInactive, config: { mode: 'on', trim: 'Y' } },
    ],
    pairs: [pFollowDeactivate],
  });
  assert.equal(followDeactLock.ok, true);
  assert.equal(followDeactLock.optionLocks.has('a.switch|off'), false, 'switching a.switch off must not deadlock when follower b.mode deactivates b.trim');

  const followDeactChange = solvePairOptions({
    members: [
      { id: 'a', matrix: matSwitchA, config: { switch: 'on' } },
      { id: 'b', matrix: matInactive, config: { mode: 'on', trim: 'Y' } },
    ],
    pairs: [pFollowDeactivate],
    changed: { project: 'a', axis: 'switch', value: 'off' },
  });
  assert.equal(followDeactChange.ok, true);
  assert.equal(followDeactChange.configs.a?.switch, 'off');
  assert.equal(followDeactChange.configs.b?.mode, 'off');
  assert.equal(followDeactChange.configs.b?.trim, 'X');

  const matLinkedDim: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    dimensions: [{ id: 'width', min: 10, max: 100, step: 10, default: 20 }],
    places: [{ id: 'edge', at: [{ size: 'width' }, 0, 0] }],
  };
  const pLinkedDim: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ equal: ['a.width', 'b.width'] }],
    align: [{ a: { project: 'a', place: 'edge' }, b: { project: 'b', place: 'edge' } }],
  };
  const partialSavedSize = solvePairOptions({
    members: [
      { id: 'a', matrix: matLinkedDim, config: {}, size: { width: 60 } },
      { id: 'b', matrix: matLinkedDim, config: {} },
    ],
    pairs: [pLinkedDim],
    preserveExplicit: true,
  });
  assert.equal(partialSavedSize.ok, true);
  assert.equal(partialSavedSize.sizes.a?.width, 60);
  assert.equal(partialSavedSize.sizes.b?.width, 60, 'preserveExplicit must populate unspecified linked dimensions from the valid shared value');
  const linkedAligned = solveAlignGraph({
    members: [
      { id: 'a', matrix: matLinkedDim, config: {}, size: partialSavedSize.sizes.a ?? {} },
      { id: 'b', matrix: matLinkedDim, config: {}, size: partialSavedSize.sizes.b ?? {} },
    ],
    pairs: [pLinkedDim],
    centerOnFloor: false,
  });
  assert.equal(linkedAligned.ok, true);
  assert.equal(at(linkedAligned.placements.b ?? [], 0)[12], 0, 'linked equal sizes must align identically with zero spurious shift');
  const missingDimAlign = solveAlignGraph({
    members: [
      { id: 'a', matrix: matLinkedDim, config: {}, size: { width: 60 } },
      { id: 'b', matrix: matLinkedDim, config: {}, size: {} },
    ],
    pairs: [pLinkedDim],
    centerOnFloor: false,
  });
  assert.equal(missingDimAlign.ok, false, 'solveAlignGraph must refuse a size-dependent place when the referenced dimension is missing');

  const matStyleC: MatrixDocument = {
    version: 1,
    axes: [{ id: 'style', values: [{ code: 'X', default: true }, { code: 'Y' }] }],
    sections: [],
    rows: [],
  };
  const pFollowBC: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['b', 'c'],
    rules: [
      { when: { 'b.trim': ['X'] }, cells: { 'c.style': { X: 'need' } } },
      { when: { 'b.trim': ['Y'] }, cells: { 'c.style': { Y: 'need' } } },
    ],
    follow: [{ from: 'b.trim', target: 'c.style', exhaustive: true }],
    align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }],
  };
  const chainedDeactLock = solvePairOptions({
    members: [
      { id: 'a', matrix: matSwitchA, config: { switch: 'on' } },
      { id: 'b', matrix: matInactive, config: { mode: 'on', trim: 'Y' } },
      { id: 'c', matrix: matStyleC, config: { style: 'Y' } },
    ],
    pairs: [pFollowDeactivate, pFollowBC],
  });
  assert.equal(chainedDeactLock.ok, true);
  assert.equal(chainedDeactLock.optionLocks.has('a.switch|off'), false, 'chained follower driven by a canonicalized inactive axis must not lock a.switch|off');

  const chainedDeactChange = solvePairOptions({
    members: [
      { id: 'a', matrix: matSwitchA, config: { switch: 'on' } },
      { id: 'b', matrix: matInactive, config: { mode: 'on', trim: 'Y' } },
      { id: 'c', matrix: matStyleC, config: { style: 'Y' } },
    ],
    pairs: [pFollowDeactivate, pFollowBC],
    changed: { project: 'a', axis: 'switch', value: 'off' },
  });
  assert.equal(chainedDeactChange.ok, true);
  assert.equal(chainedDeactChange.configs.a?.switch, 'off');
  assert.equal(chainedDeactChange.configs.b?.mode, 'off');
  assert.equal(chainedDeactChange.configs.b?.trim, 'X');
  assert.equal(chainedDeactChange.configs.c?.style, 'X');

  const nanSavedSize = solvePairOptions({
    members: [
      { id: 'a', matrix: matLinkedDim, config: {}, size: { width: 60 } },
      { id: 'b', matrix: matLinkedDim, config: {}, size: { width: Number.NaN } },
    ],
    pairs: [pLinkedDim],
    preserveExplicit: true,
  });
  assert.equal(nanSavedSize.ok, false, 'preserveExplicit must reject non-finite explicit size values');
  assert.ok(nanSavedSize.clashes.some(c => c.kind === 'size'));

  const matXY: MatrixDocument = {
    version: 1,
    axes: [{ id: 'm', values: [{ code: 'X', default: true }, { code: 'Y' }] }],
    sections: [],
    rows: [],
  };
  const pNoFollowMatch: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.m': ['X'] }, cells: { 'b.m': { X: 'need' } }, reason: 'X pairs with X.' },
      { when: { 'a.m': ['Y'] }, cells: { 'b.m': { Y: 'need' } }, reason: 'Y pairs with Y.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const lockedBase = solvePairOptions({
    members: [
      { id: 'a', matrix: matXY, config: { m: 'X' } },
      { id: 'b', matrix: matXY, config: { m: 'X' } },
    ],
    pairs: [pNoFollowMatch],
  });
  assert.equal(lockedBase.ok, true);
  assert.ok(lockedBase.optionLocks.has('a.m|Y'), 'without follow, a.m=Y must be locked while b.m=X');
  assert.ok(lockedBase.optionLocks.has('b.m|Y'), 'without follow, b.m=Y must be locked while a.m=X');
  const attemptLocked = solvePairOptions({
    members: [
      { id: 'a', matrix: matXY, config: { m: 'X' } },
      { id: 'b', matrix: matXY, config: { m: 'X' } },
    ],
    pairs: [pNoFollowMatch],
    changed: { project: 'a', axis: 'm', value: 'Y' },
  });
  assert.equal(attemptLocked.ok, false, 'applying a locked choice without follow must fail instead of silently flipping another project');
  assert.equal(attemptLocked.configs.b?.m, 'X', 'other project independent option must stay untouched');
  assert.ok(attemptLocked.clashes.some(c => c.kind === 'option'));

  const matInactiveDimA: MatrixDocument = {
    version: 1,
    axes: [{ id: 'm', values: [{ code: 'X', default: true }, { code: 'Y' }] }],
    dimensions: [{ id: 'width', min: 10, max: 50, step: 10, default: 20, when: { m: ['Y'] } }],
    sections: [],
    rows: [],
  };
  const matActiveDimB: MatrixDocument = {
    version: 1,
    axes: [],
    dimensions: [{ id: 'width', min: 10, max: 50, step: 10, default: 20 }],
    sections: [],
    rows: [],
  };
  const pInactiveEq: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ equal: ['a.width', 'b.width'] }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const inactiveDimSolved = solvePairOptions({
    members: [
      { id: 'a', matrix: matInactiveDimA, config: { m: 'X' }, size: { width: 20 } },
      { id: 'b', matrix: matActiveDimB, config: {}, size: { width: 20 } },
    ],
    pairs: [pInactiveEq],
    changed: { project: 'b', dim: 'width', value: 40 },
  });
  assert.equal(inactiveDimSolved.ok, true);
  assert.equal(inactiveDimSolved.sizes.a?.width, 20, 'inactive dimension remains pinned at its serialized default');
  assert.equal(inactiveDimSolved.sizes.b?.width, 20, 'equal linked partner matches the inactive dimension default');
  assert.equal(
    dimensionCode(matInactiveDimA, inactiveDimSolved.sizes.a, inactiveDimSolved.configs.a),
    dimensionCode(matActiveDimB, inactiveDimSolved.sizes.b, inactiveDimSolved.configs.b),
    'serialized dimension codes must agree for equal linked dimensions',
  );
  const inactiveDimSavedClash = solvePairOptions({
    members: [
      { id: 'a', matrix: matInactiveDimA, config: { m: 'X' }, size: { width: 40 } },
      { id: 'b', matrix: matActiveDimB, config: {}, size: { width: 40 } },
    ],
    pairs: [pInactiveEq],
    preserveExplicit: true,
  });
  assert.equal(inactiveDimSavedClash.ok, false, 'preserveExplicit must refuse non-default size on an inactive dimension');

  const matUnitWidth: MatrixDocument = {
    version: 1,
    axes: [],
    dimensions: [{ id: 'width', min: 10, max: 50, step: 1, default: 20 }],
    sections: [],
    rows: [],
  };
  const pFracImpossible: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { equal: ['a.width', 'b.width'] },
      { dim: 'a.width', min: 20.5, max: 20.5 },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const fracEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pFracImpossible) },
    { a: { label: 'A', matrix: matUnitWidth }, b: { label: 'B', matrix: matUnitWidth } },
  );
  assert.equal(fracEval.ok, false, 'fractional range with no representable integer must be rejected by picker');
  const fracSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matUnitWidth, config: {}, size: { width: 20 } },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 20 } },
    ],
    pairs: [pFracImpossible],
  });
  assert.equal(fracSolve.ok, false, 'fractional range with no representable integer must fail solvePairOptions');

  const pFracSpan: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { equal: ['a.width', 'b.width'] },
      { dim: 'a.width', min: 20.5, max: 22.5 },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const fracSpanSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matUnitWidth, config: {}, size: { width: 20 } },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 20 } },
    ],
    pairs: [pFracSpan],
  });
  assert.equal(fracSpanSolve.ok, true);
  assert.equal(fracSpanSolve.sizes.a?.width, 21);
  assert.equal(fracSpanSolve.sizes.b?.width, 21);
  assert.equal(dimensionCode(matUnitWidth, fracSpanSolve.sizes.a, {}), '21');
  const fracExplicitBad = solvePairOptions({
    members: [
      { id: 'a', matrix: matUnitWidth, config: {}, size: { width: 21.5 } },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 21.5 } },
    ],
    pairs: [pFracSpan],
    preserveExplicit: true,
  });
  assert.equal(fracExplicitBad.ok, false, 'preserveExplicit must reject non-integer explicit dimension values');

  const matSizeKeyed: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'size', fromDimensions: ['width'], values: [{ code: '20', default: true }, { code: '30' }] },
    ],
    dimensions: [
      { id: 'width', min: 20, max: 30, step: 10, default: 20, snap: true },
    ],
    sections: [],
    rows: [],
  };
  const pSizeKeyClash: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '20': 'need' } }, reason: 'Needs size 20.' }],
    sizes: [{ dim: 'a.width', min: 30, reason: 'Needs width at least 30.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const skEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pSizeKeyClash) },
    { a: { label: 'A', matrix: matSizeKeyed }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(skEval.ok, false, 'picker must reject size-derived axis contradicting dimension constraints');
  const skNormal = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '20' }, size: { width: 20 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pSizeKeyClash],
  });
  assert.equal(skNormal.ok, false, 'solvePairOptions must reject size-derived axis contradicting dimension constraints');
  const skSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '20' }, size: { width: 30 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pSizeKeyClash],
    preserveExplicit: true,
  });
  assert.equal(skSaved.ok, false, 'preserveExplicit must reject size-derived axis contradicting dimension constraints');

  const pFineFracOrigin: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'a.width', min: 20.0004, max: 22.5, step: 1, snap: true }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const fineFracEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pFineFracOrigin) },
    { a: { label: 'A', matrix: matUnitWidth }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(fineFracEval.ok, false, 'sub-micron fractional snap origin with no integer points must be rejected by picker');
  const fineFracSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matUnitWidth, config: {}, size: { width: 21 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pFineFracOrigin],
    preserveExplicit: true,
  });
  assert.equal(fineFracSaved.ok, false, 'preserveExplicit must reject 21 when exact snap origin 20.0004 has no integer points');

  // Initial defaults must narrow when a size-derived axis is unconstrained and only a size rule raises the minimum.
  const pSizeKeyNarrow: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'a.width', min: 30, reason: 'Needs width at least 30.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const skNarrowEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pSizeKeyNarrow) },
    { a: { label: 'A', matrix: matSizeKeyed }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(skNarrowEval.ok, true, 'picker must accept valid size-keyed pair with raised minimum');
  const skNarrowSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '20' }, size: { width: 20 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pSizeKeyNarrow],
  });
  assert.equal(skNarrowSolve.ok, true, 'initial defaults must narrow to 30 when derived size axis is unconstrained');
  assert.equal(skNarrowSolve.sizes.a?.width, 30);
  assert.equal(skNarrowSolve.configs.a?.size, '30');
  assert.ok(skNarrowSolve.notices.some(n => n.kind === 'size-adjusted' && n.project === 'a' && n.field === 'width' && n.to === 30));

  // A derived size value must never shift an implicit snap origin to admit an off-grid saved size.
  const matSnapOriginDerived: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'size', fromDimensions: ['width'], values: [{ code: '20', default: true }, { code: '21' }, { code: '30' }] },
    ],
    dimensions: [
      { id: 'width', min: 20, max: 30, step: 1, default: 20 },
    ],
    sections: [],
    rows: [],
  };
  const pImplicitStep2: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ dim: 'a.width', step: 2, snap: true }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const derivedOffGridSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSnapOriginDerived, config: {}, size: { width: 21 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pImplicitStep2],
    preserveExplicit: true,
  });
  assert.equal(derivedOffGridSaved.ok, false, 'preserveExplicit must reject off-grid 21 even with derived size axis');
  const derivedOffGridWithConfig = solvePairOptions({
    members: [
      { id: 'a', matrix: matSnapOriginDerived, config: { size: '21' }, size: { width: 21 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pImplicitStep2],
    preserveExplicit: true,
  });
  assert.equal(derivedOffGridWithConfig.ok, false, 'preserveExplicit with explicit size 21 must also reject off-grid 21');
  const derivedOnGridSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSnapOriginDerived, config: {}, size: { width: 22 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pImplicitStep2],
    preserveExplicit: true,
  });
  assert.equal(derivedOnGridSaved.ok, true, 'preserveExplicit must accept on-grid 22 with derived size axis');
  const pNeedOffGridSize: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '21': 'need' } } }],
    sizes: [{ dim: 'a.width', step: 2, snap: true }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const derivedOffGridEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pNeedOffGridSize) },
    { a: { label: 'A', matrix: matSnapOriginDerived }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(derivedOffGridEval.ok, false, 'picker must reject required off-grid derived size 21 against implicit snap origin 20');
  const pExclude20Only: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '20': 'out' } } }],
    sizes: [{ dim: 'a.width', step: 2, snap: true }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const derivedSkipOffGridEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pExclude20Only) },
    { a: { label: 'A', matrix: matSnapOriginDerived }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(derivedSkipOffGridEval.ok, true, 'picker must test all listed derived sizes (finding 30 when 20 is out and 21 is off-grid)');

  // Deferred derived axes under preserveExplicit must respect explicit saved sizes (finding a compatible omitted value when one exists, and rejecting when none can satisfy the explicit size).
  const pDeferredCondSize: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ when: { 'a.size': ['20'] }, dim: 'b.width', min: 30, reason: 'Needs b.width at least 30 when a.size is 20.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const deferredCondSavedResolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 20 } },
    ],
    pairs: [pDeferredCondSize],
    preserveExplicit: true,
  });
  assert.equal(deferredCondSavedResolve.ok, true, 'preserveExplicit must pick omitted a.width=30 so explicit b.width=20 remains valid');
  assert.equal(deferredCondSavedResolve.sizes.a?.width, 30);
  assert.equal(deferredCondSavedResolve.sizes.b?.width, 20);
  assert.equal(deferredCondSavedResolve.configs.a?.size, '30');

  const pDeferredCondSizePinnedA: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { dim: 'a.width', max: 20 },
      { when: { 'a.size': ['20'] }, dim: 'b.width', min: 30, reason: 'Needs b.width at least 30 when a.size is 20.' },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const deferredCondSavedBad = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 20 } },
    ],
    pairs: [pDeferredCondSizePinnedA],
    preserveExplicit: true,
  });
  assert.equal(deferredCondSavedBad.ok, false, 'preserveExplicit must reject saved b.width=20 when deferred a.size is forced to 20 and requires b.width>=30');
  const deferredCondSavedGood = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 30 } },
    ],
    pairs: [pDeferredCondSize],
    preserveExplicit: true,
  });
  assert.equal(deferredCondSavedGood.ok, true, 'preserveExplicit must accept saved b.width=30 when deferred a.size=20 requires b.width>=30');
  assert.equal(deferredCondSavedGood.configs.a?.size, '20');

  // preserveExplicit must return derived size-keyed config so passing configs directly to solveAlignGraph succeeds.
  const pCondSizeAlign: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ when: { 'a.size': ['20'] }, a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const savedAlignSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: { width: 20 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pCondSizeAlign],
    preserveExplicit: true,
  });
  assert.equal(savedAlignSolve.ok, true, 'saved width 20 with alignment conditioned on a.size=20 must succeed');
  assert.equal(savedAlignSolve.configs.a?.size, '20', 'solvePairOptions preserveExplicit must return derived size config');
  const savedAlignGraph = solveAlignGraph({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: savedAlignSolve.configs.a ?? {}, size: savedAlignSolve.sizes.a ?? {} },
      { id: 'b', matrix: matSimple, config: savedAlignSolve.configs.b ?? {}, size: savedAlignSolve.sizes.b ?? {} },
    ],
    pairs: [pCondSizeAlign],
  });
  assert.equal(savedAlignGraph.ok, true, 'solveAlignGraph must align using returned preserveExplicit derived config');

  // Picker and initial solving must accept valid unlisted derived sizes (and reject when no unlisted integer exists).
  const matContinuousSizeKeyed: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'size', fromDimensions: ['width'], values: [{ code: '20', default: true }, { code: '30' }] },
    ],
    dimensions: [
      { id: 'width', min: 20, max: 30, step: 1, default: 20 },
    ],
    sections: [],
    rows: [],
  };
  const pUnlistedExact22: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '20': 'out' } }, reason: 'Size 20 is excluded.' }],
    sizes: [{ dim: 'a.width', min: 22, max: 22, reason: 'Needs width 22.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const unlistedEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pUnlistedExact22) },
    { a: { label: 'A', matrix: matContinuousSizeKeyed }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(unlistedEval.ok, true, 'picker must accept valid unlisted derived size 22 when only 20 is excluded');
  const unlistedSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matContinuousSizeKeyed, config: { size: '20' }, size: { width: 20 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pUnlistedExact22],
  });
  assert.equal(unlistedSolve.ok, true, 'initial solving must accept valid unlisted derived size 22');
  assert.equal(unlistedSolve.sizes.a?.width, 22);
  assert.equal(unlistedSolve.configs.a?.size, '22');

  // When both listed codes are excluded on a continuous range, initial solving must pick an unlisted valid width.
  const pOutBothListed: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '20': 'out', '30': 'out' } }, reason: 'Neither 20 nor 30.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const unlistedContinuous = solvePairOptions({
    members: [
      { id: 'a', matrix: matContinuousSizeKeyed, config: { size: '20' }, size: { width: 20 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pOutBothListed],
  });
  assert.equal(unlistedContinuous.ok, true, 'initial solving must shift to an unlisted valid width when listed codes are excluded on a continuous range');
  assert.equal(unlistedContinuous.sizes.a?.width, 21);
  assert.equal(unlistedContinuous.configs.a?.size, '21');

  // When all snapped grid values are listed and excluded, picker and solver must still reject.
  const snapAllOutEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pOutBothListed) },
    { a: { label: 'A', matrix: matSizeKeyed }, b: { label: 'B', matrix: matSimple } },
  );
  assert.equal(snapAllOutEval.ok, false, 'picker must reject when every snapped grid point is listed and excluded');
  const snapAllOutSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '20' }, size: { width: 20 } },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pOutBothListed],
  });
  assert.equal(snapAllOutSolve.ok, false, 'solver must reject when every snapped grid point is listed and excluded');

  // Joint multi-dimensional unlisted check: A excludes diagonal 20X20/30X30 and B excludes off-diagonal 20X30/30X20 on a 20/30 grid.
  const mat2dDiagA: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'size', fromDimensions: ['x', 'y'], values: [{ code: '20X20', default: true }, { code: '30X30' }] },
    ],
    dimensions: [
      { id: 'x', min: 20, max: 30, step: 10, default: 20, snap: true },
      { id: 'y', min: 20, max: 30, step: 10, default: 20, snap: true },
    ],
    sections: [],
    rows: [],
  };
  const mat2dAntiB: MatrixDocument = {
    version: 1,
    axes: [
      { id: 'size', fromDimensions: ['x', 'y'], values: [{ code: '20X30', default: true }, { code: '30X20' }] },
    ],
    dimensions: [
      { id: 'x', min: 20, max: 30, step: 10, default: 20, snap: true },
      { id: 'y', min: 20, max: 30, step: 10, default: 20, snap: true },
    ],
    sections: [],
    rows: [],
  };
  const pJoint2dOut: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { cells: { 'a.size': { '20X20': 'out', '30X30': 'out' } }, reason: 'A excludes diagonals.' },
      { cells: { 'b.size': { '20X30': 'out', '30X20': 'out' } }, reason: 'B excludes off-diagonals.' },
    ],
    sizes: [
      { equal: ['a.x', 'b.x'] },
      { equal: ['a.y', 'b.y'] },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const joint2dEval = evaluateSelection(
    ['a', 'b'],
    { 'a+b': summarizePairMatrix(pJoint2dOut) },
    { a: { label: 'A', matrix: mat2dDiagA }, b: { label: 'B', matrix: mat2dAntiB } },
  );
  assert.equal(joint2dEval.ok, false, 'picker must jointly reject 2D unlisted sizes when A and B together exclude all 4 grid tuples');
  const joint2dSolve = solvePairOptions({
    members: [
      { id: 'a', matrix: mat2dDiagA, config: { size: '20X20' }, size: { x: 20, y: 20 } },
      { id: 'b', matrix: mat2dAntiB, config: { size: '20X30' }, size: { x: 20, y: 30 } },
    ],
    pairs: [pJoint2dOut],
  });
  assert.equal(joint2dSolve.ok, false, 'solver must agree with picker on jointly excluded 2D grid');

  // Omitted dimensions on two size-keyed projects must not pin provisional defaults during preserveExplicit revalidation.
  const bothOmittedSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matSizeKeyed, config: {}, size: {} },
    ],
    pairs: [pDeferredCondSize],
    preserveExplicit: true,
  });
  assert.equal(bothOmittedSaved.ok, true, 'preserveExplicit must accept omitted b.width when deferred a.size=20 raises b.width to 30');
  assert.equal(bothOmittedSaved.sizes.a?.width, 20);
  assert.equal(bothOmittedSaved.sizes.b?.width, 30);
  assert.equal(bothOmittedSaved.configs.a?.size, '20');
  assert.equal(bothOmittedSaved.configs.b?.size, '30');

  // Saved links with deferred derived size must compute optionLocks against the resolved derived configuration.
  const matColorB: MatrixDocument = {
    version: 1,
    axes: [{ id: 'color', values: [{ code: 'red', default: true }, { code: 'green' }] }],
    sections: [],
    rows: [],
  };
  const pDeferredLock: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ when: { 'a.size': ['20'] }, cells: { 'b.color': { green: 'out' } }, reason: 'Green is out at size 20.' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const lockWithOmitted = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matColorB, config: { color: 'red' } },
    ],
    pairs: [pDeferredLock],
    preserveExplicit: true,
  });
  const lockWithExplicit = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: { width: 20 } },
      { id: 'b', matrix: matColorB, config: { color: 'red' } },
    ],
    pairs: [pDeferredLock],
    preserveExplicit: true,
  });
  assert.equal(lockWithOmitted.ok, true);
  assert.equal(lockWithExplicit.ok, true);
  assert.ok(lockWithExplicit.optionLocks.has('b.color|green'));
  assert.ok(lockWithOmitted.optionLocks.has('b.color|green'), 'optionLocks must reflect deferred derived a.size=20');

  // Changing a dimension must not overwrite another project's independent option unless declared as a follower.
  const dimChangeNoFollow = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '30' }, size: { width: 30 } },
      { id: 'b', matrix: matColorB, config: { color: 'green' } },
    ],
    pairs: [pDeferredLock],
    changed: { project: 'a', dim: 'width', value: 20 },
  });
  assert.equal(dimChangeNoFollow.ok, false, 'changing a.width to 20 must not overwrite independent b.color=green without follow');
  assert.equal(dimChangeNoFollow.configs.b?.color, 'green', 'independent partner option must stay unchanged on rejected dim change');

  const pDimChangeWithFollow: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ when: { 'a.size': ['20'] }, cells: { 'b.color': { green: 'out' } }, reason: 'Green is out at size 20.' }],
    follow: [{ target: 'b.color', from: 'a.size', exhaustive: true, label: 'Follows A size' }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const dimChangeWithFollow = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '30' }, size: { width: 30 } },
      { id: 'b', matrix: matColorB, config: { color: 'green' } },
    ],
    pairs: [pDimChangeWithFollow],
    changed: { project: 'a', dim: 'width', value: 20 },
  });
  assert.equal(dimChangeWithFollow.ok, true, 'changing a.width to 20 must update b.color when follow is declared');
  assert.equal(dimChangeWithFollow.configs.b?.color, 'red');

  // Malformed saved derived size codes ("020", "oops") must be rejected under preserveExplicit instead of bypassing rules.
  const malformedLeadingZero = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '020' }, size: { width: 20 } },
      { id: 'b', matrix: matColorB, config: { color: 'green' } },
    ],
    pairs: [pDeferredLock],
    preserveExplicit: true,
  });
  assert.equal(malformedLeadingZero.ok, false, 'preserveExplicit must reject non-canonical derived code "020"');
  const malformedGarbage = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: 'oops' }, size: { width: 20 } },
      { id: 'b', matrix: matColorB, config: { color: 'green' } },
    ],
    pairs: [pDeferredLock],
    preserveExplicit: true,
  });
  assert.equal(malformedGarbage.ok, false, 'preserveExplicit must reject malformed derived code "oops"');

  // Reciprocal deferred size minimums across 5 steps (20 -> 30 -> 40 -> 50 -> 60) must converge to their fixed point.
  const matWideSteps: MatrixDocument = {
    version: 1,
    axes: [
      {
        id: 'size',
        fromDimensions: ['width'],
        values: [
          { code: '20', default: true },
          { code: '30' },
          { code: '40' },
          { code: '50' },
          { code: '60' },
        ],
      },
    ],
    dimensions: [
      { id: 'width', min: 20, max: 60, step: 10, default: 20, snap: true },
    ],
    sections: [],
    rows: [],
  };
  const pReciprocalLadder: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { when: { 'a.size': ['20'] }, dim: 'b.width', min: 30 },
      { when: { 'b.size': ['30'] }, dim: 'a.width', min: 40 },
      { when: { 'a.size': ['40'] }, dim: 'b.width', min: 50 },
      { when: { 'b.size': ['50'] }, dim: 'a.width', min: 60 },
      { when: { 'a.size': ['60'] }, dim: 'b.width', min: 60 },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const ladderSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matWideSteps, config: {}, size: {} },
      { id: 'b', matrix: matWideSteps, config: {}, size: {} },
    ],
    pairs: [pReciprocalLadder],
    preserveExplicit: true,
  });
  assert.equal(ladderSaved.ok, true, 'reciprocal deferred conditional minimums must converge to fixed point 60/60');
  assert.equal(ladderSaved.sizes.a?.width, 60);
  assert.equal(ladderSaved.sizes.b?.width, 60);
  assert.equal(ladderSaved.configs.a?.size, '60');
  assert.equal(ladderSaved.configs.b?.size, '60');

  // Changing a dimension must evaluate conditional equality against the newly derived size, not an expired pre-change size.
  const pExpiredEqual: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [
      { when: { 'a.size': ['30'] }, cells: { 'b.size': { '30': 'out' } }, reason: 'Cannot use 30 on both.' },
    ],
    sizes: [
      { when: { 'a.size': ['20'] }, equal: ['a.width', 'b.width'] },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const expiredEqChange = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: { size: '20' }, size: { width: 20 } },
      { id: 'b', matrix: matSizeKeyed, config: { size: '20' }, size: { width: 20 } },
    ],
    pairs: [pExpiredEqual],
    changed: { project: 'a', dim: 'width', value: 30 },
  });
  assert.equal(expiredEqChange.ok, true, 'changing a.width to 30 must not propagate through an equality rule gated on a.size=20');
  assert.equal(expiredEqChange.sizes.a?.width, 30);
  assert.equal(expiredEqChange.sizes.b?.width, 20);
  assert.equal(expiredEqChange.configs.a?.size, '30');
  assert.equal(expiredEqChange.configs.b?.size, '20');

  // Reciprocal opposite-width rules that oscillate under synchronous iteration must find a valid fixed point (20/30 or 30/20).
  const pOppositeWidths: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { when: { 'a.size': ['20'] }, dim: 'b.width', min: 30 },
      { when: { 'a.size': ['30'] }, dim: 'b.width', max: 20 },
      { when: { 'b.size': ['20'] }, dim: 'a.width', min: 30 },
      { when: { 'b.size': ['30'] }, dim: 'a.width', max: 20 },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const oppositeOmitted = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matSizeKeyed, config: {}, size: {} },
    ],
    pairs: [pOppositeWidths],
    preserveExplicit: true,
  });
  assert.equal(oppositeOmitted.ok, true, 'oscillating reciprocal opposite-width rules must resolve to a valid fixed point');
  assert.notEqual(oppositeOmitted.sizes.a?.width, oppositeOmitted.sizes.b?.width);
  assert.equal(oppositeOmitted.configs.a?.size, String(oppositeOmitted.sizes.a?.width));
  assert.equal(oppositeOmitted.configs.b?.size, String(oppositeOmitted.sizes.b?.width));

  // Truly unsatisfiable reciprocal self-cycle must still fail cleanly.
  const pUnsatSelfCycle: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { when: { 'a.size': ['20'] }, dim: 'a.width', min: 30 },
      { when: { 'a.size': ['30'] }, dim: 'a.width', max: 20 },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const unsatCycleSaved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matSimple, config: {} },
    ],
    pairs: [pUnsatSelfCycle],
    preserveExplicit: true,
  });
  assert.equal(unsatCycleSaved.ok, false, 'truly unsatisfiable reciprocal cycle must be rejected');

  // Omitted dimensions whose initial defaults hit an invalid size range must invoke fallback search to find the valid fixed point (30/20).
  const pDefaultConflictFixable: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [
      { when: { 'a.size': ['20'] }, dim: 'b.width', min: 30 },
      { dim: 'b.width', max: 20 },
    ],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const fixableSavedBothKeyed = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matSizeKeyed, config: {}, size: {} },
    ],
    pairs: [pDefaultConflictFixable],
    preserveExplicit: true,
  });
  assert.equal(fixableSavedBothKeyed.ok, true, 'preserveExplicit must find valid 30/20 fixed point when omitted defaults hit an empty b.width range');
  assert.equal(fixableSavedBothKeyed.sizes.a?.width, 30);
  assert.equal(fixableSavedBothKeyed.sizes.b?.width, 20);
  assert.equal(fixableSavedBothKeyed.configs.a?.size, '30');
  assert.equal(fixableSavedBothKeyed.configs.b?.size, '20');
  const fixableSavedSingleKeyed = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matUnitWidth, config: {}, size: {} },
    ],
    pairs: [pDefaultConflictFixable],
    preserveExplicit: true,
  });
  assert.equal(fixableSavedSingleKeyed.ok, true, 'preserveExplicit must also find valid 30/20 when only A has a derived size axis');
  assert.equal(fixableSavedSingleKeyed.sizes.a?.width, 30);
  assert.equal(fixableSavedSingleKeyed.sizes.b?.width, 20);

  // Explicit saved dimension conflicting with a conditional minimum must still resolve when an omitted derived dimension can satisfy it.
  const pExplicitCondMin: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    sizes: [{ when: { 'a.size': ['20'] }, dim: 'b.width', min: 30 }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const explicitB20Saved = solvePairOptions({
    members: [
      { id: 'a', matrix: matSizeKeyed, config: {}, size: {} },
      { id: 'b', matrix: matUnitWidth, config: {}, size: { width: 20 } },
    ],
    pairs: [pExplicitCondMin],
    preserveExplicit: true,
  });
  assert.equal(explicitB20Saved.ok, true, 'preserveExplicit must adjust omitted a.width to 30 to honor explicit b.width=20');
  assert.equal(explicitB20Saved.sizes.a?.width, 30);
  assert.equal(explicitB20Saved.sizes.b?.width, 20);

  // Loaded matrices missing a referenced alignment place must be rejected consistently across selection, option solving, and alignment,
  // while summary-only selection without matrix metadata stays permissive and legacy seats still resolve.
  const matWithPlaceAndSeat: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [{ id: 'active-place', at: [10, 0, 0] }],
    seats: [{ id: 'legacy-seat', at: [0, 10, 0] }],
  };
  const pRemovedPlace: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', place: 'removed-place' }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const pLegacySeat: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', place: 'legacy-seat' }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const removedSummaryOnly = evaluateSelection(
    ['a', 'b'],
    { a__b: pRemovedPlace },
    { a: { label: 'A' }, b: { label: 'B' } },
  );
  assert.equal(removedSummaryOnly.ok, true, 'summary-only selection without matrix metadata must not reject undeclared places');
  const removedWithMatrix = evaluateSelection(
    ['a', 'b'],
    { a__b: pRemovedPlace },
    { a: { label: 'A', matrix: matWithPlaceAndSeat }, b: { label: 'B', matrix: matWithPlaceAndSeat } },
  );
  assert.equal(removedWithMatrix.ok, false, 'evaluateSelection must reject an alignment referencing a missing place on a loaded matrix');
  assert.equal(removedWithMatrix.code, 'disconnected');
  const removedOptions = solvePairOptions({
    members: [
      { id: 'a', matrix: matWithPlaceAndSeat, config: {} },
      { id: 'b', matrix: matWithPlaceAndSeat, config: {} },
    ],
    pairs: [pRemovedPlace],
  });
  assert.equal(removedOptions.ok, false, 'solvePairOptions must reject an alignment referencing a missing place on a loaded matrix');
  const removedOptionsExplicit = solvePairOptions({
    members: [
      { id: 'a', matrix: matWithPlaceAndSeat, config: {} },
      { id: 'b', matrix: matWithPlaceAndSeat, config: {} },
    ],
    pairs: [pRemovedPlace],
    preserveExplicit: true,
  });
  assert.equal(removedOptionsExplicit.ok, false, 'preserveExplicit must also reject an alignment referencing a missing place');
  const removedAlign = solveAlignGraph({
    members: [
      { id: 'a', matrix: matWithPlaceAndSeat, config: {} },
      { id: 'b', matrix: matWithPlaceAndSeat, config: {} },
    ],
    pairs: [pRemovedPlace],
  });
  assert.equal(removedAlign.ok, false, 'solveAlignGraph must reject the missing place');
  const legacySeatEval = evaluateSelection(
    ['a', 'b'],
    { a__b: pLegacySeat },
    { a: { label: 'A', matrix: matWithPlaceAndSeat }, b: { label: 'B', matrix: matWithPlaceAndSeat } },
  );
  assert.equal(legacySeatEval.ok, true, 'evaluateSelection must accept a matching legacy seat on a loaded matrix');
  const legacySeatOptions = solvePairOptions({
    members: [
      { id: 'a', matrix: matWithPlaceAndSeat, config: {} },
      { id: 'b', matrix: matWithPlaceAndSeat, config: {} },
    ],
    pairs: [pLegacySeat],
  });
  assert.equal(legacySeatOptions.ok, true, 'solvePairOptions must accept a matching legacy seat on a loaded matrix');
  const legacySeatAlign = solveAlignGraph({
    members: [
      { id: 'a', matrix: matWithPlaceAndSeat, config: {} },
      { id: 'b', matrix: matWithPlaceAndSeat, config: {} },
    ],
    pairs: [pLegacySeat],
  });
  assert.equal(legacySeatAlign.ok, true, 'solveAlignGraph must accept a matching legacy seat on a loaded matrix');

  // Legacy seats omitting coordinates must default to the origin, while places without coordinates or bounds still fail.
  const matLegacyNoAt: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    seats: [{ id: 'dock', rotate: [0, 0, 90] }],
  };
  const matEmpty: MatrixDocument = { version: 1, axes: [], sections: [], rows: [] };
  const pLegacyDock: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [{ a: { project: 'a', place: 'dock' }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const dockAlign = solveAlignGraph({
    members: [
      { id: 'a', matrix: matLegacyNoAt, config: {} },
      { id: 'b', matrix: matEmpty, config: {} },
    ],
    pairs: [pLegacyDock],
  });
  assert.equal(dockAlign.ok, true, 'legacy seat without coordinates must default to origin with its rotation');
  const dockPose = dockAlign.placements.b?.[0];
  assert.ok(dockPose, 'dock alignment must place b');
  assert.ok(Math.abs((dockPose[12] ?? 0)) < 1e-9 && Math.abs((dockPose[13] ?? 0)) < 1e-9 && Math.abs((dockPose[14] ?? 0)) < 1e-9);
  assert.ok(Math.abs((dockPose[0] ?? 0)) < 1e-9 && Math.abs((dockPose[1] ?? 0) - 1) < 1e-9);

  const matPlaceNoAt: MatrixDocument = {
    version: 1,
    axes: [],
    sections: [],
    rows: [],
    places: [{ id: 'bare', rotate: [0, 0, 90] }],
  };
  const barePlaceAlign = solveAlignGraph({
    members: [
      { id: 'a', matrix: matPlaceNoAt, config: {} },
      { id: 'b', matrix: matEmpty, config: {} },
    ],
    pairs: [{
      format: PAIR_MATRIX_FORMAT,
      projects: ['a', 'b'],
      align: [{ a: { project: 'a', place: 'bare' }, b: { project: 'b', at: [0, 0, 0] } }],
    }],
  });
  assert.equal(barePlaceAlign.ok, false, 'non-seat place without coordinates or bounds must still be rejected');

  // Floating-point boundary noise at the 0.05 mm cycle limit and rotated toleranceMm: 0 self-reverse edges must pass,
  // while genuine out-of-tolerance cycles still fail.
  const pFloatCycleBoundary: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [
      { a: { project: 'a', at: [10, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } },
      { a: { project: 'a', at: [10.05, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } },
    ],
  };
  const floatCycleRes = solveAlignGraph({
    members: [{ id: 'a', config: {} }, { id: 'b', config: {} }],
    pairs: [pFloatCycleBoundary],
  });
  assert.equal(floatCycleRes.ok, true, '10 and 10.05 mm parallel alignments must pass the 0.05 mm tolerance despite IEEE-754 rounding');

  const pFloatCycleOver: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [
      { a: { project: 'a', at: [10, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } },
      { a: { project: 'a', at: [10.06, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } },
    ],
  };
  const floatCycleOverRes = solveAlignGraph({
    members: [{ id: 'a', config: {} }, { id: 'b', config: {} }],
    pairs: [pFloatCycleOver],
  });
  assert.equal(floatCycleOverRes.ok, false, '10 and 10.06 mm parallel alignments must still fail the 0.05 mm tolerance');

  const pRotatedZeroTol: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    align: [
      {
        a: { project: 'a', at: [17, 29, 43], rotate: [15, 37, 63] },
        b: { project: 'b', at: [5, 11, 13], rotate: [25, 41, 71] },
        toleranceMm: 0,
      },
    ],
  };
  const rotatedZeroTolRes = solveAlignGraph({
    members: [{ id: 'a', config: {} }, { id: 'b', config: {} }],
    pairs: [pRotatedZeroTol],
  });
  assert.equal(rotatedZeroTolRes.ok, true, 'a single rotated alignment with toleranceMm: 0 must pass its own reverse traversal');

  // Non-canonical declared size-derived codes (020, 20.0) are unreachable and must be excluded from picker candidates while canonical 20 succeeds.
  const matNonCanonicalSize = (badCode: string): MatrixDocument => ({
    version: 1,
    axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: badCode, default: true }, { code: '30' }] }],
    dimensions: [{ id: 'width', min: 20, max: 30, step: 10, default: 20, snap: true }],
    sections: [],
    rows: [],
  });
  for (const badCode of ['020', '20.0']) {
    const matBad = matNonCanonicalSize(badCode);
    const pBadCode: PairMatrixDocument = {
      format: PAIR_MATRIX_FORMAT,
      projects: ['a', 'b'],
      rules: [{ cells: { 'a.size': { [badCode]: 'need' } } }],
      align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
    };
    const badPick = evaluateSelection(
      ['a', 'b'],
      { a__b: pBadCode },
      { a: { label: 'A', matrix: matBad }, b: { label: 'B', matrix: matEmpty } },
    );
    assert.equal(badPick.ok, false, `evaluateSelection must reject unreachable derived size code ${badCode}`);
    const badSolve = solvePairOptions({
      members: [{ id: 'a', matrix: matBad, config: {} }, { id: 'b', matrix: matEmpty, config: {} }],
      pairs: [pBadCode],
    });
    assert.equal(badSolve.ok, false, `solvePairOptions must reject unreachable derived size code ${badCode}`);
  }
  const pCanonical20: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '20': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  const goodPick = evaluateSelection(
    ['a', 'b'],
    { a__b: pCanonical20 },
    { a: { label: 'A', matrix: matSizeKeyed }, b: { label: 'B', matrix: matEmpty } },
  );
  assert.equal(goodPick.ok, true, 'canonical derived size code 20 control must pass evaluateSelection');
  const goodSolve = solvePairOptions({
    members: [{ id: 'a', matrix: matSizeKeyed, config: {} }, { id: 'b', matrix: matEmpty, config: {} }],
    pairs: [pCanonical20],
  });
  assert.equal(goodSolve.ok, true, 'canonical derived size code 20 control must pass solvePairOptions');

  // Negative zero (-0 and multidimensional 0X-0) must never be treated as canonical in either need or out rules.
  const matZeroNegZero: MatrixDocument = {
    version: 1,
    axes: [{ id: 'size', fromDimensions: ['width'], values: [{ code: '-0', default: true }, { code: '30' }] }],
    dimensions: [{ id: 'width', min: 0, max: 30, step: 10, default: 0, snap: true }],
    sections: [],
    rows: [],
  };
  const pNegZeroNeed: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '-0': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.equal(
    evaluateSelection(['a', 'b'], { a__b: pNegZeroNeed }, { a: { label: 'A', matrix: matZeroNegZero }, b: { label: 'B', matrix: matEmpty } }).ok,
    false,
    'evaluateSelection must reject -0: need because applySizeKeys produces 0',
  );
  assert.equal(
    solvePairOptions({ members: [{ id: 'a', matrix: matZeroNegZero, config: {} }, { id: 'b', matrix: matEmpty, config: {} }], pairs: [pNegZeroNeed] }).ok,
    false,
    'solvePairOptions must reject -0: need',
  );
  const pNegZeroOutMax0: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.size': { '-0': 'out' } } }],
    sizes: [{ dim: 'a.width', max: 0 }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.equal(
    evaluateSelection(['a', 'b'], { a__b: pNegZeroOutMax0 }, { a: { label: 'A', matrix: matZeroNegZero }, b: { label: 'B', matrix: matEmpty } }).ok,
    true,
    'evaluateSelection must accept width=0 when only -0 is ruled out because derived code 0 is unlisted and valid',
  );
  const negZeroOutSolve = solvePairOptions({
    members: [{ id: 'a', matrix: matZeroNegZero, config: {} }, { id: 'b', matrix: matEmpty, config: {} }],
    pairs: [pNegZeroOutMax0],
  });
  assert.equal(negZeroOutSolve.ok, true);
  assert.equal(negZeroOutSolve.sizes.a?.width, 0);
  assert.equal(negZeroOutSolve.configs.a?.size, '0');

  const matMultiNegZero: MatrixDocument = {
    version: 1,
    axes: [{ id: 'box', fromDimensions: ['width', 'depth'], values: [{ code: '0X-0', default: true }, { code: '10X10' }] }],
    dimensions: [
      { id: 'width', min: 0, max: 10, step: 10, default: 0, snap: true },
      { id: 'depth', min: 0, max: 10, step: 10, default: 0, snap: true },
    ],
    sections: [],
    rows: [],
  };
  const pMultiNegZeroNeed: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.box': { '0X-0': 'need' } } }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.equal(
    evaluateSelection(['a', 'b'], { a__b: pMultiNegZeroNeed }, { a: { label: 'A', matrix: matMultiNegZero }, b: { label: 'B', matrix: matEmpty } }).ok,
    false,
    'evaluateSelection must reject multidimensional 0X-0: need',
  );
  const pMultiNegZeroOutMax0: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'b'],
    rules: [{ cells: { 'a.box': { '0X-0': 'out' } } }],
    sizes: [{ dim: 'a.width', max: 0 }, { dim: 'a.depth', max: 0 }],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }],
  };
  assert.equal(
    evaluateSelection(['a', 'b'], { a__b: pMultiNegZeroOutMax0 }, { a: { label: 'A', matrix: matMultiNegZero }, b: { label: 'B', matrix: matEmpty } }).ok,
    true,
    'evaluateSelection must accept 0X0 when only 0X-0 is ruled out',
  );
  const multiNegZeroOutSolve = solvePairOptions({
    members: [{ id: 'a', matrix: matMultiNegZero, config: {} }, { id: 'b', matrix: matEmpty, config: {} }],
    pairs: [pMultiNegZeroOutMax0],
  });
  assert.equal(multiNegZeroOutSolve.ok, true);
  assert.equal(multiNegZeroOutSolve.configs.a?.box, '0X0');

  // Valid project IDs colliding with Object.prototype keys (such as constructor) must not crash repeated alignment.
  const pProtoRepeat: PairMatrixDocument = {
    format: PAIR_MATRIX_FORMAT,
    projects: ['a', 'constructor'],
    align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'constructor', at: [0, 0, 0], repeat: true } }],
  };
  const protoEval = evaluateSelection(
    ['a', 'constructor'],
    { 'a+constructor': pProtoRepeat },
    { a: { label: 'A', matrix: matEmpty }, constructor: { label: 'C', matrix: matEmpty } },
  );
  assert.equal(protoEval.ok, true);
  const protoAlign = solveAlignGraph({
    members: [{ id: 'a', matrix: matEmpty, config: {} }, { id: 'constructor', matrix: matEmpty, config: {} }],
    pairs: [pProtoRepeat],
  });
  assert.equal(protoAlign.ok, true, 'repeated alignment on a member named constructor must succeed without prototype collision');
  assert.equal(protoAlign.repeatCounts.constructor, 1);
  assert.equal(protoAlign.placements.constructor?.length, 1);

  // Underscore legacy member IDs allowed by route parsing must return a structured refusal from pair selection rather than throwing.
  const underscoreEval = evaluateSelection(
    ['old_a', 'b'],
    {},
    { old_a: { label: 'Old A' }, b: { label: 'B' } },
  );
  assert.equal(underscoreEval.ok, false);
  assert.equal(underscoreEval.code, 'unknown');
  const underscoreUntick = canUntickMember(
    ['old_a', 'b'],
    'b',
    {},
    { old_a: { label: 'Old A' }, b: { label: 'B' } },
  );
  assert.equal(underscoreUntick.ok, false);
  assert.equal(underscoreUntick.code, 'unknown');

  // Alignment cycle validation must be independent of rule declaration order across all permutations.
  const permsOf3 = (xs: readonly [number, number, number]): [number, number, number][] => [
    [xs[0], xs[1], xs[2]],
    [xs[0], xs[2], xs[1]],
    [xs[1], xs[0], xs[2]],
    [xs[1], xs[2], xs[0]],
    [xs[2], xs[0], xs[1]],
    [xs[2], xs[1], xs[0]],
  ];
  for (const order of permsOf3([10, 10.04, 9.96])) {
    const pCycleOrder: PairMatrixDocument = {
      format: PAIR_MATRIX_FORMAT,
      projects: ['a', 'b'],
      align: order.map(x => ({ a: { project: 'a', at: [x, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } })),
    };
    const res = solveAlignGraph({ members: [{ id: 'a', config: {} }, { id: 'b', config: {} }], pairs: [pCycleOrder] });
    assert.equal(res.ok, false, `0.08 mm spread [${order.join(', ')}] must fail in every declaration order`);
  }
  const okPlacements: (readonly number[])[] = [];
  for (const order of permsOf3([9.98, 10, 10.02])) {
    const pWithinTol: PairMatrixDocument = {
      format: PAIR_MATRIX_FORMAT,
      projects: ['a', 'b'],
      align: order.map(x => ({ a: { project: 'a', at: [x, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } })),
    };
    const res = solveAlignGraph({ members: [{ id: 'a', config: {} }, { id: 'b', config: {} }], pairs: [pWithinTol] });
    assert.equal(res.ok, true, `0.04 mm spread [${order.join(', ')}] must pass in every declaration order`);
    okPlacements.push(res.placements.b?.[0] ?? []);
  }
  for (const mat of okPlacements.slice(1)) {
    assert.deepEqual(mat, okPlacements[0], 'winning placement matrix must be invariant across align rule permutations');
  }

  // A 4-node diamond cycle accumulating 0.08 mm across parallel and cycle edges must fail in every edge order.
  for (const abOffsets of [[10, 10.04], [10.04, 10]]) {
    const diamondRes = solveAlignGraph({
      members: [{ id: 'a', config: {} }, { id: 'b', config: {} }, { id: 'c', config: {} }, { id: 'd', config: {} }],
      pairs: [
        {
          format: PAIR_MATRIX_FORMAT,
          projects: ['a', 'b'],
          align: abOffsets.map(x => ({ a: { project: 'a', at: [x, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } })),
        },
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'c'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['b', 'd'], align: [{ a: { project: 'b', at: [0, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['c', 'd'], align: [{ a: { project: 'c', at: [9.96, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
      ],
    });
    assert.equal(diamondRes.ok, false, `4-node diamond with 0.08 mm cycle error must fail for a-b order [${abOffsets.join(', ')}]`);
  }

  // A tighter tolerance on a leaf edge must not falsely tighten an unrelated parallel cycle on its parent.
  const leafTolRes = solveAlignGraph({
    members: [{ id: 'a', config: {} }, { id: 'b', config: {} }, { id: 'c', config: {} }],
    pairs: [
      {
        format: PAIR_MATRIX_FORMAT,
        projects: ['a', 'b'],
        align: [
          { a: { project: 'a', at: [10, 0, 0] }, b: { project: 'b', at: [0, 0, 0] }, toleranceMm: 0.05 },
          { a: { project: 'a', at: [10.04, 0, 0] }, b: { project: 'b', at: [0, 0, 0] }, toleranceMm: 0.05 },
        ],
      },
      {
        format: PAIR_MATRIX_FORMAT,
        projects: ['b', 'c'],
        align: [{ a: { project: 'b', at: [5, 0, 0] }, b: { project: 'c', at: [0, 0, 0] }, toleranceMm: 0.01 }],
      },
    ],
  });
  assert.equal(leafTolRes.ok, true, 'tighter tolerance on a leaf edge must not tighten its parent cycle');

  // Adding a hub member connected at zero offset to all nodes of a 0.06 mm cycle must not hide the cycle error.
  const hubCyclePairs: PairMatrixDocument[] = [
    { format: PAIR_MATRIX_FORMAT, projects: ['b', 'c'], align: [{ a: { project: 'b', at: [0.02, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }] },
    { format: PAIR_MATRIX_FORMAT, projects: ['c', 'd'], align: [{ a: { project: 'c', at: [0.02, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
    { format: PAIR_MATRIX_FORMAT, projects: ['b', 'd'], align: [{ a: { project: 'b', at: [-0.02, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
  ];
  assert.equal(
    solveAlignGraph({
      members: [{ id: 'b', config: {} }, { id: 'c', config: {} }, { id: 'd', config: {} }],
      pairs: hubCyclePairs,
    }).ok,
    false,
    'standalone 0.06 mm b-c-d cycle must fail',
  );
  assert.equal(
    solveAlignGraph({
      members: [{ id: 'a', config: {} }, { id: 'b', config: {} }, { id: 'c', config: {} }, { id: 'd', config: {} }],
      pairs: [
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'b'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'c'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'd'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
        ...hubCyclePairs,
      ],
    }).ok,
    false,
    'adding hub member a with zero-offset edges to b, c, and d must still reject the 0.06 mm b-c-d cycle',
  );
  assert.equal(
    solveAlignGraph({
      members: [{ id: 'a', config: {} }, { id: 'b', config: {} }, { id: 'c', config: {} }, { id: 'd', config: {} }],
      pairs: [
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'b'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'b', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'c'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['a', 'd'], align: [{ a: { project: 'a', at: [0, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['b', 'c'], align: [{ a: { project: 'b', at: [0.02, 0, 0] }, b: { project: 'c', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['c', 'd'], align: [{ a: { project: 'c', at: [0.02, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
        { format: PAIR_MATRIX_FORMAT, projects: ['b', 'd'], align: [{ a: { project: 'b', at: [0.02, 0, 0] }, b: { project: 'd', at: [0, 0, 0] } }] },
      ],
    }).ok,
    true,
    'hub member with all cycles within 0.04 mm must pass',
  );

  // Dense complete graphs of 9, 10, and 16 members with one 0.01 mm offset on either an interior edge (b-c) or a root edge (a-b) must pass cleanly.
  for (const count of [9, 10, 16]) {
    for (const [offU, offV] of [['b', 'c'], ['a', 'b']] as const) {
      const ids = Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i));
      const densePairs: PairMatrixDocument[] = [];
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const u = ids[i] as string;
          const v = ids[j] as string;
          const dx = u === offU && v === offV ? 0.01 : 0;
          densePairs.push({
            format: PAIR_MATRIX_FORMAT,
            projects: [u, v],
            align: [{ a: { project: u, at: [dx, 0, 0] }, b: { project: v, at: [0, 0, 0] } }],
          });
        }
      }
      const denseRes = solveAlignGraph({
        members: ids.map(id => ({ id, config: {} })),
        pairs: densePairs,
      });
      assert.equal(denseRes.ok, true, `dense ${count}-member graph with one 0.01 mm offset on ${offU}-${offV} must pass within tolerance`);
    }
  }
});

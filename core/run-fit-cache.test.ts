// Headless test: the run-fit cache carries its samples into the cell's LIVE
// orientation even when the cell's matrixWorld has not been refreshed yet
// (an Orient gesture sets the quaternion and refits before any render).
// Run: node core/run-fit-cache.test.ts from the Builder root.

import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location = ({search:'', pathname:'/studio.html'}) as unknown as Location;

const THREE = await import('three');
const { MATRIX_STATE, setMatrix } = await import('./state-matrix.js');
const { SEQUENCE_STATE, setSequence } = await import('./state-sequence.js');
const { MODEL_STATE, setModel } = await import('./state-model.js');
const { cachedRunFitSamples } = await import('./consumer-fit.js');
const { at } = await import('./checked.js');

const near=(actual: number[], expected: number[], msg: string, eps=1e-6)=>assert.ok(actual.length===expected.length && actual.every((v,i)=>Math.abs(v-at(expected,i))<eps), msg);

const root=new THREE.Group(), cell=new THREE.Group(); root.add(cell); root.position.set(10,0,0); root.updateMatrixWorld(true);

// a stable document identity for the cache validity check
test('first call returns the computed world-space sample', () => {
  // Deliberately empty stand-ins: the cache reads only their identity.
  setSequence('SEQ', SEQUENCE_STATE.SEQ || {} as import('./state.js').BuilderSequence); setModel('registry', MODEL_STATE.registry || new Map()); setMatrix('MAT', MATRIX_STATE.MAT || {} as import('./build-resolve.js').MatrixDocument); setSequence('seqRev', 7);

  const first=cachedRunFitSamples('test|run', ()=>({pts:[11,0,0], box:new THREE.Box3().setFromArray([11,0,0])}), cell);
  near(first.pts, [11,0,0], 'first call returns the computed world-space sample');
});

// rotate the cell 90 degrees about Y WITHOUT refreshing matrixWorld: the point
// at cell-local (1,0,0) now sits at world (10,0,-1)
test('cached sample is carried into the live cell orientation before any render', () => {
  cell.quaternion.setFromAxisAngle(new THREE.Vector3(0,1,0), Math.PI/2);
  let recomputed=false;
  const second=cachedRunFitSamples('test|run', ()=>{ recomputed=true; return {pts:[0,0,0], box:new THREE.Box3()}; }, cell);
  assert.ok(!recomputed, 'the second call must hit the cache, not recompute');
  near(second.pts, [10,0,-1], 'cached sample is carried into the live cell orientation before any render');
});

// a third call with no further change returns the carried sample unchanged
test('an unchanged orientation keeps the carried sample', () => {
  const third=cachedRunFitSamples('test|run', ()=>({pts:[0,0,0], box:new THREE.Box3()}), cell);
  near(third.pts, [10,0,-1], 'an unchanged orientation keeps the carried sample');
});

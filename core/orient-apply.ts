import * as THREE from 'three';
import { setOrient } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { effectiveViewAt } from './camera-fit.js';
import { setCellWorld } from './meshlib.js';

export function effectiveView(vi: number) { return effectiveViewAt(CURSOR_STATE.cur, vi); }

export function applyVariantOrient(vi: number) {
  const q = effectiveView(vi);
  if (q && !Array.isArray(q) && Array.isArray(q.r)) {
    setOrient('orientR', new THREE.Quaternion().fromArray(q.r));
    setOrient('flipped', !!q.f);
  }
  else if (Array.isArray(q) && q.length === 4) {
    setOrient('orientR', new THREE.Quaternion().fromArray(q));
    setOrient('flipped', false);
  }
  else {
    setOrient('orientR', new THREE.Quaternion());
    setOrient('flipped', false);
  }
  setCellWorld(vi);
}

import * as THREE from 'three';
import { setOrient } from './state.js';
import { CURSOR_STATE } from './state-cursor.js';
import { viewAt } from './camera-fit.js';
import { setCellWorld } from './meshlib.js';

export function applyPageView(): void {
  const view = viewAt(CURSOR_STATE.cur);
  setOrient('orientR', view ? new THREE.Quaternion().fromArray(view.r) : new THREE.Quaternion());
  setOrient('flipped', !!view?.f);
  setCellWorld();
}

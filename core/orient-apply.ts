import * as THREE from 'three';
import { setOrient } from './state.ts';
import { CURSOR_STATE } from './state-cursor.ts';
import { viewAt } from './camera-fit.ts';
import { setCellWorld } from './meshlib.ts';

export function applyPageView(): void {
  const view = viewAt(CURSOR_STATE.cur);
  setOrient('orientR', view ? new THREE.Quaternion().fromArray(view.r) : new THREE.Quaternion());
  setOrient('flipped', !!view?.f);
  setCellWorld();
}

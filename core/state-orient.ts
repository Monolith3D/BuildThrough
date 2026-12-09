import type * as THREE from 'three';
import { stateOwner } from './state-owner.js';
import { generation } from './state-lease.js';

interface OrientFields {
  orientZ: number;
  editorCam: { pos: THREE.Vector3; target: THREE.Vector3 } | null;
  orientR: THREE.Quaternion;
  _cfgOrientReset: boolean;
  cfgOrienting: boolean;
  flipped: boolean;
  _cfgOrientPrev: { dir:number[]|null } | null;
  orienting: number | null;
}

const owner = stateOwner<OrientFields>();
export const ORIENT_STATE: Readonly<OrientFields> = owner.state;
const sessions = generation();
export function setOrient<K extends keyof OrientFields>(key: K, value: Required<OrientFields>[K]): Required<OrientFields>[K] {
  if(key === 'orienting' || key === 'cfgOrienting') sessions.begin();
  return owner.set(key, value);
}

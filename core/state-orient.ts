import type * as THREE from 'three';
import { stateOwner } from './state-owner.js';

interface OrientFields {
  orientZ: number;
  orientR: THREE.Quaternion;
  flipped: boolean;
  orienting: number | null;
}

const owner = stateOwner<OrientFields>();
export const ORIENT_STATE: Readonly<OrientFields> = owner.state;
export const setOrient = owner.set;

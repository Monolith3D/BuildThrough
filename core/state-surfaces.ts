import type { Lease } from './state-lease.js';
import { stateOwner } from './state-owner.js';

interface SurfacesFields {
  _phaseSurfaceIds: string[];
  _baseView: string;
  _navTok: number;
  _vnav: boolean;
  builderOn: boolean;
  builderPreview: boolean;
  configOn: boolean;
  delivOn: boolean;
  aboutOn: boolean;
  primerOn: boolean;
  guideOn: boolean;
  introOn: boolean;
  introScene: boolean;
}

const owner = stateOwner<SurfacesFields>();
export const SURFACES_STATE: Readonly<SurfacesFields> = owner.state;
export const setSurfaces = owner.set;

export function supersedeRoute(): Lease {
  const token = setSurfaces('_navTok', SURFACES_STATE._navTok + 1);
  return { current: () => token === SURFACES_STATE._navTok };
}
export function routeLease(): Lease {
  const token = SURFACES_STATE._navTok;
  return { current: () => token === SURFACES_STATE._navTok };
}

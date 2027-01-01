import { REFERENCE_TAN_HALF_V } from './reference-frame.js';

interface Leg { moved: number; distance: number }
export type CameraTravel = (share: number) => Leg;

export function cameraTravel(pan: number, from: number, to: number): CameraTravel {
  const high = 2 * REFERENCE_TAN_HALF_V, near = from * high, far = to * high;
  if (pan <= 1e-3 * Math.min(near, far)) return share => ({ moved: share, distance: from * (to / from) ** share });
  const grows = far * far - near * near, wide = 4 * pan * pan;
  const start = -Math.asinh((grows + wide) / (4 * near * pan)), length = -Math.asinh((grows - wide) / (4 * far * pan)) - start;
  return share => {
    const now = start + length * share;
    return { moved: near / 2 * Math.sinh(length * share) / Math.cosh(now) / pan, distance: from * Math.cosh(start) / Math.cosh(now) };
  };
}

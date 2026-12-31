import { REFERENCE_TAN_HALF_V } from './reference-frame.js';

export interface Leg { moved: number; distance: number }
export interface CameraTravel { effort: number; at: (share: number) => Leg }

export function cameraTravel(pan: number, from: number, to: number): CameraTravel {
  const rho = Math.SQRT2, high = 2 * REFERENCE_TAN_HALF_V, near = from * high, far = to * high;
  if (pan <= 1e-3 * Math.min(near, far)) return { effort: Math.abs(Math.log(to / from)) / rho, at: share => ({ moved: share, distance: from * (to / from) ** share }) };
  const grows = far * far - near * near, wide = 4 * pan * pan;
  const start = -Math.asinh((grows + wide) / (4 * near * pan)), length = -Math.asinh((grows - wide) / (4 * far * pan)) - start;
  return { effort: length / rho, at: share => {
    const now = start + length * share;
    return { moved: near / 2 * (Math.cosh(start) * Math.tanh(now) - Math.sinh(start)) / pan, distance: from * Math.cosh(start) / Math.cosh(now) };
  } };
}

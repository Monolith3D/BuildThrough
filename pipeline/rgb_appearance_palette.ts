import { got } from '../server/checked.ts';
import { compareCodePoints, numberFrom } from '../server/json_value.ts';
import { roundHalfEven, roundHalfEvenToInteger } from '../server/rounding.ts';

type Rgb255 = [number, number, number];

export const APPEARANCE_RGB_255 = new Map<string, Rgb255>([['_unmapped', [128, 128, 128]]]);

export function roundedRgb(rgb: Iterable<unknown> | null | undefined): [number, number, number] | null {
  if (rgb === null || rgb === undefined) return null;
  const values = [...rgb].slice(0, 3).map(value => numberFrom(value));
  if (values.length !== 3 || !values.every(value => Number.isFinite(value))) return null;
  return values.map(value => roundHalfEven(Math.max(0.0, Math.min(1.0, value)), 3)) as [number, number, number];
}

export function classify(rgb: Iterable<unknown> | null | undefined, _threshold = 0.0): [string | null, number] {
  const values = roundedRgb(rgb);
  if (values === null) return [null, 0.0];
  const rgb255 = values.map(value => roundHalfEvenToInteger(value * 255)) as Rgb255;
  const name = 'Source_Color_' + rgb255.map(value => String(value).padStart(3, '0')).join('_');
  APPEARANCE_RGB_255.set(name, rgb255);
  return [name, 1.0];
}

export function mappingTable(): { appearance: string; rgb255: number[] }[] {
  return [...APPEARANCE_RGB_255.keys()].sort(compareCodePoints)
    .filter(name => name !== '_unmapped')
    .map(name => ({ appearance: name, rgb255: [...got(APPEARANCE_RGB_255, name)] }));
}

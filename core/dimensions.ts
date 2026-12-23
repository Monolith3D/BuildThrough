import { codeHeadLength, isIncludeField, matrixAxes, sizeKeyed, type BuildConfig, type BuildMatrix, type MatrixDimension } from './build-lanes.ts';

interface DimensionSurfaceGate { available(surface: string, project?: string): boolean; offered(surface: string, project?: string): boolean }
let surfaceGate: DimensionSurfaceGate | null = null;
export const setDimensionSurfaceGate = (gate: DimensionSurfaceGate | null): void => { surfaceGate = gate; };

function surfacePasses(ask: 'available' | 'offered', matrix: BuildMatrix | null | undefined, dimension: MatrixDimension, project?: string): boolean {
  const { surface } = dimension;
  if (!surface) return true;
  const owners = matrix?.combination && dimension.tabs?.length ? dimension.tabs : [project];
  return owners.some(owner => !!surfaceGate?.[ask](surface, owner));
}

export function matrixDimensions(matrix: BuildMatrix | null | undefined, project?: string): MatrixDimension[] {
  const declared = Array.isArray(matrix?.dimensions) ? matrix.dimensions : [];
  return declared.some(d => d?.surface) ? declared.filter(d => surfacePasses('available', matrix, d, project)) : declared;
}

export const offeredDimensions = (matrix: BuildMatrix | null | undefined): MatrixDimension[] =>
  matrixDimensions(matrix).filter(d => surfacePasses('offered', matrix, d));

export const configurableMatrix = (matrix: BuildMatrix | null | undefined): boolean =>
  matrixAxes(matrix).some(axis => !sizeKeyed(axis) && !isIncludeField(matrix, axis.id) && (axis.values?.length ?? 0) > 1) || offeredDimensions(matrix).some(({ min, max }) => max > min);

const boundsMatch = (when: Record<string, string[]> | undefined, config: Record<string, unknown> | null | undefined): boolean => {
  if (!when || typeof when !== 'object' || !config) return false;
  const keys = Object.keys(when);
  return keys.length > 0 && keys.every(id => {
    const listed = when[id];
    const chosen = config[id];
    return Array.isArray(listed) && chosen != null && listed.includes(String(chosen));
  });
};

export function effectiveDimension(dimension: MatrixDimension, config: Record<string, unknown> | null | undefined = null): MatrixDimension {
  const rules = Array.isArray(dimension.bounds) ? dimension.bounds.filter(r => r && boundsMatch(r.when, config)) : [];
  if (!rules.length && !dimension.snap) return dimension;
  let { min, max, step } = dimension, snap = !!dimension.snap;
  for (const r of rules) {
    if (typeof r.min === 'number' && Number.isFinite(r.min)) min = Math.max(min, r.min);
    if (typeof r.max === 'number' && Number.isFinite(r.max)) max = Math.min(max, r.max);
    if (typeof r.step === 'number' && Number.isFinite(r.step) && r.step > 0) step = Math.max(step, r.step);
    if (r.snap) snap = true;
  }
  if (min > max) max = min;
  if (snap && step > 0) max = min + Math.floor((max - min) / step) * step;
  return { ...dimension, min, max, step, snap };
}

export function clampDimension(dimension: MatrixDimension, value: unknown, config: Record<string, unknown> | null | undefined = null): number {
  const eff = effectiveDimension(dimension, config);
  const text = typeof value === 'number' ? value : String(value ?? '').trim();
  const raw = text === '' ? NaN : Number(text);
  const clamped = Math.max(eff.min, Math.min(eff.max, Number.isFinite(raw) ? Math.round(raw) : eff.default));
  if (!eff.snap || !(eff.step > 0)) return clamped;
  const steps = Math.max(0, Math.floor((eff.max - eff.min) / eff.step));
  return eff.min + Math.max(0, Math.min(steps, Math.round((clamped - eff.min) / eff.step))) * eff.step;
}

export function readTypedDimension(dimension: MatrixDimension, text: string): number | null {
  const match = /^([+-]?\d+(?:[.,]\d+)?)\s*(.*)$/.exec(String(text).trim());
  if (!match) return null;
  const unit = String(dimension.unit || '').trim().toLowerCase(), written = String(match[2] || '').toLowerCase();
  if (written && written !== unit) return null;
  const value = Number(String(match[1]).replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

export function stepDimension(dimension: MatrixDimension, value: unknown, direction: number, config: Record<string, unknown> | null | undefined = null): number {
  const eff = effectiveDimension(dimension, config), current = clampDimension(eff, value);
  if (!(eff.step > 0) || !direction) return current;
  const origin = eff.snap ? eff.min : 0, offset = current - origin;
  return clampDimension(eff, origin + (direction > 0 ? Math.floor(offset / eff.step) + 1 : Math.ceil(offset / eff.step) - 1) * eff.step);
}

export const dimensionValues = (matrix: BuildMatrix | null | undefined, size: Record<string, number> | null | undefined): Record<string, number> =>
  Object.fromEntries(matrixDimensions(matrix).map(d => [d.id, clampDimension(d, size?.[d.id])]));

export function dimensionApplies(dimension: MatrixDimension, config: Record<string, unknown> | null | undefined): boolean {
  const when = dimension.when;
  if (!when || typeof when !== 'object') return true;
  return Object.keys(when).every(id => {
    const listed = when[id];
    const chosen = config?.[id];
    return !Array.isArray(listed) || chosen == null || listed.includes(String(chosen));
  });
}

export const effectiveDimensionValues = (matrix: BuildMatrix | null | undefined, size: Record<string, number> | null | undefined, config: Record<string, unknown> | null | undefined, dimensions: readonly MatrixDimension[] = matrixDimensions(matrix)): Record<string, number> =>
  Object.fromEntries(dimensions.map(d => [d.id, clampDimension(d, dimensionApplies(d, config) ? size?.[d.id] : d.default, config)]));

export function dimensionCode(matrix: BuildMatrix | null | undefined, size: Record<string, number> | null | undefined, config: Record<string, unknown> | null | undefined = null, dimensions: readonly MatrixDimension[] = matrixDimensions(matrix)): string {
  if (!dimensions.length) return '';
  const values = effectiveDimensionValues(matrix, size, config, dimensions);
  return dimensions.map(d => String(values[d.id])).join('-');
}

export function parseDimensionCode(matrix: BuildMatrix | null | undefined, parts: readonly unknown[] | null | undefined, config: Record<string, unknown> | null | undefined = null): Record<string, number> {
  const list = Array.isArray(parts) ? parts : [];
  return Object.fromEntries(matrixDimensions(matrix).map((d, i) => [d.id, clampDimension(d, list[i], config)]));
}

export function dimensionTail(matrix: BuildMatrix | null | undefined, code: unknown, dimensions: readonly MatrixDimension[] = matrixDimensions(matrix)): string[] {
  if (!dimensions.length) return [];
  const tail = String(code ?? '').split('-').slice(codeHeadLength(matrix));
  const keyed = tail.length === 1 ? matrixAxes(matrix).find(a => sizeKeyed(a) && a.values.some(v => v.code.toUpperCase() === String(tail[0]).toUpperCase())) : null;
  if (!keyed) return tail;
  const numbers = String(tail[0]).toUpperCase().split('X');
  return dimensions.map(d => {
    const idx = (keyed.fromDimensions || []).indexOf(d.id);
    return idx < 0 ? '' : String(numbers[idx] ?? '');
  });
}

export function applySizeKeys(matrix: BuildMatrix | null | undefined, config: BuildConfig, size: Record<string, number> | null | undefined, dimensions: readonly MatrixDimension[] = matrixDimensions(matrix)): boolean {
  const values = effectiveDimensionValues(matrix, size, config, dimensions);
  let changed = false;
  for (const axis of matrixAxes(matrix).filter(sizeKeyed)) {
    const code = (axis.fromDimensions || []).map(id => String(values[id])).join('X');
    if (config[axis.id] !== code) {
      config[axis.id] = code;
      changed = true;
    }
  }
  return changed;
}

export function unstoredSizeText(label: string, code: string, stored: readonly string[]): string {
  const spell = (v: string) => v.split('X').join(' × ') + ' mm';
  return `No ${label} geometry is generated at ${spell(code)}. Generated sizes: ${stored.map(spell).join(', ')}.`;
}

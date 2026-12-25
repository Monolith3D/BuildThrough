import { axisValueLabel, buildConfigState, matrixAxes, sizeKeyed } from './build-lanes.js';

interface ConfigAxis {
  id: string;
  label?: string;
  values: { code: string; label?: string; default?: boolean; codeParts?: string[] }[];
  codeFields?: string[];
  fromDimensions?: string[]
}
interface ConfigChoiceRow { id: string; label: string; value: string }

export function meaningfulConfigValue(value: unknown) {
  const text = String(value ?? '').trim();
  return !!text && !/^0(?:\.0+)?$/.test(text);
}

export function configChoiceRows(matrix: { axes: ConfigAxis[] } | null | undefined, config: Record<string, string> = {}): ConfigChoiceRow[] {
  if (!Array.isArray(matrix?.axes)) return [];
  const state = buildConfigState(matrix, config);
  const seen = new Set<string>();
  const rows: ConfigChoiceRow[] = [];
  for (const axis of matrixAxes(matrix)) {
    if (!axis || sizeKeyed(axis) || state.inactiveAxes.has(axis.id)) continue;
    const selected = (axis.values || []).find(v => v?.code === state.config[axis.id]);
    const raw = selected && axisValueLabel(axis, selected, state.config);
    if (!meaningfulConfigValue(raw)) continue;
    const label = String(axis.label || axis.id || 'Option').trim();
    const value = String(raw).trim();
    const key = (label + '\n' + value).toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    rows.push({ id: axis.id, label, value });
  }
  return rows;
}

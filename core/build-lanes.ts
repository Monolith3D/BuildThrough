import type { MatrixRow } from './matrix-selection.js';
import { at, must } from './checked.js';
import { sizeKeyed } from './matrix-axis.js';

export { sizeKeyed };

export type BuildConfig = Record<string, string>;
export interface MatrixValue {
  code: string;
  label?: string;
  default?: boolean;
  codeParts?: string[]
}
export type MatrixLabelRules = Record<string, Record<string, Record<string, string>>>;
export interface MatrixAxis {
  id: string;
  label?: string;
  values: MatrixValue[];
  codeFields?: string[];
  labelsWhen?: MatrixLabelRules;
  tab?: string;
  fromDimensions?: string[]
}
export interface MatrixDimensionBounds {
  when: Record<string, string[]>;
  min?: number;
  max?: number;
  step?: number;
  snap?: boolean
}
export interface MatrixDimension {
  id: string;
  label?: string;
  unit?: string;
  min: number;
  max: number;
  step: number;
  default: number;
  snap?: boolean;
  when?: Record<string, string[]>;
  bounds?: MatrixDimensionBounds[];
  tab?: string;
  tabs?: string[]
}
export interface MatrixTab { id: string; label: string; include?: string; guide?: boolean }
export interface BuildMatrix {
  combination?: import('./pairs.js').Combination;
  constraints?: { cells: NonNullable<MatrixRow['cells']>; when: Record<string,string[]>; reason: string }[];
  axes?: MatrixAxis[];
  rows?: MatrixRow[];
  codeOrder?: string[];
  dimensions?: MatrixDimension[];
  tabs?: MatrixTab[]
}

const INCLUDE_FIELD_PREFIX = 'with_';
export const SINGLE_BUILD_CODE = 'ALL';
export const matrixAxes = (matrix: BuildMatrix | null | undefined): MatrixAxis[] => matrix && Array.isArray(matrix.axes) ? matrix.axes : [];
export const matrixTabs = (matrix: Pick<BuildMatrix, 'tabs'> | null | undefined): MatrixTab[] => matrix && Array.isArray(matrix.tabs) ? matrix.tabs : [];
const rowsOf = (matrix: BuildMatrix | null | undefined) => matrix && Array.isArray(matrix.rows) ? matrix.rows : [];
export const defaultValue = (axis: MatrixAxis): MatrixValue | undefined => axis.values?.find(value => value.default) ?? axis.values?.[0];
const axisValue = (axis: MatrixAxis, code: string | undefined) => (axis.values || []).find(value => value.code === code);
const codeCase = (value: unknown) => String(value == null ? '' : value).toUpperCase();
const tabIncluded = (matrix: BuildMatrix | null | undefined, tab: MatrixTab | undefined, config: Readonly<Record<string, unknown>> | null | undefined) => {
  const include = tabIncludeField(matrix, tab);
  return !(include && String((config || {})[include] ?? '') === 'N');
};

export const isIncludeField = (matrix: Pick<BuildMatrix, 'tabs'> | null | undefined, fieldId: string): boolean =>
  fieldId.startsWith(INCLUDE_FIELD_PREFIX) || matrixTabs(matrix).some(tab => tab.include === fieldId);

export function tabIncludeField(matrix: Pick<BuildMatrix, 'axes' | 'tabs'> | null | undefined, tab: MatrixTab | null | undefined): string | undefined {
  if (!tab) return undefined;
  if (tab.include) return tab.include;
  if ('combination' in (matrix ?? {})) return undefined;
  const derived = INCLUDE_FIELD_PREFIX + tab.id, axes = matrixAxes(matrix);
  return axes.some(axis => axis.id === derived) ? derived : axes.find(axis => axis.tab === tab.id && axis.id.startsWith(INCLUDE_FIELD_PREFIX))?.id;
}

export function fieldInBuild(matrix: BuildMatrix | null | undefined, field: { id: string; tab?: string; tabs?: string[] }, config: Readonly<Record<string, unknown>> | null | undefined) {
  if (isIncludeField(matrix, field.id)) return false;
  return tabIncluded(matrix, matrixTabs(matrix).find(item => item.id === fieldTab(matrix, field, config)), config);
}

export function fieldTab(matrix: BuildMatrix | null | undefined, field: { tab?: string; tabs?: string[] }, config: Readonly<Record<string, unknown>> | null | undefined): string | undefined {
  if (!field.tabs?.length) return field.tab;
  const tabs = matrixTabs(matrix);
  return field.tabs.find(id => {
    const tab = tabs.find(item => item.id === id);
    return !!tab && tabIncluded(matrix, tab, config);
  }) ?? field.tabs[0];
}

export const fieldOnTab = (field: { tab?: string } | null | undefined, tabId: string) => !(field && typeof field.tab === 'string' ? field.tab : '') || field?.tab === tabId;
export const codeFieldsOf = (axis: MatrixAxis | null | undefined): string[] => Array.isArray(axis?.codeFields) ? axis.codeFields.filter(field => typeof field === 'string' && !!field) : [];
export function codePositionsOf(axis: MatrixAxis | null | undefined): string[] {
  const fields = codeFieldsOf(axis);
  return fields.length ? fields : [String(axis?.id || '')];
}
export const unstoredSizeKey = (matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined): MatrixAxis | null =>
  matrixAxes(matrix).find(axis => sizeKeyed(axis) && config?.[axis.id] != null && !axisValue(axis, config[axis.id])) || null;

export function valueCodeParts(axis: MatrixAxis | null | undefined, value: MatrixValue | null | undefined): string[] {
  const parts = Array.isArray(value?.codeParts) ? value.codeParts.map(String) : [];
  return parts.length === codePositionsOf(axis).length ? parts : [String(value?.code ?? '')];
}

export const singleBuildMatrix = (matrix: BuildMatrix | null | undefined): boolean => !!matrix && !matrix.combination && !matrixAxes(matrix).some(axis => !sizeKeyed(axis));

export function codePositions(matrix: BuildMatrix | null | undefined): string[] {
  const own = matrixAxes(matrix).filter(axis => !sizeKeyed(axis)).flatMap(codePositionsOf);
  const pinned = Array.isArray(matrix?.codeOrder) ? matrix.codeOrder.map(String) : [];
  if (!pinned.length) return own;
  const declared = new Set(own), out: string[] = [];
  for (const position of [...pinned, ...own]) if (declared.has(position) && !out.includes(position)) out.push(position);
  return out;
}

export function axisValueLabel(axis: MatrixAxis | null | undefined, value: MatrixValue | null | undefined, config?: BuildConfig | null) {
  const rules = axis?.labelsWhen;
  if (rules && value && config) {
    for (const field of Object.keys(rules)) {
      const selected = config[field], renamed = selected != null ? rules[field]?.[selected] : null;
      if (renamed?.[value.code]) return renamed[value.code];
    }
  }
  return value && (value.label || value.code) || '';
}

function optionRows(matrix: BuildMatrix | null | undefined) {
  const out = new Map<string, MatrixRow[]>();
  for (const row of rowsOf(matrix)) if (row?.kind === 'option' && row.optAxis && row.optCode) out.set(row.optAxis + '|' + row.optCode, [...(out.get(row.optAxis + '|' + row.optCode) ?? []), row]);
  return out;
}

export function optionExclusions(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined, explain?: (key: string, axis: MatrixAxis) => void) {
  const options = optionRows(matrix), exclusions = new Set<string>();
  for (const axis of matrixAxes(matrix)) {
    for (const row of options.get(axis.id + '|' + (config?.[axis.id] ?? '')) ?? []) {
      if (!row.cells || (row.when && !Object.entries(row.when).every(([id, codes]) => codes.includes(config?.[id] ?? '')))) continue;
      for (const [target, marks] of Object.entries(row.cells)) for (const [code, mark] of Object.entries(marks || {})) {
        if (mark !== 'out') continue;
        const key = target + '|' + code;
        if (explain && !exclusions.has(key)) explain(key, axis);
        exclusions.add(key);
      }
    }
  }
  for (const rule of matrix?.constraints ?? []) if (rowApplies(rule,config))
    for (const [target, marks] of Object.entries(rule.cells)) for (const code of Object.keys(marks)) exclusions.add(target + '|' + code);
  return exclusions;
}

function rawConfigState(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) {
  const exclusions = optionExclusions(matrix, config), inactiveAxes = new Set<string>();
  for (const axis of matrixAxes(matrix)) {
    const values = Array.isArray(axis?.values) ? axis.values : [];
    if (values.length && values.every(value => exclusions.has(axis.id + '|' + value.code))) inactiveAxes.add(axis.id);
  }
  return { exclusions, inactiveAxes };
}

export function resolveAxisValue(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined, axis: MatrixAxis | null | undefined, letters: Record<string, string>) {
  if (!axis) return null;
  const { exclusions } = rawConfigState(matrix, config), values = axis.values || [];
  const open = values.filter(value => !exclusions.has(axis.id + '|' + value.code));
  const pool = open.length ? open : values;
  if (!pool.length) return null;
  const live = codePositionsOf(axis).map((field, index) => ({ field, index })).filter(({ index }) => new Set(pool.map(value => valueCodeParts(axis, value)[index])).size > 1);
  const matching = pool.filter(value => live.every(({ field, index }) => letters[field] == null || codeCase(valueCodeParts(axis, value)[index]) === codeCase(letters[field])));
  const choices = matching.length ? matching : pool, current = config?.[axis.id];
  return (choices.find(value => value.code === current) ?? at(choices, 0)).code;
}

export function applyCodeFieldLetters(matrix: BuildMatrix | null | undefined, config: BuildConfig, source: Record<string, string | undefined> = config) {
  for (const axis of matrixAxes(matrix)) {
    const fields = codeFieldsOf(axis);
    if (!fields.length) continue;
    const value = axisValue(axis, config?.[axis.id]), letters: Record<string, string> = {};
    if (value) {
      const parts = valueCodeParts(axis, value);
      codePositionsOf(axis).forEach((field, index) => { if (parts[index] != null) letters[field] = parts[index]; });
    }
    let named = false;
    for (const field of fields) {
      const v = source?.[field];
      if (v != null) {
        letters[field] = String(v);
        named = true;
      }
    }
    if (!named) continue;
    const code = resolveAxisValue(matrix, config, axis, letters);
    if (code != null) config[axis.id] = code;
  }
  return config;
}

export function canonicalBuildConfig(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined): BuildConfig {
  const out: BuildConfig = { ...(config || {}) }, axes = matrixAxes(matrix);
  if (axes.some(axis => codeFieldsOf(axis).length && !axisValue(axis, out[axis.id]))) applyCodeFieldLetters(matrix, out, config || {});
  for (let guard = 0; guard < 25; guard++) {
    const { inactiveAxes } = rawConfigState(matrix, out);
    let changed = false;
    for (const axis of axes) {
      if (!inactiveAxes.has(axis.id)) continue;
      const fallback = axis.values?.[0]?.code;
      if (fallback != null && out[axis.id] !== fallback) {
        out[axis.id] = fallback;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

const rowApplies = (row: MatrixRow, config: BuildConfig | null | undefined) => !row.when || Object.entries(row.when).every(([id, codes]) => codes.includes(config?.[id] ?? ''));
const optionRulesOut = (rows: MatrixRow[] | undefined, axisId: string, code: string | undefined, config?: BuildConfig | null, strict = false) =>
  code != null && (rows ?? []).some(row => (strict ? rowApplies(row, config) : !row.when) && row.cells?.[axisId]?.[code] === 'out');

export function resolveBuildConfig(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined, sticky?: string, strict = false): BuildConfig {
  const axes = matrixAxes(matrix);
  let out = canonicalBuildConfig(matrix, config);
  if (!axes.length) return out;
  const spelled = axes.filter(sizeKeyed).flatMap(axis => config?.[axis.id] != null ? [[axis.id, String(config[axis.id])] as const] : []);
  const options = optionRows(matrix);
  const stickyAxis = sticky ? axes.find(axis => axis.id === sticky) : undefined;
  for (const keep of stickyAxis ? [stickyAxis, undefined] : [undefined]) {
    for (let guard = 0; guard < 25; guard++) {
      const state = buildConfigState(matrix, out);
      out = state.config;
      let changed = false;
      const kept = keep ? out[keep.id] : undefined;
      const blocked = !keep || kept == null || (strict ? axes.some(a => isIncludeField(matrix, a.id) && optionRulesOut(options.get(a.id + '|' + out[a.id]), keep.id, kept, out, true)) : state.inactiveAxes.has(keep.id));
      if (keep && kept != null && !blocked && state.exclusions.has(keep.id + '|' + kept)) {
        for (const axis of axes) {
          if (axis.id === keep.id || isIncludeField(matrix, axis.id) || !optionRulesOut(options.get(axis.id + '|' + out[axis.id]), keep.id, kept, out, strict)) continue;
          const room = (axis.values || []).filter(value => !optionRulesOut(options.get(axis.id + '|' + value.code), keep.id, kept, { ...out, [axis.id]: value.code }, strict));
          const choice = room.find(value => !state.exclusions.has(axis.id + '|' + value.code)) ?? room[0];
          if (choice && choice.code !== out[axis.id]) { out[axis.id] = choice.code; changed = true; }
        }
        if (strict && !changed) for (const hit of axes.flatMap(a => options.get(a.id + '|' + out[a.id]) ?? [])) {
          if (!hit.when || !rowApplies(hit, out) || hit.cells?.[keep.id]?.[kept] !== 'out') continue;
          for (const [condId, codes] of Object.entries(hit.when)) if (condId !== keep.id && !isIncludeField(matrix, condId)) {
            const room = (axes.find(a => a.id === condId)?.values || []).filter(v => !codes.includes(v.code));
            const choice = room.find(v => !state.exclusions.has(condId + '|' + v.code)) ?? room[0];
            if (choice && choice.code !== out[condId]) { out[condId] = choice.code; changed = true; break; }
          }
          if (changed) break;
        }
        if (changed) continue;
      }
      for (const axis of axes) {
        if (axis === keep || state.inactiveAxes.has(axis.id) || !state.exclusions.has(axis.id + '|' + out[axis.id])) continue;
        const value = axisValue(axis, out[axis.id]), letters: Record<string, string> = {};
        if (value) valueCodeParts(axis, value).forEach((part, index) => {
          const field = axis.codeFields?.[index];
          if (field) letters[field] = part;
        });
        const alternate = resolveAxisValue(matrix, out, axis, letters);
        if (alternate != null && alternate !== out[axis.id]) {
          out[axis.id] = alternate;
          changed = true;
        }
      }
      if (!changed) break;
    }
    if (buildConfigState(matrix, out).valid) break;
  }
  for (const [id, code] of spelled) out[id] = code;
  return out;
}

export function configCode(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) {
  if (singleBuildMatrix(matrix)) return SINGLE_BUILD_CODE;
  const axes = matrixAxes(matrix);
  if (!axes.length) return '';
  const letters: Record<string, string> = {};
  for (const axis of axes) {
    if (sizeKeyed(axis)) continue;
    const positions = codePositionsOf(axis);
    const selected = config?.[axis.id];
    const value = axisValue(axis, selected);
    if (value) {
      valueCodeParts(axis, value).forEach((part, index) => {
        letters[at(positions, index)] = codeCase(part);
      });
      continue;
    }
    if (codeFieldsOf(axis).length > 1 || !selected) return '';
    letters[at(positions, 0)] = codeCase(selected);
  }
  const order = codePositions(matrix);
  return order.length ? order.map(position => letters[position]).join('-') : '';
}

const NUMBER = /^\d+(\.\d+)?$/;
export interface BuildCode { config: BuildConfig; missing: string[]; size: Record<string, number>; exact: boolean }

export function readCode(matrix: BuildMatrix | null | undefined, code: unknown): BuildCode | null {
  if (!matrix || !code) return null;
  const parts = codeCase(code).split('-'), order = codePositions(matrix), dimensions = matrix.dimensions ?? [], alone = parts[0] === SINGLE_BUILD_CODE;
  if (alone) parts.shift();
  const options = matrixAxes(matrix).filter(axis => !sizeKeyed(axis)).map(axis => {
    const places = codePositionsOf(axis).map(position => order.indexOf(position)), written = places.map(index => parts[index]).join('-');
    return { axis, places, value: axis.values.find(value => codeCase(valueCodeParts(axis, value).join('-')) === written) };
  });
  const sizeFrom = (count: number) => {
    const rest = parts.slice(count), key = rest.length === 1 ? matrixAxes(matrix).find(axis => sizeKeyed(axis) && axis.values.some(value => codeCase(value.code) === rest[0])) : undefined;
    const sizes = key ? (key.fromDimensions ?? []).map((id, index) => [id, rest[0]?.split('X')[index] ?? ''] as const) : dimensions.slice(0, rest.length).map(({ id }, index) => [id, at(rest, index)] as const);
    const fits = rest.length <= dimensions.length && dimensions.slice(0, rest.length).every(({ min, max }, index) => NUMBER.test(at(rest, index)) && Number(rest[index]) >= min && Number(rest[index]) <= max);
    return { clean: !!key || fits, size: Object.fromEntries(sizes.flatMap(([id, part]) => NUMBER.test(part) ? [[id, Number(part)]] : [])) };
  };
  const missingAt = (count: number) => options.filter(({ places }) => at(places, 0) >= count).map(({ axis }) => axis.id);
  const readings = (alone ? [0] : [...order.keys()].map(index => order.length - index)).filter(count => count <= parts.length && sizeFrom(count).clean
    && options.every(({ places, value }) => places.every(place => place >= count) || (value && places.every(place => place < count))));
  const builds = readings.length < 2 ? [] : readings.map(count => {
    const missing = missingAt(count), { size } = sizeFrom(count), config = withDefaults(matrix, Object.fromEntries(options.flatMap(({ axis, value }) => value && !missing.includes(axis.id) ? [[axis.id, value.code]] : [])), missing);
    return [...options.map(({ axis }) => config[axis.id]), ...dimensions.map(({ id, default: standard }) => size[id] ?? standard)].join();
  });
  const count = readings[0] ?? (alone ? 0 : order.length), missing = missingAt(count), config: BuildConfig = {};
  if (!alone && (!count || parts.length < count)) return null;
  for (const { axis, places, value } of options.filter(({ axis }) => !missing.includes(axis.id)).sort((a, b) => a.places.length - b.places.length)) {
    const nearest = value?.code ?? (places.length > 1 ? resolveAxisValue(matrix, config, axis, Object.fromEntries(codePositionsOf(axis).map((field, index) => [field, at(parts, at(places, index))]))) : null);
    if (nearest != null) config[axis.id] = nearest;
  }
  return { config, missing, size: sizeFrom(count).size, exact: readings.length > 0 && new Set(builds).size < 2 };
}

export function withDefaults(matrix: BuildMatrix, config: BuildConfig, missing: readonly string[]): BuildConfig {
  const out = { ...config };
  for (const axis of matrixAxes(matrix)) if (missing.includes(axis.id)) {
    const states = [defaultValue(axis), ...axis.values].flatMap(value => value ? [buildConfigState(matrix, { ...out, [axis.id]: value.code })] : []);
    out[axis.id] = (states.find(({ valid }) => valid) ?? states[0])?.config[axis.id] ?? '';
  }
  return out;
}

export function parseConfigCode(matrix: BuildMatrix | null | undefined, code: unknown): BuildConfig | null {
  const read = readCode(matrix, code);
  return matrix && read ? withDefaults(matrix, read.config, read.missing) : null;
}

export function buildConfigState(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) {
  const canonical = canonicalBuildConfig(matrix, config);
  const state = rawConfigState(matrix, canonical);
  const valid = matrixAxes(matrix).every(axis => {
    const selected = canonical[axis.id];
    return selected == null || (!!axisValue(axis, selected) && (state.inactiveAxes.has(axis.id) || !state.exclusions.has(axis.id + '|' + selected)));
  });
  return { ...state, config: canonical, valid };
}

export const buildConfigAllowed = (matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) => buildConfigState(matrix, config).valid;

interface ConfigWitness { config: BuildConfig; first: BuildConfig }
interface ConfigBranch { children: Map<string, ConfigBranch>; config?: BuildConfig }

function enumerateConfigWitnesses(matrix: BuildMatrix): ConfigWitness[] {
  const axes = matrixAxes(matrix), unique = new Map<string, ConfigWitness>();
  function visit(index: number, config: BuildConfig) {
    if (index < axes.length) {
      const axis = at(axes, index);
      for (const value of axis.values || []) visit(index + 1, { ...config, [axis.id]: value.code });
      return;
    }
    const canonical = canonicalBuildConfig(matrix, config);
    if (!buildConfigAllowed(matrix, canonical)) return;
    const key = axes.map(axis => String(canonical[axis.id] || '')).join('|');
    if (!unique.has(key)) unique.set(key, { config: canonical, first: config });
  }
  visit(0, {});
  return [...unique.values()];
}

export function coupledAxisComponents(matrix: BuildMatrix | null | undefined): MatrixAxis[][] | null {
  const axes = matrixAxes(matrix);
  if (new Set(axes.map(axis => axis.id)).size !== axes.length || axes.some(axis =>
    typeof axis.id !== 'string' || axis.id.includes('|') || (axis.values || []).some(value => typeof value.code !== 'string' || value.code.includes('|')))) return null;
  const owners = new Map(axes.map((axis, index) => [axis.id, index]));
  const parents = axes.map((_, index) => index);
  const root = (index: number): number => {
    while (at(parents, index) !== index) index = at(parents, index);
    return index;
  };
  for (const row of [...optionRows(matrix).values()].flat()) {
    const source = owners.get(String(row.optAxis));
    if (source === undefined) continue;
    const targets = Object.entries(row.cells ?? {}).filter(([, marks]) => Object.values(marks ?? {}).includes('out')).map(([axis]) => axis);
    for (const target of targets.length ? [...targets, ...Object.keys(row.when ?? {})] : []) {
      const destination = owners.get(target);
      if (destination !== undefined) parents[root(destination)] = root(source);
    }
  }
  const groups = new Map<number, MatrixAxis[]>();
  axes.forEach((axis, index) => {
    const owner = root(index);
    const group = groups.get(owner) || [];
    group.push(axis);
    groups.set(owner, group);
  });
  return [...groups.values()];
}

export function matrixBuildConfigs(matrix: BuildMatrix | null | undefined): BuildConfig[] {
  const axes = matrixAxes(matrix);
  if (!matrix || !axes.length || axes.some(axis => !(axis.values || []).length)) return [];
  const components = coupledAxisComponents(matrix);
  if (!components || components.length <= 1) return enumerateConfigWitnesses(matrix).map(witness => witness.config);
  const groups = components;
  const axisGroup = new Map<string, number>();
  const cursors: ConfigBranch[] = [];
  groups.forEach((members, groupIndex) => {
    const ids = new Set(members.map(axis => axis.id));
    const branch: ConfigBranch = { children: new Map() };
    members.forEach(axis => axisGroup.set(axis.id, groupIndex));
    const scoped = { axes: members, rows: rowsOf(matrix).filter(row => row?.kind === 'option' && ids.has(String(row.optAxis))) };
    for (const witness of enumerateConfigWitnesses(scoped)) {
      let cursor = branch;
      for (const axis of members) {
        const code = must(witness.first[axis.id], `witness code of ${axis.id}`);
        let child = cursor.children.get(code);
        if (!child) {
          child = { children: new Map() };
          cursor.children.set(code, child);
        }
        cursor = child;
      }
      cursor.config = witness.config;
    }
    cursors.push(branch);
  });
  const result: BuildConfig[] = [];
  const config = Object.fromEntries(axes.map(axis => [axis.id, '']));
  function combine(index: number) {
    if (index === axes.length) {
      result.push({ ...config });
      return;
    }
    const axisId = at(axes, index).id;
    const groupIndex = must(axisGroup.get(axisId), `group of ${axisId}`);
    const parent = at(cursors, groupIndex);
    for (const child of parent.children.values()) {
      cursors[groupIndex] = child;
      if (child.config) for (const axis of at(groups, groupIndex)) config[axis.id] = must(child.config[axis.id], `canonical code of ${axis.id}`);
      combine(index + 1);
    }
    cursors[groupIndex] = parent;
  }
  combine(0);
  return result;
}

const axesLabel = (axes: MatrixAxis[], config: BuildConfig, labelConfig: BuildConfig) =>
  axes.map(axis => axisValueLabel(axis, axisValue(axis, config[axis.id]), labelConfig) || config[axis.id] || '').filter(Boolean).join(' · ');

export function buildConfigLabel(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) {
  const state = buildConfigState(matrix, config);
  return axesLabel(matrixAxes(matrix).filter(axis => !state.inactiveAxes.has(axis.id) && fieldInBuild(matrix, axis, state.config)), state.config, state.config);
}

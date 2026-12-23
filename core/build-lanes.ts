import type { MatrixRow } from './matrix-selection.js';
import { at, must } from './checked.js';
import { isRecord } from './doc-check.js';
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
  tabs?: string[];
  surface?: string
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
interface StepGate { when?: { options?: Record<string, string | string[]> } }
interface BuildLane {
  config: BuildConfig;
  key: string;
  token: string | null;
  label: string;
  configs: BuildConfig[]
}

const INCLUDE_FIELD_PREFIX = 'with_';
export const SINGLE_BUILD_CODE = 'ALL';
export const matrixAxes = (matrix: BuildMatrix | null | undefined): MatrixAxis[] => matrix && Array.isArray(matrix.axes) ? matrix.axes : [];
export const matrixTabs = (matrix: Pick<BuildMatrix, 'tabs'> | null | undefined): MatrixTab[] => matrix && Array.isArray(matrix.tabs) ? matrix.tabs : [];
const rowsOf = (matrix: BuildMatrix | null | undefined) => matrix && Array.isArray(matrix.rows) ? matrix.rows : [];
const axisValue = (axis: MatrixAxis, code: string | undefined) => (axis.values || []).find(value => value.code === code);
const codeCase = (value: unknown) => String(value == null ? '' : value).toUpperCase();
const asArray = <T>(value: T | T[]): T[] => Array.isArray(value) ? value : [value];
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
export const configurableMatrix = (matrix: BuildMatrix | null | undefined): boolean => !!matrix && (matrixAxes(matrix).some(axis => !sizeKeyed(axis)) || (Array.isArray(matrix.dimensions) && matrix.dimensions.length > 0));
export const codeHeadLength = (matrix: BuildMatrix | null | undefined): number => singleBuildMatrix(matrix) ? 1 : codePositions(matrix).length;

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

export function parseConfigCode(matrix: BuildMatrix | null | undefined, code: unknown): BuildConfig | null {
  if (!code) return null;
  const parts = String(code).split('-');
  if (singleBuildMatrix(matrix)) return codeCase(parts[0]) === SINGLE_BUILD_CODE ? {} : null;
  const axes = matrixAxes(matrix), order = codePositions(matrix);
  if (!axes.length || parts.length < order.length) return null;
  const spelled = Object.fromEntries(order.map((position, index) => [position, at(parts, index)]));
  const out: BuildConfig = {};
  const wide: { axis: MatrixAxis; letters: Record<string, string> }[] = [];
  for (const axis of axes) {
    if (sizeKeyed(axis)) continue;
    const fields = codePositionsOf(axis);
    const letters = Object.fromEntries(fields.map(field => [field, must(spelled[field], `build-code position ${field}`)]));
    if (fields.length === 1) {
      const spelledValue = codeCase(letters[at(fields, 0)]);
      const value = (axis.values || []).find(candidate => codeCase(at(valueCodeParts(axis, candidate), 0)) === spelledValue);
      if (value) out[axis.id] = value.code;
    } else wide.push({ axis, letters });
  }
  for (const { axis, letters } of wide) {
    const value = resolveAxisValue(matrix, out, axis, letters);
    if (value != null) out[axis.id] = value;
  }
  return out;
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

export function buildConfigKey(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) {
  const canonical = canonicalBuildConfig(matrix, config);
  return matrixAxes(matrix).map(axis => String(canonical[axis.id] || '')).join('|');
}

export function buildConfigLabel(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined) {
  const state = buildConfigState(matrix, config);
  return axesLabel(matrixAxes(matrix).filter(axis => !state.inactiveAxes.has(axis.id) && fieldInBuild(matrix, axis, state.config)), state.config, state.config);
}

export const buildOverrideToken = (matrix: BuildMatrix | null | undefined, configOrKey: BuildConfig | string) =>
  'build:' + (typeof configOrKey === 'string' ? configOrKey : buildConfigKey(matrix, configOrKey));

export function occurrenceRelevantAxes(matrix: BuildMatrix | null | undefined, occurrenceId: unknown) {
  const wanted = String(occurrenceId || '').trim();
  const relevant = new Set<string>();
  const axes = matrixAxes(matrix);
  if (!wanted) return [];
  for (const row of rowsOf(matrix)) {
    if (!row || row.kind === 'option' || !Array.isArray(row.occurrences) || !row.occurrences.some(value => String(value || '').trim() === wanted)) continue;
    for (const axis of axes) {
      const marks = row.cells?.[axis.id];
      if (marks && Object.values(marks).some(mark => mark === 'need' || mark === 'out')) relevant.add(axis.id);
    }
  }
  return axes.map(axis => axis.id).filter(id => relevant.has(id));
}

export function projectOccurrenceBuildLanes(matrix: BuildMatrix | null | undefined, configs: BuildConfig[] | null | undefined, relevantAxes: Iterable<string> | null | undefined): BuildLane[] {
  const rows = (Array.isArray(configs) ? configs : []).map(config => canonicalBuildConfig(matrix, config));
  if (!rows.length) return [];
  const allowed = new Set(relevantAxes || []);
  const varying = matrixAxes(matrix).filter(axis => allowed.has(axis.id) && new Set(rows.map(config => config[axis.id])).size > 1);
  if (!varying.length) return [{ config: {}, key: '', token: null, label: 'All builds', configs: rows }];
  const lanes = new Map<string, BuildLane>();
  for (const fullConfig of rows) {
    const config: BuildConfig = Object.fromEntries(varying.flatMap(axis => {
      const code = fullConfig[axis.id];
      return code === undefined ? [] : [[axis.id, code] as const];
    }));
    const key = varying.map(axis => String(config[axis.id] || '')).join('|');
    let lane = lanes.get(key);
    if (!lane) {
      lane = { config, key, token: buildOverrideToken(matrix, config), label: axesLabel(varying, config, fullConfig) || 'Build', configs: [] };
      lanes.set(key, lane);
    }
    lane.configs.push(fullConfig);
  }
  return [...lanes.values()];
}

const overrideTokenCodes = (token: unknown) => {
  const text = String(token || '');
  return text.startsWith('build:') ? text.slice(6).split('|') : null;
};

export function buildOverrideTokenMatches(matrix: BuildMatrix | null | undefined, token: unknown, config: BuildConfig | null | undefined) {
  const codes = overrideTokenCodes(token);
  if (!codes) return false;
  const active = canonicalBuildConfig(matrix, config);
  return matrixAxes(matrix).every((axis, index) => !codes[index] || codes[index] === String(active[axis.id] || ''));
}

export function selectBuildOverrideToken(matrix: BuildMatrix | null | undefined, config: BuildConfig | null | undefined, tokens: unknown[] | null | undefined) {
  let best: unknown = null, specificity = -1;
  for (const token of tokens || []) {
    const codes = overrideTokenCodes(token);
    if (!codes || !buildOverrideTokenMatches(matrix, token, config)) continue;
    const score = codes.filter(Boolean).length;
    if (score > specificity || (score === specificity && String(token) < String(best || '\uffff'))) {
      best = token;
      specificity = score;
    }
  }
  return best;
}

export function stepMatchesConfig(step: StepGate | null | undefined, config: BuildConfig | null | undefined) {
  const options = step?.when?.options;
  return !isRecord(options) || Object.entries(options).every(([axis, wanted]) => {
    const selected = config?.[axis];
    return selected !== undefined && asArray(wanted).includes(selected);
  });
}

export function stepOptionValues(step: StepGate | null | undefined, matrix: BuildMatrix | null | undefined, axisId: string): string[] {
  const axis = matrixAxes(matrix).find(candidate => candidate.id === axisId);
  if (!axis) return [];
  const all = (axis.values || []).map(value => value.code);
  const raw = step?.when?.options?.[axisId];
  if (raw == null) return all;
  const wanted = new Set(asArray(raw));
  return all.filter(code => wanted.has(code));
}

export function setStepOptionEnabled(step: StepGate | null | undefined, matrix: BuildMatrix | null | undefined, axisId: string, code: string, enabled: boolean) {
  const axis = step && matrix ? matrixAxes(matrix).find(candidate => candidate.id === axisId) : undefined;
  if (!step || !axis || !axisValue(axis, code)) return false;
  const all = (axis.values || []).map(value => value.code);
  const selected = new Set(stepOptionValues(step, matrix, axisId));
  if (enabled) selected.add(code); else selected.delete(code);
  if (!selected.size) return false;
  const options: Record<string, string | string[]> = { ...(step.when?.options || {}) };
  const values = all.filter(value => selected.has(value));
  if (values.length === all.length) delete options[axisId];
  else options[axisId] = values.length === 1 ? at(values, 0) : values;
  if (Object.keys(options).length) step.when = { options }; else delete step.when;
  return true;
}

export function clearStepBuildGate(step: StepGate | null | undefined) {
  if (!step?.when) return false;
  delete step.when;
  return true;
}

export function stepBuildSummary(step: StepGate | null | undefined, matrix: BuildMatrix | null | undefined) {
  const options = step?.when?.options;
  if (!isRecord(options) || !Object.keys(options).length) return 'All builds';
  const axes = matrixAxes(matrix), labels: string[] = [];
  for (const axis of axes) {
    if (options[axis.id] == null) continue;
    const wanted = new Set(asArray(options[axis.id]));
    const values = (axis.values || []).filter(value => wanted.has(value.code)).map(value => value.label || value.code);
    if (values.length) labels.push(values.join(' / '));
  }
  const known = new Set(axes.map(axis => axis.id));
  for (const [axis, raw] of Object.entries(options)) if (!known.has(axis)) labels.push(asArray(raw).join(' / '));
  return labels.join(' · ') || 'All builds';
}

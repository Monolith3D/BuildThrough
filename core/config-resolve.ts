import { combinedCode, readCombinedCode } from './pairs.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { routeConfigCode } from './builder-route.js';
import { cfgCode } from './util.js';
import { buildConfigLabel, configCode, defaultValue, isIncludeField, matrixAxes, optionExclusions, parseConfigCode, readCode, resolveBuildConfig, singleBuildMatrix, sizeKeyed, type BuildConfig, type BuildMatrix } from './build-lanes.js';
import { applySizeKeys, clampDimension, dimensionTail, effectiveDimensionValues, matrixDimensions, parseDimensionCode } from './dimensions.js';
import { upgradeConfigCode } from './project-plugins.js';

export function defCfg(): BuildConfig {
  const config: BuildConfig = {};
  for (const axis of MATRIX_STATE.MAT?.axes || []) {
    const fallback = defaultValue(axis);
    if (fallback) config[axis.id] = fallback.code;
  }
  return config;
}
export const optExclusions = () => optionExclusions(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg);
export function normalizeCfg(sticky?: string) {
  const matrix = MATRIX_STATE.MAT;
  if (!matrix) return;
  applySizeKeys(matrix, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
  const resolved = resolveBuildConfig(matrix, CONFIGURATION_STATE.treeCfg, sticky);
  for (const axis of matrix.axes) {
    const code = resolved[axis.id];
    if (code != null && code !== CONFIGURATION_STATE.treeCfg[axis.id]) CONFIGURATION_STATE.treeCfg[axis.id] = code;
  }
  applySizeKeys(matrix, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
}
export function keepWanted(matrix: BuildMatrix, config: BuildConfig, wanted: BuildConfig, picked: readonly string[]): BuildConfig {
  const out = { ...config }, axes = matrixAxes(matrix);
  for (const axis of axes) {
    const code = wanted[axis.id];
    if (picked.includes(axis.id) || sizeKeyed(axis) || code == null || code === out[axis.id]) continue;
    const candidate = { ...out, [axis.id]: code }, resolved = resolveBuildConfig(matrix, candidate);
    if (axes.every(other => resolved[other.id] === candidate[other.id])) out[axis.id] = code;
  }
  return out;
}
let cfgIntent: BuildConfig | null = null, cfgIntentLeft = '';
export function forgetCfgIntent() { cfgIntent = null; }
export function pickCfgValue(axisId: string, value: string) {
  if (isIncludeField(MATRIX_STATE.MAT, axisId)) return CONFIGURATION_STATE.treeCfg;
  if (!cfgIntent || JSON.stringify(CONFIGURATION_STATE.treeCfg) !== cfgIntentLeft) cfgIntent = { ...CONFIGURATION_STATE.treeCfg };
  cfgIntent[axisId] = value;
  CONFIGURATION_STATE.treeCfg[axisId] = value;
  normalizeCfg(axisId);
  const matrix = MATRIX_STATE.MAT;
  if (matrix && cfgIntent) {
    Object.assign(CONFIGURATION_STATE.treeCfg, keepWanted(matrix, CONFIGURATION_STATE.treeCfg, cfgIntent, [axisId]));
    applySizeKeys(matrix, CONFIGURATION_STATE.treeCfg, CONFIGURATION_STATE.cfgSize);
  }
  cfgIntentLeft = JSON.stringify(CONFIGURATION_STATE.treeCfg);
  return CONFIGURATION_STATE.treeCfg;
}
export const buildLabel = () => MATRIX_STATE.MAT ? buildConfigLabel(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg) : '';
export const buildLabelShort = () => buildLabel();
const normalizedInputCode = (code: unknown) => upgradeConfigCode(MATRIX_STATE.MAT, code, PROJECT_STATE.DS);
export const configOfCode = (code: unknown): BuildConfig | null => {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination;
  return code && matrix ? (c ? readCombinedCode(c, String(code))?.config : parseConfigCode(matrix, normalizedInputCode(code))) ?? null : null;
};
export const codeOfConfig = (config: BuildConfig): string => {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination;
  return c ? combinedCode(c, config, null) : configCode(matrix, config);
};
export function applyCfgCode(code: unknown) {
  const matrix = MATRIX_STATE.MAT;
  if (matrix?.combination) {
    const parsed = readCombinedCode(matrix.combination,String(code));
    if (!parsed) return false;
    const cfg = resolveBuildConfig(matrix,parsed.config);
    if (Object.keys(parsed.config).some(key => parsed.config[key] !== cfg[key])) return false;
    forgetCfgIntent();
    setConfiguration('treeCfg',cfg);
    setConfiguration('cfgSize',parsed.size);
    normalizeCfg();
    return true;
  }
  const normalized = normalizedInputCode(code);
  const parsed = parseConfigCode(MATRIX_STATE.MAT, normalized);
  if (!parsed) return false;
  forgetCfgIntent();
  Object.assign(CONFIGURATION_STATE.treeCfg, parsed);
  if (matrixDimensions(MATRIX_STATE.MAT).length) {
    const resolved = resolveBuildConfig(MATRIX_STATE.MAT, CONFIGURATION_STATE.treeCfg);
    setConfiguration('cfgSize', { ...(CONFIGURATION_STATE.cfgSize || {}), ...parseDimensionCode(MATRIX_STATE.MAT, dimensionTail(MATRIX_STATE.MAT, normalized), resolved) });
  }
  normalizeCfg();
  return true;
}
export function cfgCodeHonoured(code: unknown) {
  const matrix = MATRIX_STATE.MAT, chosen = CONFIGURATION_STATE.treeCfg;
  if (matrix?.combination) {
    const read = readCombinedCode(matrix.combination, String(code)), size = effectiveDimensionValues(matrix, CONFIGURATION_STATE.cfgSize, chosen);
    return !!read && Object.entries(read.config).every(([axis, value]) => chosen[axis] === value) && Object.entries(read.size).every(([id, mm]) => size[id] === mm);
  }
  const normalized = normalizedInputCode(code);
  const parsed = parseConfigCode(MATRIX_STATE.MAT, normalized);
  if (!parsed || readCode(matrix, normalized)?.unknown.length) return false;
  const tail = dimensionTail(MATRIX_STATE.MAT, normalized);
  return (MATRIX_STATE.MAT?.axes || []).every(axis => sizeKeyed(axis) || parsed[axis.id] !== undefined)
    && Object.entries(parsed).every(([axis, value]) => CONFIGURATION_STATE.treeCfg[axis] === value)
    && matrixDimensions(MATRIX_STATE.MAT).every((dim, index) => {
      const spelled = tail[index], raw = spelled == null || String(spelled).trim() === '' ? NaN : Number(spelled);
      return !Number.isFinite(raw) || clampDimension(dim, raw, CONFIGURATION_STATE.treeCfg) === Math.round(raw);
    });
}
export const currentBuildId = () => (singleBuildMatrix(MATRIX_STATE.MAT) ? '' : cfgCode() || routeConfigCode()) || PROJECT_STATE.dsKey || '';

import { combinedCode, readBuildCode } from './pairs.js';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { MATRIX_STATE } from './state-matrix.js';
import { PROJECT_STATE } from './state-project.js';
import { routeConfigCode } from './builder-route.js';
import { cfgCode } from './util.js';
import { buildConfigLabel, configCode, defaultValue, isIncludeField, matrixAxes, optionExclusions, resolveBuildConfig, singleBuildMatrix, sizeKeyed, type BuildConfig, type BuildMatrix } from './build-lanes.js';
import { applySizeKeys, clampDimension, matrixDimensions } from './dimensions.js';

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
const readInput = (code: unknown) => {
  const matrix = MATRIX_STATE.MAT;
  if (!matrix || !code) return null;
  const text = String(code), offered = readBuildCode(matrix, text, matrixDimensions(matrix)), all = offered?.exact ? null : readBuildCode(matrix, text);
  return all?.exact ? all : offered;
};
export const configOfCode = (code: unknown): BuildConfig | null => readInput(code)?.config ?? null;
export const codeOfConfig = (config: BuildConfig): string => {
  const matrix = MATRIX_STATE.MAT, c = matrix?.combination;
  return c ? combinedCode(c, config, null) : configCode(matrix, config);
};
export function applyCfgCode(code: unknown) {
  const matrix = MATRIX_STATE.MAT, read = readInput(code);
  if (!matrix || !read) return false;
  forgetCfgIntent();
  Object.assign(CONFIGURATION_STATE.treeCfg, read.config);
  const chosen = resolveBuildConfig(matrix, CONFIGURATION_STATE.treeCfg), offered = matrixDimensions(matrix);
  if (offered.length) setConfiguration('cfgSize', { ...CONFIGURATION_STATE.cfgSize, ...Object.fromEntries(offered.map(dim => [dim.id, clampDimension(dim, read.size[dim.id], chosen)])) });
  normalizeCfg();
  return true;
}
export function cfgCodeHonoured(code: unknown) {
  if (code === cfgCode()) return true;
  const matrix = MATRIX_STATE.MAT, read = readInput(code), { treeCfg, cfgSize } = CONFIGURATION_STATE, shown = { ...(matrix?.combination ? readInput(cfgCode())?.size : null), ...cfgSize };
  return !!read?.exact && Object.entries(read.config).every(([axis, value]) => treeCfg[axis] === value) && Object.entries(read.size).every(([id, mm]) => (shown[id] ?? Math.round(mm)) === Math.round(mm));
}
export const currentBuildId = () => (singleBuildMatrix(MATRIX_STATE.MAT) ? '' : cfgCode() || routeConfigCode()) || PROJECT_STATE.dsKey || '';

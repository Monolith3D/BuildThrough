import { stepMatchesConfig, type BuildConfig } from '../../core/build-lanes.js';

export interface ScopedOperation {
  id?: string;
  target?: unknown;
  targets?: unknown[];
  when?: { configs?: BuildConfig[]; options?: Record<string, string | string[]> };
  faceHighlights?: unknown[]
}

function cleanConfig(config: unknown): BuildConfig | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const out = Object.fromEntries(Object.entries(config).map(([axis, code]) => [axis.trim(), String(code || '').trim()]).filter(([axis, code]) => axis && code)) as BuildConfig;
  return Object.keys(out).length ? out : null;
}

export const operationTargets = (operation: ScopedOperation): string[] =>
  [...new Set((Array.isArray(operation.targets) ? operation.targets : operation.target ? [operation.target] : []).map(v => String(v || '').trim()).filter(Boolean))];

export function operationMatchesConfig(operation: ScopedOperation, config: BuildConfig | null | undefined): boolean {
  if (!config || typeof config !== 'object') return true;
  const configs = operation.when?.configs, exact = (Array.isArray(configs) ? configs : []).map(cleanConfig).filter((c): c is BuildConfig => c !== null);
  return exact.length ? exact.some(candidate => Object.entries(candidate).every(([axis, code]) => config[axis] === code)) : stepMatchesConfig(operation, config);
}

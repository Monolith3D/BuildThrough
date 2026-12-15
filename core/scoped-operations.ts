import { stepMatchesConfig, type BuildConfig } from './build-lanes.js';

interface ScopedWhen { configs?: BuildConfig[]; options?: Record<string, string | string[]> }
export interface ScopedOperation {
  id?: string;
  target?: unknown;
  targets?: unknown[];
  when?: ScopedWhen;
  faceHighlights?: unknown[]
}
interface ScopedStep { scopedOperations?: ScopedOperation[]; faceHighlights?: unknown[]; when?: ScopedWhen }
interface ScopedBuild { config?: BuildConfig }

function cleanConfig(config: unknown): BuildConfig | null {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return null;
  const out: BuildConfig = {};
  for (const [axis, code] of Object.entries(config)) {
    const a = String(axis || '').trim(), c = String(code || '').trim();
    if (a && c) out[a] = c;
  }
  return Object.keys(out).length ? out : null;
}

export const scopedOperations = (step: ScopedStep | null | undefined): ScopedOperation[] =>
  Array.isArray(step?.scopedOperations) ? step.scopedOperations.filter(op => op && typeof op === 'object') : [];

export const operationTargets = (operation: ScopedOperation | null | undefined): string[] =>
  [...new Set((Array.isArray(operation?.targets) ? operation.targets : operation?.target ? [operation.target] : []).map(v => String(v || '').trim()).filter(Boolean))];

export function operationMatchesConfig(operation: ScopedOperation, config: BuildConfig | null | undefined): boolean {
  if (!config || typeof config !== 'object') return true;
  const configs = operation?.when?.configs;
  const exact = (Array.isArray(configs) ? configs : []).map(cleanConfig).filter((c): c is BuildConfig => c !== null);
  return exact.length ? exact.some(candidate => Object.entries(candidate).every(([axis, code]) => config[axis] === code)) : stepMatchesConfig(operation, config);
}

export function activeScopedOperations(step: ScopedStep | null | undefined, build: ScopedBuild | BuildConfig | null = null, operationId = ''): ScopedOperation[] {
  const operations = scopedOperations(step);
  if (operationId) return operations.filter(op => op.id === operationId);
  const config = build && 'config' in build && build.config ? build.config : build as BuildConfig | null;
  return config && typeof config === 'object' ? operations.filter(op => operationMatchesConfig(op, config)) : operations;
}

export function resolvedOperationFaceHighlights(step: ScopedStep | null | undefined, build: ScopedBuild | BuildConfig | null = null, operationId = ''): unknown[] {
  return [...(Array.isArray(step?.faceHighlights) ? step.faceHighlights : []),
  ...activeScopedOperations(step, build, operationId).flatMap(op => Array.isArray(op.faceHighlights) ? op.faceHighlights : [])];
}

export const stepHasResolvedFaceHighlights = (step: ScopedStep | null | undefined, build: ScopedBuild | BuildConfig | null = null, operationId = ''): boolean =>
  resolvedOperationFaceHighlights(step, build, operationId).length > 0;

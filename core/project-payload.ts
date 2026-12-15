import { bundleLacksData, fetchData } from './data-transport.js';

const PROJECT_PAYLOAD_NAME = 'payload.json', PROJECT_PAYLOAD_FORMAT = 'monolith-project-payload-v1';
export interface ProjectPayloadAsset { path: string; bytes: number }
export interface ProjectPayload {
  dataset: string;
  bytes: number;
  probe: string[];
  assets: ProjectPayloadAsset[]
}

export const payloadUrl = (base: string): string => String(base || '').replace(/\/?$/, '/') + PROJECT_PAYLOAD_NAME;

function payloadAsset(value: unknown): ProjectPayloadAsset | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>, bytes = Number(row.bytes);
  return typeof row.path === 'string' && row.path && Number.isInteger(bytes) && bytes >= 0 ? { path: row.path, bytes } : null;
}

export function normalizePayload(value: unknown): ProjectPayload | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const doc = value as Record<string, unknown>, bytes = Number(doc.bytes);
  if (doc.format !== PROJECT_PAYLOAD_FORMAT || !Number.isFinite(bytes) || bytes <= 0) return null;
  const probe = Array.isArray(doc.probe) ? doc.probe.filter((e): e is string => typeof e === 'string' && !!e) : [];
  const assets = Array.isArray(doc.assets) ? doc.assets.map(payloadAsset).filter((e): e is ProjectPayloadAsset => !!e) : [];
  return { dataset: typeof doc.dataset === 'string' ? doc.dataset : '', bytes: Math.floor(bytes), probe, assets };
}

export async function fetchProjectPayload(base: string, fetchImpl: typeof fetch | null = typeof fetch === 'function' ? fetch : null): Promise<ProjectPayload | null> {
  if (!base || !fetchImpl) return null;
  try {
    const url = payloadUrl(base);
    if (bundleLacksData(url)) return null;
    const response = await fetchData(url, fetchImpl);
    return response?.ok ? normalizePayload(await response.json()) : null;
  } catch (_) { return null; }
}

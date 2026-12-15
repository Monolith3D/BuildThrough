import { OperationError } from '../server/errors.ts';
import { decodeUtf8 } from '../server/storage_json.ts';
import type { ConfigureSceneResponse } from '../server/build_configure_scene.ts';

export interface ConfigureSources {
  dataset: string;
  sequence: Uint8Array;
  matrix: Uint8Array | null;
  manifest: Uint8Array;
  sequenceDataset?: string | null;
  scene?: Uint8Array | null;
}

interface ConfigureRequest {
  operation: string;
  dataset: string;
  sequenceDataset: string;
  sources: { sequence: string; matrix: string; manifest: string };
  scene?: string;
}

export const buildRequest = (operation: string, sources: ConfigureSources): ConfigureRequest => ({
  operation, dataset: sources.dataset, sequenceDataset: sources.sequenceDataset || sources.dataset,
  sources: { sequence: decodeUtf8(sources.sequence), matrix: sources.matrix === null ? 'null' : decodeUtf8(sources.matrix), manifest: decodeUtf8(sources.manifest) },
  ...(sources.scene !== undefined && sources.scene !== null ? { scene: decodeUtf8(sources.scene) } : {}),
});

export type ConfigureResponse = ConfigureSceneResponse;

async function runRequest(request: ConfigureRequest): Promise<ConfigureResponse> {
  const { buildConfigureScene } = await import('../server/build_configure_scene.ts');
  try { return buildConfigureScene(request); }
  catch (error) {
    throw new OperationError(`Configure compiler failed: ${String((error as { message?: unknown } | null)?.message || error)}`);
  }
}

export const projectScene = async (sources: ConfigureSources): Promise<Record<string, unknown>> =>
  (await runRequest(buildRequest('project', sources))).doc as unknown as Record<string, unknown>;

export const verifyScene = async (sources: ConfigureSources & { scene: Uint8Array }): Promise<void> => {
  await runRequest(buildRequest('verify', sources));
};

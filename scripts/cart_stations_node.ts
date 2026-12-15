import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as carts from '../core/carts.js';
import type { CartBuildModel, CartStationResolver } from '../core/carts.js';
import { safeDatasetFile } from '../server/dataset_documents.ts';

let BUILDER_ROOT = path.resolve(process.env.STUDIO_DATA_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
interface CachedFile<T> { key: string; value: T }
let cached: CachedFile<CartStationResolver> | null = null;
let cachedBuilds: CachedFile<CartBuildModel | null> | null = null;

export function setCartStationsDataRoot(root: string): void {
  BUILDER_ROOT = path.resolve(root);
  cached = null;
  cachedBuilds = null;
}
export const datasetManifestPath = (dataset: string): string | null => safeDatasetFile(BUILDER_ROOT, dataset, 'manifest', { declaredOnly: true });

function cachedDatasetFile<T>(filePath: string | null, previous: CachedFile<T> | null, build: (bytes: Buffer) => T): CachedFile<T> | null {
  if (!filePath) return null;
  let bytes: Buffer;
  try { bytes = fs.readFileSync(filePath); } catch { return null; }
  const key = filePath + '|' + crypto.createHash('sha256').update(bytes).digest('hex');
  return previous?.key === key ? previous : { key, value: build(bytes) };
}

export function installCartStationsForDataset(dataset: string): boolean {
  const name = String(dataset || '');
  cachedBuilds = cachedDatasetFile(safeDatasetFile(BUILDER_ROOT, name, 'decisionTree', { declaredOnly: true }), cachedBuilds,
    bytes => {
      try {
        return carts.cartBuildModelFromMatrix(JSON.parse(bytes.toString('utf8')));
      } catch {
        return null;
      }
    }) ?? { key: '', value: null };
  carts.setCartBuildModel(cachedBuilds.value);
  cached = cachedDatasetFile(datasetManifestPath(name), cached, bytes => carts.cartStationResolverFromManifest(JSON.parse(bytes.toString('utf8'))));
  if (!cached) {
    carts.setCartStationResolver(null);
    return false;
  }
  if (carts.cartStationResolver() !== cached.value) carts.setCartStationResolver(cached.value);
  return true;
}

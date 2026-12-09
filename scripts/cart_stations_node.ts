import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as carts from '../core/carts.js';
import type { CartBuildModel, CartStationResolver } from '../core/carts.js';
import { safeDatasetFile } from '../server/dataset_documents.ts';

type CartsModule = typeof carts;

let BUILDER_ROOT = path.resolve(process.env.STUDIO_DATA_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));

export function setCartStationsDataRoot(root: string): void {
  BUILDER_ROOT = path.resolve(root);
  cached = null;
  cachedBuilds = null;
}

let cached: {key: string; resolver: CartStationResolver} | null = null;
let cachedBuilds: {key: string; model: CartBuildModel | null} | null = null;

export function datasetManifestPath(dataset: string): string | null {
  return safeDatasetFile(BUILDER_ROOT, dataset, 'manifest', { declaredOnly: true });
}

export function installCartStationsForDataset(dataset: string): boolean {
  installCartBuilds(carts, String(dataset || ''));
  const manifestPath = datasetManifestPath(String(dataset || ''));
  if (!manifestPath) { cached = null; carts.setCartStationResolver(null); return false; }
  let bytes: Buffer;
  try { bytes = fs.readFileSync(manifestPath); } catch { cached = null; carts.setCartStationResolver(null); return false; }
  const key = manifestPath + '|' + crypto.createHash('sha256').update(bytes).digest('hex');
  if (cached && cached.key === key) {
    if (carts.cartStationResolver() !== cached.resolver) carts.setCartStationResolver(cached.resolver);
    return true;
  }
  const resolver = carts.cartStationResolverFromManifest(JSON.parse(bytes.toString('utf8')));
  cached = {key, resolver};
  carts.setCartStationResolver(resolver);
  return true;
}

function installCartBuilds(carts: CartsModule, dataset: string): void {
  const matrixPath = safeDatasetFile(BUILDER_ROOT, dataset, 'decisionTree', { declaredOnly: true });
  let key = '';
  let bytes: Buffer | null = null;
  try { if (matrixPath) { bytes = fs.readFileSync(matrixPath); key = matrixPath + '|' + crypto.createHash('sha256').update(bytes).digest('hex'); } } catch { key = ''; }
  if (!cachedBuilds || cachedBuilds.key !== key) {
    let model: CartBuildModel | null = null;
    try { model = key && bytes ? carts.cartBuildModelFromMatrix(JSON.parse(bytes.toString('utf8'))) : null; } catch { model = null; }
    cachedBuilds = {key, model};
  }
  carts.setCartBuildModel(cachedBuilds.model);
}

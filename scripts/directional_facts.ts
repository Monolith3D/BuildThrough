import fs from 'node:fs';
import path from 'node:path';
import { isFilled, storedText } from '../server/json_value.ts';
import { JsonFloat } from '../server/storage_json.ts';
import { directionalFileOf } from '../server/part_facts.ts';
import { DIRECTIONAL_MINIMUM_MM, DIRECTIONAL_RADIUS_RATIO, SCREW_AXIS_MIN_SCORE, isDirectionalComponent, leadingRadius, loadGeometryCatalog, screwAxisCandidate, trailingEnd } from '../server/studio_geometry_meshes.ts';
import { projectFolder } from '../server/dataset_documents.ts';

export const DIRECTIONAL_FACTS_FORMAT = 'monolith-directional-facts-v1';

const plain = (value: unknown): number => value instanceof JsonFloat ? value.value : Number(value);
const round = (value: number): number => Math.round(value * 1e6) / 1e6 + 0;

export function directionalFacts(root: string, dataset: string): Record<string, unknown> {
  const base = projectFolder(root, dataset);
  const catalog = loadGeometryCatalog(path.join(base, 'manifest.json'), path.join(base, 'shared.glb'), path.join(base, 'derived', 'bbox_index.json'));
  const names = new Map<string, Set<string>>();
  for (const part of catalog.parts) {
    const geomId = isFilled(part.geomId) ? storedText(part.geomId) : '';
    if (geomId) names.set(geomId, (names.get(geomId) ?? new Set<string>()).add(isFilled(part.comp) ? storedText(part.comp) : ''));
  }
  const geometries: Record<string, unknown> = {};
  for (const geomId of [...names.keys()].sort()) {
    const comps = [...names.get(geomId) ?? []].filter(Boolean).sort(), mesh = catalog.entries.get(geomId);
    if (!mesh || !comps.some(isDirectionalComponent)) continue;
    const candidate = screwAxisCandidate(mesh.vertices);
    if (!candidate || plain(candidate.score) < SCREW_AXIS_MIN_SCORE) continue;
    const axis = ((candidate.local as unknown[] | undefined) ?? []).map(plain);
    const trailing = trailingEnd(mesh.vertices, axis), leading = trailing ? leadingRadius(mesh.vertices, axis) : null;
    geometries[geomId] = { names: comps, axis: axis.map(round), trailing: trailing ? trailing.map(round) : null, ...(leading !== null ? { leadingRadius: round(leading) } : {}) };
  }
  return { format: DIRECTIONAL_FACTS_FORMAT, ratio: DIRECTIONAL_RADIUS_RATIO, minimumMm: DIRECTIONAL_MINIMUM_MM, geometries };
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, '..');
  const datasets = process.argv.slice(2);
  if (!datasets.length) throw new Error('usage: node scripts/directional_facts.ts <dataset> [<dataset> ...]');
  for (const dataset of datasets) {
    const doc = directionalFacts(root, dataset);
    const file = directionalFileOf(root, dataset);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n');
    const facts = Object.values(doc['geometries'] as Record<string, { trailing: unknown }>);
    console.log(`${dataset}: ${facts.length} directional geometries, ${facts.filter(f => f.trailing).length} with a trailing end`);
  }
}

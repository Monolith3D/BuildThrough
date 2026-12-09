import fs from 'node:fs';
import { datasetDocument } from './dataset_documents.ts';
import path from 'node:path';

type Dict = Record<string, unknown>;

const MOVE_MM = 0.01;
const TURN_EPS = 1e-6;

interface Part { occId: string; name: string; geomId: string; m: number[] }

function partsOf(manifest: unknown): Map<string, Part> {
  const out = new Map<string, Part>();
  for (const entry of Object.values((manifest ?? {}) as Dict)) {
    for (const part of (((entry as Dict | null)?.parts ?? []) as Dict[])) {
      const m = Array.isArray(part.m) ? part.m.map(value => Number((value as { value?: number })?.value ?? value)) : [];
      out.set(String(part.occId), { occId: String(part.occId), name: String(part.name ?? part.comp ?? ''), geomId: String(part.geomId ?? ''), m });
    }
  }
  return out;
}

function moved(a: number[], b: number[]): boolean {
  if (a.length !== 16 || b.length !== 16) return true;
  for (const index of [3, 7, 11]) if (Math.abs((a[index] ?? 0) - (b[index] ?? 0)) * 10 > MOVE_MM) return true;
  for (const index of [0, 1, 2, 4, 5, 6, 8, 9, 10]) if (Math.abs((a[index] ?? 0) - (b[index] ?? 0)) > TURN_EPS) return true;
  return false;
}

export interface ImportChanges {
  kept: number;
  moved: string[];
  geometry: string[];
  added: string[];
  removed: string[];
  allMeshesDiffer: boolean;
  names: Record<string, string>;
}

export function importChanges(liveManifest: unknown, importedManifest: unknown): ImportChanges {
  const live = partsOf(liveManifest), next = partsOf(importedManifest);
  const changes: ImportChanges = { kept: 0, moved: [], geometry: [], added: [], removed: [], allMeshesDiffer: false, names: {} };
  for (const [id, part] of next) {
    changes.names[id] = part.name;
    const old = live.get(id);
    if (!old) { changes.added.push(id); continue; }
    changes.kept += 1;
    if (moved(old.m, part.m)) changes.moved.push(id);
    if (old.geomId !== part.geomId) changes.geometry.push(id);
  }
  for (const [id, part] of live) if (!next.has(id)) { changes.removed.push(id); changes.names[id] = part.name; }
  for (const list of [changes.moved, changes.geometry, changes.added, changes.removed]) list.sort();
  changes.allMeshesDiffer = changes.kept > 0 && changes.geometry.length === changes.kept;
  return changes;
}

export function reachingParts(changes: ImportChanges, meshSourceChanged: boolean): string[] {
  const geometry = meshSourceChanged && changes.allMeshesDiffer ? [] : changes.geometry;
  return [...new Set([...changes.moved, ...changes.removed, ...geometry])].sort();
}

export interface AffectedJoin { join: string; verb: string; chapter: string; title?: string; roles: string[]; parts: string[] }

export async function affectedJoins(dataset: string, ids: readonly string[], root?: string): Promise<AffectedJoin[] | null> {
  const builderRoot = root ?? path.resolve(import.meta.dirname, '..');
  if (!fs.existsSync(path.join(datasetDocument(builderRoot, dataset, 'joins'), 'graph.json'))) return null;
  const { loadProject } = await import('./joins/project.ts');
  const { readGraph } = await import('./joins/store.ts');
  const { checkGraph } = await import('./joins/api.ts');
  const { partOf } = await import('./joins/part.ts');
  const project = await loadProject(dataset, builderRoot);
  const graph = readGraph(dataset, builderRoot);
  const model = checkGraph(project, graph).model;
  const rows = new Map<string, AffectedJoin>();
  for (const id of ids) {
    if (!project.occ.has(id)) continue;
    const answer = partOf(model, graph, [id], 1000) as { joins?: { items?: { join: string; verb: string; chapter: string; title?: string; roles: string[] }[] } };
    for (const join of answer.joins?.items ?? []) {
      const row = rows.get(join.join) ?? { join: join.join, verb: join.verb, chapter: join.chapter, ...(join.title ? { title: join.title } : {}), roles: [], parts: [] };
      for (const role of join.roles) if (!row.roles.includes(role)) row.roles.push(role);
      row.parts.push(id);
      rows.set(join.join, row);
    }
  }
  return [...rows.values()].sort((a, b) => (a.join < b.join ? -1 : a.join > b.join ? 1 : 0));
}

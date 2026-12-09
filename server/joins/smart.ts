import fs from 'node:fs';
import path from 'node:path';
import { cellsSelected } from '../../core/matrix-selection-domain.js';
import { registryRow, rowFolder } from './project.ts';
import { sourceFile } from '../project_files.ts';
import type { Project, Sample } from './project.ts';

type Cells = Record<string, Record<string, string>>;
interface Descriptor { role?:'build'|'narration'; kind?: string; extends?: string; buildCells?: Cells; states?: Record<string, unknown> }
const cache = new Map<string, Record<string, Descriptor>>();

export function smartDescriptors(project: Pick<Project, 'dataset' | 'root'>): Record<string, Descriptor> {
  const known = cache.get(`${project.root}|${project.dataset}`);
  if (known) return known;
  let out: Record<string, Descriptor> = {};
  try {
    const row = registryRow(project.dataset, project.root) as { manifest?: string; base?: string; smartObjects?: string };
    const file = row.smartObjects ? sourceFile(project.root, row.smartObjects) : path.join(rowFolder(row, project.root), 'smart_objects.json');
    out = (JSON.parse(fs.readFileSync(file, 'utf8')) as { descriptors?: Record<string, Descriptor> }).descriptors ?? {};
  } catch { out = {}; }
  cache.set(`${project.root}|${project.dataset}`, out);
  return out;
}

export function smartDescriptor(project: Pick<Project, 'dataset' | 'root'>, id: string): Descriptor | null {
  const all = smartDescriptors(project), own = all[id];
  if (!own) return null;
  const base = own.extends ? all[own.extends] : undefined;
  return base ? { ...base, ...own } : own;
}

export function smartExists(project: Pick<Project, 'dataset' | 'root'>, id: string, sample: Pick<Sample, 'params'>): boolean {
  const d = smartDescriptor(project, id);
  if (!d) return false;
  return !d.buildCells || cellsSelected(d.buildCells, sample.params);
}

export const smartTarget = (kind: string, id: string): string => `${kind}|${id}`;

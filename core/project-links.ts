import { projectLinkIndex, type ProjectLink } from './dataset-schema.ts';

let links = projectLinkIndex([]);
let datasets = new Set<string>();
export function installProjectLinks(rows: (ProjectLink & { id?: string })[]) {
  links = projectLinkIndex(rows);
  datasets = new Set(rows.flatMap(row => row.id ? [row.id] : []));
}

export const projectId = (name: string) => links.ids.get(name) ?? name;
export const storedDatasetId = (key: string) => datasets.has(key) ? key : projectId(key);
export const projectSlug = (key: string) => links.names.get(projectId(key))?.[0] ?? key;
export const projectKeys = (id: string) => [...new Set([id, ...links.names.get(id) ?? []])];

export function projectRecords<T>(records: Record<string, T>, resolve = projectId): Record<string, T> {
  const result = { ...records };
  for (const [key, value] of Object.entries(records)) {
    const id = resolve(key);
    if (id === key) continue;
    if (!Object.hasOwn(result, id)) result[id] = value;
    delete result[key];
  }
  return result;
}

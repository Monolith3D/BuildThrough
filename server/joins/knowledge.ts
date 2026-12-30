import fs from 'node:fs';
import path from 'node:path';
import { stateLayout } from '../studio_local_state.ts';
import { BUILDER_ROOT } from './project.ts';
import { readGraph } from './store.ts';

type Json = Record<string, unknown>;
const MOST_LISTED = 20;

export function knowledgeOf(dataset: string, folder = path.join(stateLayout(BUILDER_ROOT).root, 'knowledge', dataset)): { folder: string; files: number; notes: { name: string; path: string }[]; warnings: string[] } {
  const notes: { name: string; path: string }[] = [], broken: string[] = [], visited = new Set<string>();
  const walk = (dir: string, prefix: string): void => {
    const real = fs.realpathSync(dir);
    if (visited.has(real)) return;
    visited.add(real);
    for (const name of fs.readdirSync(dir).sort()) {
      if (name.startsWith('.')) continue;
      const file = path.join(dir, name), stat = fs.statSync(file, { throwIfNoEntry: false });
      if (!stat) broken.push(prefix + name);
      else if (stat.isDirectory()) walk(file, `${prefix}${name}/`);
      else notes.push({ name: prefix + name, path: fs.realpathSync(file) });
    }
  };
  if (fs.existsSync(folder)) walk(folder, '');
  return {
    folder, files: notes.length, notes: notes.slice(0, MOST_LISTED),
    warnings: [...(notes.length > MOST_LISTED ? [`${notes.length - MOST_LISTED} more notes in the folder`] : []), ...(broken.length ? [`${broken.length} notes cannot be read: ${broken.slice(0, 5).join(', ')}`] : [])],
  };
}

export function preferencesOf(dataset: string): Json {
  const graph = readGraph(dataset), { chapters = {}, steps = {} } = graph.presentation;
  return {
    revision: graph.rev, knowledge: knowledgeOf(dataset), acceptances: graph.acceptances ?? [],
    sharedValues: Object.fromEntries(Object.entries(graph.vars ?? {}).map(([name, { value, why }]) => [name, { value, why }])),
    protectedCameras: [...Object.entries(chapters).map(([chapter, { camera }]) => ({ chapter, camera })), ...Object.entries(steps).map(([step, { camera }]) => ({ step, camera }))].filter(({ camera }) => camera?.protected !== undefined),
  };
}

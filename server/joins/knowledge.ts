import fs from 'node:fs';
import path from 'node:path';
import { isInside } from '../files.ts';
import { stateLayout } from '../studio_local_state.ts';
import { BUILDER_ROOT } from './project.ts';
import { readGraph } from './store.ts';

type Json = Record<string, unknown>;
const MOST_LISTED = 20, ENTRY_CHARACTERS = 3000;
interface Note { name: string; path: string; bytes: number }
interface Entry extends Note { read: string; text: string }

function startOf(file: string): string {
  const handle = fs.openSync(file, 'r');
  try {
    const held = Buffer.alloc(4 * ENTRY_CHARACTERS);
    return held.toString('utf8', 0, fs.readSync(handle, held)).slice(0, ENTRY_CHARACTERS).replace(/[\uD800-\uDBFF]$/, '');
  } finally { fs.closeSync(handle); }
}
function entryOf(notes: readonly Note[], broken: string[]): Entry | undefined {
  const readable = notes.filter(({ name }) => /\.(md|txt)$/i.test(name)), called = (wanted: string): Note[] => readable.filter(({ name }) => name.replace(/\.\w+$/, '').toLowerCase() === wanted);
  for (const note of new Set([...called('index'), ...called('readme'), ...readable])) {
    try { return { ...note, read: 'Read this note, in the file where the text here stops early, and follow its links before you write.', text: startOf(note.path) }; } catch { broken.push(note.name); }
  }
  return undefined;
}

export function knowledgeOf(dataset: string, folder = path.join(stateLayout(BUILDER_ROOT).root, 'knowledge', dataset)): { folder: string; entry?: Entry; files: number; notes: Note[]; warnings: string[] } {
  const notes: Note[] = [], broken: string[] = [], visited = new Set<string>(), top = fs.existsSync(folder) ? fs.realpathSync(folder) : folder;
  const walk = (dir: string, prefix: string): void => {
    const real = fs.realpathSync(dir), below: string[] = [], tried = (name: string, look: () => void): void => { try { look(); } catch { broken.push(prefix + name); } };
    if (visited.has(real)) return;
    if (visited.size && isInside(top, real)) throw new Error('a link leads to a folder that holds the notes');
    visited.add(real);
    for (const name of fs.readdirSync(dir).sort()) if (!name.startsWith('.')) tried(name, () => {
      const file = path.join(dir, name), stat = fs.statSync(file);
      if (stat.isDirectory()) below.push(name);
      else if (stat.isFile()) notes.push({ name: prefix + name, path: fs.realpathSync(file), bytes: stat.size });
      else broken.push(prefix + name);
    });
    for (const name of below) tried(name, () => { walk(path.join(dir, name), `${prefix}${name}/`); });
  };
  if (fs.existsSync(folder)) try { walk(folder, ''); } catch { broken.push(folder); }
  const entry = entryOf(notes, broken), readable = notes.filter(({ name }) => !broken.includes(name));
  return {
    folder, ...(entry ? { entry } : {}), files: readable.length, notes: readable.slice(0, MOST_LISTED),
    warnings: [...(readable.length > MOST_LISTED ? [`${readable.length - MOST_LISTED} more notes in the folder`] : []), ...(broken.length ? [`${broken.length} notes cannot be read: ${broken.slice(0, 5).join(', ')}`] : [])],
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

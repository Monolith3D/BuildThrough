import fs from 'node:fs';
import path from 'node:path';
import type { Graph } from '../../server/joins/model.ts';
import { NOTES_FILE, graphText, nextNotes, splitNotes } from '../../server/joins/store.ts';

/** Puts an assembly plan on disk the way the store writes one: `graph.json` with its notes in the file beside it. */
export function storePlan(file: string, graph: object): void {
  const { stored, notes } = splitNotes(graph as Graph, 'fixture');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(file), NOTES_FILE), graphText(nextNotes(stored.dataset, new Map(), notes, null, 'fixture')));
  fs.writeFileSync(file, graphText(stored));
}

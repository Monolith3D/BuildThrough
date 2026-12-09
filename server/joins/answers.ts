import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { storePaths } from './store.ts';

export interface StoredAnswer {
  status: 'clear' | 'collision'
  probes: number
  findings: { m: number; p: number; phase: number; at: number; reason?: string }[]
  seat: { m: number; p: number }[]
  deflection: { m: number; p: number }[]
  thread: { m: number; p: number }[]
  contact?: { m: number; p: number }[]
  excusedNames: string[]
  order?: string
}

const MAX_ANSWERS = Number(process.env['JOINS_MAX_ANSWERS'] ?? 40000);
const PRUNE_EVERY = 200;
let writes = 0;

export const answersDir = (dataset: string): string => path.join(path.dirname(storePaths(dataset).cache), `${dataset}.answers`);
const fileOf = (dataset: string, key: string): string => path.join(answersDir(dataset), key.slice(0, 2), `${key}.json`);

export function readAnswer(dataset: string, key: string): StoredAnswer | null {
  const file = fileOf(dataset, key);
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return null; }
  try {
    const answer = JSON.parse(text) as StoredAnswer;
    const now = new Date();
    try { fs.utimesSync(file, now, now); } catch { /* still an answer */ }
    return answer;
  } catch { return null; }
}

export const hasAnswer = (dataset: string, key: string): boolean => fs.existsSync(fileOf(dataset, key));

export function writeAnswer(dataset: string, key: string, answer: StoredAnswer): void {
  const file = fileOf(dataset, key);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(answer));
  fs.renameSync(tmp, file);
  if (++writes % PRUNE_EVERY === 0) prune(dataset);
}

export function prune(dataset: string, limit = MAX_ANSWERS): number {
  const dir = answersDir(dataset);
  let entries: { file: string; at: number }[] = [];
  try {
    for (const shard of fs.readdirSync(dir)) {
      const sub = path.join(dir, shard);
      for (const name of fs.readdirSync(sub)) if (name.endsWith('.json')) {
        const file = path.join(sub, name);
        try { entries.push({ file, at: fs.statSync(file).mtimeMs }); } catch { /* gone */ }
      }
    }
  } catch { return 0; }
  if (entries.length <= limit) return 0;
  entries = entries.sort((a, b) => a.at - b.at);
  const drop = entries.slice(0, entries.length - limit);
  for (const e of drop) { try { fs.unlinkSync(e.file); } catch { /* gone */ } }
  return drop.length;
}

export function allAnswers(dataset: string): StoredAnswer[] {
  const out: StoredAnswer[] = [];
  const dir = answersDir(dataset);
  try {
    for (const shard of fs.readdirSync(dir)) for (const name of fs.readdirSync(path.join(dir, shard))) {
      if (!name.endsWith('.json')) continue;
      try { out.push(JSON.parse(fs.readFileSync(path.join(dir, shard, name), 'utf8')) as StoredAnswer); } catch { /* torn */ }
    }
  } catch { /* none yet */ }
  return out;
}

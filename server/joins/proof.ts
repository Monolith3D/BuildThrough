import { familyLabel } from './project.ts';

export interface ProofScope { joins: string[] | null; families: string[] | null }
type ProofWork = (scope: ProofScope) => Promise<{ rev: number; unchecked: Map<string, string> }>;
interface Scheduled {
  marks: string[];
  joins: Set<string> | null;
  families: Set<string> | null;
  work: ProofWork
}
interface Queue {
  tail: Promise<void>;
  running: number;
  queued: boolean;
  scheduled: Scheduled | null;
  joins: Map<string, number>;
  unchecked: Map<string, string>;
  last: { rev: number; at: string; ms: number } | null
}

const queues = new Map<string, Queue>();
let background = false;
const queueOf = (dataset: string): Queue => {
  let q = queues.get(dataset);
  if (!q) queues.set(dataset, q = { tail: Promise.resolve(), running: 0, queued: false, scheduled: null, joins: new Map(), unchecked: new Map(), last: null });
  return q;
};

export function enableBackgroundProof(on = true): void { background = on; }
export const backgroundProofEnabled = (): boolean => background;

export function runProof<T>(dataset: string, joins: readonly string[], work: () => Promise<T>): Promise<T> {
  const q = queueOf(dataset);
  for (const j of joins) q.joins.set(j, (q.joins.get(j) ?? 0) + 1);
  const run = async (): Promise<T> => {
    q.running++;
    try { return await work(); } finally { q.running--; }
  };
  const job = q.tail.then(run, run);
  q.tail = job.then(() => undefined, () => undefined).finally(() => {
    for (const j of joins) {
      const n = (q.joins.get(j) ?? 1) - 1;
      if (n > 0) q.joins.set(j, n);
      else q.joins.delete(j);
    }
  });
  return job;
}

const widen = (into: Set<string> | null, more: readonly string[] | null | undefined): Set<string> | null => {
  if (!into || !more) return null;
  for (const v of more) into.add(v);
  return into;
};

export function scheduleProof(dataset: string, joins: readonly string[], work: ProofWork, scope: { joins?: readonly string[] | null; families?: readonly string[] | null } = {}): void {
  if (!background) return;
  const q = queueOf(dataset);
  const wantJoins = scope.joins ?? null;
  const wantFamilies = scope.families ?? null;
  if (q.queued && q.scheduled) {
    const s = q.scheduled;
    for (const j of joins) if (!s.marks.includes(j)) {
      s.marks.push(j);
      q.joins.set(j, (q.joins.get(j) ?? 0) + 1);
    }
    s.joins = widen(s.joins, wantJoins);
    s.families = widen(s.families, wantFamilies);
    s.work = work;
    return;
  }
  const scheduled: Scheduled = { marks: [...new Set(joins)], joins: wantJoins ? new Set(wantJoins) : null, families: wantFamilies ? new Set(wantFamilies) : null, work };
  const t0 = performance.now();
  q.queued = true;
  q.scheduled = scheduled;
  const stamp = (rev: number) => ({ rev, at: new Date().toISOString(), ms: Math.round(performance.now() - t0) });
  void runProof(dataset, scheduled.marks, async () => {
    q.queued = false;
    q.scheduled = null;
    const ran: ProofScope = { joins: scheduled.joins ? [...scheduled.joins] : null, families: scheduled.families ? [...scheduled.families] : null };
    const r = await scheduled.work(ran);
    if (!ran.joins && !ran.families) q.unchecked = r.unchecked;
    else {
      const inJoins = ran.joins ? new Set(ran.joins) : null;
      const inFamilies = ran.families ? new Set(ran.families.flatMap(f => [f, familyLabel(f)])) : null;
      const next = new Map<string, string>();
      for (const [key, why] of q.unchecked) {
        const cut = key.lastIndexOf('|');
        const family = key.slice(0, cut);
        const join = key.slice(cut + 1);
        if ((inJoins && !inJoins.has(join)) || (inFamilies && !inFamilies.has(family))) next.set(key, why);
      }
      for (const [key, why] of r.unchecked) next.set(key, why);
      q.unchecked = next;
    }
    q.last = stamp(r.rev);
    return r;
  }).catch((error: unknown) => {
    q.last = stamp(-1);
    process.stderr.write(JSON.stringify({ proof: { dataset, error: error instanceof Error ? error.message : String(error) } }) + '\n');
  });
}

export function proofQueue(dataset: string): { running: boolean; queued: boolean; pending: string[]; unchecked: Map<string, string>; last: Queue['last'] } {
  const q = queueOf(dataset);
  return { running: q.running > 0, queued: q.queued, pending: [...q.joins.keys()], unchecked: q.unchecked, last: q.last };
}

export async function proofIdle(dataset: string): Promise<void> {
  const q = queueOf(dataset);
  for (let tail = q.tail; ; tail = q.tail) {
    await tail;
    if (tail === q.tail) return;
  }
}

interface Queue {
  tail: Promise<void>;
  running: number;
  queued: boolean;
  scheduled: string[] | null;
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

export function scheduleProof(dataset: string, joins: readonly string[], work: () => Promise<{ rev: number; unchecked: Map<string, string> }>): void {
  if (!background) return;
  const q = queueOf(dataset);
  if (q.queued && q.scheduled) {
    for (const j of joins) if (!q.scheduled.includes(j)) {
      q.scheduled.push(j);
      q.joins.set(j, (q.joins.get(j) ?? 0) + 1);
    }
    return;
  }
  const scheduled = [...new Set(joins)], t0 = performance.now();
  q.queued = true;
  q.scheduled = scheduled;
  const stamp = (rev: number) => ({ rev, at: new Date().toISOString(), ms: Math.round(performance.now() - t0) });
  void runProof(dataset, scheduled, async () => {
    q.queued = false;
    q.scheduled = null;
    const r = await work();
    q.unchecked = r.unchecked;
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

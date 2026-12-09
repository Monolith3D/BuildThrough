interface Queue { tail: Promise<void>; running: number; queued: boolean; scheduled: string[] | null; joins: Map<string, number>; unchecked: Map<string, string>; last: { rev: number; at: string; ms: number } | null }

const queues = new Map<string, Queue>();
let background = false;

export function enableBackgroundProof(on = true): void { background = on; }
export const backgroundProofEnabled = (): boolean => background;

function queueOf(dataset: string): Queue {
  let q = queues.get(dataset);
  if (!q) { q = { tail: Promise.resolve(), running: 0, queued: false, scheduled: null, joins: new Map(), unchecked: new Map(), last: null }; queues.set(dataset, q); }
  return q;
}

export function runProof<T>(dataset: string, joins: readonly string[], work: () => Promise<T>): Promise<T> {
  const q = queueOf(dataset);
  for (const j of joins) q.joins.set(j, (q.joins.get(j) ?? 0) + 1);
  const run = async (): Promise<T> => { q.running++; try { return await work(); } finally { q.running--; } };
  const job = q.tail.then(run, run);
  q.tail = job.then(() => undefined, () => undefined).finally(() => {
    for (const j of joins) { const n = (q.joins.get(j) ?? 1) - 1; if (n > 0) q.joins.set(j, n); else q.joins.delete(j); }
  });
  return job;
}

export function scheduleProof(dataset: string, joins: readonly string[], work: () => Promise<{ rev: number; unchecked: Map<string, string> }>): void {
  if (!background) return;
  const q = queueOf(dataset);
  if (q.queued && q.scheduled) {
    for (const j of joins) if (!q.scheduled.includes(j)) { q.scheduled.push(j); q.joins.set(j, (q.joins.get(j) ?? 0) + 1); }
    return;
  }
  q.queued = true;
  const pending = [...new Set(joins)];
  q.scheduled = pending;
  const t0 = performance.now();
  void runProof(dataset, pending, async () => {
    q.queued = false;
    q.scheduled = null;
    const r = await work();
    q.unchecked = r.unchecked;
    q.last = { rev: r.rev, at: new Date().toISOString(), ms: Math.round(performance.now() - t0) };
    return r;
  }).catch((error: unknown) => { q.last = { rev: -1, at: new Date().toISOString(), ms: Math.round(performance.now() - t0) }; process.stderr.write(JSON.stringify({ proof: { dataset, error: error instanceof Error ? error.message : String(error) } }) + '\n'); });
}

export function proofQueue(dataset: string): { running: boolean; queued: boolean; pending: string[]; unchecked: Map<string, string>; last: Queue['last'] } {
  const q = queueOf(dataset);
  return { running: q.running > 0, queued: q.queued, pending: [...q.joins.keys()], unchecked: q.unchecked, last: q.last };
}

export async function proofIdle(dataset: string): Promise<void> {
  const q = queueOf(dataset);
  for (let tail = q.tail; ; tail = q.tail) { await tail; if (tail === q.tail) return; }
}

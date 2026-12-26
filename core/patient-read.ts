const WAITS_MS = [500, 1500, 3000, 5000], PATIENCE_MS = 12_000, STALL_MS = 30_000;
export const patience = {
  wait: (ms: number): Promise<void> => new Promise(done => { setTimeout(done, ms); }),
  limit: (ms: number, run: () => void): (() => void) => { const timer = setTimeout(run, ms); return () => { clearTimeout(timer); }; },
};

export function answered(response: Response, what = ''): Response {
  const status = response.ok && /^text\/html\b/i.test(response.headers.get('content-type') ?? '') ? 404 : response.status;
  if (!response.ok || status !== response.status) throw Object.assign(new Error((what + ' HTTP ' + String(status)).trim()), { status });
  return response;
}
const statusOf = (error: unknown): number => Number((error as { status?: unknown } | null | undefined)?.status) || 0;
export const isAbsent = (error: unknown): boolean => [404, 410].includes(statusOf(error));

export function mayPass(error: unknown): boolean {
  const name = (error as Error | null | undefined)?.name, status = statusOf(error);
  return name !== 'AbortError' && name !== 'SyntaxError' && (status < 400 || status >= 500 || status === 408 || status === 429);
}

export interface Watch { signal: AbortSignal; moving: () => void }
type Read<T> = (watch: Watch) => Promise<T>;
async function watched<T>(read: Read<T>): Promise<T> {
  const stop = new AbortController();
  let rest = (): void => undefined;
  try {
    return await new Promise<T>((resolve, reject) => {
      const moving = () => { rest(); rest = patience.limit(STALL_MS, () => { const error = new Error('it stopped arriving'); reject(error); stop.abort(error); }); };
      moving();
      read({ signal: stop.signal, moving }).then(resolve, reject);
    });
  } finally { rest(); }
}

export type PatientReader = <T>(read: Read<T>) => Promise<T>;
export function patientReader(): PatientReader {
  let until = 0;
  return async read => {
    for (const wait of WAITS_MS) {
      try { return await watched(read); } catch (error) {
        const now = performance.now();
        if (!mayPass(error)) throw error;
        until ||= now + PATIENCE_MS;
        if (now + wait > until) throw error;
        await patience.wait(wait);
      }
    }
    return watched(read);
  };
}

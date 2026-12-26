const WAITS_MS = [500, 1500, 3000, 5000], PATIENCE_MS = 12_000;
export const patience = { wait: (ms: number): Promise<void> => new Promise(done => { setTimeout(done, ms); }) };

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

export type PatientReader = <T>(read: () => Promise<T>) => Promise<T>;
export function patientReader(): PatientReader {
  let until = 0;
  return async read => {
    for (const wait of WAITS_MS) {
      try { return await read(); } catch (error) {
        const now = performance.now();
        if (!mayPass(error)) throw error;
        until ||= now + PATIENCE_MS;
        if (now + wait > until) throw error;
        await patience.wait(wait);
      }
    }
    return read();
  };
}

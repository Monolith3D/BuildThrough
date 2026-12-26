const WAITS_MS = [500, 1500, 3000, 5000], PATIENCE_MS = 12_000;
export const patience = { wait: (ms: number): Promise<void> => new Promise(done => { setTimeout(done, ms); }) };

export function mayPass(error: unknown): boolean {
  const { name = '', status = 0 } = (error ?? {}) as { name?: string; status?: number };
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

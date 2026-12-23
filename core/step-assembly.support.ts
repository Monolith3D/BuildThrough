// Stands in for the worker that makes a STEP file: a test sees what it is asked and answers when it wants. Nothing here is used at runtime.
import type { AssemblyInput } from './step-assembly/assembler.js';
import { must } from './checked.js';

/** `serve` answers what is fetched meanwhile. Null is a file that is not there, and a number is the status of a failed answer. */
export function stepWorkers() {
  const saved = { Worker: globalThis.Worker, fetch: globalThis.fetch }, made: StandIn[] = [], jobs: { id: number; input: AssemblyInput; of: StandIn }[] = [];
  let waiting = (): void => undefined, files: (url: string) => unknown = () => null;
  class StandIn {
    onmessage: ((event: { data: object }) => void) | null = null;
    ended = false;
    constructor() { made.push(this); }
    postMessage({ id, input }: { id: number; input: AssemblyInput }) { jobs.push({ id, input, of: this }); waiting(); }
    terminate() { this.ended = true; }
  }
  Object.assign(globalThis, { Worker: StandIn, fetch: (url: string | URL) => { const doc = files(String(url)), status = typeof doc === 'number' ? doc : doc ? 200 : 404; return Promise.resolve({ ok: status === 200, status, json: () => Promise.resolve(doc), text: () => Promise.resolve(''), arrayBuffer: () => Promise.resolve(new TextEncoder().encode('file').buffer) }); } });
  let answered = 0;
  return {
    serve(answer: (url: string) => unknown) { files = answer; },
    /** What the next job, or the one with this number, asks for. */
    async asked(count = answered + 1): Promise<AssemblyInput> {
      if (jobs.length < count) await new Promise<void>(resolve => { waiting = () => { if (jobs.length >= count) resolve(); }; });
      return must(jobs[count - 1], 'the job').input;
    },
    answer(step = 'ISO-10303-21;') {
      const { id, of } = must(jobs[answered++], 'the job');
      of.onmessage?.({ data: { type: 'done', id, step: new TextEncoder().encode(step), stats: { sources: [], placedFromFiles: 1, placedReused: 0, unplaced: [], generated: [] }, kernel: { fetchMs: 0, initMs: 0, totalMs: 0, fromCache: true, wasmBytes: 0, cold: false, instanceMs: 0 } } });
    },
    ended: () => made.map(({ ended }) => ended),
    close() { Object.assign(globalThis, saved); },
  };
}

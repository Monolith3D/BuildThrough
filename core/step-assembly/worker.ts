import { compileKernel, instantiateKernel, readWithProgress, type CompiledKernel } from './kernel.js';
import { assembleStep, type AssemblyInput } from './assembler.js';
import { patientReader } from '../patient-read.js';

interface AssembleMessage { type: 'assemble'; id: number; input: AssemblyInput }
let compiled: Promise<CompiledKernel> | null = null;
let queue: Promise<void> = Promise.resolve();
const post = (message: unknown, transfer: Transferable[] = []) => {
  (self as unknown as { postMessage: (m: unknown, t: Transferable[]) => void }).postMessage(message, transfer);
};

const STALL_MS = 20_000;
async function fetchFile(url: string): Promise<Uint8Array> {
  const stop = new AbortController();
  let stall: ReturnType<typeof setTimeout> | undefined;
  const moving = () => { clearTimeout(stall); stall = setTimeout(() => stop.abort(new Error('it stopped arriving')), STALL_MS); };
  moving();
  try { return await receive(url, stop.signal, moving); } finally { clearTimeout(stall); }
}
async function receive(url: string, signal: AbortSignal, moving: () => void): Promise<Uint8Array> {
  let response: Response;
  try { response = await fetch(url, { signal }); } catch (_) { throw new Error('it could not be downloaded'); }
  if (!response.ok) throw Object.assign(new Error(response.status === 404 ? 'it is not published (HTTP 404)' : 'it could not be downloaded (HTTP ' + response.status + ')'), { status: response.status });
  return readWithProgress(response, moving);
}

async function assemble({ id, input }: AssembleMessage) {
  const cold = !compiled;
  compiled ||= compileKernel({ onProgress: p => post({ type: 'progress', id, ...p }) });
  let kernel: CompiledKernel;
  let oc: Awaited<ReturnType<typeof instantiateKernel>>['oc'];
  let initMs: number;
  try {
    kernel = await compiled;
    ({ oc, initMs } = await instantiateKernel(kernel));
  } catch (error) {
    compiled = null;
    throw error;
  }
  const read = patientReader();
  const { step, stats } = await assembleStep(oc, input, { whole: true, fetchFile: url => read(() => fetchFile(url)), progress: p => post({ type: 'progress', id, ...p }) });
  post({ type: 'done', id, step, stats, kernel: { ...kernel.timings, cold, instanceMs: initMs } }, [step.buffer]);
}

self.onmessage = (event: MessageEvent<AssembleMessage>) => {
  const data = event.data;
  if (!data || data.type !== 'assemble') return;
  queue = queue.then(() => assemble(data)).catch((error: unknown) => {
    post({ type: 'error', id: data.id, message: error instanceof Error ? error.message : String(error) });
  });
};

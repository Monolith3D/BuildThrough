import v8 from 'node:v8';
import { closeSession, killSession } from '../../server/joins/geometry.ts';
import { enableBackgroundProof, proofIdle, proofQueue } from '../../server/joins/proof.ts';
import { closeReads, killReads } from '../../server/joins/reads.ts';
import { closeRender } from '../../server/joins/render.ts';
import { errorText } from '../../server/errors.ts';
import { ensureNodePluginsLoaded } from '../../server/plugin_runtime.ts';
import { perform } from './commands.ts';
import { killScripts } from './lifecycle.ts';
import type { Reply } from './reply.ts';
import { projectsOf, type Request } from './surface.ts';

export type ToWorker = { id: number; request: Request } | { close: true };
export type FromWorker = { id: number; reply: Reply } | { id: number; progress: string } | { id: number; failed: string } | { proving: boolean };

v8.setFlagsFromString('--heap-growing-percent=25');
enableBackgroundProof();
const send = (message: FromWorker): void => { if (process.connected) process.send?.(message); };
const loaded = ensureNodePluginsLoaded(), engine = process.argv[2] ?? '';
const proving = new Set<string>();

function followProof(project: string): void {
  const { running, queued } = proofQueue(project);
  if ((!running && !queued) || proving.has(project)) return;
  proving.add(project);
  send({ proving: true });
  void proofIdle(project).finally(() => { proving.delete(project); if (!proving.size) send({ proving: false }); });
}

let closing = false;
async function close(): Promise<void> {
  if (closing) return;
  closing = true;
  const timer = setTimeout(() => process.exit(1), 5000);
  killScripts();
  killReads();
  killSession();
  closeReads();
  await Promise.allSettled([closeSession(), closeRender()]);
  clearTimeout(timer);
  process.exit(0);
}

process.on('message', (message: ToWorker) => {
  if ('close' in message) { void close(); return; }
  const { id, request } = message;
  void (async () => {
    await loaded;
    const reply = await perform(request, { engine, onProgress: progress => { send({ id, progress }); } });
    for (const project of projectsOf(request)) followProof(project);
    send({ id, reply });
  })().catch((error: unknown) => { send({ id, failed: errorText(error) }); });
});
process.on('disconnect', () => { void close(); });
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => { void close(); });

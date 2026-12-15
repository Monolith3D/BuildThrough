import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import v8 from 'node:v8';
import { LOOKUP_OPS, handle } from '../server/joins/api.ts';
import { inLane, laneCount, lanesFor } from '../server/joins/engine.ts';
import { gateFile } from '../server/joins/gate.ts';
import { closeSession } from '../server/joins/geometry.ts';
import { READ_OPS, closeReads, killReads } from '../server/joins/reads.ts';
import { closeRender } from '../server/joins/render.ts';
import { finalReply } from '../server/joins/warm_reply.ts';
import { takePluginsOption } from '../server/plugins.ts';
import { ensureNodePluginsLoaded } from '../server/plugin_runtime.ts';
import { takeProjectsOption } from '../server/project_files.ts';

v8.setFlagsFromString('--heap-growing-percent=25');
type Progress = (p: unknown) => void;
const toStderr: Progress = p => process.stderr.write(JSON.stringify({ progress: p }) + '\n');
const shutdown = async (): Promise<void> => {
  await closeSession();
  await closeRender();
  closeReads();
};

async function answerAll(parsed: unknown, onProgress: Progress): Promise<{ body: unknown; failed: boolean }> {
  const requests = Array.isArray(parsed) ? parsed : [parsed], answers: unknown[] = [];
  let failed = false;
  const one = async (index: number): Promise<void> => {
    const request: unknown = requests[index];
    const answer = await handle(request as { op: string }, { onProgress });
    if ((request as { op?: string }).op === 'ops' && answer.ok && answer['ops'] && typeof answer['ops'] === 'object') (answer['ops'] as Record<string, unknown>)['geometryReads'] = [...READ_OPS];
    answers[index] = answer;
    if (!answer.ok) failed = true;
  };
  const isRead = (request: unknown): boolean => {
    const op = String((request as { op?: unknown } | null)?.op ?? '');
    return READ_OPS.has(op) || LOOKUP_OPS.has(op);
  };
  for (let at = 0; at < requests.length;) {
    let end = at;
    while (end < requests.length && isRead(requests[end])) end++;
    let lanes: ReturnType<typeof lanesFor> = [];
    if (end - at >= 2) try { lanes = lanesFor(Math.min(laneCount(), end - at)); } catch {}
    const stop = Math.max(at + 1, end);
    if (lanes.length < 2) {
      for (; at < stop; at++) await one(at);
      continue;
    }
    let next = at;
    await Promise.all(lanes.map(lane => inLane(lane, async () => { while (next < end) await one(next++); })));
    at = end;
  }
  return { body: Array.isArray(parsed) ? answers : answers[0], failed };
}

function socketPath(): string {
  const env = Object.keys(process.env).filter(k => /^(BUILDER_|JOINS_|MONOLITH_|STUDIO_|SOLIDCRAFT_)/.test(k)).sort().map(k => `${k}=${process.env[k]}`);
  const id = crypto.createHash('sha256').update(JSON.stringify([import.meta.dirname, process.cwd(), env])).digest('hex').slice(0, 16);
  return process.platform === 'win32' ? `\\\\.\\pipe\\monolith-joins-${id}` : path.join(os.tmpdir(), `monolith-joins-${id}.sock`);
}

async function serve(): Promise<number> {
  const socket = socketPath();
  if (await viaWarm(null)) {
    process.stderr.write(`a warm process already serves ${socket}\n`);
    return 1;
  }
  if (process.platform !== 'win32') fs.rmSync(socket, { force: true });
  let queue: Promise<void> = Promise.resolve();
  const server = net.createServer(connection => {
    readline.createInterface({ input: connection }).once('line', line => {
      const send = (message: unknown): void => {
        if (!connection.destroyed) connection.write(JSON.stringify(message) + '\n');
      };
      queue = queue.then(async () => {
        const result = await answerAll(JSON.parse(line) as unknown, p => send({ progress: p }));
        await finalReply(connection, { answer: result.body, failed: result.failed });
      }).catch((error: unknown) => finalReply(connection, { error: error instanceof Error ? error.stack ?? error.message : String(error) }));
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(socket, resolve);
  });
  process.stderr.write(`warm join API serving ${socket}: calls from this checkout and environment answer here, stop it with kill ${process.pid}\n`);
  await new Promise<void>(resolve => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.once(signal, () => resolve());
  });
  server.close();
  if (process.platform !== 'win32') fs.rmSync(socket, { force: true });
  await shutdown();
  return 0;
}

async function viaWarm(text: string | null): Promise<{ body: unknown; failed: boolean } | null> {
  const connection = net.createConnection(socketPath());
  const open = await new Promise<boolean>(resolve => {
    connection.once('connect', () => resolve(true)).once('error', () => resolve(false));
  });
  if (!open || text === null) {
    connection.destroy();
    return open ? { body: null, failed: false } : null;
  }
  connection.write(JSON.stringify(JSON.parse(text)) + '\n');
  try {
    for await (const line of readline.createInterface({ input: connection })) {
      const message = JSON.parse(line) as { progress?: unknown; answer?: unknown; failed?: boolean; error?: string };
      if (message.progress !== undefined) toStderr(message.progress);
      else if (message.error !== undefined) throw new Error(`warm process: ${message.error}`);
      else return { body: message.answer, failed: message.failed === true };
    }
  } finally { connection.destroy(); }
  throw new Error('warm process closed before answering');
}

async function main(argv: string[]): Promise<number> {
  const arg = argv[0];
  if (!arg || arg === '--help' || arg === '-h') {
    process.stderr.write('usage: node scripts/joins.ts \'<request json>\' | - | ops | serve\nAUTHORING.md owns the authoring loop. op:"camera" (joins_camera) is the single camera owner with mode:"data" (4:3 measures, ranked views, verdict), mode:"shots" (START and END diagnostic PNGs), mode:"appearance" (real materials), and mode:"motion" (single-join motion frames).\nDefault render files use OS temp and are removed on exit (shots folders auto-prune after 6h). STUDIO_RENDER_DIR retains explicit output for the caller to delete after use.\n');
    return arg ? 0 : 2;
  }
  if (arg === 'gate') {
    if (!argv[1]) {
      process.stderr.write('usage: node scripts/joins.ts gate <sequence.json> [graph.json]\n');
      return 2;
    }
    await ensureNodePluginsLoaded();
    const report = await gateFile(argv[1], argv[2]);
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    return report.ok ? 0 : 1;
  }
  if (arg === 'serve') {
    await ensureNodePluginsLoaded();
    return serve();
  }
  const text = arg === '-' ? fs.readFileSync(0, 'utf8') : arg === 'ops' ? '{"op":"ops"}'
    : (!arg.trim().startsWith('{') && !arg.trim().startsWith('[') && fs.existsSync(arg) ? fs.readFileSync(arg, 'utf8') : arg);
  const warm = await viaWarm(text);
  if (!warm) {
    process.stderr.write('cold process: the graph is read again for this call. node scripts/joins.ts serve & keeps it warm for every later call.\n');
    await ensureNodePluginsLoaded();
  }
  const { body, failed } = warm ?? await answerAll(JSON.parse(text) as unknown, toStderr);
  process.stdout.write(JSON.stringify(body, null, 2) + '\n');
  if (!warm) await shutdown();
  return failed ? 1 : 0;
}

for (const signal of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) {
  process.on(signal, () => {
    killReads();
    void Promise.race([Promise.all([closeSession(), closeRender()]), new Promise(resolve => setTimeout(resolve, 5000))]).finally(() => process.exit(130));
  });
}
process.exitCode = await main(takePluginsOption(takeProjectsOption(process.argv.slice(2))));

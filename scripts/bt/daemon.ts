import { type ChildProcess, fork } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import readline from 'node:readline';
import { takeLock, WINDOWS } from '../../server/files.ts';
import { finalReply } from '../../server/joins/warm_reply.ts';
import { pluginsRoots } from '../../server/plugins.ts';
import { projectFolders } from '../../server/project_files.ts';
import { guideSection, HELP, ops, schema } from './docs.ts';
import { failure, type Problem, render, type Reply } from './reply.ts';
import { engineStamp, ROOT } from './stamp.ts';
import { alwaysReadable, deadlineSeconds, isLookup, laneOf, projectsOf, type Request, writes } from './surface.ts';
import type { FromWorker, ToWorker } from './worker.ts';

const setting = (name: string, usual: number): number => { const value = Number(process.env[name]); return value > 0 ? value : usual; };
const WORKERS = 5, READS = 2, SECOND_AFTER_MS = 2000, ABANDONED_MS = 120_000;
const IDLE_MS = setting('BT_IDLE_SECONDS', 900) * 1000, WORKER_FILE = process.env['BT_WORKER'] ?? path.join(import.meta.dirname, 'worker.ts');

interface Job { id: number; request: Request; lane: string; projects: string[]; lookup: boolean; write: boolean; connection: net.Socket; seconds: number; started: number; timer?: NodeJS.Timeout }
interface Worker { child: ChildProcess; lane: string; job: Job | null; proving: boolean; used: number }

const [socket = '', beside = socket] = process.argv.slice(2);
const release = takeLock(`${beside}.lock`);
if (!release) process.exit(0);
if (!WINDOWS) fs.rmSync(socket, { force: true });
try { fs.truncateSync(`${beside}.log`); } catch {}

const stampNow = (): string => engineStamp(pluginsRoots());
const stamp = stampNow(), engine = `${path.basename(ROOT)}@${stamp}`;
const queue: Job[] = [], held: net.Socket[] = [], workers = new Set<Worker>(), started = Date.now();
const replies = new Set<Promise<void>>();
let ids = 0, used = Date.now(), checked = Date.now(), leaving = false, handedOver = false, ending = false;

const tell = (connection: net.Socket, message: unknown): void => { if (!connection.destroyed) connection.write(JSON.stringify(message) + '\n'); };
const send = (connection: net.Socket, message: { reply: Reply } | { moved: true }): void => { used = Date.now(); const sent = finalReply(connection, message).finally(() => { replies.delete(sent); }); replies.add(sent); };
const answer = (connection: net.Socket, reply: Reply): void => { send(connection, { reply }); };
const refuse = (job: Job, code: string, message: string, more: Partial<Problem> = {}): void => { answer(job.connection, render({ ...failure(job.request.command, code, message, more), engine })); };

function stop(worker: Worker): void {
  workers.delete(worker);
  const { pid } = worker.child;
  if (pid === undefined) return;
  try { process.kill(WINDOWS ? pid : -pid, 'SIGKILL'); } catch {}
}
function finish(worker: Worker): Job | null {
  const { job } = worker;
  worker.job = null;
  worker.used = Date.now();
  clearTimeout(job?.timer);
  return job;
}
const outcome = (job: Job): Partial<Problem> => job.write ? { hint: `the write may have landed: bt status ${projectsOf(job.request).join(' ')} shows the revision` } : { hint: '--timeout <seconds> waits longer. What was measured is kept' };

function expire(worker: Worker): void {
  const job = finish(worker);
  stop(worker);
  if (job) refuse(job, 'TIMED_OUT', `${job.request.command} was stopped after ${Math.round((Date.now() - job.started) / 1000)} s. What it did not finish is unchecked, never a pass`, outcome(job));
  schedule();
}

function start(lane: string): Worker {
  const child = fork(WORKER_FILE, [engine], { cwd: ROOT, detached: !WINDOWS, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] }), worker: Worker = { child, lane, job: null, proving: false, used: Date.now() };
  workers.add(worker);
  child.on('message', (message: FromWorker) => {
    if ('proving' in message) { worker.proving = message.proving; worker.used = Date.now(); return; }
    if (worker.job?.id !== message.id) return;
    if ('progress' in message) { tell(worker.job.connection, { progress: message.progress }); return; }
    const job = finish(worker) as Job;
    if ('reply' in message) answer(job.connection, message.reply); else refuse(job, 'FAILED', message.failed);
    schedule();
  });
  const ended = (why: string): void => {
    const job = finish(worker);
    stop(worker);
    if (job) refuse(job, 'WORKER_ENDED', `the process working on ${job.lane || 'this'} ended (${why}). Nothing it had not finished counts as checked`, { ...(job.write ? outcome(job) : {}), log: `${beside}.log` });
    schedule();
  };
  child.once('exit', (code, signal) => { if (workers.has(worker)) ended(signal ?? `exit ${code}`); });
  child.once('error', error => { if (workers.has(worker)) ended(error.message); });
  return worker;
}

const shares = (a: Job, b: Job): boolean => a.projects.some(project => b.projects.includes(project));
const waitsFor = (job: Job, earlier: Job): boolean => earlier.write && shares(job, earlier) && !alwaysReadable(job.request);

function workerFor(job: Job, now: number): Worker | null {
  const busy = [...workers].flatMap(({ job: running }) => running ? [running] : []), own = [...workers].filter(({ lane }) => lane === job.lane), idle = own.filter(w => !w.job).sort((a, b) => b.used - a.used)[0];
  if (busy.some(running => waitsFor(job, running)) || queue.slice(0, queue.indexOf(job)).some(earlier => waitsFor(job, earlier))) return null;
  const alike = busy.filter(running => running.lookup === job.lookup && running.write === job.write && shares(job, running));
  if (alike.length >= (job.lookup || job.write ? 1 : READS)) return null;
  if (idle) return idle;
  if (alike.some(({ started: since }) => now - since < SECOND_AFTER_MS)) return null;
  if (workers.size >= WORKERS) {
    const spare = [...workers].filter(w => !w.job).sort((a, b) => Number(a.proving) - Number(b.proving) || a.used - b.used)[0];
    if (!spare) return null;
    stop(spare);
  }
  return start(job.lane);
}

let again: NodeJS.Timeout | undefined;
function schedule(): void {
  const now = Date.now();
  for (const job of [...queue]) {
    const worker = workerFor(job, now);
    if (!worker) continue;
    queue.splice(queue.indexOf(job), 1);
    worker.job = job;
    job.started = now;
    job.timer = setTimeout(() => { expire(worker); }, job.seconds * 1000);
    worker.child.send({ id: job.id, request: job.request } satisfies ToWorker, error => { if (error && worker.job === job) worker.child.emit('error', error); });
  }
  clearTimeout(again);
  if (queue.length) again = setTimeout(schedule, SECOND_AFTER_MS / 2);
  if (leaving && ![...workers].some(w => w.job?.write)) handOver();
  if (leaving && ![...workers].some(w => w.job)) void leave();
}

async function leave(): Promise<void> {
  if (ending) return;
  ending = true;
  const open = [...workers];
  const gone = Promise.all(open.map(({ child }) => new Promise(resolve => { child.once('exit', resolve); if (child.connected) child.send({ close: true } satisfies ToWorker); })));
  await Promise.race([Promise.all([gone, ...replies]), new Promise(resolve => setTimeout(resolve, 6000))]);
  for (const worker of open) stop(worker);
  process.exit(0);
}
function retire(): void {
  if (leaving) return;
  leaving = true;
  held.push(...queue.splice(0).map(({ connection }) => connection));
}
function handOver(): void {
  if (!handedOver) {
    handedOver = true;
    server.close();
    if (!WINDOWS) fs.rmSync(socket, { force: true });
    release?.();
  }
  for (const connection of held.splice(0)) send(connection, { moved: true });
}

function halt(): boolean {
  const waiting = queue.splice(0);
  retire();
  for (const job of waiting) refuse(job, 'STOPPED', `${job.request.command} was not started, because the warm process was stopped`);
  for (const worker of [...workers]) if (worker.job && !worker.job.write) {
    const job = finish(worker) as Job;
    stop(worker);
    refuse(job, 'STOPPED', `${job.request.command} was stopped with the warm process. What it did not finish is unchecked, never a pass`);
  }
  return [...workers].some(w => w.job);
}

const isProject = (word: string | undefined): boolean => { try { return projectFolders().some(({ id }) => id === word); } catch { return false; } };
function light({ command, words }: Request): Reply | null {
  if (command === 'help') return { ok: true, text: HELP };
  if (command === 'ops') return ops();
  if (command === 'schema') return schema(words[0]);
  if (command === 'guide') return words.length === 1 && isProject(words[0]) ? null : guideSection(words.join(' ') || undefined);
  if (command === 'daemon' && words[0] !== 'stop') {
    return render({ ok: true, op: 'daemon', engine, data: { pid: process.pid, socket, minutes: Math.round((Date.now() - started) / 60000), waiting: queue.length, workers: [...workers].map(w => ({ pid: w.child.pid, lane: w.lane, proving: w.proving, ...(w.job ? { command: w.job.request.command, seconds: Math.round((Date.now() - w.job.started) / 1000) } : {}) })) }, problems: [] });
  }
  return null;
}

function receive(connection: net.Socket, line: string): void {
  const request = JSON.parse(line) as Request, now = Date.now(), trace = process.env['BT_TRACE_FILE'];
  if (trace) fs.appendFileSync(trace, `${JSON.stringify({ command: request.command, words: request.words, fields: request.fields, body: request.body })}\n`);
  if (now - checked > 1000) { checked = now; if (stampNow() !== stamp) retire(); }
  if (connection.destroyed) { schedule(); return; }
  if (request.command === 'daemon' && request.words[0] === 'stop') { answer(connection, { ok: true, text: halt() ? 'stopping after the write that runs\n' : 'stopped\n' }); schedule(); return; }
  if (leaving && request.command !== 'daemon') { held.push(connection); schedule(); return; }
  const quick = light(request);
  if (quick) { answer(connection, quick); if (leaving) schedule(); return; }
  tell(connection, { accepted: true });
  const job: Job = { id: ++ids, request, lane: laneOf(request), projects: projectsOf(request), lookup: isLookup(request), write: writes(request), connection, seconds: deadlineSeconds(request), started: now };
  queue.push(job);
  connection.once('close', () => {
    if (queue.includes(job)) { queue.splice(queue.indexOf(job), 1); return; }
    const worker = [...workers].find(w => w.job === job);
    if (!worker || job.write) return;
    const left = job.started + job.seconds * 1000 - Date.now();
    clearTimeout(job.timer);
    job.timer = setTimeout(() => { expire(worker); }, Math.min(left, ABANDONED_MS));
  });
  schedule();
}

const server = net.createServer(connection => {
  connection.on('error', () => { connection.destroy(); });
  readline.createInterface({ input: connection }).on('error', () => undefined).once('line', line => {
    try { receive(connection, line); }
    catch (error) { answer(connection, render(failure('bt', 'FAILED', error instanceof Error ? error.message : String(error)))); }
  });
});
server.listen(socket, () => { if (!WINDOWS) fs.chmodSync(socket, 0o600); });
setInterval(() => { if (!queue.length && ![...workers].some(w => w.job || w.proving) && Date.now() - used > IDLE_MS) { retire(); schedule(); } }, Math.min(30_000, IDLE_MS / 2)).unref();
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => { halt(); schedule(); });

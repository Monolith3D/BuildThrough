// The warm join process hands a large answer over before its next queued job starts (server/joins/warm_reply.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

const BUSY_MS = 3000;
// A server that answers with about 8 MB, then runs a synchronous job, as the next queued request of a warm process does.
const SERVER = `
import net from 'node:net';
import { finalReply } from ${JSON.stringify(path.resolve(import.meta.dirname, '../../server/joins/warm_reply.ts'))};
const server = net.createServer(connection => {
  connection.once('data', async () => {
    await finalReply(connection, { answer: 'x'.repeat(8 << 20) });
    const until = Date.now() + ${BUSY_MS};
    while (Date.now() < until) { /* the next job */ }
    process.exit(0);
  });
});
server.listen(process.argv[1], () => process.stdout.write('ready\\n'));
`;

test('a warm answer is flushed and its connection ended before the next job holds the process', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-reply-')), socket = path.join(dir, 'warm.sock');
  const child = spawn(process.execPath, ['--input-type=module', '-e', SERVER, socket], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    await new Promise<void>((resolve, reject) => { child.stdout.once('data', () => resolve()); child.once('exit', code => reject(new Error(`server exited ${code}`))); });
    const t0 = Date.now(), connection = net.createConnection(socket);
    let bytes = 0;
    const ended = new Promise<number>(resolve => { connection.on('data', chunk => { bytes += chunk.length; }); connection.once('end', () => resolve(Date.now() - t0)); });
    connection.write('{"op":"ops"}\n');
    const ms = await ended;
    connection.destroy();
    assert.ok(bytes > 8 << 20, `the whole answer arrives (${bytes} bytes)`);
    assert.ok(ms < BUSY_MS, `answered and ended in ${ms} ms, before the ${BUSY_MS} ms job after it`);
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

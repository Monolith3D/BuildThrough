// The warm join process hands a large answer over before its next queued job starts (server/joins/warm_reply.ts).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { test } from 'node:test';

const SERVER = `
import fs from 'node:fs';
import net from 'node:net';
import { finalReply } from ${JSON.stringify(path.resolve(import.meta.dirname, '../../server/joins/warm_reply.ts'))};
const [socketPath, gatePath] = process.argv.slice(1);
const server = net.createServer(connection => {
  connection.once('data', async () => {
    await finalReply(connection, { answer: 'x'.repeat(8 << 20) });
    process.stdout.write('next-job\\n');
    const limit = Date.now() + 15000;
    while (!fs.existsSync(gatePath) && Date.now() < limit) {}
    process.exit(fs.existsSync(gatePath) ? 0 : 2);
  });
});
server.listen(socketPath, () => process.stdout.write('ready\\n'));
`;

test('a warm answer is flushed and its connection ended before the next job holds the process', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'warm-reply-')), socket = path.join(dir, 'warm.sock'), gate = path.join(dir, 'release.flag');
  const child = spawn(process.execPath, ['--input-type=module', '-e', SERVER, socket, gate], { stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    let out = '';
    await new Promise<void>((resolve, reject) => {
      const onData = (chunk: Buffer) => { out += chunk.toString('utf8'); if (out.includes('ready\n')) { child.stdout.off('data', onData); resolve(); } };
      child.stdout.on('data', onData);
      child.once('exit', code => reject(new Error(`server exited ${code}`)));
    });
    const exited = new Promise<number | null>(resolve => child.once('exit', code => resolve(code)));
    const connection = net.createConnection(socket);
    let bytes = 0;
    const ended = new Promise<void>(resolve => { connection.on('data', chunk => { bytes += chunk.length; }); connection.once('end', () => resolve()); });
    connection.write('{"op":"ops"}\n');
    await ended;
    connection.destroy();
    assert.ok(bytes > 8 << 20, `the whole answer arrives (${bytes} bytes) while the next job is still blocked`);
    assert.equal(child.exitCode, null, 'the server is still blocked in its synchronous next job until released');
    fs.writeFileSync(gate, 'go');
    assert.equal(await exited, 0, 'the blocked server exits cleanly once released');
  } finally {
    child.kill();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

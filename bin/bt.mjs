#!/usr/bin/env node
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

const ROOT = path.resolve(import.meta.dirname, '..');
const START_MS = 60_000, AGAIN_MS = 3000, PROGRESS_MS = 10_000, LONGEST_FOLDER = 70;
const SWITCHES = new Set(['all', 'appearance', 'arrivals', 'bench', 'broad', 'changed', 'cover', 'exact', 'force', 'geometry', 'image', 'joined', 'promote', 'replace', 'replaceIntent', 'seatedFit', 'shots', 'sizes', 'svg', 'tint', 'verdicts', 'write']);

/** @param {string} text @returns {unknown} */
const value = text => { try { return JSON.parse(text); } catch { return text; } };
/** @param {string} name */
const camel = name => name.replace(/-\w/g, found => found.slice(1).toUpperCase());
/** @param {string} text @param {string} from @returns {unknown} */
const parsed = (text, from) => { try { return JSON.parse(text); } catch (error) { throw new Error(`${from} is not JSON: ${error instanceof Error ? error.message : String(error)}`, { cause: error }); } };

/** @param {string[]} argv */
function read(argv) {
  /** @type {Record<string, unknown>} */ const fields = {};
  /** @type {Record<string, unknown>} */ const own = {};
  /** @type {string[]} */ const words = [];
  /** @type {Record<string, string[]>} */ const roots = { projects: [], plugins: [] };
  /** @type {unknown} */ let body;
  for (let at = 0; at < argv.length; at++) {
    const arg = String(argv[at]);
    if (arg === '-') { body = parsed(fs.readFileSync(0, 'utf8'), 'standard input'); continue; }
    if (/^\s*[[{]/.test(arg)) { body = parsed(arg, 'the request'); continue; }
    if (!arg.startsWith('--')) { words.push(arg); continue; }
    const [, name = '', inline] = /^--([^=]+)(?:=(.*))?$/s.exec(arg) ?? [], next = argv[at + 1];
    if (['full', 'progress', 'help'].includes(name)) { own[name] = true; continue; }
    const alone = next === undefined || (SWITCHES.has(camel(name)) ? !/^(true|false)$/.test(next) : next.startsWith('--') && next.length > 2), text = inline ?? (alone ? undefined : argv[++at]);
    if (['projects', 'plugins', 'out', 'file', 'timeout', 'marker'].includes(name)) {
      if (text === undefined) throw new Error(`--${name} needs a value`);
      if (name === 'projects' || name === 'plugins') roots[name]?.push(path.resolve(text));
      else if (name === 'file' && words[0] === 'seed') fields['file'] = text;
      else if (name === 'file') body = parsed(fs.readFileSync(text, 'utf8'), text);
      else own[name] = name === 'timeout' ? Number(text) : path.resolve(text);
      continue;
    }
    const key = camel(name), given = text === undefined ? true : value(text);
    fields[key] = key in fields ? [fields[key], given].flat() : given;
  }
  for (const [name, list] of Object.entries(roots)) if (list.length) process.env[`BUILDER_${name.toUpperCase()}`] = list.join(path.delimiter);
  if ('timeout' in own && !(Number(own['timeout']) > 0)) throw new Error('--timeout is a number of seconds');
  const { help, progress, ...rest } = /** @type {{ help?: unknown, progress?: unknown }} */ (own), [command = 'help', ...more] = words;
  const asked = help || command === 'help' ? { command: words.length && command !== 'help' ? 'schema' : 'help', words: [command] } : { command, words: more };
  return { progress: progress === true, request: { ...asked, fields, ...(body === undefined ? {} : { body }), cwd: process.cwd(), ...rest } };
}

function socketPath() {
  const env = Object.keys(process.env).filter(key => /^(BT_|BUILDER_|JOINS_|MONOLITH_|STUDIO_|SOLIDCRAFT_)/.test(key)).sort().map(key => `${key}=${process.env[key]}`);
  const id = crypto.createHash('sha256').update(JSON.stringify([fs.realpathSync(ROOT), env])).digest('hex').slice(0, 16);
  if (process.platform === 'win32') return `\\\\.\\pipe\\bt-${id}`;
  const dir = path.join(os.tmpdir().length > LONGEST_FOLDER ? '/tmp' : os.tmpdir(), `bt-${os.userInfo().uid}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const found = fs.lstatSync(dir);
  if (!found.isDirectory() || found.uid !== os.userInfo().uid || found.mode & 0o077) throw new Error(`${dir} is open to somebody else`);
  return path.join(dir, `${id}.sock`);
}

/** @param {string} socket @returns {Promise<net.Socket | null>} */
const connect = socket => new Promise(resolve => {
  const connection = net.createConnection(socket);
  connection.once('connect', () => resolve(connection)).once('error', () => resolve(null));
});

/** @param {string} socket @returns {Promise<net.Socket>} */
async function start(socket) {
  const beside = process.platform === 'win32' ? path.join(os.tmpdir(), path.basename(socket)) : socket, log = `${beside}.log`, out = fs.openSync(log, 'a');
  let ended = false, quiet = true, asked = 0;
  for (const until = Date.now() + START_MS; Date.now() < until && !ended;) {
    if (quiet && Date.now() - asked > AGAIN_MS) {
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts', 'bt', 'daemon.ts'), socket, beside], { cwd: ROOT, detached: true, stdio: ['ignore', out, out] });
      child.unref();
      quiet = false;
      asked = Date.now();
      child.once('exit', code => { ended = code !== 0; quiet = true; });
    }
    const connection = await connect(socket);
    if (connection) return connection;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`the warm process did not start:\n${fs.readFileSync(log, 'utf8').slice(-2000)}`);
}

/** @typedef {{ reply?: { ok: boolean, text: string }, moved?: true, accepted?: true, progress?: string }} Message */
/** @param {net.Socket} connection @param {unknown} request @param {boolean} everyLine @returns {Promise<Message>} */
async function exchange(connection, request, everyLine) {
  let accepted = false, told = Date.now();
  connection.on('error', () => undefined);
  connection.write(JSON.stringify(request) + '\n');
  for await (const line of readline.createInterface({ input: connection })) {
    const message = /** @type {Message} */ (parsed(line, 'the answer'));
    if (message.reply || message.moved) return message;
    accepted ||= message.accepted === true;
    if (message.progress && (everyLine || Date.now() - told > PROGRESS_MS)) { told = Date.now(); process.stderr.write(message.progress + '\n'); }
  }
  if (accepted) throw new Error('the warm process ended before it answered. If this was a write, bt status shows whether it landed');
  return { moved: true };
}

async function main() {
  const { progress, request } = read(process.argv.slice(2)), socket = socketPath();
  if (request.command === 'daemon') {
    const running = await connect(socket);
    if (!running) { process.stdout.write('not running\n'); return 0; }
    const { reply } = await exchange(running, request, progress);
    process.stdout.write(reply?.text ?? 'not running\n');
    return 0;
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const { reply } = await exchange(await connect(socket) ?? await start(socket), request, progress);
    if (reply) {
      await new Promise(resolve => process.stdout.write(reply.text, resolve));
      return reply.ok ? 0 : 1;
    }
  }
  throw new Error('the engine files keep changing, so no answer was given');
}

try { process.exitCode = await main(); }
catch (error) {
  process.stderr.write(`bt: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}

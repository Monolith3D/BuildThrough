// The bt command: its client, the daemon with its workers, and what every command answers on the enclosure.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';
import type { Envelope } from '../../scripts/bt/reply.ts';
import type { Json, Request } from '../../scripts/bt/surface.ts';

const ROOT = path.resolve(import.meta.dirname, '../..'), BT = path.join(ROOT, 'bin', 'bt.mjs'), ENCLOSURE = path.join(ROOT, 'tests', 'fixtures', 'enclosure');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-test-')), folder = path.join(root, 'enclosure');
fs.cpSync(ENCLOSURE, folder, { recursive: true });
Object.assign(process.env, { BUILDER_PROJECTS: folder, MONOLITH_STUDIO_STATE_ROOT: path.join(root, 'state'), MONOLITH_STUDIO_REVISION_DIR: path.join(root, 'revisions'), JOINS_RAM_START_GB: '100000' });
delete process.env['JOINS_STORE_DIR'];
const { perform } = await import('../../scripts/bt/commands.ts');
const { CAP_BYTES, render } = await import('../../scripts/bt/reply.ts');
const { COMMANDS, deadlineSeconds, writes } = await import('../../scripts/bt/surface.ts');
const { schema, typeTexts } = await import('../../scripts/bt/docs.ts');
const { OP_SPECS, OPS, READ_OPS, TYPE_NOTES, WRITE_OPS } = await import('../../server/joins/ops.ts');

const envs: NodeJS.ProcessEnv[] = [];
const environment = (extra: Record<string, string>): NodeJS.ProcessEnv => { const env = { ...process.env, ...extra }; envs.push(env); return env; };
after(() => {
  for (const env of envs) spawnSync(process.execPath, [BT, 'daemon', 'stop'], { env });
  fs.rmSync(root, { recursive: true, force: true });
});

const ask = async (command: string, words: string[] = [], more: Partial<Request> = {}): Promise<Envelope & { data?: Json }> =>
  JSON.parse((await perform({ command, words: command === 'batch' ? words : ['enclosure', ...words], fields: {}, cwd: root, ...more }, { engine: 'test', onProgress: () => undefined })).text) as Envelope & { data?: Json };
const REAR = { op: 'add', join: { id: 'rear', chapter: 'Panels', base: { result: 'rest' }, inputs: [{ part: { name: '*_back_sheet' }, how: { kind: 'place', dir: '+y', distance: 30 } }] } };
const edit = (rev: number, body: unknown, more: Partial<Request> = {}): ReturnType<typeof ask> => ask('edit', [], { fields: { rev, reason: 'The panel closes the back.' }, body, ...more });
const codes = (answer: Envelope): string[] => answer.problems.map(({ code }) => code);

test('the client loads nothing of the engine', () => {
  const hook = `data:text/javascript,${encodeURIComponent(`import { registerHooks } from 'node:module'; registerHooks({ load(url, context, next) { if (url.startsWith('file:')) process.stderr.write(url + '\\n'); return next(url, context); } });`)}`;
  const run = spawnSync(process.execPath, ['--import', hook, BT, 'daemon', 'status'], { encoding: 'utf8', env: environment({ BT_IDLE_SECONDS: '7' }) });
  assert.equal(run.stdout, 'not running\n', run.stderr);
  assert.deepEqual(run.stderr.trim().split('\n').map(url => path.basename(url)), ['bt.mjs']);
});

test('every operation has a summary and a type, and its example has the fields the engine asks for', async () => {
  assert.deepEqual([...new Set([...OPS.read, ...OPS.write, ...READ_OPS, 'ops'])].sort(), Object.keys(OP_SPECS).sort());
  for (const name of [...Object.keys(COMMANDS), ...Object.keys(OP_SPECS)]) assert.ok(schema(name).ok, name);
  for (const { type } of Object.values(OP_SPECS)) if (type) assert.ok(typeTexts().has(type), type);
  for (const type of Object.keys(TYPE_NOTES)) assert.ok(typeTexts().has(type), type);
  assert.match(schema('add').text, /interface Join \{[\s\S]*interface Selector \{/);
  assert.equal(schema('nothing-like-it').ok, false);
  const { handle } = await import('../../server/joins/api.ts');
  assert.equal((await edit(0, REAR)).ok, true);
  const order = [...Object.keys(OP_SPECS).filter(op => !WRITE_OPS.has(op) && !['build', 'gate', 'compile', 'ops', 'seed', 'renumber'].includes(op)), ...[...WRITE_OPS].filter(op => op !== 'delete'), 'delete'];
  for (const op of order) {
    const { rev } = (await handle({ op: 'facts', dataset: 'enclosure' })), example = structuredClone(OP_SPECS[op]?.example ?? {});
    if (op === 'add') (example['join'] as Json)['id'] = 'twin';
    if (op === 'delete') assert.equal((await edit(((await ask('status')).data?.['plan'] as { revision: number }).revision, { op, id: 'twin' })).ok, true);
    if (WRITE_OPS.has(op)) example['expectedRev'] = ((await ask('status')).data?.['plan'] as Json)['revision'];
    else if (op.endsWith('-deflection')) example['expectedRev'] = rev;
    const answer = await handle({ ...example, op, dataset: 'enclosure' }), problems = (answer['problems'] ?? []) as { code: string; message: string }[];
    assert.ok(!problems.some(({ code }) => ['BAD_SHAPE', 'UNKNOWN_OP', 'UNKNOWN_FIELD', 'UNKNOWN_JOIN', 'STALE_REVISION'].includes(code)) && (answer.ok || READ_OPS.has(op) || op === 'check'), `${op}: ${JSON.stringify(answer).slice(0, 600)}`);
  }
});

test('an edit says where it landed, and a wrong one says what to send', async () => {
  const { revision = 0 } = await edit(((await ask('status')).data?.['plan'] as { revision: number }).revision, [REAR]);
  const written = await edit(revision, { op: 'set-text', id: 'rear', title: 'Fit the back panel' });
  assert.equal(written.revision, revision + 1, JSON.stringify(written));
  assert.deepEqual((written.data?.['written'] as Json[])[0]?.['files'], ['guide/joins/graph.json', 'guide/joins/graph.notes.json']);
  assert.deepEqual(codes(await edit(revision, { op: 'delete', id: 'rear' })), ['STALE_REVISION']);
  const wrong = await ask('set-camera', [], { fields: { id: 'rear', rev: revision + 1, reason: 'Look.', camera: 'FRONT' } });
  assert.equal(wrong.ok, false);
  assert.ok(wrong.problems[0]?.example, JSON.stringify(wrong));
  assert.match((await ask('brief')).problems[0]?.message ?? '', /needs join/);
  assert.match((await ask('camra')).problems[0]?.code ?? '', /UNKNOWN_COMMAND/);
  const compared = await ask('diff', [String(revision), String(revision + 1)]);
  assert.match(JSON.stringify(compared.data), /"rear":\{"from":null,"to":\{"title":"Fit the back panel"/);
  const shown = await ask('show', ['join', 'rear']);
  assert.match(JSON.stringify(shown.data), /Fit the back panel/);
  assert.deepEqual((await ask('find', ['back', 'panel'])).data?.['counts'], { join: 1 });
});

test('a write needs the checkout, and one that loses it says so', async () => {
  const { revision } = ((await ask('status')).data?.['plan'] as { revision: number }), marker = path.join(folder, '.writable'), title = (text: string): Json => ({ op: 'set-text', id: 'rear', title: text });
  const refused = await edit(revision, title('Not stored'), { marker });
  assert.deepEqual(codes(refused), ['READ_ONLY']);
  assert.equal((await ask('status', [], { marker })).data?.['writable'], false);
  fs.writeFileSync(marker, 'checkout 1');
  const stored = await edit(revision, title('Stored in the checkout'), { marker });
  assert.equal(stored.ok, true, JSON.stringify(stored));
  const lost = edit(revision + 1, title('Written while it ends'), { marker });
  fs.rmSync(marker);
  assert.deepEqual(codes(await lost), ['CHECKOUT_ENDED']);
  const elsewhere = path.join(root, 'other', '.writable');
  fs.mkdirSync(path.dirname(elsewhere));
  fs.writeFileSync(elsewhere, 'checkout 2');
  assert.deepEqual(codes(await edit(revision + 2, title('Not stored'), { marker: elsewhere })), ['READ_ONLY'], 'a checkout of one project does not open another');
  for (const request of [{ command: 'batch', body: [{ op: 'facts' }, REAR] }, { command: 'build' }, { command: 'compile', fields: { write: true } }, { command: 'sync', fields: { write: true } }, { command: 'apply' }]) assert.equal(writes({ words: [], fields: {}, cwd: root, ...request }), true, request.command);
  for (const command of ['compile', 'sync', 'graph', 'import', 'verify']) assert.equal(writes({ command, words: [], fields: {}, cwd: root }), false, command);
});

test('a guide command names the notes of a project, and one that cannot be read', async () => {
  const notes = path.join(root, 'state', 'knowledge', 'enclosure');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(root, 'memory.md'), '# Memory\n');
  fs.symlinkSync(path.join(root, 'memory.md'), path.join(notes, 'memory.md'));
  fs.symlinkSync(path.join(root, 'gone.md'), path.join(notes, 'gone.md'));
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(notes, `note-${String(i).padStart(2, '0')}.md`), 'x');
  const knowledge = (await ask('guide')).data?.['knowledge'] as { files: number; notes: { name: string; path: string }[]; warnings: string[] };
  assert.deepEqual([knowledge.files, knowledge.notes.length, knowledge.notes[0]?.path], [31, 20, path.join(root, 'memory.md')]);
  assert.match(knowledge.warnings.join('\n'), /11 more notes[\s\S]*cannot be read: gone\.md/);
});

test('an answer past the limit is shortened, and the whole of it is in a file', () => {
  for (const data of [Array.from({ length: 5000 }, (_, i) => ({ id: `join_${i}`, text: 'x'.repeat(50) })), { text: 'y'.repeat(200_000) }, Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`key_${i}`, [[[i]]]]))]) {
    const { text } = render({ ok: false, op: 'graph', data, problems: Array.from({ length: 200 }, (_, i) => ({ code: 'MANY', message: `${i} ${'z'.repeat(500)}` })) }), short = JSON.parse(text) as Envelope;
    assert.ok(Buffer.byteLength(text) <= CAP_BYTES, String(Buffer.byteLength(text)));
    assert.deepEqual([short.truncated, short.problems[0]?.code], [true, 'MANY']);
    assert.deepEqual((JSON.parse(fs.readFileSync(String(short.fullPath), 'utf8')) as Envelope).data, data);
    fs.rmSync(String(short.fullPath));
  }
});

const WORKER = path.join(root, 'worker.mjs');
fs.writeFileSync(WORKER, `
  import fs from 'node:fs';
  process.on('disconnect', () => process.exit(0));
  process.on('message', async message => {
    if ('close' in message) process.exit(0);
    const { id, request } = message, [project] = request.words, { wait = 0, crash, big = 0, log } = request.fields;
    if (log) fs.appendFileSync(log, project + ' in\\n');
    if (crash) process.exit(3);
    if (wait === 'forever') for (;;);
    await new Promise(resolve => setTimeout(resolve, wait));
    if (log) fs.appendFileSync(log, project + ' out\\n');
    process.send({ id, reply: { ok: true, text: project + 'x'.repeat(big) + '\\n' } });
  });`);
const turn = (): Promise<void> => new Promise(resolve => { setImmediate(resolve); });
interface Run { code: number | null; out: string; ms: number }
const bt = (env: NodeJS.ProcessEnv, ...args: string[]): Promise<Run> & { kill: () => void } => {
  const from = performance.now(), child = spawn(process.execPath, [BT, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text: string) => { out += text; });
  return Object.assign(new Promise<Run>(resolve => { child.once('close', code => { resolve({ code, out, ms: performance.now() - from }); }); }), { kill: () => { child.kill('SIGKILL'); } });
};

test('a stuck project ends at its deadline and never holds up another one', { timeout: 60000 }, async () => {
  const env = environment({ BT_WORKER: WORKER });
  await Promise.all([bt(env, 'ops'), bt(env, 'ops'), bt(env, 'ops')]);
  const stuck = [1, 2, 3].map(() => bt(env, 'walk', 'zero', '--wait', 'forever', '--timeout', '4'));
  const [other, light] = await Promise.all([bt(env, 'graph', 'fans', '--timeout', '30'), bt(env, 'status', 'zero', '--timeout', '30')]);
  assert.deepEqual([light.code, light.out], [0, 'zero\n'], 'a lookup does not wait for the project that is stuck');
  assert.deepEqual([other.code, other.out], [0, 'fans\n']);
  assert.ok(await Promise.race([Promise.all(stuck).then(() => false), Promise.resolve(true)]), 'the stuck reads are still running');
  const daemon = JSON.parse((await bt(env, 'daemon', 'status')).out) as { data: { workers: unknown[] } };
  assert.ok(daemon.data.workers.length <= 4);
  for (const { code, out } of await Promise.all(stuck)) {
    assert.equal(code, 1);
    assert.match(out, /TIMED_OUT[\s\S]*unchecked, never a pass/);
  }
  assert.equal((await bt(env, 'graph', 'zero')).out, 'zero\n', 'the project answers again');
});

test('writes of a project go one after another, a dropped one never starts, and a crash is an answer', { timeout: 60000 }, async () => {
  const env = environment({ BT_WORKER: WORKER, BT_TRACE_FILE: path.join(root, 'trace.log') }), log = path.join(root, 'order.log');
  const first = bt(env, 'edit', 'zero', '--wait', '1500', '--log', log);
  while (!fs.existsSync(log)) await turn();
  const dropped = bt(env, 'edit', 'zero', '--log', log);
  while ((fs.readFileSync(path.join(root, 'trace.log'), 'utf8').match(/edit/g) ?? []).length < 2) await turn();
  dropped.kill();
  await Promise.all([first, dropped]);
  await bt(env, 'edit', 'zero', '--log', log);
  assert.equal(fs.readFileSync(log, 'utf8'), 'zero in\nzero out\nzero in\nzero out\n');
  const crashed = await bt(env, 'build', 'zero', '--crash');
  assert.equal(crashed.code, 1);
  assert.match(crashed.out, /WORKER_ENDED[\s\S]*exit 3[\s\S]*bt status zero/);
  const big = await bt(env, 'graph', 'zero', '--big', '200000');
  assert.equal(big.out.length, 200005, 'a long answer arrives whole through a pipe');
  assert.match((await bt(env, 'batch', '{bad')).out, /is not JSON/);
});

test('deadlines follow the slowest request asked for', () => {
  const of = (request: Partial<Request>): number => deadlineSeconds({ command: 'batch', words: [], fields: {}, cwd: root, ...request });
  assert.equal(of({ command: 'distance' }), 180);
  assert.equal(of({ command: 'graph', timeout: 5 }), 5);
  assert.equal(of({ command: 'check', fields: { timeoutMs: 3_600_000 } }), 3720);
  assert.ok(of({ body: [{ op: 'distance' }, { op: 'check' }] }) >= 1800);
});

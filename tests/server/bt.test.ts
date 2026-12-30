// The bt command: its client, the daemon with its workers, and what every command answers on the enclosure.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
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
const { askScript } = await import('../../scripts/bt/lifecycle.ts');
const { engineStamp } = await import('../../scripts/bt/stamp.ts');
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
  assert.equal((await edit(0, REAR)).ok, true);
  const order = [...Object.keys(OP_SPECS).filter(op => !WRITE_OPS.has(op) && !['build', 'gate', 'compile', 'ops', 'renumber'].includes(op)), ...[...WRITE_OPS].filter(op => op !== 'delete'), 'delete'];
  for (const op of order) {
    const { rev } = (await ask('facts')).data as { rev: number }, example = structuredClone(OP_SPECS[op]?.example ?? {});
    if (op === 'add') (example['join'] as Json)['id'] = 'twin';
    if (op === 'delete') assert.equal((await edit(((await ask('status')).data?.['plan'] as { revision: number }).revision, { op, id: 'twin' })).ok, true);
    if (WRITE_OPS.has(op)) example['expectedRev'] = ((await ask('status')).data?.['plan'] as Json)['revision'];
    else if (op.endsWith('-deflection')) example['expectedRev'] = rev;
    if (op === 'seed') { example['file'] = 'served.json'; fs.writeFileSync(path.join(root, 'served.json'), JSON.stringify({ rev: 1, dataset: 'enclosure', pages: [] })); }
    const shown = /^bt ([\w-]+) <project> '\{/m.exec(schema(op).text)?.[1] ?? '', answer = await ask(shown, [], { body: example });
    const known = answer.problems.every(({ code }) => code === 'GEOMETRY_UNAVAILABLE');
    assert.ok(answer.ok || (known && answer.problems.length > 0 && READ_OPS.has(op)), `${op}: ${JSON.stringify(answer).slice(0, 600)}`);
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
  assert.deepEqual(codes(await ask('camra')), ['UNKNOWN_COMMAND']);
  assert.deepEqual(codes(JSON.parse((await perform({ command: 'camra', words: [], fields: {}, cwd: root }, { engine: 'test', onProgress: () => undefined })).text) as Envelope), ['UNKNOWN_COMMAND']);
  const compared = await ask('diff', [String(revision), String(revision + 1)]);
  assert.match(JSON.stringify(compared.data), /"rear":\{"from":null,"to":\{"title":"Fit the back panel"/);
  fs.writeFileSync(path.join(root, 'plan.json'), '{"presentation": {"look": "plain", "steps": {"rear": {"title": "Old"}}}}');
  assert.match(JSON.stringify((await ask('diff', ['plan.json'])).data), /"presentation":\{"look":\{"from":"plain"/);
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
  assert.equal((await ask('status', [], { marker: elsewhere })).data?.['writable'], false);
  const report = path.join(folder, 'guide', 'joins', 'compile-report.json'), before = fs.readdirSync(path.dirname(report));
  for (const answer of [await ask('compile', [], { marker, fields: { arrivals: false } }), await ask('batch', [], { marker, body: [{ op: 'compile', dataset: 'enclosure', arrivals: false }] })]) assert.equal(answer.ok, true, JSON.stringify(answer));
  assert.deepEqual(fs.readdirSync(path.dirname(report)), before, 'a compile that was not asked to write leaves the project as it was');
  assert.deepEqual(codes(await ask('batch', [], { marker, body: [{ op: 'compile', dataset: 'enclosure', write: true }] })), ['READ_ONLY']);
  assert.deepEqual(codes(await ask('compile', [], { marker, fields: { write: true }, body: { write: false } })), ['READ_ONLY'], 'a flag stands above the same field in the JSON');
  for (const request of [{ command: 'batch', body: [{ op: 'facts' }, REAR] }, { command: 'build' }, { command: 'compile', fields: { write: true } }, { command: 'sync', fields: { write: true } }, { command: 'apply' }]) assert.equal(writes({ words: [], fields: {}, cwd: root, ...request }), true, request.command);
  for (const command of ['compile', 'sync', 'graph', 'import', 'verify']) assert.equal(writes({ command, words: [], fields: {}, cwd: root }), false, command);
});

test('a write waits for a save of its checkout, and lands in it alone', async () => {
  const { revision } = ((await ask('status')).data?.['plan'] as { revision: number }), marker = path.join(folder, '.writable'), title: Json = { op: 'set-text', id: 'rear', title: 'After the save' };
  fs.writeFileSync(marker, 'checkout 3');
  const saving = spawn('flock', [`${marker}.lock`, process.execPath, '-e', `require('node:fs').rmSync(${JSON.stringify(marker)}); process.stdout.write('held'); setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'checkout 4'); }, 700)`], { stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise(resolve => { saving.stdout.once('data', resolve); });
  const written = await edit(revision, title, { marker });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(fs.readFileSync(marker, 'utf8'), 'checkout 4', 'the write came after the save');
  assert.deepEqual(codes(await ask('apply', [], { marker, fields: { projectDir: [folder, ENCLOSURE], promote: true } })), ['BAD_SHAPE']);
  fs.symlinkSync(root, path.join(folder, 'out'));
  assert.deepEqual(codes(await ask('apply', [], { marker, fields: { projectDir: path.join(folder, 'out', 'new'), promote: true } })), ['READ_ONLY'], 'a link leads out of the checkout');
  fs.rmSync(path.join(folder, 'out'));
  fs.symlinkSync(folder, path.join(root, 'same'));
  assert.deepEqual(codes(await ask('apply', [], { fields: { projectDir: path.join(root, 'same') } })), ['BAD_SHAPE'], 'one folder by two names is locked once');
  assert.deepEqual(codes(await ask('import', [], { fields: { step: ['a.step', 'b.step'] } })), ['BAD_SHAPE'], 'an import reads one file');
  const mixed = await ask('batch', [], { marker, body: [{ op: 'facts', dataset: 'elsewhere' }, { ...title, dataset: 'enclosure', expectedRev: revision + 1, reason: 'Read the one, write the other.', title: 'Mixed' }] });
  assert.deepEqual((mixed.data?.['written'] as Json[]).map(({ project }) => project), ['enclosure'], JSON.stringify(mixed));
  for (const command of ['apply', 'edit']) assert.deepEqual(codes(await ask(command, [], { marker, fields: { projectDir: ENCLOSURE, promote: true }, body: title })), ['READ_ONLY'], `${command} into a folder outside the checkout`);
  fs.rmSync(marker);
});

test('a guide command gives the entry note of a project, names the others with their size, and one that cannot be read', async () => {
  const notes = path.join(root, 'state', 'knowledge', 'enclosure');
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(root, 'memory.md'), '# Memory\n');
  fs.symlinkSync(path.join(root, 'memory.md'), path.join(notes, 'memory.md'));
  fs.symlinkSync(path.join(root, 'gone.md'), path.join(notes, 'gone.md'));
  fs.symlinkSync('loop.md', path.join(notes, 'loop.md'));
  fs.symlinkSync(root, path.join(notes, 'all'));
  spawnSync('mkfifo', [path.join(notes, 'a-pipe.md')]);
  fs.mkdirSync(path.join(notes, 'closed'), { mode: 0 });
  fs.mkdirSync(path.join(notes, 'below'));
  fs.writeFileSync(path.join(notes, 'below', 'more.md'), 'y');
  fs.writeFileSync(path.join(notes, 'aa-shut.md'), 'z', { mode: 0 });
  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(notes, `note-${String(i).padStart(2, '0')}.md`), 'x');
  try {
    type Knowledge = { entry: { name: string; path: string; bytes: number; read: string; text: string }; files: number; notes: { name: string; path: string; bytes: number }[]; warnings: string[] };
    const asked = async (): Promise<Knowledge> => (await ask('guide')).data?.['knowledge'] as Knowledge, knowledge = await asked();
    assert.deepEqual([knowledge.files, knowledge.notes.length, knowledge.notes[0]], [32, 20, { name: 'memory.md', path: path.join(root, 'memory.md'), bytes: 9 }]);
    assert.deepEqual([knowledge.entry.name, knowledge.entry.text], ['memory.md', '# Memory\n'], 'without an index the first note that can be read is the entry');
    assert.match(knowledge.entry.read, /^Read this note, in the file where the text here stops early, and follow its links/);
    fs.writeFileSync(path.join(notes, 'README.md'), `${'a'.repeat(2999)}\u{1F529}the end`);
    const { entry } = await asked();
    assert.deepEqual([entry.name, entry.bytes, entry.text.length], ['README.md', 3010, 2999]);
    fs.writeFileSync(path.join(notes, 'Index.md'), 'Start here.');
    assert.equal((await asked()).entry.text, 'Start here.');
    assert.match(knowledge.warnings.join('\n'), /12 more notes[\s\S]*6 notes cannot be read: a-pipe\.md, gone\.md, loop\.md, all, closed/);
  } finally { fs.chmodSync(path.join(notes, 'closed'), 0o700); }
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

test('the JSON of a script is read whole, beside whatever it says on the side', async () => {
  const script = path.join(root, 'long.mjs');
  fs.writeFileSync(script, "process.stderr.write('a warning\\n'); process.stdout.write(JSON.stringify({ parts: Array(5000).fill('part') }));");
  assert.equal(((await askScript([script])) as { output: { parts: string[] } }).output.parts.length, 5000);
});

test('two checks of a project at once each have their own files, and what passed is known after', async () => {
  const verify = async (changed: boolean): Promise<Json> => ((await ask('verify', [], { fields: { only: 'dataset', changed } })).data?.['checks'] as { dataset: Json }).dataset;
  assert.deepEqual((await Promise.all([verify(false), verify(false)])).map(({ ok }) => ok), [true, true]);
  assert.equal((await verify(true))['unchanged'], true);
  assert.deepEqual(fs.globSync(path.join(root, 'state', '**', 'run-*')), []);
});

test('a script of a plugin is part of the engine', () => {
  const plugin = path.join(root, 'scripted'), script = path.join(plugin, 'view.js');
  fs.mkdirSync(plugin);
  fs.writeFileSync(script, 'one');
  const before = engineStamp([plugin]);
  fs.writeFileSync(script, 'three');
  assert.notEqual(engineStamp([plugin]), before);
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
  let ended = 0;
  const stuck = [['walk', 'zero'], ['walk', 'zero'], ['walk', 'zero'], ['catalog', 'zero', '{"joined": true}'], ['status', 'zero'], ['find', 'zero']].map(words => bt(env, ...words, '--wait', 'forever', '--timeout', '5').finally(() => { ended++; }));
  while (((JSON.parse((await bt(env, 'daemon', 'status')).out) as { data: { workers: { seconds?: number }[] } }).data.workers.filter(({ seconds }) => seconds !== undefined)).length < 2) await turn();
  const [other, light] = await Promise.all([bt(env, 'graph', 'fans', '--timeout', '30'), bt(env, 'status', 'fans', '--timeout', '30')]);
  assert.deepEqual([light.code, light.out], [0, 'fans\n'], 'a lookup does not wait for the project that is stuck');
  assert.deepEqual([other.code, other.out], [0, 'fans\n']);
  assert.equal(ended, 0, 'the stuck reads are still running');
  const daemon = JSON.parse((await bt(env, 'daemon', 'status')).out) as { data: { workers: unknown[] } };
  assert.ok(daemon.data.workers.length <= 5);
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
  while (fs.readFileSync(path.join(root, 'trace.log'), 'utf8').trim().split('\n').length < 2) await turn();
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

test('writes that share a project never overlap, and a stop waits for the one that runs', { timeout: 60000 }, async () => {
  const env = environment({ BT_WORKER: WORKER, BT_TRACE_FILE: path.join(root, 'trace-2.log') }), log = path.join(root, 'order-2.log'), asked = (): number => fs.readFileSync(path.join(root, 'trace-2.log'), 'utf8').trim().split('\n').length;
  const batch = bt(env, 'batch', 'both', '[{"op": "edit", "dataset": "zero"}, {"op": "edit", "dataset": "fans"}]', '--wait', '2500', '--log', log);
  while (!fs.existsSync(log)) await turn();
  const later = [bt(env, 'edit', 'zero', '--wait', '2500', '--log', log)];
  while (asked() < 2) await turn();
  later.push(bt(env, 'graph', 'zero', '--log', log));
  while (asked() < 3) await turn();
  assert.equal((await bt(env, 'status', 'zero')).code, 0);
  assert.equal(fs.readFileSync(log, 'utf8'), 'both in\n', 'a status does not wait for a write');
  await Promise.all([batch, ...later]);
  assert.equal(fs.readFileSync(log, 'utf8'), 'both in\nboth out\nzero in\nzero out\nzero in\nzero out\n');
  const last = bt(env, 'edit', 'zero', '--wait', '1500', '--log', path.join(root, 'order-3.log')), stuck = bt(env, 'walk', 'fans', '--wait', 'forever');
  while (asked() < 6) await turn();
  assert.equal((await bt(env, 'daemon', 'stop')).out, 'stopping after the write that runs\n');
  assert.equal((await bt(env, 'graph', 'zero', '--log', path.join(root, 'order-3.log'))).code, 0);
  assert.equal(fs.readFileSync(path.join(root, 'order-3.log'), 'utf8'), 'zero in\nzero out\nzero in\nzero out\n', 'the next process answers after the write, not beside it');
  assert.deepEqual([(await last).code, (await stuck).code], [0, 1]);
  assert.match((await stuck).out, /STOPPED/);
});

test('a process whose engine files changed sends every client on, also while a read still runs', { timeout: 60000 }, async () => {
  const plugins = path.join(root, 'plugins', 'one'), trace = path.join(root, 'trace-4.log');
  fs.mkdirSync(plugins, { recursive: true });
  fs.writeFileSync(path.join(plugins, 'plugin.json'), '{}');
  const env = environment({ BT_WORKER: WORKER, BUILDER_PLUGINS: plugins, BT_TRACE_FILE: trace }), read = bt(env, 'walk', 'zero', '--wait', '6000');
  while (!fs.existsSync(trace)) await turn();
  const state = async (): Promise<{ pid: number; socket: string }> => (JSON.parse((await bt(env, 'daemon', 'status')).out) as { data: { pid: number; socket: string } }).data;
  const { pid, socket } = await state(), late = net.createConnection(socket);
  await once(late, 'connect');
  fs.writeFileSync(path.join(plugins, 'plugin.json'), '{"changed": true}');
  while (new RegExp(`"pid": ?${pid}\\b`).test((await bt(env, 'daemon', 'status')).out)) await turn();
  late.write(JSON.stringify({ command: 'status', words: ['zero'], fields: {}, cwd: root }) + '\n');
  assert.equal(String((await once(late, 'data'))[0]), '{"moved":true}\n');
  assert.equal((await bt(env, 'graph', 'fans')).out, 'fans\n');
  assert.notEqual((await state()).pid, pid);
  assert.deepEqual([(await read).code, (await read).out], [0, 'zero\n'], 'the read that ran is answered');
});

test('a switch takes no word after it', { timeout: 60000 }, async () => {
  const seen = path.join(root, 'echo.mjs');
  fs.writeFileSync(seen, "process.on('disconnect', () => process.exit(0)); process.on('message', m => { if ('close' in m) process.exit(0); const { words, fields, body } = m.request; process.send({ id: m.id, reply: { ok: true, text: JSON.stringify([words, fields, body ?? null]) } }); });");
  const named = path.join(root, 'cameras');
  fs.cpSync(ENCLOSURE, named, { recursive: true });
  fs.writeFileSync(path.join(named, 'project.json'), fs.readFileSync(path.join(named, 'project.json'), 'utf8').replace('"enclosure"', '"cameras"'));
  const env = environment({ BT_WORKER: seen, BUILDER_PROJECTS: named }), of = async (...args: string[]): Promise<unknown> => JSON.parse((await bt(env, ...args)).out);
  assert.deepEqual(await of('guide', 'cameras'), [['cameras'], {}, null], 'a project stands before a heading with its name');
  const none = path.join(root, 'none');
  fs.mkdirSync(none);
  assert.match((await bt(environment({ BT_WORKER: seen, BUILDER_PROJECTS: none }), 'guide')).out, /^# /);
  assert.deepEqual(await of('sync', '--write', 'zero', '--broad'), [['zero'], { write: true, broad: true }, null]);
  assert.deepEqual(await of('edit', '--replaceIntent', 'zero', '--replace-intent'), [['zero'], { replaceIntent: [true, true] }, null]);
  assert.deepEqual(await of('edit', '--verdicts', 'zero', '--verdicts', '{"op":"delete"}'), [['zero'], { verdicts: [true, true] }, { op: 'delete' }]);
  assert.deepEqual(await of('catalog', 'zero', '--joined', '*_sheet'), [['zero', '*_sheet'], { joined: true }, null]);
  assert.deepEqual(await of('compile', 'zero', '--write', '{"arrivals":false}'), [['zero'], { write: true }, { arrivals: false }]);
  assert.deepEqual(await of('compile', 'zero', '--write', 'false', '--tint=false'), [['zero'], { write: false, tint: false }, null]);
});

test('deadlines follow the slowest request asked for', () => {
  const of = (request: Partial<Request>): number => deadlineSeconds({ command: 'batch', words: [], fields: {}, cwd: root, ...request });
  assert.equal(of({ command: 'distance' }), 180);
  assert.equal(of({ command: 'graph', timeout: 5 }), 5);
  assert.ok(of({ command: 'edit', body: { op: 'edit', verdicts: true } }) >= 1800);
  assert.equal(of({ command: 'check', fields: { timeoutMs: 3_600_000 } }), 3720);
  assert.ok(of({ body: [{ op: 'distance' }, { op: 'check' }] }) >= 1800);
});

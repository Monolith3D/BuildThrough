import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handle, type Progress } from '../../server/joins/api.ts';
import { inLane, laneCount, lanesFor } from '../../server/joins/engine.ts';
import { preferencesOf } from '../../server/joins/knowledge.ts';
import { Refused, refuse } from '../../server/joins/model.ts';
import { HOW_EXAMPLES, LOOKUP_OPS, OP_SPECS, READ_OPS, WRITE_OPS } from '../../server/joins/ops.ts';
import { storePaths } from '../../server/joins/store.ts';
import { errorText } from '../../server/errors.ts';
import { isInside, resolvePath, takeLock } from '../../server/files.ts';
import { projectFolders } from '../../server/project_files.ts';
import { guideSections, GUIDE_FILE } from './docs.ts';
import { diff, find, folderOf, show, statusOf } from './files.ts';
import { applyImport, importProject, sync, verify } from './lifecycle.ts';
import { type Envelope, failure, keepFile, type Problem, render, type Reply } from './reply.ts';
import { stampsOf } from './stamp.ts';
import { COMMANDS, type Json, nearest, projectsOf, type Request, withDefaults, writes, writtenProjects } from './surface.ts';

export interface Hooks { engine: string; onProgress: (text: string) => void }
interface Body { ok: boolean; data?: unknown; problems?: Problem[] }
type Answer = Json & { ok: boolean; op: string };

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const seconds = (ms: number): string => `${Math.round(ms / 100) / 10} s`;
const spoken = (p: Progress): string => p.phase === 'compile' ? `compile: ${p.step} done, ${seconds(p.ms)}`
  : p.phase === 'look' ? `look: ${p.sample} (${p.done}/${p.total}), so far in ${p.manifest}`
    : p.phase === 'catalog' ? `CAD catalog ${p.catalogDone}/${p.catalogTotal} (${p.family}): ${p.status}, ${seconds(p.ms)}`
      : `${p.join} (${p.family}): ${p.status}${p.cached ? ', kept' : ''}, ${seconds(p.ms)}`;

export function problemOf(raw: unknown, op: string): Problem {
  const { code, message, join, alternatives, ...rest } = raw as Json, spec = OP_SPECS[op], how = /\bhow\.(\w+)/.exec(String(message))?.[1] ?? '';
  return {
    code: String(code ?? 'FAILED'), ...(join === undefined ? {} : { path: String(join) }), message: String(message ?? ''),
    ...(Array.isArray(alternatives) && alternatives.length ? { hint: alternatives.join('. ') } : {}), ...rest,
    ...((code === 'BAD_SHAPE' || code === 'BAD_FIELD') && spec ? { example: HOW_EXAMPLES[how] ? { how: HOW_EXAMPLES[how] } : spec.example } : {}),
  };
}

function withFiles(answer: Answer): Answer {
  const image = answer['image'];
  if (!isObject(image) || typeof image['data'] !== 'string') return answer;
  const { data, ...rest } = image;
  return { ...answer, image: { ...rest, png: keepFile(`${answer.op}.png`, Buffer.from(String(data), 'base64')) } };
}

export async function answerAll(requests: readonly unknown[], hooks: Pick<Hooks, 'onProgress'>): Promise<Answer[]> {
  const answers: Answer[] = [];
  const one = async (index: number): Promise<void> => {
    const request = requests[index];
    answers[index] = isObject(request) && typeof request['op'] === 'string' ? withFiles(await handle(withDefaults(request['op'], request) as Json & { op: string }, { onProgress: p => { hooks.onProgress(spoken(p)); } }))
      : { ok: false, op: 'batch', problems: [{ code: 'BAD_SHAPE', message: `request ${index} needs op`, alternatives: ['{"op": "part", "dataset": "...", "part": "..."}'] }] };
  };
  const isRead = (request: unknown): boolean => isObject(request) && (READ_OPS.has(String(request['op'])) || LOOKUP_OPS.has(String(request['op'])));
  for (let at = 0; at < requests.length;) {
    let end = at;
    while (end < requests.length && isRead(requests[end])) end++;
    let lanes: ReturnType<typeof lanesFor> = [];
    if (end - at >= 2) try { lanes = lanesFor(Math.min(laneCount(), end - at)); } catch {}
    const stop = Math.max(at + 1, end);
    if (lanes.length < 2) { for (; at < stop; at++) await one(at); continue; }
    let next = at;
    await Promise.all(lanes.map(lane => inLane(lane, async () => { while (next < end) await one(next++); })));
    at = end;
  }
  return answers;
}

const problemsOf = (answer: Answer): Problem[] => answer.ok ? [] : typeof answer['error'] === 'string' ? [{ code: 'FAILED', message: answer['error'] }] : ((answer['problems'] ?? []) as unknown[]).map(p => problemOf(p, answer.op));
const dataOf = ({ ok: _ok, op: _op, refused: _refused, error: _error, ...data }: Answer): Json => data;
function single(answer: Answer, full: boolean): Body {
  const data = dataOf(answer), graph = data['graph'];
  if (!answer.ok) return { ok: false, data: { ms: data['ms'] }, problems: problemsOf(answer) };
  if (answer.op === 'graph' && !full && isObject(graph)) {
    const { joins = [], positions = {}, vars = {}, presentation = {} } = graph as { joins?: unknown[]; positions?: Json; vars?: Json; presentation?: Json };
    data['graph'] = { joins: joins.length, positions: Object.keys(positions).length, vars: Object.keys(vars).length, steps: Object.keys((presentation['steps'] ?? {})).length, note: 'bt show <project> join <id> shows one, --full all' };
  }
  return { ok: true, data };
}
const several = (answers: Answer[]): Body => ({
  ok: answers.every(({ ok }) => ok), data: answers.map(answer => ({ op: answer.op, ok: answer.ok, ...(answer.ok ? dataOf(answer) : {}) })),
  problems: answers.flatMap((answer, i) => problemsOf(answer).map(problem => ({ ...problem, path: `[${i}]${problem.path ? ` ${problem.path}` : ''}` }))),
});

function saveTo(folder: string, data: unknown): unknown {
  if (!isObject(data)) return data;
  const from = String(data['folder'] ?? data['directory'] ?? '');
  if (!from || !fs.existsSync(from)) return data;
  fs.cpSync(from, folder, { recursive: true });
  return JSON.parse(JSON.stringify(data).replaceAll(JSON.stringify(from).slice(1, -1), JSON.stringify(folder).slice(1, -1))) as unknown;
}
function pictures(value: unknown, found: string[] = []): string[] {
  if (typeof value === 'string') { if (value.endsWith('.png') && !found.includes(value)) found.push(value); }
  else if (typeof value === 'object' && value !== null) for (const item of Object.values(value)) pictures(item, found);
  return found;
}

const besideMarker = (folder: string, marker: string): boolean => isInside(resolvePath(folder), path.dirname(fs.realpathSync(marker)));
const strings = (words: readonly string[]): string[] => words.map(String);
const FULL_OPS = new Set(['invariants', 'gate']);
async function run(request: Request, project: string, hooks: Hooks): Promise<Body> {
  const { command, fields, body, full = false, cwd } = request, words = strings(request.words.slice(1)), given = isObject(body) ? body : {};
  const { rev, ...named } = fields, writing = writes(request), revision = rev === undefined ? {} : writing ? { expectedRev: rev } : { rev };
  const ask = async (own: Json): Promise<Body> => single((await answerAll([own], hooks))[0] as Answer, full);
  switch (command) {
    case 'guide': return { ok: true, data: preferencesOf(project) };
    case 'status': return { ok: true, data: { writable: request.marker === undefined || (fs.existsSync(request.marker) && besideMarker(folderOf(project), request.marker)), ...statusOf(project) } };
    case 'find': return { ok: true, data: await find(project, words) };
    case 'show': return { ok: true, data: await show(project, words[0], words.slice(1)) };
    case 'diff': return { ok: true, data: diff(project, words[0], words[1], cwd) };
    case 'import': case 'apply': case 'sync': case 'verify': {
      if (fields['step'] !== undefined && (typeof fields['step'] !== 'string' || !fields['step'])) refuse('BAD_SHAPE', '--step is one STEP file');
      const local = Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, ['projectDir', 'step', 'bundle', 'against'].includes(key) ? path.resolve(cwd, String(value)) : value]));
      const { ok, ...data } = await (command === 'import' ? importProject(project, local) : command === 'apply' ? applyImport(project, local) : command === 'sync' ? sync(project, fields['write'] === true) : verify(project, local, hooks.onProgress));
      return { ok: ok === true, data, ...(ok === true ? {} : { problems: [{ code: 'CHECK_FAILED', message: `${command} failed, its output is in data` }] }) };
    }
    case 'batch': return several(await answerAll(Array.isArray(body) ? body : [body], hooks));
    case 'measure': {
      const queries = Array.isArray(body) ? body : given['queries'];
      if (!Array.isArray(queries) || !queries.length || queries.some(q => !isObject(q) || !READ_OPS.has(String(q['op'])))) refuse('BAD_SHAPE', `measure takes [{"op": ..., ...}] with op one of ${[...READ_OPS].join(', ')}`);
      const { queries: _queries, ...shared } = given;
      return several(await answerAll(queries.map((query: Json) => ({ ...shared, ...named, ...query, dataset: project })), hooks));
    }
    case 'look': {
      const looked = await ask({ mode: 'shots', ...(words.length ? { ids: words } : {}), ...given, ...named, op: 'camera', dataset: project });
      if (!looked.ok) return looked;
      const data = request.out ? saveTo(request.out, looked.data) : looked.data;
      return { ok: true, data: (named['mode'] ?? given['mode']) === 'motion' ? data : Object.assign({ frames: [] }, data, { frames: pictures(data) }) };
    }
    case 'edit': {
      const ops = Array.isArray(body) ? body : isObject(body) && Array.isArray(body['ops']) && body['op'] === undefined ? body['ops'] : null;
      const one = { ...given, ...named }, op = ops ? 'batch' : String(one['op'] ?? ('id' in one && 'set' in one ? 'edit' : ''));
      if (!WRITE_OPS.has(op)) refuse('BAD_SHAPE', `edit takes one write or a list of them, with op one of ${[...WRITE_OPS].join(', ')}`, { alternatives: [`bt edit ${project} --rev <n> --reason <why> '${JSON.stringify({ op: 'edit', id: 'rear', set: { chapter: 'Rear' } })}'`] });
      return ask({ ...one, ...(ops ? { ops } : {}), ...revision, op, dataset: project });
    }
    default: {
      const spec = OP_SPECS[command];
      if (!spec) refuse('UNKNOWN_COMMAND', `no command ${command}`, { alternatives: nearest(command) });
      const placed = !words.length ? {} : spec.words ? { [spec.words]: words } : spec.word ? { [spec.word]: words.join(' ') } : refuse('BAD_SHAPE', `${command} takes fields, not ${words.join(' ')}`);
      const own: Json = { ...placed, ...(full && FULL_OPS.has(command) ? { full } : {}), ...given, ...named, ...revision, op: command, dataset: project };
      const missing = (spec.needs ?? []).filter(need => own[need] === undefined);
      if (missing.length) refuse('BAD_SHAPE', `${command} needs ${missing.map(name => name === 'expectedRev' ? '--rev (the revision it was made against)' : name).join(' and ')}`);
      if (command === 'seed') own['file'] = path.resolve(cwd, String(own['file']));
      return ask(own);
    }
  }
}

const markerText = (marker: string): string | null => { try { return fs.readFileSync(marker, 'utf8'); } catch { return null; } };
interface Watched { project: string; folder: string; before: Map<string, string> }
const watchedFolders = (folder: string, project: string): Map<string, string> => {
  const store = storePaths(project).dir;
  return new Map([...stampsOf(folder), ...(isInside(store, folder) ? [] : stampsOf(store))]);
};

const WAIT_SECONDS = 60;
const folderLock = (folder: string): string => path.join(os.tmpdir(), 'builder-write-locks', `bt-${crypto.createHash('sha256').update(fs.realpathSync(folder)).digest('hex')}.lock`);
function lockAll(files: readonly string[]): () => void {
  const held: (() => void)[] = [], release = (): void => { for (const free of held) free(); };
  for (const file of files) {
    const free = takeLock(file, WAIT_SECONDS);
    if (!free) { release(); refuse('BUSY', 'this project is being written or saved by another command, so nothing was written', { alternatives: ['send the write again when that has ended'] }); }
    held.push(free);
  }
  return release;
}

async function guarded(request: Request, work: () => Promise<Body>): Promise<Body> {
  if (!writes(request)) return work();
  const { marker, fields: { projectDir } } = request, projects = writtenProjects(request), known = projectFolders();
  if (projectDir !== undefined && typeof projectDir !== 'string') refuse('BAD_SHAPE', '--project-dir is one folder');
  const named = projectDir === undefined ? null : resolvePath(path.resolve(request.cwd, projectDir));
  const folders = projects.flatMap(project => [...new Set([known.find(({ id }) => id === project)?.folder, named])].flatMap(folder => folder ? [{ project, folder }] : []));
  const closed = (names: readonly string[]): never => refuse('READ_ONLY', `${names.join(', ')} is open for reading only, so nothing was written`, { alternatives: ['check the guide out, then send the write again'] });
  if (marker !== undefined && !fs.existsSync(marker) && !fs.existsSync(`${marker}.lock`)) closed(projects);
  const release = lockAll(marker === undefined ? [...new Set(folders.map(({ folder }) => folder).filter(folder => fs.existsSync(folder)).map(folderLock))].sort() : [`${marker}.lock`]);
  try {
    const held = marker === undefined ? null : markerText(marker);
    if (marker !== undefined) {
      const outside = projects.filter(project => { const own = folders.filter(folder => folder.project === project); return held === null || !own.length || own.some(({ folder }) => !besideMarker(folder, marker)); });
      if (outside.length) closed(outside);
    }
    return await receipted(folders, marker, held, work);
  } finally { release(); }
}

async function receipted(folders: readonly { project: string; folder: string }[], marker: string | undefined, held: string | null, work: () => Promise<Body>): Promise<Body> {
  const watched: Watched[] = folders.map(({ project, folder }) => ({ project, folder, before: watchedFolders(folder, project) }));
  const done = await work();
  const receipts = watched.map(({ project, folder, before }) => {
    const after = watchedFolders(folder, project);
    return { project, folder, files: [...new Set([...before.keys(), ...after.keys()])].filter(file => before.get(file) !== after.get(file)).map(file => isInside(file, folder) ? path.relative(folder, file) : file) };
  });
  if (marker !== undefined && markerText(marker) !== held) return { ok: false, data: { written: receipts }, problems: [{ code: 'CHECKOUT_ENDED', message: 'the checkout ended or changed while this was written, so the write may not have been taken along', hint: 'check the guide out again, compare with bt diff, and send the write again if it is missing' }] };
  return isObject(done.data) ? { ...done, data: { written: receipts, ...done.data } } : { ...done, data: { written: receipts, answers: done.data } };
}

export async function perform(request: Request, hooks: Hooks): Promise<Reply> {
  const { command, full, out } = request, op = command, projects = projectsOf(request), [project = ''] = projects;
  const frame = { op, engine: hooks.engine };
  let envelope: Envelope;
  try {
    if (!COMMANDS[command] && !OP_SPECS[command]) refuse('UNKNOWN_COMMAND', `no command ${command}`, { alternatives: nearest(command) });
    if (command !== 'batch' && !project) refuse('BAD_SHAPE', `${command} needs a project`, { alternatives: projectFolders().map(({ id }) => `bt ${command} ${id}`) });
    if (command === 'guide' && !projectFolders().some(({ id }) => id === project)) refuse('UNKNOWN_SECTION', `no section or project ${project}`, { alternatives: [...guideSections(), ...projectFolders().map(({ id }) => id)] });
    if (command !== 'batch' && command !== 'import' && command !== 'apply' && command !== 'seed') folderOf(project);
    const body = await guarded(request, () => run(request, project, hooks)), rev = isObject(body.data) ? body.data['rev'] ?? body.data['revision'] : undefined;
    const root = projects.length === 1 ? projectFolders().find(({ id }) => id === project)?.folder : undefined;
    envelope = { ok: body.ok, ...frame, ...(root ? { root } : {}), ...(typeof rev === 'number' ? { revision: rev } : {}), ...(body.data === undefined ? {} : { data: body.data }), problems: body.problems ?? [], ...(command === 'guide' ? { files: [GUIDE_FILE] } : {}) };
  } catch (error) {
    envelope = error instanceof Refused ? { ok: false, ...frame, problems: error.problems.map(problem => problemOf(problem, op)) } : { ...failure(op, 'FAILED', errorText(error)), ...frame };
  }
  return render(envelope, { ...(full ? { full } : {}), out: command === 'look' ? undefined : out });
}

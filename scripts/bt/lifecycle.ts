import { type ChildProcess, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile } from '../../server/joins/util.ts';
import { matrixFileOf, registryRow } from '../../server/joins/project.ts';
import { refuse } from '../../server/joins/model.ts';
import { folderFile, projectFolders } from '../../server/project_files.ts';
import { copyObject, dumps, type JsonObject, parseBytes } from '../../server/storage_json.ts';
import { prepareMatrixDoc } from '../../server/studio_file_transaction.ts';
import { pluginsRoots } from '../../server/plugins.ts';
import { stateLayout } from '../../server/studio_local_state.ts';
import { reconcileMatrixWithManifest } from '../../server/studio_matrix_seed.ts';
import { folderOf, guideFile } from './files.ts';
import { digest, engineStamp, ROOT, stampsOf } from './stamp.ts';
import type { Json } from './surface.ts';

const TAIL = 6000;
interface Run extends Json { ok: boolean; seconds: number; output: string }
const running = new Set<ChildProcess>();
export const killScripts = (): void => { for (const child of running) child.kill('SIGKILL'); };
export function runScript(args: readonly string[]): Promise<Run> {
  const started = performance.now();
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    running.add(child);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text: string) => { output += text; });
    child.once('error', reject);
    child.once('close', code => { running.delete(child); resolve({ ok: code === 0, seconds: Math.round((performance.now() - started) / 100) / 10, output: output.length > TAIL ? `… ${output.slice(-TAIL)}` : output }); });
  });
}

const flags = (fields: Json, names: readonly string[]): string[] => names.flatMap(name => {
  const value = fields[name.replace(/-(\w)/g, (_all, letter: string) => letter.toUpperCase())];
  return value === undefined || value === false ? [] : value === true ? [`--${name}`] : (Array.isArray(value) ? value : [value]).flatMap(one => [`--${name}`, String(one)]);
});

const asRead = (run: Run): Json => { try { return { ...run, output: JSON.parse(run.output) as unknown }; } catch { return run; } };
export const importProject = async (project: string, fields: Json): Promise<Json> => asRead(await runScript(['scripts/import_project.ts', project, ...flags(fields, ['project-dir']), '--json']));
export async function applyImport(project: string, fields: Json): Promise<Json> {
  const facts = flags(fields, ['fastener', 'press-in', 'neither']);
  if (!facts.length && fields['promote'] !== true) refuse('BAD_SHAPE', 'apply takes --promote, or --fastener, --press-in or --neither with a part name');
  const promoted = fields['promote'] === true ? asRead(await runScript(['scripts/import_project.ts', project, ...flags(fields, ['project-dir', 'promote']), '--json'])) : null;
  const named = facts.length && promoted?.['ok'] !== false ? asRead(await runScript(['scripts/part_facts.ts', project, ...facts])) : null;
  return { ok: promoted?.['ok'] !== false && named?.['ok'] !== false, ...(promoted ? { promoted } : {}), ...(named ? { facts: named } : {}) };
}

export async function sync(project: string, write: boolean): Promise<Json> {
  const file = matrixFileOf(registryRow(project)), manifest = path.join(folderOf(project), folderFile('manifest') as string);
  let matrix = 'none';
  if (fs.existsSync(file) && fs.existsSync(manifest)) {
    const old = parseBytes(fs.readFileSync(file)) as JsonObject, made = reconcileMatrixWithManifest(old, parseBytes(fs.readFileSync(manifest)));
    const text = (doc: object): string => { const { _rev: _revision, ...rest } = copyObject(doc) as JsonObject; return dumps(rest); };
    matrix = text(made) === text(old) ? 'current' : write ? 'written' : 'changes';
    if (matrix === 'written') atomicWriteFile(file, dumps(prepareMatrixDoc(made, old), { indent: 2, ensureAscii: false }) + '\n', { sync: true });
  }
  const derived = await runScript(['pipeline/refresh_derived_data.ts', '--dataset', project, ...(write ? ['--apply'] : [])]);
  return { ok: derived.ok, matrix, derived, ...(write ? {} : { note: '--write stores it' }) };
}

interface Check { needs: string | null; args: () => string[][]; kept?: true }
const together = (runs: readonly Run[]): Run => ({ ok: runs.every(({ ok }) => ok), seconds: Math.round(runs.reduce((sum, { seconds }) => sum + seconds, 0) * 10) / 10, output: (runs.some(({ ok }) => !ok) ? runs.filter(({ ok }) => !ok) : runs).map(({ output }) => output).join('\n').slice(-TAIL) });
export async function verify(project: string, fields: Json, onProgress: (text: string) => void): Promise<Json> {
  const folder = folderOf(project), roots = projectFolders().flatMap(({ folder: own }) => ['--projects', own]), bundle = fields['bundle'] as string | undefined, record = fields['against'] as string | undefined;
  const pinsFile = path.join(folder, 'checks', 'pinned-guides.json'), anchors = fs.existsSync(pinsFile) ? Object.keys((JSON.parse(fs.readFileSync(pinsFile, 'utf8')) as { anchors?: Json }).anchors ?? {}) : null;
  const scratch = path.join(stateLayout(ROOT).root, 'verify', project);
  const checks: Record<string, Check> = {
    sequence: { needs: fs.existsSync(guideFile(project)) ? null : 'no guide file', args: () => [['scripts/validate_sequence_doc.ts', guideFile(project)]], kept: true },
    dataset: { needs: null, args: () => [['pipeline/check_dataset_conformance.ts', project]], kept: true },
    pins: { needs: anchors?.length ? null : anchors ? 'its pins file names no guide' : 'no pinned guides', args: () => (anchors ?? []).map(anchor => ['scripts/pinned_guides.ts', 'check', ...roots, '--only', anchor]) },
    cameras: { needs: fs.existsSync(path.join(folder, 'checks', 'played-cameras.json')) ? null : 'no pinned cameras', args: () => [['scripts/played_cameras.ts', 'check', '--only', project, ...roots]], kept: true },
    playback: { needs: bundle && record ? null : 'needs --bundle and --against', args: () => [['scripts/compare-playback.ts', 'compare', String(record), path.join(scratch, 'playback')]] },
    journey: { needs: bundle ? null : 'needs --bundle', args: () => [['scripts/check-builder-journey.ts', '--bundle', String(bundle), '--project', project, '--report', path.join(scratch, 'journey', 'report.json'), '--artifacts', path.join(scratch, 'journey')]] },
  };
  const asked = fields['only'] === undefined ? Object.keys(checks) : String(fields['only']).split(','), unknown = asked.filter(name => !(name in checks));
  if (unknown.length) refuse('BAD_SHAPE', `no check ${unknown.join(', ')}`, { alternatives: Object.keys(checks) });
  const state = path.join(scratch, 'passed.json'), stamp = digest([['engine', engineStamp(pluginsRoots())], ...projectFolders().flatMap(({ folder: own }) => [...stampsOf(own)])]);
  const passed = fs.existsSync(state) ? JSON.parse(fs.readFileSync(state, 'utf8')) as Record<string, string> : {}, results: Record<string, Json> = {};
  const run = async (name: string): Promise<void> => {
    const check = checks[name] as Check;
    if (check.needs) { results[name] = fields['only'] === undefined ? { skipped: check.needs } : { ok: false, output: check.needs }; return; }
    if (fields['changed'] === true && check.kept && passed[name] === stamp) { results[name] = { ok: true, unchanged: true }; return; }
    if (name === 'playback') {
      fs.rmSync(path.join(scratch, 'playback'), { recursive: true, force: true });
      const recorded = await runScript(['scripts/compare-playback.ts', 'record', String(bundle), path.join(scratch, 'playback'), '--only', project]);
      if (!recorded.ok) { results[name] = recorded; return; }
    }
    const runs: Run[] = [];
    for (const args of check.args()) runs.push(await runScript(args));
    const result = results[name] = together(runs);
    onProgress(`${name}: ${result.ok ? 'passed' : 'failed'}, ${result.seconds} s`);
    if (result.ok) { passed[name] = stamp; result.output = result.output.slice(-400); } else delete passed[name];
  };
  await Promise.all(asked.filter(name => name === 'sequence' || name === 'dataset').map(run));
  for (const name of asked) if (!results[name]) await run(name);
  fs.mkdirSync(scratch, { recursive: true });
  atomicWriteFile(state, JSON.stringify(passed));
  return { ok: Object.values(results).every(result => result['ok'] !== false), checks: Object.fromEntries(asked.map(name => [name, results[name]])) };
}

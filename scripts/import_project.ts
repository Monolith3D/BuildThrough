#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as builderImport from '../server/studio_import.ts';
import { affectedJoins, importChanges, reachingParts, type AffectedJoin, type ImportChanges } from '../server/import_report.ts';
import { partFactsLines } from '../server/part_facts.ts';
import * as dsreg from '../pipeline/dataset_registry.ts';
import { errorText } from '../server/errors.ts';
import { resolvePath } from '../server/files.ts';
import { PROJECTS_ENV, PROJECT_DOCUMENT, folderFile, folderName, projectFolders, projectsRoots, takeProjectsOption } from '../server/project_files.ts';
import { stateLayout } from '../server/studio_local_state.ts';
import { withProjectsEnv } from './script_utils.ts';

type Dict = Record<string, unknown>;
const ROOT = path.resolve(import.meta.dirname, '..');
const readJson = (file: string): unknown => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
const partsCount = (n: number): string => `${n} part${n === 1 ? '' : 's'}`;

function liveManifestPath(dataset: string, projectDir: string | null): string | null {
  if (projectDir !== null) {
    const t = path.join(projectDir, folderFile('manifest') as string);
    return fs.existsSync(t) ? t : null;
  }
  const registry = dsreg.loadRegistry();
  return dataset in (registry.datasets as Dict) ? dsreg.paths(dataset, registry).manifest : null;
}

function resolveExternalProjectDir(dataset: string, explicitDir: string | null): { dir: string | null; missing: boolean } {
  if (explicitDir !== null) return { dir: resolvePath(explicitDir), missing: false };
  if (!projectsRoots().length) return { dir: null, missing: false };
  const match = projectFolders().find(p => p.id === dataset);
  return match ? { dir: match.folder, missing: false } : { dir: null, missing: true };
}

/** The joins an import reaches. A guide may draw parts of other projects, so the ones given with --projects stay beside it. */
function joinsForProject(dataset: string, reaching: readonly string[], projectDir: string | null): Promise<AffectedJoin[] | null> {
  if (projectDir === null) return Promise.resolve(affectedJoins(dataset, reaching, ROOT));
  if (!fs.existsSync(path.join(projectDir, PROJECT_DOCUMENT))) return Promise.resolve(null);
  const others = projectFolders().filter(p => p.id !== dataset).map(p => p.folder);
  return Promise.resolve(withProjectsEnv(() => affectedJoins(dataset, reaching, ROOT), [projectDir, ...others]));
}

function candidateManifest(job: Dict): string | null {
  if (!job.work_dir || !((job.stages ?? []) as Dict[]).some(s => s.stage === 'build' && s.ok)) return null;
  const target = path.join(builderImport.storedPath(String(job.work_dir)), 'manifest.json');
  return fs.existsSync(target) ? target : null;
}

interface Renames {
  containerRenames: { from: string; to: string; kept: number }[];
  ambiguousContainerRenames: { from: string[]; to: string[]; parts: { path: string; candidates: string[] }[] }[];
  renameCandidates: { path: string; newOccId: string; candidates: { occId: string; oldPath: string; oldComp: string; comp: string; tier: string; evidence: string }[] }[];
  confirmedRenames: { path: string; occId: string }[];
  unappliedConfirmations: { path: string; occId: string; reason: string }[];
  releasedOccurrences: { occId: string; path: string }[];
  unappliedReleases: { occId: string; reason: string }[];
}

function renamesOf(candidate: string): Renames {
  const r = readJson(path.join(path.dirname(candidate), 'identity_report.json')) as Partial<Renames> | null;
  return {
    containerRenames: r?.containerRenames ?? [], ambiguousContainerRenames: r?.ambiguousContainerRenames ?? [], renameCandidates: r?.renameCandidates ?? [],
    confirmedRenames: r?.confirmedRenames ?? [], unappliedConfirmations: r?.unappliedConfirmations ?? [], releasedOccurrences: r?.releasedOccurrences ?? [], unappliedReleases: r?.unappliedReleases ?? [],
  };
}

function lines(dataset: string, job: Dict, changes: ImportChanges | null, joins: AffectedJoin[] | null, promoted: Dict | null, meshSourceChanged: boolean, renames: Renames | null): string[] {
  const out = [`import ${String(job.job_id)} of ${dataset}: ${String(job.state)}${job.gates_green ? ', every gate green' : ''}`];
  for (const s of (job.stages ?? []) as Dict[]) out.push(`  ${String(s.stage)}: ${s.ok ? 'ok' : 'FAILED'}${s.summary ? `  ${String(s.summary).split('\n')[0]}` : ''}`);
  if (job.error) out.push(`  error: ${String(job.error)}`);
  if (!changes) return out;
  const list = (label: string, ids: string[]): void => {
    out.push(`${label}: ${ids.length}`, ...ids.slice(0, 20).map(id => `  ${changes.names[id] ?? ''} (${id})`));
    if (ids.length > 20) out.push(`  and ${ids.length - 20} more`);
  };
  if (!job.gates_green) out.push('what the built candidate would change (a gate failed, so it cannot be installed):');
  out.push(`kept: ${changes.kept}`);
  list('moved', changes.moved);
  if (meshSourceChanged && changes.allMeshesDiffer) out.push(`new geometry: every kept part's mesh differs (${changes.geometry.length}): the first STEP import of a project captured another way, not a CAD change`);
  else list('new geometry', changes.geometry);
  list('added (not yet in any join)', changes.added);
  list('removed', changes.removed);
  if (renames) {
    out.push(`renamed containers: ${renames.containerRenames.length}`, ...renames.containerRenames.map(r => `  ${r.from} -> ${r.to}: ${partsCount(r.kept)} kept`));
    const refused = renames.ambiguousContainerRenames.reduce((sum, i) => sum + i.parts.length, 0);
    out.push(`ambiguous container renames, refused: ${renames.ambiguousContainerRenames.length} (${partsCount(refused)})`, ...renames.ambiguousContainerRenames.map(i => `  ${i.from.join(' | ')} -> ${i.to.join(' | ')}: ${i.parts.length} parts with more than one candidate`));
    out.push(`rename candidates without B-rep evidence, given new ids: ${renames.renameCandidates.length} (confirm in identity_confirmations.json)`);
    for (const item of renames.renameCandidates.slice(0, 20)) for (const c of item.candidates) out.push(`  ${c.oldComp} (${c.occId}) -> ${c.comp} at ${item.path}: ${c.evidence}`);
    if (renames.confirmedRenames.length || renames.unappliedConfirmations.length) out.push(`confirmed renames: ${renames.confirmedRenames.length} applied, ${renames.unappliedConfirmations.length} refused`);
    for (const item of renames.unappliedConfirmations) out.push(`  ${item.occId} -> ${item.path}: ${item.reason}`);
    if (renames.releasedOccurrences.length) out.push(`released occurrences, given new ids: ${renames.releasedOccurrences.length}`);
    for (const item of renames.unappliedReleases) out.push(`  release of ${item.occId} refused: ${item.reason}`);
  }
  if (joins === null) out.push('joins reached: the project has no join graph');
  else out.push(`joins reached by moved, changed or removed parts: ${joins.length}`, ...joins.map(j => `  ${j.join}${j.title ? ` "${j.title}"` : ''} (${j.verb}, ${j.roles.join('/')}): ${partsCount(j.parts.length)}`));
  if (promoted) out.push(`promoted: ${String(promoted.record_id)}`, ...partFactsLines(dataset, promoted.partFacts as Parameters<typeof partFactsLines>[1]));
  else if (job.gates_green) out.push('not promoted: rerun with --promote to install it');
  return out;
}

export async function main(argv: string[], write: (text: string) => void = text => {
  process.stdout.write(text);
}): Promise<number> {
  return withProjectsEnv(async () => {
    let dataset: string;
    let projectDirArg: string | null;
    let promote: boolean;
    let json: boolean;
    try {
      const { values, positionals } = parseArgs({ args: takeProjectsOption(argv), options: { 'project-dir': { type: 'string' }, promote: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } }, allowPositionals: true });
      const dir = values['project-dir'];
      if (positionals.length !== 1 || (dir !== undefined && (!dir || dir.startsWith('--')))) throw new Error();
      [dataset] = positionals as [string];
      projectDirArg = dir ?? null;
      promote = values.promote;
      json = values.json;
    } catch {
      process.stderr.write('usage: node scripts/import_project.ts <project> [--project-dir <folder>] [--projects <folder>] [--promote] [--json]\n');
      return 2;
    }
    const resolved = resolveExternalProjectDir(dataset, projectDirArg);
    if (resolved.missing) {
      process.stderr.write(`project "${dataset}" not found under --projects or ${PROJECTS_ENV}: pass --project-dir <folder> to create a new external project folder\n`);
      return 2;
    }
    const projectDir = resolved.dir;
    const layout = stateLayout(ROOT);
    const intake = path.join(layout.intake, dataset);
    Object.assign(builderImport.importConfig, { INTAKE_ROOT: layout.intake, TRANSACTION_ROOT: layout.transactions, TRANSACTION_INDEX: path.join(layout.transactions, 'index.json') });
    if (!fs.existsSync(intake) || !fs.readdirSync(intake).some(n => /\.(step|stp)$/i.test(n))) {
      process.stderr.write(`no STEP export for ${dataset}: put it in ${intake}\n`);
      return 2;
    }
    if (!json) write(`intake: ${intake}\n`);
    const jobId = String(builderImport.runImport(dataset, projectDir !== null ? { projectDir } : null).job_id);
    await builderImport.runningJobs.get(jobId);
    const job = builderImport.importStatus(jobId);
    const candidate = candidateManifest(job);
    let changes: ImportChanges | null = null;
    let joins: AffectedJoin[] | null = null;
    let promoted: Dict | null = null;
    let meshSourceChanged = false;
    let renames: Renames | null = null;
    if (candidate !== null) {
      const livePath = liveManifestPath(dataset, projectDir);
      changes = importChanges(livePath !== null ? readJson(livePath) : null, readJson(candidate));
      renames = renamesOf(candidate);
      const cadSourcesPath = projectDir !== null ? path.join(projectDir, folderFile('cadSources') as string) : livePath !== null ? path.join(path.dirname(livePath), folderName('cadSources')) : null;
      meshSourceChanged = livePath !== null && cadSourcesPath !== null && !fs.existsSync(cadSourcesPath);
      joins = await joinsForProject(dataset, reachingParts(changes, meshSourceChanged), projectDir);
      if (promote && job.state === 'done' && job.gates_green) promoted = builderImport.promote(dataset, jobId, projectDir !== null ? { projectDir } : {});
    }
    write((json ? JSON.stringify({ job, changes, renames, joins, promoted }, null, 2) : lines(dataset, job, changes, joins, promoted, meshSourceChanged, renames).join('\n')) + '\n');
    return job.state === 'done' && job.gates_green && (!promote || promoted) ? 0 : 1;
  });
}

if (import.meta.main) main(process.argv.slice(2)).then(code => {
  process.exitCode = code;
}, (e: unknown) => {
  process.stderr.write(`${errorText(e)}\n`);
  process.exitCode = 1;
});

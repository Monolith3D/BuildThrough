#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import * as builderImport from '../server/studio_import.ts';
import { affectedJoins, importChanges, reachingParts } from '../server/import_report.ts';
import type { AffectedJoin, ImportChanges } from '../server/import_report.ts';
import * as dsreg from '../pipeline/dataset_registry.ts';
import { resolvePath } from '../server/files.ts';
import { PROJECTS_ENV, PROJECT_DOCUMENT, configureProjects, folderFile, folderName, projectFolders, projectsRoots, takeProjectsOption } from '../server/project_files.ts';
import { stateLayout } from '../server/studio_local_state.ts';

type Dict = Record<string, unknown>;

const ROOT = path.resolve(import.meta.dirname, '..');

function readJson(file: string): unknown {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
}

function liveManifestPath(dataset: string, projectDir: string | null): string | null {
  if (projectDir !== null) {
    const target = path.join(projectDir, folderFile('manifest') as string);
    return fs.existsSync(target) ? target : null;
  }
  const registry = dsreg.loadRegistry();
  return dataset in (registry.datasets as Dict) ? dsreg.paths(dataset, registry).manifest : null;
}

function liveManifest(dataset: string, projectDir: string | null): unknown {
  const target = liveManifestPath(dataset, projectDir);
  return target !== null ? readJson(target) : null;
}

function resolveExternalProjectDir(dataset: string, explicitDir: string | null): { dir: string | null; missing: boolean } {
  if (explicitDir !== null) return { dir: resolvePath(explicitDir), missing: false };
  if (!projectsRoots().length) return { dir: null, missing: false };
  const match = projectFolders().find(project => project.id === dataset);
  return match ? { dir: match.folder, missing: false } : { dir: null, missing: true };
}

async function joinsForProject(dataset: string, reaching: readonly string[], projectDir: string | null): Promise<AffectedJoin[] | null> {
  if (projectDir === null) return affectedJoins(dataset, reaching, ROOT);
  if (!fs.existsSync(path.join(projectDir, PROJECT_DOCUMENT))) return null;
  const saved = process.env[PROJECTS_ENV];
  configureProjects([projectDir]);
  try {
    return await affectedJoins(dataset, reaching, ROOT);
  } finally {
    if (saved === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = saved;
  }
}

function candidateManifest(job: Dict): string | null {
  if (!job.work_dir || !((job.stages ?? []) as Dict[]).some(stage => stage.stage === 'build' && stage.ok)) return null;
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
  const report = readJson(path.join(path.dirname(candidate), 'identity_report.json')) as Partial<Renames> | null;
  return {
    containerRenames: report?.containerRenames ?? [], ambiguousContainerRenames: report?.ambiguousContainerRenames ?? [],
    renameCandidates: report?.renameCandidates ?? [], confirmedRenames: report?.confirmedRenames ?? [], unappliedConfirmations: report?.unappliedConfirmations ?? [],
    releasedOccurrences: report?.releasedOccurrences ?? [], unappliedReleases: report?.unappliedReleases ?? [],
  };
}

function lines(dataset: string, job: Dict, changes: ImportChanges | null, joins: AffectedJoin[] | null, promoted: Dict | null, meshSourceChanged: boolean, renames: Renames | null): string[] {
  const out = [`import ${String(job.job_id)} of ${dataset}: ${String(job.state)}${job.gates_green ? ', every gate green' : ''}`];
  for (const stage of (job.stages ?? []) as Dict[]) out.push(`  ${String(stage.stage)}: ${stage.ok ? 'ok' : 'FAILED'}${stage.summary ? `  ${String(stage.summary).split('\n')[0]}` : ''}`);
  if (job.error) out.push(`  error: ${String(job.error)}`);
  if (!changes) return out;
  const name = (id: string): string => `${changes.names[id] ?? ''} (${id})`;
  const list = (label: string, ids: string[]): void => {
    out.push(`${label}: ${ids.length}`);
    for (const id of ids.slice(0, 20)) out.push(`  ${name(id)}`);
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
    out.push(`renamed containers: ${renames.containerRenames.length}`);
    for (const rename of renames.containerRenames) out.push(`  ${rename.from} -> ${rename.to}: ${rename.kept} part${rename.kept === 1 ? '' : 's'} kept`);
    const refused = renames.ambiguousContainerRenames.reduce((sum, item) => sum + item.parts.length, 0);
    out.push(`ambiguous container renames, refused: ${renames.ambiguousContainerRenames.length} (${refused} part${refused === 1 ? '' : 's'})`);
    for (const item of renames.ambiguousContainerRenames) out.push(`  ${item.from.join(' | ')} -> ${item.to.join(' | ')}: ${item.parts.length} parts with more than one candidate`);
    out.push(`rename candidates without B-rep evidence, given new ids: ${renames.renameCandidates.length} (confirm in identity_confirmations.json)`);
    for (const item of renames.renameCandidates.slice(0, 20)) for (const candidate of item.candidates) out.push(`  ${candidate.oldComp} (${candidate.occId}) -> ${candidate.comp} at ${item.path}: ${candidate.evidence}`);
    if (renames.confirmedRenames.length || renames.unappliedConfirmations.length) out.push(`confirmed renames: ${renames.confirmedRenames.length} applied, ${renames.unappliedConfirmations.length} refused`);
    for (const item of renames.unappliedConfirmations) out.push(`  ${item.occId} -> ${item.path}: ${item.reason}`);
    if (renames.releasedOccurrences.length) out.push(`released occurrences, given new ids: ${renames.releasedOccurrences.length}`);
    for (const item of renames.unappliedReleases) out.push(`  release of ${item.occId} refused: ${item.reason}`);
  }
  if (joins === null) out.push('joins reached: the project has no join graph');
  else {
    out.push(`joins reached by moved, changed or removed parts: ${joins.length}`);
    for (const join of joins) out.push(`  ${join.join}${join.title ? ` "${join.title}"` : ''} (${join.verb}, ${join.roles.join('/')}): ${join.parts.length} part${join.parts.length === 1 ? '' : 's'}`);
  }
  if (promoted) out.push(`promoted: ${String(promoted.record_id)}`);
  else if (job.gates_green) out.push('not promoted: rerun with --promote to install it');
  return out;
}

export async function main(argv: string[], write: (text: string) => void = text => { process.stdout.write(text); }): Promise<number> {
  const usage = 'usage: node scripts/import_project.ts <project> [--project-dir <folder>] [--projects <folder>] [--promote] [--json]\n';
  const savedProjectsEnv = process.env[PROJECTS_ENV];
  try {
    const rest = takeProjectsOption(argv);
    let dataset: string | undefined;
    let projectDirArg: string | null = null;
    let promote = false;
    let json = false;
    for (let index = 0; index < rest.length; index++) {
      const arg = rest[index] as string;
      if (arg === '--promote') promote = true;
      else if (arg === '--json') json = true;
      else if (arg === '--project-dir') {
        const value = rest[++index];
        if (!value || value.startsWith('--')) {
          process.stderr.write(usage);
          return 2;
        }
        projectDirArg = value;
      } else if (arg.startsWith('--project-dir=')) {
        const value = arg.slice('--project-dir='.length);
        if (!value || value.startsWith('--')) {
          process.stderr.write(usage);
          return 2;
        }
        projectDirArg = value;
      } else if (arg.startsWith('--')) {
        process.stderr.write(usage);
        return 2;
      } else if (!dataset) {
        dataset = arg;
      } else {
        process.stderr.write(usage);
        return 2;
      }
    }
    if (!dataset) {
      process.stderr.write(usage);
      return 2;
    }
    const resolved = resolveExternalProjectDir(dataset, projectDirArg);
    if (resolved.missing) {
      process.stderr.write(`project "${dataset}" not found under --projects or ${PROJECTS_ENV}: pass --project-dir <folder> to create a new external project folder\n`);
      return 2;
    }
    const projectDir = resolved.dir;
    const layout = stateLayout(ROOT);
    Object.assign(builderImport.importConfig, {
      INTAKE_ROOT: layout.intake, TRANSACTION_ROOT: layout.transactions, TRANSACTION_INDEX: path.join(layout.transactions, 'index.json'),
    });
    const intake = path.join(layout.intake, dataset);
    if (!fs.existsSync(intake) || !fs.readdirSync(intake).some(name => /\.(step|stp)$/i.test(name))) {
      process.stderr.write(`no STEP export for ${dataset}: put it in ${intake}\n`);
      return 2;
    }
    if (!json) write(`intake: ${intake}\n`);
    const started = builderImport.runImport(dataset, projectDir !== null ? { projectDir } : null);
    const jobId = String(started.job_id);
    await builderImport.runningJobs.get(jobId);
    const job = builderImport.importStatus(jobId);
    let changes: ImportChanges | null = null, joins: AffectedJoin[] | null = null, promoted: Dict | null = null, meshSourceChanged = false;
    let renames: Renames | null = null;
    const candidate = candidateManifest(job);
    if (candidate !== null) {
      const livePath = liveManifestPath(dataset, projectDir);
      changes = importChanges(liveManifest(dataset, projectDir), readJson(candidate));
      renames = renamesOf(candidate);
      const cadSourcesPath = projectDir !== null
        ? path.join(projectDir, folderFile('cadSources') as string)
        : livePath !== null ? path.join(path.dirname(livePath), folderName('cadSources')) : null;
      meshSourceChanged = livePath !== null && cadSourcesPath !== null && !fs.existsSync(cadSourcesPath);
      const reaching = reachingParts(changes, meshSourceChanged);
      joins = await joinsForProject(dataset, reaching, projectDir);
      if (promote && job.state === 'done' && job.gates_green) promoted = builderImport.promote(dataset, jobId, projectDir !== null ? { projectDir } : {});
    }
    if (json) write(JSON.stringify({ job, changes, renames, joins, promoted }, null, 2) + '\n');
    else write(lines(dataset, job, changes, joins, promoted, meshSourceChanged, renames).join('\n') + '\n');
    return job.state === 'done' && job.gates_green && (!promote || promoted) ? 0 : 1;
  } finally {
    if (savedProjectsEnv === undefined) delete process.env[PROJECTS_ENV];
    else process.env[PROJECTS_ENV] = savedProjectsEnv;
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}

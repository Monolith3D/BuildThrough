import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as packager from './package_builder_deploy.ts';
import { isLink, sha256File } from './builder_bundle_files.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { OperationError, errorText } from '../server/errors.ts';
import { isInside, resolvePath, samePath } from '../server/files.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { dumps } from '../server/storage_json.ts';
import { LEGACY_BRAND_OPTION_ERROR, hasLegacyBrandOption } from '../server/theme.ts';

type Dict = Record<string, unknown>;

export const REPORT_NAME = 'deploy-report.json';
const APPROVAL_OPTION = '--approve-commit';

export class DeployError extends OperationError {
  readonly report: Dict;
  constructor(message: string, report: Dict) {
    super(message);
    this.report = report;
  }
}

export interface Options {
  out: string;
  pushStaging?: string | null;
  dryRun?: boolean;
  approveCommit?: string | null;
  theme?: string | null;
}

export interface PackagerModule {
  packageBundle(outDir: string, datasets: string[] | null, options: packager.BuildOptions): Promise<Dict>;
  verify(outDir: string): Promise<Dict>;
}

function utcNow(): string {
  return new Date().toISOString().slice(0, 19) + 'Z';
}

function which(name: string): string | null {
  const directories = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const extensions = process.platform === 'win32' ? (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  for (const directory of directories) {
    for (const extension of extensions) {
      const candidate = path.join(directory, name + extension);
      try {
        if (fs.statSync(candidate).isFile()) return candidate;
      } catch {
      }
    }
  }
  return null;
}

function gitExecutable(): string {
  const found = which('git');
  if (found) return found;
  if (process.platform === 'win32' && process.env.ProgramFiles) {
    const candidate = path.join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe');
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new OperationError('Git executable not found');
}

function git(...args: string[]): string {
  const result = spawnSync(gitExecutable(), args, { cwd: packager.packagerConfig.ROOT, encoding: 'utf8' });
  if (result.status !== 0) {
    const detail = (result.stderr ?? '').trim() || (result.stdout ?? '').trim() || 'unknown Git error';
    throw new OperationError(`Git source inspection failed: ${detail}`);
  }
  return (result.stdout ?? '').trim();
}

function gitSourceState(): Dict {
  const root = resolvePath(git('rev-parse', '--show-toplevel'));
  const builderRoot = resolvePath(packager.packagerConfig.ROOT);
  if (!isInside(builderRoot, root)) throw new OperationError('Builder deployment must run from the Builder repository');
  const commit = git('rev-parse', 'HEAD');
  const branchResult = spawnSync(gitExecutable(), ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: packager.packagerConfig.ROOT, encoding: 'utf8' });
  const branch = branchResult.status === 0 ? (branchResult.stdout ?? '').trim() : 'detached';
  const status = git('status', '--porcelain', '--untracked-files=all', '--', '.');
  const entries = status.split('\n').filter(line => line.trim());
  return {
    schemaVersion: 1,
    artifact: 'monolith-builder-source',
    sourceCommit: commit,
    sourceBranch: branch,
    sourceTreeClean: !entries.length,
    sourceStatusEntries: entries.length,
  };
}

function bundleSourceProvenance(source: Dict): Dict {
  return {
    schemaVersion: 1,
    artifact: 'monolith-builder-source',
    sourceCommit: source.sourceCommit ?? null,
    sourceTreeClean: source.sourceTreeClean ?? null,
  };
}

function runFullChecks(): Dict {
  const args = ['scripts/check.ts', '--full'];
  const result = spawnSync(process.execPath, args, {
    cwd: packager.packagerConfig.ROOT, encoding: 'utf8', maxBuffer: 1 << 30,
    env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  if (output) process.stdout.write(output.trimEnd() + '\n');
  return { ok: result.status === 0, returnCode: result.status, command: 'node scripts/check.ts --full' };
}

function bundleStats(outDir: string): Dict {
  const rows = fs.existsSync(outDir) ? packager.manifest(outDir) : [];
  const total = rows.reduce((sum, row) => sum + row.size, 0);
  return { fileCount: rows.length, totalBytes: total, totalMiB: roundHalfEven(total / 1024 / 1024, 2) };
}

function copyTreeImpl(source: string, target: string): void {
  fs.mkdirSync(target);
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name), to = path.join(target, entry.name);
    if (entry.isDirectory()) deployHooks.copyTree(from, to);
    else deployHooks.copyFile(from, to);
  }
}

function copyFileImpl(source: string, target: string): void {
  fs.copyFileSync(source, target);
  const info = fs.statSync(source);
  fs.utimesSync(target, info.atime, info.mtime);
}

export const deployHooks = {
  copyTree: copyTreeImpl,
  copyFile: copyFileImpl,
  rename: (source: string, target: string): void => { fs.renameSync(source, target); },
  verifyBundle: (outDir: string, packagerModule: PackagerModule = packager): Promise<Dict> => verifyBundleImpl(outDir, packagerModule),
  retainGeometry: packager.retainGeometry,
  retainData: packager.retainData,
  retainRuntime: packager.retainRuntime,
};

async function verifyBundleImpl(outDir: string, packagerModule: PackagerModule): Promise<Dict> {
  const result = await packagerModule.verify(outDir);
  if (!Array.isArray(result.violations)) result.violations = [];
  return result;
}

export function verifyBundle(outDir: string, packagerModule: PackagerModule = packager): Promise<Dict> {
  return deployHooks.verifyBundle(outDir, packagerModule);
}

export function stagingInventory(root: string, preserveGit = false): Record<string, string> {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory() || isLink(root)) throw new OperationError(`release tree must be an ordinary directory: ${root}`);
  const rows: Record<string, string> = {};
  const walk = (directory: string): void => {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const directories: string[] = [];
    for (const entry of entries) {
      const target = path.join(directory, entry.name);
      if (entry.name === '.git') {
        if (preserveGit && directory === root) continue;
        throw new OperationError(`Git metadata forbidden in bundle: ${target}`);
      }
      if (isLink(target) || !isInside(resolvePath(target), resolvePath(root))) throw new OperationError(`release tree contains a filesystem link: ${target}`);
      const relative = path.relative(root, target).split(path.sep).join('/');
      const info = fs.statSync(target);
      if (info.isDirectory()) {
        rows[relative + '/'] = '';
        directories.push(target);
      } else if (info.isFile()) {
        rows[relative] = sha256File(target);
      } else {
        throw new OperationError(`unsupported release entry: ${target}`);
      }
    }
    for (const directory2 of directories) walk(directory2);
  };
  walk(root);
  return rows;
}

function sameInventory(a: Record<string, string>, b: Record<string, string>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key]);
}

type StagingResult = {
  dryRun: boolean; copiedFiles: number; removedTopLevelEntries: number; gitPreserved: boolean;
  retainedGeometry: packager.RetainedGeometry[];
  retainedData: ReturnType<typeof packager.dataRetentionPlan>;
  retainedRuntime: ReturnType<typeof packager.runtimeRetentionPlan>;
  candidateVerified?: true; stagingVerified?: true; stagedFiles?: number;
};

export async function copyBundleToStaging(outInput: string, stagingInput: string, options: { dryRun: boolean; expected?: Record<string, string> | null }): Promise<StagingResult> {
  if (isLink(outInput) || isLink(stagingInput)) throw new OperationError('bundle and staging roots must not be filesystem links');
  const outDir = resolvePath(outInput), stagingDir = resolvePath(stagingInput);
  if (samePath(outDir, stagingDir) || isInside(outDir, stagingDir) || isInside(stagingDir, outDir)) throw new OperationError('staging and bundle paths must be separate');
  const source = stagingInventory(outDir);
  if (options.expected && !sameInventory(source, options.expected)) throw new OperationError('verified bundle changed before staging');
  const existing = fs.existsSync(stagingDir) ? fs.readdirSync(stagingDir).filter(name => name !== '.git') : [];
  const result = {
    dryRun: options.dryRun, copiedFiles: Object.keys(source).filter(item => !item.endsWith('/')).length,
    removedTopLevelEntries: existing.length, gitPreserved: fs.existsSync(path.join(stagingDir, '.git')),
  };
  if (options.dryRun) {
    if (fs.existsSync(stagingDir)) stagingInventory(stagingDir, true);
    const retained = await packager.geometryRetentionPlan(outDir, stagingDir);
    return { ...result, retainedGeometry: retained, retainedData: packager.dataRetentionPlan(outDir, stagingDir), retainedRuntime: packager.runtimeRetentionPlan(outDir, stagingDir) };
  }
  const lock = path.join(path.dirname(stagingDir), `.${path.basename(stagingDir)}.deploy.lock`);
  let handle: number;
  try {
    handle = fs.openSync(lock, 'wx');
  } catch (error) {
    if ((error as { code?: string }).code === 'EEXIST') throw new OperationError(`release staging is locked, inspect before retrying: ${lock}`);
    throw error;
  }
  let workspace: string | null = null;
  let recoveryRequired = false;
  try {
    try {
      fs.writeSync(handle, dumps({ pid: process.pid, staging: stagingDir, startedAt: utcNow() }));
    } finally {
      fs.closeSync(handle);
    }
    if (!fs.existsSync(path.join(stagingDir, '.git'))) throw new OperationError('push-staging path must contain .git');
    const before = stagingInventory(stagingDir, true);
    workspace = fs.mkdtempSync(path.join(path.dirname(stagingDir), `.${path.basename(stagingDir)}.stage-`));
    const candidate = path.join(workspace, 'candidate'), previous = path.join(workspace, 'previous');
    deployHooks.copyTree(outDir, candidate);
    if (!sameInventory(stagingInventory(candidate), source) || !sameInventory(stagingInventory(outDir), source)) {
      throw new OperationError('bundle changed or copied bytes differ, staging was not changed');
    }
    const retained = await packager.geometryRetentionPlan(candidate, stagingDir);
    const retainedData = packager.dataRetentionPlan(candidate, stagingDir);
    const retainedRuntime = packager.runtimeRetentionPlan(candidate, stagingDir);
    if (retained.length) deployHooks.retainGeometry(candidate, stagingDir, retained);
    if (retainedData.length) deployHooks.retainData(candidate, stagingDir, retainedData);
    if (retainedRuntime.length) deployHooks.retainRuntime(candidate, stagingDir, retainedRuntime);
    let composed: Record<string, string>;
    if (retained.length || retainedData.length || retainedRuntime.length) {
      composed = stagingInventory(candidate);
      const verified = await verifyBundle(candidate);
      if (!verified.ok || !sameInventory(stagingInventory(candidate), composed)) {
        throw new OperationError(`retained asset candidate failed verification: ${JSON.stringify(verified.violations ?? null)}`);
      }
    } else {
      composed = source;
    }
    if (!sameInventory(stagingInventory(outDir), source)) throw new OperationError('bundle changed while preparing retained geometry');
    if (!sameInventory(stagingInventory(stagingDir, true), before)) throw new OperationError('staging changed while preparing the candidate, no replacement performed');
    try {
      deployHooks.rename(stagingDir, previous);
      deployHooks.rename(path.join(previous, '.git'), path.join(candidate, '.git'));
      deployHooks.rename(candidate, stagingDir);
      if (!sameInventory(stagingInventory(stagingDir, true), composed)) throw new OperationError('published staging bytes differ from the verified candidate');
    } catch (publishError) {
      try {
        if (fs.existsSync(previous)) {
          if (fs.existsSync(stagingDir)) deployHooks.rename(stagingDir, candidate);
          if (fs.existsSync(path.join(candidate, '.git'))) deployHooks.rename(path.join(candidate, '.git'), path.join(previous, '.git'));
          deployHooks.rename(previous, stagingDir);
        }
      } catch (restoreError) {
        recoveryRequired = true;
        throw new OperationError(`staging restore failed, preserve ${workspace} and ${lock}: ${errorText(restoreError)}`);
      }
      throw publishError;
    }
    return {
      ...result, candidateVerified: true, stagingVerified: true,
      retainedGeometry: retained, retainedData, retainedRuntime,
      stagedFiles: Object.keys(composed).filter(item => !item.endsWith('/')).length,
    };
  } finally {
    if (!recoveryRequired) {
      if (workspace !== null) {
        try {
          fs.rmSync(workspace, { recursive: true });
        } catch (error) {
          process.emitWarning(`release staging backup retained at ${workspace}: ${errorText(error)}`, 'RuntimeWarning');
        }
      }
      fs.unlinkSync(lock);
    }
  }
}

export function reportPath(outDir: string): string {
  const resolved = resolvePath(outDir);
  return path.join(path.dirname(resolved), `${path.basename(resolved)}.${REPORT_NAME}`);
}

function writeReport(outDir: string, report: Dict): void {
  const target = reportPath(outDir);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, dumps(report, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
}

interface DeployReport extends Dict {
  stages: Dict[];
  violations: unknown[];
}

interface DeployDependencies {
  packagerModule?: PackagerModule;
  sourceStateProvider?: () => Dict;
  checksRunner?: () => Dict;
}

export async function runDeploy(options: Options, dependencies: DeployDependencies = {}): Promise<DeployReport> {
  const packagerModule = dependencies.packagerModule ?? packager;
  const sourceStateProvider = dependencies.sourceStateProvider ?? gitSourceState;
  const checksRunner = dependencies.checksRunner ?? runFullChecks;
  const outDir = resolvePath(options.out);
  const report: DeployReport = { schema: 'monolith-builder-deploy-report-v2', generatedAt: utcNow(), ok: false, stages: [], violations: [] };
  let source: Dict;
  try {
    source = sourceStateProvider();
  } catch (error) {
    report.violations = [errorText(error)];
    report.failedStage = 'SOURCE';
    throw new DeployError(errorText(error), report);
  }
  report.source = source;
  report.stages.push({ stage: 'SOURCE', status: source.sourceTreeClean ? 'clean' : 'dirty', commit: source.sourceCommit ?? null });
  if (options.pushStaging && !source.sourceTreeClean) {
    const message = 'release staging requires a clean committed Builder checkout';
    report.violations = [message];
    report.failedStage = 'SOURCE';
    throw new DeployError(message, report);
  }
  const commit = source.sourceCommit;
  if (options.pushStaging && !options.dryRun && options.approveCommit !== commit) {
    const message = `release staging requires ${APPROVAL_OPTION} ${String(commit)}`;
    report.violations = [message];
    report.failedStage = 'APPROVAL';
    throw new DeployError(message, report);
  }
  const packaged = await packagerModule.packageBundle(outDir, null, { sourceProvenance: bundleSourceProvenance(source), theme: options.theme ?? null });
  report.stages.push({ stage: 'PACKAGE', status: 'run', fileCount: packaged.file_count ?? 0 });
  if (!packaged.ok) {
    report.violations = (packaged.violations && (packaged.violations as unknown[]).length) ? packaged.violations as unknown[] : ['package failed'];
    report.failedStage = 'PACKAGE';
    throw new DeployError(String(report.violations[0]), report);
  }
  const verifiedBytes = options.pushStaging ? stagingInventory(outDir) : null;
  const verified = await verifyBundle(outDir, packagerModule);
  report.stages.push({ stage: 'VERIFY', status: 'run', violations: (verified.violations as unknown[]).length });
  if (!verified.ok) {
    report.violations = verified.violations as unknown[];
    report.failedStage = 'VERIFY';
    throw new DeployError(String(report.violations[0]), report);
  }
  if (options.pushStaging) {
    const checked = checksRunner();
    const checkStage: Dict = { stage: 'CHECK', status: 'run', ...checked };
    report.stages.push(checkStage);
    if (!checked.ok) {
      const message = 'full Builder checks failed; staging was not changed';
      report.violations = [message];
      report.failedStage = 'CHECK';
      throw new DeployError(message, report);
    }
    const afterChecks = sourceStateProvider();
    if (!afterChecks.sourceTreeClean || afterChecks.sourceCommit !== source.sourceCommit) {
      const message = 'Builder source changed during verification; staging was not changed';
      report.violations = [message];
      report.failedStage = 'CHECK';
      throw new DeployError(message, report);
    }
    checkStage.sourceReverified = true;
    let staged: StagingResult;
    try {
      staged = await copyBundleToStaging(outDir, options.pushStaging, { dryRun: options.dryRun ?? false, expected: verifiedBytes });
    } catch (error) {
      if (!(error instanceof Error) || error instanceof DeployError) throw error;
      report.violations = [errorText(error)];
      report.failedStage = 'STAGE';
      throw new DeployError(errorText(error), report);
    }
    report.stages.push({ stage: 'STAGE', status: options.dryRun ? 'dry-run' : 'run', ...staged });
  }
  report.ok = true;
  report.bundle = bundleStats(outDir);
  writeReport(outDir, report);
  return report;
}

export async function main(argv: string[], dependencies: DeployDependencies = {}): Promise<number> {
  const parser = new CliParser('deploy_builder.ts', 'Deploy the static Builder bundle.');
  parser.option('--out', { required: true });
  parser.option('--push-staging');
  parser.option('--dry-run', { action: 'store_true' });
  parser.option(APPROVAL_OPTION, { help: 'exact source commit approved for a real local staging update' });
  parser.option('--theme', { help: 'the theme themes/<name>/ or folder path the site wears; without it the site is neutral' });
  if (hasLegacyBrandOption(argv)) {
    process.stderr.write(`${parser.usage()}\ndeploy_builder.ts: error: ${LEGACY_BRAND_OPTION_ERROR}\n`);
    return 2;
  }
  const args = parser.parse(argv);
  if (args.approve_commit && !args.push_staging) {
    process.stderr.write(`${parser.usage()}\ndeploy_builder.ts: error: ${APPROVAL_OPTION} requires --push-staging\n`);
    return 2;
  }
  const options: Options = {
    out: args.out as string,
    pushStaging: (args.push_staging as string | null) ?? null,
    dryRun: Boolean(args.dry_run),
    approveCommit: (args.approve_commit as string | null) ?? null,
    theme: (args.theme as string | null) ?? null,
  };
  let report: Dict;
  try {
    report = await runDeploy(options, dependencies);
  } catch (error) {
    if (!(error instanceof DeployError)) throw error;
    writeReport(resolvePath(options.out), error.report);
    process.stdout.write('DEPLOY FAIL: ' + error.message + '\n');
    return 1;
  }
  process.stdout.write('DEPLOY OK\n');
  process.stdout.write(dumps(report.bundle, { indent: 2 }) + '\n');
  return 0;
}

runCli(import.meta.url, main);

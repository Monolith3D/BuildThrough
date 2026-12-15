import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import * as packager from './package_builder_deploy.ts';
import { isLink, posixRelative, sha256File } from './builder_bundle_files.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { OperationError, errorText } from '../server/errors.ts';
import { copyWithTimes, isInside, resolvePath, samePath, which } from '../server/files.ts';
import { roundHalfEven } from '../server/rounding.ts';
import { dumps } from '../server/storage_json.ts';
import { LEGACY_BRAND_OPTION_ERROR, hasLegacyBrandOption } from '../server/theme.ts';
import { PLUGINS_ENV, configurePlugins } from '../server/plugins.ts';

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
  plugins?: readonly string[] | null
}
export interface PackagerModule {
  packageBundle(outDir: string, datasets: string[] | null, options: packager.BuildOptions): Promise<Dict>;
  verify(outDir: string): Promise<Dict>
}
interface DeployReport extends Dict { stages: Dict[]; violations: unknown[] }
interface DeployDependencies {
  packagerModule?: PackagerModule;
  sourceStateProvider?: () => Dict;
  checksRunner?: () => Dict
}
type StagingResult = {
  dryRun: boolean; copiedFiles: number; removedTopLevelEntries: number; gitPreserved: boolean;
  retainedGeometry: packager.RetainedGeometry[]; retainedData: ReturnType<typeof packager.dataRetentionPlan>; retainedRuntime: ReturnType<typeof packager.runtimeRetentionPlan>;
  candidateVerified?: true; stagingVerified?: true; stagedFiles?: number;
};

const utcNow = (): string => new Date().toISOString().slice(0, 19) + 'Z';
const fileCount = (inv: Record<string, string>): number => Object.keys(inv).filter(k => !k.endsWith('/')).length;
const sameInventory = (a: Record<string, string>, b: Record<string, string>): boolean => {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b, k) && a[k] === b[k]);
};

function gitExecutable(): string {
  const found = which('git');
  if (found) return found;
  const win = process.platform === 'win32' && process.env.ProgramFiles ? path.join(process.env.ProgramFiles, 'Git', 'cmd', 'git.exe') : '';
  if (win && fs.existsSync(win)) return win;
  throw new OperationError('Git executable not found');
}

function git(...args: string[]): string {
  const res = spawnSync(gitExecutable(), args, { cwd: packager.packagerConfig.ROOT, encoding: 'utf8' });
  if (res.status !== 0) throw new OperationError(`Git source inspection failed: ${(res.stderr ?? '').trim() || (res.stdout ?? '').trim() || 'unknown Git error'}`);
  return (res.stdout ?? '').trim();
}

function gitSourceState(): Dict {
  if (!isInside(resolvePath(packager.packagerConfig.ROOT), resolvePath(git('rev-parse', '--show-toplevel')))) throw new OperationError('Builder deployment must run from the Builder repository');
  const commit = git('rev-parse', 'HEAD');
  const branch = spawnSync(gitExecutable(), ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: packager.packagerConfig.ROOT, encoding: 'utf8' });
  const entries = git('status', '--porcelain', '--untracked-files=all', '--', '.').split('\n').filter(l => l.trim());
  return { schemaVersion: 1, artifact: 'monolith-builder-source', sourceCommit: commit, sourceBranch: branch.status === 0 ? (branch.stdout ?? '').trim() : 'detached', sourceTreeClean: !entries.length, sourceStatusEntries: entries.length };
}

function runFullChecks(): Dict {
  const result = spawnSync(process.execPath, ['scripts/check.ts', '--full'], { cwd: packager.packagerConfig.ROOT, encoding: 'utf8', maxBuffer: 1 << 30, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  const output = (result.stdout ?? '') + (result.stderr ?? '');
  if (output) process.stdout.write(output.trimEnd() + '\n');
  return { ok: result.status === 0, returnCode: result.status, command: 'node scripts/check.ts --full' };
}

function bundleStats(outDir: string): Dict {
  const rows = fs.existsSync(outDir) ? packager.manifest(outDir) : [];
  const total = rows.reduce((s, r) => s + r.size, 0);
  return { fileCount: rows.length, totalBytes: total, totalMiB: roundHalfEven(total / 1024 / 1024, 2) };
}

function copyTreeImpl(source: string, target: string): void {
  fs.mkdirSync(target);
  for (const e of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, e.name), to = path.join(target, e.name);
    if (e.isDirectory()) deployHooks.copyTree(from, to); else deployHooks.copyFile(from, to);
  }
}

async function verifyBundleImpl(outDir: string, packagerModule: PackagerModule): Promise<Dict> {
  const result = await packagerModule.verify(outDir);
  if (!Array.isArray(result.violations)) result.violations = [];
  return result;
}

export const deployHooks = {
  copyTree: copyTreeImpl, copyFile: copyWithTimes,
  rename: (source: string, target: string): void => { fs.renameSync(source, target); },
  verifyBundle: (outDir: string, packagerModule: PackagerModule = packager): Promise<Dict> => verifyBundleImpl(outDir, packagerModule),
  retainGeometry: packager.retainGeometry, retainData: packager.retainData, retainRuntime: packager.retainRuntime,
};
export const verifyBundle = (outDir: string, packagerModule: PackagerModule = packager): Promise<Dict> => deployHooks.verifyBundle(outDir, packagerModule);

export function stagingInventory(root: string, preserveGit = false): Record<string, string> {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory() || isLink(root)) throw new OperationError(`release tree must be an ordinary directory: ${root}`);
  const rows: Record<string, string> = {}, resolvedRoot = resolvePath(root);
  const scan = (directory: string): void => {
    const dirs: string[] = [];
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.name === '.git') {
        if (preserveGit && directory === root) continue;
        throw new OperationError(`Git metadata forbidden in bundle: ${target}`);
      }
      if (isLink(target) || !isInside(resolvePath(target), resolvedRoot)) throw new OperationError(`release tree contains a filesystem link: ${target}`);
      const rel = posixRelative(target, root), info = fs.statSync(target);
      if (info.isDirectory()) {
        rows[rel + '/'] = '';
        dirs.push(target);
      }
      else if (info.isFile()) rows[rel] = sha256File(target);
      else throw new OperationError(`unsupported release entry: ${target}`);
    }
    for (const d of dirs) scan(d);
  };
  scan(root);
  return rows;
}

export async function copyBundleToStaging(outInput: string, stagingInput: string, options: { dryRun: boolean; expected?: Record<string, string> | null }): Promise<StagingResult> {
  if (isLink(outInput) || isLink(stagingInput)) throw new OperationError('bundle and staging roots must not be filesystem links');
  const outDir = resolvePath(outInput), stagingDir = resolvePath(stagingInput);
  if (samePath(outDir, stagingDir) || isInside(outDir, stagingDir) || isInside(stagingDir, outDir)) throw new OperationError('staging and bundle paths must be separate');
  const source = stagingInventory(outDir);
  if (options.expected && !sameInventory(source, options.expected)) throw new OperationError('verified bundle changed before staging');
  const existing = fs.existsSync(stagingDir) ? fs.readdirSync(stagingDir).filter(n => n !== '.git') : [];
  const result = { dryRun: options.dryRun, copiedFiles: fileCount(source), removedTopLevelEntries: existing.length, gitPreserved: fs.existsSync(path.join(stagingDir, '.git')) };
  if (options.dryRun) {
    if (fs.existsSync(stagingDir)) stagingInventory(stagingDir, true);
    return { ...result, retainedGeometry: await packager.geometryRetentionPlan(outDir, stagingDir), retainedData: packager.dataRetentionPlan(outDir, stagingDir), retainedRuntime: packager.runtimeRetentionPlan(outDir, stagingDir) };
  }
  const lock = path.join(path.dirname(stagingDir), `.${path.basename(stagingDir)}.deploy.lock`);
  let handle: number;
  try { handle = fs.openSync(lock, 'wx'); }
  catch (e) {
    if ((e as { code?: string }).code === 'EEXIST') throw new OperationError(`release staging is locked, inspect before retrying: ${lock}`);
    throw e;
  }
  let workspace: string | null = null, recoveryRequired = false;
  try {
    try {
      fs.writeSync(handle, dumps({ pid: process.pid, staging: stagingDir, startedAt: utcNow() }));
    } finally {
      fs.closeSync(handle);
    }
    if (!fs.existsSync(path.join(stagingDir, '.git'))) throw new OperationError('push-staging path must contain .git');
    const before = stagingInventory(stagingDir, true);
    workspace = fs.mkdtempSync(path.join(path.dirname(stagingDir), `.${path.basename(stagingDir)}.stage-`));
    const candidate = path.join(workspace, 'candidate');
    const previous = path.join(workspace, 'previous');
    deployHooks.copyTree(outDir, candidate);
    if (!sameInventory(stagingInventory(candidate), source) || !sameInventory(stagingInventory(outDir), source)) throw new OperationError('bundle changed or copied bytes differ, staging was not changed');
    const retained = await packager.geometryRetentionPlan(candidate, stagingDir);
    const retainedData = packager.dataRetentionPlan(candidate, stagingDir);
    const retainedRuntime = packager.runtimeRetentionPlan(candidate, stagingDir);
    if (retained.length) deployHooks.retainGeometry(candidate, stagingDir, retained);
    if (retainedData.length) deployHooks.retainData(candidate, stagingDir, retainedData);
    if (retainedRuntime.length) deployHooks.retainRuntime(candidate, stagingDir, retainedRuntime);
    let composed = source;
    if (retained.length || retainedData.length || retainedRuntime.length) {
      composed = stagingInventory(candidate);
      const verified = await verifyBundle(candidate);
      if (!verified.ok || !sameInventory(stagingInventory(candidate), composed)) throw new OperationError(`retained asset candidate failed verification: ${JSON.stringify(verified.violations ?? null)}`);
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
    return { ...result, candidateVerified: true, stagingVerified: true, retainedGeometry: retained, retainedData, retainedRuntime, stagedFiles: fileCount(composed) };
  } finally {
    if (!recoveryRequired) {
      if (workspace !== null) {
        try {
          fs.rmSync(workspace, { recursive: true });
        } catch (e) {
          process.emitWarning(`release staging backup retained at ${workspace}: ${errorText(e)}`, 'RuntimeWarning');
        }
      }
      fs.unlinkSync(lock);
    }
  }
}

const writeReport = (outDir: string, report: Dict): void => {
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, REPORT_NAME), dumps(report, { indent: 2, ensureAscii: false }) + '\n', 'utf8');
};

export async function runDeploy(options: Options, dependencies: DeployDependencies = {}): Promise<DeployReport> {
  const { packagerModule = packager, sourceStateProvider = gitSourceState, checksRunner = runFullChecks } = dependencies;
  const outDir = resolvePath(options.out);
  const report: DeployReport = { schema: 'monolith-builder-deploy-report-v2', generatedAt: utcNow(), ok: false, stages: [], violations: [] };
  function fail(stage: string, violations: unknown[]): never {
    report.violations = violations;
    report.failedStage = stage;
    throw new DeployError(String(violations[0]), report);
  }
  let source: Dict;
  try { source = sourceStateProvider(); } catch (e) { fail('SOURCE', [errorText(e)]); }
  report.source = source;
  report.stages.push({ stage: 'SOURCE', status: source.sourceTreeClean ? 'clean' : 'dirty', commit: source.sourceCommit ?? null });
  if (options.pushStaging && !source.sourceTreeClean) fail('SOURCE', ['release staging requires a clean committed Builder checkout']);
  if (options.pushStaging && !options.dryRun && options.approveCommit !== source.sourceCommit) fail('APPROVAL', [`release staging requires ${APPROVAL_OPTION} ${String(source.sourceCommit)}`]);
  const packaged = await packagerModule.packageBundle(outDir, null, {
    sourceProvenance: { schemaVersion: 1, artifact: 'monolith-builder-source', sourceCommit: source.sourceCommit ?? null, sourceTreeClean: source.sourceTreeClean ?? null },
    theme: options.theme ?? null,
    ...(options.plugins?.length ? { plugins: options.plugins } : {}),
  });
  report.stages.push({ stage: 'PACKAGE', status: 'run', fileCount: packaged.file_count ?? 0 });
  if (!packaged.ok) fail('PACKAGE', (packaged.violations && (packaged.violations as unknown[]).length) ? packaged.violations as unknown[] : ['package failed']);
  const verifiedBytes = options.pushStaging ? stagingInventory(outDir) : null;
  const verified = await verifyBundle(outDir, packagerModule);
  report.stages.push({ stage: 'VERIFY', status: 'run', violations: (verified.violations as unknown[]).length });
  if (!verified.ok) fail('VERIFY', verified.violations as unknown[]);
  if (options.pushStaging) {
    const checked = checksRunner();
    const checkStage: Dict = { stage: 'CHECK', status: 'run', ...checked };
    report.stages.push(checkStage);
    if (!checked.ok) fail('CHECK', ['full Builder checks failed; staging was not changed']);
    const afterChecks = sourceStateProvider();
    if (!afterChecks.sourceTreeClean || afterChecks.sourceCommit !== source.sourceCommit) fail('CHECK', ['Builder source changed during verification; staging was not changed']);
    checkStage.sourceReverified = true;
    let staged: StagingResult;
    try {
      staged = await copyBundleToStaging(outDir, options.pushStaging, { dryRun: options.dryRun ?? false, expected: verifiedBytes });
    }
    catch (e) {
      if (!(e instanceof Error) || e instanceof DeployError) throw e;
      fail('STAGE', [errorText(e)]);
    }
    report.stages.push({ stage: 'STAGE', status: options.dryRun ? 'dry-run' : 'run', ...staged });
  }
  report.ok = true;
  report.bundle = bundleStats(outDir);
  writeReport(outDir, report);
  return report;
}

export async function main(argv: string[], dependencies: DeployDependencies = {}): Promise<number> {
  const parser = new CliParser('deploy_builder.ts', 'Deploy the static Builder bundle.')
    .option('--out', { required: true }).option('--push-staging').option('--dry-run', { action: 'store_true' })
    .option(APPROVAL_OPTION, { help: 'exact source commit approved for a real local staging update' })
    .option('--theme', { help: 'the theme themes/<name>/ or folder path the site wears; without it the site is neutral' })
    .option('--plugins', { action: 'append', help: `a site plugin folder (repeatable, also ${PLUGINS_ENV})` });
  const usageErr = (msg: string): number => {
    process.stderr.write(`${parser.usage()}\ndeploy_builder.ts: error: ${msg}\n`);
    return 2;
  };
  if (hasLegacyBrandOption(argv)) return usageErr(LEGACY_BRAND_OPTION_ERROR);
  const args = parser.parse(argv);
  if (args.approve_commit && !args.push_staging) return usageErr(`${APPROVAL_OPTION} requires --push-staging`);
  const cliPlugins = (args.plugins as string[] | null)?.length ? args.plugins as string[] : null;
  if (cliPlugins) configurePlugins(cliPlugins);
  const options: Options = {
    out: args.out as string, pushStaging: (args.push_staging as string | null) ?? null, dryRun: Boolean(args.dry_run),
    approveCommit: (args.approve_commit as string | null) ?? null, theme: (args.theme as string | null) ?? null,
    ...(cliPlugins ? { plugins: cliPlugins } : {}),
  };
  try {
    const report = await runDeploy(options, dependencies);
    process.stdout.write(`DEPLOY OK\n${dumps(report.bundle, { indent: 2 })}\n`);
    return 0;
  } catch (e) {
    if (!(e instanceof DeployError)) throw e;
    writeReport(resolvePath(options.out), e.report);
    process.stdout.write(`DEPLOY FAIL: ${e.message}\n`);
    return 1;
  }
}

runCli(import.meta.url, main);

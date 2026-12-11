import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { FOUNDATION, globExpression, jsTestFiles, matches, moduleCandidates, projectFolderChanges, specifiersIn, withoutComments } from '../affected.ts';
import { BUILDER_FILES, DATA_DIR } from '../../server/project_files.ts';

export { FOUNDATION, globExpression, matches };

export const ROOT = path.resolve(import.meta.dirname, '..', '..');

export const PACKAGING = ['pipeline/**', `${DATA_DIR}**`, BUILDER_FILES.registry, 'scripts/*.ts'];

const ENGINE = /STUDIO_NATIVE_OCCT_PYTHON|JOINS_OCCT_PYTHON|SOLIDCRAFT_CLI|nativePython|engines\.support|joins\/solidcraft/;
const FULL_ONLY = /^(?:const \w+\s*=\s*\{|[ \t]*(?:test|it|describe|suite)\([^\n]*\{)[^\n]*\?\s*[^:\n]+\s*:\s*['"]full only/m;

export const WINDOWS_ONLY: Record<string, string> = {};

export interface Plan {
  mode: 'full' | 'selected';
  reason: string;
  changed: string[];
  selector: 'every test' | 'scripts/check.ts --affected';
  tests: string[];
  packaging: string | null;
  full: string[];
  windows: string[];
  garden: boolean;
}

export function testsMatching(root: string, files: string[], pattern: RegExp): string[] {
  return files.filter(file => pattern.test(fs.readFileSync(path.join(root, file), 'utf8')));
}

function git(root: string, args: string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, maxBuffer: 2 ** 28 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || '').trim()}`);
  return result.stdout;
}

export function changedFiles(root: string, base: string): string[] {
  const own = git(root, ['diff', '--name-only', '--relative', '--no-renames', '-z', `${base}...HEAD`]).split('\0').filter(Boolean);
  return [...new Set([...own, ...projectFolderChanges(root, [`${base}...HEAD`])])].sort();
}

interface AffectedDocument { full: string | null; javascript: Array<{ file: string; reason: string }> }

export function affectedSelection(root: string, base: string): AffectedDocument {
  const result = spawnSync(process.execPath, ['scripts/check.ts', '--affected', base, '--json'],
    { cwd: root, encoding: 'utf8', windowsHide: true, maxBuffer: 2 ** 28 });
  if (result.status !== 0) throw new Error(`scripts/check.ts --affected failed: ${(result.stderr || result.stdout).trim()}`);
  return JSON.parse(result.stdout) as AffectedDocument;
}

export interface PlanInput {
  event: string;
  base: string | null;
}

export function plan(input: PlanInput, root: string = ROOT, hooks: { changedFiles: typeof changedFiles; affectedSelection: typeof affectedSelection } = { changedFiles, affectedSelection }): Plan {
  const all = jsTestFiles(root);
  const fullOnly = testsMatching(root, all, FULL_ONLY);
  const linux = (files: string[]): string[] => files.filter(file => !(file in WINDOWS_ONLY));

  if (!['pull_request', 'merge_group'].includes(input.event) || !input.base) {
    const why = `a ${input.event} run checks everything`;
    const windows = all.filter(file => file in WINDOWS_ONLY || testsMatching(root, [file], ENGINE).length > 0);
    return { mode: 'full', reason: why, changed: [], selector: 'every test', tests: linux(all), packaging: why, full: fullOnly, windows, garden: false };
  }

  const changed = hooks.changedFiles(root, input.base);
  const first = (globs: string[]): string | undefined => changed.find(file => matches(file, globs));
  const reason = 'a pull request checks what its change needs';
  const foundation = first(FOUNDATION);
  if (foundation) {
    const why = `${foundation} decides how every check runs`;
    return { mode: 'selected', reason, changed, selector: 'every test', tests: linux(all), packaging: why, full: fullOnly, windows: [], garden: true };
  }

  const affected = hooks.affectedSelection(root, input.base);
  const tests = affected.full === null ? affected.javascript.map(test => test.file) : all;
  const selector: Plan['selector'] = affected.full === null ? 'scripts/check.ts --affected' : 'every test';
  const packaged = first(PACKAGING);
  const selectedFull = affected.full === null ? tests.find(file => fullOnly.includes(file)) : undefined;
  const fullCases = changed.find(file => fullOnly.includes(file)) ?? selectedFull;
  const packaging = affected.full ?? (packaged ? `${packaged} is packaged` : fullCases ? `${fullCases} has full-only cases` : null);
  return {
    mode: 'selected', reason, changed, selector,
    tests: linux(tests),
    packaging,
    full: packaging ? fullOnly : [],
    windows: [],
    garden: true,
  };
}

function needsBrowser(root: string, files: string[]): boolean {
  const pending = [...files];
  const seen = new Set<string>();
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const text = withoutComments(fs.readFileSync(path.join(root, file), 'utf8'));
    for (const specifier of specifiersIn(text)) {
      if (specifier === 'playwright' || specifier.startsWith('playwright/')) return true;
      const dependency = moduleCandidates(specifier, file).find(candidate => fs.existsSync(path.join(root, candidate)));
      if (dependency && /\.[cm]?[jt]s$/.test(dependency)) pending.push(dependency);
    }
  }
  return false;
}

export function listsProject(root: string = ROOT): boolean {
  try {
    const registry = JSON.parse(fs.readFileSync(path.join(root, BUILDER_FILES.registry), 'utf8')) as { datasets?: Record<string, unknown> };
    return Object.keys(registry.datasets ?? {}).length > 0;
  } catch {
    return false;
  }
}

export function outputs(result: Plan, root: string = ROOT): string[] {
  const browser = needsBrowser(root, [...result.tests, ...result.full]);
  return [
    `mode=${result.mode}`,
    `tests=${result.tests.join(' ')}`,
    `browser=${browser}`,
    `packaging=${result.packaging !== null}`,
    `release=${result.packaging !== null && listsProject(root)}`,
    `full_files=${result.full.join(' ')}`,
    `windows_files=${result.windows.join(' ')}`,
    `garden=${String(result.garden)}`,
  ];
}

export function summary(result: Plan): string {
  const lines = ['### What this run checks', '', `Mode: **${result.mode}**, ${result.reason}.`, ''];
  if (result.changed.length) {
    lines.push(`<details><summary>${result.changed.length} changed file(s)</summary>`, '', ...result.changed.map(file => `- \`${file}\``), '', '</details>', '');
  }
  lines.push('| Step | Runs | Why |', '| --- | --- | --- |',
    '| Repository, datasets, typechecks, lint ratchet, HTTP smoke | yes | every run |',
    `| JavaScript tests | ${result.tests.length ? `${result.tests.length} file(s)` : 'no'} | ${result.tests.length ? `selected by ${result.selector}` : 'none reached by this change'} |`,
    `| Packaging, with --full | ${result.packaging !== null ? 'yes' : 'no'} | ${result.packaging ?? 'not reached by this change'} |`,
    `| Native geometry and Windows-only tests, Windows | ${result.windows.length ? `${result.windows.length} file(s)` : 'no'} | ${result.windows.length ? 'the nightly run' : 'nightly only'} |`,
    `| Garden: the size ratchet | ${result.garden ? 'yes' : 'no'} | ${result.garden ? 'every pull request' : 'pull requests only'} |`);
  for (const [file, why] of Object.entries(WINDOWS_ONLY)) lines.push(`- \`${file}\` runs only on Windows: ${why}`);
  return lines.join('\n') + '\n';
}

export function main(argv: string[]): number {
  const value = (flag: string): string | null => {
    const at = argv.indexOf(flag);
    return at >= 0 && argv[at + 1] !== undefined ? argv[at + 1] as string : null;
  };
  const event = value('--event');
  if (!event) {
    process.stderr.write('Usage: node scripts/ci/plan.ts --event <event> [--base <sha>]\n');
    return 2;
  }
  const result = plan({ event, base: value('--base') });
  const out = outputs(result).join('\n') + '\n';
  const outputFile = process.env['GITHUB_OUTPUT'];
  if (outputFile) fs.appendFileSync(outputFile, out); else process.stdout.write(out);
  const summaryFile = process.env['GITHUB_STEP_SUMMARY'];
  if (summaryFile) fs.appendFileSync(summaryFile, summary(result)); else process.stdout.write('\n' + summary(result));
  return 0;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) process.exitCode = main(process.argv.slice(2));

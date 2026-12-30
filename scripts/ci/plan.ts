import fs from 'node:fs';
import path from 'node:path';
import { FOUNDATION, globExpression, jsTestFiles, matches, moduleCandidates, projectFolderChanges, specifiersIn, withoutComments } from '../affected.ts';
import { DATA_DIR } from '../../server/project_files.ts';
import { gitText, runText } from '../script_utils.ts';

export { FOUNDATION, globExpression, matches };
export const ROOT = path.resolve(import.meta.dirname, '..', '..');
export const PACKAGING = ['pipeline/**', `${DATA_DIR}**`, 'scripts/*.ts'];

const ENGINE_ENV = /STUDIO_NATIVE_OCCT_PYTHON|JOINS_OCCT_PYTHON|SOLIDCRAFT_CLI/;
const ENGINE = /nativePython|engines\.support|joins\/solidcraft/;
const FULL_ONLY = /^(?:const \w+\s*=\s*\{|[ \t]*(?:test|it|describe|suite)\([^\n]*\{)[^\n]*\?\s*[^:\n]+\s*:\s*['"]full only/m;

export interface Plan {
  mode: 'full' | 'selected';
  reason: string;
  changed: string[];
  selector: 'every test' | 'scripts/check.ts --affected';
  tests: string[];
  packaging: string | null;
  full: string[];
  native: string[];
  garden: boolean
}
export interface PlanInput { event: string; base: string | null }
interface AffectedDocument { full: string | null; javascript: Array<{ file: string; reason: string }> }

export const testsMatching = (root: string, files: string[], pattern: RegExp): string[] => files.filter(f => pattern.test(fs.readFileSync(path.join(root, f), 'utf8')));
export const changedFiles = (root: string, base: string): string[] => {
  const own = gitText(['diff', '--name-only', '--relative', '--no-renames', '-z', `${base}...HEAD`], { cwd: root }).split('\0').filter(Boolean);
  return [...new Set([...own, ...projectFolderChanges(root, [`${base}...HEAD`])])].sort();
};
export const affectedSelection = (root: string, base: string): AffectedDocument =>
  JSON.parse(runText(process.execPath, ['scripts/check.ts', '--affected', base, '--json'], { cwd: root, label: 'scripts/check.ts --affected' })) as AffectedDocument;

export function plan(input: PlanInput, root: string = ROOT, hooks: { changedFiles: typeof changedFiles; affectedSelection: typeof affectedSelection } = { changedFiles, affectedSelection }): Plan {
  const all = jsTestFiles(root);
  const fullOnly = testsMatching(root, all, FULL_ONLY);
  if (!['pull_request', 'merge_group'].includes(input.event) || !input.base) {
    const why = `a ${input.event} run checks everything`;
    return { mode: 'full', reason: why, changed: [], selector: 'every test', tests: all, packaging: why, full: fullOnly, native: all.filter(file => needsEngine(root, file)), garden: false };
  }
  const changed = hooks.changedFiles(root, input.base);
  const first = (globs: string[]): string | undefined => changed.find(f => matches(f, globs));
  const reason = 'a pull request checks what its change needs';
  const foundation = first(FOUNDATION);
  if (foundation) return { mode: 'selected', reason, changed, selector: 'every test', tests: all, packaging: `${foundation} decides how every check runs`, full: fullOnly, native: [], garden: true };
  const affected = hooks.affectedSelection(root, input.base);
  const tests = affected.full === null ? affected.javascript.map(t => t.file) : all;
  const selector: Plan['selector'] = affected.full === null ? 'scripts/check.ts --affected' : 'every test';
  const packaged = first(PACKAGING);
  const fullCases = changed.find(f => fullOnly.includes(f)) ?? (affected.full === null ? tests.find(f => fullOnly.includes(f)) : undefined);
  const packaging = affected.full ?? (packaged ? `${packaged} is packaged` : fullCases ? `${fullCases} has full-only cases` : null);
  return { mode: 'selected', reason, changed, selector, tests, packaging, full: packaging ? fullOnly : [], native: [], garden: true };
}

function needsEngine(root: string, test: string): boolean {
  const files = new Set([test]);
  for (const file of files) {
    const source = withoutComments(fs.readFileSync(path.join(root, file), 'utf8'));
    const readsEngine = file === test ? ENGINE_ENV.test(source)
      : [...source.matchAll(/process\.env(?:\.|\[['"])\w+/g)].some(([read]) => ENGINE_ENV.test(read));
    if (readsEngine || ENGINE.test(source)) return true;
    for (const spec of specifiersIn(source)) {
      const helper = moduleCandidates(spec, file).find(c => c.endsWith('.support.ts') && fs.existsSync(path.join(root, c)));
      if (helper) files.add(helper);
    }
  }
  return false;
}

function needsBrowser(root: string, files: string[]): boolean {
  const pending = [...files], seen = new Set<string>();
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of specifiersIn(withoutComments(fs.readFileSync(path.join(root, file), 'utf8')))) {
      if (spec === 'playwright' || spec.startsWith('playwright/')) return true;
      const dep = moduleCandidates(spec, file).find(c => fs.existsSync(path.join(root, c)));
      if (dep && /\.[cm]?[jt]s$/.test(dep)) pending.push(dep);
    }
  }
  return false;
}

export function outputs(result: Plan, root: string = ROOT): string[] {
  return [
    `mode=${result.mode}`, `tests=${result.tests.join(' ')}`, `browser=${result.packaging !== null || needsBrowser(root, [...result.tests, ...result.full])}`,
    `packaging=${result.packaging !== null}`,
    `full_files=${result.full.join(' ')}`, `native_files=${result.native.join(' ')}`, `garden=${String(result.garden)}`,
  ];
}

export function summary(result: Plan): string {
  const lines = ['### What this run checks', '', `Mode: **${result.mode}**, ${result.reason}.`, ''];
  if (result.changed.length) lines.push(`<details><summary>${result.changed.length} changed file(s)</summary>`, '', ...result.changed.map(f => `- \`${f}\``), '', '</details>', '');
  lines.push('| Step | Runs | Why |', '| --- | --- | --- |',
    '| Repository, datasets, typechecks, lint ratchet, HTTP smoke | yes | every run |',
    `| JavaScript tests | ${result.tests.length ? `${result.tests.length} file(s)` : 'no'} | ${result.tests.length ? `selected by ${result.selector}` : 'none reached by this change'} |`,
    `| Packaging, with --full | ${result.packaging !== null ? 'yes' : 'no'} | ${result.packaging ?? 'not reached by this change'} |`,
    `| Native geometry tests | ${result.native.length ? `${result.native.length} file(s)` : 'no'} | ${result.native.length ? 'the nightly run' : 'nightly only'} |`,
    `| Garden: the size ratchet | ${result.garden ? 'yes' : 'no'} | ${result.garden ? 'every pull request' : 'pull requests only'} |`);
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
  if (process.env['GITHUB_OUTPUT']) fs.appendFileSync(process.env['GITHUB_OUTPUT'], out);
  else process.stdout.write(out);
  if (process.env['GITHUB_STEP_SUMMARY']) fs.appendFileSync(process.env['GITHUB_STEP_SUMMARY'], summary(result));
  else process.stdout.write('\n' + summary(result));
  return 0;
}

if (import.meta.filename === path.resolve(process.argv[1] ?? '')) process.exitCode = main(process.argv.slice(2));

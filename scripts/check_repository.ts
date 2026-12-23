import { isUtf8 } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { privateTerms } from '../pipeline/private_terms.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { NotAnObjectError, OperationError, errorText } from '../server/errors.ts';
import { isFile, normalizeNewlines, which, WINDOWS } from '../server/files.ts';
import { compareCodePoints, isObject, kindOf } from '../server/json_value.ts';
import { BUILDER_FILES, PRIVATE_DIR, PROJECT_FILE_KINDS, spec } from '../server/project_files.ts';
import { foldCase, trimText } from '../server/text.ts';
import {
  ROOT, TEXT_SUFFIXES, boundaryContentHits, boundaryPathHits, documentReferenceFindings, isCheckedDocument, legacyModuleFindings, loadProjectNames, packageScripts,
  pathName, posix, projectNameFindings, relativePathFindings, repositoryPolicyFileFindings, suffixOf, textContentFindings,
} from './repository_rules.ts';

export const MAX_TEXT_SCAN = 25 * 1024 * 1024;
const GITHUB_FILE_LIMIT = 100 * 1024 * 1024;
const REQUIRED_FILES = ['.gitattributes', '.gitignore', '.githooks/pre-commit', 'scripts/serve.ts', 'scripts/install_git_hooks.ts', 'builder/builder.html', 'server/studio_app.ts', 'scripts/run_js_tests.ts', 'docs/AUTHORING.md', BUILDER_FILES.registry, 'assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'assets/monolith-ui-primitives.ts'] as const;
const LOCAL_DEPENDENCY_DIRS = new Set(['.venv', 'node_modules']);
const LOCAL_CACHE_ROOT_DIRS = new Set(['.impeccable']);
const LFS_POINTER = 'version https://git-lfs.github.com/spec/v1\n';

export function gitExecutable(): string {
  const found = which('git');
  if (found) return found;
  if (WINDOWS && process.env['ProgramFiles']) {
    const candidate = path.join(process.env['ProgramFiles'], 'Git', 'cmd', 'git.exe');
    if (isFile(candidate)) return candidate;
  }
  throw new OperationError('Git executable not found');
}

function gitBytes(root: string, ...args: string[]): Buffer {
  const result = spawnSync(gitExecutable(), args, { cwd: root, maxBuffer: 2 ** 32, windowsHide: true });
  if (result.error) throw new OperationError(result.error.message);
  if (result.status !== 0) throw new OperationError(trimText(result.stderr.toString('utf8')) || `git ${args.join(' ')} exited with status ${result.status}`);
  return result.stdout;
}
const gitNames = (root: string, ...args: string[]): string[] => gitBytes(root, ...args, '-z').toString('utf8').split('\0').filter(Boolean);

const SYNTAX_SCRIPT = 'import ast, json, sys\nout = []\nfor name, text in json.loads(sys.stdin.buffer.read().decode("utf-8")):\n    try:\n        ast.parse(text, filename=name)\n    except (SyntaxError, ValueError) as exc:\n        out.append(f"{name}: {exc}")\nsys.stdout.buffer.write(json.dumps(out).encode("utf-8"))';
export function pythonSyntaxErrors(files: ReadonlyArray<readonly [name: string, text: string]>): string[] {
  if (!files.length) return [];
  const python = [['python'], ['python3'], ['py', '-3']].map(([name = '', ...args]) => [which(name), ...args]).find(([found]) => found);
  if (!python) {
    process.stderr.write('Python syntax not checked: no Python interpreter found\n');
    return [];
  }
  const [executable, ...args] = python as [string, ...string[]];
  const result = spawnSync(executable, [...args, '-B', '-c', SYNTAX_SCRIPT], { input: JSON.stringify(files), maxBuffer: 2 ** 30, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new OperationError(`Python syntax check failed (${result.status})`);
  return (JSON.parse(result.stdout.toString('utf8')) as string[]).map(error => `Python syntax error: ${error}`);
}

const targetOf = (link: string): fs.Stats | null => { try { return fs.statSync(link); } catch { return null; } };
export interface TreeEntry { full: string; relative: string; isDir: boolean; isFile: boolean; isSymlink: boolean }
export function walkTree(root: string, prune: (relativeParts: string[]) => boolean = () => false): TreeEntry[] {
  const entries: TreeEntry[] = [], active = new Set<string>();
  const visit = (directory: string, relativeParts: string[]): void => {
    let real: string, dirents: fs.Dirent[];
    try {
      real = fs.realpathSync.native(directory);
      dirents = fs.readdirSync(directory, { withFileTypes: true });
    } catch { return; }
    if (active.has(real) || relativeParts.length && dirents.some(entry => entry.name === '.git')) return;
    active.add(real);
    for (const entry of dirents) {
      if (entry.name === '.git') continue;
      const full = path.join(directory, entry.name), childParts = [...relativeParts, entry.name], link = entry.isSymbolicLink();
      const target = link ? targetOf(full) : entry, isDir = target?.isDirectory() ?? false;
      entries.push({ full, relative: childParts.join('/'), isDir, isFile: target?.isFile() ?? false, isSymlink: link && !isDir });
      if (isDir && !prune(childParts)) visit(full, childParts);
    }
    active.delete(real);
  };
  visit(root, []);
  return entries;
}

export function projectFiles(registry: unknown): string[] {
  if (!isObject(registry)) throw new NotAnObjectError(`the dataset registry must be an object, got ${kindOf(registry)}`);
  if (!isObject(registry['datasets'])) return [];
  const keys = PROJECT_FILE_KINDS.flatMap(kind => spec(kind).field ?? []);
  return Object.values(registry['datasets']).flatMap(row => isObject(row) ? keys.map(key => row[key]).filter((file): file is string => typeof file === 'string' && file !== '') : []);
}
export const lenientText = (data: Buffer): string => normalizeNewlines(data.toString('utf8'));

interface View { names: string[]; links: string[]; read: string[]; published: ReadonlySet<string>; size: (file: string) => number; bytes: (file: string) => Buffer }
export interface Verdict { problems: string[]; files: number; bytes: number; glbs: number }

function verdictOf(root: string, view: View): Verdict {
  const terms = privateTerms(root), [names, problems] = loadProjectNames(root), home = foldCase(path.basename(os.homedir()));
  const texts = new Map<string, string>(), python: [string, string][] = [];
  const verdict = { problems, files: view.read.length, bytes: 0, glbs: 0 };
  const textOf = (file: string): string | null => {
    if (!view.published.has(file)) return null;
    try { return texts.get(file) ?? lenientText(view.bytes(file)); } catch { return null; }
  };
  problems.push(...terms.problems.map(problem => `private term list unusable in ${terms.source ?? '.'}: ${problem}`));
  for (const name of view.names) problems.push(...relativePathFindings(name));
  for (const name of view.published) problems.push(...boundaryPathHits(name, terms).map(hit => `repository boundary: ${hit.reason}: ${hit.path}`));
  for (const file of REQUIRED_FILES) if (!view.names.includes(file)) problems.push(`missing required file: ${file}`);
  problems.push(...view.links.map(link => `link present: ${link}`), ...repositoryPolicyFileFindings(textOf('.gitignore') ?? ''));
  for (const file of view.read) {
    let size: number, text: string;
    try {
      size = view.size(file);
      verdict.bytes += size;
      if (size > GITHUB_FILE_LIMIT) problems.push(`file exceeds GitHub 100 MiB limit: ${file} (${size} bytes)`);
      if (suffixOf(file) === '.glb') {
        verdict.glbs += 1;
        if (size <= 2048 && view.bytes(file).toString('latin1').startsWith(LFS_POINTER)) problems.push(`Git LFS pointer instead of the file: ${file}`);
      }
      if (!TEXT_SUFFIXES.has(suffixOf(file))) continue;
      if (size > MAX_TEXT_SCAN) throw new OperationError(`${size} bytes is over the ${MAX_TEXT_SCAN} byte scan limit`);
      const bytes = view.bytes(file);
      if (!isUtf8(bytes)) problems.push(`text file is not UTF-8: ${file}`);
      texts.set(file, text = lenientText(bytes));
    } catch (error) {
      problems.push(`file not scanned: ${file}: ${errorText(error)}`);
      continue;
    }
    if (suffixOf(file) === '.py') python.push([file, text]);
    problems.push(...textContentFindings(file, text, home));
    if (!view.published.has(file)) continue;
    problems.push(...projectNameFindings(file, text), ...(names ? projectNameFindings(file, text, names) : []));
    problems.push(...boundaryContentHits(file, text, terms).map(hit => `repository boundary: ${hit.reason} in ${hit.path}:${hit.line}: ${JSON.stringify(hit.match)}`));
  }
  const scripts = packageScripts(textOf('package.json'));
  for (const file of view.published) if (isCheckedDocument(file)) problems.push(...documentReferenceFindings(file, textOf(file) ?? '', view.published, scripts, textOf));
  problems.push(...legacyModuleFindings(view.published), ...pythonSyntaxErrors(python));
  verdict.problems = [...new Set(problems)].sort(compareCodePoints);
  return verdict;
}

export function stagedProblems(root: string = ROOT): Verdict {
  let names: string[], changed: string[], links: string[];
  try {
    const entries = gitNames(root, 'ls-files', '-s').map(entry => ({ regular: entry.startsWith('100'), name: posix(entry.slice(entry.indexOf('\t') + 1)) }));
    names = entries.map(entry => entry.name);
    links = entries.filter(entry => !entry.regular).map(entry => entry.name);
    changed = gitNames(root, 'diff', '--cached', '--name-only', '--relative', '--diff-filter=ACMR').map(posix);
  } catch (error) { return { problems: [`unable to inspect staged paths: ${errorText(error)}`], files: 0, bytes: 0, glbs: 0 }; }
  return verdictOf(root, {
    names, links, read: changed.filter(file => !links.includes(file)), published: new Set(names),
    size: file => {
      const size = gitBytes(root, 'cat-file', '-s', `:./${file}`).toString('latin1').trim();
      if (!/^\d+$/.test(size)) throw new OperationError(`git gave no size: ${JSON.stringify(size)}`);
      return Number(size);
    },
    bytes: file => gitBytes(root, 'cat-file', 'blob', `:./${file}`),
  });
}

export function treeProblems(root: string = ROOT): Verdict {
  const entries = walkTree(root, parts => {
    const last = parts.at(-1) ?? '';
    return LOCAL_DEPENDENCY_DIRS.has(last) || (parts.length === 1 && LOCAL_CACHE_ROOT_DIRS.has(last)) || parts.join('/') === PRIVATE_DIR;
  }).filter(entry => !entry.isDir && !LOCAL_DEPENDENCY_DIRS.has(pathName(entry.relative)));
  const names = entries.filter(entry => entry.isFile).map(entry => entry.relative), links = entries.filter(entry => entry.isSymlink).map(entry => entry.relative), there = new Set(names);
  let listed = names;
  try { listed = gitNames(root, 'ls-files', '--cached', '--others', '--exclude-standard').map(posix).filter(file => there.has(file) || isFile(path.join(root, file))); }
  catch (error) { if (!(error instanceof OperationError)) throw error; }
  const verdict = verdictOf(root, {
    names, links, read: [...new Set([...names, ...listed])], published: new Set(listed),
    size: file => fs.statSync(path.join(root, file)).size, bytes: file => fs.readFileSync(path.join(root, file)),
  });
  const registry = path.join(root, ...BUILDER_FILES.registry.split('/'));
  try {
    if (isFile(registry)) for (const item of projectFiles(JSON.parse(lenientText(fs.readFileSync(registry))))) if (!isFile(path.resolve(root, item))) verdict.problems.push(`registry target missing: ${item}`);
  } catch (error) { verdict.problems.push(`invalid dataset registry: ${errorText(error)}`); }
  return verdict;
}

export function main(argv: string[], root: string = ROOT): number {
  const { staged } = new CliParser('check_repository.ts', 'Check that the repository holds only what may be public.')
    .option('--staged', { action: 'store_true', help: 'check the staged files as they will be committed' }).parse(argv);
  const { problems, files, bytes, glbs } = staged ? stagedProblems(root) : treeProblems(root);
  console.log(staged ? `staged files: ${files}` : `repository files: ${files}\nrepository bytes: ${bytes}\nGLB files: ${glbs}`);
  console.log(`${staged ? 'STAGED ' : ''}REPOSITORY CHECK ${problems.length ? 'FAIL' : 'PASS'}`);
  for (const problem of problems) console.log(`  - ${problem}`);
  return problems.length ? 1 : 0;
}

runCli(import.meta.url, main);

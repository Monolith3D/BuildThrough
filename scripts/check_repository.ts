import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fnmatch, INTERNAL_TEXT_PATTERNS } from '../pipeline/builder_deploy_policy.ts';
import { privateTerms } from '../pipeline/private_terms.ts';
import type { PrivateTerms } from '../pipeline/private_terms.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareCodePoints, kindOf, show } from '../server/json_value.ts';
import { foldCase, splitLines, trimText, WHITESPACE } from '../server/text.ts';
import { NotAnObjectError, OperationError } from '../server/errors.ts';
import { normalizeNewlines, readText, WINDOWS } from '../server/files.ts';
import { decodeUtf8, InvalidJsonError, InvalidUtf8Error, parse, type JsonValue } from '../server/storage_json.ts';
import { BUILDER_FILES, DATA_DIR, PRIVATE_DIR, PROJECT_FILE_KINDS, builderFile, spec } from '../server/project_files.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const GITHUB_FILE_LIMIT = 100 * 1024 * 1024;
export const MAX_TEXT_SCAN = 25 * 1024 * 1024;
export const TEXT_SUFFIXES = new Set([
  '.css', '.csv', '.html', '.js', '.json', '.md', '.mjs', '.mts', '.py', '.svg', '.txt', '.ts', '.yml', '.yaml',
]);
export const ALLOWED_ROOT_DIRS = new Set([
  '.github', '.githooks', '_design', 'assets', 'builder', 'core', 'docs', 'pipeline',
  'scripts', 'server', 'sites', 'tests', 'themes', 'types', DATA_DIR.slice(0, -1),
]);
export const ALLOWED_MARKDOWN_PATHS = new Set([
  'README.md',
  'AGENTS.md',
  '.github/CONTRIBUTING.md',
  '.github/pull_request_template.md',
  '.github/SECURITY.md',
  'docs/AUTHORING.md',
]);
export const ALLOWED_ROOT_FILES = new Set([
  '.gitattributes', '.gitignore', 'license', 'notice', 'package-lock.json',
  'eslint.config.js', 'package.json', 'pnpm-lock.yaml', 'pyproject.toml', 'readme.md',
  'tsconfig.json', 'tsconfig.node.json', 'tsconfig.tests.json',
]);
export const FORBIDDEN_PARTS = new Set(['.transactions', '_backup', '_history', '_work', '__pycache__']);
export const LOCAL_DEPENDENCY_DIRS = new Set(['.venv', 'node_modules']);
export const LOCAL_CACHE_ROOT_DIRS = new Set(['.impeccable']);
export const LOCAL_PROJECT_DIR = PRIVATE_DIR;
export const LOCAL_WORKFLOW_PARTS = new Set([
  'agents', 'conversation-exports', 'conversation_exports', 'prompts', 'session-notes', 'session_notes', 'skills',
  'task-notes', 'task_notes', 'transcripts', 'workspace-claims', 'workspace-snapshots', 'workspace_claims',
  'workspace_snapshots',
]);
export const LOCAL_WORKFLOW_NAMES = new Set([
  'agents.md', 'prompt.md', 'prompts.md', 'session.md', 'skill.md', 'task.md', 'tasks.md', 'transcript.md',
]);
export const ROOT_REVIEW_RULES_FILE = 'AGENTS.md';
export const ALLOWED_HIDDEN_PATHS = new Set(['.gitattributes', '.gitignore', '.githooks/pre-commit', `${DATA_DIR}.gitkeep`]);
export const REQUIRED_FILES = [
  '.githooks/pre-commit',
  'scripts/serve.ts',
  'scripts/install_git_hooks.ts',
  'builder/builder.html',
  'server/studio_app.ts',
  'scripts/run_js_tests.ts',
  'docs/AUTHORING.md',
  BUILDER_FILES.registry,
  'assets/monolith-ui-contracts.css',
  'assets/monolith-ui-primitives.css',
  'assets/monolith-ui-primitives.ts',
] as const;
export const REQUIRED_GITIGNORE_LINES = new Set(['**/.*', '/.githooks/*', '!/.githooks/pre-commit']);
export const SENSITIVE_NAMES = new Set(['credentials.json', 'secrets.json']);
export const LOCAL_NOTES_NAMES = new Set(['graph.notes.json']);
export const FORBIDDEN_SUFFIXES = new Set(['.log', '.orig', '.rej', '.tmp']);
export const FORBIDDEN_MARKERS = [['BEGIN', 'PRIVATE', 'KEY'].join(' ')] as const;

const SPACE = WHITESPACE.slice(1, -1);
const WORD = '[\\p{L}\\p{N}_]';
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
const LINE_START = '(?:(?<![\\s\\S])|(?<=\\n))';
const LINE_END = '(?=\\n|(?![\\s\\S]))';
const TOKEN_PREFIX = 'g' + 'h[pousr]_';
export const LOCAL_USER_PATH_RE = new RegExp(`[A-Za-z]:[/\\\\]Users[/\\\\]([^/\\\\${SPACE}"']+)`, 'giu');
export const SECRET_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['private key block', new RegExp('-'.repeat(5) + 'BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY' + '-'.repeat(5), 'u')],
  ['GitHub token', new RegExp(`${BOUNDARY}(?:${TOKEN_PREFIX}[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})${BOUNDARY}`, 'u')],
  ['OpenAI API key', new RegExp(`${BOUNDARY}sk-(?:proj-)?[A-Za-z0-9_-]{20,}${BOUNDARY}`, 'u')],
  ['AWS access key', new RegExp(`${BOUNDARY}AKIA[0-9A-Z]{16}${BOUNDARY}`, 'u')],
  ['Slack token', new RegExp(`${BOUNDARY}xox[baprs]-[0-9A-Za-z-]{10,}${BOUNDARY}`, 'u')],
];
export const LOCAL_WORKFLOW_TEXT_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['workspace activity export', new RegExp(`${LINE_START}# Workspace Active Work[${SPACE}]*${LINE_END}`, 'iu')],
  ['runtime instruction export', /<(?:skills|apps|plugins)_instructions>/u],
];

export function parts(relative: string): string[] {
  return relative.split(WINDOWS ? /[\\/]/ : /\//).filter(part => part !== '' && part !== '.');
}

export function pathName(relative: string): string {
  return parts(relative).at(-1) ?? '';
}

export function pathSuffix(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  for (let index = 0; index < dot; index++) if (name[index] !== '.') return name.slice(dot);
  return '';
}

export function pathStem(name: string): string {
  return name.slice(0, name.length - pathSuffix(name).length);
}

function posix(relative: string): string {
  return parts(relative).join('/') || '.';
}

function isDict(value: unknown): value is Record<string, JsonValue> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

export function projectFiles(registry: JsonValue): string[] {
  const required: string[] = [];
  if (!isDict(registry)) throw new NotAnObjectError(`the dataset registry must be an object, got ${kindOf(registry)}`);
  const datasets = registry['datasets'];
  if (!isDict(datasets)) return required;
  for (const row of Object.values(datasets)) {
    if (!isDict(row)) continue;
    for (const kind of PROJECT_FILE_KINDS) {
      const key = spec(kind).field;
      if (key === undefined) continue;
      const value = row[key];
      if (typeof value === 'string' && value) required.push(value);
    }
  }
  return required;
}

export function secretTextFindings(text: string): string[] {
  return SECRET_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

export function localWorkflowTextFindings(text: string): string[] {
  return LOCAL_WORKFLOW_TEXT_PATTERNS.filter(([, pattern]) => pattern.test(text)).map(([label]) => label);
}

export function hiddenPathAllowed(relative: string): boolean {
  if (ALLOWED_HIDDEN_PATHS.has(posix(relative))) return true;
  const all = parts(relative);
  return all[0] === '.github' && !all.slice(1).some(part => part.startsWith('.'));
}

export function relativePathFindings(relative: string): string[] {
  const problems: string[] = [];
  const all = parts(relative);
  const rendered = posix(relative);
  const name = all.at(-1) ?? '';
  const foldedName = foldCase(name);
  const suffix = foldCase(pathSuffix(name));
  const reviewRules = rendered === ROOT_REVIEW_RULES_FILE;
  if (all.length === 1 && !reviewRules && !ALLOWED_ROOT_FILES.has(foldedName)) problems.push(`unexpected root file: ${rendered}`);
  if (all.length > 1 && !ALLOWED_ROOT_DIRS.has(all[0] ?? '')) problems.push(`unexpected top-level directory: ${all[0]}`);
  if (all.some(part => part.startsWith('.')) && !hiddenPathAllowed(relative)) {
    problems.push(`local hidden control path present: ${rendered}`);
  }
  if ((suffix === '.md' || suffix === '.mdx') && !ALLOWED_MARKDOWN_PATHS.has(rendered)) {
    problems.push(`unexpected markdown file: ${rendered} (allowed: ${[...ALLOWED_MARKDOWN_PATHS].join(', ')}; rewrite one of these or leave it out)`);
  }
  const foldedParts = new Set(all.map(foldCase));
  if ([...foldedParts].some(part => FORBIDDEN_PARTS.has(part))) problems.push(`forbidden transient path: ${rendered}`);
  const normalizedParts = all.map(part => foldCase(part).replace(/^\.+/, ''));
  if (normalizedParts.some(part => LOCAL_WORKFLOW_PARTS.has(part))) problems.push(`local workflow path present: ${rendered}`);
  if (SENSITIVE_NAMES.has(foldedName)) problems.push(`secret-control file present: ${rendered}`);
  if (LOCAL_NOTES_NAMES.has(foldedName)) problems.push(`local author notes file present: ${rendered}`);
  if (!reviewRules && LOCAL_WORKFLOW_NAMES.has(foldedName)) problems.push(`local workflow control file present: ${rendered}`);
  if (FORBIDDEN_SUFFIXES.has(suffix)) problems.push(`temporary or conflict file present: ${rendered}`);
  if (foldedParts.has('_intake') && name !== '.gitkeep') problems.push(`raw intake file present: ${rendered}`);
  if (foldedName.endsWith('.bak')) problems.push(`rollback copy present: ${rendered}`);
  return problems;
}

export function textContentFindings(relative: string, text: string, homeName: string): string[] {
  const problems: string[] = [];
  const rendered = posix(relative);
  const normalized = foldCase(text.replaceAll('\\', '/'));
  for (const marker of FORBIDDEN_MARKERS) {
    if (normalized.includes(foldCase(marker))) problems.push(`private marker in ${rendered}: ${marker}`);
  }
  for (const label of secretTextFindings(text)) problems.push(`possible ${label} in ${rendered}`);
  for (const label of localWorkflowTextFindings(text)) problems.push(`possible ${label} in ${rendered}`);
  for (const match of text.matchAll(LOCAL_USER_PATH_RE)) {
    const user = foldCase(match[1] ?? '');
    if (user !== 'example' || user === homeName) problems.push(`personal absolute path in ${rendered}`);
  }
  return problems;
}

export function repositoryPolicyFileFindings(gitignore: string, _attributes = ''): string[] {
  const problems: string[] = [];
  const gitignoreLines = new Set(splitLines(gitignore).map(trimText));
  for (const line of [...REQUIRED_GITIGNORE_LINES].filter(line => !gitignoreLines.has(line)).sort(compareCodePoints)) {
    problems.push(`.gitignore is missing required boundary rule: ${line}`);
  }
  return problems;
}

export const PROJECT_NAMES_ENV = 'BUILDER_PROJECT_NAMES';
const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);
const NO_ALNUM_BEFORE = '(?<![\\p{L}\\p{N}])';
const NO_ALNUM_AFTER = '(?![\\p{L}\\p{N}])';
const NO_ID_SEG_BEFORE = '(?<![\\p{L}\\p{N}_-])';
const NO_ID_SEG_AFTER = '(?![\\p{L}\\p{N}_-])';

export interface ProjectNameTerms {
  ids: readonly string[];
  names: readonly string[];
  terms: readonly string[];
  caseSensitiveTerms: readonly string[];
}

export interface ProjectNameHit {
  path: string;
  line: number;
  term: string;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function phrasePattern(text: string): string {
  return escapeRegExp(text).replace(/[ _-]/g, '[ _-]');
}

function stringList(value: unknown, field: string, required: boolean, label: string, problems: string[]): string[] {
  if (value === undefined) {
    if (required) problems.push(`invalid ${label}: missing ${field}`);
    return [];
  }
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || trimText(item) === '')) {
    problems.push(`invalid ${label}: ${field} must be a list of non-empty strings`);
    return [];
  }
  return value as string[];
}

export function parseProjectNames(text: string | null, label: string = PROJECT_NAMES_ENV): [ProjectNameTerms | null, string[]] {
  if (text === null) return [null, []];
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch (error) {
    return [null, [`invalid ${label}: ${error instanceof Error ? error.message : String(error)}`]];
  }
  if (!plainObject(document)) return [null, [`invalid ${label}: expected an object`]];
  const problems: string[] = [];
  const ids = stringList(document['ids'], 'ids', true, label, problems);
  const names = stringList(document['names'], 'names', true, label, problems);
  const terms = stringList(document['terms'], 'terms', true, label, problems);
  const caseSensitiveTerms = stringList(document['caseSensitiveTerms'], 'caseSensitiveTerms', false, label, problems);
  if (problems.length) return [null, problems];
  return [{ ids, names, terms, caseSensitiveTerms }, []];
}

function loadProjectNames(root: string, env: NodeJS.ProcessEnv = process.env): [ProjectNameTerms | null, string[]] {
  const configured = trimText(String(env[PROJECT_NAMES_ENV] ?? ''));
  if (!configured) return [null, []];
  const file = path.resolve(root, configured);
  if (!isFilePath(file)) return [null, [`invalid ${configured}: file not found`]];
  try {
    return parseProjectNames(readText(file), configured);
  } catch (error) {
    return [null, [`invalid ${configured}: ${error instanceof Error ? error.message : String(error)}`]];
  }
}

export function isProjectNameExempt(relative: string): boolean {
  const rendered = posix(relative);
  const foldedName = foldCase(pathName(rendered));
  return rendered.startsWith('assets/vendor/')
    || rendered.startsWith('assets/licences/')
    || LOCKFILE_NAMES.has(foldedName);
}

const projectNamePatternCache = new WeakMap<ProjectNameTerms, RegExp[]>();

function compiledProjectNamePatterns(terms: ProjectNameTerms): RegExp[] {
  const cached = projectNamePatternCache.get(terms);
  if (cached) return cached;
  const patterns: RegExp[] = [];
  const wordParts = [...terms.names.map(phrasePattern), ...terms.terms.map(phrasePattern)];
  if (wordParts.length) patterns.push(new RegExp(`${NO_ALNUM_BEFORE}(?:${wordParts.join('|')})${NO_ALNUM_AFTER}`, 'giu'));
  if (terms.caseSensitiveTerms.length) {
    const exactParts = terms.caseSensitiveTerms.map(escapeRegExp);
    patterns.push(new RegExp(`${NO_ALNUM_BEFORE}(?:${exactParts.join('|')})${NO_ALNUM_AFTER}`, 'gu'));
  }
  if (terms.ids.length) {
    const idAlt = terms.ids.map(escapeRegExp).join('|');
    patterns.push(new RegExp(`(?:(['"\`])(?:${idAlt})\\1|(?<=\\/)(?:${idAlt})${NO_ID_SEG_AFTER}|${NO_ID_SEG_BEFORE}(?:${idAlt})(?=\\/))`, 'giu'));
  }
  projectNamePatternCache.set(terms, patterns);
  return patterns;
}

export function projectNameHits(relative: string, text: string, terms: ProjectNameTerms): ProjectNameHit[] {
  const rendered = posix(relative);
  if (isProjectNameExempt(rendered)) return [];
  const patterns = compiledProjectNamePatterns(terms);
  const lineAt = lineLocator(text);
  const found: Array<[ProjectNameHit, number, number]> = [];
  for (const pattern of patterns) {
    const claimed = found.length;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      let overlaps = false;
      for (let index = 0; index < claimed; index++) {
        const earlier = found[index];
        if (earlier && start < earlier[2] && earlier[1] < end) {
          overlaps = true;
          break;
        }
      }
      if (overlaps) continue;
      found.push([{ path: rendered, line: lineAt(start), term: match[0] }, start, end]);
    }
  }
  found.sort((left, right) => left[1] - right[1]);
  return found.map(([hit]) => hit);
}

export function projectNameFindings(relative: string, text: string, terms: ProjectNameTerms): string[] {
  return projectNameHits(relative, text, terms).map(hit => `project, vendor or printer name in ${hit.path}:${hit.line}: ${hit.term}`);
}

const KNOWN_PATH_SUFFIXES = new Set([
  ...TEXT_SUFFIXES,
  '.cjs', '.cts', '.glb', '.jpeg', '.jpg', '.lock', '.mdx', '.png', '.sh', '.step', '.stp', '.toml', '.wasm', '.webp',
]);
const PNPM_BUILTINS = new Set([
  'add', 'audit', 'config', 'create', 'dedupe', 'deploy', 'dlx', 'env', 'exec', 'fetch', 'i', 'import', 'init',
  'install', 'licenses', 'link', 'list', 'ls', 'outdated', 'pack', 'patch', 'prune', 'publish', 'rebuild',
  'remove', 'rm', 'root', 'run', 'server', 'setup', 'store', 'uninstall', 'unlink', 'up', 'update', 'why',
]);
const GIT_REMOTE_REF_RE = /^origin\/[A-Za-z0-9._-]+$/;
const NUMERIC_RATIO_RE = /^\d+\/\d+$/;
const URL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;
const GLOB_RE = /[*?[\]{}]/;
const NODE_SCRIPT_RE = /\bnode[ \t]+(scripts\/[^\s`'"<>|;&)]+)/g;
const PNPM_COMMAND_RE = /(?:^|[;&|(\s])pnpm[ \t]+(run[ \t]+)?([A-Za-z0-9][A-Za-z0-9:_-]*)/g;
const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)/g;
const HTML_HREF_RE = /<a\b[^>]*\bhref=(?:"([^"]+)"|'([^']+)')/gi;
const INLINE_CODE_RE = /`([^`\n]+)`/g;

export function isCheckedDocument(relative: string): boolean {
  const rendered = posix(relative);
  return ALLOWED_MARKDOWN_PATHS.has(rendered) || rendered === 'NOTICE'
    || (rendered.startsWith('.github/ISSUE_TEMPLATE/') && (rendered.endsWith('.yml') || rendered.endsWith('.yaml')));
}

function directoriesOf(files: ReadonlySet<string>): Set<string> {
  const dirs = new Set<string>();
  for (const file of files) {
    let dir = path.posix.dirname(file);
    while (dir && dir !== '.' && !dirs.has(dir)) {
      dirs.add(dir);
      dir = path.posix.dirname(dir);
    }
  }
  return dirs;
}

function parsePackageScripts(text: string | null): Set<string> {
  if (text === null) return new Set();
  try {
    const document = JSON.parse(text) as unknown;
    if (plainObject(document) && plainObject(document['scripts'])) {
      return new Set(Object.keys(document['scripts']));
    }
  } catch {
    return new Set();
  }
  return new Set();
}

export function markdownHeadingAnchors(text: string): Set<string> {
  const anchors = new Set<string>();
  const counts = new Map<string, number>();
  let fence: string | null = null;
  for (const line of splitLines(text)) {
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const mark = fenceMatch[1] ?? '';
      if (fence === null) fence = mark[0] ?? null;
      else if (mark[0] === fence) fence = null;
      continue;
    }
    if (fence !== null) continue;
    const atx = /^[ \t]*#{1,6}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/.exec(line);
    const html = atx ? null : /<h[1-6]\b[^>]*>(.*?)<\/h[1-6]>/i.exec(line);
    const raw = atx?.[1] ?? html?.[1];
    if (!raw) continue;
    const plain = raw
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<[^>]+>/g, '')
      .replace(/[`*_~]/g, '');
    const base = trimText(plain)
      .toLowerCase()
      .replace(/[^\p{L}\p{N}_ -]/gu, '')
      .replace(/ /g, '-');
    if (!base) continue;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  }
  return anchors;
}

function looksLikeRepositoryPath(token: string, requireSlash = false): boolean {
  if (!token || /\s/.test(token) || token.startsWith('-')) return false;
  if (URL_RE.test(token) || token.includes('<') || token.includes('>') || GLOB_RE.test(token)) return false;
  if (GIT_REMOTE_REF_RE.test(token) || NUMERIC_RATIO_RE.test(token)) return false;
  if (token.includes('/')) return /[\p{L}\p{N}]/u.test(token);
  if (requireSlash) return false;
  return KNOWN_PATH_SUFFIXES.has(foldCase(pathSuffix(token)));
}

function checkCommandSnippet(
  rendered: string, lineNumber: number, snippet: string,
  trackedFiles: ReadonlySet<string>, packageScripts: ReadonlySet<string>, problems: string[],
): void {
  for (const match of snippet.matchAll(NODE_SCRIPT_RE)) {
    const scriptPath = (match[1] ?? '').replace(/[.,;:]+$/, '');
    if (!scriptPath || scriptPath.includes('<') || GLOB_RE.test(scriptPath)) continue;
    if (!trackedFiles.has(scriptPath)) problems.push(`missing script in ${rendered}:${lineNumber}: ${scriptPath}`);
  }
  for (const match of snippet.matchAll(PNPM_COMMAND_RE)) {
    const hasRun = Boolean(match[1]);
    const scriptName = match[2] ?? '';
    if (!scriptName) continue;
    if (!hasRun && PNPM_BUILTINS.has(scriptName)) continue;
    if (!packageScripts.has(scriptName)) problems.push(`missing package.json script in ${rendered}:${lineNumber}: pnpm ${scriptName}`);
  }
}

function decodeAnchor(fragment: string): string {
  try {
    return decodeURIComponent(fragment).toLowerCase();
  } catch {
    return fragment.toLowerCase();
  }
}

export function documentReferenceFindings(
  relative: string,
  text: string,
  trackedFiles: ReadonlySet<string>,
  packageScripts: ReadonlySet<string>,
  readDoc: (target: string) => string | null,
  trackedDirs: ReadonlySet<string> = directoriesOf(trackedFiles),
): string[] {
  const rendered = posix(relative);
  const problems: string[] = [];
  const anchorCache = new Map<string, Set<string>>();
  const anchorsOf = (target: string): Set<string> => {
    const cached = anchorCache.get(target);
    if (cached) return cached;
    const body = target === rendered ? text : readDoc(target);
    const anchors = body === null ? new Set<string>() : markdownHeadingAnchors(body);
    anchorCache.set(target, anchors);
    return anchors;
  };
  const checkTrackedPath = (lineNumber: number, token: string): void => {
    const trailingSlash = token.endsWith('/');
    const normalized = token.replace(/^\.\//, '').replace(/\/+$/, '');
    const exists = normalized !== '' && (trailingSlash
      ? trackedDirs.has(normalized)
      : (trackedFiles.has(normalized) || trackedDirs.has(normalized)));
    if (!exists) problems.push(`missing repository path in ${rendered}:${lineNumber}: ${token}`);
  };
  const checkLink = (lineNumber: number, rawTarget: string): void => {
    if (!rawTarget || URL_RE.test(rawTarget) || rawTarget.includes('<') || rawTarget.includes('>')) return;
    const hashAt = rawTarget.indexOf('#');
    const beforeHash = hashAt >= 0 ? rawTarget.slice(0, hashAt) : rawTarget;
    const fragment = hashAt >= 0 ? rawTarget.slice(hashAt + 1) : null;
    const queryAt = beforeHash.indexOf('?');
    const linkPath = queryAt >= 0 ? beforeHash.slice(0, queryAt) : beforeHash;
    if (linkPath === '') {
      if (fragment && !anchorsOf(rendered).has(decodeAnchor(fragment))) {
        problems.push(`missing document anchor in ${rendered}:${lineNumber}: #${fragment}`);
      }
      return;
    }
    const baseDir = path.posix.dirname(rendered);
    const joined = baseDir === '.' ? path.posix.normalize(linkPath) : path.posix.normalize(path.posix.join(baseDir, linkPath));
    const trailingSlash = linkPath.endsWith('/');
    const normalized = joined.replace(/\/+$/, '');
    const escaped = normalized === '' || normalized === '.' || normalized === '..' || normalized.startsWith('../');
    const exists = !escaped && (trailingSlash
      ? trackedDirs.has(normalized)
      : (trackedFiles.has(normalized) || trackedDirs.has(normalized)));
    if (!exists) {
      problems.push(`missing document link target in ${rendered}:${lineNumber}: ${rawTarget}`);
      return;
    }
    if (fragment) {
      if (!trackedFiles.has(normalized) || !anchorsOf(normalized).has(decodeAnchor(fragment))) {
        problems.push(`missing document anchor in ${rendered}:${lineNumber}: ${rawTarget}`);
      }
    }
  };
  let fence: string | null = null;
  const lines = splitLines(text);
  lines.forEach((line, index) => {
    const lineNumber = index + 1;
    const fenceMatch = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const mark = fenceMatch[1] ?? '';
      if (fence === null) fence = mark[0] ?? null;
      else if (mark[0] === fence) fence = null;
      return;
    }
    if (fence !== null) {
      if (!/^[ \t]*#/.test(line)) checkCommandSnippet(rendered, lineNumber, line, trackedFiles, packageScripts, problems);
      return;
    }
    for (const match of line.matchAll(INLINE_CODE_RE)) {
      const code = trimText(match[1] ?? '');
      if (!code) continue;
      checkCommandSnippet(rendered, lineNumber, code, trackedFiles, packageScripts, problems);
      if (looksLikeRepositoryPath(code)) checkTrackedPath(lineNumber, code);
    }
    const withoutCode = line.replace(INLINE_CODE_RE, '');
    for (const match of withoutCode.matchAll(MARKDOWN_LINK_RE)) checkLink(lineNumber, match[1] ?? '');
    for (const match of withoutCode.matchAll(HTML_HREF_RE)) checkLink(lineNumber, match[1] ?? match[2] ?? '');
    if (rendered === 'NOTICE') {
      const withoutUrls = withoutCode.replace(/https?:\/\/\S+/gi, '');
      for (const piece of withoutUrls.split(/\s+/)) {
        const cleaned = piece.replace(/^[("'`]+/, '').replace(/[)"'`,.;:]+$/, '');
        if (looksLikeRepositoryPath(cleaned, true)) checkTrackedPath(lineNumber, cleaned);
      }
    }
  });
  return problems;
}

export const BOUNDARY_ALLOWLIST_PATH = 'scripts/repository_boundary_allowlist.json';
export const BOUNDARY_BASELINE_PATH = 'scripts/repository_boundary_baseline.json';
const BOUNDARY_CONTENT_EXEMPT = new Set([BOUNDARY_ALLOWLIST_PATH, BOUNDARY_BASELINE_PATH]);

export type BoundaryKind = 'path' | 'content' | 'data' | 'config';
export interface BoundaryHit {
  path: string;
  line: number;
  reason: string;
  match: string;
  kind: BoundaryKind;
}
export interface BoundaryAllowEntry {
  reason: string;
  glob: string;
  span: string;
}
export interface BoundaryExceeded {
  path: string;
  reason: string;
  count: number;
  baseline: number;
}
export interface BoundaryVerdict {
  hits: BoundaryHit[];
  strict: boolean;
  exceeded: BoundaryExceeded[];
  ok: boolean;
  problems: string[];
  summary: string | null;
}
export interface BoundaryConfig {
  allowlist: BoundaryAllowEntry[];
  baseline: Record<string, number> | null;
  configHits: BoundaryHit[];
}

const RUL = 'rul' + 'ing';
const NO_WORD_BEFORE = '(?<![\\p{L}\\p{N}_])';
const NO_WORD_AFTER = '(?![\\p{L}\\p{N}_])';
const MATCH_CLIP = 120;

function deployPolicyPattern(label: string): RegExp {
  const found = INTERNAL_TEXT_PATTERNS.find(([name]) => name === label);
  if (!found) throw new OperationError(`builder deploy policy no longer defines the pattern: ${label}`);
  const [, pattern] = found;
  return pattern.flags.includes('g') ? pattern : new RegExp(pattern.source, pattern.flags + 'g');
}

const MAINT = 'maint' + 'ainer';
const PRONOUNS = ['h' + 'e', 'hi' + 'm', 'hi' + 's', 'sh' + 'e', 'he' + 'r', 'he' + 'rs'].join('|');
const ISO_DATE = '20\\p{Nd}{2}-\\p{Nd}{2}-\\p{Nd}{2}';
const PRIVATE_IPV4 = '(?:10\\.\\p{Nd}{1,3}|192\\.168|172\\.(?:1[6-9]|2\\p{Nd}|3[01]))\\.\\p{Nd}{1,3}\\.\\p{Nd}{1,3}(?![\\p{N}.])';

export const BOUNDARY_PATH_RULES: ReadonlyArray<readonly [string, (folded: string[]) => boolean]> = [];

export const BOUNDARY_TEXT_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['maintainer wording', new RegExp(
    `${NO_WORD_BEFORE}${MAINT}s?(?:['\u2019]s|['\u2019])?[${SPACE}]+(?:${RUL}|decision|approval|dictation)s?${NO_WORD_AFTER}`, 'giu')],
  ['dated attribution', new RegExp(`${NO_WORD_BEFORE}${MAINT}s?['\u2019]?s?[${SPACE},:;(]*${ISO_DATE}`, 'giu')],
  ['agent process wording', new RegExp(`${NO_WORD_BEFORE}${'agent' + 'ic'}${NO_WORD_AFTER}`, 'giu')],
  ['dated quote', new RegExp(`${ISO_DATE}[:,)]?[ \\t]+\\(?["\\u201c]|${NO_WORD_BEFORE}(?:his|her)[ \\t]+${ISO_DATE}|${NO_WORD_BEFORE}(?:his|her|their)[ \\t]+words${NO_WORD_AFTER}|(?://|${LINE_START}[ \\t]*\\*)[^\\n"]*${ISO_DATE}[^\\n"]*["\\u201c]`, 'giu')],
  ['person in a comment', new RegExp(`(?://|${LINE_START}[ \\t]*\\*)[^\\n]*?${NO_WORD_BEFORE}(?:${PRONOUNS})${NO_WORD_AFTER}`, 'giu')],
  ['quoted feedback', new RegExp(`(?://|${LINE_START}[ \\t]*\\*)[^\\n"]*(?<=[\\s(:])["\\u201c](?=[^"\\u201d]{0,400}?${NO_WORD_BEFORE}(?:we|I|us|our|should|it's|don't|doesn't|isn't|that's)${NO_WORD_AFTER})(?:[^"\\u201d\\s]*\\s+){5}`, 'giu')],
  ['dated lane', new RegExp(`${ISO_DATE}[${SPACE}-]+${'la' + 'nes?'}${NO_WORD_AFTER}|${NO_WORD_BEFORE}${'la' + 'nes?'}[${SPACE}]+(?:of[${SPACE}]+|from[${SPACE}]+)?${ISO_DATE}`, 'giu')],
  ['private network endpoint', new RegExp(`(?:(?<=://)(?:${PRIVATE_IPV4})|${NO_WORD_BEFORE}(?:${PRIVATE_IPV4})(?=:\\p{Nd}))`, 'gu')],
  ['session reference', new RegExp(`${NO_WORD_BEFORE}${'sess' + 'ion'}s?[${SPACE}]+(?:id[${SPACE}]+|#)?[0-9a-f]{8}(?:-[0-9a-f]{4}){0,3}(?:-[0-9a-f]{12})?${NO_WORD_AFTER}`, 'giu')],
  ['lane identifier', deployPolicyPattern('review' + ' lane')],
  [`${RUL} reference`, deployPolicyPattern(`${RUL} reference`)],
];

const BOUNDARY_TEXT_PREFILTERS = new Map<string, RegExp>([
  ['lane identifier', new RegExp('l' + 'ane', 'i')],
  ['dated lane', new RegExp('l' + 'ane', 'i')],
  ['dated attribution', new RegExp(MAINT, 'i')],
  ['session reference', new RegExp('sess' + 'ion', 'i')],
]);

let scanTerms: PrivateTerms | null = null;
function activeTerms(): PrivateTerms {
  return scanTerms ?? privateTerms(ROOT);
}

function withRootTerms<T>(root: string, scan: () => T): T {
  const saved = scanTerms;
  scanTerms = privateTerms(root);
  try {
    return scan();
  } finally {
    scanTerms = saved;
  }
}

export const BOUNDARY_DATA_KEYS: readonly string[] = ['stepWhy', 'evidence', 'corrects', 'receipt'];
const WORKFLOW_KEY = 'internalWorkflow';
const GROUND_KEY = 'ground';
const REASON_KEY = 'reason';
const DATA_LOCATOR_RE = new RegExp(`(?<!\\\\)"(${[...BOUNDARY_DATA_KEYS, WORKFLOW_KEY, REASON_KEY].join('|')})"[${SPACE}]*:`, 'gu');

function clip(text: string): string {
  return text.length > MATCH_CLIP ? `${text.slice(0, MATCH_CLIP - 3)}...` : text;
}

function lineLocator(text: string): (index: number) => number {
  let starts: number[] | null = null;
  return index => {
    if (starts === null) {
      const built = [0];
      for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) built.push(at + 1);
      starts = built;
    }
    let low = 0;
    let high = starts.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((starts[middle] ?? 0) <= index) low = middle;
      else high = middle - 1;
    }
    return low + 1;
  };
}

export function boundaryPathHits(relative: string): BoundaryHit[] {
  const rendered = posix(relative);
  const folded = parts(relative).map(foldCase);
  return [...BOUNDARY_PATH_RULES, ...activeTerms().paths].filter(([, rule]) => rule(folded))
    .map(([reason]) => ({ path: rendered, line: 0, reason, match: rendered, kind: 'path' as const }));
}

function boundaryTextMatches(rendered: string, text: string, lineAt: (index: number) => number): Array<[BoundaryHit, number, number]> {
  const out: Array<[BoundaryHit, number, number]> = [];
  for (const [reason, pattern] of [...BOUNDARY_TEXT_PATTERNS, ...activeTerms().text]) {
    if (BOUNDARY_TEXT_PREFILTERS.get(reason)?.test(text) === false) continue;
    const claimed = out.length;
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      let taken = false;
      for (let index = 0; index < claimed; index++) {
        const earlier = out[index];
        if (earlier && earlier[1] <= start && start < earlier[2]) {
          taken = true;
          break;
        }
      }
      if (taken) continue;
      const hit: BoundaryHit = { path: rendered, line: lineAt(start), reason, match: clip(match[0]), kind: 'content' };
      out.push([hit, start, start + match[0].length]);
    }
  }
  return out;
}

export function isBoundaryDataPath(relative: string): boolean {
  const folded = foldCase(posix(relative));
  return folded.startsWith(DATA_DIR) && folded.endsWith('.json');
}

function nonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && trimText(value) !== '';
}

function plainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function boundaryDataHits(relative: string, text: string, lineAt: (index: number) => number = lineLocator(text)): BoundaryHit[] {
  if (!isBoundaryDataPath(relative)) return [];
  const rendered = posix(relative);
  const watched = [...BOUNDARY_DATA_KEYS, WORKFLOW_KEY, GROUND_KEY];
  if (!watched.some(key => text.includes(`"${key}"`))) return [];
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch {
    return [];
  }
  const dataKeys = new Set(BOUNDARY_DATA_KEYS);
  const stack: Array<[string | null, unknown, string, string]> = [[null, document, '', '']];
  const seen = new Map<string, number>();
  const found: Array<[string, number, BoundaryHit]> = [];
  while (stack.length) {
    const [key, value, up2, up] = stack.pop() as [string | null, unknown, string, string];
    if (key === null) {
      if (Array.isArray(value)) {
        for (let index = value.length - 1; index >= 0; index--) {
          const item: unknown = value[index];
          if (typeof item === 'object' && item !== null) stack.push([null, item, up, '#']);
        }
      } else if (plainObject(value)) {
        const keys = Object.keys(value);
        for (let index = keys.length - 1; index >= 0; index--) {
          const child = keys[index] ?? '';
          const item = value[child];
          if (typeof item === 'object' && item !== null) stack.push([null, item, up, child]);
          if (dataKeys.has(child) || child === WORKFLOW_KEY || child === REASON_KEY) stack.push([child, item, up2, up]);
        }
      }
      continue;
    }
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    if (dataKeys.has(key)) {
      found.push([key, occurrence, { path: rendered, line: 0, reason: `data key ${key}`, match: `"${key}"`, kind: 'data' }]);
    } else if (key === WORKFLOW_KEY && nonEmptyText(value)) {
      found.push([key, occurrence, { path: rendered, line: 0, reason: 'data internal workflow text', match: clip(value), kind: 'data' }]);
    } else if (key === REASON_KEY && up === GROUND_KEY && nonEmptyText(value)) {
      found.push([key, occurrence, { path: rendered, line: 0, reason: 'data ground reason text', match: clip(value), kind: 'data' }]);
    }
  }
  if (!found.length) return [];
  const spelled = new Map<string, number[]>();
  for (const match of text.matchAll(DATA_LOCATOR_RE)) {
    const name = match[1] ?? '';
    const list = spelled.get(name) ?? [];
    list.push(match.index);
    spelled.set(name, list);
  }
  return found.map(([name, occurrence, hit]) => {
    const at = spelled.get(name)?.[occurrence];
    return at === undefined ? hit : { ...hit, line: lineAt(at) };
  });
}

export function boundaryContentHits(
  relative: string, text: string, allowlist: readonly BoundaryAllowEntry[] = [], used?: Set<number>,
): BoundaryHit[] {
  const rendered = posix(relative);
  if (BOUNDARY_CONTENT_EXEMPT.has(rendered)) return [];
  const lineAt = lineLocator(text);
  const matches = boundaryTextMatches(rendered, text, lineAt);
  const hits: BoundaryHit[] = [];
  if (matches.length) {
    const spans: Array<[number, number, number]> = [];
    allowlist.forEach((entry, index) => {
      if (!entry.span || !fnmatch(rendered, entry.glob)) return;
      for (let at = text.indexOf(entry.span); at !== -1; at = text.indexOf(entry.span, at + 1)) {
        spans.push([at, at + entry.span.length, index]);
      }
    });
    for (const [hit, start, end] of matches) {
      const allowed = spans.find(([from, to]) => from <= start && end <= to);
      if (allowed) {
        used?.add(allowed[2]);
        continue;
      }
      hits.push(hit);
    }
  }
  hits.push(...boundaryDataHits(rendered, text, lineAt));
  return hits;
}

export function boundaryFileHits(
  relative: string, text: string | null, allowlist: readonly BoundaryAllowEntry[] = [], used?: Set<number>,
): BoundaryHit[] {
  const hits = boundaryPathHits(relative);
  if (text !== null) hits.push(...boundaryContentHits(relative, text, allowlist, used));
  return hits;
}

function configHit(file: string, reason: string, match: string): BoundaryHit {
  return { path: file, line: 0, reason, match: clip(match), kind: 'config' };
}

export function parseBoundaryAllowlist(text: string | null): [BoundaryAllowEntry[], BoundaryHit[]] {
  if (text === null) return [[], []];
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch (error) {
    return [[], [configHit(BOUNDARY_ALLOWLIST_PATH, 'invalid boundary allowlist', error instanceof Error ? error.message : String(error))]];
  }
  if (!Array.isArray(document)) return [[], [configHit(BOUNDARY_ALLOWLIST_PATH, 'invalid boundary allowlist', 'expected a list of entries')]];
  const entries: BoundaryAllowEntry[] = [];
  const problems: BoundaryHit[] = [];
  document.forEach((entry: unknown, index) => {
    if (plainObject(entry) && nonEmptyText(entry['reason']) && nonEmptyText(entry['glob'])
      && typeof entry['span'] === 'string' && entry['span'] !== '') {
      entries.push({ reason: entry['reason'], glob: entry['glob'], span: entry['span'] });
    } else {
      problems.push(configHit(BOUNDARY_ALLOWLIST_PATH, 'invalid boundary allowlist entry',
        `entry ${index} needs non-empty reason, glob and span strings`));
    }
  });
  return [entries, problems];
}

export function parseBoundaryBaseline(text: string | null): [Record<string, number> | null, BoundaryHit[]] {
  if (text === null) return [null, []];
  let document: unknown;
  try {
    document = JSON.parse(text) as unknown;
  } catch (error) {
    return [null, [configHit(BOUNDARY_BASELINE_PATH, 'invalid boundary baseline', error instanceof Error ? error.message : String(error))]];
  }
  if (!plainObject(document)) return [null, [configHit(BOUNDARY_BASELINE_PATH, 'invalid boundary baseline', 'expected an object')]];
  const baseline: Record<string, number> = {};
  const problems: BoundaryHit[] = [];
  for (const [key, count] of Object.entries(document)) {
    if (key.includes('\t') && typeof count === 'number' && Number.isInteger(count) && count >= 0) baseline[key] = count;
    else problems.push(configHit(BOUNDARY_BASELINE_PATH, 'invalid boundary baseline entry', key));
  }
  return [baseline, problems];
}

export function loadBoundaryConfig(read: (relative: string) => string | null): BoundaryConfig {
  const [allowlist, allowProblems] = parseBoundaryAllowlist(read(BOUNDARY_ALLOWLIST_PATH));
  const [baseline, baselineProblems] = parseBoundaryBaseline(read(BOUNDARY_BASELINE_PATH));
  return { allowlist, baseline, configHits: [...allowProblems, ...baselineProblems] };
}

function privateTermHits(): BoundaryHit[] {
  const terms = activeTerms();
  return terms.problems.map(problem => configHit(terms.source ?? '.', 'private term list unusable', problem));
}

export function staleAllowlistHits(allowlist: readonly BoundaryAllowEntry[], used: ReadonlySet<number>): BoundaryHit[] {
  return allowlist.flatMap((entry, index) => (used.has(index) ? [] : [
    configHit(BOUNDARY_ALLOWLIST_PATH, 'stale boundary allowlist entry', `${entry.glob}: ${entry.span}`),
  ]));
}

export function boundaryKey(hit: Pick<BoundaryHit, 'path' | 'reason'>): string {
  return `${hit.path}\t${hit.reason}`;
}

export function boundaryBaselineCounts(hits: readonly BoundaryHit[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const hit of hits) {
    if (hit.kind !== 'content' && hit.kind !== 'data') continue;
    counts.set(boundaryKey(hit), (counts.get(boundaryKey(hit)) ?? 0) + 1);
  }
  const out: Record<string, number> = {};
  for (const key of [...counts.keys()].sort(compareCodePoints)) out[key] = counts.get(key) ?? 0;
  return out;
}

function compareHits(left: BoundaryHit, right: BoundaryHit): number {
  if (left.path !== right.path) return left.path < right.path ? -1 : 1;
  if (left.line !== right.line) return left.line - right.line;
  return left.reason < right.reason ? -1 : left.reason > right.reason ? 1 : 0;
}

export function evaluateBoundary(
  hits: readonly BoundaryHit[], baseline: Record<string, number> | null, scope: ReadonlySet<string> | null = null,
): BoundaryVerdict {
  const sorted = [...hits].sort(compareHits);
  const problems: string[] = [];
  const counts = new Map<string, { count: number; first: BoundaryHit }>();
  for (const hit of sorted) {
    if (hit.kind === 'path') problems.push(`repository boundary: ${hit.reason}: ${hit.path}`);
    else if (hit.kind === 'config') problems.push(`repository boundary: ${hit.reason} in ${hit.path}: ${hit.match}`);
    else {
      const key = boundaryKey(hit);
      const row = counts.get(key);
      if (row) row.count += 1;
      else counts.set(key, { count: 1, first: hit });
    }
  }
  const exceeded: BoundaryExceeded[] = [];
  for (const [key, { count, first }] of counts) {
    const allowed = baseline?.[key] ?? 0;
    if (count <= allowed) continue;
    exceeded.push({ path: first.path, reason: first.reason, count, baseline: allowed });
    problems.push(`repository boundary: ${first.reason} in ${first.path}: ${count} hit(s) over a baseline of ${allowed}, `
      + `first at line ${first.line}: ${show(first.match)}`);
  }
  let summary: string | null = null;
  if (baseline !== null) {
    let remaining = 0;
    let pairs = 0;
    let below = 0;
    const files = new Set<string>();
    for (const [key, allowed] of Object.entries(baseline)) {
      const file = key.slice(0, key.indexOf('\t'));
      if (scope !== null && !scope.has(file)) continue;
      const count = Math.min(counts.get(key)?.count ?? 0, allowed);
      if (count < allowed) below += 1;
      if (!count) continue;
      remaining += count;
      pairs += 1;
      files.add(file);
    }
    summary = `repository boundary baseline: ${remaining} hit(s) remain in ${files.size} file(s) across ${pairs} path/reason pair(s)`
      + (below ? `, ${below} pair(s) now below baseline (tighten with --write-boundary-baseline)` : '');
  }
  return { hits: sorted, strict: baseline === null, exceeded, ok: problems.length === 0, problems, summary };
}

export function boundaryWorktreePaths(root: string): Set<string> | null {
  try {
    const raw = gitBytes(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard');
    return new Set(raw.toString('utf8').split('\0').filter(Boolean).map(posix));
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return null;
  }
}

function worktreeReader(root: string): (relative: string) => string | null {
  return relative => {
    const full = path.join(root, relative);
    if (!isFilePath(full)) return null;
    try {
      return readText(full);
    } catch {
      return null;
    }
  };
}

function stagedReader(root: string): (relative: string) => string | null {
  return relative => {
    try {
      return normalizeNewlines(decodeUtf8(gitBytes(root, 'cat-file', 'blob', `:./${relative}`)));
    } catch {
      return null;
    }
  };
}

export function lenientText(data: Uint8Array): string {
  return normalizeNewlines(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'));
}

export interface ScannedText { text: string | null; skipped: string | null }

export function textSkipReason(size: number): string | null {
  return size > MAX_TEXT_SCAN ? `${size} bytes is over the ${MAX_TEXT_SCAN} byte scan limit` : null;
}

function scannedText(full: string, relative: string, size: number): ScannedText {
  const suffix = foldCase(pathSuffix(pathName(relative)));
  if (!TEXT_SUFFIXES.has(suffix)) return { text: null, skipped: null };
  const tooLarge = textSkipReason(size);
  if (tooLarge !== null) return { text: null, skipped: tooLarge };
  try {
    return { text: lenientText(fs.readFileSync(full)), skipped: null };
  } catch (error) {
    return { text: null, skipped: `unreadable: ${error instanceof Error ? error.message : String(error)}` };
  }
}

function skippedHit(relative: string, reason: string): BoundaryHit {
  return configHit(relative, 'text file not scanned', reason);
}

export function boundaryTreeScan(root: string = ROOT): { verdict: BoundaryVerdict; files: number; counts: Record<string, number> } {
  return withRootTerms(root, () => {
    const config = loadBoundaryConfig(worktreeReader(root));
    config.configHits.push(...privateTermHits());
    const listed = boundaryWorktreePaths(root);
    const relatives = listed !== null ? [...listed].sort(compareCodePoints) : repositoryFiles(root).map(entry => entry.relative);
    const hits: BoundaryHit[] = [...config.configHits];
    const used = new Set<number>();
    let files = 0;
    for (const relative of relatives) {
      const full = path.join(root, relative);
      const stat = statKind(full);
      if (!stat?.isFile()) continue;
      files += 1;
      const scanned = scannedText(full, relative, stat.size);
      if (scanned.skipped !== null) hits.push(skippedHit(relative, scanned.skipped));
      hits.push(...boundaryFileHits(relative, scanned.text, config.allowlist, used));
    }
    hits.push(...staleAllowlistHits(config.allowlist, used));
    return { verdict: evaluateBoundary(hits, config.baseline), files, counts: boundaryBaselineCounts(hits) };
  });
}

export function boundaryStagedScan(root: string = ROOT): { verdict: BoundaryVerdict; files: number } {
  return withRootTerms(root, () => {
    let indexNames: string[];
    let names: string[];
    try {
      indexNames = gitBytes(root, 'ls-files', '-z').toString('utf8').split('\0').filter(Boolean);
      names = gitBytes(root, 'diff', '--cached', '--name-only', '--relative', '--diff-filter=ACMR', '-z').toString('utf8').split('\0').filter(Boolean);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      const hit = configHit('.', 'unable to inspect staged paths', error.message);
      return { verdict: evaluateBoundary([hit], null), files: 0 };
    }
    const config = loadBoundaryConfig(stagedReader(root));
    config.configHits.push(...privateTermHits());
    const hits: BoundaryHit[] = [...config.configHits];
    for (const name of indexNames) hits.push(...boundaryPathHits(name));
    const scope = new Set<string>();
    for (const name of names) {
      const relative = posix(name);
      const { text, skipped } = stagedScannedText(root, relative);
      if (skipped !== null) hits.push(skippedHit(relative, skipped));
      if (text === null) continue;
      scope.add(relative);
      hits.push(...boundaryContentHits(relative, text, config.allowlist));
    }
    return { verdict: evaluateBoundary(hits, config.baseline, scope), files: names.length };
  });
}

function stagedTextBytes(root: string, relative: string): Buffer {
  return gitBytes(root, 'cat-file', 'blob', `:./${relative}`);
}

function stagedScannedText(root: string, relative: string): ScannedText {
  const suffix = foldCase(pathSuffix(pathName(relative)));
  if (!TEXT_SUFFIXES.has(suffix)) return { text: null, skipped: null };
  try {
    const raw = trimText(gitBytes(root, 'cat-file', '-s', `:./${relative}`).toString('latin1'));
    if (!/^\d+$/.test(raw)) return { text: null, skipped: `git cat-file gave no size: ${JSON.stringify(raw)}` };
    const tooLarge = textSkipReason(Number(raw));
    if (tooLarge !== null) return { text: null, skipped: tooLarge };
    return { text: lenientText(stagedTextBytes(root, relative)), skipped: null };
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return { text: null, skipped: `unreadable: ${error.message}` };
  }
}

export function boundaryBaselineText(counts: Record<string, number>): string {
  return `${JSON.stringify(counts, null, 2)}\n`;
}

function joinPath(directory: string, name: string): string {
  if (!directory) return name;
  const separators = WINDOWS ? ['\\', '/', ':'] : ['/'];
  return separators.some(separator => directory.endsWith(separator)) ? directory + name : directory + path.sep + name;
}

function executableFile(candidate: string): boolean {
  try {
    if (fs.statSync(candidate).isDirectory()) return false;
    if (!WINDOWS) fs.accessSync(candidate, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function which(command: string): string | null {
  const split = WINDOWS ? Math.max(command.lastIndexOf('\\'), command.lastIndexOf('/')) : command.lastIndexOf('/');
  const head = split >= 0 ? command.slice(0, split + 1) : '';
  const directory = head.replace(/[\\/]+$/, '') || head;
  const name = split >= 0 ? command.slice(split + 1) : command;
  let directories: string[];
  if (directory) directories = [directory];
  else {
    const searchPath = process.env['PATH'] ?? (WINDOWS ? '' : '/bin:/usr/bin');
    if (!searchPath) return null;
    directories = searchPath.split(path.delimiter);
    if (WINDOWS && process.env['NoDefaultCurrentDirectoryInExePath'] === undefined) directories.unshift('.');
  }
  let files = [name];
  if (WINDOWS) {
    const extensions = (process.env['PATHEXT'] || '.COM;.EXE;.BAT;.CMD;.VBS;.JS;.WS;.MSC')
      .split(path.delimiter).filter(Boolean).map(extension => extension.replace(/\.+$/, ''));
    files = extensions.map(extension => name + extension);
    if (extensions.some(extension => name.toUpperCase().endsWith(extension.toUpperCase()))) files.unshift(name);
  }
  const seen = new Set<string>();
  for (const entry of directories) {
    const key = WINDOWS ? entry.replace(/\//g, '\\').toLowerCase() : entry;
    if (seen.has(key)) continue;
    seen.add(key);
    for (const file of files) {
      const candidate = joinPath(entry, file);
      if (executableFile(candidate)) return candidate;
    }
  }
  return null;
}

export function gitExecutable(): string {
  const found = which('git');
  if (found) return found;
  if (WINDOWS) {
    const programFiles = process.env['ProgramFiles'];
    if (programFiles) {
      const candidate = path.join(programFiles, 'Git', 'cmd', 'git.exe');
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
  }
  throw new OperationError('Git executable not found');
}

export function pythonCommand(): string[] | null {
  for (const [name, ...args] of [['python'], ['python3'], ['py', '-3']] as const) {
    const found = which(name);
    if (found) return [found, ...args];
  }
  return null;
}

export function gitBytes(root: string, ...args: string[]): Buffer {
  let git: string;
  try {
    git = gitExecutable();
  } catch (error) {
    throw new OperationError(error instanceof Error ? error.message : String(error));
  }
  const result = spawnSync(git, args, { cwd: root, maxBuffer: 2 ** 32, windowsHide: true });
  if (result.error) throw new OperationError(result.error.message);
  if (result.status !== 0) {
    const rendered = trimText(result.stderr.toString('utf8'));
    throw new OperationError(rendered || `git ${args.join(' ')} exited with status ${result.status}`);
  }
  return result.stdout;
}

type SyntaxJob = { path: string; filename: string } | { text: string; filename: string };

const SYNTAX_SCRIPT = [
  'import ast, json, sys',
  'from pathlib import Path',
  'jobs = json.loads(sys.stdin.buffer.read().decode("utf-8"))',
  'out = []',
  'for job in jobs:',
  '    if "path" in job:',
  '        try:',
  '            ast.parse(Path(job["path"]).read_text(encoding="utf-8"), filename=job["filename"])',
  '            out.append(None)',
  '        except (OSError, UnicodeError, SyntaxError) as exc:',
  '            out.append(str(exc))',
  '    else:',
  '        try:',
  '            ast.parse(job["text"], filename=job["filename"])',
  '            out.append(None)',
  '        except SyntaxError as exc:',
  '            out.append(str(exc))',
  'sys.stdout.buffer.write(json.dumps(out).encode("utf-8"))',
].join('\n');

export function pythonSyntaxErrors(jobs: SyntaxJob[]): Array<string | null> {
  if (!jobs.length) return [];
  const python = pythonCommand();
  if (!python) {
    process.stderr.write('Python syntax not checked: no Python interpreter found\n');
    return jobs.map(() => null);
  }
  const [executable, ...args] = python as [string, ...string[]];
  const result = spawnSync(executable, [...args, '-B', '-c', SYNTAX_SCRIPT], {
    input: JSON.stringify(jobs), maxBuffer: 2 ** 30, windowsHide: true,
    stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new OperationError(`Python syntax check failed (${result.status})`);
  const answers = JSON.parse(result.stdout.toString('utf8')) as unknown;
  if (!Array.isArray(answers) || answers.length !== jobs.length) throw new OperationError('Python syntax check answered badly');
  return answers.map(answer => (typeof answer === 'string' ? answer : null));
}

function homeName(): string {
  return foldCase(path.basename(os.homedir()));
}

function isUnicodeError(error: unknown): error is Error {
  return error instanceof Error && error.constructor === InvalidUtf8Error;
}

export function stagedProblems(root: string = ROOT): [string[], number, BoundaryVerdict | null] {
  const problems: string[] = [];
  const home = homeName();
  let rawPaths: Buffer;
  let rawIndexPaths: Buffer;
  try {
    rawPaths = gitBytes(root, 'diff', '--cached', '--name-only', '--relative', '--diff-filter=ACMR', '-z');
    rawIndexPaths = gitBytes(root, 'ls-files', '-z');
  } catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return [[`unable to inspect staged paths: ${error.message}`], 0, null];
  }
  const names = rawPaths.toString('utf8').split('\0').filter(Boolean);
  const indexNames = rawIndexPaths.toString('utf8').split('\0').filter(Boolean);
  for (const name of indexNames) problems.push(...relativePathFindings(name));
  for (const item of REQUIRED_FILES) {
    try {
      gitBytes(root, 'cat-file', '-e', `:./${item}`);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      problems.push(`missing required staged file: ${item}`);
    }
  }
  try {
    const stagedGitignore = decodeUtf8(gitBytes(root, 'cat-file', 'blob', ':./.gitignore'));
    const stagedAttributes = decodeUtf8(gitBytes(root, 'cat-file', 'blob', ':./.gitattributes'));
    problems.push(...repositoryPolicyFileFindings(stagedGitignore, stagedAttributes));
  } catch (error) {
    if (!(error instanceof OperationError) && !isUnicodeError(error)) throw error;
    problems.push(`unable to inspect staged repository policy files: ${error.message}`);
  }

  const readStaged = stagedReader(root);
  const [projectNames, projectNameConfigProblems] = loadProjectNames(root);
  problems.push(...projectNameConfigProblems);

  const syntaxJobs: Array<{ text: string; filename: string }> = [];
  const syntaxAt: number[] = [];
  for (const name of names) {
    const relative = posix(name);
    const indexRef = `:./${relative}`;
    let size: number;
    try {
      const raw = trimText(gitBytes(root, 'cat-file', '-s', indexRef).toString('latin1'));
      if (!/^[+-]?\d+$/.test(raw)) throw new OperationError(`git cat-file gave no size for ${relative}: ${JSON.stringify(raw)}`);
      size = Number(raw);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      problems.push(`unable to inspect staged file: ${relative}: ${error.message}`);
      continue;
    }
    if (size > GITHUB_FILE_LIMIT) problems.push(`staged file exceeds GitHub 100 MiB limit: ${relative} (${size} bytes)`);

    const suffix = foldCase(pathSuffix(pathName(name)));
    const tooLarge = TEXT_SUFFIXES.has(suffix) ? textSkipReason(size) : null;
    if (tooLarge !== null) problems.push(`staged text file not scanned: ${relative}: ${tooLarge}`);
    const needsContent = TEXT_SUFFIXES.has(suffix) && tooLarge === null;
    if (!needsContent) continue;
    let payload: Buffer;
    try {
      payload = gitBytes(root, 'cat-file', 'blob', indexRef);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      problems.push(`unable to read staged file: ${relative}: ${error.message}`);
      continue;
    }
    const text = lenientText(payload);
    if (suffix === '.py') {
      syntaxAt.push(problems.length);
      syntaxJobs.push({ text, filename: relative });
      problems.push('');
    }
    problems.push(...textContentFindings(relative, text, home));
    if (projectNames !== null) problems.push(...projectNameFindings(relative, text, projectNames));
  }
  const trackedStaged = new Set(indexNames.map(posix));
  const stagedDirs = directoriesOf(trackedStaged);
  const stagedScripts = parsePackageScripts(readStaged('package.json'));
  for (const relative of [...trackedStaged].sort(compareCodePoints)) {
    if (!isCheckedDocument(relative)) continue;
    const text = readStaged(relative);
    if (text !== null) problems.push(...documentReferenceFindings(relative, text, trackedStaged, stagedScripts, readStaged, stagedDirs));
  }
  const syntax = pythonSyntaxErrors(syntaxJobs);
  syntaxJobs.forEach((job, index) => {
    const error = syntax[index];
    if (error) problems[syntaxAt[index] ?? 0] = `staged Python syntax error: ${job.filename}: ${error}`;
  });
  const { verdict } = boundaryStagedScan(root);
  problems.push(...verdict.problems);
  return [problems.filter(Boolean), names.length, verdict];
}

export interface TreeEntry {
  full: string;
  relative: string;
  isDir: boolean;
  isFile: boolean;
  isSymlink: boolean;
}

function statKind(full: string): fs.Stats | null {
  try {
    return fs.statSync(full);
  } catch {
    return null;
  }
}

export function walkTree(root: string, prune: (relativeParts: string[]) => boolean = () => false): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const active = new Set<string>();
  const visit = (directory: string, relativeParts: string[]): void => {
    let real: string;
    try {
      real = fs.realpathSync.native(directory);
    } catch {
      return;
    }
    const key = WINDOWS ? real.toLowerCase() : real;
    if (active.has(key)) return;
    active.add(key);
    let dirents: fs.Dirent[] = [];
    try {
      dirents = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      dirents = [];
    }
    for (const dirent of dirents) {
      const full = path.join(directory, dirent.name);
      const childParts = [...relativeParts, dirent.name];
      const link = dirent.isSymbolicLink();
      const target = link ? statKind(full) : null;
      const isDir = link ? Boolean(target?.isDirectory()) : dirent.isDirectory();
      const isFile = link ? Boolean(target?.isFile()) : dirent.isFile();
      entries.push({ full, relative: childParts.join('/'), isDir, isFile, isSymlink: link && !isDir });
      if (isDir && !prune(childParts)) visit(full, childParts);
    }
    active.delete(key);
  };
  visit(root, []);
  return entries;
}

function repositoryFiles(root: string): TreeEntry[] {
  const all = walkTree(root, relativeParts => {
    const last = relativeParts.at(-1) ?? '';
    return LOCAL_DEPENDENCY_DIRS.has(last) || last === '.git' || (relativeParts.length === 1 && LOCAL_CACHE_ROOT_DIRS.has(last))
      || relativeParts.join('/') === LOCAL_PROJECT_DIR;
  });
  const nested = all.filter(entry => entry.relative !== '.git' && entry.relative.endsWith('/.git'))
    .map(entry => entry.relative.slice(0, -'/.git'.length));
  return all.filter(entry => {
    if (!entry.isFile) return false;
    const entryParts = entry.relative.split('/');
    if (entryParts.includes('.git')) return false;
    if (entryParts.some(part => LOCAL_DEPENDENCY_DIRS.has(part))) return false;
    if (entryParts.length > 1 && LOCAL_CACHE_ROOT_DIRS.has(entryParts[0] ?? '')) return false;
    if (entry.relative.startsWith(LOCAL_PROJECT_DIR + '/')) return false;
    return !nested.some(prefix => entry.relative.startsWith(prefix + '/'));
  });
}

function isFilePath(target: string): boolean {
  return Boolean(statKind(target)?.isFile());
}

function rootGlob(root: string, pattern: RegExp): string[] {
  return fs.readdirSync(root).filter(name => pattern.test(name));
}

export function treeProblems(root: string = ROOT): {
  problems: string[]; files: number; bytes: number; glbs: number; boundary: BoundaryVerdict;
} {
  const problems: string[] = [];
  const files = repositoryFiles(root);
  const home = homeName();

  for (const item of REQUIRED_FILES) {
    if (!isFilePath(path.join(root, item))) problems.push(`missing required file: ${item}`);
  }

  const attributesPath = path.join(root, '.gitattributes');
  const gitignorePath = path.join(root, '.gitignore');
  if (isFilePath(attributesPath) && isFilePath(gitignorePath)) {
    const lenient = (target: string): string => lenientText(fs.readFileSync(target));
    problems.push(...repositoryPolicyFileFindings(lenient(gitignorePath), lenient(attributesPath)));
  }

  const flags = WINDOWS ? 'si' : 's';
  for (const name of rootGlob(root, new RegExp('^studio_.*\\.py$', flags))) {
    problems.push(`backend module must live under server/: ${name}`);
  }
  for (const name of rootGlob(root, new RegExp('^test_.*\\.py$', flags))) {
    problems.push(`Python test must live under tests/: ${name}`);
  }

  const registryPath = builderFile(root, 'registry');
  if (isFilePath(registryPath)) {
    try {
      const registry = parse(readText(registryPath));
      for (const item of projectFiles(registry)) {
        if (!isFilePath(path.resolve(root, item))) problems.push(`registry target missing: ${item}`);
      }
    } catch (error) {
      const caught = error instanceof Error && (error.constructor === InvalidJsonError || error.constructor === InvalidUtf8Error || error.constructor === NotAnObjectError);
      if (!caught && !(error instanceof Error && 'errno' in error)) throw error;
      problems.push(`invalid dataset registry: ${(error).message}`);
    }
  }

  const read = worktreeReader(root);
  const tracked = boundaryWorktreePaths(root);
  const [projectNames, projectNameConfigProblems] = loadProjectNames(root);
  problems.push(...projectNameConfigProblems);

  const syntaxJobs: Array<{ path: string; filename: string }> = [];
  const syntaxAt: number[] = [];
  let bytes = 0;
  let glbs = 0;
  for (const entry of files) {
    const relative = entry.relative;
    problems.push(...relativePathFindings(relative));
    if (entry.isSymlink) problems.push(`symbolic link present: ${relative}`);
    const size = fs.statSync(entry.full).size;
    bytes += size;
    if (size > GITHUB_FILE_LIMIT) problems.push(`file exceeds GitHub 100 MiB limit: ${relative} (${size} bytes)`);
    const suffix = foldCase(pathSuffix(pathName(relative)));
    if (suffix === '.glb') glbs += 1;
    if (suffix === '.glb' && size <= 2048
      && fs.readFileSync(entry.full).toString('latin1').startsWith('version https://git-lfs.github.com/spec/v1\n')) {
      problems.push(`Git LFS pointer instead of the file: ${relative}`);
    }
    if (suffix === '.py') {
      syntaxAt.push(problems.length);
      syntaxJobs.push({ path: entry.full, filename: relative });
      problems.push('');
    }
    if (!TEXT_SUFFIXES.has(suffix)) continue;
    const scanned = scannedText(entry.full, relative, size);
    if (scanned.skipped !== null) problems.push(`text file not scanned: ${relative}: ${scanned.skipped}`);
    if (scanned.text !== null) {
      problems.push(...textContentFindings(relative, scanned.text, home));
      if (projectNames !== null && (tracked === null || tracked.has(relative))) {
        problems.push(...projectNameFindings(relative, scanned.text, projectNames));
      }
    }
  }
  const trackedFiles = tracked !== null
    ? new Set([...tracked].filter(rel => isFilePath(path.join(root, rel))))
    : new Set(files.map(entry => entry.relative));
  const trackedDirs = directoriesOf(trackedFiles);
  const packageScripts = parsePackageScripts(read('package.json'));
  for (const relative of [...trackedFiles].sort(compareCodePoints)) {
    if (!isCheckedDocument(relative)) continue;
    const text = read(relative);
    if (text !== null) problems.push(...documentReferenceFindings(relative, text, trackedFiles, packageScripts, read, trackedDirs));
  }
  const syntax = pythonSyntaxErrors(syntaxJobs);
  syntaxJobs.forEach((job, index) => {
    const error = syntax[index];
    if (error) problems[syntaxAt[index] ?? 0] = `Python syntax error: ${job.filename}: ${error}`;
  });
  const boundary = boundaryTreeScan(root).verdict;
  problems.push(...boundary.problems);
  return { problems: problems.filter(Boolean), files: files.length, bytes, glbs, boundary };
}

function boundaryMain(root: string, staged: boolean, json: boolean): number {
  const { verdict, files } = staged ? boundaryStagedScan(root) : boundaryTreeScan(root);
  if (json) {
    console.log(JSON.stringify({
      hits: verdict.hits.map(({ path: file, line, reason, match }) => ({ path: file, line, reason, match })),
      strict: verdict.strict,
      exceeded: verdict.exceeded,
      ok: verdict.ok,
    }));
    return verdict.ok ? 0 : 1;
  }
  console.log(`${staged ? 'staged' : 'boundary'} files: ${files}`);
  console.log(`boundary hits: ${verdict.hits.length}${verdict.strict ? ' (strict, no baseline)' : ''}`);
  if (verdict.summary) console.log(verdict.summary);
  if (!verdict.ok) {
    console.log('REPOSITORY BOUNDARY CHECK FAIL');
    for (const problem of [...new Set(verdict.problems)].sort(compareCodePoints)) console.log(`  - ${problem}`);
    return 1;
  }
  console.log('REPOSITORY BOUNDARY CHECK PASS');
  return 0;
}

function writeBoundaryBaseline(root: string): number {
  const { verdict, counts } = boundaryTreeScan(root);
  const target = path.join(root, BOUNDARY_BASELINE_PATH);
  fs.writeFileSync(target, boundaryBaselineText(counts), 'utf8');
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  console.log(`wrote ${BOUNDARY_BASELINE_PATH}: ${total} hit(s) across ${Object.keys(counts).length} path/reason pair(s)`);
  for (const hit of verdict.hits) {
    if (hit.kind === 'path' || hit.kind === 'config') console.log(`  never ratcheted, still failing: ${hit.reason}: ${hit.path}`);
  }
  return 0;
}

export function main(argv: string[], root: string = ROOT): number {
  const args = new CliParser('check_repository.ts', 'Check repository packaging, privacy boundaries, and staged content.')
    .option('--staged', { action: 'store_true', help: 'inspect exact staged paths and blobs' })
    .option('--boundary', { action: 'store_true', help: 'run only the repository boundary layer' })
    .option('--json', { action: 'store_true', help: 'with --boundary: print the boundary verdict as JSON' })
    .option('--write-boundary-baseline', {
      action: 'store_true', help: `regenerate ${BOUNDARY_BASELINE_PATH} from the current worktree`,
    })
    .parse(argv);
  if (args['write_boundary_baseline']) return writeBoundaryBaseline(root);
  if (args['boundary'] || args['json']) return boundaryMain(root, Boolean(args['staged']), Boolean(args['json']));
  if (args['staged']) {
    const [problems, count, boundary] = stagedProblems(root);
    console.log(`staged files: ${count}`);
    if (boundary?.summary) console.log(boundary.summary);
    if (problems.length) {
      console.log('STAGED REPOSITORY CHECK FAIL');
      for (const problem of [...new Set(problems)].sort(compareCodePoints)) console.log(`  - ${problem}`);
      return 1;
    }
    console.log('STAGED REPOSITORY CHECK PASS');
    return 0;
  }
  const { problems, files, bytes, glbs, boundary } = treeProblems(root);
  console.log(`repository files: ${files}`);
  console.log(`repository bytes: ${bytes}`);
  console.log(`GLB files: ${glbs}`);
  if (boundary.summary) console.log(boundary.summary);
  if (problems.length) {
    console.log('REPOSITORY CHECK FAIL');
    for (const problem of [...new Set(problems)].sort(compareCodePoints)) console.log(`  - ${problem}`);
    return 1;
  }
  console.log('REPOSITORY CHECK PASS');
  return 0;
}

runCli(import.meta.url, argv => main(argv));

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fnmatch, INTERNAL_TEXT_PATTERNS } from '../pipeline/builder_deploy_policy.ts';
import { privateTerms, type PrivateTerms } from '../pipeline/private_terms.ts';
import { CliParser, runCli } from '../server/cli_args.ts';
import { compareCodePoints, isObject, kindOf, show } from '../server/json_value.ts';
import { foldCase, splitLines, trimText, WHITESPACE } from '../server/text.ts';
import { errorText, NotAnObjectError, OperationError } from '../server/errors.ts';
import { isFile, normalizeNewlines, readText, which, WINDOWS } from '../server/files.ts';
export { which };
import { decodeUtf8, InvalidJsonError, InvalidUtf8Error, parse, type JsonValue } from '../server/storage_json.ts';
import { BUILDER_FILES, DATA_DIR, PRIVATE_DIR, PROJECT_FILE_KINDS, builderFile, spec } from '../server/project_files.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const MAX_TEXT_SCAN = 25 * 1024 * 1024;
export const ALLOWED_MARKDOWN_PATHS = new Set(['README.md', 'AGENTS.md', '.github/CONTRIBUTING.md', '.github/pull_request_template.md', '.github/SECURITY.md', 'docs/AUTHORING.md']);
export const REQUIRED_GITIGNORE_LINES = new Set(['**/.*', '/.githooks/*', '!/.githooks/pre-commit']);
export const LOCAL_NOTES_NAMES = new Set(['graph.notes.json']);
export const PROJECT_NAMES_ENV = 'BUILDER_PROJECT_NAMES';
export const BOUNDARY_ALLOWLIST_PATH = 'scripts/repository_boundary_allowlist.json';
export const BOUNDARY_BASELINE_PATH = 'scripts/repository_boundary_baseline.json';
export const LEGACY_MODULES_PATH = 'scripts/legacy_project_modules.json';
export const BOUNDARY_DATA_KEYS: readonly string[] = ['stepWhy', 'evidence', 'corrects', 'receipt'];

const GITHUB_FILE_LIMIT = 100 * 1024 * 1024, ROOT_REVIEW_RULES_FILE = 'AGENTS.md';
const TEXT_SUFFIXES = new Set(['.css', '.csv', '.html', '.js', '.json', '.md', '.mjs', '.mts', '.py', '.svg', '.txt', '.ts', '.yml', '.yaml']);
const ALLOWED_ROOT_DIRS = new Set(['.github', '.githooks', '_design', 'assets', 'builder', 'core', 'docs', 'pipeline', 'scripts', 'server', 'sites', 'tests', 'themes', 'types', DATA_DIR.slice(0, -1)]);
const ALLOWED_ROOT_FILES = new Set(['.gitattributes', '.gitignore', 'license', 'notice', 'package-lock.json', 'eslint.config.js', 'package.json', 'pnpm-lock.yaml', 'pyproject.toml', 'readme.md', 'tsconfig.json', 'tsconfig.node.json', 'tsconfig.tests.json']);
const FORBIDDEN_PARTS = new Set(['.transactions', '_backup', '_history', '_work', '__pycache__']);
const LOCAL_DEPENDENCY_DIRS = new Set(['.venv', 'node_modules']);
const LOCAL_CACHE_ROOT_DIRS = new Set(['.impeccable']);
const LOCAL_WORKFLOW_PARTS = new Set(['agents', 'conversation-exports', 'conversation_exports', 'prompts', 'session-notes', 'session_notes', 'skills', 'task-notes', 'task_notes', 'transcripts', 'workspace-claims', 'workspace-snapshots', 'workspace_claims', 'workspace_snapshots']);
const LOCAL_WORKFLOW_NAMES = new Set(['agents.md', 'prompt.md', 'prompts.md', 'session.md', 'skill.md', 'task.md', 'tasks.md', 'transcript.md']);
const ALLOWED_HIDDEN_PATHS = new Set(['.gitattributes', '.gitignore', '.githooks/pre-commit', `${DATA_DIR}.gitkeep`]);
const REQUIRED_FILES = ['.githooks/pre-commit', 'scripts/serve.ts', 'scripts/install_git_hooks.ts', 'builder/builder.html', 'server/studio_app.ts', 'scripts/run_js_tests.ts', 'docs/AUTHORING.md', BUILDER_FILES.registry, LEGACY_MODULES_PATH, 'assets/monolith-ui-contracts.css', 'assets/monolith-ui-primitives.css', 'assets/monolith-ui-primitives.ts'] as const;
const SENSITIVE_NAMES = new Set(['credentials.json', 'secrets.json']);
const FORBIDDEN_SUFFIXES = new Set(['.log', '.orig', '.rej', '.tmp']);

const SPACE = WHITESPACE.slice(1, -1), WORD = '[\\p{L}\\p{N}_]';
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;
const LINE_START = '(?:(?<![\\s\\S])|(?<=\\n))', LINE_END = '(?=\\n|(?![\\s\\S]))';
const LOCAL_USER_PATH_RE = new RegExp(`[A-Za-z]:[/\\\\]Users[/\\\\]([^/\\\\${SPACE}"']+)`, 'giu');
const PRIVATE_KEY_MARKER = ['BEGIN', 'PRIVATE', 'KEY'].join(' ');
const SECRET_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['private key block', new RegExp('-'.repeat(5) + 'BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY' + '-'.repeat(5), 'u')],
  ['GitHub token', new RegExp(`${BOUNDARY}(?:${'g' + 'h[pousr]_'}[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})${BOUNDARY}`, 'u')],
  ['OpenAI API key', new RegExp(`${BOUNDARY}sk-(?:proj-)?[A-Za-z0-9_-]{20,}${BOUNDARY}`, 'u')],
  ['AWS access key', new RegExp(`${BOUNDARY}AKIA[0-9A-Z]{16}${BOUNDARY}`, 'u')],
  ['Slack token', new RegExp(`${BOUNDARY}xox[baprs]-[0-9A-Za-z-]{10,}${BOUNDARY}`, 'u')],
];
const LOCAL_WORKFLOW_TEXT_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [
  ['workspace activity export', new RegExp(`${LINE_START}# Workspace Active Work[${SPACE}]*${LINE_END}`, 'iu')],
  ['runtime instruction export', /<(?:skills|apps|plugins)_instructions>/u],
];
const FORBIDDEN_MARKER_PATTERNS: ReadonlyArray<readonly [string, RegExp]> = [[PRIVATE_KEY_MARKER, new RegExp(PRIVATE_KEY_MARKER, 'iu')]];
const ROOT_PY_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [WINDOWS ? /^studio_.*\.py$/si : /^studio_.*\.py$/s, 'backend module must live under server/'],
  [WINDOWS ? /^test_.*\.py$/si : /^test_.*\.py$/s, 'Python test must live under tests/'],
];

const parts = (relative: string): string[] => relative.split(WINDOWS ? /[\\/]/ : /\//).filter(p => p !== '' && p !== '.');
const pathName = (relative: string): string => parts(relative).at(-1) ?? '';
export function pathSuffix(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  for (let i = 0; i < dot; i++) if (name[i] !== '.') return name.slice(dot);
  return '';
}
export const pathStem = (name: string): string => name.slice(0, name.length - pathSuffix(name).length);
const posix = (relative: string): string => parts(relative).join('/') || '.';
const suffixOf = (relative: string): string => foldCase(pathSuffix(pathName(relative)));
const tryParseJson = (text: string): { ok: true; value: unknown } | { ok: false; error: string } => {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
};
const matchLabels = (text: string, patterns: ReadonlyArray<readonly [string, RegExp]>): string[] => patterns.filter(([, re]) => re.test(text)).map(([label]) => label);
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function projectFiles(registry: JsonValue): string[] {
  if (!isObject(registry)) throw new NotAnObjectError(`the dataset registry must be an object, got ${kindOf(registry)}`);
  if (!isObject(registry['datasets'])) return [];
  const keys = PROJECT_FILE_KINDS.flatMap(kind => {
    const field = spec(kind).field;
    return field === undefined ? [] : [field];
  });
  return Object.values(registry['datasets']).flatMap(row => isObject(row) ? keys.flatMap(k => typeof row[k] === 'string' && row[k] ? [row[k]] : []) : []);
}

export const secretTextFindings = (text: string): string[] => matchLabels(text, SECRET_PATTERNS);
export const localWorkflowTextFindings = (text: string): string[] => matchLabels(text, LOCAL_WORKFLOW_TEXT_PATTERNS);

const hiddenPathAllowed = (relative: string): boolean => {
  if (ALLOWED_HIDDEN_PATHS.has(posix(relative))) return true;
  const all = parts(relative);
  return all[0] === '.github' && !all.slice(1).some(part => part.startsWith('.'));
};

export function relativePathFindings(relative: string): string[] {
  const all = parts(relative);
  const rendered = posix(relative);
  const name = all.at(-1) ?? '';
  const foldedName = foldCase(name), suffix = foldCase(pathSuffix(name));
  const reviewRules = rendered === ROOT_REVIEW_RULES_FILE, foldedParts = new Set(all.map(foldCase));
  const checks: Array<[boolean, string]> = [
    [all.length === 1 && !reviewRules && !ALLOWED_ROOT_FILES.has(foldedName), `unexpected root file: ${rendered}`],
    [all.length > 1 && !ALLOWED_ROOT_DIRS.has(all[0] ?? ''), `unexpected top-level directory: ${all[0]}`],
    [all.some(p => p.startsWith('.')) && !hiddenPathAllowed(relative), `local hidden control path present: ${rendered}`],
    [(suffix === '.md' || suffix === '.mdx') && !ALLOWED_MARKDOWN_PATHS.has(rendered), `unexpected markdown file: ${rendered} (allowed: ${[...ALLOWED_MARKDOWN_PATHS].join(', ')}; rewrite one of these or leave it out)`],
    [[...foldedParts].some(p => FORBIDDEN_PARTS.has(p)), `forbidden transient path: ${rendered}`],
    [all.some(p => LOCAL_WORKFLOW_PARTS.has(foldCase(p).replace(/^\.+/, ''))), `local workflow path present: ${rendered}`],
    [SENSITIVE_NAMES.has(foldedName), `secret-control file present: ${rendered}`],
    [LOCAL_NOTES_NAMES.has(foldedName), `local author notes file present: ${rendered}`],
    [!reviewRules && LOCAL_WORKFLOW_NAMES.has(foldedName), `local workflow control file present: ${rendered}`],
    [FORBIDDEN_SUFFIXES.has(suffix), `temporary or conflict file present: ${rendered}`],
    [foldedParts.has('_intake') && name !== '.gitkeep', `raw intake file present: ${rendered}`],
    [foldedName.endsWith('.bak'), `rollback copy present: ${rendered}`],
  ];
  return checks.flatMap(([bad, message]) => bad ? [message] : []);
}

export function textContentFindings(relative: string, text: string, homeName: string): string[] {
  const rendered = posix(relative);
  const problems = [
    ...matchLabels(text, FORBIDDEN_MARKER_PATTERNS).map(marker => `private marker in ${rendered}: ${marker}`),
    ...secretTextFindings(text).map(label => `possible ${label} in ${rendered}`),
    ...localWorkflowTextFindings(text).map(label => `possible ${label} in ${rendered}`),
  ];
  for (const match of text.matchAll(LOCAL_USER_PATH_RE)) {
    const user = foldCase(match[1] ?? '');
    if (user !== 'example' || user === homeName) problems.push(`personal absolute path in ${rendered}`);
  }
  return problems;
}

export function repositoryPolicyFileFindings(gitignore: string, _attributes = ''): string[] {
  const lines = new Set(splitLines(gitignore).map(trimText));
  return [...REQUIRED_GITIGNORE_LINES].filter(line => !lines.has(line)).sort(compareCodePoints)
    .map(line => `.gitignore is missing required boundary rule: ${line}`);
}

const LOCKFILE_NAMES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock']);
const NO_ALNUM_BEFORE = '(?<![\\p{L}\\p{N}])', NO_ALNUM_AFTER = '(?![\\p{L}\\p{N}])';
const NO_ID_SEG_BEFORE = '(?<![\\p{L}\\p{N}_-])', NO_ID_SEG_AFTER = '(?![\\p{L}\\p{N}_-])';

export interface ProjectNameTerms {
  ids: readonly string[];
  names: readonly string[];
  terms: readonly string[];
  caseSensitiveTerms: readonly string[]
}
export interface ProjectNameHit { path: string; line: number; term: string }

const phrasePattern = (text: string): string => escapeRegExp(text).replace(/[ _-]/g, '[ _-]');
const joinParts = (a: string, b: string): string => a + b;
const normTerm = (text: string): string => foldCase(text).replace(/[_-]+/g, ' ');

const T_EXT = joinParts('HF', 'SB5'), T_RAIL12 = joinParts('MG', 'N12');
const T_BELT = joinParts('Gates ', 'Belt');
const T_RESIN = joinParts('EPX ', '86FR');
const T_PRINTER = joinParts('Carbon ', 'M2');
const BUILTIN_NEUTRALITY_LIST = [
  joinParts('Vo', 'ron'), joinParts('Tri', 'dent'), joinParts('L', 'DO'), joinParts('Mi', 'sumi'),
  T_EXT, joinParts('HF', 'S5'), joinParts('HF', 'S3'), joinParts('HB', 'LTSB5'), joinParts('HB', 'LTDB5'),
  joinParts('Open', 'Builds'), T_BELT, joinParts('MG', 'N9'), T_RAIL12, T_RESIN, T_PRINTER,
  joinParts('Chamber ', 'Heaters'), joinParts('Monolith ', 'Gantry'), joinParts('Monolith ', 'Zero'), joinParts('Cloaked', 'Wayne'),
  joinParts('Isolation ', 'Foot'), joinParts('Vibration Isolation ', 'Feet'),
  joinParts('Mesh ', 'Skirts'), joinParts('Perforated Mesh ', 'Skirts'),
  joinParts('Motorized Belt ', 'Tensioner'), joinParts('v2-', 'base'), joinParts('vt-', 'base'),
  joinParts('Monolith ', 'Panels'), joinParts('Monolith ', 'Frame'),
];
const BUILTIN_NEUTRALITY_RE = new RegExp(`${NO_ALNUM_BEFORE}(?:${BUILTIN_NEUTRALITY_LIST.map(phrasePattern).join('|')})${NO_ALNUM_AFTER}`, 'giu');

interface NeutralityAllowance { terms: ReadonlySet<string>; max: number }
const allowEntry = (max: number, ...terms: string[]): NeutralityAllowance => ({ terms: new Set(terms.map(normTerm)), max });
const BUILTIN_NEUTRALITY_ALLOW_EXACT: Readonly<Record<string, NeutralityAllowance>> = {
  'core/belt-driver/index.ts': allowEntry(1, T_BELT),
  [`${DATA_DIR}_look/_global.json`]: allowEntry(9, T_PRINTER, T_RESIN, T_BELT),
};
const BUILTIN_NEUTRALITY_ALLOW_GLOBS: ReadonlyArray<readonly [string, NeutralityAllowance]> = [
  ['tests/fixtures/enclosure/*', allowEntry(352, T_EXT)],
  ['tests/server/joins*.test.ts', allowEntry(9, T_EXT)],
];

function neutralityAllowance(rendered: string): NeutralityAllowance | null {
  if (rendered in BUILTIN_NEUTRALITY_ALLOW_EXACT) return BUILTIN_NEUTRALITY_ALLOW_EXACT[rendered] ?? null;
  for (const [glob, entry] of BUILTIN_NEUTRALITY_ALLOW_GLOBS) {
    if (glob.endsWith('/*') ? rendered.startsWith(glob.slice(0, -1)) : fnmatch(rendered, glob)) return entry;
  }
  return null;
}

function builtinNeutralityFindings(relative: string, text: string): string[] {
  const rendered = posix(relative);
  if (isProjectNameExempt(rendered)) return [];
  const allowance = neutralityAllowance(rendered);
  const lineAt = lineLocator(text);
  const findings: string[] = [];
  let allowedCount = 0;
  for (const match of text.matchAll(BUILTIN_NEUTRALITY_RE)) {
    const term = match[0];
    if (allowance && allowance.terms.has(normTerm(term)) && ++allowedCount <= allowance.max) continue;
    findings.push(`project, vendor or printer name in ${rendered}:${lineAt(match.index)}: ${term}`);
  }
  return findings;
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
  const parsed = tryParseJson(text);
  if (!parsed.ok) return [null, [`invalid ${label}: ${parsed.error}`]];
  if (!isObject(parsed.value)) return [null, [`invalid ${label}: expected an object`]];
  const doc = parsed.value, problems: string[] = [];
  const ids = stringList(doc['ids'], 'ids', true, label, problems);
  const names = stringList(doc['names'], 'names', true, label, problems);
  const terms = stringList(doc['terms'], 'terms', true, label, problems);
  const caseSensitiveTerms = stringList(doc['caseSensitiveTerms'], 'caseSensitiveTerms', false, label, problems);
  return problems.length ? [null, problems] : [{ ids, names, terms, caseSensitiveTerms }, []];
}

function loadProjectNames(root: string, env: NodeJS.ProcessEnv = process.env): [ProjectNameTerms | null, string[]] {
  const configured = trimText(String(env[PROJECT_NAMES_ENV] ?? ''));
  if (!configured) return [null, []];
  const file = path.resolve(root, configured);
  if (!isFile(file)) return [null, [`invalid ${configured}: file not found`]];
  try {
    return parseProjectNames(readText(file), configured);
  } catch (error) {
    return [null, [`invalid ${configured}: ${errorText(error)}`]];
  }
}

export function isProjectNameExempt(relative: string): boolean {
  const rendered = posix(relative);
  return rendered.startsWith('assets/vendor/') || rendered.startsWith('assets/licences/') || LOCKFILE_NAMES.has(foldCase(pathName(rendered)));
}

const projectNamePatternCache = new WeakMap<ProjectNameTerms, RegExp[]>();
function compiledProjectNamePatterns(terms: ProjectNameTerms): RegExp[] {
  const cached = projectNamePatternCache.get(terms);
  if (cached) return cached;
  const patterns: RegExp[] = [];
  const wordParts = [...terms.names.map(phrasePattern), ...terms.terms.map(phrasePattern)];
  if (wordParts.length) patterns.push(new RegExp(`${NO_ALNUM_BEFORE}(?:${wordParts.join('|')})${NO_ALNUM_AFTER}`, 'giu'));
  if (terms.caseSensitiveTerms.length) patterns.push(new RegExp(`${NO_ALNUM_BEFORE}(?:${terms.caseSensitiveTerms.map(escapeRegExp).join('|')})${NO_ALNUM_AFTER}`, 'gu'));
  if (terms.ids.length) {
    const idAlt = terms.ids.map(escapeRegExp).join('|');
    patterns.push(new RegExp(`(?:(['"\`])(?:${idAlt})\\1|(?<=\\/)(?:${idAlt})${NO_ID_SEG_AFTER}|${NO_ID_SEG_BEFORE}(?:${idAlt})(?=\\/))`, 'giu'));
  }
  projectNamePatternCache.set(terms, patterns);
  return patterns;
}

function scanNonOverlapping<M, H>(
  text: string, specs: Iterable<readonly [M, RegExp, (RegExp | undefined)?]>, containment: boolean, build: (meta: M, matched: string, start: number) => H,
): Array<[H, number, number]> {
  const out: Array<[H, number, number]> = [];
  for (const [meta, pattern, prefilter] of specs) {
    if (prefilter && !prefilter.test(text)) continue;
    const claimed = out.length;
    for (const match of text.matchAll(pattern)) {
      const start = match.index, end = start + match[0].length;
      let skip = false;
      for (let i = 0; i < claimed; i++) {
        const [, a, b] = out[i] as [H, number, number];
        if (containment ? a <= start && start < b : start < b && a < end) {
          skip = true;
          break;
        }
      }
      if (!skip) out.push([build(meta, match[0], start), start, end]);
    }
  }
  return out;
}

export function projectNameHits(relative: string, text: string, terms: ProjectNameTerms): ProjectNameHit[] {
  const rendered = posix(relative);
  if (isProjectNameExempt(rendered)) return [];
  const lineAt = lineLocator(text);
  return scanNonOverlapping(text, compiledProjectNamePatterns(terms).map(p => [null, p] as const), false, (_, term, start) => ({ path: rendered, line: lineAt(start), term }))
    .sort((a, b) => a[1] - b[1]).map(([hit]) => hit);
}

export const projectNameFindings = (relative: string, text: string, terms: ProjectNameTerms): string[] =>
  projectNameHits(relative, text, terms).map(hit => `project, vendor or printer name in ${hit.path}:${hit.line}: ${hit.term}`);

const KNOWN_PATH_SUFFIXES = new Set([...TEXT_SUFFIXES, '.cjs', '.cts', '.glb', '.jpeg', '.jpg', '.lock', '.mdx', '.png', '.sh', '.step', '.stp', '.toml', '.wasm', '.webp']);
const PNPM_BUILTINS = new Set(['add', 'audit', 'config', 'create', 'dedupe', 'deploy', 'dlx', 'env', 'exec', 'fetch', 'i', 'import', 'init', 'install', 'licenses', 'link', 'list', 'ls', 'outdated', 'pack', 'patch', 'prune', 'publish', 'rebuild', 'remove', 'rm', 'root', 'run', 'server', 'setup', 'store', 'uninstall', 'unlink', 'up', 'update', 'why']);
const GIT_REMOTE_REF_RE = /^origin\/[A-Za-z0-9._-]+$/;
const NUMERIC_RATIO_RE = /^\d+\/\d+$/;
const URL_RE = /^(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;
const GLOB_RE = /[*?[\]{}]/;
const NODE_SCRIPT_RE = /\bnode[ \t]+(scripts\/[^\s`'"<>|;&)]+)/g;
const PNPM_COMMAND_RE = /(?:^|[;&|(\s])pnpm[ \t]+(run[ \t]+)?([A-Za-z0-9][A-Za-z0-9:_-]*)/g;
const MARKDOWN_LINK_RE = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+[^)]*)?\)/g;
const HTML_HREF_RE = /<a\b[^>]*\bhref=(?:"([^"]+)"|'([^']+)')/gi;
const INLINE_CODE_RE = /`([^`\n]+)`/g;
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})/;
const HEADING_MD_RE = /^[ \t]*#{1,6}[ \t]+(.+?)(?:[ \t]+#+[ \t]*)?$/;
const HEADING_HTML_RE = /<h[1-6]\b[^>]*>(.*?)<\/h[1-6]>/i;

export function isCheckedDocument(relative: string): boolean {
  const rendered = posix(relative);
  return ALLOWED_MARKDOWN_PATHS.has(rendered) || rendered === 'NOTICE'
    || (rendered.startsWith('.github/ISSUE_TEMPLATE/') && (rendered.endsWith('.yml') || rendered.endsWith('.yaml')));
}

function directoriesOf(files: ReadonlySet<string>): Set<string> {
  const dirs = new Set<string>();
  for (const file of files) for (let dir = path.posix.dirname(file); dir && dir !== '.' && !dirs.has(dir); dir = path.posix.dirname(dir)) dirs.add(dir);
  return dirs;
}

function parsePackageScripts(text: string | null): Set<string> {
  const parsed = text === null ? null : tryParseJson(text);
  return parsed?.ok && isObject(parsed.value) && isObject(parsed.value['scripts']) ? new Set(Object.keys(parsed.value['scripts'])) : new Set();
}

function forEachMarkdownLine(text: string, visit: (line: string, lineNumber: number, fenced: boolean) => void): void {
  let fence: string | null = null;
  splitLines(text).forEach((line, index) => {
    const match = FENCE_RE.exec(line);
    if (match) {
      const ch = match[1]?.[0] ?? null;
      fence = fence === null ? ch : ch === fence ? null : fence;
      return;
    }
    visit(line, index + 1, fence !== null);
  });
}

export function markdownHeadingAnchors(text: string): Set<string> {
  const anchors = new Set<string>(), counts = new Map<string, number>();
  forEachMarkdownLine(text, (line, _, fenced) => {
    if (fenced) return;
    const raw = HEADING_MD_RE.exec(line)?.[1] ?? HEADING_HTML_RE.exec(line)?.[1];
    if (!raw) return;
    const base = trimText(raw.replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/<[^>]+>/g, '').replace(/[`*_~]/g, '')).toLowerCase().replace(/[^\p{L}\p{N}_ -]/gu, '').replace(/ /g, '-');
    if (!base) return;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    anchors.add(seen === 0 ? base : `${base}-${seen}`);
  });
  return anchors;
}

const looksLikeRepositoryPath = (token: string, requireSlash = false): boolean =>
  Boolean(token) && !/\s/.test(token) && !token.startsWith('-') && !URL_RE.test(token) && !token.includes('<') && !token.includes('>')
  && !GLOB_RE.test(token) && !GIT_REMOTE_REF_RE.test(token) && !NUMERIC_RATIO_RE.test(token)
  && (token.includes('/') ? /[\p{L}\p{N}]/u.test(token) : !requireSlash && KNOWN_PATH_SUFFIXES.has(foldCase(pathSuffix(token))));

function checkCommandSnippet(rendered: string, lineNumber: number, snippet: string, trackedFiles: ReadonlySet<string>, packageScripts: ReadonlySet<string>, problems: string[]): void {
  for (const m of snippet.matchAll(NODE_SCRIPT_RE)) {
    const scriptPath = (m[1] ?? '').replace(/[.,;:]+$/, '');
    if (scriptPath && !scriptPath.includes('<') && !GLOB_RE.test(scriptPath) && !trackedFiles.has(scriptPath)) problems.push(`missing script in ${rendered}:${lineNumber}: ${scriptPath}`);
  }
  for (const m of snippet.matchAll(PNPM_COMMAND_RE)) {
    const name = m[2] ?? '';
    if (name && (m[1] || !PNPM_BUILTINS.has(name)) && !packageScripts.has(name)) problems.push(`missing package.json script in ${rendered}:${lineNumber}: pnpm ${name}`);
  }
}

const decodeAnchor = (fragment: string): string => {
  try {
    return decodeURIComponent(fragment).toLowerCase();
  } catch {
    return fragment.toLowerCase();
  }
};

export function documentReferenceFindings(
  relative: string, text: string, trackedFiles: ReadonlySet<string>, packageScripts: ReadonlySet<string>,
  readDoc: (target: string) => string | null, trackedDirs: ReadonlySet<string> = directoriesOf(trackedFiles),
): string[] {
  const rendered = posix(relative);
  const problems: string[] = [];
  const anchorCache = new Map<string, Set<string>>();
  const anchorsOf = (target: string): Set<string> => {
    let anchors = anchorCache.get(target);
    if (!anchors) {
      const body = target === rendered ? text : readDoc(target);
      anchorCache.set(target, anchors = body === null ? new Set() : markdownHeadingAnchors(body));
    }
    return anchors;
  };
  const hasTracked = (target: string, dirOnly: boolean): boolean => target !== '' && (dirOnly ? trackedDirs.has(target) : (trackedFiles.has(target) || trackedDirs.has(target)));
  const checkTrackedPath = (lineNumber: number, token: string): void => {
    if (!hasTracked(token.replace(/^\.\//, '').replace(/\/+$/, ''), token.endsWith('/'))) problems.push(`missing repository path in ${rendered}:${lineNumber}: ${token}`);
  };
  const checkLink = (lineNumber: number, rawTarget: string): void => {
    if (!rawTarget || URL_RE.test(rawTarget) || rawTarget.includes('<') || rawTarget.includes('>')) return;
    const hashAt = rawTarget.indexOf('#');
    const [beforeHash, fragment] = hashAt >= 0 ? [rawTarget.slice(0, hashAt), rawTarget.slice(hashAt + 1)] : [rawTarget, null];
    const linkPath = beforeHash.split('?')[0] ?? '';
    if (linkPath === '') {
      if (fragment && !anchorsOf(rendered).has(decodeAnchor(fragment))) problems.push(`missing document anchor in ${rendered}:${lineNumber}: #${fragment}`);
      return;
    }
    const baseDir = path.posix.dirname(rendered);
    const normalized = path.posix.normalize(baseDir === '.' ? linkPath : path.posix.join(baseDir, linkPath)).replace(/\/+$/, '');
    if (!normalized || normalized === '.' || normalized === '..' || normalized.startsWith('../') || !hasTracked(normalized, linkPath.endsWith('/'))) {
      problems.push(`missing document link target in ${rendered}:${lineNumber}: ${rawTarget}`);
      return;
    }
    if (fragment && (!trackedFiles.has(normalized) || !anchorsOf(normalized).has(decodeAnchor(fragment)))) problems.push(`missing document anchor in ${rendered}:${lineNumber}: ${rawTarget}`);
  };
  forEachMarkdownLine(text, (line, lineNumber, fenced) => {
    if (fenced) {
      if (!/^[ \t]*#/.test(line)) checkCommandSnippet(rendered, lineNumber, line, trackedFiles, packageScripts, problems);
      return;
    }
    for (const m of line.matchAll(INLINE_CODE_RE)) {
      const code = trimText(m[1] ?? '');
      if (!code) continue;
      checkCommandSnippet(rendered, lineNumber, code, trackedFiles, packageScripts, problems);
      if (looksLikeRepositoryPath(code)) checkTrackedPath(lineNumber, code);
    }
    const withoutCode = line.replace(INLINE_CODE_RE, '');
    for (const m of withoutCode.matchAll(MARKDOWN_LINK_RE)) checkLink(lineNumber, m[1] ?? '');
    for (const m of withoutCode.matchAll(HTML_HREF_RE)) checkLink(lineNumber, m[1] ?? m[2] ?? '');
    if (rendered === 'NOTICE') {
      for (const piece of withoutCode.replace(/https?:\/\/\S+/gi, '').split(/\s+/)) {
        const cleaned = piece.replace(/^[("'`]+/, '').replace(/[)"'`,.;:]+$/, '');
        if (looksLikeRepositoryPath(cleaned, true)) checkTrackedPath(lineNumber, cleaned);
      }
    }
  });
  return problems;
}

const BOUNDARY_CONTENT_EXEMPT = new Set([BOUNDARY_ALLOWLIST_PATH, BOUNDARY_BASELINE_PATH]);
export type BoundaryKind = 'path' | 'content' | 'data' | 'config';
export interface BoundaryHit {
  path: string;
  line: number;
  reason: string;
  match: string;
  kind: BoundaryKind
}
export interface BoundaryAllowEntry { reason: string; glob: string; span: string }
export interface BoundaryExceeded {
  path: string;
  reason: string;
  count: number;
  baseline: number
}
export interface BoundaryVerdict {
  hits: BoundaryHit[];
  strict: boolean;
  exceeded: BoundaryExceeded[];
  ok: boolean;
  problems: string[];
  summary: string | null
}

const RUL = joinParts('rul', 'ing');
const MAINT = joinParts('maint', 'ainer');
const LANE = joinParts('l', 'ane');
const AGENT_IC = joinParts('agent', 'ic');
const SESS = joinParts('sess', 'ion');
const NO_WORD_BEFORE = '(?<![\\p{L}\\p{N}_])';
const NO_WORD_AFTER = '(?![\\p{L}\\p{N}_])';
const MATCH_CLIP = 120;
const PRONOUNS = ['h' + 'e', 'hi' + 'm', 'hi' + 's', 'sh' + 'e', 'he' + 'r', 'he' + 'rs'].join('|');
const ISO_DATE = '20\\p{Nd}{2}-\\p{Nd}{2}-\\p{Nd}{2}';
const PRIVATE_IPV4 = '(?:10\\.\\p{Nd}{1,3}|192\\.168|172\\.(?:1[6-9]|2\\p{Nd}|3[01]))\\.\\p{Nd}{1,3}\\.\\p{Nd}{1,3}(?![\\p{N}.])';
const COMMENT_PRE = /(?:\/\/|^[ \t]*\*)/m;
const MAINT_PRE = new RegExp(MAINT, 'i');
const LANE_PRE = new RegExp(LANE, 'i');
const AGENT_PRE = new RegExp(AGENT_IC, 'i');
const DATE_WORDS_PRE = new RegExp(`${ISO_DATE}|words`, 'iu');
const SESS_PRE = new RegExp(SESS, 'i');
const RUL_PRE = new RegExp(RUL, 'i');

function deployPolicyPattern(label: string): RegExp {
  const found = INTERNAL_TEXT_PATTERNS.find(([name]) => name === label);
  if (!found) throw new OperationError(`builder deploy policy no longer defines the pattern: ${label}`);
  return found[1].flags.includes('g') ? found[1] : new RegExp(found[1].source, found[1].flags + 'g');
}

const BOUNDARY_TEXT_RULES: ReadonlyArray<readonly [string, RegExp, RegExp]> = [
  ['maintainer wording', new RegExp(`${NO_WORD_BEFORE}${MAINT}s?(?:['\u2019]s|['\u2019])?[${SPACE}]+(?:${RUL}|decision|approval|dictation)s?${NO_WORD_AFTER}`, 'giu'), MAINT_PRE],
  ['dated attribution', new RegExp(`${NO_WORD_BEFORE}${MAINT}s?['\u2019]?s?[${SPACE},:;(]*${ISO_DATE}`, 'giu'), MAINT_PRE],
  ['agent process wording', new RegExp(`${NO_WORD_BEFORE}${AGENT_IC}${NO_WORD_AFTER}`, 'giu'), AGENT_PRE],
  ['dated quote', new RegExp(`${ISO_DATE}[:,)]?[ \\t]+\\(?["\\u201c]|${NO_WORD_BEFORE}(?:his|her)[ \\t]+${ISO_DATE}|${NO_WORD_BEFORE}(?:his|her|their)[ \\t]+words${NO_WORD_AFTER}|(?://|${LINE_START}[ \\t]*\\*)[^\\n"]*${ISO_DATE}[^\\n"]*["\\u201c]`, 'giu'), DATE_WORDS_PRE],
  ['person in a comment', new RegExp(`(?://|${LINE_START}[ \\t]*\\*)[^\\n]*?${NO_WORD_BEFORE}(?:${PRONOUNS})${NO_WORD_AFTER}`, 'giu'), COMMENT_PRE],
  ['quoted feedback', new RegExp(`(?://|${LINE_START}[ \\t]*\\*)[^\\n"]*(?<=[\\s(:])["\\u201c](?=[^"\\u201d]{0,400}?${NO_WORD_BEFORE}(?:we|I|us|our|should|it's|don't|doesn't|isn't|that's)${NO_WORD_AFTER})(?:[^"\\u201d\\s]*\\s+){5}`, 'giu'), COMMENT_PRE],
  ['dated lane', new RegExp(`${ISO_DATE}[${SPACE}-]+${LANE}s?${NO_WORD_AFTER}|${NO_WORD_BEFORE}${LANE}s?[${SPACE}]+(?:of[${SPACE}]+|from[${SPACE}]+)?${ISO_DATE}`, 'giu'), LANE_PRE],
  ['private network endpoint', new RegExp(`(?:(?<=://)(?:${PRIVATE_IPV4})|${NO_WORD_BEFORE}(?:${PRIVATE_IPV4})(?=:\\p{Nd}))`, 'gu'), /(?:10|192\.168|172)\./],
  ['session reference', new RegExp(`${NO_WORD_BEFORE}${SESS}s?[${SPACE}]+(?:id[${SPACE}]+|#)?[0-9a-f]{8}(?:-[0-9a-f]{4}){0,3}(?:-[0-9a-f]{12})?${NO_WORD_AFTER}`, 'giu'), SESS_PRE],
  ['lane identifier', deployPolicyPattern('review ' + LANE), LANE_PRE],
  [`${RUL} reference`, deployPolicyPattern(`${RUL} reference`), RUL_PRE],
];

let scanTerms: PrivateTerms | null = null;
const activeTerms = (): PrivateTerms => scanTerms ?? privateTerms(ROOT);
function withRootTerms<T>(root: string, scan: () => T): T {
  const saved = scanTerms;
  scanTerms = privateTerms(root);
  try { return scan(); } finally { scanTerms = saved; }
}

const BOUNDARY_DATA_KEY_SET = new Set(BOUNDARY_DATA_KEYS);
const WORKFLOW_KEY = 'internalWorkflow';
const GROUND_KEY = 'ground';
const REASON_KEY = 'reason';
const WATCHED_DATA_KEYS = [...BOUNDARY_DATA_KEYS, WORKFLOW_KEY, GROUND_KEY];
const DATA_LOCATOR_RE = new RegExp(`(?<!\\\\)"(${[...BOUNDARY_DATA_KEYS, WORKFLOW_KEY, REASON_KEY].join('|')})"[${SPACE}]*:`, 'gu');
const clip = (text: string): string => text.length > MATCH_CLIP ? `${text.slice(0, MATCH_CLIP - 3)}...` : text;

function lineLocator(text: string): (index: number) => number {
  let starts: number[] | null = null;
  return index => {
    if (starts === null) {
      starts = [0];
      for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) starts.push(at + 1);
    }
    let low = 0, high = starts.length - 1;
    while (low < high) {
      const mid = (low + high + 1) >> 1;
      if ((starts[mid] ?? 0) <= index) low = mid;
      else high = mid - 1;
    }
    return low + 1;
  };
}

export function boundaryPathHits(relative: string): BoundaryHit[] {
  const rendered = posix(relative), folded = parts(relative).map(foldCase);
  return activeTerms().paths.filter(([, rule]) => rule(folded)).map(([reason]) => ({ path: rendered, line: 0, reason, match: rendered, kind: 'path' as const }));
}

const isBoundaryDataPath = (relative: string): boolean => {
  const f = foldCase(posix(relative));
  return f.startsWith(DATA_DIR) && f.endsWith('.json');
};
const nonEmptyText = (value: unknown): value is string => typeof value === 'string' && trimText(value) !== '';

export function boundaryDataHits(relative: string, text: string, lineAt: (index: number) => number = lineLocator(text)): BoundaryHit[] {
  if (!isBoundaryDataPath(relative) || !WATCHED_DATA_KEYS.some(k => text.includes(`"${k}"`))) return [];
  const parsed = tryParseJson(text);
  if (!parsed.ok) return [];
  const rendered = posix(relative);
  const seen = new Map<string, number>();
  const found: Array<[string, number, BoundaryHit]> = [];
  const walk = (value: unknown, parent: string): void => {
    if (Array.isArray(value)) {
      for (const item of value) if (typeof item === 'object' && item !== null) walk(item, '#');
      return;
    }
    if (!isObject(value)) return;
    for (const [key, item] of Object.entries(value)) {
      if (BOUNDARY_DATA_KEY_SET.has(key) || key === WORKFLOW_KEY || key === REASON_KEY) {
        const occ = seen.get(key) ?? 0;
        seen.set(key, occ + 1);
        if (BOUNDARY_DATA_KEY_SET.has(key)) found.push([key, occ, { path: rendered, line: 0, reason: `data key ${key}`, match: `"${key}"`, kind: 'data' }]);
        else if (key === WORKFLOW_KEY && nonEmptyText(item)) found.push([key, occ, { path: rendered, line: 0, reason: 'data internal workflow text', match: clip(item), kind: 'data' }]);
        else if (key === REASON_KEY && parent === GROUND_KEY && nonEmptyText(item)) found.push([key, occ, { path: rendered, line: 0, reason: 'data ground reason text', match: clip(item), kind: 'data' }]);
      }
      if (typeof item === 'object' && item !== null) walk(item, key);
    }
  };
  walk(parsed.value, '');
  if (!found.length) return [];
  const spelled = new Map<string, number[]>();
  for (const m of text.matchAll(DATA_LOCATOR_RE)) {
    const n = m[1] ?? '';
    const list = spelled.get(n) ?? [];
    list.push(m.index);
    spelled.set(n, list);
  }
  return found.map(([name, occ, hit]) => {
    const at = spelled.get(name)?.[occ];
    return at === undefined ? hit : { ...hit, line: lineAt(at) };
  });
}

export function boundaryContentHits(relative: string, text: string, allowlist: readonly BoundaryAllowEntry[] = [], used?: Set<number>): BoundaryHit[] {
  const rendered = posix(relative);
  if (BOUNDARY_CONTENT_EXEMPT.has(rendered)) return [];
  const lineAt = lineLocator(text);
  const matches = scanNonOverlapping(text, [...BOUNDARY_TEXT_RULES, ...activeTerms().text], true, (reason, matched, start) => ({ path: rendered, line: lineAt(start), reason, match: clip(matched), kind: 'content' as const }));
  const hits: BoundaryHit[] = [];
  if (matches.length) {
    const spans: Array<[number, number, number]> = [];
    allowlist.forEach((entry, index) => {
      if (!entry.span || !fnmatch(rendered, entry.glob)) return;
      for (let at = text.indexOf(entry.span); at !== -1; at = text.indexOf(entry.span, at + 1)) spans.push([at, at + entry.span.length, index]);
    });
    for (const [hit, start, end] of matches) {
      const allowed = spans.find(([from, to]) => from <= start && end <= to);
      if (allowed) used?.add(allowed[2]); else hits.push(hit);
    }
  }
  hits.push(...boundaryDataHits(rendered, text, lineAt));
  return hits;
}

export const boundaryFileHits = (relative: string, text: string | null, allowlist: readonly BoundaryAllowEntry[] = [], used?: Set<number>): BoundaryHit[] =>
  [...boundaryPathHits(relative), ...(text !== null ? boundaryContentHits(relative, text, allowlist, used) : [])];

const configHit = (file: string, reason: string, match: string): BoundaryHit => ({ path: file, line: 0, reason, match: clip(match), kind: 'config' });

export function parseBoundaryAllowlist(text: string | null): [BoundaryAllowEntry[], BoundaryHit[]] {
  if (text === null) return [[], []];
  const parsed = tryParseJson(text);
  if (!parsed.ok) return [[], [configHit(BOUNDARY_ALLOWLIST_PATH, 'invalid boundary allowlist', parsed.error)]];
  if (!Array.isArray(parsed.value)) return [[], [configHit(BOUNDARY_ALLOWLIST_PATH, 'invalid boundary allowlist', 'expected a list of entries')]];
  const entries: BoundaryAllowEntry[] = [], problems: BoundaryHit[] = [];
  parsed.value.forEach((e: unknown, i) => {
    if (isObject(e) && nonEmptyText(e['reason']) && nonEmptyText(e['glob']) && typeof e['span'] === 'string' && e['span'] !== '') entries.push({ reason: e['reason'], glob: e['glob'], span: e['span'] });
    else problems.push(configHit(BOUNDARY_ALLOWLIST_PATH, 'invalid boundary allowlist entry', `entry ${i} needs non-empty reason, glob and span strings`));
  });
  return [entries, problems];
}

export function parseBoundaryBaseline(text: string | null): [Record<string, number> | null, BoundaryHit[]] {
  if (text === null) return [null, []];
  const parsed = tryParseJson(text);
  if (!parsed.ok) return [null, [configHit(BOUNDARY_BASELINE_PATH, 'invalid boundary baseline', parsed.error)]];
  if (!isObject(parsed.value)) return [null, [configHit(BOUNDARY_BASELINE_PATH, 'invalid boundary baseline', 'expected an object')]];
  const baseline: Record<string, number> = {}, problems: BoundaryHit[] = [];
  for (const [key, count] of Object.entries(parsed.value)) {
    if (key.includes('\t') && typeof count === 'number' && Number.isInteger(count) && count >= 0) baseline[key] = count;
    else problems.push(configHit(BOUNDARY_BASELINE_PATH, 'invalid boundary baseline entry', key));
  }
  return [baseline, problems];
}

function loadBoundaryConfig(read: (relative: string) => string | null): { allowlist: BoundaryAllowEntry[]; baseline: Record<string, number> | null; configHits: BoundaryHit[] } {
  const [allowlist, allowProblems] = parseBoundaryAllowlist(read(BOUNDARY_ALLOWLIST_PATH));
  const [baseline, baselineProblems] = parseBoundaryBaseline(read(BOUNDARY_BASELINE_PATH));
  return { allowlist, baseline, configHits: [...allowProblems, ...baselineProblems] };
}

const privateTermHits = (): BoundaryHit[] => {
  const t = activeTerms();
  return t.problems.map(p => configHit(t.source ?? '.', 'private term list unusable', p));
};
export const staleAllowlistHits = (allowlist: readonly BoundaryAllowEntry[], used: ReadonlySet<number>): BoundaryHit[] =>
  allowlist.flatMap((e, i) => used.has(i) ? [] : [configHit(BOUNDARY_ALLOWLIST_PATH, 'stale boundary allowlist entry', `${e.glob}: ${e.span}`)]);
const boundaryKey = (hit: Pick<BoundaryHit, 'path' | 'reason'>): string => `${hit.path}\t${hit.reason}`;

export function boundaryBaselineCounts(hits: readonly BoundaryHit[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const hit of hits) if (hit.kind === 'content' || hit.kind === 'data') counts.set(boundaryKey(hit), (counts.get(boundaryKey(hit)) ?? 0) + 1);
  return Object.fromEntries([...counts.keys()].sort(compareCodePoints).map(k => [k, counts.get(k) ?? 0]));
}

const compareHits = (a: BoundaryHit, b: BoundaryHit): number =>
  a.path !== b.path ? (a.path < b.path ? -1 : 1) : a.line !== b.line ? a.line - b.line : a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0;

export function evaluateBoundary(hits: readonly BoundaryHit[], baseline: Record<string, number> | null, scope: ReadonlySet<string> | null = null): BoundaryVerdict {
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
    problems.push(`repository boundary: ${first.reason} in ${first.path}: ${count} hit(s) over a baseline of ${allowed}, first at line ${first.line}: ${show(first.match)}`);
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

const nulSplit = (data: Buffer): string[] => data.toString('utf8').split('\0').filter(Boolean);
const stagedPathLists = (root: string): { indexNames: string[]; names: string[] } => ({
  indexNames: nulSplit(gitBytes(root, 'ls-files', '-z')),
  names: nulSplit(gitBytes(root, 'diff', '--cached', '--name-only', '--relative', '--diff-filter=ACMR', '-z')),
});

function boundaryWorktreePaths(root: string): Set<string> | null {
  try {
    return new Set(nulSplit(gitBytes(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')).map(posix));
  }
  catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return null;
  }
}

const worktreeReader = (root: string): (relative: string) => string | null => rel => {
  const full = path.join(root, rel);
  if (!isFile(full)) return null;
  try { return readText(full); } catch { return null; }
};
const stagedReader = (root: string): (relative: string) => string | null => rel => {
  try {
    return normalizeNewlines(decodeUtf8(gitBytes(root, 'cat-file', 'blob', `:./${rel}`)));
  } catch {
    return null;
  }
};
export const lenientText = (data: Uint8Array): string => normalizeNewlines(Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('utf8'));

interface ScannedText { text: string | null; skipped: string | null }
function scanTextBody(size: number, read: () => Uint8Array, rethrowNonOp = false): ScannedText {
  if (size > MAX_TEXT_SCAN) return { text: null, skipped: `${size} bytes is over the ${MAX_TEXT_SCAN} byte scan limit` };
  try { return { text: lenientText(read()), skipped: null }; }
  catch (error) {
    if (rethrowNonOp && !(error instanceof OperationError)) throw error;
    return { text: null, skipped: `unreadable: ${errorText(error)}` };
  }
}
const scannedText = (full: string, relative: string, size: number): ScannedText =>
  TEXT_SUFFIXES.has(suffixOf(relative)) ? scanTextBody(size, () => fs.readFileSync(full)) : { text: null, skipped: null };
const skippedHit = (relative: string, reason: string): BoundaryHit => configHit(relative, 'text file not scanned', reason);

interface TreeScanCache {
  worktreePaths?: Set<string> | null;
  files?: readonly TreeEntry[];
  fileSizes?: ReadonlyMap<string, number>;
  textCache?: ReadonlyMap<string, ScannedText>
}
interface StagedScanCache {
  indexNames: readonly string[];
  names: readonly string[];
  stagedCache: ReadonlyMap<string, ScannedText>
}

export function boundaryTreeScan(root: string = ROOT, cache?: TreeScanCache): { verdict: BoundaryVerdict; files: number; counts: Record<string, number> } {
  return withRootTerms(root, () => {
    const config = loadBoundaryConfig(worktreeReader(root));
    const listed = cache && 'worktreePaths' in cache ? cache.worktreePaths ?? null : boundaryWorktreePaths(root);
    const relatives = listed !== null ? [...listed].sort(compareCodePoints) : (cache?.files ?? repositoryFiles(root)).map(e => e.relative);
    const hits: BoundaryHit[] = [...config.configHits, ...privateTermHits()], used = new Set<number>();
    let files = 0;
    for (const relative of relatives) {
      const full = path.join(root, relative);
      const size = cache?.fileSizes?.get(relative) ?? fileSize(full);
      if (size < 0) continue;
      files += 1;
      const scanned = cache?.textCache?.get(relative) ?? scannedText(full, relative, size);
      if (scanned.skipped !== null) hits.push(skippedHit(relative, scanned.skipped));
      hits.push(...boundaryFileHits(relative, scanned.text, config.allowlist, used));
    }
    hits.push(...staleAllowlistHits(config.allowlist, used));
    return { verdict: evaluateBoundary(hits, config.baseline), files, counts: boundaryBaselineCounts(hits) };
  });
}

export function boundaryStagedScan(root: string = ROOT, cache?: StagedScanCache): { verdict: BoundaryVerdict; files: number } {
  return withRootTerms(root, () => {
    let indexNames: readonly string[], names: readonly string[];
    if (cache) ({ indexNames, names } = cache);
    else {
      try { ({ indexNames, names } = stagedPathLists(root)); }
      catch (error) {
        if (!(error instanceof OperationError)) throw error;
        return { verdict: evaluateBoundary([configHit('.', 'unable to inspect staged paths', error.message)], null), files: 0 };
      }
    }
    const config = loadBoundaryConfig(stagedReader(root));
    const hits: BoundaryHit[] = [...config.configHits, ...privateTermHits(), ...indexNames.flatMap(boundaryPathHits)];
    const scope = new Set<string>();
    for (const name of names) {
      const relative = posix(name);
      const { text, skipped } = cache?.stagedCache.get(relative) ?? stagedScannedText(root, relative);
      if (skipped !== null) hits.push(skippedHit(relative, skipped));
      if (text === null) continue;
      scope.add(relative);
      hits.push(...boundaryContentHits(relative, text, config.allowlist));
    }
    return { verdict: evaluateBoundary(hits, config.baseline, scope), files: names.length };
  });
}

function stagedScannedText(root: string, relative: string, knownSize?: number): ScannedText {
  if (!TEXT_SUFFIXES.has(suffixOf(relative))) return { text: null, skipped: null };
  let size = knownSize;
  if (size === undefined) {
    try {
      const raw = trimText(gitBytes(root, 'cat-file', '-s', `:./${relative}`).toString('latin1'));
      if (!/^\d+$/.test(raw)) return { text: null, skipped: `git cat-file gave no size: ${JSON.stringify(raw)}` };
      size = Number(raw);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      return { text: null, skipped: `unreadable: ${error.message}` };
    }
  }
  return scanTextBody(size, () => gitBytes(root, 'cat-file', 'blob', `:./${relative}`), true);
}

export const boundaryBaselineText = (counts: Record<string, number>): string => `${JSON.stringify(counts, null, 2)}\n`;

export function gitExecutable(): string {
  const found = which('git');
  if (found) return found;
  if (WINDOWS && process.env['ProgramFiles']) {
    const candidate = path.join(process.env['ProgramFiles'], 'Git', 'cmd', 'git.exe');
    if (isFile(candidate)) return candidate;
  }
  throw new OperationError('Git executable not found');
}

function pythonCommand(): string[] | null {
  for (const [name, ...args] of [['python'], ['python3'], ['py', '-3']] as const) {
    const f = which(name);
    if (f) return [f, ...args];
  }
  return null;
}

function gitBytes(root: string, ...args: string[]): Buffer {
  const result = spawnSync(gitExecutable(), args, { cwd: root, maxBuffer: 2 ** 32, windowsHide: true });
  if (result.error) throw new OperationError(result.error.message);
  if (result.status !== 0) throw new OperationError(trimText(result.stderr.toString('utf8')) || `git ${args.join(' ')} exited with status ${result.status}`);
  return result.stdout;
}

type SyntaxJob = { path: string; filename: string } | { text: string; filename: string };
const SYNTAX_SCRIPT = 'import ast, json, sys\nfrom pathlib import Path\nout = []\nfor job in json.loads(sys.stdin.buffer.read().decode("utf-8")):\n    try:\n        src = Path(job["path"]).read_text(encoding="utf-8") if "path" in job else job["text"]\n        ast.parse(src, filename=job["filename"])\n        out.append(None)\n    except (OSError, UnicodeError, SyntaxError) as exc:\n        out.append(str(exc))\nsys.stdout.buffer.write(json.dumps(out).encode("utf-8"))';

export function pythonSyntaxErrors(jobs: SyntaxJob[]): Array<string | null> {
  if (!jobs.length) return [];
  const python = pythonCommand();
  if (!python) {
    process.stderr.write('Python syntax not checked: no Python interpreter found\n');
    return jobs.map(() => null);
  }
  const [executable, ...args] = python as [string, ...string[]];
  const result = spawnSync(executable, [...args, '-B', '-c', SYNTAX_SCRIPT], {
    input: JSON.stringify(jobs), maxBuffer: 2 ** 30, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new OperationError(`Python syntax check failed (${result.status})`);
  const answers = JSON.parse(result.stdout.toString('utf8')) as unknown;
  if (!Array.isArray(answers) || answers.length !== jobs.length) throw new OperationError('Python syntax check answered badly');
  return answers.map(a => typeof a === 'string' ? a : null);
}

const homeName = (): string => foldCase(path.basename(os.homedir()));
const isUnicodeError = (error: unknown): error is Error => error instanceof Error && error.constructor === InvalidUtf8Error;

const LEGACY_MODULE_PATH_RE = /^(?:core|builder|pipeline|server|scripts)\/(?:.+\/)?(?:(?:.*[_-])?(?:gantry|printer|xy_belt|z_belt|generated[-_]member)|frame[-_](?:model|build|config|context|geometry|hardware|placement|scene))/i;
const IMPORT_SPEC_RE = /(?:(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?|import\s*\(\s*)(['"])(\.[^'"]+)\1/g;

function resolveLegacyRelative(fromFile: string, specText: string, trackedFiles: ReadonlySet<string>): string {
  let rel = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), specText));
  if (rel.endsWith('.js')) rel = `${rel.slice(0, -3)}.ts`;
  else if (rel.endsWith('.mjs')) rel = `${rel.slice(0, -4)}.mts`;
  if (!trackedFiles.has(rel)) {
    if (trackedFiles.has(`${rel}.ts`)) rel = `${rel}.ts`;
    else if (trackedFiles.has(`${rel}/index.ts`)) rel = `${rel}/index.ts`;
  }
  return rel;
}

export function legacyProjectModuleFindings(trackedFiles: ReadonlySet<string>, read: (target: string) => string | null): string[] {
  const raw = read(LEGACY_MODULES_PATH);
  if (raw === null) return [];
  const parsed = tryParseJson(raw);
  if (!parsed.ok || !isObject(parsed.value)) return [`invalid ${LEGACY_MODULES_PATH}: ${parsed.ok ? 'expected an object' : parsed.error}`];
  const problems: string[] = [];
  const qSet = new Set<string>();
  for (const mod of stringList(parsed.value['quarantined'], 'quarantined', true, LEGACY_MODULES_PATH, problems)) {
    if (qSet.has(mod)) problems.push(`duplicate quarantined legacy module in ${LEGACY_MODULES_PATH}: ${mod}`);
    qSet.add(mod);
    if (!trackedFiles.has(mod)) problems.push(`stale quarantined legacy module in ${LEGACY_MODULES_PATH}: ${mod}`);
  }
  const importersVal = parsed.value['importers'];
  if (!isObject(importersVal)) problems.push(`invalid ${LEGACY_MODULES_PATH}: importers must be an object`);
  else {
    for (const [file, targets] of Object.entries(importersVal)) {
      const list = stringList(targets, `importers.${file}`, true, LEGACY_MODULES_PATH, problems);
      if (qSet.has(file)) problems.push(`quarantined module listed as importer in ${LEGACY_MODULES_PATH}: ${file}`);
      const text = trackedFiles.has(file) ? read(file) : null;
      if (text === null) {
        problems.push(`stale legacy importer in ${LEGACY_MODULES_PATH}: ${file}`);
        continue;
      }
      const actual = new Set<string>();
      for (const m of text.matchAll(IMPORT_SPEC_RE)) actual.add(resolveLegacyRelative(file, m[2] ?? '', trackedFiles));
      const seen = new Set<string>();
      for (const target of list) {
        if (seen.has(target)) problems.push(`duplicate legacy import edge in ${LEGACY_MODULES_PATH}: ${file} -> ${target}`);
        seen.add(target);
        if (!qSet.has(target)) problems.push(`unknown quarantined target for ${file} in ${LEGACY_MODULES_PATH}: ${target}`);
        else if (!actual.has(target)) problems.push(`stale legacy import edge in ${LEGACY_MODULES_PATH}: ${file} -> ${target}`);
      }
    }
  }
  for (const rel of [...trackedFiles].sort(compareCodePoints)) {
    if (!/\.(?:ts|mts|py)$/.test(rel) || /\.(?:test|support)\.ts$/.test(rel) || qSet.has(rel)) continue;
    if (LEGACY_MODULE_PATH_RE.test(rel)) problems.push(`unquarantined legacy project module: ${rel}`);
  }
  return problems;
}

function checkTrackedDocuments(trackedFiles: ReadonlySet<string>, read: (target: string) => string | null, problems: string[]): void {
  const trackedDirs = directoriesOf(trackedFiles);
  const packageScripts = parsePackageScripts(read('package.json'));
  for (const rel of [...trackedFiles].sort(compareCodePoints)) {
    if (!isCheckedDocument(rel)) continue;
    const text = read(rel);
    if (text !== null) problems.push(...documentReferenceFindings(rel, text, trackedFiles, packageScripts, read, trackedDirs));
  }
}

function scanTextFindings(relative: string, text: string, home: string, projectNames: ProjectNameTerms | null, checkNames: boolean, problems: string[]): void {
  problems.push(...textContentFindings(relative, text, home));
  if (!checkNames) return;
  problems.push(...builtinNeutralityFindings(relative, text));
  if (projectNames !== null) problems.push(...projectNameFindings(relative, text, projectNames));
}

function applyPythonSyntax(jobs: SyntaxJob[], at: readonly number[], problems: string[], prefix: string): void {
  const syntax = pythonSyntaxErrors(jobs);
  jobs.forEach((job, i) => { if (syntax[i]) problems[at[i] ?? 0] = `${prefix}: ${job.filename}: ${syntax[i]}`; });
}

function reportVerdict(label: string, problems: readonly string[], summary?: string | null): number {
  if (summary) console.log(summary);
  if (!problems.length) {
    console.log(`${label} PASS`);
    return 0;
  }
  console.log(`${label} FAIL`);
  for (const problem of [...new Set(problems)].sort(compareCodePoints)) console.log(`  - ${problem}`);
  return 1;
}

export function stagedProblems(root: string = ROOT): [string[], number, BoundaryVerdict | null] {
  const problems: string[] = [], home = homeName();
  let indexNames: string[], names: string[];
  try { ({ indexNames, names } = stagedPathLists(root)); }
  catch (error) {
    if (!(error instanceof OperationError)) throw error;
    return [[`unable to inspect staged paths: ${error.message}`], 0, null];
  }
  for (const name of indexNames) problems.push(...relativePathFindings(name));
  for (const item of REQUIRED_FILES) {
    try { gitBytes(root, 'cat-file', '-e', `:./${item}`); }
    catch (error) {
      if (!(error instanceof OperationError)) throw error;
      problems.push(`missing required staged file: ${item}`);
    }
  }
  try {
    problems.push(...repositoryPolicyFileFindings(decodeUtf8(gitBytes(root, 'cat-file', 'blob', ':./.gitignore')), decodeUtf8(gitBytes(root, 'cat-file', 'blob', ':./.gitattributes'))));
  }
  catch (error) {
    if (!(error instanceof OperationError) && !isUnicodeError(error)) throw error;
    problems.push(`unable to inspect staged repository policy files: ${error.message}`);
  }
  const [projectNames, nameProblems] = loadProjectNames(root);
  problems.push(...nameProblems);
  const syntaxJobs: SyntaxJob[] = [];
  const syntaxAt: number[] = [];
  const stagedCache = new Map<string, ScannedText>();
  for (const name of names) {
    const relative = posix(name);
    let size: number;
    try {
      const raw = trimText(gitBytes(root, 'cat-file', '-s', `:./${relative}`).toString('latin1'));
      if (!/^[+-]?\d+$/.test(raw)) throw new OperationError(`git cat-file gave no size for ${relative}: ${JSON.stringify(raw)}`);
      size = Number(raw);
    } catch (error) {
      if (!(error instanceof OperationError)) throw error;
      problems.push(`unable to inspect staged file: ${relative}: ${error.message}`);
      continue;
    }
    if (size > GITHUB_FILE_LIMIT) problems.push(`staged file exceeds GitHub 100 MiB limit: ${relative} (${size} bytes)`);
    const scanned = stagedScannedText(root, relative, size);
    stagedCache.set(relative, scanned);
    if (scanned.skipped !== null) problems.push(scanned.skipped.startsWith('unreadable: ') ? `unable to read staged file: ${relative}: ${scanned.skipped.slice('unreadable: '.length)}` : `staged text file not scanned: ${relative}: ${scanned.skipped}`);
    if (scanned.text === null) continue;
    if (suffixOf(name) === '.py') {
      syntaxAt.push(problems.length);
      syntaxJobs.push({ text: scanned.text, filename: relative });
      problems.push('');
    }
    scanTextFindings(relative, scanned.text, home, projectNames, true, problems);
  }
  const stagedFiles = new Set(indexNames.map(posix));
  const stagedRead = stagedReader(root);
  checkTrackedDocuments(stagedFiles, stagedRead, problems);
  problems.push(...legacyProjectModuleFindings(stagedFiles, stagedRead));
  applyPythonSyntax(syntaxJobs, syntaxAt, problems, 'staged Python syntax error');
  const { verdict } = boundaryStagedScan(root, { indexNames, names, stagedCache });
  problems.push(...verdict.problems);
  return [problems.filter(Boolean), names.length, verdict];
}

export interface TreeEntry {
  full: string;
  relative: string;
  isDir: boolean;
  isFile: boolean;
  isSymlink: boolean
}
const statKind = (full: string): fs.Stats | null => { try { return fs.statSync(full); } catch { return null; } };
const fileSize = (full: string): number => {
  const s = statKind(full);
  return s?.isFile() ? s.size : -1;
};

export function walkTree(root: string, prune: (relativeParts: string[]) => boolean = () => false, options: { skipNestedGit?: boolean } = {}): TreeEntry[] {
  const entries: TreeEntry[] = [];
  const active = new Set<string>();
  const skipNestedGit = Boolean(options.skipNestedGit);
  const visit = (directory: string, relativeParts: string[]): void => {
    let real: string;
    try { real = fs.realpathSync.native(directory); } catch { return; }
    const key = WINDOWS ? real.toLowerCase() : real;
    if (active.has(key)) return;
    active.add(key);
    let dirents: fs.Dirent[] = [];
    try { dirents = fs.readdirSync(directory, { withFileTypes: true }); } catch {}
    if (!(skipNestedGit && relativeParts.length > 0 && dirents.some(d => d.name === '.git'))) {
      for (const d of dirents) {
        if (skipNestedGit && d.name === '.git') continue;
        const full = path.join(directory, d.name);
        const childParts = [...relativeParts, d.name];
        const link = d.isSymbolicLink(), target = link ? statKind(full) : null;
        const isDir = link ? Boolean(target?.isDirectory()) : d.isDirectory();
        const isFileEntry = link ? Boolean(target?.isFile()) : d.isFile();
        entries.push({ full, relative: childParts.join('/'), isDir, isFile: isFileEntry, isSymlink: link && !isDir });
        if (isDir && !prune(childParts)) visit(full, childParts);
      }
    }
    active.delete(key);
  };
  visit(root, []);
  return entries;
}

const repositoryFiles = (root: string): TreeEntry[] => walkTree(root, rel => {
  const last = rel.at(-1) ?? '';
  return LOCAL_DEPENDENCY_DIRS.has(last) || (rel.length === 1 && LOCAL_CACHE_ROOT_DIRS.has(last)) || rel.join('/') === PRIVATE_DIR;
}, { skipNestedGit: true }).filter(e => e.isFile && !LOCAL_DEPENDENCY_DIRS.has(pathName(e.relative)));

export function treeProblems(root: string = ROOT): { problems: string[]; files: number; bytes: number; glbs: number; boundary: BoundaryVerdict } {
  const problems: string[] = [];
  const files = repositoryFiles(root);
  const home = homeName();
  for (const item of REQUIRED_FILES) if (!isFile(path.join(root, item))) problems.push(`missing required file: ${item}`);
  const attributesPath = path.join(root, '.gitattributes');
  const gitignorePath = path.join(root, '.gitignore');
  if (isFile(attributesPath) && isFile(gitignorePath)) problems.push(...repositoryPolicyFileFindings(lenientText(fs.readFileSync(gitignorePath)), lenientText(fs.readFileSync(attributesPath))));
  const rootEntries = fs.readdirSync(root);
  for (const [re, message] of ROOT_PY_RULES) for (const name of rootEntries) if (re.test(name)) problems.push(`${message}: ${name}`);
  const registryPath = builderFile(root, 'registry');
  if (isFile(registryPath)) {
    try {
      for (const item of projectFiles(parse(readText(registryPath)))) if (!isFile(path.resolve(root, item))) problems.push(`registry target missing: ${item}`);
    }
    catch (error) {
      if (!(error instanceof Error && ([InvalidJsonError, InvalidUtf8Error, NotAnObjectError].includes(error.constructor as never) || 'errno' in error))) throw error;
      problems.push(`invalid dataset registry: ${error.message}`);
    }
  }
  const tracked = boundaryWorktreePaths(root);
  const [projectNames, nameProblems] = loadProjectNames(root);
  problems.push(...nameProblems);
  const syntaxJobs: SyntaxJob[] = [];
  const syntaxAt: number[] = [];
  const fileSizes = new Map<string, number>();
  const textCache = new Map<string, ScannedText>();
  let bytes = 0, glbs = 0;
  for (const entry of files) {
    const relative = entry.relative;
    const size = fs.statSync(entry.full).size;
    const suffix = suffixOf(relative);
    problems.push(...relativePathFindings(relative));
    if (entry.isSymlink) problems.push(`symbolic link present: ${relative}`);
    fileSizes.set(relative, size);
    bytes += size;
    if (size > GITHUB_FILE_LIMIT) problems.push(`file exceeds GitHub 100 MiB limit: ${relative} (${size} bytes)`);
    if (suffix === '.glb') {
      glbs += 1;
      if (size <= 2048 && fs.readFileSync(entry.full).toString('latin1').startsWith('version https://git-lfs.github.com/spec/v1\n')) problems.push(`Git LFS pointer instead of the file: ${relative}`);
    }
    if (suffix === '.py') {
      syntaxAt.push(problems.length);
      syntaxJobs.push({ path: entry.full, filename: relative });
      problems.push('');
    }
    if (!TEXT_SUFFIXES.has(suffix)) continue;
    const scanned = scannedText(entry.full, relative, size);
    textCache.set(relative, scanned);
    if (scanned.skipped !== null) problems.push(`text file not scanned: ${relative}: ${scanned.skipped}`);
    if (scanned.text !== null) scanTextFindings(relative, scanned.text, home, projectNames, tracked === null || tracked.has(relative), problems);
  }
  const trackedFiles = tracked !== null ? new Set([...tracked].filter(rel => fileSizes.has(rel) || isFile(path.join(root, rel)))) : new Set(files.map(e => e.relative));
  const worktreeRead = worktreeReader(root);
  checkTrackedDocuments(trackedFiles, worktreeRead, problems);
  problems.push(...legacyProjectModuleFindings(trackedFiles, worktreeRead));
  applyPythonSyntax(syntaxJobs, syntaxAt, problems, 'Python syntax error');
  const boundary = boundaryTreeScan(root, { worktreePaths: tracked, files, fileSizes, textCache }).verdict;
  problems.push(...boundary.problems);
  return { problems: problems.filter(Boolean), files: files.length, bytes, glbs, boundary };
}

function boundaryMain(root: string, staged: boolean, json: boolean): number {
  const { verdict, files } = staged ? boundaryStagedScan(root) : boundaryTreeScan(root);
  if (json) {
    console.log(JSON.stringify({ hits: verdict.hits.map(({ path: file, line, reason, match }) => ({ path: file, line, reason, match })), strict: verdict.strict, exceeded: verdict.exceeded, ok: verdict.ok }));
    return verdict.ok ? 0 : 1;
  }
  console.log(`${staged ? 'staged' : 'boundary'} files: ${files}\nboundary hits: ${verdict.hits.length}${verdict.strict ? ' (strict, no baseline)' : ''}`);
  return reportVerdict('REPOSITORY BOUNDARY CHECK', verdict.problems, verdict.summary);
}

function writeBoundaryBaseline(root: string): number {
  const { verdict, counts } = boundaryTreeScan(root);
  fs.writeFileSync(path.join(root, BOUNDARY_BASELINE_PATH), boundaryBaselineText(counts), 'utf8');
  console.log(`wrote ${BOUNDARY_BASELINE_PATH}: ${Object.values(counts).reduce((s, n) => s + n, 0)} hit(s) across ${Object.keys(counts).length} path/reason pair(s)`);
  for (const hit of verdict.hits) if (hit.kind === 'path' || hit.kind === 'config') console.log(`  never ratcheted, still failing: ${hit.reason}: ${hit.path}`);
  return 0;
}

export function main(argv: string[], root: string = ROOT): number {
  const args = new CliParser('check_repository.ts', 'Check repository packaging, privacy boundaries, and staged content.')
    .option('--staged', { action: 'store_true', help: 'inspect exact staged paths and blobs' })
    .option('--boundary', { action: 'store_true', help: 'run only the repository boundary layer' })
    .option('--json', { action: 'store_true', help: 'with --boundary: print the boundary verdict as JSON' })
    .option('--write-boundary-baseline', { action: 'store_true', help: `regenerate ${BOUNDARY_BASELINE_PATH} from the current worktree` })
    .parse(argv);
  if (args['write_boundary_baseline']) return writeBoundaryBaseline(root);
  if (args['boundary'] || args['json']) return boundaryMain(root, Boolean(args['staged']), Boolean(args['json']));
  if (args['staged']) {
    const [problems, count, boundary] = stagedProblems(root);
    console.log(`staged files: ${count}`);
    return reportVerdict('STAGED REPOSITORY CHECK', problems, boundary?.summary);
  }
  const { problems, files, bytes, glbs, boundary } = treeProblems(root);
  console.log(`repository files: ${files}\nrepository bytes: ${bytes}\nGLB files: ${glbs}`);
  return reportVerdict('REPOSITORY CHECK', problems, boundary.summary);
}

runCli(import.meta.url, main);

import path from 'node:path';
import { fnmatch, INTERNAL_TEXT_PATTERNS } from '../pipeline/builder_deploy_policy.ts';
import { privateTerms, type PrivateTerms } from '../pipeline/private_terms.ts';
import { OperationError, errorText } from '../server/errors.ts';
import { isFile, readText, WINDOWS } from '../server/files.ts';
import { compareCodePoints, isObject } from '../server/json_value.ts';
import { DATA_DIR } from '../server/project_files.ts';
import { foldCase, splitLines, trimText, WHITESPACE } from '../server/text.ts';

export const ROOT = path.resolve(import.meta.dirname, '..');
export const ALLOWED_MARKDOWN_PATHS = new Set(['README.md', 'AGENTS.md', '.github/CONTRIBUTING.md', '.github/pull_request_template.md', '.github/SECURITY.md', 'docs/AUTHORING.md']);
export const REQUIRED_GITIGNORE_LINES = new Set(['**/.*', '/.githooks/*', '!/.githooks/pre-commit']);
export const LOCAL_NOTES_NAMES = new Set(['graph.notes.json']);
export const PROJECT_NAMES_ENV = 'BUILDER_PROJECT_NAMES';
export const BOUNDARY_DATA_KEYS: readonly string[] = ['stepWhy', 'evidence', 'corrects', 'receipt'];
const ROOT_REVIEW_RULES_FILE = 'AGENTS.md';
export const TEXT_SUFFIXES = new Set(['.css', '.csv', '.html', '.js', '.json', '.md', '.mjs', '.mts', '.py', '.svg', '.txt', '.ts', '.yml', '.yaml']);
const ALLOWED_ROOT_DIRS = new Set(['.github', '.githooks', '_design', 'assets', 'builder', 'core', 'docs', 'pipeline', 'scripts', 'server', 'sites', 'tests', 'themes', 'types', DATA_DIR.slice(0, -1)]);
const ALLOWED_ROOT_FILES = new Set(['.gitattributes', '.gitignore', 'license', 'notice', 'package-lock.json', 'eslint.config.js', 'package.json', 'pnpm-lock.yaml', 'pyproject.toml', 'readme.md', 'tsconfig.json', 'tsconfig.node.json', 'tsconfig.tests.json']);
const FORBIDDEN_PARTS = new Set(['.transactions', '_backup', '_history', '_work', '__pycache__']);
const LOCAL_WORKFLOW_PARTS = new Set(['agents', 'conversation-exports', 'conversation_exports', 'prompts', 'session-notes', 'session_notes', 'skills', 'task-notes', 'task_notes', 'transcripts', 'workspace-claims', 'workspace-snapshots', 'workspace_claims', 'workspace_snapshots']);
const LOCAL_WORKFLOW_NAMES = new Set(['agents.md', 'prompt.md', 'prompts.md', 'session.md', 'skill.md', 'task.md', 'tasks.md', 'transcript.md']);
const ALLOWED_HIDDEN_PATHS = new Set(['.gitattributes', '.gitignore', '.githooks/pre-commit', `${DATA_DIR}.gitkeep`]);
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

const parts = (relative: string): string[] => relative.split(WINDOWS ? /[\\/]/ : /\//).filter(p => p !== '' && p !== '.');
export const pathName = (relative: string): string => parts(relative).at(-1) ?? '';
export function pathSuffix(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return '';
  for (let i = 0; i < dot; i++) if (name[i] !== '.') return name.slice(dot);
  return '';
}
export const pathStem = (name: string): string => name.slice(0, name.length - pathSuffix(name).length);
export const posix = (relative: string): string => parts(relative).join('/') || '.';
export const suffixOf = (relative: string): string => foldCase(pathSuffix(pathName(relative)));
const matchLabels = (text: string, patterns: ReadonlyArray<readonly [string, RegExp]>): string[] => patterns.filter(([, re]) => re.test(text)).map(([label]) => label);
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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

export const repositoryPolicyFileFindings = (gitignore: string): string[] => {
  const lines = new Set(splitLines(gitignore).map(trimText));
  return [...REQUIRED_GITIGNORE_LINES].filter(line => !lines.has(line)).sort(compareCodePoints).map(line => `.gitignore is missing required boundary rule: ${line}`);
};

export const LEGACY_MODULE_RE = /^(?:core|builder|pipeline|server|scripts)\/(?:.+\/)?(?:(?:.*[_-])?(?:gantry|printer|xy_belt|z_belt)|frame[-_](?:model|build|config|context|geometry|hardware|placement|scene)|legacy[-_]project[-_]plugin)/i;
export const legacyModuleFindings = (files: Iterable<string>): string[] =>
  [...files].filter(file => /\.(?:ts|mts|py)$/.test(file) && !/\.(?:test|support)\.ts$/.test(file) && LEGACY_MODULE_RE.test(file)).map(file => `legacy project module: ${file}`);

const lineAt = (text: string, index: number): number => text.slice(0, index).split('\n').length;
type Found = [name: string, match: string, start: number];
function firstClaims(text: string, rules: Iterable<readonly [string, RegExp]>, taken: (start: number, end: number, from: number, to: number) => boolean): Found[] {
  const spans: [number, number][] = [], found: Found[] = [];
  for (const [name, pattern] of rules) {
    const claimed = [...spans];
    for (const { 0: match, index: start } of text.matchAll(pattern)) {
      const end = start + match.length;
      if (claimed.some(([from, to]) => taken(start, end, from, to))) continue;
      spans.push([start, end]);
      found.push([name, match, start]);
    }
  }
  return found;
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

export const FIXTURE_EXTRUSION = joinParts('HF', 'SB5');
export const BUILTIN_NAMES: readonly string[] = [
  joinParts('Vo', 'ron'), joinParts('Tri', 'dent'), joinParts('L', 'DO'), joinParts('Mi', 'sumi'),
  FIXTURE_EXTRUSION, joinParts('HF', 'S5'), joinParts('HF', 'S3'), joinParts('HB', 'LTSB5'), joinParts('HB', 'LTDB5'),
  joinParts('Open', 'Builds'), joinParts('Gates ', 'Belt'), joinParts('MG', 'N9'), joinParts('MG', 'N12'),
  joinParts('EPX ', '86FR'), joinParts('Carbon ', 'M2'),
  joinParts('Chamber ', 'Heaters'), joinParts('Monolith ', 'Gantry'), joinParts('Monolith ', 'Zero'), joinParts('Cloaked', 'Wayne'),
  joinParts('Isolation ', 'Foot'), joinParts('Vibration Isolation ', 'Feet'),
  joinParts('Mesh ', 'Skirts'), joinParts('Perforated Mesh ', 'Skirts'),
  joinParts('Motorized Belt ', 'Tensioner'), joinParts('v2-', 'base'), joinParts('vt-', 'base'),
  joinParts('Monolith ', 'Panels'), joinParts('Monolith ', 'Frame'),
];
const BUILTIN_TERMS: ProjectNameTerms = { ids: [], names: BUILTIN_NAMES, terms: [], caseSensitiveTerms: [] };
const allowedExtrusions = (file: string): number => file.startsWith('tests/fixtures/enclosure/') ? 352 : fnmatch(file, 'tests/server/joins*.test.ts') ? 9 : 0;

export function parseProjectNames(text: string | null, label: string = PROJECT_NAMES_ENV): [ProjectNameTerms | null, string[]] {
  if (text === null) return [null, []];
  let doc: unknown;
  try { doc = JSON.parse(text); } catch (error) { return [null, [`invalid ${label}: ${errorText(error)}`]]; }
  if (!isObject(doc)) return [null, [`invalid ${label}: expected an object`]];
  const problems: string[] = [], source = doc;
  const list = (field: string, required = true): string[] => {
    const value = source[field];
    if (value === undefined && !required) return [];
    if (Array.isArray(value) && value.every((item): item is string => typeof item === 'string' && trimText(item) !== '')) return value;
    problems.push(`invalid ${label}: ${value === undefined ? `missing ${field}` : `${field} must be a list of non-empty strings`}`);
    return [];
  };
  const terms = { ids: list('ids'), names: list('names'), terms: list('terms'), caseSensitiveTerms: list('caseSensitiveTerms', false) };
  return problems.length ? [null, problems] : [terms, []];
}

export function loadProjectNames(root: string, env: NodeJS.ProcessEnv = process.env): [ProjectNameTerms | null, string[]] {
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

export function projectNameHits(relative: string, text: string, terms: ProjectNameTerms): ProjectNameHit[] {
  const file = posix(relative);
  if (isProjectNameExempt(file)) return [];
  return firstClaims(text, compiledProjectNamePatterns(terms).map(pattern => ['', pattern] as const), (start, end, from, to) => start < to && from < end)
    .sort((a, b) => a[2] - b[2]).map(([, term, start]) => ({ path: file, line: lineAt(text, start), term }));
}

export function projectNameFindings(relative: string, text: string, terms: ProjectNameTerms = BUILTIN_TERMS): string[] {
  let allowed = terms === BUILTIN_TERMS ? allowedExtrusions(posix(relative)) : 0;
  return projectNameHits(relative, text, terms).filter(hit => foldCase(hit.term) !== foldCase(FIXTURE_EXTRUSION) || --allowed < 0)
    .map(hit => `project, vendor or printer name in ${hit.path}:${hit.line}: ${hit.term}`);
}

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

export function packageScripts(text: string | null): Set<string> {
  try {
    const doc: unknown = JSON.parse(text ?? '');
    return new Set(isObject(doc) && isObject(doc['scripts']) ? Object.keys(doc['scripts']) : []);
  } catch { return new Set(); }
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

export interface BoundaryHit { path: string; line: number; reason: string; match: string }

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

function deployPolicyPattern(label: string): RegExp {
  const found = INTERNAL_TEXT_PATTERNS.find(([name]) => name === label);
  if (!found) throw new OperationError(`builder deploy policy no longer defines the pattern: ${label}`);
  return found[1].flags.includes('g') ? found[1] : new RegExp(found[1].source, found[1].flags + 'g');
}

const BOUNDARY_TEXT_RULES: ReadonlyArray<readonly [string, RegExp]> = [
  ['maintainer wording', new RegExp(`${NO_WORD_BEFORE}${MAINT}s?(?:['\u2019]s|['\u2019])?[${SPACE}]+(?:${RUL}|decision|approval|dictation)s?${NO_WORD_AFTER}`, 'giu')],
  ['dated attribution', new RegExp(`${NO_WORD_BEFORE}${MAINT}s?['\u2019]?s?[${SPACE},:;(]*${ISO_DATE}`, 'giu')],
  ['agent process wording', new RegExp(`${NO_WORD_BEFORE}${AGENT_IC}${NO_WORD_AFTER}`, 'giu')],
  ['dated quote', new RegExp(`${ISO_DATE}[:,)]?[ \\t]+\\(?["\\u201c]|${NO_WORD_BEFORE}(?:his|her)[ \\t]+${ISO_DATE}|${NO_WORD_BEFORE}(?:his|her|their)[ \\t]+words${NO_WORD_AFTER}|(?://|${LINE_START}[ \\t]*\\*)[^\\n"]*${ISO_DATE}[^\\n"]*["\\u201c]`, 'giu')],
  ['person in a comment', new RegExp(`(?://|${LINE_START}[ \\t]*\\*)[^\\n]*?${NO_WORD_BEFORE}(?:${PRONOUNS})${NO_WORD_AFTER}`, 'giu')],
  ['quoted feedback', new RegExp(`(?://|${LINE_START}[ \\t]*\\*)[^\\n"]*(?<=[\\s(:])["\\u201c](?=[^"\\u201d]{0,400}?${NO_WORD_BEFORE}(?:we|I|us|our|should|it's|don't|doesn't|isn't|that's)${NO_WORD_AFTER})(?:[^"\\u201d\\s]*\\s+){5}`, 'giu')],
  ['dated lane', new RegExp(`${ISO_DATE}[${SPACE}-]+${LANE}s?${NO_WORD_AFTER}|${NO_WORD_BEFORE}${LANE}s?[${SPACE}]+(?:of[${SPACE}]+|from[${SPACE}]+)?${ISO_DATE}`, 'giu')],
  ['private network endpoint', new RegExp(`(?:(?<=://)(?:${PRIVATE_IPV4})|${NO_WORD_BEFORE}(?:${PRIVATE_IPV4})(?=:\\p{Nd}))`, 'gu')],
  ['session reference', new RegExp(`${NO_WORD_BEFORE}${SESS}s?[${SPACE}]+(?:id[${SPACE}]+|#)?[0-9a-f]{8}(?:-[0-9a-f]{4}){0,3}(?:-[0-9a-f]{12})?${NO_WORD_AFTER}`, 'giu')],
  ['lane identifier', deployPolicyPattern('review ' + LANE)],
  [`${RUL} reference`, deployPolicyPattern(`${RUL} reference`)],
];

const WORKFLOW_KEY = 'internalWorkflow';
const WATCHED_DATA_KEYS = [...BOUNDARY_DATA_KEYS, WORKFLOW_KEY];
const DATA_LOCATOR_RE = new RegExp(`(?<!\\\\)"(${WATCHED_DATA_KEYS.join('|')})"[${SPACE}]*:`, 'gu');
const clip = (text: string): string => text.length > MATCH_CLIP ? `${text.slice(0, MATCH_CLIP - 3)}...` : text;

export function boundaryPathHits(relative: string, terms: PrivateTerms = privateTerms(ROOT)): BoundaryHit[] {
  const file = posix(relative), folded = parts(relative).map(foldCase);
  return terms.paths.filter(([, rule]) => rule(folded)).map(([reason]) => ({ path: file, line: 0, reason, match: file }));
}

export function boundaryDataHits(relative: string, text: string): BoundaryHit[] {
  const file = posix(relative);
  if (!foldCase(file).startsWith(DATA_DIR) || !foldCase(file).endsWith('.json') || !WATCHED_DATA_KEYS.some(key => text.includes(`"${key}"`))) return [];
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return []; }
  const spelled = [...text.matchAll(DATA_LOCATOR_RE)], seen = new Map<string, number>(), hits: BoundaryHit[] = [];
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    if (!isObject(value) || Array.isArray(value)) return;
    for (const [key, item] of Object.entries(value)) {
      if (WATCHED_DATA_KEYS.includes(key)) {
        const nth = seen.get(key) ?? 0, at = spelled.filter(match => match[1] === key)[nth]?.index;
        seen.set(key, nth + 1);
        const workflow = key === WORKFLOW_KEY;
        if (!workflow || typeof item === 'string' && trimText(item)) hits.push({ path: file, line: at === undefined ? 0 : lineAt(text, at), reason: workflow ? 'data internal workflow text' : `data key ${key}`, match: clip(workflow ? String(item) : `"${key}"`) });
      }
      walk(item);
    }
  };
  walk(doc);
  return hits;
}

export function boundaryContentHits(relative: string, text: string, terms: PrivateTerms = privateTerms(ROOT)): BoundaryHit[] {
  const file = posix(relative);
  return [
    ...firstClaims(text, [...BOUNDARY_TEXT_RULES, ...terms.text], (start, _end, from, to) => from <= start && start < to).map(([reason, match, start]) => ({ path: file, line: lineAt(text, start), reason, match: clip(match) })),
    ...boundaryDataHits(file, text),
  ];
}
export const boundaryFileHits = (relative: string, text: string | null, terms?: PrivateTerms): BoundaryHit[] =>
  [...boundaryPathHits(relative, terms), ...(text === null ? [] : boundaryContentHits(relative, text, terms))];

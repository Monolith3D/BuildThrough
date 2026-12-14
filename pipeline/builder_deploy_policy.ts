import path from 'node:path';
import { WINDOWS } from '../server/files.ts';
import { compareCodePoints, isObject, show } from '../server/json_value.ts';
import { WHITESPACE } from '../server/text.ts';
import { deepCopy, objectKeys, parse } from '../server/storage_json.ts';
import { must } from '../server/checked.ts';
import { privateTerms } from './private_terms.ts';
import { BUILDER_FILES, PRIVATE_DIR, areaFolderRel, authoringFieldGlobs, bundleGlob } from '../server/project_files.ts';

export function pathName(value: string): string {
  const parts = value.split(WINDOWS ? /[\\/]/ : /\//).filter(part => part !== '' && part !== '.');
  return parts[parts.length - 1] ?? '';
}

export function pathSuffix(value: string): string {
  const name = pathName(value);
  if (name === '..') return '';
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(index) : '';
}

export function pathStem(value: string): string {
  const name = pathName(value);
  if (name === '..') return name;
  const index = name.lastIndexOf('.');
  return index > 0 ? name.slice(0, index) : name;
}

function fnmatchNormcase(value: string): string {
  return WINDOWS ? value.replace(/\//g, '\\').toLowerCase() : value;
}

const FNMATCH_CACHE = new Map<string, RegExp>();

function fnmatchRegex(pattern: string): RegExp {
  const cached = FNMATCH_CACHE.get(pattern);
  if (cached) return cached;
  const chars = [...pattern];
  let out = '';
  let index = 0;
  for (;;) {
    const char = chars[index];
    if (char === undefined) break;
    index += 1;
    if (char === '*') {
      while (chars[index] === '*') index += 1;
      out += '[\\s\\S]*';
    } else if (char === '?') {
      out += '[\\s\\S]';
    } else if (char === '[') {
      let end = index;
      if (chars[end] === '!') end += 1;
      if (chars[end] === ']') end += 1;
      while (end < chars.length && chars[end] !== ']') end += 1;
      if (end >= chars.length) {
        out += '\\[';
      } else {
        let body = chars.slice(index, end).join('');
        index = end + 1;
        body = body.replace(/\\/g, '\\\\');
        if (body.startsWith('!')) body = '^' + body.slice(1);
        else if (body.startsWith('^')) body = '\\' + body;
        out += body ? `[${body.replace(/\]/g, '\\]')}]` : '(?!)';
      }
    } else {
      out += char.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    }
  }
  const compiled = new RegExp(`^(?:${out})$`, 'u');
  FNMATCH_CACHE.set(pattern, compiled);
  return compiled;
}

export function fnmatch(name: string, pattern: string): boolean {
  return fnmatchRegex(fnmatchNormcase(pattern)).test(fnmatchNormcase(name));
}

const W = '[\\p{L}\\p{N}_]';
const D = '\\p{Nd}';
const S = WHITESPACE;
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;
const HUB_TOKEN_PREFIX = 'g' + 'h';

function globalPattern(source: string, flags = ''): RegExp { return new RegExp(source, 'gu' + flags); }

export const AUTHOR_ONLY_CORE_MODULES = ['core/stands-for-lint.js', 'core/carrier-lint.js', 'core/empty-atom-lint.js'] as const;
export const FORBIDDEN_BUNDLE_EXTS = ['.py', '.bak', '.xlsx', '.md', '.map', '.step', '.stp', '.obj', '.mtl'] as const;
export const FORBIDDEN_BUNDLE_NAME_SUFFIXES = ['.bak', '.changelog.md', '.test.ts', '.report.json', '_report.json', '-report.json'] as const;
export const FORBIDDEN_BUNDLE_PATH_PARTS = [
  'pipeline/', 'authoring/', '_design/', '_qa/', 'diagnostics/', '_diagnostics/', 'reports/', '_reports/', 'audit/', '_audit/',
  BUILDER_FILES.transactions, BUILDER_FILES.history, areaFolderRel('authored'), `${PRIVATE_DIR}/`,
] as const;
export const FORBIDDEN_BUNDLE_NAMES = ['studio.html', BUILDER_FILES.localRegistry, ...AUTHOR_ONLY_CORE_MODULES] as const;
export const FORBIDDEN_BUNDLE_DIAGNOSTIC_FILES = new Set([
  'known-issues.json', 'known_issues.json', 'internal-issues.json', 'internal_issues.json',
  'pipeline-issues.json', 'pipeline_issues.json', 'ui-issues.json', 'ui_issues.json',
  'issues.json', 'diagnostics.json', 'pipeline-warnings.json', 'pipeline_warnings.json',
  'build-warnings.json', 'build_warnings.json', 'stale-cards.json', 'stale_cards.json',
  'card-status.json', 'card_status.json', 'attention.json', 'thumbnail.json',
]);
export const FORBIDDEN_BUNDLE_DIAGNOSTIC_KEYS = new Set([
  'stalecards', 'stalethumbnails', 'skippedcaptures', 'failedcaptures',
  'cardstatus', 'thumbnailstatus',
  'internalissues', 'internaluiissues', 'pipelineissues', 'knownissues', 'uiissues',
  'pipelinewarnings', 'internalwarnings', 'buildwarnings',
  'pipelinediagnostics', 'internaldiagnostics', 'builddiagnostics',
  'reviewissues', 'reviewfindings', 'agentattention',
]);
export const ALLOWED_EXTERNAL_DYNAMIC_IMPORTS: readonly string[] = [
  'https://cdn.jsdelivr.net/npm/replicad-opencascadejs@1.1.0/dist/replicad_single.js',
];
export const REQUIRED_IMPORTMAP: Record<string, string> = { three: './vendor/three/three.module.js', 'three/addons/': './vendor/three/addons/' };

const IMPORTMAP_RE = new RegExp(`<script[^>]*${B}type=['"]importmap['"][^>]*>([\\s\\S]*?)</script>`, 'iu');
export const LOCAL_PATH_RE = /(?:(?<![A-Za-z0-9])[A-Za-z]:[\\/]|\/(?:Users|home)\/)/iu;
const LOCAL_PATH_ALL = new RegExp(LOCAL_PATH_RE.source, 'giu');
export const PUBLIC_CREDENTIAL_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['private key', globalPattern('-'.repeat(5) + 'BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY' + '-'.repeat(5))],
  ['GitHub token', globalPattern(`${B}(?:${HUB_TOKEN_PREFIX}[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})${B}`)],
  ['OpenAI API key', globalPattern(`${B}sk-(?:proj-)?[A-Za-z0-9_-]{20,}${B}`)],
  ['AWS access key', globalPattern(`${B}AKIA[0-9A-Z]{16}${B}`)],
  ['Slack token', globalPattern(`${B}xox[baprs]-[0-9A-Za-z-]{10,}${B}`)],
];

const RUL = 'rul' + 'ing';
export const INTERNAL_TEXT_PATTERNS: readonly (readonly [string, RegExp])[] = [
  ['maintainer reference', globalPattern(`${B}maintainers?${B}`, 'i')],
  ['work marker', globalPattern(`${B}(?:TODO|FIXME|XXX|HACK)${B}`)],
  ['working date', globalPattern(`${B}20${D}${D}-${D}${D}-${D}${D}`)],
  ['tester reference', globalPattern(`${B}testers?${B}`, 'i')],
  [`${RUL} reference`, globalPattern(`${B}${RUL}s?${B}`, 'i')],
  ['review' + ' lane', globalPattern(`(?<![-\\p{L}\\p{N}_])lane(?:[-/][a-z0-9]|${D})|${B}(?:review|work|task|agent)${S}+lanes?${B}`, 'i')],
  ['unshipped document', globalPattern(`[\\p{L}\\p{N}_./-]+\\.(?:xlsx|xlsm|docx|pptx|md)${B}`, 'i')],
  ['CAD lineage', globalPattern('urn:adsk', 'i')],
  ['measurement artifact metadata', globalPattern(`${B}measurementArtifacts?${B}`, 'i')],
  ['authoring instruction', globalPattern(`${B}hand-editable${B}`, 'i')],
  ['authoring guidance', globalPattern(`${B}candidate${S}+carts?${B}|${B}twin'?s?${S}+occurrences?${B}`, 'i')],
  ['pipeline diagnostic wording', globalPattern(
    `${B}(?:internal(?:(?:${S}|[_-])+ui)?(?:${S}|[_-])+(?:issues?|warnings?|diagnostics?|errors?|notices?)`
    + `|pipeline(?:${S}|[_-])+(?:issues?|warnings?|diagnostics?|errors?|imperfections?)`
    + `|known[ _-]?issues?|ui[ _-]?issues?`
    + `|(?:build|packaging)[ _-]?(?:warnings?|diagnostics?|reports?)`
    + `|review[ _-]?(?:issues?|findings?|diagnostics?)`
    + `|stale[ _-]?(?:thumbnails?|cards?)`
    + `|(?:skipped|failed)[ _-]?captures?`
    + `|capture(?:${S}|[_-])+(?:failed|skipped|warnings?|diagnostics?)`
    + `|agent[ _-]?attention)${B}`, 'i')],
];

export const INTERNAL_TEXT_ALLOWLIST: readonly (readonly [string, string, RegExp])[] = [
  ['the deployed cache-busting build stamp, read by the Builder', 'core/progress-constants.js',
    globalPattern(`BUNDLE_VERSION${S}*=${S}*'20${D}${D}-${D}${D}-${D}${D}[a-z]?'`)],
  ['third-party licence text shipped to satisfy its own terms', '*LICENSE*.txt', globalPattern('[\\s\\S]*')],
  ['third-party licence text shipped to satisfy its own terms', '*license*.txt', globalPattern('[\\s\\S]*')],
  ['the repository NOTICE, shipped byte for byte, names the contributing guide', 'NOTICE.txt', globalPattern('CONTRIBUTING\\.md')],
  ['third-party code shipped as its authors publish it', 'vendor/three/*', globalPattern('[\\s\\S]*')],
  ['third-party code shipped as its authors publish it', 'assets/vendor/*', globalPattern('[\\s\\S]*')],
];

function lineOf(text: string, index: number): number {
  let count = 1;
  for (let position = text.indexOf('\n'); position !== -1 && position < index; position = text.indexOf('\n', position + 1)) count += 1;
  return count;
}

function allowedSpans(relativePath: string, text: string): [number, number][] {
  const spans: [number, number][] = [];
  for (const [, glob, pattern] of INTERNAL_TEXT_ALLOWLIST) {
    if (!fnmatch(relativePath, glob)) continue;
    for (const match of text.matchAll(pattern)) spans.push([match.index, match.index + match[0].length]);
  }
  return spans;
}

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');

export function internalTextLeaks(relativePath: string, text: string): [string, number][] {
  const allowed = allowedSpans(relativePath, text);
  const findings: [string, number][] = [];
  const terms = privateTerms(REPOSITORY_ROOT);
  for (const problem of terms.problems) findings.push([problem, 0]);
  for (const [reason, pattern] of [...INTERNAL_TEXT_PATTERNS, ...terms.text]) {
    for (const match of text.matchAll(pattern)) {
      if (allowed.some(([start, end]) => start <= match.index && match.index + match[0].length <= end)) continue;
      findings.push([`${reason} (${show(match[0])})`, lineOf(text, match.index)]);
    }
  }
  return findings;
}

export const BUNDLE_INTERNAL_JSON_FIELDS: Record<string, readonly (readonly string[])[]> = {
  ...authoringFieldGlobs(),
  [`${BUILDER_FILES.profiles}*.profile.json`]: [['source']],
};

export const BUNDLE_PROVENANCE_JSON_KEYS: Record<string, readonly string[]> = {
  [bundleGlob('xyBeltPaths')]: ['source', 'note', 'lineage', 'measurementArtifacts'],
};

export function provenanceJsonKeys(relativePath: string): readonly string[] {
  for (const [glob, keys] of Object.entries(BUNDLE_PROVENANCE_JSON_KEYS)) {
    if (fnmatch(relativePath, glob)) return keys;
  }
  return [];
}

function pruneJsonKeys(node: unknown, keys: readonly string[], removed: string[], trail: string[]): void {
  if (isObject(node)) {
    for (const key of objectKeys(node).filter(item => keys.includes(item))) {
      delete node[key];
      removed.push([...trail, key].join('/'));
    }
    for (const key of objectKeys(node)) pruneJsonKeys(node[key], keys, removed, [...trail, key]);
    return;
  }
  if (Array.isArray(node)) node.forEach((value, index) => { pruneJsonKeys(value, keys, removed, [...trail, String(index)]); });
}

export function stripProvenanceJsonKeys(relativePath: string, document: unknown): [unknown, string[]] {
  const keys = provenanceJsonKeys(relativePath);
  if (!keys.length) return [document, []];
  const pruned = deepCopy(document);
  const removed: string[] = [];
  pruneJsonKeys(pruned, keys, removed, []);
  return [pruned, removed.sort(compareCodePoints)];
}

export function internalJsonFieldPaths(relativePath: string): readonly (readonly string[])[] {
  for (const [glob, fieldPaths] of Object.entries(BUNDLE_INTERNAL_JSON_FIELDS)) {
    if (fnmatch(relativePath, glob)) return fieldPaths;
  }
  return [];
}

function pruneJsonPath(node: unknown, fieldPath: readonly string[], removed: string[], trail: string[]): void {
  const head = fieldPath[0];
  if (!isObject(node) || head === undefined) return;
  const rest = fieldPath.slice(1);
  if (head === '*') {
    for (const key of objectKeys(node)) pruneJsonPath(node[key], rest, removed, [...trail, key]);
    return;
  }
  if (!rest.length) {
    if (Object.prototype.hasOwnProperty.call(node, head)) {
      delete node[head];
      removed.push([...trail, head].join('/'));
    }
    return;
  }
  pruneJsonPath(Object.prototype.hasOwnProperty.call(node, head) ? node[head] : null, rest, removed, [...trail, head]);
}

export function shippedAuthoringFields(relativePath: string, document: unknown): string[] {
  return [...stripInternalJsonFields(relativePath, document)[1], ...stripProvenanceJsonKeys(relativePath, document)[1]];
}

function collectDiagnosticKeys(node: unknown, found: string[], trail: string[]): void {
  if (isObject(node)) {
    for (const key of objectKeys(node)) {
      const next = [...trail, key];
      if (FORBIDDEN_BUNDLE_DIAGNOSTIC_KEYS.has(key.toLowerCase().replace(/[_-]/g, ''))) found.push(next.join('/'));
      collectDiagnosticKeys(node[key], found, next);
    }
    return;
  }
  if (Array.isArray(node)) node.forEach((value, index) => { collectDiagnosticKeys(value, found, [...trail, String(index)]); });
}

export function shippedPipelineDiagnosticFields(document: unknown): string[] {
  const found: string[] = [];
  collectDiagnosticKeys(document, found, []);
  return found.sort(compareCodePoints);
}

export function stripInternalJsonFields(relativePath: string, document: unknown): [unknown, string[]] {
  const fieldPaths = internalJsonFieldPaths(relativePath);
  if (!fieldPaths.length) return [document, []];
  const pruned = deepCopy(document);
  const removed: string[] = [];
  for (const fieldPath of fieldPaths) pruneJsonPath(pruned, fieldPath, removed, []);
  return [pruned, removed.sort(compareCodePoints)];
}

export function localTextLeaks(text: string): [string, number][] {
  return [...text.matchAll(LOCAL_PATH_ALL)].map(match => ['local-path', lineOf(text, match.index)]);
}

export function publicCredentialLeaks(text: string): [string, number][] {
  const out: [string, number][] = [];
  for (const [label, pattern] of PUBLIC_CREDENTIAL_PATTERNS) {
    for (const match of text.matchAll(pattern)) out.push([label, lineOf(text, match.index)]);
  }
  return out;
}

function lstripDotSlash(text: string): string {
  let out = text;
  while (out.startsWith('./') || out.startsWith('/')) out = out.startsWith('./') ? out.slice(2) : out.slice(1);
  return out;
}

export function forbiddenBundlePathReason(pathText: string): string | null {
  const normalized = lstripDotSlash(pathText.replace(/\\/g, '/'));
  const lower = normalized.toLowerCase();
  if ((FORBIDDEN_BUNDLE_NAMES as readonly string[]).includes(normalized)) return 'forbidden bundle file';
  if (FORBIDDEN_BUNDLE_DIAGNOSTIC_FILES.has(pathName(lower))) return 'internal pipeline diagnostic file';
  if (FORBIDDEN_BUNDLE_NAME_SUFFIXES.some(suffix => lower.endsWith(suffix))) return 'forbidden bundle suffix';
  if ((FORBIDDEN_BUNDLE_EXTS as readonly string[]).includes(pathSuffix(normalized).toLowerCase())) return 'forbidden bundle extension';
  if (FORBIDDEN_BUNDLE_PATH_PARTS.some(part => lower.includes(part.toLowerCase()))) return 'forbidden bundle path';
  return null;
}

export function importmapImports(html: string): Record<string, unknown> {
  const match = IMPORTMAP_RE.exec(html);
  if (!match) return {};
  let document: unknown;
  try {
    document = parse(must(match[1], 'importmap text'));
  } catch {
    return {};
  }
  const imports = isObject(document) ? document.imports : null;
  return isObject(imports) ? imports : {};
}

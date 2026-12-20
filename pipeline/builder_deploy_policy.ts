import path from 'node:path';
import { WINDOWS } from '../server/files.ts';
import { compareCodePoints, isObject, show } from '../server/json_value.ts';
import { WHITESPACE } from '../server/text.ts';
import { deepCopy, objectKeys, parse } from '../server/storage_json.ts';
import { must } from '../server/checked.ts';
import { privateTerms } from './private_terms.ts';
import { BUILDER_FILES, PRIVATE_DIR, areaFolderRel, authoringFieldGlobs, bundleGlob } from '../server/project_files.ts';

export const pathName = (value: string): string => value.split(WINDOWS ? /[\\/]/ : /\//).filter(p => p !== '' && p !== '.').at(-1) ?? '';
export function pathSuffix(value: string): string {
  const n = pathName(value);
  const i = n === '..' ? -1 : n.lastIndexOf('.');
  return i > 0 ? n.slice(i) : '';
}
export function pathStem(value: string): string {
  const n = pathName(value);
  const i = n === '..' ? -1 : n.lastIndexOf('.');
  return i > 0 ? n.slice(0, i) : n;
}

const normcase = (v: string): string => WINDOWS ? v.replace(/\//g, '\\').toLowerCase() : v;
const FNMATCH_CACHE = new Map<string, RegExp>();

function fnmatchRegex(pattern: string): RegExp {
  const cached = FNMATCH_CACHE.get(pattern);
  if (cached) return cached;
  const chars = [...pattern];
  let out = '', i = 0;
  while (i < chars.length) {
    const ch = chars[i++];
    if (ch === undefined) break;
    if (ch === '*') {
      while (chars[i] === '*') i++;
      out += '[\\s\\S]*';
    }
    else if (ch === '?') out += '[\\s\\S]';
    else if (ch === '[') {
      let end = i;
      if (chars[end] === '!') end++;
      if (chars[end] === ']') end++;
      while (end < chars.length && chars[end] !== ']') end++;
      if (end >= chars.length) out += '\\[';
      else {
        let body = chars.slice(i, end).join('').replace(/\\/g, '\\\\');
        i = end + 1;
        body = body.startsWith('!') ? '^' + body.slice(1) : body.startsWith('^') ? '\\' + body : body;
        out += body ? `[${body.replace(/\]/g, '\\]')}]` : '(?!)';
      }
    } else out += ch.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  const compiled = new RegExp(`^(?:${out})$`, 'u');
  FNMATCH_CACHE.set(pattern, compiled);
  return compiled;
}

export const fnmatch = (name: string, pattern: string): boolean => fnmatchRegex(normcase(pattern)).test(normcase(name));

const W = '[\\p{L}\\p{N}_]';
const D = '\\p{Nd}';
const S = WHITESPACE;
const B = `(?:(?<=${W})(?!${W})|(?<!${W})(?=${W}))`;
const HUB_TOKEN_PREFIX = 'g' + 'h', RUL = 'rul' + 'ing';
const globalPattern = (source: string, flags = ''): RegExp => new RegExp(source, 'gu' + flags);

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
  'stalecards', 'stalethumbnails', 'skippedcaptures', 'failedcaptures', 'cardstatus', 'thumbnailstatus',
  'internalissues', 'internaluiissues', 'pipelineissues', 'knownissues', 'uiissues',
  'pipelinewarnings', 'internalwarnings', 'buildwarnings', 'pipelinediagnostics', 'internaldiagnostics', 'builddiagnostics',
  'reviewissues', 'reviewfindings', 'agentattention',
]);
export const ALLOWED_EXTERNAL_DYNAMIC_IMPORTS: readonly string[] = ['https://cdn.jsdelivr.net/npm/replicad-opencascadejs@1.1.0/dist/replicad_single.js'];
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
  ['the deployed cache-busting build stamp, read by the Builder', 'core/progress-constants.js', globalPattern(`BUNDLE_VERSION${S}*=${S}*'20${D}${D}-${D}${D}-${D}${D}[a-z]?'`)],
  ['third-party licence text shipped to satisfy its own terms', '*LICENSE*.txt', globalPattern('[\\s\\S]*')],
  ['third-party licence text shipped to satisfy its own terms', '*license*.txt', globalPattern('[\\s\\S]*')],
  ['the repository NOTICE, shipped byte for byte, names the contributing guide', 'NOTICE.txt', globalPattern('CONTRIBUTING\\.md')],
  ['third-party code shipped as its authors publish it', 'vendor/three/*', globalPattern('[\\s\\S]*')],
  ['third-party code shipped as its authors publish it', 'assets/vendor/*', globalPattern('[\\s\\S]*')],
];

function lineOf(text: string, index: number): number {
  let count = 1;
  for (let pos = text.indexOf('\n'); pos !== -1 && pos < index; pos = text.indexOf('\n', pos + 1)) count++;
  return count;
}

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, '..');

export function internalTextLeaks(relativePath: string, text: string): [string, number][] {
  const allowed: [number, number][] = INTERNAL_TEXT_ALLOWLIST
    .filter(([, glob]) => fnmatch(relativePath, glob))
    .flatMap(([, , pattern]) => [...text.matchAll(pattern)].map(m => [m.index, m.index + m[0].length] as [number, number]));
  const terms = privateTerms(REPOSITORY_ROOT);
  const findings: [string, number][] = terms.problems.map(problem => [problem, 0]);
  for (const [reason, pattern] of [...INTERNAL_TEXT_PATTERNS, ...terms.text]) {
    for (const m of text.matchAll(pattern)) {
      if (!allowed.some(([s, e]) => s <= m.index && m.index + m[0].length <= e)) findings.push([`${reason} (${show(m[0])})`, lineOf(text, m.index)]);
    }
  }
  return findings;
}

export const BUNDLE_INTERNAL_JSON_FIELDS: Record<string, readonly (readonly string[])[]> = {
  ...authoringFieldGlobs(),
  [`${BUILDER_FILES.profiles}*.profile.json`]: [['source']],
  [`${BUILDER_FILES.pairs}*.json`]: [['note']],
};
export const BUNDLE_PROVENANCE_JSON_KEYS: Record<string, readonly string[]> = {
  [bundleGlob('xyBeltPaths')]: ['source', 'note', 'lineage', 'measurementArtifacts'],
};

const matchGlob = <T>(table: Record<string, readonly T[]>, relativePath: string): readonly T[] =>
  Object.entries(table).find(([glob]) => fnmatch(relativePath, glob))?.[1] ?? [];

export const provenanceJsonKeys = (relativePath: string): readonly string[] => matchGlob(BUNDLE_PROVENANCE_JSON_KEYS, relativePath);
export const internalJsonFieldPaths = (relativePath: string): readonly (readonly string[])[] => matchGlob(BUNDLE_INTERNAL_JSON_FIELDS, relativePath);

function pruneJsonKeys(node: unknown, keys: readonly string[], removed: string[], trail: string[]): void {
  if (isObject(node)) {
    for (const key of objectKeys(node)) {
      if (keys.includes(key)) {
        delete node[key];
        removed.push([...trail, key].join('/'));
      }
      else pruneJsonKeys(node[key], keys, removed, [...trail, key]);
    }
  } else if (Array.isArray(node)) node.forEach((v, i) => pruneJsonKeys(v, keys, removed, [...trail, String(i)]));
}

function pruneJsonPath(node: unknown, fieldPath: readonly string[], removed: string[], trail: string[]): void {
  const [head, ...rest] = fieldPath;
  if (!isObject(node) || head === undefined) return;
  if (head === '*') {
    for (const k of objectKeys(node)) pruneJsonPath(node[k], rest, removed, [...trail, k]);
    return;
  }
  if (!rest.length) {
    if (Object.hasOwn(node, head)) {
      delete node[head];
      removed.push([...trail, head].join('/'));
    }
    return;
  }
  pruneJsonPath(Object.hasOwn(node, head) ? node[head] : null, rest, removed, [...trail, head]);
}

function stripMatched(hasItems: boolean, document: unknown, apply: (pruned: unknown, removed: string[]) => void): [unknown, string[]] {
  if (!hasItems) return [document, []];
  const pruned = deepCopy(document), removed: string[] = [];
  apply(pruned, removed);
  return [pruned, removed.sort(compareCodePoints)];
}

export const stripProvenanceJsonKeys = (relativePath: string, document: unknown): [unknown, string[]] => {
  const keys = provenanceJsonKeys(relativePath);
  return stripMatched(keys.length > 0, document, (pruned, removed) => pruneJsonKeys(pruned, keys, removed, []));
};
export const stripInternalJsonFields = (relativePath: string, document: unknown): [unknown, string[]] => {
  const paths = internalJsonFieldPaths(relativePath);
  return stripMatched(paths.length > 0, document, (pruned, removed) => {
    for (const p of paths) pruneJsonPath(pruned, p, removed, []);
  });
};
export const shippedAuthoringFields = (relativePath: string, document: unknown): string[] =>
  [...stripInternalJsonFields(relativePath, document)[1], ...stripProvenanceJsonKeys(relativePath, document)[1]];

function collectDiagnosticKeys(node: unknown, found: string[], trail: string[]): void {
  if (isObject(node)) {
    for (const key of objectKeys(node)) {
      const next = [...trail, key];
      if (FORBIDDEN_BUNDLE_DIAGNOSTIC_KEYS.has(key.toLowerCase().replace(/[_-]/g, ''))) found.push(next.join('/'));
      collectDiagnosticKeys(node[key], found, next);
    }
  } else if (Array.isArray(node)) node.forEach((v, i) => collectDiagnosticKeys(v, found, [...trail, String(i)]));
}

export function shippedPipelineDiagnosticFields(document: unknown): string[] {
  const found: string[] = [];
  collectDiagnosticKeys(document, found, []);
  return found.sort(compareCodePoints);
}

export const localTextLeaks = (text: string): [string, number][] => [...text.matchAll(LOCAL_PATH_ALL)].map(m => ['local-path', lineOf(text, m.index)]);
export const publicCredentialLeaks = (text: string): [string, number][] =>
  PUBLIC_CREDENTIAL_PATTERNS.flatMap(([label, pattern]) => [...text.matchAll(pattern)].map(m => [label, lineOf(text, m.index)] as [string, number]));

export function forbiddenBundlePathReason(pathText: string): string | null {
  const normalized = pathText.replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '');
  const lower = normalized.toLowerCase();
  if ((FORBIDDEN_BUNDLE_NAMES as readonly string[]).includes(normalized)) return 'forbidden bundle file';
  if (FORBIDDEN_BUNDLE_DIAGNOSTIC_FILES.has(pathName(lower))) return 'internal pipeline diagnostic file';
  if (FORBIDDEN_BUNDLE_NAME_SUFFIXES.some(s => lower.endsWith(s))) return 'forbidden bundle suffix';
  if ((FORBIDDEN_BUNDLE_EXTS as readonly string[]).includes(pathSuffix(normalized).toLowerCase())) return 'forbidden bundle extension';
  if (FORBIDDEN_BUNDLE_PATH_PARTS.some(p => lower.includes(p.toLowerCase()))) return 'forbidden bundle path';
  return null;
}

export function importmapImports(html: string): Record<string, unknown> {
  const match = IMPORTMAP_RE.exec(html);
  if (!match) return {};
  try {
    const doc = parse(must(match[1], 'importmap text'));
    return isObject(doc) && isObject(doc.imports) ? doc.imports : {};
  } catch { return {}; }
}

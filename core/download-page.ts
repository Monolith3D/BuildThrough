import type { PrimerDocument } from './primer.js';

export const DOWNLOADS_SURFACE = 'builder.downloads-only';
export const DOWNLOAD_PAGE_FORMAT = 'builder-download-page-v1';
export const DOWNLOAD_PAGES_DIR = 'variants/_downloads/';
export const MODEL_FILE = /\.(glb|gltf|bin|stl|3mf|step|stp|iges|igs|obj|f3d|sc|dxf|blend)$/i;
const IMAGE_FILE = /\.(jpe?g|png|webp)$/i;
const PRIMER_TAGS = new Set(['Decide', 'Buy', 'Print', 'Check', 'Know']);
const PRIMER_TARGETS = new Set(['config', 'deliv', 'stage']);
const PRIMER_HREF = /^https?:\/\/\S+$/;

export interface DownloadFileEntry {
  name: string;
  note?: string;
}
export interface DownloadFile {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
  note?: string;
  contents?: DownloadFileEntry[];
}
export interface DownloadPage {
  format: typeof DOWNLOAD_PAGE_FORMAT;
  project: string;
  label: string;
  intro?: string;
  thumbnail?: string;
  primer?: PrimerDocument;
  configure?: { matrix: unknown; bom: unknown; partNames?: unknown; copy?: unknown };
  files?: DownloadFile[];
  sections?: { title: string; lines: string[] }[];
  links?: { label: string; href: string; note?: string }[];
}

export interface CardLink { label: string; href: string }
const WEB = /^https?:\/\/\S+$/;
export const cardLinks = (value: unknown): CardLink[] => !Array.isArray(value) ? [] : value.flatMap((link: unknown) => {
  const { label, href } = (link && typeof link === 'object' ? link : {}) as Record<string, unknown>;
  return typeof label === 'string' && label.trim() && typeof href === 'string' && WEB.test(href) ? [{ label, href }] : [];
});

export const downloadPagePath = (project: string): string => `${DOWNLOAD_PAGES_DIR}${project}.json`;
export const downloadFilesDir = (project: string): string => `${DOWNLOAD_PAGES_DIR}${project}/`;

const asRecord = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): boolean => typeof value === 'string' && !!value.trim();
const localAsset = (value: unknown, project: string): boolean => text(value) && String(value).startsWith(downloadFilesDir(project)) && !String(value).split('/').includes('..');

function primerDocProblems(doc: unknown): string[] {
  const root = asRecord(doc);
  if (!root) return ['the document is not an object'];
  const out: string[] = [];
  const checkKeys = (rec: Record<string, unknown>, where: string, req: readonly string[], opt: readonly string[] = []) => {
    for (const key of Object.keys(rec)) if (!req.includes(key) && !opt.includes(key)) out.push(`${where}: unknown key "${key}"`);
    for (const key of req) if (!(key in rec)) out.push(`${where}: missing "${key}"`);
  };
  const checkStr = (rec: Record<string, unknown>, where: string, names: readonly string[], empty = false) => {
    for (const key of names) if (key in rec && (empty ? typeof rec[key] !== 'string' : !text(rec[key]))) out.push(`${where}: "${key}" must be ${empty ? 'a string' : 'non-empty text'}`);
  };
  const listOf = (value: unknown, where: string): Record<string, unknown>[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every(v => !!asRecord(v))) {
      out.push(`${where} must be a list of objects`);
      return [];
    }
    return value as Record<string, unknown>[];
  };
  checkKeys(root, 'document', ['version', 'title', 'lead', 'sections'], ['glance', 'help']);
  if (root['version'] !== 1) out.push('document: version must be 1');
  checkStr(root, 'document', ['title', 'lead']);
  listOf(root['glance'], 'glance').forEach((row, i) => {
    checkKeys(row, `glance ${i + 1}`, ['label', 'value'], ['scope', 'when']);
    checkStr(row, `glance ${i + 1}`, ['label', 'value', 'scope']);
  });
  listOf(root['help'], 'help').forEach((row, i) => {
    const w = `help ${i + 1}`;
    checkKeys(row, w, ['label', 'href'], ['note']);
    checkStr(row, w, ['label', 'note']);
    if (typeof row['href'] !== 'string' || !PRIMER_HREF.test(row['href'])) out.push(`${w}: "href" must be an http(s) address`);
  });
  const sectionIds = new Set<string>(), itemIds = new Set<string>();
  const sections = listOf(root['sections'], 'sections');
  if (Array.isArray(root['sections']) && !sections.length) out.push('sections: at least one section');
  for (const section of sections) {
    const where = `section ${String(section['id'])}`;
    checkKeys(section, where, ['id', 'title', 'items'], ['note']);
    checkStr(section, where, ['id', 'title', 'note']);
    if (sectionIds.has(String(section['id']))) out.push(`${where}: id repeated`);
    sectionIds.add(String(section['id']));
    const items = listOf(section['items'], `${where} items`);
    if (Array.isArray(section['items']) && !items.length) out.push(`${where}: at least one item`);
    for (const item of items) {
      const at = `item ${String(item['id'])}`;
      checkKeys(item, at, ['id', 'tag', 'title', 'short'], ['body', 'scope', 'when', 'links']);
      checkStr(item, at, ['id', 'title', 'short', 'scope']);
      checkStr(item, at, ['body'], true);
      if (itemIds.has(String(item['id']))) out.push(`${at}: id repeated`);
      itemIds.add(String(item['id']));
      if (!PRIMER_TAGS.has(String(item['tag']))) out.push(`${at}: tag "${String(item['tag'])}" is invalid`);
      listOf(item['links'], `${at} links`).forEach((link, i) => {
        const w = `${at} link ${i + 1}`;
        checkKeys(link, w, ['label'], ['to', 'stage', 'href']);
        checkStr(link, w, ['label']);
        if (('to' in link) === ('href' in link)) out.push(`${w}: give exactly one of "to" and "href"`);
        if ('href' in link && (typeof link['href'] !== 'string' || !PRIMER_HREF.test(link['href']))) out.push(`${w}: "href" must be an http(s) address`);
        if ('to' in link && !PRIMER_TARGETS.has(String(link['to']))) out.push(`${w}: "to" is invalid`);
        if ((link['to'] === 'stage') !== ('stage' in link)) out.push(`${w}: "stage" goes with to "stage", and only there`);
        else if ('stage' in link) checkStr(link, w, ['stage']);
      });
    }
  }
  return out;
}

export function downloadPageProblems(doc: unknown, project: string): string[] {
  const page = asRecord(doc);
  if (!page || page['format'] !== DOWNLOAD_PAGE_FORMAT) return [`format must be ${DOWNLOAD_PAGE_FORMAT}`];
  const problems: string[] = [];
  if (page['project'] !== project) problems.push(`project must be ${project}`);
  if (!text(page['label'])) problems.push('label is missing');
  if (page['thumbnail'] !== undefined) {
    const thumb = page['thumbnail'];
    if (!localAsset(thumb, project) || !IMAGE_FILE.test(String(thumb)) || MODEL_FILE.test(String(thumb))) problems.push(`thumbnail must be an image under ${downloadFilesDir(project)}`);
  }
  if (page['primer'] !== undefined) {
    for (const issue of primerDocProblems(page['primer'])) problems.push(`primer: ${issue}`);
  }
  const configure = page['configure'];
  if (configure !== undefined && (!asRecord(asRecord(configure)?.['matrix']) || !asRecord(asRecord(configure)?.['bom']))) problems.push('configure needs a matrix and a bom');
  const files = page['files'] === undefined ? [] : page['files'];
  if (!Array.isArray(files)) problems.push('files must be a list');
  else files.forEach((entry: unknown, at) => {
    const file = asRecord(entry);
    const local = localAsset(file?.['path'], project);
    if (!file || !text(file['name']) || !local || !Number.isSafeInteger(file['bytes']) || !/^[a-f0-9]{64}$/.test(String(file['sha256']))) problems.push(`files[${at}] needs a name, a path under ${downloadFilesDir(project)}, bytes and a sha256`);
    else if (MODEL_FILE.test(String(file['path']))) problems.push(`files[${at}] is a model file`);
    if (file && file['contents'] !== undefined) {
      const contents = file['contents'];
      const valid = Array.isArray(contents) && contents.every(item => {
        const row = asRecord(item);
        return !!row && text(row['name']) && (row['note'] === undefined || typeof row['note'] === 'string');
      });
      if (!valid) problems.push(`files[${at}].contents must list { name, note? } entries`);
    }
  });
  const links = page['links'];
  if (links !== undefined && (!Array.isArray(links) || cardLinks(links).length !== links.length)) problems.push('links must list { label, href } with http(s) addresses');
  if (configure === undefined && Array.isArray(files) && !files.length && !cardLinks(links).length) problems.push('a page offers a configured bill of materials, files or links');
  return problems;
}

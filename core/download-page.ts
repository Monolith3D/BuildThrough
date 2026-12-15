export const DOWNLOADS_SURFACE = 'builder.downloads-only';
export const DOWNLOAD_PAGE_FORMAT = 'builder-download-page-v1';
export const DOWNLOAD_PAGES_DIR = 'variants/_downloads/';
export const MODEL_FILE = /\.(glb|gltf|bin|stl|3mf|step|stp|iges|igs|obj|f3d|sc|dxf|blend)$/i;

export interface DownloadFile {
  name: string;
  path: string;
  bytes: number;
  sha256: string;
  note?: string
}
export interface DownloadPage {
  format: typeof DOWNLOAD_PAGE_FORMAT;
  project: string;
  label: string;
  intro?: string;
  configure?: { matrix: unknown; bom: unknown; partNames?: unknown; copy?: unknown };
  files?: DownloadFile[];
  sections?: { title: string; lines: string[] }[];
  links?: { label: string; href: string; note?: string }[];
}

export const downloadPagePath = (project: string): string => `${DOWNLOAD_PAGES_DIR}${project}.json`;
export const downloadFilesDir = (project: string): string => `${DOWNLOAD_PAGES_DIR}${project}/`;

const asRecord = (value: unknown): Record<string, unknown> | null => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const text = (value: unknown): boolean => typeof value === 'string' && !!value.trim();

export function downloadPageProblems(doc: unknown, project: string): string[] {
  const page = asRecord(doc);
  if (!page || page['format'] !== DOWNLOAD_PAGE_FORMAT) return [`format must be ${DOWNLOAD_PAGE_FORMAT}`];
  const problems: string[] = [];
  if (page['project'] !== project) problems.push(`project must be ${project}`);
  if (!text(page['label'])) problems.push('label is missing');
  const configure = page['configure'];
  if (configure !== undefined && (!asRecord(asRecord(configure)?.['matrix']) || !asRecord(asRecord(configure)?.['bom']))) problems.push('configure needs a matrix and a bom');
  const files = page['files'] === undefined ? [] : page['files'];
  if (!Array.isArray(files)) problems.push('files must be a list');
  else files.forEach((entry: unknown, at) => {
    const file = asRecord(entry);
    const local = text(file?.['path']) && String(file?.['path']).startsWith(downloadFilesDir(project)) && !String(file?.['path']).split('/').includes('..');
    if (!file || !text(file['name']) || !local || !Number.isSafeInteger(file['bytes']) || !/^[a-f0-9]{64}$/.test(String(file['sha256']))) problems.push(`files[${at}] needs a name, a path under ${downloadFilesDir(project)}, bytes and a sha256`);
    else if (MODEL_FILE.test(String(file['path']))) problems.push(`files[${at}] is a model file`);
  });
  if (configure === undefined && Array.isArray(files) && !files.length) problems.push('a page offers a configured bill of materials, files, or both');
  return problems;
}

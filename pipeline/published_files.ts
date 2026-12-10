import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PUBLISHED_FILES_FORMAT, validatePublishedFiles } from '../core/published-files.ts';
import type { PublishedFilesDocument, PublishedRow } from '../core/published-files.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
export const PRINTED_FOLDER = 'STLs';
const PRINTED_FILE = /\.(?:stl|3mf)$/i;

export interface PublishedAuthored {
  about?: string;
  repository: string;
  commit: string;
  everyBuild: string[];
  builds: { when: Record<string, string>; bom: string }[];
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
      continue;
    }
    if (c === '"' && !field) quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some(cell => cell !== '')) rows.push(row);
      row = [];
    } else field += c;
  }
  row.push(field);
  if (row.some(cell => cell !== '')) rows.push(row);
  return rows;
}

export const CATEGORIES = ['Printed parts', 'Hardware', 'Supplies', 'Notes'] as const;

export function bomRow(amount: string, item: string, description: string, printedFile: (name: string) => string): PublishedRow {
  const text = amount.trim(), name = item.trim(), about = description.trim();
  const pieces = /^(\d+(?:\.\d+)?)\s*pcs$/i.exec(text), metres = /^(\d+(?:\.\d+)?)\s*m$/i.exec(text);
  const printed = PRINTED_FILE.test(name);
  const row: PublishedRow = { category: printed ? 'Printed parts' : pieces ? 'Hardware' : metres ? 'Supplies' : 'Notes', name: printed ? name.replace(PRINTED_FILE, '') : name };
  if (pieces) row.quantity = Number(pieces[1]);
  else if (metres) { row.quantity = Number(metres[1]); row.unit = 'm'; }
  else row.note = text && text !== '-' ? text : about;
  if (about && row.note !== about) row.description = about;
  if (printed) row.file = printedFile(name);
  return row;
}

export interface ReleaseReader { files(): string[]; read(file: string): Buffer }

export function gitRelease(source: string, commit: string): ReleaseReader {
  const git = (args: string[], encoding: 'utf8' | 'buffer') => execFileSync('git', ['-C', source, ...args], { encoding: encoding as BufferEncoding, maxBuffer: 1 << 30 });
  const full = String(git(['rev-parse', '--verify', `${commit}^{commit}`], 'utf8')).trim();
  if (full !== commit) throw new Error(`the clone names ${commit} as ${full}: pin the full commit`);
  const listed = String(git(['ls-tree', '-r', '-z', '--name-only', commit], 'utf8')).split('\0').filter(Boolean).sort();
  return {
    files: () => listed,
    read: file => {
      if (!listed.includes(file)) throw new Error(`${file} is not in ${commit}`);
      return execFileSync('git', ['-C', source, 'cat-file', 'blob', `${commit}:${file}`], { maxBuffer: 1 << 30 });
    },
  };
}

function sha256(bytes: Buffer): string {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function publishedDocument(authored: PublishedAuthored, release: ReleaseReader): PublishedFilesDocument {
  const listed = release.files();
  const printed = listed.filter(file => file.startsWith(PRINTED_FOLDER + '/') && PRINTED_FILE.test(file));
  const byName = new Map<string, string[]>();
  for (const file of printed) {
    const name = file.slice(file.lastIndexOf('/') + 1);
    byName.set(name, [...(byName.get(name) ?? []), file]);
  }
  for (const file of authored.everyBuild) if (!listed.includes(file)) throw new Error(`everyBuild names ${file}, which the release does not hold`);
  const builds = authored.builds.map(build => {
    const bytes = release.read(build.bom);
    const [header, ...lines] = parseCsv(bytes.toString('utf8'));
    if (!header || header.map(cell => cell.trim()).join(',') !== 'Amount,Item,Description') throw new Error(`${build.bom} does not start with Amount,Item,Description`);
    const printedFile = (name: string): string => {
      const found = byName.get(name) ?? [];
      if (found.length !== 1) throw new Error(`${build.bom} names ${name}, which ${PRINTED_FOLDER}/ holds ${found.length} times`);
      return found[0] as string;
    };
    const parsed = lines.map(cells => bomRow(cells[0] ?? '', cells[1] ?? '', cells[2] ?? '', printedFile));
    const rows = CATEGORIES.flatMap(category => parsed.filter(row => row.category === category));
    const files = [build.bom, ...rows.map(row => row.file).filter((file): file is string => !!file), ...authored.everyBuild];
    return { when: build.when, bom: build.bom, sha256: sha256(bytes), rows, files: [...new Set(files)] };
  });
  const doc: PublishedFilesDocument = { format: PUBLISHED_FILES_FORMAT, ...(authored.about ? { about: authored.about } : {}), repository: authored.repository,
    commit: authored.commit, everyBuild: authored.everyBuild, builds };
  const problems = validatePublishedFiles(doc);
  if (problems.length) throw new Error(`the document would be refused: ${problems.slice(0, 5).join('; ')}`);
  return doc;
}

export function authoredPath(project: string, root = ROOT): string {
  if (!/^[a-z0-9-]+$/.test(project)) throw new Error(`${project} is not a project id`);
  return path.join(root, 'pipeline', 'published', `${project}.json`);
}

export function documentText(doc: PublishedFilesDocument): string {
  return JSON.stringify(doc, null, 2) + '\n';
}

function main(argv: string[]): number {
  const value = (flag: string): string | undefined => { const at = argv.indexOf(flag); return at >= 0 ? argv[at + 1] : undefined; };
  const project = value('--project'), source = value('--source'), out = value('--out');
  if (!project || !source || !out) { process.stderr.write('usage: node pipeline/published_files.ts --project <id> --source <clone> --out <published.json> [--apply | --check]\n'); return 2; }
  const authored = JSON.parse(fs.readFileSync(authoredPath(project), 'utf8')) as PublishedAuthored;
  const target = path.resolve(out);
  const before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : '';
  const after = documentText(publishedDocument(authored, gitRelease(path.resolve(source), authored.commit)));
  if (argv.includes('--check')) {
    if (before === after) { process.stdout.write(`${target} matches ${authored.commit}\n`); return 0; }
    process.stderr.write(`${target} is out of date with ${authored.commit}: run with --apply\n`);
    return 1;
  }
  if (argv.includes('--apply')) { if (before !== after) fs.writeFileSync(target, after); process.stdout.write(`${target} ${before === after ? 'unchanged' : 'written'}\n`); return 0; }
  process.stdout.write(before === after ? 'unchanged\n' : after);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(main(process.argv.slice(2)));

import { execFileSync, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PART_STEP_DIR, projectStepDir } from '../core/dataset-schema.ts';
import { at, must } from '../server/checked.ts';
import { CAD_SOURCES_FILE, CAD_SOURCES_SCHEMA, configuredCadSourceRoot } from '../server/cad_sources.ts';
import { isObject } from '../server/json_value.ts';
import { LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV, standardComponentsRoot } from '../server/project_files.ts';

export { LIBRARY_PART_NAMES_ENV, PART_STEP_DIR, STANDARD_COMPONENTS_ENV };
const CATALOGUE_FILE = 'catalogue.json';
const BUILDER_ROOT = path.resolve(import.meta.dirname, '..');

type Rows = number[][];
export interface CataloguePart {
  name?: string;
  kind?: string;
  step?: string;
  glb?: string;
  boundsMm?: number[];
  fingerprint?: string;
  sha256?: { step?: string };
  rawFusionSha256?: { step?: string };
  sourceComponentId?: string;
  source?: { lineage?: string; name?: string };
  partNumber?: string;
  appearances?: string[];
  datum?: { sourceToPartMm?: Rows };
  terms?: { licence?: string; credit?: string }
}
export interface CollisionProxy { step: string; sha256: string; boundsMm: number[] }
interface StandardComponentsLocation { root: string; prefix: string }
export interface PartLibraryStep { relative: string; key: string; sha256: string }
interface PackPart {
  catalogue?: string;
  rotationRows: Rows;
  translationMm: number[];
  placementBoxMm: number[][]
}
export interface HardwarePackStep {
  part: string;
  id: string;
  file: string;
  source: string;
  credit?: string;
  matrix: number[]
}
export interface HardwarePackSteps {
  parts: HardwarePackStep[];
  refused: { part: string; reason: string }[];
  unavailable?: string
}
const PACKS_DIR = 'packs/';

const pointer = (bytes: Buffer): boolean => bytes.subarray(0, 64).toString('latin1').startsWith('version https://git-lfs');
const sha256Buf = (bytes: Buffer): string => crypto.createHash('sha256').update(bytes).digest('hex');
const tops = new Map<string, string>();

function standardComponents(builderRoot: string): StandardComponentsLocation | null {
  const named = standardComponentsRoot();
  if (named) return { root: named, prefix: '' };
  if (!tops.has(builderRoot)) tops.set(builderRoot, spawnSync('git', ['-C', builderRoot, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout?.trim() ?? '');
  const top = tops.get(builderRoot);
  return top ? { root: top, prefix: 'standard-components/' } : null;
}

function componentFile(components: StandardComponentsLocation, name: string): Buffer | null {
  const repo = components.root, relative = path.posix.join(components.prefix, name);
  const onDisk = path.join(repo, relative);
  const held = fs.existsSync(onDisk) ? fs.readFileSync(onDisk) : null;
  if (held && !pointer(held)) return held;
  try {
    const blob = execFileSync('git', ['-C', repo, 'show', 'HEAD:./' + relative], { maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] });
    if (!pointer(blob)) return blob;
    const env = { ...process.env };
    delete env['GIT_LFS_SKIP_SMUDGE'];
    const content = execFileSync('git', ['-c', 'lfs.fetchinclude=', '-C', repo, 'lfs', 'smudge', '--', relative], { input: blob, env, maxBuffer: 64 << 20, stdio: ['pipe', 'pipe', 'ignore'] });
    return pointer(content) ? null : content;
  } catch { return null; }
}

const catalogueOf = (builderRoot: string): Record<string, CataloguePart> | null => {
  const c = standardComponents(builderRoot);
  const b = c ? componentFile(c, CATALOGUE_FILE) : null;
  return b ? (JSON.parse(b.toString('utf8')) as { parts: Record<string, CataloguePart> }).parts : null;
};
export const readCatalogue = (builderRoot = BUILDER_ROOT): Record<string, CataloguePart> => catalogueOf(builderRoot) ?? {};
export function libraryPartNames(builderRoot = BUILDER_ROOT): { version: 1; names: Record<string, string> } | null {
  if (process.env[LIBRARY_PART_NAMES_ENV] !== '1') return null;
  const named = new Map<string, string | null>();
  for (const part of Object.values(catalogueOf(builderRoot) ?? {})) {
    const shown = part.name?.trim() ? part.name : '';
    if (!shown) continue;
    for (const key of [shown, part.source?.name, part.partNumber]) {
      if (!key?.trim()) continue;
      const prior = named.get(key);
      named.set(key, prior === undefined || prior === shown ? shown : null);
    }
  }
  const names: Record<string, string> = {};
  for (const key of [...named.keys()].sort()) {
    const shown = named.get(key);
    if (shown) names[key] = shown;
  }
  return Object.keys(names).length ? { version: 1, names } : null;
}
export const readCollisionProxies = (builderRoot = BUILDER_ROOT): Record<string, CollisionProxy> => {
  const c = standardComponents(builderRoot);
  const b = c ? componentFile(c, 'collision.json') : null;
  return b ? ((JSON.parse(b.toString('utf8')) as { parts?: Record<string, CollisionProxy> }).parts ?? {}) : {};
};

function gitHeadStamp(root: string): string {
  try {
    const dotGit = path.join(root, '.git');
    const gitDir = fs.statSync(dotGit).isDirectory() ? dotGit : path.resolve(root, fs.readFileSync(dotGit, 'utf8').replace(/^gitdir:\s*/i, '').trim());
    const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (!head.startsWith('ref:')) return head;
    const ref = head.slice(4).trim();
    const common = fs.existsSync(path.join(gitDir, 'commondir')) ? path.resolve(gitDir, fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim()) : gitDir;
    const refFile = path.join(common, ref);
    return fs.existsSync(refFile) ? `${ref}=${fs.readFileSync(refFile, 'utf8').trim()}` : `${ref}:packed:${fs.statSync(path.join(common, 'packed-refs'), { throwIfNoEntry: false })?.mtimeMs ?? 0}`;
  } catch { return ''; }
}

export function collisionProxyStamp(builderRoot = BUILDER_ROOT): string {
  const components = standardComponents(builderRoot);
  if (!components) return '';
  let missing = false;
  const parts = [CATALOGUE_FILE, 'collision.json'].map(name => {
    const file = path.join(components.root, path.posix.join(components.prefix, name));
    try {
      const s = fs.statSync(file);
      return `${file}:${s.size}|${s.mtimeMs}|${s.ctimeMs}|${s.ino}`;
    } catch {
      missing = true;
      return `${file}:missing`;
    }
  });
  if (missing) parts.push(`head:${gitHeadStamp(components.root)}`);
  return parts.join('|');
}

export function collisionProxyPath(relative: string, sha256: string, cacheDir: string, builderRoot = BUILDER_ROOT): string | null {
  const components = standardComponents(builderRoot);
  if (!components) return null;
  const disk = path.join(components.root, path.posix.join(components.prefix, relative));
  if (fs.existsSync(disk)) {
    const held = fs.readFileSync(disk);
    if (!pointer(held) && sha256Buf(held) === sha256) return disk;
  }
  const bytes = componentFile(components, relative);
  if (!bytes || sha256Buf(bytes) !== sha256) return null;
  const cached = path.join(cacheDir, path.basename(relative).replace(/\.step$/i, `@${sha256.slice(0, 12)}.step`));
  if (!fs.existsSync(cached) || sha256Buf(fs.readFileSync(cached)) !== sha256) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const partial = `${cached}.${process.pid}.partial`;
    fs.writeFileSync(partial, bytes);
    fs.renameSync(partial, cached);
  }
  return cached;
}

export const catalogueFile = (relative: string, builderRoot = BUILDER_ROOT): Buffer | null => {
  const c = standardComponents(builderRoot);
  return c ? componentFile(c, relative) : null;
};

export function designFromPart(record: CataloguePart): Rows {
  const S = record.datum?.sourceToPartMm ?? [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]];
  return [0, 1, 2].map(i => [...[0, 1, 2].map(j => at(at(S, j), i)), -[0, 1, 2].reduce((sum, k) => sum + at(at(S, k), i) * at(at(S, k), 3), 0)]);
}

export function hardwarePackNames(builderRoot = BUILDER_ROOT): string[] {
  const components = standardComponents(builderRoot);
  if (!components) return [];
  const names = new Set<string>();
  const relative = path.posix.join(components.prefix, PACKS_DIR).replace(/\/$/, '');
  const onDisk = path.join(components.root, relative);
  if (fs.existsSync(onDisk) && fs.statSync(onDisk).isDirectory()) {
    for (const entry of fs.readdirSync(onDisk)) if (entry.endsWith('.json')) names.add(entry.slice(0, -5));
  }
  try {
    const listed = execFileSync('git', ['-C', components.root, 'ls-tree', '--name-only', `HEAD:${relative}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    for (const entry of listed.split(/\r?\n/)) if (entry.endsWith('.json')) names.add(entry.slice(0, -5));
  } catch {}
  return [...names].sort();
}

export function hardwarePackSteps(packName: string, builderRoot = BUILDER_ROOT, packFile?: string): HardwarePackSteps {
  const components = standardComponents(builderRoot);
  const found = catalogueOf(builderRoot);
  const catalogue = found ?? {};
  const packRel = `${PACKS_DIR}${packName}.json`;
  const packBytes = packFile ? (fs.existsSync(packFile) ? fs.readFileSync(packFile) : null) : (components ? componentFile(components, packRel) : null);
  const out: HardwarePackSteps = { parts: [], refused: [] };
  if (!found) out.unavailable = process.env[STANDARD_COMPONENTS_ENV]
    ? `no standard components catalogue: the folder ${STANDARD_COMPONENTS_ENV} names holds no ${CATALOGUE_FILE}`
    : `no standard components catalogue: ${STANDARD_COMPONENTS_ENV} names no folder and the repository holds no standard-components/${CATALOGUE_FILE}`;
  if (!packBytes) {
    if (!out.unavailable) out.unavailable = packFile ? `no hardware pack: ${packFile}` : `no hardware pack: standard components holds no ${packRel}`;
    return out;
  }
  const pack = JSON.parse(packBytes.toString('utf8')) as { toleranceMm: number; parts: Record<string, PackPart> };
  for (const [part, row] of Object.entries(pack.parts)) {
    const record = row.catalogue ? catalogue[row.catalogue] : undefined;
    const refuse = (reason: string) => {
      out.refused.push({ part, reason });
    };
    if (out.unavailable) {
      refuse(out.unavailable);
      continue;
    }
    if (!row.catalogue || !record?.step) {
      refuse('no catalogue STEP is named for it');
      continue;
    }
    if (!record.terms?.licence) {
      refuse(`${row.catalogue} has no cleared terms in the catalogue`);
      continue;
    }
    const D = designFromPart(record);
    const R = row.rotationRows;
    const t = row.translationMm;
    const matrix = [0, 1, 2].flatMap(i => [0, 1, 2, 3].map(j => [0, 1, 2].reduce((s, k) => s + at(at(R, i), k) * at(at(D, k), j), j === 3 ? at(t, i) : 0)))
      .map(v => (Math.abs(v) < 1e-12 ? 0 : v)).concat([0, 0, 0, 1]);
    const bounds = must(record.boundsMm, `${row.catalogue} bounds`);
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 8; corner++) {
      const p = [0, 1, 2].map(k => at(bounds, corner & (1 << k) ? k + 3 : k));
      [0, 1, 2].forEach(i => {
        const v = at(matrix, i * 4) * at(p, 0) + at(matrix, i * 4 + 1) * at(p, 1) + at(matrix, i * 4 + 2) * at(p, 2) + at(matrix, i * 4 + 3);
        lo[i] = Math.min(at(lo, i), v);
        hi[i] = Math.max(at(hi, i), v);
      });
    }
    const [wantLo, wantHi] = [at(row.placementBoxMm, 0), at(row.placementBoxMm, 1)];
    const error = Math.max(...[0, 1, 2].map(i => Math.max(Math.abs(at(lo, i) - at(wantLo, i)), Math.abs(at(hi, i) - at(wantHi, i)))));
    if (!(error <= pack.toleranceMm)) {
      refuse(`${row.catalogue} lands ${error.toFixed(3)} mm off the pack's placement box`);
      continue;
    }
    out.parts.push({ part, id: row.catalogue, file: path.basename(record.step), source: record.step, matrix, ...(record.terms.credit ? { credit: record.terms.credit } : {}) });
  }
  return out;
}

export const hardwarePackIndex = (steps: HardwarePackSteps): { parts: Record<string, { file: string; matrix: number[]; credit?: string }> } =>
  ({ parts: Object.fromEntries(steps.parts.map(({ part, file, matrix, credit }) => [part, { file, matrix, ...(credit ? { credit } : {}) }])) });

export function hardwarePackStepFile(relative: string, builderRoot = BUILDER_ROOT): Buffer | null {
  if (!relative.startsWith(PART_STEP_DIR)) return null;
  const tail = relative.slice(PART_STEP_DIR.length);
  if (tail.endsWith('.json')) {
    const name = tail.slice(0, -5);
    if (!hardwarePackNames(builderRoot).includes(name)) return null;
    return Buffer.from(JSON.stringify(hardwarePackIndex(hardwarePackSteps(name, builderRoot))) + '\n', 'utf8');
  }
  for (const name of hardwarePackNames(builderRoot)) {
    const step = hardwarePackSteps(name, builderRoot).parts.find(item => PART_STEP_DIR + item.file === relative);
    if (step) return catalogueFile(step.source, builderRoot);
  }
  return null;
}

export function partLibraryStepEntries(projectDir: string, id: string, partLibrary = false): PartLibraryStep[] {
  const file = path.join(projectDir, CAD_SOURCES_FILE);
  if (!fs.existsSync(file)) {
    if (partLibrary) throw new Error(`${projectDir}: ${CAD_SOURCES_FILE} missing`);
    return [];
  }
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${projectDir}: invalid ${CAD_SOURCES_FILE}: ${(error as Error).message}`);
  }
  if (!isObject(raw) || raw['schema'] !== CAD_SOURCES_SCHEMA || !isObject(raw['files']) || !isObject(raw['occurrences'])) throw new Error(`${projectDir}: invalid ${CAD_SOURCES_FILE} schema`);
  const files = raw['files'];
  const occKeys = new Set<string>();
  const partKeys = new Set<string>();
  for (const [occId, occ] of Object.entries(raw['occurrences'])) {
    if (!isObject(occ) || typeof occ['file'] !== 'string' || !occ['file'] || (occ['part'] !== undefined && typeof occ['part'] !== 'boolean')) throw new Error(`${projectDir}: invalid ${CAD_SOURCES_FILE} occurrence ${occId}`);
    occKeys.add(occ['file']);
    if (occ['part'] === true) partKeys.add(occ['file']);
  }
  if (!partLibrary && !partKeys.size) return [];
  const byRelative = new Map<string, PartLibraryStep>();
  for (const key of [...new Set([...occKeys, ...Object.keys(files)])].sort()) {
    const entry = files[key];
    if (!isObject(entry)) throw new Error(`${projectDir}: ${CAD_SOURCES_FILE} references missing file ${key}`);
    const name = typeof entry['name'] === 'string' ? entry['name'] : '';
    const sha256 = typeof entry['sha256'] === 'string' ? entry['sha256'] : '';
    if (!name || name.includes('/') || name.includes('\\') || path.basename(name) !== name || !/\.(step|stp)$/i.test(name)) throw new Error(`${projectDir}: invalid part-library STEP name ${name}`);
    if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error(`${projectDir}: invalid part-library STEP sha256 for ${key}`);
    const relative = projectStepDir(id) + name, prev = byRelative.get(relative);
    if (prev && prev.sha256 !== sha256) throw new Error(`${projectDir}: conflicting part-library STEPs for ${relative}`);
    if (!prev) byRelative.set(relative, { relative, key, sha256 });
  }
  if (partLibrary && (!byRelative.size || !occKeys.size)) throw new Error(`${projectDir}: ${CAD_SOURCES_FILE} declares no part-library STEPs`);
  return [...byRelative.values()];
}

export function readPartLibraryStep(step: PartLibraryStep, cadSourceRoot = configuredCadSourceRoot()): Buffer {
  if (!cadSourceRoot) throw new Error(`part-library STEP ${step.relative} requires JOINS_CAD_SOURCE_ROOT or STUDIO_CAD_SOURCE_ROOT`);
  const root = path.resolve(cadSourceRoot);
  const full = path.resolve(root, ...step.key.split('/'));
  if (!full.startsWith(root + path.sep) || !fs.existsSync(full) || fs.lstatSync(full).isSymbolicLink() || !fs.statSync(full).isFile()) throw new Error(`part-library STEP missing: ${step.key}`);
  const bytes = fs.readFileSync(full);
  if (pointer(bytes)) throw new Error(`part-library STEP is an unresolved LFS pointer: ${step.key}`);
  if (sha256Buf(bytes) !== step.sha256) throw new Error(`part-library STEP sha256 mismatch for ${step.key}`);
  return bytes;
}

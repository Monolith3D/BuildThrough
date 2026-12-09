import fs from 'node:fs';
import path from 'node:path';
import { CliParser, runCli } from '../server/cli_args.ts';
import { takeProjectsOption } from '../server/project_files.ts';
import { uniqueName } from '../server/glb.ts';
import { resolvePath } from '../server/files.ts';
import { compareCodePoints, isFilled, isObject, numberValueOf, storedText } from '../server/json_value.ts';
import { dumps, isNumber, objectKeys, parse } from '../server/storage_json.ts';
import * as dsreg from './dataset_registry.ts';
import { must } from '../server/checked.ts';
import { bundleProblems, requiresPartLibrary } from './mesh_rules.ts';
import { readGlbBytes } from './quantize_glb.ts';

type Dict = Record<string, unknown>;

const PIPELINE_DIR = resolvePath(import.meta.dirname);
const PROFILE_PATH = path.join(PIPELINE_DIR, 'standards_profile.json');
export const MEMBER_CACHE_NAME = 'generated_members.glb';

export interface DatasetPaths {
  label: string;
  root: string;
  manifest: string;
  glb: string;
  meta?: string | null;
  isReference?: boolean;
  generated?: boolean;
  members?: string | null;
  row?: Dict | null;
}

function registryRow(label: string): Dict | null {
  try {
    const datasets = dsreg.loadRegistry().datasets;
    const entry = isObject(datasets) ? datasets[label] : undefined;
    return isObject(entry) ? entry : null;
  } catch {
    return null;
  }
}

function memberCache(dataset: DatasetPaths): string | null {
  const target = dataset.members ?? path.join(dataset.root, 'derived', MEMBER_CACHE_NAME);
  return fs.existsSync(target) ? target : null;
}

export function loadProfile(target: string = PROFILE_PATH): Dict {
  if (!fs.existsSync(target)) return { schemaVersion: 2 };
  const document = parse(fs.readFileSync(target, 'utf8'));
  if (!isObject(document)) throw new Error('standards profile root must be an object');
  return document;
}

function safeComponent(value: unknown): string {
  return (isFilled(value) ? storedText(value) : '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_|_$/g, '');
}

function issue(code: string, message: string, detail: Dict = {}): Dict {
  return { code, message, ...detail };
}

function finiteList(value: unknown, length: number): boolean {
  return Array.isArray(value) && value.length === length && value.every(item => (isNumber(item) || typeof item === 'boolean') && Number.isFinite(numberValueOf(item)));
}

function manifestParts(document: unknown, issues: Dict[]): Dict[] {
  if (!isObject(document) || !objectKeys(document).length) {
    issues.push(issue('manifest-shape', 'manifest must be a non-empty object'));
    return [];
  }
  const parts: Dict[] = [];
  for (const entryId of objectKeys(document)) {
    const entry = document[entryId];
    if (!isObject(entry) || !Array.isArray(entry.parts)) {
      issues.push(issue('manifest-entry', `${entryId}: entry must contain a parts array`));
      continue;
    }
    (entry.parts as unknown[]).forEach((part, index) => {
      if (!isObject(part)) {
        issues.push(issue('manifest-part', `${entryId}[${index}]: part must be an object`));
        return;
      }
      parts.push(part);
    });
  }
  return parts;
}

interface GeometryCounts { name: string; vertices: number; faces: number }

function glbGeometries(target: string): GeometryCounts[] {
  const data = fs.readFileSync(target);
  if (data.length < 20 || data.readUInt32LE(0) !== 0x46546c67) throw new Error('not a binary glTF file');
  let offset = 12;
  let header: Dict | null = null;
  while (offset + 8 <= data.length) {
    const length = data.readUInt32LE(offset);
    const kind = data.readUInt32LE(offset + 4);
    if (kind === 0x4e4f534a) header = JSON.parse(data.subarray(offset + 8, offset + 8 + length).toString('utf8')) as Dict;
    offset += 8 + length;
  }
  if (header === null) throw new Error('binary glTF has no JSON chunk');
  const accessors = (header.accessors ?? []) as Dict[];
  const out: GeometryCounts[] = [];
  const taken = new Map<string, GeometryCounts>();
  const counts = new Map<string, number>();
  for (const mesh of (header.meshes ?? []) as Dict[]) {
    for (const primitive of (mesh.primitives ?? []) as Dict[]) {
      const name = uniqueName(typeof mesh.name === 'string' ? mesh.name : 'GLTF', taken, counts);
      const position = must(accessors[numberValueOf((primitive.attributes as Dict).POSITION)], 'POSITION accessor');
      const vertices = numberValueOf(position.count);
      const mode = primitive.mode === undefined ? 4 : numberValueOf(primitive.mode);
      let faces = 0;
      if (mode === 4) faces = primitive.indices === undefined ? Math.floor(vertices / 3) : Math.floor(numberValueOf(must(accessors[numberValueOf(primitive.indices)], 'indices accessor').count) / 3);
      const row = { name, vertices, faces };
      taken.set(name, row);
      out.push(row);
    }
  }
  return out;
}

function geometryNames(target: string, allowEmpty = false): [Set<string>, Dict, Dict[]] {
  const issues: Dict[] = [];
  if (!fs.existsSync(target)) return [new Set(), {}, [issue('geometry-missing', `geometry file does not exist: ${target}`)]];
  const size = fs.statSync(target).size;
  if (size < 32) return [new Set(), {}, [issue('geometry-empty', `geometry file is empty or truncated: ${target}`)]];
  let geometries: GeometryCounts[];
  try {
    geometries = glbGeometries(target);
  } catch (error) {
    return [new Set(), {}, [issue('geometry-invalid', `could not parse GLB: ${error instanceof Error ? error.message : String(error)}`)]];
  }
  if (!geometries.length && !allowEmpty) issues.push(issue('geometry-empty', 'GLB contains no mesh geometry'));
  const names = new Set(geometries.map(row => row.name.replace(/--\d+$/, '')));
  const summary = {
    geometries: geometries.length,
    vertices: geometries.reduce((sum, row) => sum + row.vertices, 0),
    faces: geometries.reduce((sum, row) => sum + row.faces, 0),
    bytes: size,
  };
  return [names, summary, issues];
}

const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);

function faceGroupSummary(target: string, geometryIds: Set<string>): [Dict, Dict[]] {
  if (!fs.existsSync(target)) return [{ groups: 0, legacy: true }, []];
  let document: unknown;
  try {
    document = parse(fs.readFileSync(target, 'utf8'));
  } catch (error) {
    return [{ groups: 0 }, [issue('face-groups-invalid', `could not parse face_groups.json: ${error instanceof Error ? error.message : String(error)}`)]];
  }
  const issues: Dict[] = [];
  if (!isObject(document) || document.format !== 'monolith-face-groups-v1') {
    return [{ groups: 0 }, [issue('face-groups-format', 'face_groups.json has an invalid format')]];
  }
  const groups = document.groups;
  if (!isObject(groups)) return [{ groups: 0 }, [issue('face-groups-shape', 'face_groups.json groups must be an object')]];
  let facesTotal = 0;
  for (const groupId of objectKeys(groups)) {
    const record = groups[groupId];
    const prefix = `face group ${groupId}`;
    if (!/^fg_[0-9a-f]{8}$/.test(groupId)) issues.push(issue('face-group-id', `${prefix}: id must match fg_<hash>`));
    if (!isObject(record)) {
      issues.push(issue('face-group-record', `${prefix}: record must be an object`));
      continue;
    }
    const geometry = isFilled(record.geometry) ? storedText(record.geometry) : '';
    if (!geometryIds.has(geometry)) issues.push(issue('face-group-geometry', `${prefix}: unknown geometry ${geometry}`));
    const mesh = record.mesh;
    if (!isInt(mesh) || mesh < 0) issues.push(issue('face-group-mesh', `${prefix}: mesh must be a non-negative integer`));
    const faces = record.faces ?? null;
    const ranges = record.ranges;
    if (faces !== null) {
      if (!Array.isArray(faces) || !faces.length || faces.some(face => !isInt(face) || face < 0)) {
        issues.push(issue('face-group-faces', `${prefix}: faces must be non-empty non-negative integers`));
      } else {
        facesTotal += faces.length;
      }
    } else if (!Array.isArray(ranges) || !ranges.length || ranges.some(pair => !Array.isArray(pair) || pair.length !== 2
      || !isInt(pair[0]) || pair[0] < 0 || !isInt(pair[1]) || pair[1] < 1)) {
      issues.push(issue('face-group-ranges', `${prefix}: ranges must be valid [start,count] pairs`));
    } else {
      facesTotal += (ranges as [number, number][]).reduce((sum, pair) => sum + pair[1], 0);
    }
  }
  return [{ groups: objectKeys(groups).length, faces: facesTotal, legacy: false }, issues];
}

export function checkDataset(dataset: DatasetPaths, _profile: Dict | null = null): Dict {
  const issues: Dict[] = [];
  const notes: string[] = [];
  let manifest: unknown = {};
  if (!fs.existsSync(dataset.manifest)) {
    issues.push(issue('manifest-missing', `manifest does not exist: ${dataset.manifest}`));
  } else {
    try {
      manifest = parse(fs.readFileSync(dataset.manifest, 'utf8'));
    } catch (error) {
      manifest = {};
      issues.push(issue('manifest-invalid', `could not parse manifest: ${error instanceof Error ? error.message : String(error)}`));
    }
  }
  const parts = manifestParts(manifest, issues);
  const geometryIds = new Set(parts.filter(part => isFilled(part.geomId)).map(part => storedText(part.geomId)));
  let [names, glb, glbIssues] = geometryNames(dataset.glb, dataset.generated ?? false);
  issues.push(...glbIssues);
  const members = memberCache(dataset);
  if (members !== null) {
    const [memberNames, memberSummary, memberIssues] = geometryNames(members);
    issues.push(...memberIssues);
    names = new Set([...names, ...memberNames]);
    glb = { ...glb, generatedMembers: memberSummary };
  }
  const [faceGroups, faceGroupIssues] = faceGroupSummary(path.join(dataset.root, 'face_groups.json'), geometryIds);
  issues.push(...faceGroupIssues);
  if (requiresPartLibrary(registryRow(dataset.label)) || requiresPartLibrary(dataset.row ?? null)) {
    let problems: string[];
    try {
      problems = bundleProblems(readGlbBytes(fs.readFileSync(dataset.glb), dataset.glb)[0]);
    } catch (error) {
      problems = [`could not read the bundle: ${error instanceof Error ? error.message : String(error)}`];
    }
    for (const message of problems) issues.push(issue('part-library', message));
  }

  const seenOccurrences = new Set<string>();
  const components = new Set<string>();
  parts.forEach((part, index) => {
    const prefix = `part ${index}`;
    const text = (key: 'occId' | 'geomId' | 'componentId' | 'comp'): string => (isFilled(part[key]) ? storedText(part[key]) : '');
    const occurrence = text('occId'), geometry = text('geomId'), componentId = text('componentId'), component = text('comp');
    if (!occurrence) issues.push(issue('occurrence-id', `${prefix}: occId is required`));
    else if (seenOccurrences.has(occurrence)) issues.push(issue('occurrence-id-duplicate', `${prefix}: duplicate occId ${occurrence}`));
    else seenOccurrences.add(occurrence);
    if (!geometry) issues.push(issue('geometry-id', `${prefix}: geomId is required`));
    if (!componentId) issues.push(issue('component-id', `${prefix}: componentId is required`));
    if (!component) issues.push(issue('component-name', `${prefix}: comp is required`));
    else components.add(safeComponent(component));
    if (!finiteList(part.m, 16)) issues.push(issue('transform', `${prefix}: m must be a finite 4x4 matrix`));
    if (!finiteList(part.c, 3)) issues.push(issue('center', `${prefix}: c must be a finite xyz center`));
  });

  const missingComponents = [...components].filter(component => !names.has(component)).sort(compareCodePoints);
  if (missingComponents.length) {
    issues.push(issue('component-geometry-missing', `${missingComponents.length} manifest components have no GLB or generated-member mesh`,
      { components: missingComponents.slice(0, 50) }));
  }
  if (parts.length && !missingComponents.length) notes.push('every manifest component resolves to project-local geometry');
  return {
    ok: !issues.length,
    dataset: dataset.label,
    root: dataset.root,
    manifest: dataset.manifest,
    glb: dataset.glb,
    parts: parts.length,
    occurrences: seenOccurrences.size,
    components: components.size,
    glb_summary: glb,
    face_groups: faceGroups,
    issues,
    notes,
  };
}

export function resolveDataset(value: string, registry: dsreg.Registry | null = null): DatasetPaths {
  const reg = registry ?? dsreg.loadRegistry();
  if (value in (reg.datasets as Dict)) {
    const found = dsreg.paths(value, reg);
    return { label: value, root: found.root, manifest: found.manifest, glb: found.glb, meta: path.join(found.root, 'import_meta.json'), generated: isFilled(found.row.generated) };
  }
  let root = resolvePath(value);
  if (fs.existsSync(root) && fs.statSync(root).isFile()) root = path.dirname(root);
  return { label: path.basename(root), root, manifest: path.join(root, 'manifest.json'), glb: path.join(root, 'shared.glb'), meta: path.join(root, 'import_meta.json') };
}

function printReport(report: Dict): string[] {
  const lines = [`dataset: ${storedText(report.dataset)}`, `status: ${report.ok ? 'PASS' : 'FAIL'}`, `parts: ${storedText(report.parts)} components: ${storedText(report.components)}`];
  for (const row of report.issues as Dict[]) lines.push(`  - ${storedText(row.code)}: ${storedText(row.message)}`);
  return lines;
}

export function main(argv: string[]): number {
  const args = new CliParser('check_dataset_conformance.ts', 'Validate generic Builder datasets.')
    .positional('dataset', { optional: true })
    .option('--all', { action: 'store_true' })
    .option('--json', { action: 'store_true' })
    .parse(takeProjectsOption(argv));
  const registry = dsreg.loadRegistry();
  const values = args.all || !args.dataset ? dsreg.datasetIds(registry) : [String(args.dataset)];
  const reports = values.map(value => checkDataset(resolveDataset(value, registry), loadProfile()));
  const payload = reports.length === 1 ? reports[0] : { ok: reports.every(report => report.ok), datasets: reports };
  const lines: string[] = [];
  if (args.json) lines.push(dumps(payload, { indent: 2, ensureAscii: false }));
  else {
    if (!reports.length) lines.push('No registered datasets.');
    for (const report of reports) lines.push(...printReport(report));
  }
  process.stdout.write(lines.join('\n') + (lines.length ? '\n' : ''));
  return reports.every(report => report.ok) ? 0 : 1;
}

runCli(import.meta.url, main);

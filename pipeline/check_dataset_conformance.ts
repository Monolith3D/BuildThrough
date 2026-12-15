import fs from 'node:fs';
import path from 'node:path';
import { CliParser, runCli } from '../server/cli_args.ts';
import { FileNotFoundError, OperationError, errorText } from '../server/errors.ts';
import { pathText, readText, resolvePath } from '../server/files.ts';
import { readGlbChunks, uniqueName } from '../server/glb.ts';
import { compareCodePoints, isFilled, isObject, manifestParts as readManifestParts, numberValueOf, storedText } from '../server/json_value.ts';
import { takeProjectsOption } from '../server/project_files.ts';
import { InvalidJsonError, dumps, isNumber, objectKeys, parse } from '../server/storage_json.ts';
import { sani } from '../server/text.ts';
import { must } from '../server/checked.ts';
import * as dsreg from './dataset_registry.ts';
import { bundleProblems, requiresPartLibrary } from './mesh_rules.ts';
import { readGlbBytes } from './quantize_glb.ts';

type Dict = Record<string, unknown>;
interface GeometryCounts { name: string; vertices: number; faces: number }

export const HERE = resolvePath(import.meta.dirname);
const PROFILE_PATH = path.join(HERE, 'standards_profile.json');
export const MEMBER_CACHE_NAME = 'generated_members.glb';

export class StandardsProfileError extends OperationError {}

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

const issue = (code: string, message: string, detail: Dict = {}): Dict => ({ code, message, ...detail });
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value);
const finiteList = (value: unknown, length: number): boolean => Array.isArray(value) && value.length === length && value.every(item => (isNumber(item) || typeof item === 'boolean') && Number.isFinite(numberValueOf(item)));

function registryRow(label: string): Dict | null {
  try {
    const datasets = dsreg.loadRegistry().datasets;
    const entry = isObject(datasets) ? datasets[label] : undefined;
    return isObject(entry) ? entry : null;
  }
  catch { return null; }
}

export function loadProfile(target: string = PROFILE_PATH): Dict {
  let document: unknown;
  try { document = parse(readText(target)); }
  catch (error) {
    if (error instanceof FileNotFoundError) throw new StandardsProfileError(`standards profile missing: ${pathText(target)}`);
    if (error instanceof InvalidJsonError) throw new StandardsProfileError(`standards profile is not valid JSON: ${pathText(target)}: ${error.message}`);
    throw error;
  }
  if (!isObject(document)) throw new StandardsProfileError('standards profile root must be an object');
  return document;
}

function glbGeometries(target: string): GeometryCounts[] {
  const header = JSON.parse(Buffer.from(readGlbChunks(fs.readFileSync(target)).json).toString('utf8')) as Dict;
  const accessors = (header.accessors ?? []) as Dict[], out: GeometryCounts[] = [];
  const taken = new Map<string, GeometryCounts>(), counts = new Map<string, number>();
  for (const mesh of (header.meshes ?? []) as Dict[]) {
    for (const primitive of (mesh.primitives ?? []) as Dict[]) {
      const name = uniqueName(typeof mesh.name === 'string' ? mesh.name : 'GLTF', taken, counts);
      const vertices = numberValueOf(must(accessors[numberValueOf((primitive.attributes as Dict).POSITION)], 'POSITION accessor').count);
      const mode = primitive.mode === undefined ? 4 : numberValueOf(primitive.mode);
      const faces = mode !== 4 ? 0 : Math.floor((primitive.indices === undefined ? vertices : numberValueOf(must(accessors[numberValueOf(primitive.indices)], 'indices accessor').count)) / 3);
      const row = { name, vertices, faces };
      taken.set(name, row);
      out.push(row);
    }
  }
  return out;
}

function geometryNames(target: string, allowEmpty = false): [Set<string>, Dict, Dict[]] {
  if (!fs.existsSync(target)) return [new Set(), {}, [issue('geometry-missing', `geometry file does not exist: ${target}`)]];
  const size = fs.statSync(target).size;
  if (size < 32) return [new Set(), {}, [issue('geometry-empty', `geometry file is empty or truncated: ${target}`)]];
  let geometries: GeometryCounts[];
  try {
    geometries = glbGeometries(target);
  } catch (error) {
    return [new Set(), {}, [issue('geometry-invalid', `could not parse GLB: ${errorText(error)}`)]];
  }
  const issues = !geometries.length && !allowEmpty ? [issue('geometry-empty', 'GLB contains no mesh geometry')] : [];
  const names = new Set<string>();
  let vertices = 0, faces = 0;
  for (const row of geometries) {
    names.add(row.name.replace(/--\d+$/, ''));
    vertices += row.vertices;
    faces += row.faces;
  }
  return [names, { geometries: geometries.length, vertices, faces, bytes: size }, issues];
}

function faceGroupSummary(target: string, geometryIds: Set<string>): [Dict, Dict[]] {
  if (!fs.existsSync(target)) return [{ groups: 0, legacy: true }, []];
  let document: unknown;
  try {
    document = parse(fs.readFileSync(target, 'utf8'));
  } catch (error) {
    return [{ groups: 0 }, [issue('face-groups-invalid', `could not parse face_groups.json: ${errorText(error)}`)]];
  }
  if (!isObject(document) || document.format !== 'monolith-face-groups-v1') return [{ groups: 0 }, [issue('face-groups-format', 'face_groups.json has an invalid format')]];
  if (!isObject(document.groups)) return [{ groups: 0 }, [issue('face-groups-shape', 'face_groups.json groups must be an object')]];
  const groups = document.groups, issues: Dict[] = [];
  let facesTotal = 0;
  for (const groupId of objectKeys(groups)) {
    const record = groups[groupId], prefix = `face group ${groupId}`;
    if (!/^fg_[0-9a-f]{8}$/.test(groupId)) issues.push(issue('face-group-id', `${prefix}: id must match fg_<hash>`));
    if (!isObject(record)) {
      issues.push(issue('face-group-record', `${prefix}: record must be an object`));
      continue;
    }
    const geometry = isFilled(record.geometry) ? storedText(record.geometry) : '';
    if (!geometryIds.has(geometry)) issues.push(issue('face-group-geometry', `${prefix}: unknown geometry ${geometry}`));
    if (!isInt(record.mesh) || record.mesh < 0) issues.push(issue('face-group-mesh', `${prefix}: mesh must be a non-negative integer`));
    const faces = record.faces ?? null, ranges = record.ranges;
    if (faces !== null) {
      if (!Array.isArray(faces) || !faces.length || faces.some(face => !isInt(face) || face < 0)) issues.push(issue('face-group-faces', `${prefix}: faces must be non-empty non-negative integers`));
      else facesTotal += faces.length;
    } else if (!Array.isArray(ranges) || !ranges.length || ranges.some(pair => !Array.isArray(pair) || pair.length !== 2 || !isInt(pair[0]) || pair[0] < 0 || !isInt(pair[1]) || pair[1] < 1)) {
      issues.push(issue('face-group-ranges', `${prefix}: ranges must be valid [start,count] pairs`));
    }
    else facesTotal += (ranges as [number, number][]).reduce((sum, pair) => sum + pair[1], 0);
  }
  return [{ groups: objectKeys(groups).length, faces: facesTotal, legacy: false }, issues];
}

export function checkDataset(dataset: DatasetPaths, _profile: Dict | null = null): Dict {
  const issues: Dict[] = [], notes: string[] = [];
  let manifest: unknown = {};
  if (!fs.existsSync(dataset.manifest)) issues.push(issue('manifest-missing', `manifest does not exist: ${dataset.manifest}`));
  else {
    try {
      manifest = parse(fs.readFileSync(dataset.manifest, 'utf8'));
    } catch (error) {
      issues.push(issue('manifest-invalid', `could not parse manifest: ${errorText(error)}`));
    }
  }
  const parts = readManifestParts(manifest, {
    onInvalidRoot: () => { issues.push(issue('manifest-shape', 'manifest must be a non-empty object')); },
    onInvalidEntry: entryId => {
      issues.push(issue('manifest-entry', `${entryId}: entry must contain a parts array`));
    },
    onInvalidPart: (entryId, index) => {
      issues.push(issue('manifest-part', `${entryId}[${index}]: part must be an object`));
    },
  });
  const geometryIds = new Set(parts.filter(part => isFilled(part.geomId)).map(part => storedText(part.geomId)));
  let [names, glb, glbIssues] = geometryNames(dataset.glb, dataset.generated ?? false);
  issues.push(...glbIssues);
  const memberTarget = dataset.members ?? path.join(dataset.root, 'derived', MEMBER_CACHE_NAME);
  if (fs.existsSync(memberTarget)) {
    const [memberNames, memberSummary, memberIssues] = geometryNames(memberTarget);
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
      problems = [`could not read the bundle: ${errorText(error)}`];
    }
    for (const message of problems) issues.push(issue('part-library', message));
  }
  const seenOccurrences = new Set<string>(), components = new Set<string>();
  parts.forEach((part, index) => {
    const prefix = `part ${index}`;
    const text = (key: 'occId' | 'geomId' | 'componentId' | 'comp'): string => (isFilled(part[key]) ? storedText(part[key]) : '');
    const occurrence = text('occId'), component = text('comp');
    if (!occurrence) issues.push(issue('occurrence-id', `${prefix}: occId is required`));
    else if (seenOccurrences.has(occurrence)) issues.push(issue('occurrence-id-duplicate', `${prefix}: duplicate occId ${occurrence}`));
    else seenOccurrences.add(occurrence);
    if (!text('geomId')) issues.push(issue('geometry-id', `${prefix}: geomId is required`));
    if (!text('componentId')) issues.push(issue('component-id', `${prefix}: componentId is required`));
    if (!component) issues.push(issue('component-name', `${prefix}: comp is required`));
    else components.add(sani(component));
    if (!finiteList(part.m, 16)) issues.push(issue('transform', `${prefix}: m must be a finite 4x4 matrix`));
    if (!finiteList(part.c, 3)) issues.push(issue('center', `${prefix}: c must be a finite xyz center`));
  });
  const missingComponents = [...components].filter(component => !names.has(component)).sort(compareCodePoints);
  if (missingComponents.length) issues.push(issue('component-geometry-missing', `${missingComponents.length} manifest components have no GLB or generated-member mesh`, { components: missingComponents.slice(0, 50) }));
  if (parts.length && !missingComponents.length) notes.push('every manifest component resolves to project-local geometry');
  return {
    ok: !issues.length, dataset: dataset.label, root: dataset.root, manifest: dataset.manifest, glb: dataset.glb,
    parts: parts.length, occurrences: seenOccurrences.size, components: components.size, glb_summary: glb, face_groups: faceGroups, issues, notes,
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

export function main(argv: string[]): number {
  const args = new CliParser('check_dataset_conformance.ts', 'Validate generic Builder datasets.')
    .positional('dataset', { optional: true }).option('--all', { action: 'store_true' }).option('--json', { action: 'store_true' })
    .parse(takeProjectsOption(argv));
  const registry = dsreg.loadRegistry();
  const values = args.all || !args.dataset ? dsreg.datasetIds(registry) : [String(args.dataset)];
  const reports = values.map(value => checkDataset(resolveDataset(value, registry), loadProfile()));
  const payload = reports.length === 1 ? reports[0] : { ok: reports.every(report => report.ok), datasets: reports };
  const lines = args.json ? [dumps(payload, { indent: 2, ensureAscii: false })]
    : !reports.length ? ['No registered datasets.']
      : reports.flatMap(r => [
        `dataset: ${storedText(r.dataset)}`, `status: ${r.ok ? 'PASS' : 'FAIL'}`, `parts: ${storedText(r.parts)} components: ${storedText(r.components)}`,
        ...(r.issues as Dict[]).map(row => `  - ${storedText(row.code)}: ${storedText(row.message)}`),
      ]);
  process.stdout.write(lines.join('\n') + (lines.length ? '\n' : ''));
  return reports.every(report => report.ok) ? 0 : 1;
}

runCli(import.meta.url, main);

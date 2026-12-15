import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { axisIncludeField, codePositions, isIncludeField } from '../core/build-lanes.js';
import { FRAME_AXES, FRAME_FINISH_BY_CODE, FRAME_FINISH_LABELS, FRAME_TIER_BY_PROFILE, PRINTER_PAGE_LABELS, printerPageLabel, type PrinterPage } from '../core/frame-config.js';
import { DEFAULT_FRAME_RULES, GASKET_THICKNESSES, frameSupportsFullCoverage } from '../core/frame-model.js';
import { printerRearShiftMm } from '../core/printer-config.js';
import type { MatrixRow } from '../core/matrix-selection-domain.js';
import type { MatrixMount, MatrixSeat } from '../core/matrix-document.js';
import type { PartPin, PinMap } from '../core/project-selector.js';
import { generateDatasetArtifacts, validateGenerated } from './refresh_derived_data.ts';
import { must } from '../server/checked.ts';
import { encodeGlb, pad4, readGlbChunks } from '../server/glb.ts';
import { manifestParts } from '../server/json_value.ts';
import { BUILDER_FILES, PRIVATE_DIR, builderFile, newRowPaths, projectFile, projectFileRel, standardComponentsRoot } from '../server/project_files.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const PRINTERS_FORMAT = 'builder-printers-v1';
export const BASES_INDEX = BUILDER_FILES.selectorIndex;
const LOCAL_REGISTRY = BUILDER_FILES.localRegistry;
const PRIVATE = PRIVATE_DIR;

type Json = Record<string, unknown>;
type GlbNode = Json & { mesh?: number; children?: number[]; name?: string };
type GlbMesh = Json & { name?: string; primitives: (Json & { attributes: Record<string, number>; indices?: number; targets?: Record<string, number>[] })[] };
type GlbAccessor = Json & { bufferView?: number; sparse?: Json };
type GlbView = Json & { buffer: number; byteOffset?: number; byteLength: number };
type Pin = Record<string, string | string[]>;
interface PrinterModBound {
  min?: number;
  max?: number;
  step?: number;
  snap?: boolean
}
interface PrinterMod {
  project: string;
  pin: PartPin;
  requires?: string[];
  part?: string;
  label?: string;
  note?: string;
  allows?: Record<string, string[]>;
  excludes?: string[];
  bounds?: Record<string, PrinterModBound>;
  sizes?: string[];
  context?: Record<string, string[]>;
  openWithRequired?: boolean
}
interface PrinterRecord {
  label: string;
  frame?: { generator: string; pin: Pin; tabLabels?: Record<string, string> };
  gantry?: { project: string; label?: string; pin: Pin };
  mods?: PrinterMod[]
}
interface PrintersDocument { format: string; printers: Record<string, PrinterRecord> }
interface AxisValue {
  code: string;
  label?: string;
  default?: boolean;
  codeParts?: string[]
}
interface Axis {
  id: string;
  values: AxisValue[];
  tab?: string;
  label?: string;
  codeFields?: string[];
  fromDimensions?: string[]
}
interface Row extends MatrixRow {
  id: string;
  kind: string;
  name?: string;
  section?: string
}
interface Matrix {
  axes: Axis[];
  rows: Row[];
  note?: string;
  tabs?: { id: string; label: string; include?: string }[];
  dimensions?: { id: string; when?: Record<string, string[]>; bounds?: ({ when: Record<string, string[]> } & PrinterModBound)[]; tab?: string; tabs?: string[] }[];
  seats?: MatrixSeat[];
  mount?: MatrixMount
}

export function readGlbParts(file: string): { gltf: Json; binary: Buffer } {
  const chunks = readGlbChunks(fs.readFileSync(file), { label: file });
  return { gltf: JSON.parse(Buffer.from(chunks.json).toString('utf8')) as Json, binary: chunks.buffers[0] ? Buffer.from(chunks.buffers[0]) : Buffer.alloc(0) };
}

export function subsetGlb(file: string, keep: (meshName: string) => boolean): { glb: Buffer; meshes: [number, number]; bytes: [number, number] } {
  const { gltf, binary } = readGlbParts(file);
  const nodes = (gltf['nodes'] ?? []) as GlbNode[], meshes = (gltf['meshes'] ?? []) as GlbMesh[];
  const accessors = (gltf['accessors'] ?? []) as GlbAccessor[];
  const views = (gltf['bufferViews'] ?? []) as GlbView[];
  if (((gltf['buffers'] ?? []) as Json[]).length > 1) throw new Error(`${file}: more than one buffer is not handled`);
  const keptMesh = meshes.map(mesh => keep(String(mesh.name ?? '')));
  const roots = new Set(((gltf['scenes'] ?? []) as { nodes?: number[] }[]).flatMap(scene => scene.nodes ?? []));
  const keptNode = new Map<number, boolean>();
  const visit = (i: number): boolean => {
    const cached = keptNode.get(i);
    if (cached !== undefined) return cached;
    const node = must(nodes[i], 'nodes[i]');
    const children = (node.children ?? []).map(visit);
    const result = (node.mesh !== undefined ? must(keptMesh[node.mesh], 'keptMesh[node.mesh]') : false) || children.some(Boolean) || (roots.has(i) && node.mesh === undefined);
    keptNode.set(i, result);
    return result;
  };
  nodes.forEach((_, i) => visit(i));
  const nodeMap = new Map<number, number>();
  const meshMap = new Map<number, number>();
  const accessorMap = new Map<number, number>();
  const viewMap = new Map<number, number>();
  const outViews: GlbView[] = [];
  const outAccessors: GlbAccessor[] = [];
  const outMeshes: GlbMesh[] = [];
  const outNodes: GlbNode[] = [];
  const chunks: Buffer[] = [];
  let offset = 0;
  const mapView = (i: number): number => {
    const hit = viewMap.get(i);
    if (hit !== undefined) return hit;
    const view = must(views[i], 'views[i]');
    const start = view.byteOffset ?? 0;
    const bytes = pad4(Buffer.from(binary.subarray(start, start + view.byteLength)), 0);
    outViews.push({ ...view, byteOffset: offset });
    chunks.push(bytes);
    offset += bytes.length;
    viewMap.set(i, outViews.length - 1);
    return outViews.length - 1;
  };
  const mapAccessor = (i: number): number => {
    const hit = accessorMap.get(i);
    if (hit !== undefined) return hit;
    const accessor = { ...must(accessors[i], 'accessors[i]') };
    if (accessor.bufferView !== undefined) accessor.bufferView = mapView(accessor.bufferView);
    if (accessor.sparse) throw new Error(`${file}: sparse accessors are not handled`);
    outAccessors.push(accessor);
    accessorMap.set(i, outAccessors.length - 1);
    return outAccessors.length - 1;
  };
  const mapRecord = (rec: Record<string, number>) => Object.fromEntries(Object.entries(rec).map(([name, index]) => [name, mapAccessor(index)]));
  meshes.forEach((mesh, i) => {
    if (!keptMesh[i]) return;
    outMeshes.push({
      ...mesh,
      primitives: mesh.primitives.map(p => ({
        ...p, attributes: mapRecord(p.attributes),
        ...(p.indices !== undefined ? { indices: mapAccessor(p.indices) } : {}),
        ...(p.targets ? { targets: p.targets.map(mapRecord) } : {}),
      })),
    });
    meshMap.set(i, outMeshes.length - 1);
  });
  nodes.forEach((node, i) => {
    if (keptNode.get(i)) {
      nodeMap.set(i, outNodes.length);
      outNodes.push({ ...node });
    }
  });
  const remapNodes = (list: number[]) => list.filter(n => nodeMap.has(n)).map(n => must(nodeMap.get(n), 'nodeMap.get(n)'));
  for (const node of outNodes) {
    if (node.mesh !== undefined) {
      if (meshMap.has(node.mesh)) node.mesh = must(meshMap.get(node.mesh), 'meshMap.get(node.mesh)');
      else delete node.mesh;
    }
    if (node.children) node.children = remapNodes(node.children);
  }
  const glb = encodeGlb({
    ...gltf, nodes: outNodes, meshes: outMeshes, accessors: outAccessors, bufferViews: outViews,
    scenes: ((gltf['scenes'] ?? []) as { nodes?: number[] }[]).map(scene => ({ ...scene, nodes: remapNodes(scene.nodes ?? []) })),
    buffers: [{ ...(((gltf['buffers'] ?? []) as Json[])[0] ?? {}), byteLength: offset }],
  }, Buffer.concat(chunks));
  return { glb, meshes: [meshes.length, outMeshes.length], bytes: [fs.statSync(file).size, glb.length] };
}

const readJson = (file: string): unknown => JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
const readJsonIf = (file: string): unknown => (fs.existsSync(file) ? readJson(file) : null);
const writeJson = (file: string, value: unknown, pretty = true): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, pretty ? JSON.stringify(value, null, 2) + '\n' : JSON.stringify(value));
};
const link = (target: string, at: string): void => {
  fs.rmSync(at, { force: true });
  fs.symlinkSync(target, at);
};
const pinned = (pin: Pin, axis: string): string[] | null => (pin[axis] === undefined ? null : Array.isArray(pin[axis]) ? pin[axis] : [pin[axis]]);
const optionRow = (optAxis: string, optCode: string, name: string, cells: Record<string, Record<string, 'need' | 'out'>> = {}): Row =>
  ({ id: `opt_${optAxis}_${optCode}`, name, section: 'OPT', kind: 'option', optAxis, optCode, cells });

function marksImpossible(marks: Record<string, string>, keep: readonly string[]): boolean {
  const needs = Object.entries(marks).filter(([, verdict]) => verdict === 'need').map(([code]) => code);
  return (needs.length > 0 && !needs.some(code => keep.includes(code))) || keep.every(code => marks[code] === 'out');
}

function resolvePrintersFile(file: string): { target: string; raw: Json; isSite: boolean; emptySite: boolean } {
  const raw = readJson(file) as Json, isSite = raw['format'] === 'builder-site-v1';
  const ref = isSite && typeof raw['printers'] === 'string' && raw['printers'].trim() ? raw['printers'] : null;
  return { target: ref ? path.resolve(path.dirname(file), ref) : file, raw, isSite, emptySite: isSite && ref === null };
}

export function readPrinters(file?: string | null): PrintersDocument {
  if (!file) return { format: PRINTERS_FORMAT, printers: {} };
  const resolved = resolvePrintersFile(file);
  if (resolved.emptySite) return { format: PRINTERS_FORMAT, printers: {} };
  const document = (resolved.isSite ? readJson(resolved.target) : resolved.raw) as PrintersDocument;
  if (document.format !== PRINTERS_FORMAT) throw new Error(`${resolved.target}: format must be ${PRINTERS_FORMAT}`);
  for (const [id, record] of Object.entries(document.printers ?? {})) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`${resolved.target}: invalid printer id ${id}`);
    if (!record.label?.trim()) throw new Error(`${resolved.target}: ${id} needs a label`);
  }
  return document;
}

export function pinMatrix<T extends Matrix>(matrix: T, pin: Pin): T {
  const out = structuredClone(matrix), removed = new Map<string, Set<string>>();
  for (const axisId of Object.keys(pin)) {
    const axis = out.axes.find(a => a.id === axisId);
    if (!axis) throw new Error(`pin names axis ${axisId}, which the tree does not have`);
    const keep = pinned(pin, axisId) ?? [];
    const unknown = keep.filter(code => !axis.values.some(v => v.code === code));
    if (unknown.length) throw new Error(`pin ${axisId}: ${unknown.join(', ')} is not a value of the axis`);
    removed.set(axisId, new Set(axis.values.filter(v => !keep.includes(v.code)).map(v => v.code)));
    axis.values = keep.map((code, i) => ({ ...must(axis.values.find(v => v.code === code), 'axis.values.find'), default: i === 0 }));
  }
  out.rows = out.rows.filter(row => !(row.kind === 'option' && row.optAxis && removed.get(row.optAxis)?.has(row.optCode ?? ''))
    && (row.kind === 'option' || Object.entries(row.cells ?? {}).every(([axisId, cells]) => !removed.has(axisId) || !marksImpossible(cells, (out.axes.find(a => a.id === axisId)?.values ?? []).map(v => v.code)))));
  for (const row of out.rows) for (const [axisId, cells] of Object.entries(row.cells ?? {})) {
    const gone = removed.get(axisId);
    if (gone) for (const code of Object.keys(cells)) if (gone.has(code)) delete cells[code];
  }
  const applicable = ({ when }: { when?: Record<string, string[]> }) => {
    for (const [axisId, codes] of Object.entries(when ?? {})) {
      const gone = removed.get(axisId);
      if (gone) must(when, 'when')[axisId] = codes.filter(c => !gone.has(c));
    }
    return Object.values(when ?? {}).every(codes => codes.length > 0);
  };
  for (const row of out.rows) if (!applicable(row)) {
    delete row.when;
    delete row.cells;
  }
  if (out.dimensions) out.dimensions = out.dimensions.filter(applicable);
  if (out.seats) out.seats = out.seats.filter(applicable);
  return out;
}

type TreeRow = Row & { occurrences?: string[]; sourceOccurrences?: string[] };

export function pinCells(cells: Record<string, Record<string, string>>, kept: Map<string, string[]>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [axisId, marks] of Object.entries(cells)) {
    const keep = kept.get(axisId);
    out[axisId] = !keep ? { ...marks } : marksImpossible(marks, keep) ? Object.fromEntries(keep.map(c => [c, 'out'])) : Object.fromEntries(Object.entries(marks).filter(([c]) => keep.includes(c)));
  }
  return out;
}

type FormAnswerDoc = { id: string; route?: { tree?: Record<string, string> } };
type FormQuestionDoc = { id: string; answers?: FormAnswerDoc[] };
type FormDoc = { route?: { tree?: Record<string, string> }; questions: FormQuestionDoc[]; questionProtocol?: Json; questionTree?: { rules: { id: string; questionId: string; answerId?: string; cells: Record<string, Record<string, string>> }[] } };

export function pinForm(form: FormDoc, pin: Pin): FormDoc {
  const out = structuredClone(form);
  const gone = new Map<string, Set<string>>();
  const folded = new Map<string, string>();
  const removedAnswer = (a: FormAnswerDoc) => Object.entries(a.route?.tree ?? {}).some(([axis, code]) => {
    const keep = pinned(pin, axis);
    return !!keep && !keep.includes(code);
  });
  for (const q of out.questions) {
    const before = q.answers ?? [], kept = before.filter(a => !removedAnswer(a));
    if (kept.length !== before.length) gone.set(q.id, new Set(before.filter(removedAnswer).map(a => a.id)));
    q.answers = kept;
    const only = kept.length === 1 ? must(kept[0], 'kept[0]') : null;
    if (only && gone.has(q.id) && Object.keys(only.route?.tree ?? {}).every(axis => pin[axis] !== undefined)) {
      folded.set(q.id, only.id);
      out.route = { ...(out.route ?? {}), tree: { ...(out.route?.tree ?? {}), ...(only.route?.tree ?? {}) } };
    }
  }
  const dropAnswers = new Map<string, Set<string>>(), dropQuestions = new Set(folded.keys());
  const rules = (out.questionTree?.rules ?? []).filter(rule => {
    let possible = true;
    for (const [qId, marks] of Object.entries(rule.cells)) {
      const fold = folded.get(qId), removed = gone.get(qId);
      if (fold !== undefined) {
        if (marksImpossible(marks, [fold])) possible = false;
        delete rule.cells[qId];
      }
      else if (removed) for (const answer of Object.keys(marks)) if (removed.has(answer)) delete marks[answer];
    }
    if (!possible) {
      if (rule.answerId) {
        const set = dropAnswers.get(rule.questionId) ?? new Set();
        set.add(rule.answerId);
        dropAnswers.set(rule.questionId, set);
      }
      else dropQuestions.add(rule.questionId);
    }
    return possible && Object.keys(rule.cells).length > 0;
  });
  if (out.questionTree) out.questionTree.rules = rules.filter(r => !dropQuestions.has(r.questionId) && !(r.answerId && dropAnswers.get(r.questionId)?.has(r.answerId)));
  for (const q of out.questions) {
    const drop = dropAnswers.get(q.id);
    if (drop) q.answers = (q.answers ?? []).filter(a => !drop.has(a.id));
  }
  out.questions = out.questions.filter(q => !dropQuestions.has(q.id) && (q.answers === undefined || q.answers.length > 0 || !(form.questions.find(orig => orig.id === q.id)?.answers?.length)));
  if (out.questionProtocol) for (const id of Object.keys(out.questionProtocol)) if (!out.questions.some(q => q.id === id)) delete out.questionProtocol[id];
  return out;
}

type Track = { target?: string };
type Segment = { tracks?: Track[] | undefined; visibility?: { reveal?: string[] | undefined; hide?: string[] | undefined } };
type Timeline = { initial?: { visible?: string[] | undefined; pose?: Json }; segments?: Segment[]; smartObjects?: { kind?: string; id?: string }[] | undefined };

export function filterSequence<T extends { seq: { stageTimelines?: Record<string, Timeline> } }>(document: T, dropped: Set<string>, droppedTargets: Set<string> = new Set()): { document: T; removed: number } {
  const out = structuredClone(document);
  let removed = 0;
  const gone = (key: unknown) => typeof key === 'string' && ((key.startsWith('occ|') && dropped.has(key.slice(4))) || droppedTargets.has(key));
  const keep = <U>(list: U[] | undefined, pred: (item: U) => boolean): U[] | undefined => {
    if (!list) return list;
    const next = list.filter(pred);
    removed += list.length - next.length;
    return next;
  };
  for (const tl of Object.values(out.seq.stageTimelines ?? {})) {
    tl.smartObjects = keep(tl.smartObjects, r => !droppedTargets.has(`${String(r.kind ?? '')}|${String(r.id ?? '')}`));
    if (tl.initial) {
      tl.initial.visible = keep(tl.initial.visible, k => !gone(k));
      for (const key of Object.keys(tl.initial.pose ?? {})) if (gone(key)) {
        delete must(tl.initial.pose, 'pose')[key];
        removed++;
      }
    }
    for (const seg of tl.segments ?? []) {
      seg.tracks = keep(seg.tracks, t => !gone(t.target));
      if (seg.visibility) {
        seg.visibility.reveal = keep(seg.visibility.reveal, k => !gone(k));
        seg.visibility.hide = keep(seg.visibility.hide, k => !gone(k));
      }
    }
  }
  return { document: out, removed };
}

export interface PackageReport {
  id: string;
  source: string;
  parts: [number, number];
  sequenceBytes: [number, number];
  manifestBytes: [number, number];
  matrixBytes: [number, number];
  droppedRows: number;
  droppedSmartObjects: string[];
  configurations: number;
  meshes: [number, number];
  meshBytes: [number, number]
}
type SmartDescriptor = { kind?: string; extends?: string; buildCells?: Record<string, Record<string, string>> };

export async function buildPinnedPackage(root: string, sourceId: string, id: string, label: string, pin: Pin): Promise<{ row: Json; presentationCode: string | null; report: PackageReport }> {
  const sourceRow = (readJson(builderFile(root, 'registry')) as { datasets: Record<string, Json> }).datasets[sourceId];
  if (!sourceRow) throw new Error(`${sourceId}: not a tracked dataset`);
  const sourceProject = path.join(root, String(sourceRow['base']));
  const folder = path.join(root, PRIVATE, id);
  const project = path.join(folder, 'projects', id);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(project, { recursive: true });
  const matrix = readJson(path.join(sourceProject, 'decision_matrix.json')) as Matrix & { rows: TreeRow[] };
  const tree = pinMatrix(matrix, pin);
  tree.note = `${label}: ${sourceId} with ${Object.entries(pin).map(([a, v]) => `${a} pinned to ${String(v)}`).join(', ')} (pipeline/build_printer_projects.ts). ${matrix.note ?? ''}`.trim();
  const { matrixBuildConfigs, matrixExclusion, reconcileMatrixWithManifest, cellsSelected, configCode, parseConfigCode } = await coreSelection(root);
  const sourceManifest = readJson(path.join(sourceProject, 'manifest.json')) as Record<string, { parts?: { occId?: string; comp?: string }[]; objects?: Record<string, string> }>;
  const sourceParts = manifestParts(sourceManifest);
  const allIds = sourceParts.map(p => p.occId).filter((occ): occ is string => typeof occ === 'string' && !!occ);
  const configs = matrixBuildConfigs(matrix).filter(c => Object.keys(pin).every(a => (pinned(pin, a) ?? []).includes(c[a] ?? '')));
  if (!configs.length) throw new Error(`${id}: no stored configuration of ${sourceId} matches the pin`);
  const shown = new Set<string>();
  for (const c of configs) {
    const excluded = matrixExclusion(matrix, c).excludedOccurrenceIds;
    for (const occ of allIds) if (!excluded.has(occ)) shown.add(occ);
  }
  const dropped = new Set(allIds.filter(occ => !shown.has(occ)));
  const manifest = structuredClone(sourceManifest);
  let partsBefore = 0, partsAfter = 0;
  for (const variant of Object.values(manifest)) if (variant.parts) {
    partsBefore += variant.parts.length;
    variant.parts = variant.parts.filter(p => !p.occId || !dropped.has(p.occId));
    partsAfter += variant.parts.length;
  }
  const outManifest = JSON.stringify(manifest);
  fs.writeFileSync(path.join(project, 'manifest.json'), outManifest);
  const packageTree = reconcileMatrixWithManifest(tree, manifest).document as Matrix & { rows: TreeRow[]; note?: string };
  if (reconcileMatrixWithManifest(packageTree, manifest).changed) throw new Error(`${id}: the reconciled tree still does not match its parts list`);
  for (const c of configs) {
    const want = matrixExclusion(matrix, c).excludedOccurrenceIds;
    const got = matrixExclusion(packageTree, c).excludedOccurrenceIds;
    const differ = allIds.filter(occ => shown.has(occ) && want.has(occ) !== got.has(occ));
    if (differ.length) throw new Error(`${id}: the pinned tree shows ${differ.length} parts differently from ${sourceId} at ${JSON.stringify(c)} (first ${differ[0]})`);
  }
  const treeText = JSON.stringify(packageTree);
  fs.writeFileSync(path.join(project, 'decision_matrix.json'), treeText);
  const meshKeyOf = new Map(Object.entries(Object.values(sourceManifest)[0]?.objects ?? {}).map(([comp, file]) => [comp, path.basename(file).replace(/\.[^.]+$/, '')]));
  const keptMeshes = new Set<string>(), droppedMeshes = new Set<string>();
  for (const part of sourceParts) {
    const comp = typeof part.comp === 'string' ? part.comp : '';
    const occId = typeof part.occId === 'string' ? part.occId : '';
    (occId && dropped.has(occId) ? droppedMeshes : keptMeshes).add(meshKeyOf.get(comp) ?? comp.replace(/[^A-Za-z0-9_-]/g, '_'));
  }
  const lib = subsetGlb(path.join(sourceProject, 'shared.glb'), name => {
    const key = name.replace(/--\d+$/, '');
    return keptMeshes.has(key) || !droppedMeshes.has(key);
  });
  fs.writeFileSync(path.join(project, 'shared.glb'), lib.glb);
  const sourceSmart = readJsonIf(path.join(sourceProject, 'smart_objects.json')) as { descriptors?: Record<string, SmartDescriptor> } | null;
  const descriptors = sourceSmart?.descriptors ?? {};
  const cellsOf = (dId: string) => {
    const own = descriptors[dId];
    return own ? (own.buildCells ?? (own.extends ? descriptors[own.extends]?.buildCells : undefined) ?? null) : null;
  };
  if (sourceSmart) {
    const kept = new Map(Object.keys(pin).map(a => [a, (tree.axes.find(ax => ax.id === a)?.values ?? []).map(v => v.code)]));
    const smart = structuredClone(sourceSmart);
    for (const [dId, d] of Object.entries(smart.descriptors ?? {})) {
      const cells = d.kind === 'asset' ? cellsOf(dId) : null;
      if (cells && !configs.some(c => cellsSelected(cells, c))) delete must(smart.descriptors, 'smart.descriptors')[dId];
    }
    for (const d of Object.values(smart.descriptors ?? {})) if (d.buildCells) d.buildCells = pinCells(d.buildCells, kept);
    writeJson(path.join(project, 'smart_objects.json'), smart, false);
  }
  for (const name of fs.readdirSync(sourceProject)) {
    if (!['decision_matrix.json', 'manifest.json', 'payload.json', 'decision_matrix.changelog.md', 'shared.glb', 'smart_objects.json', 'derived'].includes(name)) {
      link(path.join(sourceProject, name), path.join(project, name));
    }
  }
  const derivedDir = path.join(project, 'derived');
  fs.mkdirSync(derivedDir, { recursive: true });
  const members = path.join(sourceProject, 'derived', 'generated_members.glb');
  if (fs.existsSync(members)) fs.copyFileSync(members, path.join(derivedDir, 'generated_members.glb'));
  const artifacts = generateDatasetArtifacts(id, { row: sourceRow, manifestPath: path.join(project, 'manifest.json'), glbPath: path.join(project, 'shared.glb'), outputDir: derivedDir });
  const derivedIssues = validateGenerated(id, { manifestPath: path.join(project, 'manifest.json'), glbPath: path.join(project, 'shared.glb'), artifacts });
  if (derivedIssues.length) throw new Error(`${id}: derived files failed validation: ${derivedIssues.join(', ')}`);
  const paths = newRowPaths(id, `${PRIVATE}/${id}/`);
  const packageRow = { ...paths, seq: id };
  const sourceSequence = readJson(projectFile(root, sourceId, sourceRow, 'sequence')) as { seq: { stageTimelines?: Record<string, Timeline> }; dataset?: string };
  const droppedTargets = new Set<string>();
  for (const tl of Object.values(sourceSequence.seq.stageTimelines ?? {})) for (const r of (tl.smartObjects ?? []) as { kind?: string; id?: string; descriptor?: string }[]) {
    const cells = cellsOf(String(r.descriptor ?? ''));
    if (cells && !configs.some(c => cellsSelected(cells, c))) droppedTargets.add(`${String(r.kind ?? '')}|${String(r.id ?? '')}`);
  }
  const outSequence = JSON.stringify({ ...filterSequence(sourceSequence, dropped, droppedTargets).document, dataset: id });
  const packageSequence = projectFile(root, id, packageRow, 'sequence');
  fs.mkdirSync(path.dirname(packageSequence), { recursive: true });
  fs.writeFileSync(packageSequence, outSequence);
  for (const kind of ['authored', 'look', 'joins'] as const) {
    const from = projectFile(root, sourceId, sourceRow, kind);
    const to = projectFile(root, id, packageRow, kind);
    if (fs.existsSync(from)) {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      link(from, to);
    }
  }
  const sourceCopy = readJsonIf(projectFile(root, sourceId, sourceRow, 'builderCopy')) as CopyDocument | null;
  if (sourceCopy) writeJson(projectFile(root, id, packageRow, 'builderCopy'), composeBuilderCopy(packageTree, [sourceCopy]));
  const sourceCode = (readJson(builderFile(root, 'settings')) as { projectPresentation?: Record<string, { thumbnailConfig?: string }> }).projectPresentation?.[sourceId]?.thumbnailConfig;
  let presentationCode: string | null = null;
  if (typeof sourceCode === 'string') {
    const parsed = parseConfigCode(matrix, sourceCode);
    const wanted = parsed ? { ...parsed, ...Object.fromEntries(Object.keys(pin).map(a => [a, (pinned(pin, a) ?? [])[0] ?? ''])) } : null;
    const order = (matrix as { codeOrder?: string[] }).codeOrder ?? [];
    const weight = (k: string) => {
      const i = order.indexOf(k);
      return i < 0 ? 1 : order.length - i + 1;
    };
    const score = (c: Record<string, string>) => wanted ? Object.keys(wanted).filter(k => c[k] === wanted[k]).reduce((s, k) => s + weight(k), 0) : 0;
    presentationCode = configCode(matrix, configs.reduce((best, c) => score(c) > score(best) ? c : best, must(configs[0], 'configs[0]')));
  }
  const row: Json = { ...sourceRow, project: id, projectLabel: label, label, seq: id, manifest: paths.manifest, base: paths.base, lib: paths.lib, matrix: paths.matrix, appearances: paths.appearances, derivedDir: paths.derivedDir };
  delete row['form'];
  if (typeof sourceRow['form'] === 'string' && fs.existsSync(path.join(root, sourceRow['form']))) {
    writeJson(projectFile(root, id, packageRow, 'form'), pinForm(readJson(path.join(root, sourceRow['form'])) as FormDoc, pin));
    row['form'] = projectFileRel(id, packageRow, 'form');
  }
  return {
    row, presentationCode,
    report: {
      id, source: sourceId, parts: [partsBefore, partsAfter], sequenceBytes: [JSON.stringify(sourceSequence).length, outSequence.length],
      manifestBytes: [JSON.stringify(sourceManifest).length, outManifest.length], matrixBytes: [JSON.stringify(matrix).length, treeText.length],
      droppedRows: matrix.rows.length - packageTree.rows.length, droppedSmartObjects: [...droppedTargets], configurations: configs.length, meshes: lib.meshes, meshBytes: lib.bytes,
    },
  };
}

type CopyDocument = { version?: number; _rev?: number; records?: Json };

export function composeBuilderCopy(tree: Matrix, sources: readonly (CopyDocument | null | undefined)[]): { version: number; _rev: number; records: Json } {
  const allowed = new Set<string>(), records: Json = {};
  for (const axis of tree.axes) if (!isIncludeField(tree, axis.id)) for (const value of axis.values) allowed.add(`config.option.${axis.id}.${value.code}`);
  let rev = 1;
  for (const source of sources) {
    if (!source?.records) continue;
    rev = Math.max(rev, typeof source._rev === 'number' ? source._rev : 1);
    for (const [key, value] of Object.entries(source.records)) if (!key.startsWith('config.option.') || allowed.has(key)) records[key] = value;
  }
  return { version: 1, _rev: rev, records };
}

export function applyFrameCompatibility(tree: Matrix): void {
  const option = (axis: string, code: string) => must(tree.rows.find(r => r.kind === 'option' && r.optAxis === axis && r.optCode === code), `option ${axis}.${code}`);
  const rule = (axis: string, code: string, when: Row['when'], cells: Row['cells']) => Object.assign(option(axis, code), { when, cells });
  const rearInterference: string[] = [];
  const { tiers } = DEFAULT_FRAME_RULES;
  const stockUpright = tiers['2020'].pv;
  for (const [vertical, horizontals] of Object.entries(FRAME_TIER_BY_PROFILE)) {
    const profiles = Object.values(horizontals), row = option('vertical', vertical);
    if (!profiles.some(t => frameSupportsFullCoverage(t))) row.cells = { ...row.cells, coverage: { F: 'out' } };
    if (profiles.every(t => tiers[t].pv - stockUpright + Math.max(...GASKET_THICKNESSES) < printerRearShiftMm({ rearFit: 0 }))) rearInterference.push(vertical);
  }
  const protrusion = must(tree.axes.find(a => a.id === 'protrusion'), 'protrusion field');
  const protrudesAt = (field: 'frontpr' | 'rearpr') => {
    const index = protrusion.codeFields?.indexOf(field) ?? -1;
    if (index < 0) throw new Error(`protrusion field has no ${field} position`);
    return Object.fromEntries(protrusion.values.filter(v => v.codeParts?.[index] === 'FT').map(v => [v.code, 'out']));
  };
  rule('with_panels', 'Y', { with_gantry: ['Y'], vertical: rearInterference }, { protrusion: protrudesAt('rearpr') });
  const flushDoor = { with_gantry: ['Y'], with_doors: ['Y'], door: ['F'] };
  for (const code of Object.keys(protrudesAt('frontpr'))) rule('protrusion', code, { ...flushDoor, drive: ['A'] }, { doorprofile: { '20': 'out' } });
  if (tree.axes.some(a => a.id === 'type' && a.values.some(v => v.code === 'FI'))) {
    rule('with_gantry', 'Y', { type: ['FI'], with_panels: ['Y'], vertical: rearInterference }, { gasket: { N: 'out' } });
    rule('drive', 'A', { ...flushDoor, type: ['FI'] }, { doorprofile: { '20': 'out' } });
  }
}

export interface ModSource { tree: Matrix & { codeOrder?: string[] }; copy?: CopyDocument | null }

export function applyMods(tree: Matrix & { tabs?: { id: string; label: string; include?: string }[]; codeOrder: string[] }, mods: readonly PrinterMod[], sources: ReadonlyMap<string, ModSource> = new Map()): CopyDocument[] {
  const noFrame = tree.rows.find(r => r.id === 'opt_with_frame_N');
  const partMods = mods.filter(m => m.part);
  for (const mod of partMods) {
    const partId = String(mod.part);
    const include = `with_${partId}`;
    const label = mod.label ?? mod.project;
    (tree.tabs ??= []).push({ id: partId, label });
    tree.axes.push({ id: include, label, tab: partId, values: [{ code: 'N', label: 'Not included', default: true }, { code: 'Y', label: 'Included' }] });
    tree.codeOrder.push(include);
  }
  for (const mod of partMods) {
    const partId = String(mod.part);
    const include = `with_${partId}`;
    const label = mod.label ?? mod.project;
    if (mod.openWithRequired && !(mod.requires?.length)) throw new Error(`${label}: openWithRequired needs at least one entry in requires`);
    const cells: Record<string, Record<string, 'need' | 'out'>> = {};
    for (const [field, keep] of Object.entries(mod.allows ?? {})) {
      const axis = must(tree.axes.find(a => a.id === field), `${label} allows values of ${field}, which the build does not have`);
      cells[field] = Object.fromEntries(axis.values.filter(v => !keep.includes(v.code)).map(v => [v.code, 'out' as const]));
    }
    for (const excluded of mod.excludes ?? []) if (tree.axes.some(a => a.id === `with_${excluded}`)) cells[`with_${excluded}`] = { Y: 'out' };
    tree.rows.push(optionRow(include, 'N', `${label} - Not included`), optionRow(include, 'Y', `${label} - Included`, cells));
    if (noFrame && (mod.requires ?? []).includes('frame')) noFrame.cells = { ...(noFrame.cells ?? {}), [include]: { Y: 'out' } };
    for (const dim of tree.dimensions ?? []) {
      const bound = mod.bounds?.[dim.id];
      if (bound) dim.bounds = [...(dim.bounds ?? []), { when: { [include]: ['Y'] }, ...bound }];
      if ((mod.sizes ?? []).includes(dim.id)) {
        const tabs = [...(dim.tabs ?? (dim.tab ? [dim.tab] : []))];
        if (!tabs.includes(partId)) tabs.push(partId);
        dim.tabs = tabs;
        delete dim.tab;
      }
    }
  }
  return partMods.flatMap(mod => {
    const source = sources.get(mod.project);
    return source ? [appendModChoices(tree, mod, source)] : [];
  });
}

function appendModChoices(tree: Matrix & { codeOrder: string[] }, mod: PrinterMod, source: ModSource): CopyDocument {
  const partId = String(mod.part), label = mod.label ?? mod.project;
  const fixedPin: Pin = {}, follows = new Map<string, PinMap>();
  for (const [field, value] of Object.entries(mod.pin)) {
    if (typeof value === 'string' || Array.isArray(value)) fixedPin[field] = value;
    else follows.set(field, value);
  }
  const mapped = followedValues(tree, source.tree, follows, label);
  const own = pinMatrix(source.tree, { ...fixedPin, ...Object.fromEntries(mapped) });
  for (const [field, codes] of mapped) {
    const was = source.tree.axes.find(a => a.id === field)?.values.find(v => v.default)?.code;
    const axis = must(own.axes.find(a => a.id === field), field);
    if (was && codes.includes(was)) for (const v of axis.values) v.default = v.code === was;
  }
  const missing = (own.mount?.seats ?? []).find(seat => !(tree.seats ?? []).some(other => other.id === seat));
  if (missing !== undefined) throw new Error(`${label}: it mounts at seat ${missing}, which the build does not declare`);
  const fixed = new Set(Object.keys(fixedPin).filter(axisId => (pinned(fixedPin, axisId)?.length ?? 0) <= 1));
  const axes = own.axes.filter(a => !fixed.has(a.id) && !a.fromDimensions?.length);
  const taken = new Set(tree.axes.flatMap(a => [a.id, ...(a.codeFields ?? [])]));
  const clash = axes.flatMap(a => [a.id, ...(a.codeFields ?? [])]).find(field => taken.has(field));
  if (clash) throw new Error(`${label}: its field ${clash} is already a field of the build`);
  const ids = new Set(axes.map(a => a.id)), rows: Row[] = [];
  const asked = <T>(marks: Record<string, T> | undefined, rowId: string): Record<string, T> => Object.fromEntries(Object.entries(marks ?? {}).flatMap(([axisId, value]) => {
    if (ids.has(axisId)) return [[axisId, value] as const];
    if (!fixed.has(axisId)) throw new Error(`${label}: its option ${rowId} depends on ${axisId}, which the combined build does not ask`);
    return [];
  }));
  const add = (row: Row) => {
    if (tree.rows.some(other => other.id === row.id) || rows.some(other => other.id === row.id)) throw new Error(`${label}: its option ${row.id} is already a row of the build`);
    rows.push(row);
  };
  const fixedWhen = (when: Record<string, string[]> | undefined) => Object.entries(when ?? {}).every(([axisId, codes]) => !fixed.has(axisId) || codes.includes(pinned(fixedPin, axisId)?.[0] ?? ''));
  for (const row of own.rows) {
    if (row.kind !== 'option' || !fixedWhen(row.when)) continue;
    const when = asked(row.when, row.id), scoped = Object.keys(when).length ? { when } : {};
    if (ids.has(String(row.optAxis))) {
      add({ id: row.id, name: row.name ?? `${label} - ${String(row.optCode)}`, section: 'OPT', kind: 'option', optAxis: String(row.optAxis), optCode: String(row.optCode), cells: asked(row.cells, row.id), ...scoped });
      if (Object.keys(fixedPin).some(axisId => (pinned(fixedPin, axisId) ?? []).every(c => row.cells?.[axisId]?.[c] === 'out'))) {
        add({ id: `${row.id}_pin_${partId}`, name: `${label} - ${String(row.optCode)}`, section: 'OPT', kind: 'option', optAxis: `with_${partId}`, optCode: 'Y', cells: { [String(row.optAxis)]: { [String(row.optCode)]: 'out' } }, ...scoped });
      }
    } else if (fixed.has(String(row.optAxis)) && row.optCode === pinned(fixedPin, String(row.optAxis))?.[0]) {
      const cells = asked(row.cells, row.id);
      if (Object.keys(cells).length) add({ id: `${row.id}_with_${partId}`, name: `${label} - ${String(row.optCode)}`, section: 'OPT', kind: 'option', optAxis: `with_${partId}`, optCode: 'Y', cells, ...scoped });
    }
  }
  const local = [...rows];
  const addMappedRule = (field: string, optAxis: string, optCode: string, allowed: readonly string[], rowId: string, name: string, guard?: Record<string, string[]>) => {
    const out = must(mapped.get(field), field).filter(v => !allowed.includes(v));
    const cells: Record<string, Record<string, 'out'>> = out.length ? { [field]: Object.fromEntries(out.map(v => [v, 'out' as const])) } : {};
    for (const row of local) {
      if (row.optAxis === field || !allowed.every(v => row.cells?.[field]?.[v] === 'out')) continue;
      if (row.when) add({ id: `${rowId}_${row.id}`, name, section: 'OPT', kind: 'option', optAxis, optCode, cells: { [String(row.optAxis)]: { [String(row.optCode)]: 'out' } }, when: { ...row.when, ...guard } });
      else cells[String(row.optAxis)] = { ...cells[String(row.optAxis)], [String(row.optCode)]: 'out' };
    }
    if (Object.keys(cells).length) add({ id: rowId, name, section: 'OPT', kind: 'option', optAxis, optCode, cells, ...(guard ? { when: guard } : {}) });
  };
  for (const [field, { from, map, whenExcluded }] of follows) {
    const include = whenExcluded !== undefined ? must(axisIncludeField(tree, from), `${label}: ${from} has no include field`) : undefined;
    const guard = include ? { [include]: ['Y'] } : undefined;
    for (const [code, allowed] of Object.entries(map)) addMappedRule(field, from, code, allowed, `opt_${from}_${code}_${field}_with_${partId}`, `${label} - ${from} ${code}`, guard);
    if (include && whenExcluded) addMappedRule(field, include, 'N', whenExcluded, `opt_${include}_N_${field}_with_${partId}`, `${label} - without ${from}`);
  }
  tree.axes.push(...axes.map(a => ({ ...a, tab: partId })));
  tree.codeOrder.push(...codePositions({ axes, ...(own.codeOrder ? { codeOrder: own.codeOrder } : {}) }));
  tree.rows.push(...rows);
  const keys = new Set(axes.flatMap(a => a.values.map(v => `config.option.${a.id}.${v.code}`)));
  return { records: Object.fromEntries(Object.entries(source.copy?.records ?? {}).filter(([key]) => keys.has(key))) };
}

function followedValues(tree: Matrix, addOn: Matrix, follows: ReadonlyMap<string, PinMap>, label: string): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [field, { from, map, whenExcluded }] of follows) {
    const base = tree.axes.find(a => a.id === from);
    if (!base) throw new Error(`${label}: its ${field} follows ${from}, which the build does not have`);
    const own = addOn.axes.find(a => a.id === field);
    if (!own) throw new Error(`${label}: its pin maps ${field}, which the add-on does not have`);
    if (!map || typeof map !== 'object' || Array.isArray(map)) throw new Error(`${label}: its ${field} follows ${from} with no map`);
    for (const [code, list] of Object.entries(map)) {
      if (!base.values.some(v => v.code === code)) throw new Error(`${label}: its ${field} map names ${from} ${code}, which the build does not offer`);
      if (!Array.isArray(list) || !list.every(v => typeof v === 'string')) throw new Error(`${label}: its ${field} map gives ${from} ${code} ${JSON.stringify(list)}, not a list of values`);
    }
    const unmapped = base.values.filter(v => !map[v.code]?.length).map(v => v.code);
    if (unmapped.length) throw new Error(`${label}: its ${field} map gives no value for ${from} ${unmapped.join(', ')}`);
    if (whenExcluded !== undefined) {
      if (!axisIncludeField(tree, from)) throw new Error(`${label}: its ${field} map sets whenExcluded, but ${from} is not on an optional tab`);
      if (!Array.isArray(whenExcluded) || !whenExcluded.length || !whenExcluded.every(v => typeof v === 'string')) throw new Error(`${label}: its ${field} map gives whenExcluded ${JSON.stringify(whenExcluded)}, not a non-empty list of values`);
    }
    const kept = new Set([...Object.values(map).flat(), ...(whenExcluded ?? [])]);
    const unknown = [...kept].filter(code => !own.values.some(v => v.code === code));
    if (unknown.length) throw new Error(`${label}: its ${field} map names ${unknown.join(', ')}, which the add-on does not offer`);
    out.set(field, own.values.map(v => v.code).filter(code => kept.has(code)));
  }
  return out;
}

export async function joinFrame(
  root: string, id: string, record: PrinterRecord, sourceDir: string, source: string, pack: string,
  options: { frameCopy?: string | null | undefined; catalog?: string | null | undefined; mods?: ReadonlyMap<string, ModSource> } = {},
): Promise<{ family: string }> {
  const folder = path.join(root, PRIVATE, id);
  const project = path.join(folder, 'projects', id);
  const frameProject = path.join(sourceDir, 'projects', source);
  type Tree = Matrix & { tabs?: { id: string; label: string }[]; codeOrder: string[]; sections?: { id: string; label?: string }[]; dimensions?: ({ id: string; tab?: string; when?: Record<string, string[]> } & Json)[]; axes: (Axis & { tab?: string })[]; rows: (Row & { section?: string })[] };
  const frameTree = pinMatrix(readJson(path.join(frameProject, 'decision_matrix.json')) as Tree, must(record.frame, 'record.frame').pin);
  const tree = readJson(path.join(project, 'decision_matrix.json')) as Tree;
  const gantryAxes = new Set(tree.axes.map(a => a.id));
  const frameOnly = frameTree.axes.filter(a => a.id !== 'family' && !gantryAxes.has(a.id));
  const frameIds = new Set(frameOnly.map(a => a.id));
  const gantryPage = must(frameTree.axes.find(a => a.id === 'family')?.tab ?? frameTree.tabs?.[0]?.id, 'frameTree family tab');
  for (const axis of tree.axes) axis.tab ??= gantryPage;
  tree.axes.push(...frameOnly);
  const tabLabels = record.frame?.tabLabels ?? {};
  tree.tabs = (frameTree.tabs ?? []).map(tab => tabLabels[tab.id] ? { ...tab, label: must(tabLabels[tab.id], `tab label for ${tab.id}`) } : tab);
  tree.codeOrder = [...tree.codeOrder, ...frameOnly.map(a => a.id)];
  const frameDims = new Set((frameTree.dimensions ?? []).map(d => d.id));
  for (const dim of tree.dimensions ?? []) {
    if (frameDims.has(dim.id)) {
      delete dim.tab;
      dim['tabs'] = ['frame', gantryPage];
    }
    else dim.tab ??= gantryPage;
  }
  const haveDims = new Set((tree.dimensions ?? []).map(d => d.id));
  const asType = <T extends { when?: Record<string, string[]> }>(item: T): T => {
    if (!item.when?.['family']) return { ...item };
    const { family, ...rest } = item.when;
    return { ...item, when: { ...rest, type: family } };
  };
  tree.dimensions = [...(tree.dimensions ?? []), ...(frameTree.dimensions ?? []).filter(d => !haveDims.has(d.id)).map(asType)];
  if (frameTree.seats?.length) tree.seats = [...(tree.seats ?? []), ...frameTree.seats.map(asType)];
  const added: string[] = [];
  for (const row of frameTree.rows) {
    if (row.kind !== 'option' || !frameIds.has(String(row.optAxis))) continue;
    const cells = { ...(row.cells ?? {}) };
    if (cells['family']) {
      cells['type'] = must(cells['family'], 'cells["family"]');
      delete cells['family'];
    }
    tree.rows.push({ ...row, cells });
    added.push(String(row.section ?? ''));
  }
  const sections = new Set((tree.sections ?? []).map(s => s.id));
  for (const s of frameTree.sections ?? []) if (!sections.has(s.id) && added.includes(s.id)) (tree.sections ??= []).push(s);
  const includes = [[gantryPage, printerPageLabel(frameTree.tabs, gantryPage, record.gantry?.label ?? gantryPage)] as const,
  ...(Object.keys(PRINTER_PAGE_LABELS) as PrinterPage[]).map(p => [p, printerPageLabel(tree.tabs, p)] as const)];
  for (const [page, label] of includes) {
    const incId = `with_${page}`;
    const at = tree.axes.findIndex(a => a.tab === page);
    const axis = { id: incId, label, tab: page, values: [{ code: 'Y', default: true }, { code: 'N' }] };
    if (at < 0) tree.axes.push(axis); else tree.axes.splice(at, 0, axis);
    tree.codeOrder.push(incId);
    for (const v of axis.values) tree.rows.push(optionRow(incId, v.code, `${label} - ${v.code}`));
  }
  const finishCodes = Object.keys(FRAME_FINISH_BY_CODE);
  const finish = { id: FRAME_AXES.finish, label: 'Extrusion finish', tab: 'frame', values: finishCodes.map((code, i) => ({ code, label: must(FRAME_FINISH_LABELS[code], `the ${code} finish label`), ...(i ? {} : { default: true }) })) };
  tree.axes.splice(tree.axes.map(a => a.tab).lastIndexOf('frame') + 1, 0, finish);
  tree.codeOrder.push(finish.id);
  for (const v of finish.values) tree.rows.push(optionRow(finish.id, v.code, `${finish.label} - ${v.label}`));
  must(tree.rows.find(r => r.id === 'opt_with_frame_N'), 'opt_with_frame_N').cells = { with_panels: { Y: 'out' }, with_doors: { Y: 'out' }, [finish.id]: Object.fromEntries(finishCodes.map(c => [c, 'out'])) };
  const modCopies = applyMods(tree, record.mods ?? [], options.mods);
  applyFrameCompatibility(tree);
  for (const tab of tree.tabs ?? []) if (tree.axes.some(a => a.id === `with_${tab.id}`)) (tab as { include?: string }).include = `with_${tab.id}`;
  tree.note = `${record.label}: the ${must(record.gantry, 'record.gantry').project} package with the frame tree's own questions (pipeline/build_printer_projects.ts joinFrame). ${tree.note ?? ''}`.trim();
  const { validateMatrixDocument } = await coreModule<{ validateMatrixDocument: (m: unknown) => unknown[] }>(root, 'matrix-document.js');
  const problems = validateMatrixDocument(tree);
  if (problems.length) throw new Error(`${id}: the joined tree is refused: ${JSON.stringify(problems.slice(0, 3))}`);
  const { reconcileMatrixWithManifest } = await coreModule<{ reconcileMatrixWithManifest: (m: unknown, manifest: unknown) => { changed: boolean; document: Tree } }>(root, 'matrix-seed.js');
  const manifest = readJson(path.join(project, 'manifest.json'));
  const ordered = reconcileMatrixWithManifest(tree, manifest).document;
  const ids = (list: { id: string }[] | undefined) => (list ?? []).map(item => item.id).sort().join(',');
  if (ids(ordered.rows) !== ids(tree.rows) || ids(ordered.sections) !== ids(tree.sections)) throw new Error(`${id}: reconciliation would drop rows or sections from the joined tree`);
  if (reconcileMatrixWithManifest(ordered, manifest).changed) throw new Error(`${id}: the joined tree does not reconcile with its parts list unchanged, so the Builder would refuse it`);
  fs.writeFileSync(path.join(project, 'decision_matrix.json'), JSON.stringify(ordered));
  const sequenceFile = path.join(folder, '_sequence', `${id}.json`);
  const sequence = readJson(sequenceFile) as { seq: { groups?: { id: string }[] } };
  const frameSequence = readJson(path.join(sourceDir, '_sequence', `${source}.json`)) as { seq: { groups?: { id: string }[] } };
  const have = new Set((sequence.seq.groups ?? []).map(g => g.id));
  sequence.seq.groups = [...(sequence.seq.groups ?? []), ...(frameSequence.seq.groups ?? []).filter(g => !have.has(g.id))];
  fs.writeFileSync(sequenceFile, JSON.stringify(sequence));
  type Bindings = { version?: number; sourceMaterials?: Record<string, string>; bindings?: Record<string, string> };
  const a = (readJsonIf(path.join(project, 'material_bindings.json')) ?? {}) as Bindings;
  const b = (readJsonIf(path.join(frameProject, 'material_bindings.json')) ?? {}) as Bindings;
  fs.rmSync(path.join(project, 'material_bindings.json'), { force: true });
  writeJson(path.join(project, 'material_bindings.json'), { version: a.version ?? b.version ?? 1, sourceMaterials: { ...(b.sourceMaterials ?? {}), ...(a.sourceMaterials ?? {}) }, bindings: { ...(b.bindings ?? {}), ...(a.bindings ?? {}) } });
  const copyFile = path.join(folder, '_builder_copy', `${id}.json`);
  const [shared, frame, existing] = [options.frameCopy ? readJsonIf(options.frameCopy) : null, readJsonIf(path.join(sourceDir, '_builder_copy', `${source}.json`)), readJsonIf(copyFile)] as (CopyDocument | null)[];
  if (shared || frame || existing || modCopies.some(copy => Object.keys(copy.records ?? {}).length)) writeJson(copyFile, composeBuilderCopy(ordered, [shared, frame, ...modCopies, existing]));
  if (options.catalog && fs.existsSync(options.catalog)) fs.copyFileSync(options.catalog, path.join(project, 'frame_catalog.json'));
  link(pack, path.join(project, 'hardware.glb'));
  return { family: pinned(must(record.frame, 'record.frame').pin, 'family')?.[0] ?? '' };
}

export function frameModTree<T extends Matrix & { tabs?: { id: string; label: string }[]; codeOrder?: string[]; axes: (Axis & { tab?: string; label?: string })[]; dimensions?: ({ id: string; tab?: string } & Json)[] }>(matrix: T, pin: Pin, baseLabel: string): T {
  const tree = pinMatrix(matrix, pin);
  const gantryPage = tree.axes.find(a => a.id === 'family')?.tab;
  const gantryAxes = new Set(tree.axes.filter(a => a.tab === gantryPage && a.id !== 'family').map(a => a.id));
  tree.axes = tree.axes.filter(a => !gantryAxes.has(a.id));
  for (const a of tree.axes) if (a.id === 'family') {
    a.tab = 'frame';
    a.label = 'Base';
    for (const v of a.values) v.label = baseLabel;
  }
  if (tree.tabs) tree.tabs = tree.tabs.filter(t => t.id !== gantryPage);
  if (tree.codeOrder) tree.codeOrder = tree.codeOrder.filter(id => !gantryAxes.has(id));
  for (const d of tree.dimensions ?? []) if (d.tab === gantryPage) d.tab = 'frame';
  tree.rows = tree.rows.filter(r => !(r.kind === 'option' && gantryAxes.has(String(r.optAxis))));
  for (const r of tree.rows) for (const axisId of Object.keys(r.cells ?? {})) if (gantryAxes.has(axisId)) delete must(r.cells, 'row.cells')[axisId];
  return tree;
}

export interface BasePart {
  id: string;
  label: string;
  note: string;
  fields: string[];
  requires: string[];
  perPrinter?: boolean;
  guide?: boolean;
  project?: string;
  pin?: PartPin;
  excludes?: string[];
  context?: Record<string, string[]>;
  openWithRequired?: boolean
}
export interface BasesIndex {
  format: 'monolith-bases-v1';
  bases: Record<string, { label: string; printer: string; parts: BasePart[] }>
}

function resolveFrameCopy(root: string, explicit?: string, printersFile?: string): string | null {
  if (explicit) return path.resolve(root, explicit);
  if (!printersFile) return null;
  const beside = path.join(path.dirname(resolvePrintersFile(path.resolve(root, printersFile)).target), 'frame-copy.json');
  return fs.existsSync(beside) ? beside : null;
}

function readModSources(root: string, mods: readonly PrinterMod[], datasets: Record<string, Json>): Map<string, ModSource> {
  const out = new Map<string, ModSource>();
  for (const mod of mods) if (mod.part && !out.has(mod.project)) {
    const row = must(datasets[mod.project], `${mod.project}: the add-on is not a dataset of this checkout, so its questions cannot join the build`);
    out.set(mod.project, { tree: readJson(projectFile(root, mod.project, row, 'decisionTree')) as ModSource['tree'], copy: readJsonIf(projectFile(root, mod.project, row, 'builderCopy')) as CopyDocument | null });
  }
  return out;
}

function resolveFrameCatalog(root: string, explicit?: string): string | null {
  if (explicit) return path.resolve(root, explicit);
  const standard = standardComponentsRoot();
  const file = standard ? path.join(standard, 'frame_catalog.json') : null;
  return file && fs.existsSync(file) ? file : null;
}

export async function buildPrinterProjects(options: { root?: string | undefined; source: string; printers?: string | undefined; pack?: string | undefined; frameCopy?: string | undefined; catalog?: string | undefined; stalePrefix?: string | undefined }): Promise<string[]> {
  const root = options.root ?? ROOT;
  const source = options.source;
  const stalePrefix = options.stalePrefix;
  const printers = readPrinters(options.printers ? path.resolve(root, options.printers) : undefined);
  if (!Object.keys(printers.printers).length) return [];
  const frameCopy = resolveFrameCopy(root, options.frameCopy, options.printers);
  const catalog = resolveFrameCatalog(root, options.catalog);
  const pack = path.resolve(root, options.pack ?? `${PRIVATE}/library/standard-components/frame-hardware.glb`);
  if (!fs.existsSync(pack)) throw new Error(`${pack}: build the library pack first (pipeline/build_library_pack.ts)`);
  const sourceDir = path.join(root, PRIVATE, source);
  const sourceProject = path.join(sourceDir, 'projects', source);
  if (!fs.existsSync(path.join(sourceProject, 'decision_matrix.json'))) throw new Error(`${sourceDir}: the frame source project is not linked into this checkout`);
  const registryFile = path.join(root, LOCAL_REGISTRY);
  const registry = (readJsonIf(registryFile) ?? { schemaVersion: 3, datasets: {} }) as { schemaVersion: number; datasets: Record<string, Json> };
  for (const [rowId, row] of Object.entries(registry.datasets)) if (rowId === source || (row as { printer?: unknown }).printer) delete registry.datasets[rowId];
  const datasets = { ...((readJsonIf(builderFile(root, 'registry')) as { datasets?: Record<string, Json> } | null)?.datasets ?? {}), ...registry.datasets };
  for (const name of fs.existsSync(path.join(root, PRIVATE)) ? fs.readdirSync(path.join(root, PRIVATE)) : []) {
    if (Object.keys(printers.printers).some(id => name === id || name.startsWith(`${id}-`)) || (stalePrefix && name.startsWith(stalePrefix))) fs.rmSync(path.join(root, PRIVATE, name), { recursive: true, force: true });
  }
  const written: string[] = [];
  const reports: PackageReport[] = [];
  const packageSources = new Map<string, string>();
  const presentationCodes = new Map<string, string>();
  const settings = readJson(builderFile(root, 'settings')) as Record<string, Json>;
  const index: BasesIndex = { format: 'monolith-bases-v1', bases: {} };
  const sourceMatrix = readJson(path.join(sourceProject, 'decision_matrix.json')) as { tabs?: { id: string; label?: string }[]; axes?: { id: string; tab?: string }[] };
  const sourceTabs = sourceMatrix.tabs;
  const gantryPartId = must(sourceMatrix.axes?.find(a => a.id === 'family')?.tab ?? sourceTabs?.[0]?.id, 'frame source family tab');
  for (const [baseId, record] of Object.entries(printers.printers)) {
    const base = record as PrinterRecord & { printer?: string };
    if (base.gantry && base.frame) {
      const { row, report, presentationCode } = await buildPinnedPackage(root, base.gantry.project, baseId, base.label, base.gantry.pin);
      await joinFrame(root, baseId, base, sourceDir, source, pack, { frameCopy, catalog, mods: readModSources(root, base.mods ?? [], datasets) });
      registry.datasets[baseId] = { ...row, generated: 'frame', printer: { id: baseId, label: base.label, role: 'frame', source: base.gantry.project } };
      packageSources.set(baseId, base.gantry.project);
      if (presentationCode) presentationCodes.set(baseId, presentationCode);
      reports.push(report);
      written.push(baseId);
    }
    const tabLabels = base.frame?.tabLabels ?? {};
    index.bases[baseId] = {
      label: base.label, printer: base.printer ?? base.label,
      parts: [
        { id: gantryPartId, label: base.gantry?.label ?? printerPageLabel(sourceTabs, gantryPartId), note: 'X and Y motion', fields: [`with_${gantryPartId}`], requires: [], perPrinter: true, guide: true },
        { id: 'frame', label: tabLabels['frame'] ?? printerPageLabel(sourceTabs, 'frame'), note: 'Extrusion frame, sized to your build', fields: ['with_frame'], requires: [] },
        { id: 'panels', label: tabLabels['panels'] ?? printerPageLabel(sourceTabs, 'panels'), note: 'Structural side panels', fields: ['with_panels'], requires: ['frame'] },
        { id: 'doors', label: tabLabels['doors'] ?? printerPageLabel(sourceTabs, 'doors'), note: 'External or flush doors', fields: ['with_doors'], requires: ['frame'] },
        ...(base.mods ?? []).filter(m => m.part).map(m => ({
          id: String(m.part), label: m.label ?? m.project, note: m.note ?? '', fields: [`with_${String(m.part)}`],
          requires: m.requires ?? [], project: m.project, pin: m.pin,
          ...(m.excludes?.length ? { excludes: m.excludes } : {}), ...(m.context ? { context: m.context } : {}), ...(m.openWithRequired ? { openWithRequired: true } : {}),
        })),
      ],
    };
  }
  writeJson(registryFile, registry);
  writeJson(path.join(root, PRIVATE, 'printers.report.json'), { packages: reports });
  writeJson(path.join(root, BASES_INDEX), index);
  const local: Record<string, Json> = {};
  for (const key of ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'withheldSurfacePaths', 'projectPresentation']) {
    local[key] = {};
    for (const [packageId, from] of packageSources) if (settings[key]?.[from] !== undefined) local[key][packageId] = settings[key][from];
  }
  const pres = must(local['projectPresentation'], 'local["projectPresentation"]');
  for (const [packageId, code] of presentationCodes) pres[packageId] = { ...((pres[packageId] ?? {}) as Json), thumbnailConfig: code };
  writeJson(builderFile(root, 'localSettings'), local);
  return written;
}

const coreModule = <T>(root: string, name: string): Promise<T> => import(pathToFileURL(path.join(root, 'core', name)).href) as Promise<T>;

type Selection = { matrixBuildConfigs: (m: unknown) => Record<string, string>[]; matrixExclusion: (m: unknown, c: unknown) => { excludedOccurrenceIds: Set<string> }; reconcileMatrixWithManifest: (m: unknown, manifest: unknown) => { changed: boolean; document: unknown }; cellsSelected: (cells: unknown, config: unknown) => boolean; configCode: (m: unknown, c: unknown) => string; parseConfigCode: (m: unknown, code: unknown) => Record<string, string> | null };
async function coreSelection(root: string): Promise<Selection> {
  const [{ matrixBuildConfigs, configCode, parseConfigCode }, { matrixExclusion, cellsSelected }, { reconcileMatrixWithManifest }] = await Promise.all([
    coreModule<Pick<Selection, 'matrixBuildConfigs' | 'configCode' | 'parseConfigCode'>>(root, 'build-lanes.js'),
    coreModule<Pick<Selection, 'matrixExclusion' | 'cellsSelected'>>(root, 'matrix-selection-domain.js'),
    coreModule<Pick<Selection, 'reconcileMatrixWithManifest'>>(root, 'matrix-seed.js'),
  ]);
  return { matrixBuildConfigs, matrixExclusion, reconcileMatrixWithManifest, cellsSelected, configCode, parseConfigCode };
}

async function main(args: string[]): Promise<number> {
  const take = (flag: string): string | undefined => {
    const i = args.indexOf(flag);
    return i < 0 ? undefined : args[i + 1];
  };
  const source = take('--source');
  if (!source) {
    process.stderr.write('usage: node pipeline/build_printer_projects.ts --source <frame source dataset> [--printers <file>] [--frame-copy <file>] [--catalog <file>] [--stale-prefix <prefix>] [--pack <frame-hardware.glb>]\n');
    return 2;
  }
  const ids = await buildPrinterProjects({ source, printers: take('--printers'), pack: take('--pack'), frameCopy: take('--frame-copy'), catalog: take('--catalog'), stalePrefix: take('--stale-prefix') });
  process.stdout.write(`printers written: ${ids.join(', ')}\n`);
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main(process.argv.slice(2));

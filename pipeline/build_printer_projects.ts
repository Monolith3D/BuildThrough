import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isIncludeField } from '../core/build-lanes.js';
import { FRAME_AXES, FRAME_FINISH_BY_CODE, FRAME_FINISH_LABELS, FRAME_TIER_BY_PROFILE, PRINTER_PAGE_LABELS, printerPageLabel, type PrinterPage } from '../core/frame-config.js';
import { DEFAULT_FRAME_RULES, GASKET_THICKNESSES, frameSupportsFullCoverage } from '../core/frame-model.js';
import { printerRearShiftMm } from '../core/printer-config.js';
import type { MatrixRow } from '../core/matrix-selection-domain.js';
import { subsetGlb } from './glb_subset.ts';
import { generateDatasetArtifacts, validateGenerated } from './refresh_derived_data.ts';
import { must } from '../server/checked.ts';
import { BUILDER_FILES, PRIVATE_DIR, builderFile, newRowPaths, projectFile, projectFileRel, standardComponentsRoot } from '../server/project_files.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
export const PRINTERS_FORMAT = 'builder-printers-v1';
export const BASES_INDEX = BUILDER_FILES.selectorIndex;
const LOCAL_REGISTRY = BUILDER_FILES.localRegistry;
const PRIVATE = PRIVATE_DIR;

type Pin = Record<string, string | string[]>;
export interface PrinterModBound { min?: number; max?: number; step?: number; snap?: boolean }
export interface PrinterMod { project: string; pin: Pin; requires?: string[]; part?: string; label?: string; note?: string; allows?: Record<string, string[]>; excludes?: string[]; bounds?: Record<string, PrinterModBound>; sizes?: string[]; context?: Record<string, string[]> }
export interface PrinterRecord { label: string; frame?: { generator: string; pin: Pin; tabLabels?: Record<string, string> }; gantry?: { project: string; label?: string; pin: Pin }; mods?: PrinterMod[] }
export interface PrintersDocument { format: string; printers: Record<string, PrinterRecord> }
interface AxisValue { code: string; label?: string; default?: boolean; codeParts?: string[] }
interface Axis { id: string; values: AxisValue[]; tab?: string; label?: string; codeFields?: string[] }
interface Row extends MatrixRow { id: string; kind: string }
interface Matrix { axes: Axis[]; rows: Row[]; note?: string; tabs?: { id: string; label: string; include?: string }[]; dimensions?: { id: string; when?: Record<string, string[]>; bounds?: ({ when: Record<string, string[]> } & PrinterModBound)[]; tab?: string; tabs?: string[] }[] }

export function readPrinters(file?: string | null): PrintersDocument {
  if (!file) return { format: PRINTERS_FORMAT, printers: {} };
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  const isSite = raw['format'] === 'builder-site-v1';
  if (isSite && (typeof raw['printers'] !== 'string' || !raw['printers'].trim())) return { format: PRINTERS_FORMAT, printers: {} };
  const target = isSite ? path.resolve(path.dirname(file), raw['printers'] as string) : file;
  const document = (isSite ? JSON.parse(fs.readFileSync(target, 'utf8')) : raw) as PrintersDocument;
  if (document.format !== PRINTERS_FORMAT) throw new Error(`${target}: format must be ${PRINTERS_FORMAT}`);
  for (const [id, record] of Object.entries(document.printers ?? {})) {
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`${target}: invalid printer id ${id}`);
    if (!record.label?.trim()) throw new Error(`${target}: ${id} needs a label`);
  }
  return document;
}

const pinned = (pin: Pin, axis: string): string[] | null => {
  const value = pin[axis];
  return value === undefined ? null : Array.isArray(value) ? value : [value];
};

export function pinMatrix<T extends Matrix>(matrix: T, pin: Pin): T {
  const out = JSON.parse(JSON.stringify(matrix)) as T;
  const removed = new Map<string, Set<string>>();
  for (const axisId of Object.keys(pin)) {
    const axis = out.axes.find(a => a.id === axisId);
    if (!axis) throw new Error(`pin names axis ${axisId}, which the tree does not have`);
    const keep = pinned(pin, axisId) ?? [];
    const unknown = keep.filter(code => !axis.values.some(v => v.code === code));
    if (unknown.length) throw new Error(`pin ${axisId}: ${unknown.join(', ')} is not a value of the axis`);
    removed.set(axisId, new Set(axis.values.filter(v => !keep.includes(v.code)).map(v => v.code)));
    axis.values = keep.map((code, index) => ({ ...must(axis.values.find(v => v.code === code), 'axis.values.find(v => v.code === code)'), default: index === 0 }));
  }
  out.rows = out.rows.filter(row => !(row.kind === 'option' && row.optAxis && removed.get(row.optAxis)?.has(row.optCode ?? '')));
  out.rows = out.rows.filter(row => Object.entries(row.cells ?? {}).every(([axisId, cells]) => {
    const gone = removed.get(axisId);
    if (!gone) return true;
    const kept = (out.axes.find(a => a.id === axisId)?.values ?? []).map(v => v.code);
    const needs = Object.entries(cells).filter(([, verdict]) => verdict === 'need').map(([code]) => code);
    if (needs.length && !needs.some(code => kept.includes(code))) return false;
    return kept.some(code => cells[code] !== 'out');
  }));
  for (const row of out.rows) for (const [axisId, cells] of Object.entries(row.cells ?? {})) {
    const gone = removed.get(axisId);
    if (gone) for (const code of Object.keys(cells)) if (gone.has(code)) delete cells[code];
  }
  const applicable = ({ when }: { when?: Record<string, string[]> }) => {
    for (const [axisId, codes] of Object.entries(when ?? {})) {
      const gone = removed.get(axisId);
      if (gone) must(when, 'when')[axisId] = codes.filter(code => !gone.has(code));
    }
    return Object.values(when ?? {}).every(codes => codes.length > 0);
  };
  for (const row of out.rows) if (!applicable(row)) { delete row.when; delete row.cells; }
  if (out.dimensions) out.dimensions = out.dimensions.filter(applicable);
  return out;
}

type TreeRow = Row & { occurrences?: string[]; sourceOccurrences?: string[] };

export function pinCells(cells: Record<string, Record<string, string>>, kept: Map<string, string[]>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const [axisId, marks] of Object.entries(cells)) {
    const keep = kept.get(axisId);
    if (!keep) { out[axisId] = { ...marks }; continue; }
    const needs = Object.entries(marks).filter(([, verdict]) => verdict === 'need').map(([code]) => code);
    const never = (needs.length && !needs.some(code => keep.includes(code))) || keep.every(code => marks[code] === 'out');
    out[axisId] = never ? Object.fromEntries(keep.map(code => [code, 'out'])) : Object.fromEntries(Object.entries(marks).filter(([code]) => keep.includes(code)));
  }
  return out;
}

type FormAnswerDoc = { id: string; route?: { tree?: Record<string, string> } };
type FormQuestionDoc = { id: string; answers?: FormAnswerDoc[] };
type FormDoc = { route?: { tree?: Record<string, string> }; questions: FormQuestionDoc[]; questionProtocol?: Record<string, unknown>;
  questionTree?: { rules: { id: string; questionId: string; answerId?: string; cells: Record<string, Record<string, string>> }[] } };

export function pinForm(form: FormDoc, pin: Pin): FormDoc {
  const out = JSON.parse(JSON.stringify(form)) as FormDoc;
  const removedAnswer = (answer: FormAnswerDoc) => Object.entries(answer.route?.tree ?? {}).some(([axis, code]) => { const keep = pinned(pin, axis); return !!keep && !keep.includes(code); });
  const gone = new Map<string, Set<string>>(), folded = new Map<string, string>();
  for (const question of out.questions) {
    const before = question.answers ?? [];
    const kept = before.filter(answer => !removedAnswer(answer));
    if (kept.length !== before.length) gone.set(question.id, new Set(before.filter(removedAnswer).map(a => a.id)));
    question.answers = kept;
    const only = kept.length === 1 ? must(kept[0], 'kept[0]') : null;
    if (only && gone.has(question.id) && Object.keys(only.route?.tree ?? {}).every(axis => pin[axis] !== undefined)) {
      folded.set(question.id, only.id);
      out.route = { ...(out.route ?? {}), tree: { ...(out.route?.tree ?? {}), ...(only.route?.tree ?? {}) } };
    }
  }
  const dropAnswers = new Map<string, Set<string>>(), dropQuestions = new Set(folded.keys());
  const rules = (out.questionTree?.rules ?? []).filter(rule => {
    let possible = true;
    for (const [questionId, marks] of Object.entries(rule.cells)) {
      const fold = folded.get(questionId), removed = gone.get(questionId);
      if (fold !== undefined) {
        const needs = Object.entries(marks).filter(([, v]) => v === 'need').map(([a]) => a);
        if ((needs.length && !needs.includes(fold)) || marks[fold] === 'out') possible = false;
        delete rule.cells[questionId];
      } else if (removed) for (const answer of Object.keys(marks)) if (removed.has(answer)) delete marks[answer];
    }
    if (!possible) { if (rule.answerId) { const set = dropAnswers.get(rule.questionId) ?? new Set(); set.add(rule.answerId); dropAnswers.set(rule.questionId, set); } else dropQuestions.add(rule.questionId); }
    return possible && Object.keys(rule.cells).length > 0;
  });
  if (out.questionTree) out.questionTree.rules = rules.filter(rule => !dropQuestions.has(rule.questionId) && !(rule.answerId && dropAnswers.get(rule.questionId)?.has(rule.answerId)));
  for (const question of out.questions) { const drop = dropAnswers.get(question.id); if (drop) question.answers = (question.answers ?? []).filter(a => !drop.has(a.id)); }
  out.questions = out.questions.filter(question => !dropQuestions.has(question.id) && (question.answers === undefined || question.answers.length > 0 || !(form.questions.find(q => q.id === question.id)?.answers?.length)));
  if (out.questionProtocol) for (const id of Object.keys(out.questionProtocol)) if (!out.questions.some(q => q.id === id)) delete out.questionProtocol[id];
  return out;
}

type Track = { target?: string };
type Segment = { tracks?: Track[]; visibility?: { reveal?: string[] | undefined; hide?: string[] | undefined } };
type Timeline = { initial?: { visible?: string[] | undefined; pose?: Record<string, unknown> }; segments?: Segment[]; smartObjects?: { kind?: string; id?: string }[] };

export function filterSequence<T extends { seq: { stageTimelines?: Record<string, Timeline> } }>(document: T, dropped: Set<string>, droppedTargets: Set<string> = new Set()): { document: T; removed: number } {
  const out = JSON.parse(JSON.stringify(document)) as T;
  let removed = 0;
  const gone = (key: unknown) => typeof key === 'string' && ((key.startsWith('occ|') && dropped.has(key.slice(4))) || droppedTargets.has(key));
  const keep = (list: string[] | undefined) => { if (!list) return list; const next = list.filter(key => !gone(key)); removed += list.length - next.length; return next; };
  for (const timeline of Object.values(out.seq.stageTimelines ?? {})) {
    if (timeline.smartObjects) { const next = timeline.smartObjects.filter(record => !droppedTargets.has(`${String(record.kind ?? '')}|${String(record.id ?? '')}`)); removed += timeline.smartObjects.length - next.length; timeline.smartObjects = next; }
    if (timeline.initial) {
      timeline.initial.visible = keep(timeline.initial.visible);
      for (const key of Object.keys(timeline.initial.pose ?? {})) if (gone(key)) { delete must(timeline.initial.pose, 'timeline.initial.pose')[key]; removed++; }
    }
    for (const segment of timeline.segments ?? []) {
      if (segment.tracks) { const next = segment.tracks.filter(track => !gone(track.target)); removed += segment.tracks.length - next.length; segment.tracks = next; }
      if (segment.visibility) { segment.visibility.reveal = keep(segment.visibility.reveal); segment.visibility.hide = keep(segment.visibility.hide); }
    }
  }
  return { document: out, removed };
}

export interface PackageReport { id: string; source: string; parts: [number, number]; sequenceBytes: [number, number]; manifestBytes: [number, number]; matrixBytes: [number, number]; droppedRows: number; droppedSmartObjects: string[]; configurations: number; meshes: [number, number]; meshBytes: [number, number] }

export async function buildPinnedPackage(root: string, sourceId: string, id: string, label: string, pin: Pin): Promise<{ row: Record<string, unknown>; presentationCode: string | null; report: PackageReport }> {
  const tracked = JSON.parse(fs.readFileSync(builderFile(root, 'registry'), 'utf8')) as { datasets: Record<string, Record<string, unknown>> };
  const sourceRow = tracked.datasets[sourceId];
  if (!sourceRow) throw new Error(`${sourceId}: not a tracked dataset`);
  const sourceProject = path.join(root, String(sourceRow['base']));
  const folder = path.join(root, PRIVATE, id), project = path.join(folder, 'projects', id);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(project, { recursive: true });
  const matrixText = fs.readFileSync(path.join(sourceProject, 'decision_matrix.json'), 'utf8');
  const matrix = JSON.parse(matrixText) as Matrix & { rows: TreeRow[] };
  const tree = pinMatrix(matrix, pin);
  tree.note = `${label}: ${sourceId} with ${Object.entries(pin).map(([axis, value]) => `${axis} pinned to ${String(value)}`).join(', ')} (pipeline/build_printer_projects.ts). ${matrix.note ?? ''}`.trim();
  const { matrixBuildConfigs, matrixExclusion, reconcileMatrixWithManifest, cellsSelected, configCode, parseConfigCode } = await coreSelection(root);
  const allIds = Object.values(JSON.parse(fs.readFileSync(path.join(sourceProject, 'manifest.json'), 'utf8')) as Record<string, { parts?: { occId?: string }[] }>)
    .flatMap(variant => (variant.parts ?? []).map(part => part.occId).filter((occ): occ is string => !!occ));
  const admitted = (config: Record<string, string>) => Object.keys(pin).every(axis => (pinned(pin, axis) ?? []).includes(config[axis] ?? ''));
  const configs = matrixBuildConfigs(matrix).filter(admitted);
  if (!configs.length) throw new Error(`${id}: no stored configuration of ${sourceId} matches the pin`);
  const shown = new Set<string>();
  for (const config of configs) { const excluded = matrixExclusion(matrix, config).excludedOccurrenceIds; for (const occ of allIds) if (!excluded.has(occ)) shown.add(occ); }
  const dropped = new Set(allIds.filter(occ => !shown.has(occ)));
  const manifestText = fs.readFileSync(path.join(sourceProject, 'manifest.json'), 'utf8');
  const manifest = JSON.parse(manifestText) as Record<string, { parts?: { occId?: string }[] }>;
  let partsBefore = 0, partsAfter = 0;
  for (const variant of Object.values(manifest)) if (variant.parts) {
    partsBefore += variant.parts.length;
    variant.parts = variant.parts.filter(part => !part.occId || !dropped.has(part.occId));
    partsAfter += variant.parts.length;
  }
  const outManifest = JSON.stringify(manifest);
  fs.writeFileSync(path.join(project, 'manifest.json'), outManifest);
  const reconciled = reconcileMatrixWithManifest(tree, manifest);
  const packageTree = reconciled.document as Matrix & { rows: TreeRow[]; note?: string };
  if (reconcileMatrixWithManifest(packageTree, manifest).changed) throw new Error(`${id}: the reconciled tree still does not match its parts list`);
  for (const config of configs) {
    const want = matrixExclusion(matrix, config).excludedOccurrenceIds, got = matrixExclusion(packageTree, config).excludedOccurrenceIds;
    const differ = allIds.filter(occ => shown.has(occ) && want.has(occ) !== got.has(occ));
    if (differ.length) throw new Error(`${id}: the pinned tree shows ${differ.length} parts differently from ${sourceId} at ${JSON.stringify(config)} (first ${differ[0]})`);
  }
  const treeText = JSON.stringify(packageTree);
  fs.writeFileSync(path.join(project, 'decision_matrix.json'), treeText);
  const meshKeyOf = new Map(Object.entries((Object.values(JSON.parse(manifestText) as Record<string, { objects?: Record<string, string> }>)[0]?.objects) ?? {})
    .map(([component, file]) => [component, path.basename(file).replace(/\.[^.]+$/, '')]));
  const keptMeshes = new Set<string>(), droppedMeshes = new Set<string>();
  for (const variant of Object.values(JSON.parse(manifestText) as Record<string, { parts?: { occId?: string; comp?: string }[] }>)) for (const part of variant.parts ?? []) {
    const key = meshKeyOf.get(part.comp ?? '') ?? (part.comp ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
    (part.occId && dropped.has(part.occId) ? droppedMeshes : keptMeshes).add(key);
  }
  const lib = subsetGlb(path.join(sourceProject, 'shared.glb'), name => { const key = name.replace(/--\d+$/, ''); return keptMeshes.has(key) || !droppedMeshes.has(key); });
  fs.writeFileSync(path.join(project, 'shared.glb'), lib.glb);
  const smartFile = path.join(sourceProject, 'smart_objects.json');
  if (fs.existsSync(smartFile)) {
    const kept = new Map(Object.keys(pin).map(axis => [axis, (tree.axes.find(a => a.id === axis)?.values ?? []).map(v => v.code)]));
    const smart = JSON.parse(fs.readFileSync(smartFile, 'utf8')) as { descriptors?: Record<string, { kind?: string; extends?: string; buildCells?: Record<string, Record<string, string>> }> };
    for (const [descriptorId, descriptor] of Object.entries(smart.descriptors ?? {})) {
      if (descriptor.kind !== 'asset') continue;
      const cells = descriptor.buildCells ?? (descriptor.extends ? smart.descriptors?.[descriptor.extends]?.buildCells : undefined);
      if (cells && !configs.some(config => cellsSelected(cells, config))) delete must(smart.descriptors, 'smart.descriptors')[descriptorId];
    }
    for (const descriptor of Object.values(smart.descriptors ?? {})) if (descriptor.buildCells) descriptor.buildCells = pinCells(descriptor.buildCells, kept);
    fs.writeFileSync(path.join(project, 'smart_objects.json'), JSON.stringify(smart));
  }
  for (const name of fs.readdirSync(sourceProject)) {
    if (['decision_matrix.json', 'manifest.json', 'payload.json', 'decision_matrix.changelog.md', 'shared.glb', 'smart_objects.json', 'derived'].includes(name)) continue;
    link(path.join(sourceProject, name), path.join(project, name));
  }
  const derivedDir = path.join(project, 'derived');
  fs.mkdirSync(derivedDir, { recursive: true });
  const members = path.join(sourceProject, 'derived', 'generated_members.glb');
  if (fs.existsSync(members)) fs.copyFileSync(members, path.join(derivedDir, 'generated_members.glb'));
  const artifacts = generateDatasetArtifacts(id, { row: sourceRow, manifestPath: path.join(project, 'manifest.json'), glbPath: path.join(project, 'shared.glb'), outputDir: derivedDir });
  const derivedIssues = validateGenerated(id, { manifestPath: path.join(project, 'manifest.json'), glbPath: path.join(project, 'shared.glb'), artifacts });
  if (derivedIssues.length) throw new Error(`${id}: derived files failed validation: ${derivedIssues.join(', ')}`);
  const paths = newRowPaths(id, `${PRIVATE}/${id}/`), packageRow = { ...paths, seq: id };
  const sequenceFile = projectFile(root, sourceId, sourceRow, 'sequence');
  const sequenceText = fs.readFileSync(sequenceFile, 'utf8');
  const sourceSequence = JSON.parse(sequenceText) as { seq: { stageTimelines?: Record<string, Timeline> }; dataset?: string };
  const descriptors = (fs.existsSync(smartFile) ? (JSON.parse(fs.readFileSync(smartFile, 'utf8')) as { descriptors?: Record<string, { extends?: string; buildCells?: Record<string, Record<string, string>> }> }).descriptors : undefined) ?? {};
  const cellsOf = (id: string) => { const own = descriptors[id]; if (!own) return null; const base = own.extends ? descriptors[own.extends] : undefined; return own.buildCells ?? base?.buildCells ?? null; };
  const droppedTargets = new Set<string>();
  for (const timeline of Object.values(sourceSequence.seq.stageTimelines ?? {})) for (const record of (timeline.smartObjects ?? []) as { kind?: string; id?: string; descriptor?: string }[]) {
    const cells = cellsOf(String(record.descriptor ?? ''));
    if (cells && !configs.some(config => cellsSelected(cells, config))) droppedTargets.add(`${String(record.kind ?? '')}|${String(record.id ?? '')}`);
  }
  const { document } = filterSequence(sourceSequence, dropped, droppedTargets);
  const outSequence = JSON.stringify({ ...document, dataset: id });
  const packageSequence = projectFile(root, id, packageRow, 'sequence');
  fs.mkdirSync(path.dirname(packageSequence), { recursive: true });
  fs.writeFileSync(packageSequence, outSequence);
  for (const kind of ['authored', 'look', 'joins'] as const) {
    const from = projectFile(root, sourceId, sourceRow, kind), to = projectFile(root, id, packageRow, kind);
    if (fs.existsSync(from)) { fs.mkdirSync(path.dirname(to), { recursive: true }); link(from, to); }
  }
  const sourceCopy = readCopyDoc(projectFile(root, sourceId, sourceRow, 'builderCopy'));
  if (sourceCopy) writeJson(projectFile(root, id, packageRow, 'builderCopy'), composeBuilderCopy(packageTree, [sourceCopy]));
  const settingsDoc = JSON.parse(fs.readFileSync(builderFile(root, 'settings'), 'utf8')) as { projectPresentation?: Record<string, { thumbnailConfig?: string }> };
  const sourceCode = settingsDoc.projectPresentation?.[sourceId]?.thumbnailConfig;
  let presentationCode: string | null = null;
  if (typeof sourceCode === 'string') {
    const parsed = parseConfigCode(matrix, sourceCode);
    const wanted = parsed ? { ...parsed, ...Object.fromEntries(Object.keys(pin).map(axis => [axis, (pinned(pin, axis) ?? [])[0] ?? ''])) } : null;
    const order = ((matrix as { codeOrder?: string[] }).codeOrder ?? []);
    const weight = (key: string) => { const i = order.indexOf(key); return i < 0 ? 1 : order.length - i + 1; };
    const score = (config: Record<string, string>) => wanted ? Object.keys(wanted).filter(key => config[key] === (wanted as Record<string, string>)[key]).reduce((sum, key) => sum + weight(key), 0) : 0;
    const chosen = configs.reduce((best, config) => score(config) > score(best) ? config : best, must(configs[0], 'configs[0]'));
    presentationCode = configCode(matrix, chosen);
  }
  const row: Record<string, unknown> = { ...sourceRow, project: id, projectLabel: label, label, seq: id, manifest: paths.manifest, base: paths.base, lib: paths.lib, matrix: paths.matrix, appearances: paths.appearances, derivedDir: paths.derivedDir };
  delete row['form'];
  if (typeof sourceRow['form'] === 'string' && fs.existsSync(path.join(root, sourceRow['form']))) {
    const form = pinForm(JSON.parse(fs.readFileSync(path.join(root, sourceRow['form']), 'utf8')) as FormDoc, pin);
    writeJson(projectFile(root, id, packageRow, 'form'), form);
    row['form'] = projectFileRel(id, packageRow, 'form');
  }
  return { row, presentationCode, report: { id, source: sourceId, parts: [partsBefore, partsAfter], sequenceBytes: [JSON.stringify(JSON.parse(sequenceText)).length, outSequence.length], manifestBytes: [JSON.stringify(JSON.parse(manifestText)).length, outManifest.length], matrixBytes: [JSON.stringify(matrix).length, treeText.length], droppedRows: matrix.rows.length - packageTree.rows.length, droppedSmartObjects: [...droppedTargets], configurations: configs.length, meshes: lib.meshes, meshBytes: lib.bytes } };
}

function link(target: string, at: string): void {
  fs.rmSync(at, { force: true });
  fs.symlinkSync(target, at);
}

const writeJson = (file: string, value: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n'); };

type CopyDocument = { version?: number; _rev?: number; records?: Record<string, unknown> };
const readCopyDoc = (file: string): CopyDocument | null => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as CopyDocument : null;

export function composeBuilderCopy(tree: Matrix, sources: readonly (CopyDocument | null | undefined)[]): { version: number; _rev: number; records: Record<string, unknown> } {
  const allowed = new Set<string>();
  for (const axis of tree.axes) if (!isIncludeField(tree, axis.id)) for (const value of axis.values) allowed.add(`config.option.${axis.id}.${value.code}`);
  const records: Record<string, unknown> = {};
  let rev = 1;
  for (const source of sources) {
    if (!source?.records) continue;
    rev = Math.max(rev, typeof source._rev === 'number' ? source._rev : 1);
    for (const [key, value] of Object.entries(source.records)) if (!key.startsWith('config.option.') || allowed.has(key)) records[key] = value;
  }
  return { version: 1, _rev: rev, records };
}

export function applyFrameCompatibility(tree: Matrix): void {
  const option = (axis: string, code: string) => must(tree.rows.find(row =>
    row.kind === 'option' && row.optAxis === axis && row.optCode === code), `option ${axis}.${code}`);
  const rule = (axis: string, code: string, when: Row['when'], cells: Row['cells']) =>
    Object.assign(option(axis, code), { when, cells });
  const rearInterference: string[] = [];
  const { tiers } = DEFAULT_FRAME_RULES;
  const stockUpright = tiers['2020'].pv;
  for (const [vertical, horizontals] of Object.entries(FRAME_TIER_BY_PROFILE)) {
    const profiles = Object.values(horizontals);
    const row = option('vertical', vertical);
    if (!profiles.some(tier => frameSupportsFullCoverage(tier))) row.cells = { ...row.cells, coverage: { F: 'out' } };
    if (profiles.every(tier => tiers[tier].pv - stockUpright + Math.max(...GASKET_THICKNESSES) < printerRearShiftMm({ rearFit: 0 }))) {
      rearInterference.push(vertical);
    }
  }
  const protrusion = must(tree.axes.find(axis => axis.id === 'protrusion'), 'protrusion field');
  const protrudesAt = (field: 'frontpr' | 'rearpr') => {
    const index = protrusion.codeFields?.indexOf(field) ?? -1;
    if (index < 0) throw new Error(`protrusion field has no ${field} position`);
    return Object.fromEntries(protrusion.values.filter(value => value.codeParts?.[index] === 'FT').map(value => [value.code, 'out']));
  };
  rule('with_panels', 'Y', { with_gantry: ['Y'], vertical: rearInterference }, { protrusion: protrudesAt('rearpr') });
  const flushDoor = { with_gantry: ['Y'], with_doors: ['Y'], door: ['F'] };
  for (const code of Object.keys(protrudesAt('frontpr'))) rule('protrusion', code, { ...flushDoor, drive: ['A'] }, { doorprofile: { '20': 'out' } });
  if (tree.axes.some(axis => axis.id === 'type' && axis.values.some(value => value.code === 'FI'))) {
    rule('with_gantry', 'Y', { type: ['FI'], with_panels: ['Y'], vertical: rearInterference }, { gasket: { N: 'out' } });
    rule('drive', 'A', { ...flushDoor, type: ['FI'] }, { doorprofile: { '20': 'out' } });
  }
}

export function applyMods(tree: Matrix & { tabs?: { id: string; label: string; include?: string }[]; codeOrder: string[] }, mods: readonly PrinterMod[]): void {
  const noFrame = tree.rows.find(row => row.id === 'opt_with_frame_N');
  const partMods = mods.filter(mod => mod.part);
  for (const mod of partMods) {
    const partId = String(mod.part), include = `with_${partId}`, label = mod.label ?? mod.project;
    (tree.tabs ??= []).push({ id: partId, label });
    tree.axes.push({ id: include, label, tab: partId, values: [{ code: 'N', label: 'Not included', default: true }, { code: 'Y', label: 'Included' }] });
    tree.codeOrder.push(include);
  }
  for (const mod of partMods) {
    const partId = String(mod.part), include = `with_${partId}`, label = mod.label ?? mod.project;
    const cells: Record<string, Record<string, 'need' | 'out'>> = {};
    for (const [field, keep] of Object.entries(mod.allows ?? {})) {
      const axis = must(tree.axes.find(a => a.id === field), `${label} allows values of ${field}, which the build does not have`);
      cells[field] = Object.fromEntries(axis.values.filter(v => !keep.includes(v.code)).map(v => [v.code, 'out' as const]));
    }
    for (const excluded of mod.excludes ?? []) {
      const otherInclude = `with_${excluded}`;
      if (tree.axes.some(a => a.id === otherInclude)) cells[otherInclude] = { Y: 'out' };
    }
    tree.rows.push(
      { id: `opt_${include}_N`, name: `${label} - Not included`, section: 'OPT', kind: 'option', optAxis: include, optCode: 'N', cells: {} },
      { id: `opt_${include}_Y`, name: `${label} - Included`, section: 'OPT', kind: 'option', optAxis: include, optCode: 'Y', cells },
    );
    if (noFrame && (mod.requires ?? []).includes('frame')) {
      noFrame.cells = { ...(noFrame.cells ?? {}), [include]: { Y: 'out' } };
    }
    for (const dimension of tree.dimensions ?? []) {
      const bound = mod.bounds?.[dimension.id];
      if (bound) dimension.bounds = [...(dimension.bounds ?? []), { when: { [include]: ['Y'] }, ...bound }];
      if ((mod.sizes ?? []).includes(dimension.id)) {
        const tabs = [...(dimension.tabs ?? (dimension.tab ? [dimension.tab] : []))];
        if (!tabs.includes(partId)) tabs.push(partId);
        dimension.tabs = tabs;
        delete dimension.tab;
      }
    }
  }
}

export async function joinFrame(
  root: string, id: string, record: PrinterRecord, sourceDir: string, source: string, pack: string,
  options: { frameCopy?: string | null | undefined; catalog?: string | null | undefined } = {},
): Promise<{ family: string }> {
  const folder = path.join(root, PRIVATE, id), project = path.join(folder, 'projects', id);
  const frameProject = path.join(sourceDir, 'projects', source);
  type Tree = Matrix & { tabs?: { id: string; label: string }[]; codeOrder: string[]; sections?: { id: string; label?: string }[]; dimensions?: ({ id: string; tab?: string; when?: Record<string, string[]> } & Record<string, unknown>)[]; axes: (Axis & { tab?: string })[]; rows: (Row & { section?: string })[] };
  const frameTree = pinMatrix(JSON.parse(fs.readFileSync(path.join(frameProject, 'decision_matrix.json'), 'utf8')) as Tree, must(record.frame, 'record.frame').pin);
  const tree = JSON.parse(fs.readFileSync(path.join(project, 'decision_matrix.json'), 'utf8')) as Tree;
  const gantryAxes = new Set(tree.axes.map(axis => axis.id));
  const frameOnly = frameTree.axes.filter(axis => axis.id !== 'family' && !gantryAxes.has(axis.id));
  const frameIds = new Set(frameOnly.map(axis => axis.id));
  const gantryPage = must(frameTree.axes.find(axis => axis.id === 'family')?.tab ?? frameTree.tabs?.[0]?.id, 'frameTree family tab');
  for (const axis of tree.axes) axis.tab ??= gantryPage;
  tree.axes.push(...frameOnly);
  const tabLabels = record.frame?.tabLabels ?? {};
  tree.tabs = (frameTree.tabs ?? []).map(tab => tabLabels[tab.id] ? { ...tab, label: must(tabLabels[tab.id], `tab label for ${tab.id}`) } : tab);
  tree.codeOrder = [...tree.codeOrder, ...frameOnly.map(axis => axis.id)];
  const frameDims = new Set((frameTree.dimensions ?? []).map(d => d.id));
  for (const dimension of tree.dimensions ?? []) { if (frameDims.has(dimension.id)) { delete dimension.tab; dimension['tabs'] = ['frame', gantryPage]; } else dimension.tab ??= gantryPage; }
  const haveDims = new Set((tree.dimensions ?? []).map(d => d.id));
  tree.dimensions = [...(tree.dimensions ?? []), ...(frameTree.dimensions ?? []).filter(d => !haveDims.has(d.id)).map(d => {
    const out = { ...d };
    if (out.when?.['family']) { out.when = { ...out.when, type: out.when['family'] }; delete out.when['family']; }
    return out;
  })];
  const added: string[] = [];
  for (const row of frameTree.rows) {
    if (row.kind !== 'option' || !frameIds.has(String(row.optAxis))) continue;
    const cells = { ...(row.cells ?? {}) };
    if (cells['family']) { cells['type'] = must(cells['family'], 'cells["family"]'); delete cells['family']; }
    tree.rows.push({ ...row, cells });
    added.push(String(row.section ?? ''));
  }
  const sections = new Set((tree.sections ?? []).map(section => section.id));
  for (const section of frameTree.sections ?? []) if (!sections.has(section.id) && added.includes(section.id)) (tree.sections ??= []).push(section);
  const includes = [[gantryPage, printerPageLabel(frameTree.tabs, gantryPage, record.gantry?.label ?? gantryPage)] as const,
    ...(Object.keys(PRINTER_PAGE_LABELS) as PrinterPage[]).map(page => [page, printerPageLabel(tree.tabs, page)] as const)];
  for (const [page, label] of includes) {
    const id = `with_${page}`;
    const at = tree.axes.findIndex(axis => axis.tab === page);
    const axis = { id, label, tab: page, values: [{ code: 'Y', default: true }, { code: 'N' }] };
    if (at < 0) tree.axes.push(axis); else tree.axes.splice(at, 0, axis);
    tree.codeOrder.push(id);
    for (const value of axis.values) tree.rows.push({ id: `opt_${id}_${value.code}`, name: `${label} - ${value.code}`, section: 'OPT', kind: 'option', optAxis: id, optCode: value.code, cells: {} });
  }
  const finishCodes = Object.keys(FRAME_FINISH_BY_CODE);
  const finish = { id: FRAME_AXES.finish, label: 'Extrusion finish', tab: 'frame', values: finishCodes.map((code, index) => ({ code, label: must(FRAME_FINISH_LABELS[code], `the ${code} finish label`), ...(index ? {} : { default: true }) })) };
  tree.axes.splice(tree.axes.map(axis => axis.tab).lastIndexOf('frame') + 1, 0, finish);
  tree.codeOrder.push(finish.id);
  for (const value of finish.values) tree.rows.push({ id: `opt_${finish.id}_${value.code}`, name: `${finish.label} - ${value.label}`, section: 'OPT', kind: 'option', optAxis: finish.id, optCode: value.code, cells: {} });
  const noFrame = must(tree.rows.find(row => row.id === 'opt_with_frame_N'), 'tree.rows.find(row => row.id === "opt_with_frame_N")');
  noFrame.cells = { with_panels: { Y: 'out' }, with_doors: { Y: 'out' }, [finish.id]: Object.fromEntries(finishCodes.map(code => [code, 'out'])) };
  applyMods(tree, record.mods ?? []);
  applyFrameCompatibility(tree);
  for (const tab of tree.tabs ?? []) if (tree.axes.some(axis => axis.id === `with_${tab.id}`)) (tab as { include?: string }).include = `with_${tab.id}`;
  tree.note = `${record.label}: the ${must(record.gantry, 'record.gantry').project} package with the frame tree's own questions (pipeline/build_printer_projects.ts joinFrame). ${tree.note ?? ''}`.trim();
  const { validateMatrixDocument } = await import(pathToFileURL(path.join(root, 'core', 'matrix-document.js')).href) as { validateMatrixDocument: (m: unknown) => unknown[] };
  const problems = validateMatrixDocument(tree);
  if (problems.length) throw new Error(`${id}: the joined tree is refused: ${JSON.stringify(problems.slice(0, 3))}`);
  const { reconcileMatrixWithManifest } = await import(pathToFileURL(path.join(root, 'core', 'matrix-seed.js')).href) as { reconcileMatrixWithManifest: (m: unknown, manifest: unknown) => { changed: boolean; document: Tree } };
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'manifest.json'), 'utf8')) as unknown;
  const ordered = reconcileMatrixWithManifest(tree, manifest).document;
  const ids = (list: { id: string }[] | undefined) => (list ?? []).map(item => item.id).sort().join(',');
  if (ids(ordered.rows) !== ids(tree.rows) || ids(ordered.sections) !== ids(tree.sections)) throw new Error(`${id}: reconciliation would drop rows or sections from the joined tree`);
  if (reconcileMatrixWithManifest(ordered, manifest).changed) throw new Error(`${id}: the joined tree does not reconcile with its parts list unchanged, so the Builder would refuse it`);
  fs.writeFileSync(path.join(project, 'decision_matrix.json'), JSON.stringify(ordered));
  const sequenceFile = path.join(folder, '_sequence', `${id}.json`);
  const sequence = JSON.parse(fs.readFileSync(sequenceFile, 'utf8')) as { seq: { groups?: { id: string }[] } };
  const frameSequence = JSON.parse(fs.readFileSync(path.join(sourceDir, '_sequence', `${source}.json`), 'utf8')) as { seq: { groups?: { id: string }[] } };
  const have = new Set((sequence.seq.groups ?? []).map(group => group.id));
  sequence.seq.groups = [...(sequence.seq.groups ?? []), ...(frameSequence.seq.groups ?? []).filter(group => !have.has(group.id))];
  fs.writeFileSync(sequenceFile, JSON.stringify(sequence));
  const bindings = (file: string) => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) as { version?: number; sourceMaterials?: Record<string, string>; bindings?: Record<string, string> } : {};
  const a = bindings(path.join(project, 'material_bindings.json')), b = bindings(path.join(frameProject, 'material_bindings.json'));
  fs.rmSync(path.join(project, 'material_bindings.json'), { force: true });
  writeJson(path.join(project, 'material_bindings.json'), { version: a.version ?? b.version ?? 1, sourceMaterials: { ...(b.sourceMaterials ?? {}), ...(a.sourceMaterials ?? {}) }, bindings: { ...(b.bindings ?? {}), ...(a.bindings ?? {}) } });
  const copyFile = path.join(folder, '_builder_copy', `${id}.json`);
  const sharedFrameCopy = options.frameCopy ? readCopyDoc(options.frameCopy) : null;
  const frameCopy = readCopyDoc(path.join(sourceDir, '_builder_copy', `${source}.json`));
  const existingCopy = readCopyDoc(copyFile);
  if (sharedFrameCopy || frameCopy || existingCopy) writeJson(copyFile, composeBuilderCopy(ordered, [sharedFrameCopy, frameCopy, existingCopy]));
  if (options.catalog && fs.existsSync(options.catalog)) fs.copyFileSync(options.catalog, path.join(project, 'frame_catalog.json'));
  link(pack, path.join(project, 'hardware.glb'));
  const family = pinned(must(record.frame, 'record.frame').pin, 'family')?.[0] ?? '';
  return { family };
}

export function frameModTree<T extends Matrix & { tabs?: { id: string; label: string }[]; codeOrder?: string[]; axes: (Axis & { tab?: string; label?: string })[]; dimensions?: ({ id: string; tab?: string } & Record<string, unknown>)[] }>(matrix: T, pin: Pin, baseLabel: string): T {
  const tree = pinMatrix(matrix, pin);
  const gantryPage = tree.axes.find(axis => axis.id === 'family')?.tab;
  const gantryAxes = new Set(tree.axes.filter(axis => axis.tab === gantryPage && axis.id !== 'family').map(axis => axis.id));
  tree.axes = tree.axes.filter(axis => !gantryAxes.has(axis.id));
  for (const axis of tree.axes) if (axis.id === 'family') { axis.tab = 'frame'; axis.label = 'Base'; for (const value of axis.values) value.label = baseLabel; }
  if (tree.tabs) tree.tabs = tree.tabs.filter(tab => tab.id !== gantryPage);
  if (tree.codeOrder) tree.codeOrder = tree.codeOrder.filter(id => !gantryAxes.has(id));
  for (const dimension of tree.dimensions ?? []) if (dimension.tab === gantryPage) dimension.tab = 'frame';
  tree.rows = tree.rows.filter(row => !(row.kind === 'option' && gantryAxes.has(String(row.optAxis))));
  for (const row of tree.rows) for (const axisId of Object.keys(row.cells ?? {})) if (gantryAxes.has(axisId)) delete must(row.cells, 'row.cells')[axisId];
  return tree;
}

export interface BasePart { id: string; label: string; note: string; fields: string[]; requires: string[]; perPrinter?: boolean; guide?: boolean; project?: string; pin?: Pin; excludes?: string[]; context?: Record<string, string[]> }
export interface BasesIndex { format: 'monolith-bases-v1'; bases: Record<string, { label: string; printer: string; parts: BasePart[] }> }

function resolveFrameCopy(root: string, explicit?: string, printersFile?: string): string | null {
  if (explicit) return path.resolve(root, explicit);
  if (!printersFile) return null;
  const full = path.resolve(root, printersFile);
  const raw = JSON.parse(fs.readFileSync(full, 'utf8')) as Record<string, unknown>;
  const target = raw['format'] === 'builder-site-v1' && typeof raw['printers'] === 'string' && raw['printers'].trim()
    ? path.resolve(path.dirname(full), raw['printers'])
    : full;
  const beside = path.join(path.dirname(target), 'frame-copy.json');
  return fs.existsSync(beside) ? beside : null;
}

function resolveFrameCatalog(root: string, explicit?: string): string | null {
  if (explicit) return path.resolve(root, explicit);
  const standard = standardComponentsRoot();
  if (!standard) return null;
  const file = path.join(standard, 'frame_catalog.json');
  return fs.existsSync(file) ? file : null;
}

export async function buildPrinterProjects(options: { root?: string | undefined; source: string; printers?: string | undefined; pack?: string | undefined; frameCopy?: string | undefined; catalog?: string | undefined; stalePrefix?: string | undefined }): Promise<string[]> {
  const root = options.root ?? ROOT, source = options.source, stalePrefix = options.stalePrefix;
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
  const registry = fs.existsSync(registryFile) ? JSON.parse(fs.readFileSync(registryFile, 'utf8')) as { schemaVersion: number; datasets: Record<string, Record<string, unknown>> } : { schemaVersion: 3, datasets: {} };
  for (const [rowId, row] of Object.entries(registry.datasets)) if (rowId === source || (row as { printer?: unknown }).printer) delete registry.datasets[rowId];
  for (const name of fs.existsSync(path.join(root, PRIVATE)) ? fs.readdirSync(path.join(root, PRIVATE)) : []) {
    if (Object.keys(printers.printers).some(id => name === id || name.startsWith(`${id}-`)) || (stalePrefix && name.startsWith(stalePrefix))) fs.rmSync(path.join(root, PRIVATE, name), { recursive: true, force: true });
  }
  const written: string[] = [], reports: PackageReport[] = [];
  const packageSources = new Map<string, string>();
  const presentationCodes = new Map<string, string>();
  const settings = JSON.parse(fs.readFileSync(builderFile(root, 'settings'), 'utf8')) as Record<string, Record<string, unknown>>;
  const index: BasesIndex = { format: 'monolith-bases-v1', bases: {} };
  const sourceMatrix = JSON.parse(fs.readFileSync(path.join(sourceProject, 'decision_matrix.json'), 'utf8')) as { tabs?: { id: string; label?: string }[]; axes?: { id: string; tab?: string }[] };
  const sourceTabs = sourceMatrix.tabs;
  const gantryPartId = must(sourceMatrix.axes?.find(axis => axis.id === 'family')?.tab ?? sourceTabs?.[0]?.id, 'frame source family tab');
  for (const [baseId, record] of Object.entries(printers.printers)) {
    const base = record as PrinterRecord & { printer?: string };
    if (base.gantry && base.frame) {
      const { row, report, presentationCode } = await buildPinnedPackage(root, base.gantry.project, baseId, base.label, base.gantry.pin);
      await joinFrame(root, baseId, base, sourceDir, source, pack, { frameCopy, catalog });
      registry.datasets[baseId] = { ...row, generated: 'frame', printer: { id: baseId, label: base.label, role: 'frame', source: base.gantry.project } };
      packageSources.set(baseId, base.gantry.project);
      if (presentationCode) presentationCodes.set(baseId, presentationCode);
      reports.push(report); written.push(baseId);
    }
    const tabLabels = base.frame?.tabLabels ?? {};
    const parts: BasePart[] = [
      { id: gantryPartId, label: base.gantry?.label ?? printerPageLabel(sourceTabs, gantryPartId), note: 'X and Y motion', fields: [`with_${gantryPartId}`], requires: [], perPrinter: true, guide: true },
      { id: 'frame', label: tabLabels['frame'] ?? printerPageLabel(sourceTabs, 'frame'), note: 'Extrusion frame, sized to your build', fields: ['with_frame'], requires: [] },
      { id: 'panels', label: tabLabels['panels'] ?? printerPageLabel(sourceTabs, 'panels'), note: 'Structural side panels', fields: ['with_panels'], requires: ['frame'] },
      { id: 'doors', label: tabLabels['doors'] ?? printerPageLabel(sourceTabs, 'doors'), note: 'External or flush doors', fields: ['with_doors'], requires: ['frame'] },
      ...(base.mods ?? []).filter(mod => mod.part).map(mod => ({
        id: String(mod.part), label: mod.label ?? mod.project, note: mod.note ?? '', fields: [`with_${String(mod.part)}`],
        requires: mod.requires ?? [], project: mod.project, pin: mod.pin,
        ...(mod.excludes?.length ? { excludes: mod.excludes } : {}), ...(mod.context ? { context: mod.context } : {}),
      })),
    ];
    index.bases[baseId] = { label: base.label, printer: base.printer ?? base.label, parts };
  }
  writeJson(registryFile, registry);
  writeJson(path.join(root, PRIVATE, 'printers.report.json'), { packages: reports });
  writeJson(path.join(root, BASES_INDEX), index);
  const local: Record<string, Record<string, unknown>> = {};
  for (const key of ['projectAvailability', 'phaseSurfaces', 'stageReleases', 'withheldSurfacePaths', 'projectPresentation']) {
    local[key] = {};
    for (const [packageId, from] of packageSources) if (settings[key]?.[from] !== undefined) local[key][packageId] = settings[key][from];
  }
  for (const [packageId, code] of presentationCodes) {
    const entry = (must(local['projectPresentation'], 'local["projectPresentation"]')[packageId] ?? {}) as Record<string, unknown>;
    must(local['projectPresentation'], 'local["projectPresentation"]')[packageId] = { ...entry, thumbnailConfig: code };
  }
  writeJson(builderFile(root, 'localSettings'), local);
  return written;
}

type Selection = { matrixBuildConfigs: (m: unknown) => Record<string, string>[]; matrixExclusion: (m: unknown, c: unknown) => { excludedOccurrenceIds: Set<string> }; reconcileMatrixWithManifest: (m: unknown, manifest: unknown) => { changed: boolean; document: unknown }; cellsSelected: (cells: unknown, config: unknown) => boolean; configCode: (m: unknown, c: unknown) => string; parseConfigCode: (m: unknown, code: unknown) => Record<string, string> | null };
async function coreSelection(root: string): Promise<Selection> {
  const lanes = await import(pathToFileURL(path.join(root, 'core', 'build-lanes.js')).href) as Record<string, unknown>;
  const selection = await import(pathToFileURL(path.join(root, 'core', 'matrix-selection-domain.js')).href) as Record<string, unknown>;
  const seed = await import(pathToFileURL(path.join(root, 'core', 'matrix-seed.js')).href) as Record<string, unknown>;
  return { matrixBuildConfigs: lanes['matrixBuildConfigs'] as Selection['matrixBuildConfigs'], matrixExclusion: selection['matrixExclusion'] as Selection['matrixExclusion'], reconcileMatrixWithManifest: seed['reconcileMatrixWithManifest'] as Selection['reconcileMatrixWithManifest'], cellsSelected: selection['cellsSelected'] as Selection['cellsSelected'], configCode: lanes['configCode'] as Selection['configCode'], parseConfigCode: lanes['parseConfigCode'] as Selection['parseConfigCode'] };
}

async function main(args: string[]): Promise<number> {
  const take = (flag: string): string | undefined => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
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

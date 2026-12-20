import { coupledAxisComponents, matrixAxes, matrixBuildConfigs, type BuildMatrix, type MatrixAxis, type MatrixDimension, type MatrixTab } from './build-lanes.js';
import type { MatrixRow } from './matrix-selection.js';
import { checkArrayItems, checkOptionalStrings, checkRecordEntries, childPath, isRecord, problemAt, requireArray, requireBoolean, requireEnum, requireFiniteNumber, requireRecord, requireString, requireStringArray } from './doc-check.js';

export interface MatrixSection {
  id: string;
  label?: string;
  sourceType?: string;
  sourcePath?: string
}
export interface MatrixDocument extends BuildMatrix {
  version: number;
  _rev?: number;
  axes: MatrixAxis[];
  rows: MatrixRow[];
  sections: MatrixSection[];
  codeOrder?: string[];
  dimensions?: MatrixDimension[];
  tabs?: MatrixTab[];
  places?: MatrixPlace[];
  partGroups?: Record<string, string[]>;
  seats?: MatrixSeat[];
  mount?: MatrixMount;
  source?: string;
  note?: string;
}
export const MATRIX_DOCUMENT_LABEL = 'Decision tree';

export type SeatCoordinate = number | { size: string; times?: number; plus?: number };
export interface SeatPlace { at?: [SeatCoordinate, SeatCoordinate, SeatCoordinate]; rotate?: [number, number, number] }
export interface MatrixSeat extends SeatPlace { id: string; when?: Record<string, string[]> }
export interface MatrixPlace extends MatrixSeat {
  occurrence?: string;
  referenceBounds?: { min: [number, number, number]; max: [number, number, number] };
  stack?: string[];
}
export interface MountAnchor extends SeatPlace { when?: Record<string, string[]> }
export interface MatrixMount extends SeatPlace { seats: string[]; stack: string[]; anchors?: MountAnchor[] }

const MATRIX_CELL_MARKS = ['need', 'out'] as const;
const SLUG_ID_RE = /^[a-z][a-z0-9_]*$/;
const SLUG_ID_MSG = 'must be lower-case letters, digits and underscores starting with a letter: ';
type AxisCodes = Map<string, Set<string>>;

function validateTabRef(value: unknown, path: string, tabs: Set<string>): string[] {
  if (value === undefined) return [];
  const problems = requireString(value, path, { nonEmpty: true });
  return problems.length ? problems : tabs.has(value as string) ? [] : [problemAt(path, 'names a tab the tree does not declare: ' + JSON.stringify(value))];
}

function validateWhen(when: unknown, path: string, codesByAxis: AxisCodes): string[] {
  if (when === undefined) return [];
  return checkRecordEntries(when, path, (listed, axisPath, axisId) => {
    const codes = codesByAxis.get(axisId);
    if (!codes) return [problemAt(axisPath, 'names a field the tree does not have')];
    const listShape = requireStringArray(listed, axisPath, { nonEmpty: true });
    if (listShape.length) return listShape;
    const list = listed as string[];
    const out: string[] = list.length ? [] : [problemAt(axisPath, 'must list at least one value')];
    list.forEach((code, i) => {
      if (!codes.has(code)) out.push(problemAt(childPath(axisPath, i), 'names a value ' + JSON.stringify(axisId) + ' does not offer: ' + JSON.stringify(code)));
    });
    return out;
  });
}

function validateAxis(axis: unknown, path: string, tabs: Set<string>): string[] {
  const problems = requireRecord(axis, path);
  if (problems.length) return problems;
  const record = axis as Record<string, unknown>;
  problems.push(...requireString(record.id, childPath(path, 'id'), { nonEmpty: true }), ...validateTabRef(record.tab, childPath(path, 'tab'), tabs));
  if (record.label !== undefined) problems.push(...requireString(record.label, childPath(path, 'label')));
  if (record.codeFields !== undefined) problems.push(...requireStringArray(record.codeFields, childPath(path, 'codeFields'), { nonEmpty: true }));
  if (record.fromDimensions !== undefined) problems.push(...requireStringArray(record.fromDimensions, childPath(path, 'fromDimensions'), { nonEmpty: true }));
  if (record.labelsWhen !== undefined) problems.push(...requireRecord(record.labelsWhen, childPath(path, 'labelsWhen')));
  const valuesPath = childPath(path, 'values');
  const valueProblems = requireArray(record.values, valuesPath);
  if (valueProblems.length) return problems.concat(valueProblems);
  const values = record.values as unknown[];
  const seen = new Set<string>();
  const sizeCount = Array.isArray(record.fromDimensions) ? record.fromDimensions.length : 0;
  if (!values.length) problems.push(problemAt(valuesPath, 'a field with no values can never be answered'));
  values.forEach((value, index) => {
    const valuePath = childPath(valuesPath, index);
    const shape = requireRecord(value, valuePath);
    if (shape.length) {
      problems.push(...shape);
      return;
    }
    const entry = value as Record<string, unknown>;
    const codePath = childPath(valuePath, 'code');
    problems.push(...requireString(entry.code, codePath, { nonEmpty: true }));
    if (typeof entry.code === 'string') {
      if (seen.has(entry.code)) problems.push(problemAt(codePath, 'duplicate value code ' + JSON.stringify(entry.code)));
      seen.add(entry.code);
      if (sizeCount) {
        const parts = entry.code.split('X');
        if (parts.length !== sizeCount || parts.some(p => !/^-?\d+(?:\.\d+)?$/.test(p)))
          problems.push(problemAt(codePath, 'size-keyed code must be ' + sizeCount + ' numbers joined by uppercase X: ' + JSON.stringify(entry.code)));
      }
    }
    if (entry.label !== undefined) problems.push(...requireString(entry.label, childPath(valuePath, 'label')));
    if (entry.default !== undefined) problems.push(...requireBoolean(entry.default, childPath(valuePath, 'default')));
    if (entry.codeParts !== undefined) problems.push(...requireStringArray(entry.codeParts, childPath(valuePath, 'codeParts')));
  });
  return problems;
}

function validatePlace(record: Record<string, unknown>, path: string, sizes: Set<unknown>): string[] {
  const problems: string[] = [];
  const triple = (field: 'at' | 'rotate', check: (value: unknown, at: string) => string[]) => {
    const value = record[field], at = childPath(path, field);
    if (value === undefined) return;
    if (!Array.isArray(value) || value.length !== 3) {
      problems.push(problemAt(at, 'must list x, y and z'));
      return;
    }
    value.forEach((entry, index) => problems.push(...check(entry, childPath(at, index))));
  };
  triple('at', (value, at) => {
    if (!isRecord(value)) return requireFiniteNumber(value, at);
    const found = sizes.has(value.size) ? [] : [problemAt(childPath(at, 'size'), 'names no size the tree declares: ' + JSON.stringify(value.size))];
    for (const field of ['times', 'plus'] as const) if (value[field] !== undefined) found.push(...requireFiniteNumber(value[field], childPath(at, field)));
    return found;
  });
  triple('rotate', requireFiniteNumber);
  return problems;
}

function validateSeats(doc: Record<string, unknown>, codesByAxis: AxisCodes, sound: boolean): string[] {
  const sizes = new Set((Array.isArray(doc.dimensions) ? doc.dimensions : []).map(d => isRecord(d) ? d.id : null));
  const problems: string[] = [];
  if (doc.seats !== undefined) problems.push(...checkArrayItems(doc.seats, 'seats', (seat, path) => {
    const shape = requireRecord(seat, path);
    if (shape.length) return shape;
    const record = seat as Record<string, unknown>;
    return [...requireString(record.id, childPath(path, 'id'), { nonEmpty: true }), ...validatePlace(record, path, sizes), ...validateWhen(record.when, childPath(path, 'when'), codesByAxis)];
  }));
  if (doc.mount === undefined) return problems;
  const shape = requireRecord(doc.mount, 'mount');
  if (shape.length) return [...problems, ...shape];
  const record = doc.mount as Record<string, unknown>;
  for (const field of ['seats', 'stack'] as const) {
    const at = childPath('mount', field), list = record[field];
    problems.push(...requireStringArray(list, at, { nonEmpty: true }));
    if (Array.isArray(list) && !list.length) problems.push(problemAt(at, 'must list at least one'));
  }
  const seats = record.seats;
  if (Array.isArray(seats)) seats.forEach((seat, index) => {
    if (seats.indexOf(seat) < index) problems.push(problemAt(childPath(childPath('mount', 'seats'), index), 'repeats seat ' + JSON.stringify(seat)));
  });
  problems.push(...validatePlace(record, 'mount', sizes));
  return record.anchors === undefined ? problems : [...problems, ...validateAnchors(doc, record, sizes, codesByAxis, sound && !problems.length)];
}

function validateAnchors(doc: Record<string, unknown>, mount: Record<string, unknown>, sizes: Set<unknown>, codesByAxis: AxisCodes, sound: boolean): string[] {
  const at = childPath('mount', 'anchors'), problems = checkArrayItems(mount.anchors, at, (anchor, path) => {
    const shape = requireRecord(anchor, path);
    if (shape.length) return shape;
    const record = anchor as Record<string, unknown>;
    return [...validatePlace(record, path, sizes), ...validateWhen(record.when, childPath(path, 'when'), codesByAxis)];
  });
  if (Array.isArray(mount.anchors) && !mount.anchors.length) problems.push(problemAt(at, 'must list at least one'));
  if (mount.at !== undefined || mount.rotate !== undefined) problems.push(problemAt(at, 'replaces at and rotate: give one or the other'));
  if (problems.length || !sound) return problems;
  const matrix = doc as unknown as BuildMatrix, anchored = mount as unknown as MatrixMount;
  const named = new Set((anchored.anchors ?? []).flatMap(anchor => Object.keys(anchor.when ?? {})));
  const reach = new Set((coupledAxisComponents(matrix) ?? [matrixAxes(matrix)]).filter(group => group.some(axis => named.has(axis.id))).flat().map(axis => axis.id));
  const rows = (matrix.rows ?? []).filter(row => row.kind === 'option' && reach.has(String(row.optAxis)));
  const uncovered = matrixBuildConfigs({ axes: matrixAxes(matrix).filter(axis => reach.has(axis.id)), rows }).find(config => !mountAnchor(anchored, config));
  return uncovered ? [problemAt(at, 'no anchor matches ' + Object.entries(uncovered).filter(([field]) => named.has(field)).map(([field, code]) => field + ' ' + code).join(', '))] : [];
}

export function mountAnchor(mount: MatrixMount, config: Readonly<Record<string, unknown>>): SeatPlace | null {
  return mount.anchors ? mount.anchors.find(anchor => Object.entries(anchor.when ?? {}).every(([field, codes]) => codes.includes(String(config[field] ?? '')))) ?? null : mount;
}

function validateReferenceBounds(value: unknown, path: string): string[] {
  const shape = requireRecord(value, path);
  if (shape.length) return shape;
  const record = value as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(record)) {
    if (key !== 'min' && key !== 'max') problems.push(problemAt(childPath(path, key), 'unknown field'));
  }
  for (const field of ['min', 'max'] as const) {
    const arr = record[field], at = childPath(path, field);
    if (!Array.isArray(arr) || arr.length !== 3) problems.push(problemAt(at, 'must list x, y and z'));
    else arr.forEach((entry, index) => problems.push(...requireFiniteNumber(entry, childPath(at, index))));
  }
  if (!problems.length) {
    const min = record.min as [number, number, number], max = record.max as [number, number, number];
    for (let i = 0; i < 3; i++) if ((min[i] as number) > (max[i] as number)) problems.push(problemAt(path, `min[${i}] must not exceed max[${i}]`));
  }
  return problems;
}

function validatePlacesAndGroups(doc: Record<string, unknown>, codesByAxis: AxisCodes): string[] {
  const sizes = new Set((Array.isArray(doc.dimensions) ? doc.dimensions : []).map(d => isRecord(d) ? d.id : null));
  const problems: string[] = [];
  if (doc.places !== undefined) problems.push(...checkArrayItems(doc.places, 'places', (place, path) => {
    const shape = requireRecord(place, path);
    if (shape.length) return shape;
    const record = place as Record<string, unknown>;
    const out = [
      ...requireString(record.id, childPath(path, 'id'), { nonEmpty: true }),
      ...validatePlace(record, path, sizes),
      ...validateWhen(record.when, childPath(path, 'when'), codesByAxis),
    ];
    if (record.occurrence !== undefined) out.push(...requireString(record.occurrence, childPath(path, 'occurrence'), { nonEmpty: true }));
    if (record.referenceBounds !== undefined) out.push(...validateReferenceBounds(record.referenceBounds, childPath(path, 'referenceBounds')));
    if (record.stack !== undefined) {
      out.push(...requireStringArray(record.stack, childPath(path, 'stack'), { nonEmpty: true }));
      if (Array.isArray(record.stack) && !record.stack.length) out.push(problemAt(childPath(path, 'stack'), 'must list at least one'));
    }
    if (record.at === undefined && record.occurrence === undefined && record.referenceBounds === undefined) {
      out.push(problemAt(path, 'must specify at, occurrence, or referenceBounds'));
    }
    return out;
  }));
  if (doc.partGroups !== undefined) {
    problems.push(...checkRecordEntries(doc.partGroups, 'partGroups', (items, groupPath, name) => {
      const out: string[] = [];
      if (!name.trim()) out.push(problemAt(groupPath, 'group name must be non-empty'));
      const shape = requireStringArray(items, groupPath, { nonEmpty: true });
      if (shape.length) return [...out, ...shape];
      const list = items as string[];
      if (!list.length) out.push(problemAt(groupPath, 'must list at least one occurrence'));
      if (new Set(list).size !== list.length) out.push(problemAt(groupPath, 'must not repeat occurrence ids'));
      return out;
    }));
  }
  return problems;
}

export function resolveMatrixPlace(
  matrix: Pick<MatrixDocument, 'places' | 'seats'> | null | undefined,
  id: string,
  config: Readonly<Record<string, unknown>> = {},
): MatrixPlace | null {
  const matches = (item: MatrixSeat): boolean =>
    item.id === id && Object.entries(item.when ?? {}).every(([field, codes]) => codes.includes(String(config[field] ?? '')));
  return (matrix?.places ?? []).find(matches) ?? (matrix?.seats ?? []).find(matches) ?? null;
}

function validateDimension(dimension: unknown, path: string, taken: Set<string>, codesByAxis: AxisCodes, tabs: Set<string>): string[] {
  const problems = requireRecord(dimension, path);
  if (problems.length) return problems;
  const record = dimension as Record<string, unknown>, idPath = childPath(path, 'id');
  problems.push(...validateTabRef(record.tab, childPath(path, 'tab'), tabs), ...requireString(record.id, idPath, { nonEmpty: true }), ...checkOptionalStrings(record, path, ['label', 'unit']));
  if (record.tabs !== undefined) {
    const listPath = childPath(path, 'tabs');
    problems.push(...checkArrayItems(record.tabs, listPath, (tab, tabPath) => validateTabRef(tab, tabPath, tabs)));
    if (record.tab !== undefined) problems.push(problemAt(listPath, 'names its pages in `tabs` or one page in `tab`, not both'));
  }
  if (typeof record.id === 'string' && record.id) {
    if (!SLUG_ID_RE.test(record.id)) problems.push(problemAt(idPath, SLUG_ID_MSG + JSON.stringify(record.id)));
    if (taken.has(record.id)) problems.push(problemAt(idPath, 'names a field or build-code position the tree already has: ' + JSON.stringify(record.id)));
  }
  if (record.surface !== undefined) problems.push(...requireString(record.surface, childPath(path, 'surface'), { nonEmpty: true }));
  const [min, max, step, fallback] = (['min', 'max', 'step', 'default'] as const).map(field => {
    const found = requireFiniteNumber(record[field], childPath(path, field));
    problems.push(...found);
    return found.length ? null : record[field] as number;
  });
  if (min != null && max != null && !(min < max)) problems.push(problemAt(childPath(path, 'min'), 'must be below max'));
  if (step != null && !(step > 0)) problems.push(problemAt(childPath(path, 'step'), 'must be above zero'));
  if (fallback != null && min != null && max != null && (fallback < min || fallback > max)) problems.push(problemAt(childPath(path, 'default'), 'must be between min and max'));
  if (record.snap !== undefined && typeof record.snap !== 'boolean') problems.push(problemAt(childPath(path, 'snap'), 'must be true or false'));
  problems.push(...validateWhen(record.when, childPath(path, 'when'), codesByAxis));
  if (record.bounds !== undefined) {
    problems.push(...checkArrayItems(record.bounds, childPath(path, 'bounds'), (entry, entryPath) => {
      const entryShape = requireRecord(entry, entryPath);
      if (entryShape.length) return entryShape;
      const rule = entry as Record<string, unknown>, out: string[] = [];
      if (!isRecord(rule.when) || !Object.keys(rule.when).length) out.push(problemAt(childPath(entryPath, 'when'), 'must name at least one field condition'));
      else out.push(...validateWhen(rule.when, childPath(entryPath, 'when'), codesByAxis));
      const readBound = (field: 'min' | 'max', base: number | null | undefined) => {
        if (rule[field] === undefined) return base;
        const errs = requireFiniteNumber(rule[field], childPath(entryPath, field));
        out.push(...errs);
        return errs.length ? null : rule[field] as number;
      };
      const rMin = readBound('min', min), rMax = readBound('max', max);
      if (rule.step !== undefined) {
        const stepProblems = requireFiniteNumber(rule.step, childPath(entryPath, 'step'));
        out.push(...stepProblems);
        if (!stepProblems.length && !((rule.step as number) > 0)) out.push(problemAt(childPath(entryPath, 'step'), 'must be above zero'));
      }
      if (rule.snap !== undefined && typeof rule.snap !== 'boolean') out.push(problemAt(childPath(entryPath, 'snap'), 'must be true or false'));
      if (min != null && rMin != null && rMin < min) out.push(problemAt(childPath(entryPath, 'min'), 'must be within the dimension min'));
      if (max != null && rMax != null && rMax > max) out.push(problemAt(childPath(entryPath, 'max'), 'must be within the dimension max'));
      if (rMin != null && rMax != null && rMin > rMax) out.push(problemAt(childPath(entryPath, 'min'), 'must not exceed max'));
      return out;
    }));
  }
  return problems;
}

function validateRow(row: unknown, path: string, codesByAxis: AxisCodes, sections: Set<string>): string[] {
  const problems = requireRecord(row, path);
  if (problems.length) return problems;
  const record = row as Record<string, unknown>;
  problems.push(...requireString(record.id, childPath(path, 'id'), { nonEmpty: true }),
    ...checkOptionalStrings(record, path, ['name', 'kind', 'source', 'vkey', 'sourcePath', 'section', 'optAxis', 'optCode', 'sourceType', 'supersededBySourcePath']));
  if (typeof record.section === 'string' && record.section && !sections.has(record.section))
    problems.push(problemAt(childPath(path, 'section'), 'names a section the tree does not declare: ' + JSON.stringify(record.section)));
  if (typeof record.optAxis === 'string' && record.optAxis) {
    const codes = codesByAxis.get(record.optAxis);
    if (!codes) problems.push(problemAt(childPath(path, 'optAxis'), 'names a field the tree does not have: ' + JSON.stringify(record.optAxis)));
    else if (typeof record.optCode === 'string' && record.optCode && !codes.has(record.optCode))
      problems.push(problemAt(childPath(path, 'optCode'), 'names a value ' + JSON.stringify(record.optAxis) + ' does not offer: ' + JSON.stringify(record.optCode)));
  }
  if (record.when !== undefined) {
    if (record.kind !== 'option') problems.push(problemAt(childPath(path, 'when'), 'only option rows can have conditional exclusions'));
    problems.push(...validateWhen(record.when, childPath(path, 'when'), codesByAxis));
  }
  if (record.occurrences !== undefined) problems.push(...requireStringArray(record.occurrences, childPath(path, 'occurrences'), { nonEmpty: true }));
  if (record.smartObjects !== undefined) problems.push(...requireStringArray(record.smartObjects, childPath(path, 'smartObjects'), { nonEmpty: true }));
  if (record.files !== undefined) problems.push(...checkArrayItems(record.files, childPath(path, 'files'), (file, filePath) => {
    const shape = requireRecord(file, filePath);
    if (shape.length) return shape;
    const entry = file as Record<string, unknown>;
    return [...requireString(entry.url, childPath(filePath, 'url'), { nonEmpty: true }), ...checkOptionalStrings(entry, filePath, ['label'])];
  }));
  if (record.cells !== undefined) problems.push(...checkRecordEntries(record.cells, childPath(path, 'cells'), (marks, axisPath, axisId) => {
    const codes = codesByAxis.get(axisId);
    if (!codes) return [problemAt(axisPath, 'marks a field the tree does not have')];
    return checkRecordEntries(marks, axisPath, (mark, markPath, code) =>
      [...(codes.has(code) ? [] : [problemAt(markPath, 'marks a value ' + JSON.stringify(axisId) + ' does not offer')]), ...requireEnum(mark, markPath, MATRIX_CELL_MARKS)]);
  }));
  return problems;
}

export function validateMatrixDocument(doc: unknown): string[] {
  if (!isRecord(doc)) return [problemAt('', 'decision tree must be an object')];
  const problems: string[] = [...requireFiniteNumber(doc.version, 'version')];
  if ('_rev' in doc && (!Number.isSafeInteger(doc._rev) || Number(doc._rev) < 0)) problems.push(problemAt('_rev', 'must be a non-negative integer'));

  const tabIds = new Set<string>();
  if (doc.tabs !== undefined) problems.push(...checkArrayItems(doc.tabs, 'tabs', (tab, path) => {
    const shape = requireRecord(tab, path);
    if (shape.length) return shape;
    const record = tab as Record<string, unknown>;
    const idPath = childPath(path, 'id');
    const out = requireString(record.id, idPath, { nonEmpty: true });
    if (typeof record.id === 'string' && record.id) {
      if (!SLUG_ID_RE.test(record.id)) out.push(problemAt(idPath, SLUG_ID_MSG + JSON.stringify(record.id)));
      else if (tabIds.has(record.id)) out.push(problemAt(idPath, 'duplicate tab id ' + JSON.stringify(record.id)));
      else tabIds.add(record.id);
    }
    if (record.guide !== undefined && record.guide !== true) out.push(problemAt(childPath(path, 'guide'), 'is true or left out'));
    return [...out, ...requireString(record.label, childPath(path, 'label'), { nonEmpty: true })];
  }));
  if (Array.isArray(doc.tabs) && doc.tabs.filter(tab => !!tab && typeof tab === 'object' && (tab as Record<string, unknown>).guide === true).length > 1) {
    problems.push(problemAt('tabs', 'marks more than one tab as the guide tab'));
  }

  const codesByAxis: AxisCodes = new Map(), positions = new Set<string>();
  problems.push(...checkArrayItems(doc.axes, 'axes', (axis, path) => {
    const out = validateAxis(axis, path, tabIds);
    if (!isRecord(axis) || typeof axis.id !== 'string' || !axis.id) return out;
    if (codesByAxis.has(axis.id)) out.push(problemAt(childPath(path, 'id'), 'duplicate field id ' + JSON.stringify(axis.id)));
    const codes = new Set<string>();
    if (Array.isArray(axis.values)) axis.values.forEach(v => {
      if (isRecord(v) && typeof v.code === 'string') codes.add(v.code);
    });
    codesByAxis.set(axis.id, codes);
    positions.add(axis.id);
    if (Array.isArray(axis.codeFields)) axis.codeFields.forEach(f => {
      if (typeof f === 'string' && f) positions.add(f);
    });
    return out;
  }));

  if (doc.dimensions !== undefined) {
    const taken = new Set(positions);
    problems.push(...checkArrayItems(doc.dimensions, 'dimensions', (dim, path) => {
      const out = validateDimension(dim, path, taken, codesByAxis, tabIds);
      if (isRecord(dim) && typeof dim.id === 'string' && dim.id) taken.add(dim.id);
      return out;
    }));
  }
  const declared = new Set((Array.isArray(doc.dimensions) ? doc.dimensions : []).map(d => isRecord(d) ? d.id : null));
  (Array.isArray(doc.axes) ? doc.axes : []).forEach((axis, index) => {
    if (isRecord(axis) && Array.isArray(axis.fromDimensions)) axis.fromDimensions.forEach((id, i) => {
      if (!declared.has(id)) problems.push(problemAt(childPath(childPath(childPath('axes', index), 'fromDimensions'), i), 'names no size the tree declares: ' + JSON.stringify(id)));
    });
  });

  const checkUniqueIds = (items: unknown, field: string, label: string, seen: Set<string>, validate: (item: unknown, path: string) => string[]) =>
    checkArrayItems(items, field, (item, path) => {
      const out = validate(item, path);
      if (isRecord(item) && typeof item.id === 'string' && item.id) {
        if (seen.has(item.id)) out.push(problemAt(childPath(path, 'id'), 'duplicate ' + label + ' id ' + JSON.stringify(item.id)));
        seen.add(item.id);
      }
      return out;
    });
  const sectionIds = new Set<string>(), rowIds = new Set<string>();
  problems.push(
    ...checkUniqueIds(doc.sections, 'sections', 'section', sectionIds, (section, path) => {
      const shape = requireRecord(section, path);
      if (shape.length) return shape;
      const r = section as Record<string, unknown>;
      return [...requireString(r.id, childPath(path, 'id'), { nonEmpty: true }), ...checkOptionalStrings(r, path, ['label', 'sourceType', 'sourcePath'])];
    }),
    ...checkUniqueIds(doc.rows, 'rows', 'row', rowIds, (row, path) => validateRow(row, path, codesByAxis, sectionIds))
  );

  if (doc.codeOrder !== undefined) {
    const orderProblems = requireStringArray(doc.codeOrder, 'codeOrder', { nonEmpty: true });
    problems.push(...orderProblems);
    if (!orderProblems.length) {
      const seen = new Set<string>();
      (doc.codeOrder as string[]).forEach((pos, i) => {
        if (seen.has(pos)) problems.push(problemAt(childPath('codeOrder', i), 'repeats code position ' + JSON.stringify(pos)));
        seen.add(pos);
      });
    }
  }
  return [...problems, ...validateSeats(doc, codesByAxis, !problems.length), ...validatePlacesAndGroups(doc, codesByAxis), ...checkOptionalStrings(doc, '', ['source', 'note'])];
}

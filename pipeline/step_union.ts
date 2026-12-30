import fs from 'node:fs';
import path from 'node:path';
import * as fidelity from './source_fidelity.ts';
import { at, got } from '../server/checked.ts';
import { jsonEquals } from '../server/json_value.ts';
import { InputError } from '../server/errors.ts';
import { dumps, isNumber, numberValue, parse } from '../server/storage_json.ts';

type Dict = Record<string, unknown>;
export const STEP_SOURCES_FILE = 'step_sources.json';
const PLACEMENT_EPS = 1e-9;

const readJson = (target: string): unknown => parse(fs.readFileSync(target, 'utf8'));
const writeJson = (target: string, payload: unknown): void => {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, dumps(payload, { indent: 2, ensureAscii: false }), 'utf8');
};
const samePlacement = (a: unknown, b: unknown): boolean =>
  Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => isNumber(v) && isNumber(b[i]) && Math.abs(numberValue(v) - numberValue(b[i])) <= PLACEMENT_EPS);

interface Intake {
  name: string;
  dir: string;
  occurrences: Dict[];
  objMap: Record<string, string>;
  contract: Dict;
  meta: Dict
}

function readIntake(dir: string): Intake {
  const meta = readJson(path.join(dir, 'export_meta.json')) as Dict;
  return {
    name: String(meta.master ?? path.basename(dir)), dir, meta,
    occurrences: readJson(path.join(dir, 'occurrences.json')) as Dict[],
    objMap: readJson(path.join(dir, 'comp_obj_map.json')) as Record<string, string>,
    contract: readJson(path.join(dir, fidelity.CONTRACT_FILE)) as Dict,
  };
}

export function mergeIntakes(sources: string[], outDir: string): Dict {
  if (sources.length < 2) throw new InputError('a merge needs at least two STEP intakes');
  const intakes = sources.map(readIntake), conflicts: Dict[] = [];
  const occurrences = new Map<string, { row: Dict; from: string }>();
  const contractRows = new Map<string, Dict>();
  const components = new Map<string, { hash: unknown; appearances: unknown; from: Intake }>();
  for (const intake of intakes) {
    const rows = new Map(((intake.contract.occurrences ?? []) as Dict[]).map(r => [String(r.path), r]));
    for (const row of intake.occurrences) {
      const key = String(row.path), seen = occurrences.get(key);
      if (!seen) {
        occurrences.set(key, { row, from: intake.name });
        const src = rows.get(key);
        if (src !== undefined) contractRows.set(key, src);
      } else if (seen.row.comp !== row.comp || !samePlacement(seen.row.m, row.m)) {
        conflicts.push({ path: key, reason: 'one occurrence path with a different component or placement', exports: [seen.from, intake.name] });
      }
    }
    const recorded = (intake.contract.components ?? {}) as Record<string, Dict>;
    for (const [comp, file] of Object.entries(intake.objMap)) {
      const hash = recorded[comp]?.intakeMeshHash, appearances = recorded[comp]?.appearances ?? null, seen = components.get(comp);
      if (!seen) components.set(comp, { hash, appearances, from: intake });
      else if (seen.hash !== hash || seen.from.objMap[comp] !== file) conflicts.push({ component: comp, reason: 'one component name with different geometry', exports: [seen.from.name, intake.name] });
      else if (!jsonEquals(seen.appearances, appearances)) conflicts.push({ component: comp, reason: 'different face appearances', exports: [seen.from.name, intake.name] });
    }
  }
  if (conflicts.length) throw new InputError(`STEP exports disagree (${conflicts.length}): ${JSON.stringify(conflicts.slice(0, 10))}`);

  const sortedComps = [...components.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const keys = [...occurrences.keys()].sort(), firstPath = new Map<string, string>();
  for (const key of keys) {
    const comp = String(got(occurrences, key).row.comp);
    if (!firstPath.has(comp)) firstPath.set(comp, key);
  }
  const merged = fidelity.distinctComponentNames(sortedComps.map(comp => {
    const hash = got(components, comp).hash;
    return { comp, base: comp, tags: [typeof hash === 'string' && hash ? `geo_${hash.slice(0, 12)}` : '', `occ_${fidelity.shortTag(firstPath.get(comp) ?? comp)}`] };
  }));
  const renamed = new Map(sortedComps.map((comp, i) => [comp, at(merged, i)]));
  const nameOf = (comp: unknown): unknown => (typeof comp === 'string' ? renamed.get(comp) ?? comp : comp);

  fs.mkdirSync(path.join(outDir, 'components'), { recursive: true });
  const objMap: Record<string, string> = {};
  const contractComponents: Dict = {};
  const tessellationMm: Dict = {};
  const files = new Set<string>();
  for (const comp of sortedComps) {
    const { from } = got(components, comp);
    const name = got(renamed, comp);
    const file = String(from.objMap[comp]);
    const stem = file.replace(/\.obj$/i, '');
    const target = name === comp ? file : `${fidelity.componentKey(name)}.obj`;
    const targetStem = target.replace(/\.obj$/i, '');
    if (files.has(target.toLowerCase())) throw new InputError(`merged component files collide: ${target}`);
    files.add(target.toLowerCase());
    objMap[name] = target;
    for (const entry of fs.readdirSync(path.join(from.dir, 'components'))) {
      const src = path.join(from.dir, 'components', entry);
      if (entry === `${stem}.mtl`) fs.copyFileSync(src, path.join(outDir, 'components', `${targetStem}.mtl`));
      else if (entry === file && target === file) fs.copyFileSync(src, path.join(outDir, 'components', target));
      else if (entry === file) fs.writeFileSync(path.join(outDir, 'components', target), fs.readFileSync(src, 'utf8').replace(/^mtllib .*$/m, `mtllib ${targetStem}.mtl`), 'utf8');
    }
    contractComponents[name] = ((from.contract.components ?? {}) as Dict)[comp];
    const deflection = ((from.contract.tessellationMm ?? {}) as Dict)[comp];
    if (deflection !== undefined) tessellationMm[name] = deflection;
  }
  for (const { row } of occurrences.values()) row.comp = nameOf(row.comp);
  for (const row of contractRows.values()) if ('comp' in row) row.comp = nameOf(row.comp);

  const inputs: Dict = {};
  for (const intake of intakes) for (const [role, value] of Object.entries((intake.contract.inputs ?? {}) as Dict)) inputs[`${role}:${intake.name}`] = value;
  const contractFile = path.join(outDir, fidelity.CONTRACT_FILE);
  writeJson(path.join(outDir, 'occurrences.json'), keys.map(k => got(occurrences, k).row));
  writeJson(path.join(outDir, 'comp_obj_map.json'), objMap);
  writeJson(path.join(outDir, STEP_SOURCES_FILE), Object.fromEntries(keys.map(k => [k, got(occurrences, k).from])));
  writeJson(path.join(outDir, 'obj_assignment.json'), { schemaVersion: 1, assignments: [], mode: 'step' });
  writeJson(contractFile, { ...at(intakes, 0).contract, inputs, occurrences: keys.map(k => contractRows.get(k)).filter(r => r !== undefined), components: contractComponents, tessellationMm });

  const repeated = intakes.reduce((sum, i) => sum + i.occurrences.length, 0) - occurrences.size;
  const { palette: _p, timing_s: _t, source_c_delta_mm: _d, ...shared } = at(intakes, 0).meta;
  writeJson(path.join(outDir, 'export_meta.json'), {
    ...shared,
    product_materials: Object.fromEntries(Object.entries(Object.assign({}, ...intakes.map(i => i.meta.product_materials ?? {})) as Dict).map(([c, v]) => [String(nameOf(c)), v])),
    unmapped_products: [...new Set(intakes.flatMap(i => ((i.meta.unmapped_products ?? []) as string[]).map(c => String(nameOf(c)))))].sort(),
    master: intakes.map(i => i.name).join(' + '),
    doc: intakes.map(i => String(i.meta.doc ?? i.name)).join(' + '),
    occurrences: occurrences.size, unique_components: components.size,
    triangles: intakes.reduce((sum, i) => sum + (isNumber(i.meta.triangles) ? numberValue(i.meta.triangles) : 0), 0),
    merged_exports: intakes.map(i => ({ master: i.name, occurrences: i.occurrences.length, palette: i.meta.palette ?? null, timing_s: i.meta.timing_s ?? null })),
    source_contract_sha256: fidelity.sha256(contractFile),
  });
  return { exports: intakes.length, occurrences: occurrences.size, repeated, components: components.size };
}

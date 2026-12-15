import * as THREE from 'three';
import { MATRIX_STATE } from '../../state-matrix.js';
import { cellsSelected } from '../../matrix-selection-domain.js';
import type { MatrixConfig } from '../../matrix-selection.js';
import { printerGantrySelection } from '../../printer-config.js';
import { GT2_PROFILE } from '../../belt-driver/xy_belt_data.js';
import { resolveZBeltClampSeat } from '../../belt-driver/index.js';
import { ZBeltModel } from '../../belt-driver/z_belt_model.js';
import { gantrySeat, printerBeltMesh, printerXRailHoleSeats } from '../../printer-gantry.js';
import { gantryBeltPathAt, memberPlacement, printerConfigFor, sizingRuleFor, stationDelta } from '../../gantry-sizing.js';
import { FRAME_FINISH_BY_CODE, FRAME_FINISH_GANTRY_ROLES, combinedFrameTier } from '../../frame-config.js';
import { frameProfileFiles, profileFilePath, type SectionProfile } from '../../frame-geometry.js';
import { MEMBERS_FILE, generatedMembersFor, memberDatumMatrix, memberDrawingSources, memberFastenerMatrices, memberProfileIds, parseMemberSpecs, type MemberSpec } from '../../generated-members.js';
import { extrusionSeries, railHoles } from '../../frame-model.js';
import { effectiveMatrixMm } from '../../placement.js';
import { matrixSourceLabel, matrixSourceSegment } from '../../matrix-seed.js';
import { chosenGantrySize, sizingBaselineMm, sizingDocument, validSizingDocument, SIZING_FILE, type SizingDocument, type SizingRule } from '../../configure-sizing.js';
import { FINISH, multiply, sourceId, treeName, type AssemblyInput, type BeltPart, type BuildPart, type ExtrusionPart, type Matrix16, type RailPart, type StepSource } from '../assembler.js';
import { rowMajor, toRowMajorClean } from '../step-structure.js';
export { rowMajor };
import { at, must } from '../../checked.js';
import type { MeshLibrary, MeshLibraryEntry } from '../../meshlib.js';
import { partKey } from '../match.js';
import { configureHidden, fetchRowRecipes, RECIPE_LINK, recipeSources, rowStepLink, settledBuild, subassemblyFileLabel, subassemblyFolderLabel, type CadRecipe, type HiddenPart, type ManifestPart, type MissingSource, type StepAdapter, type StepAdapterOptionsBase, type StepManifest } from '../adapter.js';

export interface StepManifestOptions extends StepAdapterOptionsBase {
  size: { x: number; y: number };
  sizing: SizingDocument;
  members?: readonly MemberSpec[];
  sections: Readonly<Record<string, SectionProfile>>;
  fastenerMesh?: (libraryKey: string) => readonly number[] | null;
  zBelt?: ZBeltSource | null;
  name?: string;
  groups: { frame: string; belts: string };
  seats?: Readonly<Record<string, { matrix: readonly number[] }>> | null;
  recipes?: ReadonlyMap<string, CadRecipe> | undefined;
  frameSeats?: Readonly<Record<string, { matrix: readonly number[] }>> | null | undefined;
}
export interface ZBeltSource {
  overrides: Readonly<Record<string, number>>;
  clampComponents: readonly string[];
  clampToBelt: readonly number[];
  buildCells?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  seats: readonly { station: string; container: string; label?: string; target?: string }[];
}
export const STEP_SEATS_FILE = 'step_seats.json';
export const SIZED_SUBASSEMBLY_GROUPS = Object.freeze({ frame: 'Extrusions', belts: 'Belt path' });
export const RAIL_FASTENER_PARTS: Readonly<Record<string, { comp: string; label: string }>> = Object.freeze({
  'M3x8 SHCS': Object.freeze({ comp: '_M3x8 SHCS', label: 'screw' }),
  'T-nut M3': Object.freeze({ comp: 'M3 2020 drop-in T-nut', label: 'T-nut' })
});
const ROLE_LABELS: Readonly<Record<string, string>> = { 'x-beam': 'X beam', 'x-rail': 'X rail', 'y-rail': 'Y rail', 'gantry-y': 'Y extrusion', 'flying-gantry-y': 'Y extrusion', 'rear': 'Rear extrusion' };
const RECIPE_MATCH_MM = 0.5;
const translation = ([x, y, z]: readonly [number, number, number]): Matrix16 => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];

export const memberName = (role: string, pos: string | undefined, profile: string, lengthMm: number): string =>
  (pos === 'left' ? 'Left ' : pos === 'right' ? 'Right ' : '') + (ROLE_LABELS[role] || role) + ' - ' + profile + ' x ' + lengthMm + ' mm';
export const occurrenceMatrixMm = (part: ManifestPart): number[] => effectiveMatrixMm(part);
export const stationKind = (station: string): string => String(station || '').replace(/_(?:left|right)$/, '');

export function sizedPlacements(rule: SizingRule | null, atMatrix: Matrix16, x: number, y: number, baselineMm: number): number[][] {
  if (!rule || rule.member) return [[...atMatrix]];
  if (rule.hole != null) {
    const now = printerXRailHoleSeats(x);
    const base = printerXRailHoleSeats(baselineMm);
    const hole = Number(rule.hole);
    const out: number[][] = [];
    const seat = now[hole];
    if (seat != null) out.push(multiply(translation([seat - (base[hole] ?? NaN), 0, 0]), atMatrix));
    if (hole === 0) for (const extra of now.slice(base.length)) out.push(multiply(translation([extra - (base[0] ?? NaN), 0, 0]), atMatrix));
    return out;
  }
  return rule.station ? [multiply(translation(stationDelta(rule, x, y)), atMatrix)] : [[...atMatrix]];
}

function manifestGroup(part: ManifestPart): string[] {
  const containers = (Array.isArray(part.rel) && part.rel.length ? part.rel.map(String) : String(part.path || '').split('+')).slice(0, -1);
  return containers.map((name, i) => i === 0 ? matrixSourceLabel(name) : treeName(name)).filter(Boolean);
}

export function sizedSubassembliesStepManifest(o: StepManifestOptions): StepManifest {
  const { x, y } = o.size;
  const build = settledBuild(o.config, o.build);
  const config = build.config as MatrixConfig;
  const matrix = o.matrix !== undefined ? o.matrix : MATRIX_STATE.MAT;
  const winners = new Set(build.rows.map(String));
  const missing: MissingSource[] = [];
  const { hidden, outOfBuild } = o.hidden || configureHidden(config, o.sequence, o.parts.map(p => p.occId), matrix);
  const inBuild = o.parts.filter(p => !outOfBuild.has(p.occId));
  const baseline = o.sizing.baselineMm || 250;
  const name = o.nameOf || ((comp: string) => comp);
  const labels = new Map<string, string>((matrix?.sections || []).map((s: { id: string; label?: string; name?: string }) => [s.id, String(s.label || s.name || '')]));
  const sources: (StepSource & { section?: string })[] = [];
  const fileOfSection = new Map<string, string>();
  const fileOfKind = new Map<string, string>();
  const fileOfPath = new Map<string, string>();
  const seatedSections = new Set<string>();
  const seatedKinds = new Set<string>();
  const claimed = new Set<string>();
  const recipeSections = new Map<string, number>();
  const winning = (matrix?.rows || []).filter(row => row.kind !== 'option' && winners.has(String(row.id || row.name)));
  for (const row of winning) {
    const section = labels.get(String(row.section || '')) || '', link = rowStepLink(row);
    if (link && RECIPE_LINK.test(link) && !/belt/i.test(section)) recipeSections.set(link, (recipeSections.get(link) || 0) + 1);
  }
  for (const row of winning) {
    const section = labels.get(String(row.section || '')) || '';
    const link = rowStepLink(row);
    const url = link ? o.sourceUrl(link) : null;
    if (!link || !url || /belt/i.test(section)) continue;
    const station = o.sizing.containers[section]?.station;
    const source = { url, folder: subassemblyFolderLabel(link), label: subassemblyFileLabel(link) };
    const miss = (reason: string) => missing.push({ what: source.label, file: source.label, reason });
    if (RECIPE_LINK.test(link)) {
      if (station) {
        if (fileOfSection.has(section)) continue;
        fileOfSection.set(section, link);
        seatedSections.add(section);
        seatedKinds.add(stationKind(station));
      }
      const recipe = o.recipes?.get(link);
      if (!recipe) {
        miss('its recipe could not be read');
        continue;
      }
      const seat = (station ? o.seats : o.frameSeats)?.[String(row.id || '')];
      if (!seat) {
        miss('no seat measured for this recipe (' + STEP_SEATS_FILE + ')');
        continue;
      }
      if (station) {
        const now = multiply(translation(stationDelta(must(o.sizing.containers[section], 'the station rule of ' + section), x, y)), seat.matrix);
        sources.push(...recipeSources(recipe, link, o.sourceUrl, (recipeSections.get(link) || 0) > 1 ? section : undefined, inst => [multiply(now, inst.m)], missing));
      } else {
        sources.push(...recipeSources(recipe, link, o.sourceUrl, undefined, inst => {
          const c = Array.isArray(inst.c) && inst.c.length >= 3 ? multiply(seat.matrix, translation([at(inst.c, 0), at(inst.c, 1), at(inst.c, 2)])) : null;
          const key = partKey(inst.name);
          const part = c && inBuild.find(cand => !claimed.has(cand.occId) && partKey(cand.comp) === key && Array.isArray(cand.c) && cand.c.length >= 3
            && Math.hypot(at(cand.c, 0) - at(c, 3), at(cand.c, 1) - at(c, 7), at(cand.c, 2) - at(c, 11)) <= RECIPE_MATCH_MM);
          if (!part) return [];
          claimed.add(part.occId);
          const rule = sizingRuleFor(o.sizing, part.occId, part.path);
          return rule?.member || hidden.has(part.occId) ? [] : sizedPlacements(rule, multiply(seat.matrix, inst.m), x, y, baseline);
        }, missing));
      }
      continue;
    }
    if (!station) {
      if (row.sourcePath) fileOfPath.set(String(row.sourcePath).split('+').map(matrixSourceSegment).join('+'), url);
      if (!sources.some(known => known.url === url)) sources.push(source);
      continue;
    }
    if (fileOfSection.has(section)) continue;
    const readings = sources.filter(known => known.url === url).length, id = readings ? url + '#' + section : url;
    fileOfSection.set(section, id);
    if (!fileOfKind.has(stationKind(station))) fileOfKind.set(stationKind(station), id);
    if (o.seats) {
      const seat = o.seats[String(row.id || '')];
      seatedSections.add(section);
      seatedKinds.add(stationKind(station));
      if (!seat) {
        miss('no seat measured for this file (' + STEP_SEATS_FILE + ')');
        continue;
      }
      const rule = must(o.sizing.containers[section], 'the station rule of ' + section);
      sources.push({ ...source, ...(readings ? { id } : {}), section, seatAt: [...seat.matrix], seats: [multiply(translation(stationDelta(rule, x, y)), seat.matrix)] });
    } else sources.push({ ...source, ...(readings ? { id } : {}), section });
  }
  for (const source of sources) {
    if (source.section && sources.filter(known => known.url === source.url).length > 1) source.place = source.section;
    delete source.section;
  }
  const sourceById = new Map(sources.map(source => [sourceId(source), source])), parts: BuildPart[] = [];
  for (const part of inBuild) {
    if (claimed.has(part.occId)) continue;
    const rule = sizingRuleFor(o.sizing, part.occId, part.path);
    if (rule?.member) continue;
    let atMatrix: number[];
    try { atMatrix = occurrenceMatrixMm(part); } catch { continue; }
    const segments = String(part.path || '').split('+').map(matrixSourceSegment);
    const container = must(segments[0], 'the path head');
    const station = o.sizing.containers[container]?.station;
    if (station && (seatedSections.has(container) || (!fileOfSection.has(container) && seatedKinds.has(stationKind(station))))) continue;
    const file = station ? fileOfSection.get(container) || fileOfKind.get(stationKind(station)) : fileOfPath.get(segments.slice(0, 2).join('+'));
    const source = file ? sourceById.get(file) : undefined;
    const center = Array.isArray(part.c) && part.c.length === 3 && part.c.every((v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)) ? [...part.c] : null;
    parts.push({
key: partKey(part.comp), name: name(part.comp, part.occId), shown: !hidden.has(part.occId), at: atMatrix,
      placements: sizedPlacements(rule, atMatrix, x, y, baseline), group: source ? [source.folder, source.label, ...(source.place ? [source.place] : [])] : manifestGroup(part),
      id: part.occId, ...(file ? { file } : {}), ...(center ? { center } : {})
});
  }

  const specs = new Map<string, MemberSpec>((o.members || []).map(spec => [spec.comp, spec]));
  const family = String(printerConfigFor(config).family || 'FI');
  const extrusions: ExtrusionPart[] = [];
  const rails: RailPart[] = [];
  const drawn = new Set<string>();
  for (const part of o.parts) {
    if (hidden.has(part.occId)) continue;
    const member = sizingRuleFor(o.sizing, part.occId, part.path)?.member;
    if (!member) continue;
    const spec = specs.get(part.comp);
    if (!spec) {
      missing.push({ what: part.comp, reason: 'a generated member with no generator spec' });
      continue;
    }
    const key = [member.family, member.role, member.pos || '', member.variant || ''].join('|');
    if (drawn.has(key)) continue;
    drawn.add(key);
    const placement = memberPlacement(member, x, y, family, combinedFrameTier(config));
    const profile = placement.profile && placement.profile !== '2020' ? frameProfileFiles()[placement.profile] : spec.profile;
    const section = o.sections[profile];
    if (!section) {
      missing.push({ what: spec.comp, reason: 'the ' + profile + ' section is not loaded' });
      continue;
    }
    const matrixOut = toRowMajorClean(placement.matrix);
    const clear = FRAME_FINISH_GANTRY_ROLES.includes(member.role) && FRAME_FINISH_BY_CODE[String(config.finish)] === 'natural';
    const series = extrusionSeries();
    const memberLabel = memberName(member.role, member.pos, clear ? profile.replace(series.black, series.natural) : profile, placement.lengthMm);
    if (spec.kind === 'rail') {
      const holes = spec.holes;
      if (!holes) {
        missing.push({ what: spec.comp, reason: 'a rail with no hole law' });
        continue;
      }
      rails.push({
name: memberLabel, profile: section, lengthMm: placement.lengthMm, matrix: matrixOut, role: member.role, holes: {
zMm: railHoles(placement.lengthMm, holes.pitchMm),
          throughDiaMm: holes.throughDiaMm, counterboreDiaMm: holes.counterboreDiaMm, counterboreDepthMm: holes.counterboreDepthMm, leadInChamferMm: holes.leadInChamferMm
}
});
      const toWorld = placement.matrix.clone().multiply(memberDatumMatrix(spec).invert());
      for (const fastener of spec.fasteners || []) {
        const hardware = RAIL_FASTENER_PARTS[fastener.part];
        if (!hardware) continue;
        const meshPoints = o.fastenerMesh?.(fastener.library);
        if (!meshPoints?.length) {
          missing.push({ what: hardware.comp, reason: 'the ' + fastener.library + ' mesh Configure draws it with is not loaded' });
          continue;
        }
        const seats = memberFastenerMatrices({ ...spec, lengthMm: placement.lengthMm }, fastener.part);
        parts.push({
key: partKey(hardware.comp), name: name(hardware.comp), shown: true,
          placements: seats.map(seat => toRowMajorClean(toWorld.clone().multiply(seat))), meshPoints,
          group: [o.groups.frame, memberLabel.split(' - ')[0] + ' ' + hardware.label + 's']
});
      }
    } else extrusions.push({ name: memberLabel, profile: section, lengthMm: placement.lengthMm, matrix: matrixOut, role: member.role, ...(clear ? { color: FINISH.clearBeam } : {}) });
  }

  const belt = gantryBeltPathAt(o.sizing, config, x, y);
  const thickness = Number(GT2_PROFILE.thicknessMm);
  if (!Number.isFinite(thickness) || thickness <= 0) throw new Error('The XY belt profile has no belt thickness');
  const belts: BeltPart[] = [false, true].map(upper => {
    const mesh = printerBeltMesh(belt.path, upper, belt.selection.width, belt.selection.drive);
    mesh.updateMatrix();
    const matrixOut = toRowMajorClean(mesh.matrix);
    mesh.traverse(node => {
      if (node instanceof THREE.Mesh) {
        const meshNode = node as THREE.Mesh;
        meshNode.geometry.dispose();
        (Array.isArray(meshNode.material) ? meshNode.material : [meshNode.material]).forEach(m => m.dispose());
      }
      if (node instanceof THREE.InstancedMesh) node.dispose();
    });
    return {
name: 'GT2 ' + belt.selection.width + ' mm belt (' + (upper ? 'upper' : 'lower') + ')', primitives: belt.path.primitives,
      pathLengthMm: belt.path.totalLength, widthMm: belt.selection.width, thicknessMm: thickness, offsetMm: [-thickness / 2, thickness / 2], matrix: matrixOut
};
  });

  const hiddenParts: HiddenPart[] = [];
  if (o.zBelt && cellsSelected(o.zBelt.buildCells, config)) {
    const shownSeats = o.zBelt.seats.filter(seat => !seat.target || !hidden.has(seat.target));
    if (shownSeats.length < o.zBelt.seats.length) hiddenParts.push({ what: 'Z belts', count: o.zBelt.seats.length - shownSeats.length });
    belts.push(...zBelts({ ...o.zBelt, seats: shownSeats }, config, o.parts, hidden, x, y, missing));
  }
  const hiddenStations = new Map<string, number>();
  for (const part of o.parts) {
    if (!hidden.has(part.occId)) continue;
    const station = sizingRuleFor(o.sizing, part.occId, part.path)?.station;
    if (station === 'rear_brace' || station === 'z_idler_spacer') hiddenStations.set(station, (hiddenStations.get(station) || 0) + 1);
  }
  hiddenStations.forEach((count, station) => hiddenParts.push({ what: station === 'rear_brace' ? 'Rear brace hardware' : 'Z idler spacers', count }));

  const input: AssemblyInput = { name: (o.name || 'Assembly') + ' ' + x + ' x ' + y, sources, parts, extrusions, rails, belts, groups: o.groups };
  return { input, config, missing, hidden: hiddenParts, size: { x, y } };
}

function zBelts(source: ZBeltSource, config: Record<string, unknown>, parts: readonly ManifestPart[], hidden: Set<string>, x: number, y: number, missing: MissingSource[]): BeltPart[] {
  const api = ZBeltModel.withSpec({ ...source.overrides });
  const frame = api.frame(1);
  const pose = api.pose(frame.travel, 1, 0, frame.threaded, frame.closure);
  const spec = api.spec;
  const components = new Set(source.clampComponents);
  const printer = printerGantrySelection(printerConfigFor(config));
  const out: BeltPart[] = [];
  const widthMm = Number(spec.width) || 9, thicknessMm = Number(spec.thickness) || 1.38;
  for (const seat of source.seats) {
    const row = printer.choices.find(choice => choice.station === seat.station && !choice.corner)?.row;
    const resolved = resolveZBeltClampSeat(parts, {
      idOf: p => p.occId, compOf: p => p.comp, pathOf: p => String(p.path || ''), container: seat.container, components, row,
      clampToBelt: source.clampToBelt, inCurrent: p => !hidden.has(p.occId), matrixOf: effectiveMatrixMm
    });
    if (!resolved) {
      missing.push({ what: 'Z belt (' + seat.station + ')', reason: 'no belt clamp in ' + seat.container });
      continue;
    }
    const [dx, dy, dz] = gantrySeat(seat.station, x, y);
    resolved.matrix.premultiply(new THREE.Matrix4().makeTranslation(dx, dy, dz));
    out.push({
name: 'GT2 9 mm Z belt (' + (seat.label || seat.station.replace('_', ' ')) + ')', primitives: pose.path.primitives, pathLengthMm: pose.path.totalLength,
      widthMm, thicknessMm, offsetMm: [0, thicknessMm], matrix: toRowMajorClean(resolved.matrix)
});
  }
  return out;
}

interface BeltDescriptorJson {
  model?: string;
  extends?: string;
  label?: string;
  buildCells?: Record<string, Record<string, string>>;
  modelOverrides?: Record<string, number>;
  clampSeat?: { components?: string[]; clampToBelt?: number[] };
  placement?: { seat?: { station?: string; container?: string } }
}
interface SmartObjectRecordJson { id?: string; kind?: string; descriptor?: string }
interface SequenceWithSmartObjects {
  stageTimelines?: Record<string, { smartObjects?: SmartObjectRecordJson[] }>;
  objects?: { record?: SmartObjectRecordJson }[]
}

export function zBeltSourceFrom(smartObjects: { descriptors?: Record<string, BeltDescriptorJson> } | null | undefined, sequence?: SequenceWithSmartObjects | null): ZBeltSource | null {
  const descriptors = smartObjects?.descriptors || {}, targets = new Map<string, string>();
  for (const record of [...Object.values(sequence?.stageTimelines || {}).flatMap(t => t?.smartObjects || []), ...(sequence?.objects || []).map(o => o?.record)]) {
    if (record?.descriptor && record.id) targets.set(record.descriptor, String(record.kind || 'belt') + '|' + record.id);
  }
  const seated = Object.entries(descriptors).filter(([, d]) => d.model === 'z-belt' && d.placement?.seat?.station && d.placement.seat.container);
  if (!seated.length) return null;
  const first = must(seated[0], 'the first seated Z belt')[1];
  const base = descriptors[String(first.extends || '')] || first;
  const clamp = base.clampSeat;
  if (!clamp?.components?.length || !Array.isArray(clamp.clampToBelt) || clamp.clampToBelt.length !== 16) return null;
  return {
    overrides: { ...(base.modelOverrides || {}) }, clampComponents: clamp.components, clampToBelt: clamp.clampToBelt,
    ...(base.buildCells ? { buildCells: base.buildCells } : {}),
    seats: seated.map(([id, d]) => {
      const seat = must(d.placement?.seat, 'a Z belt seat');
      const target = targets.get(id);
      const station = must(seat.station, 'a Z belt seat station');
      return { station, container: must(seat.container, 'a Z belt seat container'), label: String(station).replace('_', ' '), ...(target !== undefined ? { target } : {}) };
    })
  };
}

export function libraryFastenerMeshes(library: MeshLibrary): (libraryKey: string) => readonly number[] | null {
  const known = new Map<string, readonly number[] | null>();
  return libraryKey => {
    const hit = known.get(libraryKey);
    if (hit !== undefined) return hit;
    const entries: readonly MeshLibraryEntry[] | undefined = library.get(libraryKey);
    const all: number[] = [];
    for (const entry of entries || []) {
      const pos = entry.geom.getAttribute('position');
      if (pos) for (let i = 0; i < pos.count; i++) all.push(pos.getX(i), pos.getY(i), pos.getZ(i));
    }
    const out = all.length ? all : null;
    known.set(libraryKey, out);
    return out;
  };
}

export const sizedSubassembliesAdapter: StepAdapter = {
  id: 'sized-subassemblies',
  size() { return chosenGantrySize() || { x: sizingBaselineMm(), y: sizingBaselineMm() }; },
  async manifest(context) {
    const size = context.gantrySize || must(this.size(), 'the gantry size');
    const held = context.sizing !== undefined ? context.sizing : sizingDocument();
    const sizing: SizingDocument = held || await context.fetchJson(context.base + SIZING_FILE).then(doc => {
      if (!validSizingDocument(doc)) throw new Error(SIZING_FILE + ' has an invalid shape');
      return doc;
    });
    const heldMembers = generatedMembersFor(context.project);
    const members = heldMembers.length ? heldMembers : parseMemberSpecs(await context.fetchJson(context.base + MEMBERS_FILE).catch(() => []));
    const drawnWith = memberDrawingSources();
    const drawn = drawnWith?.sections || {};
    const sections: Record<string, SectionProfile> = {};
    const baseProfiles = memberProfileIds(members);
    const profiles = combinedFrameTier(context.config) === '2020' ? baseProfiles : [...new Set([...baseProfiles, frameProfileFiles()['2040']])];
    await Promise.all(profiles.map(async id => {
      sections[id] = drawn[id] || await context.fetchJson(profileFilePath(id)) as SectionProfile;
    }));
    const seatsDoc = await context.fetchJson(context.base + STEP_SEATS_FILE) as { seats?: Record<string, { matrix: readonly number[] }>; frames?: Record<string, { matrix: readonly number[] }> } | null;
    if (!seatsDoc || typeof seatsDoc.seats !== 'object' || !seatsDoc.seats) throw new Error(STEP_SEATS_FILE + ' has an invalid shape');
    const build = settledBuild(context.config, context.build);
    const recipes = await fetchRowRecipes(context, build);
    return sizedSubassembliesStepManifest({
      config: context.config, build, hidden: context.hidden, matrix: context.matrix, size, sizing, members, parts: context.parts, sequence: context.sequence,
      seats: seatsDoc.seats, recipes, frameSeats: seatsDoc.frames || null, sourceUrl: context.sourceUrl, nameOf: context.nameOf, sections,
      fastenerMesh: drawnWith ? libraryFastenerMeshes(drawnWith.library) : () => null,
      zBelt: zBeltSourceFrom(context.smartObjects as Parameters<typeof zBeltSourceFrom>[0], context.sequence as Parameters<typeof zBeltSourceFrom>[1]),
      name: context.label, groups: SIZED_SUBASSEMBLY_GROUPS
    });
  }
};

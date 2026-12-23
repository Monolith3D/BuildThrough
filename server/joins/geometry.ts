import { AsyncLocalStorage } from 'node:async_hooks';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFile, errMsg, into, looseFastener, memoWeak, occName as nameOf, realOf, sha256, threadPartners } from './util.ts';
import { deflectionMaxMm, deflectionPattern, type DeflectionFact } from '../part_facts.ts';
import { familyLabel, modelsAt, withNarrationParticipants, type Project, type Seat } from './project.ts';
import { partsText, type GraphModel, type SampleModel } from './resolve.ts';
import { playedOperations } from './guide.ts';
import { beforeLoweredFlexure, checkPhases, displacedOf, ownRotations, presentOf, type Operation, type Phase, type Pose } from './operations.ts';
import { BitBuilder, partsListed, PartSet } from './part_set.ts';
import { IDENTITY, standingBox, transformedBox, type FrameRotation } from './working.ts';
import { boxOf, boxesOverlap, dot, growBoxBy, invertRigid, len, mul, round, roundVec, scale, sub, transformDir, transformPoint, unit, type Box, type Vec3 } from './vec.ts';
import type { Mat } from '../numeric.ts';
import { GeometryUnavailable, createMover, distanceAdvance, distanceBounds, distanceCommon, distanceDepth, distances, ensureMeshes, inLane, invalidateDesign, knownCatalog, laneCount, lanesFor, placementBounds, pointToSource, remainingMs, sessionInfo, solidCatalog, toSource, withGeometry, type BuildGeometry, type Catalog, type GeometryLane, type GeometryMover, type SolidRef } from './engine.ts';
export { closeSession, killSession, sessionInfo } from './engine.ts';
import { benchCrossings, benchFinding, benchUndecided, groundFacesOf, handJoins, turnReach, type Standing } from './ground.ts';
import { physicalAcceptanceEvidence, storePaths } from './store.ts';
import { globMatch, type Acceptance, type ProjectAcceptance } from './model.ts';
import { CHECKER_VERSION } from '../checker_version.ts';
import { BOUND_CAP_MM, BOX_MARGIN_MM, type HingeFrame, type Probe, SUPPORT_MM, type StartAnswer, type StartSpec, type SweepAnswer, type SweepProof, type SweepSpec, TOUCH_MM, ZERO3, ZERO_POSE, contactCandidates, lengthAlong, pairKey, partnerBox, phasePairs, poseBox, startInside, startPairs, startReason, sweepProof, sweepWith, sweptBoxOver, unanswered, unread } from './sweep.ts';
export { CHECKER_VERSION };

export interface StoredAnswer {
  status: 'clear' | 'collision';
  probes: number
  findings: { m: number; p: number; phase: number; at: number; reason?: string }[]
  seat: { m: number; p: number }[];
  deflection: { m: number; p: number }[];
  thread: { m: number; p: number }[];
  contact?: { m: number; p: number }[]
  excusedNames: string[];
  order?: string
}
const MAX_ANSWERS = Number(process.env['JOINS_MAX_ANSWERS'] ?? 40000);
const PRUNE_EVERY = 200;
let answerWrites = 0;
export const answersDir = (dataset: string): string => path.join(path.dirname(storePaths(dataset).cache), `${dataset}.answers`);
const answerFile = (dataset: string, key: string): string => path.join(answersDir(dataset), key.slice(0, 2), `${key}.json`);
export const hasAnswer = (dataset: string, key: string): boolean => {
  const file = answerFile(dataset, key), { answers, present } = scopeNow();
  return answers.has(file) ? answers.get(file) !== null : into(present, file, () => fs.existsSync(file));
};
export const readAnswer = (dataset: string, key: string): StoredAnswer | null => {
  const file = answerFile(dataset, key);
  return into(scopeNow().answers, file, () => {
    try {
      const answer = JSON.parse(fs.readFileSync(file, 'utf8')) as StoredAnswer, now = new Date();
      try { fs.utimesSync(file, now, now); } catch {}
      return answer;
    } catch { return null; }
  });
};
function forgetAnswer(file: string): void {
  const { answers, present } = scopeNow();
  answers.delete(file);
  present.delete(file);
}
export function writeAnswer(dataset: string, key: string, answer: StoredAnswer): void {
  const file = answerFile(dataset, key);
  atomicWriteFile(file, JSON.stringify(answer));
  forgetAnswer(file);
  scopeNow().answers.set(file, answer);
  if (++answerWrites % PRUNE_EVERY === 0) prune(dataset);
}
function eachAnswerFile(dataset: string, visit: (file: string) => void): void {
  const dir = answersDir(dataset);
  try {
    for (const shard of fs.readdirSync(dir)) {
      const sub = path.join(dir, shard);
      for (const name of fs.readdirSync(sub)) if (name.endsWith('.json')) visit(path.join(sub, name));
    }
  } catch {}
}
export function prune(dataset: string, limit = MAX_ANSWERS): number {
  const entries: { file: string; at: number }[] = [];
  eachAnswerFile(dataset, file => { try { entries.push({ file, at: fs.statSync(file).mtimeMs }); } catch {} });
  if (entries.length <= limit) return 0;
  const drop = entries.sort((a, b) => a.at - b.at).slice(0, entries.length - limit);
  for (const { file } of drop) {
    fs.rmSync(file, { force: true });
    forgetAnswer(file);
  }
  return drop.length;
}
export function allAnswers(dataset: string): StoredAnswer[] {
  const out: StoredAnswer[] = [];
  eachAnswerFile(dataset, file => {
    try {
      out.push(JSON.parse(fs.readFileSync(file, 'utf8')) as StoredAnswer);
    } catch {}
  });
  return out;
}
const START_CHECK = 'start-clear-1';
type Json = Record<string, unknown>;
const isSwept = (proof: OpResult['proof']): boolean => proof === 'opencascade' || proof === 'solidcraft';

export interface Finding {
  mover: string;
  moverPart: string;
  blocker: string;
  blockerPart: string;
  phase: string;
  atMm: number;
  reason?: string;
  accepted?: Said
}
export interface OpResult {
  instance: string;
  input: number;
  order: number;
  parts: string;
  kind: string;
  status: 'clear' | 'collision' | 'unchecked' | 'accepted'
  proof: 'boxes' | SweepProof | 'none';
  findings: Finding[];
  seatPartners: { mover: string; partner: string }[];
  deflectionExcused: string[]
  threadExcused?: string[];
  probes: number;
  boundProbes?: number;
  reason?: string;
  reused?: boolean
  unitParts?: { total: number; swept: number; reused: number; clearByBoxes: number }
}
export interface JoinSampleResult {
  join: string;
  sample: string;
  config: string;
  cached: boolean;
  ms: number;
  status: 'clear' | 'collision' | 'unchecked' | 'accepted';
  arrivals: OpResult[];
  notRun?: boolean
}
const ROLLUP_ORDER = ['collision', 'unchecked', 'accepted'] as const;
const rollupStatus = <S extends 'clear' | 'collision' | 'unchecked' | 'accepted'>(items: readonly { status: S }[], fallback: S = 'clear' as S): S => {
  for (const status of ROLLUP_ORDER) if (items.some(x => x.status === status)) return status as S;
  return fallback;
};

function solidBox(list: readonly SolidRef[] | undefined): Box | undefined {
  if (!list?.length) return undefined;
  if (list.length === 1) return (list[0] as SolidRef).box;
  return memoWeak(scopeNow().boxes, list, () => boxOf(list.map(s => s.box)));
}
const catalogBox = (catalog: Catalog) => (id: string): Box | undefined => solidBox(catalog.solids.get(realOf(id)));
const turnedBox = (box: Box, matrix: Mat): Box => memoWeak(memoWeak(scopeNow().turned, box, () => new WeakMap()), matrix, () => transformedBox(box, matrix));

const flexInto = (project: Project, a: string, b: string, flexureOnly = false): { fact: DeflectionFact; name: string } | null => {
  const fact = project.occ.get(a)?.deflection, name = project.occ.get(b)?.name ?? '';
  return fact && (flexureOnly ? fact.kind === 'flexure' : fact.kind !== 'spring-named') && fact.into?.some(p => deflectionPattern(p) === name) ? { fact, name } : null;
};
export const declaredFlex = (project: Project, a: string, b: string): { part: string; fact: DeflectionFact; into: string } | null => {
  for (const [part, other] of [[a, b], [b, a]] as const) {
    const flex = flexInto(project, part, other);
    if (flex) return { part, fact: flex.fact, into: flex.name };
  }
  return null;
};
const flexLimit = (project: Project, a: string, b: string, flexureOnly = false): number | undefined => {
  const limits = [flexInto(project, a, b, flexureOnly), flexInto(project, b, a, flexureOnly)].flatMap(flex => flex ? deflectionMaxMm(flex.fact, flex.name) ?? [] : []);
  return limits.length ? Math.min(...limits) : undefined;
};

interface Piece {
  op: Operation;
  movers: string[];
  phases: Phase[];
  relative?: true
}
interface SweepKey {
  key: string;
  order: string;
  ordered: string;
  bare: string;
  movers: string[];
  partners: string[]
}
const EMPTY_DISPLACED = new Map<string, Vec3>();
function specOf(project: Project, catalog: Catalog, piece: Piece, deadline?: number): SweepSpec {
  const op = piece.op, displaced = displacedOf(op);
  return {
    movers: piece.movers, present: presentOf(op), displaced: displaced.length ? new Map(displaced) : EMPTY_DISPLACED, phases: piece.phases,
    hinge: op.hinge ? { axis: op.hinge.axis, origin: op.hinge.origin } : null,
    box: id => {
      const raw = catalogBox(catalog)(id);
      const rotation = op.rotations?.get(id);
      return raw && rotation ? turnedBox(raw, rotation.matrix) : raw;
    },
    ...(op.threadDriver ? { threadDriver: op.threadDriver } : {}), turnsInto: new Set(op.threadDriver ? [op.threadedOnto ?? ''] : op.screw || looseFastener(op.fastenerState) ? [...piece.movers.flatMap(p => threadPartners(project, p)), ...(op.threadedOnto ? [op.threadedOnto] : [])] : []), deflects: (m, c) => !!declaredFlex(project, m, c), flexureMaxMm: (m, c) => flexLimit(project, m, c, true), deflectionMaxMm: (m, c) => flexLimit(project, m, c),
    end: { offset: sub(op.end.offset, op.frame), angle: op.end.angle }, ...(deadline !== undefined ? { deadline } : {}),
  };
}

const relMatrix = (inv: Mat, world: Mat): string => mul(inv, world).slice(0, 3).map(row => row.map((x, j) => round(x, j === 3 ? 3 : 5)).join(',')).join(';');

interface Situation { piece: Piece; spec: SweepSpec; key: SweepKey | null }
type PerPlace<T> = WeakMap<Catalog, WeakMap<SampleModel, T>>;
interface ProofScope {
  pieces: WeakMap<Operation, readonly Piece[]>;
  situations: WeakMap<Piece, PerPlace<Situation>>;
  alike: Map<string, Situation>;
  numbers: { of: WeakMap<object, number>; texts: Map<string, number> };
  operations: WeakMap<Operation, PerPlace<OperationNames>>;
  partTexts: Map<string, WeakMap<object, WeakMap<readonly SolidRef[], string>>>;
  rotationTexts: RotationTexts;
  boxes: WeakMap<readonly SolidRef[], Box>;
  turned: WeakMap<Box, WeakMap<Mat, Box>>;
  proofs: WeakMap<Situation, PieceProof>;
  answers: Map<string, StoredAnswer | null>;
  present: Map<string, boolean>
}
const proofScope = new AsyncLocalStorage<ProofScope>(), keptScopes = new WeakMap<object, ProofScope>();
const asRead = (): Pick<ProofScope, 'proofs' | 'answers' | 'present'> => ({ proofs: new WeakMap(), answers: new Map(), present: new Map() });
const scratch = (): ProofScope => ({ pieces: new WeakMap(), situations: new WeakMap(), alike: new Map(), numbers: { of: new WeakMap(), texts: new Map() }, operations: new WeakMap(), partTexts: new Map(), rotationTexts: { orders: new Map(), texts: new WeakMap() }, boxes: new WeakMap(), turned: new WeakMap(), ...asRead() });
const scopeNow = (): ProofScope => proofScope.getStore() ?? scratch();
export const withProofScope = <T>(read: () => T, options: { fresh?: boolean } = {}): T => proofScope.getStore() && !options.fresh ? read() : proofScope.run(scratch(), read);
export const keptProofScope = <T>(owner: object, read: () => T): T => proofScope.run({ ...memoWeak(keptScopes, owner, scratch), ...asRead() }, read);

const NEAR_MM = SUPPORT_MM + BOX_MARGIN_MM;
function near(spec: SweepSpec): string[] {
  const boxes = spec.movers.flatMap(m => spec.box(m) ?? []);
  if (boxes.length < spec.movers.length) return [...spec.present];
  const reach = growBoxBy(boxOf(boxes.flatMap(b => [poseBox(b, spec.hinge, spec.end ?? ZERO_POSE), ...spec.phases.map(ph => sweptBoxOver(b, spec.hinge, ph))])), NEAR_MM);
  return spec.present.filter(c => {
    const box = spec.movers.includes(c) ? null : partnerBox(spec, c);
    return box === undefined || !!box && boxesOverlap(box, reach);
  });
}
function numberOf(value: object): number {
  const { of, texts } = scopeNow().numbers;
  return memoWeak(of, value, () => into(texts, JSON.stringify(value), () => texts.size + 1));
}
function situationText(sm: SampleModel, catalog: Catalog, { op, movers, phases, relative }: Piece, spec: SweepSpec): string {
  const seat = (id: string | undefined): Seat | undefined => sm.sample.seat(id ?? '');
  const part = (id: string): string => {
    const solids = catalog.solids.get(realOf(id)), turn = op.rotations?.get(id);
    return `${id}:${solids?.length ? numberOf(solids) : `${JSON.stringify(seat(id)?.box)}${catalog.missing.get(id) ?? ''}`}:${turn ? numberOf(turn.matrix) : ''}:${spec.displaced.get(id)?.join() ?? ''}`;
  };
  return `${movers.map(part).join('|')}\n${presentOf(op).map(part).join('|')}\n${JSON.stringify([phases, relative, spec.hinge, spec.end, sub(op.start.offset, op.frame), op.start.angle, op.kind, !!op.copy, op.stack?.screw, op.screw, looseFastener(op.fastenerState), op.threadedOnto, op.threadDriver, op.threadAxis ?? seat(op.movers[0])?.fastener?.axis, op.rotations?.get(op.movers[0] ?? '')?.matrix, seat(movers[0])?.fastener?.axis])}`;
}
function situationOf(project: Project, sm: SampleModel, catalog: Catalog, asked: Piece): Situation {
  const scope = scopeNow();
  return memoWeak(memoWeak(memoWeak(scope.situations, asked, () => new WeakMap()), catalog, () => new WeakMap()), sm, () => {
    const all = specOf(project, catalog, asked), present = near(all), piece = { ...asked, op: { ...asked.op, present } }, spec = { ...all, present };
    return into(scope.alike, situationText(sm, catalog, piece, spec), () => ({ piece, spec, key: sweepKeyOf(project, sm, catalog, piece, spec) }));
  });
}
const sweepsAny = (k: SweepKey): boolean => k.partners.length > 0;

function sweepKeyOf(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): SweepKey | null {
  const partners = new Set<string>();
  for (const ph of piece.phases) for (const [, c] of phasePairs(spec, ph)) partners.add(c);
  for (const [, c] of contactCandidates(spec)) partners.add(c);
  const first = catalog.solids.get(realOf(piece.movers[0] ?? ''))?.[0];
  if (!first) return null;
  const absent = absentParts(sm, catalog, piece, spec);
  if (absent.reachable.length) return null;
  const inv = invertRigid(first.world), desc = new Map<string, string>();
  const solids = (id: string, shift: Vec3): string | null => {
    const list = catalog.solids.get(realOf(id));
    if (!list?.length) return null;
    const T: Mat = [[1, 0, 0, shift[0]], [0, 1, 0, shift[1]], [0, 0, 1, shift[2]], [0, 0, 0, 1]];
    return list.map(s => `${s.hash}@${relMatrix(inv, mul(T, mul(piece.op.rotations?.get(id)?.matrix ?? IDENTITY, s.world)))}`).sort().join('+');
  };
  for (const id of [...piece.movers, ...partners]) {
    const d = solids(id, piece.movers.includes(id) ? ZERO3 : spec.displaced.get(id) ?? ZERO3);
    if (!d) return null;
    desc.set(id, d);
  }
  const order = (a: string, b: string): number => {
    const x = desc.get(a) ?? '';
    const y = desc.get(b) ?? '';
    return x < y ? -1 : x > y ? 1 : 0;
  };
  const movers = [...piece.movers].sort(order);
  const partnerList = [...partners].sort(order);
  const sweptOrder = JSON.stringify({ movers: piece.movers.map(id => movers.indexOf(id)), partners: spec.present.filter(id => partners.has(id)).map(id => partnerList.indexOf(id)) });
  const flags = partnerList.map(c => `${spec.turnsInto.has(c) ? 't' : ''}${movers.some(m => spec.deflects(m, c)) ? 'd' : ''}`);
  const dir = (v: Vec3): Vec3 => roundVec(transformDir(inv, v), 4), op = piece.op;
  const axis = op.threadAxis ?? (op.screw ? sm.sample.seat(op.movers[0] ?? '')?.fastener?.axis : undefined);
  const screwAxis = axis ? transformDir(op.rotations?.get(op.movers[0] ?? '')?.matrix ?? IDENTITY, axis) : null;
  const absentBoxes = absent.unreachable.map(id => {
    const b = sm.sample.seat(id)?.box as Box;
    return JSON.stringify([project.occ.get(id)?.geomId ?? id, roundVec(transformPoint(inv, b.min), 1), roundVec(transformPoint(inv, b.max), 1)]);
  }).sort();
  const hashOf = (marks: string[]): string => sha256(JSON.stringify({
    v: CHECKER_VERSION, movers: movers.map(id => desc.get(id)), partners: partnerList.map((id, i) => `${desc.get(id)}${marks[i]}`), fit: null,
    deflectionBounds: partnerList.map(c => movers.map(m => spec.deflects(m, c) ? (spec.deflectionMaxMm?.(m, c) ?? null) : null)),
    ...(piece.phases.some(ph => ph.permits.boundedFlexure) ? { flexureBounds: partnerList.map(c => movers.map(m => spec.flexureMaxMm?.(m, c) ?? null)) } : {}),
    ...(absentBoxes.length ? { absent: absentBoxes } : {}), ...(spec.threadDriver ? { threadDriver: movers.indexOf(spec.threadDriver) } : {}),
    phases: piece.phases.map(ph => [ph.kind, dir(ph.from.offset), round(ph.from.angle, 6), dir(ph.to.offset), round(ph.to.angle, 6), ph.permits.seat, ph.permits.deflection, ph.permits.thread, ph.weight, ph.screwIn ?? false, ...(ph.permits.boundedFlexure ? [true] : [])]),
    hinge: spec.hinge ? { axis: dir(spec.hinge.axis), origin: roundVec(transformPoint(inv, spec.hinge.origin), 3) } : null,
    screw: screwAxis ? dir(screwAxis) : null, end: spec.end ? [dir(spec.end.offset), round(spec.end.angle, 6)] : null,
  }));
  const key = hashOf(flags);
  return { key, order: sweptOrder, ordered: sha256(`${key}|${sweptOrder}`), bare: hashOf(flags.map(f => f.replace('d', ''))), movers, partners: partnerList };
}

const ABSENT_MARGIN_MM = 1;
function absentParts(sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): { reachable: string[]; unreachable: string[] } {
  const reachable: string[] = [];
  const unreachable: string[] = [];
  const moverBounds = new Map<string, { box: Box | undefined; phases: Map<Phase, Box> }>();
  for (const id of piece.op.present) {
    if (piece.movers.includes(id) || catalog.solids.get(realOf(id))?.length) continue;
    const seat = sm.sample.seat(id)?.box;
    if (!seat) {
      reachable.push(id);
      continue;
    }
    const raw = growBoxBy(seat, ABSENT_MARGIN_MM);
    const rotation = piece.op.rotations?.get(id);
    const stand = standingBox(raw, rotation, spec.displaced.get(id));
    const meets = piece.movers.some(m => {
      const mover = into(moverBounds, m, () => ({ box: spec.box(m) ?? sm.sample.seat(m)?.box, phases: new Map() }));
      const box = mover.box;
      return !box || piece.phases.some(ph => boxesOverlap(into(mover.phases, ph, () => sweptBoxOver(box, spec.hinge, ph)), stand, BOX_MARGIN_MM));
    });
    (meets ? reachable : unreachable).push(id);
  }
  return { reachable, unreachable };
}

const piecesOf = (op: Operation): readonly Piece[] => memoWeak(scopeNow().pieces, op, () => {
  const own = splitPieces(op, false);
  return own.length ? [...own, ...splitPieces(op, true)] : [];
});
function splitPieces(op: Operation, concurrent: boolean): Piece[] {
  const phases = checkPhases(op);
  if (!phases.length) return [];
  const byPart = op.kind === 'unit' || looseFastener(op.fastenerState) || (op.kind === 'actuate' && !!op.hinge);
  const split = (one: Operation, along: Phase[], relative = false): Piece[] => (byPart ? op.movers.map(p => [p]) : [op.movers]).map(movers => ({ op: one, movers, phases: along, ...(relative ? { relative: true as const } : {}) }));
  if (!concurrent) return split(op, phases);
  return (op.concurrent ?? []).flatMap(c => split({ ...op, present: c.movers, displaced: c.displaced, ...(c.rotations ? { rotations: new Map([...(op.rotations ?? []), ...c.rotations]) } : {}) }, c.phases, true));
}

interface PieceResult {
  status: 'clear' | 'collision' | 'unchecked';
  proof: OpResult['proof'];
  probes: number;
  bounds?: number;
  findings: Finding[];
  seatPartners: OpResult['seatPartners'];
  deflectionExcused: string[];
  threadExcused: string[];
  reason?: string;
  reused?: boolean
}
const emptyPieceResult = (status: PieceResult['status'], proof: OpResult['proof'], reason?: string): PieceResult => ({ status, proof, probes: 0, findings: [], seatPartners: [], deflectionExcused: [], threadExcused: [], ...(reason ? { reason } : {}) });
const missingSolidsText = (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec): string =>
  [...piece.movers.filter(id => !catalog.solids.get(realOf(id))?.length), ...absentParts(sm, catalog, piece, spec).reachable].slice(0, 3).map(id => `${nameOf(project, id)} (${catalog.missing.get(id) ?? 'not in the source'})`).join(', ');

const pieceResultFrom = (project: Project, phases: readonly Phase[], answer: SweepAnswer, reused: boolean): PieceResult => ({
  status: answer.status, proof: answer.proof, probes: answer.probes, ...(reused ? { reused: true } : { bounds: answer.bounds ?? 0 }),
  findings: nearestFirst(answer.findings).map(f => ({ mover: f.mover, moverPart: nameOf(project, f.mover), blocker: f.partner, blockerPart: nameOf(project, f.partner), phase: phases[f.phase]?.label ?? String(f.phase), atMm: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
  seatPartners: answer.seat.map(([m, c]) => ({ mover: nameOf(project, m), partner: nameOf(project, c) })),
  deflectionExcused: answer.deflection.map(([m, c]) => `${nameOf(project, m)} x ${nameOf(project, c)}`),
  threadExcused: answer.thread.map(([, c]) => nameOf(project, c)),
  ...(answer.reason ? { reason: answer.reason.replace(/\bocc_[0-9a-f]+\b/g, occ => `${nameOf(project, occ)} (${occ})`) } : {}),
});

function fromStored(project: Project, k: { movers: string[]; partners: string[] }, a: StoredAnswer, phases: Phase[]): PieceResult {
  const m = (i: number): string => k.movers[i] ?? '?';
  const p = (i: number): string => k.partners[i] ?? '?';
  const pairs = (list: { m: number; p: number }[]): [string, string][] => list.map(x => [m(x.m), p(x.p)]);
  return pieceResultFrom(project, phases, { status: a.status, proof: sweepProof(), probes: a.probes, findings: a.findings.map(f => ({ mover: m(f.m), partner: p(f.p), phase: f.phase, at: f.at, ...(f.reason ? { reason: f.reason } : {}) })), seat: pairs(a.seat), deflection: pairs(a.deflection), thread: pairs(a.thread) }, true);
}

function keptAnswer(dataset: string, k: Pick<SweepKey, 'key' | 'order' | 'ordered' | 'bare'>, read: Kept['read'] = key => readAnswer(dataset, key)): StoredAnswer | null {
  const usable = (a: StoredAnswer | null): a is StoredAnswer => !!a && !a.findings.some(f => f.reason?.includes('intended fit refused'));
  const own = read(k.key);
  if (usable(own) && (own.status === 'clear' || own.order === k.order)) return own;
  const ordered = read(k.ordered);
  if (usable(ordered) && ordered.order === k.order) return ordered;
  const bare = k.bare !== k.key ? read(k.bare) : null;
  return bare && bare.status === 'clear' && !bare.deflection.length ? bare : null;
}

interface Kept { read: (key: string) => StoredAnswer | null; write: (key: string, answer: StoredAnswer) => void }
function keptOf(dataset: string, force = false): Kept {
  const own = force ? new Map<string, StoredAnswer>() : null;
  return {
    read: key => own ? own.get(key) ?? null : readAnswer(dataset, key), write: (key, answer) => {
      writeAnswer(dataset, key, answer);
      own?.set(key, answer);
    }
  };
}

const SEATED_STARTS: ReadonlySet<Operation['kind']> = new Set(['actuate', 'unscrew', 'retighten', 'leave', 'push']);
function startSpecOf(sm: SampleModel, piece: Piece, spec: SweepSpec): StartSpec | null {
  const op = piece.op;
  if (piece.relative || op.copy || SEATED_STARTS.has(op.kind) || !piece.phases.length) return null;
  const from: Pose = { offset: sub(op.start.offset, op.frame), angle: op.start.angle };
  const here = (p: Pose): boolean => len(sub(p.offset, from.offset)) < 1e-6 && Math.abs(Math.sin((p.angle - from.angle) / 2)) < 1e-9;
  const n = piece.phases.length - 1;
  const last = piece.phases[n] as Phase;
  const first = piece.phases[0] as Phase;
  const at = here(last.to) ? { phase: n, ph: last, out: sub(last.to.offset, last.from.offset), end: true } : here(first.from) ? { phase: 0, ph: first, out: sub(first.from.offset, first.to.offset), end: false } : null;
  if (!at) return null;
  const leg = len(at.out);
  const along = at.ph.kind === 'line' && leg > 1e-9 ? scale(at.out, 1 / leg) : null;
  const span = at.ph.kind === 'line' ? leg : Math.abs(at.ph.to.angle - at.ph.from.angle) * 180 / Math.PI;
  let lengthMm: number | null = null;
  const m = piece.movers.length === 1 ? piece.movers[0] as string : null;
  const fastener = m ? sm.sample.seat(m)?.fastener : null;
  const box = m ? spec.box(m) : undefined;
  if (along && fastener && box && Math.abs(dot(unit(transformDir(op.rotations?.get(m as string)?.matrix ?? IDENTITY, fastener.axis)), along)) > 0.99) lengthMm = lengthAlong(box, along);
  return { pose: from, phase: at.phase, at: round(at.end ? span : 0, 2), along, approachMm: at.ph.kind === 'line' ? leg : 0, lengthMm };
}

interface StartStored extends StoredAnswer { inside: { m: number; p: number; mm: number | null }[] }
function startPlan(sm: SampleModel, piece: Piece, spec: SweepSpec, k: SweepKey, answer: StoredAnswer): { start: StartSpec; pairs: [string, string][]; key: string } | null {
  const start = startSpecOf(sm, piece, spec);
  if (!start) return null;
  const skip = new Set(piece.op.kind === 'stack' && piece.op.stack ? [piece.op.stack.screw] : []);
  const found = new Set(answer.findings.map(f => pairKey(k.movers[f.m] ?? '', k.partners[f.p] ?? '')));
  const pairs = startPairs(spec, start, skip).filter(pr => !found.has(pairKey(...pr)) && k.movers.includes(pr[0]) && k.partners.includes(pr[1]));
  if (!pairs.length) return null;
  const index = pairs.map(([m, c]) => [k.movers.indexOf(m), k.partners.indexOf(c)]).sort((a, b) => (a[0] as number) - (b[0] as number) || (a[1] as number) - (b[1] as number));
  return { start, pairs, key: sha256(JSON.stringify({ v: START_CHECK, sweep: answer.status === 'clear' ? k.key : k.ordered, pairs: index, length: start.lengthMm === null ? null : round(start.lengthMm, 3) })) };
}
const startKept = (k: SweepKey, kept: StartStored): StartAnswer => ({ status: kept.inside.length ? 'collision' : 'clear', inside: kept.inside.map(r => ({ mover: k.movers[r.m] ?? '?', partner: k.partners[r.p] ?? '?', mm: r.mm })), looks: kept.probes });
const startFindings = (project: Project, piece: Piece, start: StartSpec, s: StartAnswer): Finding[] => {
  const name = (id: string): string => nameOf(project, id);
  return s.inside.map(r => ({ mover: r.mover, moverPart: name(r.mover), blocker: r.partner, blockerPart: name(r.partner), phase: piece.phases[start.phase]?.label ?? String(start.phase), atMm: start.at, reason: startReason(start, s.inside.filter(x => x.mover === r.mover), name) }));
};

function withMoverSession<T>(project: Project, sm: SampleModel, catalog: Catalog, spec: SweepSpec, piece: Piece, involved: ReadonlySet<string>, requestDeadline: number, run: (g: BuildGeometry, mover: GeometryMover) => Promise<T>, onError: (reason: string) => NoInfer<T>): Promise<T> {
  return withGeometry(project, sm.sample, catalog, async scene => {
    const { g } = scene;
    const mover = scene.mover(spec.hinge, piece.op.rotations, involved);
    await ensureMeshes(project, sm.sample, g, involved, remainingMs(requestDeadline));
    try { return await run(g, mover); }
    catch (error) {
      invalidateDesign();
      if (error instanceof GeometryUnavailable) throw error;
      return onError(errMsg(error));
    }
    finally { if (mover.alive) { try { await mover.reset(requestDeadline); } catch { invalidateDesign(); } } }
  }, requestDeadline);
}

async function startCheck(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, answer: StoredAnswer, requestDeadline: number, answers: Kept): Promise<{ start: StartSpec; answer: StartAnswer; fresh: boolean } | null> {
  const plan = startPlan(sm, piece, spec, k, answer);
  if (!plan) return null;
  const kept = answers.read(plan.key) as StartStored | null;
  if (kept?.inside) return { start: plan.start, answer: startKept(k, kept), fresh: false };
  const involved = new Set([...piece.movers, ...plan.pairs.map(([, c]) => c)]);
  const measured = await withMoverSession<StartAnswer>(project, sm, catalog, spec, piece, involved, requestDeadline, (g, mover) => {
    const { bound, common } = meshProbe(project, sm, g, poses => mover.sourcePoses(poses), requestDeadline);
    return startInside(spec, plan.start, plan.pairs, { measure: () => Promise.reject(new GeometryUnavailable('a start is judged by bounds and common solids, never an exact distance')), bound, common });
  }, reason => ({ status: 'unchecked', inside: [], looks: 0, reason }));
  if (measured.status !== 'unchecked') answers.write(plan.key, { status: measured.status === 'collision' ? 'collision' : 'clear', probes: measured.looks, findings: [], seat: [], deflection: [], thread: [], excusedNames: [], inside: measured.inside.map(r => ({ m: k.movers.indexOf(r.mover), p: k.partners.indexOf(r.partner), mm: r.mm })) } as StartStored);
  return { start: plan.start, answer: measured, fresh: true };
}

async function withStart(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, result: PieceResult, answer: StoredAnswer, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const checked = await startCheck(project, sm, catalog, piece, spec, k, answer, requestDeadline, answers);
  if (!checked) return result;
  const s = checked.answer, fresh = checked.fresh ? { reused: false } : {};
  if (s.status === 'unchecked') return result.status === 'collision' ? { ...result, ...fresh } : { ...result, ...fresh, status: 'unchecked', reason: [result.reason, `where it starts: ${s.reason ?? 'not judged'}`].filter(Boolean).join(' | ') };
  return s.inside.length ? { ...result, ...fresh, status: 'collision', findings: nearestFirstMm([...result.findings, ...startFindings(project, piece, checked.start, s)], piece.phases) } : { ...result, ...fresh };
}
const nearestFirstMm = (findings: Finding[], phases: readonly Phase[]): Finding[] => {
  const at = (label: string): number => {
    const i = phases.findIndex(ph => ph.label === label);
    return i < 0 ? phases.length : i;
  };
  return [...findings].sort((a, b) => at(a.phase) - at(b.phase) || a.atMm - b.atMm);
};

async function runPiece(project: Project, sm: SampleModel, catalog: Catalog, asked: Piece, deadline: number, requestDeadline = deadline, answers = keptOf(project.dataset)): Promise<PieceResult> {
  const { piece, spec: still, key: k } = situationOf(project, sm, catalog, asked), spec = { ...still, deadline };
  if (!k) return emptyPieceResult('unchecked', 'none', `no CAD solid for ${missingSolidsText(project, sm, catalog, piece, spec)}, which the motion can reach: never left out of the sweep`);
  const started = (result: PieceResult, answer: StoredAnswer | null): Promise<PieceResult> => answer ? withStart(project, sm, catalog, piece, spec, k, result, answer, requestDeadline, answers) : Promise.resolve(result);
  const keptNow = (): StoredAnswer | null => keptAnswer(project.dataset, k, answers.read);
  const known = keptNow();
  if (known) return started(fromStored(project, k, known, piece.phases), known);
  if (!sweepsAny(k)) return emptyPieceResult('clear', 'boxes');
  const involved = new Set([...piece.movers, ...k.partners]);
  const missing = [...involved].filter(id => !catalog.solids.has(realOf(id)));
  if (missing.length) return emptyPieceResult('unchecked', 'none', `no CAD solid for ${missing.slice(0, 3).map(id => nameOf(project, id)).join(', ')}`);
  for (let running = sweeping.get(sweepKey(project, k.key)); running; running = sweeping.get(sweepKey(project, k.key))) {
    const waiting = laneNow.getStore();
    if (waiting && taskLanes.get(waiting.id)) {
      working(waiting.id, -1);
      try {
        await running;
      } finally {
        working(waiting.id, 1);
      }
    }
    else await running;
    for (const key of [k.key, k.ordered, k.bare]) forgetAnswer(answerFile(project.dataset, key));
    const kept = keptNow();
    if (kept) return started(fromStored(project, k, kept, piece.phases), kept);
  }
  let settle = (): void => {}, swept: PieceResult;
  sweeping.set(sweepKey(project, k.key), new Promise<void>(resolve => { settle = resolve; }));
  try { swept = await sweepPiece(project, sm, catalog, piece, spec, k, involved, requestDeadline, answers); }
  finally {
    sweeping.delete(sweepKey(project, k.key));
    settle();
  }
  return started(swept, swept.status === 'unchecked' ? null : keptNow());
}

const sweeping = new Map<string, Promise<void>>();
const sweepKey = (project: Project, key: string): string => `${project.dataset}|${key}`;
const laneNow = new AsyncLocalStorage<GeometryLane>();
const sweepingLanes = new Set<number>();
const claimedLanes = new Set<number>();
const taskLanes = new Map<number, number>();
const working = (id: number, by: number): void => { taskLanes.set(id, (taskLanes.get(id) ?? 0) + by); };
const spareLanes = (here: GeometryLane): GeometryLane[] => lanesFor(laneCount()).filter(lane => lane.id !== here.id && !(taskLanes.get(lane.id) ?? 0) && !sweepingLanes.has(lane.id) && !claimedLanes.has(lane.id));

interface OpenJoin { left: () => number; run: () => Promise<void>; helping: Promise<void>[] }
const openJoins = new Set<OpenJoin>();
async function helpJoins(lane: GeometryLane): Promise<void> {
  for (; ;) {
    let best: OpenJoin | null = null;
    for (const j of openJoins) if (j.left() > 0 && (!best || j.left() > best.left())) best = j;
    if (!best) return;
    claimedLanes.add(lane.id);
    const running = best.run();
    best.helping.push(running.catch(() => undefined));
    try { await running; } finally { claimedLanes.delete(lane.id); }
  }
}

const byPair = <T>(pairs: [string, string][], answer: T[]): Map<string, T> => new Map(pairs.map((pr, i) => [pairKey(...pr), answer[i] as T]));
function meshProbe(project: Project, sm: SampleModel, g: BuildGeometry, sourcePoses: (poses: Map<string, Pose>) => Record<string, number[]>, requestDeadline: number, run: <T>(work: () => Promise<T>) => Promise<T> = work => work()): Required<Pick<Probe, 'bound' | 'depth' | 'common'>> {
  const timeout = (): number => remainingMs(requestDeadline, 600000);
  return {
    bound: async (poses, pairs, within, decide) => byPair(pairs, await run(() => distanceBounds(project, sm.sample, g, pairs, sourcePoses(poses), BOUND_CAP_MM, timeout(), within, decide))),
    depth: async (poses, pairs) => byPair(pairs, (await run(() => distanceDepth(project, sm.sample, g, pairs, sourcePoses(poses), timeout()))).map(v => v ?? -1)),
    common: async (poses, pairs) => byPair(pairs, (await run(() => distanceCommon(project, sm.sample, g, pairs, sourcePoses(poses), timeout()))).map(v => v ?? { volume: -1, small: -1 })),
  };
}
function laneProbe(project: Project, sm: SampleModel, g: BuildGeometry, lane: GeometryLane, involved: ReadonlySet<string>, sourcePoses: (poses: Map<string, Pose>) => Record<string, number[]>, requestDeadline: number): Probe {
  const own: BuildGeometry = { ...g, meshed: new Set(), meshGen: -1 };
  const there = <T>(work: () => Promise<T>): Promise<T> => inLane(lane, work);
  return {
    measure: () => Promise.reject(new GeometryUnavailable('an exact distance is measured in the sweep\'s own session')), warm: () => {
      unread(there(() => ensureMeshes(project, sm.sample, own, involved, remainingMs(requestDeadline, 600000))));
    }, ...meshProbe(project, sm, own, sourcePoses, requestDeadline, there)
  };
}

async function sweepPiece(project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, spec: SweepSpec, k: SweepKey, involved: Set<string>, requestDeadline: number, answers: Kept): Promise<PieceResult> {
  const here = laneNow.getStore()?.id;
  if (here !== undefined) sweepingLanes.add(here);
  try {
    const answer = await withMoverSession<SweepAnswer>(project, sm, catalog, spec, piece, involved, requestDeadline, (g, mover) => {
      const remote = new Map<GeometryLane, Probe>();
      const sourcePoses = (poses: Map<string, Pose>): Record<string, number[]> => mover.sourcePoses(poses);
      const probe: Probe = {
        others: () => {
          const cur = laneNow.getStore();
          return cur ? spareLanes(cur).map(lane => into(remote, lane, () => laneProbe(project, sm, g, lane, involved, sourcePoses, requestDeadline))) : [];
        },
        measure: (poses, pairs) => mover.measure(poses, pairs, requestDeadline),
        advance: async (from, to, pairs, starts, continues, turn) => {
          const inSource = turn ? { axis: toSource(g, turn.axis), center: pointToSource(g, turn.origin), angle: turn.angle, travel: toSource(g, turn.travel) } : undefined;
          const ans = await distanceAdvance(project, sm.sample, g, pairs, starts, continues, mover.sourcePoses(from), mover.sourcePoses(to), TOUCH_MM, BOUND_CAP_MM, inSource, remainingMs(requestDeadline, 600000));
          return { events: byPair(pairs, ans.events), calls: ans.calls };
        },
        ...meshProbe(project, sm, g, sourcePoses, requestDeadline),
      };
      for (const other of probe.others?.() ?? []) other.warm?.();
      return sweepWith(spec, probe);
    }, reason => ({ status: 'unchecked', proof: sweepProof(), probes: 0, findings: [], seat: [], deflection: [], thread: [], reason }));
    if (answer.status !== 'unchecked') {
      const toIdx = (list: [string, string][]) => list.map(([m, c]) => ({ m: k.movers.indexOf(m), p: k.partners.indexOf(c) }));
      const stored: StoredAnswer = {
        status: answer.status, probes: answer.probes,
        findings: answer.findings.map(f => ({ m: k.movers.indexOf(f.mover), p: k.partners.indexOf(f.partner), phase: f.phase, at: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
        seat: toIdx(answer.seat), deflection: toIdx(answer.deflection), thread: toIdx(answer.thread),
        excusedNames: answer.deflection.map(([m, c]) => `${nameOf(project, m)} x ${nameOf(project, c)}`),
      };
      answers.write(k.key, stored.status === 'clear' ? stored : { ...stored, order: k.order });
      if (stored.status !== 'clear') answers.write(k.ordered, { ...stored, order: k.order });
      if (stored.status === 'clear' && !stored.deflection.length && k.bare !== k.key) answers.write(k.bare, stored);
    }
    return pieceResultFrom(project, piece.phases, answer, false);
  } finally { if (here !== undefined) sweepingLanes.delete(here); }
}

const nearestFirst = <T extends { phase: number; at: number }>(findings: readonly T[]): T[] => [...findings].sort((a, b) => a.phase - b.phase || a.at - b.at);

function merge(head: Pick<OpResult, 'instance' | 'input' | 'order' | 'parts' | 'kind'>, pieces: PieceResult[], phases: readonly Phase[] = []): OpResult {
  const swept = pieces.filter(p => isSwept(p.proof));
  const reasons = [...new Set(pieces.map(p => p.reason).filter((r): r is string => !!r))];
  const threads = [...new Set(pieces.flatMap(p => p.threadExcused))];
  return {
    ...head, status: rollupStatus(pieces), proof: swept.length ? (swept[0] as PieceResult).proof : pieces.some(p => p.proof === 'boxes') ? 'boxes' : 'none',
    findings: nearestFirstMm(pieces.flatMap(p => p.findings), phases), seatPartners: pieces.flatMap(p => p.seatPartners), deflectionExcused: [...new Set(pieces.flatMap(p => p.deflectionExcused))],
    ...(threads.length ? { threadExcused: threads } : {}), probes: pieces.reduce((n, p) => n + p.probes, 0), boundProbes: pieces.reduce((n, p) => n + (p.bounds ?? 0), 0),
    ...(reasons.length ? { reason: reasons.slice(0, 3).join(' | ') } : {}), ...(swept.length && swept.every(p => p.reused) ? { reused: true } : {}),
    ...(pieces.length > 1 ? { unitParts: { total: pieces.length, swept: swept.filter(p => !p.reused).length, reused: swept.filter(p => p.reused).length, clearByBoxes: pieces.filter(p => p.proof === 'boxes').length } } : {}),
  };
}

const headOf = (project: Project, op: Operation): Pick<OpResult, 'instance' | 'input' | 'order' | 'parts' | 'kind'> => ({ instance: op.instance, input: op.input, order: op.order, parts: partsText(project, op.movers), kind: op.kind });

async function checkOne(project: Project, sm: SampleModel, catalog: Catalog, joinId: string, deadlineOf: () => number, requestDeadline: number, answers: Kept): Promise<{ status: JoinSampleResult['status']; arrivals: OpResult[] }> {
  const arrivals: OpResult[] = [];
  const work = guidedWork(sm, joinId).filter(w => w.pieces.length);
  const jobs = work.flatMap((w, at) => w.pieces.map(piece => ({ at, piece })));
  const done: ({ ok: PieceResult } | { error: unknown })[] = [];
  const here = laneNow.getStore();
  const lanes = here ? [here, ...spareLanes(here).slice(0, Math.max(0, jobs.length - 1))] : [];
  for (const lane of lanes.slice(1)) claimedLanes.add(lane.id);
  let next = 0;
  const runJob = async (): Promise<void> => {
    while (next < jobs.length) {
      const i = next++, job = jobs[i] as (typeof jobs)[number];
      if (jobs.slice(0, i).some((other, j) => other.at === job.at && done[j] && 'error' in (done[j] as object))) {
        done[i] = { error: null };
        continue;
      }
      try {
        done[i] = { ok: await runPiece(project, sm, catalog, job.piece, deadlineOf(), requestDeadline, answers) };
      } catch (error) {
        done[i] = { error };
      }
    }
  };
  const open: OpenJoin = { left: () => jobs.length - next, run: runJob, helping: [] };
  openJoins.add(open);
  try {
    if (lanes.length > 1) await Promise.all(lanes.map((lane, i) => i === 0 ? runJob() : inLane(lane, () => laneNow.run(lane, runJob))));
    else await runJob();
  } finally {
    openJoins.delete(open);
    for (const lane of lanes.slice(1)) claimedLanes.delete(lane.id);
  }
  await Promise.all(open.helping);
  for (const [at, { op, pieces }] of work.entries()) {
    const head = headOf(project, op);
    const mine = jobs.map((job, i) => ({ job, result: done[i] })).filter(x => x.job.at === at);
    const failed = mine.find(x => x.result && 'error' in x.result && x.result.error !== null);
    arrivals.push(failed ? { ...head, status: 'unchecked', proof: 'none', findings: [], seatPartners: [], deflectionExcused: [], probes: 0, reason: errMsg((failed.result as { error: unknown }).error) } : merge(head, mine.map(x => (x.result as { ok: PieceResult }).ok), pieces[0]?.phases ?? []));
  }
  return { status: rollupStatus(arrivals), arrivals };
}

export function familyCheck(project: Project, model: GraphModel, family: string): SampleModel | null {
  const sample = project.checkSamples.get(family);
  return (sample ? modelsAt(model.samples, [sample])[0] : undefined) ?? model.samples.find(m => m.sample.family === family) ?? null;
}

function joinAnswered(project: Project, sm: SampleModel, catalog: Catalog, joinId: string): boolean {
  for (const asked of guidedPieces(sm, joinId)) {
    const { piece, spec, key: k } = situationOf(project, sm, catalog, asked);
    if (!k) return false;
    if (!sweepsAny(k)) continue;
    const a = keptAnswer(project.dataset, k) ?? readAnswer(project.dataset, k.ordered);
    if (!a) return false;
    const plan = startPlan(sm, piece, spec, k, a);
    if (plan && !hasAnswer(project.dataset, plan.key)) return false;
  }
  return true;
}

const guidedWork = (sm: SampleModel, joinId: string): { op: Operation; pieces: readonly Piece[] }[] => playedOperations(sm, joinId).map(op => ({ op, pieces: piecesOf(op) }));
const guidedPieces = (sm: SampleModel, joinId: string): Piece[] => guidedWork(sm, joinId).flatMap(w => w.pieces);
const movingJoins = (model: GraphModel, sm: SampleModel): string[] => model.walk.filter(id => guidedPieces(sm, id).length);

const cardinalCache = new WeakMap<FrameRotation, boolean>();
const cardinalWorkingRotation = (r: FrameRotation): boolean => memoWeak(cardinalCache, r, () => {
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const a = Math.abs((r.matrix[i] as number[])[j] as number);
    if (a >= 1e-8 && Math.abs(a - 1) >= 1e-8) return false;
  }
  return true;
});
const workingBoxKey = (p: string, r: FrameRotation): string => p + '|' + JSON.stringify(r.matrix.map(row => row.map(x => round(x, 6))));
async function readWorkingBoxes(project: Project, sm: SampleModel, catalog: Catalog, deadline?: number, readOne?: (part: string, rotation: FrameRotation) => Promise<Box | undefined>): Promise<void> {
  const needed = new Map<string, [string, FrameRotation]>();
  for (const snapshots of [sm.rotationsBefore, sm.rotationsAfter]) for (const rotations of snapshots?.values() ?? []) for (const [p, r] of rotations) {
    const key = workingBoxKey(p, r);
    if (!cardinalWorkingRotation(r) && catalog.solids.has(realOf(p)) && !catalog.workingBoxes?.has(key)) needed.set(key, [p, r]);
  }
  if (!needed.size) return;
  const read = async (one: (part: string, rotation: FrameRotation) => Promise<Box | undefined>): Promise<void> => {
    catalog.workingBoxes ??= new Map();
    for (const [key, [p, r]] of needed) {
      const box = await one(p, r);
      if (box) catalog.workingBoxes.set(key, box);
    }
  };
  if (readOne) return read(readOne);
  await withGeometry(project, sm.sample, catalog, ({ g }) => read(async (p, r) => (await placementBounds(project, sm.sample, g, createMover(g, null, new Map([[p, r]])).sourcePoses(new Map()), deadline === undefined ? undefined : deadline - performance.now())).get(p)), deadline);
}
const standingIn = (sm: SampleModel, catalog: Catalog): Standing => (part, turn) => {
  const box = sm.sample.seat(part)?.box ?? solidBox(catalog.solids.get(realOf(part)));
  if (!box || !turn) return box ?? null;
  return catalog.workingBoxes?.get(workingBoxKey(part, turn)) ?? (cardinalWorkingRotation(turn) ? turnedBox(box, turn.matrix) : null);
};
export function geometryStatus(project: Project, model: GraphModel, joins: string[]): Promise<Json> {
  const stale: string[] = [];
  const unknown = new Map<string, string>();
  let fresh = 0;
  withProofScope(() => {
    for (const family of [...new Set(model.samples.map(m => m.sample.family))]) {
      const sm = familyCheck(project, model, family);
      if (!sm) continue;
      const catalog = knownCatalog(project, geometrySample(sm));
      if (!catalog) {
        unknown.set(familyLabel(family), `${sm.sample.label}: its CAD solids have not been read yet (a check reads them)`);
        continue;
      }
      for (const id of joins) if (guidedPieces(sm, id).length) {
        if (joinAnswered(project, sm, catalog, id)) fresh++;
        else stale.push(`${id} for ${familyLabel(family)}`);
      }
    }
  }, { fresh: true });
  return Promise.resolve({ cached: fresh, stale: stale.length, staleChecks: stale.slice(0, 50), ...(unknown.size ? { unknown: Object.fromEntries(unknown) } : {}) });
}

export const cachedAnswers = (dataset: string): { arrivals: { deflectionExcused: string[] }[] }[] =>
  allAnswers(dataset).map(a => ({ arrivals: [{ deflectionExcused: a.excusedNames ?? [] }] }));

interface ProgressFields {
  join: string;
  family: string;
  ms: number;
  done: number;
  total: number;
  cached: boolean
}
export type CheckProgress = ProgressFields & (
  { phase?: 'join'; status: JoinSampleResult['status'] } |
  { phase: 'catalog'; status: 'loading' | 'ready' | 'unchecked'; catalogDone: number; catalogTotal: number }
);

const geometrySamples = new WeakMap<SampleModel, SampleModel['sample']>();
export function geometrySample(sm: SampleModel): SampleModel['sample'] {
  if (!sm.sample.narration?.size) return sm.sample;
  return memoWeak(geometrySamples, sm, () => {
    const lists = [...[...sm.nodes.values()].flatMap(node => node.instances.map(instance => instance.partsAfter)), ...[...sm.operations.values()].flatMap(ops => ops.map(op => op.movers))];
    const { table } = [...sm.present?.values() ?? []].find(set => set instanceof PartSet) ?? new PartSet(), parts = new BitBuilder(undefined, table);
    for (const list of new Set(lists)) parts.addAll(partsListed(list, table));
    for (const present of new Set([...sm.operations.values()].flatMap(ops => ops.map(op => op.present)))) parts.addAll(present);
    return withNarrationParticipants(sm.sample, new Set([...parts].map(realOf)));
  });
}

export function checkJoins(project: Project, model: GraphModel, joins: string[], families: string[], opts: { timeoutMs: number; arrivalTimeoutMs?: number; force?: boolean; onProgress?: (p: CheckProgress) => void }, catalogOf: typeof solidCatalog = solidCatalog): Promise<Json> {
  return withProofScope(async () => {
    const results: (JoinSampleResult & { family: string })[] = [];
    const t0 = performance.now();
    const deadline = t0 + opts.timeoutMs;
    const arrivalMs = opts.arrivalTimeoutMs ?? 600000;
    let ran = 0;
    let hits = 0;
    let done = 0;
    let catalogDone = 0;
    const answers = keptOf(project.dataset, opts.force);
    const order = model.walk.filter(id => joins.includes(id));
    const checks = families.map(family => ({ family, sm: familyCheck(project, model, family) })).filter((c): c is { family: string; sm: SampleModel } => !!c.sm);
    type Task = { family: string; sm: SampleModel; id: string };
    const tasks: Task[] = [];
    for (const { family, sm } of checks) for (const id of order) if (sm.nodes.get(id)?.exists) tasks.push({ family, sm, id });
    const needed = [...new Map(tasks.filter(t => withProofScope(() => guidedPieces(t.sm, t.id).length > 0, { fresh: true })).map(t => [t.sm.sample.key, t])).values()];
    const catalogs = new Map<string, Catalog | string>();
    const preparing = new Set(needed.map(t => t.sm.sample.key));
    const expired = (when: string): void => {
      if (performance.now() >= deadline) throw new GeometryUnavailable(`request budget expired ${when} CAD catalog preparation`);
    };
    for (const { family, sm, id } of needed) {
      const t1 = performance.now();
      const progress = (status: 'loading' | 'ready' | 'unchecked'): void => opts.onProgress?.({ phase: 'catalog', join: id, family: familyLabel(family), status, ms: Math.round(performance.now() - t1), done, total: tasks.length, cached: false, catalogDone, catalogTotal: needed.length });
      progress('loading');
      try {
        expired('before');
        const catalog = await catalogOf(project, geometrySample(sm), deadline, catalogDone ? [] : needed.slice(1).map(t => geometrySample(t.sm)));
        expired('during');
        catalogs.set(sm.sample.key, catalog);
        catalogDone++;
        progress('ready');
      } catch (error) {
        catalogs.set(sm.sample.key, errMsg(error));
        catalogDone++;
        progress('unchecked');
      }
    }
    const record = (r: JoinSampleResult & { family: string }): void => {
      results.push(r);
      opts.onProgress?.({ join: r.join, family: r.family, status: r.status, ms: r.ms, done: ++done, total: Math.max(tasks.length, done), cached: r.cached });
    };
    const unchecked = (reason: string): OpResult => ({ instance: '', input: 0, order: 0, parts: '', kind: '', status: 'unchecked', proof: 'none', findings: [], seatPartners: [], deflectionExcused: [], probes: 0, reason });
    const runTask = async ({ family, sm, id }: Task): Promise<void> => {
      const base = { join: id, sample: sm.sample.label, config: sm.sample.key, family: familyLabel(family) };
      if (!guidedPieces(sm, id).length) {
        if (sm.nodes.get(id)?.exists) record({ ...base, cached: true, ms: 0, status: 'clear', arrivals: [] });
        return;
      }
      const catalog = catalogs.get(sm.sample.key);
      if (!catalog || typeof catalog === 'string') {
        record({ ...base, cached: false, ms: 0, status: 'unchecked', arrivals: [unchecked(`${sm.sample.label}: ${String(catalog)}`)] });
        return;
      }
      if (performance.now() > deadline) {
        record({ ...base, cached: false, ms: 0, status: 'unchecked', arrivals: [], notRun: true });
        return;
      }
      const t1 = performance.now();
      const r = await checkOne(project, sm, catalog, id, () => Math.min(performance.now() + arrivalMs, deadline), deadline, answers);
      const allKept = r.arrivals.every(a => a.reused || a.proof === 'boxes');
      record({ ...base, cached: allKept, ms: Math.round(performance.now() - t1), ...r });
      if (allKept) hits++; else ran++;
    };
    const lanes = lanesFor(Math.min(laneCount(), Math.max(1, tasks.length)));
    let nextTask = 0;
    await Promise.all(lanes.map(lane => inLane(lane, () => laneNow.run(lane, async () => {
      while (nextTask < tasks.length) {
        working(lane.id, 1);
        try {
          const task = tasks[nextTask++] as Task;
          await withProofScope(() => runTask(task), { fresh: true });
        } finally {
          working(lane.id, -1);
        }
      }
      await helpJoins(lane);
    }))));
    while (unanswered.size) await Promise.all([...unanswered]);
    for (const { sm } of checks) if (!catalogs.has(sm.sample.key)) {
      const known = knownCatalog(project, geometrySample(sm));
      if (known) catalogs.set(sm.sample.key, known);
    }
    const grounds = groundFacesOf(model), held = handJoins(model.graph);
    for (const { family, sm } of checks) await withProofScope(async () => {
      const catalog = catalogs.get(sm.sample.key);
      if (!catalog || typeof catalog === 'string') return;
      if (preparing.has(sm.sample.key)) {
        try {
          await readWorkingBoxes(project, sm, catalog, deadline);
        } catch {}
      }
      for (const r of results) {
        if (r.family !== familyLabel(family) || held.has(r.join)) continue;
        const work = guidedWork(sm, r.join).filter(w => w.pieces.length);
        if (work.length !== r.arrivals.length) continue;
        const byOp = new Map(work.map((w, i) => [w.op, r.arrivals[i]]));
        const bench = benchCrossings(sm, standingIn(sm, catalog), r.join, grounds.get(r.join));
        for (const c of bench.crossings) {
          const a = byOp.get(c.op);
          if (!a) continue;
          a.findings.push(benchFinding(project, c, checkPhases(c.op)));
          a.status = 'collision';
          r.status = 'collision';
        }
        for (const [op, open] of bench.undecided) {
          const a = byOp.get(op);
          if (!a || a.status !== 'clear') continue;
          a.status = 'unchecked';
          a.reason = benchUndecided(project, [open]);
          if (r.status !== 'collision') r.status = 'unchecked';
        }
      }
    }, { fresh: true });
    const count = (list: JoinSampleResult[]) => {
      const arrivals = list.flatMap(r => r.arrivals);
      const of = (s: JoinSampleResult['status']) => list.filter(r => r.status === s).length;
      const accepted = of('accepted');
      return {
        checks: list.length, clear: of('clear'), ...(accepted ? { accepted } : {}), collision: of('collision'), unchecked: of('unchecked'), arrivals: arrivals.length,
        sweptHere: arrivals.filter(a => isSwept(a.proof) && !a.reused).length, reusedCongruent: arrivals.filter(a => a.reused).length,
        clearByBoxes: arrivals.filter(a => a.proof === 'boxes').length, collidingArrivals: arrivals.filter(a => a.status === 'collision').length,
      };
    };
    const walkAt = new Map(order.map((id, i) => [id, i]));
    const familyAt = new Map(checks.map(({ family }, i) => [familyLabel(family), i]));
    results.sort((a, b) => (familyAt.get(a.family) ?? 0) - (familyAt.get(b.family) ?? 0) || (walkAt.get(a.join) ?? 0) - (walkAt.get(b.join) ?? 0));
    let covered = 0;
    const said = !model.graph.acceptances?.length ? results : results.map(r => {
      const arrivals = r.arrivals.map(a => {
        const findings = a.findings.map(f => {
          const wide = projectAcceptanceOf(model, { code: 'SWEEP_COLLISION', parts: [f.mover, f.blocker] });
          if (!wide) return f;
          covered++;
          return { ...f, accepted: saidProjectWide(wide) };
        });
        return { ...a, status: a.status === 'collision' && findings.length > 0 && findings.every(f => f.accepted) ? 'accepted' as const : a.status, findings };
      });
      return { ...r, status: r.status !== 'collision' ? r.status : rollupStatus(arrivals, r.status), arrivals };
    });
    const familiesOut = checks.map(({ family, sm }) => withProofScope(() => {
      const label = familyLabel(family);
      const here = said.filter(r => r.family === label);
      const byJoin = new Map(here.map(x => [x.join, x]));
      const catalog = catalogs.get(sm.sample.key);
      const open: { join: string; why: string }[] = [];
      const required = movingJoins(model, sm);
      for (const id of required) {
        const r = byJoin.get(id);
        if (r) {
          if (r.status === 'unchecked' || r.arrivals.some(a => a.status === 'unchecked')) open.push({ join: id, why: r.notRun ? 'not run within the budget' : (r.arrivals.find(a => a.status === 'unchecked')?.reason ?? 'unchecked').slice(0, 160) });
          continue;
        }
        if (!catalog || typeof catalog === 'string') {
          open.push({ join: id, why: catalog === undefined ? 'its CAD solids were not read by this check' : 'its CAD solids could not be read' });
          continue;
        }
        if (!joinAnswered(project, sm, catalog, id)) open.push({ join: id, why: 'not checked yet' });
      }
      const status = open.length ? `partly checked: ${required.length - open.length} of ${required.length} joins have current answers (${open.slice(0, 6).map(o => `${o.join}: ${o.why}`).join('; ')})` : 'checked';
      return { family: label, checkedAt: sm.sample.label, status, joins: required.length, ...count(here), ...(open.length ? { notChecked: open.map(o => o.join) } : {}) };
    }, { fresh: true }));
    const summary = { ...count(said), ...(covered ? { acceptedProjectWide: { findings: covered, joins: said.filter(r => r.status === 'accepted').length } } : {}), ran, cached: hits, lanes: lanes.length, ms: Math.round(performance.now() - t0) };
    return { summary, families: familiesOut, session: sessionInfo(), results: said };
  });
}

export interface JoinProof {
  join: string;
  identity: string;
  motionKeys: string[];
  motionIncomplete?: string;
  status: 'proven' | 'collision' | 'unchecked' | 'pending'
  collisions?: { part: string; blocker: string; phase: string; at: number; reason?: string; mover: string; other: string; operation: string; operationIdentity: string }[]
  why?: string
}

const physicalJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => v instanceof Map ? [...v].sort(([a], [b]) => String(a).localeCompare(String(b))) : v instanceof Set ? [...v].sort() : v);
const physicalHash = (value: unknown): string => sha256(physicalJson(value));

function operationJson(given: Operation, kept: RotationTexts): string {
  const op = { ...given, present: presentOf(given), displaced: displacedOf(given) };
  const maps: Map<string, FrameRotation>[] = [];
  const slot = (m: Map<string, FrameRotation> | undefined): Map<string, FrameRotation> | string | undefined => {
    if (!(m instanceof Map) || m.size < ROTATIONS_KEPT_FROM) return m;
    maps.push(m);
    return `\u0000rotations ${maps.length - 1}\u0000`;
  };
  const shallow = { ...op, ...(op.rotations !== undefined ? { rotations: slot(op.rotations) } : {}), ...(op.concurrent ? { concurrent: op.concurrent.map(c => c.rotations !== undefined ? { ...c, rotations: slot(c.rotations) } : c) } : {}) };
  if (!maps.length) return physicalJson(op);
  let text = physicalJson(shallow);
  for (let i = 0; i < maps.length; i++) {
    const parts = text.split(JSON.stringify(`\u0000rotations ${i}\u0000`));
    if (parts.length !== 2) return physicalJson(op);
    text = `${parts[0] as string}${rotationsJson(maps[i] as Map<string, FrameRotation>, kept)}${parts[1] as string}`;
  }
  return text;
}
interface RotationTexts { orders: Map<string, string[]>; texts: WeakMap<FrameRotation, string> }
const ROTATIONS_KEPT_FROM = 16;
const rotationText = (r: FrameRotation, kept: RotationTexts): string => memoWeak(kept.texts, r, () => physicalJson(r));
function rotationsJson(rotations: Map<string, FrameRotation>, kept: RotationTexts): string {
  const keys = [...rotations.keys()];
  if (kept.orders.size > 512) kept.orders.clear();
  const sorted = into(kept.orders, keys.join('\u0000'), () => [...keys].sort((a, b) => String(a).localeCompare(String(b))));
  return `[${sorted.map(key => `[${JSON.stringify(key)},${rotationText(rotations.get(key) as FrameRotation, kept)}]`).join(',')}]`;
}

function physicalFacts<T extends object>(value: T | undefined): T | undefined {
  const fastener: unknown = value && 'fastener' in value ? (value as { fastener?: unknown }).fastener : undefined;
  const derived = typeof fastener === 'object' && fastener !== null && (fastener as { threadedOnto?: unknown }).threadedOnto !== undefined;
  if (!value || (!('directional' in value) && !derived)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'directional').map(([key, v]) => [key, derived && key === 'fastener' ? null : v])) as T;
}

function benchLocal(sm: SampleModel, op: Operation, digits?: number): Operation {
  const frame = sm.frames.get(op.instance);
  const at = frame?.kind === 'bench' ? frame.offset : null;
  if (!at || (digits === undefined && at[0] === 0 && at[1] === 0 && at[2] === 0)) return op;
  const v = (x: Vec3): Vec3 => digits === undefined ? x : roundVec(x, digits);
  const pose = (p: Pose): Pose => ({ ...p, offset: v(sub(p.offset, at)) });
  const weight = (w: number): number => digits === undefined ? w : round(w, digits);
  return {
    ...op, frame: v(sub(op.frame, at)), start: pose(op.start), end: pose(op.end), phases: op.phases.map(ph => ({ ...ph, from: pose(ph.from), to: pose(ph.to), weight: weight(ph.weight) })),
    ...(digits === undefined ? {} : { displaced: displacedOf(op).map(([id, x]) => [id, v(x)] as [string, Vec3]) }),
    ...(digits !== undefined && op.concurrent ? { concurrent: op.concurrent.map(c => ({ ...c, displaced: c.displaced.map(([id, x]) => [id, v(x)] as [string, Vec3]), phases: c.phases.map(ph => ({ ...ph, from: { ...ph.from, offset: v(ph.from.offset) }, to: { ...ph.to, offset: v(ph.to.offset) }, weight: weight(ph.weight) })) })) } : {}),
    ...(op.stack?.unstaged ? { stack: { ...op.stack, unstaged: v(sub(op.stack.unstaged, at)) } } : {})
  };
}
const partText = (project: Project, sm: SampleModel, catalog: Catalog, id: string): string => {
  const seat = sm.sample.seat?.(id), solids = catalog.solids.get(realOf(id)), missing = catalog.missing.get(id);
  const text = (): string => physicalJson({ id, seat: physicalFacts(seat), facts: physicalFacts(project.occ.get(id)), solids, missing, connections: project.connectionsOf?.get(id) ?? [] });
  return seat && solids && missing === undefined ? memoWeak(memoWeak(into(scopeNow().partTexts, id, () => new WeakMap()), seat, () => new WeakMap()), solids, text) : text();
};
export function operationIdentity(project: Project, sm: SampleModel, catalog: Catalog, played: Operation, everyRotation = false, asPlayed: false | 'played' | 'unit' = false): string {
  const op = asPlayed === 'played' ? played : asPlayed === 'unit' ? benchLocal(sm, played) : benchLocal(sm, played, 3);
  const hash = crypto.createHash('sha256');
  hash.update(`{"version":"operation-finding-1","checker":${JSON.stringify(CHECKER_VERSION)},"family":${JSON.stringify(sm.sample.family)},"config":${JSON.stringify(sm.sample.key)},"op":`)
    .update(operationJson(everyRotation ? op : ownRotations(op), scopeNow().rotationTexts))
    .update(`,"motionKeys":${physicalJson(piecesOf(asPlayed ? played : op).map(piece => situationOf(project, sm, catalog, piece).key?.key ?? null))},"parts":[`);
  [...new Set([...op.movers, ...op.present])].sort().forEach((id, i) => { hash.update(`${i ? ',' : ''}${partText(project, sm, catalog, id)}`); });
  return hash.update(']}').digest('hex');
}
interface OperationNames { identity: string; former: () => string[] }
const operationNames = (project: Project, sm: SampleModel, catalog: Catalog, op: Operation): OperationNames => memoWeak(memoWeak(memoWeak(scopeNow().operations, op, () => new WeakMap()), catalog, () => new WeakMap()), sm, () => {
  const of = (which: Operation, every: boolean, way: false | 'played' | 'unit' = false): string => operationIdentity(project, sm, catalog, which, every, way);
  const identity = of(op, false), before = beforeLoweredFlexure(op);
  const former = (): string[] => {
    const played = sm.frames?.get(op.instance)?.kind === 'bench' ? (['played', 'unit'] as const).flatMap(way => [of(op, false, way), of(op, true, way), ...(before ? [of(before, true, way)] : [])]) : [];
    return [...new Set([of(op, true), ...(before ? [of(before, true)] : []), ...played])].filter(id => id !== identity);
  };
  const scope = scopeNow();
  let known: string[] | undefined;
  return { identity, former: () => known ??= proofScope.run(scope, former) };
});

const olderNames = new WeakMap<object, () => string[]>();
const olderNamesOf = (named: object): string[] => olderNames.get(named)?.() ?? [];

export const physicalIdentity = (model: GraphModel, sm: SampleModel, join: string, motionKeys: readonly string[] = []): string =>
  physicalHash([CHECKER_VERSION, model.project.dataset, sm.sample.family, join, motionKeys, guidedPieces(sm, join).map(({ op, movers, phases }) => [movers, phases, displacedOf(op)])]);

export interface PhysicalIssue {
  code: 'SWEEP_COLLISION' | 'CAD_GEOMETRY_GAP';
  join: string;
  sample: string;
  identity: string;
  proofIdentity: string;
  motionKeys: string[];
  message: string
  parts: string[];
  operation?: string;
  phase?: string;
  at?: number;
  operationIdentity?: string;
  formerIdentities?: string[];
  contactReason?: string
}
const earliestName = (issue: PhysicalIssue): string => physicalHash([
  { join: issue.join, sample: issue.sample, proofIdentity: issue.proofIdentity, motionKeys: issue.motionKeys },
  { code: issue.code, parts: issue.parts, ...(issue.operation !== undefined ? { operation: issue.operation } : {}), ...(issue.phase !== undefined ? { phase: issue.phase } : {}), ...(issue.at !== undefined ? { at: issue.at } : {}) },
]);
type Unnamed = Omit<PhysicalIssue, 'identity'>;
const findingName = (issue: Unnamed): string => physicalHash(issue.code === 'SWEEP_COLLISION'
  ? ['operation-finding-1', issue.join, issue.sample, issue.operationIdentity, issue.code, issue.parts, issue.operation, issue.phase, issue.at, issue.contactReason ?? null]
  : [issue.join, issue.sample, issue.proofIdentity, issue.code]);
export const physicalIssues = (rows: ReturnType<typeof proofOf>): PhysicalIssue[] => rows.flatMap(({ checkedAt: sample, joins }) => joins.flatMap(proof => {
  const { join, status, motionKeys, collisions = [], motionIncomplete, why } = proof;
  if (status === 'proven') return [];
  const at = { join, sample, motionKeys, proofIdentity: proof.identity };
  const gap = (message: string): PhysicalIssue => { const issue: Unnamed = { ...at, code: 'CAD_GEOMETRY_GAP', parts: [], message }; return { ...issue, identity: findingName(issue) }; };
  return [
    ...collisions.map((c): PhysicalIssue => {
      const issue: Unnamed = { ...at, code: 'SWEEP_COLLISION', parts: [c.mover, c.other], operation: c.operation, phase: c.phase, at: c.at, operationIdentity: c.operationIdentity, ...(c.reason ? { contactReason: c.reason } : {}), message: `${c.part} meets ${c.blocker} during ${c.phase} at ${c.at}${c.reason ? ': ' + c.reason : ''}` };
      const named = { ...issue, identity: findingName(issue) };
      olderNames.set(named, () => olderNamesOf(c).map(operationIdentity => findingName({ ...issue, operationIdentity })));
      return named;
    }),
    ...(status !== 'collision' ? [gap(why ?? `Motion proof is ${status}`)] : motionIncomplete ? [gap(motionIncomplete)] : []),
  ];
}));

export interface AcceptanceLookup {
  accepted: ReadonlyMap<string, ReadonlyMap<string, { index: number; acceptance: Acceptance }>>;
  witnesses: () => ReadonlyMap<string, readonly PhysicalIssue[]>
}
function byName(seen: readonly PhysicalIssue[]): Map<string, PhysicalIssue[]> {
  const out = new Map<string, PhysicalIssue[]>();
  for (const old of seen) for (const name of new Set([old.identity, ...(old.operationIdentity ? [findingName(old)] : [])])) into(out, `${old.code}|${name}`, () => []).push(old);
  return out;
}
export function acceptanceLookup(model: GraphModel): AcceptanceLookup {
  const accepted = new Map(model.graph.joins.flatMap(({ id, intent }) => intent?.acceptances?.length ? [[id, new Map(intent.acceptances.map((acceptance, index) => [`${acceptance.code}|${acceptance.identity}`, { index, acceptance }] as const).reverse())] as const] : []));
  let seen: Map<string, PhysicalIssue[]> | undefined;
  return { accepted, witnesses: () => seen ??= byName(physicalAcceptanceEvidence(model.graph.dataset, model.project.root)) };
}
export function acceptedPhysicalIssue(model: GraphModel, issue: PhysicalIssue, lookup = acceptanceLookup(model)): { acceptance: Acceptance; acceptanceEvidence?: PhysicalIssue } | null {
  const accepted = issue.code === 'CAD_GEOMETRY_GAP' ? undefined : lookup.accepted.get(issue.join), under = (name: string) => accepted?.get(`${issue.code}|${name}`), own = under(issue.identity);
  if (!accepted || own) return own ? { acceptance: own.acceptance } : null;
  const former = issue.formerIdentities ?? olderNamesOf(issue), itself: PhysicalIssue = former.length ? { ...issue, formerIdentities: former } : issue;
  const older = former.map((name): [string, PhysicalIssue] => [name, itself]);
  for (const name of [issue.identity, ...former]) for (const old of lookup.witnesses().get(`${issue.code}|${name}`) ?? []) older.push(...(old.identity === issue.identity ? old.formerIdentities ?? [] : []).map((was): [string, PhysicalIssue] => [was, old]), [earliestName(old), old]);
  const hits = older.flatMap(([name, acceptanceEvidence]) => { const hit = under(name); return hit ? [{ ...hit, acceptanceEvidence }] : []; }).sort((a, b) => a.index - b.index);
  return hits[0] ? { acceptance: hits[0].acceptance, acceptanceEvidence: hits[0].acceptanceEvidence } : null;
}
function projectAcceptanceOf(model: GraphModel, issue: Pick<PhysicalIssue, 'code' | 'parts'>): ProjectAcceptance | null {
  if (issue.code !== 'SWEEP_COLLISION' || !model.graph.acceptances?.length) return null;
  const names = issue.parts.map(id => nameOf(model.project, realOf(id)));
  return model.graph.acceptances.find(r => r.components.some(c => names.some(name => globMatch(c, name)))) ?? null;
}
export function acceptedBy(model: GraphModel, issue: PhysicalIssue, lookup?: AcceptanceLookup): Said | null {
  const own = acceptedPhysicalIssue(model, issue, lookup);
  const wide = own ? null : projectAcceptanceOf(model, issue);
  return own ? saidOf(own.acceptance) : wide ? saidProjectWide(wide) : null;
}
const saidProjectWide = (wide: ProjectAcceptance): Said => ({ reason: wide.reason, projectWide: { name: wide.name, by: wide.by, on: wide.on } });
export interface Said {
  reason?: string;
  decision?: string;
  projectWide?: Pick<ProjectAcceptance, 'name' | 'by' | 'on'>
}
export const saidOf = (a: Acceptance): Said => ({ ...(a.reason ? { reason: a.reason } : {}), ...(a.decision ? { decision: a.decision } : {}) });

interface PieceProof {
  key?: string;
  open: boolean;
  gap?: string;
  collisions: { mover: string; other: string; phase: string; at: number; reason?: string }[]
}
function proofOfPiece(project: Project, sm: SampleModel, catalog: Catalog, asked: Piece): PieceProof {
  const situation = situationOf(project, sm, catalog, asked), { piece, spec, key: k } = situation;
  return memoWeak(scopeNow().proofs, situation, () => {
    if (!k) return { open: true, gap: `Required CAD solids are unavailable: ${missingSolidsText(project, sm, catalog, piece, spec)}`, collisions: [] };
    const answer = sweepsAny(k) ? keptAnswer(project.dataset, k) : null;
    if (!answer) return { key: k.key, open: sweepsAny(k), collisions: [] };
    const settled = answer.status === 'clear' || answer.findings.length > 0, plan = startPlan(sm, piece, spec, k, answer), start = plan && readAnswer(project.dataset, plan.key) as StartStored | null;
    return {
      key: k.key, open: !settled || !!plan && !start?.inside, ...(settled ? {} : { gap: 'The kept answer does not establish clearance' }), collisions: [
        ...nearestFirst(answer.findings).map(f => ({ mover: k.movers[f.m] ?? '', other: k.partners[f.p] ?? '', phase: piece.phases[f.phase]?.label ?? String(f.phase), at: f.at, ...(f.reason ? { reason: f.reason } : {}) })),
        ...(plan && start?.inside ? startFindings(project, piece, plan.start, startKept(k, start)) : []).map(f => ({ mover: f.mover, other: f.blocker, phase: f.phase, at: f.atMm, ...(f.reason ? { reason: f.reason } : {}) })),
      ]
    };
  });
}
function proofOfJoin(project: Project, sm: SampleModel, catalog: Catalog, join: string, bench: ReturnType<typeof benchCrossings>, uncheckedWhy: string | undefined): Omit<JoinProof, 'identity'> {
  const collisions: NonNullable<JoinProof['collisions']> = [], pieces = guidedPieces(sm, join).map(piece => ({ op: piece.op, ...proofOfPiece(project, sm, catalog, piece) }));
  const add = (op: Operation, c: Omit<(typeof collisions)[number], 'operation' | 'operationIdentity'>): void => {
    const { identity, former } = operationNames(project, sm, catalog, op);
    const collision = { ...c, operation: op.key, operationIdentity: identity };
    olderNames.set(collision, former);
    collisions.push(collision);
  };
  for (const piece of pieces) for (const c of piece.collisions) add(piece.op, { part: nameOf(project, c.mover), blocker: nameOf(project, c.other), ...c });
  for (const c of bench.crossings) {
    const f = benchFinding(project, c, checkPhases(c.op));
    add(c.op, { part: f.moverPart, blocker: f.blockerPart, mover: f.mover, other: f.blocker, phase: f.phase, at: f.atMm, ...(f.reason ? { reason: f.reason } : {}) });
  }
  const open = bench.undecided.size > 0 || pieces.some(piece => piece.open), why = uncheckedWhy ?? pieces.flatMap(piece => piece.gap ?? []).at(-1) ?? (bench.undecided.size ? benchUndecided(project, [...bench.undecided.values()]) : undefined);
  return {
    join, motionKeys: pieces.flatMap(piece => piece.key ?? []), ...(open ? { motionIncomplete: why ?? 'A required piece has no current motion proof' } : {}),
    ...(collisions.length ? { status: 'collision', collisions } : !open ? { status: 'proven' } : why ? { status: 'unchecked', why } : { status: 'pending' }),
  };
}
export function proofOf(project: Project, model: GraphModel, unchecked: ReadonlyMap<string, string> = new Map(), catalogOf: (sm: SampleModel) => Catalog | null = sm => knownCatalog(project, geometrySample(sm)), only?: string | ReadonlySet<string>, onlyFamilies?: ReadonlySet<string>): { family: string; checkedAt: string; joins: JoinProof[] }[] {
  const wanted = typeof only === 'string' ? new Set([only]) : only, grounds = groundFacesOf(model), held = handJoins(model.graph);
  return withProofScope(() => [...new Set(model.samples.map(m => m.sample.family))].flatMap(id => {
    const sm = !onlyFamilies || onlyFamilies.has(id) ? familyCheck(project, model, id) : null;
    if (!sm) return [];
    const family = familyLabel(id), catalog = catalogOf(sm), joins = model.walk.filter(join => {
      const node = sm.nodes.get(join);
      return (!wanted || wanted.has(join)) && !!node?.exists && node.join.verb !== 'given' && node.join.verb !== 'reference';
    });
    return [{
      family, checkedAt: sm.sample.label, joins: joins.map((join): JoinProof => {
        const why = unchecked.get(`${family}|${join}`), named = (proof: Omit<JoinProof, 'identity'>): JoinProof => ({ ...proof, get identity() { return physicalIdentity(model, sm, join, proof.motionKeys); } });
        if (!catalog) return named({ join, motionKeys: [], status: why === undefined ? 'pending' : 'unchecked', why: why ?? `${sm.sample.label}: its CAD solids have not been read yet (a proof reads them)` });
        return named(proofOfJoin(project, sm, catalog, join, held.has(join) ? { crossings: [], undecided: new Map() } : benchCrossings(sm, standingIn(sm, catalog), join, grounds.get(join)), why));
      })
    }];
  }));
}

export const testing = {
  byName, earliestName, olderNamesOf,
  absentParts, phasePairs, readWorkingBoxes, sweepWith, startInside, startPairs, startReason, poseBox, sweptBoxOver, turnReach, distances, piecesOf, keptAnswer, guidedPieces,
  specOf: (project: Project, catalog: Catalog, op: Operation) => specOf(project, catalog, { op, movers: op.movers, phases: checkPhases(op) }),
  mover: (g: BuildGeometry, hinge: HingeFrame | null, rotations?: Map<string, FrameRotation>) => createMover(g, hinge, rotations),
  keyOf: (project: Project, sm: SampleModel, catalog: Catalog, op: Operation, movers: string[]) => situationOf(project, sm, catalog, { op, movers, phases: checkPhases(op) }).key,
  startSpecOf: (sm: SampleModel, piece: Piece, spec: SweepSpec) => startSpecOf(sm, piece, spec),
  startPlan: (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece, answer: StoredAnswer) => {
    const at = situationOf(project, sm, catalog, piece);
    return at.key ? startPlan(sm, at.piece, at.spec, at.key, answer) : null;
  },
  pieceKey: (project: Project, sm: SampleModel, catalog: Catalog, piece: Piece) => situationOf(project, sm, catalog, piece).key,
};

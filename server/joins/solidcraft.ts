import { AsyncLocalStorage } from 'node:async_hooks';
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type CollisionProxy, STANDARD_COMPONENTS_ENV, collisionProxyPath, collisionProxyStamp, designFromPart, readCatalogue, readCollisionProxies } from '../../pipeline/standard_components.ts';
import { NATIVE_LIBRARY_INDEX, cadSourceOccurrences, nativeCadLibraryIndexPath, readNativeCadLibrarySources } from '../cad_source_identity.ts';
import { CAD_SOURCES_FILE, readCadSources } from '../cad_sources.ts';
import { present } from '../checked.ts';
import { projectFolder } from '../dataset_documents.ts';
import { readGlbChunks } from '../glb.ts';
import type { Mat } from '../numeric.ts';
import { defaultStateRoot } from '../studio_local_state.ts';
import { withLock } from './locks.ts';
import type { Pose } from './operations.ts';
import { type Project, type Sample, type Seat, BUILDER_ROOT, fileStamp } from './project.ts';
import { type SplitIndex, STEP_SLICE_FORMAT, sliceStep, splitStep } from './stepslice.ts';
import { addTo, atomicWriteFile, errMsg, into, isRecord, pushTo, realOf, sha256 } from './util.ts';
import { type Box, type Vec3, invertRigid, len, mul, sub, transformBox } from './vec.ts';
import { multiply } from '../../core/step-assembly/step-structure.ts';
import { type FrameRotation, IDENTITY, matrixQuaternion, turnMatrix } from './working.ts';

type Json = Record<string, unknown>;
export class GeometryUnavailable extends Error {}

export function remainingMs(deadline: number | undefined, cap = 1800000): number {
  if (deadline === undefined) return cap;
  const left = deadline - performance.now();
  if (!Number.isFinite(left) || left <= 0) throw new GeometryUnavailable('request budget expired during CAD geometry work');
  return Math.min(left, cap);
}

const ramStartGb = (): number => Number(process.env['JOINS_RAM_START_GB'] ?? 4);
const ramFloorGb = (): number => Number(process.env['JOINS_RAM_FLOOR_GB'] ?? 3.5);
const availableGb = (): number => os.freemem() / 2 ** 30;
const isIdentityMat = (m: Mat, tol = 1e-9): boolean => m.every((row, i) => row.every((v, j) => Math.abs(v - (i === j ? 1 : 0)) < tol));
const frameMatrix = (rotation: Mat, translation: Vec3): Mat => [[...(rotation[0] ?? []), translation[0]], [...(rotation[1] ?? []), translation[1]], [...(rotation[2] ?? []), translation[2]], [0, 0, 0, 1]];
const splitFrame = (frame: Mat): { rotation: Mat; translation: Vec3 } => ({ rotation: [0, 1, 2].map(i => [0, 1, 2].map(j => frame[i]?.[j] ?? 0)), translation: [frame[0]?.[3] ?? 0, frame[1]?.[3] ?? 0, frame[2]?.[3] ?? 0] });
const boxFromSix = (b: readonly number[]): Box => ({ min: [b[0] ?? 0, b[1] ?? 0, b[2] ?? 0], max: [b[3] ?? 0, b[4] ?? 0, b[5] ?? 0] });
const rotT = (R: Mat, v: Vec3): Vec3 => [0, 1, 2].map(j => (R[0]?.[j] ?? 0) * v[0] + (R[1]?.[j] ?? 0) * v[1] + (R[2]?.[j] ?? 0) * v[2]) as Vec3;
const stampCached = <T>(cache: Map<string, { stamp: string; value: T }>, file: string, read: (file: string) => T): T => {
  const stamp = fileStamp(file), known = cache.get(file);
  if (known?.stamp === stamp) return known.value;
  const value = read(file);
  cache.set(file, { stamp, value });
  return value;
};
const requireOk = (answer: Json, what: string): Json => {
  if (answer['ok'] !== true) throw new GeometryUnavailable(`${what} failed: ${String(answer['error'] ?? 'no answer')}`);
  return answer;
};
function onJsonLines(stream: NodeJS.ReadableStream, handle: (reply: Json) => void): void {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      if (line.trim()) try { handle(JSON.parse(line) as Json); } catch {}
    }
  });
}

function solidcraftCli(): string {
  const cli = process.env['SOLIDCRAFT_CLI'] ?? '';
  if (!cli) throw new GeometryUnavailable('SOLIDCRAFT_CLI is not set: the path of solidcraft-cli');
  if (!fs.existsSync(cli)) throw new GeometryUnavailable(`SOLIDCRAFT_CLI ${cli} does not exist`);
  return cli;
}
export const mcpArgs = (allowPaths: readonly string[]): string[] => ['mcp', '--headless', ...allowPaths.flatMap(p => ['--allow-path', p])];
export function cadSourceRoot(): string {
  const root = process.env['JOINS_CAD_SOURCE_ROOT'] ?? process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '';
  if (!root) throw new GeometryUnavailable('JOINS_CAD_SOURCE_ROOT (or STUDIO_CAD_SOURCE_ROOT) is not set: the folder of <station>/<row>@v<version>.step CAD sources');
  return root;
}

export class SolidCraftProcess {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, (reply: Json) => void>();
  private next = 0; private dead: string | null = null; private stderr = '';
  workDir: string | null = null; calls = 0; busyMs = 0;

  private constructor(proc: ChildProcessWithoutNullStreams) {
    this.proc = proc;
    onJsonLines(proc.stdout, reply => {
      const id = Number(reply['id']);
      const done = this.waiting.get(id);
      if (done) {
        this.waiting.delete(id);
        done(reply);
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      if (this.workDir) return;
      this.stderr += chunk;
      for (const part of this.stderr.split(/,| and /)) {
        const folder = part.trim().replace(/^\\\\\?\\/, '');
        if (/solidcraft-mcp-/.test(folder)) {
          this.workDir = folder;
          break;
        }
      }
    });
    const fail = (why: string): void => {
      this.dead = why;
      for (const done of this.waiting.values()) done({ error: { message: why } });
      this.waiting.clear();
    };
    proc.on('exit', code => fail(`SolidCraft exited (${String(code)})`));
    proc.on('error', error => fail(`SolidCraft could not run: ${error.message}`));
  }

  static async start(allowPaths: string[], timeoutMs = 60000): Promise<SolidCraftProcess> {
    if (availableGb() < ramStartGb()) throw new GeometryUnavailable(`available memory ${availableGb().toFixed(2)} GB is under the ${ramStartGb()} GB needed to start SolidCraft`);
    remainingMs(performance.now() + timeoutMs, timeoutMs);
    const proc = spawn(solidcraftCli(), mcpArgs(allowPaths), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const client = new SolidCraftProcess(proc);
    try {
      await client.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'monolith-joins', version: '1' } }, timeoutMs);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    } catch (error) {
      client.kill(`SolidCraft did not initialize: ${errMsg(error)}`);
      throw error instanceof GeometryUnavailable ? error : new GeometryUnavailable(String(error));
    }
    return client;
  }

  get alive(): boolean { return this.dead === null; }
  get pid(): number | undefined { return this.proc.pid; }

  async rpc(method: string, params: Json, timeoutMs = 300000): Promise<Json> {
    if (this.dead) throw new GeometryUnavailable(this.dead);
    const id = ++this.next, t0 = performance.now();
    this.calls++;
    const reply = await new Promise<Json>((resolve, reject) => {
      const stop = (reason: string, fallback: string): void => {
        clearTimers();
        this.kill(reason);
        reject(new GeometryUnavailable(this.dead ?? fallback));
      };
      const timer = setTimeout(() => stop(`SolidCraft did not answer ${method} within the request budget`, 'timeout'), timeoutMs);
      const watch = setInterval(() => {
        if (availableGb() < ramFloorGb()) stop(`available memory fell to ${availableGb().toFixed(2)} GB, under the floor of ${ramFloorGb()} GB`, 'memory floor');
      }, 200);
      const clearTimers = (): void => {
        clearInterval(watch);
        clearTimeout(timer);
      };
      this.waiting.set(id, r => {
        clearTimers();
        resolve(r);
      });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    this.busyMs += performance.now() - t0;
    const trace = process.env['JOINS_TRACE'];
    if (trace) {
      const args = isRecord(params['arguments']) ? params['arguments'] : {};
      const cmds = Array.isArray(args['commands']) ? args['commands'] as Json[] : null;
      const what = cmds ? cmds.map(c => String(c['command'])).join(',') : String(args['command'] ?? params['name'] ?? method);
      const pairs = cmds ? cmds.filter(c => c['command'] === 'inspect.measure').map(c => ((isRecord(c['params']) && Array.isArray(c['params']['items']) ? c['params']['items'] as Json[] : []).map(x => String(x['name'] ?? '')).join(' x '))) : [];
      fs.appendFileSync(trace, JSON.stringify({ at: new Date().toISOString(), what: what.slice(0, 300), ms: Math.round(performance.now() - t0), ...(pairs.length ? { pairs } : {}) }) + '\n');
    }
    if (isRecord(reply['error'])) throw new GeometryUnavailable(String(reply['error']['message'] ?? 'SolidCraft error'));
    return isRecord(reply['result']) ? reply['result'] : {};
  }

  async tool(name: string, args: Json, timeoutMs?: number): Promise<unknown> {
    const result = await this.rpc('tools/call', { name, arguments: args }, timeoutMs);
    const blocks = Array.isArray(result['content']) ? result['content'] as Json[] : [];
    const text = blocks[0] && typeof blocks[0]['text'] === 'string' ? blocks[0]['text'] : '';
    let value: unknown = text;
    try { value = JSON.parse(text); } catch {}
    if (result['isError']) throw new Error(`${name}: ${typeof value === 'string' ? value : JSON.stringify(value).slice(0, 400)}`);
    return value;
  }

  async execute(command: string, params: Json, timeoutMs?: number): Promise<Json> {
    const value = await this.tool('execute', { command, params, verbose: false }, timeoutMs);
    if (!isRecord(value)) throw new Error(`${command}: ${String(value).slice(0, 400)}`);
    return value;
  }

  async batch(commands: { command: string; params: Json }[], timeoutMs?: number): Promise<Json[]> {
    if (!commands.length) return [];
    const value = await this.tool('batch', { commands }, timeoutMs);
    if (!isRecord(value) || value['ok'] !== true) throw new Error(`batch failed: ${JSON.stringify(value).slice(0, 600)}`);
    return (Array.isArray(value['results']) ? value['results'] : []) as Json[];
  }

  kill(reason: string): void {
    if (!this.dead) this.dead = reason;
    try { this.proc.kill(); } catch {}
  }
  async close(): Promise<void> {
    if (this.dead) return;
    this.proc.stdin.end();
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => {
        this.kill('closed');
        resolve();
      }, 5000);
      this.proc.on('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

export interface BuildGeometry {
  buildKey: string;
  sourceHash: string;
  files: string[]
  occurrence: Map<string, { occ: number; occs?: number[]; bodies: string[] }>;
  unmapped: string[];
  unmappedWhy: Map<string, string>
  rotation: Mat;
  translation: Vec3;
  residualMm: number;
  fitted: boolean;
  loadMs: number;
  flattenMs: number;
  insertMs: number
  meshKey: string;
  meshed: Set<string>;
  meshGen: number;
  meshMs: number;
  boundCalls: number
}

interface SourcePart {
  file: string;
  path: string;
  without?: string[];
  names?: string[];
  local?: number[];
  partFrame?: number[];
  transform?: number[]
}
export type RequestedPart = Omit<SourcePart, 'file'> & { id: string };
const pathKey = (part: Pick<SourcePart, 'path' | 'without'>): string => part.without ? `${part.path}-${JSON.stringify(part.without)}` : part.path;
function boundBelow(bound: readonly (readonly [file: string, path: string])[]): (file: string, at: string) => { without?: string[] } {
  const below = new Map<string, Set<string>>(bound.map(([file, at]) => [`${file}\0${at}`, new Set()]));
  for (const [file, at] of bound) for (let cut = at.indexOf('+'); cut >= 0; cut = at.indexOf('+', cut + 1)) below.get(`${file}\0${at.slice(0, cut)}`)?.add(at);
  return (file, at) => {
    const without = [...below.get(`${file}\0${at}`) ?? []].sort();
    return without.length ? { without } : {};
  };
}
export function sourcePartsRequest(parts: RequestedPart[]): { occ: Record<string, string>; without?: Record<string, string[]>; named: Record<string, string[]>; local: Record<string, number[]>; partFrames?: Record<string, number[]>; transforms?: Record<string, number[]> } {
  return {
    occ: Object.fromEntries(parts.filter(p => !p.names && !p.local).map(p => [p.id, p.path])),
    ...(parts.some(p => p.without) ? { without: Object.fromEntries(parts.flatMap(p => p.without ? [[p.id, p.without]] : [])) } : {}),
    named: Object.fromEntries(parts.filter(p => p.names).map(p => [p.id, p.names as string[]])),
    local: Object.fromEntries(parts.filter(p => p.local).map(p => [p.id, p.local as number[]])),
    ...(parts.some(p => p.partFrame) ? { partFrames: Object.fromEntries(parts.flatMap(p => p.partFrame ? [[p.id, p.partFrame]] : [])) } : {}),
    ...(parts.some(p => p.transform) ? { transforms: Object.fromEntries(parts.filter(p => p.transform).map(p => [p.id, present(p.transform, 'required scene asset value')])) } : {}),
  };
}

type ProxyCandidate = { proxy: CollisionProxy; designFromPart: Mat };
type ProxyIndex = { stamp: string; byStepSha: Map<string, ProxyCandidate>; byRawSha: Map<string, ProxyCandidate>; byFingerprint: Map<string, ProxyCandidate[]>; byLineageComp: Map<string, ProxyCandidate[]> };
let cachedProxyIndex: ProxyIndex | null = null;
const proxyKeys = new Map<string, string>();
const partLibraryCache = new Map<string, { stamp: string; fingerprints: Map<string, string> }>();
const nonEmptyIndex = (idx: ProxyIndex): ProxyIndex | null => idx.byStepSha.size || idx.byRawSha.size || idx.byFingerprint.size || idx.byLineageComp.size ? idx : null;

function collisionIndex(): ProxyIndex | null {
  const stamp = collisionProxyStamp();
  if (cachedProxyIndex?.stamp === stamp) return nonEmptyIndex(cachedProxyIndex);
  const proxies = readCollisionProxies(), catalogue = readCatalogue();
  const byStepSha = new Map<string, ProxyCandidate>(), byRawSha = new Map<string, ProxyCandidate>();
  const byFingerprint = new Map<string, ProxyCandidate[]>();
  const byLineageComp = new Map<string, ProxyCandidate[]>();
  const lineageEntries = new Map<string, Set<string>>();
  for (const [id, rec] of Object.entries(catalogue)) if (rec.source?.lineage && rec.sourceComponentId) addTo(lineageEntries, `${rec.source.lineage}\0${rec.sourceComponentId}`, rec.fingerprint || id);
  for (const [id, proxy] of Object.entries(proxies)) {
    const rec = catalogue[id];
    if (!rec || !proxy?.step || !proxy.sha256 || proxy.boundsMm?.length !== 6) continue;
    const rawMat: Mat = [...designFromPart(rec).map(row => [...row]), [0, 0, 0, 1]];
    const item: ProxyCandidate = { proxy, designFromPart: isIdentityMat(rawMat) ? IDENTITY : rawMat };
    if (rec.sha256?.step) byStepSha.set(rec.sha256.step, item);
    if (rec.rawFusionSha256?.step) byRawSha.set(rec.rawFusionSha256.step, item);
    if (rec.fingerprint) pushTo(byFingerprint, rec.fingerprint, item);
    if (rec.source?.lineage && rec.sourceComponentId) {
      const k = `${rec.source.lineage}\0${rec.sourceComponentId}`;
      if ((lineageEntries.get(k)?.size ?? 0) === 1) pushTo(byLineageComp, k, item);
    }
  }
  return nonEmptyIndex(cachedProxyIndex = { stamp, byStepSha, byRawSha, byFingerprint, byLineageComp });
}

function readGlbPartLibrary(glbFile: string): Json | null {
  const fd = fs.openSync(glbFile, 'r'), head = Buffer.alloc(20);
  try {
    const size = fs.fstatSync(fd).size;
    if (size < 20 || fs.readSync(fd, head, 0, 20, 0) !== 20) return null;
    const jlen = head.readUInt32LE(12);
    if (jlen <= 0 || jlen > Math.min(size - 20, 64 << 20)) return null;
    const buf = Buffer.alloc(20 + jlen);
    head.copy(buf);
    if (fs.readSync(fd, buf, 20, jlen, 20) !== jlen) return null;
    const doc = JSON.parse(new TextDecoder().decode(readGlbChunks(buf, { requireVersion: 2 }).json)) as Json;
    const pl = isRecord(doc['asset']) && isRecord(doc['asset']['extras']) && isRecord(doc['asset']['extras']['partLibrary']) ? doc['asset']['extras']['partLibrary']['parts'] : null;
    return isRecord(pl) ? pl : null;
  } catch { return null; } finally { fs.closeSync(fd); }
}

function partLibraryFingerprints(folder: string): ReadonlyMap<string, string> {
  const glbFile = path.join(folder, 'shared.glb');
  const manifestFile = path.join(folder, 'manifest.json');
  const stamp = `${fileStamp(glbFile)}|${fileStamp(manifestFile)}`;
  const known = partLibraryCache.get(folder);
  if (known?.stamp === stamp) return known.fingerprints;
  const fingerprints = new Map<string, string>();
  if (fs.existsSync(glbFile) && fs.existsSync(manifestFile)) {
    try {
      const pl = readGlbPartLibrary(glbFile);
      if (pl) {
        const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Json;
        for (const variant of Object.values(manifest)) if (isRecord(variant) && Array.isArray(variant['parts'])) for (const p of variant['parts'] as Json[]) {
          const occId = typeof p['occId'] === 'string' ? p['occId'] : '';
          const comp = typeof p['comp'] === 'string' ? p['comp'] : '';
          const fp = pl[comp] ?? pl[comp.split('__')[0] ?? ''];
          if (occId && typeof fp === 'string') fingerprints.set(occId, fp);
        }
      }
    } catch { fingerprints.clear(); }
  }
  partLibraryCache.set(folder, { stamp, fingerprints });
  return fingerprints;
}

function proxyBoxFits(bounds: readonly number[], frame: Mat, local: Box | undefined): boolean {
  if (!local || bounds.length !== 6) return false;
  const box = transformBox(frame, boxFromSix(bounds));
  return [0, 1, 2].every(i => Math.abs((box.min[i] ?? 0) - (local.min[i] ?? 0)) <= 0.1 && Math.abs((box.max[i] ?? 0) - (local.max[i] ?? 0)) <= 0.1);
}

function pickCollisionProxy(project: Project, seat: Seat | undefined, sha256: string | undefined, fingerprint: string | undefined, lineageKey: string | undefined): { file: string; local: number[]; partFrame?: number[] } | null {
  const idx = seat ? collisionIndex() : null;
  if (!seat || !idx) return null;
  let chosen: { proxy: CollisionProxy; frame: Mat } | null = null;
  for (const [cand, frameOf] of [[sha256 ? idx.byStepSha.get(sha256) : undefined, () => IDENTITY], [sha256 ? idx.byRawSha.get(sha256) : undefined, (c: ProxyCandidate) => c.designFromPart]] as const) {
    if (!chosen && cand && (!seat.local || proxyBoxFits(cand.proxy.boundsMm, frameOf(cand), seat.local))) chosen = { proxy: cand.proxy, frame: frameOf(cand) };
  }
  if (!chosen) {
    const fitted = new Map<string, { proxy: CollisionProxy; frame: Mat }>();
    for (const c of (fingerprint ? idx.byFingerprint.get(fingerprint) : undefined) ?? (lineageKey ? idx.byLineageComp.get(lineageKey) : undefined) ?? []) {
      const frame = proxyBoxFits(c.proxy.boundsMm, IDENTITY, seat.local) ? IDENTITY : proxyBoxFits(c.proxy.boundsMm, c.designFromPart, seat.local) ? c.designFromPart : null;
      if (frame) fitted.set(`${c.proxy.sha256}|${frame === IDENTITY ? 'I' : frame.flat().map(v => Math.round(v * 1e6)).join(',')}`, { proxy: c.proxy, frame });
    }
    if (fitted.size === 1) chosen = [...fitted.values()][0] ?? null;
  }
  const file = chosen ? collisionProxyPath(chosen.proxy.step, chosen.proxy.sha256, path.join(defaultStateRoot(project.root), 'joins', 'collision')) : null;
  if (!chosen || !file) return null;
  proxyKeys.set(file, `standard-components/${chosen.proxy.step}`);
  return { file, local: seat.world.flat(), ...(chosen.frame === IDENTITY ? {} : { partFrame: chosen.frame.flat() }) };
}

function requireSourceFile(files: Set<string>, target: string, sha256: string, missingMessage: string, shaMessage: string): void {
  if (files.has(target)) return;
  if (!fs.existsSync(target)) throw new GeometryUnavailable(missingMessage);
  if (fileSha(target) !== sha256) throw new GeometryUnavailable(shaMessage);
  files.add(target);
}

function resolveProxyFiles(project: Project, build: Sample, files: Set<string>, source: Map<string, SourcePart>, id: string, spec: { target: string; sha256: string; fingerprint?: string; lineageKey?: string; missingMessage: string; shaMessage: string; useProxy: boolean }): void {
  const seat = build.seat(id);
  const proxy = spec.useProxy ? pickCollisionProxy(project, seat, spec.sha256, spec.fingerprint, spec.lineageKey) : null;
  if (proxy) {
    files.add(proxy.file);
    source.set(id, { file: proxy.file, path: '', local: proxy.local, ...(proxy.partFrame ? { partFrame: proxy.partFrame } : {}) });
    return;
  }
  requireSourceFile(files, spec.target, spec.sha256, spec.missingMessage, spec.shaMessage);
  if (seat) source.set(id, { file: spec.target, path: '', local: seat.world.flat() });
}

export function buildSources(project: Project, build: Sample, requested: Iterable<string> = build.occIds): { files: string[]; source: Map<string, SourcePart>; inputs?: string[] } {
  const requestedIds = [...new Set([...requested].map(realOf))];
  const partnerBuilds = new Map<string, ReturnType<typeof buildSources>>();
  const partnerParts = (id: string) => {
    const known = partnerBuilds.get(id);
    if (known) return known;
    const partner = project.partners?.get(id);
    if (!partner) throw new GeometryUnavailable(`the parts shared by ${id} need its project`);
    const wanted = new Set(requestedIds.flatMap(item => { const from = project.occ.get(item)?.narration?.source; return from && 'project' in from && from.project === id ? [from.occId] : []; }));
    const sample = partner.samples.find(item => !item.geometry && [...wanted].every(occId => item.occIds.has(occId)));
    if (!sample) throw new GeometryUnavailable(`no build of ${id} holds every part it shares here`);
    const made = buildSources(partner, { ...sample, occIds: wanted, seat: occId => sample.seat(occId) }, wanted);
    partnerBuilds.set(id, made);
    return made;
  };
  const withNarration = (result: { files: string[]; source: Map<string, SourcePart>; inputs?: string[] }) => {
    const files = new Set(result.files), source = result.source;
    for (const id of requestedIds) {
      const occurrence = project.occ?.get(id), narration = occurrence?.narration;
      if (!occurrence || !narration) continue;
      const transform = narration.transform.slice(), seat = build.seat(id);
      if (seat) for (let axis = 0; axis < 3; axis++) transform[axis * 4 + 3] = present(transform[axis * 4 + 3], 'required scene asset value') + present(present(seat.world[axis], 'required scene asset value')[3], 'required scene asset value') - present(present(occurrence.world[axis], 'required scene asset value')[3], 'required scene asset value');
      if (build.geometry) for (let axis = 0; axis < 3; axis++) transform[axis * 4 + 3] = present(transform[axis * 4 + 3], 'source translation') - present(build.geometry.offset[axis], 'evaluation offset');
      if ('project' in narration.source) {
        const part = partnerParts(narration.source.project).source.get(narration.source.occId);
        if (!part) throw new GeometryUnavailable(`${narration.source.project} has no CAD source for ${narration.source.occId}`);
        source.set(id, part.local ? { ...part, local: multiply(transform, part.local) } : { ...part, transform });
        files.add(part.file);
        continue;
      }
      const file = path.join(process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT'] || cadSourceRoot(), narration.source.file);
      if (!fs.existsSync(file) || fileSha(file) !== narration.source.sha256) throw new GeometryUnavailable(`scene asset STEP is missing or changed: ${narration.source.file}`);
      source.set(id, { file, path: narration.path, transform });
      files.add(file);
    }
    return { ...result, files: [...files].sort(), source };
  };
  if (requestedIds.length && requestedIds.every(id => project.occ?.get(id)?.narration)) return withNarration({ files: [], source: new Map() });
  if (build.geometry) {
    const step = build.geometry.step;
    if (!fs.existsSync(step)) throw new GeometryUnavailable(`the evaluation ${step} is missing`);
    return withNarration({ files: [step], source: new Map([...build.geometry.solids].map(([id, names]) => [id, { file: step, path: '', names }])) });
  }
  const folder = projectFolder(project.root, project.projectId);
  const imported = readCadSources(folder);
  const files = new Set<string>(), source = new Map<string, SourcePart>();
  if (imported) {
    const root = cadSourceRoot();
    const below = boundBelow(Object.values(imported.occurrences).map(e => [e.file, e.path]));
    const fingerprints = collisionIndex() ? partLibraryFingerprints(folder) : null;
    for (const id of build.occIds) {
      if (project.occ?.get(id)?.narration) continue;
      const entry = imported.occurrences[id], file = entry ? imported.files[entry.file] : undefined;
      if (!entry || !file) continue;
      const target = path.join(root, entry.file);
      const missingMessage = `the CAD source ${entry.file} is missing from ${root}`;
      const shaMessage = `the CAD source ${entry.file} has a different sha256`;
      if ((entry as { part?: boolean }).part) {
        const fp = fingerprints?.get(id);
        resolveProxyFiles(project, build, files, source, id, { target, sha256: file.sha256, ...(fp ? { fingerprint: fp } : {}), useProxy: !!fingerprints, missingMessage, shaMessage });
      } else {
        requireSourceFile(files, target, file.sha256, missingMessage, shaMessage);
        source.set(id, { file: target, path: entry.path, ...below(entry.file, entry.path) });
      }
    }
    return withNarration({ files: [...files].sort(), source });
  }
  const identityFile = path.join(folder, 'fusion_identity.json');
  if (!fs.existsSync(identityFile)) throw new GeometryUnavailable(`${project.dataset} has no cad_sources.json or fusion_identity.json, so its CAD source is unknown`);
  const identity = readIdentity(identityFile);
  const index = nativeCadLibraryIndexPath(identity, cadSourceRoot());
  const rows = sourceRowsOf(identity, index, cadSourceRoot());
  for (const id of build.occIds) {
    if (project.occ?.get(id)?.narration) continue;
    const row = rows.get(id);
    if (!row) continue;
    if (row.sha256) {
      resolveProxyFiles(project, build, files, source, id, { target: row.file, sha256: String(row.sha256), ...(row.lineageKey ? { lineageKey: row.lineageKey } : {}), useProxy: true, missingMessage: `the CAD source ${row.file} is missing`, shaMessage: `the qualified CAD source ${row.file} has a different sha256` });
    } else {
      files.add(row.file);
      source.set(id, { file: row.file, path: row.stepPath, ...(row.without ? { without: row.without } : {}) });
    }
  }
  for (const file of files) if (!fs.existsSync(file)) throw new GeometryUnavailable(`the CAD source ${file} is missing`);
  return withNarration({ files: [...files].sort(), source, ...(index ? { inputs: [index] } : {}) });
}

interface SourceRow {
  file: string;
  stepPath: string;
  sha256?: unknown;
  without?: string[];
  lineageKey?: string
}
const sourceRows = new WeakMap<Json, { key: string; rows: Map<string, SourceRow> }>();
function sourceRowsOf(identity: Json, index: string | null, root: string): Map<string, SourceRow> {
  const key = `${root}\0${String(index)}${index ? `:${fileStamp(index)}` : ''}`;
  const known = sourceRows.get(identity);
  if (known?.key === key) return known.rows;
  const versions = new Map<string, unknown>();
  for (const s of Array.isArray(identity['sources']) ? identity['sources'] as Json[] : []) if (isRecord(s)) versions.set(String(s['station']), s['version']);
  const nativeLibraries = readNativeCadLibrarySources(index);
  const lineageBySha = new Map(nativeLibraries.map(lib => [lib.sha256, `${lib.lineage}\0${lib.componentId}`]));
  const occurrences = cadSourceOccurrences(identity, nativeLibraries);
  const raws = isRecord(identity['occurrences']) ? identity['occurrences'] : {};
  const rows = new Map<string, SourceRow>();
  for (const id of new Set([...Object.keys(raws), ...Object.keys(occurrences)])) {
    const raw = raws[id];
    const legacy = isRecord(raw) && String(raw['station'] ?? '') !== '' && String(raw['row'] ?? '') !== '' && String(raw['stepPath'] ?? raw['path'] ?? '') !== '';
    const entry = legacy ? raw : occurrences[id];
    if (!isRecord(entry) || (!entry.sha256 && !legacy)) continue;
    const station = String(entry['station'] ?? '');
    const row = String(entry['row'] ?? '');
    const version = entry['version'] ?? (isRecord(raw) ? raw['version'] : undefined) ?? versions.get(station);
    const stepPath = String(entry['stepPath'] ?? entry['path'] ?? '');
    if (!station || !row || !version || !stepPath) continue;
    const file = path.join(root, station, `${row.replace(/[^A-Za-z0-9._-]+/g, '_')}@v${String(version)}.step`);
    const lineageKey = typeof entry.sha256 === 'string' ? lineageBySha.get(entry.sha256) : undefined;
    rows.set(id, { file, stepPath, ...(entry.sha256 ? { sha256: entry.sha256 } : {}), ...(lineageKey ? { lineageKey } : {}) });
  }
  const below = boundBelow([...rows.values()].map(row => [row.file, row.stepPath]));
  for (const row of rows.values()) Object.assign(row, below(row.file, row.stepPath));
  sourceRows.set(identity, { key, rows });
  return rows;
}

const identityCache = new Map<string, { stamp: string; value: Json }>();
const fileShas = new Map<string, { stamp: string; value: string }>();
const readIdentity = (file: string): Json => stampCached(identityCache, file, f => JSON.parse(fs.readFileSync(f, 'utf8')) as Json);
export const fileSha = (file: string): string => stampCached(fileShas, file, f => sha256(fs.readFileSync(f)));

export function occtPython(): string {
  const python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
  if (!python) throw new GeometryUnavailable('JOINS_OCCT_PYTHON (or STUDIO_NATIVE_OCCT_PYTHON) is not set: the Python with OpenCascade (cadquery-ocp) that reads CAD sources');
  if (!fs.existsSync(python)) throw new GeometryUnavailable(`the OCCT Python ${python} does not exist`);
  return python;
}

let customFlattenCommand: (() => { file: string; args: string[] }) | null = null;
const flattenCommand = (): { file: string; args: string[] } => customFlattenCommand ? customFlattenCommand() : { file: occtPython(), args: ['-I', '-B', path.join(BUILDER_ROOT, 'scripts', 'joins_flatten_step.py'), '--worker'] };

interface WorkerCommand { file: string; args: string[] }
interface WorkerConfig {
  label: string;
  defaultTimeoutMs: number;
  closeMs: number;
  checkStartRam?: boolean;
  unref?: boolean;
  budgetReady?: boolean;
  goneFlag?: boolean
  goneError?: (why: string) => Error;
  stdinGone: string;
  stdinError: (msg: string) => string
  timeoutMessage: (timeoutMs: number) => string;
  ramFloorMessage: (avail: number, floor: number) => string
  onBefore?: (body: Json) => void;
  onAfter?: (body: Json, answer: Json, ms: number) => void
}

class JsonLineWorker {
  protected proc: ChildProcessWithoutNullStreams | null = null;
  protected readonly closing = new Set<ChildProcessWithoutNullStreams>();
  private waiting: ((reply: Json) => void)[] = [];
  private ready: Promise<void> | null = null;
  private readonly command: () => WorkerCommand;
  private readonly config: WorkerConfig;
  constructor(command: () => WorkerCommand, config: WorkerConfig) {
    this.command = command;
    this.config = config;
  }
  protected onStart(): void {}
  private start(): Promise<void> {
    if (this.config.checkStartRam && availableGb() < ramStartGb()) {
      return Promise.reject(new GeometryUnavailable(`available memory is ${availableGb().toFixed(2)} GB, under the ${ramStartGb()} GB a geometry read needs to start its OCCT worker`));
    }
    const { file, args } = this.command();
    const proc = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    this.onStart();
    const waiting: ((reply: Json) => void)[] = [];
    this.waiting = waiting;
    if (this.config.unref) {
      proc.unref();
      for (const stream of [proc.stdin, proc.stdout, proc.stderr]) (stream as unknown as { unref?: () => void }).unref?.();
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new GeometryUnavailable(`${this.config.label} did not start within 120 s`));
        this.stop(proc);
      }, 120000);
      proc.stderr.on('data', () => undefined);
      onJsonLines(proc.stdout, reply => {
        if (reply['ready']) {
          clearTimeout(timer);
          resolve();
        }
        else waiting.shift()?.(reply);
      });
      const gone = (why: string): void => {
        clearTimeout(timer);
        this.closing.delete(proc);
        if (this.proc === proc) {
          this.proc = null;
          this.ready = null;
        }
        reject(new GeometryUnavailable(why));
        for (const done of waiting.splice(0)) done({ ok: false, error: why, ...(this.config.goneFlag ? { gone: true } : {}) });
      };
      proc.on('exit', code => gone(`${this.config.label} exited (${String(code)})`));
      proc.on('error', error => gone(`${this.config.label} could not run: ${error.message}`));
      proc.stdin.on('error', error => {
        try {
          proc.kill();
        } catch {}
        gone(this.config.stdinError(error.message));
      });
    });
  }
  async request(body: Json, timeoutMs = this.config.defaultTimeoutMs): Promise<Json> {
    const deadline = performance.now() + timeoutMs;
    const waitForReady = async (): Promise<void> => {
      const left = this.config.budgetReady ? remainingMs(deadline, timeoutMs) : timeoutMs;
      const ready = this.ready ??= this.start();
      const starting = this.proc;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        if (this.config.budgetReady) await Promise.race([ready, new Promise<never>((_r, reject) => {
          timer = setTimeout(() => {
            reject(new GeometryUnavailable(`${this.config.label} did not start within the request budget`));
            if (starting) this.stop(starting);
          }, left);
        })]);
        else await ready;
      } catch (error) {
        if (this.ready === ready) this.ready = null;
        throw error;
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    await waitForReady();
    if (!this.proc) {
      if (this.config.budgetReady) remainingMs(deadline, timeoutMs);
      this.ready = this.start();
      await waitForReady();
    }
    const proc = this.proc;
    if (!proc) throw new GeometryUnavailable(`${this.config.label} is not running`);
    const waiting = this.waiting, t0 = performance.now();
    this.config.onBefore?.(body);
    const answer = await new Promise<Json>((resolve, reject) => {
      const waitMs = this.config.budgetReady ? remainingMs(deadline, timeoutMs) : timeoutMs;
      const abort = (msg: string): void => {
        clearTimers();
        reject(new GeometryUnavailable(msg));
        this.stop(proc);
      };
      const timer = setTimeout(() => abort(this.config.timeoutMessage(timeoutMs)), waitMs);
      const watch = setInterval(() => {
        if (availableGb() < ramFloorGb()) abort(this.config.ramFloorMessage(availableGb(), ramFloorGb()));
      }, 500);
      const clearTimers = (): void => {
        clearTimeout(timer);
        clearInterval(watch);
      };
      waiting.push(reply => {
        clearTimers();
        if (this.config.goneError && reply['gone']) reject(this.config.goneError(String(reply['error'])));
        else resolve(reply);
      });
      if (proc.exitCode !== null || proc.signalCode !== null || !proc.stdin.writable) {
        waiting.pop();
        clearTimers();
        if (this.proc === proc) {
          this.proc = null;
          this.ready = null;
        }
        reject(this.config.goneError ? this.config.goneError(this.config.stdinGone) : new GeometryUnavailable(this.config.stdinGone));
        return;
      }
      proc.stdin.write(JSON.stringify(body) + '\n');
    });
    this.config.onAfter?.(body, answer, Math.round(performance.now() - t0));
    return answer;
  }
  protected stop(proc: ChildProcessWithoutNullStreams): void {
    if (this.proc === proc) {
      this.proc = null;
      this.ready = null;
      this.waiting = [];
    }
    this.closing.add(proc);
    try { proc.kill(); } catch { this.closing.delete(proc); }
  }
  close(): void {
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    if (!proc) return;
    this.closing.add(proc);
    proc.once('exit', () => this.closing.delete(proc));
    proc.stdin.end();
    setTimeout(() => {
      if (this.closing.has(proc)) {
        try {
          proc.kill();
        } catch {
          this.closing.delete(proc);
        }
      }
    }, this.config.closeMs).unref();
  }
  kill(): void {
    for (const proc of [this.proc, ...this.closing]) try { proc?.kill(); } catch {}
    this.closing.clear();
    this.proc = null;
    this.ready = null;
  }
}

export class FlattenWorker extends JsonLineWorker {
  generation = 0;
  constructor(command: () => WorkerCommand = flattenCommand) {
    super(command, {
      label: 'the OCCT worker', defaultTimeoutMs: 600000, closeMs: 30000, budgetReady: true,
      stdinGone: 'the OCCT worker had ended before the request was asked: it is started again on the next request',
      stdinError: msg => `the OCCT worker stopped taking requests (${msg}): it ended, most often stopped under memory pressure`,
      timeoutMessage: () => 'the OCCT worker did not answer within the request budget',
      ramFloorMessage: (avail, floor) => `available memory fell to ${avail.toFixed(2)} GB while the OCCT worker read the CAD source, under the floor of ${floor} GB`,
      onBefore: body => {
        const trace = process.env['JOINS_TRACE'];
        if (trace && process.env['JOINS_TRACE_BODIES'] && body['advance'] === true) fs.appendFileSync(trace, JSON.stringify({ at: new Date().toISOString(), what: 'occt.advance.begin', ms: 0, body }) + '\n');
      },
      onAfter: (body, answer, elapsedMs) => {
        const trace = process.env['JOINS_TRACE'];
        if (!trace) return;
        const what = ['bounds', 'advance', 'scene', 'catalog', 'mesh', 'depth', 'common', 'exact', 'placementBounds'].find(k => body[k] === true) ?? 'flatten';
        const pairs = Array.isArray(body['pairs']) ? body['pairs'].length : undefined;
        fs.appendFileSync(trace, JSON.stringify({ at: new Date().toISOString(), what: `occt.${what}`, ms: elapsedMs, workerMs: answer['ms'], ...(pairs !== undefined ? { pairs } : {}), ...(process.env['JOINS_TRACE_BODIES'] && ['advance', 'bounds', 'scene', 'depth', 'common'].includes(what) ? { body } : {}) }) + '\n');
      },
    });
  }
  protected override onStart(): void { this.generation++; }
  get running(): boolean { return !!this.proc || this.closing.size > 0; }
}

export interface Lane {
  id: number;
  worker: FlattenWorker;
  reads?: ReadsWorker;
  state: Record<string, unknown>
}
const laneStore = new AsyncLocalStorage<Lane>();
const mainLane: Lane = { id: 0, worker: new FlattenWorker(), state: {} };
const allLanes: Lane[] = [mainLane];
export const currentLane = (): Lane => laneStore.getStore() ?? mainLane;
export const inLane = <T>(lane: Lane, work: () => Promise<T>): Promise<T> => laneStore.run(lane, work);
export function lanesFor(n: number): Lane[] {
  while (allLanes.length < n) allLanes.push({ id: allLanes.length, worker: new FlattenWorker(), state: {} });
  return allLanes.slice(0, Math.max(1, n));
}
export function laneCount(): number {
  const asked = Number(process.env['JOINS_LANES']);
  if (Number.isFinite(asked) && asked >= 1) return Math.floor(asked);
  return Math.max(1, Math.min(Math.floor(os.cpus().length / 2), Math.floor((availableGb() - ramFloorGb() - 2) / 2)));
}
const flattenWorkerOf = (): FlattenWorker => currentLane().worker;

export const sourceOf = <T>(source: ReadonlyMap<string, T>, id: string): T | undefined => source.get(id) ?? source.get(realOf(id));

function groupByFile(ids: readonly string[], source: ReadonlyMap<string, SourcePart>, onMissing?: (id: string) => void): Map<string, RequestedPart[]> {
  const byFile = new Map<string, RequestedPart[]>();
  for (const id of ids) {
    const s = sourceOf(source, id);
    if (s) pushTo(byFile, s.file, { id, ...s });
    else onMissing?.(id);
  }
  return byFile;
}

export async function ensureMeshes(project: Project, build: Sample, g: BuildGeometry, ids: Iterable<string>, timeoutMs = 1800000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  remainingMs(deadline);
  if (g.meshGen !== flattenWorkerOf().generation) {
    g.meshed = new Set();
    g.meshGen = flattenWorkerOf().generation;
  }
  const need = [...new Set(ids)].filter(id => !g.meshed.has(id) && !g.unmapped.includes(id));
  if (!need.length) return;
  const t0 = performance.now(), { source } = buildSources(project, build, need);
  for (const [file, parts] of groupByFile(need, source)) {
    const from = parts.some(p => p.names) ? await evaluationSlice(project, file, parts.flatMap(p => p.names ?? []), deadline) : file;
    const answer = requireOk(await flattenWorkerOf().request({ scene: true, key: g.meshKey, source: from, ...sourcePartsRequest(parts) }, remainingMs(deadline, timeoutMs)), `tessellating ${path.basename(file)}`);
    if (g.meshGen !== flattenWorkerOf().generation) {
      g.meshed = new Set();
      g.meshGen = flattenWorkerOf().generation;
    }
    for (const id of Array.isArray(answer['meshed']) ? answer['meshed'] as string[] : []) g.meshed.add(id);
  }
  g.meshMs += performance.now() - t0;
}

export interface SourceTurn { axis: number[]; center: number[]; angle: number; travel: number[] }
export interface DistanceBound {
  lb: number;
  ub: number;
  overlap: boolean;
  unresolved?: true
}
const pairPoses = (pairs: readonly [string, string][], poses: Record<string, number[]>): Record<string, number[]> =>
  Object.fromEntries([...new Set(pairs.flat())].flatMap(id => Object.hasOwn(poses, id) && poses[id] !== undefined ? [[id, poses[id]] as const] : []));
async function askMeshed(project: Project, build: Sample, g: BuildGeometry, parts: string[], what: string, timeoutMs: number, body: (left: () => number) => Json): Promise<Json> {
  const deadline = performance.now() + timeoutMs;
  for (let attempt = 0; ; attempt++) {
    await ensureMeshes(project, build, g, parts, remainingMs(deadline, timeoutMs));
    const answer = await flattenWorkerOf().request({ key: g.meshKey, ...body(() => remainingMs(deadline, timeoutMs)) }, remainingMs(deadline, timeoutMs));
    if (answer['ok'] === true) return answer;
    if (answer['reload'] === true && attempt === 0) {
      g.meshed = new Set();
      continue;
    }
    throw new GeometryUnavailable(`${what} failed: ${String(answer['error'] ?? 'no answer')}`);
  }
}
export async function placementBounds(project: Project, build: Sample, g: BuildGeometry, poses: Record<string, number[]>, timeoutMs = 120000): Promise<Map<string, Box>> {
  const parts = Object.keys(poses);
  const frame = [0, 1, 2].flatMap(i => [...(g.rotation[i] ?? []), g.translation[i] ?? 0]);
  const answer = await askMeshed(project, build, g, parts, 'reading oriented support bounds', timeoutMs, () => ({ placementBounds: true, parts, poses, frame }));
  if (!isRecord(answer['boxes'])) throw new GeometryUnavailable(`reading oriented support bounds failed: ${String(answer['error'] ?? 'no answer')}`);
  return new Map(Object.entries(answer['boxes']).map(([id, raw]) => {
    const b = raw as number[];
    if (b.length !== 6 || !b.every(Number.isFinite)) throw new GeometryUnavailable('the OCCT worker returned invalid placed bounds');
    return [id, boxFromSix(b)];
  }));
}
async function askPairs(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]> | null, what: string, timeoutMs: number, extra: (left: () => number) => Json, countBound = true): Promise<Json> {
  const answer = await askMeshed(project, build, g, pairs.flat(), what, timeoutMs, left => ({ ...extra(left), pairs, ...(poses ? { poses: pairPoses(pairs, poses) } : {}) }));
  if (countBound) g.boundCalls++;
  return answer;
}
export async function distanceAdvance(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], starts: number[], continues: (Json | null)[], from: Record<string, number[]>, to: Record<string, number[]>, touch: number, cap: number, turn?: SourceTurn, timeoutMs = 600000): Promise<{ events: { kind: 'apart' | 'within' | 'undecided' | 'paused' | 'bare'; at: number; continuation?: Json }[]; calls: number }> {
  const answer = await askPairs(project, build, g, pairs, null, 'advancing along a phase', timeoutMs, () => ({ advance: true, starts, continues, from: pairPoses(pairs, from), to: pairPoses(pairs, to), touch, cap, minLength: 1.0, depth: 12, maxMs: 15000, ...(turn ? { turn } : {}) }));
  const raw = Array.isArray(answer['events']) ? answer['events'] as Json[] : [];
  const events = pairs.map((_, i) => {
    const e = raw[i] ?? {};
    const kind = (['apart', 'within', 'undecided', 'paused', 'bare'] as const).find(x => e[x] === true);
    if (!kind) throw new GeometryUnavailable('the OCCT worker answered an advancement without its event');
    return { kind, at: Number(e['at'] ?? 1), ...(isRecord(e['continue']) ? { continuation: e['continue'] } : {}) };
  });
  return { events, calls: isRecord(answer['calls']) ? Number(answer['calls']['swept'] ?? 0) + Number(answer['calls']['bounds'] ?? 0) : 0 };
}
export async function distanceBounds(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, cap: number, timeoutMs = 600000, within?: number, decide?: boolean): Promise<DistanceBound[]> {
  const answer = await askPairs(project, build, g, pairs, poses, 'distance bounds', timeoutMs, left => ({ bounds: true, cap, maxMs: Math.min(15000, left()), ...(within !== undefined ? { within } : {}), ...(decide && within !== undefined ? { decide: true } : {}) }));
  const lb = answer['lb'] as number[];
  const ub = answer['ub'] as number[];
  const over = answer['overlap'] as boolean[];
  return pairs.map((_, i) => ({ lb: Number(lb[i]), ub: Number(ub[i]), overlap: over[i] === true, ...((answer['unresolved'] as boolean[] | undefined)?.[i] ? { unresolved: true as const } : {}) }));
}
export async function distanceDepth(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, timeoutMs = 600000): Promise<number[]> {
  return ((await askPairs(project, build, g, pairs, poses, 'overlap depth', timeoutMs, () => ({ depth: true })))['depth'] as number[]).map(Number);
}
export async function distanceCommon(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, timeoutMs = 600000): Promise<{ volume: number; small: number; area: number }[]> {
  const answer = await askPairs(project, build, g, pairs, poses, 'common volume', timeoutMs, () => ({ common: true }));
  const small = (answer['small'] as number[] | undefined) ?? [];
  const area = (answer['area'] as number[] | undefined) ?? [];
  return (answer['volume'] as number[]).map((v, i) => ({ volume: Number(v), small: Number(small[i] ?? -1), area: Number(area[i] ?? -1) }));
}
function requirePairDistances(engine: string, pairs: readonly [string, string][], out: ReadonlyMap<string, number>): void {
  const missing = pairs.filter(([m, c]) => !out.has(pairKey(m, c)));
  if (missing.length) throw new Error(`${engine} gave no distance for ${missing.slice(0, 3).map(([m, c]) => `${m} and ${c}`).join(', ')}`);
}
export async function distanceExact(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, deadline?: number): Promise<Map<string, number>> {
  if (!pairs.length) return new Map();
  const limit = Math.min(600000, EXACT_PAIR_MS * Math.max(1, pairs.length), remainingMs(deadline, 600000));
  const answer = await askPairs(project, build, g, pairs, poses, 'exact distance', limit, () => ({ exact: true }), false);
  const raw = Array.isArray(answer['distances']) ? answer['distances'] as unknown[] : [];
  const out = new Map<string, number>();
  pairs.forEach(([m, c], i) => {
    const v = raw[i];
    const d = Number(v);
    if (v !== null && v !== undefined && Number.isFinite(d)) out.set(pairKey(m, c), d);
  });
  requirePairDistances('OpenCascade', pairs, out);
  return out;
}

function flatDir(project: Project): string {
  const dir = path.join(defaultStateRoot(project.root), 'joins', 'flat');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const splits = new Map<string, SplitIndex>();
async function evaluationSplit(project: Project, step: string, deadline?: number): Promise<{ index: SplitIndex; dir: string }> {
  remainingMs(deadline);
  const dir = path.join(defaultStateRoot(project.root), 'joins', 'split', project.dataset, `${path.basename(path.dirname(step))}-${fileSha(step).slice(0, 16)}`);
  const known = splits.get(dir);
  if (known) return { index: known, dir };
  const index = await withLock(dir + '.lock', () => {
    remainingMs(deadline);
    const value = splitStep(step, dir);
    remainingMs(deadline);
    return value;
  }, remainingMs(deadline, 600000));
  splits.set(dir, index);
  return { index, dir };
}
export async function evaluationSlice(project: Project, step: string, names: Iterable<string>, deadline?: number): Promise<string> {
  const { index, dir } = await evaluationSplit(project, step, deadline);
  remainingMs(deadline);
  return sliceStep(index, dir, names, path.join(path.dirname(dir), 'slices'));
}

async function once<T>(file: string, make: () => Promise<T>, read: () => T, deadline?: number): Promise<T> {
  remainingMs(deadline);
  if (fs.existsSync(file)) {
    const value = read();
    remainingMs(deadline);
    return value;
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file + '.lock', async () => {
    remainingMs(deadline);
    const value = await (fs.existsSync(file) ? read() : make());
    remainingMs(deadline);
    return value;
  }, remainingMs(deadline, 3600000));
}

const FLAT_STEP_FORMAT = 'joins-flat-step-2';
async function flatParts(project: Project, file: string, parts: RequestedPart[], deadline?: number): Promise<{ step: string; placed: Record<string, number[]>; why: Record<string, string>; ms: number }> {
  remainingMs(deadline);
  const named = parts.some(p => p.names);
  const asked = parts.map(p => `${p.id}=${p.local ? JSON.stringify(p.local) : named ? JSON.stringify(p.names ?? []) : pathKey(p)}${p.partFrame ? ':' + JSON.stringify(p.partFrame) : ''}`);
  const key = sha256(FLAT_STEP_FORMAT + '|' + (named ? STEP_SLICE_FORMAT + '|' : '') + fileSha(file) + '|' + asked.sort().join(';')).slice(0, 32);
  const dir = flatDir(project);
  const step = path.join(dir, `${key}.step`);
  const meta = path.join(dir, `${key}.json`);
  const read = () => {
    const m = JSON.parse(fs.readFileSync(meta, 'utf8')) as Json;
    return { step, placed: m['placed'] as Record<string, number[]>, why: (m['why'] ?? {}) as Record<string, string>, ms: 0 };
  };
  if (fs.existsSync(step) && fs.existsSync(meta)) return read();
  return once(meta, async () => {
    const t0 = performance.now();
    const out = `${step}.${process.pid}.${randomBytes(4).toString('hex')}.partial`;
    const source = named ? await evaluationSlice(project, file, parts.flatMap(p => p.names ?? []), deadline) : file;
    const answer = requireOk(await flattenWorkerOf().request({ source, ...sourcePartsRequest(parts), out }, remainingMs(deadline)), `flattening ${path.basename(file)}`);
    fs.renameSync(out, step);
    atomicWriteFile(meta, JSON.stringify({ placed: answer['placed'], missing: answer['missing'], why: answer['why'] ?? {} }));
    return { step, placed: answer['placed'] as Record<string, number[]>, why: (answer['why'] ?? {}) as Record<string, string>, ms: performance.now() - t0 };
  }, read, deadline);
}

const rowMajor = (flat: number[]): Mat => [0, 1, 2, 3].map(i => [0, 1, 2, 3].map(j => flat[i * 4 + j] ?? 0));
function placementGap(a: Mat, b: Mat): number {
  let rot = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) rot = Math.max(rot, Math.abs((a[i]?.[j] ?? 0) - (b[i]?.[j] ?? 0)));
  return Math.hypot((a[0]?.[3] ?? 0) - (b[0]?.[3] ?? 0), (a[1]?.[3] ?? 0) - (b[1]?.[3] ?? 0), (a[2]?.[3] ?? 0) - (b[2]?.[3] ?? 0)) + 1000 * rot;
}

export function agreedFrame(frames: readonly Mat[]): Mat | null {
  const first = frames[0];
  if (!first) return null;
  const EPS = 1e-9;
  const LIMIT = 0.5;
  const d = frames.map(f => placementGap(f, first));
  const order = frames.map((_, i) => i).sort((a, b) => (d[a] as number) - (d[b] as number));
  const sorted = order.map(i => d[i] as number);
  const from = (v: number): number => {
    let lo = 0;
    let hi = sorted.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((sorted[mid] as number) < v) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  let frame: Mat | null = null, agree = 0;
  frames.forEach((f, i) => {
    const di = d[i] as number, sure = from(LIMIT - di - EPS);
    let n = sure;
    for (let k = sure, end = from(di + LIMIT + EPS); k < end; k++) {
      if (Math.abs(di - (sorted[k] as number)) <= LIMIT + EPS && placementGap(f, frames[order[k] as number] as Mat) < LIMIT) n++;
    }
    if (n > agree) {
      agree = n;
      frame = f;
    }
  });
  return frame;
}

const SEAT_MM = 0.5;
function unionBox(boxes: readonly (readonly number[])[]): number[] | undefined {
  const all = boxes.filter(b => b.length === 6);
  return all.length ? [0, 1, 2, 3, 4, 5].map(k => (k < 3 ? Math.min : Math.max)(...all.map(b => b[k] ?? 0))) : undefined;
}

export function seatGap(F: Mat, placed: number[], box: readonly number[] | undefined, seat: Pick<Seat, 'world' | 'box' | 'local'>): { sits: boolean; mm: number } {
  const matrix = placementGap(mul(F, rowMajor(placed)), seat.world);
  if (matrix < SEAT_MM) return { sits: true, mm: matrix };
  if (!box || box.length !== 6) return { sits: false, mm: matrix };
  const { min: lo, max: hi } = transformBox(F, boxFromSix(box));
  let off = 0;
  const square = [0, 1, 2].every(i => [0, 1, 2].every(j => {
    const v = Math.abs(seat.world[i]?.[j] ?? 0);
    return v < 1e-6 || Math.abs(v - 1) < 1e-6;
  }));
  if (square || !seat.local) {
    for (let i = 0; i < 3; i++) off = Math.max(off, Math.abs((lo[i] ?? 0) - (seat.box.min[i] ?? 0)), Math.abs((hi[i] ?? 0) - (seat.box.max[i] ?? 0)));
  } else {
    const local = seat.local;
    const w = seat.world;
    const mid = [0, 1, 2].map(j => ((local.min[j] ?? 0) + (local.max[j] ?? 0)) / 2);
    const centre = [0, 1, 2].map(i => (w[i]?.[0] ?? 0) * (mid[0] ?? 0) + (w[i]?.[1] ?? 0) * (mid[1] ?? 0) + (w[i]?.[2] ?? 0) * (mid[2] ?? 0) + (w[i]?.[3] ?? 0));
    const sides = (a: readonly number[], b: readonly number[]): number[] => [0, 1, 2].map(i => (b[i] ?? 0) - (a[i] ?? 0)).sort((x, y) => x - y);
    const mine = sides(lo, hi), theirs = sides(local.min, local.max);
    for (let i = 0; i < 3; i++) off = Math.max(off, Math.abs(((lo[i] ?? 0) + (hi[i] ?? 0)) / 2 - (centre[i] ?? 0)), Math.abs((mine[i] ?? 0) - (theirs[i] ?? 0)));
  }
  return { sits: off < SEAT_MM, mm: off };
}
export const seatOffset = (F: Mat, placed: number[], box: readonly number[] | undefined, seat: Pick<Seat, 'world' | 'box' | 'local'>): number | null => {
  const gap = seatGap(F, placed, box, seat);
  return gap.sits ? null : gap.mm;
};

export function placementsFrame(placed: ReadonlyMap<string, number[]>, boxes: ReadonlyMap<string, readonly number[]>, seatOf: (id: string) => Pick<Seat, 'world' | 'box' | 'local'> | undefined, prefer: readonly Mat[] = []): { frame: Mat; agree: number } | null {
  const parts: { flat: number[]; box: readonly number[] | undefined; seat: Pick<Seat, 'world' | 'box' | 'local'> }[] = [];
  for (const [id, flat] of placed) {
    const seat = seatOf(id);
    if (seat) parts.push({ flat, box: boxes.get(id), seat });
  }
  const implied = parts.map(p => mul(p.seat.world, invertRigid(rowMajor(p.flat))));
  const nearRoot = (f: Mat): boolean => placementGap(f, IDENTITY) < SEAT_MM;
  const weighed: Mat[] = [];
  let best: Mat | null = null, agree = 0;
  for (const f of [...prefer, ...implied.filter(nearRoot), IDENTITY, ...implied.filter(m => !nearRoot(m))]) {
    if (best && agree === parts.length) break;
    if (weighed.some(h => placementGap(f, h) < SEAT_MM)) continue;
    weighed.push(f);
    let n = 0, left = parts.length;
    for (const p of parts) {
      if (n + left <= agree) break;
      left--;
      if (seatGap(f, p.flat, p.box, p.seat).sits) n++;
    }
    if (n > agree) {
      agree = n;
      best = f;
    }
  }
  return best ? { frame: best, agree } : null;
}

export function emptyBuild(project: Project, build: Sample, requested: Iterable<string> = build.occIds): BuildGeometry {
  const { files, source, inputs = [] } = buildSources(project, build, requested);
  const sourceHash = sha256(JSON.stringify([[...files, ...inputs].map(f => [f, fs.existsSync(f) ? fileSha(f) : '<missing>']), [...source]]));
  return { buildKey: build.key, sourceHash, files, occurrence: new Map(), unmapped: [], unmappedWhy: new Map(), rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0], residualMm: 0, fitted: false, loadMs: 0, flattenMs: 0, insertMs: 0, meshKey: `${build.key}#${sourceHash.slice(0, 16)}`, meshed: new Set(), meshGen: -1, meshMs: 0, boundCalls: 0 };
}

export async function addParts(sc: SolidCraftProcess, project: Project, build: Sample, g: BuildGeometry, ids: Iterable<string>, deadline?: number, kept?: { has(id: string): boolean }): Promise<void> {
  remainingMs(deadline);
  const t0 = performance.now();
  const missing = [...new Set(ids)].filter(id => !g.occurrence.has(id) && !g.unmapped.includes(id));
  if (!missing.length) return;
  const { source } = buildSources(project, build, missing);
  const byFile = groupByFile(missing, source, id => {
    g.unmapped.push(id);
    g.unmappedWhy.set(id, 'no CAD source entry in fusion_identity.json');
  });
  for (const [file, parts] of byFile) {
    const flat = await flatParts(project, file, parts, deadline);
    g.flattenMs += flat.ms;
    const t1 = performance.now();
    const listBefore = await sc.execute('component.list', { compact: true }, remainingMs(deadline, 300000));
    const before = new Set((Array.isArray(listBefore['components']) ? listBefore['components'] as Json[] : []).map(c => Number(c['id'])));
    if (!sc.workDir) throw new GeometryUnavailable('SolidCraft did not announce its work folder, so the flat parts cannot be handed to it');
    const handed = path.join(sc.workDir, path.basename(flat.step));
    if (!fs.existsSync(handed)) fs.copyFileSync(flat.step, handed);
    const inserted = await sc.execute('file.insert_step', { path: handed, names: 'product', name: 'parts' }, remainingMs(deadline, 600000));
    await sc.execute('component.unlock', { component: inserted['component'] }, remainingMs(deadline, 300000));
    const list = await sc.execute('component.list', { compact: true, bodies: true }, remainingMs(deadline, 300000));
    g.insertMs += performance.now() - t1;
    const all = Array.isArray(list['components']) ? list['components'] as Json[] : [];
    const compOfOcc = new Map<number, Json>();
    for (const c of all) for (const o of Array.isArray(c['occurrences']) ? c['occurrences'] as Json[] : []) compOfOcc.set(Number(o['id']), c);
    const bodiesBelow = (c: Json, seen = new Set<number>()): string[] => {
      if (seen.has(Number(c['id']))) return [];
      seen.add(Number(c['id']));
      const own = Array.isArray(c['bodies']) ? (c['bodies'] as unknown[]).map(String) : [];
      return [...own, ...(Array.isArray(c['children']) ? c['children'] as unknown[] : []).flatMap(o => {
        const k = compOfOcc.get(Number(o));
        return k ? bodiesBelow(k, seen) : [];
      })];
    };
    const wanted = new Set(parts.map(p => p.id));
    for (const c of all) {
      if (before.has(Number(c['id']))) continue;
      const name = String(c['name']);
      const id = name.replace(/~\d+$/, '');
      const occs = Array.isArray(c['occurrences']) ? c['occurrences'] as Json[] : [];
      if (!wanted.has(id) || id === name || !occs[0]) continue;
      const bodies = bodiesBelow(c);
      if (!bodies.length) continue;
      const occId = Number(occs[0]['id']);
      const entry = g.occurrence.get(id) ?? { occ: occId, occs: [], bodies: [] };
      entry.occs = [...(entry.occs ?? []), occId];
      entry.bodies = [...entry.bodies, ...bodies];
      g.occurrence.set(id, entry);
    }
    if (build.geometry) {
      for (const p of parts) if (!g.occurrence.has(p.id)) {
        g.unmapped.push(p.id);
        g.unmappedWhy.set(p.id, flat.why[p.id] ?? `${path.basename(file)} has no solid named ${(p.names ?? []).join(', ')}`);
      }
      g.rotation = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      g.translation = [...build.geometry.offset];
      g.residualMm = build.geometry.residualMm;
      g.fitted = true;
      continue;
    }
    const frames = parts.flatMap(p => {
      const placed = flat.placed[p.id];
      const occ = build.seat(p.id);
      return placed && occ ? [mul(occ.world, invertRigid(rowMajor(placed)))] : [];
    });
    if (!g.occurrence.size && !frames.length) continue;
    const frame = g.fitted ? frameMatrix(g.rotation, g.translation) : agreedFrame(frames);
    if (!frame) throw new GeometryUnavailable(`${build.label}: no placement to fit the source frame from`);
    for (const p of parts) {
      const placed = flat.placed[p.id], occ = build.seat(p.id);
      if (!placed || !occ) {
        g.occurrence.delete(p.id);
        g.unmapped.push(p.id);
        g.unmappedWhy.set(p.id, flat.why[p.id] ?? `not found in ${path.basename(file)} at ${p.path}`);
        continue;
      }
      if (!g.occurrence.has(p.id)) {
        g.unmapped.push(p.id);
        g.unmappedWhy.set(p.id, 'no body in the flat part');
        continue;
      }
      const gap = placementGap(mul(frame, rowMajor(placed)), occ.world);
      const original = realOf(p.id);
      const originalSeat = original !== p.id ? build.seat(original) : undefined;
      const sameSeat = originalSeat && placementGap(originalSeat.world, occ.world) < 1e-6 && (['min', 'max'] as const).every(side => originalSeat.box[side].every((v, i) => Math.abs(v - (occ.box[side][i] ?? Infinity)) < 1e-6));
      const byBox = gap >= 0.5 && (!!kept?.has(p.id) || (!!sameSeat && !!kept?.has(original)));
      if (gap >= 0.5 && !byBox) {
        g.occurrence.delete(p.id);
        g.unmapped.push(p.id);
        g.unmappedWhy.set(p.id, `its source placement is ${gap.toFixed(2)} off the Builder seat`);
        continue;
      }
      if (!byBox) g.residualMm = Math.max(g.residualMm, gap);
    }
    Object.assign(g, splitFrame(frame), { fitted: true });
  }
  g.loadMs += performance.now() - t0;
}

export interface SolidRef { hash: string; world: Mat; box: Box }
export interface Catalog {
  key: string;
  solids: Map<string, SolidRef[]>;
  missing: Map<string, string>;
  frame?: { rotation: Mat; translation: Vec3; residualMm: number };
  workingBoxes?: Map<string, Box>;
  readonly contentSha?: string
}

const catalogs = new Map<string, Catalog>();
const INTERNED_SOLIDS_KEPT = 200000;
let solidRefGen = 0, nextSolidRefId = 0;
const internedSolids = new Map<string, { id: number; refs: SolidRef[] }>();
const makeSolidRef = (hash: string, world: Mat, box: Box): SolidRef => {
  let h = hash;
  return {
    get hash(): string {
      return h;
    }, set hash(v: string) {
      if (v !== h) {
        h = v;
        solidRefGen++;
        internedSolids.clear();
      }
    }, world, box
  };
};
const catalogDir = (project: Project): string => path.join(defaultStateRoot(project.root), 'joins', 'catalog');
type RawCatalog = { solids: Record<string, { hash: string; matrix: number[]; box: number[] }[]>; why: Record<string, string> };

function catalogSourcePath(file: string): string {
  const originalRoot = process.env['JOINS_CAD_SOURCE_KEY_ROOT']?.trim();
  if (!originalRoot) return file;
  const flavor = /^[A-Za-z]:[\\/]/.test(originalRoot) || originalRoot.startsWith('\\\\') ? path.win32 : path.posix;
  if (!flavor.isAbsolute(originalRoot)) throw new GeometryUnavailable('JOINS_CAD_SOURCE_KEY_ROOT must be an absolute source directory');
  const relative = path.relative(cadSourceRoot(), file);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw new GeometryUnavailable('the CAD source is outside JOINS_CAD_SOURCE_ROOT');
  return flavor.join(originalRoot, ...relative.split(path.sep));
}

type CatalogPlace = { key: string; file: string; ids: string[]; files: string[]; source: ReturnType<typeof buildSources>['source'] };
const places = new WeakMap<Sample, { inputs: string; place: CatalogPlace }>();
function placeInputs(project: Project, files: readonly string[]): string {
  const settings = ['JOINS_CAD_SOURCE_ROOT', 'STUDIO_CAD_SOURCE_ROOT', 'JOINS_CAD_SOURCE_KEY_ROOT', 'STUDIO_SCENE_ASSET_SOURCE_ROOT', STANDARD_COMPONENTS_ENV].map(k => process.env[k] ?? null);
  const folder = projectFolder(project.root, project.projectId);
  const root = process.env['JOINS_CAD_SOURCE_ROOT'] ?? process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '';
  return JSON.stringify([settings, collisionProxyStamp(), catalogDir(project), project.root, project.projectId, project.dataset, fileStamp(path.join(folder, 'fusion_identity.json')), fileStamp(path.join(folder, CAD_SOURCES_FILE)), fileStamp(path.join(folder, 'shared.glb')), fileStamp(path.join(folder, 'manifest.json')), root ? fileStamp(path.join(root, NATIVE_LIBRARY_INDEX)) : '', files.map(fileStamp)]);
}
function catalogPlace(project: Project, build: Sample): CatalogPlace {
  const known = places.get(build);
  if (known && placeInputs(project, known.place.files) === known.inputs) return known.place;
  const place = catalogPlaceNow(project, build);
  places.set(build, { inputs: placeInputs(project, place.files), place });
  return place;
}
function catalogPlaceNow(project: Project, build: Sample): CatalogPlace {
  const { files, source } = buildSources(project, build);
  const ids = [...build.occIds].sort();
  const sceneFiles = new Set([...source.values()].filter(part => part.transform).map(part => part.file));
  const keyPaths = new Map<string, string>();
  const keyPath = (file: string): string => into(keyPaths, file, () => proxyKeys.get(file) ?? (build.geometry || sceneFiles.has(file) ? file : catalogSourcePath(file)));
  const orderedFiles = [...files].sort((a, b) => {
    const x = keyPath(a);
    const y = keyPath(b);
    return x < y ? -1 : x > y ? 1 : 0;
  });
  const request = ids.map(id => {
    const s = source.get(id);
    return s ? `${id}=${keyPath(s.file)}:${s.local ? JSON.stringify(s.local) : s.names ? JSON.stringify(s.names) : pathKey(s)}${s.partFrame ? ':pf=' + JSON.stringify(s.partFrame) : ''}${s.transform ? ':tr=' + JSON.stringify(s.transform) : ''}` : `${id}=none`;
  }).join(';');
  const key = sha256((build.geometry ? `catalog-eval-2|${STEP_SLICE_FORMAT}|` : 'catalog-1|') + orderedFiles.map(fileSha).join('|') + '|' + request).slice(0, 32);
  return { key: `${key}|${build.seatsHash}|${String(build.geometry?.offset)}`, file: path.join(catalogDir(project), `${build.key.replace(/[^A-Za-z0-9=,_-]+/g, '_')}-${key}.json`), ids, files, source };
}

type PartAnswer = { solids?: unknown; why?: unknown };
const partAnswers = new Map<string, PartAnswer>();
const PART_ANSWERS_KEPT = 200000;
const partKeyOf = (sha: string, part: RequestedPart): string => JSON.stringify([sha, part.names ? 'named' : part.local ? 'local' : 'occ', part.names ?? part.local ?? pathKey(part), part.partFrame ?? null, part.transform ?? null]);
async function readParts(file: string, parts: RequestedPart[], deadline?: number): Promise<void> {
  const sha = fileSha(file);
  if (partAnswers.size + parts.length > PART_ANSWERS_KEPT) partAnswers.clear();
  const asked = new Map<string, RequestedPart>();
  for (const part of parts) {
    const key = partKeyOf(sha, part);
    if (!partAnswers.has(key) && !asked.has(key)) asked.set(key, part);
  }
  if (!asked.size) return;
  const named = [...asked].map(([key, part], i) => ({ key, part: { ...part, id: `p${i}` } }));
  const answer = requireOk(await flattenWorkerOf().request({ catalog: true, source: file, ...sourcePartsRequest(named.map(n => n.part)) }, remainingMs(deadline)), `reading ${path.basename(file)}`);
  const solids = (answer['solids'] ?? {}) as Json, why = (answer['why'] ?? {}) as Json;
  for (const { key, part } of named) partAnswers.set(key, { ...(part.id in solids ? { solids: solids[part.id] } : {}), ...(part.id in why ? { why: why[part.id] } : {}) });
}
async function catalogParts(file: string, selected: RequestedPart[], deadline?: number): Promise<{ solids: Json; why: Json }> {
  await readParts(file, selected, deadline);
  const sha = fileSha(file);
  const ordered = [...selected.filter(p => !p.names && !p.local), ...selected.filter(p => p.names), ...selected.filter(p => !p.names && p.local)];
  const solids: Json = {};
  const why: Json = {};
  const late: Json = {};
  for (const part of ordered) {
    const known = partAnswers.get(partKeyOf(sha, part));
    if (!known) throw new GeometryUnavailable(`reading ${path.basename(file)} answered nothing for ${part.id}`);
    if ('solids' in known) solids[part.id] = known.solids;
    if ('why' in known) (part.transform && String(known.why).startsWith('invalid source registration') ? late : why)[part.id] = known.why;
  }
  return { solids, why: { ...why, ...late } };
}
async function readCatalogParts(project: Project, builds: readonly Sample[], deadline?: number): Promise<void> {
  const byFile = new Map<string, RequestedPart[]>();
  for (const build of builds) {
    let place: CatalogPlace;
    try { place = catalogPlace(project, build); } catch { continue; }
    if (catalogs.has(place.key) || fs.existsSync(place.file)) continue;
    for (const id of place.ids) {
      const part = place.source.get(id);
      if (part && !(build.geometry && part.file === build.geometry.step)) pushTo(byFile, part.file, { id, ...part });
    }
  }
  for (const [file, parts] of byFile) try { await readParts(file, parts, deadline); } catch {}
}

export async function solidCatalog(project: Project, build: Sample, deadline?: number, together: readonly Sample[] = []): Promise<Catalog> {
  remainingMs(deadline);
  const { key, file, ids, files, source } = catalogPlace(project, build);
  remainingMs(deadline);
  const known = catalogs.get(key);
  if (known) return known;
  if (together.length && !fs.existsSync(file)) await readCatalogParts(project, [build, ...together], deadline);
  const raw = await once(file, async () => {
    const solids: Record<string, { hash: string; matrix: number[]; box: number[] }[]> = {};
    const why: Record<string, string> = {};
    if (build.geometry) {
      const { index } = await evaluationSplit(project, build.geometry.step, deadline);
      const identity = IDENTITY.flat();
      for (const id of ids) {
        if (project.occ.get(id)?.narration) continue;
        const names = build.geometry.solids.get(id) ?? [];
        const boxes = build.geometry.boxes.get(id) ?? [];
        const lost = names.filter(n => !index.solids[n]);
        if (!names.length || lost.length) {
          why[id] = names.length ? `solid ${lost[0]} is not in the evaluation` : 'no solid in the evaluation';
          continue;
        }
        solids[id] = names.map((n, k) => ({ hash: index.solids[n]?.identity ?? n, matrix: identity, box: [...(boxes[k]?.min ?? [0, 0, 0]), ...(boxes[k]?.max ?? [0, 0, 0])] }));
      }
    }
    for (const f of files) {
      if (build.geometry && f === build.geometry.step) continue;
      const answer = await catalogParts(f, ids.filter(id => source.get(id)?.file === f).map(id => ({ id, ...(source.get(id) as SourcePart) })), deadline);
      Object.assign(solids, answer.solids);
      Object.assign(why, answer.why);
    }
    const doc = { solids, why };
    atomicWriteFile(file, JSON.stringify(doc));
    return doc;
  }, () => JSON.parse(fs.readFileSync(file, 'utf8')) as RawCatalog, deadline);
  remainingMs(deadline);
  return catalogFrom(build, key, ids, source, raw);
}

function catalogFrom(build: Sample, key: string, ids: string[], source: ReturnType<typeof buildSources>['source'], raw: RawCatalog): Catalog {
  const missing = new Map<string, string>();
  for (const id of ids) if (!source.get(id)) missing.set(id, 'no CAD source entry in fusion_identity.json');
  for (const [id, reason] of Object.entries(raw.why ?? {})) missing.set(id, String(reason));
  let rotation: Mat = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: Vec3 = [0, 0, 0];
  const placed = new Map<string, number[]>(), boxes = new Map<string, number[]>();
  if (build.geometry) translation = [...build.geometry.offset];
  else {
    const frames: Mat[] = [];
    for (const id of ids) {
      const list = raw.solids[id];
      const first = list?.[0];
      const occ = build.seat(id);
      if (!first || !occ) continue;
      frames.push(mul(occ.world, invertRigid(rowMajor(first.matrix))));
      placed.set(id, first.matrix);
      const box = unionBox((list ?? []).map(x => x.box));
      if (box) boxes.set(id, box);
    }
    const agreed = agreedFrame(frames);
    const frame = placementsFrame(placed, boxes, id => build.seat(id), agreed ? [agreed] : [])?.frame;
    if (frame) ({ rotation, translation } = splitFrame(frame));
  }
  const F = frameMatrix(rotation, translation);
  const solids = new Map<string, SolidRef[]>();
  const frameKey = `${(F[0] ?? []).join(',')};${(F[1] ?? []).join(',')};${(F[2] ?? []).join(',')}`;
  const solidSig: string[] = [];
  let residualMm = build.geometry?.residualMm ?? 0;
  for (const id of ids) {
    const list = raw.solids[id];
    if (!list?.length) {
      if (!missing.has(id)) missing.set(id, 'no solid in its CAD source');
      continue;
    }
    const occ = build.seat(id), first = placed.get(id);
    if (!build.geometry && occ && first) {
      const gap = seatGap(F, first, boxes.get(id), occ);
      if (!gap.sits) {
        missing.set(id, `its source placement is ${gap.mm.toFixed(2)} off the Builder seat`);
        continue;
      }
      residualMm = Math.max(residualMm, gap.mm);
    }
    const rawKey = list.length === 1
      ? `${(list[0] as RawCatalog['solids'][string][number]).hash}\0${(list[0] as RawCatalog['solids'][string][number]).matrix.join(',')}\0${(list[0] as RawCatalog['solids'][string][number]).box.join(',')}`
      : list.map(x => `${x.hash}\0${x.matrix.join(',')}\0${x.box.join(',')}`).join('\u0001');
    const internKey = `${id}\0${frameKey}\0${rawKey}`;
    let entry = internedSolids.get(internKey);
    if (!entry) {
      if (internedSolids.size >= INTERNED_SOLIDS_KEPT) internedSolids.clear();
      const refs = list.map(x => makeSolidRef(x.hash, mul(F, rowMajor(x.matrix)), transformBox(F, boxFromSix(x.box))));
      Object.freeze(refs);
      internedSolids.set(internKey, entry = { id: ++nextSolidRefId, refs });
    }
    solids.set(id, entry.refs);
    solidSig.push(`${id}:${entry.id}`);
  }
  const catalog: Catalog = { key, solids, missing, frame: { rotation, translation, residualMm } };
  const genAtBuild = solidRefGen;
  const solidsSize = solids.size;
  const missingEntries = [...missing];
  const missingSize = missingEntries.length;
  let cachedSha: string | undefined;
  Object.defineProperty(catalog, 'contentSha', {
    enumerable: false,
    get(): string | undefined {
      if (solidRefGen !== genAtBuild || solids.size !== solidsSize || missing.size !== missingSize) return undefined;
      if (missingSize > 0) {
        let i = 0;
        for (const [k, v] of missing) {
          const e = missingEntries[i++];
          if (!e || e[0] !== k || e[1] !== v) return undefined;
        }
      }
      return cachedSha ??= sha256(`${key}\0${solidSig.join('\0')}\u0001${missingEntries.map(([k, v]) => `${k}\0${v}`).join('\0')}`);
    },
  });
  catalogs.set(key, catalog);
  return catalog;
}

export function knownCatalog(project: Project, build: Sample): Catalog | null {
  try {
    const { key, file, ids, source } = catalogPlace(project, build);
    return catalogs.get(key) ?? (fs.existsSync(file) ? catalogFrom(build, key, ids, source, JSON.parse(fs.readFileSync(file, 'utf8')) as RawCatalog) : null);
  } catch { return null; }
}

export const testingWorker = {
  request: (body: Json, timeoutMs?: number): Promise<Json> => flattenWorkerOf().request(body, timeoutMs),
  running: (): boolean => flattenWorkerOf().running,
  kill: (): void => flattenWorkerOf().kill(),
  setCommand: (command: (() => { file: string; args: string[] }) | null): void => {
    customFlattenCommand = command;
  },
  catalogFile: (project: Project, build: Sample): string => catalogPlace(project, build).file,
  forgetCatalogs: (): void => {
    catalogs.clear();
    partAnswers.clear();
    internedSolids.clear();
  },
  fillPartAnswersTo: (count: number): void => {
    let i = 0;
    while (partAnswers.size < count) partAnswers.set(`placeholder:${i++}`, {});
  },
  partAnswersKept: PART_ANSWERS_KEPT,
  flatParts,
};

export async function meshParts(project: Project, step: string, parts: Map<string, string[]>, deflection: number): Promise<Record<string, { positions: string; indices: string; vertices: number; triangles: number }>> {
  const source = await evaluationSlice(project, step, [...parts.values()].flat());
  const answer = requireOk(await flattenWorkerOf().request({ mesh: true, source, named: Object.fromEntries(parts), deflection }, 1800000), `tessellating ${path.basename(step)}`);
  for (const l of allLanes) l.worker.close();
  return answer['meshes'] as Record<string, { positions: string; indices: string; vertices: number; triangles: number }>;
}

type Session = { sc: SolidCraftProcess | null; scBuild: string | null; build: BuildGeometry | null; project: string; watch: ReturnType<typeof setInterval> | null };
const laneState = (lane = currentLane()): { session: Session | null; queue: Promise<unknown> } => {
  const st = lane.state as { geometry?: { session: Session | null; queue: Promise<unknown> } };
  return st.geometry ??= { session: null, queue: Promise.resolve() };
};

export interface Geometry { g: BuildGeometry; solidcraft: (parts: Iterable<string>) => Promise<SolidCraftProcess> }

export async function withGeometry<T>(project: Project, build: Sample, catalog: Catalog, work: (geo: Geometry) => Promise<T>, deadline?: number): Promise<T> {
  const lane = laneState();
  const run = async (): Promise<T> => {
    remainingMs(deadline);
    const s = lane.session ??= { sc: null, scBuild: null, build: null, project: project.dataset, watch: null };
    const fresh = emptyBuild(project, build, catalog.solids.keys());
    if (!s.build || s.build.buildKey !== build.key || s.project !== project.dataset || s.build.sourceHash !== fresh.sourceHash) {
      if (catalog.frame) Object.assign(fresh, { rotation: catalog.frame.rotation.map(r => [...r]), translation: [...catalog.frame.translation], residualMm: catalog.frame.residualMm, fitted: true });
      s.build = fresh;
      s.project = project.dataset;
      s.scBuild = null;
    }
    const g = s.build;
    const solidcraft = async (parts: Iterable<string>): Promise<SolidCraftProcess> => {
      if (!s.sc || !s.sc.alive) {
        if (s.watch) clearInterval(s.watch);
        s.sc = await SolidCraftProcess.start([path.join(defaultStateRoot(project.root), 'joins', 'flat')], remainingMs(deadline, 60000));
        s.watch = setInterval(() => { if (availableGb() < ramFloorGb()) killSession(); }, 1000).unref();
        s.scBuild = null;
      }
      if (s.scBuild !== g.buildKey) {
        await s.sc.tool('new_design', { name: `joins ${project.dataset} ${build.label}` }, remainingMs(deadline, 300000));
        g.occurrence = new Map();
        g.unmapped = [];
        g.unmappedWhy = new Map();
        s.scBuild = g.buildKey;
      }
      await addParts(s.sc, project, build, g, parts, deadline, catalog.solids);
      return s.sc;
    };
    if (!g.fitted && process.env['SOLIDCRAFT_CLI']) await solidcraft(catalog.solids.keys());
    return work({ g, solidcraft });
  };
  const next = lane.queue.then(run, run);
  lane.queue = next.catch(() => undefined);
  return next;
}

export function invalidateDesign(): void {
  const s = laneState().session;
  if (s) {
    s.build = null;
    s.scBuild = null;
  }
}

const takeSessions = (): Session[] => [...allLanes].flatMap(lane => {
  const st = laneState(lane), s = st.session;
  st.session = null;
  if (s?.watch) clearInterval(s.watch);
  return s ? [s] : [];
});
export function killSession(): void {
  for (const l of allLanes) l.worker.kill();
  for (const s of takeSessions()) s.sc?.kill('the joins process stopped its geometry session');
}
export async function closeSession(): Promise<void> {
  for (const l of allLanes) l.worker.close();
  for (const s of takeSessions()) await s.sc?.close();
}

export function sessionInfo(): Json {
  const active = [...allLanes].flatMap(l => {
    const s = laneState(l).session;
    return s ? [[l, s] as const] : [];
  });
  if (!active.length) return { running: false };
  const useSolidCraft = Boolean(process.env['SOLIDCRAFT_CLI']);
  const one = ([l, s]: readonly [Lane, Session]): Json => ({
    ...(useSolidCraft ? {} : { engine: 'opencascade' }),
    running: useSolidCraft ? !!s.sc?.alive : l.worker.running,
    ...(useSolidCraft ? (s.sc ? { pid: s.sc.pid, calls: s.sc.calls, busyMs: Math.round(s.sc.busyMs) } : { solidcraft: 'not started (no exact distance was needed)' }) : {}),
    build: s.build ? { key: s.build.buildKey, loadMs: Math.round(s.build.loadMs), flattenMs: Math.round(s.build.flattenMs), insertMs: Math.round(s.build.insertMs), residualMm: s.build.residualMm, parts: useSolidCraft ? s.build.occurrence.size : s.build.meshed.size, unmapped: s.build.unmapped.length } : null,
  });
  return active.length === 1 ? one(active[0] as readonly [Lane, Session]) : { lanes: active.map(one) };
}

interface HingeFrame { axis: Vec3; origin: Vec3 }
const pairKey = (a: string, b: string): string => `${a}|${b}`;
const EXACT_PAIR_MS = 120000;
export const toSolidCraft = (g: BuildGeometry, v: Vec3): Vec3 => rotT(g.rotation, v);
export const pointToSolidCraft = (g: BuildGeometry, p: Vec3): Vec3 => rotT(g.rotation, sub(p, g.translation));
export function sourcePosesFor(rotation: Mat, translation: Vec3, entries: Iterable<readonly [string, { world?: Mat; offset?: Vec3 }]>): Record<string, number[]> {
  const R = rotation;
  const t = translation;
  const out: Record<string, number[]> = {};
  for (const [id, { world: Q, offset }] of entries) {
    if (!Q) {
      out[id] = rotT(R, offset ?? [0, 0, 0]);
      continue;
    }
    const RtQR = [0, 1, 2].map(i => [0, 1, 2].map(j => [0, 1, 2].reduce((acc, k) => acc + (R[k]?.[i] ?? 0) * [0, 1, 2].reduce((a2, l) => a2 + (Q[k]?.[l] ?? 0) * (R[l]?.[j] ?? 0), 0), 0)));
    const v = [0, 1, 2].map(i => [0, 1, 2].reduce((acc, k) => acc + (Q[i]?.[k] ?? 0) * (t[k] ?? 0), 0) + (Q[i]?.[3] ?? 0) + (offset?.[i] ?? 0) - (t[i] ?? 0)) as Vec3;
    const w = rotT(R, v);
    out[id] = [0, 1, 2].flatMap(i => [RtQR[i]?.[0] ?? 0, RtQR[i]?.[1] ?? 0, RtQR[i]?.[2] ?? 0, w[i] ?? 0]);
  }
  return out;
}

export class Mover {
  private readonly pose = new Map<string, Pose>();
  sc: SolidCraftProcess | null;
  private readonly g: BuildGeometry;
  private readonly hinge: HingeFrame | null;
  private readonly rotations: Map<string, FrameRotation>;
  private readonly matrices = new Map<string, Mat>();
  constructor(sc: SolidCraftProcess | null, g: BuildGeometry, hinge: HingeFrame | null, rotations = new Map<string, FrameRotation>()) {
    this.sc = sc;
    this.g = g;
    this.hinge = hinge;
    this.rotations = rotations;
  }
  private worldPose(id: string, pose: Pose, home = false): Mat {
    const m = mul(this.hinge ? turnMatrix(this.hinge.axis, this.hinge.origin, pose.angle) : IDENTITY, home ? IDENTITY : this.rotations.get(id)?.matrix ?? IDENTITY);
    for (let i = 0; i < 3; i++) ((m[i] as number[])[3] as number) += pose.offset[i] as number;
    return m;
  }
  private placed(target: Map<string, Pose>): Map<string, Pose> {
    const out = new Map<string, Pose>([...this.rotations.keys()].map(id => [id, { offset: [0, 0, 0], angle: 0 }]));
    for (const [id, p] of target) out.set(id, p);
    return out;
  }
  moveCommands(target: Map<string, Pose>, home = false): { command: string; params: Json }[] {
    const out: { command: string; params: Json }[] = [];
    for (const [id, to] of this.placed(target)) {
      const matrix = this.worldPose(id, to, home);
      const deltaMatrix = mul(matrix, invertRigid(this.matrices.get(id) ?? IDENTITY));
      if (isIdentityMat(deltaMatrix, 1e-12)) continue;
      const entry = this.g.occurrence.get(id);
      const occs = entry?.occs?.length ? entry.occs : entry ? [entry.occ] : [];
      const q = matrixQuaternion(deltaMatrix);
      const half = Math.acos(Math.max(-1, Math.min(1, q[3] as number)));
      const sine = Math.sin(half);
      const axis: Vec3 = Math.abs(sine) > 1e-12 ? [(q[0] as number) / sine, (q[1] as number) / sine, (q[2] as number) / sine] : [1, 0, 0];
      const delta: Vec3 = [(deltaMatrix[0] as number[])[3] as number, (deltaMatrix[1] as number[])[3] as number, (deltaMatrix[2] as number[])[3] as number];
      for (const occ of occs) {
        if (Math.abs(sine) > 1e-12) out.push({ command: 'occurrence.move', params: { occurrence: occ, space: 'world', axis: toSolidCraft(this.g, axis), angle: 2 * half, origin: pointToSolidCraft(this.g, [0, 0, 0]) } });
        if (len(delta) > 1e-9) out.push({ command: 'occurrence.move', params: { occurrence: occ, space: 'world', translate: toSolidCraft(this.g, delta) } });
      }
      this.pose.set(id, { offset: [...to.offset], angle: to.angle });
      this.matrices.set(id, matrix);
    }
    return out;
  }
  sourcePoses(target: Map<string, Pose>): Record<string, number[]> {
    return sourcePosesFor(this.g.rotation, this.g.translation, [...this.placed(target)].map(([id, pose]) => [id, { world: this.worldPose(id, pose) }] as const));
  }
  async reset(deadline?: number): Promise<void> {
    if (!this.sc) return;
    const home = new Map<string, Pose>([...this.pose.keys()].map(id => [id, { offset: [0, 0, 0], angle: 0 }]));
    try { await this.sc.batch(this.moveCommands(home, true), remainingMs(deadline, 300000)); }
    catch (error) {
      this.sc.kill('request budget expired or native failure while resetting the design');
      throw error;
    }
  }
}

export async function distances(sc: SolidCraftProcess, g: BuildGeometry, moves: { command: string; params: Json }[], pairs: [string, string][], deadline?: number): Promise<Map<string, number>> {
  const asks: string[] = [], commands = [...moves];
  for (const [m, c] of pairs) for (const a of g.occurrence.get(m)?.bodies ?? []) for (const b of g.occurrence.get(c)?.bodies ?? []) {
    commands.push({ command: 'inspect.measure', params: { items: [{ type: 'body', name: a }, { type: 'body', name: b }] } });
    asks.push(pairKey(m, c));
  }
  const results = await sc.batch(commands, Math.min(600000, EXACT_PAIR_MS * Math.max(1, asks.length), remainingMs(deadline, 600000)));
  const out = new Map<string, number>();
  asks.forEach((key, i) => {
    const d = Number((results[moves.length + i] ?? {})['distance_mm']);
    if (Number.isFinite(d)) out.set(key, Math.min(out.get(key) ?? Infinity, d));
  });
  requirePairDistances('SolidCraft', pairs, out);
  return out;
}

export class ReadsWorkerGone extends GeometryUnavailable {}
const occtWorker = (): WorkerCommand => ({ file: occtPython(), args: ['-I', '-B', path.join(BUILDER_ROOT, 'scripts', 'joins_reads.py'), '--worker'] });
let readsGenerations = 0;

export class ReadsWorker extends JsonLineWorker {
  generation = ++readsGenerations;
  private started = false;
  constructor(command: () => WorkerCommand = occtWorker) {
    super(command, {
      label: 'the reads OCCT worker', defaultTimeoutMs: 120000, closeMs: 10000, checkStartRam: true, unref: true, goneFlag: true,
      goneError: why => new ReadsWorkerGone(why),
      stdinGone: 'the reads OCCT worker had ended before the read was asked: it is started again on the next read',
      stdinError: msg => `the reads OCCT worker stopped taking reads (${msg}): it ended, most often stopped under memory pressure`,
      timeoutMessage: ms => `the reads OCCT worker did not answer within ${Math.round(ms / 1000)} s`,
      ramFloorMessage: (avail, floor) => `available memory fell to ${avail.toFixed(2)} GB, under the floor of ${floor} GB: the read was stopped`,
    });
  }
  protected override onStart(): void {
    if (this.started) this.generation = ++readsGenerations;
    this.started = true;
  }
  get pid(): number | null { return this.proc?.pid ?? null; }
}

export const readsWorker = new ReadsWorker();
const laneReads = (): ReadsWorker => {
  const lane = currentLane();
  return lane.reads ??= lane.id === 0 ? readsWorker : new ReadsWorker();
};
export const readsInLanes = {
  get generation(): number { return laneReads().generation; },
  get pid(): number | null { return laneReads().pid; },
  request: (body: Json, timeoutMs?: number): Promise<Json> => laneReads().request(body, timeoutMs),
  close: (): void => {
    readsWorker.close();
    for (const l of allLanes) l.reads?.close();
  },
  kill: (): void => {
    readsWorker.kill();
    for (const l of allLanes) l.reads?.kill();
  },
};
process.on('exit', () => readsInLanes.kill());

import { present } from '../checked.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NATIVE_LIBRARY_INDEX, cadSourceOccurrences, nativeCadLibraryIndexPath, readNativeCadLibrarySources } from '../cad_source_identity.ts';
import { CAD_SOURCES_FILE, readCadSources } from '../cad_sources.ts';
import { STANDARD_COMPONENTS_ENV, collisionProxyPath, collisionProxyStamp, designFromPart, readCatalogue, readCollisionProxies } from '../../pipeline/frame_hardware_steps.ts';
import type { CollisionProxy } from '../../pipeline/frame_hardware_steps.ts';
import type { Mat } from '../numeric.ts';
import type { Project, Sample, Seat } from './project.ts';
import { BUILDER_ROOT, fileStamp } from './project.ts';
import { defaultStateRoot } from '../studio_local_state.ts';
import { withLock } from './locks.ts';
import { STEP_SLICE_FORMAT, sliceStep, splitStep } from './stepslice.ts';
import type { SplitIndex } from './stepslice.ts';
import type { Box, Vec3 } from './vec.ts';
import { invertRigid, len, mul, sub } from './vec.ts';
import type { Pose } from './operations.ts';
import type { FrameRotation } from './working.ts';
import { IDENTITY, matrixQuaternion, turnMatrix } from './working.ts';
import { realOf } from './tools.ts';
import { projectFolder } from '../dataset_documents.ts';

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value);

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

function solidcraftCli(): string {
  const cli = process.env['SOLIDCRAFT_CLI'] ?? '';
  if (!cli) throw new GeometryUnavailable('SOLIDCRAFT_CLI is not set: the path of solidcraft-cli');
  if (!fs.existsSync(cli)) throw new GeometryUnavailable(`SOLIDCRAFT_CLI ${cli} does not exist`);
  return cli;
}

export function mcpArgs(allowPaths: readonly string[]): string[] {
  return ['mcp', '--headless', ...allowPaths.flatMap(p => ['--allow-path', p])];
}

export function cadSourceRoot(): string {
  const root = process.env['JOINS_CAD_SOURCE_ROOT'] ?? process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '';
  if (!root) throw new GeometryUnavailable('JOINS_CAD_SOURCE_ROOT (or STUDIO_CAD_SOURCE_ROOT) is not set: the folder of <station>/<row>@v<version>.step CAD sources');
  return root;
}

export class SolidCraftProcess {
  private readonly proc: ChildProcessWithoutNullStreams;
  private readonly waiting = new Map<number, (reply: Json) => void>();
  private buffer = '';
  private next = 0;
  private dead: string | null = null;
  private stderr = '';
  workDir: string | null = null;
  calls = 0;
  busyMs = 0;

  private constructor(proc: ChildProcessWithoutNullStreams) {
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk;
      let at: number;
      while ((at = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, at);
        this.buffer = this.buffer.slice(at + 1);
        if (!line.trim()) continue;
        let reply: Json;
        try { reply = JSON.parse(line) as Json; } catch { continue; }
        const id = Number(reply['id']);
        const done = this.waiting.get(id);
        if (done) { this.waiting.delete(id); done(reply); }
      }
    });
    proc.stderr.setEncoding('utf8');
    proc.stderr.on('data', (chunk: string) => {
      if (this.workDir) return;
      this.stderr += chunk;
      for (const part of this.stderr.split(/,| and /)) {
        const folder = part.trim().replace(/^\\\\\?\\/, '');
        if (/solidcraft-mcp-/.test(folder)) { this.workDir = folder; break; }
      }
    });
    proc.on('exit', code => {
      this.dead = `SolidCraft exited (${String(code)})`;
      for (const [, done] of this.waiting) done({ error: { message: this.dead } });
      this.waiting.clear();
    });
    proc.on('error', error => {
      this.dead = `SolidCraft could not run: ${error.message}`;
      for (const [, done] of this.waiting) done({ error: { message: this.dead } });
      this.waiting.clear();
    });
  }

  static async start(allowPaths: string[], timeoutMs = 60000): Promise<SolidCraftProcess> {
    if (availableGb() < ramStartGb()) throw new GeometryUnavailable(`available memory ${availableGb().toFixed(2)} GB is under the ${ramStartGb()} GB needed to start SolidCraft`);
    remainingMs(performance.now() + timeoutMs, timeoutMs);
    const cli = solidcraftCli();
    const proc = spawn(cli, mcpArgs(allowPaths), { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const client = new SolidCraftProcess(proc);
    try {
      await client.rpc('initialize', { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'monolith-joins', version: '1' } }, timeoutMs);
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    } catch (error) {
      client.kill(`SolidCraft did not initialize: ${error instanceof Error ? error.message : String(error)}`);
      throw error instanceof GeometryUnavailable ? error : new GeometryUnavailable(String(error));
    }
    return client;
  }

  get alive(): boolean { return this.dead === null; }
  get pid(): number | undefined { return this.proc.pid; }

  async rpc(method: string, params: Json, timeoutMs = 300000): Promise<Json> {
    if (this.dead) throw new GeometryUnavailable(this.dead);
    const id = ++this.next;
    const t0 = performance.now();
    this.calls++;
    const reply = await new Promise<Json>((resolve, reject) => {
      this.waiting.set(id, resolve);
      const timer = setTimeout(() => {
        clearInterval(watch);
        this.kill(`SolidCraft did not answer ${method} within the request budget`);
        reject(new GeometryUnavailable(this.dead ?? 'timeout'));
      }, timeoutMs);
      const watch = setInterval(() => {
        if (availableGb() < ramFloorGb()) {
          clearInterval(watch); clearTimeout(timer);
          this.kill(`available memory fell to ${availableGb().toFixed(2)} GB, under the floor of ${ramFloorGb()} GB`);
          reject(new GeometryUnavailable(this.dead ?? 'memory floor'));
        }
      }, 200);
      this.waiting.set(id, r => { clearInterval(watch); clearTimeout(timer); resolve(r); });
      this.proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
    this.busyMs += performance.now() - t0;
    const trace = process.env['JOINS_TRACE'];
    if (trace) {
      const args = isRecord(params['arguments']) ? params['arguments'] : {};
      const what = Array.isArray(args['commands']) ? (args['commands'] as Json[]).map(c => String(c['command'])).join(',') : String(args['command'] ?? params['name'] ?? method);
      const pairs = Array.isArray(args['commands']) ? (args['commands'] as Json[]).filter(c => c['command'] === 'inspect.measure').map(c => {
        const items = isRecord(c['params']) && Array.isArray(c['params']['items']) ? c['params']['items'] as Json[] : [];
        return items.map(x => String(x['name'] ?? '')).join(' x ');
      }) : [];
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
    try { value = JSON.parse(text); } catch { /* plain text */ }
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
    try { this.proc.kill(); } catch { /* already gone */ }
  }

  async close(): Promise<void> {
    if (this.dead) return;
    this.proc.stdin.end();
    await new Promise<void>(resolve => {
      const timer = setTimeout(() => { this.kill('closed'); resolve(); }, 5000);
      this.proc.on('exit', () => { clearTimeout(timer); resolve(); });
    });
  }
}

export interface BuildGeometry {
  buildKey: string
  sourceHash: string
  files: string[]
  occurrence: Map<string, { occ: number; occs?: number[]; bodies: string[] }>
  unmapped: string[]
  unmappedWhy: Map<string, string>
  rotation: Mat
  translation: Vec3
  residualMm: number
  fitted: boolean
  loadMs: number
  flattenMs: number
  insertMs: number
  meshKey: string
  meshed: Set<string>
  meshGen: number
  meshMs: number
  boundCalls: number
}

interface SourcePart { file: string; path: string; without?: string[]; names?: string[]; local?: number[]; partFrame?: number[]; transform?:number[] }
export type RequestedPart = Omit<SourcePart, 'file'> & { id: string };
const pathKey = (part: Pick<SourcePart, 'path' | 'without'>): string => part.without ? `${part.path}-${JSON.stringify(part.without)}` : part.path;
function boundBelow(bound: readonly (readonly [file: string, path: string])[]): (file: string, at: string) => { without?: string[] } {
  const below = new Map<string, Set<string>>(bound.map(([file, at]) => [`${file}\0${at}`, new Set()]));
  for (const [file, at] of bound) for (let cut = at.indexOf('+'); cut >= 0; cut = at.indexOf('+', cut + 1)) below.get(`${file}\0${at.slice(0, cut)}`)?.add(at);
  return (file, at) => { const without = [...below.get(`${file}\0${at}`) ?? []].sort(); return without.length ? { without } : {}; };
}
export function sourcePartsRequest(parts: RequestedPart[]): { occ: Record<string, string>; without?: Record<string, string[]>; named: Record<string, string[]>; local: Record<string, number[]>; partFrames?: Record<string, number[]>; transforms?:Record<string,number[]> } {
  return {
    occ: Object.fromEntries(parts.filter(p => !p.names && !p.local).map(p => [p.id, p.path])),
    ...(parts.some(p => p.without) ? { without: Object.fromEntries(parts.flatMap(p => p.without ? [[p.id, p.without]] : [])) } : {}),
    named: Object.fromEntries(parts.filter(p => p.names).map(p => [p.id, p.names as string[]])),
    local: Object.fromEntries(parts.filter(p => p.local).map(p => [p.id, p.local as number[]])),
    ...(parts.some(p => p.partFrame) ? { partFrames: Object.fromEntries(parts.flatMap(p => p.partFrame ? [[p.id, p.partFrame]] : [])) } : {}),
    ...(parts.some(p=>p.transform)?{transforms:Object.fromEntries(parts.filter(p=>p.transform).map(p=>[p.id,present(p.transform,'required scene asset value')]))}:{}),
  };
}
type ProxyCandidate = { proxy: CollisionProxy; designFromPart: Mat };
type ProxyIndex = { stamp: string; byStepSha: Map<string, ProxyCandidate>; byRawSha: Map<string, ProxyCandidate>; byFingerprint: Map<string, ProxyCandidate[]>; byLineageComp: Map<string, ProxyCandidate[]> };
let cachedProxyIndex: ProxyIndex | null = null;
const proxyKeys = new Map<string, string>();
const partLibraryCache = new Map<string, { stamp: string; fingerprints: Map<string, string> }>();
const isIdentityMat = (m: Mat): boolean => m.every((row, i) => row.every((v, j) => Math.abs(v - (i === j ? 1 : 0)) < 1e-9));
function collisionIndex(): ProxyIndex | null {
  const stamp = collisionProxyStamp();
  if (cachedProxyIndex?.stamp === stamp) return cachedProxyIndex.byStepSha.size || cachedProxyIndex.byRawSha.size || cachedProxyIndex.byFingerprint.size || cachedProxyIndex.byLineageComp.size ? cachedProxyIndex : null;
  const proxies = readCollisionProxies(), catalogue = readCatalogue();
  const byStepSha = new Map<string, ProxyCandidate>(), byRawSha = new Map<string, ProxyCandidate>();
  const byFingerprint = new Map<string, ProxyCandidate[]>(), byLineageComp = new Map<string, ProxyCandidate[]>();
  const lineageEntries = new Map<string, Set<string>>();
  for (const [id, rec] of Object.entries(catalogue)) {
    if (!rec.source?.lineage || !rec.sourceComponentId) continue;
    const k = `${rec.source.lineage}\0${rec.sourceComponentId}`;
    const set = lineageEntries.get(k) ?? new Set<string>();
    set.add(rec.fingerprint || id);
    lineageEntries.set(k, set);
  }
  for (const [id, proxy] of Object.entries(proxies)) {
    const rec = catalogue[id];
    if (!rec || !proxy?.step || !proxy.sha256 || proxy.boundsMm?.length !== 6) continue;
    const d = designFromPart(rec), rawMat: Mat = [...d.map(row => [...row]), [0, 0, 0, 1]];
    const mat: Mat = isIdentityMat(rawMat) ? IDENTITY : rawMat;
    const item: ProxyCandidate = { proxy, designFromPart: mat };
    if (rec.sha256?.step) byStepSha.set(rec.sha256.step, item);
    if (rec.rawFusionSha256?.step) byRawSha.set(rec.rawFusionSha256.step, item);
    if (rec.fingerprint) byFingerprint.set(rec.fingerprint, [...(byFingerprint.get(rec.fingerprint) ?? []), item]);
    if (rec.source?.lineage && rec.sourceComponentId) {
      const k = `${rec.source.lineage}\0${rec.sourceComponentId}`;
      if ((lineageEntries.get(k)?.size ?? 0) === 1) byLineageComp.set(k, [...(byLineageComp.get(k) ?? []), item]);
    }
  }
  cachedProxyIndex = { stamp, byStepSha, byRawSha, byFingerprint, byLineageComp };
  return byStepSha.size || byRawSha.size || byFingerprint.size || byLineageComp.size ? cachedProxyIndex : null;
}
function partLibraryFingerprints(folder: string): ReadonlyMap<string, string> {
  const glbFile = path.join(folder, 'shared.glb'), manifestFile = path.join(folder, 'manifest.json');
  const stamp = `${fileStamp(glbFile)}|${fileStamp(manifestFile)}`;
  const known = partLibraryCache.get(folder);
  if (known?.stamp === stamp) return known.fingerprints;
  const fingerprints = new Map<string, string>();
  if (fs.existsSync(glbFile) && fs.existsSync(manifestFile)) {
    try {
      const fd = fs.openSync(glbFile, 'r'), head = Buffer.alloc(20);
      try {
        const size = fs.fstatSync(fd).size;
        if (size >= 20 && fs.readSync(fd, head, 0, 20, 0) === 20 && head.subarray(0, 4).toString('latin1') === 'glTF' && head.readUInt32LE(4) === 2 && head.readUInt32LE(16) === 0x4e4f534a) {
          const jlen = head.readUInt32LE(12);
          if (jlen > 0 && jlen <= Math.min(size - 20, 64 << 20)) {
            const jbuf = Buffer.alloc(jlen);
            if (fs.readSync(fd, jbuf, 0, jlen, 20) === jlen) {
              const doc = JSON.parse(jbuf.toString('utf8')) as Json;
              const pl = isRecord(doc['asset']) && isRecord(doc['asset']['extras']) && isRecord(doc['asset']['extras']['partLibrary']) && isRecord(doc['asset']['extras']['partLibrary']['parts']) ? doc['asset']['extras']['partLibrary']['parts'] : null;
              if (pl) {
                const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as Json;
                for (const variant of Object.values(manifest)) if (isRecord(variant) && Array.isArray(variant['parts'])) for (const p of variant['parts'] as Json[]) {
                  const occId = typeof p['occId'] === 'string' ? p['occId'] : '', comp = typeof p['comp'] === 'string' ? p['comp'] : '';
                  const fp = pl[comp] ?? pl[comp.split('__')[0] ?? ''];
                  if (occId && typeof fp === 'string') fingerprints.set(occId, fp);
                }
              }
            }
          }
        }
      } finally { fs.closeSync(fd); }
    } catch { fingerprints.clear(); }
  }
  partLibraryCache.set(folder, { stamp, fingerprints });
  return fingerprints;
}
function proxyBoxFits(bounds: readonly number[], frame: Mat, local: Box | undefined): boolean {
  if (!local || bounds.length !== 6) return false;
  const box = frameBox([0, 1, 2].map(i => [frame[i]?.[0] ?? 0, frame[i]?.[1] ?? 0, frame[i]?.[2] ?? 0]), [frame[0]?.[3] ?? 0, frame[1]?.[3] ?? 0, frame[2]?.[3] ?? 0], [...bounds]);
  return [0, 1, 2].every(i => Math.abs((box.min[i] ?? 0) - (local.min[i] ?? 0)) <= 0.1 && Math.abs((box.max[i] ?? 0) - (local.max[i] ?? 0)) <= 0.1);
}
function pickCollisionProxy(project: Project, seat: Seat | undefined, sha256: string | undefined, fingerprint: string | undefined, lineageKey: string | undefined): { file: string; local: number[]; partFrame?: number[] } | null {
  if (!seat) return null;
  const idx = collisionIndex();
  if (!idx) return null;
  let chosen: { proxy: CollisionProxy; frame: Mat } | null = null;
  const directStep = sha256 ? idx.byStepSha.get(sha256) : undefined;
  if (directStep && (!seat.local || proxyBoxFits(directStep.proxy.boundsMm, IDENTITY, seat.local))) chosen = { proxy: directStep.proxy, frame: IDENTITY };
  if (!chosen) {
    const directRaw = sha256 ? idx.byRawSha.get(sha256) : undefined;
    if (directRaw && (!seat.local || proxyBoxFits(directRaw.proxy.boundsMm, directRaw.designFromPart, seat.local))) chosen = { proxy: directRaw.proxy, frame: directRaw.designFromPart };
  }
  if (!chosen) {
    const list = (fingerprint ? idx.byFingerprint.get(fingerprint) : undefined) ?? (lineageKey ? idx.byLineageComp.get(lineageKey) : undefined) ?? [];
    const fitted = new Map<string, { proxy: CollisionProxy; frame: Mat }>();
    for (const c of list) {
      const frame = proxyBoxFits(c.proxy.boundsMm, IDENTITY, seat.local) ? IDENTITY : proxyBoxFits(c.proxy.boundsMm, c.designFromPart, seat.local) ? c.designFromPart : null;
      if (frame) fitted.set(`${c.proxy.sha256}|${frame === IDENTITY ? 'I' : frame.flat().map(v => Math.round(v * 1e6)).join(',')}`, { proxy: c.proxy, frame });
    }
    if (fitted.size === 1) chosen = [...fitted.values()][0] ?? null;
  }
  if (!chosen) return null;
  const file = collisionProxyPath(chosen.proxy.step, chosen.proxy.sha256, path.join(defaultStateRoot(project.root), 'joins', 'collision'));
  if (!file) return null;
  proxyKeys.set(file, `standard-components/${chosen.proxy.step}`);
  return { file, local: seat.world.flat(), ...(chosen.frame === IDENTITY ? {} : { partFrame: chosen.frame.flat() }) };
}
export function buildSources(project: Project, build: Sample, requested:Iterable<string> = build.occIds): { files: string[]; source: Map<string, SourcePart>; inputs?: string[] } {
  const requestedIds=[...new Set([...requested].map(realOf))];
  const withNarration=(result:{files:string[];source:Map<string,SourcePart>;inputs?:string[]})=>{
    const files=new Set(result.files),source=result.source;
    for(const id of requestedIds){
      const occurrence=project.occ?.get(id),narration=occurrence?.narration;
      if(!occurrence||!narration) continue;
      const file=path.join(process.env['STUDIO_SCENE_ASSET_SOURCE_ROOT']||cadSourceRoot(),narration.source.file);
      if(!fs.existsSync(file)||fileSha(file)!==narration.source.sha256) throw new GeometryUnavailable(`scene asset STEP is missing or changed: ${narration.source.file}`);
      const transform=narration.transform.slice(),seat=build.seat(id);
      if(seat) for(let axis=0;axis<3;axis++) transform[axis*4+3]=present(transform[axis*4+3],'required scene asset value')+present(present(seat.world[axis],'required scene asset value')[3],'required scene asset value')-present(present(occurrence.world[axis],'required scene asset value')[3],'required scene asset value');
      if(build.geometry)for(let axis=0;axis<3;axis++)transform[axis*4+3]=present(transform[axis*4+3],'source translation')-present(build.geometry.offset[axis],'evaluation offset');
      source.set(id,{file,path:narration.path,transform});files.add(file);
    }
    return {...result,files:[...files].sort(),source};
  };
  if(requestedIds.length&&requestedIds.every(id=>project.occ?.get(id)?.narration)) return withNarration({files:[],source:new Map()});
  if (build.geometry) {
    const step = build.geometry.step;
    if (!fs.existsSync(step)) throw new GeometryUnavailable(`the evaluation ${step} is missing`);
    return withNarration({ files: [step], source: new Map([...build.geometry.solids].map(([id, names]) => [id, { file: step, path: '', names }])) });
  }
  const folder = projectFolder(project.root, project.projectId);
  const imported = readCadSources(folder);
  if (imported) {
    const root = cadSourceRoot(), files = new Set<string>(), source = new Map<string, SourcePart>();
    const below = boundBelow(Object.values(imported.occurrences).map(entry => [entry.file, entry.path]));
    const fingerprints = collisionIndex() ? partLibraryFingerprints(folder) : null;
    for (const id of build.occIds) {
      if (project.occ?.get(id)?.narration) continue;
      const entry = imported.occurrences[id], file = entry ? imported.files[entry.file] : undefined;
      if (!entry || !file) continue;
      if ((entry as { part?: boolean }).part) {
        const seat = build.seat(id);
        const proxy = fingerprints ? pickCollisionProxy(project, seat, file.sha256, fingerprints.get(id), undefined) : null;
        if (proxy) {
          files.add(proxy.file);
          source.set(id, { file: proxy.file, path: '', local: proxy.local, ...(proxy.partFrame ? { partFrame: proxy.partFrame } : {}) });
          continue;
        }
      }
      const target = path.join(root, entry.file);
      if (!files.has(target)) {
        if (!fs.existsSync(target)) throw new GeometryUnavailable(`the CAD source ${entry.file} is missing from ${root}`);
        if (fileSha(target) !== file.sha256) throw new GeometryUnavailable(`the CAD source ${entry.file} has a different sha256`);
        files.add(target);
      }
      if ((entry as { part?: boolean }).part) {
        const seat = build.seat(id);
        if (seat) source.set(id, { file: target, path: '', local: seat.world.flat() });
        continue;
      }
      source.set(id, { file: target, path: entry.path, ...below(entry.file, entry.path) });
    }
    return withNarration({ files: [...files].sort(), source });
  }
  const identityFile = path.join(folder, 'fusion_identity.json');
  if (!fs.existsSync(identityFile)) throw new GeometryUnavailable(`${project.dataset} has no cad_sources.json or fusion_identity.json, so its CAD source is unknown`);
  const identity = readIdentity(identityFile);
  const index = nativeCadLibraryIndexPath(identity, cadSourceRoot());
  const rows = sourceRowsOf(identity, index, cadSourceRoot());
  const files = new Set<string>();
  const source = new Map<string, SourcePart>();
  for (const id of build.occIds) {
    if(project.occ?.get(id)?.narration)continue;
    const row = rows.get(id);
    if (!row) continue;
    if (row.sha256) {
      const seat = build.seat(id);
      const proxy = pickCollisionProxy(project, seat, String(row.sha256), undefined, row.lineageKey);
      if (proxy) {
        files.add(proxy.file);
        source.set(id, { file: proxy.file, path: '', local: proxy.local, ...(proxy.partFrame ? { partFrame: proxy.partFrame } : {}) });
        continue;
      }
      const file = row.file;
      files.add(file);
      if (!fs.existsSync(file)) throw new GeometryUnavailable(`the CAD source ${file} is missing`);
      if (fileSha(file) !== row.sha256) throw new GeometryUnavailable(`the qualified CAD source ${file} has a different sha256`);
      if (!seat) continue;
      source.set(id, { file, path: '', local: seat.world.flat() });
    } else {
      files.add(row.file);
      source.set(id, { file: row.file, path: row.stepPath, ...(row.without ? { without: row.without } : {}) });
    }
  }
  for (const file of files) if (!fs.existsSync(file)) throw new GeometryUnavailable(`the CAD source ${file} is missing`);
  return withNarration({ files: [...files].sort(), source, ...(index ? { inputs: [index] } : {}) });
}

interface SourceRow { file: string; stepPath: string; sha256?: unknown; without?: string[]; lineageKey?: string }
const sourceRows = new WeakMap<Json, { key: string; rows: Map<string, SourceRow> }>();
function sourceRowsOf(identity: Json, index: string | null, root: string): Map<string, SourceRow> {
  let key = `${root}\0${String(index)}`;
  if (index) key += `:${fileStamp(index)}`;
  const known = sourceRows.get(identity);
  if (known?.key === key) return known.rows;
  const versions = new Map<string, unknown>();
  for (const source of Array.isArray(identity['sources']) ? identity['sources'] as Json[] : []) if (isRecord(source)) versions.set(String(source['station']), source['version']);
  const nativeLibraries = readNativeCadLibrarySources(index);
  const lineageBySha = new Map(nativeLibraries.map(lib => [lib.sha256, `${lib.lineage}\0${lib.componentId}`]));
  const occurrences = cadSourceOccurrences(identity, nativeLibraries);
  const raws = isRecord(identity['occurrences']) ? identity['occurrences'] : {};
  const rows = new Map<string, SourceRow>();
  for (const id of new Set([...Object.keys(raws), ...Object.keys(occurrences)])) {
    const raw = raws[id];
    const legacy = isRecord(raw) && String(raw['station'] ?? '') !== '' && String(raw['row'] ?? '') !== '' && String(raw['stepPath'] ?? raw['path'] ?? '') !== '';
    const entry = legacy ? raw : occurrences[id];
    if (!isRecord(entry)) continue;
    const station = String(entry['station'] ?? ''), row = String(entry['row'] ?? '');
    if (!entry.sha256 && !legacy) continue;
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

const identityCache = new Map<string, { stamp: string; doc: Json }>();
function readIdentity(file: string): Json {
  const stamp = fileStamp(file);
  const known = identityCache.get(file);
  if (known && known.stamp === stamp) return known.doc;
  const doc = JSON.parse(fs.readFileSync(file, 'utf8')) as Json;
  identityCache.set(file, { stamp, doc });
  return doc;
}

const fileShas = new Map<string, { stamp: string; sha: string }>();
export function fileSha(file: string): string {
  const stamp = fileStamp(file);
  const known = fileShas.get(file);
  if (known && known.stamp === stamp) return known.sha;
  const sha = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fileShas.set(file, { stamp, sha });
  return sha;
}

export function occtPython(): string {
  const python = process.env['JOINS_OCCT_PYTHON'] ?? process.env['STUDIO_NATIVE_OCCT_PYTHON'] ?? '';
  if (!python) throw new GeometryUnavailable('JOINS_OCCT_PYTHON (or STUDIO_NATIVE_OCCT_PYTHON) is not set: the Python with OpenCascade (cadquery-ocp) that reads CAD sources');
  if (!fs.existsSync(python)) throw new GeometryUnavailable(`the OCCT Python ${python} does not exist`);
  return python;
}

let customFlattenCommand: (() => { file: string; args: string[] }) | null = null;
const flattenCommand = (): { file: string; args: string[] } => customFlattenCommand
  ? customFlattenCommand()
  : ({ file: occtPython(), args: ['-I', '-B', path.join(BUILDER_ROOT, 'scripts', 'joins_flatten_step.py'), '--worker'] });

function readReplies(proc: ChildProcessWithoutNullStreams, waiting: ((reply: Json) => void)[], ready: () => void): void {
  let buffer = '';
  proc.stdout.setEncoding('utf8');
  proc.stderr.on('data', () => undefined);
  proc.stdout.on('data', (chunk: string) => {
    buffer += chunk;
    for (let at = buffer.indexOf('\n'); at >= 0; at = buffer.indexOf('\n')) {
      const line = buffer.slice(0, at);
      buffer = buffer.slice(at + 1);
      let reply: Json;
      try { reply = JSON.parse(line) as Json; } catch { continue; }
      if (reply['ready']) ready(); else waiting.shift()?.(reply);
    }
  });
}

export class FlattenWorker {
  private readonly command: () => { file: string; args: string[] };
  constructor(command: () => { file: string; args: string[] } = flattenCommand) { this.command = command; }
  private proc: ChildProcessWithoutNullStreams | null = null;
  private readonly closing = new Set<ChildProcessWithoutNullStreams>();
  private waiting: ((reply: Json) => void)[] = [];
  private ready: Promise<void> | null = null;
  generation = 0;
  private start(): Promise<void> {
    const { file, args } = this.command();
    const proc = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    this.generation++;
    const waiting: ((reply: Json) => void)[] = [];
    this.waiting = waiting;
    const ready = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new GeometryUnavailable('the OCCT worker did not start within 120 s')); this.stop(proc); }, 120000);
      readReplies(proc, waiting, () => { clearTimeout(timer); resolve(); });
      const gone = (why: string): void => {
        clearTimeout(timer);
        this.closing.delete(proc);
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        reject(new GeometryUnavailable(why));
        for (const done of waiting.splice(0)) done({ ok: false, error: why });
      };
      proc.on('exit', code => gone(`the OCCT worker exited (${String(code)})`));
      proc.on('error', error => gone(`the OCCT worker could not run: ${error.message}`));
      proc.stdin.on('error', error => { try { proc.kill(); } catch { /* gone */ } gone(`the OCCT worker stopped taking requests (${error.message}): it ended, most often stopped under memory pressure`); });
    });
    return ready;
  }
  async request(body: Json, timeoutMs = 600000): Promise<Json> {
    const deadline = performance.now() + timeoutMs;
    const waitForReady = async (): Promise<void> => {
      const left = remainingMs(deadline, timeoutMs);
      this.ready ??= this.start();
      const starting = this.proc;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([this.ready, new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => { reject(new GeometryUnavailable('the OCCT worker did not start within the request budget')); if (starting) this.stop(starting); }, left);
        })]);
      } finally { if (timer) clearTimeout(timer); }
    };
    await waitForReady();
    if (!this.proc) {
      remainingMs(deadline, timeoutMs);
      this.ready = this.start();
      await waitForReady();
    }
    const proc = this.proc;
    if (!proc) throw new GeometryUnavailable('the OCCT worker is not running');
    const waiting = this.waiting;
    const t0 = performance.now();
    const trace0 = process.env['JOINS_TRACE'];
    if (trace0 && process.env['JOINS_TRACE_BODIES'] && body['advance'] === true) fs.appendFileSync(trace0, JSON.stringify({ at: new Date().toISOString(), what: 'occt.advance.begin', ms: 0, body }) + '\n');
    const answer = await new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => { clearInterval(watch); reject(new GeometryUnavailable('the OCCT worker did not answer within the request budget')); this.stop(proc); }, remainingMs(deadline, timeoutMs));
      const watch = setInterval(() => {
        if (availableGb() < ramFloorGb()) { clearInterval(watch); clearTimeout(timer); reject(new GeometryUnavailable(`available memory fell to ${availableGb().toFixed(2)} GB while the OCCT worker read the CAD source, under the floor of ${ramFloorGb()} GB`)); this.stop(proc); }
      }, 500);
      waiting.push(reply => { clearTimeout(timer); clearInterval(watch); resolve(reply); });
      if (proc.exitCode !== null || proc.signalCode !== null || !proc.stdin.writable) {
        waiting.pop();
        clearTimeout(timer);
        clearInterval(watch);
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        reject(new GeometryUnavailable('the OCCT worker had ended before the request was asked: it is started again on the next request'));
        return;
      }
      proc.stdin.write(JSON.stringify(body) + '\n');
    });
    const trace = process.env['JOINS_TRACE'];
    if (trace) {
      const what = ['bounds', 'advance', 'scene', 'catalog', 'mesh', 'depth', 'common', 'exact', 'placementBounds'].find(k => body[k] === true) ?? 'flatten';
      const pairs = Array.isArray(body['pairs']) ? body['pairs'].length : undefined;
      fs.appendFileSync(trace, JSON.stringify({ at: new Date().toISOString(), what: `occt.${what}`, ms: Math.round(performance.now() - t0), workerMs: answer['ms'], ...(pairs !== undefined ? { pairs } : {}), ...(process.env['JOINS_TRACE_BODIES'] && (what === 'advance' || what === 'bounds' || what === 'scene' || what === 'depth' || what === 'common') ? { body } : {}) }) + '\n');
    }
    return answer;
  }
  private stop(proc: ChildProcessWithoutNullStreams): void {
    if (this.proc === proc) { this.proc = null; this.ready = null; this.waiting = []; }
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
    setTimeout(() => { if (this.closing.has(proc)) { try { proc.kill(); } catch { /* gone */ } } }, 30000).unref();
  }
  kill(): void {
    for (const proc of [this.proc, ...this.closing]) { try { proc?.kill(); } catch { /* already gone */ } }
    this.closing.clear();
    this.proc = null;
    this.ready = null;
  }
  get running(): boolean { return !!this.proc || this.closing.size > 0; }
}

export interface Lane { id: number; worker: FlattenWorker; reads?: ReadsWorker; state: Record<string, unknown> }
const laneStore = new AsyncLocalStorage<Lane>();
const mainLane: Lane = { id: 0, worker: new FlattenWorker(), state: {} };
const allLanes: Lane[] = [mainLane];
export const currentLane = (): Lane => laneStore.getStore() ?? mainLane;
const everyLane = (): Lane[] => [...allLanes];
export const inLane = <T>(lane: Lane, work: () => Promise<T>): Promise<T> => laneStore.run(lane, work);
export function lanesFor(n: number): Lane[] {
  while (allLanes.length < n) allLanes.push({ id: allLanes.length, worker: new FlattenWorker(), state: {} });
  return allLanes.slice(0, Math.max(1, n));
}
export function laneCount(): number {
  const asked = Number(process.env['JOINS_LANES']);
  if (Number.isFinite(asked) && asked >= 1) return Math.floor(asked);
  const byMemory = Math.floor((availableGb() - ramFloorGb() - 2) / 2);
  return Math.max(1, Math.min(Math.floor(os.cpus().length / 2), byMemory));
}
const flattenWorkerOf = (): FlattenWorker => currentLane().worker;
const closeFlattenWorker = (): void => { for (const l of allLanes) l.worker.close(); };
const killFlattenWorker = (): void => { for (const l of allLanes) l.worker.kill(); };

export function sourceOf<T>(source: ReadonlyMap<string, T>, id: string): T | undefined {
  return source.get(id) ?? source.get(realOf(id));
}

export async function ensureMeshes(project: Project, build: Sample, g: BuildGeometry, ids: Iterable<string>, timeoutMs = 1800000): Promise<void> {
  const deadline = performance.now() + timeoutMs;
  remainingMs(deadline);
  if (g.meshGen !== flattenWorkerOf().generation) { g.meshed = new Set(); g.meshGen = flattenWorkerOf().generation; }
  const need = [...new Set(ids)].filter(id => !g.meshed.has(id) && !g.unmapped.includes(id));
  if (!need.length) return;
  const t0 = performance.now();
  const { source } = buildSources(project, build, need);
  const byFile = new Map<string, RequestedPart[]>();
  for (const id of need) {
    const s = sourceOf(source, id);
    if (s) byFile.set(s.file, [...(byFile.get(s.file) ?? []), { id, ...s }]);
  }
  for (const [file, parts] of byFile) {
    const named = parts.some(p => p.names);
    const from = named ? await evaluationSlice(project, file, parts.flatMap(p => p.names ?? []), deadline) : file;
    const answer = await flattenWorkerOf().request({
      scene: true, key: g.meshKey, source: from,
      ...sourcePartsRequest(parts),
    }, remainingMs(deadline, timeoutMs));
    if (answer['ok'] !== true) throw new GeometryUnavailable(`tessellating ${path.basename(file)} failed: ${String(answer['error'] ?? 'no answer')}`);
    if (g.meshGen !== flattenWorkerOf().generation) { g.meshed = new Set(); g.meshGen = flattenWorkerOf().generation; }
    for (const id of Array.isArray(answer['meshed']) ? answer['meshed'] as string[] : []) g.meshed.add(id);
  }
  g.meshMs += performance.now() - t0;
}

export interface SourceTurn { axis: number[]; center: number[]; angle: number }
function pairPoses(pairs: readonly [string, string][], poses: Record<string, number[]>): Record<string, number[]> {
  return Object.fromEntries([...new Set(pairs.flat())].flatMap(id => {
    const pose = poses[id];
    return Object.hasOwn(poses, id) && pose !== undefined ? [[id, pose] as const] : [];
  }));
}
async function askMeshed(project: Project, build: Sample, g: BuildGeometry, parts: string[], what: string, deadline: number, timeoutMs: number, body: (left: () => number) => Json): Promise<Json> {
  for (let attempt = 0; ; attempt++) {
    await ensureMeshes(project, build, g, parts, remainingMs(deadline, timeoutMs));
    const answer = await flattenWorkerOf().request({ key: g.meshKey, ...body(() => remainingMs(deadline, timeoutMs)) }, remainingMs(deadline, timeoutMs));
    if (answer['ok'] === true) return answer;
    if (answer['reload'] === true && attempt === 0) { g.meshed = new Set(); continue; }
    throw new GeometryUnavailable(`${what} failed: ${String(answer['error'] ?? 'no answer')}`);
  }
}
export async function placementBounds(project:Project,build:Sample,g:BuildGeometry,poses:Record<string,number[]>,timeoutMs=120000):Promise<Map<string,Box>> {
  const deadline=performance.now()+timeoutMs;
  const parts=Object.keys(poses);
  const frame=[0,1,2].flatMap(i=>[...(g.rotation[i]??[]),g.translation[i]??0]);
  const answer=await askMeshed(project,build,g,parts,'reading oriented support bounds',deadline,timeoutMs,()=>({placementBounds:true,parts,poses,frame}));
  if(!isRecord(answer['boxes'])) throw new GeometryUnavailable(`reading oriented support bounds failed: ${String(answer['error']??'no answer')}`);
  return new Map(Object.entries(answer['boxes']).map(([id,raw])=>{
    const b=raw as number[];
    if(b.length!==6||!b.every(Number.isFinite)) throw new GeometryUnavailable('the OCCT worker returned invalid placed bounds');
    return [id,{min:b.slice(0,3) as Vec3,max:b.slice(3,6) as Vec3}];
  }));
}
export async function distanceAdvance(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], starts: number[], continues: (Json | null)[], from: Record<string, number[]>, to: Record<string, number[]>, touch: number, cap: number, turn?: SourceTurn, timeoutMs = 600000): Promise<{ events: { kind: 'apart' | 'within' | 'undecided' | 'paused' | 'bare'; at: number; continuation?: Json }[]; calls: number }> {
  const deadline = performance.now() + timeoutMs;
  const answer = await askMeshed(project, build, g, pairs.flat(), 'advancing along a phase', deadline, timeoutMs, () => ({ advance: true, pairs, starts, continues, from: pairPoses(pairs, from), to: pairPoses(pairs, to), touch, cap, minLength: 1.0, depth: 12, maxMs: 15000, ...(turn ? { turn } : {}) }));
  g.boundCalls++;
  const raw = Array.isArray(answer['events']) ? answer['events'] as Json[] : [];
  const events = pairs.map((_, i) => {
    const e = raw[i] ?? {};
    const kind = (['apart', 'within', 'undecided', 'paused', 'bare'] as const).find(x => e[x] === true);
    if (!kind) throw new GeometryUnavailable('the OCCT worker answered an advancement without its event');
    return { kind, at: Number(e['at'] ?? 1), ...(isRecord(e['continue']) ? { continuation: e['continue'] } : {}) };
  });
  const calls = isRecord(answer['calls']) ? Number(answer['calls']['swept'] ?? 0) + Number(answer['calls']['bounds'] ?? 0) : 0;
  return { events, calls };
}

export interface DistanceBound { lb: number; ub: number; overlap: boolean; unresolved?: true }

export async function distanceBounds(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, cap: number, timeoutMs = 600000, within?: number, decide?: boolean): Promise<DistanceBound[]> {
  const deadline = performance.now() + timeoutMs;
  const answer = await askMeshed(project, build, g, pairs.flat(), 'distance bounds', deadline, timeoutMs, left => ({ bounds: true, pairs, poses: pairPoses(pairs, poses), cap, maxMs: Math.min(15000, left()), ...(within !== undefined ? { within } : {}), ...(decide && within !== undefined ? { decide: true } : {}) }));
  const lb = answer['lb'] as number[], ub = answer['ub'] as number[], over = answer['overlap'] as boolean[];
  g.boundCalls++;
  return pairs.map((_, i) => ({ lb: Number(lb[i]), ub: Number(ub[i]), overlap: over[i] === true, ...((answer['unresolved'] as boolean[] | undefined)?.[i] ? { unresolved: true as const } : {}) }));
}

export async function distanceDepth(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, timeoutMs = 600000): Promise<number[]> {
  const deadline = performance.now() + timeoutMs;
  const answer = await askMeshed(project, build, g, pairs.flat(), 'overlap depth', deadline, timeoutMs, () => ({ depth: true, pairs, poses: pairPoses(pairs, poses) }));
  g.boundCalls++;
  return (answer['depth'] as number[]).map(Number);
}

export async function distanceCommon(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, timeoutMs = 600000): Promise<{ volume: number; small: number; area: number }[]> {
  const deadline = performance.now() + timeoutMs;
  const answer = await askMeshed(project, build, g, pairs.flat(), 'common volume', deadline, timeoutMs, () => ({ common: true, pairs, poses: pairPoses(pairs, poses) }));
  g.boundCalls++;
  const small = (answer['small'] as number[] | undefined) ?? [], area = (answer['area'] as number[] | undefined) ?? [];
  return (answer['volume'] as number[]).map((v, i) => ({ volume: Number(v), small: Number(small[i] ?? -1), area: Number(area[i] ?? -1) }));
}

export async function distanceExact(project: Project, build: Sample, g: BuildGeometry, pairs: [string, string][], poses: Record<string, number[]>, deadline?: number): Promise<Map<string, number>> {
  if (!pairs.length) return new Map();
  const limit = Math.min(600000, EXACT_PAIR_MS * Math.max(1, pairs.length), remainingMs(deadline, 600000));
  const until = performance.now() + limit;
  const answer = await askMeshed(project, build, g, pairs.flat(), 'exact distance', until, limit, () => ({ exact: true, pairs, poses: pairPoses(pairs, poses) }));
  const raw = Array.isArray(answer['distances']) ? answer['distances'] as unknown[] : [];
  const out = new Map<string, number>();
  pairs.forEach(([m, c], i) => {
    const value = raw[i];
    const d = Number(value);
    if (value !== null && value !== undefined && Number.isFinite(d)) out.set(pairKey(m, c), d);
  });
  const missing = pairs.filter(([m, c]) => !out.has(pairKey(m, c)));
  if (missing.length) throw new Error(`OpenCascade gave no distance for ${missing.slice(0, 3).map(([m, c]) => `${m} and ${c}`).join(', ')}`);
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
  const index = await withLock(dir + '.lock', () => { remainingMs(deadline); const value = splitStep(step, dir); remainingMs(deadline); return value; }, remainingMs(deadline, 600000));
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
  if (fs.existsSync(file)) { const value = read(); remainingMs(deadline); return value; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return withLock(file + '.lock', async () => { remainingMs(deadline); const value = await (fs.existsSync(file) ? read() : make()); remainingMs(deadline); return value; }, remainingMs(deadline, 3600000));
}
const unique = (file: string): string => `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.partial`;

const FLAT_STEP_FORMAT = 'joins-flat-step-2';
let evalCatalogFormat = `${FLAT_STEP_FORMAT}|${STEP_SLICE_FORMAT}`;
async function flatParts(project: Project, file: string, parts: RequestedPart[], deadline?: number): Promise<{ step: string; placed: Record<string, number[]>; why: Record<string, string>; ms: number }> {
  remainingMs(deadline);
  const named = parts.some(p => p.names);
  const asked = parts.map(p => `${p.id}=${p.local ? JSON.stringify(p.local) : named ? JSON.stringify(p.names ?? []) : pathKey(p)}${p.partFrame ? ':' + JSON.stringify(p.partFrame) : ''}`);
  const key = crypto.createHash('sha256').update(FLAT_STEP_FORMAT + '|' + (named ? STEP_SLICE_FORMAT + '|' : '') + fileSha(file) + '|' + asked.sort().join(';')).digest('hex').slice(0, 32);
  const step = path.join(flatDir(project), `${key}.step`), meta = path.join(flatDir(project), `${key}.json`);
  const read = () => { const m = JSON.parse(fs.readFileSync(meta, 'utf8')) as Json; return { step, placed: m['placed'] as Record<string, number[]>, why: (m['why'] ?? {}) as Record<string, string>, ms: 0 }; };
  if (fs.existsSync(step) && fs.existsSync(meta)) return read();
  return once(meta, async () => {
    const t0 = performance.now();
    const out = unique(step);
    const source = named ? await evaluationSlice(project, file, parts.flatMap(p => p.names ?? []), deadline) : file;
    const request: Json = { source, ...sourcePartsRequest(parts), out };
    const answer = await flattenWorkerOf().request(request, remainingMs(deadline));
    if (answer['ok'] !== true) throw new GeometryUnavailable(`flattening ${path.basename(file)} failed: ${String(answer['error'] ?? 'no answer')}`);
    fs.renameSync(out, step);
    const tmp = unique(meta);
    fs.writeFileSync(tmp, JSON.stringify({ placed: answer['placed'], missing: answer['missing'], why: answer['why'] ?? {} }));
    fs.renameSync(tmp, meta);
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
  const EPS = 1e-9, LIMIT = 0.5;
  const d = frames.map(f => placementGap(f, first));
  const order = frames.map((_, i) => i).sort((a, b) => (d[a] as number) - (d[b] as number));
  const sorted = order.map(i => d[i] as number);
  const from = (v: number): number => { let lo = 0, hi = sorted.length; while (lo < hi) { const mid = (lo + hi) >> 1; if ((sorted[mid] as number) < v) lo = mid + 1; else hi = mid; } return lo; };
  let frame: Mat | null = null, agree = 0;
  frames.forEach((f, i) => {
    const di = d[i] as number;
    const sure = from(LIMIT - di - EPS);
    let n = sure;
    for (let k = sure, end = from(di + LIMIT + EPS); k < end; k++) {
      const j = order[k] as number;
      if (Math.abs(di - (sorted[k] as number)) > LIMIT + EPS) continue;
      if (placementGap(f, frames[j] as Mat) < LIMIT) n++;
    }
    if (n > agree) { agree = n; frame = f; }
  });
  return frame;
}

const SEAT_MM = 0.5;
function unionBox(boxes: readonly (readonly number[])[]): number[] | undefined {
  const all = boxes.filter(b => b.length === 6);
  if (!all.length) return undefined;
  return [0, 1, 2, 3, 4, 5].map(k => (k < 3 ? Math.min : Math.max)(...all.map(b => b[k] ?? 0)));
}

export function seatGap(F: Mat, placed: number[], box: readonly number[] | undefined, seat: Pick<Seat, 'world' | 'box' | 'local'>): { sits: boolean; mm: number } {
  const matrix = placementGap(mul(F, rowMajor(placed)), seat.world);
  if (matrix < SEAT_MM) return { sits: true, mm: matrix };
  if (!box || box.length !== 6) return { sits: false, mm: matrix };
  const corners: Vec3[] = [];
  for (let k = 0; k < 8; k++) {
    const c = [k & 1 ? box[3] : box[0], k & 2 ? box[4] : box[1], k & 4 ? box[5] : box[2]].map(v => v ?? 0);
    corners.push([0, 1, 2].map(i => (F[i]?.[0] ?? 0) * (c[0] ?? 0) + (F[i]?.[1] ?? 0) * (c[1] ?? 0) + (F[i]?.[2] ?? 0) * (c[2] ?? 0) + (F[i]?.[3] ?? 0)) as Vec3);
  }
  const lo = [0, 1, 2].map(i => Math.min(...corners.map(c => c[i] ?? 0))), hi = [0, 1, 2].map(i => Math.max(...corners.map(c => c[i] ?? 0)));
  let off = 0;
  const square = [0, 1, 2].every(i => [0, 1, 2].every(j => { const v = Math.abs(seat.world[i]?.[j] ?? 0); return v < 1e-6 || Math.abs(v - 1) < 1e-6; }));
  if (square || !seat.local) {
    for (let i = 0; i < 3; i++) off = Math.max(off, Math.abs((lo[i] ?? 0) - (seat.box.min[i] ?? 0)), Math.abs((hi[i] ?? 0) - (seat.box.max[i] ?? 0)));
  } else {
    const local = seat.local, w = seat.world;
    const mid = [0, 1, 2].map(j => ((local.min[j] ?? 0) + (local.max[j] ?? 0)) / 2);
    const centre = [0, 1, 2].map(i => (w[i]?.[0] ?? 0) * (mid[0] ?? 0) + (w[i]?.[1] ?? 0) * (mid[1] ?? 0) + (w[i]?.[2] ?? 0) * (mid[2] ?? 0) + (w[i]?.[3] ?? 0));
    const sides = (a: readonly number[], b: readonly number[]): number[] => [0, 1, 2].map(i => (b[i] ?? 0) - (a[i] ?? 0)).sort((x, y) => x - y);
    const mine = sides(lo, hi), theirs = sides(local.min, local.max);
    for (let i = 0; i < 3; i++) off = Math.max(off, Math.abs(((lo[i] ?? 0) + (hi[i] ?? 0)) / 2 - (centre[i] ?? 0)), Math.abs((mine[i] ?? 0) - (theirs[i] ?? 0)));
  }
  return { sits: off < SEAT_MM, mm: off };
}
export function seatOffset(F: Mat, placed: number[], box: readonly number[] | undefined, seat: Pick<Seat, 'world' | 'box' | 'local'>): number | null {
  const gap = seatGap(F, placed, box, seat);
  return gap.sits ? null : gap.mm;
}

export function placementsFrame(placed: ReadonlyMap<string, number[]>, boxes: ReadonlyMap<string, readonly number[]>, seatOf: (id: string) => Pick<Seat, 'world' | 'box' | 'local'> | undefined, prefer: readonly Mat[] = []): { frame: Mat; agree: number } | null {
  const parts: { flat: number[]; box: readonly number[] | undefined; seat: Pick<Seat, 'world' | 'box' | 'local'> }[] = [];
  for (const [id, flat] of placed) { const seat = seatOf(id); if (seat) parts.push({ flat, box: boxes.get(id), seat }); }
  const implied = parts.map(p => mul(p.seat.world, invertRigid(rowMajor(p.flat))));
  const nearRoot = (f: Mat): boolean => placementGap(f, IDENTITY) < SEAT_MM;
  const candidates = [...prefer, ...implied.filter(nearRoot), IDENTITY, ...implied.filter(f => !nearRoot(f))];
  const weighed: Mat[] = [];
  let best: Mat | null = null, agree = 0;
  for (const f of candidates) {
    if (best && agree === parts.length) break;
    if (weighed.some(h => placementGap(f, h) < SEAT_MM)) continue;
    weighed.push(f);
    let n = 0, left = parts.length;
    for (const p of parts) {
      if (n + left <= agree) break;
      left--;
      if (seatGap(f, p.flat, p.box, p.seat).sits) n++;
    }
    if (n > agree) { agree = n; best = f; }
  }
  return best ? { frame: best, agree } : null;
}

export function emptyBuild(project: Project, build: Sample,requested:Iterable<string> = build.occIds): BuildGeometry {
  const { files, source, inputs = [] } = buildSources(project, build,requested);
  const sourceHash = crypto.createHash('sha256').update(JSON.stringify([[...files, ...inputs].map(f => [f, fs.existsSync(f) ? fileSha(f) : '<missing>']), [...source]])).digest('hex');
  return { buildKey: build.key, sourceHash, files, occurrence: new Map(), unmapped: [], unmappedWhy: new Map(), rotation: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], translation: [0, 0, 0], residualMm: 0, fitted: false, loadMs: 0, flattenMs: 0, insertMs: 0, meshKey: `${build.key}#${sourceHash.slice(0, 16)}`, meshed: new Set(), meshGen: -1, meshMs: 0, boundCalls: 0 };
}

export async function addParts(sc: SolidCraftProcess, project: Project, build: Sample, g: BuildGeometry, ids: Iterable<string>, deadline?: number, kept?: { has(id: string): boolean }): Promise<void> {
  remainingMs(deadline);
  const t0 = performance.now();
  const missing = [...new Set(ids)].filter(id => !g.occurrence.has(id) && !g.unmapped.includes(id));
  if (!missing.length) return;
  const { source } = buildSources(project, build, missing);
  const byFile = new Map<string, RequestedPart[]>();
  for (const id of missing) {
    const s = sourceOf(source, id);
    if (!s) { g.unmapped.push(id); g.unmappedWhy.set(id, 'no CAD source entry in fusion_identity.json'); continue; }
    byFile.set(s.file, [...(byFile.get(s.file) ?? []), { id, ...s }]);
  }
  for (const [file, parts] of byFile) {
    const flat = await flatParts(project, file, parts, deadline);
    g.flattenMs += flat.ms;
    const t1 = performance.now();
    const before = new Set<number>();
    const listBefore = await sc.execute('component.list', { compact: true }, remainingMs(deadline, 300000));
    for (const c of Array.isArray(listBefore['components']) ? listBefore['components'] as Json[] : []) before.add(Number(c['id']));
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
      const kids = (Array.isArray(c['children']) ? c['children'] as unknown[] : []).flatMap(o => { const k = compOfOcc.get(Number(o)); return k ? bodiesBelow(k, seen) : []; });
      return [...own, ...kids];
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
      const entry = g.occurrence.get(id) ?? { occ: Number(occs[0]['id']), occs: [], bodies: [] };
      entry.occs = [...(entry.occs ?? []), Number(occs[0]['id'])];
      entry.bodies = [...entry.bodies, ...bodies];
      g.occurrence.set(id, entry);
    }
    if (build.geometry) {
      for (const p of parts) if (!g.occurrence.has(p.id)) { g.unmapped.push(p.id); g.unmappedWhy.set(p.id, flat.why[p.id] ?? `${path.basename(file)} has no solid named ${(p.names ?? []).join(', ')}`); }
      const t = build.geometry.offset;
      g.rotation = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      g.translation = [t[0], t[1], t[2]];
      g.residualMm = build.geometry.residualMm;
      g.fitted = true;
      continue;
    }
    const frames: Mat[] = [];
    for (const p of parts) {
      const placed = flat.placed[p.id], occ = build.seat(p.id);
      if (placed && occ) frames.push(mul(occ.world, invertRigid(rowMajor(placed))));
    }
    if (!g.occurrence.size && !frames.length) continue;
    let frame: Mat | null = g.fitted ? [[...(g.rotation[0] ?? []), g.translation[0]], [...(g.rotation[1] ?? []), g.translation[1]], [...(g.rotation[2] ?? []), g.translation[2]], [0, 0, 0, 1]] : null;
    let agree = 0;
    if (!frame) for (const f of frames) {
      const n = frames.filter(h => placementGap(f, h) < 0.5).length;
      if (n > agree) { agree = n; frame = f; }
    }
    if (!frame) throw new GeometryUnavailable(`${build.label}: no placement to fit the source frame from`);
    for (const p of parts) {
      const placed = flat.placed[p.id], occ = build.seat(p.id);
      if (!placed || !occ) { g.occurrence.delete(p.id); g.unmapped.push(p.id); g.unmappedWhy.set(p.id, flat.why[p.id] ?? `not found in ${path.basename(file)} at ${p.path}`); continue; }
      if (!g.occurrence.has(p.id)) { g.unmapped.push(p.id); g.unmappedWhy.set(p.id, 'no body in the flat part'); continue; }
      const gap = placementGap(mul(frame, rowMajor(placed)), occ.world);
      const original = realOf(p.id), originalSeat = original !== p.id ? build.seat(original) : undefined;
      const sameSeat = originalSeat && placementGap(originalSeat.world, occ.world) < 1e-6
        && ['min', 'max'].every(side => originalSeat.box[side as keyof Box].every((v, i) => Math.abs(v - (occ.box[side as keyof Box][i] ?? Infinity)) < 1e-6));
      const byBox = gap >= 0.5 && (!!kept?.has(p.id) || !!sameSeat && !!kept?.has(original));
      if (gap >= 0.5 && !byBox) { g.occurrence.delete(p.id); g.unmapped.push(p.id); g.unmappedWhy.set(p.id, `its source placement is ${gap.toFixed(2)} off the Builder seat`); continue; }
      if (!byBox) g.residualMm = Math.max(g.residualMm, gap);
    }
    g.rotation = [0, 1, 2].map(i => [0, 1, 2].map(j => frame?.[i]?.[j] ?? 0));
    g.translation = [frame[0]?.[3] ?? 0, frame[1]?.[3] ?? 0, frame[2]?.[3] ?? 0];
    g.fitted = true;
  }
  g.loadMs += performance.now() - t0;
}

export interface SolidRef { hash: string; world: Mat; box: Box }
export interface Catalog {
  key: string
  solids: Map<string, SolidRef[]>
  missing: Map<string, string>
  frame?: { rotation: Mat; translation: Vec3; residualMm: number }
  workingBoxes?:Map<string,Box>
}

const catalogs = new Map<string, Catalog>();
const catalogDir = (project: Project): string => path.join(defaultStateRoot(project.root), 'joins', 'catalog');

function applyFrame(rotation: Mat, translation: Vec3, m: Mat): Mat {
  const frame: Mat = [[...(rotation[0] ?? []), translation[0]], [...(rotation[1] ?? []), translation[1]], [...(rotation[2] ?? []), translation[2]], [0, 0, 0, 1]];
  return mul(frame, m);
}
function frameBox(rotation: Mat, translation: Vec3, b: number[]): Box {
  const corners: Vec3[] = [];
  for (let k = 0; k < 8; k++) {
    const c: Vec3 = [k & 1 ? b[3] ?? 0 : b[0] ?? 0, k & 2 ? b[4] ?? 0 : b[1] ?? 0, k & 4 ? b[5] ?? 0 : b[2] ?? 0];
    corners.push([0, 1, 2].map(i => (rotation[i]?.[0] ?? 0) * c[0] + (rotation[i]?.[1] ?? 0) * c[1] + (rotation[i]?.[2] ?? 0) * c[2] + (translation[i] ?? 0)) as Vec3);
  }
  return { min: [0, 1, 2].map(i => Math.min(...corners.map(c => c[i] ?? 0))) as Vec3, max: [0, 1, 2].map(i => Math.max(...corners.map(c => c[i] ?? 0))) as Vec3 };
}

type RawCatalog = { solids: Record<string, { hash: string; matrix: number[]; box: number[] }[]>; why: Record<string, string> };
function catalogSourcePath(file: string): string {
  const originalRoot = process.env['JOINS_CAD_SOURCE_KEY_ROOT']?.trim();
  if (!originalRoot) return file;
  const windows = /^[A-Za-z]:[\\/]/.test(originalRoot) || originalRoot.startsWith('\\\\');
  const flavor = windows ? path.win32 : path.posix;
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
  const identity = path.join(folder, 'fusion_identity.json');
  const imported = path.join(folder, CAD_SOURCES_FILE);
  const root = process.env['JOINS_CAD_SOURCE_ROOT'] ?? process.env['STUDIO_CAD_SOURCE_ROOT'] ?? '';
  return JSON.stringify([evalCatalogFormat, settings, collisionProxyStamp(), catalogDir(project), project.root, project.projectId, project.dataset, fileStamp(identity), fileStamp(imported), fileStamp(path.join(folder, 'shared.glb')), fileStamp(path.join(folder, 'manifest.json')), root ? fileStamp(path.join(root, NATIVE_LIBRARY_INDEX)) : '', files.map(fileStamp)]);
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
  const sceneFiles=new Set([...source.values()].filter(part=>part.transform).map(part=>part.file));
  const keyPaths = new Map<string, string>();
  const keyPath = (file: string): string => {
    let known = keyPaths.get(file);
    if (known === undefined) { known = proxyKeys.get(file) ?? (build.geometry||sceneFiles.has(file) ? file : catalogSourcePath(file)); keyPaths.set(file, known); }
    return known;
  };
  const orderedFiles = [...files].sort((a, b) => { const x = keyPath(a), y = keyPath(b); return x < y ? -1 : x > y ? 1 : 0; });
  const request = ids.map(id => { const s = source.get(id); return s ? `${id}=${keyPath(s.file)}:${s.local ? JSON.stringify(s.local) : s.names ? JSON.stringify(s.names) : pathKey(s)}${s.partFrame ? ':pf=' + JSON.stringify(s.partFrame) : ''}${s.transform ? ':tr=' + JSON.stringify(s.transform) : ''}` : `${id}=none`; }).join(';');
  const version = build.geometry ? `catalog-eval-2|${evalCatalogFormat}|` : 'catalog-1|';
  const key = crypto.createHash('sha256').update(version + orderedFiles.map(f => fileSha(f)).join('|') + '|' + request).digest('hex').slice(0, 32);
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
  for (const part of parts) { const key = partKeyOf(sha, part); if (!partAnswers.has(key) && !asked.has(key)) asked.set(key, part); }
  if (!asked.size) return;
  const named = [...asked].map(([key, part], i) => ({ key, part: { ...part, id: `p${i}` } }));
  const answer = await flattenWorkerOf().request({ catalog: true, source: file, ...sourcePartsRequest(named.map(n => n.part)) }, remainingMs(deadline));
  if (answer['ok'] !== true) throw new GeometryUnavailable(`reading ${path.basename(file)} failed: ${String(answer['error'] ?? 'no answer')}`);
  const solids = (answer['solids'] ?? {}) as Json, why = (answer['why'] ?? {}) as Json;
  for (const { key, part } of named) partAnswers.set(key, { ...(part.id in solids ? { solids: solids[part.id] } : {}), ...(part.id in why ? { why: why[part.id] } : {}) });
}
async function catalogParts(file: string, selected: RequestedPart[], deadline?: number): Promise<{ solids: Json; why: Json }> {
  await readParts(file, selected, deadline);
  const sha = fileSha(file);
  const ordered = [...selected.filter(p => !p.names && !p.local), ...selected.filter(p => p.names), ...selected.filter(p => !p.names && p.local)];
  const solids: Json = {}, why: Json = {}, late: Json = {};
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
    let place: ReturnType<typeof catalogPlace>;
    try { place = catalogPlace(project, build); } catch { continue; }
    if (catalogs.has(place.key) || fs.existsSync(place.file)) continue;
    for (const id of place.ids) {
      const part = place.source.get(id);
      if (!part || (build.geometry && part.file === build.geometry.step)) continue;
      let list = byFile.get(part.file);
      if (!list) byFile.set(part.file, list = []);
      list.push({ id, ...part });
    }
  }
  for (const [file, parts] of byFile) { try { await readParts(file, parts, deadline); } catch { /* asked again by its own catalog */ } }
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
      const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
      for (const id of ids) {
        if(project.occ.get(id)?.narration)continue;
        const names = build.geometry.solids.get(id) ?? [], boxes = build.geometry.boxes.get(id) ?? [];
        const lost = names.filter(n => !index.solids[n]);
        if (!names.length || lost.length) { why[id] = names.length ? `solid ${lost[0]} is not in the evaluation` : 'no solid in the evaluation'; continue; }
        solids[id] = names.map((n, k) => ({ hash: index.solids[n]?.identity ?? n, matrix: identity, box: [...(boxes[k]?.min ?? [0, 0, 0]), ...(boxes[k]?.max ?? [0, 0, 0])] }));
      }
    }
    for (const f of files) {
      if(build.geometry&&f===build.geometry.step)continue;
      const parts = ids.filter(id => source.get(id)?.file === f);
      const selected = parts.map(id => ({ id, ...(source.get(id) as SourcePart) }));
      const answer = await catalogParts(f, selected, deadline);
      Object.assign(solids, answer.solids);
      Object.assign(why, answer.why);
    }
    const doc = { solids, why };
    const tmp = unique(file);
    fs.writeFileSync(tmp, JSON.stringify(doc));
    fs.renameSync(tmp, file);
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
  if (build.geometry) translation = [...build.geometry.offset] as Vec3;
  else {
    const frames: Mat[] = [];
    for (const id of ids) {
      const list = raw.solids[id], first = list?.[0], occ = build.seat(id);
      if (!first || !occ) continue;
      frames.push(mul(occ.world, invertRigid(rowMajor(first.matrix))));
      placed.set(id, first.matrix);
      const box = unionBox((list ?? []).map(x => x.box));
      if (box) boxes.set(id, box);
    }
    const agreed = agreedFrame(frames);
    const frame = placementsFrame(placed, boxes, id => build.seat(id), agreed ? [agreed] : [])?.frame;
    if (frame) { rotation = [0, 1, 2].map(i => [0, 1, 2].map(j => frame[i]?.[j] ?? 0)); translation = [frame[0]?.[3] ?? 0, frame[1]?.[3] ?? 0, frame[2]?.[3] ?? 0]; }
  }
  const F: Mat = [[...(rotation[0] ?? []), translation[0]], [...(rotation[1] ?? []), translation[1]], [...(rotation[2] ?? []), translation[2]], [0, 0, 0, 1]];
  const solids = new Map<string, SolidRef[]>();
  let residualMm = build.geometry?.residualMm ?? 0;
  for (const id of ids) {
    const list = raw.solids[id];
    if (!list?.length) { if (!missing.has(id)) missing.set(id, 'no solid in its CAD source'); continue; }
    const refs = list.map(x => ({ hash: x.hash, world: applyFrame(rotation, translation, rowMajor(x.matrix)), box: frameBox(rotation, translation, x.box) }));
    const occ = build.seat(id), first = placed.get(id);
    if (!build.geometry && occ && first) {
      const gap = seatGap(F, first, boxes.get(id), occ);
      if (!gap.sits) { missing.set(id, `its source placement is ${gap.mm.toFixed(2)} off the Builder seat`); continue; }
      residualMm = Math.max(residualMm, gap.mm);
    }
    solids.set(id, refs);
  }
  const catalog: Catalog = { key, solids, missing, frame: { rotation, translation, residualMm } };
  catalogs.set(key, catalog);
  return catalog;
}

export function knownCatalog(project: Project, build: Sample): Catalog | null {
  try {
    const { key, file, ids, source } = catalogPlace(project, build);
    const known = catalogs.get(key);
    if (known) return known;
    if (!fs.existsSync(file)) return null;
    return catalogFrom(build, key, ids, source, JSON.parse(fs.readFileSync(file, 'utf8')) as RawCatalog);
  } catch { return null; }
}

export const testingWorker = {
  request: (body: Json, timeoutMs?: number): Promise<Json> => flattenWorkerOf().request(body, timeoutMs),
  running: (): boolean => flattenWorkerOf().running,
  kill: (): void => flattenWorkerOf().kill(),
  setCommand: (command: (() => { file: string; args: string[] }) | null): void => { customFlattenCommand = command; },
  catalogFile: (project: Project, build: Sample): string => catalogPlace(project, build).file,
  setEvalFormat: (format: string | null): void => { evalCatalogFormat = format ?? `${FLAT_STEP_FORMAT}|${STEP_SLICE_FORMAT}`; catalogs.clear(); },
  forgetCatalogs: (): void => { catalogs.clear(); partAnswers.clear(); },
  fillPartAnswersTo: (count: number): void => { let i = 0; while (partAnswers.size < count) partAnswers.set(`placeholder:${i++}`, {}); },
  partAnswersKept: PART_ANSWERS_KEPT,
  flatParts,
};

export async function meshParts(project: Project, step: string, parts: Map<string, string[]>, deflection: number): Promise<Record<string, { positions: string; indices: string; vertices: number; triangles: number }>> {
  const source = await evaluationSlice(project, step, [...parts.values()].flat());
  const answer = await flattenWorkerOf().request({ mesh: true, source, named: Object.fromEntries(parts), deflection }, 1800000);
  if (answer['ok'] !== true) throw new GeometryUnavailable(`tessellating ${path.basename(step)} failed: ${String(answer['error'] ?? 'no answer')}`);
  closeFlattenWorker();
  return answer['meshes'] as Record<string, { positions: string; indices: string; vertices: number; triangles: number }>;
}

type Session = { sc: SolidCraftProcess | null; scBuild: string | null; build: BuildGeometry | null; project: string; watch: ReturnType<typeof setInterval> | null };
const laneState = (lane = currentLane()): { session: Session | null; queue: Promise<unknown> } => {
  const st = lane.state as { geometry?: { session: Session | null; queue: Promise<unknown> } };
  st.geometry ??= { session: null, queue: Promise.resolve() };
  return st.geometry;
};

export interface Geometry { g: BuildGeometry; solidcraft: (parts: Iterable<string>) => Promise<SolidCraftProcess> }

export async function withGeometry<T>(project: Project, build: Sample, catalog: Catalog, work: (geo: Geometry) => Promise<T>, deadline?: number): Promise<T> {
  const lane = laneState();
  const run = async (): Promise<T> => {
    remainingMs(deadline);
    lane.session ??= { sc: null, scBuild: null, build: null, project: project.dataset, watch: null };
    const s = lane.session;
    const fresh = emptyBuild(project, build,catalog.solids.keys());
    if (!s.build || s.build.buildKey !== build.key || s.project !== project.dataset || s.build.sourceHash !== fresh.sourceHash) {
      if (catalog.frame) {
        fresh.rotation = catalog.frame.rotation.map(r => [...r]);
        fresh.translation = [...catalog.frame.translation] as Vec3;
        fresh.residualMm = catalog.frame.residualMm;
        fresh.fitted = true;
      }
      s.build = fresh;
      s.project = project.dataset;
      s.scBuild = null;
    }
    const g = s.build;
    const solidcraft = async (parts: Iterable<string>): Promise<SolidCraftProcess> => {
      if (!s.sc || !s.sc.alive) {
        if (s.watch) clearInterval(s.watch);
        s.sc = await SolidCraftProcess.start([path.join(defaultStateRoot(project.root), 'joins', 'flat')], remainingMs(deadline, 60000));
        const watch = setInterval(() => { if (availableGb() < ramFloorGb()) killSession(); }, 1000);
        watch.unref();
        s.watch = watch;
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
  if (s) { s.build = null; s.scBuild = null; }
}

export function killSession(): void {
  killFlattenWorker();
  for (const lane of everyLane()) {
    const st = laneState(lane), s = st.session;
    st.session = null;
    if (s) { if (s.watch) clearInterval(s.watch); s.sc?.kill('the joins process stopped its geometry session'); }
  }
}

export async function closeSession(): Promise<void> {
  closeFlattenWorker();
  for (const lane of everyLane()) {
    const st = laneState(lane), s = st.session;
    st.session = null;
    if (s) { if (s.watch) clearInterval(s.watch); await s.sc?.close(); }
  }
}

export function sessionInfo(): Json {
  const active = everyLane().flatMap(l => { const s = laneState(l).session; return s ? [[l, s] as const] : []; });
  if (!active.length) return { running: false };
  const useSolidCraft = Boolean(process.env['SOLIDCRAFT_CLI']);
  const one = ([l, s]: readonly [Lane, Session]): Json => {
    const sc = s.sc;
    return {
      ...(useSolidCraft ? {} : { engine: 'opencascade' }),
      running: useSolidCraft ? !!sc?.alive : l.worker.running,
      ...(useSolidCraft ? (sc ? { pid: sc.pid, calls: sc.calls, busyMs: Math.round(sc.busyMs) } : { solidcraft: 'not started (no exact distance was needed)' }) : {}),
      build: s.build ? { key: s.build.buildKey, loadMs: Math.round(s.build.loadMs), flattenMs: Math.round(s.build.flattenMs), insertMs: Math.round(s.build.insertMs), residualMm: s.build.residualMm, parts: useSolidCraft ? s.build.occurrence.size : s.build.meshed.size, unmapped: s.build.unmapped.length } : null,
    };
  };
  return active.length === 1 ? one(active[0] as readonly [Lane, Session]) : { lanes: active.map(one) };
}

interface HingeFrame { axis: Vec3; origin: Vec3 }
const pairKey = (a: string, b: string): string => `${a}|${b}`;
const EXACT_PAIR_MS = 120000;
export function toSolidCraft(g: BuildGeometry, v: Vec3): Vec3 {
  const r = g.rotation;
  return [0, 1, 2].map(j => (r[0]?.[j] ?? 0) * v[0] + (r[1]?.[j] ?? 0) * v[1] + (r[2]?.[j] ?? 0) * v[2]) as Vec3;
}
export const pointToSolidCraft = (g: BuildGeometry, p: Vec3): Vec3 => toSolidCraft(g, sub(p, g.translation));
export class Mover {
  private readonly pose = new Map<string, Pose>();
  sc: SolidCraftProcess | null;
  private readonly g: BuildGeometry;
  private readonly hinge: HingeFrame | null;
  private readonly rotations:Map<string,FrameRotation>;
  private readonly matrices=new Map<string,Mat>();
  constructor(sc: SolidCraftProcess | null, g: BuildGeometry, hinge: HingeFrame | null, rotations=new Map<string,FrameRotation>()) { this.sc = sc; this.g = g; this.hinge = hinge; this.rotations=rotations; }
  private worldPose(id:string, pose:Pose, home=false):Mat {
    const m=mul(this.hinge?turnMatrix(this.hinge.axis,this.hinge.origin,pose.angle):IDENTITY,home?IDENTITY:this.rotations.get(id)?.matrix??IDENTITY);
    for(let i=0;i<3;i++) ((m[i] as number[])[3] as number)+=pose.offset[i] as number;
    return m;
  }
  moveCommands(target: Map<string, Pose>, home=false): { command: string; params: Json }[] {
    const out: { command: string; params: Json }[] = [];
    const placed=new Map([...this.rotations.keys()].map(id=>[id,{offset:[0,0,0] as Vec3,angle:0}]));
    for(const [id,p] of target) placed.set(id,p);
    for (const [id, to] of placed) {
      const matrix=this.worldPose(id,to,home), previous=this.matrices.get(id)??IDENTITY;
      const deltaMatrix=mul(matrix,invertRigid(previous));
      if(deltaMatrix.every((row,i)=>row.every((v,j)=>Math.abs(v-((IDENTITY[i] as number[])[j] as number))<1e-12))) continue;
      const entry = this.g.occurrence.get(id);
      const occs = entry?.occs?.length ? entry.occs : entry ? [entry.occ] : [];
      const q=matrixQuaternion(deltaMatrix), half=Math.acos(Math.max(-1,Math.min(1,q[3] as number))), sine=Math.sin(half);
      const turnBy=2*half;
      const axis:Vec3=Math.abs(sine)>1e-12?[(q[0] as number)/sine,(q[1] as number)/sine,(q[2] as number)/sine]:[1,0,0];
      for (const occ of occs) {
        if (Math.abs(sine) > 1e-12) {
          const origin = pointToSolidCraft(this.g, [0,0,0]);
          out.push({ command: 'occurrence.move', params: { occurrence: occ, space: 'world', axis: toSolidCraft(this.g, axis), angle: turnBy, origin } });
        }
        const delta:Vec3=[(deltaMatrix[0] as number[])[3] as number,(deltaMatrix[1] as number[])[3] as number,(deltaMatrix[2] as number[])[3] as number];
        if (len(delta) > 1e-9) out.push({ command: 'occurrence.move', params: { occurrence: occ, space: 'world', translate: toSolidCraft(this.g, delta) } });
      }
      this.pose.set(id, { offset: [...to.offset] as Vec3, angle: to.angle });
      this.matrices.set(id,matrix);
    }
    return out;
  }
  sourcePoses(target: Map<string, Pose>): Record<string, number[]> {
    const R = this.g.rotation, t = this.g.translation;
    const out: Record<string, number[]> = {};
    const placed=new Map([...this.rotations.keys()].map(id=>[id,{offset:[0,0,0] as Vec3,angle:0}]));
    for(const [id,p] of target) placed.set(id,p);
    for (const [id, pose] of placed) {
      const world=this.worldPose(id,pose);
      const Q=world;
      const o:Vec3=[0,0,0];
      const RtQR = [0, 1, 2].map(i => [0, 1, 2].map(j => [0, 1, 2].reduce((acc, k) => acc + (R[k]?.[i] ?? 0) * [0, 1, 2].reduce((a2, l) => a2 + (Q[k]?.[l] ?? 0) * (R[l]?.[j] ?? 0), 0), 0)));
      const tmo = sub(t, o);
      const q = [0, 1, 2].map(i => [0, 1, 2].reduce((acc, k) => acc + (Q[i]?.[k] ?? 0) * (tmo[k] ?? 0), 0));
      const v = [0, 1, 2].map(i => (q[i] ?? 0) + (world[i]?.[3] ?? 0) - (t[i] ?? 0));
      const w = [0, 1, 2].map(i => [0, 1, 2].reduce((acc, k) => acc + (R[k]?.[i] ?? 0) * (v[k] ?? 0), 0));
      out[id] = [0, 1, 2].flatMap(i => [RtQR[i]?.[0] ?? 0, RtQR[i]?.[1] ?? 0, RtQR[i]?.[2] ?? 0, w[i] ?? 0]);
    }
    return out;
  }
  async reset(deadline?: number): Promise<void> {
    if (!this.sc) return;
    const home = new Map<string, Pose>([...this.pose.keys()].map(id => [id, { offset: [0, 0, 0] as Vec3, angle: 0 }]));
    try { await this.sc.batch(this.moveCommands(home,true), remainingMs(deadline, 300000)); }
    catch (error) { this.sc.kill('request budget expired or native failure while resetting the design'); throw error; }
  }

}

export async function distances(sc: SolidCraftProcess, g: BuildGeometry, moves: { command: string; params: Json }[], pairs: [string, string][], deadline?: number): Promise<Map<string, number>> {
  const asks: { key: string }[] = [];
  const commands = [...moves];
  for (const [m, c] of pairs) {
    for (const a of g.occurrence.get(m)?.bodies ?? []) for (const b of g.occurrence.get(c)?.bodies ?? []) {
      commands.push({ command: 'inspect.measure', params: { items: [{ type: 'body', name: a }, { type: 'body', name: b }] } });
      asks.push({ key: pairKey(m, c) });
    }
  }
  const limit = Math.min(600000, EXACT_PAIR_MS * Math.max(1, asks.length), remainingMs(deadline, 600000));
  const results = await sc.batch(commands, limit);
  const out = new Map<string, number>();
  asks.forEach((ask, i) => {
    const d = Number((results[moves.length + i] ?? {})['distance_mm']);
    if (Number.isFinite(d)) out.set(ask.key, Math.min(out.get(ask.key) ?? Infinity, d));
  });
  const missing = pairs.filter(([m, c]) => !out.has(pairKey(m, c)));
  if (missing.length) throw new Error(`SolidCraft gave no distance for ${missing.slice(0, 3).map(([m, c]) => `${m} and ${c}`).join(', ')}`);
  return out;
}

export class ReadsWorkerGone extends GeometryUnavailable {}

interface WorkerCommand { file: string; args: string[] }
const occtWorker = (): WorkerCommand => ({ file: occtPython(), args: ['-I', '-B', path.join(BUILDER_ROOT, 'scripts', 'joins_reads.py'), '--worker'] });

let readsGenerations = 0;

export class ReadsWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private waiting: ((reply: Json) => void)[] = [];
  private ready: Promise<void> | null = null;
  generation = ++readsGenerations;
  private started = false;
  private readonly command: () => WorkerCommand;
  constructor(command: () => WorkerCommand = occtWorker) { this.command = command; }
  private start(): Promise<void> {
    if (availableGb() < ramStartGb()) {
      return Promise.reject(new GeometryUnavailable(`available memory is ${availableGb().toFixed(2)} GB, under the ${ramStartGb()} GB a geometry read needs to start its OCCT worker`));
    }
    const { file, args } = this.command();
    const proc = spawn(file, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    if (this.started) this.generation = ++readsGenerations;
    this.started = true;
    const waiting: ((reply: Json) => void)[] = [];
    this.waiting = waiting;
    proc.unref();
    for (const stream of [proc.stdin, proc.stdout, proc.stderr]) (stream as unknown as { unref?: () => void }).unref?.();
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { reject(new GeometryUnavailable('the reads OCCT worker did not start within 120 s')); try { proc.kill(); } catch { /* gone */ } }, 120000);
      readReplies(proc, waiting, () => { clearTimeout(timer); resolve(); });
      const gone = (why: string): void => {
        clearTimeout(timer);
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        reject(new GeometryUnavailable(why));
        for (const done of waiting.splice(0)) done({ ok: false, error: why, gone: true });
      };
      proc.on('exit', code => gone(`the reads OCCT worker exited (${String(code)})`));
      proc.on('error', error => gone(`the reads OCCT worker could not run: ${error.message}`));
      proc.stdin.on('error', error => { try { proc.kill(); } catch { /* gone */ } gone(`the reads OCCT worker stopped taking reads (${error.message}): it ended, most often stopped under memory pressure`); });
    });
  }
  async request(body: Json, timeoutMs = 120000): Promise<Json> {
    const ready = this.ready ??= this.start();
    try { await ready; } catch (error) { if (this.ready === ready) this.ready = null; throw error; }
    if (!this.proc) { this.ready = this.start(); await this.ready; }
    const proc = this.proc;
    if (!proc) throw new GeometryUnavailable('the reads OCCT worker is not running');
    const waiting = this.waiting;
    return new Promise<Json>((resolve, reject) => {
      const timer = setTimeout(() => { clearInterval(watch); proc.kill(); reject(new GeometryUnavailable(`the reads OCCT worker did not answer within ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      const watch = setInterval(() => {
        if (availableGb() < ramFloorGb()) { clearInterval(watch); clearTimeout(timer); proc.kill(); reject(new GeometryUnavailable(`available memory fell to ${availableGb().toFixed(2)} GB, under the floor of ${ramFloorGb()} GB: the read was stopped`)); }
      }, 500);
      waiting.push(reply => {
        clearTimeout(timer);
        clearInterval(watch);
        if (reply['gone']) reject(new ReadsWorkerGone(String(reply['error'])));
        else resolve(reply);
      });
      if (proc.exitCode !== null || proc.signalCode !== null || !proc.stdin.writable) {
        waiting.pop();
        clearTimeout(timer);
        clearInterval(watch);
        if (this.proc === proc) { this.proc = null; this.ready = null; }
        reject(new ReadsWorkerGone('the reads OCCT worker had ended before the read was asked: it is started again on the next read'));
        return;
      }
      proc.stdin.write(JSON.stringify(body) + '\n');
    });
  }
  close(): void {
    const proc = this.proc;
    this.proc = null;
    this.ready = null;
    if (!proc) return;
    proc.stdin.end();
    setTimeout(() => { try { proc.kill(); } catch { /* gone */ } }, 10000).unref();
  }
  kill(): void {
    try { this.proc?.kill(); } catch { /* gone */ }
    this.proc = null;
    this.ready = null;
  }
  get pid(): number | null { return this.proc?.pid ?? null; }
}

export const readsWorker = new ReadsWorker();
const laneReads = (): ReadsWorker => { const lane = currentLane(); return lane.reads ??= lane.id === 0 ? readsWorker : new ReadsWorker(); };
export const readsInLanes = {
  get generation(): number { return laneReads().generation; },
  get pid(): number | null { return laneReads().pid; },
  request: (body: Json, timeoutMs?: number): Promise<Json> => laneReads().request(body, timeoutMs),
  close: (): void => { readsWorker.close(); for (const l of allLanes) l.reads?.close(); },
  kill: (): void => { readsWorker.kill(); for (const l of allLanes) l.reads?.kill(); },
};
process.on('exit', () => readsInLanes.kill());

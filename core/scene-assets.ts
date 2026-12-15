export type SceneCells = Record<string, Record<string, 'need' | 'out'>>;
interface SceneAssetPart {
  id: string;
  geomId: string;
  comp: string;
  name: string;
  path: string;
  m: number[];
  bounds: [[number, number, number], [number, number, number]];
  fastener?: { axis: number[]; head: number[] | null; score: number };
}
export interface SceneAsset {
  format: 'monolith-scene-asset-v1';
  id: string;
  label: string;
  credit: { id: string; name: string; source: string; licence: string; licenseUrl: string };
  source: { file: string; sha256: string };
  library: string;
  parts: SceneAssetPart[];
}
export interface SceneAssetDescriptor {
  kind: 'asset';
  role: 'narration';
  asset: string;
  label: string;
  buildCells?: SceneCells;
  registration: number[];
  placement?: { kind: 'z-corner'; corner: 'front_right' | 'front_left' | 'rear_left' | 'rear_right' } | { kind: 'rear-crossbar' };
}
export interface SceneOccurrence extends SceneAssetPart {
  occId: string;
  descriptor: string;
  credit: SceneAsset['credit'];
  assetSource: SceneAsset['source'];
  sourceTransform: number[]
}
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sceneAssetPath = (v: unknown): v is string => typeof v === 'string' && /^variants\/library\/[a-z0-9-]+\/[a-zA-Z0-9._-]+\.(?:json|glb)$/.test(v);
const EPS = 1e-9;
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export function rigidMatrix(value: unknown): number[] {
  if (!Array.isArray(value) || value.length !== 16 || value.some(v => typeof v !== 'number' || !Number.isFinite(v))) throw new Error('expected a finite 16-element occurrence matrix');
  for (let i = 0; i < 4; i++) if (Math.abs(value[12 + i] - (IDENTITY[12 + i] as number)) > EPS) throw new Error('occurrence matrix is not a proper rigid transform');
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let dot = 0;
    for (let k = 0; k < 3; k++) dot += value[i * 4 + k] * value[j * 4 + k];
    if (Math.abs(dot - (i === j ? 1 : 0)) > EPS) throw new Error('occurrence matrix is not a proper rigid transform');
  }
  const det = value[0] * (value[5] * value[10] - value[6] * value[9]) - value[1] * (value[4] * value[10] - value[6] * value[8]) + value[2] * (value[4] * value[9] - value[5] * value[8]);
  if (Math.abs(det - 1) > EPS) throw new Error('occurrence matrix is not a proper rigid transform');
  return (value as number[]).slice();
}
const sceneMatrix = rigidMatrix;

function sceneMultiply(a: number[], b: number[]): number[] {
  return Array.from({ length: 16 }, (_, n) => [0, 1, 2, 3].reduce((s, k) => s + (a[Math.floor(n / 4) * 4 + k] as number) * (b[k * 4 + n % 4] as number), 0));
}
export function sceneAssetDescriptors(doc: unknown): Record<string, SceneAssetDescriptor> {
  if (!isRecord(doc) || !isRecord(doc.descriptors)) return {};
  const out: Record<string, SceneAssetDescriptor> = {};
  for (const [id, raw] of Object.entries(doc.descriptors)) {
    if (isRecord(raw) && raw.role !== undefined && raw.role !== 'build' && raw.role !== 'narration') throw new Error(`${id}: unknown representation role`);
    if (!isRecord(raw) || raw.kind !== 'asset') continue;
    if (Object.keys(raw).some(key => !['kind', 'role', 'asset', 'label', 'buildCells', 'registration', 'placement'].includes(key))) throw new Error(`${id}: unknown scene asset field`);
    if (!slug.test(id) || raw.role !== 'narration' || !sceneAssetPath(raw.asset) || !String(raw.asset).endsWith('.json') || typeof raw.label !== 'string' || !raw.label.trim()) throw new Error(`scene asset descriptor ${id} is invalid`);
    sceneMatrix(raw.registration);
    if (raw.placement !== undefined && (!isRecord(raw.placement) || (raw.placement.kind !== 'rear-crossbar' && (raw.placement.kind !== 'z-corner' || !['front_right', 'front_left', 'rear_left', 'rear_right'].includes(String(raw.placement.corner)))))) throw new Error(`${id}: unknown scene placement`);
    if (raw.buildCells !== undefined) {
      if (!isRecord(raw.buildCells) || !Object.keys(raw.buildCells).length) throw new Error(`${id}: buildCells must name matrix cells`);
      for (const marks of Object.values(raw.buildCells)) if (!isRecord(marks) || !Object.keys(marks).length || Object.values(marks).some(m => m !== 'need' && m !== 'out')) throw new Error(`${id}: invalid buildCells`);
    }
    out[id] = raw as unknown as SceneAssetDescriptor;
  }
  return out;
}
export function readSceneAsset(value: unknown): SceneAsset {
  if (!isRecord(value) || value.format !== 'monolith-scene-asset-v1' || !slug.test(String(value.id)) || typeof value.label !== 'string' || !sceneAssetPath(value.library) || !(/\/shared\.[a-f0-9]{64}\.glb$/).test(String(value.library))) throw new Error('invalid scene asset');
  const credit = value.credit, source = value.source;
  if (!isRecord(credit) || !['id', 'name', 'licence'].every(k => typeof credit[k] === 'string' && !!credit[k]) || !['source', 'licenseUrl'].every(k => typeof credit[k] === 'string' && /^https:\/\//.test(String(credit[k])))) throw new Error('scene asset needs source and licence credit');
  if (!isRecord(source) || typeof source.file !== 'string' || !/^[a-zA-Z0-9._-]+\.step$/.test(source.file) || typeof source.sha256 !== 'string' || !(/^[a-f0-9]{64}$/).test(source.sha256)) throw new Error('scene asset needs a pinned STEP source');
  if (!Array.isArray(value.parts) || !value.parts.length) throw new Error('scene asset needs parts');
  const ids = new Set<string>();
  for (const p of value.parts) {
    if (!isRecord(p) || typeof p.id !== 'string' || !/^occ_[a-f0-9]+$/.test(p.id) || ids.has(p.id) || !['geomId', 'comp', 'name', 'path'].every(k => typeof p[k] === 'string' && !!p[k])) throw new Error('scene asset has invalid or repeated part identity');
    ids.add(p.id);
    sceneMatrix(p.m);
    if (p.fastener !== undefined) {
      const f = p.fastener;
      const axis = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every(n => typeof n === 'number' && Number.isFinite(n)) && Math.abs((v as number[]).reduce((sum, n) => sum + n * n, 0) - 1) < 1e-6;
      if (!isRecord(f) || !axis(f.axis) || (f.head !== null && !axis(f.head)) || typeof f.score !== 'number' || !Number.isFinite(f.score)) throw new Error('scene asset has invalid fastener facts');
    }
    const b = p.bounds;
    if (!Array.isArray(b) || b.length !== 2 || !b.every(v => Array.isArray(v) && v.length === 3 && v.every(x => typeof x === 'number' && Number.isFinite(x))) || (b[0] as number[]).some((v, i) => v > ((b[1] as number[])[i] as number))) throw new Error('scene asset needs ordered local bounds');
  }
  return value as unknown as SceneAsset;
}
const sceneOccurrenceId = (descriptor: string, part: string) => `occ_narr_${descriptor}_${part}`;
export function sceneOccurrences(id: string, d: SceneAssetDescriptor, asset: SceneAsset, cornerMatrix?: number[]): SceneOccurrence[] {
  const registration = sceneMatrix(d.registration);
  if (d.placement && !cornerMatrix) throw new Error(`${id}: corner placement is required`);
  const root = cornerMatrix ? sceneMultiply(sceneMatrix(cornerMatrix), registration) : registration;
  return asset.parts.map(p => {
    const local = sceneMatrix(p.m);
    for (const i of [3, 7, 11]) local[i] = (local[i] as number) * 10;
    const m = sceneMultiply(root, local);
    for (const i of [3, 7, 11]) m[i] = (m[i] as number) / 10;
    return { ...p, occId: sceneOccurrenceId(id, p.id), m, descriptor: id, credit: asset.credit, assetSource: asset.source, sourceTransform: root };
  });
}

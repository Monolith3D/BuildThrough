import fs from 'node:fs';
import path from 'node:path';
import { readGlb } from '../glb.ts';
import type { GlbScene } from '../glb.ts';
import { eigh3 } from '../numeric.ts';
import type { Mat } from '../numeric.ts';
import { manifestObjects, manifestParts, meshNodesForObject } from '../studio_geometry_meshes.ts';
import type { Connection, Project, Seat } from './project.ts';
import { registryRow, rowFolder } from './project.ts';
import { sourceFile } from '../project_files.ts';
import type { Vec3 } from './vec.ts';
import { add, boxesOverlap, extentAlong, cross, dot, invertRigid, len, scale, sub, transformDir, transformPoint, unit } from './vec.ts';

export interface FaceGroup { geometry: string; mesh: number; ranges: [number, number][] }
export interface PartMesh { mesh: number; vertices: Float64Array; faces: ArrayLike<number> }
export interface HoleEnd { at: Vec3; outward: Vec3; state: 'open' | 'closed' }
export interface Hole {
  groups: string[]
  mesh: number
  diameter: number
  axis: Vec3
  from: Vec3
  to: Vec3
  length: number
  coverageDeg: number
  residualMm: number
  ends: [HoleEnd, HoleEnd]
}
export interface Revolved { axis: Vec3; centre: Vec3; low: number; high: number; head: 'low' | 'high' | null; shaftRadius: number }

const ROUND_DEG = 300;
const SLACK_DEG = 15;
const FLAT_SHARE = 0.02;
const SPREAD_SHARE = 0.1;
const FRAGMENT_SPREAD = 0.002;
const JOIN_FLOOR_MM = 0.005;
const JOIN_RESIDUALS = 1.5;
const PARALLEL = Math.cos(3 * Math.PI / 180);
const HEAD_RATIO = 1.2;
const END_QUARTER = 0.25;

const around = (axis: Vec3): [Vec3, Vec3] => {
  const u = unit(cross(axis, Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  return [u, cross(axis, u)];
};
const canonical = (d: Vec3): Vec3 => {
  const k = [0, 1, 2].reduce((best, i) => Math.abs(d[i as 0] ?? 0) > Math.abs(d[best as 0] ?? 0) ? i : best, 0);
  return (d[k as 0] ?? 0) < 0 ? scale(d, -1) : d;
};
const vertex = (m: PartMesh, i: number): Vec3 => [m.vertices[i * 3] ?? NaN, m.vertices[i * 3 + 1] ?? NaN, m.vertices[i * 3 + 2] ?? NaN];
const corner = (m: PartMesh, tri: number, k: number): number => Number(m.faces[tri * 3 + k] ?? -1);

export function groupTriangles(group: FaceGroup): number[] {
  const out: number[] = [];
  for (const [first, count] of group.ranges) for (let k = 0; k < count; k++) out.push(first + k);
  return out;
}

interface Wall { axis: Vec3; point: Vec3; radius: number; residual: number; bore: boolean; t0: number; t1: number; angles: number[] }

export function cylinderOf(mesh: PartMesh, tris: readonly number[], minSpread = SPREAD_SHARE): Wall | null {
  const C: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  let area = 0;
  const normals: { n: Vec3; area: number; centre: Vec3 }[] = [];
  const used = new Set<number>();
  for (const t of tris) {
    const ids = [corner(mesh, t, 0), corner(mesh, t, 1), corner(mesh, t, 2)];
    const [a, b, c] = ids.map(i => vertex(mesh, i)) as [Vec3, Vec3, Vec3];
    const n = cross(sub(b, a), sub(c, a)), twice = len(n);
    if (!(twice > 0)) continue;
    const u = scale(n, 1 / twice), w = twice / 2;
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) (C[i] as number[])[j] = ((C[i] as number[])[j] ?? 0) + w * (u[i as 0] ?? 0) * (u[j as 0] ?? 0);
    area += w;
    normals.push({ n: u, area: w, centre: scale(add(add(a, b), c), 1 / 3) });
    for (const i of ids) used.add(i);
  }
  if (!(area > 0) || used.size < 6) return null;
  const { values, vectors } = eigh3(C);
  const along = (values[0] ?? 1) / area, across = (values[1] ?? 0) / area;
  if (along > Math.min(FLAT_SHARE, 0.25 * across) || across < minSpread) return null;
  const axis = canonical(unit([0, 1, 2].map(r => vectors[r]?.[0] ?? 0) as Vec3));
  const [u, w] = around(axis);
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sxz = 0, syz = 0, sz = 0, n = 0;
  const pts = [...used].map(i => vertex(mesh, i));
  for (const p of pts) {
    const x = dot(p, u), y = dot(p, w), z = x * x + y * y;
    sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; sxz += x * z; syz += y * z; sz += z; n++;
  }
  const m = [[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], rhs = [sxz, syz, sz];
  const det = (q: number[][]): number => {
    const e = (i: number, j: number): number => q[i]?.[j] ?? 0;
    return e(0, 0) * (e(1, 1) * e(2, 2) - e(1, 2) * e(2, 1)) - e(0, 1) * (e(1, 0) * e(2, 2) - e(1, 2) * e(2, 0)) + e(0, 2) * (e(1, 0) * e(2, 1) - e(1, 1) * e(2, 0));
  };
  const d0 = det(m);
  if (!(Math.abs(d0) > 1e-18)) return null;
  const [D, E, F] = [0, 1, 2].map(c => det(m.map((row, i) => row.map((x, j) => j === c ? rhs[i] ?? 0 : x))) / d0) as [number, number, number];
  const cx = D / 2, cy = E / 2, radius = Math.sqrt(F + cx * cx + cy * cy);
  if (!(radius > 0)) return null;
  const point = add(scale(u, cx), scale(w, cy));
  let squares = 0, inward = 0;
  const angles: number[] = [], heights: number[] = [];
  for (const p of pts) {
    const x = dot(p, u) - cx, y = dot(p, w) - cy;
    squares += (Math.hypot(x, y) - radius) ** 2;
    angles.push(Math.atan2(y, x) * 180 / Math.PI);
    heights.push(dot(p, axis));
  }
  for (const f of normals) {
    const radial = sub(sub(f.centre, point), scale(axis, dot(sub(f.centre, point), axis)));
    inward += f.area * Math.sign(-dot(f.n, radial));
  }
  return { axis, point, radius, residual: Math.sqrt(squares / pts.length), bore: inward > 0.5 * area, t0: Math.min(...heights), t1: Math.max(...heights), angles };
}

function coverage(angles: readonly number[]): number {
  if (angles.length < 3) return 0;
  const a = angles.map(x => ((x % 360) + 360) % 360).sort((p, q) => p - q);
  let gap = (a[0] ?? 0) + 360 - (a[a.length - 1] ?? 0);
  for (let i = 1; i < a.length; i++) gap = Math.max(gap, (a[i] ?? 0) - (a[i - 1] ?? 0));
  return Math.max(0, Math.min(360, 360 - Math.max(0, gap - SLACK_DEG)));
}

function firstHit(meshes: readonly PartMesh[], origin: Vec3, dir: Vec3, reach: number): number | null {
  return nearestHit(meshes, origin, dir, reach)?.along ?? null;
}
function nearestHit(meshes: readonly PartMesh[], origin: Vec3, dir: Vec3, reach: number): { along: number; facing: boolean } | null {
  let best: number | null = null, facing = false;
  const lo = [0, 1, 2].map(i => Math.min(origin[i as 0], origin[i as 0] + dir[i as 0] * reach) - 1e-6);
  const hi = [0, 1, 2].map(i => Math.max(origin[i as 0], origin[i as 0] + dir[i as 0] * reach) + 1e-6);
  for (const m of meshes) {
    const count = Math.floor(m.faces.length / 3);
    for (let t = 0; t < count; t++) {
      const ia = corner(m, t, 0), ib = corner(m, t, 1), ic = corner(m, t, 2);
      let outside = false;
      for (let i = 0; i < 3 && !outside; i++) {
        const x = m.vertices[ia * 3 + i] ?? NaN, y = m.vertices[ib * 3 + i] ?? NaN, z = m.vertices[ic * 3 + i] ?? NaN;
        if (Math.max(x, y, z) < (lo[i] ?? 0) || Math.min(x, y, z) > (hi[i] ?? 0)) outside = true;
      }
      if (outside) continue;
      const a = vertex(m, ia), b = vertex(m, ib), c = vertex(m, ic);
      const e1 = sub(b, a), e2 = sub(c, a), h = cross(dir, e2), det = dot(e1, h);
      if (Math.abs(det) < 1e-14) continue;
      const s = sub(origin, a), u = dot(s, h) / det;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const q = cross(s, e1), v = dot(dir, q) / det;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      const along = dot(e2, q) / det;
      if (along > 1e-6 && along <= reach && (best === null || along < best)) { best = along; facing = dot(cross(e1, e2), dir) < 0; }
    }
  }
  return best === null ? null : { along: best, facing };
}

const SEATED_SLACK_MM = 1;
const SEATED_RAYS = 8;
const SEATED_LEVELS = [0.25, 0.5, 0.75];
const SEATED_AROUND_SHARE = 0.5;
const SEATED_OPENING_RAYS = 3;
const SEATED_OPENING_STEP = Math.PI / 36;
const SEATED_OPENING_MAX = 2 * Math.PI / 3;
type SeatRay = { dir: Vec3; outline: number; reach: number; from: number };

const seatedMemo = new WeakMap<readonly PartMesh[], WeakMap<Seat, WeakMap<Seat, boolean>>>();
export function seatedWithin(part: Seat, holder: Seat, meshes: readonly PartMesh[]): boolean {
  const byPart = seatedMemo.get(meshes) ?? new WeakMap<Seat, WeakMap<Seat, boolean>>(), byHolder = byPart.get(part) ?? new WeakMap<Seat, boolean>();
  seatedMemo.set(meshes, byPart.set(part, byHolder));
  let seated = byHolder.get(holder);
  if (seated === undefined) byHolder.set(holder, seated = measureSeated(part, holder, meshes));
  return seated;
}
function measureSeated(part: Seat, holder: Seat, meshes: readonly PartMesh[]): boolean {
  if (!meshes.length || !boxesOverlap(part.box, holder.box, SEATED_SLACK_MM)) return false;
  const axes: Vec3[] = part.local ? [0, 1, 2].map(j => unit([0, 1, 2].map(i => part.world[i]?.[j] ?? 0) as Vec3)) : [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const box = part.local ?? part.box;
  const size = [0, 1, 2].map(k => (box.max[k] ?? 0) - (box.min[k] ?? 0));
  const middle = [0, 1, 2].map(k => ((box.min[k] ?? 0) + (box.max[k] ?? 0)) / 2) as Vec3;
  const centre = part.local ? transformPoint(part.world, middle) : middle;
  const back = invertRigid(holder.world);
  for (let k = 0; k < 3; k++) {
    const [i, j] = [(k + 1) % 3, (k + 2) % 3] as [number, number];
    const [u, w, along] = [axes[i] as Vec3, axes[j] as Vec3, axes[k] as Vec3];
    const ray = (a: number): SeatRay => {
      const c = Math.cos(a), s = Math.sin(a);
      const outline = Math.min(Math.abs(c) > 1e-9 ? (size[i] ?? 0) / 2 / Math.abs(c) : Infinity, Math.abs(s) > 1e-9 ? (size[j] ?? 0) / 2 / Math.abs(s) : Infinity);
      return { dir: unit(transformDir(back, add(scale(u, c), scale(w, s)))), outline, reach: outline + SEATED_SLACK_MM, from: SEATED_AROUND_SHARE * outline };
    };
    const held = (origin: Vec3, r: SeatRay): boolean => { const hit = nearestHit(meshes, origin, r.dir, r.reach); return !!hit && hit.facing && hit.along >= r.from; };
    const ring = Array.from({ length: SEATED_RAYS }, (_, n) => ray(2 * Math.PI * n / SEATED_RAYS));
    for (const f of SEATED_LEVELS) {
      const origin = transformPoint(back, add(centre, scale(along, (f - 0.5) * (size[k] ?? 0))));
      const closed = ring.map(r => held(origin, r));
      if (closed.every(c => c) || oneOpening(closed, origin, ray, held)) return true;
    }
  }
  return false;
}

const enclosures=new WeakMap<readonly PartMesh[],Map<string,'bore'|'open'|'unproven'>>();
export function receiverEnclosure(part:Seat,holder:Seat,meshes:readonly PartMesh[],axis:Vec3):'bore'|'open'|'unproven'{
  let known=enclosures.get(meshes);
  if(!known)enclosures.set(meshes,known=new Map<string,'bore'|'open'|'unproven'>());
  const key=[...part.center,...part.box.min,...part.box.max,...holder.world.flat(),...axis].map(v=>Object.is(v,-0)?'-0':String(v)).join(','),kept=known.get(key);
  if(kept)return kept;
  const measured=measureEnclosure(part,holder,meshes,axis);
  known.set(key,measured);
  return measured;
}
function measureEnclosure(part:Seat,holder:Seat,meshes:readonly PartMesh[],axis:Vec3):'bore'|'open'|'unproven'{
  if(!meshes.length||meshes.reduce((n,m)=>n+m.faces.length/3,0)>200000)return 'unproven';
  const back=invertRigid(holder.world),normal=unit(transformDir(back,axis)),helper:Vec3=Math.abs(normal[0])<0.9?[1,0,0]:[0,1,0],u=unit(cross(normal,helper)),v=cross(normal,u),range=extentAlong(part.box,axis);
  const section=(world:Vec3):'bore'|'open'|'unproven'=>{
    const origin=transformPoint(back,world),edges=new Map<string,[string,string]>(),points=new Map<string,[number,number]>(),eps=1e-5;
    const key=(p:Vec3):string=>{const delta=sub(p,origin),xy:[number,number]=[dot(delta,u),dot(delta,v)],k=xy.map(x=>Math.round(x/eps)).join(',');points.set(k,xy);return k;};
    for(const mesh of meshes)for(let t=0;t<Math.floor(mesh.faces.length/3);t++){
      const tri=[0,1,2].map(k=>vertex(mesh,corner(mesh,t,k))),ds=tri.map(p=>dot(sub(p,origin),normal));
      if(ds.every(d=>Math.abs(d)<eps))return 'unproven';
      const hits:Vec3[]=[];
      for(let n=0;n<3;n++){
        const a=tri[n],b=tri[(n+1)%3],da=ds[n],db=ds[(n+1)%3];if(!a||!b||da===undefined||db===undefined)continue;
        if(Math.abs(da)<eps)hits.push(a);
        if(da*db<0&&Math.abs(da)>=eps&&Math.abs(db)>=eps)hits.push(add(a,scale(sub(b,a),da/(da-db))));
      }
      const unique=[...new Map(hits.map(p=>[key(p),p])).keys()];
      if(unique.length===2){const a=unique[0],b=unique[1];if(a&&b&&a!==b)edges.set([a,b].sort().join('|'),[a,b]);}
      else if(unique.length>2)return 'unproven';
    }
    if(!edges.size||edges.size>4096)return 'unproven';
    const neighbours=new Map<string,string[]>();
    for(const [a,b] of edges.values()){neighbours.set(a,[...(neighbours.get(a)??[]),b]);neighbours.set(b,[...(neighbours.get(b)??[]),a]);}
    if([...neighbours.values()].some(n=>n.length!==2))return 'unproven';
    const segments=[...edges.values()];let work=0;
    const orient=(a:readonly number[],b:readonly number[],c:readonly number[]):number=>((b[0]??0)-(a[0]??0))*((c[1]??0)-(a[1]??0))-((b[1]??0)-(a[1]??0))*((c[0]??0)-(a[0]??0));
    for(let i=0;i<segments.length;i++)for(let j=i+1;j<segments.length;j++){
      if(++work>1000000)return 'unproven';
      const x=segments[i],y=segments[j];if(!x||!y||x.some(p=>y.includes(p)))continue;
      const a=points.get(x[0]),b=points.get(x[1]),c=points.get(y[0]),d=points.get(y[1]);if(!a||!b||!c||!d)return 'unproven';
      if([0,1].some(k=>Math.max(a[k]??0,b[k]??0)<Math.min(c[k]??0,d[k]??0)-eps||Math.max(c[k]??0,d[k]??0)<Math.min(a[k]??0,b[k]??0)-eps))continue;
      if(orient(a,b,c)*orient(a,b,d)<=0&&orient(c,d,a)*orient(c,d,b)<=0)return 'unproven';
    }
    const unseen=new Set(neighbours.keys());let enclosures=0;
    while(unseen.size){
      const start=unseen.values().next().value;if(start===undefined)break;
      const loop:[number,number][]=[];let at=start,prior='';
      do{
        if(!unseen.delete(at))return 'unproven';const p=points.get(at);if(!p)return 'unproven';loop.push(p);
        const next=(neighbours.get(at)??[]).find(p=>p!==prior);if(next===undefined)return 'unproven';prior=at;at=next;
      }while(at!==start);
      let inside=false;
      for(let n=0;n<loop.length;n++){
        const a=loop[n],b=loop[(n+1)%loop.length];if(!a||!b)continue;
        const cross=a[0]*b[1]-a[1]*b[0],length=Math.hypot(b[0]-a[0],b[1]-a[1]);
        if(Math.abs(cross)<=eps*length&&a[0]*b[0]+a[1]*b[1]<=eps*eps)return 'unproven';
        if((a[1]>0)!==(b[1]>0)&&a[0]+(b[0]-a[0])*(-a[1])/(b[1]-a[1])>0)inside=!inside;
      }
      if(inside)enclosures++;
    }
    return enclosures===0?'open':enclosures%2===0?'bore':'unproven';
  };
  const center=dot(part.center,axis),answers=[0.31,0.5,0.69].map(f=>section(add(part.center,scale(axis,range[0]+f*(range[1]-range[0])-center))));
  return answers.includes('bore')?'bore':answers.every(a=>a==='open')?'open':'unproven';
}

function oneOpening(closed: readonly boolean[], origin: Vec3, ray: (a: number) => SeatRay, held: (origin: Vec3, r: SeatRay) => boolean): boolean {
  const n = closed.length, open = closed.filter(c => !c).length;
  if (!open || open > SEATED_OPENING_RAYS) return false;
  const starts = closed.flatMap((c, m) => c && !closed[(m + 1) % n] ? [m] : []);
  if (starts.length !== 1) return false;
  const step = 2 * Math.PI / n, from = (starts[0] ?? 0) * step, to = from + (open + 1) * step;
  const fine: number[] = [];
  for (let a = from + SEATED_OPENING_STEP; a < to - 1e-9; a += SEATED_OPENING_STEP) fine.push(a);
  const free = fine.map(a => !held(origin, ray(a)));
  const first = free.indexOf(true), last = free.lastIndexOf(true);
  return first >= 0 && free.slice(first, last + 1).every(f => f) && (last - first + 1) * SEATED_OPENING_STEP <= SEATED_OPENING_MAX + 1e-9;
}

export function holesOf(meshes: readonly PartMesh[], groups: readonly [string, FaceGroup][]): Hole[] {
  type Piece = { id: string; mesh: number; tris: number[]; wall: Wall };
  const pieces: Piece[] = [];
  for (const [id, group] of [...groups].sort((a, b) => a[0].localeCompare(b[0]))) {
    const mesh = meshes.find(m => m.mesh === group.mesh);
    if (!mesh) continue;
    const tris = groupTriangles(group), wall = cylinderOf(mesh, tris, FRAGMENT_SPREAD);
    if (wall && wall.bore && wall.residual <= 0.002 + 0.02 * wall.radius) pieces.push({ id, mesh: group.mesh, tris, wall });
  }
  const parent = pieces.map((_, i) => i);
  const root = (i: number): number => { let r = i; while (parent[r] !== r) r = parent[r] ?? r; parent[i] = r; return r; };
  const joins = (a: Wall, b: Wall): boolean => {
    const cos = dot(a.axis, b.axis);
    if (Math.abs(cos) < 1 - 1e-3) return false;
    const tol = JOIN_FLOOR_MM + JOIN_RESIDUALS * (a.residual + b.residual);
    if (Math.abs(a.radius - b.radius) > tol || len(cross(sub(b.point, a.point), a.axis)) > tol) return false;
    const [b0, b1] = cos > 0 ? [b.t0, b.t1] : [-b.t1, -b.t0];
    return b0 <= a.t1 + 0.05 && b1 >= a.t0 - 0.05;
  };
  for (let i = 0; i < pieces.length; i++) for (let j = i + 1; j < pieces.length; j++) {
    const a = pieces[i], b = pieces[j];
    if (a && b && a.mesh === b.mesh && joins(a.wall, b.wall)) parent[root(j)] = root(i);
  }
  const sets = new Map<number, Piece[]>();
  pieces.forEach((p, i) => { const r = root(i); sets.set(r, [...(sets.get(r) ?? []), p]); });
  type Run = { groups: string[]; mesh: number; axis: Vec3; point: Vec3; radius: number; residual: number; t0: number; t1: number; angles: number[] };
  const runs: Run[] = [];
  const whole = (mesh: PartMesh, set: Piece[]): Run | null => {
    const wall = cylinderOf(mesh, set.flatMap(p => p.tris));
    if (!wall || !wall.bore || wall.residual > 0.002 + 0.02 * wall.radius) return null;
    return { groups: set.map(p => p.id), mesh: mesh.mesh, axis: wall.axis, point: wall.point, radius: wall.radius, residual: wall.residual, t0: wall.t0, t1: wall.t1, angles: wall.angles };
  };
  for (const set of sets.values()) {
    const mesh = meshes.find(m => m.mesh === set[0]?.mesh);
    if (!mesh) continue;
    const joined = whole(mesh, set);
    if (joined) runs.push(joined);
    else for (const piece of set) { const alone = whole(mesh, [piece]); if (alone) runs.push(alone); }
  }
  const out: Hole[] = [];
  for (const r of runs) {
    const covered = coverage(r.angles);
    if (covered < ROUND_DEG) continue;
    const at = (t: number): Vec3 => add(r.point, scale(r.axis, t));
    const middle = at((r.t0 + r.t1) / 2), reach = (r.t1 - r.t0) / 2 + Math.max(0.3, r.radius);
    const end = (sign: 1 | -1): HoleEnd => ({
      at: at(sign < 0 ? r.t0 : r.t1), outward: scale(r.axis, sign),
      state: firstHit(meshes, middle, scale(r.axis, sign), reach) === null ? 'open' : 'closed',
    });
    out.push({ groups: r.groups.sort(), mesh: r.mesh, diameter: 2 * r.radius, axis: r.axis, from: at(r.t0), to: at(r.t1), length: r.t1 - r.t0, coverageDeg: covered, residualMm: r.residual, ends: [end(-1), end(1)] });
  }
  return out.sort((a, b) => a.from[0] - b.from[0] || a.from[1] - b.from[1] || a.from[2] - b.from[2]);
}

export function revolvedOf(vertices: Float64Array, axisIn: Vec3, head: Vec3 | null): Revolved | null {
  const axis = unit(axisIn), [u, w] = around(axis);
  const count = Math.floor(vertices.length / 3);
  if (count < 4) return null;
  let ulo = Infinity, uhi = -Infinity, wlo = Infinity, whi = -Infinity, low = Infinity, high = -Infinity;
  for (let i = 0; i < count; i++) {
    const p: Vec3 = [vertices[i * 3] ?? 0, vertices[i * 3 + 1] ?? 0, vertices[i * 3 + 2] ?? 0];
    const x = dot(p, u), y = dot(p, w), t = dot(p, axis);
    ulo = Math.min(ulo, x); uhi = Math.max(uhi, x); wlo = Math.min(wlo, y); whi = Math.max(whi, y); low = Math.min(low, t); high = Math.max(high, t);
  }
  const cu = (ulo + uhi) / 2, cw = (wlo + whi) / 2, length = high - low;
  if (!(length > 0)) return null;
  let reachLow = 0, reachHigh = 0;
  for (let i = 0; i < count; i++) {
    const p: Vec3 = [vertices[i * 3] ?? 0, vertices[i * 3 + 1] ?? 0, vertices[i * 3 + 2] ?? 0];
    const t = dot(p, axis), r = Math.hypot(dot(p, u) - cu, dot(p, w) - cw);
    if (t <= low + END_QUARTER * length) reachLow = Math.max(reachLow, r);
    if (t >= high - END_QUARTER * length) reachHigh = Math.max(reachHigh, r);
  }
  const side: 'low' | 'high' | null = head ? (dot(head, axis) > 0 ? 'high' : 'low')
    : reachHigh >= HEAD_RATIO * reachLow ? 'high' : reachLow >= HEAD_RATIO * reachHigh ? 'low' : null;
  const shaftRadius = side === 'high' ? reachLow : side === 'low' ? reachHigh : Math.min(reachLow, reachHigh);
  return { axis, centre: add(scale(u, cu), scale(w, cw)), low, high, head: side, shaftRadius };
}

export interface ScrewInHole { offAxisMm: number; shaftDiameter: number; tipBeyondMm: number | null; headBeforeMm: number | null }
export function screwInHole(hole: { from: Vec3; to: Vec3; axis: Vec3; diameter: number }, screw: Revolved, world: Mat): ScrewInHole | null {
  const axis = unit(transformDir(world, screw.axis));
  if (Math.abs(dot(axis, hole.axis)) < PARALLEL) return null;
  const point = transformPoint(world, screw.centre);
  const off = len(cross(sub(point, hole.from), hole.axis));
  if (off > Math.max(0.25, 0.3 * hole.diameter)) return null;
  const length = dot(sub(hole.to, hole.from), hole.axis);
  const param = (t: number): number => dot(sub(add(point, scale(axis, t)), hole.from), hole.axis);
  const lowAt = param(screw.low), highAt = param(screw.high);
  if (Math.max(lowAt, highAt) < 0 || Math.min(lowAt, highAt) > length) return null;
  if (!screw.head) return { offAxisMm: off, shaftDiameter: 2 * screw.shaftRadius, tipBeyondMm: null, headBeforeMm: null };
  const headAt = screw.head === 'high' ? highAt : lowAt, tipAt = screw.head === 'high' ? lowAt : highAt;
  const sign = tipAt >= headAt ? 1 : -1;
  const far = sign > 0 ? length : 0, near = sign > 0 ? 0 : length;
  return { offAxisMm: off, shaftDiameter: 2 * screw.shaftRadius, tipBeyondMm: (tipAt - far) * sign, headBeforeMm: (near - headAt) * sign };
}

export type HoleFit = 'tap' | 'drill to clearance' | 'clearance'
export function holeFit(holeDiameter: number, shaftDiameter: number, threads: boolean | null): HoleFit | null {
  if (holeDiameter >= shaftDiameter - 0.05) return 'clearance';
  if (threads === null) return null;
  return threads ? 'tap' : 'drill to clearance';
}

export function connectionRole(connections: readonly Connection[], screw: string, part: string): { role: string; status: string; threadsInto: string[]; clamps: string[] } | null {
  for (const c of connections) {
    if (!c.members.some(m => m.occId === screw && m.role === 'fastener')) continue;
    const mine = c.members.find(m => m.occId === part);
    if (!mine) continue;
    return { role: mine.role, status: c.status, threadsInto: c.members.filter(m => m.role === 'threaded-into').map(m => m.occId), clamps: c.members.filter(m => m.role === 'clamped').map(m => m.occId) };
  }
  return null;
}

interface Library {
  groups: Map<string, [string, FaceGroup][]>
  meshes: (geomId: string) => PartMesh[]
  holes: Map<string, Hole[]>
  revolved: Map<string, Revolved | null>
  groupCount: number
}
const libraries = new Map<string, { stamp: string; library: Library }>();

export function faceLibrary(project: Pick<Project, 'dataset' | 'root'>): Library | null {
  const row = registryRow(project.dataset, project.root);
  if (!row.manifest || !row.lib) return null;
  const manifestFile = sourceFile(project.root, row.manifest), glbFile = sourceFile(project.root, row.lib);
  const groupsFile = path.join(rowFolder(row, project.root), 'face_groups.json');
  const files = [manifestFile, glbFile, groupsFile];
  if (!files.every(f => fs.existsSync(f))) return null;
  const stamp = files.map(f => `${f}:${fs.statSync(f).mtimeMs}:${fs.statSync(f).size}`).join('|');
  const known = libraries.get(glbFile);
  if (known?.stamp === stamp) return known.library;
  const doc = JSON.parse(fs.readFileSync(groupsFile, 'utf8')) as { groups?: Record<string, FaceGroup> };
  const groups = new Map<string, [string, FaceGroup][]>();
  for (const [id, g] of Object.entries(doc.groups ?? {})) {
    if (!g || !Array.isArray(g.ranges)) continue;
    const list = groups.get(g.geometry) ?? [];
    list.push([id, { geometry: g.geometry, mesh: Number(g.mesh) || 0, ranges: g.ranges }]);
    groups.set(g.geometry, list);
  }
  const manifest: unknown = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const objects = manifestObjects(manifest), compOf = new Map<string, string>();
  for (const part of manifestParts(manifest)) {
    const geomId = String(part['geomId'] ?? ''), comp = String(part['comp'] ?? part['name'] ?? '');
    if (geomId && !compOf.has(geomId)) compOf.set(geomId, comp);
  }
  let scene: GlbScene | null = null;
  const cache = new Map<string, PartMesh[]>();
  const meshes = (geomId: string): PartMesh[] => {
    const known = cache.get(geomId);
    if (known) return known;
    const object = objects.get(compOf.get(geomId) ?? '');
    let out: PartMesh[] = [];
    if (object) {
      scene ??= readGlb(new Uint8Array(fs.readFileSync(glbFile)));
      try {
        out = meshNodesForObject(scene, object).map(({ node, geometry, matrix }) => {
          const g = scene?.geometry.get(geometry);
          const vertices = new Float64Array(g?.vertices.length ?? 0);
          for (let i = 0; i < vertices.length / 3; i++) {
            const p = transformPoint(matrix, [g?.vertices[i * 3] ?? 0, g?.vertices[i * 3 + 1] ?? 0, g?.vertices[i * 3 + 2] ?? 0]);
            vertices.set(p, i * 3);
          }
          return { mesh: Number(/--(\d+)$/.exec(node)?.[1] ?? 0), vertices, faces: g?.faces ?? new Int32Array(0) };
        });
      } catch { out = []; }
    }
    cache.set(geomId, out);
    return out;
  };
  const library: Library = { groups, meshes, holes: new Map(), revolved: new Map(), groupCount: Object.keys(doc.groups ?? {}).length };
  libraries.set(glbFile, { stamp, library });
  return library;
}

export function libraryHoles(library: Library, geomId: string): Hole[] {
  let holes = library.holes.get(geomId);
  if (!holes) {
    holes = holesOf(library.meshes(geomId), library.groups.get(geomId) ?? []);
    library.holes.set(geomId, holes);
  }
  return holes;
}

export function libraryRevolved(library: Library, geomId: string, axis: Vec3, head: Vec3 | null): Revolved | null {
  const key = `${geomId}|${axis.map(x => x.toFixed(4)).join(',')}|${head ? head.map(x => x.toFixed(4)).join(',') : ''}`;
  if (!library.revolved.has(key)) {
    const meshes = library.meshes(geomId);
    const all = new Float64Array(meshes.reduce((n, m) => n + m.vertices.length, 0));
    let at = 0;
    for (const m of meshes) { all.set(m.vertices, at); at += m.vertices.length; }
    library.revolved.set(key, revolvedOf(all, axis, head));
  }
  return library.revolved.get(key) ?? null;
}

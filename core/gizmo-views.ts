export type Quat = [number, number, number, number];
export type CameraDirection = string | StoredRotation;
interface StoredRotation { r: Quat }
export type Vec3 = [number, number, number];
export type GizmoFace = 'TOP' | 'BOTTOM' | 'FRONT' | 'BACK' | 'LEFT' | 'RIGHT';
type GizmoTurn = 'tip-up' | 'tip-down' | 'spin-left' | 'spin-right' | 'roll-cw' | 'roll-ccw';
type SavedView = { r: readonly number[]; f?: number | boolean } | readonly number[];
interface GizmoNamedView { name: string; r: Quat }

const GIZMO_TURNS: readonly GizmoTurn[] = ['tip-up', 'tip-down', 'spin-left', 'spin-right', 'roll-cw', 'roll-ccw'];
const D2R = Math.PI / 180;
const R2D = 180 / Math.PI;
const IDENTITY: Quat = [0, 0, 0, 1];
const FLIP: Quat = [0, 0, 1, 0];
const ALONG_VIEW_SIN = 0.05;
const GROUND_RE = /^GROUND\((TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT)\):/i;
export const GIZMO_CAMERA: Vec3 = [-0.5, Math.SQRT1_2, 0.5];
export const GIZMO_NAME_TOLERANCE_DEG = 0.5;
export const GIZMO_FACES: readonly { label: GizmoFace; n: Vec3; r: Vec3; u: Vec3 }[] = [
  { label: 'FRONT', n: [0, 0, 1], r: [1, 0, 0], u: [0, 1, 0] }, { label: 'BACK', n: [0, 0, -1], r: [-1, 0, 0], u: [0, 1, 0] },
  { label: 'RIGHT', n: [1, 0, 0], r: [0, 0, -1], u: [0, 1, 0] }, { label: 'LEFT', n: [-1, 0, 0], r: [0, 0, 1], u: [0, 1, 0] },
  { label: 'TOP', n: [0, 1, 0], r: [1, 0, 0], u: [0, 0, -1] }, { label: 'BOTTOM', n: [0, -1, 0], r: [1, 0, 0], u: [0, 0, 1] },
];

export function storedRotation(value: unknown): Quat | null {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, 'r') || Object.keys(value).some(k => k !== 'r')) return null;
  const raw = (value as { r?: unknown }).r;
  if (!Array.isArray(raw) || raw.length !== 4) return null;
  const r: unknown[] = raw;
  return r.every((v): v is number => typeof v === 'number' && Number.isFinite(v)) && Math.abs(Math.hypot(...r) - 1) <= 1e-6 ? [...r] as Quat : null;
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const neg = (a: Vec3): Vec3 => [-a[0], -a[1], -a[2]];
const qconj = (q: Quat): Quat => [-q[0], -q[1], -q[2], q[3]];
const qnorm = (q: Quat): Quat => {
  const l = Math.hypot(...q) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
};
const perp = (v: Vec3, axis: Vec3): Vec3 => {
  const along = dot(v, axis);
  return [v[0] - axis[0] * along, v[1] - axis[1] * along, v[2] - axis[2] * along];
};
export function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a, [bx, by, bz, bw] = b;
  return [ax * bw + aw * bx + ay * bz - az * by, ay * bw + aw * by + az * bx - ax * bz, az * bw + aw * bz + ax * by - ay * bx, aw * bw - ax * bx - ay * by - az * bz];
}
export function qaxis(axis: Vec3, angle: number): Quat {
  const a = unit(axis);
  const s = Math.sin(angle / 2);
  return [a[0] * s, a[1] * s, a[2] * s, Math.cos(angle / 2)];
}
function qarc(from: Vec3, to: Vec3): Quat {
  const r = dot(from, to) + 1;
  if (r < 1e-8) return qnorm(Math.abs(from[0]) > Math.abs(from[2]) ? [-from[1], from[0], 0, 0] : [0, -from[2], from[1], 0]);
  const c = cross(from, to);
  return qnorm([c[0], c[1], c[2], r]);
}
export function qrotate(q: Quat, v: Vec3): Vec3 {
  const [qx, qy, qz, qw] = q;
  const [vx, vy, vz] = v;
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + qy * tz - qz * ty, vy + qw * ty + qz * tx - qx * tz, vz + qw * tz + qx * ty - qy * tx];
}
export function qangle(a: Quat, b: Quat): number {
  const d = qmul(qconj(a), b);
  return 2 * Math.atan2(Math.hypot(d[0], d[1], d[2]), Math.abs(d[3])) * R2D;
}

const CAM_BACK = unit(GIZMO_CAMERA);
const CAM_RIGHT = unit(cross([0, 1, 0], CAM_BACK));
const CAM_UP = cross(CAM_BACK, CAM_RIGHT);
const GIZMO_SCREEN = { right: CAM_RIGHT, up: CAM_UP, back: CAM_BACK };
const CARDINAL_AXES: readonly Vec3[] = [[1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, 1, 0], [0, -1, 0]];

const CAMERA_RIGHT: Vec3 = unit(cross([0, 1, 0], GIZMO_CAMERA));
export const mirroredView = (view: Quat): Quat => { const q = qnorm(view), m = qrotate(q, [1, 0, 0]), c = cross(CAMERA_RIGHT, m); return qnorm(qmul([c[0], c[1], c[2], -dot(CAMERA_RIGHT, m)], q)); };
export const mirroredFace = (face: GizmoFace | undefined): GizmoFace | undefined => face === 'LEFT' ? 'RIGHT' : face === 'RIGHT' ? 'LEFT' : face;
export const groundUp = (face: GizmoFace = 'BOTTOM'): Vec3 => neg(GIZMO_FACES.find(f => f.label === face)?.n ?? [0, 1, 0]);

export function clickCell(from: Quat, thDeg: number, phDeg: number, ground: GizmoFace = 'BOTTOM', screen = GIZMO_SCREEN): Quat {
  const { back, right, up } = screen;
  const th = thDeg * D2R;
  const ph = Math.max(0.5, Math.min(179.5, phDeg)) * D2R;
  const w = qrotate(from, [Math.sin(ph) * Math.sin(th), Math.cos(ph), Math.sin(ph) * Math.cos(th)]);
  const q = qmul(qarc(unit(w), back), from);
  let best: Vec3 | null = null, bs = -1e9;
  const workUp = groundUp(ground);
  for (const axes of [[workUp], CARDINAL_AXES.filter(ax => dot(ax, workUp) === 0)]) {
    for (const ax of axes) {
      const p = perp(qrotate(q, ax), back);
      if (dot(p, p) < 0.05) continue;
      const s = dot(p, up) / len(p);
      if (s > bs) {
        bs = s;
        best = p;
      }
    }
    if (best) break;
  }
  return best ? qmul(qaxis(back, Math.atan2(dot(best, right), dot(best, up))), q) : q;
}

const TURN_AXES: Record<GizmoTurn, [Vec3, number]> = {
  'tip-up': [CAM_RIGHT, 1], 'tip-down': [CAM_RIGHT, -1], 'spin-left': [CAM_UP, -1], 'spin-right': [CAM_UP, 1],
  'roll-cw': [neg(CAM_BACK), 1], 'roll-ccw': [neg(CAM_BACK), -1]
};
export function turn(from: Quat, t: GizmoTurn): Quat {
  const [axis, sign] = TURN_AXES[t];
  return qmul(qaxis(axis, sign * Math.PI / 2), from);
}

export const GIZMO_CELLS: readonly { name: string; th: number; ph: number; dir: Vec3; faces: GizmoFace[] }[] = (() => {
  const out = new Map<string, { name: string; th: number; ph: number; dir: Vec3; faces: GizmoFace[] }>();
  for (const f of GIZMO_FACES) for (let gy = 1; gy >= -1; gy--) for (let gx = -1; gx <= 1; gx++) {
    const dir: Vec3 = [f.n[0] + gx * f.r[0] + gy * f.u[0], f.n[1] + gx * f.r[1] + gy * f.u[1], f.n[2] + gx * f.r[2] + gy * f.u[2]];
    const name = [dir[2] > 0 ? 'FRONT' : dir[2] < 0 ? 'BACK' : '', dir[0] > 0 ? 'RIGHT' : dir[0] < 0 ? 'LEFT' : '', dir[1] > 0 ? 'TOP' : dir[1] < 0 ? 'BOTTOM' : ''].filter(Boolean).join('+');
    const known = out.get(name);
    if (known) {
      known.faces.push(f.label);
      continue;
    }
    const L = len(dir);
    const th = Number((Math.atan2(dir[0] / L, dir[2] / L) * R2D).toFixed(1));
    const ph = Number((Math.acos(Math.max(-1, Math.min(1, dir[1] / L))) * R2D).toFixed(1));
    out.set(name, { name, th, ph, dir, faces: [f.label] });
  }
  return [...out.values()];
})();

const store = (q: Quat): Quat => {
  const s = q[3] < 0 || (q[3] === 0 && (q[0] < 0 || (q[0] === 0 && (q[1] < 0 || (q[1] === 0 && q[2] < 0))))) ? -1 : 1;
  return q.map(v => Math.round(v * s * 1e6) / 1e6 + 0) as Quat;
};
const pushUniqueView = (list: GizmoNamedView[], v: GizmoNamedView) => {
  if (!list.some(k => qangle(k.r, v.r) < 1e-3)) list.push(v);
};

function expressionView(expression: string): Quat | null {
  let recipe = String(expression || '').trim(), ground: GizmoFace = 'BOTTOM';
  const qualified = GROUND_RE.exec(recipe);
  if (qualified?.[1]) {
    ground = qualified[1].toUpperCase() as GizmoFace;
    recipe = recipe.slice(qualified[0].length);
  }
  const tokens = recipe.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const [head = '', ...turns] = tokens;
  const m = /^([A-Za-z+]+)(?:@R(0|90|180|270))?$/.exec(head);
  if (!m) return null;
  const cellName = (m[1] as string).toUpperCase();
  let q: Quat = IDENTITY;
  if (cellName !== 'HOME') {
    const cell = GIZMO_CELLS.find(c => c.name === cellName);
    if (!cell) return null;
    q = clickCell(IDENTITY, cell.th, cell.ph, ground);
  }
  for (let k = 0; k < Number(m[2] ?? 0) / 90; k++) q = turn(q, 'roll-cw');
  for (const t of turns) {
    const word = t.toLowerCase();
    if (!(GIZMO_TURNS as readonly string[]).includes(word)) return null;
    q = turn(q, word as GizmoTurn);
  }
  return q;
}

let SET: GizmoNamedView[] | null = null, COVERS: GizmoNamedView[] | null = null;
function viewsForGround(ground: GizmoFace): GizmoNamedView[] {
  const keyOf = (q: Quat) => store(q).join(','), named = new Map<string, string>();
  let frontier: { name: string; q: Quat }[] = [];
  for (const [name, start] of [['HOME', IDENTITY] as const, ...GIZMO_CELLS.map(c => [c.name, clickCell(IDENTITY, c.th, c.ph, ground)] as const)]) {
    let q: Quat = start;
    for (const roll of [0, 90, 180, 270]) {
      frontier.push({ name: roll ? name + '@R' + roll : name, q });
      q = turn(q, 'roll-cw');
    }
  }
  while (frontier.length) {
    const next: { name: string; q: Quat }[] = [];
    for (const item of frontier) {
      const key = keyOf(item.q);
      if (named.has(key)) continue;
      named.set(key, item.name);
      for (const t of GIZMO_TURNS) next.push({ name: item.name + ' ' + t, q: turn(item.q, t) });
    }
    frontier = next;
  }
  const reached = new Map<string, GizmoNamedView>();
  let level: { name: string; q: Quat }[] = [{ name: 'HOME', q: IDENTITY }];
  while (level.length) {
    const next: { name: string; q: Quat }[] = [];
    for (const item of level) {
      const key = keyOf(item.q);
      if (reached.has(key)) continue;
      const name = named.get(key) ?? item.name, q = item.q;
      reached.set(key, { name, r: store(q) });
      for (const t of GIZMO_TURNS) next.push({ name: name + ' ' + t, q: turn(q, t) });
      const toward = qrotate(qconj(q), CAM_BACK);
      const faces = new Set(GIZMO_FACES.filter(f => dot(f.n, toward) > 0.08).map(f => f.label));
      for (const cell of GIZMO_CELLS) if (cell.faces.some(f => faces.has(f))) next.push({ name: name + ' then ' + cell.name, q: clickCell(q, cell.th, cell.ph, ground) });
    }
    level = next;
  }
  const kept: GizmoNamedView[] = [];
  [...reached.values()].sort((a, b) => a.name.split(' ').length - b.name.split(' ').length || a.name.length - b.name.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).forEach(v => pushUniqueView(kept, v));
  return kept;
}

export function gizmoViews(): readonly GizmoNamedView[] {
  if (SET) return SET;
  const kept = viewsForGround('BOTTOM'), additions: GizmoNamedView[] = [];
  for (const f of GIZMO_FACES) if (f.label !== 'BOTTOM') for (const v of viewsForGround(f.label)) additions.push({ name: `GROUND(${f.label}):${v.name}`, r: v.r });
  additions.sort((a, b) => a.name.split(' ').length - b.name.split(' ').length || a.name.length - b.name.length || a.name.localeCompare(b.name));
  additions.forEach(v => pushUniqueView(kept, v));
  return SET = kept;
}

export function gizmoView(expression: CameraDirection): Quat | null {
  if (typeof expression !== 'string') return storedRotation(expression);
  const q = expressionView(expression);
  if (!q) return null;
  const key = store(q).join(',');
  const hit = gizmoViews().find(v => v.r.join(',') === key) ?? gizmoViews().find(v => qangle(v.r, q) < 1e-3);
  return hit ? [...hit.r] as Quat : null;
}

export function viewTurn(view: SavedView): Quat {
  const r = Array.isArray(view) ? (view as readonly number[]) : (view as { r: readonly number[] }).r;
  const raw: Quat = [r[0] ?? 0, r[1] ?? 0, r[2] ?? 0, r[3] ?? 1];
  const l = Math.hypot(...raw);
  const q = l > 0 && Math.abs(l - 1) > 1e-5 ? [raw[0] / l, raw[1] / l, raw[2] / l, raw[3] / l] as Quat : raw;
  return !Array.isArray(view) && (view as { f?: number | boolean }).f ? qmul(q, FLIP) : q;
}

function closestViewName(pool: readonly GizmoNamedView[], q: Quat, toleranceDeg: number): string | null {
  let best: GizmoNamedView | null = null, gap = Infinity;
  for (const v of pool) {
    const a = qangle(v.r, q);
    if (a < gap) {
      gap = a;
      best = v;
    }
  }
  return best && gap <= toleranceDeg ? best.name : null;
}
const rankViews = (pool: readonly GizmoNamedView[], q: Quat, count: number) =>
  pool.map(v => ({ name: v.name, deg: qangle(v.r, q) })).sort((a, b) => a.deg - b.deg).slice(0, count).map(v => ({ name: v.name, deg: Math.round(v.deg * 10) / 10 }));

export function gizmoViewName(view: SavedView, toleranceDeg = GIZMO_NAME_TOLERANCE_DEG): string | null {
  const r = Array.isArray(view) ? (view as readonly unknown[]) : (view as { r?: unknown }).r;
  if (!Array.isArray(r) || r.length !== 4 || !r.every((n): n is number => typeof n === 'number' && Number.isFinite(n)) || Math.hypot(...r) <= 1e-6) return null;
  return closestViewName(gizmoViews(), viewTurn(view), toleranceDeg);
}
export const nearestGizmoViews = (view: SavedView, count = 3): { name: string; deg: number }[] => rankViews(gizmoViews(), viewTurn(view), count);

export function isGizmoView(view: CameraDirection): boolean {
  if (typeof view === 'string') return !!gizmoView(view);
  const q = storedRotation(view);
  return !!q && !!gizmoViewName(q);
}

export function authoredGizmoView(value: unknown): { view: string } | { refused: string; nearest: string[] } {
  if (typeof value === 'string') {
    const view = value.trim().split(/\s+/).join(' ');
    return gizmoView(view) ? { view } : { refused: `${JSON.stringify(value)} is not a gizmo view expression`, nearest: [] };
  }
  const q = storedRotation(value);
  if (!q) return { refused: `${JSON.stringify(value)} is neither a gizmo view expression nor a unit quaternion {r: [x,y,z,w]}`, nearest: [] };
  const name = gizmoViewName(q);
  if (name) return { view: name };
  const near = nearestGizmoViews(q);
  return { refused: `the turn ${JSON.stringify(q)} is not a view the gizmo makes (the nearest is ${near[0]?.deg ?? '?'} degrees away)`, nearest: near.map(v => `${v.name} (${v.deg} degrees)`) };
}

export function coverCells(ground: GizmoFace = 'BOTTOM'): string[] {
  const up = groundUp(ground);
  return GIZMO_CELLS.filter(c => {
    const parts = c.name.split('+').length;
    return parts === 1 || (parts === 2 && dot(c.dir, up) > 0.5);
  }).map(c => c.name);
}
export function coverViews(): readonly GizmoNamedView[] {
  if (COVERS) return COVERS;
  const out: GizmoNamedView[] = [];
  for (const [prefix, ground] of [['', 'BOTTOM'] as const, ...GIZMO_FACES.map(f => [`GROUND(${f.label}):`, f.label] as const)]) for (const cell of coverCells(ground)) for (const roll of ['', '@R180']) {
    const name = prefix + cell + roll, q = gizmoView(name);
    if (q) pushUniqueView(out, { name, r: q });
  }
  return COVERS = out;
}
function turnOf(view: CameraDirection | SavedView): Quat | null {
  if (typeof view === 'string') return gizmoView(view);
  return 'r' in view ? (storedRotation({ r: view.r }) ? viewTurn(view) : null) : storedRotation({ r: view });
}
export function coverViewName(view: CameraDirection | SavedView): string | null {
  if (typeof view === 'string') {
    const m = /^(?:GROUND\((TOP|BOTTOM|FRONT|BACK|LEFT|RIGHT)\):)?([A-Za-z+]+)(?:@R(?:0|180))?$/i.exec(view.trim());
    return m && gizmoView(view) && coverCells((m[1] ?? 'BOTTOM').toUpperCase() as GizmoFace).includes((m[2] as string).toUpperCase()) ? view.trim().split(/\s+/).join(' ') : null;
  }
  const q = turnOf(view);
  return q ? closestViewName(coverViews(), q, GIZMO_NAME_TOLERANCE_DEG) : null;
}
export function nearestCoverViews(view: CameraDirection | SavedView, count = 3): { name: string; deg: number }[] {
  const q = turnOf(view);
  if (!q) return [];
  const rawFace = typeof view === 'string' ? GROUND_RE.exec(view.trim())?.[1]?.toUpperCase() : (view as { ground?: { face?: unknown } }).ground?.face;
  const ground = typeof rawFace === 'string' && GIZMO_FACES.some(f => f.label === rawFace) ? rawFace as GizmoFace : null;
  const pool = ground && ground !== 'BOTTOM' ? coverCells(ground).flatMap(cell => ['', '@R180'].flatMap(roll => {
    const name = `GROUND(${ground}):${cell}${roll}`;
    const r = gizmoView(name);
    return r ? [{ name, r }] : [];
  })) : coverViews();
  return rankViews(pool, q, count);
}
export function authoredCoverView(value: unknown): { view: string } | { refused: string; nearest: string[]; gizmo: boolean } {
  const gizmo = authoredGizmoView(value);
  const q = 'view' in gizmo ? gizmoView(gizmo.view) : storedRotation(value);
  const nearest = q ? nearestCoverViews('view' in gizmo ? gizmo.view : q).map(v => `${v.name} (${v.deg} degrees)`) : [];
  if ('refused' in gizmo) return { ...gizmo, nearest, gizmo: false };
  const name = coverViewName(gizmo.view);
  if (!name) return { refused: `${JSON.stringify(gizmo.view)} is a gizmo view but not a stage cover view (a face, or a face with the work's top edge on its ground, rolled 0 or 180 degrees, no quarter turn)`, nearest, gizmo: true };
  return { view: typeof value === 'string' ? gizmo.view : name };
}

export function viewLevel(view: SavedView, ground: GizmoFace = 'BOTTOM', toleranceDeg = 1): { level: boolean; exempt: boolean; tiltDeg: number } {
  const p = perp(qrotate(viewTurn(view), groundUp(ground)), CAM_BACK);
  if (len(p) < ALONG_VIEW_SIN) return { level: true, exempt: true, tiltDeg: 0 };
  const tiltDeg = Math.abs(Math.atan2(dot(p, CAM_RIGHT), dot(p, CAM_UP)) * R2D);
  return { level: tiltDeg <= toleranceDeg, exempt: false, tiltDeg };
}
export const groundViews = (ground: GizmoFace = 'BOTTOM'): string[] => gizmoViews().filter(v => viewLevel(v.r, ground).level).map(v => v.name);

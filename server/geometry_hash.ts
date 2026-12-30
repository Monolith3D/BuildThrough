import crypto from 'node:crypto';
import { at, f64At, i32At } from './checked.ts';
import { npRound } from './numeric.ts';

const HASH_TOL = 4;

export function geomHash(verts: ArrayLike<number>, faces: ArrayLike<number>, tol = HASH_TOL): string {
  const count = verts.length / 3, v = new Float64Array(verts.length);
  for (let i = 0; i < verts.length; i++) {
    const val = npRound(at(verts, i), tol);
    v[i] = val === 0 ? 0 : val;
  }
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) =>
    (f64At(v, a * 3) - f64At(v, b * 3)) || (f64At(v, a * 3 + 1) - f64At(v, b * 3 + 1)) || (f64At(v, a * 3 + 2) - f64At(v, b * 3 + 2)) || a - b);
  const inverse = new Int32Array(count), sorted = new Float64Array(verts.length);
  order.forEach((p, i) => {
    inverse[p] = i;
    sorted[i * 3] = f64At(v, p * 3);
    sorted[i * 3 + 1] = f64At(v, p * 3 + 1);
    sorted[i * 3 + 2] = f64At(v, p * 3 + 2);
  });
  const hash = crypto.createHash('sha1').update(new Uint8Array(sorted.buffer)).update('|');
  const rows = faces.length / 3;
  if (rows) {
    const remapped = new Int32Array(faces.length);
    for (let r = 0; r < rows; r++) {
      const a = i32At(inverse, at(faces, r * 3));
      const b = i32At(inverse, at(faces, r * 3 + 1));
      const c = i32At(inverse, at(faces, r * 3 + 2));
      const lo = Math.min(a, b, c), hi = Math.max(a, b, c);
      remapped[r * 3] = lo;
      remapped[r * 3 + 1] = a + b + c - lo - hi;
      remapped[r * 3 + 2] = hi;
    }
    const rowOrder = Array.from({ length: rows }, (_, i) => i).sort((x, y) =>
      (i32At(remapped, x * 3) - i32At(remapped, y * 3)) || (i32At(remapped, x * 3 + 1) - i32At(remapped, y * 3 + 1)) || (i32At(remapped, x * 3 + 2) - i32At(remapped, y * 3 + 2)) || x - y);
    const canonical = new BigInt64Array(faces.length);
    rowOrder.forEach((p, i) => {
      canonical[i * 3] = BigInt(i32At(remapped, p * 3));
      canonical[i * 3 + 1] = BigInt(i32At(remapped, p * 3 + 1));
      canonical[i * 3 + 2] = BigInt(i32At(remapped, p * 3 + 2));
    });
    hash.update(new Uint8Array(canonical.buffer));
  }
  return hash.update('|' + String(count)).digest('hex').slice(0, 16);
}

import { invertRigid, multiply, type Matrix16 } from './step-structure.ts';
import { at } from '../checked.ts';

export const MATCH_TOLERANCE_MM = 0.5, POSE_TOLERANCE_MM = 0.05;
const ROTATION_TOLERANCE = 1e-3;
export interface MatchCandidate { key: string; matrix: Matrix16 }

export const partKey = (name: string): string =>
  String(name || '').replace(/:\d+$/, '').replace(/__(?:geo|variant)_[A-Za-z0-9_]*$/, '').replace(/\s+\(\d+\)$/, '').replace(/\s+/g, ' ').trim().toLowerCase();

const translationGap = (a: Matrix16, b: Matrix16) => Math.hypot(at(a, 3) - at(b, 3), at(a, 7) - at(b, 7), at(a, 11) - at(b, 11));
const sameRotation = (a: Matrix16, b: Matrix16) => [0, 1, 2, 4, 5, 6, 8, 9, 10].every(k => Math.abs(at(a, k) - at(b, k)) <= ROTATION_TOLERANCE);

function byKey(parts: readonly MatchCandidate[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  parts.forEach((p, i) => {
    const l = out.get(p.key);
    if (l) l.push(i); else out.set(p.key, [i]);
  });
  return out;
}

export function fileFrame(leaves: readonly MatchCandidate[], parts: readonly MatchCandidate[]): { matrix: number[] | null; score: number } {
  const index = byKey(parts);
  const counts = new Map<string, number>();
  const tried = new Set<string>();
  leaves.forEach(l => counts.set(l.key, (counts.get(l.key) || 0) + 1));
  const rarest = Math.min(...leaves.filter(l => index.has(l.key)).map(l => counts.get(l.key) || 0));
  const anchor = Math.max(2, Number.isFinite(rarest) ? rarest : 0);
  const reach = leaves.length <= 32 ? Infinity : 8;
  let best: number[] | null = null, bestScore = 0;
  for (const leaf of leaves) {
    if ((counts.get(leaf.key) || 0) > anchor) continue;
    for (const i of (index.get(leaf.key) || []).slice(0, reach)) {
      const frame = multiply(at(parts, i).matrix, invertRigid(leaf.matrix));
      const sig = frame.map(v => Math.round(v * 100)).join(',');
      if (tried.has(sig)) continue;
      tried.add(sig);
      const score = leaves.reduce((s, l) => {
        const w = multiply(frame, l.matrix);
        return s + ((index.get(l.key) || []).some(k => translationGap(at(parts, k).matrix, w) <= MATCH_TOLERANCE_MM) ? 1 : 0);
      }, 0);
      if (score > bestScore) {
        best = frame;
        bestScore = score;
      }
    }
  }
  return { matrix: best, score: bestScore };
}

export function matchParts(leaves: readonly MatchCandidate[], parts: readonly MatchCandidate[], frame: Matrix16, claimed = new Set<number>(), { sameAxes = false }: { sameAxes?: boolean } = {}): number[] {
  const index = byKey(parts);
  const worlds = leaves.map(l => multiply(frame, l.matrix));
  const out = leaves.map(() => -1);
  const pairs: [number, number, number][] = [];
  leaves.forEach((l, li) => (index.get(l.key) || []).forEach(p => {
    const gap = translationGap(at(parts, p).matrix, at(worlds, li));
    if (gap <= MATCH_TOLERANCE_MM && (!sameAxes || sameRotation(at(parts, p).matrix, at(worlds, li)))) pairs.push([gap, li, p]);
  }));
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  for (const [, l, p] of pairs) if (out[l] === -1 && !claimed.has(p)) {
    out[l] = p;
    claimed.add(p);
  }
  if (!sameAxes) leaves.forEach((_, l) => {
    if (out[l] !== -1) return;
    const p = parts.findIndex((part, i) => !claimed.has(i) && translationGap(part.matrix, at(worlds, l)) <= POSE_TOLERANCE_MM && sameRotation(part.matrix, at(worlds, l)));
    if (p >= 0) {
      out[l] = p;
      claimed.add(p);
    }
  });
  return out;
}

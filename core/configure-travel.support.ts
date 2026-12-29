import { tangentFromWraps, type PathNode } from './belt-driver/path_solver.js';

/** An open belt around two pulleys on a sliding beam, clamped to a block at both ends. */
export function slidingBelt(halfSpan: number) {
  const start: PathNode = { id: 'start', center_mm: [5, 6.05], radius_mm: 0 };
  const end: PathNode = { id: 'end', center_mm: [-5, 6.05], radius_mm: 0 };
  const right: PathNode = { id: 'right', center_mm: [halfSpan, 0], radius_mm: 6.05 };
  const left: PathNode = { id: 'left', center_mm: [-halfSpan, 0], radius_mm: 6.05 };
  const wrap = { direction: 'cw', fitErrorMm: 0 } as const;
  const route = { nodes: [start, right, left, end], topology: {
    tangents: [tangentFromWraps(start, right, null, 'cw'), tangentFromWraps(right, left, 'cw', 'cw'), tangentFromWraps(left, end, 'cw', null)],
    arcsByNode: { right: wrap, left: wrap },
  } };
  return { route, axes: { start: ['x', 'y'], end: ['x', 'y'], right: ['y'], left: ['y'] } };
}

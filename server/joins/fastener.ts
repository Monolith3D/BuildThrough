import type { Arrival } from './resolve.ts';
import type { Project } from './project.ts';
import type { Vec3 } from './vec.ts';

export type FastenerState = 'held' | 'backed-out' | 'driven';

export interface Fastener {
  state?: FastenerState
  off?: Vec3
  leftBehind?: true
  threads?: string[]
  home?: { off: Vec3; until: number }
  declared?: { mate: string; axis: Vec3 }
  short?: Vec3
}

export function fastenerTransition(a: Pick<Arrival, 'kind' | 'held' | 'screw' | 'short' | 'unit'>): FastenerState | undefined {
  if (a.kind === 'unscrew') return 'backed-out';
  if (a.kind === 'retighten') return 'driven';
  if (a.held) return 'held';
  if (a.screw && (!a.short || a.unit)) return 'driven';
  return undefined;
}

export const looseFastener = (state: FastenerState | undefined): boolean => state === 'held' || state === 'backed-out';

export function threadPartners(project: Project, fastener: string): string[] {
  const partners = new Set<string>();
  for (const c of project.connectionsOf.get(fastener) ?? []) {
    if (c.members.some(m => m.occId === fastener && m.role === 'fastener')) for (const m of c.members) if (m.role === 'threaded-into') partners.add(m.occId);
    if (project.occ.get(fastener)?.fastener?.threadedOnto && c.members.some(m => m.occId === fastener && m.role === 'threaded-into')) for (const m of c.members) if (m.role === 'fastener') partners.add(m.occId);
  }
  return [...partners];
}

import type { Arrival } from './resolve.ts'
import type { Fastener, FastenerState } from './util.ts'
import { add, len, type Vec3 } from './vec.ts'

type Move = Pick<Arrival, 'kind' | 'held' | 'screw' | 'short' | 'unit'>
type Event =
  | { move: Move, offset: Vec3, travel?: Vec3 }
  | { carried: Vec3 }
  | { stayed: true }

export const backedOut = (f: Fastener | undefined): boolean => f?.state === 'backed-out' && !!f.off

export function fastenerAfter(before: Fastener | undefined, event: Event): Fastener | undefined {
  if ('stayed' in event) return backedOut(before) ? { ...before, leftBehind: true } : before
  if ('carried' in event) return before?.short ? before : { ...before, off: event.carried }
  const { move: a, offset, travel } = event
  const state: FastenerState | undefined = a.kind === 'unscrew' ? 'backed-out' : a.kind === 'retighten' ? 'driven'
    : a.held ? 'held' : a.screw && a.kind !== 'unit' && (!a.short || a.unit) ? 'driven' : undefined
  let short = before?.short
  if (a.short && !a.unit) short = offset
  else if ((a.kind === 'push' && !a.unit) || a.kind === 'unscrew') short = undefined
  else if (short && (a.kind === 'retighten' || travel)) {
    const left = travel ? add(short, travel) : offset
    short = len(left) > 1e-6 ? left : undefined
  }
  if (!state && short === before?.short) return before
  const next = { ...before }
  if (short) next.short = short
  else delete next.short
  if (state) next.state = state
  if (a.kind === 'retighten') delete next.off
  if (a.kind === 'unscrew') next.off = offset
  return next
}

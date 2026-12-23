import type { Guide } from './guide.ts';

export function readList(list: readonly number[]): number[] {
  const out: number[] = [];
  for (const n of list) if (n >= 0) out.push(n); else for (let more = -n, at = out[out.length - 1] as number; more > 0; more--) out.push(++at);
  return out;
}
export function markList(list: readonly number[], on: Uint8Array): void {
  let last = 0;
  for (const n of list) if (n >= 0) on[last = n] = 1; else on.fill(1, last + 1, (last -= n) + 1);
}
export function writeList(ids: readonly number[]): number[] {
  const out: number[] = [];
  let more = 0;
  ids.forEach((id, i) => {
    if (i && id === (ids[i - 1] as number) + 1) { more++; return; }
    if (more) out.push(-more);
    more = 0;
    out.push(id);
  });
  if (more) out.push(-more);
  return out;
}
export const publishedParts = (guide: Guide, list: number): string[] => readList(guide.lists[list] ?? []).flatMap(at => { const part = guide.parts[at]; return part === undefined ? [] : typeof part === 'string' ? part : part[0]; });

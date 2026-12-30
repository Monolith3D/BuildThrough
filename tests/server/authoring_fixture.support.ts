import { guideOf } from '../../core/guide.support.ts';
import type { Guide, Vec } from '../../core/guide.ts';

type Json = Record<string, unknown>;
export const OCC = { carrier: 'occ|carrier', late: 'occ|late' };

/**
 * A carrier that comes 5 mm down its own Z, a late part only kind A has, the carrier lifted, and both shown again in a
 * second stage. List 0 is the carrier, 1 the late part, 2 both. The loose part is on no page.
 */
export function fixture(): { guide: Guide; matrix: Json; manifest: Json } {
  const { carrier, late } = OCC, view = { r: [0, 0, 0, 1] as [number, number, number, number] };
  const page = (id: string, stage: string, title: string, moves: string, from: Vec, to: Vec, more = {}) => ({ id, stage, title, shows: [carrier, late], moving: [moves], opens: [carrier, late], ms: 500, view, focus: 0, moves: [{ of: moves === late ? 1 : 0, start: 0, ms: 500, from, to, cart: 'cart' }], lay: [{ of: moves === late ? 1 : 0, at: from }], ...more });
  const guide = guideOf([
    page('s1', 'one', 'Prepare carrier', carrier, [0, 0, 5], [0, 0, 0], { keyed: true }),
    page('s2', 'one', 'Add late part', late, [0, 0, 1], [0, 0, 0], { focus: 1 }),
    page('s3', 'one', 'Put aside', carrier, [0, 0, 0], [0, 0, 1]),
    page('s4', 'two', 'Return carrier', carrier, [0, 0, 1], [0, 0, 0]),
  ]);
  const at = (part: string): number => guide.parts.indexOf(part);
  // guideOf keeps a list for each page: the named ones go in front.
  const shift = 3, own = guide.lists, lists = [[at(carrier)], [at(late)], [at(carrier), at(late)], ...own];
  for (const p of guide.pages) { p.shows += shift; p.moving += shift; p.opens = (p.opens ?? 0) + shift; }
  return {
    guide: { ...guide, lists, stages: [{ id: 'one', label: 'First stage' }, { id: 'two', label: 'Second stage' }] },
    matrix: {
      axes: [{ id: 'kind', values: [{ code: 'A', default: true }, { code: 'B' }] }],
      rows: [
        { id: 'base', section: 'base', occurrences: ['carrier', 'loose'], cells: {} },
        { id: 'optional', section: 'optional', occurrences: ['late'], cells: { kind: { B: 'out' } } },
      ],
    },
    manifest: { assembly: { parts: ['carrier', 'late', 'loose'].map(key => ({ occId: key, name: key, comp: key, path: 'Assembly+' + key, sec: 'assembly' })) } },
  };
}

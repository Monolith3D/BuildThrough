// What the Builder shows at the start of every join step, against where the checks had each part there.
// The Builder's own timeline sampler (server/sequence/stage-timeline.ts) plays the compiled sequence. A part the
// reader sees when a step starts, that the step does not move, must stand where the resolver had it when
// the join started: a bridge only reveals and hides, so any difference is motion no step played and no
// check saw. Shared by the round 6 tests and the live-store verification.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { GraphModel } from '../../server/joins/resolve.ts';

type Json = Record<string, any>;
export interface PoseMismatch { step: string; sample: string; part: string; shown: number[]; checked: number[] }

export async function bridgeMotion(doc: Json, model: GraphModel): Promise<{ bridgeTracks: number; steps: number; looked: number; mismatches: PoseMismatch[] }> {
  const root = path.resolve(import.meta.dirname, '../..');
  const timeline = await import(pathToFileURL(path.join(root, 'server', 'sequence', 'stage-timeline.ts')).href) as { visitTimelineStages: (seq: unknown, visit: (r: Json) => void) => void };
  const records: Json[] = [];
  timeline.visitTimelineStages(doc['seq'], r => records.push(r));
  const occSample = new Map<string, (typeof model.samples)[number]>();
  for (const sm of model.samples) for (const id of sm.sample.occIds) if (!occSample.has(id)) occSample.set(id, sm);
  const joinOfKey = new Map<string, string>(model.walk.map(id => [`js_${id}`, id]));
  let bridgeTracks = 0, looked = 0, steps = 0;
  const mismatches: PoseMismatch[] = [];
  for (const r of records) {
    bridgeTracks += (r['segment']?.bridgeBefore?.tracks ?? []).length;
    const join = joinOfKey.get(String(r['segment']?.stepKey));
    if (!join) continue;
    steps++;
    const moved = new Set<string>((r['segment']?.tracks ?? []).map((t: Json) => String(t.target)));
    for (const key of r['start']?.visible ?? []) {
      if (!String(key).startsWith('occ|') || moved.has(key)) continue;
      const part = String(key).slice(4), sm = occSample.get(part);
      if (!sm?.nodes.get(join)?.exists) continue;
      const checked = sm.posesBefore.get(join)?.get(part) ?? sm.initialPose(part);
      const shown = (r['start']?.pose?.[key] as number[] | undefined) ?? [0, 0, 0];
      looked++;
      if (Math.hypot(...[0, 1, 2].map(i => (shown[i] ?? 0) - (checked[i] ?? 0))) > 1e-3) mismatches.push({ step: String(r['segment'].stepKey), sample: sm.sample.label, part, shown, checked: [...checked] });
    }
  }
  return { bridgeTracks, steps, looked, mismatches };
}

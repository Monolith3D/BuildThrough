import fs from 'node:fs';
import { runCli } from '../server/cli_args.ts';
import { stubPageAddress } from '../server/node_three.ts';

type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value);

export function sceneDescriptorAssets(smartObjects: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (record(smartObjects) && record(smartObjects.descriptors)) {
    for (const [id, descriptor] of Object.entries(smartObjects.descriptors)) if (record(descriptor) && descriptor.kind === 'asset') out.set(id, String(descriptor.asset));
  }
  return out;
}

export function projectSceneDescriptors(document: unknown, used: ReadonlySet<string>): unknown {
  if (!record(document) || !record(document.descriptors)) return document;
  const scenes = sceneDescriptorAssets(document);
  if ([...scenes.keys()].every(id => used.has(id))) return document;
  return { ...document, descriptors: Object.fromEntries(Object.entries(document.descriptors).filter(([id]) => !scenes.has(id) || used.has(id))) };
}

interface PlayedSceneSource {
  root: string;
  projectDir: string;
  project: string;
  document: unknown;
}

export async function playedSceneDescriptors(source: PlayedSceneSource): Promise<string[]> {
  const { bootHeadlessBuilder } = await import('../server/frames/headless_builder.ts');
  const { MODEL_STATE } = await import('../core/state-model.js');
  const { SEQUENCE_STATE } = await import('../core/state-sequence.js');
  const { sourceKeys } = await import('../core/narration-duplicates.js');
  const { makeVisibilityExpander, timelineRecord, timelineRecordTracks, timelineRecordBridgeTracks } = await import('../core/stage-timeline.js');
  const { partsFromMotionTargets, occurrenceSlotMembers } = await import('../core/instance.js');
  bootHeadlessBuilder(source.project, { root: source.root, projectDir: source.projectDir, sequenceDoc: source.document });
  const seq = SEQUENCE_STATE.SEQ;
  if (!seq) return [];
  const shown = new Set<string>(), moved = new Set<string>(), copied = new Set<string>();
  const expand = makeVisibilityExpander(seq);
  seq.steps.forEach((step, index) => {
    const played = timelineRecord(seq, index);
    if (!played) return;
    for (const state of [played.bridgeStart, played.bridgeFinish, played.start, played.finish]) {
      state.visible.forEach(key => shown.add(key));
      for (const field of [state.pose, state.rotation]) Object.keys(field).forEach(key => moved.add(key));
    }
    for (const item of [played.segment.bridgeBefore, played.segment]) for (const key of item?.visibility?.reveal ?? []) expand(key, played.segment.stepKey).forEach(member => shown.add(member));
    for (const cells of [step.bCell, step.vCell]) for (const [key, on] of Object.entries(cells ?? {})) if (on) shown.add(String(key.split('#')[0]));
    for (const track of [...timelineRecordTracks(played), ...timelineRecordBridgeTracks(played)]) moved.add(track.target);
  });
  for (const stageId of seq.stageOrder || Object.keys(seq.stageTimelines || {})) {
    for (const pattern of seq.stageTimelines?.[stageId]?.narrationDuplicates || []) sourceKeys(seq, stageId, pattern).forEach(key => copied.add(key));
  }
  const scenes = new Set<string>();
  for (const key of [...shown, ...copied, ...partsFromMotionTargets(moved)]) {
    const scene = MODEL_STATE.registry.get(key)?.sceneAsset;
    if (scene) scenes.add(scene.descriptor);
  }
  const physical = [...MODEL_STATE.registry].filter(([, entry]) => !entry.narrationOnly);
  const top = (entry: { path?: string; sourcePath?: string }): string => { const parts = String(entry.sourcePath || entry.path || '').split('+').map(part => part.trim()).filter(Boolean); return parts.length > 1 ? String(parts[0]) : ''; };
  const assemblies = new Set(physical.map(([, entry]) => top(entry)).filter(Boolean));
  const loaded = new Set(physical.map(([key]) => key));
  for (const [key, entry] of MODEL_STATE.registry) {
    if (entry.sceneAsset && (assemblies.has(top(entry)) || occurrenceSlotMembers(key).some(member => loaded.has(member)))) scenes.add(entry.sceneAsset.descriptor);
  }
  return [...scenes].sort();
}

async function main(argv: string[]): Promise<number> {
  const [root, projectDir, project, sequenceFile] = argv;
  if (!root || !projectDir || !project || !sequenceFile) { console.error('usage: builder_scene_release.ts <root> <project folder> <project> <sequence file>'); return 2; }
  stubPageAddress('', '/builder.html');
  const played = await playedSceneDescriptors({ root, projectDir, project, document: JSON.parse(fs.readFileSync(sequenceFile, 'utf8')) as unknown });
  process.stdout.write(JSON.stringify({ played }) + '\n');
  return 0;
}

runCli(import.meta.url, main);

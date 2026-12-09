import { SEQUENCE_STATE } from './state-sequence.js';
import { sequenceSmartObjects } from './stage-timeline.js';
import type { TimelineSequence } from './stage-timeline.js';
import { isConfigureScene } from './configure-document.js';
import type { ConfigureSceneDocument } from './configure-document.js';

export type AssemblySource=TimelineSequence|ConfigureSceneDocument;
export type AssemblyGroups=Pick<TimelineSequence,'groups'|'roleGroup'>;

export function currentAssemblySource():AssemblySource|null {
  return SEQUENCE_STATE.SEQ||SEQUENCE_STATE.CONFIGURE_SCENE||null;
}

export function assemblySmartObjects(source:AssemblySource|null|undefined){
  return source?(isConfigureScene(source)?source.objects:sequenceSmartObjects(source)):[];
}

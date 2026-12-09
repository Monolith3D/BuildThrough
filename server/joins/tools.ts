const SEP = '~';

export const standInId = (realId: string, toolJoin: string): string => `${realId}${SEP}${toolJoin}`;

export const isStandIn = (id: string): boolean => id.includes(SEP);

export const realOf = (id: string): string => { const at = id.indexOf(SEP); return at < 0 ? id : id.slice(0, at); };

export const toolOf = (id: string): string | null => { const at = id.indexOf(SEP); return at < 0 ? null : id.slice(at + 1); };

import { narrationDuplicateTarget,narrationPatternId,sceneTarget } from '../../core/narration-identity.js';
export const standInPatternId=(id:string):string=>narrationPatternId({kind:'tool',source:realOf(id),join:toolOf(id)??''});
export const occurrenceTarget=(id:string):string=>isStandIn(id)?narrationDuplicateTarget(standInPatternId(id)):sceneTarget('occ',id);

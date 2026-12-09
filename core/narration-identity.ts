export const NARRATION_DUPLICATE_TARGET_PREFIX='tmpdup|';
export const narrationDuplicateTarget=(id:unknown):string=>NARRATION_DUPLICATE_TARGET_PREFIX+String(id||'');
export const sceneTarget=(kind:string,id:string):string=>`${kind}|${id}`;
type CopyIdentity={kind:'tool';source:string;join:string}|{kind:'repeat';join:string;ordinal:number}|{kind:'context';join:string;participant:string};
const spell=(text:string):string=>[...text].map(ch=>/[A-Za-z0-9]/.test(ch)?ch:`_${(ch.codePointAt(0)??0).toString(16)}_`).join('');
export function narrationPatternId(identity:CopyIdentity):string{
  if(identity.kind==='context')return narrationContextId(identity.join,identity.participant);
  return identity.kind==='tool'?`tool-${spell(identity.source)}-${spell(identity.join)}`:`rep_${identity.join}_${identity.ordinal}`;
}
export const narrationContextId=(join:string,participant:string)=>`ctx~${spell(join)}~${spell(participant)}`;

export interface ChainStep {
  continues?:unknown;
  stageId?:unknown;
  isStageThumbnail?:unknown;
  key?:unknown;
  focus?:unknown;
  views?:unknown;
}

export type ChainAdmits=(index:number)=>boolean;

function stageIdOf(step:ChainStep|null|undefined){ return String((step&&step.stageId)||''); }

export function stepContinues(step:ChainStep|null|undefined):boolean{
  return !!step&&step.continues===true;
}

function linksBackwards(steps:readonly ChainStep[],at:number):boolean{
  return at>0&&stepContinues(steps[at])&&stageIdOf(steps[at])===stageIdOf(steps[at-1]);
}

export function chainHeadIndex(steps:readonly ChainStep[],index:number):number{
  let at=index;
  while(linksBackwards(steps,at)) at--;
  return at;
}

export function chainMemberIndexes(steps:readonly ChainStep[],headIndex:number):number[]{
  const head=chainHeadIndex(steps,headIndex), out=[head];
  for(let at=head+1;at<steps.length&&linksBackwards(steps,at);at++) out.push(at);
  return out;
}

export function displayedStepIndexes(steps:readonly ChainStep[],admitted:readonly number[]):number[]{
  const shown=new Set(admitted), out:number[]=[];
  for(const index of admitted){
    if(!stepContinues(steps[index])){ out.push(index); continue; }
    let at=index, covered=false;
    while(linksBackwards(steps,at)){ at--; if(shown.has(at)){ covered=true; break; } }
    if(!covered) out.push(index);
  }
  return out;
}

export function displayedIndexOf(steps:readonly ChainStep[],index:number,admits:ChainAdmits):number{
  let at=index;
  while(linksBackwards(steps,at)){ at--; if(admits(at)) return at; }
  return index;
}

export function chainSuccessorIndex(steps:readonly ChainStep[],index:number,admits:ChainAdmits):number|null{
  for(let at=index+1;at<steps.length&&linksBackwards(steps,at);at++) if(admits(at)) return at;
  return null;
}

export function chainPredecessorIndex(steps:readonly ChainStep[],index:number,admits:ChainAdmits):number|null{
  let at=index;
  while(linksBackwards(steps,at)){ at--; if(admits(at)) return at; }
  return null;
}

export function chainCameraIndex(steps:readonly ChainStep[],index:number,admits:ChainAdmits):number{
  let at=index;
  for(let step=steps[at];step&&!Object.prototype.hasOwnProperty.call(step,'focus')&&!step.views;step=steps[at]){
    const before=chainPredecessorIndex(steps,at,admits);
    if(before===null) break;
    at=before;
  }
  return at;
}

export function chainLastMemberIndex(steps:readonly ChainStep[],index:number,admits:ChainAdmits):number{
  let last=index,next=chainSuccessorIndex(steps,index,admits);
  while(next!=null){ last=next; next=chainSuccessorIndex(steps,last,admits); }
  return last;
}

export function stepChainErrors(steps:readonly ChainStep[],prefix='seq.steps'):string[]{
  const errors:string[]=[];
  steps.forEach((step,index)=>{
    if(!step||typeof step!=='object'||!('continues' in step)) return;
    const at=prefix+'['+index+']';
    if(step.continues!==true){
      errors.push(at+'.continues must be true when present (a plain step simply omits it)');
      return;
    }
    if(index===0){
      errors.push(at+'.continues has no step to continue: the first step of the document is always a chain head');
      return;
    }
    if(stageIdOf(step)!==stageIdOf(steps[index-1])){
      errors.push(at+'.continues must follow a step of the same stage: a step chain cannot cross a stage boundary');
      return;
    }
    if(step.isStageThumbnail===true) errors.push(at+'.continues cannot be combined with isStageThumbnail: a chain shows one displayed step, so only its head may be the stage cover');
  });
  return errors;
}

export function stepChainAdmissionErrors(steps:readonly ChainStep[],admits:ChainAdmits):{index:number;key:string;headIndex:number;headKey:string}[]{
  const out:{index:number;key:string;headIndex:number;headKey:string}[]=[];
  steps.forEach((step,index)=>{
    if(!stepContinues(step)||!admits(index)) return;
    let at=index,covered=false;
    while(linksBackwards(steps,at)){ at--; if(admits(at)){ covered=true; break; } }
    if(covered) return;
    const head=chainHeadIndex(steps,index);
    out.push({index,key:String(step.key||''),headIndex:head,headKey:String(steps[head]?.key||'')});
  });
  return out;
}

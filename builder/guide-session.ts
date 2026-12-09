export interface GuideLoadOwnership {
  signal:AbortSignal;
  owns:()=>boolean;
}

interface GuideSessionOptions<Sequence> {
  identity:()=>unknown;
  sequence:()=>Sequence|null;
  load:(ownership:GuideLoadOwnership)=>Promise<unknown>;
  prepare:(sequence:Sequence)=>void;
  loaded:()=>void;
}

export function createBuilderGuideSession<Sequence>(options:GuideSessionOptions<Sequence>){
  let disposed=false;
  let prepared:{identity:unknown;sequence:Sequence}|null=null;
  let pending:{identity:unknown;promise:Promise<void>;prepareOnReady:boolean;cancel:(reason:Error)=>void}|null=null;

  function prepare():void {
    if(disposed) return;
    const identity=options.identity(),sequence=options.sequence();
    if(sequence===null||(prepared&&prepared.identity===identity&&prepared.sequence===sequence)) return;
    options.prepare(sequence);
    prepared={identity,sequence};
  }

  function load(interactive:boolean):Promise<void>{
    if(disposed) return Promise.reject(new Error('Assembly session disposed'));
    const identity=options.identity();
    if(pending&&pending.identity!==identity) pending.cancel(new Error('Assembly load superseded'));
    if(options.sequence()!==null){ if(interactive) prepare(); return Promise.resolve(); }
    if(pending&&pending.identity===identity){
      pending.prepareOnReady||=interactive;
      return pending.promise;
    }

    const controller=new AbortController();
    let current=true;
    const owns=()=>current&&!disposed&&options.identity()===identity;
    let cancel:(reason:Error)=>void=()=>{};
    let timer:ReturnType<typeof setTimeout>|undefined;
    const stopped=new Promise<never>((_resolve,reject)=>{
      cancel=reason=>{ current=false;clearTimeout(timer);controller.abort();reject(reason); };
      if(interactive) timer=setTimeout(()=>cancel(new Error('Loading assembly instructions timed out. Please try again.')),30000);
    });
    const request=Promise.race([
      Promise.resolve().then(()=>{
        if(!owns()) throw new Error('Assembly load superseded');
        return options.load({signal:controller.signal,owns});
      }),stopped,
    ]).then(()=>{
      if(!owns()) throw new Error('Assembly load superseded');
      if(pending?.promise===request&&pending.prepareOnReady){
        prepare();
        options.loaded();
      }
    }).finally(()=>{
      current=false;clearTimeout(timer);
      if(pending?.promise===request) pending=null;
    });
    pending={identity,promise:request,prepareOnReady:interactive,cancel};
    return request;
  }

  function dispose():void {
    if(disposed) return;
    disposed=true;
    pending?.cancel(new Error('Assembly session disposed'));
    pending=null;
    prepared=null;
  }

  return {loadInitial:()=>load(false),ensure:()=>load(true),prepare,dispose};
}

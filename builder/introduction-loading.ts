import { bundleLacksData, fetchData } from '../core/data-transport.js';
import { beginIntroductionLoad, setBuilderDocs } from '../core/state-builder-docs.js';
import { projectLease } from '../core/state-project.js';
import { introductionDocValid } from '../core/introduction.js';
import type { IntroductionDocument } from '../core/introduction.js';
import type { IntroductionSurface, IntroductionSurfaceOptions } from './introduction-surface.js';

type IntroductionModule = Pick<typeof import('./introduction-surface.js'), 'createIntroductionSurface'>;

export function createLazyIntroductionSurface(options:IntroductionSurfaceOptions,
  loadModule:()=>Promise<IntroductionModule>=()=>import('./introduction-surface.js')):
  IntroductionSurface & {load:()=>Promise<void>;ready:()=>boolean} {
  let surface:IntroductionSurface|null=null;
  let pending:Promise<void>|null=null;
  return {
    ready:()=>surface!==null,
    load:()=>{
      if(surface) return Promise.resolve();
      if(pending) return pending;
      const request=Promise.resolve().then(loadModule).then(module=>{
        surface=module.createIntroductionSurface(options);
      }).finally(()=>{if(pending===request) pending=null;});
      pending=request;
      return request;
    },
    enter:(document,start)=>surface?surface.enter(document,start):{errors:['Introduction is not ready']},
    exit:()=>surface?.exit(),
    tick:now=>surface?.tick(now)??false,
    active:()=>surface?.active()??false,
    page:()=>surface?.page()??0,
    goTo:index=>surface?.goTo(index),
    configuration:()=>surface?.configuration()??{},
    state:()=>surface?.state()??{page:0,code:''},
  };
}

export async function loadIntroductionDocument(base:string):Promise<IntroductionDocument|null>{
  const root=String(base||'').replace(/\/+$/,''), path=root+'/introduction.json';
  if(!root||bundleLacksData(path)) return null;
  try{
    const response=await fetchData(path);
    if(!response.ok) return null;
    const document:unknown=await response.json();
    return introductionDocValid(document)?document:null;
  }catch(_){return null;}
}

export async function loadProjectIntroduction(available:boolean, base:string):Promise<void>{
  const project=projectLease(), load=beginIntroductionLoad();
  const document=available?await loadIntroductionDocument(base):null;
  if(!project.current()||!load.current()) return;
  setBuilderDocs('INTRO', document);
}

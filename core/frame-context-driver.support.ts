// What both frame-context driver tests share: a context record, the host build it is drawn for, and a fetch of the
// traced sections whose responses the test holds or fails. Each test runs in its own process, so the frame scene's
// section cache starts empty.
import { readFileSync } from 'node:fs';
import { must } from './checked.js';

// Deliberately partial: the flag readers touch only `search` and `pathname`.
globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

export const record={id:'corner',kind:'frame-context',descriptor:'frame',initialState:'context',stepStates:{},context:{
  region:{at:'front-right',from:[-60,-60,-25],to:[60,60,25]},
  inputs:[{when:{type:['FL']},input:{family:'FL',tier:'4040',door:'overlap',brackets:'corner',panelThickness:3,gasket:0,spacing:'standard',coverage:'standard',build_z:250,top_hat_extra:0,rearShiftMm:4}}]}};

/** A profile file's bytes, by the name the frame scene asks for. */
export function profileResponse(url:string):Response{
  const name=must(String(url).match(/[^/?]+\.profile\.json/),'a profile file name')[0];
  const text=readFileSync(new URL('../tests/fixtures/frame/'+name,import.meta.url),'utf8');
  return {ok:true,status:200,json:async()=>JSON.parse(text) as unknown} as Response;
}

/** How many vertices a mesh has published. */
export const vertices=(geometry:{attributes:{position?:{count:number}}}):number=>geometry.attributes.position?.count??0;

/** Wait until the condition holds, through the loader's promise chain. */
export async function until(condition:()=>boolean,what:string,ms=5000):Promise<void>{
  const end=Date.now()+ms;
  while(!condition()){
    if(Date.now()>end) throw new Error('timed out waiting for '+what);
    await new Promise(resolve=>setTimeout(resolve,2));
  }
}

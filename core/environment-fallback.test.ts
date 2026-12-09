// The builder environment after the HDR light tent could not load (core/appearance.ts).
// The synthetic gradient is a load-time placeholder only. An exhausted load commits a neutral, even
// environment in its place, at once, and puts a notice on the page that blocks nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'', pathname:'/builder.html', href:'http://localhost/builder.html'}) as unknown as Location;

// Just enough of a page for the notice and the environment marker.
interface FakeElement { id:string;className:string;textContent:string;dataset:Record<string,string>;attributes:Record<string,string>;removed:boolean;
  setAttribute(name:string,value:string):void;remove():void }
const appended:FakeElement[]=[];
globalThis.document=({
  documentElement:{dataset:{}},
  body:{appendChild(el:FakeElement){ appended.push(el); return el; }},
  getElementById(id:string){ return appended.find(el=>el.id===id&&!el.removed)||null; },
  createElement(){
    const el:FakeElement={id:'',className:'',textContent:'',dataset:{},attributes:{},removed:false,
      setAttribute(name,value){ el.attributes[name]=value; },
      remove(){ el.removed=true; }};
    return el;
  }
}) as unknown as Document;

// Every HDR request fails, so the load retries once and is then exhausted.
let requests=0;
globalThis.fetch=(async()=>{ requests++; return new Response('missing',{status:404,statusText:'Not Found'}); });
const quiet={error:console.error,warn:console.warn};
const logged:string[]=[];
console.error=(...args:unknown[])=>{ logged.push(args.map(String).join(' ')); };
console.warn=()=>{};

const { ST }=await import('./state.js');
const { applyEnvironmentTint, ENVIRONMENT_FAILED_NOTICE, loadBuilderEnvironment, builderEnvironmentFailed }=await import('./appearance.js');
const { DEFAULT_LIGHT_SETTINGS, BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE, BUILDER_ENVIRONMENT_FALLBACK_PEAK }=await import('./environment.js');

let committed:Uint8Array|null=null;
ST.pmrem={fromEquirectangular(texture:{image:{data:Uint8Array}}){
  committed=texture.image.data.slice();
  return {texture:{}, dispose(){}};
}} as unknown as typeof ST.pmrem;
ST.scene={environment:null} as unknown as typeof ST.scene;
ST.L={...DEFAULT_LIGHT_SETTINGS} as unknown as typeof ST.L;

const distinctLuminance=(data:Uint8Array)=>{
  const values=new Set<number>();
  for(let i=0;i<data.length;i+=4) values.add(data[i]!*65536+data[i+1]!*256+data[i+2]!);
  return values.size;
};

test('an exhausted HDR load rests on a neutral environment and says so', async ()=>{
  try{
    applyEnvironmentTint(true);
    const placeholder=committed;
    assert.ok(placeholder&&distinctLuminance(placeholder)>1,'while loading, the placeholder is the gradient');
    assert.equal(builderEnvironmentFailed(),false);

    const loaded=await loadBuilderEnvironment('http://localhost/assets/environments/missing.hdr');
    assert.equal(loaded,false,'the load reports failure');
    assert.equal(requests,2,'one retry, then exhausted');
    assert.equal(builderEnvironmentFailed(),true);
    assert.equal(document.documentElement.dataset.environmentSource,'hdr-failed');
    assert.notEqual(committed,placeholder,'a new environment is committed at once, not left to the next light change');
    const neutral=committed!;
    assert.equal(distinctLuminance(neutral),1,'the resting environment is an even field, not the gradient');
    // The same mean as the placeholder, so the model keeps its exposure.
    assert.ok(BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE>0&&BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE<BUILDER_ENVIRONMENT_FALLBACK_PEAK);

    // A later light change re-tints the neutral field, never the placeholder.
    ST.L={...DEFAULT_LIGHT_SETTINGS, cameraTemperature:4200} as unknown as typeof ST.L;
    applyEnvironmentTint(true);
    assert.equal(distinctLuminance(committed!),1,'a re-tint after the failure stays neutral');

    const notice=appended.find(el=>el.id==='environmentNotice');
    assert.ok(notice,'the page carries a notice');
    assert.equal(notice.textContent,ENVIRONMENT_FAILED_NOTICE);
    assert.equal(notice.attributes.role,'status','announced, not modal');
    assert.equal(notice.dataset.mUiState,'warning');
    assert.match(notice.className,/\bm-ui-status\b/,'the shared status primitive');
    assert.ok(logged.some(line=>line.includes('HDR environment unavailable after retry')),'and the console keeps the detail');
  }finally{
    console.error=quiet.error;console.warn=quiet.warn;
  }
});

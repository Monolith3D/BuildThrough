// The builder environment after the HDR light tent could not load (core/appearance.ts).
// The synthetic gradient is a load-time placeholder only. An exhausted load commits a neutral, even
// environment in its place with the next picture, and puts a notice on the page that blocks nothing.
import { must } from './checked.ts';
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
const { applyEnvironment, ENVIRONMENT_FAILED_NOTICE, loadBuilderEnvironment }=await import('./appearance.js');
const { DEFAULT_LIGHT_SETTINGS, BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE, BUILDER_ENVIRONMENT_FALLBACK_PEAK }=await import('./environment.js');

let committed:Uint8Array|null=null;
ST.pmrem={fromEquirectangular(texture:{image:{data:Uint8Array}}){
  committed=texture.image.data.slice();
  return {texture:{}, dispose(){}};
}} as unknown as typeof ST.pmrem;
ST.needsRender=0;
ST.scene={environment:null} as unknown as typeof ST.scene;
ST.L={...DEFAULT_LIGHT_SETTINGS} as unknown as typeof ST.L;

const distinctLuminance=(data:Uint8Array)=>{
  const values=new Set<number>();
  for(let i=0;i<data.length;i+=4) values.add(must(data[i], 'an entry of data')*65536+must(data[i+1], 'an entry of data')*256+must(data[i+2], 'an entry of data'));
  return values.size;
};

test('an exhausted HDR load rests on a neutral environment and says so', async ()=>{
  try{
    applyEnvironment();
    const placeholder=committed;
    applyEnvironment();
    assert.equal(committed,placeholder,'a picture under the same light takes the environment that is there');
    assert.ok(placeholder&&distinctLuminance(placeholder)>1,'while loading, the placeholder is the gradient');

    const loaded=await loadBuilderEnvironment('http://localhost/assets/environments/missing.hdr');
    assert.equal(loaded,false,'the load reports failure');
    assert.equal(requests,2,'one retry, then exhausted');
    assert.equal(document.documentElement.dataset.environmentSource,'hdr-failed');
    applyEnvironment();
    assert.notEqual(committed,placeholder,'the next picture gets a new environment, without waiting for a light change');
    const neutral=must(committed, 'neutral');
    assert.equal(distinctLuminance(neutral),1,'the resting environment is an even field, not the gradient');
    // The same mean as the placeholder, so the model keeps its exposure.
    assert.ok(BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE>0&&BUILDER_ENVIRONMENT_NEUTRAL_LUMINANCE<BUILDER_ENVIRONMENT_FALLBACK_PEAK);

    // A later light change re-tints the neutral field, never the placeholder.
    assert.ok(ST.needsRender>0,'and that picture is asked for');
    ST.L={...DEFAULT_LIGHT_SETTINGS, cameraTemperature:4200} as unknown as typeof ST.L;
    applyEnvironment();
    assert.equal(distinctLuminance(must(committed, 'committed')),1,'a re-tint after the failure stays neutral');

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

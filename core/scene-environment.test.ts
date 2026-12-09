import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_LIGHT_SETTINGS, BUILDER_CAMERA_KELVIN_MAX, BUILDER_CAMERA_KELVIN_MIN, BUILDER_CAMERA_LIGHT_CEILING, BUILDER_ENVIRONMENT_FALLBACK_PEAK, BUILDER_ENVIRONMENT_HEIGHT, BUILDER_ENVIRONMENT_LIGHT_CEILING, BUILDER_ENVIRONMENT_SIGMA, BUILDER_ENVIRONMENT_TINT_HEX, BUILDER_ENVIRONMENT_URL, BUILDER_ENVIRONMENT_WIDTH, BUILDER_LOOK_PROFILE, BUILDER_LOOK_VERSION, buildBuilderEnvironment, environmentNeutralizationGain, environmentSourceWhite, environmentTintKey, environmentTintRGB, fallbackEnvironmentScale, floatToHalf, kelvinRGB, normalizeLightSettings, normalizedEnvironmentTint, builderEnvironmentLuminance, tintEnvironmentData } from './environment.js';
import { readFileSync } from 'node:fs';
import { at, must } from './checked.js';

const near=(actual: number, expected: number, epsilon: number, name: string)=>assert.ok(Math.abs(actual-expected)<=epsilon, `${name}: expected ${expected}, got ${actual}`);

test('builds the PMREM environment from a scene or a texture',()=>{
  let captured=null as {environment:unknown;sigma:unknown}|null, disposed=0;
  const target={texture:{name:'builder-environment'}};
  const pmrem={fromScene(environment: unknown, sigma: unknown){ captured={environment,sigma}; return target; }};
  const environment={dispose(){ disposed++; }};

  assert.equal(buildBuilderEnvironment(pmrem,environment), target, 'returns the generated environment target');
  assert.equal(must(captured,'the PMREM scene call').environment, environment, 'passes the builder environment to PMREM');
  assert.equal(must(captured,'the PMREM scene call').sigma, BUILDER_ENVIRONMENT_SIGMA, 'uses the environment blur radius');
  assert.equal(BUILDER_ENVIRONMENT_SIGMA, 0, 'does not add blur to the already smooth source');
  assert.equal(disposed, 1, 'disposes the temporary environment scene');

  let capturedTexture: unknown=null,textureDisposed=0;
  const texture={isTexture:true,dispose(){ textureDisposed++; }};
  const textureTarget={texture:{name:'smooth-builder-environment'}};
  const texturePmrem={fromEquirectangular(source: unknown){ capturedTexture=source; return textureTarget; }};
  assert.equal(buildBuilderEnvironment(texturePmrem,texture),textureTarget,'builds PMREM from the smooth builder texture');
  assert.equal(capturedTexture,texture,'passes the equirectangular texture to PMREM');
  assert.equal(textureDisposed,1,'disposes the temporary environment texture');
});

test('the loading fallback and the calibrated look constants',()=>{
  let min=Infinity,max=-Infinity,maxDelta=0;
  const samples: number[][]=[];
  for(let y=0;y<BUILDER_ENVIRONMENT_HEIGHT;y++){
    const row: number[]=[];
    for(let x=0;x<BUILDER_ENVIRONMENT_WIDTH;x++){
      const value=builderEnvironmentLuminance((x+0.5)/BUILDER_ENVIRONMENT_WIDTH,(y+0.5)/BUILDER_ENVIRONMENT_HEIGHT);
      row.push(value); min=Math.min(min,value); max=Math.max(max,value);
      if(x) maxDelta=Math.max(maxDelta,Math.abs(value-at(row,x-1)));
      if(y) maxDelta=Math.max(maxDelta,Math.abs(value-at(at(samples,y-1),x)));
    }
    maxDelta=Math.max(maxDelta,Math.abs(at(row,0)-at(row,row.length-1)));
    samples.push(row);
  }
  assert.ok(min>=0.35&&max<=0.72,'keeps the loading fallback inside a low-contrast luminance range');
  assert.ok(max-min>=0.15&&max-min<0.40,'retains broad form modeling without hard reflection cards');
  assert.ok(maxDelta<0.04,'keeps neighboring reflection samples continuous');
  assert.equal(BUILDER_ENVIRONMENT_WIDTH,512,'uses enough horizontal resolution for polished reflections');
  assert.equal(BUILDER_ENVIRONMENT_HEIGHT,256,'uses enough vertical resolution for polished reflections');
  assert.equal(BUILDER_ENVIRONMENT_URL,'assets/environments/studio_small_08_1k.hdr','uses the bundled neutral builder HDRI');
  assert.equal(BUILDER_LOOK_VERSION,10,'versions the extended camera-light profile');
  assert.equal(BUILDER_ENVIRONMENT_TINT_HEX,'#ffffff','without a page the environment colour carries no hue');
  assert.equal(BUILDER_LOOK_PROFILE.environment,1,'uses a calibrated environment strength');
  assert.equal(BUILDER_LOOK_PROFILE.exposure,1,'keeps camera exposure at unity');
  assert.equal(BUILDER_LOOK_PROFILE.rig,0.35,'keeps the direct rig subordinate to the light tent');
  assert.equal(BUILDER_ENVIRONMENT_LIGHT_CEILING,5,'keeps the environment control in its calibrated range');
  assert.equal(BUILDER_CAMERA_LIGHT_CEILING,10,'gives the camera light a wider intensity range');
  assert.equal(BUILDER_CAMERA_KELVIN_MIN,1800,'allows genuinely warm camera light');
  assert.equal(BUILDER_CAMERA_KELVIN_MAX,9000,'retains the existing cool camera-light limit');
});

test('tinting preserves energy and HDR data',()=>{
  const tint=normalizedEnvironmentTint([1,0.5,0.25]);
  near(0.2126*at(tint,0)+0.7152*at(tint,1)+0.0722*at(tint,2),1,1e-6,'normalizes warmth without changing scene energy');
  const tinted=tintEnvironmentData(new Float32Array([1,1,1,1,8,4,2,0.5]),[1,0.5,0.25]);
  near(0.2126*at(tinted,0)+0.7152*at(tinted,1)+0.0722*at(tinted,2),1,1e-6,'preserves neutral HDR luminance while tinting');
  assert.ok(at(tinted,4)>8,'does not clamp high-dynamic-range reflection values');
  assert.equal(tinted[7],0.5,'preserves HDR alpha data');

  const matched=environmentTintRGB(DEFAULT_LIGHT_SETTINGS);
  near(0.2126*at(matched,0)+0.7152*at(matched,1)+0.0722*at(matched,2),1,1e-6,'keeps background tint energy neutral');
});

test('the scene is lit in the page\'s hue: a tinted pack\'s lavender, and plain in the Builder\'s grey',async ()=>{
  const lit=async (glow: string)=>{
    globalThis.document=({documentElement:{}}) as Document;
    globalThis.getComputedStyle=(()=>({getPropertyValue:(name: string)=>name==='--glow-rgb' ? glow : ''})) as unknown as typeof getComputedStyle;
    try{ return await import(new URL('./environment.js?glow='+glow,import.meta.url).href) as typeof import('./environment.js'); }
    finally{ Reflect.deleteProperty(globalThis,'document'); Reflect.deleteProperty(globalThis,'getComputedStyle'); }
  };
  const tinted=await lit('172,120,252'), grey=await lit('147,147,147');
  assert.equal(tinted.BUILDER_ENVIRONMENT_TINT_HEX,'#ac78fc','a tinted pack starts the environment colour at its glow');
  assert.deepEqual([tinted.DEFAULT_LIGHT_SETTINGS.ambientR,tinted.DEFAULT_LIGHT_SETTINGS.ambientG,tinted.DEFAULT_LIGHT_SETTINGS.ambientB],
    [0.41254261348390375,0.18782077230067787,0.9734452903984125],'exactly the light the released looks store');
  const lavender=tinted.environmentTintRGB(tinted.DEFAULT_LIGHT_SETTINGS);
  assert.ok(at(lavender,2)>at(lavender,1)&&at(lavender,0)>at(lavender,1),'matches the showroom lavender hue');
  grey.environmentTintRGB({...grey.DEFAULT_LIGHT_SETTINGS,cameraTemperature:6600}).forEach((value,index)=>near(value,1,1e-9,'a grey glow leaves the light plain, channel '+index));
});

test('environment white point follows the camera colour temperature',()=>{
  // --- environment white point follows the camera colour temperature -------------------------------------
  // The rig lights take kelvinRGB(cameraTemperature) straight onto light.color. The environment tint
  // multiplies the SAME function in, so 'tied to the camera white point' is exact rather than approximate.
  const utilSource=readFileSync(new URL('./util.ts', import.meta.url),'utf-8');
  assert.ok(/export \{ kelvinRGB \} from '\.\/environment\.js';/.test(utilSource),'util re-exports the one kelvinRGB so the rig and the environment cannot drift');
  assert.ok(!/^export function kelvinRGB/m.test(utilSource),'util keeps no second copy of the colour-temperature curve');

  // An already-neutral source needs no correction and a zero-amount tint at the neutral-ish 6600 K stays neutral.
  const flat=new Float32Array(4*4*4).fill(1);
  for(let i=3;i<flat.length;i+=4) flat[i]=1;
  environmentSourceWhite({data:flat,width:4,height:4}).forEach((value,index)=>near(value,1,1e-6,'a neutral source measures a neutral white channel '+index));
  environmentNeutralizationGain({data:flat,width:4,height:4}).forEach((value,index)=>near(value,1,1e-6,'a neutral source needs no gain channel '+index));

  // A source with a known cast measures that cast back and the gain cancels it exactly.
  const cast=new Float32Array(4*4*4);
  for(let i=0;i<cast.length;i+=4){ cast[i]=0.8; cast[i+1]=1.0; cast[i+2]=1.4; cast[i+3]=1; }
  const castWhite=environmentSourceWhite({data:cast,width:4,height:4});
  near(0.2126*at(castWhite,0)+0.7152*at(castWhite,1)+0.0722*at(castWhite,2),1,1e-9,'the measured white is normalized to unit luminance');
  near(at(castWhite,2)/at(castWhite,0),1.4/0.8,1e-6,'measures the source cast as a chromaticity ratio');
  const castGain=environmentNeutralizationGain({data:cast,width:4,height:4});
  const cancelled=[0,1,2].map(index=>at(castGain,index)*at(castWhite,index));
  near(at(cancelled,0),at(cancelled,1),1e-6,'the gain cancels the cast (r=g)');
  near(at(cancelled,1),at(cancelled,2),1e-6,'the gain cancels the cast (g=b)');
  // Luminance-preserving, not max-normalized: the gain is a pure chromaticity correction with no energy change.
  near(0.2126*at(castGain,0)+0.7152*at(castGain,1)+0.0722*at(castGain,2),1,1e-9,'the neutralization gain preserves luminance');

  // Half-float sources decode, and bright texels carry more of the white than dark ones (luminance weighting).
  const half=new Uint16Array(2*1*4);
  [1,1,1,1].forEach((value,index)=>{ half[index]=floatToHalf(value); });
  [[0,0,20,1]].forEach(px=>px.forEach((value,index)=>{ half[4+index]=floatToHalf(value); }));
  const halfWhite=environmentSourceWhite({data:half,width:2,height:1});
  assert.ok(at(halfWhite,2)>at(halfWhite,0)*3,'a bright blue lamp dominates the grey-world white of a half-float source');

  // Solid-angle weighting: an equirect map over-samples the poles, so a pole row must not outvote the equator.
  const poles=new Float32Array(1*3*4);
  [[4,0,0,1],[0,0,0,1],[4,0,0,1]].forEach((px,row)=>px.forEach((value,index)=>{ poles[row*4+index]=value; }));
  assert.ok(at(environmentSourceWhite({data:poles,width:1,height:3}),0)>0,'pole rows still contribute');
  const equator=new Float32Array(1*3*4);
  [[0,0,0,1],[0,0,4,1],[0,0,0,1]].forEach((px,row)=>px.forEach((value,index)=>{ equator[row*4+index]=value; }));
  assert.ok(at(environmentSourceWhite({data:equator,width:1,height:3}),2)>1,'the equator row carries the white point');

  // The tint IS the neutralization x kelvinRGB x the ambient mix, normalized.
  const gain=[1.1,1.0,0.9];
  const expected=normalizedEnvironmentTint([0,1,2].map(index=>{
    const ambient=at([DEFAULT_LIGHT_SETTINGS.ambientR,DEFAULT_LIGHT_SETTINGS.ambientG,DEFAULT_LIGHT_SETTINGS.ambientB],index);
    return at(gain,index)*at(kelvinRGB(3500),index)*(1+(ambient-1)*DEFAULT_LIGHT_SETTINGS.ambientTint);
  }));
  environmentTintRGB({...DEFAULT_LIGHT_SETTINGS,cameraTemperature:3500},gain)
    .forEach((value,index)=>near(value,at(expected,index),1e-9,'tint is neutralization x kelvin x ambient mix, channel '+index));

  // THE POINT: with the cast cancelled and the ambient mix off, the tinted environment's own white lands on
  // exactly the rig's colour - the environment white point IS kelvinRGB(cameraTemperature).
  function tintedEnvironmentWhite(kelvin: number){
    const tint=environmentTintRGB({...DEFAULT_LIGHT_SETTINGS,ambientTint:0,cameraTemperature:kelvin},castGain);
    return normalizedEnvironmentTint([0,1,2].map(index=>at(tint,index)*at(castWhite,index)));
  }
  const environmentWhite3500=tintedEnvironmentWhite(3500), environmentWhite6500=tintedEnvironmentWhite(6500);
  normalizedEnvironmentTint(kelvinRGB(3500)).forEach((value,index)=>near(at(environmentWhite3500,index),value,1e-6,'the neutralized environment lands on the rig white at 3500 K, channel '+index));
  normalizedEnvironmentTint(kelvinRGB(6500)).forEach((value,index)=>near(at(environmentWhite6500,index),value,1e-6,'the neutralized environment lands on the rig white at 6500 K, channel '+index));
  assert.ok(at(environmentWhite3500,0)/at(environmentWhite3500,2)>at(environmentWhite6500,0)/at(environmentWhite6500,2),'a warmer camera makes the environment warmer');

  // The tint key re-tints on a temperature move (it did not before) and on the neutralization arriving.
  const base=normalizeLightSettings({...DEFAULT_LIGHT_SETTINGS});
  assert.ok(environmentTintKey(base)!==environmentTintKey(normalizeLightSettings({...DEFAULT_LIGHT_SETTINGS,cameraTemperature:3500})),'camera temperature is part of the environment tint key');
  assert.ok(environmentTintKey(base)!==environmentTintKey(base,gain),'the neutralization gain is part of the environment tint key');
  assert.equal(environmentTintKey(base),environmentTintKey(base,[1,1,1]),'no neutralization keys the same as an identity gain');
  assert.equal(environmentTintKey(base),environmentTintKey(base,[0,1,1]),'a degenerate gain falls back to identity');
});

test('the loading fallback scales rather than clips',()=>{
  // Loading fallback: the gradient is neutral, so it takes the temperature straight - but it is written to an
  // 8-bit texture, so a very warm tint must scale rather than clip a channel and shift the placeholder's hue.
  assert.equal(fallbackEnvironmentScale([1,1,1]),1,'a neutral tint needs no fallback scaling');
  assert.equal(BUILDER_ENVIRONMENT_FALLBACK_PEAK,0.70,'matches the builderEnvironmentLuminance ceiling');
  const warmest=environmentTintRGB({...DEFAULT_LIGHT_SETTINGS,cameraTemperature:BUILDER_CAMERA_KELVIN_MIN});
  assert.ok(Math.max(...warmest)*BUILDER_ENVIRONMENT_FALLBACK_PEAK>1,'the warmest tint would clip the 8-bit fallback');
  const warmestScale=fallbackEnvironmentScale(warmest);
  near(Math.max(...warmest)*BUILDER_ENVIRONMENT_FALLBACK_PEAK*warmestScale,1,1e-9,'scales the warmest fallback exactly to the 8-bit ceiling');
  assert.ok(warmestScale<1&&warmestScale>0.5,'scales rather than blanks the placeholder');
  [0,1,2].forEach(index=>near(at(warmest,index)*warmestScale/(at(warmest,0)*warmestScale),at(warmest,index)/at(warmest,0),1e-9,'fallback scaling is uniform so the hue is unchanged, channel '+index));
  assert.equal(fallbackEnvironmentScale(environmentTintRGB({...DEFAULT_LIGHT_SETTINGS,cameraTemperature:6000})),1,'the default look needs no fallback scaling');
  assert.equal(fallbackEnvironmentScale(null),1,'a missing tint scales by one');

  const neutral=environmentTintRGB({...DEFAULT_LIGHT_SETTINGS,ambientTint:0,cameraTemperature:6600});
  neutral.forEach((value,index)=>near(value,1,1e-6,'zero tint at a neutral camera temperature stays neutral channel '+index));
});

test('legacy and out-of-range light settings normalize',()=>{
  const legacy=normalizeLightSettings({warmth:55});
  assert.equal(legacy.cameraTemperature,6300,'migrates legacy warmth to an exact Kelvin value');
  assert.equal(legacy.cameraStrength,DEFAULT_LIGHT_SETTINGS.cameraStrength,'adds the calibrated camera strength');
  assert.equal(legacy.ambientR,DEFAULT_LIGHT_SETTINGS.ambientR,'adds the showroom red tint default');
  assert.equal(legacy.ambientG,DEFAULT_LIGHT_SETTINGS.ambientG,'adds the showroom green tint default');
  assert.equal(legacy.ambientB,DEFAULT_LIGHT_SETTINGS.ambientB,'adds the showroom blue tint default');
  assert.equal(legacy.ambientTint,DEFAULT_LIGHT_SETTINGS.ambientTint,'adds the calibrated tint amount');
  assert.ok(!('warmth' in legacy),'removes the ambiguous legacy field');

  const split=normalizeLightSettings({ambientR:-1,ambientG:0.4,ambientB:4,ambientTint:2,keyWarmth:20,fillWarmth:70,rimWarmth:140,harsh:14});
  assert.equal(split.cameraTemperature,4200,'collapses legacy split temperatures to the former key temperature');
  assert.equal(split.cameraStrength,10,'clamps legacy camera strength to the expanded ceiling');
  assert.equal(split.ambientR,0,'clamps environment red');
  assert.equal(split.ambientG,0.4,'keeps environment green independent');
  assert.equal(split.ambientB,1,'clamps environment blue');
  assert.equal(split.ambientTint,1,'clamps environment tint amount');
  assert.ok(!('keyWarmth' in split)&&!('fillWarmth' in split)&&!('rimWarmth' in split)&&!('harsh' in split),'removes legacy camera-light fields');

  const extended=normalizeLightSettings({cameraTemperature:900,cameraStrength:-2});
  assert.equal(extended.cameraTemperature,1800,'clamps camera temperature to the warmer floor');
  assert.equal(extended.cameraStrength,0,'clamps camera strength at zero');
});

test('floor bounce',()=>{
  // Floor bounce (added after tester reports of low contrast): an absolute fourth rig light from below the
  // subject. Absent means 0 so every look written before it renders byte-identical; it clamps like the camera rig.
  assert.equal(normalizeLightSettings({}).bounce,0,'bounce defaults to off');
  assert.equal(normalizeLightSettings({bounce:4}).bounce,4,'bounce keeps an in-range value');
  assert.equal(normalizeLightSettings({bounce:-1}).bounce,0,'bounce clamps at zero');
  assert.equal(normalizeLightSettings({bounce:99}).bounce,BUILDER_CAMERA_LIGHT_CEILING,'bounce clamps at the camera-light ceiling');
  assert.equal(normalizeLightSettings({bounce:'x'} as unknown as Parameters<typeof normalizeLightSettings>[0]).bounce,0,'a non-numeric bounce is off');
});

// Where one mesh of a part sits in another mesh's frame (core/step-assembly/register.ts): the STEP
// download measures it for each rail fastener, because the Builder draws those from the Printer's
// hardware and the STEP carries a file's part, and the two are not in the same frame.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { at } from './checked.ts';
const {registerRigid,samplePoints}=await import('./step-assembly/assembler.ts');

// An asymmetric part: a T-nut-like block with a boss on one side and a hole off-centre.
const part: number[]=[];
for(let x=-3.85;x<=3.85;x+=0.55) for(let z=-12;z<=0.5;z+=0.5){ part.push(x,0,z,x,-4.3,z); }
for(let y=-4.3;y<=0;y+=0.43) for(let z=-12;z<=0.5;z+=0.5){ part.push(-3.85,y,z,3.85,y,z); }
for(let a=0;a<Math.PI*2;a+=0.2) part.push(1.5*Math.cos(a),-4.3,-6+1.5*Math.sin(a),1.5*Math.cos(a),-2,-6+1.5*Math.sin(a));
for(let x=-1;x<=1;x+=0.25) part.push(x,-5.5,-2,x,-5.5,-1);   // the boss, so no turn fits but the right one
const cloud=Float64Array.from(part);
// Sixteen row-major values, so every fixed index below is a number.
type Matrix=readonly [number,number,number,number, number,number,number,number, number,number,number,number, number,number,number,number];
const move=(points:Float64Array,m:Matrix)=>{
  const out=new Float64Array(points.length);
  for(let i=0;i<points.length;i+=3){ const [x,y,z]=[at(points,i),at(points,i+1),at(points,i+2)];
    out[i]=m[0]*x+m[1]*y+m[2]*z+m[3];out[i+1]=m[4]*x+m[5]*y+m[6]*z+m[7];out[i+2]=m[8]*x+m[9]*y+m[10]*z+m[11]; }
  return out;
};
// A frame like the Y-rail T-nut's: a quarter turn about its length and an offset.
const truth: Matrix=[0,-1,0,1.45, 1,0,0,-2.515, 0,0,1,-0.5, 0,0,0,1];

test('a part registers onto itself in another frame', () => {
  const found=registerRigid(cloud,move(cloud,truth));
  assert.ok(found,'a part registers onto itself in another frame');
  assert.ok(found.deviationMm<1e-6,'exactly');
  assert.ok(found.matrix.every((v,i)=>Math.abs(v-at(truth,i))<1e-6),'and the frame is the one it was moved by: '+found.matrix.map(v=>v.toFixed(3)).join(' '));
});

// Quantization noise, as a quantized GLB carries it, still finds the same frame.
test('quantization noise still finds the same frame', () => {
  const noisy=move(cloud,truth).map((v,i)=>v+((i*7919)%13-6)*0.01);
  const settled=registerRigid(cloud,noisy);
  assert.ok(settled&&settled.matrix.every((v,i)=>Math.abs(v-at(truth,i))<0.05),'through mesh quantization');
});

// A roll-in nut is nearly the same upside down, and two tessellations of one part differ most at a single
// point: the turn is chosen by how close the points lie on average, never by the worst one.
test('a nearly symmetric nut is turned by its average fit, not by its worst point', () => {
  const range=(a:number,b:number,s:number)=>Array.from({length:Math.floor((b-a)/s+1e-9)+1},(_,i)=>a+i*s);
  const nut: number[]=[];
  for(const y of range(-3.85,3.85,0.55)) for(const z of range(-6.25,6.25,0.5)) nut.push(0,y,z,4.3,y,z);
  for(const x of range(0,4.3,0.43)) for(const z of range(-6.25,6.25,0.5)) nut.push(x,-3.85,z,x,3.85,z);
  for(const y of range(0,3.85,0.55)) for(const z of range(-6.25,6.25,0.5)) nut.push(4.75,y,z);   // a low lip on one half of its top
  const points=Float64Array.from(nut);
  // The other mesh: the same nut in the Printer's frame, and one point 0.7 mm off it, as a curved face's chord lies.
  const other=Float64Array.from([...move(points,truth),...move(Float64Array.from([5,-2.2,0.25]),truth)]);
  const found=registerRigid(points,other);
  assert.ok(found,'the nut registers');
  assert.ok(found.matrix.every((v,i)=>Math.abs(v-at(truth,i))<1e-6),'the right way up: '+found.matrix.map(v=>v.toFixed(3)).join(' '));
  assert.ok(found.meanMm<0.01&&Math.abs(found.deviationMm-0.7)<1e-6,'its average fit is exact, its worst point the stray one');
});

// A different part does not fit, and is refused rather than guessed.
test('a different part is refused rather than guessed', () => {
  const other=Float64Array.from(part.map((v,i)=>i%3===2?v*2:v));
  assert.equal(registerRigid(cloud,other),null,'a mesh of another part is refused');
  assert.equal(registerRigid(new Float64Array(0),cloud),null,'an empty mesh is refused');
});

// A dense mesh is sampled, evenly, whole points only.
test('a dense mesh is sampled to whole points', () => {
  const dense=new Float32Array(3*5000).map((_,i)=>i);
  const sampled=samplePoints(dense,800);
  assert.ok(sampled.length%3===0&&sampled.length/3<=800&&sampled[0]===0&&at(sampled,3)%3===0,'sampled to whole points');
});

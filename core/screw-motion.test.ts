import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const { SCREW_TURN_MS, screwRunMs, screwTimeSplit }=await import('./motion-progress.js');
const { rightHandScrewMotion }=await import('./playback-runtime.js');
const { at }=await import('./checked.js');

const EPS=1e-9;
const near=(actual: number,expected: number,message: string)=>assert.ok(Math.abs(actual-expected)<EPS,`${message}: expected ${expected}, got ${actual}`);
const motion=(ptime: number,travel: [number,number,number],thread?: { pitchMm: number; travelMm: number })=>{
  const dist=Math.hypot(...travel);
  return rightHandScrewMotion(ptime,travel[0],travel[1],travel[2],dist,undefined,thread);
};

test('the right-hand axis follows authored installation travel', () => {
  for(const travel of [[0,0,20],[0,-20,0],[12,16,0]] satisfies [number,number,number][]){
    const lo=motion(0.7,travel), hi=motion(0.8,travel);
    const dist=Math.hypot(...travel), unit=travel.map(value=>value/dist);
    near(lo.axisX,at(unit,0),'right-hand axis X follows authored installation travel');
    near(lo.axisY,at(unit,1),'right-hand axis Y follows authored installation travel');
    near(lo.axisZ,at(unit,2),'right-hand axis Z follows authored installation travel');
    assert.ok(hi.progress>lo.progress,'forward installation advances axially');
    assert.ok(hi.angle>lo.angle,'forward installation advances the right-hand angle');
    assert.ok((hi.progress-lo.progress)*(hi.angle-lo.angle)>0,'forward angular and axial displacement have the same sign');
    assert.ok((lo.progress-hi.progress)*(lo.angle-hi.angle)>0,'reverse playback unwinds counterclockwise while backing out');
  }
});

test('opposite-side installation flips the rotation axis', () => {
  const reversed=motion(0.8,[0,0,-20]);
  near(reversed.axisZ,-1,'opposite-side installation flips the rotation axis with the travel direction');
  assert.ok(reversed.angle>0,'opposite-side installation retains the same right-hand rule instead of a per-axis sign table');
});

// For a +Z installation the observer is on the start/head side looking +Z.
// With screen-up +Y, that view's screen-right vector is -X. A positive
// right-hand delta moves screen-right downward: clockwise. Reversing the same
// delta moves it upward: counterclockwise.
test('installation reads clockwise from the screw-head side', () => {
  const before=motion(0.7,[0,0,20]),after=motion(0.701,[0,0,20]),delta=after.angle-before.angle;
  assert.ok(delta>0&&delta<Math.PI/2,'adjacent forward samples expose a small positive right-hand delta');
  const forwardScreenY=-Math.sin(delta), reverseScreenY=-Math.sin(-delta);
  assert.ok(forwardScreenY<0,'installation reads clockwise from the screw-head side');
  assert.ok(reverseScreenY>0,'back-out reads counterclockwise from the screw-head side');
});

test('a screw without a known thread turns once over its last 5 mm in its own 500 ms', () => {
  const landed=motion(1,[0,0,20]);
  near(landed.angle,2*Math.PI,'a landed screw ends on an exact whole turn with no orientation residue');
  assert.equal(motion(screwTimeSplit(20)??1,[0,0,20]).angle<EPS,true,'nothing turns before the last 5 mm');
  assert.equal(SCREW_TURN_MS/(1-(screwTimeSplit(200)??0)),500,'the longest approach still fits the 500 ms step');
});

test('a known thread turns at its own pitch from where the threads meet to the seat', () => {
  const thread={ pitchMm: 0.8, travelMm: 10 }, dist=30, travel: [number,number,number]=[0,0,dist], turns=13;
  near(motion(1,travel,thread).angle,turns*2*Math.PI,'10 mm of 0.8 pitch lands on 13 whole turns');
  const meets=screwTimeSplit(dist,thread)??0;
  near(motion(meets,travel,thread).angle,0,'the approach does not turn');
  near((1-motion(meets,travel,thread).progress)*dist,turns*0.8,'turning starts less than one pitch before the threads meet');
  for(const pt of [meets+0.1,0.5,0.9]){
    const m=motion(pt,travel,thread);
    near((m.angle/(2*Math.PI)+(1-m.progress)*dist/0.8),turns,'one turn moves the screw by one pitch');
  }
});

test('a turning part stays below the 30 degree per-frame alias limit at 60 fps', () => {
  for(const pitchMm of [0.4,0.5,0.8,1]) for(const travelMm of [0.3,3,10,28]) for(const dist of [2,12,30,80]){
    const thread={ pitchMm, travelMm }, run=screwRunMs(500,dist,thread);
    let most=0;
    for(let t=0;t<run;t+=1000/60) most=Math.max(most,motion((t+1000/60)/run,[0,0,dist],thread).angle-motion(t/run,[0,0,dist],thread).angle);
    assert.ok(most*180/Math.PI<=24+1e-6,`${travelMm} mm at ${pitchMm} from ${dist} mm turns ${most*180/Math.PI} degrees in a frame`);
  }
});

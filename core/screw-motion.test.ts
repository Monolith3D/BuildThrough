import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=({search:'',pathname:'/builder.html'}) as unknown as Location;

const { SCREW_MIN_PHASE, SCREW_TURNS }=await import('./constants.js');
const { rightHandScrewMotion }=await import('./playback-runtime.js');
const { at }=await import('./checked.js');

const EPS=1e-9;
const near=(actual: number,expected: number,message: string)=>assert.ok(Math.abs(actual-expected)<EPS,`${message}: expected ${expected}, got ${actual}`);
const motion=(ptime: number,travel: [number,number,number])=>{
  const dist=Math.hypot(...travel);
  return rightHandScrewMotion(ptime,travel[0],travel[1],travel[2],dist);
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

test('a landed screw ends on an exact whole turn', () => {
  const landed=motion(1,[0,0,20]);
  near(landed.angle,SCREW_TURNS*2*Math.PI,'a landed screw ends on an exact whole turn with no orientation residue');
  assert.equal(SCREW_TURNS,1,'one visible turn avoids six-fold socket-head temporal aliasing');
  assert.ok(SCREW_MIN_PHASE>=0.5,'the threaded phase owns at least half of the authored duration');
  const maxDegreesPerFrame=(SCREW_TURNS*360)/(500*SCREW_MIN_PHASE/1000)/60;
  assert.ok(maxDegreesPerFrame<30,'a 500 ms screw step stays below the 30 degree per-frame alias limit at 60 fps');
});

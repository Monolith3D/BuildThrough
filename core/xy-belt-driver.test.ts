// XY smart belt plane shift rule: the 4 mm gap between upper and lower planes is the constant.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.window=(globalThis) as unknown as Window & typeof globalThis;
globalThis.location=({search:'',pathname:'/builder.html',origin:'http://localhost'}) as unknown as Location;

const {beltPlaneShiftMm}=await import('./belt-driver/xy_belt_model.js');

test('the 4 mm gap is the constant, not the centre line',async()=>{
  // ── THE 4 MM GAP IS THE CONSTANT, NOT THE CENTRE LINE ──
  // Measured in the Builder: the static CAD belts span 2..11 mm (9 mm) and 2..8 mm (6 mm) either side
  // of the middle of the stack, while the 6 mm ribbon was drawn about the 9 mm centre at 3.5..9.5.
  // These frames are the live ones: a lower root at y -6.5 whose Z is world +Y, an upper root at +6.5
  // whose Z is world -Y, and AWD turning each 180 degrees about its own Y on top of that.
  const {Matrix4}=await import('three');
  const lowerBase=new Matrix4().makeTranslation(0,-6.5,-15).multiply(new Matrix4().makeRotationX(-Math.PI/2));
  const upperBase=new Matrix4().makeTranslation(0,6.5,-15).multiply(new Matrix4().makeRotationX(Math.PI/2));
  const awd=(base:import('three').Matrix4)=>base.clone().multiply(new Matrix4().makeRotationY(Math.PI));
  // world centre along the stack = root origin + shift along the root's own Z
  const centreY=(placement:import('three').Matrix4,shift:number)=>{ const e=placement.elements; return e[13]+shift*e[9]; };
  const edges=(placement:import('three').Matrix4,shift:number,width:number)=>{ const c=centreY(placement,shift); return [c-width/2,c+width/2].map(v=>+v.toFixed(6)).sort((a,b)=>a-b); };
  for(const [label,base,placement] of [
    ['2WD lower',lowerBase,lowerBase],['2WD upper',upperBase,upperBase],
    ['AWD lower',lowerBase,awd(lowerBase)],['AWD upper',upperBase,awd(upperBase)]
  ] satisfies [string,import('three').Matrix4,import('three').Matrix4][]){
    assert.equal(beltPlaneShiftMm(base,placement,9,9,6.5),0,label+': a 9 mm belt stays on the plane it was measured on');
    const nine=edges(placement,0,9), six=edges(placement,beltPlaneShiftMm(base,placement,9,6,6.5),6);
    const inner=(values:number[])=>Math.min(...values.map(Math.abs));
    assert.equal(inner(nine),2,label+': the 9 mm belt starts 2 mm off the middle - the 4 mm gap');
    assert.equal(inner(six),2,label+': the 6 mm belt keeps that inner edge, so the gap is still 4 mm');
    assert.equal(Math.max(...six.map(Math.abs)),8,label+': and ends 8 mm off the middle, where the CAD 6 mm belt ends');
  }
  assert.throws(()=>beltPlaneShiftMm(new Matrix4(),new Matrix4(),9,6,6.5),/not the measured 6.5 mm/,
    'a belt placed on the middle cannot say which way the middle is, and says so instead of guessing');
});

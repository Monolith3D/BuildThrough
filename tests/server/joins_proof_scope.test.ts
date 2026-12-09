import assert from 'node:assert/strict';
import{test}from'node:test';
import{testing,withProofScope}from'../../server/joins/geometry.ts';
import type{Operation}from'../../server/joins/operations.ts';
const op:Operation={key:'one',join:'fit',instance:'unit#0',input:0,order:0,sub:0,kind:'place',movers:['part'],hinge:null,frame:[0,0,0],start:{offset:[0,0,10],angle:0},end:{offset:[0,0,0],angle:0},phases:[{kind:'line',from:{offset:[0,0,10],angle:0},to:{offset:[0,0,0],angle:0},permits:{seat:true,thread:false,deflection:false},label:'into the seat',weight:1}],screw:false,stack:null,unit:null,returns:false,present:[],displaced:[]};
test('fresh proof scopes release family-local memo ownership while keeping identical sweep meaning',()=>withProofScope(()=>{
  const outer=testing.piecesOf(op)[0];assert.ok(outer);
  for(let i=0;i<200;i++)withProofScope(()=>{
    const local=testing.piecesOf(op)[0];assert.ok(local);assert.notEqual(local,outer);
    assert.deepEqual(local,outer);assert.equal(testing.piecesOf(op)[0],local,'one local read still reuses its pieces');
  },{fresh:true});
  assert.equal(testing.piecesOf(op)[0],outer,'nested work never discards the parent read');
}));
test('concurrent proof tasks own independent memo scopes across awaits',async()=>withProofScope(async()=>{
  const outer=testing.piecesOf(op)[0],seen=new Set<unknown>();
  await Promise.all(Array.from({length:4},()=>withProofScope(async()=>{
    const local=testing.piecesOf(op)[0];assert.notEqual(local,outer);seen.add(local);
    await Promise.resolve();assert.equal(testing.piecesOf(op)[0],local);
  },{fresh:true})));
  assert.equal(seen.size,4);assert.equal(testing.piecesOf(op)[0],outer);
}));

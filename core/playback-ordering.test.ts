import { test } from 'node:test';
import assert from 'node:assert/strict';
import { occurrenceSlotIndex, playbackSpatialOrder, playbackParticipantSlots, playbackParticipantLeaders, functionalParticipantRepresentative } from './playback-ordering.js';

type OrderingUnit=import('./playback-ordering.js').OrderingUnit;
const box=(x: number,size=2): NonNullable<OrderingUnit['b0']>=>[[x-size/2,-1,-1],[x+size/2,1,1]];
const unit=(id: string,start: number,end: number,size=2): OrderingUnit=>({id,b0:box(start,size),b1:box(end,size)});
test('shared occurrence identity and spatial ordering contracts', () => {
  assert.deepEqual(playbackSpatialOrder([unit('z',10,0),unit('a',0,10)]),['z','a'],
    'opposing equal travel uses the first strongest direction, not alphabetic order');
  assert.deepEqual(playbackSpatialOrder([unit('z',0,10),unit('a',0,10.00005)]),['a','z'],
    'depth differences below the playback tolerance use the stable name tie break');
  assert.deepEqual(playbackSpatialOrder([unit('a',0,10),unit('z',0,10.00015)]),['z','a']);
  assert.deepEqual(playbackSpatialOrder([unit('a',0,0),unit('z',10,10)]),['a','z']);
  assert.deepEqual(playbackSpatialOrder([unit('a',0,10),unit('z',10,20)],true),['z','a']);
  assert.deepEqual(playbackSpatialOrder([{id:'z',b0:null,b1:null},unit('a',0,10)]),['a','z']);
  const parts={a:{geomId:'same',c:[0.0000005,0,0]},b:{geomId:'same',c:[0.000001,0,0]},c:{geomId:'other',c:[0.000001,0,0]},empty:{}};
  const slots=occurrenceSlotIndex(Object.entries(parts));
  assert.equal(slots.representatives.get('b'),'a','same rounding and geometry identity define alternatives');
  assert.equal(slots.representatives.get('c'),'c');
});

test('shared functional participant and linked-group slot contracts', () => {
  const participants=[{id:'a',representative:'a',group:'first'},{id:'b',representative:'b',group:'second'},
    {id:'c',representative:'c',group:'second'},{id:'alternate',representative:'a',group:'first'},
    {id:'unbound',representative:'unbound'}];
  assert.deepEqual(playbackParticipantLeaders(participants),['a','b','c','unbound']);
  const spatial=['c','b','a','unbound'];
  assert.deepEqual(Object.fromEntries(playbackParticipantSlots(participants,spatial,{groups:['first','second']}).slots),
    {a:0,alternate:0,c:1,b:1,unbound:2});
  assert.deepEqual(Object.fromEntries(playbackParticipantSlots(participants,spatial,{groups:['first','second'],participantOrder:['missing','b','b']}).slots),
    {b:0,c:0,a:1,alternate:1,unbound:2},'manual participant order takes its complete linked group along');
  assert.deepEqual(Object.fromEntries(playbackParticipantSlots(participants,spatial).slots),
    {c:0,b:1,a:2,alternate:2,unbound:3},'ordinary transforms preserve individual participant slots');
  assert.equal(functionalParticipantRepresentative('root','part',['leaf','subassembly','root']),'subassembly');
  assert.equal(functionalParticipantRepresentative('root','part',['root']),'part');
});

test('authored magazine order resolves row occurrences to their physical slot representatives',()=>{
  for(const [clamp,screw] of [['row_a_clamp','row_a_screw'],['row_b_clamp','row_b_screw']] as const) {
    const participants=[{id:clamp,representative:'row_b_clamp'},{id:screw,representative:'row_a_screw'}];
    const order=[clamp,screw];
    const plan=playbackParticipantSlots(participants,[screw,clamp],{participantOrder:order});
    assert.deepEqual(plan.order,['row_b_clamp','row_a_screw']);
    assert.equal(plan.slots.get(clamp),0);
    assert.equal(plan.slots.get(screw),1);
    assert.deepEqual(order,[clamp,screw],'planning preserves authored occurrence identities');
    const duplicate=playbackParticipantSlots(participants,[screw,clamp],{participantOrder:[clamp,'row_b_clamp','missing',screw]});
    assert.deepEqual(duplicate.order,['row_b_clamp','row_a_screw'],'aliases take only one physical slot');
  }
});

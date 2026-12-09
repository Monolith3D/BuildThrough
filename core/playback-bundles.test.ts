import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bundleParticipantOrder, trackSlotGroup, transformBundles } from './playback-bundles.js';
import { playbackParticipantSlots } from './playback-ordering.js';
import { at } from './checked.js';

/** @paramid @paramtarget @paramextra */
const track=(id: string,target: string,extra: Partial<import('./stage-timeline.js').TimelineTrack>={})=>({id,target,channel:'translation',from:[0,0,20],to:[0,0,0],startMs:0,durationMs:500,...extra});
const tracks=[
  track('rotation','occ|low',{set:'pair',channel:'rotation',from:[0,0,0,1],to:[0,0,0,1],behaviors:{staggerMs:700}}),
  track('low','occ|low',{set:'pair',behaviors:{staggerMs:0}}),
  track('high','occ|high',{set:'pair'}),
  track('linked-a','occ|a',{xf:'assembly',set:'first',startMs:100}),
  track('linked-b','occ|b',{xf:'assembly',set:'second',startMs:100}),
  track('later','occ|a',{xf:'assembly',set:'first',startMs:100,durationMs:600}),
];
test('shared transform bundle precedence, linking, timing and ownership',()=>{
const before=structuredClone(tracks),bundles=transformBundles(tracks);
assert.equal(bundles.length,3);
assert.equal(at(bundles,0).behaviors.staggerMs,0,'authored track order determines behavior precedence across channels');
assert.deepEqual(at(bundles,0).tracks.map(track=>track.id),['rotation','low','high']);
assert.deepEqual(at(bundles,0).targets,['occ|low','occ|high']);
assert.deepEqual(at(bundles,1).groups,['first','second'],'linked transforms preserve functional group order');
assert.equal(at(bundles,1).durationMs,500);
assert.equal(at(bundles,2).durationMs,600,'different timing windows remain different bundles');
assert.deepEqual(tracks,before,'planning never changes authored tracks');
assert.deepEqual(transformBundles([track('z','z'),track('a','a')]).map(bundle=>bundle.target),['a','z']);
assert.deepEqual(transformBundles([]),[]);
});

test('a held fastener plays in its carrier set slot, not a slot of its own after it',()=>{
  // One beat, two moves: an upright slides, then a unit with two screws started in it (each held screw its own set).
  const train=[
    track('upright','occ|upright',{xf:'xf_s',set:'mv_s_0',behaviors:{staggerMs:500}}),
    track('unit','occ|unit',{xf:'xf_s',set:'mv_s_1',behaviors:{staggerMs:500}}),
    track('screw-a','occ|screw_a',{xf:'xf_s',set:'mv_s_1_held',slotSet:'mv_s_1',behaviors:{staggerMs:500}}),
    track('screw-b','occ|screw_b',{xf:'xf_s',set:'mv_s_1_held2',slotSet:'mv_s_1',behaviors:{staggerMs:500}}),
  ];
  const bundle=at(transformBundles(train),0),groups=bundle.groups??[];
  assert.deepEqual(groups,['mv_s_0','mv_s_1'],'held sets riding in the carrier slot are no slot groups of their own');
  const participants=bundle.tracks.map(t=>({id:t.target,representative:t.target,group:trackSlotGroup(bundle,t)??''}));
  const {slots}=playbackParticipantSlots(participants,participants.map(p=>p.id).reverse(),{groups});
  assert.deepEqual(Object.fromEntries(slots),{'occ|upright':0,'occ|unit':1,'occ|screw_a':1,'occ|screw_b':1},'the held screws travel with their unit');
  // A slotSet naming a set outside the transform changes nothing.
  const lone=at(transformBundles([track('a','occ|a',{xf:'x',set:'one'}),track('b','occ|b',{xf:'x',set:'two',slotSet:'elsewhere'})]),0);
  assert.deepEqual(lone.groups,['one','two']);
  assert.equal(trackSlotGroup(lone,{set:'two',slotSet:'elsewhere'}),'two');
});

test('a magazine pooled over two configurations plays each configuration in its own authored order',()=>{
  // One stack input holds both rails' pieces: each configuration's tracks carry its own deepest-first order.
  const mag=(id:string,order:string[])=>track(id,'occ|'+id,{xf:'xf_mg',set:'mg',behaviors:{magazine:true,spreadMm:4,staggerMs:500,manualOrder:true,participantOrder:order.map(k=>'occ|'+k)}});
  const narrow=['bar','nut_deep','nut_shallow'],wide=['w3','w2','w1'];
  const bundle=at(transformBundles([...narrow.map(id=>mag(id,narrow)),...wide.map(id=>mag(id,wide))]),0);
  assert.deepEqual(bundle.behaviors.participantOrder,wide.map(k=>'occ|'+k),'the pooled behaviours keep only the last configuration order');
  const order=(members:string[])=>{
    const keys=members.map(k=>'occ|'+k),participants=keys.map(id=>({id,representative:id}));
    return playbackParticipantSlots(participants,[...keys].reverse(),{participantOrder:bundleParticipantOrder(bundle,keys)}).order;
  };
  assert.deepEqual(order(['nut_shallow','bar','nut_deep']),narrow.map(k=>'occ|'+k),'the narrow build loads its deepest piece first');
  assert.deepEqual(order(['w1','w2','w3']),wide.map(k=>'occ|'+k),'the wide build keeps its own order');
  assert.deepEqual(bundleParticipantOrder({...bundle,behaviors:{...bundle.behaviors,manualOrder:false}},['occ|bar']),[],'no authored order without manualOrder');
});

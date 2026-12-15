// The carrier lint names the carts that still carry by hand.
// Fixture: core/cart-carry.fixture.json.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { must } from './checked.js';
type TimelineSequence=import('./stage-timeline.js').TimelineSequence;
// The keys of cart-carry.fixture.json this file reads.
interface CarryFixture { manifest: unknown; sequence: {seq: TimelineSequence} }

const { carrierCandidateFindings }=await import('./carrier-lint.js');
const { cartStationResolverFromManifest, setCartStationResolver }=await import('./carts.js');

const clone=<T,>(value: T): T=>JSON.parse(JSON.stringify(value)) as T;
const same=(a: unknown,b: unknown)=>JSON.stringify(a)===JSON.stringify(b);

const fixture=JSON.parse(readFileSync(new URL('./cart-carry.fixture.json',import.meta.url),'utf8')) as CarryFixture;
const stations=cartStationResolverFromManifest(fixture.manifest);
// The pre-carry shape: the side cart lists the Milled parts it knew about and
// took the printed body but misses the printed screw authored later, and the rear body.
const handListed=()=>{
  const seq=clone(fixture.sequence.seq);
  const side=must(must(seq.carts,'carts').find(cart=>cart.id==='c_side'),'cart c_side');
  side.history=[{step:'s3',add:['a_mount','a_ctx','a_body_m','a_screw_m','a_body_s']}];
  return seq;
};

test('the lint names the hand-listed carrier, and not the carrying one',()=>{
  setCartStationResolver(stations);
  // ---- the lint names the hand-listed carrier, and not the carrying one
  const before=carrierCandidateFindings(handListed());
  const flagged=before.find(finding=>finding.cartId==='c_side');
  assert.ok(!!flagged&&flagged.stepKey==='s3'&&same(flagged.stations.map(entry=>entry.station),['Front right corner']),'the lint names the side cart re-carting two options of the corner by hand: '+JSON.stringify(before));
  assert.ok(!!flagged&&/set-cart-carry/.test(flagged.message)&&/"Front right corner"/.test(flagged.message),'and says which carry to give it: '+(flagged&&flagged.message));
  assert.ok(!carrierCandidateFindings(clone(fixture.sequence.seq)).some(finding=>finding.cartId==='c_side'),'a carrying cart is not flagged');
  const inserted=handListed();
  must(must(inserted.carts,'carts').find(cart=>cart.id==='c_milled'),'cart c_milled').history.push({step:'s3',remove:['a_body_m','a_screw_m'],into:'c_side'});
  must(must(inserted.carts,'carts').find(cart=>cart.id==='c_slm'),'cart c_slm').history.push({step:'s3',remove:['a_body_s'],into:'c_side'});
  assert.ok(!carrierCandidateFindings(inserted).some(finding=>finding.cartId==='c_side'),'an insertion (remove ... into) is a sub-assembly moving, not a carrier');
  setCartStationResolver(null);
  assert.ok(carrierCandidateFindings(handListed()).length===0,'without stations the lint says nothing');
  setCartStationResolver(stations);
});

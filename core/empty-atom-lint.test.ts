// The empty-atom lint (core/empty-atom-lint.ts): a cart that holds an atom
// with no parts is named, with the steps it holds it, as a warning. An atom's
// parts are its members, its roleGroup keys and its child atoms' parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
type TimelineSequence=import('./stage-timeline.js').TimelineSequence;

globalThis.location=({search:'',pathname:'/studio.html'}) as unknown as Location;

const { emptyAtomCartFindings }=await import('./empty-atom-lint.js');

function sequence(): TimelineSequence{
  return {
    steps:['s1','s2','s3','s4','s5'].map(key=>({key,id:key,stageId:'st'})),
    groups:[
      {id:'a_part',name:'Part',members:['occ|p1']},
      {id:'a_pooled',name:'Old pooled plate',members:[]},
      {id:'a_role',name:'Role-held'},
      {id:'a_parent',name:'Split plate'},
      {id:'a_child',name:'Top plate',parent:'a_parent',members:['occ|p2']},
      {id:'a_screws',name:'Screws'},
    ],
    roleGroup:{'occ|p3':'a_role'},
    carts:[
      {id:'c_unit',label:'Carriage unit',history:[{step:'s1',add:['a_part','a_pooled','a_role','a_parent']},{step:'s3',remove:['a_pooled']},{step:'s5',add:['a_pooled','a_screws']}]},
      {id:'c_outer',label:'Axis unit',history:[{step:'s4',add:['a_part'],nest:['c_unit']}]},
    ],
  };
}

test('a cart holding an atom with no parts is named at the steps it holds it', () => {
  const findings=emptyAtomCartFindings(sequence());
  assert.deepEqual(findings.map(finding=>[finding.cartId,finding.atomId,finding.stepKeys]),[
    ['c_unit','a_pooled',['s1','s2','s5']],
    ['c_unit','a_screws',['s5']],
  ],'own members, roleGroup keys and child atoms are parts; the nesting cart is not named again');
  assert.equal(findings[0]?.code,'cart-holds-empty-atom');
  assert.match(String(findings[0]?.message),/"Carriage unit" holds atom a_pooled \("Old pooled plate"\), which has no parts, at s1 to s2, s5\./);
});

test('a sequence without an empty atom, or an unknown atom, earns nothing', () => {
  const seq=sequence();
  seq.groups=(seq.groups||[]).filter(group=>group.id!=='a_pooled'&&group.id!=='a_screws');
  assert.deepEqual(emptyAtomCartFindings(seq),[],'an unknown atom is the validator\'s refusal, not this lint\'s');
  assert.deepEqual(emptyAtomCartFindings(null),[]);
});

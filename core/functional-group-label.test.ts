import { test } from 'node:test';
import assert from 'node:assert/strict';
import { functionalGroupLabel } from './functional-group-label.js';

const groups=[
  {id:'mounts',name:'Front motor mounts'},
  {id:'right',name:'Right-side front motor mount',parent:'mounts'},
  {id:'idler',name:'Smooth idler stack',parent:'right'},
  {id:'generic',name:'Group 22',parent:'right'}
];
const chains: Record<string, string[]>={
  bearingA:['idler','right','mounts'],
  bearingB:['idler','right','mounts'],
  screw:['right','mounts'],
  genericPart:['generic','right','mounts'],
  loose:[]
};
const ancestors=(key: string)=>chains[key]||[];

test('functional group highlight labels',()=>{
assert.equal(functionalGroupLabel(['bearingA','bearingB'],groups,ancestors),'Smooth idler stack',
  'the deepest shared functional group names a homogeneous highlighted unit');
assert.equal(functionalGroupLabel(['bearingA','screw'],groups,ancestors),'Right-side front motor mount',
  'mixed child groups resolve to their nearest shared functional assembly');
assert.equal(functionalGroupLabel(['genericPart'],groups,ancestors),'Right-side front motor mount',
  'default-numbered placeholder groups yield to the nearest meaningful parent');
assert.equal(functionalGroupLabel(['bearingA','loose'],groups,ancestors),'',
  'a functional group never falsely labels an ungrouped mixed unit');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeScopedOperations,
  operationMatchesConfig,
  resolvedOperationFaceHighlights
} from './scoped-operations.js';
import { at } from './checked.js';

const step={
  faceHighlights:[{target:'base'}],
  scopedOperations:[
    {id:'panel',targets:['duct'],when:{configs:[{size:'100',mount:'panel'}]},faceHighlights:[{target:'duct',group:'a'}]},
    {id:'mixed',targets:['duct'],when:{configs:[{size:'100',mount:'panel'},{size:'500',mount:'fixed'}]},faceHighlights:[{target:'duct',group:'b'}]}
  ]
};

test('scoped operations match and resolve',()=>{
  assert.equal(operationMatchesConfig(at(step.scopedOperations,0),{size:'100',mount:'panel'}),true);
  assert.equal(operationMatchesConfig(at(step.scopedOperations,0),{size:'100',mount:'fixed'}),false);
  assert.deepEqual(activeScopedOperations(step,{config:{size:'500',mount:'fixed'}}).map(x=>x.id),['mixed']);
  assert.deepEqual(resolvedOperationFaceHighlights(step,{config:{size:'500',mount:'fixed'}}).map(x=>(x as {group?:string}).group||''),['','b']);
});

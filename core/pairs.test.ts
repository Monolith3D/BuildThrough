import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSelection, pairEffects, type PairMatrix } from './pairs.js';

const links: PairMatrix[] = [{ projects: ['a','b'], rows: [] }, { projects: ['b','c'], rows: [] }];
test('a connection requires the intervening project in either order', () => {
  for (const ids of [['a','c'], ['c','a']]) {
    assert.match(evaluateSelection(ids, links), /b/);
    assert.equal(evaluateSelection([...ids,'b'], links), '');
  }
  assert.equal(evaluateSelection(['c'], links), '');
});
test('a veto wins across pairs and competing replacements refuse in either order', () => {
  const target = {project:'b', occurrences:['part']};
  const pairs: PairMatrix[] = [
    {projects:['a','b'], rows:[{target, cells:{'a.finish':{bright:'need'}}}]},
    {projects:['b','c'], rows:[{target, cells:{pair:{both:'out'}}, replaces:true}]},
  ];
  for (const order of [pairs,[...pairs].reverse()]) {
    assert.deepEqual(pairEffects(order, {'a.finish':'bright'}).get('b'), new Set(['part']));
    assert.throws(() => pairEffects([...order,{projects:['b','d'],rows:[{target,cells:{pair:{both:'out'}},replaces:true}]}], {}), /both replace/);
  }
});

import { checkPair } from './member-ids.js';
test('a guide context names both projects of its pair and each part it shows itself once', () => {
  const of = (row: Partial<NonNullable<PairMatrix['assemble']>[number]>) => () => checkPair({ projects: ['a', 'b'], rows: [], assemble: [{ project: 'b', partner: 'a', ...row }] }, 'a+b');
  assert.doesNotThrow(of({}));
  assert.doesNotThrow(of({ shown: ['part_1', 'part_2'] }));
  assert.doesNotThrow(of({ alone: 'K-100-100' }));
  for (const wrong of [{ partner: 'c' }, { partner: 'b' }, { project: 'c' }, { shown: [] }, { shown: ['part_1', 'part_1'] }, { shown: [''] }, { alone: '' }, { alone: 'K+O' }]) assert.throws(of(wrong), /invalid guide context/, JSON.stringify(wrong));
});

import { placements } from './members.js';
import { OVERLAY_LAYER } from './project-plugins.js';
import { registerSizingEngine, setSizingDocument, sizingEngine, sizingDocument } from './configure-sizing.js';
import { combineMatrices, combinedCode, readCombinedCode } from './pairs.js';
import { resolveBuildConfig } from './build-lanes.js';

test('independent axes with the same name survive a saved build and pair restrictions', () => {
  const members = ['a','b'].map(id => ({id,label:id,matrix:{version:1, sections:[], axes:[
    {id:'colour',label:'Colour',values:[{code:'R'},{code:'G'}]}],rows:[]}}));
  const doc = combineMatrices([...members].reverse(),[{projects:['a','b'],rows:[{cells:{'b.colour':{G:'need'}}}]}],'a');
  assert.ok(doc.combination);
  const cfg = resolveBuildConfig(doc,{colour:'R','b.colour':'R'});
  assert.equal(combinedCode(doc.combination,cfg,{}),'R+G');
  assert.deepEqual(readCombinedCode(doc.combination,'R+G')?.config,cfg);
});
test('repeated placement subtracts the chosen origin at each attachment point', () => {
  const poses = placements({project:'a',origins:[{at:[0,0,10]}],points:[
    {at:[{size:'width',times:-0.5},0,0]}, {at:[{size:'width',times:0.5},0,0]}
  ]},{},{width:120});
  assert.deepEqual(poses.map(p => p.elements.slice(12,15)),[[-60,0,-10],[60,0,-10]]);
});
test('generated geometry keeps its own layer and releases its sizing state', () => {
  assert.notEqual(OVERLAY_LAYER,0);
  registerSizingEngine(null);
  setSizingDocument(null);
  assert.equal(sizingEngine(),null);
  assert.equal(sizingDocument(),null);
});

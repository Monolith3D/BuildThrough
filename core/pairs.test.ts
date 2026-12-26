import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSelection, pairEffects, type PairMatrix } from './pairs.js';

const links: PairMatrix[] = [{ projects: ['a','b'], rows: [] }, { projects: ['b','c'], rows: [] }];
test('a connection requires the intervening project in either order', () => {
  for (const ids of [['a','c'], ['c','a']]) {
    assert.equal(evaluateSelection(ids, links), `${String(ids[1])} needs b to connect.`, 'the one picked last is the one that does not fit');
    assert.equal(evaluateSelection([...ids,'b'], links), '');
  }
  assert.equal(evaluateSelection(['c'], links), '');
});
test('what a project needs leads to what was picked, a project that nothing leads to says so', () => {
  const pairs: PairMatrix[] = [...links, { projects: ['c','d'], rows: [] }, { projects: ['x','y'], rows: [] }];
  assert.deepEqual([['a','d'], ['x','a'], ['a','x'], ['a','alone'], ['alone','b']].map(ids => evaluateSelection(ids, pairs)),
    ['d needs c to connect.', 'a cannot connect to this selection.', 'x cannot connect to this selection.', 'alone cannot connect to this selection.', 'b cannot connect to this selection.']);
  assert.equal(evaluateSelection(['a','d','c'], pairs), 'd needs b to connect.', 'not one that is picked already');
  const refused: PairMatrix[] = [{ projects: ['a','b'], rows: [{ cells: { pair: { both: 'out' } }, reason: 'Pick one of the two.' }] }, { projects: ['b','c'], rows: [] }];
  assert.deepEqual([evaluateSelection(['a','c'], refused), evaluateSelection(['a','b'], refused)], ['c cannot connect to this selection.', 'Pick one of the two.'], 'two that never go together lead nowhere');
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
test('a guide context names both projects of its pair', () => {
  const of = (row: Partial<NonNullable<PairMatrix['assemble']>[number]>) => () => checkPair({ projects: ['a', 'b'], rows: [], assemble: [{ project: 'b', partner: 'a', ...row }] }, 'a+b');
  assert.doesNotThrow(of({}));
  assert.doesNotThrow(of({ alone: 'K-100-100' }));
  for (const wrong of [{ partner: 'c' }, { partner: 'b' }, { project: 'c' }, { alone: '' }, { alone: 'K+O' }]) assert.throws(of(wrong), /invalid guide context/, JSON.stringify(wrong));
});

import { placements } from './build-scene.js';
import { OVERLAY_LAYER } from './project-plugins.js';
import { buildCode, combineMatrices, readBuildCode } from './pairs.js';
import { matrixBuildConfigs, resolveBuildConfig } from './build-lanes.js';
import type { MatrixDocument } from './matrix-document.js';

test('independent axes with the same name survive a saved build and pair restrictions', () => {
  const members = ['a','b'].map(id => ({id,label:id,matrix:{version:1, sections:[], axes:[
    {id:'colour',label:'Colour',values:[{code:'R'},{code:'G'}]}],rows:[]}}));
  const doc = combineMatrices([...members].reverse(),[{projects:['a','b'],rows:[{cells:{'b.colour':{G:'need'}}}]}],'a');
  const cfg = resolveBuildConfig(doc,{colour:'R','b.colour':'R'});
  assert.equal(buildCode(doc,cfg,{}),'R+G');
  assert.deepEqual(readBuildCode(doc,'R+G'),{config:cfg,size:{},exact:true});
});
test('projects with other limits and other standard sizes give a code that reads back as the same build', () => {
  const of = (id: string, axis: string, dimensions: object[]) => ({id,label:id,matrix:{version:1, sections:[], rows:[], axes:[{id:axis,values:[{code:'R'},{code:'G'}]}],dimensions} as unknown as MatrixDocument}), width = (more: object) => ({id:'width',min:150,max:600,step:50,default:250,...more});
  const doc = combineMatrices([of('a','colour',[width({})]),of('b','finish',[width({min:250,max:350,default:300,snap:true}),{...width({}),id:'depth'}])],[{projects:['a','b'],rows:[{cells:{'b.finish':{G:'need'}},when:{'a.colour':['R']}}]}],'a');
  for (const [size, code, read] of [[null,'R-250+G-250-250',{width:250,depth:250}],[{width:320,depth:300},'R-300+G-300-300',{width:300,depth:300}],[{width:600},'R-350+G-350-250',{width:350,depth:250}]] as const) {
    assert.equal(buildCode(doc,{colour:'R',finish:'G'},size),code);
    assert.deepEqual(readBuildCode(doc,code),{config:{colour:'R',finish:'G'},size:read,exact:true});
  }
  assert.equal(readBuildCode(doc,'R-250+X-Y-Z'),null,'one code nobody can read leaves no build');
  assert.deepEqual(matrixBuildConfigs(doc).map(build => Object.values(build).join('')),['RG','GR','GG'],'the builds of two projects keep the rules between them');
});
test('every project writes the sizes they share as they are, and without the options of one there is no code', () => {
  const of = (id: string, dimensions: object[]) => ({id,label:id,matrix:{version:1, sections:[], rows:[], axes:[{id,values:[{code:id.toUpperCase()},{code:'O'}]}],dimensions} as unknown as MatrixDocument}), width = (more: object = {}) => ({id:'width',min:150,max:600,step:50,default:250,...more});
  const off = combineMatrices([of('a',[width({snap:true})]),of('b',[width()])],[{projects:['a','b'],rows:[],sizes:[{dim:'width',min:225,max:600}]}],'a');
  const gated = combineMatrices([of('a',[width()]),of('b',[width({when:{b:['O']},default:200})])],[{projects:['a','b'],rows:[]}],'a');
  for (const [doc, code, mm] of [[off,'A-275+B-275',275],[gated,'A-400+B-400',400]] as const) {
    assert.equal(buildCode(doc,{a:'A',b:'B'},{width:mm}),code);
    assert.deepEqual(readBuildCode(doc,code),{config:{a:'A',b:'B'},size:{width:mm},exact:true});
  }
  assert.deepEqual([{},{a:'A'},{b:'B'}].map(cfg => buildCode(off,cfg,null)),['','','']);
});
test('repeated placement subtracts the chosen origin at each attachment point', () => {
  const poses = placements({project:'a',origins:[{at:[0,0,10]}],points:[
    {at:[{size:'width',times:-0.5},0,0]}, {at:[{size:'width',times:0.5},0,0]}
  ]},{},{width:120});
  assert.deepEqual(poses.map(p => p.elements.slice(12,15)),[[-60,0,-10],[60,0,-10]]);
  assert.throws(() => placements({project:'a',points:[{at:[0,0,{size:'height',times:-1}]}]},{},{width:120}),/height/,'a size that no project of the build has is not zero');
});
test('generated geometry keeps its own layer', () => { assert.notEqual(OVERLAY_LAYER,0); });

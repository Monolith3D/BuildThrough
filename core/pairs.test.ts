import test from 'node:test';
import assert from 'node:assert/strict';
import { checkPair, MEMBER_LIMIT } from './member-ids.js';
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
const kind = (id: string, code: string): PairMatrix => ({ projects: ['frame', id], rows: [{ cells: { 'frame.kind': { [code]: 'need' } }, reason: 'Pick the other frame.' }] });
test('a way is offered only when everything then fits together, and a refusal says the names', () => {
  const on = (host: string): PairMatrix => ({ projects: ['head', host], rows: [{ target: { project: 'head', occurrences: ['block'] }, cells: { pair: { both: 'out' } }, replaces: true }] });
  const pairs = [on('kit'), on('machine'), on('rig'), kind('kit', 'low'), kind('rig', 'tall'), kind('lift', 'tall')], says = (...ids: string[]) => evaluateSelection(ids, pairs, id => id.toUpperCase());
  assert.deepEqual([says('kit', 'machine'), says('kit', 'lift')], ['MACHINE cannot connect to this selection.', 'LIFT cannot connect to this selection.'], 'the only way between the two is refused');
  assert.deepEqual([says('lift', 'head'), says('lift', 'head', 'rig'), says('lift', 'head', 'rig', 'frame')], ['HEAD needs RIG to connect.', 'HEAD needs FRAME to connect.', ''], 'the way that fits, not the first one');
  const members = ['kit', 'head', 'machine'].map(id => ({ id, label: id.toUpperCase(), matrix: { version: 1, sections: [], axes: [], rows: [] } }));
  const message = 'KIT and MACHINE both replace the same part in HEAD.';
  assert.equal(says('kit', 'head', 'machine'), message);
  assert.throws(() => combineMatrices(members, pairs, 'head'), { message });
});
test('a later conflict leaves another way through the same frame open in either direction', () => {
  const pairs: PairMatrix[] = [
    { projects: ['head', 'kit'], rows: [] }, { projects: ['head', 'rig'], rows: [] },
    kind('kit', 'low'), kind('rig', 'tall'), kind('mount', 'tall'), { projects: ['lift', 'mount'], rows: [] },
  ];
  for (const order of [pairs, [...pairs].reverse()]) {
    assert.equal(evaluateSelection(['lift', 'head'], order), 'head needs rig to connect.');
    assert.equal(evaluateSelection(['head', 'lift'], order), 'lift needs mount to connect.');
    assert.equal(evaluateSelection(['lift', 'head', 'rig', 'frame', 'mount'], order), '');
  }
});
test('a connection must fit in the remaining project slots', () => {
  const group = Array.from({ length: MEMBER_LIMIT - 2 }, (_, i) => 'p' + i);
  const pairs: PairMatrix[] = [...links, ...group.map((id): PairMatrix => ({ projects: ['a', id], rows: [] }))];
  const full = ['a', ...group, 'c'], room = ['a', ...group.slice(1), 'c'];
  assert.equal(evaluateSelection(full, pairs), 'c cannot connect to this selection.');
  assert.equal(evaluateSelection([...full, 'b'], pairs), 'Too many projects selected.');
  assert.equal(evaluateSelection(room, pairs), 'c needs b to connect.');
  assert.equal(evaluateSelection([...room, 'b'], pairs), '');
  assert.equal(evaluateSelection([...room.slice(0, -1), 'd'], [...pairs, { projects: ['c', 'd'], rows: [] }]), 'd cannot connect to this selection.');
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

test('a guide context names both projects of its pair', () => {
  const of = (row: Partial<NonNullable<PairMatrix['assemble']>[number]>) => () => checkPair({ projects: ['a', 'b'], rows: [], assemble: [{ project: 'b', partner: 'a', ...row }] }, 'a+b');
  assert.doesNotThrow(of({}));
  assert.doesNotThrow(of({ alone: 'K-100-100', assembly: 'base:1' }));
  for (const wrong of [{ partner: 'c' }, { partner: 'b' }, { project: 'c' }, { alone: '' }, { alone: 'K+O' }, { assembly: '' }]) assert.throws(of(wrong), /invalid guide context/, JSON.stringify(wrong));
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
const project = (id: string, axes: Record<string,string>, parts: number, more: object = {}) => ({id,label:id,matrix:{version:1, sections:[], ...more,
  axes:Object.entries(axes).map(([axis,codes]) => ({id:axis,label:axis,values:codes.split(' ').map(code => ({code}))})),
  rows:[{id:'parts',name:'Parts',section:'all',cells:{},occurrences:Array.from({length:parts},(_,i) => `${id}_${String(i)}`)}, ...(more as {rows?: object[]}).rows ?? []]} as unknown as MatrixDocument});
const follow = (above: string, below: string, axis: string, codes: string) => codes.split(' ').map(code => ({cells:{[`${below}.${axis}`]:{[code]:'need' as const}},when:{[`${above}.${axis}`]:[code]},reason:`Match the ${above}.`}));
const size = {dimensions:[{id:'width',min:100,max:400,step:50,default:200}]}, members = [
  project('box',{platform:'low high',colour:'red blue'},2,size), project('carrier',{platform:'low high',drive:'two all'},5), project('door',{platform:'low high',colour:'red blue',hinge:'left right'},3,size), project('knob',{fit:'small large'},1),
  project('lamp',{power:'weak strong',seat:'wall post'},4,{rows:[{id:'o',name:'o',section:'all',kind:'option',optAxis:'power',optCode:'weak',cells:{seat:{post:'out'}}}]}),
], pairs: PairMatrix[] = [
  {projects:['box','carrier'],rows:[{cells:{'box.platform':{low:'need'}},reason:'The carrier is low.'}]},
  {projects:['box','door'],rows:[...follow('box','door','platform','low high'),...follow('box','door','colour','red blue')]},
  {projects:['box','knob'],rows:[{cells:{'knob.fit':{small:'need'}},when:{'box.colour':['red']}}],align:[{project:'knob'}]},
  {projects:['box','lamp'],rows:[{cells:{'lamp.seat':{wall:'out'}},when:{'lamp.power':['strong']}},{cells:{'box.colour':{blue:'out'}},reason:'The lamp needs a red box.'}],align:[{project:'lamp'}]},
];
const combined = (ids: string, guide = ids.split(' ')[0] ?? '') => combineMatrices(ids.split(' ').map(id => members.find(m => m.id === id) as typeof members[0]),pairs,guide);
const inherited = (ids: string) => combined(ids).axes.flatMap(axis => axis.inherited ? [`${axis.tab ?? ''}.${axis.label ?? ''}`] : []);
test('the pages go from the project the others follow to the smallest one, whatever was picked first and whoever is missing', () => {
  const order = (ids: string) => combined(ids).tabs?.map(({id}) => id).join(' ');
  assert.equal(order('knob lamp door carrier box'),'carrier box lamp door knob');
  assert.deepEqual(['door box','box knob lamp','lamp box carrier'].map(order),['box door','box lamp knob','carrier box lamp'],'the same order in every selection');
  assert.deepEqual(combined('door carrier box').dimensions?.map(({id,tabs}) => [id,tabs]),[['width',['box','door']]],'and a size stands on the first of them that has it');
});
test('a choice the project above has answered is inherited, one it only limits is not, and the build stays the same', () => {
  assert.deepEqual(inherited('box door'),['door.platform','door.colour'],'the hinge is its own');
  assert.deepEqual(inherited('box carrier'),['box.platform'],'also where only one answer fits');
  assert.deepEqual(inherited('box knob'),[],'a fit that is free with one of the colours');
  assert.deepEqual(inherited('box lamp'),['lamp.seat'],'one answer for each of its own powers, and what the lamp asks of the box stays with the box');
  const doc = combined('box door'), cfg = resolveBuildConfig(doc,{platform:'high',colour:'blue','door.platform':'low','door.colour':'red',hinge:'left'},'platform');
  assert.equal(buildCode(doc,cfg,{}),'HIGH-BLUE-200+HIGH-BLUE-LEFT-200','what is inherited follows, and the code names it as before');
  assert.deepEqual(readBuildCode(doc,'LOW-RED-200+LOW-RED-RIGHT-200')?.config,{platform:'low',colour:'red','door.platform':'low','door.colour':'red',hinge:'right'});
});
test('an inherited choice names the projects that each settle it alone', () => {
  const by = (doc: MatrixDocument, name: string) => doc.axes.find(({id}) => id === doc.combination?.field(name))?.inherited;
  assert.deepEqual(by(combined('box door'),'door.platform'),['box']);
  const three = ['one','two','low'].map(id => ({...project(id,{fit:'a b c'},id === 'low' ? 1 : 2),id}));
  const rule = (above: string, fit: Record<string,'need' | 'out'>): PairMatrix => ({projects:['low',above],rows:[{cells:{'low.fit':fit}}],align:[{project:'low'}]});
  const settledBy = (one: PairMatrix, two: PairMatrix) => by(combineMatrices(three,[one,two],'low'),'low.fit');
  assert.deepEqual(settledBy(rule('one',{a:'need'}),rule('two',{b:'out'})),['one'],'not one that only limits it');
  assert.deepEqual(settledBy(rule('one',{a:'out'}),rule('two',{b:'out'})),[],'two that settle it only together are no single answer');
  assert.equal(settledBy(rule('one',{a:'out'}),rule('two',{a:'out'})),undefined,'and a choice that stays open is not inherited');
});
test('repeated placement subtracts the chosen origin at each attachment point', () => {
  const poses = placements({project:'a',origins:[{at:[0,0,10]}],points:[
    {at:[{size:'width',times:-0.5},0,0]}, {at:[{size:'width',times:0.5},0,0]}
  ]},{},{width:120});
  assert.deepEqual(poses.map(p => p.elements.slice(12,15)),[[-60,0,-10],[60,0,-10]]);
  assert.throws(() => placements({project:'a',points:[{at:[0,0,{size:'height',times:-1}]}]},{},{width:120}),/height/,'a size that no project of the build has is not zero');
});
test('generated geometry keeps its own layer', () => { assert.notEqual(OVERLAY_LAYER,0); });

test('a rule between two projects can wait for a third one, whose options it may also limit', () => {
  const waits: PairMatrix = {projects:['box','knob'],rows:[
    {with:'lamp',cells:{'lamp.power':{strong:'out'}},when:{'box.colour':['red']},reason:'The strong lamp hits the knob.'},
    {with:'lamp',cells:{'knob.fit':{large:'out'}},reason:'The large knob hits the lamp.'},
  ]}, rules = [waits,{projects:['box','lamp'],rows:[]}] as PairMatrix[];
  const build = (ids: string[], cfg: Record<string,string>) => { const doc = combineMatrices(ids.map(id => members.find(m => m.id === id) as typeof members[0]),rules,ids[0] ?? ''); return resolveBuildConfig(doc,{platform:'low',...cfg}); };
  for (const ids of [['box','knob','lamp'],['lamp','knob','box']]) {
    const red = build(ids,{colour:'red',power:'strong',seat:'wall',fit:'large'});
    assert.deepEqual([red.power,red.fit],['weak','small'],ids.join(' '));
    assert.equal(build(ids,{colour:'blue',power:'strong',seat:'wall',fit:'small'}).power,'strong','only where the rule says so');
  }
  assert.equal(build(['box','knob'],{colour:'red',fit:'large'}).fit,'large','without the third project nothing is asked');
  assert.equal(build(['box','lamp'],{colour:'red',power:'strong',seat:'wall'}).power,'strong','nor without the pair itself');
  assert.doesNotThrow(() => checkPair(waits,'box+knob'));
  for (const wrong of ['box','Lamp','a+b','',' box ',['box'],7] as string[]) assert.throws(() => checkPair({...waits,rows:[{with:wrong,cells:{}}]},'box+knob'),/invalid third project/,String(wrong));
  for (const row of [{cells:{'lamp.power':{strong:'out' as const}}},{with:'lamp',cells:{'lamb.power':{strong:'out' as const}}},{with:'lamp',cells:{},when:{'door.hinge':['left']}}]) assert.throws(() => checkPair({...waits,rows:[row]},'box+knob'),/unknown field/);
  assert.throws(() => checkPair({...waits,sizes:[{dim:'width',min:1,max:2,when:{'lamp.power':['weak']}}]},'box+knob'),/unknown field/);
});
test('a rule that waits for a third project closes the way through that project only', () => {
  const pairs: PairMatrix[] = [{projects:['a','b'],rows:[{with:'c',cells:{pair:{both:'out'}},reason:'No c with a and b.'}]},...[['x','c'],['b','c'],['x','d'],['b','d']].map(ids => ({projects:ids as [string,string],rows:[]}))];
  for (const order of [pairs,[...pairs].reverse()]) {
    assert.equal(evaluateSelection(['a','b','c'],order),'No c with a and b.');
    assert.equal(evaluateSelection(['a','x'],order),'x needs d to connect.');
  }
});
test('a rule that waits for a third project neither moves the pages nor counts as an answer of the pair', () => {
  const first = project('first',{y:'1 2'},5), second = project('second',{y:'1 2'},1), third = project('third',{z:'1 2'},1);
  const waits = {with:'third',cells:{'first.y':{2:'need' as const}},reason:'It hits the third.'}, open = (list: typeof members, rows: PairMatrix['rows']) => combineMatrices(list,[{projects:['first','second'],rows},{projects:['first','third'],rows:[]}],'first');
  for (const list of [[first,second],[first,second,third]]) assert.deepEqual(open(list,[waits]).tabs?.map(({id}) => id),open(list,[]).tabs?.map(({id}) => id));
  const doc = open([first,second,third],[{cells:{'second.y':{1:'need'}},when:{'first.y':['1']}},{with:'third',cells:{'second.y':{2:'out'}},reason:'It hits the third.'}]), y = doc.combination?.field('second.y');
  assert.equal(doc.axes.find(({id}) => id === y)?.inherited,undefined,'the first project alone leaves it open, so the page keeps the choice and its reason');
});

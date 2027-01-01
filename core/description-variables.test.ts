// The variables a page text may use for the parts of the open build.
// Run: node core/description-variables.test.ts from the Builder root.
import { test } from 'node:test';
import assert from 'node:assert/strict';

globalThis.location=(({search:'',pathname:'/builder.html'} as unknown) as Location);

const { setModel }=await import('./state-model.js');
const { setCursor }=await import('./state-cursor.js');
const { indexOccurrenceSlots }=await import('./instance.js');
const { resolveDescription }=await import('./description-variables.js');
const { registryEntries }=await import('./state-doubles.support.ts');
const { guideOf, openTestGuide }=await import('./guide.support.ts');

setCursor('cur', 0);
const long=['s0','s1','s2','s3'], short=['s4','s5'];
const guide=guideOf([{stage:'Fans',id:'secure-fans',opens:['s0'],shows:[...long,...short],moving:[...long,...short]}]);
guide.atoms=[[guide.lists.push([0,1,2,3,4,5])-1,'Fan-to-duct screws']];

test('parts are named and counted for the open build',()=>{
  setModel('registry', new Map(registryEntries([...long.map((key,i): [string,{name:string;meshes:[]}]=>[key,{name:i?'M3x35 BHCS':'M3x35_BHCS',meshes:[]}]), ...short.map((key): [string,{name:string;meshes:[]}]=>[key,{name:'M3x8 BHCS',meshes:[]}])])));
  openTestGuide(guide, key=>long.includes(key));
  assert.equal(resolveDescription('Install {{Fan-to-duct screws}}.'),'Install M3x35 BHCS.');
  assert.equal(resolveDescription('Install {{counted:moving}}.'),'Install 4× M3x35 BHCS.');
  assert.equal(resolveDescription('Install {{ new }}, {{nothing known}}.'),'Install M3x35 BHCS, {{nothing known}}.');
  assert.equal(resolveDescription('Install {{counted:Fan-to-duct screws}}.'),'Install {{counted:Fan-to-duct screws}}.','a group of the project is no counted variable');
  openTestGuide(guide, key=>short.includes(key));
  assert.equal(resolveDescription('Install {{counted:moving}}.'),'Install 2× M3x8 BHCS.');
});

test('counted variables count physical slots',()=>{
  const m=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1], other=[...m];
  other[12]=20;
  setModel('registry', new Map(registryEntries([['fixed-a',m],['flying-a',m],['fixed-b',other],['flying-b',other]].map(([key,at])=>[key as string,{name:'M3x40 BHCS',geomId:'m3x40',m:[...at as number[]],meshes:[]}]))));
  indexOccurrenceSlots();
  openTestGuide(guideOf([{stage:'Fans',id:'through',shows:['fixed-a','flying-a','fixed-b','flying-b']}]));
  assert.equal(resolveDescription('Install {{counted:moving}}.'),'Install 2× M3x40 BHCS.');
});

test('the description counts sized copies and omits absent parts even from plain lists', async () => {
  const { BuildGuide } = await import('./guide.js');
  setModel('registry', new Map(registryEntries([['s0', { name: 'Nut' }], ['s1', { name: 'Bolt' }], ['s2', { name: 'Pin' }]])));
  const open = new BuildGuide(guide, { config: {}, has: key => ['s0', 's1', 's2'].includes(key), quantities: new Map([['s1', 3], ['s2', 0]]) });
  assert.equal(resolveDescription('{{counted:moving}} / {{counted:parts}} / {{counted:new}} / {{parts}}', open.pages[0]), '1× Nut and 3× Bolt / 1× Nut and 3× Bolt / 3× Bolt / Nut and Bolt');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
const {occurrenceRegistryKey}=await import('./util.js');
const {at,must}=await import('./checked.js');

test('registry keys, aliases and memoization', () => {
  for(const [input,expected] of [
    ['part [A].1:/ root\tend','occ|part_A1_root_end'],
    ['occ|already#build:A','occ|occ|already#buildA'],
    ['é 零\npart','occ|é_零_part'],
    ['', 'occ|'],[null,'occ|'],[undefined,'occ|'],[false,'occ|'],[0,'occ|'],[NaN,'occ|'],
    [42,'occ|42'],[true,'occ|true'],[Symbol('body:A'),'occ|Symbol(bodyA)'],
  ]){
    assert.equal(occurrenceRegistryKey(input),expected);
    assert.equal(occurrenceRegistryKey(input),expected,'repeated identifiers keep their exact registry identity');
  }
  assert.equal(occurrenceRegistryKey('a.b'),occurrenceRegistryKey('ab'),'existing normalization aliases remain aliases');
  let spelling='first:1', reads=0;
  const mutable={toString(){reads++;return spelling;}};
  assert.equal(occurrenceRegistryKey(mutable),'occ|first1');
  spelling='second:2';
  assert.equal(occurrenceRegistryKey(mutable),'occ|second2','memoization must not retain mutable input objects');
  assert.equal(reads,2);
  assert.throws(()=>occurrenceRegistryKey({toString(){throw Error('bad identifier');}}),/bad identifier/);
});

// Exercise both small-identifier and large-identifier turnover. Eviction is
// invisible to callers, including an identifier too large to retain.
test('small and large identifier turnover', () => {
  for(let i=0;i<20000;i++) assert.equal(occurrenceRegistryKey('body:'+i),'occ|body'+i);
  for(let i=0;i<1200;i++){
    const suffix='x'.repeat(1000)+i;
    assert.equal(occurrenceRegistryKey('body:'+suffix),'occ|body'+suffix);
  }
  const huge='x'.repeat(1<<20);
  assert.equal(occurrenceRegistryKey(huge),'occ|'+huge);
  assert.equal(occurrenceRegistryKey('part [A].1:/ root\tend'),'occ|part_A1_root_end');
});

// Reused identity must not freeze matrix selection or a generated registry.
test('reused identity does not freeze matrix selection or a generated registry', async () => {
  globalThis.location=({search:'?builder=1',pathname:'/builder.html'}) as unknown as Location;
  const {ST}=await import('./state.js');
  const {MATRIX_STATE,setMatrix}=await import('./state-matrix.js');
  const {MODEL_STATE,setModel}=await import('./state-model.js');
  const {partial,registryEntries}=await import('./state-doubles.support.ts');
  const {buildSpecFromMatrix}=await import('./build-resolve.js');
  setMatrix('MAT', partial<import('./build-resolve.js').MatrixDocument>({axes:[{id:'fit',values:[{code:'A'},{code:'B'}]}],rows:[
    {id:'a',source:'A',cells:{fit:{A:'need'}},occurrences:['same.id','a:1']},
    {id:'b',source:'B',cells:{fit:{B:'need'}},occurrences:['sameid','b/2']},
    {id:'drawn',vkey:'generated',cells:{fit:{A:'need'}}},
  ]}));
  setModel('registry', new Map(registryEntries([['frame|post',{}]])));
  setModel('MANIFEST', {'generated:1':{parts:[]}});
  setModel('smartObjectDescriptors', {descriptors:{}});
  const first=must(buildSpecFromMatrix({fit:'A'}),'the fit A build');
  assert.deepEqual([...first.out],['occ|b2'],'a chosen part stays, also when another row spells it differently');
  const edited=structuredClone(must(MATRIX_STATE.MAT,'the loaded matrix')),row=at(edited.rows,0);
  must(row.occurrences,'the occurrences of row a').push('new:1');
  must(row.cells,'the cells of row a').fit={B:'need'};
  setMatrix('MAT', edited);
  assert.deepEqual([[...must(buildSpecFromMatrix({fit:'A'}),'the edited build').out],[...first.out]],[['occ|sameid','occ|a1','occ|new1','occ|b2'],['occ|b2']],'another matrix is seen at once, the build before keeps its own');

  const {buildShared}=await import('./loader.js');
  const THREE=await import('three');
  setModel('BUILD', null);ST.spreadRoot=new THREE.Group();
  setModel('registry', new Map());
  buildShared([{occId:'a.b'},{occId:'with space:2'}],new Map());
  assert.deepEqual([...MODEL_STATE.registry.keys()],['occ|ab','occ|with_space2'],'loader and build identities agree');
});

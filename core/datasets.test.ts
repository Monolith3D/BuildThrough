import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DATASET_PAIRS, buildDatasetPairs, buildDatasets, validateDatasetRegistry } from './datasets.js';
import { buildProjects } from './projects.js';
import { must } from './checked.js';

// Registry documents as JSON: the cases below write fields and values the validator must refuse.
const sample: {schemaVersion:number; datasets:{'sample-project':Record<string,unknown>}}={
  schemaVersion:3,
  datasets:{
    'sample-project':{
      project:'sample-project', projectLabel:'Sample Project', label:'Main assembly',
      manifest:'variants/projects/sample-project/manifest.json',
      base:'variants/projects/sample-project/', seq:'sample-project', instanced:true,
      lib:'variants/projects/sample-project/shared.glb',
      appearances:'variants/projects/sample-project/appearances.json',
      derivedDir:'variants/projects/sample-project/derived/',
      derived:{bom:true, provenance:true}
    }
  }
};
// Built from the sample by the first test and read again by the generator test.
let datasets: Record<string,import('./datasets.js').DatasetRow> | undefined;

test('a sample registry builds its derived paths and projects', () => {
  assert.equal(validateDatasetRegistry(sample), true);
  datasets=buildDatasets(sample);
  assert.equal(must(datasets['sample-project'],'the sample-project row').matrix, 'variants/projects/sample-project/decision_matrix.json');
  assert.equal(must(datasets['sample-project'],'the sample-project row').derivedPaths.bom, 'variants/projects/sample-project/derived/bom.json');
  assert.equal(must(datasets['sample-project'],'the sample-project row').derivedPaths.provenance, 'variants/projects/sample-project/derived/provenance.json');
  assert.deepEqual(buildProjects(datasets), {
    labels:{'sample-project':'Main assembly'},
    // description is a declared slot with no data behind it yet: a project that says nothing about
    // itself carries the empty string rather than an absent key, so the tile has one thing to read.
    projects:{'sample-project':{label:'Sample Project', description:'', sets:['sample-project']}}
  });
});

test('the validator refuses bad schema, paths and fields', () => {
  const badSchema=structuredClone(sample);
  badSchema.schemaVersion=2;
  assert.throws(()=>validateDatasetRegistry(badSchema), /schemaVersion must be 3/);
  const unsafe=structuredClone(sample);
  unsafe.datasets['sample-project'].lib='../outside.glb';
  assert.throws(()=>validateDatasetRegistry(unsafe), /invalid path field lib/);
  const crossProjectMesh=structuredClone(sample);
  crossProjectMesh.datasets['sample-project'].lib='variants/projects/another-project/shared.glb';
  assert.throws(()=>validateDatasetRegistry(crossProjectMesh), /mesh library must be project-local/);
  const chunked=structuredClone(sample);
  chunked.datasets['sample-project'].libParts=['variants/projects/sample-project/shared.b.glb'];
  assert.ok(validateDatasetRegistry(chunked),'a chunked library lists its remaining chunks');
  const strayChunk=structuredClone(sample);
  strayChunk.datasets['sample-project'].libParts=['variants/projects/another-project/shared.b.glb'];
  assert.throws(()=>validateDatasetRegistry(strayChunk), /mesh library parts must be project-local/);
  const crossProjectMatrix=structuredClone(sample);
  crossProjectMatrix.datasets['sample-project'].matrix='variants/projects/another-project/decision_matrix.json';
  assert.throws(()=>validateDatasetRegistry(crossProjectMatrix), /decision tree must be project-local/);
  const unknown=structuredClone(sample);
  unknown.datasets['sample-project'].obsoleteField=true;
  assert.throws(()=>validateDatasetRegistry(unknown), /unknown fields/);
});

test('a generated project names a known generator', () => {
  // A generated project names WHICH generator draws its parts. The list is closed: a value no module
  // answers to would boot a project with nothing in it and no error, so it is refused at the registry.
  const generated=structuredClone(sample);
  generated.datasets['sample-project'].generated='frame';
  assert.equal(validateDatasetRegistry(generated), true);
  assert.equal(must(buildDatasets(generated)['sample-project'],'the generated row').generated, 'frame');
  assert.equal(must(must(datasets,'the datasets the first test built')['sample-project'],'the sample-project row').generated, undefined, 'a baked-CAD project carries no generator');
  for(const bad of ['panel','',true,null,['frame']]){
    const broken=structuredClone(sample);
    broken.datasets['sample-project'].generated=bad;
    assert.throws(()=>validateDatasetRegistry(broken), /generated must be one of: frame/);
  }
});


test('optional part-name presence is a boolean and reaches the runtime row',()=>{
 for(const present of [true,false]){
  const registry=structuredClone(sample);
  registry.datasets['sample-project'].partNames=present;
  assert.equal(validateDatasetRegistry(registry),true);
  assert.equal(buildDatasets(registry)['sample-project']?.partNames,present);
 }
 const invalid=structuredClone(sample);
 invalid.datasets['sample-project'].partNames='false';
 assert.throws(()=>validateDatasetRegistry(invalid),/partNames must be boolean/);
});

test('standalone flag and registry pairs summaries are validated and exposed', () => {
  const withTwo = {
    schemaVersion: 3,
    datasets: {
      alpha: {
        ...sample.datasets['sample-project'],
        project: 'alpha',
        projectLabel: 'Alpha',
        label: 'Alpha',
        manifest: 'variants/projects/alpha/manifest.json',
        base: 'variants/projects/alpha/',
        seq: 'alpha',
        lib: 'variants/projects/alpha/shared.glb',
        appearances: 'variants/projects/alpha/appearances.json',
        derivedDir: 'variants/projects/alpha/derived/',
      },
      beta: {
        ...sample.datasets['sample-project'],
        project: 'beta',
        projectLabel: 'Beta',
        label: 'Beta',
        standalone: false,
        manifest: 'variants/projects/beta/manifest.json',
        base: 'variants/projects/beta/',
        seq: 'beta',
        lib: 'variants/projects/beta/shared.glb',
        appearances: 'variants/projects/beta/appearances.json',
        derivedDir: 'variants/projects/beta/derived/',
      },
    },
    pairs: {
      'alpha+beta': {
        file: 'variants/_pairs/alpha+beta.json',
        projects: ['alpha', 'beta'],
        connects: true,
      },
    },
  };
  assert.equal(validateDatasetRegistry(withTwo), true);
  assert.equal(buildDatasets(withTwo).beta?.standalone, false);
  assert.deepEqual(buildDatasetPairs(withTwo)['alpha+beta']?.projects, ['alpha', 'beta']);
  assert.equal(typeof DATASET_PAIRS, 'object');

  const badStandalone = structuredClone(withTwo);
  (badStandalone.datasets.beta as Record<string, unknown>).standalone = 'no';
  assert.throws(() => validateDatasetRegistry(badStandalone), /standalone must be boolean/);

  const leakedPair = structuredClone(withTwo);
  (leakedPair.pairs as Record<string, unknown>)['alpha+unshipped'] = {
    file: 'variants/_pairs/alpha+unshipped.json',
    projects: ['alpha', 'unshipped'],
    connects: true,
  };
  assert.throws(() => validateDatasetRegistry(leakedPair), /unshipped/);

  const unsortedPair = structuredClone(withTwo);
  (unsortedPair.pairs as Record<string, unknown>)['beta+alpha'] = {
    file: 'variants/_pairs/beta+alpha.json',
    projects: ['beta', 'alpha'],
    connects: true,
  };
  assert.throws(() => validateDatasetRegistry(unsortedPair), /sorted|pair/i);

  const nullAlignEntry = structuredClone(withTwo);
  (nullAlignEntry.pairs['alpha+beta'] as Record<string, unknown>).aligns = [null];
  assert.throws(() => validateDatasetRegistry(nullAlignEntry), /aligns\[0\]: must be an object/);

  const badRuleEntry = structuredClone(withTwo);
  (badRuleEntry.pairs['alpha+beta'] as Record<string, unknown>).rules = [{ cells: { 'gamma.mode': { A: 'need' } } }];
  assert.throws(() => validateDatasetRegistry(badRuleEntry), /rules\[0\]\.cells\.gamma\.mode/);

  const badReplaceEntry = structuredClone(withTwo);
  (badReplaceEntry.pairs['alpha+beta'] as Record<string, unknown>).replaces = [{ target: 'gamma:row:r1' }];
  assert.throws(() => validateDatasetRegistry(badReplaceEntry), /replaces\[0\]\.target/);

  const badSizeEntry = structuredClone(withTwo);
  (badSizeEntry.pairs['alpha+beta'] as Record<string, unknown>).sizes = [{ dim: 'width', equal: ['alpha.width', 'beta.width'] }];
  assert.throws(() => validateDatasetRegistry(badSizeEntry), /sizes\[0\]: must set exactly one of dim or equal/);

  const badContextEntry = structuredClone(withTwo);
  (badContextEntry.pairs['alpha+beta'] as Record<string, unknown>).assembleContext = [{ viewer: 'alpha', partner: 'alpha' }];
  assert.throws(() => validateDatasetRegistry(badContextEntry), /assembleContext\[0\]\.partner/);

  const richValid = structuredClone(withTwo);
  Object.assign(richValid.pairs['alpha+beta'], {
    aligns: [{ when: { 'alpha.mode': ['A'] }, places: [{ project: 'alpha', id: 'p1' }], repeat: 'beta' }],
    rules: [{ when: { 'alpha.mode': ['A'] }, cells: { 'beta.tier': { X: 'need' } }, reason: 'Needs X.' }],
    replaces: [{ target: 'alpha:group:g1', cells: { pair: { both: 'out' } }, reason: 'Replaced.' }],
    sizes: [{ equal: ['alpha.width', 'beta.width'], min: 100, max: 300, step: 50, snap: true }],
    assembleContext: [{ viewer: 'beta', partner: 'alpha', defaultWhenAlone: true }],
  });
  assert.equal(validateDatasetRegistry(richValid), true);
});

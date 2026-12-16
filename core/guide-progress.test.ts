import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIGURATION_STATE, setConfiguration } from './state-configuration.js';
import { setBuilderDocs } from './state-builder-docs.js';
import type { BUILDER_DOCS_STATE } from './state-builder-docs.js';
import { setMatrix } from './state-matrix.js';
import { setProject } from './state-project.js';
import { LSGUIDE_PROGRESS, resetGuideProgress, restoreGuideProgress, saveGuideProgress } from './questionnaire.js';
import { must } from './checked.js';

// The stored progress document, as far as these tests read it.
interface StoredProgress { v:number; scopes:Record<string,unknown> }
const storedProgress=()=>JSON.parse(must(localStorage.getItem(LSGUIDE_PROGRESS),'the stored guide progress')) as StoredProgress;

const data=new Map<string,string>();
globalThis.localStorage=({
  getItem:(key: string)=>data.has(key)?data.get(key):null,
  setItem:(key: string,value: string)=>data.set(key,String(value)),
  removeItem:(key: string)=>data.delete(key)
}) as unknown as Storage;

function seed(rev=4){
  setProject('projKey', 'sample-project');
  setProject('dsKey', 'sample-project');
  setMatrix('MAT', null);
  setBuilderDocs('FORM', {version:1,_rev:rev,id:'project-chooser',title:'Choose',intro:'',questions:[]} as typeof BUILDER_DOCS_STATE.FORM);
  setConfiguration('guideAnswers', {});
  setConfiguration('guideStep', 0);
  setConfiguration('guidePhase', 'direction');
  setConfiguration('_guideProgressRestoredScope', '');
}

test('guide progress saves', () => {
  seed();
  setConfiguration('guideAnswers', {goal:'reuse',features:{answers:['quiet','compact']}});
  setConfiguration('guideStep', 2);
  setConfiguration('guidePhase', 'package');
  assert.equal(saveGuideProgress(), true);
  assert.equal(storedProgress().v, 1);
});

test('guide progress restores', () => {
  seed();
  assert.equal(restoreGuideProgress(), true);
  assert.equal(CONFIGURATION_STATE.guideAnswers.goal, 'reuse');
  assert.deepEqual((CONFIGURATION_STATE.guideAnswers.features as {answers:string[]}).answers, ['quiet','compact']);
  assert.equal(CONFIGURATION_STATE.guideStep, 2);
  assert.equal(CONFIGURATION_STATE.guidePhase, 'package');
});

test('reset clears the progress', () => {
  assert.equal(resetGuideProgress(), true);
  assert.deepEqual(CONFIGURATION_STATE.guideAnswers, {});
  assert.equal(CONFIGURATION_STATE.guideStep, 0);
  assert.equal(CONFIGURATION_STATE.guidePhase, 'direction');
  assert.equal(CONFIGURATION_STATE.guideRecommendation, null);
  assert.equal(Object.keys(storedProgress().scopes).length, 0);
  assert.equal(restoreGuideProgress(), false);
});

test('a newer form revision and empty answers keep nothing', () => {
  seed(5);
  assert.equal(restoreGuideProgress(), false);
  seed();
  setConfiguration('guideAnswers', {});
  assert.equal(saveGuideProgress(), true);
  assert.equal(Object.keys(storedProgress().scopes).length, 0);
});

test('form answers follow a renamed project and dataset until reset', async () => {
  const { installProjectLinks } = await import('./project-links.js');
  installProjectLinks([{ project: 'a1', slug: 'desk', previousSlugs: ['sample-project'] }]);
  try {
    seed();
    setConfiguration('guideAnswers', { goal: 'reuse' });
    saveGuideProgress();
    seed();
    setProject('projKey', 'a1');
    setProject('dsKey', 'a1');
    assert.equal(restoreGuideProgress(), true);
    assert.equal(CONFIGURATION_STATE.guideAnswers.goal, 'reuse');
    resetGuideProgress();
    setConfiguration('_guideProgressRestoredScope', '');
    assert.equal(restoreGuideProgress(), false);
  } finally { installProjectLinks([]); }
});

test('a project can change id while keeping its original dataset', async () => {
  const { installProjectLinks } = await import('./project-links.js');
  const row = { id: 'sample-project', project: 'a1', slug: 'sample-project' };
  seed();
  setConfiguration('guideAnswers', { goal: 'reuse' });
  saveGuideProgress();
  installProjectLinks([row]);
  try {
    seed();
    setProject('projKey', 'a1');
    assert.equal(restoreGuideProgress(), true);
  } finally { installProjectLinks([]); }
});

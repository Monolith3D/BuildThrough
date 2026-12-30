import { test } from 'node:test';
import assert from 'node:assert/strict';

const { setSettings }=await import('./state-settings.ts');
const { projectStatusLabel, STATUS_MAX }=await import('./project-status.ts');

const settings=(projectPresentation: Record<string, Record<string, unknown>>)=>
  setSettings('BUILDER_SETTINGS', {version:1,_rev:0,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null,projectPresentation});

test('a project status is the text its data gives, on its tile and by its bill of materials',()=>{
  settings({
    idea:{status:{project:'Concept'}},
    half:{status:{project:'Unfinished',bom:'Prices pending'}},
    settled:{status:{project:'Prototype printing',bom:false}},
    long:{status:{project:'A status far longer than any pill should carry'}},
    blank:{status:{project:'   '}},
    done:{thumbnailConfig:'X'},
    flat:{status:'Concept'},
  });
  assert.equal(projectStatusLabel('idea'), 'Concept');
  assert.equal(projectStatusLabel('idea','bom'), 'Concept', 'the bill of materials says the project status when it has none');
  assert.equal(projectStatusLabel('half'), 'Unfinished');
  assert.equal(projectStatusLabel('half','bom'), 'Prices pending', 'any text, not a fixed list');
  assert.equal(projectStatusLabel('settled'), 'Prototype printing');
  assert.equal(projectStatusLabel('settled','bom'), '', 'false turns the pill off by the bill of materials');
  assert.equal(projectStatusLabel('long').length <= STATUS_MAX, true, 'a long text is cut to fit the pill');
  assert.equal(projectStatusLabel('blank'), '');
  assert.equal(projectStatusLabel('done'), '', 'a finished project shows no pill');
  assert.equal(projectStatusLabel('flat'), '');
  assert.equal(projectStatusLabel('missing'), '');
});

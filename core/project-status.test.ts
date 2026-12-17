import { test } from 'node:test';
import assert from 'node:assert/strict';

const { setSettings }=await import('./state-settings.js');
const { projectStatusLabel }=await import('./project-status.js');

const settings=(projectPresentation: Record<string, Record<string, unknown>>)=>
  setSettings('BUILDER_SETTINGS', {version:1,_rev:0,projectAvailability:{},phaseSurfaces:{},cfgCameraDir:null,projectPresentation});

test('a project status shows on its tile and by its bill of materials, which may say its own',()=>{
  settings({
    idea:{status:{project:'concept'}},
    half:{status:{project:'unfinished',bom:'concept'}},
    settled:{status:{project:'unfinished',bom:false}},
    done:{thumbnailConfig:'X'},
    odd:{status:{project:'nearly'}},
    flat:{status:'concept'},
  });
  assert.equal(projectStatusLabel('idea'), 'Concept');
  assert.equal(projectStatusLabel('idea','bom'), 'Concept', 'the bill of materials says the project status when it has none');
  assert.equal(projectStatusLabel('half'), 'Unfinished');
  assert.equal(projectStatusLabel('half','bom'), 'Concept');
  assert.equal(projectStatusLabel('settled','bom'), '', 'false turns the pill off by the bill of materials');
  assert.equal(projectStatusLabel('done'), '', 'a finished project shows no pill');
  assert.equal(projectStatusLabel('odd'), '', 'only the known words show');
  assert.equal(projectStatusLabel('flat'), '');
  assert.equal(projectStatusLabel('missing'), '');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_DEPLOY_FLAGS, PHASE_SURFACES, configuredSurfaceEnabled, deploymentFlagAllowsSurface, deploymentSurfaceState } from './phase-surface-policy.js';

// This import works without a document, storage, renderer or shared Builder state.
test('the policy imports without a document and holds its defaults', () => {
  assert.deepEqual(DEFAULT_DEPLOY_FLAGS,{guidedSetup:false,deliverables:true});
  assert.equal(Object.isFrozen(DEFAULT_DEPLOY_FLAGS),true);
  assert.equal(new Set(PHASE_SURFACES.map(surface=>surface.id)).size,11);
  assert.deepEqual(Object.entries(deploymentSurfaceState('fixture',{})).filter(([,on])=>!on).map(([id])=>id),
    ['builder.guide','builder.project-selector','builder.configure-travel','builder.downloads-only','builder.step-download']);
});

test('only the project that opts into carriage travel enables it', () => {
  const surfaces = { table: { 'builder.configure-travel': true } };
  assert.equal(deploymentSurfaceState('table', surfaces)['builder.configure-travel'], true);
  assert.equal(deploymentSurfaceState('tool', surfaces)['builder.configure-travel'], false);
});

test('a saved setting cannot bypass a deployment flag', () => {
  const settings={fixture:{'builder.guide':true,'builder.step-download':true,'builder.configure':false}};
  assert.equal(deploymentSurfaceState('fixture',settings)['builder.guide'],false,'a saved setting cannot bypass a deployment flag');
  assert.equal(deploymentSurfaceState('fixture',settings)['builder.step-download'],true);
  assert.equal(deploymentSurfaceState('fixture',settings)['builder.configure'],false);
  for(const guidedSetup of [false,true]) for(const deliverables of [false,true]){
    const flags={guidedSetup,deliverables},state=deploymentSurfaceState('fixture',settings,flags);
    assert.equal(state['builder.guide'],guidedSetup);
    for(const id of ['builder.download','builder.step-download']) assert.equal(state[id],deliverables,id);
    assert.equal(state['builder.stage-preview'],true,'assembly is independent of package delivery');
    assert.equal(deploymentFlagAllowsSurface('builder.guide',flags),guidedSetup);
  }
});

test('configured surfaces are independent of deployment', () => {
  assert.equal(configuredSurfaceEnabled('builder.guide','fixture',{}),true,'editing the setting is independent of deployment');
  assert.equal(configuredSurfaceEnabled('builder.guide','',{}),false,'project-scoped runtime surfaces require a project');
  assert.equal(configuredSurfaceEnabled('builder.guide','fixture',{fixture:{'builder.guide':'legacy'}}),true,'runtime keeps legacy stored-value coercion');
  assert.equal(configuredSurfaceEnabled('unknown','fixture',{fixture:{unknown:true}}),false);
  assert.equal(deploymentFlagAllowsSurface('unknown',DEFAULT_DEPLOY_FLAGS),false);
  assert.throws(()=>deploymentSurfaceState('',{}),/project key/);
});

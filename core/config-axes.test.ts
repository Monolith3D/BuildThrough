import { test } from 'node:test';
import assert from 'node:assert/strict';
import { engineParityPass, engineStateToFullAxes } from './config-axes.js';

test('config axes',()=>{
  const source={finish:'matte', scale:'compact'};
  const result=engineStateToFullAxes(source);
  assert.deepEqual(result, {axes:source, cfg:source, cfgSize:null});
  assert.notEqual(result.axes, source);
  assert.notEqual(result.cfg, source);
  result.axes.finish='gloss';
  assert.equal(source.finish, 'matte');
  assert.deepEqual(engineStateToFullAxes(), {axes:{}, cfg:{}, cfgSize:null});
  assert.deepEqual(engineParityPass({color:'red'}).cfg, {color:'red'});
});

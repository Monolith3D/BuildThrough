import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseDirection } from '../../server/joins/vec.ts';
import { normalizeVar } from '../../server/joins/model.ts';

test('a direction token names one axis or a diagonal of distinct axes', () => {
  assert.deepEqual(parseDirection('+z'), [0, 0, 1]);
  assert.deepEqual(parseDirection('-x'), [-1, 0, 0]);
  const s = Math.SQRT1_2;
  const d = parseDirection('+y+z');
  assert.ok(d && Math.abs(d[0]) < 1e-12 && Math.abs(d[1] - s) < 1e-12 && Math.abs(d[2] - s) < 1e-12, String(d));
  const e = parseDirection('-x+y-z');
  const third = 1 / Math.sqrt(3);
  assert.ok(e && Math.abs(e[0] + third) < 1e-12 && Math.abs(e[1] - third) < 1e-12 && Math.abs(e[2] + third) < 1e-12, String(e));
  assert.equal(parseDirection('+y-y'), null, 'an axis named twice is no direction');
  assert.equal(parseDirection('+y+z+x+x'), null);
  assert.equal(parseDirection('y z'), null);
});

test('a shared direction value takes a diagonal of distinct axes, in a frame or not', () => {
  for (const [value, ok] of [['+y+z', true], ['base:+y+z', true], ['part:-x+y-z', true], ['base:+z', true], ['axis', true], ['+y-y', false], ['base:+z+z', false], ['diag', false]] as const) {
    const problems: Parameters<typeof normalizeVar>[2] = [];
    normalizeVar({ type: 'direction', value, why: 'test' }, 'nut.direction', problems);
    assert.equal(problems.length === 0, ok, `${value}: ${JSON.stringify(problems)}`);
  }
});

test('a direction token takes any vector written x,y,z, also in a frame', () => {
  const d = parseDirection('0,0.5,0.866');
  assert.ok(d && Math.abs(d[1] - 0.5) < 1e-3 && Math.abs(d[2] - 0.866) < 1e-3, String(d));
  assert.equal(parseDirection('0,0,0'), null);
  const problems: Parameters<typeof normalizeVar>[2] = [];
  normalizeVar({ type: 'direction', value: 'base:-0.731,-0.682,0', why: 'test' }, 'nut.direction', problems);
  assert.deepEqual(problems, []);
});

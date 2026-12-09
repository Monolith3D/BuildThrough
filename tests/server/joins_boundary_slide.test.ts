import assert from 'node:assert/strict';
import { test } from 'node:test';
import { testing } from '../../server/joins/geometry.ts';
import type { Probe, SweepSpec } from '../../server/joins/geometry.ts';

const spec = (): SweepSpec => ({ movers: ['plate'], present: ['support'], displaced: new Map(), hinge: null,
  phases: [{ kind: 'line', from: { offset: [0, 0, 0], angle: 0 }, to: { offset: [10, 0, 0], angle: 0 },
    permits: { seat: false, thread: false, deflection: false }, label: 'slide', weight: 1 }],
  box: id => id === 'plate' ? { min: [0, 0, 0], max: [1, 1, 1] }
    : id === 'support' ? { min: [-20, -20, -1], max: [20, 20, 0] }
    : { min: [5, 0, 0], max: [6, 1, 1] },
  turnsInto: new Set(), deflects: () => false });

test('exact boundary-only slide needs no interior sweep', async () => {
  const p: Probe = {
    measure: (_poses, pairs) => Promise.resolve(new Map(pairs.map(pair => [pair.join('|'), 0]))),
    depth: () => Promise.reject(new Error('An unnecessary interior sweep cannot finish')),
    common: () => Promise.reject(new Error('An unnecessary interior sweep cannot finish')),
  };
  const answer = await testing.sweepWith(spec(), p);
  assert.equal(answer.status, 'clear');
});

test('boundary proof does not remove another obstacle from the complete slide', async () => {
  let supportDepthReads = 0;
  const p: Probe = {
    measure: (poses, pairs) => {
      const x = poses.get('plate')?.offset[0] ?? 0;
      return Promise.resolve(new Map(pairs.map(pair => [pair.join('|'), pair[1] === 'support' ? 0 : Math.max(0, 4 - x, x - 6)])));
    },
    depth: (poses, pairs) => {
      const x = poses.get('plate')?.offset[0] ?? 0;
      return Promise.resolve(new Map(pairs.map(pair => {
        if (pair[1] === 'support') supportDepthReads++;
        return [pair.join('|'), pair[1] === 'support' ? 0 : Math.max(0, Math.min(x + 1, 6) - Math.max(x, 5))];
      })));
    },
    common: (_poses, pairs) => Promise.resolve(new Map(pairs.map(pair => [pair.join('|'), { volume: 0, small: 1, area: 6 }]))),
  };
  const answer = await testing.sweepWith({ ...spec(), present: ['support', 'wall'] }, p);
  assert.equal(answer.status, 'collision');
  // The collision carries what was measured, not only where.
  assert.match(answer.findings.find(f => f.partner === 'wall')?.reason ?? '', /^overlapping at least \d+(\.\d+)? mm deep$/);
  assert.equal(supportDepthReads, 0);
});

const refusal = (): Probe => ({
  measure: () => Promise.reject(new Error('Still requires its full native interior proof')),
});

test('any positive box overlap keeps its native proof requirement', async () => {
  const s = spec(), box = s.box;
  s.box = id => id === 'support' ? { min: [-20, -20, -1], max: [20, 20, 1e-9] } : box(id);
  await assert.rejects(testing.sweepWith(s, refusal()), /full native interior proof/);
});

test('a displaced support is checked in its actual pose', async () => {
  const s = spec();
  s.displaced.set('support', [0, 0, 1e-9]);
  await assert.rejects(testing.sweepWith(s, refusal()), /full native interior proof/);
});

test('normal arrival at the boundary keeps its native proof requirement', async () => {
  const s = spec(), phase = s.phases[0];
  assert.ok(phase);
  phase.to.offset = [0, 0, 10];
  await assert.rejects(testing.sweepWith(s, refusal()), /full native interior proof/);
});

test('a turn away from the starting boundary keeps its native proof requirement', async () => {
  const s = spec(), phase = s.phases[0];
  assert.ok(phase);
  s.hinge = { axis: [1, 0, 0], origin: [0, 0, 0] };
  phase.kind = 'turn'; phase.to = { offset: [0, 0, 0], angle: -Math.PI / 2 };
  await assert.rejects(testing.sweepWith(s, refusal()), /full native interior proof/);
});

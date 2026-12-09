import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { TestContext } from 'node:test';
import {
  currentLane, distanceAdvance, distanceBounds, distanceCommon, distanceDepth,
} from '../../server/joins/solidcraft.ts';
import type { BuildGeometry } from '../../server/joins/solidcraft.ts';
import type { Project, Sample } from '../../server/joins/project.ts';

const matrix = (z: number): number[] => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, z];
type Body = Record<string, unknown>;

function fixture(t: TestContext) {
  const worker = currentLane().worker, original = worker.request.bind(worker), calls: Body[] = [];
  worker.request = async body => {
    calls.push(body);
    const n = (body['pairs'] as unknown[]).length;
    return { ok: true, lb: Array(n).fill(2), ub: Array(n).fill(3), overlap: Array(n).fill(false),
      depth: Array(n).fill(0.125), volume: Array(n).fill(1.25), small: Array(n).fill(20), area: Array(n).fill(40),
      events: Array.from({ length: n }, () => ({ apart: true, at: 1 })), calls: { swept: 1, bounds: 2 } };
  };
  t.after(() => { worker.request = original; });
  const g = { meshKey: 'immutable-test-source', meshGen: worker.generation, meshed: new Set(['a', 'b', 'c']),
    files: ['already-meshed-test-source'], boundCalls: 0 } as BuildGeometry;
  return { calls, g, project: {} as Project, sample: {} as Sample };
}

const queries = {
  bounds: async (f: ReturnType<typeof fixture>, poses: Record<string, number[]>) => {
    assert.deepEqual(await distanceBounds(f.project, f.sample, f.g, [['a', 'b']], poses, 5, 1000, 0.02, true),
      [{ lb: 2, ub: 3, overlap: false }]);
  },
  depth: async (f: ReturnType<typeof fixture>, poses: Record<string, number[]>) => {
    assert.deepEqual(await distanceDepth(f.project, f.sample, f.g, [['a', 'b']], poses, 1000), [0.125]);
  },
  common: async (f: ReturnType<typeof fixture>, poses: Record<string, number[]>) => {
    assert.deepEqual(await distanceCommon(f.project, f.sample, f.g, [['a', 'b']], poses, 1000),
      [{ volume: 1.25, small: 20, area: 40 }]);
  },
  advance: async (f: ReturnType<typeof fixture>, poses: Record<string, number[]>) => {
    assert.deepEqual(await distanceAdvance(f.project, f.sample, f.g, [['a', 'b']], [0], [null], poses, poses,
      0.02, 5, undefined, 1000), { events: [{ kind: 'apart', at: 1 }], calls: 3 });
  },
};

for (const [kind, query] of Object.entries(queries)) {
  test(`native ${kind} carries the queried pair poses without unrelated context poses`, async t => {
    const f = fixture(t), poses = { a: matrix(1), b: matrix(2), c: matrix(999) };
    await query(f, poses);
    assert.equal(f.calls.length, 1);
    for (const field of kind === 'advance' ? ['from', 'to'] : ['poses']) {
      assert.deepEqual(f.calls[0]?.[field], { a: poses.a, b: poses.b });
    }
    assert.deepEqual(Object.keys(poses), ['a', 'b', 'c'], 'the caller retains its complete context');
  });
}

test('a multi-pair read retains every queried endpoint', async t => {
  const f = fixture(t), poses = { a: matrix(1), b: matrix(2), c: matrix(3), unused: matrix(4) };
  await distanceDepth(f.project, f.sample, f.g, [['a', 'b'], ['b', 'c']], poses, 1000);
  assert.deepEqual(f.calls[0]?.['poses'], { a: poses.a, b: poses.b, c: poses.c });
});

test('an omitted endpoint pose keeps the native seat default', async t => {
  const f = fixture(t), poses = { a: matrix(1), c: matrix(3) };
  await distanceDepth(f.project, f.sample, f.g, [['a', 'b']], poses, 1000);
  assert.deepEqual(f.calls[0]?.['poses'], { a: poses.a });
});

test('a read with only queried poses preserves both exact transforms', async t => {
  const f = fixture(t), poses = { a: matrix(-12.5), b: matrix(0.125) };
  await distanceDepth(f.project, f.sample, f.g, [['a', 'b']], poses, 1000);
  assert.deepEqual(f.calls[0]?.['poses'], poses);
});

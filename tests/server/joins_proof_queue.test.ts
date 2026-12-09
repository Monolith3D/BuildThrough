import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { runProof, proofIdle, proofQueue } from '../../server/joins/proof.ts';

test('proof queue releases a consumed result while retaining idle and ordering metadata', () => {
  const source = `
    import assert from 'node:assert/strict';
    import { runProof, proofIdle } from ${JSON.stringify(new URL('../../server/joins/proof.ts', import.meta.url).href)};
    let previous;
    await (async () => {
      const result = await runProof('queue-lifetime', ['one'], async () => ({ payload: new Array(1000).fill('proof') }));
      assert.equal(result.payload.length, 1000);
      previous = new WeakRef(result);
    })();
    await proofIdle('queue-lifetime');
    for (let i = 0; i < 4; i++) { await new Promise(resolve => setImmediate(resolve)); globalThis.gc(); }
    assert.ok(previous.deref() === undefined, 'idle queue must not retain a consumed full proof reply');
  `;
  const child = spawnSync(process.execPath, ['--expose-gc', '--input-type=module', '--eval', source], { encoding: 'utf8', env: process.env, timeout: 30000 });
  assert.equal(child.status, 0, child.stderr || child.error?.message);
});

test('a rejected proof still reaches its caller and permits the next serial proof', async () => {
  let release!: () => void;
  const barrier = new Promise<void>(resolve => { release = resolve; });
  const order: string[] = [];
  const first = runProof('queue-order', ['first'], async () => { order.push('first'); await barrier; throw Error('failed proof'); });
  const refusal = assert.rejects(first, /failed proof/);
  const second = runProof('queue-order', ['second'], async () => { order.push('second'); return 42; });
  assert.deepEqual(proofQueue('queue-order').pending, ['first', 'second']);
  release();
  await refusal;
  assert.equal(await second, 42);
  await proofIdle('queue-order');
  assert.deepEqual(order, ['first', 'second']);
  assert.deepEqual(proofQueue('queue-order').pending, []);
  assert.equal(proofQueue('queue-order').running, false);
});

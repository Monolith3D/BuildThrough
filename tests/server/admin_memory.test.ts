// GET /admin/memory: what the server process holds and where, for a watchdog.
//
// The process totals and what the extensions report keeping. Sizes only, never contents.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as app from '../../server/studio_app.ts';
import * as extensions from '../../server/extensions.ts';
import { serveApp } from './http.support.ts';

type Dict = Record<string, unknown>;

test('the memory report names the process totals and each extension report', async () => {
  const services = app.extensionServices();
  await extensions.registerExtension({
    register(host) {
      host.addMemoryReport('fixture', () => ({ entries: 3 }));
      assert.throws(() => host.addMemoryReport('fixture', () => ({})), /already registered/);
      host.addMemoryReport('broken', () => {
        throw new Error('no count');
      });
    },
  }, 'memory-fixture', services);
  const served = await serveApp();
  try {
    const response = await served.request('GET', '/admin/memory');
    assert.equal(response.status, 200, JSON.stringify(response.json));
    const report = response.json;
    assert.equal(report.ok, true);
    const totals = report.process as Dict;
    for (const key of ['rssBytes', 'heapUsedBytes', 'heapTotalBytes', 'externalBytes', 'arrayBufferBytes', 'heapLimitBytes']) assert.equal(typeof totals[key], 'number', key);
    assert.deepEqual(report.extensions, { fixture: { entries: 3 }, broken: { error: 'no count' } });
  } finally {
    await served.close();
    extensions.resetExtensions();
  }
});

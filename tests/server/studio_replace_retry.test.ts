// The store replaceFile retries only the sharing errors Windows raises while another
// process holds the target open. The rename and the wait are substituted, so
// no test touches a live store or waits on a real clock.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { renameWithRetry, replaceFile } from '../../server/files.ts';

let work = '';

beforeEach(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-replaceFile-retry-'));
});

afterEach(() => {
  fs.rmSync(work, { recursive: true, force: true });
});

function codedError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`${code}: simulated`);
  error.code = code;
  return error;
}

/** A rename that fails with each listed error in turn, then succeeds. */
function failingRename(failures: NodeJS.ErrnoException[]) {
  const calls: string[] = [];
  const rename = (from: string): void => {
    calls.push(from);
    const next = failures.shift();
    if (next) throw next;
  };
  return { calls, rename };
}

test('a sharing error is retried until the rename succeeds', () => {
  const { calls, rename } = failingRename([codedError('EPERM'), codedError('EPERM')]);
  const waits: number[] = [];
  renameWithRetry('from.tmp', 'to.json', rename, ms => { waits.push(ms); });
  assert.equal(calls.length, 3);
  assert.deepEqual(waits, [25, 50]);
});

test('EACCES and EBUSY are retried like EPERM', () => {
  for (const code of ['EACCES', 'EBUSY']) {
    const { calls, rename } = failingRename([codedError(code)]);
    renameWithRetry('from.tmp', 'to.json', rename, () => {});
    assert.equal(calls.length, 2, code);
  }
});

test('a sharing error that never clears is rethrown unchanged after the cap', () => {
  const original = codedError('EPERM');
  let attempts = 0;
  const waits: number[] = [];
  assert.throws(
    () => renameWithRetry('from.tmp', 'to.json', () => { attempts += 1; throw original; }, ms => { waits.push(ms); }),
    error => error === original,
  );
  assert.equal(attempts, 8);
  assert.equal(waits.length, 7);
  assert.ok(waits.reduce((sum, ms) => sum + ms, 0) <= 2000);
});

test('ENOENT is thrown at once without a retry', () => {
  const original = codedError('ENOENT');
  let attempts = 0;
  let waited = false;
  assert.throws(
    () => renameWithRetry('from.tmp', 'to.json', () => { attempts += 1; throw original; }, () => { waited = true; }),
    error => error === original,
  );
  assert.equal(attempts, 1);
  assert.equal(waited, false);
});

test('replace moves a real temporary file over the target', () => {
  const source = path.join(work, 'store.json.tmp');
  const target = path.join(work, 'store.json');
  fs.writeFileSync(target, 'old\n');
  fs.writeFileSync(source, 'new\n');
  replaceFile(source, target);
  assert.equal(fs.readFileSync(target, 'utf8'), 'new\n');
  assert.equal(fs.existsSync(source), false);
});

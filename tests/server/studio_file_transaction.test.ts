// Import transactions take the commit lock every store writer takes, reject stale preparation and rollback, and stamp
// the decision tree they install with the next revision.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { InputError, StaleRevError } from '../../server/errors.ts';
import { sleepSync } from '../../server/files.ts';
import * as tx from '../../server/studio_file_transaction.ts';
import { at, must } from '../../server/checked.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

function withFolder(action: (folder: string) => void | Promise<void>): Promise<void> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-transaction-'));
  return Promise.resolve(action(folder)).finally(() => fs.rmSync(folder, { recursive: true, force: true }));
}

function fixtureFiles(folder: string): [string, string] {
  const source = path.join(folder, 'source.json'), target = path.join(folder, 'target.json');
  fs.writeFileSync(source, '{"_rev":2}');
  fs.writeFileSync(target, '{"_rev":1}');
  return [source, target];
}

function withCopy<T>(replacement: typeof tx.transactionHooks.copyReplace, action: () => T): T {
  const original = tx.transactionHooks.copyReplace;
  tx.transactionHooks.copyReplace = replacement;
  try {
    return action();
  } finally {
    tx.transactionHooks.copyReplace = original;
  }
}

const read = (file: string): string => fs.readFileSync(file, 'utf8');

test('a stale target refuses before any replacement', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const second = path.join(folder, 'new.json');
  const expected = tx.captureTargets([target, second]);
  fs.writeFileSync(target, 'a newer write');
  assert.throws(() => tx.applyFiles([[source, second], [source, target]], path.join(folder, 'record'), { expectedTargets: expected }),
    (error: unknown) => error instanceof StaleRevError && /target changed/.test(String(error.message)));
  assert.equal(read(target), 'a newer write');
  assert.ok(!fs.existsSync(second));
  assert.deepEqual(fs.readdirSync(path.join(folder, 'record', 'backups')), []);
}));

test('a read dependency change also refuses the install', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const sequence = path.join(folder, 'sequence.json');
  fs.writeFileSync(sequence, 'before');
  const expected = tx.captureTargets([target, sequence]);
  fs.writeFileSync(sequence, 'new sequence now refers to removed part');
  assert.throws(() => tx.applyFiles([[source, target]], path.join(folder, 'record'), { expectedTargets: expected }), StaleRevError);
  assert.equal(read(target), '{"_rev":1}');
}));

test('a missing snapshot is not silently captured at commit', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  assert.throws(() => tx.applyFiles([[source, target]], path.join(folder, 'record'), { expectedTargets: new Map() }), /preparation snapshot/);
  assert.equal(read(target), '{"_rev":1}');
}));

test('a verified source change refuses the install', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const digest = tx.fingerprint(source);
  fs.writeFileSync(source, 'changed');
  assert.throws(() => tx.applyFiles([[source, target]], path.join(folder, 'record'), {
    expectedTargets: tx.captureTargets([target]), expectedSources: new Map([[source, digest]]),
  }), /source changed/);
  assert.equal(read(target), '{"_rev":1}');
}));

test('a failed verification restores the existing file and removes the new one', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const second = path.join(folder, 'new.json');
  const fail = (): void => {
    assert.ok(read(target) === read(second) && read(second) === read(source));
    throw new Error('conformance failed');
  };
  assert.throws(() => tx.applyFiles([[source, target], [source, second]], path.join(folder, 'record'), {
    expectedTargets: tx.captureTargets([target, second]), verify: fail,
  }), /conformance failed/);
  assert.equal(read(target), '{"_rev":1}');
  assert.ok(!fs.existsSync(second));
}));

test('an install failure restores the earlier replacements', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const second = path.join(folder, 'new.json');
  const original = tx.transactionHooks.copyReplace;
  withCopy((from, to) => {
    if (path.basename(to) === path.basename(second)) throw new Error('disk failed');
    original(from, to);
  }, () => assert.throws(() => tx.applyFiles([[source, target], [source, second]], path.join(folder, 'record'), {
    expectedTargets: tx.captureTargets([target, second]),
  }), /disk failed/));
  assert.equal(read(target), '{"_rev":1}');
  assert.ok(!fs.existsSync(second));
}));

test('a rollback refuses a newer save before restoring any file', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const second = path.join(folder, 'new.json');
  const files = tx.applyFiles([[source, target], [source, second]], path.join(folder, 'record'), { expectedTargets: tx.captureTargets([target, second]) });
  fs.writeFileSync(target, 'a newer write');
  assert.throws(() => tx.rollbackFiles(files, path.join(folder, 'rollback')), StaleRevError);
  assert.equal(read(target), 'a newer write');
  assert.equal(read(second), read(source));
}));

test('a rollback refuses a corrupt backup', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const files = tx.applyFiles([[source, target]], path.join(folder, 'record'), { expectedTargets: tx.captureTargets([target]) });
  fs.writeFileSync(must(at(files, 0).backupPath, 'backup path'), 'corrupt');
  assert.throws(() => tx.rollbackFiles(files, path.join(folder, 'rollback')), /backup missing or changed/);
  assert.equal(read(target), read(source));
}));

test('a failed explicit rollback restores the applied files', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  const second = path.join(folder, 'second.json');
  fs.writeFileSync(second, 'second before');
  const files = tx.applyFiles([[source, target], [source, second]], path.join(folder, 'record'), { expectedTargets: tx.captureTargets([target, second]) });
  const original = tx.transactionHooks.copyReplace;
  let calls = 0;
  withCopy((from, to) => {
    calls += 1;
    if (calls === 2) throw new Error('rollback install failed');
    original(from, to);
  }, () => assert.throws(() => tx.rollbackFiles(files, path.join(folder, 'rollback')), /rollback install failed/));
  assert.ok(read(target) === read(second) && read(second) === read(source));
}));

test('a successful rollback of a created file is itself recoverable', () => withFolder(folder => {
  const [source, target] = fixtureFiles(folder);
  fs.unlinkSync(target);
  const files = tx.applyFiles([[source, target]], path.join(folder, 'record'), { expectedTargets: tx.captureTargets([target]) });
  const undo = tx.rollbackFiles(files, path.join(folder, 'rollback'));
  assert.ok(!fs.existsSync(target));
  tx.rollbackFiles(undo, path.join(folder, 'redo'));
  assert.equal(read(target), read(source));
}));

test('another writer cannot commit between the install and a failed verification', () => withFolder(async folder => {
  // The other writer is another process, as a second Builder writer is: the
  // commit lock is the cross-process lock both take. It compares the store with
  // the bytes it prepared from under that lock, as every writer does.
  const [source, target] = fixtureFiles(folder);
  const marker = path.join(folder, 'writer');
  const script = path.join(folder, 'writer.ts');
  fs.writeFileSync(script, [
    "import fs from 'node:fs';",
    `import { commitLock } from '${pathToFileURL(path.join(ROOT, 'server', 'files.ts')).href}';`,
    'const [target, source, marker] = process.argv.slice(2);',
    "fs.writeFileSync(marker, 'prepared');",
    "const outcome = commitLock(target, () => fs.readFileSync(target).equals(fs.readFileSync(source)) ? 'saved' : 'stale');",
    "fs.writeFileSync(marker + '.done', outcome);",
  ].join('\n'));
  let writer: ReturnType<typeof spawn> | null = null;
  const verify = (): void => {
    writer = spawn(process.execPath, [script, target, source, marker], { stdio: 'ignore' });
    const deadline = Date.now() + 20000;
    while (!fs.existsSync(marker) && Date.now() < deadline) sleepSync(20);
    assert.ok(fs.existsSync(marker), 'the other writer never prepared its write');
    sleepSync(500);
    assert.ok(!fs.existsSync(marker + '.done'), 'the other writer committed inside the import transaction');
    throw new Error('reject imported candidate');
  };
  assert.throws(() => tx.applyFiles([[source, target]], path.join(folder, 'record'), { expectedTargets: tx.captureTargets([target]), verify }),
    /reject imported candidate/);
  const child = writer as unknown as ReturnType<typeof spawn>;
  if (child.exitCode === null) await new Promise(resolve => child.once('exit', resolve));
  assert.equal(read(marker + '.done'), 'stale');
  assert.equal(read(target), '{"_rev":1}');
}));

test('an installed decision tree takes the revision after the live one and refuses a stale base', () => {
  const legacy = { version: 7, axes: [], rows: [], sections: [] };
  const first = tx.prepareMatrixDoc(structuredClone(legacy), legacy);
  assert.deepEqual([first._rev, first.version], [8, 7], 'a legacy tree counts on from its schema version');
  const second = tx.prepareMatrixDoc(first, first);
  assert.equal(second._rev, 9);
  for (const stale of [legacy, first]) assert.throws(() => tx.prepareMatrixDoc(structuredClone(stale), second), StaleRevError);
  assert.throws(() => tx.prepareMatrixDoc(structuredClone(legacy), { ...legacy, _rev: 7 }), StaleRevError, 'a schema version never matches a revision');
  assert.equal(tx.prepareMatrixDoc({ ...legacy, version: 8 }, first, first._rev)._rev, 9, 'an expected revision allows a replacement');
  for (const revision of [true, -1, 1.5, '1', 2 ** 53]) assert.throws(() => tx.prepareMatrixDoc({ ...legacy, _rev: revision }, legacy), InputError, String(revision));
});

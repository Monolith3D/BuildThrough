// Who made a write: the write log keeps each write's meta, and refuses a
// malformed meta instead of storing it. A local extension may accept more
// meta fields (server/extensions.ts setMetaFields).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import * as history from '../../server/studio_revision_history.ts';
import type { JsonObject } from '../../server/storage_json.ts';
import { at } from '../../server/checked.ts';

let root = '';
let savedDir = '';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-history-meta-'));
  savedDir = history.historyConfig.HISTORY_DIR;
  history.historyConfig.HISTORY_DIR = path.join(root, 'history');
});

afterEach(() => {
  history.historyConfig.HISTORY_DIR = savedDir;
  fs.rmSync(root, { recursive: true, force: true });
});

function write(meta: JsonObject | null): Record<string, unknown> {
  const doc = { _rev: 8, seq: {} };
  history.revisionContext({ actorId: 'local-maintainer', role: 'maintainer', dataset: 'example', docKind: 'sequence', meta },
    () => history.recordWrite(path.join(root, 'example.json'), doc, Buffer.from('{"_rev": 7}'), Buffer.from(JSON.stringify(doc))));
  const lines = fs.readFileSync(path.join(history.historyConfig.HISTORY_DIR, 'example.jsonl'), 'utf8').split(/\r?\n/).filter(Boolean);
  return JSON.parse(at(lines, lines.length - 1)) as Record<string, unknown>;
}

test('a write keeps who made it', () => {
  const meta = history.validateMeta({ actor: 'author-a' });
  const record = write(meta);
  const recorded = record.meta as Record<string, unknown>;
  assert.equal(record.actor, 'local-maintainer');
  assert.equal(recorded.actor, 'author-a');
});

test('a write without meta is recorded as before', () => {
  const record = write(null);
  assert.ok(!('meta' in record));
  assert.equal(record.newRev, 8);
});

test('a malformed meta is refused, and a field no extension accepts is unsupported', () => {
  for (const bad of [{ actor: '' }, { actor: 3 }, { why: 'a reason' }, { colour: 'red' }, 'text']) {
    assert.throws(() => history.validateMeta(bad), Error, JSON.stringify(bad));
  }
  assert.deepEqual(history.validateMeta(null), {});
});

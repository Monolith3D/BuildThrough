// dumpChunks delivers exactly dumps(), in pieces, for documents larger than
// one JavaScript string can hold.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JsonFloat, dumpChunks, dumps, parse } from '../../server/storage_json.ts';

const document = parse('{"b": [1, 2.5, 3.0, [], {}, {"x": null, "y": true}], "a": "caf\\u00e9 \\u2014", "n": NaN, "f": -0.0}');

test('the joined chunks are dumps() for every option set', () => {
  for (const options of [{}, { indent: 2 }, { indent: 2, ensureAscii: false }, { sortKeys: true }, { separators: [',', ':'] as [string, string] }]) {
    for (const size of [1, 7, 1 << 20]) {
      const chunks: string[] = [];
      dumpChunks(document, options, chunk => { chunks.push(chunk); }, size);
      assert.equal(chunks.join(''), dumps(document, options), JSON.stringify({ options, size }));
      if (size === 1) assert.ok(chunks.length > 10);
    }
  }
});

test('a chunk is emitted once about the chunk size is pending', () => {
  const big = { values: Array.from({ length: 2000 }, (_value, index) => new JsonFloat(index)) };
  const chunks: string[] = [];
  dumpChunks(big, { indent: 2 }, chunk => { chunks.push(chunk); }, 1024);
  assert.ok(chunks.length > 10);
  assert.ok(chunks.slice(0, -1).every(chunk => chunk.length >= 1024 && chunk.length < 1024 + 64));
  assert.equal(chunks.join(''), dumps(big, { indent: 2 }));
});

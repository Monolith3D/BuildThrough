// Display names a shared component library gives the parts it holds.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { LIBRARY_PART_NAMES_ENV, STANDARD_COMPONENTS_ENV, libraryPartNames } from '../../pipeline/standard_components.ts';

function withLibrary<T>(catalogue: unknown, body: (root: string) => T, enabled = true): T {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'component-library-'));
  const saved = process.env[STANDARD_COMPONENTS_ENV], savedSwitch = process.env[LIBRARY_PART_NAMES_ENV];
  try {
    if (catalogue !== undefined) fs.writeFileSync(path.join(root, 'catalogue.json'), JSON.stringify(catalogue));
    process.env[STANDARD_COMPONENTS_ENV] = root;
    if (enabled) process.env[LIBRARY_PART_NAMES_ENV] = '1'; else delete process.env[LIBRARY_PART_NAMES_ENV];
    return body(root);
  } finally {
    if (saved === undefined) delete process.env[STANDARD_COMPONENTS_ENV]; else process.env[STANDARD_COMPONENTS_ENV] = saved;
    if (savedSwitch === undefined) delete process.env[LIBRARY_PART_NAMES_ENV]; else process.env[LIBRARY_PART_NAMES_ENV] = savedSwitch;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('each library part is named by its library name under every name a project may place it by', () => {
  const names = withLibrary({
    parts: {
      'part-a': { name: 'Part A', source: { name: 'Source part A' }, partNumber: 'PA-1' },
      'part-b': { name: 'Part B' },
      'part-c': { name: 'Part C', partNumber: 'SHARED-1' },
      'part-d': { name: 'Part D', partNumber: 'SHARED-1' },
      'part-e': { partNumber: 'PE-1' },
    },
  }, () => libraryPartNames());
  assert.deepEqual(names, {
    version: 1,
    names: { 'part:part-a': 'Part A', 'part:part-b': 'Part B', 'part:part-c': 'Part C', 'part:part-d': 'Part D', 'PA-1': 'Part A', 'Part A': 'Part A', 'Part B': 'Part B', 'Part C': 'Part C', 'Part D': 'Part D', 'Source part A': 'Part A' },
  }, 'a name two library parts share names neither, and a part without a library name is left out');
});

test('a site that does not turn library part names on gets no names document, even with a library', () => {
  assert.equal(withLibrary({ parts: { 'part-a': { name: 'Part A' } } }, () => libraryPartNames(), false), null);
});

test('without a library catalogue there is no names document', () => {
  assert.equal(withLibrary(undefined, () => libraryPartNames()), null);
  assert.equal(withLibrary({ parts: {} }, () => libraryPartNames()), null);
});

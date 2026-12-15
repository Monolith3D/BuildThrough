// Project-neutral standards profile. The build_studio_assets checks live in
// that module's tests.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import * as standards from '../../pipeline/check_dataset_conformance.ts';

test('the checked-in profile loads', () => {
  const document = standards.loadProfile();
  assert.equal(typeof (document.tolerances as Record<string, unknown>)?.placement_mm, 'number');
});

test('invalid profile fails', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-profile-'));
  try {
    const target = path.join(root, 'profile.json');
    fs.writeFileSync(target, JSON.stringify([1, 2, 3]), 'utf-8');
    assert.throws(() => standards.loadProfile(target), (error: unknown) =>
      error instanceof standards.StandardsProfileError && /root must be an object/.test(error.message));
    fs.writeFileSync(target, '{', 'utf-8');
    assert.throws(() => standards.loadProfile(target), /standards profile is not valid JSON: .*profile\.json: invalid JSON at line 1, column 2: expected a property name in double quotes/);
    assert.throws(() => standards.loadProfile(path.join(root, 'missing.json')), /standards profile missing: /);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

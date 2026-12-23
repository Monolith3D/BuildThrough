// Two packaged bundles compare by their paths without content addresses, with project data byte-identical and code listed.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { seal as sealData } from '../pipeline/builder_data_assets.ts';
import { seal as sealRuntime } from '../pipeline/builder_runtime_assets.ts';
import { bundleDigests, compareBundles } from './compare-bundles.ts';

/** A bundle sealed by the packager's own content addressing, with `change` applied to its files first. */
function bundle(change: (files: Record<string, string>) => void = () => {}): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compare-bundles-'));
  const files: Record<string, string> = {
    'builder.html': '<html><head><script type="module" src="./core/app.js"></script></head></html>',
    'index.html': '<html><head></head></html>',
    'builder-version.json': '{"commit":"one"}',
    'core/app.js': 'export const answer = 42;\n',
    'assets/logo.svg': '<svg/>',
    'variants/projects/demo/thumbnail.jpg': 'jpeg',
    'variants/_settings/builder.json': '{"guides":true}',
    'variants/_sequence/demo.json': '{"steps":[]}',
  };
  change(files);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  sealData(root);
  sealRuntime(root);
  return root;
}

const compared = (before: string, after: string): { lines: string[]; failed: boolean } => {
  const { lines, failed } = compareBundles(bundleDigests(before), bundleDigests(after));
  return { lines, failed };
};

test('two bundles compare without content addresses: code is listed, data must be byte-identical, and a moved file is a difference', t => {
  const roots: string[] = [];
  t.after(() => { for (const root of roots) fs.rmSync(root, { recursive: true, force: true }); });
  const made = (change?: (files: Record<string, string>) => void): string => { const root = bundle(change); roots.push(root); return root; };
  const base = made();
  assert.ok([...bundleDigests(base).keys()].includes('_runtime/core/app.js'));
  assert.ok([...bundleDigests(base).keys()].includes('variants/_settings/builder.json'));
  assert.deepEqual(compared(base, made()), { failed: false, lines: [] });

  const code = compared(base, made(files => { files['core/app.js'] = 'export const answer = 43;\n'; files['builder-version.json'] = '{"commit":"two"}'; }));
  assert.equal(code.failed, false);
  assert.deepEqual(code.lines, ['Code differences (3):', '  _runtime/core/app.js', '  builder.html', '  index.html',
    'Commit stamp differences (2):', '  _runtime/builder-version.json', '  builder-version.json']);

  const settings = compared(base, made(files => { files['variants/_settings/builder.json'] = '{"guides":false}'; }));
  assert.equal(settings.failed, true);
  assert.ok(settings.lines.includes('  variants/_settings/builder.json'));
  assert.equal(compared(base, made(files => { files['variants/projects/demo/thumbnail.jpg'] = 'png'; })).failed, true);

  const moved = made(files => { files['variants/_sequence/guide.json'] = files['variants/_sequence/demo.json'] ?? ''; delete files['variants/_sequence/demo.json']; });
  assert.deepEqual(compared(base, moved).lines.slice(0, 2), ['Only before: variants/_sequence/demo.json', 'Only after: variants/_sequence/guide.json']);
  assert.equal(compared(base, moved).failed, true);
});
